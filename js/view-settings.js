/* 設定 */
(function (DL) {
  'use strict';
  var U = DL.util, ui = DL.ui, S = DL.store, sc = DL.schedule, el = U.el;

  function render(root) {
    var s = S.settings;
    var age = S.backupAgeDays();       // ファイルへ書き出してからの日数
    var wrap = el('div', { class: 'page settings-page' });
    // 項目が増えて縦に長いので、ジャンルごとにたたんでおく。
    // at は「いま書き込んでいるジャンルの中身」を指す
    var at = wrap;
    function genre(title, sub) { return openGroup(wrap, title, sub); }

    at = genre('作業と表示', '締切の見かた・天気・タスクのひな型・準備のプリセット');

    /* ---- 稼働設定 ---- */
    at.appendChild(ui.section('作業の設定'));

    at.appendChild(el('div', { class: 'card' }, [
      ui.field('締切前の予備日', numInput(s.bufferDays, function (v) { S.updateSettings({ bufferDays: v }); })),
      ui.field('締切が近いと知らせる日数', numInput(s.warnDays, function (v) { S.updateSettings({ warnDays: v }); })),
      ui.field('1日の作業量の上限', numInput(s.dailyLimit, function (v) { S.updateSettings({ dailyLimit: v }); })),
      ui.field('週のはじまり', ui.segmented(
        [{ value: '0', label: '日曜' }, { value: '1', label: '月曜' }],
        String(s.weekStart), function (v) { S.updateSettings({ weekStart: U.num(v, 0) }); }
      )),
      /* 円グラフの予定名の並べ方。混んでくると重なるので囲う置き方を既定にしたが、
         前の見た目のほうが好みなら戻せるようにしておく */
      ui.field('円グラフの予定名', ui.segmented(
        [{ value: 'around', label: '円を囲う' }, { value: 'radial', label: 'これまで通り' }],
        s.pieLabels === 'radial' ? 'radial' : 'around',
        function (v) { S.updateSettings({ pieLabels: v }); DL.app.render(); }
      )),
      /* カードの組み。左端に色の帯を立てるのをやめ、上辺にバーを通す組みにした。
         前の見た目のほうが好みなら、ここで戻せる */
      ui.field('カードの見た目', ui.segmented(
        [{ value: 'bar', label: 'バー' }, { value: 'classic', label: '前のまま' }],
        s.cardSkin === 'classic' ? 'classic' : 'bar',
        function (v) { S.updateSettings({ cardSkin: v }); DL.app.render(); }
      )),
      /* カレンダーの見た目。試しに入れ替えたので、合わなければ戻せるようにしておく。
         この端末だけの設定（同期には持ち出さない） */
      ui.field('カレンダーの見た目', ui.segmented(
        [{ value: 'new', label: '新しい' }, { value: 'classic', label: '前のまま' }],
        s.calSkin === 'classic' ? 'classic' : 'new',
        function (v) { S.updateSettings({ calSkin: v }); DL.app.render(); }
      ), 'この端末だけ。今日のマスを目立たせ、マスの囲いを細い罫にします'),
      /* 飾りの動きは、開いてしばらくで自分から止まるようにしてある。
         それでも電池が気になるときは、はじめから出さないようにできるし、
         逆に止めずに回し続けることもできる。
         この端末だけの設定（同期には持ち出さない） */
      ui.field('動き', ui.segmented(
        [{ value: 'on', label: 'ふつう' },
          { value: 'loop', label: '止めない' },
          { value: 'calm', label: '控える' }],
        s.calm ? 'calm' : (s.loopFx ? 'loop' : 'on'),
        function (v) {
          S.updateSettings({ calm: v === 'calm', loopFx: v === 'loop' });
          DL.app.render();
        }
      ), 'この端末だけ。「ふつう」は何周かで自分から止まります。'
        + '「止めない」は開いているあいだ回し続け（電池を使います）、'
        + '「控える」は飾りの動きも背景の網点も出しません')
    ]));

    /* 休業日はカレンダーの日別画面から指定する（ここには置かない） */

    /* ---- 天気 ---- */
    at.appendChild(ui.section('天気', DL.weather.place()
      ? el('span', { class: 'muted small', text: DL.weather.place().name || '登録済み' }) : null));
    at.appendChild(weatherCard());

    /* ---- テンプレート ---- */
    at.appendChild(ui.section('基本タスクのテンプレート',
      S.taskTemplates().length
        ? el('span', { class: 'muted small', text: '自分のぶん ' + S.taskTemplates().length + '件' })
        : null));
    at.appendChild(tplCard());

    /* ---- 1日の予定のプリセット ---- */
    /* 勤務を選んだ日に、睡眠・通勤・仕事の帯をまとめて入れるひな型。
       日別の画面の「プリセット」からも選べる。中身はここで直す */
    at.appendChild(ui.section('1日の予定のプリセット',
      el('span', { class: 'muted small', text: S.dayPresets().length + '件' })));
    at.appendChild(dayPresetCard());

    /* ---- 準備のプリセット ---- */
    /* チケットの「準備」から、まとめて呼び出すもの。中身はここで直す */
    at.appendChild(ui.section('準備のプリセット',
      el('span', { class: 'muted small', text: S.prepSets().length + '件' })));
    at.appendChild(prepSetCard());

    at = genre('名義とお金まわり', '書類の発行元・取引先・買ったものの分類');

    /* ---- 名義 ---- */
    at.appendChild(ui.section('名義（見積書・請求書・領収書の発行元）',
      el('a', { class: 'link', href: '#/sales', text: '売上' })));
    var issuerBox = el('div', { class: 'card' });
    var list = S.issuers();
    if (!list.length) {
      issuerBox.appendChild(el('p', { class: 'muted small', text: '書類の発行元です。まだありません。' }));
    }
    list.forEach(function (x) {
      var isDefault = S.settings.defaultIssuerId === x.id;
      issuerBox.appendChild(el('div', { class: 'issuer-row' }, [
        el('button', { class: 'tpl-summary', onclick: function () { DL.forms.issuerSheet(x.id); } }, [
          el('div', { class: 'issuer-main' }, [
            el('span', { class: 'scope-dot big', style: { background: S.issuerColor(x.id) } }),
            x.logo ? el('img', { class: 'issuer-logo', src: x.logo, alt: '' }) : null,
            el('div', {}, [
              el('strong', {}, [el('span', { text: x.name || '(名称未設定)' }), isDefault ? ui.chip('既定', 'ok') : null]),
              el('div', { class: 'muted small', text: [x.ownerName, x.address].filter(Boolean).join('　') || '住所未設定' })
            ])
          ]),
          el('span', { class: 'chev' }, ui.icon('chevronRight', 16))
        ]),
        isDefault ? null : ui.btn('既定にする', 'ghost tiny', function () {
          S.updateSettings({ defaultIssuerId: x.id });
          ui.toast('既定の名義にしました');
        })
      ]));
    });
    issuerBox.appendChild(ui.btn('名義を追加', 'ghost full', function () { DL.forms.issuerSheet(null); }, 'plus'));
    at.appendChild(issuerBox);

    /* ---- 取引先 ---- */
    at.appendChild(ui.section('取引先', el('span', { class: 'muted small', text: S.clients().length + '件' })));
    var clientBox = el('div', { class: 'card' });
    if (!S.clients().length) {
      clientBox.appendChild(el('p', { class: 'muted small', text: 'まだありません。' }));
    }
    S.clients().slice().sort(function (a, b) { return U.cmp(a.name, b.name); }).forEach(function (c) {
      var docs = S.clientDocs(c.id);
      var sum = DL.docs.sales(docs);
      clientBox.appendChild(el('button', { class: 'tpl-summary', onclick: function () { DL.forms.clientSheet(c.id); } }, [
        el('div', {}, [
          el('strong', {}, [ui.icon('client', 16), el('span', { text: c.name })]),
          el('div', { class: 'row-sub' }, [
            ui.chip(S.clientProjects(c.id).length + '件の案件', 'ghosty'),
            sum.count ? ui.chip('売上 ' + DL.docs.yen(sum.total), 'soft') : null,
            sum.unpaid ? ui.chip('未入金 ' + DL.docs.yen(sum.unpaid), 'warn') : null
          ]),
          c.address ? el('div', { class: 'muted small', text: c.address }) : null
        ]),
        el('span', { class: 'chev' }, ui.icon('chevronRight', 16))
      ]));
    });
    clientBox.appendChild(ui.btn('取引先を追加', 'ghost full', function () { DL.forms.clientSheet(null); }, 'plus'));
    at.appendChild(clientBox);

    /* ---- 顧客管理の鍵 ---- */
    at.appendChild(ui.section('顧客管理', el('span', { class: 'muted small',
      text: DL.crm.hasPass() ? '合言葉あり' : '合言葉なし' })));
    at.appendChild(crmCard());

    /* ---- 分類（買ったものに付ける札） ---- */
    /* ---- 経理の科目 ---- */
    at.appendChild(ui.section('経理の科目',
      el('a', { class: 'link', href: '#/books', text: '経理' })));
    at.appendChild(catCard());

    at.appendChild(ui.section('買ったものの分類',
      el('a', { class: 'link', href: '#/books', text: '経理' })));
    at.appendChild(tagCard());

    at = genre('つなぐ・受け取る', '同期・通知・発注フォーム・FANBOX');

    /* ---- 同期 ---- */
    at.appendChild(ui.section('PC・iPhone の同期',
      DL.sync.active() ? ui.chip('有効', 'ok') : ui.chip('未接続', 'ghosty')));
    at.appendChild(syncCard(s));

    /* ---- 通知 ---- */
    at.appendChild(ui.section('通知',
      DL.notify.settings().enabled ? ui.chip('この端末で受け取る', 'ok') : ui.chip('切', 'ghosty')));
    at.appendChild(notifyCard());

    /* ---- 発注フォーム ---- */
    at.appendChild(ui.section('発注フォーム',
      DL.orders.unread() ? ui.chip(DL.orders.unread() + '件の未確認', 'warn') : null));
    at.appendChild(orderCard());

    /* ---- イベント当日用サイト ---- */
    at.appendChild(ui.section('イベント当日用サイト',
      DL.eventsite.ready() ? ui.chip('使えます', 'ok') : null));
    at.appendChild(eventSiteCard());

    /* ---- ROOM RESERVE の取り込み ---- */
    at.appendChild(ui.section('ROOM RESERVE の取り込み',
      DL.roomreserve.ready() ? ui.chip('使えます', 'ok') : null));
    at.appendChild(roomCard());

    /* ---- FANBOX の取り込み ---- */
    at.appendChild(ui.section('FANBOX の取り込み',
      DL.fanbox.inbox() ? ui.chip('届いています', 'ok') : null));
    at.appendChild(fanboxCard());

    at = genre('控えとデータ', 'バックアップ・書き出し・読み込み');

    /* ---- 自動バックアップ ---- */
    at.appendChild(ui.section('自動バックアップ'));
    var autoChk = el('input', { type: 'checkbox', class: 'check', checked: !!s.autoBackup });
    autoChk.addEventListener('change', function () { S.updateSettings({ autoBackup: autoChk.checked }); });
    var backupCard = el('div', { class: 'card' }, [
      el('label', { class: 'row-check' }, [autoChk, el('span', { text: '1日1回、端末内に自動で控えを取る' })]),
      el('span', { class: 'field-hint', text: '日付が変わったあと、最初にアプリを開いたときに取ります。' }),
      ui.field('残す世代数', numInput(s.autoBackupKeep, function (v) {
        S.updateSettings({ autoBackupKeep: v }); S.pruneBackups(v);
      })),
      el('div', { class: 'info-row' }, [
        el('span', { class: 'info-k', text: '最後の自動バックアップ' }),
        el('span', { class: 'info-v', text: U.isISO(s.lastAutoBackupAt) ? U.fmtYMDW(s.lastAutoBackupAt) : 'まだありません' })
      ]),
      el('div', { class: 'info-row' }, [
        el('span', { class: 'info-k', text: '保存場所' }),
        el('span', { class: 'info-v', id: 'dbState', text: '確認中…' })
      ])
    ]);
    at.appendChild(backupCard);
    at.appendChild(el('div', { class: 'card actions' }, [
      ui.btn('いますぐ控えを取る', 'ghost', function () {
        S.makeBackup('manual', '手動').then(function (r) {
          ui.toast(r ? '控えを取りました' : 'この環境では保存できませんでした', r ? '' : 'danger');
          DL.app.render();
        });
      }, 'backup'),
      ui.btn('控えの一覧から戻す', 'ghost', function () { backupListSheet(); }, 'refresh')
    ]));

    DL.db.usable().then(function (ok) {
      var n = U.$('#dbState');
      if (!n) return;
      n.textContent = ok ? 'この端末の IndexedDB' : 'IndexedDB が使えないため控えを取れません';
      if (!ok) return;
      return DL.db.usage().then(function (u) {
        if (!u || !u.quota) return;
        n.textContent = 'この端末の IndexedDB（' + mb(u.used) + ' / ' + mb(u.quota) + '）';
      });
    });

    /* ---- iCloud へ書き出す ---- */
    at.appendChild(ui.section('iCloud への書き出し'));
    at.appendChild(el('div', { class: 'card' }, [
      ui.btn('iCloud に書き出す', 'primary full', function () { exportToFile(); }, 'cloud'),
      ui.btn('保存先を選んで書き出す', 'ghost full', function () { shareToFile(); }, 'arrowUp'),

      el('div', { class: 'info-row' }, [
        el('span', { class: 'info-k', text: '最後の書き出し' }),
        el('span', { class: 'info-v', text: age === null ? 'まだ書き出していません' : U.fmtYMD(s.lastBackupAt) + '（' + (age === 0 ? '今日' : age + '日前') + '）' })
      ])
    ]));

    /* ---- データ ---- */
    at.appendChild(ui.section('データ'));
    var file = el('input', {
      type: 'file', accept: '.json,.gz,.enc,application/json,application/gzip',
      style: { display: 'none' }
    });
    file.addEventListener('change', function () {
      var f = file.files[0];
      if (!f) return;
      file.value = '';
      // Discord に送っているものは gzip や暗号のことがあるので、そこも開ける
      DL.backup.readFile(f, askBackupPass).then(function (text) {
        importSheet(text);
      }).catch(function (e) {
        if (String(e.message) !== 'やめました') ui.toast(e.message, 'danger');
      });
    });

    at.appendChild(el('div', { class: 'card actions' }, [
      ui.btn('バックアップを書き出す（JSON）', 'ghost', function () { exportToFile(); }, 'arrowDown'),
      ui.btn('バックアップを読み込む', 'ghost', function () { file.click(); }, 'arrowUp'),
      ui.btn('Discord への夜のバックアップ', 'ghost', function () { discordSheet(); }, 'cloud'),
      ui.btn('カレンダー用ファイル（.ics）', 'ghost', function () { icsSheet(); }, 'calendar'),
      ui.btn('サンプルデータを追加', 'ghost', function () {
        S.seedSample(); ui.toast('サンプルを追加しました');
      }, 'plus'),
      ui.btn('すべて削除', 'danger', function () {
        ui.confirm('すべての案件と設定を削除します。削除前の状態は控えとして残るので、「控えの一覧から戻す」で呼び戻せます。', { danger: true, okText: '削除' }).then(function (ok) {
          if (!ok) return;
          S.clearAll(); ui.toast('削除しました');
        });
      }, 'trash'),
      file
    ]));

    /* ---- 保存領域 ---- */
    at.appendChild(el('div', { class: 'card info' }, [
      el('div', { class: 'info-row' }, [
        el('span', { class: 'info-k', text: '保存領域' }),
        el('span', { class: 'info-v', id: 'persistState', text: '確認中…' })
      ])
    ]));
    S.requestPersistence().then(function (ok) {
      var n = U.$('#persistState');
      if (!n) return;
      n.textContent = ok === true ? 'このアプリのデータは消えにくい設定になっています'
        : ok === false ? '空き容量が減ると消される可能性があります。こまめにバックアップしてください'
        : 'この環境では確認できません。こまめにバックアップしてください';
    });

    at = genre('このアプリについて', '');

    /* ---- 情報 ---- */
    at.appendChild(ui.section('このアプリについて'));
    /* 版は2台で見比べるためのもの。片方だけ古いままだと、
       新しくした側で入れたもの（ロゴなど）が出ないことがある */
    var swVer = el('span', { text: '…' });
    if (window.caches && caches.keys) {
      caches.keys().then(function (ks) {
        var hit = ks.filter(function (k) { return /^shimekiri-v\d+$/.test(k); })[0];
        swVer.textContent = hit ? hit.replace('shimekiri-', '') : '（無し）';
      }).catch(function () { swVer.textContent = '（不明）'; });
    } else {
      swVer.textContent = '（不明）';
    }
    at.appendChild(el('div', { class: 'card info' }, [
      el('p', { class: 'muted small', text: '案件数：' + S.projects().length + '　取引先：' + S.clients().length + '件' }),
      el('p', { class: 'muted small' }, [
        el('span', { text: 'この端末の版：' + (DL.VERSION || '不明') + '　控えの版：' }), swVer
      ]),
      el('p', { class: 'muted small', text: '2台で版が違うときは、古いほうを開き直してください（画面を下に引いて読み込み直す）' })
    ]));

    root.appendChild(wrap);
  }


  /* ---------------- 通知 ---------------- */

  /* FANBOX のページから送るための、ブックマークレットの作り方 */
  /* ---------------- 1日の予定のプリセット ---------------- */

  function dayPresetCard() {
    var box = el('div', { class: 'card' });
    var list = S.dayPresets();
    if (!list.length) {
      box.appendChild(el('p', { class: 'muted small',
        text: 'まだありません。日別の画面の「プリセット」から入れられます。' }));
    }
    list.forEach(function (p) {
      box.appendChild(el('button', {
        type: 'button', class: 'tpl-summary', onclick: function () { dayPresetSheet(p); }
      }, [
        el('div', {}, [
          el('strong', {}, [
            el('span', { text: p.name }),
            p.duty ? ui.chip(S.dutyLabel(p.duty), 'soft') : null
          ]),
          el('div', { class: 'muted small',
            text: DL.timeblocks.presetTextOf(p.id) || 'まだ中身がありません' })
        ]),
        el('span', { class: 'chev' }, ui.icon('chevronRight', 16))
      ]));
    });
    if (list.length < S.DAY_PRESET_MAX) {
      box.appendChild(ui.btn('プリセットを作る', 'ghost full',
        function () { dayPresetSheet(null); }, 'plus'));
    }
    return box;
  }

  /* ひな型の中身を直す。帯は「名前・始まり・終わり」だけ。
     時刻は 8:00 / 830 / 33:45（翌9:45）のどれでも読む */
  function dayPresetSheet(p) {
    var T = DL.timeblocks;
    var isNew = !p;
    var x = p ? U.clone(p) : { name: '', duty: '', blocks: [] };
    var seeded = !isNew && S.DAY_PRESET_SEED.some(function (o) { return o.id === x.id; });
    var nameIn = ui.input({ value: x.name || '', maxlength: 40, placeholder: '例）在宅で描く日' });
    var dutySel = ui.select([{ value: '', label: '結びつけない' }]
      .concat(S.DUTIES.map(function (d) { return { value: d.value, label: d.label }; })), x.duty || '');
    var blocks = (x.blocks || []).map(function (b) {
      return { label: b.label, start: b.start, end: b.end };
    });
    var list = el('div', { class: 'tpl-edit' });
    var close;

    function render() {
      U.clear(list);
      blocks.forEach(function (b, i) {
        var name = ui.input({ value: b.label, maxlength: 20, placeholder: '例）仕事' });
        var from = ui.input({ value: T.fmt(b.start), inputmode: 'numeric', placeholder: '8:00' });
        var to = ui.input({ value: T.fmt(b.end), inputmode: 'numeric', placeholder: '16:30' });
        name.addEventListener('input', function () { b.label = name.value; });
        from.addEventListener('change', function () {
          var v = T.parse(from.value);
          if (v === null) { from.value = T.fmt(b.start); return; }
          b.start = v; from.value = T.fmt(v);
        });
        to.addEventListener('change', function () {
          var v = T.parse(to.value);
          if (v === null) { to.value = T.fmt(b.end); return; }
          b.end = v; to.value = T.fmt(v);
        });
        list.appendChild(el('div', { class: 'tpl-row' }, [
          name,
          el('div', { class: 'grid3' }, [
            from, to,
            el('div', { class: 'row-end' }, [
              el('button', { class: 'iconbtn small', text: '↑', onclick: function () {
                if (i > 0) { var t = blocks[i - 1]; blocks[i - 1] = blocks[i]; blocks[i] = t; render(); }
              } }),
              el('button', { class: 'iconbtn small', text: '↓', onclick: function () {
                if (i < blocks.length - 1) { var t = blocks[i + 1]; blocks[i + 1] = blocks[i]; blocks[i] = t; render(); }
              } }),
              el('button', { class: 'iconbtn small danger', 'aria-label': '削除',
                onclick: function () { blocks.splice(i, 1); render(); } }, ui.icon('close', 16))
            ])
          ]),
          /* よく使う名前は押すだけで入る（色もその名前から決まる） */
          el('div', { class: 'presets' }, T.labels().map(function (k) {
            return el('button', {
              type: 'button', class: 'preset', text: k.label,
              style: { borderColor: k.color },
              onclick: function () { b.label = k.label; name.value = k.label; }
            });
          }))
        ]));
      });
      // 足すときは、いちばん後ろの終わりから1時間ぶん
      list.appendChild(ui.btn('時間を足す', 'ghost full', function () {
        var last = blocks.length ? blocks[blocks.length - 1].end : 480;
        blocks.push({ label: '仕事', start: last, end: Math.min(S.BLOCK_MAX, last + 60) });
        render();
      }, 'plus'));
    }
    render();

    var body = el('div', { class: 'form' }, [
      ui.field('名前', nameIn),
      ui.field('この勤務の日に出す', dutySel,
        '結びつけると、その勤務を選んだ日に「入れますか」と聞きます'),
      el('p', { class: 'muted small',
        text: '時刻は 8:00 / 830 / 33:45（翌9:45）のどれでも書けます。'
          + '夜勤のように翌日へまたぐぶんは、24時を足した数で書きます' }),
      list,
      seeded ? ui.btn('初期設定に戻す', 'ghost full', function () {
        var seed = S.DAY_PRESET_SEED.filter(function (o) { return o.id === x.id; })[0];
        blocks.length = 0;
        U.clone(seed.blocks).forEach(function (b) { blocks.push(b); });
        nameIn.value = seed.name;
        dutySel.value = seed.duty;
        render();
      }) : null
    ]);

    var actions = [ui.btn('キャンセル', 'ghost', function () { close(); })];
    if (!isNew) {
      actions.push(ui.btn('削除', 'ghost danger', function () {
        ui.confirm('「' + x.name + '」を削除します。すでに入れてある日の予定はそのままです。',
          { danger: true, okText: '削除' }).then(function (ok) {
          if (!ok) return;
          S.removeDayPreset(x.id);
          close(); DL.app.render(); ui.toast('削除しました');
        });
      }));
    }
    actions.push(ui.btn('保存', 'primary', function () {
      var name = nameIn.value.trim();
      if (!name) { ui.toast('名前を入れてください', 'warn'); return; }
      var ok = blocks.filter(function (b) {
        return String(b.label || '').trim() && b.end > b.start;
      });
      if (!ok.length) { ui.toast('時間を1つ以上入れてください', 'warn'); return; }
      if (ok.length < blocks.length) {
        ui.toast('終わりが始まりより前の行は、落として保存します', 'warn');
      }
      if (!S.putDayPreset({ id: x.id, name: name, duty: dutySel.value, blocks: blocks, at: x.at })) {
        ui.toast('プリセットはこれ以上作れません', 'warn'); return;
      }
      close(); DL.app.render(); ui.toast('保存しました');
    }));

    close = ui.sheet({
      title: isNew ? 'プリセットを作る' : 'プリセットを直す',
      body: body, actions: actions
    });
  }

  /* ---------------- 天気の地点 ---------------- */

  /* ---------------- ジャンルごとの見出し ----------------

     設定が増えて縦に長くなったので、ジャンルごとにたたんでおく。
     開いた／閉じたはこの端末だけで覚える（同期には乗せない）。 */

  var OPEN_KEY = 'meteo365.settingsOpen';

  function openState() {
    try { return JSON.parse(localStorage.getItem(OPEN_KEY) || '{}') || {}; }
    catch (e) { return {}; }
  }

  function setOpen(title, on) {
    var m = openState();
    m[title] = !!on;
    try { localStorage.setItem(OPEN_KEY, JSON.stringify(m)); } catch (e) { /* 使えなくても困らない */ }
  }

  /**
   * ジャンルの箱を作って wrap に置き、中身を入れる先を返す。
   * @returns {HTMLElement} この中に、そのジャンルの設定を並べる
   */
  function openGroup(wrap, title, sub) {
    var on = !!openState()[title];
    var body = el('div', { class: 'sg-body', hidden: !on });
    var chev = el('span', { class: 'sg-chev' }, ui.icon('chevronDown', 18));
    var head = el('button', {
      class: 'sg-head', type: 'button', 'aria-expanded': on ? 'true' : 'false',
      onclick: function () {
        var next = body.hidden;
        body.hidden = !next;
        box.classList.toggle('on', next);
        head.setAttribute('aria-expanded', next ? 'true' : 'false');
        setOpen(title, next);
      }
    }, [
      el('div', {}, [
        el('strong', { text: title }),
        sub ? el('div', { class: 'muted small', text: sub }) : null
      ]),
      chev
    ]);
    var box = el('div', { class: 'sgroup' + (on ? ' on' : '') }, [head, body]);
    wrap.appendChild(box);
    return body;
  }

  /* ---------------- 分類 ----------------

     科目（印刷費・食費…）は帳簿ごとに決まっているが、
     こちらは自分で足せて、レシートの品目ひとつずつに付ける。
     「画材」「資料の本」「差し入れ」のように、あとで種別ごとに見返すためのもの。 */

  /* ---------------- Discord への夜のバックアップ ----------------

     送るのは Worker（毎日0時）。ここは様子を見るのと、
     いま1回送してみるところだけ。webhook の URL と合言葉は
     Worker の secret に置くので、アプリは持たない。 */

  function askBackupPass() {
    return new Promise(function (resolve) {
      var input = ui.input({ type: 'password', autocomplete: 'off', placeholder: 'バックアップの合言葉' });
      var done = false;
      var close = ui.sheet({
        title: '暗号を開く',
        body: el('div', { class: 'form' }, [
          ui.field('合言葉', input)
        ]),
        actions: [
          ui.btn('キャンセル', 'ghost', function () { close(); }),
          ui.btn('開く', 'primary', function () { done = true; resolve(input.value); close(); })
        ],
        onClose: function () { if (!done) resolve(''); }
      });
      setTimeout(function () { if (input.isConnected) input.focus(); }, 120);
    });
  }

  function discordSheet() {
    var box = el('div', { class: 'form' });

    var state = el('div', { class: 'card' }, [el('p', { class: 'muted small', text: '確認中…' })]);
    box.appendChild(state);

    var close = ui.sheet({
      title: 'Discord への夜のバックアップ',
      body: box,
      actions: [ui.btn('閉じる', 'ghost', function () { close(); })]
    });

    var draw = function (st) {
      U.clear(state);
      if (!st.webhook) {
        state.appendChild(el('div', { class: 'alert warn' }, [
          el('span', { class: 'alert-icon' }, ui.icon('alert', 17)),
          el('span', { text: 'まだ設定されていません。Discord のチャンネルで webhook を作り、'
            + 'その URL を Worker の secret（DISCORD_WEBHOOK）に入れてください。' })
        ]));
        return;
      }
      [
        ['送る時刻', '毎日 0:00（日本時間）'],
        ['暗号', st.encrypted ? 'あり（BACKUP_KEY で包んでいます）' : 'なし（そのまま置かれます）'],
        ['今日のぶん', st.today ? '送信済み（' + st.today + '）' : 'まだ']
      ].forEach(function (r) {
        state.appendChild(el('div', { class: 'info-row' }, [
          el('span', { class: 'info-k', text: r[0] }),
          el('span', { class: 'info-v', text: r[1] })
        ]));
      });
      var last = st.last;
      state.appendChild(el('div', { class: 'info-row' }, [
        el('span', { class: 'info-k', text: '最後の送信' }),
        el('span', { class: 'info-v', text: !last ? 'まだありません'
          : last.ok ? U.fmtYMD(last.at.slice(0, 10)) + '　' + last.name
          : '失敗（' + (last.why || '') + '）' })
      ]));
      // 中身が読める形で残るかどうかは、知らせておく（安全にかかわるので）
      if (!st.encrypted) {
        state.appendChild(el('p', { class: 'muted small',
          text: '暗号なし。そのまま読める形で置かれます。' }));
      }
      var go = ui.btn('いますぐ1回送る', 'ghost full', function () {
        go.disabled = true;
        DL.backup.run().then(function (r) {
          go.disabled = false;
          if (r.ok) { ui.toast('送りました（' + r.name + '）'); load(); }
          else ui.toast(r.message || '送れませんでした', 'danger');
        }).catch(function (e) { go.disabled = false; ui.toast(e.message, 'danger'); });
      }, 'cloud');
      state.appendChild(go);
    };

    var load = function () {
      DL.backup.status().then(draw).catch(function (e) {
        U.clear(state);
        state.appendChild(el('p', { class: 'muted small',
          text: DL.backup.ready() ? '様子を見られませんでした：' + e.message
            + '（Worker がまだ新しくなっていないかもしれません）'
            : '先に「PC・iPhone の同期」をつないでください。' }));
      });
    };
    load();
  }

  /* ---------------- 顧客管理の鍵 ----------------

     合言葉はどの端末でも同じものを使う。顔で開く鍵はその端末の中にあるので、
     端末ごとに用意する。ここは人目に触れないようにする蓋であって、
     中身を暗号で守るものではない（crm.js の頭書き）。 */

  function crmCard() {
    var C = DL.crm;
    var card = el('div', { class: 'card' });

    if (!C.hasPass()) {
      card.appendChild(ui.btn('合言葉を決める', 'ghost full', function () {
        DL.views.crm.passSheet();
      }, 'lock'));
      return card;
    }

    card.appendChild(ui.btn('合言葉を変える', 'ghost full', function () {
      DL.views.crm.passSheet();
    }, 'lock'));

    // 顔で開く（その端末に用意があるときだけ出す）
    var faceRow = el('div');
    card.appendChild(faceRow);
    C.faceAvailable().then(function (can) {
      if (!faceRow.isConnected) return;
      if (!can) {
        return;
      }
      if (C.faceOn()) {
        faceRow.appendChild(ui.btn('顔で開くのをやめる', 'ghost full', function () {
          C.forgetFace();
          ui.toast('この端末の顔の鍵を外しました');
          DL.app.render();
        }, 'close'));
      } else {
        faceRow.appendChild(ui.btn('この端末で Face ID を使う', 'ghost full', function () {
          C.enrollFace().then(function (ok) {
            ui.toast(ok ? '顔でも開けるようにしました' : '登録できませんでした', ok ? '' : 'danger');
            if (ok) DL.app.render();
          }).catch(function () { ui.toast('登録できませんでした', 'danger'); });
        }, 'faceid'));
      }
    });

    card.appendChild(ui.btn('合言葉をやめる（誰でも開ける）', 'ghost full danger', function () {
      ui.confirm('顧客管理の合言葉をやめます。以後、誰でも開けるようになります。',
        { danger: true, okText: 'やめる' }).then(function (ok) {
          if (!ok) return;
          DL.crm.clearPass();
          ui.toast('合言葉をやめました');
          DL.app.render();
        });
    }, 'trash'));

    return card;
  }

  /* ---------------- 経理の科目 ----------------

     もとから入っている科目は動かさず、そのうしろに自分のぶんを足す。
     消せるのは自分で足したものだけ。消しても、その科目を使っている
     レシートの中身は書き換えない（あとで見返せなくなるので）。 */

  function catCard() {
    var box = el('div', { class: 'card' });
    DL.expenses.BOOKS.forEach(function (b) {
      box.appendChild(catBook(b.value, b.label));
    });
    return box;
  }

  function catBook(book, label) {
    var wrap = el('div', { class: 'cat-book' });
    wrap.appendChild(el('div', { class: 'field-label', text: label }));

    var chips = el('div', { class: 'cat-chips' });
    DL.expenses.baseCategories(book).forEach(function (name) {
      chips.appendChild(el('span', { class: 'chip ghosty', text: name }));
    });
    S.myCategories(book).forEach(function (name) {
      var used = S.categoryUseCount(book, name);
      chips.appendChild(el('button', {
        class: 'chip soft cat-mine', title: '押すと消せます',
        'aria-label': name + ' を消す' + (used ? '（' + used + '件で使用中）' : ''),
        onclick: function () {
          var msg = used
            ? '「' + name + '」を科目の一覧から消します。この科目で登録した ' + used
              + '件のレシートは、そのまま残ります（あとから科目を選び直せます）。'
            : '「' + name + '」を科目の一覧から消します。';
          ui.confirm(msg, { danger: true, okText: '消す' }).then(function (ok) {
            if (!ok) return;
            S.removeCategory(book, name);
            ui.toast('消しました');
          });
        }
      }, [el('span', { text: name }), used ? el('i', { text: String(used) }) : null, ui.icon('close', 12)]));
    });
    wrap.appendChild(chips);

    var input = ui.input({ placeholder: label + 'の科目を足す', maxlength: 20 });
    var add = function () {
      var name = input.value.trim();
      if (!name) return;
      if (!S.addCategory(book, name)) {
        ui.toast('その科目はすでにあります', 'danger');
        return;
      }
      input.value = '';
      ui.toast('足しました');
    };
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    wrap.appendChild(el('div', { class: 'row-wrap' }, [
      input, ui.btn('足す', 'ghost', add, 'plus')
    ]));
    return wrap;
  }

  function tagCard() {
    var box = el('div', { class: 'card tag-list' });
    var list = S.tags();
    if (!list.length) box.appendChild(el('p', { class: 'muted small', text: 'まだありません。' }));
    list.forEach(function (t, i) {
      var n = S.tagUseCount(t.id);
      box.appendChild(el('div', { class: 'tag-row' }, [
        el('button', { class: 'tpl-summary', onclick: function () { tagSheet(t); } }, [
          el('div', {}, [
            el('strong', {}, [
              el('span', { class: 'scope-dot big', style: { background: t.color } }),
              el('span', { text: t.name })
            ]),
            el('div', { class: 'muted small', text: n ? n + '品目に付いています' : 'まだ使っていません' })
          ]),
          el('span', { class: 'chev' }, ui.icon('chevronRight', 16))
        ]),
        el('div', { class: 'tag-move' }, [
          el('button', {
            class: 'iconbtn small', 'aria-label': t.name + ' を上へ', disabled: i === 0,
            onclick: function () { moveTag(i, -1); }
          }, ui.icon('arrowUp', 16)),
          el('button', {
            class: 'iconbtn small', 'aria-label': t.name + ' を下へ', disabled: i === list.length - 1,
            onclick: function () { moveTag(i, 1); }
          }, ui.icon('arrowDown', 16))
        ])
      ]));
    });
    box.appendChild(ui.btn('分類を追加', 'ghost full', function () { tagSheet(null); }, 'plus'));
    return box;
  }

  function moveTag(i, d) {
    var ids = S.tags().map(function (t) { return t.id; });
    var j = i + d;
    if (j < 0 || j >= ids.length) return;
    var m = ids.splice(i, 1)[0];
    ids.splice(j, 0, m);
    S.reorderTags(ids);
  }

  function tagSheet(t) {
    var isNew = !t;
    var nameIn = ui.input({ value: t ? t.name : '', maxlength: 24, placeholder: '例）画材 / 資料 / 差し入れ' });
    var color = t ? t.color : S.PALETTE[S.tags().length % S.PALETTE.length];

    var colorWrap = el('div', { class: 'colors' });
    S.PALETTE.forEach(function (c) {
      var b = el('button', {
        type: 'button', class: 'color' + (c === color ? ' on' : ''), style: { background: c },
        'aria-label': '色', onclick: function () {
          color = c;
          U.$$('.color', colorWrap).forEach(function (x) { x.classList.remove('on'); });
          b.classList.add('on');
        }
      });
      colorWrap.appendChild(b);
    });

    var close = ui.sheet({
      title: isNew ? '分類を追加' : '分類を編集',
      body: el('div', { class: 'form' }, [
        ui.field('名前', nameIn),
        ui.block('色', colorWrap),
        !isNew ? ui.btn('この分類を削除', 'danger full mt', function () { removeThis(); }, 'trash') : null
      ]),
      actions: [
        ui.btn('キャンセル', 'ghost', function () { close(); }),
        ui.btn('保存', 'primary', function () {
          var name = nameIn.value.trim();
          if (!name) { ui.toast('名前を入れてください', 'warn'); nameIn.focus(); return; }
          if (isNew) S.addTag({ name: name, color: color });
          else S.updateTag(t.id, { name: name, color: color });
          close();
          ui.toast(isNew ? '追加しました' : '保存しました');
        })
      ]
    });

    /* 消しても、その分類が付いていた品目は残る。札だけ外れる */
    function removeThis() {
      var n = S.tagUseCount(t.id);
      ui.confirm(
        n ? '「' + t.name + '」を削除します。付いている ' + n + ' 件の品目からは札が外れます（品目そのものは残ります）。'
          : '「' + t.name + '」を削除します。',
        { danger: true, okText: '削除' }
      ).then(function (ok) {
        if (!ok) return;
        S.removeTag(t.id);
        close();
        ui.toast('削除しました');
      });
    }
  }

  /* ---------------- 準備のプリセット ----------------

     即売会のたびに同じものを並べ直さずに済むよう、名前を付けてしまっておく。
     呼び出すのはチケットの「準備」から。ここでは中身を作って直す。 */

  function prepSetCard() {
    var box = el('div', { class: 'card' });
    var list = S.prepSets();
    if (!list.length) {
      box.appendChild(el('p', { class: 'muted small',
        text: 'まだありません。チケットの「準備」からまとめて呼び出せます。' }));
    }
    list.forEach(function (set) {
      box.appendChild(el('button', {
        type: 'button', class: 'tpl-summary', onclick: function () { prepSetSheet(set); }
      }, [
        el('div', {}, [
          el('strong', { text: set.name }),
          el('div', {
            class: 'muted small',
            text: set.items.length
              ? set.items.length + '件　' + set.items.slice(0, 4).join('・') + (set.items.length > 4 ? ' ほか' : '')
              : 'まだ中身がありません'
          })
        ]),
        el('span', { class: 'chev' }, ui.icon('chevronRight', 16))
      ]));
    });
    if (list.length < S.PREP_SET_MAX) {
      box.appendChild(ui.btn('プリセットを追加', 'ghost full', function () { prepSetSheet(null); }, 'plus'));
    }
    return box;
  }

  function prepSetSheet(set) {
    var isNew = !set;
    var nameIn = ui.input({ value: set ? set.name : '', maxlength: 40, placeholder: '例）即売会' });
    var items = set ? set.items.slice() : [];   // 保存を押すまでは、控えのほうを動かす
    var close;

    // チケットの準備と同じ組み（見た目をそろえるため、同じクラスを借りている）
    var listBox = el('div', { class: 'tk-prep-list' });

    function drawItems() {
      U.clear(listBox);
      if (!items.length) {
        listBox.appendChild(el('p', { class: 'muted small', text: 'まだありません。' }));
        return;
      }
      items.forEach(function (name, i) {
        listBox.appendChild(el('div', { class: 'tk-prep-row' }, [
          el('span', { class: 'tk-prep-name', text: name }),
          el('button', {
            type: 'button', class: 'iconbtn small', 'aria-label': name + ' を上へ', disabled: i === 0,
            onclick: function () { items.splice(i - 1, 0, items.splice(i, 1)[0]); drawItems(); }
          }, ui.icon('arrowUp', 16)),
          el('button', {
            type: 'button', class: 'iconbtn small', 'aria-label': name + ' を下へ',
            disabled: i === items.length - 1,
            onclick: function () { items.splice(i + 1, 0, items.splice(i, 1)[0]); drawItems(); }
          }, ui.icon('arrowDown', 16)),
          el('button', {
            type: 'button', class: 'iconbtn small', 'aria-label': name + ' を消す',
            onclick: function () { items.splice(i, 1); drawItems(); }
          }, ui.icon('close', 15))
        ]));
      });
    }

    var itemIn = ui.input({ placeholder: '例）おつり両替', maxlength: 60, enterkeyhint: 'done' });
    function pushItem() {
      var v = itemIn.value.trim();
      if (!v) return;
      if (items.length >= S.PREP_SET_ITEM_MAX) {
        ui.toast('これ以上は入りません', 'warn');
        return;
      }
      if (items.indexOf(v) >= 0) {
        ui.toast('もう入っています', 'warn');
        itemIn.value = '';
        return;
      }
      items.push(v);
      itemIn.value = '';
      drawItems();
    }
    itemIn.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); pushItem(); }
    });

    drawItems();

    close = ui.sheet({
      title: isNew ? 'プリセットを追加' : 'プリセットを直す',
      body: el('div', { class: 'form' }, [
        ui.field('名前', nameIn),
        ui.block('中身', el('div', { class: 'tk-prep' }, [
          listBox,
          el('div', { class: 'tk-prep-add' }, [itemIn, ui.btn('足す', 'ghost', pushItem, 'plus')])
        ])),
        !isNew ? ui.btn('このプリセットを削除', 'danger full mt', function () { removeThis(); }, 'trash') : null
      ]),
      actions: [
        ui.btn('キャンセル', 'ghost', function () { close(); }),
        ui.btn('保存', 'primary', function () {
          var name = nameIn.value.trim();
          if (!name) { ui.toast('名前を入れてください', 'warn'); nameIn.focus(); return; }
          // 打ちかけで「足す」を押していないぶんも拾う
          if (itemIn.value.trim()) pushItem();
          var saved = S.putPrepSet({ id: set ? set.id : '', name: name, items: items });
          if (!saved) { ui.toast('プリセットはこれ以上作れません', 'warn'); return; }
          close();
          ui.toast(isNew ? '追加しました' : '保存しました');
        })
      ]
    });

    /* 消しても、すでにチケットへ足した準備は残る。プリセットだけ無くなる */
    function removeThis() {
      ui.confirm('「' + set.name + '」を削除します。すでにチケットへ足した準備は、そのまま残ります。',
        { danger: true, okText: '削除' }
      ).then(function (ok) {
        if (!ok) return;
        S.removePrepSet(set.id);
        close();
        ui.toast('削除しました');
      });
    }
  }

  function weatherCard() {
    var W = DL.weather;
    var p = W.place();
    var box = el('div', { class: 'card' });

    if (p) {
      var c = W.cache();
      var d = c && c.days && c.days[0];
      var info = d ? W.codeInfo(d.code) : null;
      box.appendChild(el('div', { class: 'row wx-place' }, [
        info ? ui.icon(info.icon, 26) : ui.icon('wUnknown', 26),
        el('div', { class: 'row-main' }, [
          el('div', { class: 'row-title', text: p.name || '登録した地点' }),
          el('div', { class: 'row-sub' }, [
            el('span', { class: 'muted small', text: p.lat + ', ' + p.lon }),
            d ? ui.chip(info.label + ' ' + d.max + '°/' + d.min + '°', 'ghosty') : null
          ])
        ])
      ]));
      /* 行き来する地点は、押すだけで切り替える（位置情報は使わない）。
         いま見ているところは塗りつぶす */
      var saved = W.places();
      if (saved.length) {
        box.appendChild(el('div', { class: 'wx-pick' }, saved.map(function (o) {
          var here = W.isHere(o);
          return el('button', {
            type: 'button', class: 'wx-pick-b' + (here ? ' on' : ''),
            onclick: function () {
              if (here) return;
              W.usePlace(o.id);
              ui.toast(o.name + ' にしました');
              W.load().then(function () { DL.app.render(); });
            }
          }, [
            el('b', { text: o.name }),
            (function () {
              var cc = W.cache(o);
              var dd = cc && cc.days && cc.days[0];
              return dd ? el('span', { class: 'muted small',
                text: dd.max + '°/' + dd.min + '°' }) : null;
            })()
          ]);
        })));
      }

      box.appendChild(el('div', { class: 'row-wrap' }, [
        ui.btn('取り直す', 'ghost', function () {
          ui.toast('取りに行きます…');
          W.load({ force: true }).then(function (r) {
            ui.toast(r ? '取れました' : 'いまは取れませんでした', r ? '' : 'warn');
            DL.app.render();
          });
        }, 'refresh'),
        ui.btn('地点を足す', 'ghost', function () { placeSheet(); }, 'plus'),
        saved.length > 1 ? ui.btn('この地点を外す', 'ghost', function () {
          var here = saved.filter(function (o) { return W.isHere(o); })[0];
          if (!here) { ui.toast('覚えていない地点です', 'warn'); return; }
          ui.confirm('「' + here.name + '」を並びから外します。',
            { okText: '外す' }).then(function (ok) {
            if (!ok) return;
            W.removePlace(here.id);
            ui.toast('外しました');
            W.load().then(function () { DL.app.render(); });
          });
        }, 'close') : null,
        ui.btn('やめる', 'ghost', function () {
          W.setPlace(null); ui.toast('天気を出さないようにしました');
        }, 'eyeOff')
      ]));
    } else {
      box.appendChild(ui.btn('地点を登録する', 'primary full', function () { placeSheet(); }, 'plus'));
    }
    return box;
  }

  function placeSheet() {
    var W = DL.weather;
    var input = ui.input({ value: '', placeholder: '例）Tokyo / Osaka / Sapporo', maxlength: 40 });
    var list = el('div', { class: 'menu' });
    var note = el('p', { class: 'muted small' });

    function pick(o) {
      // 探して選んだものは、次から押すだけで出せるよう並びにも足す
      W.addPlace(o);
      close();
      ui.toast(o.name + ' にしました');
      W.load({ force: true }).then(function () { DL.app.render(); });
    }

    function run() {
      var q = input.value.trim();
      if (!q) { ui.toast('地名を入れてください', 'warn'); return; }
      U.clear(list);
      note.textContent = '探しています…';
      W.search(q).then(function (rows) {
        U.clear(list);
        note.textContent = rows.length ? '' : '見つかりませんでした。ローマ字で試してください。';
        rows.forEach(function (r) {
          list.appendChild(el('button', { class: 'menu-item', onclick: function () { pick(r); } }, [
            ui.icon('wSun', 18), el('span', { text: r.label })
          ]));
        });
      }).catch(function () {
        note.textContent = 'つながりませんでした。あとでもう一度お試しください。';
      });
    }
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); run(); } });

    var body = el('div', { class: 'form' }, [
      ui.field('地名で探す', input),
      el('div', { class: 'row-wrap' }, [
        ui.btn('探す', 'primary', run, 'search'),
        ui.btn('いまいる場所', 'ghost', function () {
          note.textContent = '位置を確かめています…';
          W.locate().then(function (pos) {
            return W.nameOf(pos.lat, pos.lon).then(function (name) {
              pick({ name: name || 'いまいる場所', lat: pos.lat, lon: pos.lon });
            });
          }).catch(function (e) { note.textContent = e.message; });
        }, 'home')
      ]),
      note,
      list
    ]);

    var close = ui.sheet({
      title: '天気の地点', body: body,
      actions: [ui.btn('閉じる', 'ghost', function () { close(); })]
    });
    setTimeout(function () { input.focus(); }, 100);
  }

  /**
   * 発注フォーム（yuadezabin.com）から届いた発注の様子。
   * 受け取りは同期サーバーを通すので、ここで設定することは無い。
   */
  /* ---------------- イベント当日用サイト（だてメテオ） ----------------

     即売会の当日、会場で在庫を数えるための別サイト。
     ここで合鍵を作って、その URL を会場の端末で開く。
     渡すのはこのサイト専用の合鍵で、できるのは
     「即売会の券と頒布物を読むこと」と「数えた在庫を預けること」だけ。
     本物の合鍵（読み書き全部）は、けっして渡らない。 */

  function eventSiteCard() {
    var E = DL.eventsite;
    var card = el('div', { class: 'card' });
    var host = el('div', { class: 'form' });
    card.appendChild(host);

    if (!E.ready()) {
      host.appendChild(el('div', { class: 'alert warn' }, [
        el('span', { class: 'alert-icon' }, ui.icon('alert', 17)),
        el('span', { text: '先に「PC・iPhone の同期」を設定してください。' })
      ]));
      return card;
    }

    var busy = false;
    var now = null;        // null＝まだ見に行っていない

    function draw() {
      U.clear(host);
      if (now === null) {
        host.appendChild(el('p', { class: 'muted small', text: '読んでいます…' }));
        return;
      }

      if (!now.key) {
        host.appendChild(el('p', { class: 'muted small',
          text: '合鍵を作ると、会場の端末で開く URL ができます。'
            + 'この合鍵でできるのは、即売会の券と頒布物を読むことと、'
            + '数えた在庫を預けることだけです。' }));
        host.appendChild(ui.btn(busy ? '作っています…' : '合鍵を作る', 'primary full',
          function () { run(E.key.create()); }, 'lock'));
        return;
      }

      var url = E.siteUrl(now.key);
      var box = ui.input({ value: url, readonly: 'readonly', 'aria-label': 'イベント用サイトの URL' });
      box.addEventListener('focus', function () { box.select(); });
      host.appendChild(ui.field('会場の端末で開く URL', box));
      host.appendChild(el('div', { class: 'row-wrap' }, [
        ui.btn('写す', 'primary', function () {
          U.copy(url).then(function () { ui.toast('写しました'); },
            function () { ui.toast('写せませんでした', 'danger'); });
        }, 'backup'),
        ui.btn('開く', 'ghost', function () { window.open(url, '_blank', 'noopener'); }, 'arrowRight'),
        ui.btn('作り直す', 'ghost', function () {
          ui.confirm('合鍵を作り直します。いま渡してある URL は使えなくなります。',
            { okText: '作り直す' }).then(function (ok) { if (ok) run(E.key.create()); });
        }, 'refresh'),
        ui.btn('捨てる', 'ghost danger', function () {
          ui.confirm('合鍵を捨てます。会場の端末からは、もう読めなくなります。',
            { danger: true, okText: '捨てる' }).then(function (ok) { if (ok) run(E.key.remove()); });
        }, 'trash')
      ]));
      host.appendChild(el('p', { class: 'muted small',
        text: '会場で数えて「在庫締め」を押すと、ここへ届きます。'
          + '取り込みは、その即売会のチケットの画面から。' }));
    }

    function run(p) {
      busy = true;
      draw();
      p.then(function (r) {
        busy = false;
        now = r;
        draw();
      }, function (e) {
        busy = false;
        draw();
        ui.toast(e.message, 'danger');
      });
    }

    E.key.get().then(function (r) { now = r; draw(); },
      function () { now = { key: null }; draw(); });
    draw();
    return card;
  }

  /* ---------------- ROOM RESERVE ----------------

     ルームシェアの予定表から、部屋を使う予定だけをこちらへ持ってくる。
     向こうのアプリには一切さわらない（読むだけ）。 */

  function roomCard() {
    var R = DL.roomreserve;
    var cur = R.conf();
    var card = el('div', { class: 'card' });


    var urlIn = ui.input({ value: cur.url, placeholder: 'https://....vercel.app/c/xxxxxxxx', maxlength: 300 });
    var note = el('p', { class: 'muted small' });
    function showParsed() {
      var at = R.parseUrl(urlIn.value);
      note.textContent = !urlIn.value.trim() ? ''
        : at ? '部屋：' + at.room : 'この URL からは部屋を読み取れません（…/c/xxxx の形）';
    }
    urlIn.addEventListener('input', showParsed);
    showParsed();
    card.appendChild(ui.field('予定表の URL', urlIn));
    card.appendChild(note);

    /* 取り込んだ予定に付ける色 */
    var color = cur.color;
    var swatches = el('div', { class: 'sw-row' }, S.EVENT_COLORS.map(function (c) {
      var b = el('button', {
        type: 'button', class: 'sw' + (c.value === color ? ' on' : ''),
        style: { background: c.value }, 'aria-label': c.label,
        onclick: function () {
          color = c.value;
          U.$$('.sw', swatches).forEach(function (x) { x.classList.remove('on'); });
          b.classList.add('on');
        }
      });
      return b;
    }));
    card.appendChild(ui.block('取り込んだ予定の色', swatches));

    card.appendChild(ui.btn('保存', 'primary full', function () {
      var v = urlIn.value.trim();
      if (v && !R.parseUrl(v)) { ui.toast('URL を読み取れませんでした', 'danger'); return; }
      S.updateRoomReserve({ url: v, color: color });
      ui.toast('保存しました');
      DL.app.render();
    }, 'check'));

    if (!DL.sync.active()) {
      card.appendChild(el('div', { class: 'alert warn' }, [
        el('span', { class: 'alert-icon' }, ui.icon('alert', 17)),
        el('span', { text: '先に「PC・iPhone の同期」を設定してください。向こうは CORS を返さないので、同期のサーバー経由で取りに行きます。' })
      ]));
      return card;
    }

    card.appendChild(el('div', { class: 'info-row' }, [
      el('span', { class: 'info-k', text: '最後に取り込んだ日時' }),
      el('span', { class: 'info-v', text: cur.lastAt ? DL.sync.fmtAt(cur.lastAt) : 'まだありません' })
    ]));
    card.appendChild(el('div', { class: 'info-row' }, [
      el('span', { class: 'info-k', text: '取り込み済みとして覚えている数' }),
      el('span', { class: 'info-v', text: Object.keys(cur.seen || {}).length + '件' })
    ]));

    if (R.ready()) {
      card.appendChild(el('p', { class: 'muted small',
        text: '取り込むと、新しい予定を足すだけでなく、取り込み済みの予定も'
          + '向こうのいまの姿に合わせ直します（時刻・在宅の可否・備考）。'
          + '向こうで取り消された予定は、今日からあとのぶんをこちらからも下ろします。'
          + '手で入れた予定には触れません。'
          + '勤務（出社・リモート・泊まり）は向こうを正として、'
          + 'こちらで決めてある日も向こうに合わせます。' }));
      card.appendChild(ui.btn('いま取り込む', 'ghost full', function () {
        ui.toast('取りに行っています…');
        R.pull().then(function (r) {
          ui.toast(R.pullText(r));
          DL.app.render();
        }).catch(function (e) { ui.toast(e.message, 'danger'); });
      }, 'roomIn'));
      card.appendChild(ui.btn('勤務種別の見えかたを確かめる', 'ghost full', function () {
        dutyCheck(R);
      }, 'search'));
      card.appendChild(ui.btn('取り込み済みの記録を消す', 'ghost full', function () {
        ui.confirm('「もう取り込んだ」という記録だけを消します。カレンダーの予定は消えません。\n\n'
          + '次に同期すると、日時が重なっていないものは入り直します。', { okText: '消す' })
          .then(function (ok) {
            if (!ok) return;
            S.updateRoomReserve({ seen: null });
            S.settings.roomReserve.seen = {};
            S.save();
            ui.toast('記録を消しました');
            DL.app.render();
          });
      }, 'trash'));

      card.appendChild(ui.section('1時間ごとの見張り'));
      card.appendChild(roomWatchBox(R));
    }
    return card;
  }

  /* ---- 1時間ごとの見張り ----

     向こうは人と共有の予定表なので、こちらが見ていないうちに動く。
     アプリは閉じているあいだ動けないので、見に行くのは同期サーバーの役目。
     変わっていたら、メールと、このアプリのホームで知らせる。 */

  function roomWatchBox(R) {
    var cur = R.conf();
    var w = R.watch();
    var box = el('div', {});

    var onIn = el('input', { type: 'checkbox', class: 'check', checked: !!cur.watch });
    var mailIn = ui.input({
      type: 'email', value: cur.mail || '', maxlength: 254,
      placeholder: 'you@example.com', inputmode: 'email'
    });

    var autoIn = el('input', { type: 'checkbox', class: 'check', checked: cur.watchAuto !== false });

    box.appendChild(el('label', { class: 'row-check' }, [
      onIn, el('span', { text: '1時間ごとに向こうを見に行き、変わっていたら知らせる' })
    ]));
    box.appendChild(el('label', { class: 'row-check' }, [
      autoIn, el('span', { text: '見つけたぶんを、そのままカレンダーに入れる' })
    ]));
    box.appendChild(el('span', { class: 'field-hint',
      text: '入れておくと、アプリを開いたときにはもう入っています。'
        + '手で入れた予定には触りません（取り込みと同じ決まりで動きます）' }));
    box.appendChild(ui.field('知らせるメールアドレス', mailIn,
      '空にすると、メールは出さずホームにだけ出します'));

    box.appendChild(ui.btn('見張りの設定を保存', 'primary full', function () {
      var m = mailIn.value.trim();
      if (m && !/^[^@\s]+@[^@\s.]+\.[^@\s]+$/.test(m)) {
        ui.toast('メールアドレスの形になっていません', 'danger'); return;
      }
      R.pushWatch({ enabled: onIn.checked, auto: autoIn.checked, mail: m }).then(function (b) {
        ui.toast(onIn.checked ? '見張りを入れました' : '見張りを切りました');
        if (onIn.checked && m && b && b.mailReady === false) {
          ui.toast('同期サーバーにメールの出し口がまだありません（下の説明を見てください）', 'warn');
        }
        DL.app.render();
      }).catch(function (e) { ui.toast(e.message, 'danger'); });
    }, 'check'));

    if (!cur.watch) return box;

    box.appendChild(el('div', { class: 'info-row' }, [
      el('span', { class: 'info-k', text: '最後に見に行った時刻' }),
      el('span', { class: 'info-v',
        text: w.lastAt ? DL.sync.fmtAt(w.lastAt) : 'まだありません' })
    ]));
    if (w.lastAt && !w.lastOk) {
      box.appendChild(el('p', { class: 'muted small', text: 'うまく見に行けませんでした：' + w.why }));
    }
    if (w.importedAt) {
      box.appendChild(el('div', { class: 'info-row' }, [
        el('span', { class: 'info-k', text: '最後にカレンダーへ入れた時刻' }),
        el('span', { class: 'info-v', text: DL.sync.fmtAt(w.importedAt) })
      ]));
    }
    box.appendChild(el('div', { class: 'info-row' }, [
      el('span', { class: 'info-k', text: 'メールの出し口' }),
      el('span', { class: 'info-v',
        text: w.mailReady ? '使えます' : 'まだありません（ホームには出します）' })
    ]));

    var changes = w.changes || [];
    if (changes.length) {
      box.appendChild(el('p', { class: 'muted small',
        text: '前に見たときから、次のところが変わっています。'
          + '上の「いま取り込む」で、こちらのカレンダーにも入ります。' }));
      box.appendChild(el('div', { class: 'card rw-list' }, changes.slice(0, 20).map(function (c) {
        return el('div', { class: 'rw-row' }, [
          el('span', { class: 'rw-what ' + c.what, text: c.line })
        ]);
      })));
      if (changes.length > 20) {
        box.appendChild(el('p', { class: 'muted small', text: 'ほか ' + (changes.length - 20) + '件' }));
      }
      box.appendChild(ui.btn('読んだことにする（ホームから下ろす）', 'ghost full', function () {
        R.clearWatch().then(function () {
          ui.toast('ホームから下ろしました');
          DL.app.render();
        }).catch(function (e) { ui.toast(e.message, 'danger'); });
      }, 'check'));
    } else {
      box.appendChild(el('p', { class: 'muted small',
        text: w.lastAt ? '前に見たときから、変わったところはありません。' : '' }));
    }

    box.appendChild(ui.btn('いますぐ見に行ってもらう', 'ghost full', function () {
      ui.toast('見に行っています…');
      R.runWatch().then(function (r) {
        var put = r.put || {};
        ui.toast(!r.ok ? '見に行けませんでした：' + (r.why || '')
          : r.first ? 'いまの姿を控えました（' + r.total + '件）。次からは、こことの違いを知らせます'
            : r.changed ? '変わったところが ' + r.changed + '件 ありました'
              + (put.wrote ? '・カレンダーに入れました' : '')
              + (put.duty ? '（勤務 ' + put.duty + '日ぶん）' : '')
              + (r.mailed ? '・メールを出しました' : '') : '変わったところはありませんでした');
        /* カレンダーへ入れたぶんは、同期で手元へ持ってくる */
        if (put.wrote) DL.sync.run({ silent: true }).then(function () { DL.app.render(); });
        else DL.app.render();
      }).catch(function (e) { ui.toast(e.message, 'danger'); });
    }, 'refresh'));

    return box;
  }

  /* 向こうの勤務種別が、こちらでどう見えているか。
     どのキーに入っているかは向こう次第なので、見つからなかったときに
     何が来ているのかを出しておく（直すときの手がかりになる） */
  function dutyCheck(R) {
    var body = el('div', { class: 'form' }, el('p', { class: 'muted small', text: '取りに行っています…' }));
    ui.sheet({ title: '勤務種別の見えかた', body: body });

    R.check().then(function (r) {
      U.clear(body);
      var dates = Object.keys(r.duties).sort();
      body.appendChild(el('div', { class: 'info-row' }, [
        el('span', { class: 'info-k', text: '向こうの予定' }),
        el('span', { class: 'info-v', text: r.events + '件' })
      ]));
      body.appendChild(el('div', { class: 'info-row' }, [
        el('span', { class: 'info-k', text: '見つかった勤務' }),
        el('span', { class: 'info-v', text: dates.length + '日' })
      ]));
      if (dates.length) {
        body.appendChild(el('div', { class: 'list' }, dates.slice(0, 40).map(function (d) {
          var mine = S.duty(d);
          return el('div', { class: 'info-row' }, [
            el('span', { class: 'info-k', text: U.fmtMDW(d) }),
            el('span', { class: 'info-v', text: S.dutyLabel(r.duties[d])
              + (mine ? '（こちらは ' + S.dutyLabel(mine) + '。写しません）' : '（こちらは未登録）') })
          ]);
        })));
      } else {
        body.appendChild(el('p', { class: 'muted small',
          text: '返事の項目：' + (r.keys.join('、') || 'なし') }));
        body.appendChild(el('p', { class: 'muted small',
          text: '予定のほかに付いていたもの：' + (r.extraKeys.join('、') || 'なし') }));
        if (r.tried && r.tried.length) {
          body.appendChild(el('p', { class: 'muted small',
            text: '別の入口も見にいきました：' + r.tried.join('、') + '（どれも空でした）' }));
        }
      }
    }).catch(function (e) {
      U.clear(body);
      body.appendChild(el('p', { class: 'muted small', text: e.message }));
    });
  }

  function orderCard() {
    var card = el('div', { class: 'card' });

    if (!DL.sync.active()) {
      card.appendChild(el('div', { class: 'alert warn' }, [
        el('span', { class: 'alert-icon' }, ui.icon('alert', 17)),
        el('span', { text: '先に「PC・iPhone の同期」を設定してください。発注もそのサーバー経由で届きます。' })
      ]));
      return card;
    }

    var all = DL.orders.list();
    card.appendChild(el('div', { class: 'info-row' }, [
      el('span', { class: 'info-k', text: '届いている発注' }),
      el('span', { class: 'info-v', text: all.length
        ? all.length + '件（うち未確認 ' + DL.orders.unread() + '件）'
        : 'まだありません' })
    ]));

    card.appendChild(ui.btn('発注の一覧を開く', all.length ? 'primary full' : 'ghost full', function () {
      location.hash = '#/orders';
    }, 'client'));
    card.appendChild(ui.btn('届いていないか確かめる', 'ghost full', function () {
      DL.orders.check(true).then(function (list) {
        ui.toast(list.length ? list.length + '件の発注を受け取りました' : 'まだ届いていません');
        DL.app.render();
      });
    }, 'refresh'));
    card.appendChild(ui.btn('選択肢を編集', 'ghost full', function () { orderFormSheet(); }, 'edit'));
    card.appendChild(el('span', { class: 'field-hint',
      text: 'サービス種目・納品形式・見出しなどを直せます。保存すると発注ページにすぐ出ます。' }));
    card.appendChild(ui.btn('受け口があるか確かめる', 'ghost full', function () { checkOrderServer(); }, 'cloud'));
    return card;
  }

  /**
   * 発注ページの選択肢を直す。
   *
   * 中身は発注ページ側（Cloudflare）に置いてあるので、ここで保存すれば
   * 発注ページにすぐ出る。ファイルを直して deploy し直す必要は無い。
   */
  function orderFormSheet() {
    var box = el('div', { class: 'form' });
    var close = ui.sheet({
      title: '発注ページの選択肢',
      body: box,
      wide: true,
      actions: [ui.btn('閉じる', 'ghost', function () { close(); })]
    });

    box.appendChild(el('p', { class: 'muted small', text: '読み込んでいます…' }));

    DL.orders.getForm().then(function (form) {
      U.clear(box);
      draw(form);
    }).catch(function (e) {
      U.clear(box);
      box.appendChild(el('div', { class: 'alert warn' }, [
        el('span', { class: 'alert-icon' }, ui.icon('alert', 17)),
        el('span', { text: '読めませんでした：' + e.message })
      ]));
      box.appendChild(el('p', { class: 'muted small', text:
        '発注ページ（' + DL.orders.site() + '）につながらないか、'
        + 'まだ新しい受け口を deploy していない可能性があります。' }));
    });

    function draw(form) {
      var f = form || {};
      var services = (f.services || []).map(function (o) { return { id: o.id, label: o.label }; });
      var formats = (f.formats || []).map(function (o) { return { id: o.id, label: o.label }; });
      var dl = f.deadline || {};

      box.appendChild(el('div', { class: 'alert info' }, [
        el('span', { class: 'alert-icon' }, ui.icon('info', 17)),
        el('span', { text: '保存すると、発注ページの表示がすぐ入れ替わります。'
          + '名前を直すのはいつでも安全です。' })
      ]));

      /* ---- 見出しまわり ---- */
      box.appendChild(ui.section('ページの見出し'));
      var titleI = ui.input({ value: f.title || '', maxlength: 60 });
      box.appendChild(ui.field('題名', titleI));
      var leadI = ui.textarea({ value: f.lead || '', rows: 3, maxlength: 300 });
      box.appendChild(ui.field('題名の下の文', leadI));

      /* ---- サービス種目・納品形式 ---- */
      var svcList = choiceList('サービス種目', services);
      var fmtList = choiceList('納品形式', formats);
      box.appendChild(svcList.node);
      box.appendChild(fmtList.node);

      /* ---- 納期の決まり ---- */
      box.appendChild(ui.section('納期の決まり'));
      var minI = ui.input({ type: 'number', value: U.num(dl.minLeadDays, 7), min: 0, max: 365 });
      var maxI = ui.input({ type: 'number', value: U.num(dl.maxAheadDays, 365), min: 1, max: 1095 });
      box.appendChild(ui.field('何日先から選べるか', minI));
      box.appendChild(ui.field('何日先まで選べるか', maxI));
      var hintI = ui.textarea({ value: dl.hint || '', rows: 2, maxlength: 200 });
      box.appendChild(ui.field('納期の欄に添える文', hintI));

      /* ---- 保存 ---- */
      var msg = el('p', { class: 'err', hidden: true });
      box.appendChild(msg);

      var saveBtn = ui.btn('保存して発注ページに反映', 'primary full', function () {
        var next = {
          title: titleI.value.trim(),
          lead: leadI.value,
          turnstileSiteKey: f.turnstileSiteKey || '',
          services: svcList.value(),
          formats: fmtList.value(),
          deadline: {
            minLeadDays: U.num(minI.value, 7),
            maxAheadDays: U.num(maxI.value, 365),
            hint: hintI.value
          },
          limits: f.limits || {}
        };

        if (!next.services.length || !next.formats.length) {
          msg.textContent = 'サービス種目と納品形式は、それぞれ1つ以上必要です。';
          msg.hidden = false;
          return;
        }
        msg.hidden = true;

        saveBtn.disabled = true;
        DL.orders.saveForm(next).then(function () {
          close();
          ui.toast('発注ページに反映しました');
        }).catch(function (e) {
          saveBtn.disabled = false;
          msg.textContent = e.message;
          msg.hidden = false;
        });
      }, 'check');
      box.appendChild(saveBtn);

    }

    /** 並べ替え・追加・削除ができる選択肢の一覧 */
    function choiceList(title, items) {
      var listBox = el('div', { class: 'list' });
      var wrap = el('div', {}, [
        ui.section(title),
        listBox,
        el('div', { class: 'pad' }, ui.btn(title + 'を1つ足す', 'ghost full', function () {
          items.push({ id: newId(), label: '' });
          render();
        }, 'plus'))
      ]);

      function render() {
        U.clear(listBox);
        if (!items.length) {
          listBox.appendChild(ui.empty('まだありません。下のボタンで足してください。'));
          return;
        }
        items.forEach(function (o, i) {
          var inp = ui.input({ value: o.label, maxlength: 80, placeholder: '表示する名前' });
          inp.addEventListener('input', function () { o.label = inp.value; });
          listBox.appendChild(el('div', { class: 'row-end' }, [
            inp,
            el('button', {
              class: 'iconbtn small', 'aria-label': '上へ', disabled: i === 0,
              onclick: function () { swap(i, i - 1); }
            }, ui.icon('arrowUp', 18)),
            el('button', {
              class: 'iconbtn small', 'aria-label': '下へ', disabled: i === items.length - 1,
              onclick: function () { swap(i, i + 1); }
            }, ui.icon('arrowDown', 18)),
            el('button', {
              class: 'iconbtn small', 'aria-label': '外す',
              onclick: function () { items.splice(i, 1); render(); }
            }, ui.icon('trash', 18))
          ]));
        });
      }

      function swap(a, b) {
        if (b < 0 || b >= items.length) return;
        var t = items[a]; items[a] = items[b]; items[b] = t;
        render();
      }

      render();
      return {
        node: wrap,
        value: function () {
          return items.filter(function (o) { return String(o.label || '').trim(); })
            .map(function (o) { return { id: o.id, label: String(o.label).trim() }; });
        }
      };
    }

    /* 新しく足したものの id。控えに残るので、あとから変えない */
    function newId() {
      return 'x' + Date.now().toString(36).slice(-5) + Math.random().toString(36).slice(2, 5);
    }
  }

  /**
   * 同期サーバーが、発注の受け口を持っているか確かめる。
   * worker.js を貼り直していないと受け口が無く、発注が届かない。
   */
  function checkOrderServer() {
    var url = String(S.syncSettings().url || '').replace(/\/+$/, '');
    if (!url) { ui.toast('同期の接続先が未設定です', 'warn'); return; }
    ui.toast('確かめています…');
    fetch(url + '/health', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        var ok = ((d && d.endpoints) || []).indexOf('/v1/inbox/orders') >= 0;
        ui.sheet({
          title: '発注の受け口',
          body: el('div', { class: 'form' }, [
            el('div', { class: 'alert ' + (ok ? 'ok' : 'warn') }, [
              el('span', { class: 'alert-icon' }, ui.icon(ok ? 'check' : 'alert', 17)),
              el('span', { text: ok
                ? '受け口があります。発注ページから届く状態です。'
                : 'このサーバーには発注の受け口がありません。sync/worker.js を新しいものに貼り直して、デプロイし直してください。' })
            ]),
            kvRow('接続先', url),
            kvRow('受け口', ok ? 'あり' : 'なし（古いままです）'),
            null
          ])
        });
      })
      .catch(function (e) { ui.toast('接続先につながりませんでした：' + e.message, 'danger'); });
  }

  function fanboxCard() {
    var card = el('div', { class: 'card' });

    if (!DL.sync.active()) {
      card.appendChild(el('div', { class: 'alert warn' }, [
        el('span', { class: 'alert-icon' }, ui.icon('alert', 17)),
        el('span', { text: '先に「PC・iPhone の同期」を設定してください。送り先がそのサーバーになります。' })
      ]));
      return card;
    }

    var waiting = DL.fanbox.inbox();
    if (waiting) {
      card.appendChild(el('div', { class: 'info-row' }, [
        el('span', { class: 'info-k', text: '届いているもの' }),
        el('span', { class: 'info-v', text: U.fmtYMD(String(waiting.at).slice(0, 10)) + ' に受信' })
      ]));
      card.appendChild(ui.btn('売上を開いて取り込む', 'primary full', function () {
        location.hash = '#/sales';
      }, 'arrowDown'));
    }

    card.appendChild(ui.btn('送るボタンを作る', waiting ? 'ghost full' : 'primary full', function () {
      collectSheet();
    }, 'roomIn'));
    card.appendChild(ui.btn('届いていないか確かめる', 'ghost full', function () {
      DL.fanbox.checkInbox(true).then(function (r) {
        ui.toast(r ? 'FANBOX からデータが届いています' : 'まだ届いていません');
        DL.app.render();
      });
    }, 'refresh'));
    card.appendChild(ui.btn('送り先を確かめる', 'ghost full', function () { checkServer(); }, 'cloud'));
    card.appendChild(el('span', { class: 'field-hint',
      text: '「送れませんでした」と出るときは、まずこれを押してください' }));
    return card;
  }

  /**
   * 同期サーバーが、FANBOX の受け口を持っているか確かめる。
   * worker.js を貼り直していないと受け口が無く、送っても弾かれる。
   */
  function checkServer() {
    var sy = S.syncSettings();
    var url = String(sy.url || '').replace(/\/+$/, '');
    if (!url) { ui.toast('同期の接続先が未設定です', 'warn'); return; }
    ui.toast('確かめています…');
    fetch(url + '/health', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        var eps = (d && d.endpoints) || [];
        var hasInbox = eps.indexOf('/v1/inbox/fanbox') >= 0;
        ui.sheet({
          title: '送り先の様子',
          body: el('div', { class: 'form' }, [
            el('div', { class: 'alert ' + (hasInbox ? 'ok' : 'warn') }, [
              el('span', { class: 'alert-icon' }, ui.icon(hasInbox ? 'check' : 'alert', 17)),
              el('span', { text: hasInbox
                ? '受け口があります。FANBOX から送れる状態です。'
                : 'このサーバーには FANBOX の受け口がありません。sync/worker.js を新しいものに貼り直して、デプロイし直してください。' })
            ]),
            kvRow('接続先', url),
            kvRow('受け口', hasInbox ? 'あり' : 'なし（古いままです）'),
            kvRow('保管', d && d.bindings && d.bindings.kv ? 'つながっている' : 'つながっていない'),
            null
          ])
        });
      })
      .catch(function (e) {
        ui.toast('送り先につながりませんでした：' + e.message, 'danger');
      });
  }

  /**
   * FANBOX のページで動かす一行スクリプトを組み立てて見せる。
   * 中身は tools/fanbox-collect.js。ここでは接続先と合鍵だけを足す
   * （読み取りの決まりごとを1か所に置いておくため）。
   */
  function collectSheet() {
    var sy = S.syncSettings();
    var box = el('div', { class: 'form' });
    var close = ui.sheet({
      title: 'FANBOX から送るボタン',
      body: box,
      wide: true,
      actions: [ui.btn('閉じる', 'ghost', function () { close(); })]
    });

    box.appendChild(el('p', { class: 'muted small', text: '作っています…' }));

    fetch('tools/fanbox-collect.js', { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text();
    }).then(function (src) {
      var head = 'var API=' + JSON.stringify(String(sy.url).replace(/\/+$/, ''))
        + ',TOKEN=' + JSON.stringify(sy.token) + ';';
      var plain = head + src;                                   // ショートカット用（そのまま貼る）
      var mark = 'javascript:' + encodeURIComponent('(function(){' + plain + '})();');

      U.clear(box);
      box.appendChild(el('div', { class: 'alert warn' }, [
        el('span', { class: 'alert-icon' }, ui.icon('alert', 17)),
        el('span', { text: 'この中には同期の合鍵が入っています。人に見せたり、公開の場所に貼ったりしないでください。' })
      ]));

      box.appendChild(ui.section('PC（ブックマークレット）'));
      box.appendChild(el('ol', { class: 'howto' }, [
        el('li', { text: '下の「PC用をコピー」を押す' }),
        el('li', { text: 'ブラウザでブックマークを新規作成し、URL 欄に貼り付ける（名前は「FANBOX→締切」など）' }),
        el('li', { text: '自分の FANBOX（◯◯.fanbox.cc）を開いて、そのブックマークを押す' })
      ]));
      box.appendChild(copyRow('PC用をコピー', mark));

      box.appendChild(ui.section('iPhone（ショートカット）'));
      box.appendChild(el('ol', { class: 'howto' }, [
        el('li', { text: '下の「iPhone用をコピー」を押す' }),
        el('li', { text: 'ショートカットアプリで新規作成 →「Webページで JavaScript を実行」を追加し、中身を貼り付ける' }),
        el('li', { text: 'そのショートカットの設定で「共有シートに表示」を入にする' }),
        el('li', { text: 'Safari で自分の FANBOX（◯◯.fanbox.cc）の、支援者の管理・振込の画面を開く' }),
        el('li', { text: '共有ボタン → そのショートカットを選ぶ' })
      ]));
      box.appendChild(copyRow('iPhone用をコピー', plain));
      box.appendChild(el('div', { class: 'alert info' },
        el('span', { text: 'うまくいかないときは、ショートカットが返す文をそのまま見てください。'
          + '「ログインしていないようです」「◯秒たっても返りませんでした」など、'
          + '何で止まったかが出ます。Safari のプライベートブラウズや、'
          + '別のブラウザ（Chrome など）だと FANBOX のログインが渡らないことがあります。' })));

    }).catch(function (e) {
      U.clear(box);
      box.appendChild(el('p', { class: 'muted small', text: '作れませんでした：' + e.message }));
    });
  }

  /* 長い文字は、そのまま見せるより「コピー」で渡すほうが確実 */
  function copyRow(label, text) {
    var ta = ui.textarea({ value: text, readonly: true, rows: 3 });
    ta.addEventListener('focus', function () { ta.select(); });
    var btn = ui.btn(label, 'primary full', function () {
      var done = function () { ui.toast('コピーしました'); };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(function () { fallback(); });
      } else fallback();
      function fallback() {
        ta.select();
        try { document.execCommand('copy'); done(); }
        catch (e) { ui.toast('コピーできませんでした。枠の中を選んでコピーしてください', 'warn'); }
      }
    }, 'arrowDown');
    return el('div', { class: 'panel' }, [btn, ta]);
  }

  function notifyCard() {
    var N = DL.notify;
    var nf = N.settings();
    var st = N.status();
    var box = el('div', { class: 'card' });


    if (!st.ok) {
      box.appendChild(el('div', { class: 'alert warn mt' }, [
        el('span', { class: 'alert-icon' }, ui.icon('alert', 17)),
        el('span', { text: st.why })
      ]));
    }

    box.appendChild(el('div', { class: 'row-wrap mt' }, [
      nf.enabled
        ? ui.btn('この端末で受け取るのをやめる', 'ghost', function () {
            N.disable().then(function () { ui.toast('通知を止めました'); });
          }, 'close')
        : ui.btn('この端末で受け取る', 'primary', function () {
            ui.toast('登録しています…');
            N.enable().then(function (r) {
              ui.toast(r.ok ? '通知を受け取ります' : r.why, r.ok ? '' : 'danger');
              DL.app.render();
            });
          }, 'alert'),
      nf.enabled ? ui.btn('テスト送信', 'ghost', function () {
        N.testSend().then(function (r) {
          ui.toast(sendWord(r), r.ok ? '' : 'danger');
        }, function (e) { ui.toast(e.message, 'danger'); });
      }, 'refresh') : null,
      /* 宛先が切れているときの入れ直し。ふだんは開いたときに黙って直すが、
         「来ないな」と思ったときに自分で押せるようにもしておく */
      nf.enabled ? ui.btn('宛先を入れ直す', 'ghost', function () {
        ui.toast('確かめています…');
        N.check().then(function (r) {
          ui.toast(r.ok ? (r.fixed ? '入れ直しました' : '宛先は生きています')
            : '入れ直せませんでした（' + whyWord(r.why) + '）', r.ok ? '' : 'danger');
        });
      }, 'refresh') : null,
      ui.btn('様子を見る', 'ghost tiny', function () { notifyStateSheet(); }, 'info'),
      ui.btn('サーバーの鍵を作る', 'ghost tiny', function () { vapidSheet(); }, 'settings')
    ]));

    box.appendChild(el('h3', { class: 'sub-title mt', text: '知らせるもの' }));
    var rules = N.rules();
    if (!rules.length) {
      box.appendChild(ui.btn('よく使う組み合わせを入れる', 'ghost full mt', function () {
        saveRules(N.defaultRules());
        ui.toast('前日20時・当日8時・今日やること を入れました');
      }, 'plus'));
    } else {
      var list = el('div', { class: 'list' });
      rules.forEach(function (r) { list.appendChild(ruleRow(r)); });
      box.appendChild(list);
    }

    box.appendChild(ui.btn('知らせるものを足す', 'ghost full mt', function () { ruleSheet(null); }, 'plus'));
    return box;
  }

  function saveRules(rules) {
    S.updateSettings({ notify: Object.assign({}, DL.notify.settings(), { rules: rules }) });
    DL.notify.sync().catch(function () { /* つながらないときは次の機会に */ });
  }

  function ruleText(r) {
    var k = DL.notify.KINDS[r.kind] || {};
    // 勤務ごとに時刻が変わるもの（出かける前の雨）は、その並びをそのまま出す
    if ((k.times || []).length) {
      return k.times.map(function (t) {
        return (t.short || t.label) + ' ' + (r[t.key] || t.def);
      }).join('／');
    }
    if (r.when === 'beforeMin') return '開始の' + r.minutes + '分前';
    // 日数を使う種別（締切・入金など）は「◯日前」、そうでなければ「前日」
    if (r.when === 'beforeDay') return (k.days ? r.days + '日前の ' : '前日の ') + r.time;
    if (r.when === 'afterDay') return r.days + '日後の ' + r.time;
    return '当日の ' + r.time;
  }

  function ruleRow(r) {
    var k = DL.notify.KINDS[r.kind] || { label: r.kind };
    return el('div', { class: 'row' + (r.active ? '' : ' is-done') }, [
      el('div', { class: 'row-main', onclick: function () { ruleSheet(r); } }, [
        el('div', { class: 'row-title', text: k.label }),
        el('div', { class: 'row-sub' }, [
          ui.chip(ruleText(r), 'soft'),
          r.importantOnly ? ui.iconChip('alert', '重要だけ', 'warn') : null,
          !r.active ? ui.chip('停止中', 'ghosty') : null
        ])
      ]),
      el('span', { class: 'chev' }, ui.icon('chevronRight', 16))
    ]);
  }

  function ruleSheet(r) {
    var N = DL.notify;
    var isNew = !r;
    var v = r || { id: U.uid(), kind: 'lifeEvent', active: true, when: 'beforeDay',
                   time: '20:00', days: 3, minutes: 30, importantOnly: false };

    var kindSel = ui.select(Object.keys(N.KINDS).map(function (k) {
      return { value: k, label: N.KINDS[k].label };
    }), v.kind);
    var noteEl = el('p', { class: 'muted small' });
    var whenWrap = el('div', {});
    var timeIn = ui.input({ type: 'time', value: v.time });
    var daysIn = ui.input({ type: 'number', min: 1, max: 60, value: v.days });
    var minIn = ui.input({ type: 'number', min: 5, max: 720, step: 5, value: v.minutes });
    // 種別ごとの時刻（勤務の種別ごとに知らせる時刻を変えるときなど）
    var timeIns = {};
    var impIn = el('input', { type: 'checkbox', checked: !!v.importantOnly });
    // 種別ごとの数字（在庫のしきい値など）。使う種別だけが出す
    var numIns = {};
    var activeIn = el('input', { type: 'checkbox', checked: v.active !== false });
    var when = v.when;

    function draw() {
      var k = N.KINDS[kindSel.value] || {};
      noteEl.textContent = k.note || '';
      U.clear(whenWrap);
      var opts = k.whens || [];
      if (opts.map(function (o) { return o.value; }).indexOf(when) < 0) {
        when = opts.length ? opts[0].value : 'onDay';
      }
      // 選びようが1つしか無い種別では、選び口そのものを出さない
      if (opts.length > 1) {
        whenWrap.appendChild(ui.field('鳴らし方', ui.segmented(opts, when, function (val) { when = val; draw(); })));
      }

      if (when === 'beforeMin') {
        whenWrap.appendChild(ui.field('何分前', minIn));
      } else {
        // 日数を使う種別だけ、何日前（後）を聞く
        if (k.days && (when === 'beforeDay' || when === 'afterDay')) {
          whenWrap.appendChild(ui.field(when === 'afterDay' ? '何日後' : '何日前', daysIn));
        }
        if (!k.noTime) whenWrap.appendChild(ui.field('時刻', timeIn));
      }

      (k.times || []).forEach(function (t) {
        if (!timeIns[t.key]) timeIns[t.key] = ui.input({ type: 'time', value: v[t.key] || t.def });
        whenWrap.appendChild(ui.field(t.label, timeIns[t.key], t.hint));
      });

      (k.numbers || []).forEach(function (n) {
        if (!numIns[n.key]) {
          numIns[n.key] = ui.input({
            type: 'number', min: n.min, max: n.max,
            value: v[n.key] === undefined ? n.def : v[n.key]
          });
        }
        whenWrap.appendChild(ui.field(n.label, numIns[n.key]));
      });

      if (kindSel.value === 'lifeEvent') {
        whenWrap.appendChild(el('label', { class: 'row-check' }, [
          impIn, el('span', { text: '「重要」にした予定だけ知らせる' })
        ]));
      }
    }
    kindSel.addEventListener('change', draw);
    draw();

    var close = ui.sheet({
      title: isNew ? '知らせるものを足す' : '通知の設定',
      body: el('div', { class: 'form' }, [
        ui.field('種別', kindSel),
        noteEl,
        whenWrap,
        el('label', { class: 'row-check' }, [activeIn, el('span', { text: '有効にする' })]),
        !isNew ? ui.btn('これを削除', 'danger full mt', function () {
          saveRules(DL.notify.rules().filter(function (x) { return x.id !== v.id; }));
          close(); ui.toast('削除しました');
        }, 'trash') : null
      ]),
      actions: [
        ui.btn('キャンセル', 'ghost', function () { close(); }),
        ui.btn('保存', 'primary', function () {
          var next = {
            id: v.id, kind: kindSel.value, active: activeIn.checked, when: when,
            time: timeIn.value || '08:00', days: U.num(daysIn.value, 3),
            minutes: U.num(minIn.value, 30), importantOnly: impIn.checked
          };
          // 種別ごとの数字と時刻も持たせる
          ((N.KINDS[kindSel.value] || {}).numbers || []).forEach(function (n) {
            next[n.key] = numIns[n.key] ? U.num(numIns[n.key].value, n.def) : n.def;
          });
          ((N.KINDS[kindSel.value] || {}).times || []).forEach(function (t) {
            next[t.key] = (timeIns[t.key] && timeIns[t.key].value) || t.def;
          });
          var rules = DL.notify.rules().filter(function (x) { return x.id !== v.id; });
          rules.push(next);
          saveRules(rules);
          close();
          ui.toast('保存しました');
        })
      ]
    });
  }

  /* テスト送信の返事を、読める言葉にする */
  function sendWord(r) {
    if (!r) return '送れませんでした';
    var bad = (r.detail || []).filter(function (x) { return !(x.status === 201 || (x.status >= 200 && x.status < 300)); });
    if (r.ok && !bad.length) return '送りました。数秒で届きます';
    var why = bad.map(function (x) {
      return (x.name || '端末') + '：' + statusWord(x);
    }).join(' / ');
    return (r.sent ? r.sent + '台へ送りました。' : '送れませんでした。') + why;
  }

  /* 押し戻された理由。数字のままだと分からないので言い換える */
  function statusWord(x) {
    if (x.error) return x.error;
    if (x.status === 201 || (x.status >= 200 && x.status < 300)) return '届きました';
    if (x.status === 403) return '鍵が合いません（サーバーの鍵を入れ替えたときは、宛先を入れ直してください）';
    if (x.status === 404 || x.status === 410) return '宛先が切れています（宛先を入れ直してください）';
    if (x.status === 413) return '中身が大きすぎます';
    if (x.status === 429) return '送りすぎで断られました';
    return 'HTTP ' + x.status + (x.note ? '　' + x.note : '');
  }

  function whyWord(why) {
    return { off: '通知が切になっています', nosync: '同期の接続先が未設定です',
      perm: '通知が許可されていません', nokey: 'サーバーの鍵がありません' }[why] || why;
  }

  /* いま何件が控えているか、次はいつか */
  function notifyStateSheet() {
    var body = el('div', { class: 'form' }, el('p', { class: 'muted', text: '見に行っています…' }));
    ui.sheet({ title: '通知の様子', body: body });
    var items = DL.notify.build();
    DL.notify.state().then(function (st) {
      U.clear(body);
      var me = (st.subs || []).filter(function (x) { return x.deviceId === DL.notify.deviceId(); })[0];
      body.appendChild(el('div', { class: 'kv' }, [
        kvRow('サーバーの鍵（VAPID）', st.vapid ? '設定済み' : '未設定'),
        kvRow('受け取る端末', (st.subs || []).length + '台'),
        kvRow('この端末', me ? '登録されています' : '登録されていません'),
        kvRow('預けてある予定', st.queued + '件（これから ' + st.pending + '件）'),
        kvRow('送信済み', st.sent + '件'),
        kvRow('この端末で作った予定', items.length + '件'),
        kvRow('次に鳴るもの', st.next ? (fmtAt(st.next.at) + '　' + st.next.title) : 'なし')
      ]));
      /* 最後に送ったときの結果。届かない理由は、たいていここに出ている */
      if (st.last) {
        body.appendChild(el('h3', { class: 'sub-title mt', text: '最後に送ったとき' }));
        var lb = el('div', { class: 'kv' }, [
          kvRow('いつ', fmtAt(st.last.at)),
          kvRow('きっかけ', st.last.where === 'test' ? 'テスト送信' : '時刻が来たもの'),
          kvRow('結果', st.last.sent + '台へ送信' + (st.last.failed ? '／' + st.last.failed + '台 失敗' : ''))
        ]);
        (st.last.detail || []).forEach(function (d) {
          var who = d.device === DL.notify.deviceId() ? 'この端末'
            : (d.name || 'ほかの端末');
          lb.appendChild(kvRow(who, statusWord(d)));
        });
        body.appendChild(lb);
      }
      if (!me) {
        body.appendChild(ui.btn('この端末を入れ直す', 'primary full mt', function () {
          DL.notify.check().then(function (r) {
            ui.toast(r.ok ? '入れ直しました' : whyWord(r.why), r.ok ? '' : 'danger');
          });
        }, 'refresh'));
      }
      if (items.length) {
        body.appendChild(el('h3', { class: 'sub-title mt', text: 'これから鳴る予定（先頭10件）' }));
        var list = el('div', { class: 'list' });
        items.slice(0, 10).forEach(function (x) {
          list.appendChild(el('div', { class: 'row' }, el('div', { class: 'row-main' }, [
            el('div', { class: 'row-title', text: x.title }),
            el('div', { class: 'row-sub' }, [
              ui.chip(fmtAt(x.at), 'soft'),
              el('span', { class: 'muted small', text: x.body })
            ])
          ])));
        });
        body.appendChild(list);
      }
      body.appendChild(ui.btn('いま預け直す', 'ghost full mt', function () {
        DL.notify.sync().then(function (r) {
          ui.toast(r ? (r.queued + '件を預けました') : '通知が切になっています');
        }, function (e) { ui.toast(e.message, 'danger'); });
      }, 'refresh'));
    }, function (e) {
      U.clear(body);
      body.appendChild(el('p', { class: 'muted', text: '見に行けませんでした：' + e.message }));
    });
  }

  function kvRow(k, v) {
    return el('div', { class: 'kv-row' }, [
      el('span', { class: 'muted small', text: k }), el('strong', { text: String(v) })
    ]);
  }


  /* 通知に使う鍵（VAPID）をその場で作る。
     Cloudflare に貼るのは持ち主だけなので、作るところもここで済ませる。
     秘密鍵はアプリに保存しない（画面に出すだけ）。 */
  function vapidSheet() {
    var body = el('div', { class: 'form' });
    var close = ui.sheet({ title: '通知サーバーの鍵を作る', body: body });


    var out = el('div', { class: 'mt' });
    body.appendChild(ui.btn('作る', 'primary full', function () {
      crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
        .then(function (kp) {
          return Promise.all([
            crypto.subtle.exportKey('raw', kp.publicKey),
            crypto.subtle.exportKey('jwk', kp.privateKey)
          ]);
        }).then(function (r) {
          var pub = b64url(new Uint8Array(r[0]));
          var priv = r[1].d;                    // jwk の d がそのまま base64url
          U.clear(out);
          out.appendChild(keyRow('VAPID_PUBLIC', pub, 'シークレット'));
          out.appendChild(keyRow('VAPID_PRIVATE', priv, 'シークレット'));
          out.appendChild(keyRow('VAPID_SUBJECT', 'mailto:' + (S.settings.issuers[0] && S.settings.issuers[0].email || 'you@example.com'), '変数（テキスト）'));
          out.appendChild(el('p', { class: 'muted small mt', text:
            'あわせて、Worker の「トリガー」に Cron を1つ足してください（* * * * * ＝毎分）。これが通知を送るきっかけになります。' }));
        }).catch(function (e) { ui.toast('作れませんでした：' + e.message, 'danger'); });
    }, 'plus'));
    body.appendChild(out);
  }

  function keyRow(name, value, kind) {
    var inp = ui.input({ value: value, readonly: true });
    return el('div', { class: 'mt' }, [
      el('div', { class: 'row-sub' }, [ui.chip(name, 'soft'), ui.chip(kind, 'ghosty')]),
      el('div', { class: 'row-wrap' }, [
        inp,
        ui.btn('コピー', 'ghost tiny', function () { copyText(value); }, 'folder')
      ])
    ]);
  }

  function b64url(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  /* 同期の設定カード */
  function syncCard(s) {
    var c = s.sync;
    var card = el('div', { class: 'card' });

    if (!DL.sync.ready()) {
    }

    var urlInput = ui.input({ value: c.url, placeholder: 'https://....workers.dev', inputmode: 'url', autocapitalize: 'off', autocorrect: 'off', spellcheck: false });
    urlInput.addEventListener('change', function () {
      S.updateSync({ url: urlInput.value.trim(), rev: 0, baseSavedAt: '', lastError: '' });
    });
    card.appendChild(ui.field('接続先', urlInput));

    var tokenInput = ui.input({
      value: c.token, placeholder: '（未設定）', type: 'password',
      autocapitalize: 'off', autocorrect: 'off', spellcheck: false
    });
    tokenInput.addEventListener('change', function () {
      S.updateSync({ token: tokenInput.value.trim(), rev: 0, baseSavedAt: '', lastError: '' });
    });
    card.appendChild(ui.field('合鍵', tokenInput));
    card.appendChild(el('div', { class: 'row-wrap' }, [
      ui.btn(c.token ? '合鍵を作り直す' : '合鍵を作る', 'ghost tiny', function () {
        var make = function () {
          var t = DL.sync.makeToken();
          S.updateSync({ token: t, rev: 0, baseSavedAt: '', lastError: '' });
          ui.toast('合鍵を作りました。もう一方の端末にも同じものを入れてください');
        };
        if (!c.token) { make(); return; }
        ui.confirm('作り直すと、いまサーバーにあるデータは読めなくなります（各端末のデータは残ります）。', { danger: true, okText: '作り直す' })
          .then(function (ok) { if (ok) make(); });
      }, 'refresh'),
      c.token ? ui.btn('合鍵をコピー', 'ghost tiny', function () {
        copyText(c.token).then(function (ok) {
          ui.toast(ok ? 'コピーしました' : 'コピーできませんでした。合鍵の欄を長押しして選択してください', ok ? '' : 'warn');
        });
      }, 'projects') : null,
      c.token ? ui.btn('合鍵を表示', 'ghost tiny', function () {
        tokenInput.type = tokenInput.type === 'password' ? 'text' : 'password';
      }) : null
    ]));

    if (!DL.sync.ready()) return card;

    var enable = el('input', { type: 'checkbox', class: 'check', checked: !!c.enabled });
    enable.addEventListener('change', function () {
      S.updateSync({ enabled: enable.checked });
      if (enable.checked) {
        DL.sync.run().then(function (r) {
          if (r.status === 'error') return;
          if (r.status !== 'conflict') ui.toast('同期しました');
          DL.app.render();
        });
        // ここから見張りも始める（起動時に切ってあった場合のため）
        DL.sync.watch();
      }
    });
    card.appendChild(el('label', { class: 'row-check' }, [enable, el('span', { text: '自動で同期する' })]));


    card.appendChild(el('div', { class: 'info-row' }, [
      el('span', { class: 'info-k', text: 'この端末' }),
      el('span', { class: 'info-v', text: c.deviceName || DL.sync.deviceName() })
    ]));
    card.appendChild(el('div', { class: 'info-row' }, [
      el('span', { class: 'info-k', text: '最後の同期' }),
      el('span', { class: 'info-v', text: c.lastAt ? DL.sync.fmtAt(c.lastAt) + '（版 ' + c.rev + '）' : 'まだありません' })
    ]));
    if (c.lastError) {
      card.appendChild(el('div', { class: 'info-row' }, [
        el('span', { class: 'info-k', text: '前回のエラー' }),
        el('span', { class: 'info-v danger-text', text: c.lastError })
      ]));
    }

    card.appendChild(el('div', { class: 'row-wrap' }, [
      ui.btn('いま同期', 'primary', function () {
        DL.sync.run({ force: true }).then(function (r) {
          if (r.status === 'error' || r.status === 'conflict') return;
          ui.toast(r.status === 'pushed' ? 'この端末の内容を送りました'
            : r.status === 'pulled' ? 'サーバーの内容を取り込みました'
            : r.status === 'merged' ? '統合しました' : '変更はありませんでした');
          DL.app.render();
        });
      }, 'refresh'),
      ui.btn('接続をたしかめる', 'ghost', function () {
        DL.sync.test().then(function (r) {
          ui.toast(r.ok
            ? (r.exists ? 'つながりました（版 ' + r.rev + '・' + (r.by || '不明な端末') + 'が最後に保存）' : 'つながりました（サーバーはまだ空です）')
            : 'つながりません：' + r.message, r.ok ? '' : 'danger');
          DL.app.render();
        });
      }, 'cloud'),
      ui.btn('接続を解除', 'ghost', function () {
        ui.confirm('この端末の同期をやめます。端末内のデータもサーバーのデータもそのまま残ります。', { okText: '解除' })
          .then(function (ok) {
            if (!ok) return;
            S.updateSync({ enabled: false, url: '', token: '', rev: 0, baseSavedAt: '', lastAt: '', lastError: '' });
            ui.toast('解除しました');
          });
      })
    ]));

    return card;
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function () { return false; });
    }
    return Promise.resolve(false);
  }

  function mb(n) {
    n = U.num(n, 0);
    if (n < 1024) return n + 'B';
    if (n < 1024 * 1024) return Math.round(n / 1024) + 'KB';
    return (n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0) + 'MB';
  }

  /* 保存時刻を端末の時間帯で表示する（at は UTC の ISO 文字列） */
  function fmtAt(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso || '');
    return U.fmtYMDW(U.toISO(d)) + ' ' + U.pad(d.getHours()) + ':' + U.pad(d.getMinutes());
  }

  function backupFileName() { return '案件ポータル-' + U.today() + '.json'; }

  /* ファイルへ書き出す（iPhone では Safari のダウンロード先へ入る） */
  function exportToFile() {
    ui.download(backupFileName(), S.exportJSON(), 'application/json');
    ui.toast('書き出しました');
  }

  /* 共有シートから保存先を選んで書き出す */
  function shareToFile() {
    ui.shareFile(backupFileName(), S.exportJSON(), 'application/json').then(function (how) {
      if (how === 'cancelled') return;
      ui.toast(how === 'shared' ? '書き出しました' : '書き出しました（ダウンロード）');
    });
  }

  /* 端末内の控えの一覧から戻す */
  function backupListSheet() {
    var body = el('div', { class: 'form' }, el('p', { class: 'muted small', text: '読み込み中…' }));
    var close = ui.sheet({ title: '端末内の控え', body: body });

    S.listBackups().then(function (list) {
      U.clear(body);
      if (!list.length) {
        return;
      }
      var box = el('div', { class: 'list' });
      list.forEach(function (b) {
        var when = fmtAt(b.at);
        box.appendChild(el('div', { class: 'row backup-row' }, [
          el('div', { class: 'row-main' }, [
            el('div', { class: 'row-title' }, [
              ui.icon('backup', 15), el('span', { text: when })
            ]),
            el('div', { class: 'row-sub' }, [
              ui.chip(S.BACKUP_KIND_LABEL[b.kind] || b.kind, b.kind === 'auto' ? 'ghosty' : 'soft'),
              ui.chip('案件 ' + (b.projects === undefined ? '—' : b.projects) + '件', 'ghosty'),
              ui.chip(mb(b.size), 'ghosty')
            ])
          ]),
          ui.btn('戻す', 'ghost tiny', function () {
            ui.confirm(when + ' の状態に戻します。いまのデータは控えとして残します。', { okText: '戻す' })
              .then(function (ok) {
                if (!ok) return;
                S.restoreBackup(b.id).then(function (done) {
                  close();
                  ui.toast(done ? '戻しました' : '戻せませんでした', done ? '' : 'danger');
                });
              });
          }),
          el('button', {
            class: 'iconbtn small danger', 'aria-label': '削除',
            onclick: function () {
              S.removeBackup(b.id).then(function () { close(); backupListSheet(); });
            }
          }, ui.icon('trash', 15))
        ]));
      });
      body.appendChild(box);
    });
  }

  function numInput(value, onchange) {
    var i = ui.input({ type: 'number', inputmode: 'numeric', min: 0, value: U.num(value, 0) });
    i.addEventListener('change', function () { onchange(U.num(i.value, 0)); });
    return i;
  }

  /* 内容ごとのひと揃い（漫画・イラスト・デザイン）と、
     自分で名前を付けて作ったぶんを、ひとつの並びに出す */
  function tplCard() {
    var box = el('div', { class: 'card' }, [
      tplSummary('manga', '漫画', 'manga'),
      tplSummary('illust', 'イラスト', 'illust'),
      tplSummary('design', 'デザイン', 'design')
    ]);
    var mine = S.taskTemplates();
    box.appendChild(el('div', { class: 'tpl-mine', text: '自分で作ったもの' }));
    if (!mine.length) {
      box.appendChild(el('p', { class: 'muted small',
        text: 'まだありません。案件を作るときや、あとから基本タスクを足すときに選べます。' }));
    }
    mine.forEach(function (t) {
      box.appendChild(el('button', {
        type: 'button', class: 'tpl-summary', onclick: function () { ownSheet(t); }
      }, [
        el('div', {}, [
          el('strong', { text: t.name }),
          el('div', {
            class: 'muted small',
            text: t.steps.length
              ? t.steps.map(function (x) { return x.name; }).join(' → ')
              : 'まだ工程がありません'
          })
        ]),
        el('span', { class: 'chev' }, ui.icon('chevronRight', 16))
      ]));
    });
    if (mine.length < S.TASK_TEMPLATE_MAX) {
      box.appendChild(ui.btn('テンプレートを作る', 'ghost full', function () { ownSheet(null); }, 'plus'));
    }
    return box;
  }

  function tplSummary(cat, label, iconName) {
    var names = (S.settings.templates[cat] || []).map(function (t) { return t.name; });
    var list = names.length ? names.join(' → ') : 'まだ設定なし（自分の工程を登録できます）';
    return el('button', { class: 'tpl-summary', onclick: function () { tplSheet(cat, label); } }, [
      el('div', {}, [
        el('strong', {}, [ui.icon(iconName, 16), el('span', { text: label })]),
        el('div', { class: 'muted small', text: list })
      ]),
      el('span', { class: 'chev' }, ui.icon('chevronRight', 16))
    ]);
  }

  /**
   * 工程の並びを直す箱。items をその場で書き換える（入れ替えも削除も）。
   * 丸ごと入れ替えるときは items.length = 0 してから push し、redraw() を呼ぶ。
   * @returns {object} { node, redraw }
   */
  function stepList(items, defUnit) {
    var list = el('div', { class: 'tpl-edit' });
    function render() {
      U.clear(list);
      items.forEach(function (t, i) {
        var name = ui.input({ value: t.name });
        var weight = ui.input({ type: 'number', inputmode: 'numeric', min: 1, value: t.weight });
        var unit = ui.select([
          { value: 'page', label: 'ページ' }, { value: 'cut', label: '枚' },
          { value: 'item', label: '点' }, { value: 'none', label: '数量なし' }
        ], t.unit);
        name.addEventListener('input', function () { t.name = name.value; });
        weight.addEventListener('input', function () { t.weight = U.num(weight.value, 1); });
        unit.addEventListener('change', function () { t.unit = unit.value; });
        list.appendChild(el('div', { class: 'tpl-row' }, [
          name,
          el('div', { class: 'grid3' }, [
            weight, unit,
            el('div', { class: 'row-end' }, [
              el('button', { class: 'iconbtn small', text: '↑', onclick: function () { if (i > 0) { var x = items[i - 1]; items[i - 1] = items[i]; items[i] = x; render(); } } }),
              el('button', { class: 'iconbtn small', text: '↓', onclick: function () { if (i < items.length - 1) { var x = items[i + 1]; items[i + 1] = items[i]; items[i] = x; render(); } } }),
              el('button', { class: 'iconbtn small danger', 'aria-label': '削除', onclick: function () { items.splice(i, 1); render(); } }, ui.icon('close', 16))
            ])
          ])
        ]));
      });
      list.appendChild(ui.btn('行を追加', 'ghost full', function () {
        items.push({ name: '新しい工程', weight: 10, unit: defUnit || 'none' });
        render();
      }));
    }
    render();
    return { node: list, redraw: render };
  }

  /* 内容ごとのテンプレート編集（漫画・イラスト・デザイン） */
  function tplSheet(cat, label) {
    var items = U.clone(S.settings.templates[cat] || []);
    var ed = stepList(items, cat === 'manga' ? 'page' : 'cut');

    var body = el('div', { class: 'form' }, [
      ed.node,
      ui.btn('初期設定に戻す', 'ghost full', function () {
        items.length = 0;
        U.clone(S.TEMPLATES[cat]).forEach(function (t) { items.push(t); });
        ed.redraw();
      })
    ]);

    var close = ui.sheet({
      title: label + ' のテンプレート', body: body,
      actions: [
        ui.btn('キャンセル', 'ghost', function () { close(); }),
        ui.btn('保存', 'primary', function () {
          var t = U.clone(S.settings.templates);
          t[cat] = items;
          S.updateSettings({ templates: t });
          close(); DL.app.render(); ui.toast('保存しました');
        })
      ]
    });
  }

  /* 自分で作るテンプレート。名前を付けて、工程を好きに並べる。
     同じ「漫画」でも寄稿と新刊では工程が違うので、内容の3つだけでは足りない */
  function ownSheet(tpl) {
    var isNew = !tpl;
    var x = tpl ? U.clone(tpl) : { name: '', steps: [] };
    var nameIn = ui.input({ value: x.name || '', maxlength: 40, placeholder: '例）寄稿イラスト' });
    var items = (x.steps || []).map(function (t) { return U.clone(t); });
    var ed = stepList(items, 'cut');
    var close;

    /* まっさらから並べるのは骨なので、どれかを写してから直せるようにする */
    var sources = [['manga', '漫画'], ['illust', 'イラスト'], ['design', 'デザイン']]
      .concat(S.taskTemplates()
        .filter(function (o) { return isNew || o.id !== x.id; })
        .map(function (o) { return [o.id, o.name]; }));
    var from = el('div', { class: 'presets' }, sources.map(function (pair) {
      return el('button', {
        type: 'button', class: 'preset', text: pair[1],
        onclick: function () {
          items.length = 0;
          S.templateSteps(pair[0]).forEach(function (t) { items.push(U.clone(t)); });
          ed.redraw();
          if (!nameIn.value.trim()) nameIn.value = pair[1] + 'の写し';
        }
      });
    }));

    var body = el('div', { class: 'form' }, [
      ui.field('名前', nameIn, '案件を作るときに、この名前で選びます'),
      el('div', { class: 'field' }, [
        el('span', { class: 'field-label', text: 'ほかから写す' }), from,
        el('span', { class: 'field-hint', text: '写してから直すと早く作れます' })
      ]),
      ed.node
    ]);

    var actions = [ui.btn('キャンセル', 'ghost', function () { close(); })];
    if (!isNew) {
      actions.push(ui.btn('削除', 'ghost danger', function () {
        ui.confirm('「' + x.name + '」を削除します。すでに作った案件のタスクはそのままです。',
          { danger: true, okText: '削除' }).then(function (ok) {
          if (!ok) return;
          S.removeTaskTemplate(x.id);
          close(); DL.app.render(); ui.toast('削除しました');
        });
      }));
    }
    actions.push(ui.btn('保存', 'primary', function () {
      var name = nameIn.value.trim();
      if (!name) { ui.toast('名前を入れてください', 'warn'); return; }
      var ok = items.filter(function (t) { return String(t.name || '').trim(); });
      if (!ok.length) { ui.toast('工程を1つ以上入れてください', 'warn'); return; }
      if (!S.putTaskTemplate({ id: x.id, name: name, steps: items, at: x.at })) {
        ui.toast('テンプレートはこれ以上作れません', 'warn'); return;
      }
      close(); DL.app.render(); ui.toast('保存しました');
    }));

    close = ui.sheet({
      title: isNew ? 'テンプレートを作る' : 'テンプレートを直す',
      body: body, actions: actions
    });
  }

  /* ICS 書き出し */
  function icsSheet() {
    var withTasks = el('input', { type: 'checkbox', class: 'check' });
    var alarmSel = ui.select(sc.ICS_ALARMS.map(function (a) { return { value: a.value, label: a.label }; }),
      S.settings.icsAlarm || '');
    var body = el('div', { class: 'form' }, [
      ui.field('通知', alarmSel),
      el('label', { class: 'row-check' }, [withTasks, el('span', { text: '毎日のノルマも書き出す（予定が多くなります）' })])
    ]);
    var close = ui.sheet({
      title: 'カレンダーに書き出す', body: body,
      actions: [
        ui.btn('キャンセル', 'ghost', function () { close(); }),
        ui.btn('書き出す', 'primary', function () {
          S.updateSettings({ icsAlarm: alarmSel.value });
          ui.download('shimekiri.ics', sc.buildICS({ withTasks: withTasks.checked, alarm: alarmSel.value }), 'text/calendar');
          close(); ui.toast('書き出しました');
        })
      ]
    });
  }

  /* 読み込み方法（置き換え／統合）を選ぶ */
  function importSheet(text) {
    var info;
    try {
      info = S.inspectBackup(text);
    } catch (e) {
      ui.toast('読み込めませんでした：' + e.message, 'danger');
      return;
    }

    // どちらが新しいかを言い切る。取り違えて上書きするのがいちばん怖いので
    var verdict = info.newer === true
      ? { text: 'ファイルのほうが新しいデータです。「全て置き換え」で問題ありません。', cls: 'info' }
      : info.newer === false
        ? { text: 'この端末のほうが新しいデータです。「全て置き換え」を選ぶと、この端末の新しい変更が消えます。', cls: 'warn' }
        : { text: '保存日時が入っていないファイルです。どちらが新しいか判断できないので、中身をよく確かめてください。', cls: 'warn' };

    var body = el('div', { class: 'form' }, [
      el('div', { class: 'cmp' }, [
        cmpCol('ファイル', info.savedAt ? fmtAt(info.savedAt) : '日時なし',
          [info.projects + '件の案件', info.docs + '件の書類', info.issuers + 'つの名義', info.clients + '件の取引先']),
        cmpCol('この端末', S.state.savedAt ? fmtAt(S.state.savedAt) : '—',
          [S.projects().length + '件の案件',
           S.allDocs().length + '件の書類',
           S.issuers().length + 'つの名義',
           S.clients().length + '件の取引先'])
      ]),
      el('div', { class: 'alert ' + verdict.cls }, [
        el('span', { class: 'alert-icon' }, ui.icon(verdict.cls === 'warn' ? 'alert' : 'info', 17)),
        el('span', { text: verdict.text })
      ]),
      null
    ]);
    var close = ui.sheet({
      title: 'バックアップの読み込み', body: body,
      actions: [
        ui.btn('統合（無いものだけ追加）', 'ghost', function () { run('merge'); }),
        ui.btn('全て置き換え', 'danger', function () { run('replace'); })
      ]
    });
    function run(mode) {
      try {
        var r = S.importJSON(text, mode);
        close();
        if (r.mode === 'merge') {
          var parts = [];
          if (r.added) parts.push('案件 ' + r.added + '件');
          if (r.issuers) parts.push('名義 ' + r.issuers + 'つ');
          if (r.clients) parts.push('取引先 ' + r.clients + '件');
          ui.toast(parts.length ? parts.join('・') + 'を追加しました' : '追加するものはありませんでした');
        } else {
          ui.toast(r.total + '件に置き換えました');
        }
        DL.app.render();
      } catch (e) {
        ui.toast('読み込みに失敗しました：' + e.message, 'danger');
      }
    }
  }

  function cmpCol(title, when, lines) {
    return el('div', { class: 'cmp-col' }, [
      el('span', { class: 'cmp-t', text: title }),
      el('strong', { class: 'cmp-when', text: when }),
      el('div', { class: 'cmp-lines' }, lines.map(function (t) { return el('span', { text: t }); }))
    ]);
  }

  DL.views = DL.views || {};
  DL.views.settings = { render: render, importSheet: importSheet };
})(window.DL);
