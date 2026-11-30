/**
 * カレンダーの見た目。
 *
 * 試しに入れ替えたので、いちばん大事なのは「戻せること」。
 * 新しい見た目は body.cal-new が付いているあいだだけ効くようにしてある。
 * 設定で「前のまま」を選ぶとクラスが外れ、元の決まりだけが残る。
 */
import { sheet, withPage, open, IPHONE } from '../lib/harness.mjs';

/** 今日のマスの見え方を、いくつかの値で取る */
const todayLook = (page) => page.evaluate(() => {
  const cells = [].slice.call(document.querySelectorAll('.cal-cell'));
  const cell = document.querySelector('.cal-cell.today');
  if (!cell) return null;
  const n = cell.querySelector('.cal-n');
  const top = cell.querySelector('.cal-top');
  const cs = getComputedStyle(cell);
  // マスの枠は .cal-cell の疑似要素。日付の行に敷いていた帯は .cal-top の疑似要素
  const chip = getComputedStyle(top, '::before');
  const band = getComputedStyle(cell, '::before');
  /* 日付の色を見くらべる相手。日曜・土曜・祝日は赤や青で出すので、
     今日と同じ扱いの日（どれでもない日どうし、など）を選ぶ */
  const mark = (c) => (c.classList.contains('sun') ? 'sun' : c.classList.contains('sat') ? 'sat' : '');
  const mate = cells.filter((c) =>
    c !== cell && !c.classList.contains('out') && mark(c) === mark(cell))[0];
  return {
    マスの囲い: cs.borderTopWidth,
    今日の枠: band.content === 'none' ? '0px' : band.borderTopWidth,
    枠の四面: band.content === 'none' ? '0px' : [band.borderTopWidth, band.borderRightWidth,
      band.borderBottomWidth, band.borderLeftWidth].join('/'),
    かぶせの塗り: band.content === 'none' ? 'rgba(0, 0, 0, 0)' : band.backgroundColor,
    帯の塗り: chip.content === 'none' ? 'rgba(0, 0, 0, 0)' : chip.backgroundColor,
    日付の色: getComputedStyle(n).color,
    ふだんの日付の色: mate ? getComputedStyle(mate.querySelector('.cal-n')).color : ''
  };
});

export default {
  name: 'カレンダーの見た目',
  async run({ base }) {
    const s = sheet('カレンダーの見た目');
    await withPage(base, IPHONE, async (page, errors) => {
      await open(page, base);
      // 今日が入っている月を開く
      await open(page, base, '#/calendar');
      await page.waitForSelector('.cal-grid');

      s.yes('はじめは新しい見た目', await page.evaluate(() => document.body.classList.contains('cal-new')));
      s.ok('今日のマスがある', await page.locator('.cal-cell.today').count(), 1);

      await page.waitForTimeout(600);
      const now = await todayLook(page);
      s.note('今日のマス: ' + JSON.stringify(now));
      /* 示すのは枠だけ。塗りも、日付の帯も置かない。
         下地にもう色が付いている日に当たると濁るし、枠があれば十分分かる */
      s.yes('マスを太い枠で囲う（3px）', now && parseFloat(now.今日の枠) >= 3);
      s.ok('枠は四方すべてに付く', now && now.枠の四面, '3px/3px/3px/3px');
      s.ok('マスは塗らない', now && now.かぶせの塗り, 'rgba(0, 0, 0, 0)');
      s.ok('日付の行にも帯を敷かない', now && now.帯の塗り, 'rgba(0, 0, 0, 0)');
      s.ok('日付の字も、ふだんの色のまま',
        now && now.日付の色, now && now.ふだんの日付の色);

      /* 日付の右に、その日の働きかたを小さく添える。
         決めていない日は「休日」。今日の帯の中にも入る */
      await page.evaluate(() => {
        const S = window.DL.store, U = window.DL.util, T = U.today();
        /* 働きかたを置くのは、いま開いている月のうちの3日。
           「今日から+1,+2,+3」にすると、月末に走らせたとき来月へ落ちて
           マスに出ず、「決めた日」が1つも無くなってしまう */
        const p = T.split('-');
        const endDay = new Date(+p[0], +p[1], 0).getDate();
        const day = (n) => p[0] + '-' + p[1] + '-'
          + String(Math.min(endDay, Math.max(1, n))).padStart(2, '0');
        // 月末に近ければ手前へ寄せる（3日ぶんが別の日になるように）
        const base = +p[2] + 3 <= endDay ? +p[2] : Math.max(1, endDay - 3);
        S.setDuty(day(base + 1), 'office');
        S.setDuty(day(base + 2), 'remote');
        S.setDuty(day(base + 3), 'stay');
      });
      await open(page, base, '#/calendar');
      await page.waitForSelector('.cal-grid');
      const duties = await page.evaluate(() => {
        const out = {};
        document.querySelectorAll('.cal-cell').forEach((c) => {
          const n = c.querySelector('.cal-n'), d = c.querySelector('.cal-duty');
          if (n && d) out[c.getAttribute('href')] = d.textContent;
        });
        // 上で置いたのと同じ日を引く（月のうちに寄せてある）
        const T = window.DL.util.today();
        const p = T.split('-');
        const endDay = new Date(+p[0], +p[1], 0).getDate();
        const day = (n) => p[0] + '-' + p[1] + '-'
          + String(Math.min(endDay, Math.max(1, n))).padStart(2, '0');
        const base = +p[2] + 3 <= endDay ? +p[2] : Math.max(1, endDay - 3);
        return {
          出社: out['#/day/' + day(base + 1)], リモート: out['#/day/' + day(base + 2)],
          宿直: out['#/day/' + day(base + 3)], 指定なし: out['#/day/' + day(base - 1)],
          数: Object.keys(out).length,
          マスの数: document.querySelectorAll('.cal-cell').length
        };
      });
      s.note('働きかた: ' + JSON.stringify(duties));
      s.ok('出社は「出社」', duties.出社, '出社');
      s.ok('リモートワークは「リモート」', duties.リモート, 'リモート');
      s.ok('泊まり勤務は「宿直」', duties.宿直, '宿直');
      s.ok('指定なしは「休日」', duties.指定なし, '休日');
      s.ok('どのマスにも出る', duties.数, duties.マスの数);
      s.yes('決めていない日は、そのぶん薄くする（目立たせない）',
        await page.evaluate(() => {
          const f = document.querySelector('.cal-duty.free');
          const o = document.querySelector('.cal-duty:not(.free)');
          return !!f && !!o
            && parseFloat(getComputedStyle(f).opacity) < parseFloat(getComputedStyle(o).opacity);
        }));
      s.yes('今日のマスにも入っている',
        await page.evaluate(() => !!document.querySelector('.cal-cell.today .cal-top .cal-duty')));

      /* 上の「案件 / 日常」の切り替えボタンは置かない（下のタブで入れ替わる） */
      s.ok('上に切り替えのボタンは無い', await page.locator('.modebtn').count(), 0);
      s.ok('月ナビに＋は置かない', await page.locator('.monthnav .iconbtn[aria-label="予定を追加"]').count(), 0);

      /* 今日の曜日の見出しにも印が付く */
      s.ok('今日の曜日の見出しが1つだけ光る',
        await page.locator('.cal-hd.is-today').count(), 1);

      /* 今日のマスは、もう動かさない（点滅も、出てくるときのひと跳ねも無い）。
         枠だけ、ずっと濃いまま出しっぱなしにする */
      const still = await page.evaluate(() => {
        const cell = document.querySelector('.cal-cell.today');
        const top = cell.querySelector('.cal-top');
        const alpha = (col) => {
          const m = String(col).match(/[\d.]+/g) || [];
          return Number(m[3] === undefined ? 1 : m[3]);
        };
        return {
          今日の動き: document.getAnimations()
            .filter((x) => /^cal-today/.test(x.animationName || ''))
            .map((x) => x.animationName),
          枠の動き: getComputedStyle(cell, '::before').animationName,
          日付の行の動き: getComputedStyle(top).animationName,
          字の動き: getComputedStyle(cell.querySelector('.cal-n')).animationName,
          枠の濃さ: alpha(getComputedStyle(cell, '::before').borderTopColor)
        };
      });
      s.note('今日の見せかた: ' + JSON.stringify(still));
      s.ok('今日のマスで動いているものは無い', still.今日の動き, []);
      s.ok('枠は動かさない', still.枠の動き, 'none');
      s.ok('日付の行も動かさない', still.日付の行の動き, 'none');
      s.ok('字の色も動かさない', still.字の動き, 'none');
      s.yes('枠はずっと濃いまま', still.枠の濃さ > 0.9);

      /* 「動き：控える」では動かない */
      await page.evaluate(() => { window.DL.store.updateSettings({ calm: true }); window.DL.app.render(); });
      await page.waitForTimeout(300);
      s.ok('「動き：控える」では、今日のマスも動かない',
        await page.evaluate(() => window.document.getAnimations()
          .filter((a) => a.playState === 'running' && /^cal-today/.test(a.animationName || '')).length), 0);
      await page.evaluate(() => { window.DL.store.updateSettings({ calm: false }); window.DL.app.render(); });
      await page.waitForTimeout(200);

      /* 下地に色が付いている日（締切など）は、その上に青の塗りを重ねない。
         重ねると濁って、赤とも青ともつかない色になる */
      await page.evaluate(() => {
        const S = window.DL.store, U = window.DL.util, T = U.today();
        const pr = S.createProject({ name: '入稿するもの', category: 'manga', qty: 4,
          deadline: T, status: 'active' });
        const t = S.addTask(pr.id, { name: '入稿', unit: 'page', qty: 4 });
        S.updateTask(pr.id, t.id, { start: U.addDays(T, -2), end: T });
      });
      await open(page, base, '#/calendar');
      await page.waitForSelector('.cal-cell.today');
      const due = await page.evaluate(() => {
        const c = document.querySelector('.cal-cell.today');
        const bf = getComputedStyle(c, '::before');
        return {
          締切あり: c.classList.contains('has-due'),
          かぶせの塗り: bf.backgroundColor,
          かぶせの動き: bf.animationName,
          枠の太さ: bf.borderTopWidth
        };
      });
      s.note('今日＋締切: ' + JSON.stringify(due));
      s.yes('今日に締切が重なっている', due.締切あり);
      s.ok('青の塗りを重ねない', due.かぶせの塗り, 'rgba(0, 0, 0, 0)');
      s.ok('ここでも動かさない', due.かぶせの動き, 'none');
      s.ok('枠の太さは、どの日でも同じ', due.枠の太さ, '3px');

      /* ここが肝心。「前のまま」で、元の見た目に戻ること */
      await page.evaluate(() => { window.DL.store.updateSettings({ calSkin: 'classic' }); window.DL.app.render(); });
      await page.waitForTimeout(300);
      s.yes('「前のまま」でクラスが外れる',
        !(await page.evaluate(() => document.body.classList.contains('cal-new'))));
      const old = await todayLook(page);
      s.note('戻したあと: ' + JSON.stringify(old));
      s.yes('元どおり、今日は囲い線で示される', old && parseFloat(old.マスの囲い) <= 1.5);
      s.ok('今日の枠も消える', old && old.今日の枠, '0px');
      s.ok('曜日の見出しの印も消える（元の組みには無い飾り）',
        await page.evaluate(() => getComputedStyle(document.querySelector('.cal-hd.is-today')).borderBottomWidth), '0px');

      /* 戻す */
      await page.evaluate(() => { window.DL.store.updateSettings({ calSkin: 'new' }); window.DL.app.render(); });
      await page.waitForTimeout(200);
      s.yes('また新しい見た目に戻せる',
        await page.evaluate(() => document.body.classList.contains('cal-new')));

      s.ok('画面のエラー', errors, []);
    });

    /* 月名を押して、1つの券だけに絞る。
       カレンダーのタブを押すと、全部に戻る */
    await withPage(base, IPHONE, async (page, errors) => {
      await open(page, base);
      await page.evaluate(() => {
        const S = window.DL.store, U = window.DL.util, T = U.today();
        /* 券が2つ。どちらも「いま開いている月のマス目に出る日」にする。
           ただ T+12 などとすると、月末に近い日に走らせたとき来月へはみ出し、
           マス目に出ないまま落ちる（カレンダーは今日の月を開くので、
           はみ出したぶんは描かれない）。月の終わりで止めておく */
        const p = T.split('-');
        const endDay = new Date(+p[0], +p[1], 0).getDate();
        const inMonth = (n) => p[0] + '-' + p[1] + '-'
          + String(Math.min(endDay, +p[2] + n)).padStart(2, '0');
        S.createProject({
          kind: 'event', category: 'manga', title: '新刊',
          eventName: '冬の即売会', eventDate: inMonth(12),
          deadline: inMonth(4), startDate: T, qty: 8, status: 'active'
        });
        S.createProject({
          kind: 'work', category: 'illust', title: '表紙', client: 'B社',
          deadline: inMonth(6), startDate: T, qty: 4, status: 'active'
        });
      });
      await open(page, base, '#/calendar');
      await page.waitForSelector('.cal-grid');

      /* マスに出るのは印の文字（入稿・納品・イベント名）。
         冬の即売会の券は「入稿」と「冬の即売会」、B社の券は「納品」 */
      const names = () => page.$$eval('.cal-grid .cal-line .nm', (ns) => ns.map((n) => n.textContent));
      const before = await names();
      s.note('絞る前: ' + Array.from(new Set(before)).join(' / '));
      s.yes('両方の券の予定が出ている',
        before.some((x) => /冬の即売会/.test(x)) && before.some((x) => /納品/.test(x)));

      /* 月名を押すと、券の一覧が出る */
      await page.click('.monthlabel');
      await page.waitForSelector('.sheet-title:has-text("カレンダーに出すもの")');
      s.yes('「すべての案件」が選ばれている',
        (await page.locator('.sheet-body .row.on:has-text("すべての案件")').count()) === 1);
      s.yes('券が2つ並ぶ', (await page.locator('.sheet-body .row').count()) === 3);

      await page.click('.sheet-body .row:has-text("冬の即売会")');
      await page.waitForTimeout(500);
      const after = await names();
      s.note('絞ったあと: ' + Array.from(new Set(after)).join(' / '));
      s.yes('選んだ券の予定だけになる',
        after.some((x) => /冬の即売会/.test(x)) && !after.some((x) => /納品/.test(x)));
      s.ok('絞っていることが画面に出る',
        await page.locator('.cal-focus').count(), 1);

      /* カレンダーのタブを押すと、全部に戻る */
      await page.click('.tab[data-tab="calendar"]');
      await page.waitForTimeout(500);
      const back = await names();
      s.note('タブを押したあと: ' + Array.from(new Set(back)).join(' / '));
      s.yes('全部の案件に戻る',
        back.some((x) => /冬の即売会/.test(x)) && back.some((x) => /納品/.test(x)));
      s.ok('絞りの帯も消える', await page.locator('.cal-focus').count(), 0);

      /* 絞りが無ければ、タブはこれまでどおり案件と日常を切り替える */
      await page.click('.tab[data-tab="calendar"]');
      await page.waitForTimeout(400);
      s.yes('絞りが無いときは、日常のカレンダーに切り替わる',
        await page.evaluate(() => window.DL.store.calMode() === 'life'));
      await page.click('.tab[data-tab="calendar"]');
      await page.waitForTimeout(400);
      s.yes('もう一度で案件に戻る',
        await page.evaluate(() => window.DL.store.calMode() !== 'life'));

      /* 絞ったまま券を消しても、画面が壊れない */
      await page.click('.monthlabel');
      await page.waitForSelector('.sheet-body .row:has-text("B社")');
      await page.click('.sheet-body .row:has-text("B社")');
      await page.waitForTimeout(400);
      await page.evaluate(() => {
        const S = window.DL.store;
        const t = S.tickets().filter((x) => x.name === 'B社')[0];
        if (t) S.removeTicket(t.id);
      });
      await open(page, base, '#/calendar');
      await page.waitForSelector('.cal-grid');
      s.ok('消された券を指していたら、絞りは外れる',
        await page.locator('.cal-focus').count(), 0);

      s.ok('画面のエラー（絞り込み）', errors, []);
    });

    /* 日常のカレンダー。予定はひとつずつ細い四角で囲み、色は左端の縦線で示す。
       入りきらない名前は、切れる端をぼかすだけ（流さない） */
    await withPage(base, IPHONE, async (page, errors) => {
      await open(page, base);
      await page.evaluate(() => {
        const S = window.DL.store, U = window.DL.util, T = U.today();
        // 色を決め打ちにして、塗りと字の色を確かめられるようにする
        S.addEvent({ date: T, title: '歯医者', color: '#111827' });          // 暗い色
        S.addEvent({ date: T, title: '合同誌の打ち合わせと原稿の受け渡し（渋谷）',
          color: '#fde047' });                                               // 明るい色
        S.setCalMode('life');
      });
      await open(page, base, '#/calendar');
      await page.waitForSelector('.cal-page.cal-life .cal-grid');

      const boxes = await page.evaluate(() => {
        const out = [];
        document.querySelectorAll('.cal-page.cal-life .cal-cell.today .cal-line:not(.hol)')
          .forEach((n) => {
            const cs = getComputedStyle(n);
            const bar = n.querySelector(':scope > i');
            out.push({
              名: n.textContent,
              囲い: [cs.borderTopWidth, cs.borderRightWidth,
                cs.borderBottomWidth, cs.borderLeftWidth].join('/'),
              角: cs.borderTopLeftRadius,
              塗り: cs.backgroundColor,
              縦線: bar ? getComputedStyle(bar).backgroundColor : ''
            });
          });
        return out;
      });
      s.note('予定の行: ' + JSON.stringify(boxes));
      s.yes('四面すべてに細い囲い線がある',
        boxes.length === 2
        && boxes.every((x) => x.囲い.split('/').every((w) => parseFloat(w) >= 1)));
      s.yes('角は少し落ちている（四角の囲いに見える）',
        boxes.every((x) => parseFloat(x.角) > 0));
      s.ok('中は塗らない（勤務の色をそのまま透かすため）',
        boxes.map((x) => x.塗り), ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)']);
      s.yes('色は左端の縦線が受け持つ',
        boxes.some((x) => x.縦線 === 'rgb(17, 24, 39)')
        && boxes.some((x) => x.縦線 === 'rgb(253, 224, 71)'));

      /* 入りきらない名前は、切れる端をぼかして「まだ続く」と見せるだけ。
         字を流して全文を出すのは、1画面でいくつも動いてうるさかったのでやめた。
         全文はその日の画面で読む */
      const blur = await page.evaluate(() => {
        const out = [];
        document.querySelectorAll('.cal-page.cal-life .cal-cell.today .cal-line:not(.hol) .nm')
          .forEach((n) => out.push({
            名: n.textContent,
            ぼかし: getComputedStyle(n).maskImage !== 'none',
            動き: getComputedStyle(n).animationName
          }));
        return out;
      });
      s.note('端のぼかし: ' + JSON.stringify(blur));
      s.yes('はみ出す行だけ端をぼかす',
        blur.some((x) => /合同誌/.test(x.名) && x.ぼかし)
        && blur.some((x) => x.名 === '歯医者' && !x.ぼかし));
      s.ok('名前は動かさない', blur.map((x) => x.動き), ['none', 'none']);
      s.ok('流すための入れ子は、もう作らない',
        await page.locator('.cal-page.cal-life .cal-line .nmi').count(), 0);
      s.ok('予定の行で動いているものは無い',
        await page.evaluate(() => window.document.getAnimations()
          .filter((a) => a.effect && a.effect.target && a.effect.target.closest
            && a.effect.target.closest('.cal-line'))
          .map((a) => a.animationName)), []);

      await page.evaluate(() => {
        window.DL.store.updateSettings({ calm: false });
        window.DL.store.setCalMode('work');
      });

      s.ok('画面のエラー（日常のカレンダー）', errors, []);
    });
    return s;
  }
};
