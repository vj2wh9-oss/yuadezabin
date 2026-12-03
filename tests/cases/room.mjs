/**
 * ROOM RESERVE の取り込み。
 *
 * これまでは「こちらに無いものを足す」だけだったので、向こうで
 * 時間を変えても、在宅の可否を変えても、予定を取り消しても気づけなかった。
 *
 * 取り込むたびに向こうのいまの姿へ合わせ直すこと、
 * そのとき手で入れた予定には触らないことを見る。
 *
 * 向こう（と、取り次ぐ Worker）は route で代わりをする。
 */
import { sheet, withPage, open, IPHONE } from '../lib/harness.mjs';

const KEY = 'test-token-0123456789abcdefghij';
/* 向こうの id は6文字以上（store が短すぎる id を控えないため）。
   本物も十分に長いので、同じくらいの長さで試す */
const ROOM = 'https://heya.vercel.app/c/abcdef12';

/** 向こうの予定表。test の中から中身を差し替える */
function fakeRoom() {
  let events = [];
  return {
    set(list) { events = list; },
    async attach(page) {
      await page.route(/\/v1\/roomreserve/, (route) => route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ ok: true, events, extra: {}, keys: ['events'], tried: [] })
      }));
      /* 見張りの受け口。ここでは「溜まっていない」と答えるだけでよい
         （溜まったぶんの出しかたは、下で手で入れて確かめる） */
      await page.route(/\/v1\/roomwatch/, (route) => route.fulfill({
        status: 200, contentType: 'application/json',
        body: '{"ok":true,"enabled":false,"changes":[]}'
      }));
      // 預かりの問い合わせは、空の返事でいなす
      await page.route(/\/v1\/(inbox|meta|state|files)\b/, (route) => route.fulfill({
        status: 200, contentType: 'application/json', body: '{"items":[]}'
      }));
    }
  };
}

/** 取り込んだ結果の要約 */
const run = (page) => page.evaluate(() => window.DL.roomreserve.pull().then((r) => ({
  足した: r.added.length, 直した: r.changed.length, 下ろした: r.removed.length,
  そのまま: r.skipped, ひとこと: window.DL.roomreserve.pullText(r)
})));

/** こちらのカレンダーに入っている予定 */
const mine = (page) => page.evaluate(() => window.DL.store.events()
  .map((e) => [e.title, e.date, e.start + (e.end ? '-' + e.end : ''), e.memo || '-'].join(' / '))
  .sort());

export default {
  name: 'ROOM RESERVE の取り込み',
  async run({ base }) {
    const s = sheet('ROOM RESERVE の取り込み');
    const room = fakeRoom();

    await withPage(base, IPHONE, async (page, errors) => {
      await room.attach(page);
      await open(page, base);
      await page.evaluate((c) => {
        window.DL.store.updateSync({ url: c.url, token: c.token, id: 'test', enabled: true });
        window.DL.store.updateRoomReserve({ url: c.room });
      }, { url: base, token: KEY, room: ROOM });
      s.yes('取り込める状態になっている',
        await page.evaluate(() => window.DL.roomreserve.ready()));

      const T = await page.evaluate(() => window.DL.util.today());
      const D1 = await page.evaluate((t) => window.DL.util.addDays(t, 3), T);
      const D2 = await page.evaluate((t) => window.DL.util.addDays(t, 5), T);
      const PAST = await page.evaluate((t) => window.DL.util.addDays(t, -4), T);

      /* ---- はじめの取り込み ---- */
      room.set([
        { id: 'room-0001', kind: 'normal', date: D1, startTime: '13:00', durationMin: 120, homeStatus: 'ok' },
        { id: 'room-0002', kind: 'normal', date: D2, startTime: '09:30', durationMin: 60, homeStatus: 'ng' },
        { id: 'room-0003', kind: 'normal', date: PAST, startTime: '20:00', durationMin: 60 }
      ]);
      let r = await run(page);
      s.note('1回目: ' + JSON.stringify(r));
      s.ok('3件そのまま入る', r.足した, 3);
      s.note('こちらの予定: ' + JSON.stringify(await mine(page)));

      /* ---- 時間が変わった ---- */
      room.set([
        { id: 'room-0001', kind: 'normal', date: D1, startTime: '15:00', durationMin: 120, homeStatus: 'ok' },
        { id: 'room-0002', kind: 'normal', date: D2, startTime: '09:30', durationMin: 60, homeStatus: 'ng' },
        { id: 'room-0003', kind: 'normal', date: PAST, startTime: '20:00', durationMin: 60 }
      ]);
      r = await run(page);
      s.note('2回目（時間を変えた）: ' + JSON.stringify(r));
      s.ok('増やさずに直す', r.足した, 0);
      s.ok('直したのは1件', r.直した, 1);
      let now = await mine(page);
      s.note('こちらの予定: ' + JSON.stringify(now));
      s.ok('ぜんぶで3件のまま', now.length, 3);
      s.yes('新しい時間になっている',
        now.some((x) => x.indexOf('15:00-17:00') >= 0));
      s.yes('前の時間は残っていない',
        !now.some((x) => x.indexOf('13:00-15:00') >= 0));

      /* ---- 在宅の可否が変わった ---- */
      room.set([
        { id: 'room-0001', kind: 'normal', date: D1, startTime: '15:00', durationMin: 120, homeStatus: 'ng' },
        { id: 'room-0002', kind: 'normal', date: D2, startTime: '09:30', durationMin: 60, homeStatus: 'ng' },
        { id: 'room-0003', kind: 'normal', date: PAST, startTime: '20:00', durationMin: 60 }
      ]);
      r = await run(page);
      s.note('3回目（在宅の可否を変えた）: ' + JSON.stringify(r));
      s.ok('ここも直す', r.直した, 1);
      now = await mine(page);
      s.yes('在宅不可に変わる',
        now.some((x) => x.indexOf('15:00-17:00') >= 0 && x.indexOf('在宅不可') >= 0));

      /* ---- 向こうで取り消された ---- */
      room.set([
        { id: 'room-0002', kind: 'normal', date: D2, startTime: '09:30', durationMin: 60, homeStatus: 'ng' },
        { id: 'room-0003', kind: 'normal', date: PAST, startTime: '20:00', durationMin: 60 }
      ]);
      r = await run(page);
      s.note('4回目（1件 取り消した）: ' + JSON.stringify(r));
      s.ok('取り消されたぶんを下ろす', r.下ろした, 1);
      now = await mine(page);
      s.note('こちらの予定: ' + JSON.stringify(now));
      s.ok('2件になる', now.length, 2);
      s.yes('下りたのは、取り消されたほう',
        !now.some((x) => x.indexOf('15:00-17:00') >= 0));

      /* ---- 過ぎた日は、向こうから消えても残す ---- */
      room.set([
        { id: 'room-0002', kind: 'normal', date: D2, startTime: '09:30', durationMin: 60, homeStatus: 'ng' }
      ]);
      r = await run(page);
      s.note('5回目（過ぎた日を消した）: ' + JSON.stringify(r));
      s.ok('過ぎた日は下ろさない', r.下ろした, 0);
      now = await mine(page);
      s.yes('過ぎた予定はそのまま残っている',
        now.some((x) => x.indexOf(PAST) >= 0));

      /* ---- 手で入れた予定には触らない ---- */
      const D3 = await page.evaluate((t) => window.DL.util.addDays(t, 8), T);
      await page.evaluate((d) => window.DL.store.addEvent({
        date: d, title: '歯医者', start: '11:00', end: '12:00'
      }), D3);
      room.set([
        { id: 'room-0002', kind: 'normal', date: D2, startTime: '09:30', durationMin: 60, homeStatus: 'ng' },
        { id: 'room-0009', kind: 'normal', date: D3, startTime: '11:00', durationMin: 60 }
      ]);
      r = await run(page);
      s.note('6回目（手で入れた予定と重なる）: ' + JSON.stringify(r));
      s.ok('重ねて入れない', r.足した, 0);
      s.ok('手で入れたぶんは直さない', r.直した, 0);
      s.yes('名前も変えない',
        (await mine(page)).some((x) => x.indexOf('歯医者') >= 0));

      // その予定が向こうから消えても、手で入れたものは下ろさない
      room.set([
        { id: 'room-0002', kind: 'normal', date: D2, startTime: '09:30', durationMin: 60, homeStatus: 'ng' }
      ]);
      r = await run(page);
      s.note('7回目（重なっていた向こうのぶんが消えた）: ' + JSON.stringify(r));
      s.ok('手で入れた予定は下ろさない', r.下ろした, 0);
      s.yes('歯医者は残っている',
        (await mine(page)).some((x) => x.indexOf('歯医者') >= 0));

      /* ---- 締切・イベントは、はじめから入れない ---- */
      room.set([
        { id: 'room-0002', kind: 'normal', date: D2, startTime: '09:30', durationMin: 60, homeStatus: 'ng' },
        { id: 'room-000x', kind: 'deadline', date: D3, startTime: '18:00', durationMin: 30 }
      ]);
      r = await run(page);
      s.ok('締切は入れない', r.足した, 0);

      /* ---- 備考 ----
         在宅の可否だけでなく、向こうの自由入力もメモへ入れる */
      const D5 = await page.evaluate((t) => window.DL.util.addDays(t, 7), T);
      const D6 = await page.evaluate((t) => window.DL.util.addDays(t, 9), T);
      room.set([
        { id: 'room-0101', kind: 'normal', date: D2, startTime: '13:00', durationMin: 60,
          homeStatus: 'ok', memo: '宅配は19時' },
        { id: 'room-0102', kind: 'normal', date: D5, startTime: '09:00', durationMin: 30,
          note: '清掃が入る' },
        { id: 'room-0103', kind: 'normal', date: D6, startTime: '20:00', durationMin: 30,
          title: '友人が泊まる' }
      ]);
      await run(page);
      const memos = await page.evaluate(() => window.DL.store.events()
        .filter((e) => e.title === 'ROOM RESERVE' && e.memo)
        .map((e) => e.memo).sort());
      s.note('入った備考: ' + JSON.stringify(memos));
      s.yes('在宅の可否と備考が並ぶ', memos.indexOf('在宅可能 / 宅配は19時') >= 0);
      s.yes('note で来たぶんも入る', memos.indexOf('清掃が入る') >= 0);
      s.yes('題に入っているぶんも備考として読む', memos.indexOf('友人が泊まる') >= 0);

      /* ---- 勤務は向こうを正とする ----
         向こうは人と共有の予定表で、勤務の出どころはあちら。
         こちらで決めてある日も、食い違っていれば向こうに合わせる */
      s.ok('こちらで決めてあっても、向こうに合わせる', await page.evaluate((d) => {
        const S = window.DL.store, R = window.DL.roomreserve;
        S.setDuty(d, 'office');
        const r = R.applyDuties({ [d]: 'remote' });
        return [S.duty(d), r.added.length, r.kept];
      }, D2), ['remote', 1, 0]);
      s.ok('同じなら触らない', await page.evaluate((d) => {
        const S = window.DL.store, R = window.DL.roomreserve;
        const r = R.applyDuties({ [d]: 'remote' });
        return [S.duty(d), r.added.length, r.kept];
      }, D2), ['remote', 0, 1]);
      s.yes('泊まりに変われば、案件の休みにもなる', await page.evaluate((d) => {
        const S = window.DL.store, R = window.DL.roomreserve;
        R.applyDuties({ [d]: 'stay' });
        return S.duty(d) === 'stay' && (S.settings.holidays || []).indexOf(d) >= 0;
      }, D2));
      s.yes('泊まりから変われば、その休みも戻す', await page.evaluate((d) => {
        const S = window.DL.store, R = window.DL.roomreserve;
        R.applyDuties({ [d]: 'office' });
        return S.duty(d) === 'office' && (S.settings.holidays || []).indexOf(d) < 0;
      }, D2));


      /* ---- 今日やることの1行 ----
         ROOM RESERVE のぶんは毎日いくつも並ぶので、
         「日常」の札をやめ、時間と備考を同じ行に詰めて2行に収める */
      await page.evaluate(() => {
        const S = window.DL.store, U = window.DL.util, T = U.today();
        S.addEvent({ date: T, title: 'ROOM RESERVE', start: '13:00', end: '15:00',
          memo: '在宅不可' });
        S.addEvent({ date: T, title: '歯医者', start: '10:00', end: '11:00',
          memo: '保険証を持っていく' });
      });
      await open(page, base, '#/home');

      /* 画面で実際に何行になっているかを測る。
         行の数は、字の上端がいくつあるかで数える（折り返しも拾える） */
      const look = (name) => page.evaluate((nm) => {
        const row = [...document.querySelectorAll('.home-plan')]
          .filter((n) => n.textContent.indexOf(nm) >= 0)[0];
        if (!row) return null;
        const main = row.querySelector('.row-main');
        const sub = row.querySelector('.row-sub');
        /* 行の数は、字のまん中の高さをまとめて数える。
           札（chip）には余白と枠があるので、上端だと同じ行でもずれる */
        const mids = [];
        [...main.querySelectorAll('*')].forEach((n) => {
          if (n.children.length || !n.textContent.trim()) return;
          const r = n.getBoundingClientRect();
          const mid = r.top + r.height / 2;
          if (!mids.some((m) => Math.abs(m - mid) < 7)) mids.push(mid);
        });
        const tops = mids;
        return {
          文: main.innerText.replace(/\n+/g, ' / '),
          行数: tops.length,
          日常: main.textContent.indexOf('日常') >= 0,
          備考の段落: !!row.querySelector('.ev-memo'),
          備考は時間と同じ行: [...sub.children].some((n) => n.textContent.indexOf('在宅') >= 0
            || n.textContent.indexOf('保険証') >= 0)
        };
      }, name);

      const rr = await look('ROOM RESERVE');
      s.note('ROOM RESERVE の行: ' + JSON.stringify(rr));
      s.yes('「日常」は出さない', !rr.日常);
      s.ok('見た目も2行', rr.行数, 2);
      s.yes('備考は時間と同じ行に入る', rr.備考は時間と同じ行);
      s.yes('備考の段落は作らない', !rr.備考の段落);

      /* 手で入れた予定は、これまでどおり（「日常」の札と、備考は別の行） */
      const own = await look('歯医者');
      s.note('手で入れた予定の行: ' + JSON.stringify(own));
      s.yes('「日常」は出したまま', own.日常);
      s.yes('備考は別の段落のまま', own.備考の段落);
      s.yes('そのぶん3行になる', own.行数 >= 3);

      /* ---- 見張りが拾ったものを、ホームに出す ----
         見に行くのは同期サーバーの役目なので、ここで確かめるのは
         「届いたものをホームに出せること」と「片づけられること」 */
      await page.evaluate(() => {
        window.DL.store.setRoomWatch({
          lastAt: new Date().toISOString(), lastOk: true, enabled: true,
          mail: true, mailReady: true, count: 3,
          changes: [
            { at: new Date().toISOString(), what: 'changed', date: '2026-11-02',
              line: '変更　2026-11-02 13:00〜15:00（在宅 なし → 不可）' },
            { at: new Date().toISOString(), what: 'added', date: '2026-11-05',
              line: '追加　2026-11-05 10:00〜11:00' }
          ]
        });
      });
      await open(page, base, '#/home');
      const txt = await page.locator('.alerts').innerText();
      s.note('ホームの知らせ: ' + txt.replace(/\n+/g, ' / '));
      s.yes('ホームに出る', txt.indexOf('ROOM RESERVE の予定が変わりました（2件）') >= 0);
      s.yes('いちばん新しいぶんの中身も添える', txt.indexOf('2026-11-02') >= 0);

      s.ok('押すと設定へ行く', await page.locator(
        '.alerts a[href="#/settings"]:has-text("ROOM RESERVE")').count(), 1);

      /* カレンダーへ入れてあるときは、押し先もカレンダーにする */
      await page.evaluate(() => {
        const S = window.DL.store;
        S.setRoomWatch(Object.assign({}, S.roomWatch(),
          { importedAt: new Date().toISOString() }));
      });
      await open(page, base, '#/home');
      s.yes('入れたことが書いてある',
        (await page.locator('.alerts').innerText()).indexOf('カレンダーに入れました') >= 0);
      s.ok('押すとカレンダーへ行く', await page.locator(
        '.alerts a[href="#/calendar"]:has-text("ROOM RESERVE")').count(), 1);

      /* ---- 重要な予定と同じで、チェックで消せる ---- */
      s.ok('チェックが付いている', await page.locator(
        '.alerts .plan-alert:has-text("ROOM RESERVE") .checkbtn').count(), 1);
      await page.locator('.alerts .plan-alert:has-text("ROOM RESERVE") .checkbtn').click();
      await page.waitForTimeout(500);
      s.ok('押すとホームから消える', await page.locator(
        '.alerts:has-text("ROOM RESERVE")').count(), 0);
      s.ok('控えからも消えている', await page.evaluate(
        () => window.DL.store.roomWatch().changes.length), 0);
      /* 消すのは知らせだけ。カレンダーに入ったぶんは残す */
      s.yes('カレンダーの予定までは消さない', await page.evaluate(
        () => window.DL.store.events().some((e) => e.title === 'ROOM RESERVE')));

      /* 開き直しても、出てこない */
      await open(page, base, '#/home');
      s.ok('開き直しても出ない', await page.locator(
        '.alerts:has-text("ROOM RESERVE")').count(), 0);

      s.ok('画面のエラー', errors, []);
    });
    return s;
  }
};
