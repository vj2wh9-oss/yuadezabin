/* データ層：localStorage への保存・読み込みと CRUD */
(function (DL) {
  'use strict';
  var U = DL.util;

  // 本体は IndexedDB（DL.db の kv ストア）に置く。
  // localStorage は IndexedDB が使えない環境のための控えと、旧データからの引き継ぎ元。
  var KEY = 'shimekiri-calendar.v1';
  var PREV_KEY = KEY + '.prev';   // 旧：読み込み前の状態を1世代だけ退避していた場所
  var SCHEMA = 2;

  /* ------- 既定のタスクテンプレート ------- */
  // weight は自動スケジュール時の日数配分の重み
  var TEMPLATES = {
    manga: [
      { name: 'プロット', weight: 10, unit: 'none' },
      { name: 'ネーム', weight: 22, unit: 'page' },
      { name: '下書き', weight: 18, unit: 'page' },
      { name: '線画', weight: 26, unit: 'page' },
      { name: '仕上げ', weight: 24, unit: 'page' }
    ],
    illust: [
      { name: 'ラフ', weight: 15, unit: 'cut' },
      { name: '下書き', weight: 15, unit: 'cut' },
      { name: '線画', weight: 20, unit: 'cut' },
      { name: '下塗り', weight: 12, unit: 'cut' },
      { name: '塗り', weight: 25, unit: 'cut' },
      { name: '仕上げ', weight: 13, unit: 'cut' }
    ],
    // デザインは案件ごとに工程が違うため、初期テンプレートは空にしておく
    design: []
  };

  var UNIT_LABEL = { page: 'P', cut: '枚', item: '点', none: '' };

  /* ------- 自分で作るテンプレート -------
     上の TEMPLATES は内容（漫画・イラスト・デザイン）ごとの決まったひと揃いだが、
     案件の形は人それぞれで、同じ「漫画」でも寄稿と新刊では工程が違う。
     そこで、名前を付けたテンプレートを自分で何本でも作れるようにしてある。
     設定の「基本タスクのテンプレート」で作り、案件を作るときに選ぶ。 */
  var TASK_TEMPLATE_MAX = 40;        // これ以上は作らない（選ぶのが大変になる）
  var TASK_TEMPLATE_STEP_MAX = 40;   // 1本に入れられる工程の数

  // 支援サイトのよく使う投稿先
  var SUPPORT_SITES = ['pixivFANBOX', 'Fantia', 'Ci-en', 'Patreon'];

  // 早割プリセット（イベント日から逆算する日数）
  var PRINT_PRESETS = [
    { label: '超早割', days: 35 },
    { label: '早割', days: 28 },
    { label: '通常', days: 14 },
    { label: '割増', days: 7 }
  ];

  /* 日常の予定に付ける色。
     勤務の着色（薄い黄・赤・青）を敷いた上に載るので、そこに埋もれないよう
     はっきりした色をそろえる。案件の落ち着いた青系とも見分けが付く */
  var EVENT_COLORS = [
    { value: '#0072f0', label: 'あお' },
    { value: '#00b3d4', label: 'みずいろ' },
    { value: '#00a651', label: 'みどり' },
    { value: '#f2b200', label: 'きいろ' },
    { value: '#ff6a00', label: 'オレンジ' },
    { value: '#f01c3c', label: 'あか' },
    { value: '#ff1f8a', label: 'ピンク' },
    { value: '#8b2fe8', label: 'むらさき' }
  ];

  /* 前のくすんだ配色。同じ意味の色へ置き換える */
  var OLD_EVENT_COLORS = {
    '#2fa36b': '#00a651', '#16a3b8': '#00b3d4', '#e0507f': '#ff1f8a',
    '#e07a3c': '#ff6a00', '#c9a227': '#f2b200', '#8b5cf6': '#8b2fe8'
  };

  /* 日常のカレンダーで、その日の働き方を1つだけ選んで色を敷く */
  var DUTIES = [
    { value: 'office', label: '出社' },
    { value: 'remote', label: 'リモートワーク' },
    { value: 'stay', label: '泊まり勤務' }
  ];

  /* 1日の時間の振り分け。案件と日常は分けず、同じものを使う。
     名前はその都度自由に書けるが、よく使うものは最初から出しておく。
     ここに無い名前を書いたときは、色を自動で振る */
  var TIME_LABELS = [
    { label: '睡眠', color: '#5b6b8c' },
    { label: '仕事', color: '#2563eb' },
    { label: '通勤', color: '#0ea5e9' },
    { label: '作業・制作', color: '#8b2fe8' },
    { label: '食事', color: '#f2b200' },
    { label: '家事', color: '#00a651' },
    { label: '自由時間', color: '#ff6a00' },
    { label: 'その他', color: '#94a3b8' }
  ];

  /* 前の作りでは決まった種類しか選べなかった。その値を名前に読み替える */
  var OLD_TIME_KIND = {
    sleep: '睡眠', work: '仕事', commute: '通勤', draw: '作業・制作',
    meal: '食事', chore: '家事', free: '自由時間', other: 'その他'
  };

  /* 名前を自由に書けるようにしたぶん、色はこちらで足りるだけ用意する */
  var TIME_EXTRA_COLORS = [
    '#e0457b', '#12a5b8', '#7a6a52', '#4c9a2a', '#c2410c', '#6d28d9',
    '#0f766e', '#a16207', '#9d174d', '#1d4ed8'
  ];

  /* ---- 行き来する地点 ----

     東京都港区と中野区を行ったり来たりするので、探し直さずに
     押すだけで切り替えられるよう、はじめから並べておく。 */

  var WEATHER_SEED = [
    { id: 'wp-minato', name: '東京都港区', lat: 35.6581, lon: 139.7515 },
    { id: 'wp-nakano', name: '東京都中野区', lat: 35.7045, lon: 139.6695 }
  ];

  /* ---- 1日の予定のひな型 ----

     勤務を選んだ日に、その日の帯をまとめて入れるためのもの。
     起床の時刻までを睡眠にして、そのあとの通勤と仕事を並べる。
     泊まり勤務は翌朝までまたぐので、24時（1440分）を超える値のまま持つ。
     はじめはこの3本を入れておき、あとは設定で好きに直せる・増やせる。 */

  var DAY_PRESET_SEED = [
    {
      id: 'dp-office', name: '出社の日', duty: 'office',
      blocks: [
        { label: '睡眠', start: 0, end: 355 },              // 〜5:55 起床
        { label: '通勤', start: 390, end: 480 },            // 6:30〜8:00
        { label: '仕事', start: 480, end: 990 },            // 8:00〜16:30
        { label: '通勤', start: 990, end: 1065 }            // 16:30〜17:45
      ]
    },
    {
      id: 'dp-remote', name: 'リモートの日', duty: 'remote',
      blocks: [
        { label: '睡眠', start: 0, end: 450 },              // 〜7:30 起床
        { label: '仕事', start: 480, end: 990 }             // 8:00〜16:30
      ]
    },
    {
      id: 'dp-stay', name: '泊まり勤務の日', duty: 'stay',
      blocks: [
        { label: '睡眠', start: 0, end: 840 },              // 〜14:00 起床
        { label: '通勤', start: 870, end: 960 },            // 14:30〜16:00
        { label: '仕事', start: 960, end: 1950 },           // 16:00〜翌8:30
        { label: '通勤', start: 1950, end: 2025 }           // 翌8:30〜翌9:45
      ]
    }
  ];

  var DAY_PRESET_MAX = 30;        // これ以上は作らない（選ぶのが大変になる）
  var DAY_PRESET_BLOCK_MAX = 40;  // 1本に入れられる帯の数（その日の帯と同じ上限）

  var DEFAULT_SETTINGS = {
    holidays: [],          // 休業日 'YYYY-MM-DD'（カレンダーの日別画面から指定する）
    // そのうち「泊まり勤務」で自動的に付いたぶん。勤務を外したらこれだけ戻す
    stayHolidays: [],
    stayHolidayInit: false,   // 前からある泊まり勤務の日に、一度だけ休みを当てたか
    bufferDays: 1,         // 締切の何日前までに終わらせるか
    // 発注ページ（yuadezabin.com）の置き場。選択肢の編集はここへ送る。
    // 空なら既定（https://order.yuadezabin.com）を使う
    orderSite: '',
    warnDays: 14,          // 締切が近いと警告する日数
    weekStart: 0,          // 0=日曜はじまり 1=月曜はじまり
    /* 1日の時間の円グラフで、予定名をどう並べるか。
       'around'＝円を囲うように縦をずらして置く（線は斜めでよい）
       'radial'＝これまで通り、その時刻の真外に置く（線は円に垂直） */
    pieLabels: 'around',
    /* カードの見た目。
       'bar'＝上辺に1本バーを通す組み（左端の色帯はやめる）
       'classic'＝左端に色の帯を立てる、これまでの組み */
    cardSkin: 'bar',
    /* 動きを控える（この端末だけ）。飾りの動きをはじめから出さず、
       地の網点も敷かない。電池を長く持たせたいときに入れる */
    calm: false,
    /* 飾りの動きを止めない（この端末だけ）。
       ふだんは電池のために、何周かしたら自分から止めている。
       これを入れると、その上限を外して回し続ける */
    loopFx: false,
    dailyLimit: 0,         // 1日の作業量の上限（0で無効）
    icsAlarm: 'P1D',       // .ics に入れる通知のタイミング
    lastBackupAt: '',      // 最後にファイルへ書き出した日
    autoBackup: true,      // 端末内への自動バックアップ（1日1回）
    autoBackupKeep: 30,    // 残す世代数
    lastAutoBackupAt: '',  // 最後に自動バックアップした日
    issuers: [],           // 名義（発行元）
    defaultIssuerId: '',   // 既定の名義
    scopeIssuerId: '',     // 表示を絞り込む名義（空＝すべて）
    clients: [],           // 取引先
    folders: [],           // 共有ファイルのフォルダ [{id,name,createdAt}]
    // ファイルとフォルダの対応 { ファイルID: フォルダID }。
    // R2 のメタ情報ではなくここに持つ理由：R2 はメタ情報だけの更新ができないため、
    // フォルダを移すたびにファイルを丸ごと入れ直すことになってしまう。
    fileFolders: {},
    // 支援サイト（pixivFANBOX）の月ごとの支援金 [{ym:'2026-01', amount:12345}]
    fanbox: [],
    expenses: [],          // 経費 [{id,book,date,amount,category,vendor,memo,projectId,issuerId,fileId}]
    lifeBudget: 0,         // 日常（家計簿）の1ヶ月の予算。0で無効
    /* ひと月の締め日。6 なら「7日〜翌月6日」でひと月を数える。
       クレジットカードの請求が6日締めなので、そこに合わせる。
       0 にすると、これまでどおりカレンダーの月で数える */
    closeDay: 6,
    // 締め日を入れたときに、固定費の月の覚え書きを合わせ直したか（1度きりの後始末）
    closeDayInit: false,
    // 自分で足した科目。もとから入っている科目のうしろに並ぶ
    expenseCategories: { work: [], life: [] },
    recurring: [],         // 固定費 [{id,book,name,amount,category,day,startYm,lastYm,active}]
    /* 出ていくお金の年表。年払い・隔月・数年に一度のもの。
       固定費（recurring）が「毎月きまって出るもの」なのに対して、
       こちらは「忘れたころに大きく出ていくもの」を持つ。
       [{id, name, amount, book, category, vendor, memo,
         kind:'cycle'（n ヶ月ごと）|'dates'（年の決まった日）|'once'（一度きり）,
         months, next:'YYYY-MM-DD', dates:['MM-DD', …], saveUp, active, at}] */
    outgo: [],
    /* 払い終えたぶんの印 { '<id>|YYYY-MM-DD': {at, amount, expenseId} }。
       何度も催促しないため、そして年表に済みの印を出すために持つ */
    outgoPaid: {},
    // 自分で決める分類。科目とは別に、種別ごとに見返すための札
    tags: [],              // [{id,name,color,order}]
    // 頒布物（本・グッズ）と、その出入り
    items: [],             // [{id,title,kind,price,unitCost,releaseDate,projectId,memo,archived}]
    stock: [],             // [{id,itemId,date,kind,qty,price,place,projectId,memo}]
    // 日常の予定。案件のカレンダーとは混ぜず、上部の切替ボタンで見る側を選ぶ
    events: [],            // [{id,date,days,title,start,end,memo,color,important,repeat,until}]
    duties: {},            // その日の働き方 { 'YYYY-MM-DD': 'office'|'remote'|'stay' }
    // ROOM RESERVE（ルームシェアの予定表）の取り込み。
    // seen は、一度入れた向こうの予定の id（二度入れないため）
    roomReserve: { url: '', color: '#00b3d4', lastAt: '', watch: false, watchAuto: true, mail: '', seen: {} },
    /* 見張りの様子（同期サーバーから取ってきたもの）。
       端末ごとに持つ。もとは向こうにあるので、持ち出さなくてよい */
    roomWatch: { at: '', lastAt: '', lastOk: true, why: '', mailReady: false, changes: [] },
    // 1日の時間の振り分け { 'YYYY-MM-DD': [{id,kind,start,end,memo}] }。
    // start/end は 0時からの分。夜勤で日をまたぐぶんは 1440 を超える値で持つ
    timeblocks: {},
    // ホームの「今日やること」から外した予定 { '<予定ID>|YYYY-MM-DD': true }。
    // カレンダーからは消さないので、いつでも戻せる
    eventDone: {},
    // 勤務実績を入れ終えた日 { 'YYYY-MM-DD': true }。
    // 勤務のある日は、仕事が終わる頃にホームでうながす
    dutyLogDone: {},
    calMode: 'work',       // カレンダーの表示（work=案件 / life=日常）。この端末だけのもの
    // 通知の決まりごと [{id,kind,active,when,time,days,minutes,importantOnly}]
    notify: { enabled: false, rules: [] },
    notifyDevice: {},      // この端末の通知の登録（端末ごと。同期には送らない）
    sync: {                // 同期サーバーの接続情報（この端末だけのもの）
      url: '', token: '', enabled: false, deviceName: '',
      rev: 0,              // 最後にやりとりした版番号
      baseSavedAt: '',     // 同期した時点の savedAt（以後の変更の有無を見る）
      lastAt: '', lastError: ''
    },
    // 1日の記録（デイリーログ）{ 'YYYY-MM-DD': {text, mood, weather, updatedAt} }
    logs: {},
    // 採用した献立 { 'YYYY-MM-DD': {meals, shopping, total, servings, note, at} }
    menus: {},
    // まとめて作ったときの期間 {from,to}。まとめ買いリストを開くのに使う
    menuPlan: null,
    // 自分で足した買うもの（献立とは別に、ホームの買い物リストへ出す）
    shopping: [],          // [{id,name,qty,price,got,at}]
    // 実際に払った値段の控え { '<ならした名前>': {name, price, at} }
    prices: {},
    // 作った料理の評価とメモ { '<ならした名前>': {name, stars, memo, at} }
    dishNotes: {},
    /* カードの決済通知から取り込んだぶん。
       経費にはまだ入れず、ここでいったん預かる（取込済み情報）。
       [{id,at,date,time,store,amount,raw}] */
    /* 即売会のチケット。1つの即売会につき1枚。
       その即売会の原稿（新刊など）・頒布物・準備を、この下にまとめる。
       [{id, name, date, venue, space, memo, prep:[{id,name,done}]}] */
    tickets: [],
    /* 券の顔に使うロゴの持ち物入れ。一度入れたものは、次に券を作るときも選べる。
       [{id, ref:'img:…' か dataURL, name, at}] */
    logos: [],
    /* ロゴの余白を切り詰め直したかどうかの印（1度きりの後始末） */
    logoFit: 0,
    /* カレンダーの見た目。'new'（試している新しいほう）か 'classic'（前のまま）。
       この端末だけの設定 */
    calSkin: 'new',
    /* 準備のプリセット。券の「準備」からまとめて呼び出す。中身は設定で直す。
       [{id, name, items:['おつり両替', …], at}] */
    prepSets: [],
    /* 最初のプリセットを入れたかどうかの印。消したものが戻ってこないようにする */
    prepSetsInit: false,
    cardInbox: [],
    /* 片づけた通知の id。経費に入れたぶんも、捨てたぶんもここに残す。
       サーバー側の消し込みに取りこぼしがあっても、二度と戻ってこないようにする */
    cardDone: [],
    /* 決済通知の名前の言い換え。辞書引きのように使う
       [{id, from:'SUICAKEITAIKESSAI', to:'Suica', book:'life', category:'交通費'}] */
    cardMap: [],
    /* METEO LOCK の金庫。中身（サービス名・ID・パスワード）は暗号のかたまりで、
       ここには読める形では一切入らない。合言葉から作る鍵でしか開かない。
       { v, iter, salt, wrapIv, wrapped, iv, data, at } */
    lock: null,
    // いま手元に置いてあるプロット（1つだけ）
    plot: null,
    /* 筋トレ。体づくりの計画と記録
       { profile, weights:[{date,kg,fat,muscle,from}], plans:{date:計画},
         logs:{date:記録}, loads:{種目名:{kg,at}} } */
    fit: null,
    // 貯金（貯蓄用の口座）。残高は銀行から読むか、手で入れる
    // { goal, at, total, accounts:[{id,name,balance}], history:{'YYYY-MM-DD': 残高} }
    savings: { goal: 0, at: '', total: 0, accounts: [], history: {} },
    /* からだの台帳。体重とトレーニングの隣に置く、通院・服薬・健診 */
    // くすり [{id, name, dose, times:['morning',…], weekdays:[0-6], from, until, memo, active}]
    meds: [],
    // 飲んだ印 { 'YYYY-MM-DD': { '<くすりID>|<いつ>': true } }
    medLog: {},
    // 通院 [{id, date, time, place, dept, reason, cost, memo, next, expenseId}]
    visits: [],
    // 健診 [{id, date, name, memo, values:{<数値のキー>: 数}}]
    checkups: [],
    /* 家事の周期表。「前にやった日から数えて次」で回す
       [{id, name, every（日）, lastAt, log:[日付], from, place, memo, active}] */
    chores: [],
    /* 備えの棚。期限のある備蓄（ローリングストック）と、減っていく消耗品
       [{id, name, kind:'stock'|'use', unit, need, lots:[{id,until,qty}],
         have, days, lastAt, lead, price, place, memo, queuedAt, active}] */
    supplies: [],
    /* 冷蔵庫の中身（食材）。買ってきたものを、しまうときに期限を入れて持つ。
       袋を開けてジップロックに移すと期限が分からなくなる——それを防ぐためのもの
       [{id, name, qty, unit, where:'fridge'|'freezer'|'room', until, from, openedAt, memo}] */
    fridge: [],
    /* ゴミの日 [{id, name, color, weekdays:[0-6], weeks:[1-5]（空＝毎週）, memo, active}] */
    trash: [],
    /* 出した印 { 'YYYY-MM-DD|<ゴミのID>': true } */
    trashDone: {},
    // 家にある調味料 [{id, name, qty, unit, until}]
    pantry: [],
    // 残り物 [{id, name, qty, unit, until, kept}]。kept＝食材ではない作り置き
    leftovers: [],
    // 天気を出す地点（Open-Meteo）。予報そのものは端末ごとに持つ
    /* いま見ている地点。はじめは港区 */
    weather: { name: WEATHER_SEED[0].name,
      lat: WEATHER_SEED[0].lat, lon: WEATHER_SEED[0].lon },
    /* 行き来する地点。押すだけで切り替える（位置情報は使わない）
       [{id, name, lat, lon}] */
    weatherPlaces: U.clone(WEATHER_SEED),
    weatherPlacesInit: true,    // 前からある端末に入れ直したか（1度きり）
    // 予報は地点ごとに取っておく { '緯度,経度': { at, key, name, days, now } }
    weatherCache: {},
    docSeq: { estimate: {}, invoice: {}, receipt: {} },  // 書類番号の連番（年ごと）
    taxRate: 10,           // 消費税率(%)
    withholdingRate: 10.21,// 源泉徴収税率(%)
    templates: U.clone(TEMPLATES),
    // 自分で作ったテンプレート [{ id, name, steps:[{name,weight,unit}], at }]
    taskTemplates: [],
    // 1日の予定のひな型 [{ id, name, duty, blocks:[{label,start,end}], at }]
    dayPresets: U.clone(DAY_PRESET_SEED),
    dayPresetsInit: true    // 前からある端末に入れ直したか（1度きり）
  };

  /* 端末ごとの設定。同期・読み込み・復元で持ち込まず、この端末のものを守る */
  var LOCAL_SETTING_KEYS = ['sync', 'scopeIssuerId', 'calMode', 'notifyDevice', 'lastBackupAt', 'lastAutoBackupAt',
    'calm',            // 動きを控えるかどうかは、端末ごとに決める
    'loopFx',          // 動きを止めないかどうかも、端末ごとに決める
    'calSkin',         // カレンダーの見た目も、端末ごとに決める
    'weatherCache',    // 取ってきた予報は端末ごと。地点（weather）のほうは同期する
    'crmFace',         // 顔での解錠は、その端末に入っている鍵なので持ち出さない
    'roomWatch',       // 見張りの様子は、同期サーバーから取ってくるので持ち出さない
    /* METEO LOCK。金庫そのもの（settings.lock）は暗号のまま同期するが、
       この3つは端末のものなので持ち出さない。
       lockFace … 顔で開けるための、この端末だけの包み
       lockOpts … 自動で鍵をかけるまでの時間など
       lockGuard … 合言葉を間違えた回数と、次に試せる時刻 */
    'lockFace', 'lockOpts', 'lockGuard'];

  var state = null;
  var listeners = [];

  /* next の中の端末ごとの設定を、prev（いまの端末の値）で上書きする */
  function keepLocal(prev, next) {
    LOCAL_SETTING_KEYS.forEach(function (k) {
      if (prev && prev[k] !== undefined) next[k] = prev[k];
      else delete next[k];
    });
    return next;
  }

  function defaultState() {
    return seedPrepSets({ schema: SCHEMA, settings: U.clone(DEFAULT_SETTINGS), projects: [] });
  }

  /* localStorage の控えを読む（壊れていれば null） */
  function readLocal() {
    var raw = null;
    try { raw = localStorage.getItem(KEY); } catch (e) { return null; }   // プライベートモード等
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (e) {
      console.error('控えの読み込みに失敗しました', e);
      return null;
    }
  }

  /* localStorage から読む（IndexedDB が空／使えないときの入口） */
  function load() {
    var data = readLocal();
    state = data ? migrate(data) : defaultState();
    return state;
  }

  /**
   * 起動時の読み込み。
   * 本体は IndexedDB だが、書き込みが間に合わないまま閉じた場合に備えて
   * localStorage の控えと savedAt を比べ、新しいほうを採用する。
   * @returns {Promise} 読み込み後の state
   */
  function init() {
    var local = readLocal();
    return DL.db.get('kv', 'state').then(function (rec) {
      var idb = rec && rec.v ? rec.v : null;

      if (idb && local && U.cmp(String(local.savedAt || ''), String(idb.savedAt || '')) > 0) {
        // 控えのほうが新しい。画像は控えから外れていることがあるので IndexedDB 側で補う
        state = migrate(withImagesFrom(local, idb));
        return writeIDB();
      }
      if (idb) { state = migrate(idb); return null; }

      state = local ? migrate(local) : defaultState();   // 旧データの引き継ぎ／初回
      return writeIDB();
    }).catch(function (e) {
      console.error('読み込みに失敗しました', e);
      load();
    }).then(adoptOldSnapshot).then(function () { return state; });
  }

  /* 控えから復帰するとき、抜けている画像だけ IndexedDB 側から戻す */
  function withImagesFrom(target, source) {
    if (!target.compact || !source) return target;
    var by = {};
    (source.settings && source.settings.issuers || []).forEach(function (x) { by[x.id] = x; });
    (target.settings && target.settings.issuers || []).forEach(function (x) {
      var src = by[x.id];
      if (!src) return;
      if (!x.logo) x.logo = src.logo || '';
      if (!x.seal) x.seal = src.seal || '';
    });
    // 頒布物の表紙も同じように戻す
    var byItem = {};
    (source.settings && source.settings.items || []).forEach(function (x) { byItem[x.id] = x; });
    (target.settings && target.settings.items || []).forEach(function (x) {
      if (!x.cover && byItem[x.id]) x.cover = byItem[x.id].cover || '';
    });
    // チケットのロゴと、持ち物入れのぶんも同じように戻す
    var byTicket = {};
    (source.settings && source.settings.tickets || []).forEach(function (x) { byTicket[x.id] = x; });
    (target.settings && target.settings.tickets || []).forEach(function (x) {
      if (!x.logo && byTicket[x.id]) x.logo = byTicket[x.id].logo || '';
    });
    var byLogo = {};
    (source.settings && source.settings.logos || []).forEach(function (x) { byLogo[x.id] = x; });
    (target.settings && target.settings.logos || []).forEach(function (x) {
      if (!x.ref && byLogo[x.id]) x.ref = byLogo[x.id].ref || '';
    });
    delete target.compact;
    return target;
  }

  /* 旧 localStorage の1世代スナップショットを、バックアップ世代へ引き取る */
  function adoptOldSnapshot() {
    var raw = null;
    try { raw = localStorage.getItem(PREV_KEY); } catch (e) { return null; }
    if (!raw) return null;
    return DL.db.put('backups', {
      id: U.uid(), at: new Date().toISOString(), kind: 'legacy',
      note: '以前の「直前の状態」', size: raw.length, data: raw
    }).then(function (ok) {
      if (ok) { try { localStorage.removeItem(PREV_KEY); } catch (e) { /* 残っても害はない */ } }
    });
  }

  function migrate(data) {
    var s = data || {};
    s.schema = SCHEMA;
    s.settings = Object.assign(U.clone(DEFAULT_SETTINGS), s.settings || {});
    delete s.settings.offDays;   // 曜日単位の休みは廃止した（古いデータから取り除く）
    delete s.settings.fanboxIssuerId;   // 支援金は名義で分けなくなった
    s.settings.templates = Object.assign(U.clone(TEMPLATES), s.settings.templates || {});
    s.settings.taskTemplates = (s.settings.taskTemplates || []).map(normalizeTaskTemplate);
    s.settings.sync = Object.assign(U.clone(DEFAULT_SETTINGS.sync), s.settings.sync || {});
    s.settings.clients = (s.settings.clients || []).map(normalizeClient);
    s.settings.folders = (s.settings.folders || []).map(normalizeFolder);
    s.settings.fileFolders = s.settings.fileFolders || {};
    s.settings.fanbox = normalizeFanbox(s.settings.fanbox);
    s.settings.expenses = (s.settings.expenses || []).map(normalizeExpense);
    s.settings.recurring = (s.settings.recurring || []).map(normalizeRecurring);
    migrateCloseDay(s);
    s.settings.weatherPlaces = normalizeWeatherPlaces(s.settings.weatherPlaces);
    migrateWeatherPlaces(s);
    migrateDayPresets(s);
    /* 予報は地点ごとの入れものに変えた。前の形（1つぶんの予報）は捨てる
       （取り直せばいいもので、形を合わせる値打ちがない） */
    var wc = s.settings.weatherCache;
    if (!wc || typeof wc !== 'object' || wc.days) s.settings.weatherCache = {};
    s.settings.outgo = (s.settings.outgo || []).map(normalizeOutgo);
    s.settings.outgoPaid = normalizeOutgoPaid(s.settings.outgoPaid);
    s.settings.meds = (s.settings.meds || []).map(normalizeMed);
    s.settings.medLog = normalizeMedLog(s.settings.medLog);
    s.settings.visits = (s.settings.visits || []).map(normalizeVisit);
    s.settings.checkups = (s.settings.checkups || []).map(normalizeCheckup);
    s.settings.supplies = (s.settings.supplies || []).map(normalizeSupply);
    s.settings.chores = (s.settings.chores || []).map(normalizeChore);
    s.settings.fridge = (s.settings.fridge || []).map(normalizeFridge);
    s.settings.trash = (s.settings.trash || []).map(normalizeTrash);
    s.settings.trashDone = normalizeTrashDone(s.settings.trashDone);
    s.settings.tags = (s.settings.tags || []).map(normalizeTag);
    s.settings.expenseCategories = normalizeExpenseCategories(s.settings.expenseCategories);
    s.settings.items = (s.settings.items || []).map(normalizeItem);
    s.settings.stock = (s.settings.stock || []).map(normalizeMove);
    s.settings.events = (s.settings.events || []).map(normalizeEvent);
    s.settings.duties = normalizeDuties(s.settings.duties);
    s.settings.timeblocks = normalizeTimeblocks(s.settings.timeblocks);
    s.settings.roomReserve = normalizeRoomReserve(s.settings.roomReserve);
    s.settings.roomWatch = normalizeRoomWatch(s.settings.roomWatch);
    s.settings.holidays = (s.settings.holidays || []).filter(U.isISO);
    // 手で休みを外した日は、自動で付けた記録のほうも落とす（また付け直さないため）
    s.settings.stayHolidays = (s.settings.stayHolidays || []).filter(function (d) {
      return U.isISO(d) && s.settings.holidays.indexOf(d) >= 0;
    });
    // 泊まり勤務は案件の休みにする決まりにしたので、前からある日にも一度だけ当てる
    if (!s.settings.stayHolidayInit) {
      Object.keys(s.settings.duties).forEach(function (d) {
        if (s.settings.duties[d] !== 'stay') return;
        if (s.settings.holidays.indexOf(d) < 0) s.settings.holidays.push(d);
        if (s.settings.stayHolidays.indexOf(d) < 0) s.settings.stayHolidays.push(d);
      });
      s.settings.stayHolidayInit = true;
    }
    /* 出かける前の雨の知らせ。頼まれて作った決まりごとなので、
       もう通知を使っている人にも一度だけ入れておく（あとは設定から変えられる） */
    if (!s.settings.rainRuleInit) {
      var nf = s.settings.notify;
      if (nf && nf.rules && nf.rules.length
        && !nf.rules.filter(function (r) { return r.kind === 'rain'; }).length) {
        nf.rules.push({ id: U.uid(), kind: 'rain', active: true, when: 'duty',
          officeTime: '06:20', stayTime: '14:20', pop: 50 });
      }
      s.settings.rainRuleInit = true;
    }
    s.settings.eventDone = normalizeEventDone(s.settings.eventDone);
    s.settings.dutyLogDone = normalizeDutyLogDone(s.settings.dutyLogDone);
    s.settings.logs = normalizeLogs(s.settings.logs);
    s.settings.menus = normalizeMenus(s.settings.menus);
    s.settings.shopping = (s.settings.shopping || []).map(normalizeShopItem)
      .filter(function (x) { return x.name; });
    s.settings.prices = normalizePrices(s.settings.prices);
    s.settings.dishNotes = normalizeDishNotes(s.settings.dishNotes);
    s.settings.savings = normalizeSavings(s.settings.savings);
    s.settings.cardInbox = (s.settings.cardInbox || []).map(normalizeCardItem)
      .filter(function (x) { return x.amount > 0; });
    s.settings.cardDone = (s.settings.cardDone || []).map(String).slice(0, CARD_DONE_MAX);
    s.settings.cardMap = (s.settings.cardMap || []).map(normalizeCardMap)
      .filter(function (x) { return x.from; });
    // METEO LOCK の金庫。形だけそろえる（中身は暗号のままなので触らない）
    s.settings.lock = (s.settings.lock && s.settings.lock.data && s.settings.lock.salt)
      ? normalizeLockBox(s.settings.lock) : null;
    s.settings.plot = normalizePlot(s.settings.plot);
    s.settings.fit = normalizeFit(s.settings.fit);
    s.settings.pantry = (s.settings.pantry || []).map(normalizePantry);
    s.settings.leftovers = (s.settings.leftovers || []).map(normalizeLeftover);
    s.settings.notify = normalizeNotify(s.settings.notify);
    s.settings.docSeq = migrateDocSeq(s.settings.docSeq);
    s.projects = (s.projects || []).map(normalizeProject);
    s.settings.tickets = (s.settings.tickets || []).map(normalizeTicket);
    s.settings.logos = (s.settings.logos || []).map(normalizeLogo)
      .filter(function (x) { return x.ref; }).slice(0, LOGO_MAX);
    /* すでに券に貼ってある絵は、持ち物入れにも入れておく。
       持ち物入れを作る前に登録したぶんが、あとから選べるようにするため */
    (s.settings.tickets || []).forEach(function (t) {
      if (!t.logo) return;
      var had = s.settings.logos.filter(function (x) { return x.ref === t.logo; }).length;
      if (had || s.settings.logos.length >= LOGO_MAX) return;
      s.settings.logos.push(normalizeLogo({ ref: t.logo, name: t.name }));
    });
    s.settings.prepSets = (s.settings.prepSets || []).map(normalizePrepSet).slice(0, PREP_SET_MAX);
    seedPrepSets(s);
    buildTickets(s);
    return s;
  }

  /* チケットを組み立てる。

     もとは案件が1件ずつ並んでいた。同じ即売会に出す新刊・グッズ・ポスターも、
     同じ取引先からの依頼も、同じ支援サイトへの投稿も、別々に並んでいた。
     これを「1枚のチケット」にまとめる。
     中身（案件そのもの）は触らず、束ねる紙をかぶせるだけ。

     束ねかたは種別ごとに違う。
       即売会 … イベント名と開催日が同じもの
       仕事　 … 取引先が同じもの
       支援　 … サイトが同じもの
     名前が入っていない古いものは、その案件の名前で1枚にする。 */
  function buildTickets(s) {
    var list = s.settings.tickets;
    var byKey = {};
    list.forEach(function (t) { byKey[ticketKey(t.kind, t.name, t.date)] = t; });

    (s.projects || []).forEach(function (p) {
      if (p.ticketId && list.filter(function (t) { return t.id === p.ticketId; }).length) return;
      var kind = p.kind;
      var name = ticketNameOf(p);
      var date = kind === 'event' ? (p.eventDate || '') : '';
      var key = ticketKey(kind, name, date);
      var t = byKey[key];
      if (!t) {
        t = normalizeTicket({
          kind: kind, name: name, date: date,
          venue: p.venue || '', space: p.space || '',
          createdAt: p.createdAt
        });
        list.push(t);
        byKey[key] = t;
      }
      // 会場とスペースは、入っているほうを採る（片方にしか無いことがある）
      if (!t.venue && p.venue) t.venue = p.venue;
      if (!t.space && p.space) t.space = p.space;
      p.ticketId = t.id;
    });
    s.settings.tickets = list;
    return s;
  }

  /** その案件が入るチケットの名前。束ねる手がかりになるものを採る */
  function ticketNameOf(p) {
    if (p.kind === 'work') return String(p.client || p.title || '仕事').trim();
    if (p.kind === 'support') return String(p.site || p.title || '支援サイト').trim();
    return String(p.eventName || p.title || '即売会').trim();
  }

  function ticketKey(kind, name, date) {
    return String(kind || 'event') + '\u0000'
      + String(name || '').trim() + '\u0000' + String(date || '');
  }

  var TICKET_KINDS = ['event', 'work', 'support'];
  var TICKET_FALLBACK = { event: '即売会', work: '仕事', support: '支援サイト' };
  var TICKET_STOCK_MAX = 200;

  function normalizeTicket(t) {
    t = t || {};
    var str = function (v, n) { return String(v == null ? '' : v).trim().slice(0, n); };
    var kind = TICKET_KINDS.indexOf(t.kind) >= 0 ? t.kind : 'event';
    return {
      id: t.id || U.uid(),
      kind: kind,
      name: str(t.name, 80) || TICKET_FALLBACK[kind],
      date: U.isISO(t.date) ? t.date : '',
      venue: str(t.venue, 80),
      space: str(t.space, 40),
      /* 券の顔になるロゴ。ふだんは絵の置き場の鍵（'img:…'）を持つ。
         サーバーが絵の受け口を持っていないときだけ、dataURL をそのまま持つ */
      logo: normalizeImageRef(t.logo),
      memo: String(t.memo || '').slice(0, 2000),
      prep: (t.prep || []).map(function (x) {
        return {
          id: x.id || U.uid(),
          name: str(x.name, 60) || '準備',
          done: !!x.done
        };
      }).slice(0, 200),
      /* 当日そこへ持っていく頒布物。登録してある在庫から選んで部数を入れる。
         back（持ち帰り）は、イベントが終わってから入れる。
         販売数 ＝ 持ち込み − 持ち帰り。在庫そのものは、集計を記録したときに動く */
      stock: (t.stock || []).map(normalizeTicketStock)
        .filter(function (x) { return x.itemId; }).slice(0, TICKET_STOCK_MAX),
      createdAt: t.createdAt || new Date().toISOString()
    };
  }

  var LOGO_MAX = 60;

  /* 持ち物入れの1枚 */
  function normalizeLogo(x) {
    x = x || {};
    return {
      id: x.id || U.uid(),
      ref: normalizeImageRef(x.ref),
      name: String(x.name == null ? '' : x.name).trim().slice(0, 40),
      at: x.at || new Date().toISOString()
    };
  }

  /* ---------------- 準備のプリセット ----------------

     即売会のたびに同じものを並べ直すのは手間なので、
     名前を付けてしまっておき、券の「準備」からまとめて呼び出す。
     中身は設定（作業と表示 →「準備のプリセット」）で直す。 */

  var PREP_SET_MAX = 20;        // プリセットそのものの数
  var PREP_SET_ITEM_MAX = 60;   // 1つのプリセットに入れられる数

  /* はじめの一度だけ入れておくプリセット。すぐ呼び出して試せるように。
     いらなければ設定から消せる */
  var STARTER_PREP = ['おつり両替', '敷き布', 'お品書き', '値札', '見本誌', 'ブックスタンド',
    '名刺・フライヤー', 'カッター／テープ', 'ペン・メモ', '現金入れ',
    'モバイルバッテリー', 'ゴミ袋', '搬入伝票の控え'];

  /* 消したプリセットが次に開いたとき戻ってこないよう、入れたという印を残す。
     初めて入れる人（defaultState）にも、すでに使っている人（migrate）にも通す */
  function seedPrepSets(s) {
    if (s.settings.prepSetsInit) return s;
    s.settings.prepSetsInit = true;
    if (!(s.settings.prepSets || []).length) {
      s.settings.prepSets = [normalizePrepSet({ name: '即売会', items: STARTER_PREP })];
    }
    return s;
  }

  function normalizePrepSet(x) {
    x = x || {};
    var seen = {};
    return {
      id: x.id || U.uid(),
      name: String(x.name == null ? '' : x.name).trim().slice(0, 40) || 'プリセット',
      // 空と、同じ名前の重なりは落とす（呼び出したときに二重にならないように）
      items: (x.items || []).map(function (v) {
        return String(v == null ? '' : v).trim().slice(0, 60);
      }).filter(function (v) {
        if (!v || seen[v]) return false;
        seen[v] = 1;
        return true;
      }).slice(0, PREP_SET_ITEM_MAX),
      at: x.at || new Date().toISOString()
    };
  }

  /* 自分で作ったテンプレート。名前のない工程は落とす（選べないため） */
  function normalizeTaskTemplate(x) {
    x = x || {};
    return {
      id: x.id || U.uid(),
      name: String(x.name == null ? '' : x.name).trim().slice(0, 40) || 'テンプレート',
      steps: (x.steps || []).map(function (t) {
        t = t || {};
        return {
          name: String(t.name == null ? '' : t.name).trim().slice(0, 40),
          weight: Math.max(1, U.num(t.weight, 10)),
          unit: UNIT_LABEL[t.unit] === undefined ? 'none' : t.unit
        };
      }).filter(function (t) { return !!t.name; }).slice(0, TASK_TEMPLATE_STEP_MAX),
      at: x.at || new Date().toISOString()
    };
  }

  /* 1日の予定のひな型。
     帯は「名前・始まり・終わり」だけ持つ（色は名前から決まる）。
     長さの無いものと、名前の無いものは落とす。並びは始まりの早い順。 */
  function normalizeDayPreset(x) {
    x = x || {};
    var duty = isDuty(x.duty) ? x.duty : '';
    return {
      id: x.id || U.uid(),
      name: String(x.name == null ? '' : x.name).trim().slice(0, 40) || 'ひな型',
      // どの勤務に当てるひな型か。空なら、どの勤務にも結びつかない（手で選ぶ）
      duty: duty,
      blocks: (x.blocks || []).map(function (b) {
        b = b || {};
        var start = Math.max(0, Math.min(BLOCK_MAX, Math.round(U.num(b.start, 0))));
        var end = Math.max(0, Math.min(BLOCK_MAX, Math.round(U.num(b.end, 0))));
        return {
          label: String(b.label == null ? '' : b.label).trim().slice(0, 20),
          start: start, end: end
        };
      }).filter(function (b) { return b.label && b.end > b.start; })
        .sort(function (a, b) { return a.start - b.start; })
        .slice(0, DAY_PRESET_BLOCK_MAX),
      at: x.at || new Date().toISOString()
    };
  }

  /* 絵の指し先。鍵（img:16進）か、dataURL そのもの。それ以外は空にする */
  function normalizeImageRef(v) {
    var s = String(v == null ? '' : v);
    if (/^img:[0-9a-f]{8,64}$/.test(s)) return s;
    if (/^data:image\//.test(s)) return s.slice(0, 400000);
    return '';
  }

  function normalizeTicketStock(x) {
    x = x || {};
    var n = function (v) { return Math.max(0, Math.min(99999, Math.round(U.num(v, 0)))); };
    return {
      id: x.id || U.uid(),
      itemId: String(x.itemId || ''),
      bring: n(x.bring),
      // 持ち帰りはまだ数えていないことがあるので、空（null）を許す
      back: x.back === '' || x.back == null ? null : n(x.back)
    };
  }

  /* 旧形式 {invoice:12} は「今年ぶんの連番」として引き継ぐ（以後は年ごとにリセット） */
  /* 締め日（7日〜翌月6日）に切り替えたときの後始末。

     固定費は「毎月何日」と、どこまで記録したかの覚え書き（月の名前）を持つ。
     締め日より前に出るもの（1日〜6日）は、これまで「11月ぶん」と呼んでいた
     11月3日の支払いが、これからは「10月ぶん」になる。覚え書きだけ1つ前へずらす。

     7日以降に出るものは、呼び名が変わらないのでそのまま。 */
  function migrateCloseDay(s) {
    if (s.settings.closeDayInit) return;
    s.settings.closeDayInit = true;
    var c = Math.round(U.num(s.settings.closeDay, 0));
    if (!(c >= 1 && c <= 27)) return;
    var back = function (ym) {
      return /^\d{4}-\d{2}$/.test(String(ym)) ? U.addYm(ym, -1) : ym;
    };
    (s.settings.recurring || []).forEach(function (r) {
      if (U.num(r.day, 1) > c) return;          // 締め日より後に出るものは、そのまま
      r.startYm = back(r.startYm);
      if (r.lastYm) r.lastYm = back(r.lastYm);
      if (r.endYm) r.endYm = back(r.endYm);
      if (r.reviewedYm) r.reviewedYm = back(r.reviewedYm);
      r.skipYm = (r.skipYm || []).map(back);
    });
  }

  function normalizeWeatherPlace(o) {
    o = o || {};
    var lat = Number(o.lat), lon = Number(o.lon);
    if (!isFinite(lat) || !isFinite(lon)) return null;
    return {
      id: String(o.id || U.uid()).slice(0, 40),
      name: String(o.name || '').trim().slice(0, 40) || '(名称未設定)',
      lat: Math.round(lat * 10000) / 10000,
      lon: Math.round(lon * 10000) / 10000
    };
  }

  function normalizeWeatherPlaces(list) {
    return (Array.isArray(list) ? list : []).map(normalizeWeatherPlace)
      .filter(Boolean)
      .filter(function (x, i, a) {
        // 同じところを二度持たない
        return a.map(function (o) { return o.lat + ',' + o.lon; })
          .indexOf(x.lat + ',' + x.lon) === i;
      }).slice(0, 12);
  }

  function weatherPlaces() { return (state.settings.weatherPlaces || []).slice(); }

  function addWeatherPlace(o) {
    var x = normalizeWeatherPlace(o);
    if (!x) return null;
    var list = weatherPlaces();
    var had = list.filter(function (p2) { return p2.lat === x.lat && p2.lon === x.lon; })[0];
    if (had) return had;
    state.settings.weatherPlaces = normalizeWeatherPlaces(list.concat([x]));
    save();
    return x;
  }

  function removeWeatherPlace(id) {
    state.settings.weatherPlaces = weatherPlaces()
      .filter(function (x) { return x.id !== id; });
    save();
    return state.settings.weatherPlaces;
  }

  /* はじめの2つを入れる（1度きり）。地点をまだ決めていなければ、港区にしておく */
  function migrateWeatherPlaces(s) {
    if (s.settings.weatherPlacesInit) return;
    s.settings.weatherPlacesInit = true;
    if (!(s.settings.weatherPlaces || []).length) {
      s.settings.weatherPlaces = U.clone(WEATHER_SEED);
    }
    var w = s.settings.weather || {};
    if (typeof w.lat !== 'number' || typeof w.lon !== 'number') {
      s.settings.weather = { name: WEATHER_SEED[0].name,
        lat: WEATHER_SEED[0].lat, lon: WEATHER_SEED[0].lon };
    }
  }

  /* 1日の予定のひな型。前からある端末には、はじめの3本を入れる（1度きり）。
     そのあとは本人が直したぶんをそのまま使う */
  function migrateDayPresets(s) {
    if (!s.settings.dayPresetsInit) {
      s.settings.dayPresetsInit = true;
      if (!(s.settings.dayPresets || []).length) {
        s.settings.dayPresets = U.clone(DAY_PRESET_SEED);
      }
    }
    s.settings.dayPresets = (s.settings.dayPresets || []).map(normalizeDayPreset);
  }

  function migrateDocSeq(seq) {
    var out = { estimate: {}, invoice: {}, receipt: {} };
    var y = U.today().slice(0, 4);
    ['estimate', 'invoice', 'receipt'].forEach(function (t) {
      var v = seq && seq[t];
      if (typeof v === 'number') { if (v > 0) out[t][y] = v; }
      else if (v && typeof v === 'object') {
        Object.keys(v).forEach(function (k) { out[t][k] = U.num(v[k], 0); });
      }
    });
    return out;
  }

  function normalizeProject(p) {
    p = p || {};
    p.id = p.id || U.uid();
    p.kind = (p.kind === 'work' || p.kind === 'support') ? p.kind : 'event';
    p.category = (p.category === 'illust' || p.category === 'design') ? p.category : 'manga';
    p.title = p.title || '(無題)';
    p.status = p.status || 'active';
    p.issuerId = p.issuerId || '';     // どの名義の仕事か（空＝未割り当て）
    p.clientId = p.clientId || '';     // 登録済みの取引先（空＝client の自由入力のみ）
    p.startDate = p.startDate || '';   // 作業開始日（スケジュール算出の起点）
    p.color = p.color || pickColor();
    var oldIdx = OLD_PALETTE.indexOf(p.color);
    if (oldIdx >= 0) p.color = PALETTE[oldIdx];   // 旧配色は青系へ置き換える
    p.tasks = (p.tasks || []).map(normalizeTask);
    p.pages = normalizePages(p.pages);   // 原稿のページ管理表
    p.printings = p.printings || [];
    delete p.offDays;                   // 曜日単位の休みは廃止した
    p.holidays = p.holidays || [];
    p.memo = p.memo || '';
    /* 見込みの報酬（税抜・円）。仕事の案件だけで使う。
       請求書を作る前から「いくらの仕事か」を持たせておくためのもので、
       実際の売上は請求書のほうが正になる */
    p.fee = Math.max(0, U.num(p.fee, 0));
    p.site = p.site || '';     // 支援サイト名
    p.plan = p.plan || '';     // 支援プラン
    p.docs = (p.docs || []).map(normalizeDoc);   // 請求書・領収書
    p.eventCash = normalizeCash(p.eventCash);    // 当日モードの釣銭とレジ締め
    /* この案件のプロット。案件に紐づけておけば、いつでも案件の画面から見られる。
       plotMemo は、そのプロットから思いついたことを書き留めておくところ */
    p.plot = normalizePlot(p.plot);
    p.plotMemo = String(p.plotMemo || '').slice(0, 4000);
    // どのチケットのぶんか（即売会・仕事・支援サイトのどれでも束ねる）
    p.ticketId = String(p.ticketId || '');
    p.createdAt = p.createdAt || new Date().toISOString();
    // 作業開始日が未設定の既存データは、一番早いタスクの開始日で補う
    if (!p.startDate) {
      var starts = p.tasks.map(function (t) { return t.start; }).filter(U.isISO).sort();
      if (starts.length) p.startDate = starts[0];
    }
    return p;
  }

  /* イベント当日の現金まわり。釣銭の準備金と、締めたときに数えた額 */
  function normalizeCash(c) {
    c = c || {};
    return {
      float: Math.max(0, Math.round(U.num(c.float, 0))),
      counted: Math.max(0, Math.round(U.num(c.counted, 0))),
      closedAt: String(c.closedAt || '')
    };
  }

  function normalizeTask(t) {
    t = t || {};
    t.id = t.id || U.uid();
    t.name = t.name || 'タスク';
    t.unit = t.unit || 'none';
    t.qty = t.unit === 'none' ? null : U.num(t.qty, 0);
    t.progress = t.progress || {};
    t.planOverride = t.planOverride || {};
    if (!U.isISO(t.endBase)) delete t.endBase;   // 手で伸ばす前の終了日（無ければ持たない）
    t.done = !!t.done;
    t.note = t.note || '';
    return t;
  }

  /* ------- 原稿のページ管理表 -------

     1ページごとに、どの工程まで終わったかを持つ。
     marks は 工程ID → { ページ番号: 印を付けた日 }。
     日付を覚えておくのは、印を外したときに、足した日の実績から引くため。
     notes は ページ番号 → メモ（「このコマ描き直す」など）。 */
  var MAX_PAGES = 999;

  /* ---- 表紙の工程 ----

     本文はページごとにマス目で追うが、表紙は1枚なので同じ表に載せられない。
     そこで「どこまで進んだか」を割合で持つ。重みの合計は 100。

     ラフ 10 → 下書き 20 → 線画 30 → 塗り 30 → 仕上げ 10

     案件ごとに名前も重みも変えられる（モノクロの表紙に「塗り」は要らない、
     など）。変えていなければ、この5つを使う。 */

  var COVER_STEPS = [
    { key: 'rough', label: 'ラフ', weight: 10 },
    { key: 'draft', label: '下書き', weight: 20 },
    { key: 'line', label: '線画', weight: 30 },
    { key: 'color', label: '塗り', weight: 30 },
    { key: 'finish', label: '仕上げ', weight: 10 }
  ];

  function normalizeCoverSteps(list) {
    var out = (Array.isArray(list) ? list : []).map(function (x, i) {
      return {
        key: String((x && x.key) || ('s' + i)).slice(0, 20),
        label: String((x && x.label) || '').trim().slice(0, 20) || ('工程' + (i + 1)),
        weight: Math.max(0, Math.min(100, Math.round(U.num(x && x.weight, 0))))
      };
    }).filter(function (x, i, a) {
      return a.map(function (o) { return o.key; }).indexOf(x.key) === i;
    }).slice(0, 12);
    return out.length ? out : null;        // 空なら既定を使う
  }

  function normalizeCover(c) {
    c = c || {};
    var steps = normalizeCoverSteps(c.steps);
    var keys = (steps || COVER_STEPS).map(function (x) { return x.key; });
    var done = {};
    Object.keys(c.done || {}).forEach(function (k) {
      if (keys.indexOf(k) < 0) return;     // 消した工程の印は残さない
      done[k] = U.isISO(c.done[k]) ? c.done[k] : U.today();
    });
    return {
      on: !!c.on,                          // 表紙を描く案件か
      steps: steps,                        // null なら既定の5工程
      done: done,                          // { 工程のキー: 終えた日 }
      memo: String(c.memo || '').slice(0, 300)
    };
  }

  /** その案件の表紙の工程。変えていなければ既定の5つ */
  function coverSteps(p) {
    var c = p && p.pages ? p.pages.cover : null;
    return (c && c.steps) ? c.steps.slice() : U.clone(COVER_STEPS);
  }

  function normalizePages(g) {
    g = g || {};
    var marks = {};
    Object.keys(g.marks || {}).forEach(function (tid) {
      var src = g.marks[tid] || {}, out = {};
      Object.keys(src).forEach(function (k) {
        var n = Math.round(U.num(k, 0));
        if (n >= 1 && n <= MAX_PAGES) out[n] = U.isISO(src[k]) ? src[k] : '';
      });
      if (Object.keys(out).length) marks[tid] = out;
    });
    var notes = {};
    Object.keys(g.notes || {}).forEach(function (k) {
      var n = Math.round(U.num(k, 0));
      var s = String(g.notes[k] || '').trim().slice(0, 200);
      if (n >= 1 && n <= MAX_PAGES && s) notes[n] = s;
    });
    return {
      total: Math.max(0, Math.min(MAX_PAGES, Math.round(U.num(g.total, 0)))),
      marks: marks, notes: notes,
      cover: normalizeCover(g.cover)
    };
  }

  function normalizeIssuer(x) {
    x = x || {};
    x.id = x.id || U.uid();
    x.name = x.name || '';
    x.ownerName = x.ownerName || '';
    x.zip = x.zip || '';
    x.address = x.address || '';
    x.tel = x.tel || '';
    x.email = x.email || '';
    x.web = x.web || '';
    x.invoiceNo = x.invoiceNo || '';           // インボイス登録番号
    x.bank = Object.assign({ name: '', branch: '', type: '普通', number: '', holder: '' }, x.bank || {});
    x.logo = x.logo || '';                     // dataURL
    x.seal = x.seal || '';                     // 印影 dataURL
    x.color = x.color || '';                   // 名義の識別色
    x.note = x.note || '';
    return x;
  }

  function normalizeClient(c) {
    c = c || {};
    c.id = c.id || U.uid();
    c.name = c.name || '';
    c.honorific = c.honorific === '様' ? '様' : '御中';
    c.contact = c.contact || '';        // 担当者名
    c.zip = c.zip || '';
    c.address = c.address || '';
    c.tel = c.tel || '';
    c.email = c.email || '';
    c.invoiceNo = c.invoiceNo || '';    // 先方のインボイス登録番号（控え用）
    c.paymentTermDays = U.num(c.paymentTermDays, 0);   // 支払サイト（0＝翌月末）
    c.taxMode = ['exclusive', 'inclusive', 'none'].indexOf(c.taxMode) >= 0 ? c.taxMode : 'exclusive';
    c.withholding = !!c.withholding;    // いつも源泉徴収される取引先か
    c.note = c.note || '';              // 特記事項
    c.createdAt = c.createdAt || new Date().toISOString();

    /* 顧客管理でだけ使うところ。
       まだ契約していない営業先も、同じ入れ物に「見込み」として置く */
    c.status = CLIENT_STATUS.indexOf(c.status) >= 0 ? c.status : 'client';
    c.plan = c.plan || '';              // 契約プラン
    c.about = c.about || '';            // 会社概要
    c.article = c.article || '';        // 記事欄
    // メールで来る社名の書きかたのゆれ。照らし合わせに使う
    c.aliases = (Array.isArray(c.aliases) ? c.aliases : [])
      .map(function (s) { return String(s || '').trim(); })
      .filter(function (s) { return s; }).slice(0, 20);
    // 営業に行った記録。新しい日が先
    c.visits = (Array.isArray(c.visits) ? c.visits : []).map(normalizeVisit)
      .sort(function (a, b) { return U.cmp(b.date, a.date); });
    return c;
  }

  var CLIENT_STATUS = ['client', 'prospect'];    // 取引中 / 見込み（営業済み・未契約）
  var VISIT_RESULT = ['visited', 'talking', 'won', 'lost'];

  function normalizeVisit(v) {
    v = v || {};
    v.id = v.id || U.uid();
    v.date = U.isISO(v.date) ? v.date : U.today();
    v.place = v.place || '';            // どこへ行ったか（支店名など）
    v.person = v.person || '';          // 会った人
    v.result = VISIT_RESULT.indexOf(v.result) >= 0 ? v.result : 'visited';
    v.memo = v.memo || '';
    return v;
  }

  function normalizeFolder(f) {
    f = f || {};
    f.id = f.id || U.uid();
    f.name = f.name || '(名称未設定)';
    f.parentId = f.parentId || '';     // 空＝いちばん上。入れ子にできる
    f.color = HEX.test(String(f.color)) ? f.color : '';   // 空＝既定の青
    f.order = U.num(f.order, 0);       // 画面に並べる順（R2 の中身とは関わらない）
    f.fromHint = !!f.fromHint;         // R2 の記録から組み直したものか
    f.createdAt = f.createdAt || new Date().toISOString();
    return f;
  }

  function normalizeDoc(d) {
    d = d || {};
    d.id = d.id || U.uid();
    d.type = ['receipt', 'estimate'].indexOf(d.type) >= 0 ? d.type : 'invoice';
    d.number = d.number || '';
    d.issuerId = d.issuerId || '';
    d.clientId = d.clientId || '';
    d.issueDate = d.issueDate || U.today();
    d.dueDate = d.dueDate || '';
    d.clientName = d.clientName || '';
    d.honorific = d.honorific || '御中';
    d.clientZip = d.clientZip || '';
    d.clientAddress = d.clientAddress || '';
    d.subject = d.subject || '';
    d.items = (d.items || []).map(function (it) {
      return {
        name: (it && it.name) || '',
        qty: U.num(it && it.qty, 1),
        unit: (it && it.unit) || '式',
        price: U.num(it && it.price, 0)
      };
    });
    if (!d.items.length) d.items = [{ name: '', qty: 1, unit: '式', price: 0 }];
    d.taxMode = ['exclusive', 'inclusive', 'none'].indexOf(d.taxMode) >= 0 ? d.taxMode : 'exclusive';
    d.taxRate = U.num(d.taxRate, 10);
    d.withholding = !!d.withholding;
    d.withholdingRate = d.withholdingRate === undefined ? 10.21 : Number(d.withholdingRate);
    d.note = d.note || '';
    d.proviso = d.proviso || '';               // 領収書の但し書き
    d.paymentMethod = d.paymentMethod || '';   // 領収書のお支払方法
    d.validUntil = d.validUntil || '';         // 見積書の有効期限
    d.deliveryNote = d.deliveryNote || '';     // 見積書の納期
    // 見積書は「受注したか」で進むので、使える状態が請求書とは違う
    var states = d.type === 'estimate'
      ? ['draft', 'issued', 'accepted', 'declined']
      : ['draft', 'issued', 'paid'];
    d.status = states.indexOf(d.status) >= 0 ? d.status : 'draft';
    // 書き出した PDF（共有ファイルの ID）。端末には置かず、Cloudflare にある
    d.pdfFileId = d.pdfFileId || '';
    d.pdfName = d.pdfName || '';
    d.createdAt = d.createdAt || new Date().toISOString();
    return d;
  }

  /* ---------------- 名義 ---------------- */

  function issuers() { return state.settings.issuers || []; }

  function getIssuer(id) {
    var list = issuers();
    return list.filter(function (x) { return x.id === id; })[0]
      || list.filter(function (x) { return x.id === state.settings.defaultIssuerId; })[0]
      || list[0] || null;
  }

  function addIssuer(data) {
    var x = normalizeIssuer(Object.assign({ id: U.uid() }, data));
    state.settings.issuers = issuers().concat([x]);
    if (!state.settings.defaultIssuerId) state.settings.defaultIssuerId = x.id;
    save();
    return x;
  }

  function updateIssuer(id, patch) {
    var x = getIssuer(id);
    if (!x) return null;
    Object.assign(x, patch);
    normalizeIssuer(x);
    save();
    return x;
  }

  function removeIssuer(id) {
    state.settings.issuers = issuers().filter(function (x) { return x.id !== id; });
    if (state.settings.defaultIssuerId === id) {
      state.settings.defaultIssuerId = (issuers()[0] || {}).id || '';
    }
    if (state.settings.scopeIssuerId === id) state.settings.scopeIssuerId = '';
    // 消した名義を参照していた案件は未割り当てに戻す
    state.projects.forEach(function (p) { if (p.issuerId === id) p.issuerId = ''; });
    save();
  }

  // 名義の識別色（未設定なら並び順から割り当てる）
  function issuerColor(id) {
    var list = issuers();
    for (var i = 0; i < list.length; i++) {
      if (list[i].id !== id) continue;
      return list[i].color || PALETTE[i % PALETTE.length];
    }
    return '';
  }

  /* ---------------- 表示の絞り込み（名義スコープ） ---------------- */

  // 存在しない名義が残っていても「すべて」に落とす
  function scopeId() {
    var id = state.settings.scopeIssuerId || '';
    if (!id) return '';
    return issuers().filter(function (x) { return x.id === id; }).length ? id : '';
  }

  function scopeIssuer() {
    var id = scopeId();
    return id ? issuers().filter(function (x) { return x.id === id; })[0] : null;
  }

  function setScope(id) { updateSettings({ scopeIssuerId: id || '' }); }

  // 名義を割り当てていない案件は、どのスコープでも隠さない（取りこぼし防止）
  function inScope(p) {
    var id = scopeId();
    return !id || !p.issuerId || p.issuerId === id;
  }

  function scopedProjects() { return state.projects.filter(inScope); }

  /* ---------------- チケット ----------------

     案件を束ねる紙。即売会は1つのイベントにつき1枚、仕事は取引先ごとに1枚、
     支援サイトはサイトごとに1枚。その下に原稿（案件そのもの）と、
     即売会なら頒布物と当日までの準備をまとめる。
     案件そのものは今までどおりで、チケットは束ねる紙にあたる。 */

  /** 近い順（日付の無いものは後ろ） */
  function tickets(q) {
    q = q || {};
    return (state.settings.tickets || []).filter(function (t) {
      return !q.kind || t.kind === q.kind;
    }).sort(function (a, b) {
      return U.cmp(ticketDate(a) || '9999-99-99', ticketDate(b) || '9999-99-99');
    });
  }

  function getTicket(id) {
    return (state.settings.tickets || []).filter(function (t) { return t.id === id; })[0] || null;
  }

  /**
   * そのチケットの日。即売会は開催日、ほかは中の案件のいちばん近い締切。
   * 一覧を近い順に並べるのと、半券の残り日数に使う。
   */
  function ticketDate(t) {
    if (!t) return '';
    if (t.kind === 'event') return t.date || '';
    var due = ticketProjects(t.id).filter(function (p) { return p.status === 'active'; })
      .map(function (p) { return p.deadline; }).filter(U.isISO).sort();
    return due[0] || '';
  }

  /** そのチケットに入っている案件（原稿など） */
  function ticketProjects(id) {
    return state.projects.filter(function (p) { return p.ticketId === id; });
  }

  function createTicket(v) {
    var t = normalizeTicket(v);
    (state.settings.tickets || (state.settings.tickets = [])).push(t);
    save();
    return t;
  }

  /**
   * チケットを直す。名前などは、中の案件にも通す
   * （カレンダーや当日モードは、案件のほうを見ているため）。
   */
  function updateTicket(id, patch) {
    var t = getTicket(id);
    if (!t) return null;
    Object.assign(t, patch);
    var fixed = normalizeTicket(t);
    var i = state.settings.tickets.indexOf(t);
    state.settings.tickets[i] = fixed;
    ticketProjects(id).forEach(function (p) {
      if (fixed.kind === 'work') { p.client = fixed.name; return; }
      if (fixed.kind === 'support') { p.site = fixed.name; return; }
      p.eventName = fixed.name;
      p.eventDate = fixed.date;
      p.venue = fixed.venue;
      p.space = fixed.space;
    });
    save();
    return fixed;
  }

  /* ---------------- ロゴの持ち物入れ ----------------

     一度入れた絵は、次に券を作るときもここから選べる。
     同じ絵（同じ鍵）は1枚しか持たない。 */

  function logos() { return state.settings.logos || []; }

  /**
   * 持ち物入れへ足す。すでにあるものは足さず、そのまま返す。
   * @param {string} ref 'img:…' か dataURL
   * @param {string} [name] 見分けるための名前
   */
  function addLogo(ref, name) {
    var v = normalizeImageRef(ref);
    if (!v) return null;
    var list = state.settings.logos || (state.settings.logos = []);
    var had = list.filter(function (x) { return x.ref === v; })[0];
    if (had) {
      if (name && !had.name) { had.name = String(name).trim().slice(0, 40); save(); }
      return had;
    }
    var x = normalizeLogo({ ref: v, name: name });
    list.unshift(x);                       // 新しいものを前に
    state.settings.logos = list.slice(0, LOGO_MAX);
    save();
    return x;
  }

  /* 持ち物入れから外す。すでに券に貼ってあるものは、そのまま残る */
  function removeLogo(id) {
    state.settings.logos = (state.settings.logos || [])
      .filter(function (x) { return x.id !== id; });
    save();
  }

  /** チケットだけ捨てる。中の案件と経費は残す（紐付けを外すだけ） */
  function removeTicket(id) {
    state.settings.tickets = (state.settings.tickets || [])
      .filter(function (t) { return t.id !== id; });
    ticketProjects(id).forEach(function (p) { p.ticketId = ''; });
    // 経費そのものは帳簿に残す。どの券のぶんだったか、だけを落とす
    (state.settings.expenses || []).forEach(function (x) {
      if (x.ticketId === id) x.ticketId = '';
    });
    save();
  }

  /**
   * その券に紐づいた経費。
   * 券そのものに付けたぶんと、その券の案件に付けたぶんの両方を集める
   * （印刷費は案件に、交通費は券に付ける、という使いかたになるため）。
   * @returns {Array} 日付の新しい順
   */
  function ticketExpenses(id) {
    if (!id) return [];
    var pids = {};
    ticketProjects(id).forEach(function (p) { pids[p.id] = true; });
    return (state.settings.expenses || []).filter(function (x) {
      if (x.book === 'life') return false;        // 日常の帳簿は混ぜない
      /* 券を名指ししてあれば、それが答え。
         案件ごしに引くのは、名指ししていないぶんだけにする——
         でないと、別の券の案件を選んだ経費が2枚の券に二重で数えられる */
      if (x.ticketId) return x.ticketId === id;
      return !!(x.projectId && pids[x.projectId]);
    }).sort(function (a, b) { return U.cmp(b.date, a.date) || U.cmp(b.createdAt, a.createdAt); });
  }

  /** その券にかかったお金の合計 */
  function ticketExpenseTotal(id) {
    return ticketExpenses(id).reduce(function (n, x) { return n + U.num(x.amount, 0); }, 0);
  }

  /* 準備の1つ。名前だけ渡せば足す、id も渡せば書き換える */
  function putTicketPrep(id, v) {
    var t = getTicket(id);
    if (!t) return null;
    var item = { id: (v && v.id) || U.uid(), name: String((v && v.name) || '').trim().slice(0, 60), done: !!(v && v.done) };
    if (!item.name) return null;
    var i = t.prep.map(function (x) { return x.id; }).indexOf(item.id);
    if (i >= 0) t.prep[i] = item; else t.prep.push(item);
    save();
    return item;
  }

  function toggleTicketPrep(id, prepId) {
    var t = getTicket(id);
    if (!t) return null;
    var x = t.prep.filter(function (o) { return o.id === prepId; })[0];
    if (!x) return null;
    x.done = !x.done;
    save();
    return x;
  }

  function removeTicketPrep(id, prepId) {
    var t = getTicket(id);
    if (!t) return;
    t.prep = t.prep.filter(function (o) { return o.id !== prepId; });
    save();
  }

  /* ---------------- 準備のプリセット ----------------
     設定でしまい、券の「準備」から呼び出す。 */

  function prepSets() { return state.settings.prepSets || []; }

  function getPrepSet(id) {
    return prepSets().filter(function (x) { return x.id === id; })[0] || null;
  }

  /**
   * プリセットを足す・書き換える。id があれば書き換え、なければ足す。
   * いっぱいのときは足さずに null を返す。
   */
  function putPrepSet(v) {
    var list = state.settings.prepSets || (state.settings.prepSets = []);
    var x = normalizePrepSet(v);
    var i = list.map(function (o) { return o.id; }).indexOf(x.id);
    if (i >= 0) {
      x.at = list[i].at;               // 作った日はそのまま
      list[i] = x;
    } else {
      if (list.length >= PREP_SET_MAX) return null;
      list.push(x);
    }
    save();
    return x;
  }

  function removePrepSet(id) {
    state.settings.prepSets = (state.settings.prepSets || [])
      .filter(function (x) { return x.id !== id; });
    save();
  }

  /**
   * プリセットの中身を、その券の準備へまとめて足す。
   * すでに同じ名前が並んでいるものは足さない（二重にならないように）。
   * @returns {number} 足した数
   */
  function applyPrepSet(ticketId, setId) {
    var t = getTicket(ticketId);
    var set = getPrepSet(setId);
    if (!t || !set) return 0;
    var had = {};
    t.prep.forEach(function (x) { had[x.name] = 1; });
    var n = 0;
    set.items.forEach(function (name) {
      if (had[name] || t.prep.length >= 200) return;
      had[name] = 1;
      t.prep.push({ id: U.uid(), name: name, done: false });
      n++;
    });
    if (n) save();
    return n;
  }

  /** そのプリセットのうち、まだその券に並んでいないものの数 */
  function prepSetLeft(ticketId, setId) {
    var t = getTicket(ticketId);
    var set = getPrepSet(setId);
    if (!t || !set) return 0;
    var had = {};
    t.prep.forEach(function (x) { had[x.name] = 1; });
    return set.items.filter(function (name) { return !had[name]; }).length;
  }

  /* 持っていく頒布物の1つ。
     itemId だけ渡せば足す（同じものは1行にまとめる）、id も渡せば書き換える。
     在庫そのものはここでは動かさない。動くのは集計を記録したとき */
  function putTicketStock(id, v) {
    var t = getTicket(id);
    if (!t) return null;
    var row = normalizeTicketStock(v);
    if (!row.itemId || !getItem(row.itemId)) return null;
    var at = -1;
    t.stock.forEach(function (o, i) {
      if (o.id === row.id || (!(v && v.id) && o.itemId === row.itemId)) at = i;
    });
    if (at >= 0) { row.id = t.stock[at].id; t.stock[at] = row; }
    else {
      if (t.stock.length >= TICKET_STOCK_MAX) return null;
      t.stock.push(row);
    }
    save();
    return row;
  }

  function removeTicketStock(id, rowId) {
    var t = getTicket(id);
    if (!t) return;
    t.stock = t.stock.filter(function (o) { return o.id !== rowId; });
    save();
  }

  function unassignedCount() {
    return state.projects.filter(function (p) { return !p.issuerId && p.status !== 'archived'; }).length;
  }

  /* ---------------- 取引先 ---------------- */

  function clients() { return state.settings.clients || []; }

  function getClient(id) {
    return clients().filter(function (c) { return c.id === id; })[0] || null;
  }

  function addClient(data) {
    var c = normalizeClient(Object.assign({ id: U.uid() }, data));
    state.settings.clients = clients().concat([c]);
    save();
    return c;
  }

  function updateClient(id, patch) {
    var c = getClient(id);
    if (!c) return null;
    Object.assign(c, patch);
    normalizeClient(c);
    save();
    return c;
  }

  function removeClient(id) {
    state.settings.clients = clients().filter(function (c) { return c.id !== id; });
    // 参照していた案件・書類は、名前を残したまま紐付けだけ外す
    state.projects.forEach(function (p) {
      if (p.clientId !== id) return;
      p.clientId = '';
      (p.docs || []).forEach(function (d) { if (d.clientId === id) d.clientId = ''; });
    });
    save();
  }

  /* ---------------- 顧客管理の鍵 ----------------

     合言葉は、そのままではなく塩と混ぜて潰した形だけを持つ。
     どの端末でも同じ合言葉で開けたいので、これは同期する。
     顔での解錠に使う鍵は端末の中にあるので、その控えは持ち出さない
     （LOCAL_SETTING_KEYS の crmFace）。 */

  function crmPass() { return state.settings.crmPass || null; }

  /** @param {{salt:string, hash:string}|null} v null で合言葉を外す */
  function setCrmPass(v) {
    if (v && v.salt && v.hash) state.settings.crmPass = { salt: String(v.salt), hash: String(v.hash) };
    else delete state.settings.crmPass;
    save();
    return crmPass();
  }

  function crmFace() { return state.settings.crmFace || null; }

  /** @param {{id:string}|null} v その端末に作った鍵の名札 */
  function setCrmFace(v) {
    if (v && v.id) state.settings.crmFace = { id: String(v.id) };
    else delete state.settings.crmFace;
    save({ quiet: true });        // 端末ごとの設定。同期の「変更あり」にしない
    return crmFace();
  }

  /* ---------------- METEO LOCK（ID とパスワードの金庫） ----------------

     ここが預かるのは「暗号のかたまり」だけ。
     サービス名も ID もパスワードも、読める形では一度も置かない。
     解いた中身は lock.js が記憶の中にだけ持ち、保存しない。

     金庫そのもの（settings.lock）は端末をまたいで使いたいので同期する。
     暗号のままなので、同期先やバックアップに渡っても中身は読めない。 */

  function lockBox() { return state.settings.lock || null; }

  /** @param {object|null} v 暗号のかたまり。null で金庫ごと捨てる */
  function setLockBox(v) {
    if (v && v.data && v.salt) state.settings.lock = normalizeLockBox(v);
    else state.settings.lock = null;
    save();
    return lockBox();
  }

  function normalizeLockBox(v) {
    v = v || {};
    return {
      v: U.num(v.v, 1) || 1,
      iter: U.num(v.iter, 0) || 600000,
      salt: String(v.salt || ''),
      wrapIv: String(v.wrapIv || ''),
      wrapped: String(v.wrapped || ''),
      iv: String(v.iv || ''),
      data: String(v.data || ''),
      at: v.at || new Date().toISOString()
    };
  }

  /* 顔で開けるための包み。その端末の中の鍵で解くものなので、持ち出さない */
  function lockFace() { return state.settings.lockFace || null; }

  function setLockFace(v) {
    if (v && v.id && v.wrapped) {
      state.settings.lockFace = {
        id: String(v.id), prfSalt: String(v.prfSalt || ''),
        iv: String(v.iv || ''), wrapped: String(v.wrapped)
      };
    } else delete state.settings.lockFace;
    save({ quiet: true });
    return lockFace();
  }

  /* 自動で鍵をかけるまでの時間など。端末ごとの好み */
  function lockOpts() {
    var o = state.settings.lockOpts || {};
    return {
      autoSec: Math.min(1800, Math.max(30, U.num(o.autoSec, 120) || 120)),
      clipSec: Math.min(300, Math.max(0, U.num(o.clipSec, 30)))
    };
  }

  function setLockOpts(patch) {
    state.settings.lockOpts = Object.assign(lockOpts(), patch || {});
    save({ quiet: true });
    return lockOpts();
  }

  /* 合言葉を間違えた回数と、次に試せる時刻。
     端末を取られたときに、何度も総当たりされないようにするためのもの */
  function lockGuard() {
    var g = state.settings.lockGuard || {};
    return { fails: U.num(g.fails, 0), until: U.num(g.until, 0) };
  }

  function setLockGuard(v) {
    state.settings.lockGuard = { fails: U.num(v && v.fails, 0), until: U.num(v && v.until, 0) };
    save({ quiet: true });
    return lockGuard();
  }

  /* 営業に行った記録。取引先の中に持たせる（新しい日が先） */
  function putClientVisit(clientId, visit) {
    var c = getClient(clientId);
    if (!c) return null;
    var v = normalizeVisit(visit);
    var i = c.visits.map(function (o) { return o.id; }).indexOf(v.id);
    if (i >= 0) c.visits[i] = v; else c.visits.push(v);
    c.visits.sort(function (a, b) { return U.cmp(b.date, a.date); });
    save();
    return v;
  }

  function removeClientVisit(clientId, visitId) {
    var c = getClient(clientId);
    if (!c) return;
    c.visits = c.visits.filter(function (v) { return v.id !== visitId; });
    save();
  }

  /* 取引先ごとの案件と書類（一覧・集計用） */
  function clientProjects(id) {
    return state.projects.filter(function (p) { return p.clientId === id; });
  }

  function clientDocs(id) {
    var out = [];
    state.projects.forEach(function (p) {
      (p.docs || []).forEach(function (d) {
        if (d.clientId === id || (!d.clientId && p.clientId === id)) out.push({ project: p, doc: d });
      });
    });
    out.sort(function (a, b) { return U.cmp(b.doc.issueDate, a.doc.issueDate); });
    return out;
  }

  /* ---------------- 共有ファイルのフォルダ ---------------- */

  function folders() { return state.settings.folders || []; }

  function getFolder(id) {
    return folders().filter(function (f) { return f.id === id; })[0] || null;
  }

  /**
   * 直下のフォルダだけを返す。parentId が空ならいちばん上の階層。
   * 並べ替えた順（order）で返し、同じ順のものは名前順にする。
   * order は画面に並べる順でしかなく、R2 側の置き場所は変わらない。
   */
  function folderChildren(parentId) {
    parentId = parentId || '';
    return folders().filter(function (f) { return (f.parentId || '') === parentId; })
      .sort(function (a, b) { return (U.num(a.order, 0) - U.num(b.order, 0)) || U.cmp(a.name, b.name); });
  }

  /**
   * 並べ替える。渡された順に 0,1,2… を振り直す。
   * @param {string} parentId その階層
   * @param {string[]} ids 並べたい順のフォルダID
   */
  function reorderFolders(parentId, ids) {
    var here = folderChildren(parentId);
    var by = {};
    here.forEach(function (f) { by[f.id] = f; });
    var n = 0;
    (ids || []).forEach(function (id) {
      if (!by[id]) return;
      by[id].order = n++;
      by[id].fromHint = false;
      delete by[id];
    });
    // 渡されなかったぶん（画面に出ていなかったもの）は後ろへ、元の並びのまま
    here.forEach(function (f) { if (by[f.id]) f.order = n++; });
    save();
    return folderChildren(parentId);
  }

  function nextFolderOrder(parentId) {
    var here = folderChildren(parentId);
    return here.length ? U.num(here[here.length - 1].order, 0) + 1 : 0;
  }

  /** @param {boolean} [quiet] R2 の記録から組み直すときは保存日時を動かさない */
  function addFolder(name, parentId, quiet) {
    var f = normalizeFolder({
      id: U.uid(),
      name: String(name || '').trim() || '新しいフォルダ',
      parentId: parentId || '',
      order: nextFolderOrder(parentId),   // 新しいものは、その階層のいちばん後ろへ
      fromHint: !!quiet     // 自分で作ったのではなく R2 の記録から復元したもの
    });
    state.settings.folders = folders().concat([f]);
    save(quiet ? { quiet: true } : null);
    return f;
  }

  /* フォルダの色。空を渡すと既定に戻す */
  function setFolderColor(id, color) {
    var f = getFolder(id);
    if (!f) return null;
    f.color = HEX.test(String(color)) ? color : '';
    f.fromHint = false;
    save();
    return f;
  }

  function renameFolder(id, name) {
    var f = getFolder(id);
    if (!f) return null;
    f.name = String(name || '').trim() || f.name;
    f.fromHint = false;      // 自分で手を入れたので、もう組み直しの産物ではない
    save();
    return f;
  }

  /**
   * いちばん上からのパス。'資料/ラフ' のような形にする。
   * この文字列を R2 にも持たせて、まだ同期していない端末でも置き場所が分かるようにする。
   */
  function folderPath(id) {
    var parts = [], seen = {}, f = getFolder(id);
    while (f && !seen[f.id]) {           // 万一輪になっていても止まるようにする
      seen[f.id] = true;
      parts.unshift(f.name);
      f = f.parentId ? getFolder(f.parentId) : null;
    }
    return parts.join('/');
  }

  /** パス文字列をたどってフォルダIDを返す。途中に無いものは作る */
  function ensureFolderPath(path, quiet) {
    var parent = '';
    String(path || '').split('/').forEach(function (name) {
      name = name.trim();
      if (!name) return;
      var hit = folderChildren(parent).filter(function (f) { return f.name === name; })[0];
      parent = hit ? hit.id : addFolder(name, parent, quiet).id;
    });
    return parent;
  }

  /** そのフォルダと、その下にあるフォルダすべてのID */
  function folderTreeIds(id) {
    var out = [id];
    folderChildren(id).forEach(function (c) { out = out.concat(folderTreeIds(c.id)); });
    return out;
  }

  /**
   * フォルダを消す。中のファイルの扱いは呼び出し側が決める。
   * ここではフォルダ（下の階層も含む）と対応表だけを片づける（ファイルの実体は触らない）。
   */
  function removeFolder(id) {
    var gone = {};
    folderTreeIds(id).forEach(function (x) { gone[x] = true; });
    state.settings.folders = folders().filter(function (f) { return !gone[f.id]; });
    var map = state.settings.fileFolders || {};
    // 消すのではなく「いちばん上」にする。消すと R2 側の記録から元に戻ってしまう
    Object.keys(map).forEach(function (fid) { if (gone[map[fid]]) map[fid] = ''; });
    save();
  }

  function fileFolder(fileId) { return (state.settings.fileFolders || {})[fileId] || ''; }

  /** そのファイルの置き場所を、この端末が知っているか */
  function knowsFileFolder(fileId) {
    return Object.prototype.hasOwnProperty.call(state.settings.fileFolders || {}, fileId);
  }

  function setFileFolder(fileId, folderId) {
    var map = state.settings.fileFolders || (state.settings.fileFolders = {});
    // いちばん上に置いた、という指定も憶えておく。
    // 消してしまうと「まだ知らない」と区別が付かず、R2 側の記録で戻されてしまう
    map[fileId] = folderId || '';
    var f = folderId ? getFolder(folderId) : null;
    if (f) f.fromHint = false;   // 自分でここへ入れたのだから、もう仮のフォルダではない
    save();
  }

  /**
   * まだ置き場所を知らないファイルを、R2 に記録されたフォルダのパスから割り当てる。
   * 片方の端末で入れたフォルダが、もう片方ではいちばん上に出てしまうのを防ぐ。
   * @param {Array} files list() が返した files（f.folder にパスが入っている）
   * @returns {number} 割り当てた件数
   */
  function applyFolderHints(files) {
    var n = 0;
    (files || []).forEach(function (f) {
      if (!f || !f.id || knowsFileFolder(f.id)) return;
      var map = state.settings.fileFolders || (state.settings.fileFolders = {});
      map[f.id] = f.folder ? ensureFolderPath(f.folder, true) : '';
      n++;
    });
    // R2 から組み直しただけなので保存日時は動かさない。
    // 動かすと、まだ空の端末が「変更あり」に見えて衝突してしまう
    if (n) save({ quiet: true });
    return n;
  }

  /* 消えたファイルの対応が溜まらないよう掃除する */
  function pruneFileFolders(existingIds) {
    var have = {};
    existingIds.forEach(function (id) { have[id] = true; });
    var map = state.settings.fileFolders || {};
    var removed = 0;
    Object.keys(map).forEach(function (fid) { if (!have[fid]) { delete map[fid]; removed++; } });
    if (removed) save({ quiet: true });
    return removed;
  }

  /**
   * サーバーに無くなった写真の紐付けを、経費から外す。
   * ファイルの一覧（全件）を取り直したときだけ呼ぶこと。
   * 前に写真だけ消してしまい、経費に消えた ID が残っている分もここで片付く。
   * @param {string[]} existingIds いま在るファイルの ID
   * @returns {number} 外した件数
   */
  function pruneReceiptLinks(existingIds) {
    var have = {};
    (existingIds || []).forEach(function (id) { have[id] = true; });
    var gone = [];
    (state.settings.expenses || []).forEach(function (x) {
      if (x.fileId && !have[x.fileId]) gone.push(x.fileId);
    });
    return gone.length ? retargetExpenseFiles(gone, '') : 0;
  }

  /* ---------------- 支援サイトの月ごとの支援金 ---------------- */

  /** 年月の重複をまとめ、古い順に並べ直す */
  function normalizeFanbox(list) {
    var byYm = {};
    (Array.isArray(list) ? list : []).forEach(function (r) {
      if (!r || !/^\d{4}-\d{2}$/.test(String(r.ym))) return;
      byYm[r.ym] = {
        ym: r.ym,
        amount: Math.max(0, Math.round(U.num(r.amount, 0))),
        updatedAt: r.updatedAt || new Date().toISOString()
      };
    });
    return Object.keys(byYm).sort().map(function (k) { return byYm[k]; });
  }

  function fanbox(year) {
    var list = state.settings.fanbox || [];
    if (!year) return list.slice();
    return list.filter(function (r) { return r.ym.slice(0, 4) === String(year); });
  }

  function fanboxOf(ym) {
    return (state.settings.fanbox || []).filter(function (r) { return r.ym === ym; })[0] || null;
  }

  /**
   * 月ごとの支援金を入れる。
   * @param {Array} rows [{ym, amount}]
   * @param {object} [opts] {overwrite} すでに入っている年月をどうするか。
   *   既定では触らない（同じ表を続けて貼っても二重に増えない）。
   *   overwrite:true のときだけ金額を入れ直す。
   * @returns {{added:number, updated:number, skipped:number}}
   */
  function putFanbox(rows, opts) {
    opts = opts || {};
    var cur = state.settings.fanbox || (state.settings.fanbox = []);
    var have = {};
    cur.forEach(function (r) { have[r.ym] = r; });
    var out = { added: 0, updated: 0, skipped: 0 };
    (rows || []).forEach(function (r) {
      if (!r || !/^\d{4}-\d{2}$/.test(String(r.ym))) return;
      var amount = Math.max(0, Math.round(U.num(r.amount, 0)));
      if (have[r.ym]) {
        if (!opts.overwrite) { out.skipped++; return; }
        if (have[r.ym].amount === amount) { out.skipped++; return; }
        have[r.ym].amount = amount;
        have[r.ym].updatedAt = new Date().toISOString();
        out.updated++;
      } else {
        var add = { ym: r.ym, amount: amount, updatedAt: new Date().toISOString() };
        cur.push(add); have[r.ym] = add; out.added++;
      }
    });
    state.settings.fanbox = normalizeFanbox(cur);
    if (out.added || out.updated) save();
    return out;
  }

  function removeFanbox(ym) {
    state.settings.fanbox = (state.settings.fanbox || []).filter(function (r) { return r.ym !== ym; });
    save();
  }

  function clearFanbox() {
    state.settings.fanbox = [];
    save();
  }

  /* ---------------- 経費 ---------------- */

  function normalizeExpense(x) {
    x = x || {};
    x.id = x.id || U.uid();
    // 帳簿の別。既存のものは事業として引き継ぐ
    x.book = (x.book === 'life') ? 'life' : 'work';
    x.date = U.isISO(x.date) ? x.date : U.today();
    x.amount = Math.max(0, Math.round(U.num(x.amount, 0)));
    x.category = x.category || 'その他';
    x.vendor = x.vendor || '';        // 支払先
    x.memo = x.memo || '';
    x.projectId = x.projectId || '';  // どの案件のための出費か（印刷費など）
    /* どの券（即売会・まとめ）のための出費か。
       案件より1つ上のくくり。交通費・宿・設営のように、
       どれか1つの案件には寄せられないものをここで束ねる */
    x.ticketId = x.ticketId || '';
    x.issuerId = x.issuerId || '';    // どの名義の経費か
    x.fileId = x.fileId || '';        // レシートの写真（共有ファイルのID）
    x.recurringId = x.recurringId || '';  // 固定費から起こしたものか
    // レシートから読み取った品目。金額の内訳を後から見返せるように持っておく
    x.items = normalizeExpenseItems(x.items);
    x.createdAt = x.createdAt || new Date().toISOString();
    return x;
  }

  function normalizeExpenseItems(list) {
    return (list || []).map(function (i) {
      return {
        name: String((i && i.name) || '').trim().slice(0, 80),
        price: i && i.price !== null && i.price !== undefined ? Math.round(U.num(i.price, 0)) : null,
        qty: i && i.qty !== null && i.qty !== undefined && i.qty !== '' ? U.num(i.qty, 0) : null,
        tagId: String((i && i.tagId) || '')   // 品目ごとの分類
      };
    }).filter(function (i) { return !!i.name; }).slice(0, 100);
  }

  /* 品目を全部ならして返す。分類ごとの集計に使う。
     @returns {Array<{item, expense}>} */
  function expenseItems(filter) {
    var out = [];
    (state.settings.expenses || []).forEach(function (x) {
      if (filter && !filter(x)) return;
      (x.items || []).forEach(function (i) { out.push({ item: i, expense: x }); });
    });
    return out;
  }

  /* ---------------- 分類（買ったものに付ける札） ----------------

     科目は「そのレシート全体」に付くが、こちらは品目ひとつずつに付ける。
     「画材」「本」「食べもの」のように、あとで種別ごとに見返すために使う。 */

  /* 自分で足した科目。帳簿ごとに、名前の並びをそのまま持つ */
  function normalizeExpenseCategories(v) {
    var out = { work: [], life: [] };
    ['work', 'life'].forEach(function (book) {
      var seen = {};
      ((v || {})[book] || []).forEach(function (name) {
        var n = String(name || '').trim().slice(0, 20);
        if (!n || seen[n]) return;
        seen[n] = true;
        out[book].push(n);
      });
    });
    return out;
  }

  /** 自分で足した科目（帳簿ごと） */
  function myCategories(book) {
    return (state.settings.expenseCategories || {})[book === 'life' ? 'life' : 'work'] || [];
  }

  /**
   * 科目を足す。もとから入っているものと同じ名前なら足さない。
   * @returns {boolean} 足せたか
   */
  function addCategory(book, name) {
    var b = book === 'life' ? 'life' : 'work';
    var n = String(name || '').trim().slice(0, 20);
    if (!n) return false;
    if (DL.expenses.baseCategories(b).indexOf(n) >= 0) return false;
    if (myCategories(b).indexOf(n) >= 0) return false;
    state.settings.expenseCategories[b] = myCategories(b).concat([n]);
    save();
    return true;
  }

  /** 自分で足した科目を消す。使っているレシートの科目はそのまま残す */
  function removeCategory(book, name) {
    var b = book === 'life' ? 'life' : 'work';
    state.settings.expenseCategories[b] = myCategories(b).filter(function (x) { return x !== name; });
    save();
  }

  /** その科目を使っているレシートの数 */
  function categoryUseCount(book, name) {
    return (state.settings.expenses || []).filter(function (x) {
      return x.book === book && x.category === name;
    }).length;
  }

  function normalizeTag(t) {
    t = t || {};
    t.id = t.id || U.uid();
    t.name = String(t.name || '').trim().slice(0, 24) || '(名称未設定)';
    t.color = HEX.test(String(t.color)) ? t.color : PALETTE[0];
    t.order = U.num(t.order, 0);
    t.createdAt = t.createdAt || new Date().toISOString();
    return t;
  }

  /* 並べた順に返す。同じ順のものは作った順 */
  function tags() {
    return (state.settings.tags || []).slice().sort(function (a, b) {
      return (U.num(a.order, 0) - U.num(b.order, 0)) || U.cmp(a.createdAt || '', b.createdAt || '');
    });
  }

  function getTag(id) {
    return (state.settings.tags || []).filter(function (t) { return t.id === id; })[0] || null;
  }

  function addTag(data) {
    var list = state.settings.tags || (state.settings.tags = []);
    var t = normalizeTag(Object.assign({
      order: list.length,
      color: PALETTE[list.length % PALETTE.length]
    }, data));
    list.push(t);
    save();
    return t;
  }

  function updateTag(id, patch) {
    var t = getTag(id);
    if (!t) return null;
    Object.assign(t, patch);
    normalizeTag(t);
    save();
    return t;
  }

  /* 分類を消す。使っている品目からは、札だけ外す（品目や経費は消さない） */
  function removeTag(id) {
    state.settings.tags = (state.settings.tags || []).filter(function (t) { return t.id !== id; });
    (state.settings.expenses || []).forEach(function (x) {
      (x.items || []).forEach(function (i) { if (i.tagId === id) i.tagId = ''; });
    });
    save();
    return true;
  }

  /* 並べ替え。渡された順に 0,1,2… を振り直す */
  function reorderTags(ids) {
    var by = {};
    (state.settings.tags || []).forEach(function (t) { by[t.id] = t; });
    var n = 0;
    (ids || []).forEach(function (id) { if (by[id]) { by[id].order = n++; delete by[id]; } });
    tags().forEach(function (t) { if (by[t.id]) t.order = n++; });
    save();
    return tags();
  }

  /* その分類が付いている品目の数（消すときに知らせるため） */
  function tagUseCount(id) {
    return expenseItems().filter(function (p) { return p.item.tagId === id; }).length;
  }

  /* ---------------- 固定費（毎月きまって出るもの） ---------------- */

  function normalizeRecurring(r) {
    r = r || {};
    r.id = r.id || U.uid();
    r.book = (r.book === 'life') ? 'life' : 'work';
    r.name = r.name || '(名称未設定)';
    r.amount = Math.max(0, Math.round(U.num(r.amount, 0)));
    r.category = r.category || 'その他';
    r.day = Math.min(31, Math.max(1, Math.round(U.num(r.day, 1))));   // 毎月何日
    r.vendor = r.vendor || '';
    r.memo = r.memo || '';
    r.projectId = r.projectId || '';
    r.issuerId = r.issuerId || '';
    r.startYm = /^\d{4}-\d{2}$/.test(String(r.startYm)) ? r.startYm
      : (DL.expenses ? DL.expenses.cycleOf(U.today()) : U.today().slice(0, 7));
    r.lastYm = /^\d{4}-\d{2}$/.test(String(r.lastYm)) ? r.lastYm : '';   // 最後に記録した月
    /* 契約を解除した月。その月までは出ていき、次の月から数えない。
       解約の手続きをした時点で入れておけば、あとは勝手に外れる */
    r.endYm = /^\d{4}-\d{2}$/.test(String(r.endYm)) ? r.endYm : '';
    /* その月だけ休むぶん。まとめ入力で選ばなかった月がここに入る。
       解約とちがって、その月かぎり（翌月からはまた出る） */
    r.skipYm = (Array.isArray(r.skipYm) ? r.skipYm : [])
      .map(function (s) { return String(s || ''); })
      .filter(function (s) { return /^\d{4}-\d{2}$/.test(s); })
      .filter(function (s, i, a) { return a.indexOf(s) === i; })
      .sort().slice(-60);
    r.active = r.active !== false;
    // 棚卸しのため。次に契約が更新される日と、最後に見直した月
    r.renewOn = U.isISO(r.renewOn) ? r.renewOn : '';
    r.reviewedYm = /^\d{4}-\d{2}$/.test(String(r.reviewedYm)) ? r.reviewedYm : '';
    return r;
  }

  function recurring(book) {
    var list = state.settings.recurring || [];
    return book ? list.filter(function (r) { return r.book === book; }) : list.slice();
  }

  function getRecurring(id) {
    return (state.settings.recurring || []).filter(function (r) { return r.id === id; })[0] || null;
  }

  function addRecurring(data) {
    var r = normalizeRecurring(Object.assign({ id: U.uid() }, data));
    state.settings.recurring = (state.settings.recurring || []).concat([r]);
    save();
    return r;
  }

  function updateRecurring(id, patch) {
    var r = getRecurring(id);
    if (!r) return null;
    Object.assign(r, patch);
    normalizeRecurring(r);
    save();
    return r;
  }

  function removeRecurring(id) {
    state.settings.recurring = (state.settings.recurring || []).filter(function (r) { return r.id !== id; });
    save();
  }

  /* ---------------- 出ていくお金の年表 ----------------

     年払いの保険、住民税の4期、国保、年金、予定納税、ドメイン、年会費、
     免許の更新——「忘れたころに大きく出ていくもの」。
     出かたは3通りだけ持つ。

       cycle … n ヶ月ごと（毎年の保険料、2年ごとの更新料）
       dates … 年の決まった日（住民税の4期のように、間が等しくないもの）
       once  … 一度きり（車検、引っ越し） */

  var OUTGO_KINDS = ['cycle', 'dates', 'once'];

  function normalizeOutgo(x) {
    x = x || {};
    x.id = x.id || U.uid();
    x.name = String(x.name || '').trim().slice(0, 60) || '(名称未設定)';
    x.amount = Math.max(0, Math.round(U.num(x.amount, 0)));
    x.book = x.book === 'work' ? 'work' : 'life';
    x.category = String(x.category || '').slice(0, 40) || 'その他';
    x.vendor = String(x.vendor || '').slice(0, 60);
    x.memo = String(x.memo || '').slice(0, 300);
    x.kind = OUTGO_KINDS.indexOf(x.kind) >= 0 ? x.kind : 'cycle';
    // 周期（月数）。1ヶ月から10年まで
    x.months = Math.min(120, Math.max(1, Math.round(U.num(x.months, 12))));
    x.next = U.isISO(x.next) ? x.next : '';
    x.dates = (Array.isArray(x.dates) ? x.dates : [])
      .map(function (d) { return /^\d{2}-\d{2}$/.test(String(d)) ? String(d) : ''; })
      .filter(Boolean)
      .filter(function (d, i, a) { return a.indexOf(d) === i; })
      .sort().slice(0, 12);
    // 毎月すこしずつ取りのけておくか（1日の予算から先に引く）
    x.saveUp = x.saveUp !== false;
    x.active = x.active !== false;
    x.at = x.at || new Date().toISOString();
    return x;
  }

  /* 払った印。合鍵は '<id>|YYYY-MM-DD' の形だけ残す */
  function normalizeOutgoPaid(map) {
    var out = {};
    Object.keys(map || {}).forEach(function (k) {
      if (!/^[^|]+\|\d{4}-\d{2}-\d{2}$/.test(k)) return;
      var v = map[k] || {};
      out[k] = {
        at: String(v.at || ''),
        amount: Math.max(0, Math.round(U.num(v.amount, 0))),
        expenseId: String(v.expenseId || '')
      };
    });
    return out;
  }

  function outgo(book) {
    var list = (state.settings.outgo || []).slice();
    return book ? list.filter(function (x) { return x.book === book; }) : list;
  }

  function getOutgo(id) {
    return (state.settings.outgo || []).filter(function (x) { return x.id === id; })[0] || null;
  }

  function addOutgo(data) {
    var x = normalizeOutgo(Object.assign({ id: U.uid() }, data));
    state.settings.outgo = (state.settings.outgo || []).concat([x]);
    save();
    return x;
  }

  function updateOutgo(id, patch) {
    var x = getOutgo(id);
    if (!x) return null;
    Object.assign(x, patch);
    normalizeOutgo(x);
    save();
    return x;
  }

  function removeOutgo(id) {
    state.settings.outgo = (state.settings.outgo || []).filter(function (x) { return x.id !== id; });
    // その年表の払った印も、一緒に片づける（宙に浮かせない）
    var paid = state.settings.outgoPaid || {};
    Object.keys(paid).forEach(function (k) {
      if (k.slice(0, k.indexOf('|')) === id) delete paid[k];
    });
    save();
  }

  function outgoPaid() { return state.settings.outgoPaid || (state.settings.outgoPaid = {}); }

  /** 払った印を付ける。v を渡さなければ外す */
  function setOutgoPaid(key, v) {
    var paid = outgoPaid();
    if (v) {
      paid[key] = {
        at: new Date().toISOString(),
        amount: Math.max(0, Math.round(U.num(v.amount, 0))),
        expenseId: String(v.expenseId || '')
      };
    } else {
      delete paid[key];
    }
    save();
    return paid[key] || null;
  }

  /* ---------------- 頒布物と在庫 ---------------- */

  /* 在庫の動き。増える「入庫」と、減る「頒布・献本・傷み」、それに棚卸しの補正 */
  var MOVE_KINDS = ['in', 'sale', 'gift', 'loss', 'adjust'];

  function normalizeItem(x) {
    x = x || {};
    x.id = x.id || U.uid();
    x.title = String(x.title || '').trim().slice(0, 80) || '(名称未設定)';
    x.kind = x.kind === 'goods' ? 'goods' : 'book';   // 本 / グッズ
    x.price = Math.max(0, Math.round(U.num(x.price, 0)));       // 頒布価格
    x.unitCost = Math.max(0, Math.round(U.num(x.unitCost, 0))); // 1部あたりの原価
    x.releaseDate = U.isISO(x.releaseDate) ? x.releaseDate : '';
    x.projectId = x.projectId || '';   // どのイベントで出したものか
    x.memo = String(x.memo || '').slice(0, 300);
    x.archived = !!x.archived;         // 頒布を終えたもの（一覧では畳む）
    /* 表紙などの画像。縮めた dataURL をそのまま持つ（名義のロゴと同じやり方）。
       画像でないものは持たない */
    var cover = String(x.cover || '');
    x.cover = /^data:image\//.test(cover) ? cover.slice(0, 400000) : '';
    x.createdAt = x.createdAt || new Date().toISOString();
    return x;
  }

  function normalizeMove(m) {
    m = m || {};
    m.id = m.id || U.uid();
    m.itemId = m.itemId || '';
    m.date = U.isISO(m.date) ? m.date : U.today();
    m.kind = MOVE_KINDS.indexOf(m.kind) >= 0 ? m.kind : 'sale';
    // 補正だけは減らす向きも許す（棚卸しで数が合わなかったとき）
    var qty = Math.round(U.num(m.qty, 0));
    m.qty = m.kind === 'adjust' ? qty : Math.max(0, qty);
    /* このうち何部が余部か。
       入庫なら「印刷所が足してくれたぶん」、出ていくなら「余部から出したぶん」。
       余部は原価0で数え、減らすときは先にここから減る。 */
    var ex = Math.round(U.num(m.extra, 0));
    if (m.kind === 'adjust') {
      // 棚卸しは「数はそのままで、余部の数だけ直す」こともある（数と切り離す）
      m.extra = Math.max(-99999, Math.min(99999, ex));
    } else {
      m.extra = Math.max(0, Math.min(ex, m.qty));
    }
    m.price = Math.max(0, Math.round(U.num(m.price, 0)));   // 0＝頒布物の価格を使う
    m.place = String(m.place || '').slice(0, 60);           // 即売会名・通販など
    m.projectId = m.projectId || '';
    m.saleId = String(m.saleId || '').slice(0, 24);         // 当日モードの1回ぶんの会計
    m.memo = String(m.memo || '').slice(0, 200);
    m.createdAt = m.createdAt || new Date().toISOString();
    return m;
  }

  function items(opts) {
    opts = opts || {};
    var list = (state.settings.items || []).slice();
    if (!opts.withArchived) list = list.filter(function (x) { return !x.archived; });
    return list.sort(function (a, b) {
      return U.cmp(b.releaseDate || '', a.releaseDate || '') || U.cmp(a.title, b.title);
    });
  }

  function getItem(id) {
    return (state.settings.items || []).filter(function (x) { return x.id === id; })[0] || null;
  }

  function addItem(data) {
    var x = normalizeItem(Object.assign({ id: U.uid() }, data));
    state.settings.items = (state.settings.items || []).concat([x]);
    save();
    return x;
  }

  function updateItem(id, patch) {
    var x = getItem(id);
    if (!x) return null;
    Object.assign(x, patch);
    normalizeItem(x);
    save();
    return x;
  }

  /* 頒布物を消すときは、その出入りの記録も一緒に消す（残しても行き場がない） */
  function removeItem(id) {
    state.settings.items = (state.settings.items || []).filter(function (x) { return x.id !== id; });
    state.settings.stock = (state.settings.stock || []).filter(function (m) { return m.itemId !== id; });
    save();
  }

  /**
   * 在庫の動き。
   * @param {object} [q] {itemId, projectId, year, kind}
   */
  function stockMoves(q) {
    q = q || {};
    return (state.settings.stock || []).filter(function (m) {
      if (q.itemId && m.itemId !== q.itemId) return false;
      if (q.projectId && m.projectId !== q.projectId) return false;
      if (q.kind && m.kind !== q.kind) return false;
      if (q.year && m.date.slice(0, 4) !== String(q.year)) return false;
      return true;
    }).sort(function (a, b) { return U.cmp(b.date, a.date) || U.cmp(b.createdAt, a.createdAt); });
  }

  function getMove(id) {
    return (state.settings.stock || []).filter(function (m) { return m.id === id; })[0] || null;
  }

  function addMove(data) {
    var m = normalizeMove(Object.assign({ id: U.uid() }, data));
    state.settings.stock = (state.settings.stock || []).concat([m]);
    save();
    return m;
  }

  function updateMove(id, patch) {
    var m = getMove(id);
    if (!m) return null;
    Object.assign(m, patch);
    normalizeMove(m);
    save();
    return m;
  }

  function removeMove(id) {
    state.settings.stock = (state.settings.stock || []).filter(function (m) { return m.id !== id; });
    save();
  }

  /* ---------------- 日常の予定 ---------------- */

  var HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
  var HEX = /^#[0-9a-f]{6}$/i;

  /* 予定に付けるリマインダー。
     rel＝◯日前の何時／abs＝この日この時刻／min＝開始の◯分前 */
  var REMINDER_MODES = ['rel', 'abs', 'min'];

  function normalizeReminders(list) {
    return (Array.isArray(list) ? list : []).slice(0, 8).map(function (r) {
      r = r || {};
      var mode = REMINDER_MODES.indexOf(r.mode) >= 0 ? r.mode : 'rel';
      var out = { id: r.id || U.uid(), mode: mode };
      if (mode === 'abs') {
        out.date = U.isISO(r.date) ? r.date : '';
        out.time = HHMM.test(String(r.time)) ? r.time : '09:00';
      } else if (mode === 'min') {
        out.minutes = Math.min(1440, Math.max(0, U.num(r.minutes, 30)));
      } else {
        out.days = Math.min(60, Math.max(0, U.num(r.days, 0)));   // 0＝当日
        out.time = HHMM.test(String(r.time)) ? r.time : '09:00';
      }
      return out;
    }).filter(function (r) { return r.mode !== 'abs' || r.date; });
  }

  /** リマインダー1つの言い方。「3日前 09:00」「9/20 18:00」「30分前」 */
  function reminderLabel(r) {
    if (!r) return '';
    if (r.mode === 'min') return r.minutes + '分前';
    if (r.mode === 'abs') return U.fmtMD(r.date) + ' ' + r.time;
    return (r.days === 0 ? '当日' : r.days + '日前') + ' ' + r.time;
  }

  var EVENT_IMG_MAX = 8;        // 1つの予定に付けられる絵の数

  function normalizeEvent(e) {
    e = e || {};
    e.id = e.id || U.uid();
    e.date = U.isISO(e.date) ? e.date : U.today();       // 始まる日
    e.days = Math.min(60, Math.max(1, U.num(e.days, 1)));// 何日続くか（1で単日）
    e.title = String(e.title || '').trim().slice(0, 80) || '(名称未設定)';
    e.start = HHMM.test(String(e.start)) ? e.start : ''; // 空なら終日
    e.end = HHMM.test(String(e.end)) ? e.end : '';
    if (!e.start) e.end = '';                            // 開始が無いのに終了だけは持たせない
    e.memo = String(e.memo || '').slice(0, 400);
    /* 貼り付けた絵（地図・チケット・案内のはがきなど）。
       中身そのものではなく置き場の鍵（img:…）が入る。
       同期を使っていない端末では、これまでどおり dataURL のまま入る */
    e.images = (Array.isArray(e.images) ? e.images : [])
      .map(normalizeImageRef).filter(Boolean).slice(0, EVENT_IMG_MAX);
    e.color = HEX.test(String(e.color)) ? e.color : EVENT_COLORS[0].value;
    if (OLD_EVENT_COLORS[e.color]) e.color = OLD_EVENT_COLORS[e.color];   // 旧配色はそのまま置き換える
    // 重要：その日にホームのいちばん上（アラート欄）へ出す
    e.important = !!e.important;
    // その予定だけのリマインダー。重要にした予定で使う
    e.reminders = normalizeReminders(e.reminders);
    e.repeat = ['weekly', 'monthly', 'yearly'].indexOf(e.repeat) >= 0 ? e.repeat : '';
    e.until = (e.repeat && U.isISO(e.until)) ? e.until : '';   // 繰り返しの終わり（空でずっと）
    e.createdAt = e.createdAt || new Date().toISOString();
    return e;
  }

  function events() { return (state.settings.events || []).slice(); }

  function getEvent(id) {
    return (state.settings.events || []).filter(function (e) { return e.id === id; })[0] || null;
  }

  function addEvent(data) {
    var e = normalizeEvent(Object.assign({ id: U.uid() }, data));
    state.settings.events = (state.settings.events || []).concat([e]);
    save();
    return e;
  }

  function updateEvent(id, patch) {
    var e = getEvent(id);
    if (!e) return null;
    Object.assign(e, patch);
    normalizeEvent(e);
    save();
    return e;
  }

  function removeEvent(id) {
    state.settings.events = (state.settings.events || []).filter(function (e) { return e.id !== id; });
    // 消した予定の「やった」印も一緒に片づける
    var done = state.settings.eventDone || {};
    Object.keys(done).forEach(function (k) { if (k.slice(0, k.indexOf('|')) === id) delete done[k]; });
    save();
  }

  /* ホームの「今日やること」から外した予定。
     繰り返しの予定は日ごとに別ものなので、予定IDと日付を組にして覚える。
     カレンダーからは消さないので、あとから何度でも戻せる */

  function doneKey(id, date) { return id + '|' + date; }

  function normalizeEventDone(map) {
    var out = {};
    var limit = U.addDays(U.today(), -90);   // 昔の分は溜め込まない（ホームは今日しか見ない）
    Object.keys(map || {}).forEach(function (k) {
      var i = String(k).indexOf('|');
      if (i <= 0 || !map[k]) return;
      var date = k.slice(i + 1);
      if (!U.isISO(date) || U.cmp(date, limit) < 0) return;
      out[k] = true;
    });
    return out;
  }

  /* 通知の決まりごと。おかしな値はここで落とす */
  function normalizeNotify(n) {
    n = (n && typeof n === 'object') ? n : {};
    var rules = Array.isArray(n.rules) ? n.rules : [];
    return {
      enabled: !!n.enabled,
      rules: rules.slice(0, 30).map(function (r) {
        r = r || {};
        return {
          id: r.id || U.uid(),
          kind: String(r.kind || '').slice(0, 24),
          active: r.active !== false,
          when: String(r.when || 'onDay').slice(0, 16),
          time: /^([01]\d|2[0-3]):[0-5]\d$/.test(String(r.time)) ? r.time : '08:00',
          days: Math.min(60, Math.max(0, U.num(r.days, 1))),
          minutes: Math.min(720, Math.max(0, U.num(r.minutes, 30))),
          // 種別ごとの数（いまは在庫のしきい値だけ）。使わない種別では 0 のまま
          count: Math.min(9999, Math.max(0, U.num(r.count, 0))),
          importantOnly: !!r.importantOnly
        };
      }).filter(function (r) { return r.kind; })
    };
  }

  function isEventDone(id, date) { return !!(state.settings.eventDone || {})[doneKey(id, date)]; }

  function setEventDone(id, date, on) {
    if (!id || !U.isISO(date)) return false;
    var map = state.settings.eventDone || (state.settings.eventDone = {});
    if (on) map[doneKey(id, date)] = true;
    else delete map[doneKey(id, date)];
    save();
    return !!map[doneKey(id, date)];
  }

  /* ---------------- 勤務実績を入れ終えた印 ----------------

     勤務のある日は、仕事が終わる頃にホームで「勤務実績入力」とうながす。
     入れ終えたらここに印を付けて、うながすのをやめる。 */

  function normalizeDutyLogDone(map) {
    var out = {};
    var limit = U.addDays(U.today(), -90);   // 昔のぶんは溜め込まない
    Object.keys(map || {}).forEach(function (d) {
      if (!U.isISO(d) || !map[d]) return;
      if (U.cmp(d, limit) < 0) return;
      out[d] = true;
    });
    return out;
  }

  function dutyLogDone(date) { return !!(state.settings.dutyLogDone || {})[date]; }

  function setDutyLogDone(date, on) {
    if (!U.isISO(date)) return false;
    var map = state.settings.dutyLogDone || (state.settings.dutyLogDone = {});
    if (on) map[date] = true;
    else delete map[date];
    save();
    return !!map[date];
  }

  /* ---------------- 1日の記録（デイリーログ） ---------------- */

  var MOODS = [
    { value: 1, label: 'よくない' },
    { value: 2, label: 'いまいち' },
    { value: 3, label: 'ふつう' },
    { value: 4, label: 'よい' },
    { value: 5, label: '絶好調' }
  ];

  function normalizeLog(l) {
    l = l || {};
    var out = {
      text: String(l.text || '').slice(0, 4000),
      mood: Math.min(5, Math.max(0, Math.round(U.num(l.mood, 0)))),   // 0＝入れていない
      ideas: normalizeIdeas(l.ideas),
      updatedAt: l.updatedAt || new Date().toISOString()
    };
    // その日の天気（正午のもの）は、あとから引けないのでここに写しておく
    if (l.weather && U.num(l.weather.code, -1) >= 0) {
      out.weather = {
        code: U.num(l.weather.code, -1),
        // 気温は整数まで。切り捨てると 20.9℃ が 20℃ になってしまうので四捨五入する
        max: deg(l.weather.max),
        min: deg(l.weather.min)
      };
    }
    return out;
  }

  /* ひらめきメモ。ふと思いついたものを、その日にぶら下げる */
  function normalizeIdeas(list) {
    return (list || []).map(function (x) {
      var text = String(x.text || '').slice(0, 2000);
      return {
        id: x.id || U.uid(),
        // 一覧はタイトルだけを並べる。付けていなければ本文の頭から作る
        title: String(x.title || '').trim().slice(0, 60) || ideaTitleOf(text),
        text: text,
        at: x.at || new Date().toISOString(),
        sentAt: x.sentAt || ''            // Discord に送った時刻
      };
    }).filter(function (x) { return !!x.text; }).slice(0, 200);
  }

  /* 本文からタイトルを作る。1行目を、長ければ切って使う */
  function ideaTitleOf(text) {
    var line = String(text || '').split(/\r?\n/).filter(function (s) {
      return s.trim();
    })[0] || '';
    line = line.trim();
    return line.length > 30 ? line.slice(0, 30) + '…' : line;
  }

  function deg(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = parseFloat(v);
    return isNaN(n) ? null : Math.round(n);
  }

  /* 中身が空になった日は持たない（ゴミを残さない） */
  function emptyLog(l) {
    return !l || (!l.text && !l.mood && !l.weather && !(l.ideas || []).length);
  }

  function normalizeLogs(map) {
    var out = {};
    Object.keys(map || {}).forEach(function (d) {
      if (!U.isISO(d)) return;
      var l = normalizeLog(map[d]);
      if (!emptyLog(l)) out[d] = l;
    });
    return out;
  }

  function getLog(date) {
    return (state.settings.logs || {})[date] || null;
  }

  /**
   * その日の記録を書く。渡した項目だけ差し替える。
   * @param {object} [opts] {quiet:true} で「変更あり」にしない（天気の写しなど）
   */
  function setLog(date, patch, opts) {
    if (!U.isISO(date)) return null;
    var logs = state.settings.logs || (state.settings.logs = {});
    var l = normalizeLog(Object.assign({}, logs[date] || {}, patch || {}));
    l.updatedAt = new Date().toISOString();
    if (emptyLog(l)) delete logs[date];
    else logs[date] = l;
    save(opts);
    return logs[date] || null;
  }

  /* 何か書いてある日を新しい順に */
  function logDates() {
    return Object.keys(state.settings.logs || {}).sort(function (a, b) { return U.cmp(b, a); });
  }

  /* ---- 献立 ----

     予算から起こして、採用したものをその日にぶら下げる。
     中身は向こう（OpenAI）から来るので、形はこちらでそろえる */

  var MENU_SLOTS = ['breakfast', 'lunch', 'dinner'];
  var DISH_ROLES = ['主菜', '副菜', '汁物', '主食'];

  /* ---- 料理の「方向」 ----

     放っておくと「鶏の照り焼き」「豚の生姜焼き」あたりばかりが出てくる。
     名前だけを避けさせても、豚の生姜焼き→豚の味噌炒め のように
     「名前は別・中身は同じ」が出てしまう。

     そこで一品ごとに、主役の食材・作りかた・味の方向を名乗ってもらって控え、
     次に頼むときに「最近はこの方向ばかりなので、別の方向で」と渡す。
     sync/worker.js の DISH_BASE / DISH_HOW / DISH_TASTE と同じ中身。 */

  var DISH_BASE = ['鶏', '豚', '牛', 'ひき肉', '魚', 'えび・いか・貝',
    '卵', '豆腐・大豆製品', '野菜', 'その他'];
  var DISH_HOW = ['焼く', '炒める', '煮る', '揚げる', '蒸す', '茹でる',
    '和える', '炊く', '鍋', 'オーブン', '生'];
  var DISH_TASTE = ['しょうゆ', 'みそ', '塩', 'だし', '甘辛', '酢', 'ごま',
    'バター', 'トマト', 'クリーム', 'カレー・スパイス', '中華', 'オイスター',
    'にんにく', '柚子こしょう', 'ナンプラー', 'キムチ', 'チーズ', 'ポン酢', 'その他'];

  /* 一品ぶん。前は品名の文字列だけだったので、その形でも受ける */
  function normalizeDish(d) {
    if (typeof d !== 'object' || !d) {
      return { id: U.uid(), role: '', name: String(d == null ? '' : d).trim().slice(0, 60),
        budget: 0, base: '', how: '', taste: '',
        items: [], seasonings: [], steps: [] };
    }
    return {
      /* 一品ごとの見分け。同じ役どころを何品でも並べられるようにしたので
         （副菜1・副菜2…）、名前だけでは指せない。
         名前の無い一品（これから考えてもらうぶん）もあるため */
      id: d.id || U.uid(),
      role: DISH_ROLES.indexOf(d.role) >= 0 ? d.role : '',
      name: String(d.name || '').trim().slice(0, 60),
      /* この一品だけの予算。0 なら決めていない（献立ぜんぶの予算で考える）。
         「副菜は300円まで」のように、一品ずつ決められるようにしてある */
      budget: Math.max(0, Math.round(U.num(d.budget, 0))),
      /* その一品の方向。向こうが名乗ってくる。
         控えておいて、次に頼むときの「別の方向で」に使う */
      base: DISH_BASE.indexOf(d.base) >= 0 ? d.base : '',
      how: DISH_HOW.indexOf(d.how) >= 0 ? d.how : '',
      taste: DISH_TASTE.indexOf(d.taste) >= 0 ? d.taste : '',
      /* この一品に使う食材。買い物（shopping）のどれを使うかを結び付ける。
         品名は shopping と同じ字で入ってくる。
         昔の献立には入っていないので、空のこともある */
      items: (Array.isArray(d.items) ? d.items : []).slice(0, 12)
        .map(function (x) {
          if (typeof x !== 'object' || !x) {
            return { name: String(x == null ? '' : x).trim().slice(0, 60), qty: '' };
          }
          return {
            name: String(x.name || '').trim().slice(0, 60),
            qty: String(x.qty || '').trim().slice(0, 24)
          };
        })
        .filter(function (x) { return x.name; }),
      seasonings: (Array.isArray(d.seasonings) ? d.seasonings : []).slice(0, 12)
        .map(function (s) {
          if (typeof s !== 'object' || !s) {
            return { name: String(s == null ? '' : s).trim().slice(0, 30), qty: '' };
          }
          return {
            name: String(s.name || '').trim().slice(0, 30),
            qty: String(s.qty || '').trim().slice(0, 24)
          };
        })
        .filter(function (s) { return s.name; }),
      steps: (Array.isArray(d.steps) ? d.steps : []).slice(0, 8)
        .map(function (s) { return String(s || '').trim().slice(0, 200); })
        .filter(function (s) { return s; })
    };
  }

  function normalizeMenu(m) {
    m = m || {};
    var meals = (Array.isArray(m.meals) ? m.meals : []).slice(0, 4).map(function (x) {
      x = x || {};
      return {
        slot: MENU_SLOTS.indexOf(x.slot) >= 0 ? x.slot : 'dinner',
        name: String(x.name || '').trim().slice(0, 60),
        /* 名前の無い一品も残す。「副菜2」の枠だけ先に足して、
           あとから考えてもらう、という使いかたをするため */
        dishes: (Array.isArray(x.dishes) ? x.dishes : []).slice(0, 8)
          .map(normalizeDish)
          .filter(function (d) { return d.name || d.role; }),
        // 前の形（献立ぜんぶで1つの手順）。いまは一品ごとに持つ
        steps: (Array.isArray(x.steps) ? x.steps : []).slice(0, 10)
          .map(function (s) { return String(s || '').trim().slice(0, 200); })
          .filter(function (s) { return s; }),
        minutes: Math.max(0, Math.round(U.num(x.minutes, 0)))
      };
    }).filter(function (x) { return x.name || x.dishes.length; });

    var shopping = (Array.isArray(m.shopping) ? m.shopping : []).slice(0, 40).map(function (x) {
      x = x || {};
      return {
        name: String(x.name || '').trim().slice(0, 60),
        qty: String(x.qty || '').trim().slice(0, 24),
        price: Math.max(0, Math.round(U.num(x.price, 0))),
        // 買い物のときに付ける印。買い終わったものを消し込む
        got: !!x.got,
        /* どの一品のために買うか。一品ずつ入れたときだけ入る。
           その一品が入れ替わったら、この行も一緒に下ろす。
           空のときは献立ぜんぶのぶん（まとめて作ってもらったとき）で、
           持ち主が分からないので下ろさない */
        for: String(x.for || '').trim().slice(0, 60)
      };
    }).filter(function (x) { return x.name; });

    /* 買うものと一品を結び付ける。

       一品ごとの食材（dish.items）が入っていれば、それを正とする。
       いま献立に居る一品が使っている品は、その一品のものとして名札を付け直す
       （2つの一品で使うものは、居るほうに付く）。

       そのうえで、献立に居ない一品の名札が付いたままの行は下ろす。
       一品を入れ替えたのに、前の一品の食材が買い物に残ってしまうため。
       名札の無い行（昔の献立や、どの一品にも結び付かないもの）は残す。 */
    var names = {};
    var owner = {};
    meals.forEach(function (x) {
      (x.dishes || []).forEach(function (d) {
        if (!d.name) return;
        names[priceKey(d.name)] = true;
        (d.items || []).forEach(function (it) {
          var k = priceKey(it.name);
          if (k && !owner[k]) owner[k] = d.name;
        });
      });
    });
    shopping.forEach(function (x) {
      var k = priceKey(x.name);
      if (owner[k]) x.for = owner[k];
    });
    shopping = shopping.filter(function (x) {
      return !x.for || names[priceKey(x.for)];
    });

    // 献立を作ったときに突き合わせた呼び方 {使う名前: 家にある名前}。
    // 「しょうが(チューブ)＝おろししょうが」のような言い換えを、この献立に残す
    var match = {};
    Object.keys((m && m.match) || {}).slice(0, 40).forEach(function (k) {
      var name = String(k || '').trim().slice(0, 40);
      var to = String(m.match[k] || '').trim().slice(0, 40);
      if (name && to) match[name] = to;
    });

    // 合計は自分で数え直す。向こうの足し算を当てにしない
    var sum = shopping.reduce(function (a, x) { return a + x.price; }, 0);
    return {
      meals: meals, shopping: shopping, match: match,
      total: sum || Math.max(0, Math.round(U.num(m.total, 0))),
      servings: U.num(m.servings, 1) === 2 ? 2 : 1,
      budget: Math.max(0, Math.round(U.num(m.budget, 0))),
      note: String(m.note || '').trim().slice(0, 300),
      at: m.at || new Date().toISOString()
    };
  }

  /**
   * 買い物を、いまの一品に合わせ直す。
   *
   *   ・どの一品も使わなくなった行は下ろす
   *   ・一品が使うのに買い物に無いものは足す
   *
   * 印（買った）と値段は、元からある行のものを引き継ぐ。
   * 足すものの値段は、控えがあればそれを、無ければ一品に書いてある見当を使う。
   *
   * 食材の分からない一品（items の無い一品）が1つでも残っているときは、
   * その一品のための行まで「どれも使わない」ことになってしまうので、
   * 下ろすほうはやらない（足すほうだけ行う）。
   *
   * @param {object} m 献立
   * @returns {object} 作り直した献立
   */
  function syncMenuShopping(m) {
    var menu = normalizeMenu(m);
    var dishes = [];
    (menu.meals || []).forEach(function (x) {
      (x.dishes || []).forEach(function (d) { if (d.name) dishes.push(d); });
    });
    if (!dishes.length) return menu;

    // 食材の分からない一品があるか
    var blind = dishes.some(function (d) { return !(d.items || []).length; });

    // いま要るもの。先に書いてある一品のものとして持つ
    var want = {};
    dishes.forEach(function (d) {
      (d.items || []).forEach(function (it) {
        var k = priceKey(it.name);
        if (!k || want[k]) return;
        want[k] = { name: it.name, qty: it.qty || '', price: U.num(it.price, 0), dish: d.name };
      });
    });

    // いま献立に居る一品の名前。名札の付いた行が宛て先を失っていないか見る
    var here = {};
    dishes.forEach(function (d) { here[priceKey(d.name)] = true; });

    var shopping = [];
    var seen = {};
    (menu.shopping || []).forEach(function (x) {
      var k = priceKey(x.name);
      if (!k || seen[k]) return;
      if (want[k]) {
        seen[k] = true;
        shopping.push(Object.assign({}, x, { for: want[k].dish }));
        return;
      }
      /* もう居ない一品の名札が付いた行は、いつでも下ろす。
         （名札があるのだから、持ち主が居なくなったことは分かる） */
      if (x.for && !here[priceKey(x.for)]) return;
      // 名札の無い行。食材がぜんぶ分かっているときだけ下ろす
      if (blind) { seen[k] = true; shopping.push(x); }
    });

    Object.keys(want).forEach(function (k) {
      if (seen[k]) return;
      var w = want[k];
      shopping.push({
        name: w.name, qty: w.qty,
        price: priceOf(w.name) || Math.max(0, Math.round(w.price)),
        got: false, for: w.dish
      });
    });

    return normalizeMenu(Object.assign({}, menu, { shopping: shopping, total: 0 }));
  }

  function normalizeMenus(map) {
    var out = {};
    Object.keys(map || {}).forEach(function (d) {
      if (!U.isISO(d)) return;
      var m = normalizeMenu(map[d]);
      if (m.meals.length) out[d] = m;
    });
    return out;
  }

  /* ---------------- 買ったものの値段の控え ----------------

     献立の値段は向こう（OpenAI）の見当なので、いつも行く店の実際とはずれる。
     実際に払った額を控えておいて、次からはそれを使う。
     使えば使うほど、自分の店の値段に寄っていく。

     名前は表記のゆれをならして鍵にする（「豚バラ肉」「豚バラ」を同じに扱う）。 */

  var PRICE_MAX = 400;      // 控えておく品数

  /** 値段の控えの鍵。空白と括弧を落として、全角の数字はそろえる */
  function priceKey(name) {
    return String(name == null ? '' : name)
      .replace(/[（(].*?[）)]/g, '')
      .replace(/[\s　]/g, '')
      .replace(/[Ａ-Ｚａ-ｚ０-９]/g, function (c) {
        return String.fromCharCode(c.charCodeAt(0) - 0xfee0);
      })
      .toLowerCase()
      .slice(0, 40);
  }

  function normalizePrices(map) {
    var out = {};
    Object.keys(map || {}).slice(0, PRICE_MAX).forEach(function (k) {
      var key = priceKey(k);
      var v = map[k] || {};
      var price = Math.max(0, Math.round(U.num(v.price, 0)));
      if (!key || !price) return;
      out[key] = {
        name: String(v.name || k).trim().slice(0, 60),
        price: price,
        at: v.at || new Date().toISOString()
      };
    });
    return out;
  }

  function prices() { return state.settings.prices || {}; }

  /** その品の、控えてある値段。無ければ 0 */
  function priceOf(name) {
    var v = prices()[priceKey(name)];
    return v ? v.price : 0;
  }

  /**
   * 実際に払った額を控える。0 を入れると控えを消す。
   * @returns {number} 控えた額
   */
  function setPrice(name, price) {
    var key = priceKey(name);
    if (!key) return 0;
    var map = state.settings.prices || (state.settings.prices = {});
    var v = Math.max(0, Math.round(U.num(price, 0)));
    if (v) map[key] = { name: String(name).trim().slice(0, 60), price: v, at: new Date().toISOString() };
    else delete map[key];
    save();
    return v;
  }

  /** 献立を頼むときに渡すぶん。新しく控えたものから */
  function priceList(max) {
    var map = prices();
    return Object.keys(map).map(function (k) { return map[k]; })
      .sort(function (a, b) { return U.cmp(String(b.at), String(a.at)); })
      .slice(0, Math.max(0, max || 60))
      .map(function (v) { return { name: v.name, price: v.price }; });
  }

  /* ---------------- 作った料理の評価とメモ ----------------

     実際に作ったものを星5段階で評価し、ひとこと残しておく。
     星2以下は「あまり出さない」ものとして、次から避けてもらう。
     メモは、同じ料理がまた来たときに渡して活かしてもらう。

     鍵は料理の名前。表記のゆれは値段の控えと同じならしかたでそろえる。 */

  var DISH_MAX = 400;

  function normalizeDishNotes(map) {
    var out = {};
    Object.keys(map || {}).slice(0, DISH_MAX).forEach(function (k) {
      var key = priceKey(k);
      var v = map[k] || {};
      var stars = Math.min(5, Math.max(0, Math.round(U.num(v.stars, 0))));
      var memo = String(v.memo || '').trim().slice(0, 200);
      if (!key || (!stars && !memo)) return;
      out[key] = {
        name: String(v.name || k).trim().slice(0, 60),
        stars: stars, memo: memo,
        at: v.at || new Date().toISOString()
      };
    });
    return out;
  }

  function dishNotes() { return state.settings.dishNotes || {}; }

  /** その料理の評価とメモ。無ければ null */
  function dishNote(name) { return dishNotes()[priceKey(name)] || null; }

  /**
   * 料理の評価とメモを残す。星0かつメモ空なら控えを消す。
   * @param {string} name 料理の名前
   * @param {object} v {stars, memo}
   */
  function setDishNote(name, v) {
    var key = priceKey(name);
    if (!key) return null;
    var map = state.settings.dishNotes || (state.settings.dishNotes = {});
    var stars = Math.min(5, Math.max(0, Math.round(U.num(v && v.stars, 0))));
    var memo = String((v && v.memo) || '').trim().slice(0, 200);
    if (!stars && !memo) delete map[key];
    else {
      map[key] = {
        name: String(name).trim().slice(0, 60), stars: stars, memo: memo,
        at: new Date().toISOString()
      };
    }
    save();
    return map[key] || null;
  }

  /** 星2以下の料理。次から避けてもらう */
  function dislikedDishes(max) {
    var map = dishNotes();
    return Object.keys(map).filter(function (k) { return map[k].stars && map[k].stars <= 2; })
      .sort(function (a, b) { return map[a].stars - map[b].stars; })
      .slice(0, Math.max(0, max || 20))
      .map(function (k) { return map[k].name; });
  }

  /** メモの付いている料理。同じものが来たときに活かしてもらう */
  function dishHints(max) {
    var map = dishNotes();
    return Object.keys(map).filter(function (k) { return map[k].memo; })
      .sort(function (a, b) { return U.cmp(String(map[b].at), String(map[a].at)); })
      .slice(0, Math.max(0, max || 24))
      .map(function (k) {
        return { name: map[k].name, stars: map[k].stars, memo: map[k].memo };
      });
  }

  /**
   * 前に作った献立を、新しい日から順に返す。
   * 星は、その献立の一品それぞれに付けた星の平均（付いていないぶんは数えない）。
   * 同じ顔ぶれの献立が何度も出てくるので、いちばん新しい1件にまとめる。
   * @param {object} [o] {before: その日より前だけ, max: 何件まで}
   * @returns {Array} [{date, menu, names, stars, rated}]
   */
  function pastMenus(o) {
    o = o || {};
    var map = state.settings.menus || {};
    var seen = {};
    var out = [];
    Object.keys(map).filter(U.isISO).sort().reverse().forEach(function (d) {
      if (o.before && U.cmp(d, o.before) >= 0) return;
      var m = map[d];
      var names = [];
      (m.meals || []).forEach(function (x) {
        (x.dishes || []).forEach(function (dd) { if (dd.name) names.push(dd.name); });
        if (!(x.dishes || []).length && x.name) names.push(x.name);
      });
      if (!names.length) return;
      // 同じ顔ぶれは1件だけ。日付の新しいほうから見ているので、先に来たものを残す
      var key = names.map(priceKey).sort().join('|');
      if (seen[key]) return;
      seen[key] = true;
      var got = names.map(dishNote).filter(function (n) { return n && n.stars; });
      var sum = got.reduce(function (a, n) { return a + n.stars; }, 0);
      out.push({
        date: d, menu: m, names: names, rated: got.length,
        stars: got.length ? sum / got.length : 0
      });
    });
    return o.max ? out.slice(0, Math.max(0, o.max)) : out;
  }

  /**
   * 前に作った一品を、新しい順に。同じ品名は1つだけ（新しいほうを残す）。
   *
   * 献立をまるごと出し直すと、主菜と副菜が必ずセットで付いてくる。
   * 「主菜はこの日の、副菜は別の日の」と組みたいので、ばらして返す。
   * もとの献立（買うもの）も添える。一品ぶんの食材は分けて持っていないので、
   * 選ぶ側でその日の買い物から拾えるようにするため。
   *
   * @param {{before?:string, role?:string, max?:number}} [o]
   */
  function pastDishes(o) {
    o = o || {};
    var map = state.settings.menus || {};
    var seen = {};
    var out = [];
    Object.keys(map).filter(U.isISO).sort().reverse().forEach(function (d) {
      if (o.before && U.cmp(d, o.before) >= 0) return;
      var m = map[d];
      (m.meals || []).forEach(function (x) {
        (x.dishes || []).forEach(function (dish) {
          if (!dish.name) return;
          if (o.role && dish.role !== o.role) return;
          var key = priceKey(dish.name);
          if (seen[key]) return;
          seen[key] = true;
          var note = dishNote(dish.name) || {};
          out.push({
            date: d, menu: m, slot: x.slot, mealName: x.name || '',
            dish: dish, role: dish.role || '', name: dish.name,
            stars: U.num(note.stars, 0), memo: note.memo || ''
          });
        });
      });
    });
    return o.max ? out.slice(0, Math.max(0, o.max)) : out;
  }

  function getMenu(date) { return (state.settings.menus || {})[date] || null; }

  function setMenu(date, m) {
    if (!U.isISO(date)) return null;
    var map = state.settings.menus || (state.settings.menus = {});
    if (!m) delete map[date];
    else map[date] = normalizeMenu(m);
    save();
    return map[date] || null;
  }

  function removeMenu(date) { return setMenu(date, null); }

  /**
   * その期間の献立。日付の順で返す
   * @param {string} from
   * @param {string} to
   * @returns {Array} [{date, menu}]
   */
  function menusIn(from, to) {
    var map = state.settings.menus || {};
    return Object.keys(map).filter(function (d) {
      return U.isISO(d) && U.cmp(d, from) >= 0 && U.cmp(d, to) <= 0;
    }).sort().map(function (d) { return { date: d, menu: map[d] }; });
  }

  /* ---------------- 自分で足す買うもの ----------------

     献立から出てくるものだけが買い物ではない。
     ティッシュや調味料の買い足しなど、自分で足したぶんもここに持つ。 */

  function normalizeShopItem(x) {
    x = x || {};
    x.id = x.id || U.uid();
    x.name = String(x.name || '').trim().slice(0, 60);
    x.qty = String(x.qty || '').trim().slice(0, 24);
    x.price = Math.max(0, Math.round(U.num(x.price, 0)));
    x.got = !!x.got;
    x.at = x.at || new Date().toISOString();
    return x;
  }

  /** 自分で足した買うもの。足した順 */
  function shopItems() { return (state.settings.shopping || []).slice(); }

  function addShopItem(data) {
    var x = normalizeShopItem(Object.assign({ id: U.uid() }, data));
    if (!x.name) return null;
    state.settings.shopping = (state.settings.shopping || []).concat([x]).slice(-200);
    save();
    return x;
  }

  function updateShopItem(id, patch) {
    var x = (state.settings.shopping || []).filter(function (o) { return o.id === id; })[0];
    if (!x) return null;
    Object.assign(x, patch);
    normalizeShopItem(x);
    save();
    return x;
  }

  function removeShopItem(id) {
    state.settings.shopping = (state.settings.shopping || [])
      .filter(function (o) { return o.id !== id; });
    save();
  }

  /** 買ったものを片づける（印の付いたものを消す） */
  function clearGotShopItems() {
    state.settings.shopping = (state.settings.shopping || [])
      .filter(function (o) { return !o.got; });
    save();
  }

  /** まとめて作ったときの期間。まとめ買いリストの入口に使う */
  function menuPlan() {
    var p = state.settings.menuPlan || {};
    return (U.isISO(p.from) && U.isISO(p.to)) ? { from: p.from, to: p.to } : null;
  }

  function setMenuPlan(o) {
    if (!o || !U.isISO(o.from) || !U.isISO(o.to)) delete state.settings.menuPlan;
    else state.settings.menuPlan = { from: o.from, to: o.to };
    save();
    return menuPlan();
  }

  /**
   * 買い物リストの印だけを付け外しする。
   * 献立まるごと入れ直すのではなく、その1点だけを触る。
   * @param {string} date
   * @param {string} name 品の名前
   * @param {boolean} on
   */
  /**
   * その日の献立の買い物から、1行だけ下ろす。
   * 献立の中身（一品と作り方）はそのまま。
   * 要らないものが混ざったときに、手で外せるようにするため。
   */
  function removeShopLine(date, name) {
    var m = getMenu(date);
    if (!m) return null;
    var before = (m.shopping || []).length;
    m.shopping = (m.shopping || []).filter(function (x) { return x.name !== name; });
    if (m.shopping.length === before) return null;
    m.total = m.shopping.reduce(function (a, x) { return a + U.num(x.price, 0); }, 0);
    save();
    return m;
  }

  function setShopGot(date, name, on) {
    var m = getMenu(date);
    if (!m) return null;
    var hit = (m.shopping || []).filter(function (x) { return x.name === name; })[0];
    if (!hit) return null;
    hit.got = !!on;
    save();
    return m;
  }

  /** 買い物リストの印を、その日ぶんまとめて外す */
  function clearShopGot(date) {
    var m = getMenu(date);
    if (!m) return null;
    (m.shopping || []).forEach(function (x) { x.got = false; });
    save();
    return m;
  }

  /**
   * その日の買い物から、買った印の付いたものを消す。
   * 印を外すだけの clearShopGot と違い、行そのものが無くなる。
   * 献立の中身（一品と作り方）はそのまま残す。
   * @param {string} date
   * @returns {number} 消した数
   */
  function removeGotShop(date) {
    var m = getMenu(date);
    if (!m) return 0;
    var keep = (m.shopping || []).filter(function (x) { return !x.got; });
    var n = (m.shopping || []).length - keep.length;
    if (!n) return 0;
    m.shopping = keep;
    // 合計は買い物から数え直す。消したぶん、その日の買い物は減る
    m.total = keep.reduce(function (a, x) { return a + U.num(x.price, 0); }, 0);
    save();
    return n;
  }

  /**
   * 最近出した献立の呼び名と、その中の一品の名前。
   * 同じものばかり出ないよう、次に頼むときに「これは避けて」と渡す。
   * 食事の呼び名（鶏の照り焼き定食）だけでは中の一品が繰り返されるので、
   * 一品の名前（鶏の照り焼き・ほうれん草のおひたし）もそろえて渡す。
   * @param {number} [days] 何日さかのぼるか
   * @param {number} [max] 何件まで
   */
  /**
   * 最近どの方向の料理ばかり出ているか。
   * 新しい日から見て、よく出ているものを前に並べる。
   * @param {number} [days] 何日ぶんさかのぼるか
   * @param {number} [max] 1つの軸ごとに、いくつまで返すか
   * @returns {{base:Array, how:Array, taste:Array}}
   */
  function recentAxes(days, max) {
    var from = U.addDays(U.today(), -(days || 21));
    var count = { base: {}, how: {}, taste: {} };
    Object.keys(state.settings.menus || {}).forEach(function (d) {
      if (U.cmp(d, from) < 0) return;
      (state.settings.menus[d].meals || []).forEach(function (x) {
        (x.dishes || []).forEach(function (dd) {
          ['base', 'how', 'taste'].forEach(function (k) {
            var v = dd[k];
            // 「その他」は方向として意味を持たないので数えない
            if (!v || v === 'その他') return;
            count[k][v] = (count[k][v] || 0) + 1;
          });
        });
      });
    });
    var top = function (k) {
      return Object.keys(count[k])
        .sort(function (a, b) { return count[k][b] - count[k][a]; })
        .slice(0, Math.max(0, max || 4));
    };
    return { base: top('base'), how: top('how'), taste: top('taste') };
  }

  function recentMenuNames(days, max) {
    var out = [];
    var from = U.addDays(U.today(), -(days || 30));
    var add = function (s) {
      var v = String(s || '').trim();
      if (v && out.indexOf(v) < 0) out.push(v);
    };
    Object.keys(state.settings.menus || {}).sort().reverse().forEach(function (d) {
      if (U.cmp(d, from) < 0) return;
      (state.settings.menus[d].meals || []).forEach(function (x) {
        add(x.name);
        (x.dishes || []).forEach(function (dd) { add(dd.name); });
      });
    });
    return out.slice(0, Math.max(0, max || 40));
  }

  /* ---- プロット ----

     ホームで作ったものを1つだけ持っておく。中身は向こう（OpenAI）から
     来るので、形はこちらでそろえる。成人向けの場面は中身を持たない */

  function normalizePlot(p) {
    if (!p || typeof p !== 'object') return null;
    var str = function (v, n) { return String(v == null ? '' : v).trim().slice(0, n); };
    var out = {
      title: str(p.title, 80),
      logline: str(p.logline, 300),
      length: p.length === 'long' ? 'long' : 'short',
      pages: Math.max(0, Math.round(U.num(p.pages, 0))),
      genre: str(p.genre, 200),
      // 頼んだときの「入れたいシーン」。あとから何を頼んだか分かるように残す
      want: str(p.want, 1600),
      people: Math.max(0, Math.round(U.num(p.people, 0))),
      note: str(p.note, 300),
      at: p.at || new Date().toISOString(),
      characters: (Array.isArray(p.characters) ? p.characters : []).slice(0, 8).map(function (c) {
        c = c || {};
        return { name: str(c.name, 40), role: str(c.role, 30),
          age: str(c.age, 20) || '成人', note: str(c.note, 200) };
      }).filter(function (c) { return c.name; }),
      beats: (Array.isArray(p.beats) ? p.beats : []).slice(0, 24).map(function (b) {
        b = b || {};
        var kind = b.kind === 'adult' ? 'adult' : 'story';
        // 成人向けの場面も中身を持つ（設計図として使うため）。そのぶん長く取る
        return { label: str(b.label, 60), kind: kind,
          text: str(b.text, kind === 'adult' ? 1200 : 600), page: str(b.page, 20) };
      }).filter(function (b) { return b.label || b.text || b.kind === 'adult'; })
    };
    return (out.title || out.beats.length) ? out : null;
  }

  /* ---------------- カードの決済通知（取込済み情報） ----------------

     iPhone の通知から取り込んだ決済を、ここでいったん預かる。
     経費に入れるかどうかは、経理の画面で1件ずつ決める。
     入れたぶん・捨てたぶんは、この並びから外す。 */

  var CARD_MAX = 300;
  var CARD_DONE_MAX = 500;
  var CARD_MAP_MAX = 200;

  function normalizeCardItem(x) {
    x = x || {};
    var str = function (v, n) { return String(v == null ? '' : v).trim().slice(0, n); };
    return {
      id: x.id || U.uid(),
      // 通知が届いた時刻。これを決済の時刻として使う
      at: x.at || new Date().toISOString(),
      date: U.isISO(x.date) ? x.date : U.today(),
      time: /^\d{2}:\d{2}$/.test(String(x.time)) ? x.time : '',
      store: str(x.store, 60),
      amount: Math.max(0, Math.round(U.num(x.amount, 0))),
      // 読み違えを直せるように、届いた文面も控えておく（カードの桁は伏せてある）
      raw: str(x.raw, 300)
    };
  }

  /** 預かっているぶん。新しい順。片づけたものは、念のためここでも外す */
  function cardInbox() {
    return (state.settings.cardInbox || []).filter(function (x) {
      return !isCardDone(x);
    }).sort(function (a, b) {
      return U.cmp(String(b.at), String(a.at));
    });
  }

  /**
   * 取り込んだぶんを足す。同じものは足さない。
   *
   * 「同じもの」は、日付・時刻・支払先・金額 の4つが揃うこと（cardFinger）。
   * 先に受け取ったほうを残し、あとから来た同じものは入れずに捨てる。
   *
   * @returns {boolean} 足したか
   */
  function addCardItem(x) {
    var item = normalizeCardItem(x);
    if (!item.amount) return false;
    // もう片づけたぶんは、戻さない（サーバー側の消し込みが届かなかったとき用）
    if (isCardDone(item)) return false;
    var list = state.settings.cardInbox || (state.settings.cardInbox = []);
    // 同じ id は入れ直さない。id が違っても、4つが揃えば同じ決済
    var fp = cardFinger(item);
    var same = list.some(function (o) {
      return o.id === item.id || cardFinger(o) === fp;
    });
    if (same) return false;
    list.unshift(item);
    state.settings.cardInbox = list.slice(0, CARD_MAX);
    save();
    return true;
  }

  /* ---- 片づけた通知の控え ----

     経費に入れたぶんも、捨てたぶんも、ここに印を残す。
     残すのは2つ。
       ・その通知の id
       ・日付＋時刻＋店＋金額 の合印（f: で始める）
     id だけだと、同じ決済がもう一度サーバーに預けられたとき
     （ショートカットが二度動いた、など）別の id になって戻ってきてしまう。
     合印まで見ておけば、それも弾ける。 */

  function cardFinger(x) {
    return 'f:' + [x.date, x.time, String(x.store || '').trim(), x.amount].join('|');
  }

  /** @param {object|string} x 取込済みの1件、または id */
  function isCardDone(x) {
    var done = state.settings.cardDone || [];
    if (!x) return false;
    if (typeof x === 'string') return done.indexOf(x) >= 0;
    return done.indexOf(String(x.id)) >= 0 || done.indexOf(cardFinger(x)) >= 0;
  }

  function markCardDone(x) {
    if (!x) return;
    var done = state.settings.cardDone || (state.settings.cardDone = []);
    var keys = typeof x === 'string' ? [x] : [String(x.id), cardFinger(x)];
    keys.forEach(function (k) {
      if (k && done.indexOf(k) < 0) done.unshift(k);
    });
    state.settings.cardDone = done.slice(0, CARD_DONE_MAX);
  }

  /** 捨てた印を外す。AMEX_OLD から戻すときに使う（印が残っていると弾かれる） */
  function unmarkCardDone(x) {
    if (!x) return;
    var keys = typeof x === 'string' ? [String(x)] : [String(x.id || ''), cardFinger(x)];
    state.settings.cardDone = (state.settings.cardDone || []).filter(function (k) {
      return keys.indexOf(String(k)) < 0;
    });
    save();
  }

  /* 2つの控えを合わせる（同期で片方が古くても、印を失わないように） */
  function unionCardDone(a, b) {
    var out = [], seen = {};
    (a || []).concat(b || []).forEach(function (k) {
      k = String(k);
      if (seen[k]) return;
      seen[k] = true;
      out.push(k);
    });
    return out.slice(0, CARD_DONE_MAX);
  }

  /* 2つの預かりを合わせて、片づけたものを外す */
  function unionCardInbox(a, b) {
    var out = [], seen = {};
    (a || []).concat(b || []).forEach(function (x) {
      if (!x || !x.id || seen[x.id]) return;
      var item = normalizeCardItem(x);
      if (isCardDone(item)) return;
      seen[x.id] = true;
      out.push(item);
    });
    return out.sort(function (p, q) { return U.cmp(String(q.at), String(p.at)); })
      .slice(0, CARD_MAX);
  }

  /** 1件だけ直す（店名や金額を手で合わせるとき） */
  function updateCardItem(id, patch) {
    var x = (state.settings.cardInbox || []).filter(function (o) { return o.id === id; })[0];
    if (!x) return null;
    Object.assign(x, patch);
    normalizeCardItem(x);
    save();
    return x;
  }

  /** 預かりから外す（経費に入れたとき・捨てたとき）。もう戻ってこない */
  function removeCardItem(id) {
    var x = (state.settings.cardInbox || []).filter(function (o) { return o.id === id; })[0];
    markCardDone(x || String(id));
    state.settings.cardInbox = (state.settings.cardInbox || [])
      .filter(function (o) { return o.id !== id; });
    save();
  }

  function clearCardInbox() {
    (state.settings.cardInbox || []).forEach(function (o) { markCardDone(o); });
    state.settings.cardInbox = [];
    save();
  }

  /* ---------------- 決済通知の名前の言い換え ----------------

     カード会社から届く名前は「SUICAKEITAIKESSAI」のように読みにくい。
     辞書引きのように、通知の名前（変換元）と 家計簿に載せる名前（変換後）を
     組にして覚えておき、経費に入れるときに差し替える。
     ついでに、その名前なら決まってこの科目、というのも一緒に覚える。 */

  function normalizeCardMap(v) {
    v = v || {};
    var str = function (s, n) { return String(s == null ? '' : s).trim().slice(0, n); };
    var book = v.book === 'life' || v.book === 'work' ? v.book : '';
    return {
      id: v.id || U.uid(),
      from: str(v.from, 60),      // 通知に出てくる名前
      to: str(v.to, 60),          // 家計簿に載せる名前
      book: book,                 // 入れる帳簿（決めないときは空）
      category: str(v.category, 30)
    };
  }

  /** 覚えている言い換え。変換元の長い順（細かいほうを先に当てる） */
  function cardMaps() {
    return (state.settings.cardMap || []).slice().sort(function (a, b) {
      return b.from.length - a.from.length || U.cmp(a.from, b.from);
    });
  }

  /** 足す・書き換える */
  function putCardMap(v) {
    var m = normalizeCardMap(v);
    if (!m.from) return null;
    var list = state.settings.cardMap || (state.settings.cardMap = []);
    var i = list.map(function (o) { return o.id; }).indexOf(m.id);
    if (i >= 0) list[i] = m;
    else {
      if (list.length >= CARD_MAP_MAX) return null;
      list.push(m);
    }
    save();
    return m;
  }

  function removeCardMap(id) {
    state.settings.cardMap = (state.settings.cardMap || [])
      .filter(function (o) { return o.id !== id; });
    save();
  }

  function getPlot() { return normalizePlot(state.settings.plot); }

  function setPlot(p) {
    state.settings.plot = normalizePlot(p);
    save();
    return state.settings.plot;
  }

  /* ---------------- 筋トレ ----------------

     ジムでの器具トレーニングと、外を走る有酸素運動。
     計画（plans）は日ごとに1つ、実際にやったこと（logs）も日ごとに1つ。
     体重（weights）は日に1つで、同じ日に入れ直せば上書きする。
     loads は種目ごとの「いまの重さ」。記録から少しずつ上げていく。 */

  var FIT_GOALS = [
    { value: 'bulk', label: 'ガチムチ（筋肥大優先）' },
    { value: 'recomp', label: '絞りながら太く' },
    { value: 'cut', label: 'まず絞る' },
    { value: 'strength', label: '重さを伸ばす' }
  ];
  var FIT_LEVELS = [
    { value: 'beginner', label: '初心者' },
    { value: 'intermediate', label: '慣れてきた' },
    { value: 'advanced', label: '長くやっている' }
  ];
  /* gym=器具を使う日 home=自重の日 run=有酸素の日 rest=休み */
  var FIT_KINDS = ['gym', 'home', 'run', 'rest'];

  function fitStr(v, n) { return String(v == null ? '' : v).trim().slice(0, n); }
  /* 体重も重さも小数を持つので、整数に丸める U.num は使えない */
  function fitNum(v, lo, hi, def) {
    var n = parseFloat(v);
    if (!isFinite(n)) n = def;
    return Math.min(hi, Math.max(lo, n));
  }

  function normalizeFit(f) {
    f = f || {};
    var p = f.profile || {};
    var out = {
      profile: {
        height: fitNum(p.height, 0, 250, 0),
        goalWeight: fitNum(p.goalWeight, 0, 300, 0),
        age: Math.round(fitNum(p.age, 0, 120, 0)),
        sex: p.sex === 'female' ? 'female' : 'male',
        days: Math.round(fitNum(p.days, 1, 7, 4)),          // 週に何回ジムへ行くか
        minutes: Math.round(fitNum(p.minutes, 15, 180, 60)), // 1回の目安
        gym: fitStr(p.gym || 'エニタイムフィットネス', 40),
        goal: FIT_GOALS.filter(function (g) { return g.value === p.goal; }).length ? p.goal : 'bulk',
        level: FIT_LEVELS.filter(function (g) { return g.value === p.level; }).length ? p.level : 'beginner',
        // トレーニングする曜日（0=日）。決めておくと計画がその曜日に入る
        weekdays: (Array.isArray(p.weekdays) ? p.weekdays : [1, 2, 4, 5])
          .map(function (d) { return Math.round(U.num(d, -1)); })
          .filter(function (d) { return d >= 0 && d <= 6; }).slice(0, 7),
        /* そのうち、器具を使わず自重でやる曜日。
           ここに入っていない曜日はジム（器具を使う）扱いになる */
        homedays: (Array.isArray(p.homedays) ? p.homedays : [])
          .map(function (d) { return Math.round(U.num(d, -1)); })
          .filter(function (d) { return d >= 0 && d <= 6; }).slice(0, 7),
        note: fitStr(p.note, 400)                            // けが・苦手な種目など
      },
      weights: normalizeWeights(f.weights),
      plans: {}, logs: {}, loads: {}
    };
    Object.keys(f.plans || {}).forEach(function (d) {
      if (!U.isISO(d)) return;
      var v = normalizeFitPlan(f.plans[d], d);
      if (v) out.plans[d] = v;
    });
    Object.keys(f.logs || {}).forEach(function (d) {
      if (!U.isISO(d)) return;
      var v = normalizeFitLog(f.logs[d], d);
      if (v) out.logs[d] = v;
    });
    Object.keys(f.loads || {}).forEach(function (k) {
      var name = fitStr(k, 40);
      var v = (f.loads || {})[k] || {};
      var kg = fitNum(v.kg, 0, 500, 0);
      if (name && kg > 0) out.loads[name] = { kg: Math.round(kg * 10) / 10, at: fitStr(v.at, 30) };
    });
    return out;
  }

  /* 体重。1日1件で、新しい順に持つ */
  function normalizeWeights(list) {
    var by = {};
    (Array.isArray(list) ? list : []).forEach(function (w) {
      w = w || {};
      if (!U.isISO(w.date)) return;
      var kg = fitNum(w.kg, 0, 400, 0);
      if (kg <= 0) return;
      by[w.date] = {
        date: w.date,
        kg: Math.round(kg * 10) / 10,
        fat: w.fat === null || w.fat === undefined || w.fat === ''
          ? null : Math.round(fitNum(w.fat, 0, 80, 0) * 10) / 10,
        muscle: w.muscle === null || w.muscle === undefined || w.muscle === ''
          ? null : Math.round(fitNum(w.muscle, 0, 200, 0) * 10) / 10,
        from: ['eufy', 'csv', 'manual'].indexOf(w.from) >= 0 ? w.from : 'manual',
        at: fitStr(w.at, 30) || new Date().toISOString()
      };
    });
    return Object.keys(by).sort().reverse().map(function (d) { return by[d]; }).slice(0, 2000);
  }

  function normalizeFitPlan(p, date) {
    if (!p || typeof p !== 'object') return null;
    var kind = FIT_KINDS.indexOf(p.kind) >= 0 ? p.kind : 'gym';
    var out = {
      date: U.isISO(p.date) ? p.date : date,
      kind: kind,
      title: fitStr(p.title, 60)
        || (kind === 'run' ? 'ラン' : kind === 'rest' ? '休み' : kind === 'home' ? '自重' : 'ジム'),
      focus: fitStr(p.focus, 60),                 // 例）胸・肩・上腕三頭
      minutes: Math.round(fitNum(p.minutes, 0, 300, 60)),
      warmup: (Array.isArray(p.warmup) ? p.warmup : []).slice(0, 8)
        .map(function (x) { return fitStr(x, 80); }).filter(Boolean),
      items: (Array.isArray(p.items) ? p.items : []).slice(0, 16).map(function (i) {
        i = i || {};
        return {
          name: fitStr(i.name, 40),
          gear: fitStr(i.gear, 40),               // 使う器具（マシン名など）
          sets: Math.round(fitNum(i.sets, 0, 12, 3)),
          reps: fitStr(i.reps, 20),               // '8-12' のような幅もあるので文字で持つ
          weight: fitNum(i.weight, 0, 500, 0),    // kg。自重なら 0
          rest: Math.round(fitNum(i.rest, 0, 600, 90)),
          note: fitStr(i.note, 120)
        };
      }).filter(function (i) { return i.name; }),
      /* 腹筋は専用のメニューとして別に持つ。
         器具の種目に混ぜると、その日の部位がぼやけるため */
      abs: (Array.isArray(p.abs) ? p.abs : []).slice(0, 8).map(function (i) {
        i = i || {};
        return {
          name: fitStr(i.name, 40),
          sets: Math.round(fitNum(i.sets, 0, 12, 3)),
          reps: fitStr(i.reps, 20),               // 秒数の種目もあるので文字で
          note: fitStr(i.note, 120)
        };
      }).filter(function (i) { return i.name; }),
      cardio: normalizeFitCardio(p.cardio),
      cooldown: (Array.isArray(p.cooldown) ? p.cooldown : []).slice(0, 8)
        .map(function (x) { return fitStr(x, 80); }).filter(Boolean),
      note: fitStr(p.note, 400),
      madeAt: fitStr(p.madeAt, 30) || new Date().toISOString()
    };
    return (out.items.length || out.abs.length || out.cardio || out.note || kind === 'rest')
      ? out : null;
  }

  function normalizeFitCardio(c) {
    if (!c || typeof c !== 'object') return null;
    var out = {
      kind: fitStr(c.kind, 20) || 'ラン',
      minutes: Math.round(fitNum(c.minutes, 0, 600, 0)),
      distance: Math.round(fitNum(c.distance, 0, 200, 0) * 100) / 100,   // km
      pace: fitStr(c.pace, 20),
      note: fitStr(c.note, 200)
    };
    return (out.minutes || out.distance || out.note) ? out : null;
  }

  function normalizeFitLog(l, date) {
    if (!l || typeof l !== 'object') return null;
    var done = ['full', 'part', 'skip'].indexOf(l.done) >= 0 ? l.done : 'full';
    var out = {
      date: U.isISO(l.date) ? l.date : date,
      done: done,
      minutes: Math.round(fitNum(l.minutes, 0, 600, 0)),
      items: (Array.isArray(l.items) ? l.items : []).slice(0, 16).map(function (i) {
        i = i || {};
        return {
          name: fitStr(i.name, 40),
          sets: (Array.isArray(i.sets) ? i.sets : []).slice(0, 12).map(function (s) {
            s = s || {};
            return {
              reps: Math.round(fitNum(s.reps, 0, 200, 0)),
              weight: Math.round(fitNum(s.weight, 0, 500, 0) * 10) / 10
            };
          }),
          note: fitStr(i.note, 120)
        };
      }).filter(function (i) { return i.name; }),
      cardio: normalizeFitCardio(l.cardio),
      rpe: Math.round(fitNum(l.rpe, 0, 10, 0)),     // きつさ 1〜10
      memo: fitStr(l.memo, 400),
      at: fitStr(l.at, 30) || new Date().toISOString()
    };
    return out;
  }

  function fit() { return state.settings.fit || (state.settings.fit = normalizeFit(null)); }

  function updateFitProfile(patch) {
    var f = fit();
    f.profile = normalizeFit({ profile: Object.assign({}, f.profile, patch || {}) }).profile;
    save();
    return f.profile;
  }

  function fitWeights() { return fit().weights.slice(); }

  /** その日の体重（無ければ null） */
  function weightOf(date) {
    return fit().weights.filter(function (w) { return w.date === date; })[0] || null;
  }

  /** いちばん新しい体重 */
  function latestWeight() { return fit().weights[0] || null; }

  /**
   * 体重を入れる（同じ日は上書き）。
   * @returns {boolean} 中身が変わったか（取り込みで「何件入った」を数えるのに使う）
   */
  function putWeight(w) {
    var f = fit();
    var next = normalizeWeights([w])[0];
    if (!next) return false;
    var before = weightOf(next.date);
    if (before && before.kg === next.kg && before.fat === next.fat
      && before.muscle === next.muscle) return false;
    f.weights = normalizeWeights(f.weights.filter(function (x) {
      return x.date !== next.date;
    }).concat([next]));
    save();
    return true;
  }

  function removeWeight(date) {
    var f = fit();
    f.weights = f.weights.filter(function (w) { return w.date !== date; });
    save();
  }

  function fitPlan(date) { return fit().plans[date] || null; }
  function fitPlans() { return Object.assign({}, fit().plans); }

  function putFitPlan(date, plan) {
    if (!U.isISO(date)) return null;
    var f = fit();
    var v = normalizeFitPlan(plan, date);
    if (v) f.plans[date] = v; else delete f.plans[date];
    save();
    return v;
  }

  function removeFitPlan(date) {
    delete fit().plans[date];
    save();
  }

  function fitLog(date) { return fit().logs[date] || null; }
  function fitLogs() { return Object.assign({}, fit().logs); }

  function putFitLog(date, log) {
    if (!U.isISO(date)) return null;
    var f = fit();
    var v = normalizeFitLog(log, date);
    if (v) f.logs[date] = v; else delete f.logs[date];
    save();
    return v;
  }

  function removeFitLog(date) {
    delete fit().logs[date];
    save();
  }

  /** 種目ごとの「いまの重さ」 */
  function fitLoad(name) {
    var v = fit().loads[fitStr(name, 40)];
    return v ? v.kg : 0;
  }

  function setFitLoad(name, kg) {
    var f = fit();
    var key = fitStr(name, 40);
    if (!key) return;
    var v = fitNum(kg, 0, 500, 0);
    if (v > 0) f.loads[key] = { kg: Math.round(v * 10) / 10, at: U.today() };
    else delete f.loads[key];
    save();
  }

  function fitLoads() { return Object.assign({}, fit().loads); }

  /* ---- 貯金 ----

     貯蓄用の口座の残高。銀行から読むのは同期サーバーの役目で、
     こちらは受け取った数字と、その日ごとの控えを持つだけ。
     口座がまだ無いあいだは、手で入れても同じように使える。 */

  function normalizeSavings(s) {
    s = (s && typeof s === 'object') ? s : {};
    var history = {};
    var from = U.addDays(U.today(), -800);
    Object.keys(s.history || {}).forEach(function (d) {
      if (!U.isISO(d) || U.cmp(d, from) < 0) return;
      history[d] = Math.round(U.num(s.history[d], 0));
    });
    return {
      goal: Math.max(0, Math.round(U.num(s.goal, 0))),
      goalOn: U.isISO(s.goalOn) ? s.goalOn : '',      // いつまでに貯めるか
      at: typeof s.at === 'string' ? s.at : '',
      total: Math.max(0, Math.round(U.num(s.total, 0))),
      accounts: (Array.isArray(s.accounts) ? s.accounts : []).slice(0, 10).map(function (a) {
        a = a || {};
        return {
          id: String(a.id || '').slice(0, 40),
          name: String(a.name || '').slice(0, 40),
          balance: Math.round(U.num(a.balance, 0))
        };
      }),
      history: history
    };
  }

  function savings() { return normalizeSavings(state.settings.savings); }

  /**
   * 残高を入れる。銀行から読んだときも、手で入れたときもここを通る
   * @param {object} o {total, accounts, at, date}
   */
  function setSavings(o) {
    o = o || {};
    var cur = savings();
    var date = U.isISO(o.date) ? o.date : U.today();
    cur.total = Math.max(0, Math.round(U.num(o.total, cur.total)));
    if (Array.isArray(o.accounts)) cur.accounts = o.accounts;
    cur.at = o.at || new Date().toISOString();
    cur.history[date] = cur.total;
    state.settings.savings = normalizeSavings(cur);
    save();
    return state.settings.savings;
  }

  /** 目標額と期日を決める */
  function setSavingsGoal(v, on) {
    var cur = savings();
    cur.goal = Math.max(0, Math.round(U.num(v, 0)));
    cur.goalOn = U.isISO(on) ? on : '';
    state.settings.savings = normalizeSavings(cur);
    save();
    return state.settings.savings;
  }

  /** サーバーから受け取った日ごとの控えを混ぜる（多いほうを残す） */
  function mergeSavingsHistory(map) {
    var cur = savings();
    Object.keys(map || {}).forEach(function (d) {
      if (!U.isISO(d)) return;
      cur.history[d] = Math.round(U.num(map[d], 0));
    });
    state.settings.savings = normalizeSavings(cur);
    save();
    return state.settings.savings;
  }

  /* ---- からだの台帳（くすり・通院・健診） ----

     くすりは「いつ飲むか」と「飲んだか」を分けて持つ。
     飲んだ印は日ごと（medLog）なので、さかのぼって付けられる。
     寝る前のぶんは、たいてい翌朝に思い出すため。 */

  var MED_SLOTS = ['morning', 'noon', 'night', 'bed'];

  function normalizeMed(m) {
    m = m || {};
    m.id = m.id || U.uid();
    m.name = String(m.name || '').trim().slice(0, 60) || '(名称未設定)';
    m.dose = String(m.dose || '').slice(0, 40);        // 「1錠」「2包」
    m.times = (Array.isArray(m.times) ? m.times : [])
      .filter(function (t) { return MED_SLOTS.indexOf(t) >= 0; })
      .filter(function (t, i, a) { return a.indexOf(t) === i; });
    if (!m.times.length) m.times = ['morning'];
    // 空なら毎日。曜日を入れると、その曜日だけ
    m.weekdays = (Array.isArray(m.weekdays) ? m.weekdays : [])
      .map(function (d) { return Math.round(U.num(d, -1)); })
      .filter(function (d) { return d >= 0 && d <= 6; })
      .filter(function (d, i, a) { return a.indexOf(d) === i; })
      .sort();
    m.from = U.isISO(m.from) ? m.from : '';
    m.until = U.isISO(m.until) ? m.until : '';
    m.memo = String(m.memo || '').slice(0, 300);
    m.active = m.active !== false;
    m.at = m.at || new Date().toISOString();
    return m;
  }

  function normalizeMedLog(map) {
    var out = {};
    Object.keys(map || {}).forEach(function (d) {
      if (!U.isISO(d)) return;
      var day = {};
      Object.keys(map[d] || {}).forEach(function (k) {
        if (/^[^|]+\|[a-z]+$/.test(k) && map[d][k]) day[k] = true;
      });
      if (Object.keys(day).length) out[d] = day;
    });
    return out;
  }

  function normalizeVisit(v) {
    v = v || {};
    v.id = v.id || U.uid();
    v.date = U.isISO(v.date) ? v.date : U.today();
    v.time = /^\d{2}:\d{2}$/.test(String(v.time)) ? v.time : '';
    v.place = String(v.place || '').trim().slice(0, 60);
    v.dept = String(v.dept || '').slice(0, 40);        // 内科・歯科など
    v.reason = String(v.reason || '').slice(0, 80);
    v.cost = Math.max(0, Math.round(U.num(v.cost, 0)));
    v.memo = String(v.memo || '').slice(0, 600);
    v.next = U.isISO(v.next) ? v.next : '';            // 次の予約
    v.nextTime = /^\d{2}:\d{2}$/.test(String(v.nextTime)) ? v.nextTime : '';
    v.expenseId = String(v.expenseId || '');
    v.at = v.at || new Date().toISOString();
    return v;
  }

  function normalizeCheckup(c) {
    c = c || {};
    c.id = c.id || U.uid();
    c.date = U.isISO(c.date) ? c.date : U.today();
    c.name = String(c.name || '').trim().slice(0, 60) || '健診';
    c.memo = String(c.memo || '').slice(0, 600);
    var vals = {};
    Object.keys(c.values || {}).forEach(function (k) {
      if (!/^[a-zA-Z0-9_]{1,20}$/.test(k)) return;
      var raw = c.values[k];
      if (raw === '' || raw === null || raw === undefined) return;
      /* 健診の数値は小数を持つ（BMI 25.8、HbA1c 5.9）。
         U.num は整数に丸めてしまうので、ここでは使えない */
      var n = parseFloat(raw);
      if (!isFinite(n)) return;
      vals[k] = Math.round(n * 100) / 100;
    });
    c.values = vals;
    c.at = c.at || new Date().toISOString();
    return c;
  }

  function meds() { return (state.settings.meds || []).slice(); }
  function getMed(id) {
    return (state.settings.meds || []).filter(function (m) { return m.id === id; })[0] || null;
  }
  function addMed(data) {
    var m = normalizeMed(Object.assign({ id: U.uid() }, data));
    state.settings.meds = (state.settings.meds || []).concat([m]);
    save();
    return m;
  }
  function updateMed(id, patch) {
    var m = getMed(id);
    if (!m) return null;
    Object.assign(m, patch);
    normalizeMed(m);
    save();
    return m;
  }
  function removeMed(id) {
    state.settings.meds = (state.settings.meds || []).filter(function (m) { return m.id !== id; });
    // 飲んだ印も、そのくすりのぶんだけ片づける
    var log = state.settings.medLog || {};
    Object.keys(log).forEach(function (d) {
      Object.keys(log[d]).forEach(function (k) {
        if (k.slice(0, k.indexOf('|')) === id) delete log[d][k];
      });
      if (!Object.keys(log[d]).length) delete log[d];
    });
    save();
  }

  /** その日の、飲んだ印 */
  function medLog(date) {
    return (state.settings.medLog || {})[date] || {};
  }

  function setMedTaken(date, key, on) {
    if (!U.isISO(date)) return null;
    var log = state.settings.medLog || (state.settings.medLog = {});
    var day = log[date] || (log[date] = {});
    if (on) day[key] = true; else delete day[key];
    if (!Object.keys(day).length) delete log[date];
    /* 画面は描き直さない。描き直すと、いま押した行がその場から消えて
       「押せたのか分からない」になる。見た目は押した側で合わせる */
    save({ noRender: true });
    return log[date] || {};
  }

  function visits() { return (state.settings.visits || []).slice(); }
  function getVisit(id) {
    return (state.settings.visits || []).filter(function (v) { return v.id === id; })[0] || null;
  }
  function addVisit(data) {
    var v = normalizeVisit(Object.assign({ id: U.uid() }, data));
    state.settings.visits = (state.settings.visits || []).concat([v]);
    save();
    return v;
  }
  function updateVisit(id, patch) {
    var v = getVisit(id);
    if (!v) return null;
    Object.assign(v, patch);
    normalizeVisit(v);
    save();
    return v;
  }
  function removeVisit(id) {
    state.settings.visits = (state.settings.visits || []).filter(function (v) { return v.id !== id; });
    save();
  }

  function checkups() { return (state.settings.checkups || []).slice(); }
  function getCheckup(id) {
    return (state.settings.checkups || []).filter(function (c) { return c.id === id; })[0] || null;
  }
  function addCheckup(data) {
    var c = normalizeCheckup(Object.assign({ id: U.uid() }, data));
    state.settings.checkups = (state.settings.checkups || []).concat([c]);
    save();
    return c;
  }
  function updateCheckup(id, patch) {
    var c = getCheckup(id);
    if (!c) return null;
    Object.assign(c, patch);
    normalizeCheckup(c);
    save();
    return c;
  }
  function removeCheckup(id) {
    state.settings.checkups = (state.settings.checkups || []).filter(function (c) { return c.id !== id; });
    save();
  }

  /* ---- 家事の周期表 ----

     繰り返しの予定（events）と違うのは、間隔の数えかた。
     あちらは決めた日に出るので、さぼった日はただ流れていく。
     こちらは「最後にやった日＋周期」なので、さぼってもずれない。 */

  function normalizeChore(c) {
    c = c || {};
    c.id = c.id || U.uid();
    c.name = String(c.name || '').trim().slice(0, 60) || '(名称未設定)';
    c.every = Math.min(3650, Math.max(1, Math.round(U.num(c.every, 7))));
    c.lastAt = U.isISO(c.lastAt) ? c.lastAt : '';
    c.from = U.isISO(c.from) ? c.from : '';        // まだ一度もやっていないときの初回
    c.log = (Array.isArray(c.log) ? c.log : []).filter(U.isISO)
      .filter(function (d, i, a) { return a.indexOf(d) === i; })
      .sort().slice(-60);
    c.place = String(c.place || '').slice(0, 30);
    c.memo = String(c.memo || '').slice(0, 300);
    c.active = c.active !== false;
    c.at = c.at || new Date().toISOString();
    return c;
  }

  function chores() { return (state.settings.chores || []).slice(); }
  function getChore(id) {
    return (state.settings.chores || []).filter(function (c) { return c.id === id; })[0] || null;
  }
  function addChore(data) {
    var c = normalizeChore(Object.assign({ id: U.uid() }, data));
    state.settings.chores = (state.settings.chores || []).concat([c]);
    save();
    return c;
  }
  function updateChore(id, patch, opts) {
    var c = getChore(id);
    if (!c) return null;
    Object.assign(c, patch);
    normalizeChore(c);
    save(opts);
    return c;
  }
  function removeChore(id) {
    state.settings.chores = (state.settings.chores || []).filter(function (c) { return c.id !== id; });
    save();
  }

  /* ---- 備えの棚 ----

     備蓄は期限ごとの束（lots）で持つ。古いものから使って買い足す
     ローリングストックのため、ひとまとめの数では足りない。
     消耗品のほうは「1つで何日もつか」と「いま何個あるか」で読む。 */

  var SUPPLY_KINDS = ['stock', 'use'];

  function normalizeSupply(x) {
    x = x || {};
    x.id = x.id || U.uid();
    x.name = String(x.name || '').trim().slice(0, 60) || '(名称未設定)';
    x.kind = SUPPLY_KINDS.indexOf(x.kind) >= 0 ? x.kind : 'stock';
    x.unit = String(x.unit || '').trim().slice(0, 8);
    x.need = Math.max(0, Math.round(U.num(x.need, 0)));       // 備蓄の目標
    x.lots = (Array.isArray(x.lots) ? x.lots : []).map(function (l) {
      return {
        id: (l && l.id) || U.uid(),
        until: U.isISO(l && l.until) ? l.until : '',
        qty: Math.max(0, Math.round(U.num(l && l.qty, 0)))
      };
    }).filter(function (l) { return l.qty > 0; }).slice(0, 60);
    x.have = Math.max(0, Math.round(U.num(x.have, 0)));       // 消耗品の予備
    x.days = Math.max(0, Math.round(U.num(x.days, 0)));       // 1つで何日もつか
    x.lastAt = U.isISO(x.lastAt) ? x.lastAt : '';             // 最後に開けた日
    x.lead = Math.min(60, Math.max(0, Math.round(U.num(x.lead, 3))));
    x.price = Math.max(0, Math.round(U.num(x.price, 0)));
    x.place = String(x.place || '').slice(0, 40);             // しまってある場所
    x.memo = String(x.memo || '').slice(0, 300);
    // 買い物リストへ積んだ日。二度積まないための印
    x.queuedAt = U.isISO(x.queuedAt) ? x.queuedAt : '';
    x.active = x.active !== false;
    x.at = x.at || new Date().toISOString();
    return x;
  }

  function supplies() { return (state.settings.supplies || []).slice(); }
  function getSupply(id) {
    return (state.settings.supplies || []).filter(function (x) { return x.id === id; })[0] || null;
  }
  function addSupply(data) {
    var x = normalizeSupply(Object.assign({ id: U.uid() }, data));
    state.settings.supplies = (state.settings.supplies || []).concat([x]);
    save();
    return x;
  }
  function updateSupply(id, patch, opts) {
    var x = getSupply(id);
    if (!x) return null;
    Object.assign(x, patch);
    normalizeSupply(x);
    save(opts);
    return x;
  }
  function removeSupply(id) {
    state.settings.supplies = (state.settings.supplies || [])
      .filter(function (x) { return x.id !== id; });
    save();
  }

  /* ---- 家にある調味料と、残り物 ----

     調味料は「家にあるか・切れていないか」を見るだけのもので、
     献立そのものには効かせない（無いぶんを買い物に足すのに使う）。
     残り物は先に食べてほしいので、献立を頼むときに渡す。 */

  function normalizeFood(x) {
    x = x || {};
    x.id = x.id || U.uid();
    x.name = String(x.name || '').trim().slice(0, 40);
    x.qty = String(x.qty == null ? '' : x.qty).trim().slice(0, 12);   // 「1」「500」など
    x.unit = String(x.unit || '').trim().slice(0, 10);                // 「本」「ml」など
    x.until = U.isISO(x.until) ? x.until : '';                        // 消費期限（空＝決めない）
    return x;
  }

  function normalizePantry(x) { return normalizeFood(x); }

  var FOOD_WHERE = ['fridge', 'freezer', 'room'];

  function normalizeLeftover(x) {
    x = normalizeFood(x);
    x.kept = !!x.kept;       // 食材ではない作り置き（「保存あり」）
    // どこにしまったか。冷蔵庫の画面で置き場ごとに並べるために持つ
    x.where = FOOD_WHERE.indexOf(x.where) >= 0 ? x.where : 'fridge';
    x.from = U.isISO(x.from) ? x.from : '';        // 作った日
    x.memo = String(x.memo || '').slice(0, 200);
    return x;
  }

  /* ---- 冷蔵庫の中身（食材） ----

     作り置き（leftovers）とは分けて持つ。献立を頼むときの扱いが違うため——
     作り置きは「先に食べ切ってほしいもの」として渡し、
     食材は「使えるもの」として渡す。画面ではひとつの棚として見せる。 */

  function normalizeFridge(x) {
    x = normalizeFood(x);
    x.where = FOOD_WHERE.indexOf(x.where) >= 0 ? x.where : 'fridge';
    x.from = U.isISO(x.from) ? x.from : '';          // 買った日
    x.openedAt = U.isISO(x.openedAt) ? x.openedAt : '';  // 袋を開けた日
    x.memo = String(x.memo || '').slice(0, 200);
    x.at = x.at || new Date().toISOString();
    return x;
  }

  function fridge() { return (state.settings.fridge || []).slice(); }
  function getFridge(id) {
    return (state.settings.fridge || []).filter(function (x) { return x.id === id; })[0] || null;
  }
  function addFridge(data) {
    var x = normalizeFridge(Object.assign({ id: U.uid() }, data));
    if (!x.name) return null;
    state.settings.fridge = (state.settings.fridge || []).concat([x]);
    save();
    return x;
  }
  function updateFridge(id, patch) {
    var x = getFridge(id);
    if (!x) return null;
    Object.assign(x, patch);
    normalizeFridge(x);
    save();
    return x;
  }
  function removeFridge(id) {
    state.settings.fridge = (state.settings.fridge || []).filter(function (x) { return x.id !== id; });
    save();
  }

  /* ---- ゴミの日 ----

     曜日で決まるものがほとんどなので、曜日（と、第何週か）で持つ。
     出したかどうかは日ごとの印にする。 */

  function normalizeTrash(t) {
    t = t || {};
    t.id = t.id || U.uid();
    t.name = String(t.name || '').trim().slice(0, 30) || '(名称未設定)';
    t.color = /^#[0-9a-fA-F]{6}$/.test(String(t.color)) ? t.color : '#7a8aa0';
    t.weekdays = (Array.isArray(t.weekdays) ? t.weekdays : [])
      .map(function (d) { return Math.round(U.num(d, -1)); })
      .filter(function (d) { return d >= 0 && d <= 6; })
      .filter(function (d, i, a) { return a.indexOf(d) === i; })
      .sort();
    // 第何週か。空なら毎週
    t.weeks = (Array.isArray(t.weeks) ? t.weeks : [])
      .map(function (w) { return Math.round(U.num(w, 0)); })
      .filter(function (w) { return w >= 1 && w <= 5; })
      .filter(function (w, i, a) { return a.indexOf(w) === i; })
      .sort();
    t.memo = String(t.memo || '').slice(0, 200);
    t.active = t.active !== false;
    t.at = t.at || new Date().toISOString();
    return t;
  }

  function normalizeTrashDone(map) {
    var out = {};
    Object.keys(map || {}).forEach(function (k) {
      if (/^\d{4}-\d{2}-\d{2}\|[^|]+$/.test(k) && map[k]) out[k] = true;
    });
    return out;
  }

  function trash() { return (state.settings.trash || []).slice(); }
  function getTrash(id) {
    return (state.settings.trash || []).filter(function (t) { return t.id === id; })[0] || null;
  }
  function addTrash(data) {
    var t = normalizeTrash(Object.assign({ id: U.uid() }, data));
    state.settings.trash = (state.settings.trash || []).concat([t]);
    save();
    return t;
  }
  function updateTrash(id, patch) {
    var t = getTrash(id);
    if (!t) return null;
    Object.assign(t, patch);
    normalizeTrash(t);
    save();
    return t;
  }
  function removeTrash(id) {
    state.settings.trash = (state.settings.trash || []).filter(function (t) { return t.id !== id; });
    save();
  }
  function trashDone() { return state.settings.trashDone || (state.settings.trashDone = {}); }
  function setTrashDone(date, id, on, opts) {
    var map = trashDone();
    var k = date + '|' + id;
    if (on) map[k] = true; else delete map[k];
    save(opts);
    return !!map[k];
  }

  /** 「1本」「500ml」。数量も単位も無ければ空 */
  function foodQty(x) { return ((x && x.qty) || '') + ((x && x.unit) || ''); }

  /** 期限切れか。期限を決めていないものは切れない */
  function foodExpired(x, date) {
    var until = x && x.until;
    if (!until) return false;
    return U.cmp(until, U.isISO(date) ? date : U.today()) < 0;
  }

  function pantry() { return (state.settings.pantry || []).slice(); }
  function leftovers() { return (state.settings.leftovers || []).slice(); }

  function getPantry(id) {
    return (state.settings.pantry || []).filter(function (x) { return x.id === id; })[0] || null;
  }
  function getLeftover(id) {
    return (state.settings.leftovers || []).filter(function (x) { return x.id === id; })[0] || null;
  }

  function addPantry(data) {
    var x = normalizePantry(Object.assign({ id: U.uid() }, data));
    state.settings.pantry = (state.settings.pantry || []).concat([x]);
    save();
    return x;
  }

  function updatePantry(id, patch) {
    var x = getPantry(id);
    if (!x) return null;
    Object.assign(x, patch);
    normalizePantry(x);
    save();
    return x;
  }

  function removePantry(id) {
    state.settings.pantry = (state.settings.pantry || []).filter(function (x) { return x.id !== id; });
    save();
  }

  function addLeftover(data) {
    var x = normalizeLeftover(Object.assign({ id: U.uid() }, data));
    state.settings.leftovers = (state.settings.leftovers || []).concat([x]);
    save();
    return x;
  }

  function updateLeftover(id, patch) {
    var x = getLeftover(id);
    if (!x) return null;
    Object.assign(x, patch);
    normalizeLeftover(x);
    save();
    return x;
  }

  function removeLeftover(id) {
    state.settings.leftovers = (state.settings.leftovers || []).filter(function (x) { return x.id !== id; });
    save();
  }

  /**
   * 期限の切れたもの。捨てるものとしてホームに出す
   * @returns {Array} [{kind:'pantry'|'leftover', item}]
   */
  function expiredFood(date) {
    var out = [];
    pantry().forEach(function (x) {
      if (foodExpired(x, date)) out.push({ kind: 'pantry', item: x });
    });
    leftovers().forEach(function (x) {
      if (foodExpired(x, date)) out.push({ kind: 'leftover', item: x });
    });
    // 冷蔵庫の食材も同じ扱い。期限が切れたら捨てるものとして出す
    fridge().forEach(function (x) {
      if (foodExpired(x, date)) out.push({ kind: 'fridge', item: x });
    });
    return out.sort(function (a, b) { return U.cmp(a.item.until, b.item.until); });
  }

  /* ---- ひらめきメモ ---- */

  function ideas(date) { return ((getLog(date) || {}).ideas || []).slice(); }

  /**
   * @param {string} text 中身
   * @param {string} [title] 付けなければ本文の頭から作る
   */
  function addIdea(date, text, title) {
    text = String(text || '').trim();
    if (!U.isISO(date) || !text) return null;
    var list = ideas(date).concat([{
      id: U.uid(), title: String(title || '').trim(), text: text,
      at: new Date().toISOString()
    }]);
    setLog(date, { ideas: list });
    return (getLog(date).ideas || []).slice(-1)[0];
  }

  /**
   * @param {string|object} patch 文字なら中身だけ、object なら {text,title,sentAt}
   */
  function updateIdea(date, id, patch) {
    if (typeof patch === 'string') patch = { text: patch };
    patch = patch || {};
    var list = ideas(date).map(function (x) {
      if (x.id !== id) return x;
      var next = Object.assign({}, x);
      if (patch.text !== undefined) next.text = String(patch.text || '').trim();
      // タイトルを空にしたら、また本文から作り直す
      if (patch.title !== undefined) next.title = String(patch.title || '').trim();
      if (patch.sentAt !== undefined) next.sentAt = patch.sentAt;
      return next;
    });
    setLog(date, { ideas: list });
    return getLog(date);
  }

  /** Discord に送った印を付ける */
  function markIdeaSent(date, id) {
    return updateIdea(date, id, { sentAt: new Date().toISOString() });
  }

  function getIdea(date, id) {
    return ideas(date).filter(function (x) { return x.id === id; })[0] || null;
  }

  function removeIdea(date, id) {
    setLog(date, { ideas: ideas(date).filter(function (x) { return x.id !== id; }) });
    return getLog(date);
  }

  /* 全部のひらめきを新しい順に（検索と一覧のため） */
  function allIdeas() {
    var out = [];
    logDates().forEach(function (d) {
      ideas(d).slice().reverse().forEach(function (x) { out.push({ date: d, idea: x }); });
    });
    return out;
  }

  /* ---------------- その日の働き方（日常のカレンダー） ---------------- */

  function isDuty(v) {
    for (var i = 0; i < DUTIES.length; i++) if (DUTIES[i].value === v) return true;
    return false;
  }

  function normalizeDuties(map) {
    var out = {};
    Object.keys(map || {}).forEach(function (d) {
      if (U.isISO(d) && isDuty(map[d])) out[d] = map[d];
    });
    return out;
  }

  /* ---------------- 1日の時間の振り分け ----------------

     0時からの分で持つ。夜勤のように日をまたぐものは 1440 を超える値になる
     （32:30 なら 1950）。日ごとの配列で、始まる日のほうに置く。 */

  var DAY_MIN = 1440;
  var BLOCK_MAX = DAY_MIN * 2;   // 翌日の24時まで

  /* 決まった名前のときの色。無ければ null */
  function defaultTimeColor(label) {
    for (var i = 0; i < TIME_LABELS.length; i++) {
      if (TIME_LABELS[i].label === label) return TIME_LABELS[i].color;
    }
    return null;
  }

  /**
   * その名前に使う色を決める。
   * すでに同じ名前で書いてある帯があれば、その色をそのまま使う。
   * 決まった名前ならその色。どちらでもなければ、まだ使っていない色を配る。
   */
  function timeColor(label) {
    var fixed = defaultTimeColor(label);
    if (fixed) return fixed;

    var used = {}, hit = '';
    Object.keys((state && state.settings.timeblocks) || {}).forEach(function (d) {
      (state.settings.timeblocks[d] || []).forEach(function (b) {
        if (!b.color) return;
        if (b.label === label) hit = b.color;
        used[b.color] = true;
      });
    });
    if (hit) return hit;

    for (var i = 0; i < TIME_EXTRA_COLORS.length; i++) {
      if (!used[TIME_EXTRA_COLORS[i]]) return TIME_EXTRA_COLORS[i];
    }
    // 出し切ったら、名前から決める（同じ名前なら毎回同じ色になる）
    var n = 0;
    for (var j = 0; j < label.length; j++) n = (n * 31 + label.charCodeAt(j)) % 9973;
    return TIME_EXTRA_COLORS[n % TIME_EXTRA_COLORS.length];
  }

  var HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

  function normalizeBlock(b) {
    b = b || {};
    var start = Math.max(0, Math.min(BLOCK_MAX, Math.round(U.num(b.start, 0))));
    var end = Math.max(0, Math.min(BLOCK_MAX, Math.round(U.num(b.end, 0))));
    // 前の作りの kind は名前に読み替える
    var label = String(b.label || OLD_TIME_KIND[b.kind] || '').trim().slice(0, 20) || 'その他';
    /* どの案件に、そのうち何分ぶん使ったか。
       1つの帯の中で複数の案件を並行して進めることがあるので、
       案件ごとに実時間を持つ。合計は帯の長さを超えられない。
       空なら案件と結びついていない（睡眠・家事など） */
    var projects = normalizeBlockProjects(b, Math.max(0, end - start));
    return {
      id: b.id || U.uid(),
      label: label,
      color: HEX_COLOR.test(String(b.color)) ? b.color : timeColor(label),
      start: start,
      end: end,
      memo: String(b.memo || '').trim().slice(0, 40),
      // 始まるとき・終わるときに知らせるか（円グラフの予定ごとに決める）
      notifyStart: !!b.notifyStart,
      notifyEnd: !!b.notifyEnd,
      // 始まる前に、その間の雨を知らせるか
      notifyRain: !!b.notifyRain,
      projects: projects,
      /* 前の作りとの行き来のために、先頭の案件を残しておく
         （古い版のアプリが同期の中身を読んでも、1件目までは分かる） */
      projectId: String((projects[0] || {}).projectId || '')
    };
  }

  /**
   * 帯に結びつけた案件を整える。
   * 前の作り（projectId が1つだけ）のものは、帯の長さぶんを使ったことにする。
   * @param {object} b
   * @param {number} span その帯の長さ（分）
   */
  function normalizeBlockProjects(b, span) {
    var raw = Array.isArray(b.projects) ? b.projects : null;
    if (!raw) {
      var one = String(b.projectId || '');
      return one ? [{ projectId: one, min: span }] : [];
    }
    var out = [], seen = {}, left = span;
    raw.forEach(function (x) {
      x = x || {};
      var id = String(x.projectId || '');
      if (!id || seen[id]) return;              // 同じ案件を二重に置かない
      var min = Math.max(0, Math.round(U.num(x.min, 0)));
      if (min <= 0) return;
      min = Math.min(min, left);                // 帯の長さを超えるぶんは切る
      if (min <= 0) return;
      left -= min;
      seen[id] = true;
      out.push({ projectId: id, min: min });
    });
    return out.slice(0, 8);
  }

  /** これまでに使った名前を、よく使う順に。書くときの選び口に出す */
  function timeLabels() {
    var count = {}, color = {};
    Object.keys((state && state.settings.timeblocks) || {}).forEach(function (d) {
      (state.settings.timeblocks[d] || []).forEach(function (b) {
        count[b.label] = (count[b.label] || 0) + 1;
        if (b.color) color[b.label] = b.color;
      });
    });
    var out = Object.keys(count).map(function (l) {
      return { label: l, color: color[l] || timeColor(l), uses: count[l] };
    }).sort(function (a, b) { return (b.uses - a.uses) || U.cmp(a.label, b.label); });

    // 使ったことが無くても、決まった名前は後ろに並べておく
    TIME_LABELS.forEach(function (k) {
      if (!count[k.label]) out.push({ label: k.label, color: k.color, uses: 0 });
    });
    return out;
  }

  function normalizeBlocks(list) {
    return (list || []).map(normalizeBlock)
      .filter(function (b) { return b.end > b.start; })
      .sort(function (a, b) { return a.start - b.start; })
      .slice(0, 40);
  }

  function normalizeTimeblocks(map) {
    var out = {};
    Object.keys(map || {}).forEach(function (d) {
      if (!U.isISO(d)) return;
      var list = normalizeBlocks(map[d]);
      if (list.length) out[d] = list;
    });
    return out;
  }

  /** その日に登録されている帯。始まる日のぶんだけを、そのまま返す */
  function timeblocks(date) {
    return ((state.settings.timeblocks || {})[date] || []).slice();
  }

  /** その日の帯をまるごと入れ替える。空にすると、その日の記録を消す */
  function setTimeblocks(date, list) {
    if (!U.isISO(date)) return [];
    var map = state.settings.timeblocks || (state.settings.timeblocks = {});
    var next = normalizeBlocks(list);
    if (next.length) map[date] = next;
    else delete map[date];
    save();
    return next;
  }

  /**
   * 帯を1本置く。ぶつかる帯があれば、あとから置いたほうを通して先にあるものを削る。
   * カレンダーに予定を入れるときと同じ感じで動くようにする。
   */
  function putTimeblock(date, data) {
    var b = normalizeBlock(data);
    if (b.end <= b.start) return null;
    var kept = [];
    timeblocks(date).forEach(function (o) {
      if (o.id === b.id) return;                 // 直しているもの自身は置き換える
      if (o.end <= b.start || o.start >= b.end) { kept.push(o); return; }
      // 前にはみ出しているぶんは残す
      if (o.start < b.start) kept.push(Object.assign({}, o, { id: o.id, end: b.start }));
      // 後ろにはみ出しているぶんは、別の帯として残す
      if (o.end > b.end) kept.push(Object.assign({}, o, { id: U.uid(), start: b.end }));
    });
    kept.push(b);
    setTimeblocks(date, kept);
    return b;
  }

  function removeTimeblock(date, id) {
    setTimeblocks(date, timeblocks(date).filter(function (b) { return b.id !== id; }));
    return true;
  }

  /* ---------------- ROOM RESERVE の取り込み ---------------- */

  function normalizeRoomReserve(r) {
    r = (r && typeof r === 'object') ? r : {};
    var seen = {};
    /* 控えは「向こうの id → こちらで作った予定の id」。
       手で入れてあったぶんに当てただけのものは true のままにする。
       結び付けておくと、向こうで時刻が変わっても同じ予定だと分かり、
       向こうから消えたときにどれを下ろせばよいかも分かる。
       増えすぎないよう上限を置く */
    Object.keys(r.seen || {}).slice(0, 2000).forEach(function (k) {
      if (!/^[A-Za-z0-9_-]{6,64}$/.test(k) || !r.seen[k]) return;
      var v = r.seen[k];
      seen[k] = (typeof v === 'string' && v) ? v.slice(0, 40) : true;
    });
    return {
      url: String(r.url || '').trim().slice(0, 300),
      color: HEX.test(String(r.color)) ? r.color : EVENT_COLORS[1].value,
      lastAt: String(r.lastAt || ''),
      /* 1時間ごとの見張り。向こうの予定表が変わったら、
         メールとホームで知らせる。見に行くのは同期サーバーの役目
         （アプリは閉じているあいだ動けないため） */
      watch: !!r.watch,
      // 見つけたぶんを、そのままカレンダーへ入れるか（既定は入れる）
      watchAuto: r.watchAuto !== false,
      mail: String(r.mail || '').trim().slice(0, 254),
      seen: seen
    };
  }

  function roomReserve() {
    return state.settings.roomReserve || (state.settings.roomReserve = normalizeRoomReserve({}));
  }

  /**
   * 取り込みの設定を変える。seen は入れ替えではなく足していく
   * （前に入れたぶんを忘れると、同じ予定をまた入れてしまう）。
   *
   * @param {object} patch
   * @param {object} [opts] opts.replaceSeen を立てると、渡したぶんで置き換える。
   *   取り込みの終わりに使う——足していくだけだと、向こうから消えた予定の
   *   控えがいつまでも残り、消されたことに気づけない
   */
  function updateRoomReserve(patch, opts) {
    var cur = roomReserve();
    var next = Object.assign({}, cur, patch || {});
    if (patch && patch.seen && !(opts && opts.replaceSeen)) {
      next.seen = Object.assign({}, cur.seen, patch.seen);
    }
    state.settings.roomReserve = normalizeRoomReserve(next);
    save();
    return state.settings.roomReserve;
  }

  /* ---- 見張りの様子 ----
     同期サーバーが1時間ごとに見に行った結果の控え。
     ホームに出すためだけに持つので、端末ごとでよい */

  function normalizeRoomWatch(w) {
    w = (w && typeof w === 'object') ? w : {};
    return {
      at: String(w.at || ''),              // こちらが取ってきた時刻
      lastAt: String(w.lastAt || ''),      // 向こうを見に行った時刻
      lastOk: w.lastOk !== false,
      why: String(w.why || '').slice(0, 200),
      enabled: !!w.enabled,
      auto: w.auto !== false,
      mail: !!w.mail,
      mailReady: !!w.mailReady,
      count: U.num(w.count, 0),
      changedAt: String(w.changedAt || ''),
      mailedAt: String(w.mailedAt || ''),
      importedAt: String(w.importedAt || ''),
      changes: (Array.isArray(w.changes) ? w.changes : []).slice(0, 60).map(function (c) {
        return {
          at: String((c && c.at) || ''),
          what: String((c && c.what) || ''),
          date: String((c && c.date) || ''),
          line: String((c && c.line) || '').slice(0, 200)
        };
      })
    };
  }

  function roomWatch() {
    return state.settings.roomWatch
      || (state.settings.roomWatch = normalizeRoomWatch({}));
  }

  function setRoomWatch(v) {
    state.settings.roomWatch = normalizeRoomWatch(v);
    save({ quiet: true });      // 端末ごとの控えなので、同期の「変更あり」にはしない
    return state.settings.roomWatch;
  }

  function duty(date) { return (state.settings.duties || {})[date] || ''; }

  function dutyLabel(v) {
    for (var i = 0; i < DUTIES.length; i++) if (DUTIES[i].value === v) return DUTIES[i].label;
    return '';
  }

  /* 空を渡すと外す。同じものをもう一度押したときの取り消しに使う */
  function setDuty(date, kind) {
    if (!U.isISO(date)) return '';
    var map = state.settings.duties || (state.settings.duties = {});
    var was = map[date] || '';
    if (isDuty(kind)) map[date] = kind;
    else delete map[date];
    var now = map[date] || '';

    // 泊まり勤務の日は案件のほうを休みにする。外したら、その休みも戻す
    if (now === 'stay' && was !== 'stay') addStayHoliday(date);
    else if (was === 'stay' && now !== 'stay') dropStayHoliday(date);

    save();
    return now;
  }

  function addStayHoliday(date) {
    var s = state.settings;
    // もともと自分で休みにしていた日は、そのまま自分のものとして扱う
    // （あとで勤務を外したときに、勝手に休みを消さないため）
    if ((s.holidays || []).indexOf(date) >= 0) return;
    s.holidays = (s.holidays || []).concat([date]);
    if ((s.stayHolidays || []).indexOf(date) < 0) s.stayHolidays = (s.stayHolidays || []).concat([date]);
  }

  /* 自分で付けた休みはそのまま。泊まり勤務で付いたものだけ外す */
  function dropStayHoliday(date) {
    var s = state.settings;
    if ((s.stayHolidays || []).indexOf(date) < 0) return;
    s.stayHolidays = s.stayHolidays.filter(function (d) { return d !== date; });
    s.holidays = (s.holidays || []).filter(function (d) { return d !== date; });
  }

  /* 泊まり勤務のせいで休みになっている日か */
  function isStayHoliday(date) {
    return (state.settings.stayHolidays || []).indexOf(date) >= 0;
  }

  /**
   * 案件の休業日を付け外しする。
   * 手で外したときは、泊まり勤務で付けた記録も一緒に落とす
   * （そうしないと、勤務を外したときにもう一度消しに行ってしまう）
   */
  function setHoliday(date, on) {
    if (!U.isISO(date)) return;
    var s = state.settings;
    var hs = (s.holidays || []).filter(function (d) { return d !== date; });
    if (on) hs.push(date);
    s.holidays = hs;
    if (!on) s.stayHolidays = (s.stayHolidays || []).filter(function (d) { return d !== date; });
    save();
  }

  /* カレンダーの表示（案件 / 日常）。この端末での見え方なので同期には送らない */
  function calMode() { return state.settings.calMode === 'life' ? 'life' : 'work'; }

  function setCalMode(m) {
    state.settings.calMode = (m === 'life') ? 'life' : 'work';
    save({ quiet: true });   // 見え方だけの切り替えなので「変更あり」にしない
    return state.settings.calMode;
  }

  /**
   * 固定費から経費をまとめて起こす。
   * @param {Array} jobs [{recurringId, ym}]
   * @returns {number} 起こした件数
   */
  function postRecurring(jobs) {
    var made = 0;
    (jobs || []).forEach(function (j) {
      var r = getRecurring(j.recurringId);
      if (!r || !/^\d{4}-\d{2}$/.test(String(j.ym))) return;
      // 画面を開いたまま別の場所で記録されていることがある。
      // 起こす直前にもう一度確かめて、同じ月を二重に作らない
      if (DL.expenses.recurringRecorded(r, j.ym, state.settings.expenses || [])) return;
      addExpense({
        book: r.book, date: U.clampDay(j.ym, r.day), amount: r.amount,
        category: r.category, vendor: r.vendor || r.name, memo: r.memo,
        projectId: r.projectId, issuerId: r.issuerId, recurringId: r.id
      });
      if (U.cmp(j.ym, r.lastYm || '') > 0) r.lastYm = j.ym;
      made++;
    });
    if (made) save();
    return made;
  }

  /**
   * その月だけ、この固定費を休みにする。
   * まとめ入力で選ばなかったぶんに使う。解約（endYm）とちがって、
   * その月かぎりで、翌月からはまた出てくる。
   *
   * @param {Array<{recurringId, ym}>} jobs
   * @returns {number} 休みにした数
   */
  function skipRecurring(jobs) {
    var n = 0;
    (jobs || []).forEach(function (j) {
      var r = getRecurring(j.recurringId);
      if (!r || !/^\d{4}-\d{2}$/.test(String(j.ym))) return;
      r.skipYm = r.skipYm || [];
      if (r.skipYm.indexOf(j.ym) >= 0) return;
      r.skipYm.push(j.ym);
      normalizeRecurring(r);
      n++;
    });
    if (n) save();
    return n;
  }

  /** その月の休みを取り消す（また出てくるようにする） */
  function unskipRecurring(id, ym) {
    var r = getRecurring(id);
    if (!r) return false;
    var i = (r.skipYm || []).indexOf(ym);
    if (i < 0) return false;
    r.skipYm.splice(i, 1);
    save();
    return true;
  }

  /**
   * 経費を取り出す。新しい順。
   * @param {object} [q] {book, year, month:'YYYY-MM'（会計月）, from, to, category, projectId, scoped}
   *   book は 'work'（事業）か 'life'（日常）。省略すると両方
   *   scoped を立てると、いま選んでいる名義のぶんだけ返す
   *   （名義を割り当てていない経費は、案件と同じ考えでどの名義でも返す）
   */
  /* 会計月（締め日で区切ったひと月）。決めかたは expenses.js にある。
     あちらはこのあとに読まれるので、使うときに見に行く */
  function cycleOf(date) {
    return DL.expenses ? DL.expenses.cycleOf(date) : String(date || '').slice(0, 7);
  }

  function expenses(q) {
    q = q || {};
    var scope = q.scoped ? scopeId() : '';
    return (state.settings.expenses || []).filter(function (x) {
      if (q.book && x.book !== q.book) return false;
      if (q.year && x.date.slice(0, 4) !== String(q.year)) return false;
      // 月は会計月（締め日で区切ったぶん）で絞る
      if (q.month && cycleOf(x.date) !== q.month) return false;
      if (q.from && U.cmp(x.date, q.from) < 0) return false;
      if (q.to && U.cmp(x.date, q.to) > 0) return false;
      if (q.category && x.category !== q.category) return false;
      if (q.projectId && x.projectId !== q.projectId) return false;
      if (q.ticketId && x.ticketId !== q.ticketId) return false;
      if (scope && x.issuerId && x.issuerId !== scope) return false;
      return true;
    }).sort(function (a, b) { return U.cmp(b.date, a.date) || U.cmp(b.createdAt, a.createdAt); });
  }

  function getExpense(id) {
    return (state.settings.expenses || []).filter(function (x) { return x.id === id; })[0] || null;
  }

  function addExpense(data) {
    var x = normalizeExpense(Object.assign({ id: U.uid() }, data));
    state.settings.expenses = (state.settings.expenses || []).concat([x]);
    save();
    return x;
  }

  function updateExpense(id, patch) {
    var x = getExpense(id);
    if (!x) return null;
    Object.assign(x, patch);
    normalizeExpense(x);
    save();
    return x;
  }

  function removeExpense(id) {
    state.settings.expenses = (state.settings.expenses || []).filter(function (x) { return x.id !== id; });
    save();
  }

  /**
   * その写真をレシートに使っている経費。
   * 写真を消してよいかを確かめるのに使う。
   * @param {string} fileId
   * @param {string} [exceptId] この経費は数に入れない
   */
  function expensesWithFile(fileId, exceptId) {
    if (!fileId) return [];
    return (state.settings.expenses || []).filter(function (x) {
      return x.fileId === fileId && x.id !== exceptId;
    });
  }

  /**
   * 写真の側が消えた（または入れ替わった）ときに、経費の紐付けを直す。
   * 消えた写真の ID を残したままにすると、経費を開くたびに取りに行って失敗する。
   * @param {string|string[]} fileIds
   * @param {string} [toId] 入れ替え先のファイルID（省略すると外すだけ）
   * @returns {number} 直した件数
   */
  function retargetExpenseFiles(fileIds, toId) {
    var ids = {};
    (Array.isArray(fileIds) ? fileIds : [fileIds]).forEach(function (id) { if (id) ids[id] = true; });
    var n = 0;
    (state.settings.expenses || []).forEach(function (x) {
      if (!x.fileId || !ids[x.fileId]) return;
      x.fileId = toId || '';
      n++;
    });
    if (n) save();
    return n;
  }

  /**
   * サーバーから消したファイルのことを、この端末の記録からも消す。
   * 置き場所の対応表と、経費のレシート紐付けの両方を片付ける。
   * @param {string|string[]} fileIds
   */
  function forgetFiles(fileIds) {
    var list = (Array.isArray(fileIds) ? fileIds : [fileIds]).filter(Boolean);
    if (!list.length) return;
    var map = state.settings.fileFolders || {};
    list.forEach(function (id) { delete map[id]; });
    retargetExpenseFiles(list, '');
    save();
  }

  /* ---------------- 書類（請求書・領収書） ---------------- */

  function docs(pid) {
    var p = getProject(pid);
    return p ? (p.docs || []) : [];
  }

  function getDoc(pid, did) {
    return docs(pid).filter(function (d) { return d.id === did; })[0] || null;
  }

  function addDoc(pid, data) {
    var p = getProject(pid);
    if (!p) return null;
    var d = normalizeDoc(Object.assign({ id: U.uid() }, data));
    p.docs.push(d);
    save();
    return d;
  }

  function updateDoc(pid, did, patch) {
    var d = getDoc(pid, did);
    if (!d) return null;
    Object.assign(d, patch);
    normalizeDoc(d);
    save();
    return d;
  }

  function removeDoc(pid, did) {
    var p = getProject(pid);
    if (!p) return;
    p.docs = (p.docs || []).filter(function (d) { return d.id !== did; });
    save();
  }

  var NUM_PREFIX = { estimate: 'EST', invoice: 'INV', receipt: 'RCP' };

  /**
   * 書類番号を採番する。連番は「種類 × 発行年」ごとで、年が変わると 0001 に戻る。
   * バックアップの読み込み後などに番号が重複しないよう、実在する番号の最大値も見る。
   * @param {'estimate'|'invoice'|'receipt'} type
   * @param {string} [dateISO] 発行日。省略時は今日
   */
  function issueNumber(type, dateISO) {
    var year = (U.isISO(dateISO) ? dateISO : U.today()).slice(0, 4);
    if (!state.settings.docSeq) state.settings.docSeq = { estimate: {}, invoice: {}, receipt: {} };
    var seq = state.settings.docSeq[type] || (state.settings.docSeq[type] = {});
    var next = Math.max(U.num(seq[year], 0), highestNumber(type, year)) + 1;
    seq[year] = next;
    save();
    return NUM_PREFIX[type] + '-' + year + '-' + String(next).padStart(4, '0');
  }

  /* すでに使われている番号のうち、その種類・その年の最大の連番 */
  function highestNumber(type, year) {
    var re = new RegExp('^' + NUM_PREFIX[type] + '-' + year + '-(\\d+)$');
    var max = 0;
    state.projects.forEach(function (p) {
      (p.docs || []).forEach(function (d) {
        var m = re.exec(d.number || '');
        if (m) max = Math.max(max, parseInt(m[1], 10) || 0);
      });
    });
    return max;
  }

  /* 次に振られる番号のプレビュー（採番はしない） */
  function peekNumber(type, dateISO) {
    var year = (U.isISO(dateISO) ? dateISO : U.today()).slice(0, 4);
    var seq = (state.settings.docSeq || {})[type] || {};
    var next = Math.max(U.num(seq[year], 0), highestNumber(type, year)) + 1;
    return NUM_PREFIX[type] + '-' + year + '-' + String(next).padStart(4, '0');
  }

  /* 全案件の書類を新しい順に */
  function allDocs() {
    var out = [];
    state.projects.forEach(function (p) {
      (p.docs || []).forEach(function (d) { out.push({ project: p, doc: d }); });
    });
    out.sort(function (a, b) { return U.cmp(b.doc.issueDate, a.doc.issueDate); });
    return out;
  }

  // 案件の識別色（青系で濃淡と色相を少しずつ変えて区別する）
  var PALETTE = ['#3b82f6', '#0ea5e9', '#6172e8', '#12a5b8', '#2563eb', '#0891b2', '#8093f1', '#1e40af'];
  // 旧配色からの読み替え（同じ並び順で対応させる）
  var OLD_PALETTE = ['#ff6b8a', '#5b8cff', '#a06bff', '#26c6a6', '#ffa64d', '#4dc3ff', '#ff7ac4', '#8bd450'];
  function pickColor() {
    var used = (state && state.projects || []).map(function (p) { return p.color; });
    for (var i = 0; i < PALETTE.length; i++) if (used.indexOf(PALETTE[i]) < 0) return PALETTE[i];
    return PALETTE[Math.floor(Math.random() * PALETTE.length)];
  }

  /* ---------------- 保存 ---------------- */

  var idbTimer = null;
  var mirrorWarned = false;

  /**
   * 保存する。
   * @param {object} [opts]
   * @param {boolean} [opts.quiet] savedAt を進めない。
   *   同期の版番号など「中身ではない情報」を書くときに使う。これを進めてしまうと、
   *   同期した直後の端末が「変更あり」に見えて、毎回ぶつかったことになってしまう。
   */
  /**
   * 保存する。
   * @param {object} [opts] quiet=同期の記録で「変更あり」にしない
   *   noRender=画面を描き直さない（打っている最中の欄で手が止まらないように）。
   *   noRender でも保存と同期の予約は今までどおり走る
   */
  function save(opts) {
    if (!opts || !opts.quiet) state.savedAt = new Date().toISOString();
    writeMirror();
    scheduleIDB();
    emit(opts || {});
  }

  /**
   * localStorage 側の控え。IndexedDB が使えない環境ではこれが本体になる。
   * 5MB に収まらないときは、画像（ロゴ・印影）を落として最低限を残す。
   */
  function writeMirror() {
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
      return;
    } catch (e) { /* 容量超過 → 画像を抜いて再挑戦 */ }
    try {
      localStorage.setItem(KEY, JSON.stringify(compact(state)));
    } catch (e2) {
      // IndexedDB が生きていれば控えが無くても困らないので、うるさく言わない
      if (!mirrorWarned) {
        mirrorWarned = true;
        DL.db.usable().then(function (ok) {
          if (!ok && DL.ui) DL.ui.toast('保存に失敗しました（ストレージ容量）', 'danger');
        });
      }
    }
  }

  function compact(s) {
    var c = U.clone(s);
    (c.settings.issuers || []).forEach(function (x) { x.logo = ''; x.seal = ''; });
    // 頒布物の表紙と、チケットのロゴも控えには残さない（本体は IndexedDB にある）。
    // 鍵（img:…）だけのものは短いので、そのまま残す
    (c.settings.items || []).forEach(function (x) { x.cover = ''; });
    (c.settings.tickets || []).forEach(function (x) {
      if (/^data:/.test(x.logo || '')) x.logo = '';
    });
    (c.settings.logos || []).forEach(function (x) {
      if (/^data:/.test(x.ref || '')) x.ref = '';
    });
    c.compact = true;
    return c;
  }

  /* 書き込みが連続しても IndexedDB へは1回にまとめる */
  function scheduleIDB() {
    if (idbTimer) clearTimeout(idbTimer);
    idbTimer = setTimeout(function () { idbTimer = null; writeIDB(); }, 200);
  }

  function writeIDB() {
    return DL.db.put('kv', { k: 'state', v: state });
  }

  /* 画面を離れる直前に確実に書き切る */
  function flush() {
    if (idbTimer) { clearTimeout(idbTimer); idbTimer = null; }
    return writeIDB();
  }

  function emit(opts) { listeners.forEach(function (f) { f(state, opts || {}); }); }
  function subscribe(fn) { listeners.push(fn); }

  /* ---------------- プロジェクト ---------------- */

  function projects() { return state.projects; }

  function activeProjects() {
    return state.projects.filter(function (p) { return p.status === 'active' && inScope(p); });
  }

  function getProject(id) {
    return state.projects.filter(function (p) { return p.id === id; })[0] || null;
  }

  function createProject(data) {
    var p = normalizeProject(Object.assign({ id: U.uid(), color: pickColor() }, data));
    // 同じ束（即売会・取引先・サイト）のチケットに入れる。無ければ1枚作る
    if (!p.ticketId) p.ticketId = ticketFor(p).id;
    state.projects.push(p);
    save();
    return p;
  }

  /** その案件が入るチケット。無ければ作る */
  function ticketFor(p) {
    var name = ticketNameOf(p);
    var date = p.kind === 'event' ? (p.eventDate || '') : '';
    var key = ticketKey(p.kind, name, date);
    var t = (state.settings.tickets || []).filter(function (o) {
      return ticketKey(o.kind, o.name, o.date) === key;
    })[0];
    if (t) return t;
    t = normalizeTicket({
      kind: p.kind, name: name, date: date,
      venue: p.venue || '', space: p.space || ''
    });
    (state.settings.tickets || (state.settings.tickets = [])).push(t);
    return t;
  }

  function updateProject(id, patch) {
    var p = getProject(id);
    if (!p) return null;
    Object.assign(p, patch);
    normalizeProject(p);
    rehomeTicket(p);
    save();
    return p;
  }

  /* 束ねる手がかり（イベント名・取引先・サイト）を書き換えたら、
     その案件はいまのチケットから出て、新しい束のチケットへ移る。
     出たあとが空になったチケットは、束ねる相手がいないので畳む */
  function rehomeTicket(p) {
    var t = p.ticketId ? getTicket(p.ticketId) : null;
    if (!t) return;
    var date = p.kind === 'event' ? (p.eventDate || '') : '';
    if (ticketKey(t.kind, t.name, t.date) === ticketKey(p.kind, ticketNameOf(p), date)) return;
    p.ticketId = ticketFor(p).id;
    if (!ticketProjects(t.id).length) {
      state.settings.tickets = (state.settings.tickets || [])
        .filter(function (o) { return o.id !== t.id; });
    }
  }

  /**
   * プロットのメモだけを書き入れる。
   * 打っている最中に画面を描き直すと、欄から手が離れて打てなくなる。
   * ここでは描き直しを起こさずに保存する（同期には今までどおり乗る）。
   */
  function setProjectPlotMemo(id, memo) {
    var p = getProject(id);
    if (!p) return null;
    p.plotMemo = String(memo == null ? '' : memo).slice(0, 4000);
    save({ noRender: true });
    return p;
  }

  function removeProject(id) {
    state.projects = state.projects.filter(function (p) { return p.id !== id; });
    save();
  }

  /* ---------------- タスク ---------------- */

  function addTask(pid, data) {
    var p = getProject(pid);
    if (!p) return null;
    var t = normalizeTask(Object.assign({ id: U.uid() }, data));
    p.tasks.push(t);
    save();
    return t;
  }

  function getTask(pid, tid) {
    var p = getProject(pid);
    if (!p) return null;
    return p.tasks.filter(function (t) { return t.id === tid; })[0] || null;
  }

  function updateTask(pid, tid, patch) {
    var t = getTask(pid, tid);
    if (!t) return null;
    Object.assign(t, patch);
    normalizeTask(t);
    save();
    return t;
  }

  function removeTask(pid, tid) {
    var p = getProject(pid);
    if (!p) return;
    p.tasks = p.tasks.filter(function (t) { return t.id !== tid; });
    if (p.pages) delete p.pages.marks[tid];   // ページ管理表の印も一緒に消す
    save();
  }

  function moveTask(pid, tid, dir) {
    var p = getProject(pid);
    if (!p) return;
    var i = p.tasks.findIndex(function (t) { return t.id === tid; });
    var j = i + dir;
    if (i < 0 || j < 0 || j >= p.tasks.length) return;
    var tmp = p.tasks[i]; p.tasks[i] = p.tasks[j]; p.tasks[j] = tmp;
    save();
  }

  // 実績の記録（date に qty を設定。0 以下は削除）
  function setProgress(pid, tid, date, qty) {
    var t = getTask(pid, tid);
    if (!t) return;
    if (qty > 0) t.progress[date] = qty;
    else delete t.progress[date];
    save();
  }

  function bumpProgress(pid, tid, date, delta) {
    var t = getTask(pid, tid);
    if (!t) return;
    setProgress(pid, tid, date, Math.max(0, U.num(t.progress[date], 0) + delta));
  }

  /* ---------------- 原稿のページ管理表 ----------------

     表に印を付けると、その日の実績（progress）にも1つぶん足す。
     こうしておけば、いまの遅れ判定も1日のノルマも、そのまま今までどおり動く。
     印を外したときは、付けた日から引く（記録が後ろにずれないように）。 */

  // 総ページ数。入っていなければ案件の数量（本文ページ数）を使う
  function pageTotal(p) {
    if (!p) return 0;
    return U.num((p.pages || {}).total, 0) || Math.max(0, Math.round(U.num(p.qty, 0)));
  }

  function setPageTotal(pid, n) {
    var p = getProject(pid);
    if (!p) return;
    p.pages.total = Math.max(0, Math.min(MAX_PAGES, Math.round(U.num(n, 0))));
    save();
  }

  // その工程で印の付いているページ番号（小さい順）
  function markedPages(p, tid) {
    var m = (p && p.pages ? p.pages.marks[tid] : null) || {};
    return Object.keys(m).map(function (k) { return U.num(k, 0); })
      .sort(function (a, b) { return a - b; });
  }

  /* 昨日までに印を付けた数。遅れを見るときに使う。
     今日付けたぶんは、今日のノルマに入るものなので数えない。
     日付の入っていない古い印は、今日付けたものとみなす
     （syncProgressFromPages と同じ扱い） */
  function markedCountBefore(p, tid, today) {
    var m = (p && p.pages ? p.pages.marks[tid] : null) || {};
    var day = U.isISO(today) ? today : U.today();
    return Object.keys(m).filter(function (k) {
      return U.isISO(m[k]) && U.cmp(m[k], day) < 0;
    }).length;
  }

  function isPageMarked(p, tid, page) {
    var m = (p && p.pages ? p.pages.marks[tid] : null) || {};
    return m[Math.round(U.num(page, 0))] !== undefined;
  }

  function addProgress(t, date, delta) {
    var q = Math.max(0, U.num(t.progress[date], 0) + delta);
    if (q > 0) t.progress[date] = q;
    else delete t.progress[date];
  }

  /**
   * 複数ページの印をまとめて付け外しする。
   * @param {string[]|number[]} pages ページ番号
   * @param {boolean} on 付けるなら true
   * @returns {number} 実際に変わった数
   */
  function markPages(pid, tid, pages, on, date) {
    var p = getProject(pid), t = getTask(pid, tid);
    if (!p || !t) return 0;
    var d = U.isISO(date) ? date : U.today();
    var m = p.pages.marks[tid] = p.pages.marks[tid] || {};
    var n = 0;
    (pages || []).forEach(function (page) {
      page = Math.round(U.num(page, 0));
      if (page < 1 || page > MAX_PAGES) return;
      var had = m[page] !== undefined;
      if (!!on === had) return;
      if (on) {
        m[page] = d;
        addProgress(t, d, 1);
      } else {
        var when = U.isISO(m[page]) ? m[page] : d;
        delete m[page];
        addProgress(t, when, -1);
      }
      n++;
    });
    if (n) save();
    return n;
  }

  function setPageMark(pid, tid, page, on, date) {
    return markPages(pid, tid, [page], on, date);
  }

  function togglePageMark(pid, tid, page, date) {
    var p = getProject(pid);
    if (!p) return 0;
    return setPageMark(pid, tid, page, !isPageMarked(p, tid, page), date);
  }

  function setPageNote(pid, page, text) {
    var p = getProject(pid);
    if (!p) return;
    page = Math.round(U.num(page, 0));
    if (page < 1 || page > MAX_PAGES) return;
    var s = String(text || '').trim().slice(0, 200);
    if (s) p.pages.notes[page] = s;
    else delete p.pages.notes[page];
    save();
  }

  /**
   * その工程の実績を、ページ管理表の印だけから数え直す。
   * 表と実績がずれたとき（手で実績を直したあとなど）に、表を正とそろえるための道。
   */
  function syncProgressFromPages(pid, tid) {
    var p = getProject(pid), t = getTask(pid, tid);
    if (!p || !t) return 0;
    var m = (p.pages.marks[tid] || {});
    var next = {};
    Object.keys(m).forEach(function (page) {
      var d = U.isISO(m[page]) ? m[page] : U.today();
      next[d] = (next[d] || 0) + 1;
    });
    t.progress = next;
    save();
    return Object.keys(m).length;
  }

  function pageNote(p, page) {
    return (p && p.pages ? p.pages.notes[Math.round(U.num(page, 0))] : '') || '';
  }

  /* ---- 表紙 ---- */

  function cover(p) {
    if (!p) return null;
    if (!p.pages.cover) p.pages.cover = normalizeCover(null);
    return p.pages.cover;
  }

  /** 表紙を描く案件にする／やめる */
  function setCoverOn(pid, on) {
    var p = getProject(pid);
    if (!p) return null;
    cover(p).on = !!on;
    save();
    return p.pages.cover;
  }

  /** その工程を終えた／戻す。日付を入れておくと、いつ終えたかが残る */
  function setCoverDone(pid, key, on, date) {
    var p = getProject(pid);
    if (!p) return null;
    var c = cover(p);
    var keys = coverSteps(p).map(function (x) { return x.key; });
    if (keys.indexOf(key) < 0) return c;
    if (on) c.done[key] = U.isISO(date) ? date : U.today();
    else delete c.done[key];
    save();
    return c;
  }

  /** 工程そのものを決め直す。null を渡すと既定の5つに戻る */
  function setCoverSteps(pid, list) {
    var p = getProject(pid);
    if (!p) return null;
    var c = cover(p);
    c.steps = normalizeCoverSteps(list);
    // 消した工程の印は落とす
    var keys = coverSteps(p).map(function (x) { return x.key; });
    Object.keys(c.done).forEach(function (k) {
      if (keys.indexOf(k) < 0) delete c.done[k];
    });
    save();
    return c;
  }

  function setCoverMemo(pid, text) {
    var p = getProject(pid);
    if (!p) return null;
    cover(p).memo = String(text || '').slice(0, 300);
    save();
    return p.pages.cover;
  }

  /* ---------------- テンプレート ---------------- */

  function taskTemplates() { return (state.settings.taskTemplates || []).slice(); }

  function getTaskTemplate(id) {
    if (!id) return null;
    return taskTemplates().filter(function (x) { return x.id === id; })[0] || null;
  }

  /**
   * 自分のテンプレートを足す・書き換える。id があれば書き換え、なければ足す。
   * いっぱいのときは足さずに null を返す。
   */
  function putTaskTemplate(v) {
    var list = state.settings.taskTemplates || (state.settings.taskTemplates = []);
    var x = normalizeTaskTemplate(v);
    var i = list.map(function (o) { return o.id; }).indexOf(x.id);
    if (i >= 0) {
      x.at = list[i].at;               // 作った日はそのまま
      list[i] = x;
    } else {
      if (list.length >= TASK_TEMPLATE_MAX) return null;
      list.push(x);
    }
    save();
    return x;
  }

  function removeTaskTemplate(id) {
    state.settings.taskTemplates = (state.settings.taskTemplates || [])
      .filter(function (x) { return x.id !== id; });
    save();
  }

  /**
   * テンプレートの工程を取る。
   * @param {string} key 'manga'|'illust'|'design'、または自分で作ったテンプレートの id
   */
  function templateSteps(key) {
    var own = getTaskTemplate(key);
    if (own) return own.steps.slice();
    return (state.settings.templates[key] || TEMPLATES[key] || []).slice();
  }

  /** そのテンプレートの名前。選び直す画面で使う */
  function templateName(key) {
    var own = getTaskTemplate(key);
    if (own) return own.name;
    return { manga: '漫画', illust: 'イラスト', design: 'デザイン' }[key] || '';
  }

  // テンプレートからタスクを生成
  function templateTasks(key, qty) {
    return templateSteps(key).map(function (t) {
      return normalizeTask({
        name: t.name, weight: t.weight, unit: t.unit,
        qty: t.unit === 'none' ? null : U.num(qty, 0)
      });
    });
  }

  /* ---------------- 1日の予定のひな型 ----------------
     勤務を選んだ日にまとめて入れる。設定で作り・直し・消せる。 */

  function dayPresets() { return (state.settings.dayPresets || []).slice(); }

  function getDayPreset(id) {
    if (!id) return null;
    return dayPresets().filter(function (x) { return x.id === id; })[0] || null;
  }

  /** その勤務に当ててあるひな型。無ければ null（同じ勤務が2本あれば先のほう） */
  function dayPresetFor(duty) {
    if (!duty) return null;
    return dayPresets().filter(function (x) { return x.duty === duty; })[0] || null;
  }

  /**
   * ひな型を足す・書き換える。id があれば書き換え、なければ足す。
   * 同じ勤務を2本に当てると、どちらが出るか分からなくなるので、
   * あとから当てたほうを残して、前のぶんの結びつきは外す。
   * いっぱいのときは足さずに null を返す。
   */
  function putDayPreset(v) {
    var list = state.settings.dayPresets || (state.settings.dayPresets = []);
    var x = normalizeDayPreset(v);
    var i = list.map(function (o) { return o.id; }).indexOf(x.id);
    if (i >= 0) {
      x.at = list[i].at;               // 作った日はそのまま
      list[i] = x;
    } else {
      if (list.length >= DAY_PRESET_MAX) return null;
      list.push(x);
    }
    if (x.duty) {
      list.forEach(function (o) { if (o.id !== x.id && o.duty === x.duty) o.duty = ''; });
    }
    save();
    return x;
  }

  function removeDayPreset(id) {
    state.settings.dayPresets = (state.settings.dayPresets || [])
      .filter(function (x) { return x.id !== id; });
    save();
  }

  /* ---------------- 設定 ---------------- */

  /**
   * @param {object} patch
   * @param {object} [opts] {quiet:true} で「変更あり」にしない（端末ごとの値を書くとき）
   */
  function updateSettings(patch, opts) {
    Object.assign(state.settings, patch);
    save(opts);
  }

  /* ---------------- 入出力 ---------------- */

  function exportJSON() {
    state.settings.lastBackupAt = U.today();
    save();
    return JSON.stringify(state, null, 2);
  }

  // 最後にバックアップしてからの日数（一度もなければ null）
  function backupAgeDays() {
    var d = state.settings.lastBackupAt;
    return U.isISO(d) ? U.diffDays(d, U.today()) : null;
  }

  /* ---------------- 端末内のバックアップ世代（IndexedDB） ---------------- */

  var KIND_LABEL = {
    auto: '自動', manual: '手動', 'before-import': '読み込み前',
    'before-clear': '全削除前', 'before-restore': '復元前', legacy: '以前の状態'
  };

  /**
   * 今の状態を1世代として残す。
   * @param {string} kind auto / manual / before-import / before-clear / before-restore
   * @param {string} [note]
   */
  function makeBackup(kind, note) {
    var json = JSON.stringify(state);
    var rec = {
      id: U.uid(), at: new Date().toISOString(), kind: kind || 'manual',
      note: note || '', size: json.length,
      projects: state.projects.length, data: json
    };
    return DL.db.put('backups', rec).then(function (ok) {
      if (!ok) return null;
      return pruneBackups().then(function () { return rec; });
    });
  }

  /* 新しい順の世代一覧（本文は落として返す） */
  function listBackups() {
    return DL.db.all('backups').then(function (list) {
      return list.map(function (b) {
        return { id: b.id, at: b.at, kind: b.kind, note: b.note, size: b.size, projects: b.projects };
      }).sort(function (a, b) { return U.cmp(b.at, a.at); });
    });
  }

  /* 古い自動バックアップから消す。手動・操作前のものは残す */
  function pruneBackups(keep) {
    keep = U.num(keep || state.settings.autoBackupKeep, 30);
    if (keep <= 0) return Promise.resolve(0);
    return listBackups().then(function (list) {
      var autos = list.filter(function (b) { return b.kind === 'auto'; });
      var over = autos.slice(keep);
      return Promise.all(over.map(function (b) { return DL.db.del('backups', b.id); }))
        .then(function () { return over.length; });
    });
  }

  function removeBackup(id) { return DL.db.del('backups', id); }

  /* 世代から復元する。復元前の状態も1世代として残す */
  function restoreBackup(id) {
    return DL.db.get('backups', id).then(function (rec) {
      if (!rec || !rec.data) return false;
      return makeBackup('before-restore', '復元する前の状態').then(function () {
        var mine = state.settings;
        state = migrate(JSON.parse(rec.data));
        keepLocal(mine, state.settings);   // 古い控えの合鍵で上書きしない
        save();
        return true;
      });
    }).catch(function () { return false; });
  }

  /* 1日1回の自動バックアップ。既に今日ぶんがあれば何もしない */
  function autoBackupIfDue() {
    if (!state.settings.autoBackup) return Promise.resolve(null);
    if (!state.projects.length) return Promise.resolve(null);
    var today = U.today();
    if (state.settings.lastAutoBackupAt === today) return Promise.resolve(null);
    return makeBackup('auto', '毎日の自動バックアップ').then(function (rec) {
      if (!rec) return null;
      state.settings.lastAutoBackupAt = today;
      save();
      return rec;
    });
  }

  /* 直前の状態に戻す（いちばん新しい世代へ） */
  function restoreLatest() {
    return listBackups().then(function (list) {
      if (!list.length) return false;
      return restoreBackup(list[0].id);
    });
  }

  /**
   * ファイルの中身を、読み込まずに確かめる。どちらの端末が新しいかの判断に使う。
   * @param {string} text JSON
   */
  function inspectBackup(text) {
    var data = JSON.parse(text);
    if (!data || !Array.isArray(data.projects)) throw new Error('形式が違います');
    var s = data.settings || {};
    return {
      savedAt: data.savedAt || '',
      projects: data.projects.length,
      issuers: (s.issuers || []).length,
      clients: (s.clients || []).length,
      docs: data.projects.reduce(function (n, p) { return n + ((p.docs || []).length); }, 0),
      // この端末より新しいか（savedAt が無い古いファイルは判定しない）
      newer: data.savedAt && state.savedAt ? U.cmp(data.savedAt, state.savedAt) > 0 : null
    };
  }

  /* id をキーに、いま無いものだけ足す */
  function mergeById(current, incoming) {
    var have = {};
    current.forEach(function (x) { have[x.id] = true; });
    var added = 0;
    incoming.forEach(function (x) {
      if (have[x.id]) return;
      current.push(x); added++;
    });
    return added;
  }

  /**
   * バックアップの読み込み
   * @param {string} text JSON
   * @param {'replace'|'merge'} mode replace=全置き換え / merge=いま無いものだけ追加
   */
  function importJSON(text, mode) {
    var data = JSON.parse(text);
    if (!data || !Array.isArray(data.projects)) throw new Error('形式が違います');
    makeBackup('before-import', '読み込む前の状態');

    if (mode === 'merge') {
      var incoming = migrate(U.clone(data));
      var r = {
        mode: 'merge',
        added: 0, skipped: 0,
        issuers: mergeById(state.settings.issuers, incoming.settings.issuers || []),
        clients: mergeById(state.settings.clients, incoming.settings.clients || []),
        folders: mergeById(state.settings.folders, incoming.settings.folders || [])
      };
      // ファイルとフォルダの対応は、こちらに無いものだけ足す
      var mine = state.settings.fileFolders || (state.settings.fileFolders = {});
      Object.keys(incoming.settings.fileFolders || {}).forEach(function (fid) {
        if (!mine[fid]) mine[fid] = incoming.settings.fileFolders[fid];
      });
      // 支援金も、こちらに無い年月だけ足す（既にある月の金額は書き換えない）
      var haveYm = {};
      (state.settings.fanbox || []).forEach(function (x) { haveYm[x.ym] = true; });
      r.fanbox = 0;
      (incoming.settings.fanbox || []).forEach(function (x) {
        if (haveYm[x.ym]) return;
        state.settings.fanbox.push(x); r.fanbox++;
      });
      state.settings.fanbox = normalizeFanbox(state.settings.fanbox);
      // 経費も、こちらに無いものだけ足す
      r.expenses = mergeById(state.settings.expenses, incoming.settings.expenses || []);
      mergeById(state.settings.recurring, incoming.settings.recurring || []);
      // 年表も、こちらに無いものだけ足す。払った印は足し合わせる
      mergeById(state.settings.outgo || (state.settings.outgo = []), incoming.settings.outgo || []);
      var opaid = state.settings.outgoPaid || (state.settings.outgoPaid = {});
      Object.keys(incoming.settings.outgoPaid || {}).forEach(function (k) {
        if (!opaid[k]) opaid[k] = incoming.settings.outgoPaid[k];
      });
      state.settings.outgoPaid = normalizeOutgoPaid(opaid);
      /* からだの台帳も、こちらに無いものだけ足す。
         飲んだ印は、どちらかで付いていれば付いたものとして足し合わせる */
      mergeById(state.settings.meds || (state.settings.meds = []), incoming.settings.meds || []);
      mergeById(state.settings.visits || (state.settings.visits = []), incoming.settings.visits || []);
      mergeById(state.settings.checkups || (state.settings.checkups = []), incoming.settings.checkups || []);
      mergeById(state.settings.supplies || (state.settings.supplies = []), incoming.settings.supplies || []);
      mergeById(state.settings.chores || (state.settings.chores = []), incoming.settings.chores || []);
      mergeById(state.settings.fridge || (state.settings.fridge = []), incoming.settings.fridge || []);
      mergeById(state.settings.trash || (state.settings.trash = []), incoming.settings.trash || []);
      var tdone = state.settings.trashDone || (state.settings.trashDone = {});
      Object.keys(incoming.settings.trashDone || {}).forEach(function (k) { tdone[k] = true; });
      state.settings.trashDone = normalizeTrashDone(tdone);
      var mlog = state.settings.medLog || (state.settings.medLog = {});
      Object.keys(incoming.settings.medLog || {}).forEach(function (d) {
        var day = mlog[d] || (mlog[d] = {});
        Object.keys(incoming.settings.medLog[d] || {}).forEach(function (k) { day[k] = true; });
      });
      state.settings.medLog = normalizeMedLog(mlog);
      mergeById(state.settings.tags || (state.settings.tags = []), incoming.settings.tags || []);
      // 頒布物と在庫の出入りも、こちらに無いものだけ足す
      r.items = mergeById(state.settings.items || (state.settings.items = []), incoming.settings.items || []);
      r.stock = mergeById(state.settings.stock || (state.settings.stock = []), incoming.settings.stock || []);
      // 日常の予定も同じ。足し忘れると、ぶつかったときに片方の予定が黙って消える
      r.events = mergeById(state.settings.events, incoming.settings.events || []);
      // その日の働き方は、こちらで決めていない日だけ足す（既に入れた日は書き換えない）
      var duties = state.settings.duties || (state.settings.duties = {});
      Object.keys(incoming.settings.duties || {}).forEach(function (d) {
        if (!duties[d]) duties[d] = incoming.settings.duties[d];
      });
      state.settings.duties = normalizeDuties(duties);
      // 時間の振り分けも、こちらで入れていない日だけ足す
      var tbs = state.settings.timeblocks || (state.settings.timeblocks = {});
      Object.keys(incoming.settings.timeblocks || {}).forEach(function (d) {
        if (!tbs[d]) tbs[d] = incoming.settings.timeblocks[d];
      });
      state.settings.timeblocks = normalizeTimeblocks(tbs);
      // ROOM RESERVE の「取り込み済み」も、両方のぶんを足し合わせる
      var rr = incoming.settings.roomReserve;
      if (rr) {
        state.settings.roomReserve = normalizeRoomReserve(Object.assign({}, rr, roomReserve(), {
          seen: Object.assign({}, rr.seen || {}, roomReserve().seen)
        }));
      }
      // 1日の記録は、日ごとに新しいほうを採る
      var logs = state.settings.logs || (state.settings.logs = {});
      Object.keys(incoming.settings.logs || {}).forEach(function (d) {
        var mineL = logs[d], theirs = incoming.settings.logs[d];
        if (!mineL || U.cmp(theirs.updatedAt || '', mineL.updatedAt || '') > 0) logs[d] = theirs;
      });
      state.settings.logs = normalizeLogs(logs);
      // ホームから外した印も、こちらに無いものだけ足す
      var edone = state.settings.eventDone || (state.settings.eventDone = {});
      Object.keys(incoming.settings.eventDone || {}).forEach(function (k) { edone[k] = true; });
      state.settings.eventDone = normalizeEventDone(edone);
      // 勤務実績を入れた印も、こちらに無いぶんだけ足す
      var dld = state.settings.dutyLogDone || (state.settings.dutyLogDone = {});
      Object.keys(incoming.settings.dutyLogDone || {}).forEach(function (k) { dld[k] = true; });
      state.settings.dutyLogDone = normalizeDutyLogDone(dld);
      /* カードの決済通知。片づけた印は足し合わせ、預かりはそこから外す。
         こうしないと、向こうがまだ持っている「経費に入れたはずのぶん」が戻る */
      state.settings.cardDone = unionCardDone(state.settings.cardDone, incoming.settings.cardDone);
      state.settings.cardInbox = unionCardInbox(state.settings.cardInbox, incoming.settings.cardInbox);
      // 名前の言い換えも、こちらに無いものだけ足す
      mergeById(state.settings.cardMap || (state.settings.cardMap = []), incoming.settings.cardMap || []);
      // 即売会のチケットも、こちらに無いものだけ足す
      mergeById(state.settings.tickets || (state.settings.tickets = []), incoming.settings.tickets || []);
      var have = {};
      state.projects.forEach(function (p) { have[p.id] = true; });
      incoming.projects.forEach(function (p) {
        if (have[p.id]) { r.skipped++; return; }
        state.projects.push(p); r.added++;
      });
      // 書類番号の連番は、両方の大きいほうを採用して重複を防ぐ
      ['estimate', 'invoice', 'receipt'].forEach(function (t) {
        var from = (incoming.settings.docSeq || {})[t] || {};
        var to = state.settings.docSeq[t] || (state.settings.docSeq[t] = {});
        Object.keys(from).forEach(function (y) {
          to[y] = Math.max(U.num(to[y], 0), U.num(from[y], 0));
        });
      });
      save();
      return r;
    }

    var before = state.projects.length;
    var mine = state.settings;
    state = migrate(data);
    keepLocal(mine, state.settings);      // 同期の合鍵などはこの端末のものを残す
    save();
    return { mode: 'replace', total: state.projects.length, replaced: before };
  }

  /**
   * すべて削除する。
   * 接続先と合鍵は残すが同期は止める（空の状態をサーバーへ押し出さないため）。
   */
  function clearAll(skipBackup) {
    if (!skipBackup) makeBackup('before-clear', '全削除する前の状態');
    var sync = state && state.settings ? state.settings.sync : null;
    state = defaultState();
    if (sync) {
      state.settings.sync = Object.assign({}, sync, {
        enabled: false, rev: 0, baseSavedAt: '', lastAt: '', lastError: ''
      });
    }
    save();
  }

  /* ---------------- 同期 ---------------- */

  /* サーバーへ送る中身。端末ごとの設定は外す */
  function syncPayload() {
    var s = U.clone(state);
    LOCAL_SETTING_KEYS.forEach(function (k) { delete s.settings[k]; });
    return s;
  }

  /**
   * いま手元にあるのが「絵を外した控え」かどうか。
   * localStorage の控えには画像を入れていないので、IndexedDB が読めないまま
   * 立ち上がると、絵の無い姿で動くことになる。
   * この姿のまま送ると、もう片方の端末の絵まで消してしまうので、
   * 同期はこれを見て送信を止める。
   */
  function imagesLost() { return !!state.compact; }

  /* サーバーの内容で置き換える（端末ごとの設定は残す） */
  function applyRemote(remote) {
    var mine = state.settings;
    state = migrate(U.clone(remote));
    keepLocal(mine, state.settings);
    /* カードの決済通知だけは、そのまま置き換えない。
       サーバーの控えが片づける前のものだと、経費に入れたはずのものが
       印ごと戻ってきてしまう。印は足し合わせ、預かりはそこから外す */
    state.settings.cardDone = unionCardDone(mine.cardDone, state.settings.cardDone);
    state.settings.cardInbox = unionCardInbox(mine.cardInbox, state.settings.cardInbox);
    save();
    return state;
  }

  /* サーバーの内容を、いま無いものだけ足す形で取り込む */
  function mergeRemote(remote) {
    return importJSON(JSON.stringify(remote), 'merge');
  }

  function syncSettings() { return state.settings.sync; }

  function updateSync(patch) {
    Object.assign(state.settings.sync, patch);
    save({ quiet: true });      // 同期の記録で「変更あり」にしない
    return state.settings.sync;
  }

  /**
   * まだ何も入っていない端末か（失うものが無いので、サーバーの内容をそのまま受け取れる）。
   * 数え忘れると、そこだけ送られず・黙って消えることになるので、
   * 同期の対象になるものはすべて見る。
   */
  function isEmpty() {
    var s = state.settings;
    // R2 の記録から組み直したフォルダと割り当ては数に入れない。
    // いつでも組み直せるので、これだけを理由に「中身がある」と見なすと、
    // まだ空の端末が受け取る前に押し付ける側になってしまう
    var mine = (s.folders || []).filter(function (f) { return !f.fromHint; });
    var placed = Object.keys(s.fileFolders || {}).filter(function (fid) {
      var id = s.fileFolders[fid];
      return id && !((getFolder(id) || {}).fromHint);
    });
    return !state.projects.length
      && !issuers().length
      && !clients().length
      && !mine.length
      && !placed.length
      && !(s.fanbox || []).length
      && !(s.expenses || []).length
      && !(s.recurring || []).length
      && !(s.tags || []).length
      && !(s.items || []).length
      && !(s.stock || []).length
      && !(s.events || []).length
      && !Object.keys(s.duties || {}).length
      && !Object.keys(s.timeblocks || {}).length
      && !Object.keys(s.logs || {}).length;
  }

  /* 最後に同期してから、この端末で変更があったか */
  function changedSinceSync() {
    if (isEmpty()) return false;
    var sy = state.settings.sync;
    if (!sy.baseSavedAt) return true;      // 一度も同期していない＆中身がある
    return String(state.savedAt || '') !== sy.baseSavedAt;
  }

  /* ---------------- サンプルデータ ---------------- */

  function seedSample() {
    var t = U.today();
    var eventDay = U.addDays(t, 62);
    var printDue = U.addDays(eventDay, -28);

    var ev = createProject({
      kind: 'event', category: 'manga',
      title: '春の新刊（コピー本）',
      eventName: 'サンプル即売会', eventDate: eventDay,
      venue: '東京ビッグサイト', space: 'あ-12b',
      deadline: printDue, startDate: t,
      printings: [
        { id: U.uid(), label: '早割', printer: 'サンプル印刷', due: printDue, copies: 100, note: '30%OFF', primary: true },
        { id: U.uid(), label: '通常', printer: 'サンプル印刷', due: U.addDays(eventDay, -14), copies: 100, note: '', primary: false }
      ],
      qty: 30, memo: '本文30P＋表紙'
    });
    ev.tasks = templateTasks('manga', 30);
    DL.schedule.autoSchedule(ev, { start: t, end: printDue });

    var work = createProject({
      kind: 'work', category: 'illust',
      title: 'カバーイラスト（書籍）',
      client: 'サンプル出版',
      deadline: U.addDays(t, 21), startDate: t,
      qty: 1, fee: 60000, memo: 'ラフ提出は1週間前'
    });
    work.tasks = templateTasks('illust', 1);
    DL.schedule.autoSchedule(work, { start: t, end: U.addDays(t, 21) });

    var support = createProject({
      kind: 'support', category: 'manga',
      title: '支援サイト・今月のおまけ漫画',
      site: 'pixivFANBOX', plan: '500円プラン向け',
      deadline: U.addDays(t, 12), startDate: t,
      qty: 8, memo: '月末までに投稿'
    });
    support.tasks = templateTasks('manga', 8);
    DL.schedule.autoSchedule(support, { start: t, end: U.addDays(t, 12) });

    save();
  }

  /* ブラウザに「このデータは消さないで」と申請する（対応していない環境では何もしない） */
  function requestPersistence() {
    if (!navigator.storage || !navigator.storage.persist) return Promise.resolve(null);
    return navigator.storage.persisted().then(function (already) {
      return already ? true : navigator.storage.persist();
    }).catch(function () { return null; });
  }

  DL.store = {
    KEY: KEY, TEMPLATES: TEMPLATES, UNIT_LABEL: UNIT_LABEL, PRINT_PRESETS: PRINT_PRESETS,
    SUPPORT_SITES: SUPPORT_SITES, BACKUP_KIND_LABEL: KIND_LABEL,
    PALETTE: PALETTE, EVENT_COLORS: EVENT_COLORS, DUTIES: DUTIES,
    EVENT_IMG_MAX: EVENT_IMG_MAX,
    load: load, init: init, save: save, flush: flush, subscribe: subscribe,
    get state() { return state; },
    get settings() { return state.settings; },
    projects: projects, activeProjects: activeProjects, getProject: getProject,
    createProject: createProject, updateProject: updateProject, removeProject: removeProject,
    setProjectPlotMemo: setProjectPlotMemo,
    addTask: addTask, getTask: getTask, updateTask: updateTask, removeTask: removeTask,
    moveTask: moveTask, setProgress: setProgress, bumpProgress: bumpProgress,
    MAX_PAGES: MAX_PAGES, pageTotal: pageTotal, setPageTotal: setPageTotal,
    COVER_STEPS: COVER_STEPS, coverSteps: coverSteps, cover: cover,
    setCoverOn: setCoverOn, setCoverDone: setCoverDone, setCoverSteps: setCoverSteps,
    setCoverMemo: setCoverMemo,
    markedPages: markedPages, markedCountBefore: markedCountBefore,
    isPageMarked: isPageMarked, markPages: markPages,
    setPageMark: setPageMark, togglePageMark: togglePageMark,
    setPageNote: setPageNote, pageNote: pageNote,
    FIT_GOALS: FIT_GOALS, FIT_LEVELS: FIT_LEVELS,
    fit: fit, updateFitProfile: updateFitProfile,
    fitWeights: fitWeights, weightOf: weightOf, latestWeight: latestWeight,
    putWeight: putWeight, removeWeight: removeWeight,
    fitPlan: fitPlan, fitPlans: fitPlans, putFitPlan: putFitPlan, removeFitPlan: removeFitPlan,
    fitLog: fitLog, fitLogs: fitLogs, putFitLog: putFitLog, removeFitLog: removeFitLog,
    fitLoad: fitLoad, fitLoads: fitLoads, setFitLoad: setFitLoad,
    syncProgressFromPages: syncProgressFromPages,
    issuers: issuers, getIssuer: getIssuer, addIssuer: addIssuer,
    updateIssuer: updateIssuer, removeIssuer: removeIssuer, issuerColor: issuerColor,
    scopeId: scopeId, scopeIssuer: scopeIssuer, setScope: setScope,
    inScope: inScope, scopedProjects: scopedProjects, unassignedCount: unassignedCount,
    logos: logos, addLogo: addLogo, removeLogo: removeLogo,
    tickets: tickets, getTicket: getTicket, ticketProjects: ticketProjects,
    ticketDate: ticketDate, TICKET_KINDS: TICKET_KINDS,
    createTicket: createTicket, updateTicket: updateTicket, removeTicket: removeTicket,
    putTicketPrep: putTicketPrep, toggleTicketPrep: toggleTicketPrep,
    removeTicketPrep: removeTicketPrep,
    prepSets: prepSets, getPrepSet: getPrepSet, putPrepSet: putPrepSet,
    removePrepSet: removePrepSet, applyPrepSet: applyPrepSet, prepSetLeft: prepSetLeft,
    PREP_SET_MAX: PREP_SET_MAX, PREP_SET_ITEM_MAX: PREP_SET_ITEM_MAX,
    putTicketStock: putTicketStock, removeTicketStock: removeTicketStock,
    clients: clients, getClient: getClient, addClient: addClient,
    updateClient: updateClient, removeClient: removeClient,
    putClientVisit: putClientVisit, removeClientVisit: removeClientVisit,
    CLIENT_STATUS: CLIENT_STATUS, VISIT_RESULT: VISIT_RESULT,
    crmPass: crmPass, setCrmPass: setCrmPass, crmFace: crmFace, setCrmFace: setCrmFace,
    lockBox: lockBox, setLockBox: setLockBox, lockFace: lockFace, setLockFace: setLockFace,
    lockOpts: lockOpts, setLockOpts: setLockOpts, lockGuard: lockGuard, setLockGuard: setLockGuard,
    clientProjects: clientProjects, clientDocs: clientDocs,
    folders: folders, getFolder: getFolder, addFolder: addFolder,
    folderChildren: folderChildren, folderPath: folderPath, setFolderColor: setFolderColor,
    reorderFolders: reorderFolders,
    ensureFolderPath: ensureFolderPath, folderTreeIds: folderTreeIds,
    renameFolder: renameFolder, removeFolder: removeFolder,
    fanbox: fanbox, fanboxOf: fanboxOf, putFanbox: putFanbox,
    expenses: expenses, getExpense: getExpense, addExpense: addExpense,
    updateExpense: updateExpense, removeExpense: removeExpense,
    expensesWithFile: expensesWithFile, retargetExpenseFiles: retargetExpenseFiles,
    expenseItems: expenseItems,
    forgetFiles: forgetFiles,
    myCategories: myCategories, addCategory: addCategory,
    removeCategory: removeCategory, categoryUseCount: categoryUseCount,
    tags: tags, getTag: getTag, addTag: addTag, updateTag: updateTag,
    removeTag: removeTag, reorderTags: reorderTags, tagUseCount: tagUseCount,
    recurring: recurring, getRecurring: getRecurring, addRecurring: addRecurring,
    updateRecurring: updateRecurring, removeRecurring: removeRecurring, postRecurring: postRecurring, skipRecurring: skipRecurring, unskipRecurring: unskipRecurring,
    weatherPlaces: weatherPlaces, addWeatherPlace: addWeatherPlace,
    removeWeatherPlace: removeWeatherPlace, WEATHER_SEED: WEATHER_SEED,
    outgo: outgo, getOutgo: getOutgo, addOutgo: addOutgo, updateOutgo: updateOutgo,
    removeOutgo: removeOutgo, outgoPaid: outgoPaid, setOutgoPaid: setOutgoPaid,
    OUTGO_KINDS: OUTGO_KINDS,
    meds: meds, getMed: getMed, addMed: addMed, updateMed: updateMed, removeMed: removeMed,
    medLog: medLog, setMedTaken: setMedTaken, MED_SLOTS: MED_SLOTS,
    visits: visits, getVisit: getVisit, addVisit: addVisit, updateVisit: updateVisit,
    removeVisit: removeVisit,
    checkups: checkups, getCheckup: getCheckup, addCheckup: addCheckup,
    updateCheckup: updateCheckup, removeCheckup: removeCheckup,
    supplies: supplies, getSupply: getSupply, addSupply: addSupply,
    updateSupply: updateSupply, removeSupply: removeSupply, SUPPLY_KINDS: SUPPLY_KINDS,
    chores: chores, getChore: getChore, addChore: addChore,
    updateChore: updateChore, removeChore: removeChore,
    fridge: fridge, getFridge: getFridge, addFridge: addFridge,
    updateFridge: updateFridge, removeFridge: removeFridge, FOOD_WHERE: FOOD_WHERE,
    trash: trash, getTrash: getTrash, addTrash: addTrash, updateTrash: updateTrash,
    removeTrash: removeTrash, trashDone: trashDone, setTrashDone: setTrashDone,
    items: items, getItem: getItem, addItem: addItem, updateItem: updateItem, removeItem: removeItem,
    stockMoves: stockMoves, getMove: getMove, addMove: addMove, updateMove: updateMove, removeMove: removeMove,
    MOVE_KINDS: MOVE_KINDS,
    events: events, getEvent: getEvent, addEvent: addEvent,
    reminderLabel: reminderLabel, normalizeReminders: normalizeReminders,
    updateEvent: updateEvent, removeEvent: removeEvent,
    duty: duty, setDuty: setDuty, dutyLabel: dutyLabel,
    dutyLogDone: dutyLogDone, setDutyLogDone: setDutyLogDone,
    TIME_LABELS: TIME_LABELS, DAY_MIN: DAY_MIN, BLOCK_MAX: BLOCK_MAX,
    timeLabels: timeLabels, timeColor: timeColor,
    timeblocks: timeblocks, setTimeblocks: setTimeblocks,
    ticketExpenses: ticketExpenses, ticketExpenseTotal: ticketExpenseTotal,
    roomReserve: roomReserve, updateRoomReserve: updateRoomReserve,
    roomWatch: roomWatch, setRoomWatch: setRoomWatch,
    putTimeblock: putTimeblock, removeTimeblock: removeTimeblock,
    getLog: getLog, setLog: setLog, logDates: logDates, MOODS: MOODS,
    getMenu: getMenu, setMenu: setMenu, removeMenu: removeMenu,
    menusIn: menusIn, pastMenus: pastMenus, pastDishes: pastDishes,
    menuPlan: menuPlan, setMenuPlan: setMenuPlan,
    cardInbox: cardInbox, addCardItem: addCardItem, updateCardItem: updateCardItem,
    unmarkCardDone: unmarkCardDone, cardFinger: cardFinger,
    removeCardItem: removeCardItem, clearCardInbox: clearCardInbox,
    isCardDone: isCardDone,
    cardMaps: cardMaps, putCardMap: putCardMap, removeCardMap: removeCardMap,
    shopItems: shopItems, addShopItem: addShopItem, updateShopItem: updateShopItem,
    removeShopItem: removeShopItem, clearGotShopItems: clearGotShopItems,
    setShopGot: setShopGot, removeShopLine: removeShopLine,
    clearShopGot: clearShopGot, removeGotShop: removeGotShop,
    dishNotes: dishNotes, dishNote: dishNote, setDishNote: setDishNote,
    dislikedDishes: dislikedDishes, dishHints: dishHints,
    prices: prices, priceOf: priceOf, setPrice: setPrice,
    priceList: priceList, priceKey: priceKey,
    recentMenuNames: recentMenuNames, normalizeMenu: normalizeMenu,
    syncMenuShopping: syncMenuShopping,
    normalizeDish: normalizeDish, DISH_ROLES: DISH_ROLES,
    DISH_BASE: DISH_BASE, DISH_HOW: DISH_HOW, DISH_TASTE: DISH_TASTE,
    recentAxes: recentAxes,
    pantry: pantry, getPantry: getPantry, addPantry: addPantry,
    updatePantry: updatePantry, removePantry: removePantry,
    leftovers: leftovers, getLeftover: getLeftover, addLeftover: addLeftover,
    updateLeftover: updateLeftover, removeLeftover: removeLeftover,
    foodQty: foodQty, foodExpired: foodExpired, expiredFood: expiredFood,
    getPlot: getPlot, setPlot: setPlot,
    savings: savings, setSavings: setSavings, setSavingsGoal: setSavingsGoal,
    mergeSavingsHistory: mergeSavingsHistory,
    ideas: ideas, getIdea: getIdea, addIdea: addIdea, updateIdea: updateIdea,
    markIdeaSent: markIdeaSent, ideaTitleOf: ideaTitleOf,
    removeIdea: removeIdea, allIdeas: allIdeas,
    setHoliday: setHoliday, isStayHoliday: isStayHoliday,
    isEventDone: isEventDone, setEventDone: setEventDone,
    calMode: calMode, setCalMode: setCalMode,
    removeFanbox: removeFanbox, clearFanbox: clearFanbox,
    fileFolder: fileFolder, setFileFolder: setFileFolder, pruneFileFolders: pruneFileFolders,
    pruneReceiptLinks: pruneReceiptLinks,
    knowsFileFolder: knowsFileFolder, applyFolderHints: applyFolderHints,
    docs: docs, getDoc: getDoc, addDoc: addDoc, updateDoc: updateDoc, removeDoc: removeDoc,
    issueNumber: issueNumber, peekNumber: peekNumber, allDocs: allDocs,
    DAY_PRESET_SEED: DAY_PRESET_SEED, DAY_PRESET_MAX: DAY_PRESET_MAX,
    dayPresets: dayPresets, getDayPreset: getDayPreset, dayPresetFor: dayPresetFor,
    putDayPreset: putDayPreset, removeDayPreset: removeDayPreset,
    templateTasks: templateTasks, templateSteps: templateSteps, templateName: templateName,
    taskTemplates: taskTemplates, getTaskTemplate: getTaskTemplate,
    putTaskTemplate: putTaskTemplate, removeTaskTemplate: removeTaskTemplate,
    TASK_TEMPLATE_MAX: TASK_TEMPLATE_MAX,
    updateSettings: updateSettings,
    exportJSON: exportJSON, importJSON: importJSON, inspectBackup: inspectBackup,
    clearAll: clearAll, seedSample: seedSample,
    backupAgeDays: backupAgeDays,
    makeBackup: makeBackup, listBackups: listBackups, restoreBackup: restoreBackup,
    removeBackup: removeBackup, pruneBackups: pruneBackups, restoreLatest: restoreLatest,
    autoBackupIfDue: autoBackupIfDue,
    syncPayload: syncPayload, applyRemote: applyRemote, mergeRemote: mergeRemote,
    syncSettings: syncSettings, updateSync: updateSync,
    changedSinceSync: changedSinceSync, isEmpty: isEmpty, imagesLost: imagesLost,
    requestPersistence: requestPersistence,
    pickColor: pickColor
  };
})(window.DL);
