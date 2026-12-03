/* 今日あと使える金額から、自炊の献立を考えてもらう。

   鍵はアプリ側に持たない。Worker の secret にだけ置いてあり、
   こちらは「この予算で考えて」と頼んで JSON を受け取るだけ。
   （レシート読み取りや名刺と同じ道） */
(function (DL) {
  'use strict';
  var U = DL.util, S = DL.store;

  var SLOTS = [
    { value: 'breakfast', label: '朝食' },
    { value: 'lunch', label: '昼食' },
    { value: 'dinner', label: '夕飯' }
  ];
  var SLOT_LABEL = { breakfast: '朝食', lunch: '昼食', dinner: '夕飯' };

  /* 料理の系統。選ばなければ指定なし（向こうの好きにしてもらう） */
  var GENRES = [
    { value: 'washoku', label: '和食' },
    { value: 'yoshoku', label: '洋食' },
    { value: 'chuka', label: '中華' }
  ];
  var GENRE_LABEL = { washoku: '和食', yoshoku: '洋食', chuka: '中華' };

  function conf() { return S.syncSettings ? S.syncSettings() : (S.settings.sync || {}); }
  function base() { return String(conf().url || '').replace(/\/+$/, ''); }

  /** 頼める状態か（同期の接続先が入っているか） */
  function ready() { return !!(base() && conf().token); }

  function reason(status, body) {
    var k = body && body.error;
    if (status === 401) return '合鍵が違います';
    if (k === 'no_api_key') {
      return 'サーバー側に OpenAI の鍵がありません。Worker に OPENAI_API_KEY を入れてください';
    }
    if (k === 'no_budget') return '今日の予算が決まっていません';
    if (k === 'no_menu_webhook') {
      return 'Worker に DISCORD_MENU_WEBHOOK がありません（sync/setup.sh で入れられます）';
    }
    if (k === 'discord_error') return 'Discord が断りました（' + (body.status || '') + '）';
    if (k === 'empty') return '送るものがありません';
    if (k === 'no_slots') return 'どの食事にするか選んでください';
    if (k === 'no_role') return 'この一品は主菜・副菜のどちらか分からないので、出し直せません';
    if (k === 'openai_error') return 'OpenAI が断りました：' + (body.message || '');
    if (k === 'openai_unreachable') return 'OpenAI につながりませんでした';
    if (k === 'openai_empty') return 'OpenAI が中身を返しませんでした';
    if (k === 'not_json') return '返事が JSON になっていません';
    if (status === 404) {
      return 'サーバー側が未対応です。Cloudflare の Worker を最新にして deploy し直してください';
    }
    return 'サーバーが応答しませんでした（' + status + '）';
  }

  /**
   * できた献立を Discord のチャンネルへ送る。
   * @param {object} m 献立
   * @param {string} [date]
   */
  function send(m, date) {
    if (!ready()) {
      return Promise.reject(new Error('同期の接続先が未設定です。設定から先につないでください'));
    }
    return fetch(base() + '/v1/menu/send', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + conf().token,
        'content-type': 'application/json'
      },
      body: JSON.stringify({ menu: m, date: U.isISO(date) ? date : U.today() })
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (b) {
        if (!res.ok) throw new Error(reason(res.status, b));
        return b;
      });
    }, function () {
      throw new Error('通信できませんでした');
    });
  }

  /**
   * 一品ごとの食材（items）を割り出してもらう。
   *
   * 前に作った献立には、一品ごとの食材が入っていないものがある。
   * そのままだと「どの買い物がどの一品のためか」が分からず、
   * 一品を入れ替えても前の食材が買い物に残ってしまう。
   * 料理の名前・調味料・作りかたから数え直してもらう。献立そのものは変えない。
   *
   * @param {Array} dishes [{name, role, seasonings, steps}]
   * @param {object} [o] {servings}
   * @returns {Promise<object>} {料理の名前: [{name, qty, price}]}
   */
  function fillItems(dishes, o) {
    o = o || {};
    var list = (dishes || []).filter(function (d) { return d && d.name; }).slice(0, 8);
    if (!list.length) return Promise.resolve({});
    if (!ready()) return Promise.reject(new Error('同期の接続先が未設定です'));

    return fetch(base() + '/v1/menu/items', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + conf().token,
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        dishes: list.map(function (d) {
          return {
            name: d.name, role: d.role || '',
            seasonings: (d.seasonings || []).slice(0, 12),
            steps: (d.steps || []).slice(0, 6)
          };
        }),
        servings: U.num(o.servings, 1) === 2 ? 2 : 1,
        pantry: S.pantry().map(function (x) { return x.name; }).filter(Boolean).slice(0, 60),
        prices: S.priceList(60)
      })
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (b) {
        if (!res.ok) throw new Error(reason(res.status, b));
        var out = {};
        (((b.data || {}).dishes) || []).forEach(function (d) {
          if (!d || !d.name) return;
          out[d.name] = (d.items || []).map(function (it) {
            return {
              name: String(it.name || '').trim().slice(0, 40),
              qty: String(it.qty || '').trim().slice(0, 24),
              // 控えてある値段があれば、見当よりそちらを使う
              price: S.priceOf(it.name) || Math.max(0, Math.round(U.num(it.price, 0)))
            };
          }).filter(function (it) { return it.name; });
        });
        return out;
      });
    }, function () { throw new Error('通信できませんでした'); });
  }

  /**
   * その日の買い物を、いまのレシピに要るものだけにする。
   *
   * 食材の分からない一品（items の無い一品）があると、どの買い物が
   * どの一品のためのものか分からず、要らなくなったものを下ろせない。
   * そこを先に数え直してから、買い物を組み直す。
   *
   * @param {string} date
   * @returns {Promise<{ok, filled, dropped, added}>}
   *   filled … 数え直した一品の数／dropped … 下ろした品／added … 足した品
   */
  function tidy(date) {
    var m = S.getMenu(date);
    if (!m) return Promise.resolve({ ok: false, filled: 0, dropped: [], added: [] });

    var dishes = [];
    (m.meals || []).forEach(function (x) {
      (x.dishes || []).forEach(function (d) { if (d.name) dishes.push(d); });
    });
    var blind = dishes.filter(function (d) { return !(d.items || []).length; });

    var fill = (blind.length && ready())
      ? fillItems(blind, { servings: m.servings }).catch(function () { return {}; })
      : Promise.resolve({});

    return fill.then(function (got) {
      var next = U.clone(m);
      var filled = 0;
      (next.meals || []).forEach(function (x) {
        (x.dishes || []).forEach(function (d) {
          if ((d.items || []).length) return;
          if ((got[d.name] || []).length) { d.items = got[d.name]; filled++; }
        });
      });
      var was = (m.shopping || []).map(function (x) { return x.name; });
      var out = S.syncMenuShopping(next);
      var now = (out.shopping || []).map(function (x) { return x.name; });
      S.setMenu(date, out);
      return {
        ok: true, filled: filled,
        dropped: was.filter(function (n) { return now.indexOf(n) < 0; }),
        added: now.filter(function (n) { return was.indexOf(n) < 0; })
      };
    });
  }

  /**
   * その一品の呼び名。同じ役どころが2つ以上並んでいれば番号を振る
   * （副菜1・副菜2…）。1つだけなら、ただの「副菜」。
   * @param {object} meal その食事
   * @param {object} d その一品
   */
  function roleLabel(meal, d) {
    var role = (d && d.role) || '';
    if (!role) return '';
    var same = ((meal && meal.dishes) || []).filter(function (x) { return x.role === role; });
    if (same.length < 2) return role;
    var i = same.indexOf(d);
    return role + (i < 0 ? '' : String(i + 1));
  }

  /* 作りたいもの。料理の名前そのもの。[{name, role}] にそろえる */
  var WANT_ROLES = ['主菜', '副菜'];

  function wantOf(list) {
    return (Array.isArray(list) ? list : []).slice(0, 4).map(function (w) {
      return {
        name: String((w && w.name) || '').trim().slice(0, 40),
        role: WANT_ROLES.indexOf(String(w && w.role)) >= 0 ? String(w.role) : ''
      };
    }).filter(function (w) { return w.name; });
  }

  /** ['breakfast','dinner'] → '朝食・夕飯' */
  function slotsJa(slots) {
    return (slots || []).map(function (s) { return SLOT_LABEL[s] || s; }).join('・');
  }

  /**
   * 買ったときの値段を控えてある品は、その額に置き換える。
   * 向こうの値段はあくまで見当なので、実際に払った額のほうが正しい。
   * @param {object} x 買うもの1点（その場で書き替える）
   * @returns {boolean} 置き替えたか
   */
  function useKnownPrice(x) {
    if (!x || !x.name) return false;
    var known = S.priceOf(x.name);
    if (!known || known === U.num(x.price, 0)) return false;
    x.price = known;
    return true;
  }

  /**
   * 家にある調味料が買い物に混ざっていたら外す。
   *
   * 頼むときに「家にあるものは入れないで」と伝えてはいるが、
   * 呼び方が違う（ごま油／胡麻油）と、そのまま入ってくることがある。
   * 期限の切れたものは買い直すので、外さない。
   *
   * @param {object} data 向こうから来た中身（その場で書き替える）
   * @param {object} match 向こうが突き合わせた呼び方
   * @param {string} [date]
   * @returns {Array} 外した品の名前
   */
  function dropOwned(data, match, date) {
    if (!data || !Array.isArray(data.shopping)) return [];
    var find = matcher({ match: match || {} });
    var out = [];
    data.shopping = data.shopping.filter(function (x) {
      var own = find(x && x.name);
      if (!own || S.foodExpired(own, date)) return true;
      out.push(x.name);
      return false;
    });
    // 外したぶん、合計も下がる
    data.total = data.shopping.reduce(function (n, x) { return n + U.num(x.price, 0); }, 0);
    return out;
  }

  /* いまの季節。旬のものを使ってもらう手がかり */
  function season(date) {
    var m = U.num(String(date || U.today()).slice(5, 7), 0);
    if (m >= 3 && m <= 5) return '春';
    if (m >= 6 && m <= 8) return '夏';
    if (m >= 9 && m <= 11) return '秋';
    return '冬';
  }

  /**
   * 献立を頼むときに渡す「家にある食材」。
   *
   * 冷蔵庫の食材だけを渡し、作り置きは渡さない。
   * 献立は「これから作るもの」を決める場なので、もう料理になっているものを
   * 混ぜると、献立に出来合いが並ぶ。作り置きは冷蔵庫の画面で
   * 「早く食べるもの」として別に出している。
   *
   * 期限の切れたものは食べないので外す。切れそうなものから先に渡す。
   */
  function haveFood(date) {
    var d = U.isISO(date) ? date : U.today();
    return S.fridge().filter(function (x) {
      return x.name && !S.foodExpired(x, d);
    }).sort(function (a, b) {
      // 期限の近いものから。期限の無いものは後ろ
      if (!a.until !== !b.until) return a.until ? -1 : 1;
      return U.cmp(a.until || '', b.until || '');
    }).slice(0, 12).map(function (x) {
      return { name: x.name, qty: S.foodQty(x), until: x.until };
    });
  }

  /**
   * 献立を考えてもらう。
   * @param {object} o {budget, slots:['breakfast','lunch','dinner'], servings:1|2,
   *   genre:'washoku'|'yoshoku'|'chuka'|''（空は指定なし）, avoid:[名前], date,
   *   use:[使いたい食材]（複数可。入れると必ずそれを使った献立になる）,
   *   variety:true で「何日かぶんのうちの1日」として、似たものを避けてもらう}
   * @returns {Promise<object>} 正規化した献立
   */
  function suggest(o) {
    o = o || {};
    if (!ready()) {
      return Promise.reject(new Error('同期の接続先が未設定です。設定から先につないでください'));
    }
    var budget = Math.max(0, Math.round(U.num(o.budget, 0)));
    if (!budget) return Promise.reject(new Error('今日の予算が決まっていません'));
    // 押した順ではなく、1日の順（朝→昼→夕）にそろえる
    var order = ['breakfast', 'lunch', 'dinner'];
    var slots = order.filter(function (s) { return (o.slots || []).indexOf(s) >= 0; });
    if (!slots.length) return Promise.reject(new Error('どの食事にするか選んでください'));

    return fetch(base() + '/v1/menu', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + conf().token,
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        budget: budget,
        slots: slots,
        servings: U.num(o.servings, 1) === 2 ? 2 : 1,
        // 選んでいなければ送らない（向こうで指定なしになる）
        genre: GENRE_LABEL[o.genre] ? o.genre : '',
        // 何日かぶんをまとめて作っているとき。似たものが並ばないようにしてもらう
        variety: !!o.variety,
        /* 同じものばかり出ないよう、最近のぶんを渡す。
           星2以下を付けたものも、あまり出さないほうへ寄せる */
        /* 最近出した料理。窓が狭いと、ひと回りして同じものが戻ってくるので
           広めに渡す（トークンは増えるが、幅のほうが要る） */
        avoid: (o.avoid || []).concat(S.recentMenuNames(60, 120)).slice(0, 120),
        // 最近どの方向ばかりか。これら以外から選んでもらう
        recentAxes: S.recentAxes(AXIS_DAYS, AXIS_TOP),
        // 今回の方向。こちらで振って渡す
        direction: o.direction || rollDirection(),
        // 使いたい食材。入れてあれば、必ずそれを主にした献立にしてもらう
        use: (o.use || []).slice(0, 8),
        /* 作りたいもの（料理そのもの）。[{name, role}]。
           role を指してあればその役どころに、空なら向こうに任せる。
           指していない役どころは、これまでどおり予算の中で考えてもらう */
        want: wantOf(o.want),
        disliked: S.dislikedDishes(20),
        // 前に作ったときのメモ。同じ料理が来たら活かしてもらう
        notes: S.dishHints(24),
        // 冷蔵庫の食材は先に使いたいので渡す（作り置きは渡さない）
        have: haveFood(o.date),
        // 家にある調味料の名前。献立を作ったあとに、呼び方を突き合わせるためだけに使う
        pantry: S.pantry().map(function (x) { return x.name; }).filter(Boolean).slice(0, 60),
        season: season(o.date),
        // 実際に払った値段の控え。いつも行く店の値段に寄せてもらう
        prices: S.priceList(60)
      })
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (b) {
        // こちらは選んでいるのに向こうが「選ばれていない」と言うのは、
        // Worker が古くてその食事を知らないとき（朝食を足す前のもの）
        if (!res.ok && b && b.error === 'no_slots') {
          throw new Error('サーバー側が ' + slotsJa(slots)
            + ' に未対応です。Cloudflare の Worker を新しくして deploy し直してください');
        }
        if (!res.ok) throw new Error(reason(res.status, b));
        // 家にある調味料が混ざっていたら、買い物から外す
        var owned = dropOwned(b.data, b.match, o.date);
        // 控えてある値段があるものは、見当ではなくそちらを使う
        if (b.data && Array.isArray(b.data.shopping)) b.data.shopping.forEach(useKnownPrice);
        var m = S.normalizeMenu(Object.assign({}, b.data, {
          servings: U.num(o.servings, 1), budget: budget,
          // 呼び方の突き合わせ。この献立と一緒に残す
          match: b.match || {}
        }));
        if (!m.meals.length) throw new Error('献立を組み立てられませんでした');
        // 家にあるので買い物から外したもの（下書きのあいだだけ断りを出す）
        m.dropped = owned;
        // 頼んだのに返ってこなかった食事。古い Worker は知らない食事を黙って落とす
        var got = m.meals.map(function (x) { return x.slot; });
        m.missingSlots = slots.filter(function (s) { return got.indexOf(s) < 0; });
        return m;
      });
    }, function () {
      throw new Error('通信できませんでした');
    });
  }

  /**
   * 献立のうち、一品だけ別のものに出し直してもらう。
   *
   * 献立をまるごと考え直すと、気に入っていた主菜まで変わってしまう。
   * 主菜だけ・副菜だけ差し替えられるように、その一品ぶんだけ頼む。
   * 買い物は献立ぜんぶぶんを組み直してもらう（そのまま残る一品のぶんも含めて）。
   *
   * @param {object} o {menu 献立, slot, dish 出し直す一品, genre, budget, date}
   * @returns {Promise<object>} {dish, shopping, note, match}
   */
  /* ---------------- 今回の方向 ----------------

     「毎回ちがう方向で」と頼むだけでは、向こうは前回を知らないので
     結局いつもの一皿に寄る。そこで方向をこちらで振ってから渡す。

     振り方は「最近出ていないものから、でたらめに1つ」。
     最近のぶんを外すので、ひと回りするまで同じ方向は戻ってこない。 */

  /* 最近の方向を見るときの、さかのぼる日数と、1軸あたりの数 */
  var AXIS_DAYS = 21;
  var AXIS_TOP = 4;

  function pick(list) {
    return list.length ? list[Math.floor(Math.random() * list.length)] : '';
  }

  /** その軸で、最近出ていないものから1つ。全部出ていたら、全部から1つ */
  function freshOne(all, used) {
    var left = all.filter(function (x) {
      return x !== 'その他' && (used || []).indexOf(x) < 0;
    });
    return pick(left.length ? left : all.filter(function (x) { return x !== 'その他'; }));
  }

  /**
   * 今回の方向を振る。
   * @param {object} [recent] S.recentAxes() の返り。無ければ自分で引く
   * @returns {{base:string, how:string, taste:string}}
   */
  function rollDirection(recent) {
    var r = recent || S.recentAxes(AXIS_DAYS, AXIS_TOP);
    return {
      base: freshOne(S.DISH_BASE, r.base),
      how: freshOne(S.DISH_HOW, r.how),
      taste: freshOne(S.DISH_TASTE, r.taste)
    };
  }

  /* その一品に使ってもらう食材。手で入れた材料が先、献立ぜんぶのぶんは後ろ */
  function dishUse(d, use) {
    var out = [];
    var add = function (n) {
      n = String(n == null ? '' : n).trim();
      if (n && out.indexOf(n) < 0) out.push(n);
    };
    ((d && d.items) || []).forEach(function (it) { add(it && it.name); });
    (use || []).forEach(add);
    return out;
  }

  /* 残る一品の方向を、「最近のぶん」に足す。
     同じ食事の中で、主役や味が重なるのを避けるため */
  function withKeep(recent, others) {
    var out = {
      base: (recent.base || []).slice(),
      how: (recent.how || []).slice(),
      taste: (recent.taste || []).slice()
    };
    (others || []).forEach(function (x) {
      ['base', 'how', 'taste'].forEach(function (k) {
        if (x[k] && out[k].indexOf(x[k]) < 0) out[k].push(x[k]);
      });
    });
    return out;
  }

  function suggestDish(o) {
    o = o || {};
    if (!ready()) {
      return Promise.reject(new Error('同期の接続先が未設定です。設定から先につないでください'));
    }
    var m = o.menu || {};
    var d = o.dish || {};
    if (!d.role) {
      return Promise.reject(new Error('この一品は役どころが決まっていないので、考えてもらえません'));
    }
    var budget = Math.max(0, Math.round(U.num(o.budget || m.budget, 0)));
    if (!budget) return Promise.reject(new Error('予算が決まっていません'));

    // 同じ食事のうち、そのまま残す一品。食材や味が重ならないようにしてもらう
    var meal = (m.meals || []).filter(function (x) { return x.slot === o.slot; })[0]
      || { dishes: [] };
    /* 名前の無い一品（まだ考えていない枠）は、残る一品には数えない。
       「そのまま残します」と伝えても向こうには分からないため */
    var others = (meal.dishes || []).filter(function (x) { return x !== d && x.name; });
    var keep = others.map(function (x) { return { role: x.role, name: x.name }; });
    /* 残る一品で使っている食材。こちらでは使わせない。
       主菜で鶏もも肉を使っているのに副菜でも鶏もも肉、では
       同じ皿が2つ並んだようになるし、買う量も読めなくなる */
    var keepItems = [];
    others.forEach(function (x) {
      (x.items || []).forEach(function (it) {
        var n = String((it && it.name) || '').trim();
        if (n && keepItems.indexOf(n) < 0) keepItems.push(n);
      });
    });

    return fetch(base() + '/v1/menu/dish', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + conf().token,
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        budget: budget,
        slot: o.slot,
        role: d.role,
        old: d.name,
        keep: keep,
        keepItems: keepItems.slice(0, 24),
        // いまの買い物リスト。残る一品のぶんは、この値段のまま残してもらう
        shopping: (m.shopping || []).map(function (x) {
          return { name: x.name, qty: x.qty, price: x.price };
        }),
        servings: U.num(m.servings, 1) === 2 ? 2 : 1,
        genre: GENRE_LABEL[o.genre] ? o.genre : '',
        // いま出ている一品と、最近の献立は避ける
        avoid: [d.name].concat(S.recentMenuNames(60, 120)).slice(0, 120),
        recentAxes: S.recentAxes(AXIS_DAYS, AXIS_TOP),
        /* 今回の方向。同じ食事に残る一品と重ならないよう、
           そちらの方向も「最近のぶん」として足してから振る */
        direction: o.direction || rollDirection(withKeep(S.recentAxes(AXIS_DAYS, AXIS_TOP), others)),
        /* 使いたい食材。献立ぜんぶに言ってあるぶんと、
           その一品に手で入れてある材料を合わせて渡す
           （一品に材料を入れてあれば、それを使った料理になる） */
        use: dishUse(d, o.use).slice(0, 10),
        // その一品だけの予算。0 なら決めていない（献立ぜんぶの予算で考える）
        dishBudget: Math.max(0, Math.round(U.num(d.budget, 0))),
        want: wantOf(o.want),
        disliked: S.dislikedDishes(20),
        notes: S.dishHints(24),
        have: haveFood(o.date),
        pantry: S.pantry().map(function (x) { return x.name; }).filter(Boolean).slice(0, 60),
        season: season(o.date),
        prices: S.priceList(60)
      })
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (b) {
        if (!res.ok) throw new Error(reason(res.status, b));
        var data = b.data || {};
        // 家にある調味料が混ざっていたら、買い物から外す
        var owned = dropOwned(data, b.match, o.date);
        // 控えてある値段があるものは、見当ではなくそちらを使う
        if (Array.isArray(data.shopping)) data.shopping.forEach(useKnownPrice);
        var dish = S.normalizeDish(data.dish);
        if (!dish.name) throw new Error('一品を組み立てられませんでした');
        return {
          dish: dish,
          // 差し替えたあとの、その食事の呼び名
          name: String(data.name || '').trim().slice(0, 60),
          dropped: owned,
          shopping: Array.isArray(data.shopping) ? data.shopping : null,
          note: String(data.note || ''),
          match: b.match || {}
        };
      });
    }, function () {
      throw new Error('通信できませんでした');
    });
  }

  /* ---- 家にある調味料と、献立で使う調味料の突き合わせ ----

     呼び方は献立ごとにぶれる（しょうゆ／醤油、油／サラダ油）ので、
     よくある言い換えだけまとめて、同じものとして数える。 */

  var SAME = [
    ['しょうゆ', '醤油', 'しょう油', '濃口しょうゆ', '薄口しょうゆ'],
    ['みそ', '味噌', 'みそ（合わせ）', '合わせみそ'],
    ['砂糖', 'さとう', '上白糖', 'グラニュー糖'],
    ['塩', 'しお', '食塩', '粗塩'],
    ['こしょう', '胡椒', 'コショウ', '黒こしょう', 'ブラックペッパー'],
    ['みりん', '味醂', 'みりん風調味料'],
    ['酒', '料理酒', '日本酒', '清酒'],
    ['酢', 'お酢', '米酢', '穀物酢'],
    ['ごま油', '胡麻油'],
    ['オリーブオイル', 'オリーブ油'],
    ['サラダ油', '食用油', '植物油', '油'],
    ['だしの素', '和風だし', '顆粒だし', 'ほんだし', 'だし']
  ];
  // 長い言い方から先に当てる（「ごま油」を「油」と取り違えないため）
  var WORDS = [];
  SAME.forEach(function (g) {
    g.forEach(function (w) { WORDS.push({ w: w, to: g[0] }); });
  });
  WORDS.sort(function (a, b) { return b.w.length - a.w.length; });

  /** 突き合わせ用の呼び名にそろえる */
  function key(name) {
    var n = String(name || '').replace(/[\s　]/g, '');
    for (var i = 0; i < WORDS.length; i++) {
      if (n === WORDS[i].w || n.indexOf(WORDS[i].w) >= 0) return WORDS[i].to;
    }
    return n;
  }

  /* 家にある調味料を、呼び名ごとに1つにまとめる（期限の遠いほうを残す） */
  function pantryMap() {
    var map = {};
    S.pantry().forEach(function (x) {
      var k = key(x.name);
      var cur = map[k];
      if (!cur) { map[k] = x; return; }
      // 期限を決めていないものがいちばん強い
      if (!x.until) map[k] = x;
      else if (cur.until && U.cmp(x.until, cur.until) > 0) map[k] = x;
    });
    return map;
  }

  /**
   * その献立の調味料を、家にあるものと結ぶ役。
   *
   * 献立を作ったときに OpenAI が突き合わせた組（m.match）をまず見る。
   * 「しょうが(チューブ)＝おろししょうが」のような言い換えは、ここで拾える。
   * 組が無いもの（作ったあとに登録した調味料など）は、こちらの言い換え表で当てる。
   *
   * @returns {function(string): object|null} 調味料の名前 → 家にあるもの
   */
  function matcher(m) {
    var map = pantryMap();
    var byName = {};
    S.pantry().forEach(function (x) { byName[plain(x.name)] = x; });
    var pairs = (m && m.match) || {};

    return function (name) {
      var paired = pairs[name];
      if (paired) {
        var own = byName[plain(paired)] || map[key(paired)];
        if (own) return own;
      }
      // 突き合わせが無い・相手が消えている場合は、こちらで当てる
      return byName[plain(name)] || map[key(name)] || null;
    };
  }

  function plain(s) { return String(s || '').replace(/[\s　]/g, ''); }

  /**
   * その調味料が家にあるか
   * @param {function} [find] matcher() で作ったもの
   * @returns {'ok'|'none'|'expired'}
   */
  function seasoningState(name, date, find) {
    var own = (find || matcher(null))(name);
    if (!own) return 'none';
    return S.foodExpired(own, date) ? 'expired' : 'ok';
  }

  /**
   * 献立で使う調味料のうち、買い足すもの。
   * 家に無いものと、期限の切れたもの。どちらも予算には数えない。
   * @returns {Array} [{name, qty, state:'none'|'expired', tag}]
   */
  function extras(m, date) {
    var find = matcher(m);
    var seen = {}, out = [];
    ((m && m.meals) || []).forEach(function (meal) {
      (meal.dishes || []).forEach(function (d) {
        (d.seasonings || []).forEach(function (s) {
          var own = find(s.name);
          // 同じものを二度は出さない。家にあるものは家の呼び名でまとめる
          var k = own ? 'have:' + own.id : 'none:' + key(s.name);
          if (seen[k]) return;
          seen[k] = true;
          if (own && !S.foodExpired(own, date)) return;
          out.push({
            name: (own && own.name) || s.name,
            qty: own ? S.foodQty(own) : (s.qty || ''),
            state: own ? 'expired' : 'none',
            tag: own ? '期限切れ' : '家にない'
          });
        });
      });
    });
    return out;
  }

  /** その献立の呼び名を並べたもの（「別のを出す」で避けるため） */
  function namesOf(m) {
    return ((m && m.meals) || []).map(function (x) { return x.name; })
      .filter(function (s) { return s; });
  }

  /** '昼食・夕飯' */
  function slotsLabel(m) {
    return ((m && m.meals) || []).map(function (x) { return SLOT_LABEL[x.slot] || ''; })
      .filter(Boolean).join('・');
  }

  DL.menu = {
    SLOTS: SLOTS, SLOT_LABEL: SLOT_LABEL,
    GENRES: GENRES, GENRE_LABEL: GENRE_LABEL,
    ready: ready, suggest: suggest, suggestDish: suggestDish, send: send, namesOf: namesOf,
    roleLabel: roleLabel, dishUse: dishUse,
    rollDirection: rollDirection, AXIS_DAYS: AXIS_DAYS, AXIS_TOP: AXIS_TOP,
    slotsLabel: slotsLabel, slotsJa: slotsJa, useKnownPrice: useKnownPrice,
    season: season,
    extras: extras, seasoningState: seasoningState, matcher: matcher, pantryMap: pantryMap,
    haveFood: haveFood,
    dropOwned: dropOwned,
    key: key, wantOf: wantOf,
    fillItems: fillItems, tidy: tidy
  };
})(window.DL);
