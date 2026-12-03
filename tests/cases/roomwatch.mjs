/**
 * ROOM RESERVE の1時間ごとの見張り。
 *
 * 向こうは人と共有の予定表なので、こちらが見ていないうちに動く。
 * アプリは閉じているあいだ動けないので、見に行くのは同期サーバーの役目。
 *
 * 画面は使わず、sync/worker.js をそのまま読み込み、
 * 向こうへの問い合わせとメールの送り口を横取りして中を見る。
 * ※ここで本物のメールは1通も出さない（fetch を差し替えてある）。
 *
 * 見るのは6つ。
 *  ・はじめの1回は「いまの姿」を控えるだけで、知らせないこと
 *  ・足された・変わった・取り消されたを見分けること
 *  ・1時間に1回しか見に行かないこと
 *  ・変わったときだけメールを出すこと（宛先が無ければ出さないこと）
 *  ・溜まったものをアプリが取ってこられること、片づけられること
 *  ・メールの出し口が無くても、ホームに出すぶんは溜まること
 */
import { sheet } from '../lib/harness.mjs';
import worker from '../../sync/worker.js';

const KEY = 'test-token-0123456789abcdefghij';
const ROOM = 'https://room-test.vercel.app/c/abc123';

/** worker と同じ、合鍵から持ち主の名前を作るやりかた */
async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** KV の代わり。頭が同じキーを並べられるようにしておく（Cron が使う） */
function memKV() {
  const box = new Map();
  return {
    get: async (k, t) => {
      const v = box.get(k);
      if (v === undefined) return null;
      return t === 'json' ? JSON.parse(v) : v;
    },
    put: async (k, v) => { box.set(k, String(v)); },
    delete: async (k) => { box.delete(k); },
    list: async ({ prefix } = {}) => ({
      keys: [...box.keys()].filter((k) => !prefix || k.startsWith(prefix)).sort()
        .map((name) => ({ name })),
      list_complete: true
    })
  };
}

/** 向こうの予定表と、メールの送り口を横取りする */
function stub(state) {
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String((input && input.url) || input);
    if (url.includes('/api/rooms/')) {
      // 日付の印（勤務種別）は別の入口にあることもある。そのぶんは数えない
      if (!url.endsWith('/events')) {
        return { ok: true, status: 200,
          text: async () => JSON.stringify(state.marks || {}) };
      }
      state.hits++;
      if (state.down) return { ok: false, status: 503, text: async () => 'down' };
      return { ok: true, status: 200, text: async () => JSON.stringify({ events: state.events }) };
    }
    if (url.includes('api.resend.com')) {
      state.mails.push(JSON.parse(String(init.body)));
      return { ok: true, status: 200, text: async () => '{}' };
    }
    throw new Error('外へ出ようとしました: ' + url);
  };
  return () => { globalThis.fetch = real; };
}

const call = (env, path, opts = {}) => worker.fetch(new Request(
  'https://x.test' + path,
  {
    method: opts.method || 'GET',
    headers: Object.assign({ authorization: 'Bearer ' + KEY },
      opts.body ? { 'content-type': 'application/json' } : {}),
    body: opts.body ? JSON.stringify(opts.body) : undefined
  }
), env, { waitUntil() {} }).then(async (r) => ({ status: r.status, body: await r.json() }));

/** Cron を1回ぶん起こす。at に「何時何分ぶんの回か」を渡せる */
const cron = (env, at) => {
  const waits = [];
  return worker.scheduled({ cron: '* * * * *', scheduledTime: at || Date.now() }, env,
    { waitUntil: (p) => waits.push(p) }).then(() => Promise.all(waits));
};

/** 'YYYY-MM-DDTHH:MM' を、その回の時刻（ミリ秒）にする */
const tick = (hhmm) => Date.parse('2026-11-10T' + hhmm + ':00.000Z');

/** 向こうの予定1件 */
const ev = (id, date, start, min, extra = {}) =>
  Object.assign({ id, kind: 'normal', date, startTime: start, durationMin: min }, extra);

export default {
  name: 'ROOM RESERVE の見張り',
  async run() {
    const s = sheet('ROOM RESERVE の見張り');
    const state = {
      hits: 0, mails: [], down: false, marks: {},
      events: [ev('a1', '2026-11-02', '13:00', 120), ev('a2', '2026-11-03', '09:00', 0)]
    };
    const undo = stub(state);
    try {
      /* メールの出し口がある形（Resend）で始める。
         本物の API には出ない——上で fetch を横取りしてある */
      const env = { SYNC: memKV(), RESEND_KEY: 'test-key', MAIL_FROM: 'bot@example.com' };

      /* ---- 登録 ---- */
      const bad = await call(env, '/v1/roomwatch', {
        method: 'PUT', body: { base: 'https://evil.example.com', room: 'abc123' }
      });
      s.ok('よその置き場には見に行かない', bad.body.error, 'base_not_allowed');
      const badMail = await call(env, '/v1/roomwatch', {
        method: 'PUT', body: { base: 'https://room-test.vercel.app', room: 'abc123', email: 'ほげ' }
      });
      s.ok('形になっていない宛先は断る', badMail.body.error, 'bad_email');

      const put = await call(env, '/v1/roomwatch', {
        method: 'PUT',
        body: {
          base: 'https://room-test.vercel.app', room: 'abc123',
          email: 'watcher@example.com', enabled: true
        }
      });
      s.ok('登録できる', put.body.ok, true);
      s.ok('メールの出し口はある', put.body.mailReady, true);

      const got0 = await call(env, '/v1/roomwatch');
      s.ok('宛先そのものは返さない', got0.body.email, undefined);
      s.ok('控えてあることだけ分かる', got0.body.mail, true);

      /* ---- はじめの1回は、控えるだけ ---- */
      let r = await call(env, '/v1/roomwatch/run', { method: 'POST' });
      s.ok('1回目は「はじめて」', r.body.first, true);
      s.ok('そのときは知らせない', r.body.changed, 0);
      s.ok('いまの姿は控える', r.body.total, 2);
      s.ok('メールは出していない', state.mails.length, 0);

      /* ---- 変わっていなければ、何も起きない ---- */
      r = await call(env, '/v1/roomwatch/run', { method: 'POST' });
      s.ok('同じなら変更なし', r.body.changed, 0);
      s.ok('ここでもメールは出さない', state.mails.length, 0);

      /* ---- 足された・変わった・取り消された ---- */
      state.events = [
        ev('a1', '2026-11-02', '15:00', 120),                       // 時刻が動いた
        ev('a3', '2026-11-05', '10:00', 60, { homeStatus: 'ng' })   // 足された
        // a2 は向こうから消えた
      ];
      r = await call(env, '/v1/roomwatch/run', { method: 'POST' });
      s.ok('3つとも拾う', r.body.changed, 3);
      s.note('拾ったもの: ' + r.body.lines.join(' ／ '));
      s.yes('時刻が動いたことが書いてある',
        r.body.lines.some((x) => x.startsWith('変更') && x.includes('13:00') && x.includes('15:00')));
      s.yes('足されたぶんが書いてある',
        r.body.lines.some((x) => x.startsWith('追加') && x.includes('2026-11-05') && x.includes('在宅不可')));
      s.yes('取り消されたぶんが書いてある',
        r.body.lines.some((x) => x.startsWith('取消') && x.includes('2026-11-03')));

      /* ---- メール。題も本文も、持ち主が決めた形そのまま ---- */
      s.ok('メールを1通出した', state.mails.length, 1);
      const mail = state.mails[0];
      s.ok('宛先は登録したところ', mail.to, ['watcher@example.com']);
      s.ok('題', mail.subject, '[要確認]ROOM RESERVEに更新');
      s.note('本文:\n' + mail.text);
      s.yes('決まった書き出し',
        mail.text.startsWith('ROOM RESERVE の予定表に\n変更がありました。(自動検知)\n'));
      s.yes('決まった結び',
        mail.text.endsWith('\n\n\n（このメールはMETEO365 のサーバから自動で送信しています）'));
      s.yes('追加のぶんは「・追加　」＋時間＋（メモ）の3行',
        mail.text.includes('・追加　\n2026-11-05 10:00〜11:00\n（在宅不可）'));
      s.yes('メモが無い回は、その行を出さない',
        mail.text.includes('・取消　\n2026-11-03 09:00〜\n\n')
        || mail.text.endsWith('・取消　\n2026-11-03 09:00〜\n\n\n（このメールはMETEO365 のサーバから自動で送信しています）'));
      s.yes('変更のぶんは、前と後ろを矢印でつなぐ',
        /・変更　\n2026-11-02 13:00〜15:00 → 2026-11-02 15:00〜17:00/.test(mail.text));

      /* ---- アプリが取ってくる・片づける ---- */
      let got = await call(env, '/v1/roomwatch');
      s.ok('溜まっている数', got.body.changes.length, 3);
      s.yes('いつ変わったかも分かる', !!got.body.changedAt && !!got.body.mailedAt);
      await call(env, '/v1/roomwatch/seen', { method: 'POST' });
      got = await call(env, '/v1/roomwatch');
      s.ok('読んだことにすると空になる', got.body.changes.length, 0);
      s.yes('控えた姿までは消さない', got.body.count === 2);

      /* ---- 毎時00分に、1回だけ ----
         Cron は毎分来る。そのうち「その時間の最初の回」＝00分の回でだけ走る。
         00分ちょうどでなければ走らない、にはしていない——Cron は遅れて
         起きることがあり、そうするとその時間ぶんが丸ごと抜けるため */
      let before = state.hits;
      await cron(env, tick('09:58'));
      s.ok('09:58 の回で、9時ぶんが走る', state.hits, before + 1);
      await cron(env, tick('09:59'));
      s.ok('同じ9時のうちは、もう走らない', state.hits, before + 1);

      before = state.hits;
      await cron(env, tick('10:00'));
      s.ok('10:00 の回で、10時ぶんが走る', state.hits, before + 1);
      for (const m of ['10:01', '10:17', '10:30', '10:59']) await cron(env, tick(m));
      s.ok('10時のあいだは、もう走らない', state.hits, before + 1);
      await cron(env, tick('11:00'));
      s.ok('11:00 でまた走る', state.hits, before + 2);
      await cron(env, tick('12:00'));
      s.ok('12:00 でも走る', state.hits, before + 3);

      /* ---- 見に行けなかったとき ---- */
      state.down = true;
      r = await call(env, '/v1/roomwatch/run', { method: 'POST' });
      s.ok('つながらなければ、そう残す', r.body.ok, false);
      got = await call(env, '/v1/roomwatch');
      s.yes('わけも残る', !got.body.lastOk && got.body.why.includes('503'));
      state.down = false;
      /* つながらなかったからといって、控えてある姿を捨てない
         （捨てると、次につながったとき「はじめて」に戻り、
           そのあと全部がもう一度「追加」として知らされてしまう） */
      r = await call(env, '/v1/roomwatch/run', { method: 'POST' });
      s.ok('戻っても「はじめて」には戻らない', r.body.first, false);
      s.ok('全部が「追加」にはならない', r.body.changed, 0);

      /* ---- 切ってあるときは動かない ---- */
      await call(env, '/v1/roomwatch', { method: 'PUT', body: { enabled: false } });
      const off = state.hits;
      r = await call(env, '/v1/roomwatch/run', { method: 'POST' });
      s.ok('切ってあれば見に行かない', state.hits, off);
      s.ok('そう返す', r.body.why, 'off');

      /* ---- 宛先が無くても、ホームに出すぶんは溜まる ---- */
      const env2 = { SYNC: memKV() };     // メールの出し口そのものが無い
      await call(env2, '/v1/roomwatch', {
        method: 'PUT',
        body: { base: 'https://room-test.vercel.app', room: 'abc123', enabled: true }
      });
      const chk = await call(env2, '/v1/roomwatch');
      s.ok('出し口が無いことが分かる', chk.body.mailReady, false);
      await call(env2, '/v1/roomwatch/run', { method: 'POST' });   // はじめの控え
      state.events = state.events.concat([ev('a9', '2026-11-09', '20:00', 30)]);
      const mailsBefore = state.mails.length;
      r = await call(env2, '/v1/roomwatch/run', { method: 'POST' });
      s.ok('変更はちゃんと拾う', r.body.changed, 1);
      s.ok('メールは出さない', r.body.mailed, false);
      s.ok('本当に1通も増えていない', state.mails.length, mailsBefore);
      const got2 = await call(env2, '/v1/roomwatch');
      s.ok('ホームに出すぶんは溜まっている', got2.body.changes.length, 1);

      /* ---- 見つけたぶんは、そのままカレンダーへ ----
         アプリを開くのを待たずに、同期の中身（state）へ書き込む。
         アプリ側の取り込みと同じ決まりで動くこと */
      const env5 = { SYNC: memKV() };
      // 手で入れた予定と、前に取り込んだぶんが、すでにある形から始める
      await env5.SYNC.put('state:' + (await sha256(KEY)), JSON.stringify({
        savedAt: '2026-10-01T00:00:00.000Z',
        settings: {
          roomReserve: { url: '', color: '#00b3d4', seen: {} },
          events: [
            { id: 'mine-1', date: '2026-12-20', title: '歯医者', start: '11:00',
              end: '12:00', memo: '自分で入れた', color: '#111827' }
          ]
        }
      }));
      await env5.SYNC.put('meta:' + (await sha256(KEY)), JSON.stringify({ rev: 7 }));
      await call(env5, '/v1/roomwatch', {
        method: 'PUT',
        body: { base: 'https://room-test.vercel.app', room: 'abc123', enabled: true }
      });

      state.events = [
        ev('c1', '2026-12-10', '13:00', 120, { homeStatus: 'ok' }),
        ev('c2', '2026-12-20', '11:00', 60),        // 手で入れた予定と同じ日・同じ時刻
        ev('c3', '2026-12-25', '09:00', 0)          // 長さなし（終わりを持たない）
      ];
      r = await call(env5, '/v1/roomwatch/run', { method: 'POST' });   // はじめの控え
      /* はじめの1回は知らせないが、カレンダーには入れる。
         入れないと、向こうにいま載っている一式がずっと入らないままになる */
      s.ok('はじめの1回でも、知らせはしない', r.body.changed, 0);
      s.ok('でもカレンダーには入れる', r.body.put.added, 2);   // c2 は手で入れたぶんと重なる
      state.events = [
        ev('c1', '2026-12-10', '16:00', 120, { homeStatus: 'ng' }),  // 動いた
        ev('c2', '2026-12-20', '11:00', 60),
        ev('c4', '2026-12-28', '19:00', 90)                          // 足された
        // c3 は向こうから消えた
      ];
      r = await call(env5, '/v1/roomwatch/run', { method: 'POST' });
      s.note('入れたぶん: ' + JSON.stringify(r.body.put));
      s.ok('書き込んだ', r.body.put.wrote, true);
      s.ok('足した', r.body.put.added, 1);
      s.ok('直した', r.body.put.changed, 1);
      s.ok('下ろした', r.body.put.removed, 1);

      const st = JSON.parse(await env5.SYNC.get('state:' + (await sha256(KEY)), 'text'));
      const evs = st.settings.events;
      const find = (d) => evs.filter((x) => x.date === d);
      s.note('予定: ' + JSON.stringify(evs.map((x) => x.title + '/' + x.date + ' ' + x.start)));
      s.ok('動いたぶんは、いまの時刻になっている', find('2026-12-10')[0].start, '16:00');
      s.ok('在宅の可否もメモに入る', find('2026-12-10')[0].memo, '在宅不可');
      s.ok('足したぶんは題が ROOM RESERVE', find('2026-12-28')[0].title, 'ROOM RESERVE');
      s.ok('長さなしのぶんは、終わりを持たない',
        (find('2026-12-25')[0] || {}).title, undefined);      // 向こうから消えたので無い
      s.ok('手で入れた予定は、そのまま残る', find('2026-12-20').length, 1);
      s.ok('その中身にも触らない', find('2026-12-20')[0].memo, '自分で入れた');
      s.ok('控えも入れ替える', Object.keys(st.settings.roomReserve.seen).sort(),
        ['c1', 'c2', 'c4']);
      /* 版は書き込むたびに1つ上がる（はじめの控えで8、いまの直しで9）。
         上がるから、アプリ側が「相手が進んでいる」と気づいて取りに来る */
      s.ok('同期の版が上がる',
        (await env5.SYNC.get('meta:' + (await sha256(KEY)), 'json')).rev, 9);

      /* もう一度走らせても、同じものを二度入れない */
      const n1 = evs.length;
      await call(env5, '/v1/roomwatch/run', { method: 'POST' });
      const st2 = JSON.parse(await env5.SYNC.get('state:' + (await sha256(KEY)), 'text'));
      s.ok('変わっていなければ、何も足さない', st2.settings.events.length, n1);

      /* 切ってあれば、カレンダーには触らない */
      await call(env5, '/v1/roomwatch', { method: 'PUT', body: { auto: false } });
      state.events = state.events.concat([ev('c9', '2026-12-30', '07:00', 30)]);
      r = await call(env5, '/v1/roomwatch/run', { method: 'POST' });
      s.ok('見つけはする', r.body.changed, 1);
      s.ok('でもカレンダーには入れない', r.body.put, null);
      const st3 = JSON.parse(await env5.SYNC.get('state:' + (await sha256(KEY)), 'text'));
      s.ok('予定の数も変わらない', st3.settings.events.length, n1);

      /* ---- 備考 ----
         向こうの自由入力。在宅の可否とは別に持ち、
         カレンダーにもメールにも書く。
         通知には出ていたのに、カレンダーとメールから落ちていた */
      const env6 = { SYNC: memKV(), RESEND_KEY: 'k', MAIL_FROM: 'bot@example.com' };
      // 同期の中身が無いと、カレンダーへは書き込めない（書く先が無い）
      await env6.SYNC.put('state:' + (await sha256(KEY)), JSON.stringify({
        savedAt: '2026-12-01T00:00:00.000Z',
        settings: { roomReserve: { url: '', color: '#00b3d4', seen: {} }, events: [] }
      }));
      await env6.SYNC.put('meta:' + (await sha256(KEY)), JSON.stringify({ rev: 1 }));
      await call(env6, '/v1/roomwatch', {
        method: 'PUT',
        body: { base: 'https://room-test.vercel.app', room: 'abc123',
          email: 'watcher@example.com', enabled: true }
      });
      // 備考の入りかたを3通り試す（memo / note / 題に入っているぶん）
      state.events = [ev('n1', '2027-01-10', '13:00', 60, { homeStatus: 'ok', memo: '荷物受け取り' })];
      await call(env6, '/v1/roomwatch/run', { method: 'POST' });     // はじめの控え
      let st6 = JSON.parse(await env6.SYNC.get('state:' + (await sha256(KEY)), 'text'));
      s.ok('はじめの控えでも、備考が入る',
        (st6.settings.events[0] || {}).memo || '', '在宅可能 / 荷物受け取り');

      state.events = [
        ev('n1', '2027-01-10', '13:00', 60, { homeStatus: 'ok', memo: '宅配は19時' }),
        ev('n2', '2027-01-11', '09:00', 30, { note: '清掃が入る' }),
        ev('n3', '2027-01-12', '20:00', 30, { title: '友人が泊まる' })
      ];
      const before6 = state.mails.length;
      r = await call(env6, '/v1/roomwatch/run', { method: 'POST' });
      s.note('拾ったもの: ' + r.body.lines.join(' ／ '));

      st6 = JSON.parse(await env6.SYNC.get('state:' + (await sha256(KEY)), 'text'));
      const memos = st6.settings.events
        .sort((a, b) => (a.date < b.date ? -1 : 1))
        .map((x) => x.date + ':' + x.memo);
      s.note('カレンダーの備考: ' + JSON.stringify(memos));
      s.ok('memo で来たぶん', memos[0], '2027-01-10:在宅可能 / 宅配は19時');
      s.ok('note で来たぶん', memos[1], '2027-01-11:清掃が入る');
      s.ok('題に入っているぶんも備考として読む', memos[2], '2027-01-12:友人が泊まる');

      const mail6 = state.mails[state.mails.length - 1];
      s.yes('メールにも載る', state.mails.length > before6
        && mail6.text.includes('（清掃が入る）')
        && mail6.text.includes('（友人が泊まる）'));
      s.yes('備考が変わったら、そのことも書く',
        r.body.lines.some((x) => x.indexOf('備考 荷物受け取り → 宅配は19時') >= 0));
      s.ok('題も直った', mail6.subject, '[要確認]ROOM RESERVEに更新');

      /* ---- 勤務種別は、向こうを正として取り込む ---- */
      state.marks = { 'day-marks': { '2027-01-10': 'リモートワーク', '2027-01-11': '泊まり勤務' } };
      // こちらで別のことを決めてある日と、何も決めていない日を用意する
      st6.settings.duties = { '2027-01-10': 'office' };
      await env6.SYNC.put('state:' + (await sha256(KEY)), JSON.stringify(st6));
      state.events = state.events.concat([ev('n4', '2027-01-13', '10:00', 30)]);
      r = await call(env6, '/v1/roomwatch/run', { method: 'POST' });
      s.note('勤務ぶん: ' + JSON.stringify(r.body.put));
      st6 = JSON.parse(await env6.SYNC.get('state:' + (await sha256(KEY)), 'text'));
      s.note('入った勤務: ' + JSON.stringify(st6.settings.duties));
      s.ok('こちらで決めてあった日も、向こうに合わせる',
        st6.settings.duties['2027-01-10'], 'remote');
      s.ok('決めていない日にも入る', st6.settings.duties['2027-01-11'], 'stay');
      s.ok('何日ぶん入れたかを返す', r.body.put.duty, 2);
      /* 泊まり勤務の日は、案件のほうも休みにする（アプリと同じ後始末） */
      s.yes('泊まりの日は案件の休みにもなる',
        (st6.settings.holidays || []).indexOf('2027-01-11') >= 0
        && (st6.settings.stayHolidays || []).indexOf('2027-01-11') >= 0);

      /* 変わっていなければ、もう触らない */
      state.events = state.events.concat([ev('n5', '2027-01-14', '10:00', 30)]);
      r = await call(env6, '/v1/roomwatch/run', { method: 'POST' });
      s.ok('同じ勤務なら、もう入れ直さない', r.body.put.duty, 0);

      /* 勤務が変わったら、知らせにも出す */
      state.marks = { 'day-marks': { '2027-01-10': '出社', '2027-01-11': '泊まり勤務' } };
      r = await call(env6, '/v1/roomwatch/run', { method: 'POST' });
      s.note('勤務の変わり: ' + r.body.lines.join(' ／ '));
      s.yes('勤務の変わりも知らせる',
        r.body.lines.some((x) => /勤務　2027-01-10/.test(x) && /リモートワーク → 出社/.test(x)));
      st6 = JSON.parse(await env6.SYNC.get('state:' + (await sha256(KEY)), 'text'));
      s.ok('そのぶんも向こうに合わせる', st6.settings.duties['2027-01-10'], 'office');
      s.yes('泊まりを外した日は、案件の休みも戻す', await (async () => {
        state.marks = { 'day-marks': { '2027-01-11': 'リモートワーク' } };
        await call(env6, '/v1/roomwatch/run', { method: 'POST' });
        const st7 = JSON.parse(await env6.SYNC.get('state:' + (await sha256(KEY)), 'text'));
        return st7.settings.duties['2027-01-11'] === 'remote'
          && (st7.settings.holidays || []).indexOf('2027-01-11') < 0;
      })());

      /* ---- Cloudflare の send_email バインドのほう ----
         Resend と違って外へ出ないので、バインドの形だけ真似て中を見る */
        const sent = [];
      const env3 = {
        SYNC: memKV(), MAIL_FROM: 'bot@mydomain.test',
        MAIL: { send: async (m) => { sent.push(m); return { messageId: 'x' }; } }
      };
      await call(env3, '/v1/roomwatch', {
        method: 'PUT',
        body: {
          base: 'https://room-test.vercel.app', room: 'abc123',
          email: 'watcher@example.com', enabled: true
        }
      });
      await call(env3, '/v1/roomwatch/run', { method: 'POST' });     // はじめの控え
      state.events = state.events.concat([ev('b1', '2026-12-01', '08:00', 45)]);
      r = await call(env3, '/v1/roomwatch/run', { method: 'POST' });
      s.ok('バインドからも出せる', r.body.mailed, true);
      s.ok('1通だけ', sent.length, 1);
      s.ok('宛先', sent[0].to, 'watcher@example.com');
      s.ok('差出人は MAIL_FROM', sent[0].from, 'bot@mydomain.test');
      s.ok('題は決めた文言のまま', sent[0].subject, '[要確認]ROOM RESERVEに更新');
      s.yes('本文もそのまま', sent[0].text.includes('2026-12-01'));

      /* 差出人が無いと、どちらの出し口でも出せない */
      const env4 = { SYNC: memKV(), MAIL: { send: async () => ({}) } };
      const h4 = await (await worker.fetch(new Request('https://x.test/health'), env4,
        { waitUntil() {} })).json();
      s.ok('差出人が無ければ、支度ができていないと出す', h4.bindings.mail, false);

      /* ---- /health にも出す ---- */
      const h = await (await worker.fetch(new Request('https://x.test/health'), env,
        { waitUntil() {} })).json();
      s.ok('メールの支度があるかを出す', h.bindings.mail, true);
      s.yes('受け口の一覧にも載せる', h.endpoints.includes('/v1/roomwatch'));
    } finally {
      undo();
    }
    return s;
  }
};
