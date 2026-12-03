/**
 * 献立を一品ずつ組む。
 *
 * これまでは主菜と副菜の2品に縛られていて、副菜を2つ並べられなかった。
 * 同じ役どころを何品でも足せるようにし（副菜1・副菜2…）、
 * 一品ずつ別々に考えてもらえるようにした。
 * さらに、一品ごとに材料と予算を決められるようにしてある。
 *
 * 見るのは6つ。
 *  ・同じ役どころが2つ以上並べば、番号が付くこと
 *  ・一品を足せること。名前の無い枠も消えずに残ること
 *  ・一品ごとの材料と予算をしまえること
 *  ・考えてもらうとき、その一品の材料と予算が向こうへ渡ること
 *  ・考えてもらった一品が、ほかの一品を巻き込まずに入れ替わること
 *  ・一品を外せること
 */
import { sheet, withPage, open, IPHONE } from '../lib/harness.mjs';

/** 主菜1品だけの献立を、今日に置く */
const seed = (page) => page.evaluate(() => {
  const S = window.DL.store, U = window.DL.util, T = U.today();
  S.updateSettings({ lifeBudget: 60000 });
  S.setMenu(T, {
    servings: 1, budget: 1500,
    meals: [{ slot: 'dinner', name: '生姜焼き定食', dishes: [
      { role: '主菜', name: '豚の生姜焼き', items: [{ name: '豚ロース', qty: '200g' }],
        seasonings: [{ name: 'しょうゆ', qty: '大さじ1' }], steps: ['焼く'] }
    ] }],
    shopping: [{ name: '豚ロース', qty: '200g', price: 400 }]
  });
  // 同期がつながっていることにする（考えてもらうボタンが出る条件）
  S.updateSync({ url: 'https://sync.test', token: 'test-token-0123456789abcdefghij', enabled: true });
  return T;
});

/** 夕食の折りたたみを開く。開いた・閉じたは覚えているので、閉じているときだけ押す */
const openMeal = async (page) => {
  const sum = page.locator('.mn-meal summary').first();
  if (!(await page.locator('.mn-meal').first().evaluate((n) => n.open))) await sum.click();
  await page.waitForTimeout(300);
};

/** いまの献立の、夕食の一品たち */
const dishes = (page) => page.evaluate(() => {
  const m = window.DL.store.getMenu(window.DL.util.today());
  const meal = (m.meals || []).filter((x) => x.slot === 'dinner')[0] || { dishes: [] };
  return (meal.dishes || []).map((d) => ({
    role: d.role, name: d.name, budget: d.budget,
    材料: (d.items || []).map((i) => i.name),
    呼び名: window.DL.menu.roleLabel(meal, d)
  }));
});

export default {
  name: '一品ずつ組む献立',
  async run({ base }) {
    const s = sheet('一品ずつ組む献立');
    await withPage(base, IPHONE, async (page, errors) => {
      /* 同期をつないだことにするので、向こうへの問い合わせは
         ぜんぶここで受け止める（外へは出ない） */
      await page.route(/sync\.test/, (route) => route.fulfill({
        status: 200, contentType: 'application/json', body: '{"exists":false,"rev":0}'
      }));
      await open(page, base);
      const today = await seed(page);

      /* ---- 役どころの呼び名 ---- */
      s.ok('1品だけなら、ただの「主菜」',
        (await dishes(page)).map((d) => d.呼び名), ['主菜']);

      s.ok('同じ役どころが2つ以上なら番号が付く', await page.evaluate(() => {
        const S = window.DL.store, U = window.DL.util, T = U.today();
        const m = S.getMenu(T);
        m.meals[0].dishes.push(
          { id: 'd2', role: '副菜', name: 'もやしのナムル', items: [], seasonings: [], steps: [] },
          { id: 'd3', role: '副菜', name: 'きのこのソテー', items: [], seasonings: [], steps: [] }
        );
        S.setMenu(T, m);
        const meal = S.getMenu(T).meals[0];
        return meal.dishes.map((d) => window.DL.menu.roleLabel(meal, d));
      }), ['主菜', '副菜1', '副菜2']);

      /* ---- 名前の無い枠も残る ---- */
      s.ok('名前の無い一品も、消されずに残る', await page.evaluate(() => {
        const S = window.DL.store, U = window.DL.util, T = U.today();
        const m = S.getMenu(T);
        m.meals[0].dishes.push({ id: 'd4', role: '汁物', name: '', items: [], seasonings: [], steps: [] });
        S.setMenu(T, m);
        return S.getMenu(T).meals[0].dishes.map((d) => d.role + ':' + (d.name || '—'));
      }), ['主菜:豚の生姜焼き', '副菜:もやしのナムル', '副菜:きのこのソテー', '汁物:—']);

      s.yes('一品ごとに見分けが付く（id を持つ）', await page.evaluate(() => {
        const ds = window.DL.store.getMenu(window.DL.util.today()).meals[0].dishes;
        const ids = ds.map((d) => d.id);
        return ids.every(Boolean) && new Set(ids).size === ids.length;
      }));

      /* ---- 画面：一品を足す ---- */
      await open(page, base, '#/day/' + today);
      await openMeal(page);
      s.ok('一品ぶんの札が4つ並ぶ', await page.locator('.mn-dish').count(), 4);
      s.yes('番号が画面にも出ている',
        (await page.locator('.mn-dishes').innerText()).indexOf('副菜2') >= 0);
      s.ok('まだ決まっていない枠は、そう出す',
        await page.locator('.mn-dish.empty').count(), 1);

      await page.locator('.mn-adddish').click();
      await page.waitForSelector('.sheet-title:has-text("一品を足す")');
      await page.locator('.sheet-body .preset:has-text("副菜")').click();
      await page.waitForTimeout(500);
      s.ok('足すと5品になる', (await dishes(page)).length, 5);
      s.ok('足したぶんは、その役どころの番号になる',
        (await dishes(page)).map((d) => d.呼び名),
        ['主菜', '副菜1', '副菜2', '汁物', '副菜3']);

      /* ---- 一品ごとの材料と予算 ---- */
      await open(page, base, '#/day/' + today);
      await openMeal(page);
      // 5品目（足したばかりの副菜3）の「材料と予算」を開く
      await page.locator('.mn-dish').nth(4).locator('.mn-redo:has-text("材料と予算")').click();
      await page.waitForSelector('.sheet-title:has-text("材料と予算")');
      s.yes('見出しに呼び名が入る',
        (await page.locator('.sheet-title').innerText()).indexOf('副菜3') >= 0);
      await page.locator('.sheet-body input[type=number]').fill('300');
      await page.locator('.sheet-body .btn:has-text("材料を足す")').click();
      await page.waitForTimeout(200);
      const row = page.locator('.sheet-body .tpl-row').first();
      await row.locator('input').nth(0).fill('もやし');
      await row.locator('input').nth(1).fill('1袋');
      await page.locator('.sheet-foot .btn:has-text("保存")').click();
      await page.waitForTimeout(500);

      const saved = (await dishes(page))[4];
      s.note('決めた一品: ' + JSON.stringify(saved));
      s.ok('予算がしまわれる', saved.budget, 300);
      s.ok('材料もしまわれる', saved.材料, ['もやし']);
      s.yes('名前が決まっていなくても、材料は画面に出る',
        (await page.locator('.mn-dish').nth(4).innerText()).indexOf('もやし') >= 0);
      s.yes('決めた予算も画面に出る',
        (await page.locator('.mn-dish').nth(4).innerText()).indexOf('300') >= 0);

      /* ---- 考えてもらうときに、向こうへ渡るもの ----
         画面のボタンから押して、向こうへの頼みを横取りして中を見る。
         返しは作りもの（外へは出ない） */
      let sentBody = null;
      await page.route(/\/v1\/menu\/dish/, (route) => {
        sentBody = JSON.parse(route.request().postData());
        route.fulfill({
          status: 200, contentType: 'application/json',
          body: JSON.stringify({ data: {
            dish: { role: '副菜', name: 'もやしのごま和え',
              items: [{ name: 'もやし', qty: '1袋' }], seasonings: [], steps: ['和える'] },
            shopping: [
              { name: '豚ロース', qty: '200g', price: 400 },
              { name: 'もやし', qty: '1袋', price: 40 }
            ],
            name: '生姜焼き定食'
          } })
        });
      });

      await openMeal(page);
      await page.locator('.mn-dish').nth(4).locator('.mn-redo:has-text("考えてもらう")').click();
      await page.waitForTimeout(900);

      s.note('送ったもの: ' + JSON.stringify({
        role: sentBody.role, old: sentBody.old, dishBudget: sentBody.dishBudget,
        use: sentBody.use, keep: sentBody.keep
      }));
      s.ok('その一品の役どころ', sentBody.role, '副菜');
      s.ok('まだ名前が無いので、出し直しではない', sentBody.old, '');
      s.ok('一品ごとの予算が渡る', sentBody.dishBudget, 300);
      s.yes('手で入れた材料が「使いたい食材」として渡る', sentBody.use.indexOf('もやし') >= 0);
      s.yes('名前の無い枠は「そのまま残す一品」に数えない',
        !sentBody.keep.some((k) => !k.name));
      s.ok('名前のある一品だけが、残るものとして渡る',
        sentBody.keep.map((k) => k.name).sort(),
        ['きのこのソテー', 'もやしのナムル', '豚の生姜焼き']);

      /* ---- 入れ替えは、その一品だけ ---- */
      const after = await dishes(page);
      s.note('考えてもらったあと: ' + JSON.stringify(after.map((d) => d.呼び名 + ':' + (d.name || '—'))));
      s.ok('その一品だけ名前が入る', after[4].name, 'もやしのごま和え');
      s.ok('ほかの一品は動かない', after.slice(0, 4).map((d) => d.name),
        ['豚の生姜焼き', 'もやしのナムル', 'きのこのソテー', '']);
      s.ok('手で決めた予算は引き継ぐ', after[4].budget, 300);

      /* ---- 一品を外す ---- */
      await open(page, base, '#/day/' + today);
      await openMeal(page);
      await page.locator('.mn-dish').nth(3).locator('.mn-redo:has-text("材料と予算")').click();
      await page.waitForSelector('.sheet-title:has-text("材料と予算")');
      await page.locator('.sheet-foot .btn:has-text("この一品を外す")').click();
      await page.locator('.sheet-foot .btn:has-text("外す")').last().click();
      await page.waitForTimeout(500);
      s.ok('外すと4品になる', (await dishes(page)).map((d) => d.呼び名),
        ['主菜', '副菜1', '副菜2', '副菜3']);

      /* ---- 料理の幅 ----
         同じ方向ばかり出るのを防ぐしかけ。
         一品ごとに方向（主役・作りかた・味）を控え、
         次に頼むときは最近出ていない方向から振る */
      s.ok('向こうが名乗った方向を控える', await page.evaluate(() => {
        const S = window.DL.store, U = window.DL.util, T = U.today();
        const m = S.getMenu(T);
        m.meals[0].dishes[0].base = '豚';
        m.meals[0].dishes[0].how = '炒める';
        m.meals[0].dishes[0].taste = 'みそ';
        // 選択肢に無い字は落とす
        m.meals[0].dishes[1].base = 'うなぎ';
        m.meals[0].dishes[1].how = '和える';
        S.setMenu(T, m);
        const d = S.getMenu(T).meals[0].dishes;
        return [d[0].base + '/' + d[0].how + '/' + d[0].taste,
          d[1].base + '/' + d[1].how];
      }), ['豚/炒める/みそ', '/和える']);

      s.ok('最近の方向を、よく出ている順に出す', await page.evaluate(() => {
        const S = window.DL.store, U = window.DL.util, T = U.today();
        // 鶏を3回、豚を1回。その他は数えない
        S.setMenu(U.addDays(T, 1), { servings: 1, budget: 1000,
          meals: [{ slot: 'dinner', name: 'a', dishes: [
            { role: '主菜', name: 'a1', base: '鶏', how: '焼く', taste: '塩' },
            { role: '副菜', name: 'a2', base: 'その他', how: '和える', taste: '酢' }
          ] }] });
        S.setMenu(U.addDays(T, 2), { servings: 1, budget: 1000,
          meals: [{ slot: 'dinner', name: 'b', dishes: [
            { role: '主菜', name: 'b1', base: '鶏', how: '焼く', taste: 'しょうゆ' }
          ] }] });
        S.setMenu(U.addDays(T, 3), { servings: 1, budget: 1000,
          meals: [{ slot: 'dinner', name: 'c', dishes: [
            { role: '主菜', name: 'c1', base: '鶏', how: '煮る', taste: 'しょうゆ' }
          ] }] });
        const a = S.recentAxes(21, 4);
        /* 同じ数のものどうしの前後は、どちらでもよい。
           ここで見たいのは「よく出ているものが入る」ことと
           「その他は数えない」ことだけ */
        return [a.base, a.how.indexOf('焼く') >= 0, a.base.indexOf('その他') < 0];
      }), [['鶏', '豚'], true, true]);

      s.yes('振るのは、最近出ていない方向から', await page.evaluate(() => {
        const M = window.DL.menu, S = window.DL.store;
        const recent = { base: ['鶏', '豚'], how: ['焼く', '炒める'], taste: ['しょうゆ'] };
        // 何度振っても、最近のぶんは出てこない
        for (let i = 0; i < 40; i++) {
          const d = M.rollDirection(recent);
          if (recent.base.indexOf(d.base) >= 0) return false;
          if (recent.how.indexOf(d.how) >= 0) return false;
          if (recent.taste.indexOf(d.taste) >= 0) return false;
          if (d.base === 'その他' || d.how === 'その他' || d.taste === 'その他') return false;
          if (S.DISH_BASE.indexOf(d.base) < 0) return false;
        }
        return true;
      }));

      s.yes('何度も振れば、ひとところに寄らない', await page.evaluate(() => {
        const M = window.DL.menu;
        const seen = {};
        for (let i = 0; i < 60; i++) seen[M.rollDirection({ base: [], how: [], taste: [] }).base] = true;
        // 主役は9通り（その他を除く）。60回振れば、半分以上は出るはず
        return Object.keys(seen).length >= 5;
      }));

      s.yes('全部出てしまっていても、振れる（止まらない）', await page.evaluate(() => {
        const M = window.DL.menu, S = window.DL.store;
        const d = M.rollDirection({
          base: S.DISH_BASE.slice(), how: S.DISH_HOW.slice(), taste: S.DISH_TASTE.slice()
        });
        return !!d.base && !!d.how && !!d.taste;
      }));

      s.ok('画面のエラー', errors, []);
    });
    return s;
  }
};
