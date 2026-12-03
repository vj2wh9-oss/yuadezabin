/**
 * 案件ポータルの同期API（Cloudflare Workers + KV + R2）
 *
 * 合鍵（トークン）ひとつが持ち主を表す。
 * 合鍵そのものは保存せず、SHA-256 にしたものを保管キーに使う。
 *
 * アプリのデータ（KV）
 *   GET  /v1/meta   → { exists, rev, savedAt, updatedAt, size, by }
 *   GET  /v1/state  → { rev, savedAt, updatedAt, by, data }
 *   PUT  /v1/state  → { rev, savedAt, data, by, force }
 *                     rev が食い違えば 409 と現在の内容を返す（勝手に上書きしない）
 *
 * 共有ファイル（R2）
 *   GET    /v1/files          → { files:[{id,name,folder,size,type,uploadedAt,projectId,by}], total }
 *   PUT    /v1/files/<id>     → 本文がそのままファイル。名前などは x-file-* ヘッダで渡す
 *   GET    /v1/files/<id>     → ファイルそのもの
 *   DELETE /v1/files/<id>     → 削除
 *
 * 絵だけの置き場（チケットのロゴなど。本体とは別の道で運ぶ）
 *   PUT    /v1/img/<鍵>  → 本文 {url:'data:image/...'} を預かる（鍵は中身から作った16進）
 *   GET    /v1/img/<鍵>  → { url }
 *   DELETE /v1/img/<鍵>  → 消す
 *   同じ絵は同じ鍵になるので、上書きが起きず端末どうしでぶつからない。
 *   置き先は R2（FILES）。無ければ KV に置く。
 *
 * 通知（Web Push）
 *   PUT    /v1/push/sub    → この端末の宛先を登録（本文は購読情報）
 *   DELETE /v1/push/sub    → 登録を外す（本文 {deviceId}）
 *   PUT    /v1/push/queue  → 送る予定の一覧を丸ごと差し替え
 *   GET    /v1/push/state  → { subs, queued, sent, vapid } 様子を見るため
 *   毎分の Cron で、時刻が来たものを送る（送った印を残すので二度送らない）
 *
 * 外から届くもの（FANBOX の取り込み）
 *   POST   /v1/inbox/fanbox → 本文 {rows|text, from} を1件だけ預かる（新しいものが上書き）
 *                              rows は [{ym:'2026-08', amount, fee, net}]
 *   GET    /v1/inbox/fanbox → { exists, at, from, source, rows, text }
 *   DELETE /v1/inbox/fanbox → 消す
 *   FANBOX のページで動かすブックマークレットが送り、アプリが受け取って読む。
 *   合鍵で守るので、CORS は fanbox.cc からの送信も通す。
 *
 * 外から届くもの（発注フォーム）
 *   POST   /v1/inbox/order       → 発注を1件足す（order/ の Worker が合鍵で送る）
 *   GET    /v1/inbox/orders      → { orders:[…], count, unread }
 *   PATCH  /v1/inbox/orders/<id> → { status, memo, projectId } 照合の結果を控える
 *   DELETE /v1/inbox/orders/<id> → 消す
 *   発注ページ自身は合鍵を持たない。ページの受け口（order/worker.js）だけが持ち、
 *   受け取った発注をここへ預ける。アプリは「発注」の画面でこれを読む。
 *   1件入るたびに、登録してある端末へ通知を送る（届いたことに気付けるように）。
 *
 * Discord への夜のバックアップ
 *   GET    /v1/backup/status → { webhook, encrypted, last, hour }（webhook の URL は返さない）
 *   POST   /v1/backup/run    → いますぐ1回送る（試すため）
 *   毎日 0時（日本時間）に、KV のデータを gzip して Discord のチャンネルへ送る。
 *   secret DISCORD_WEBHOOK を入れたときだけ動く。
 *   secret BACKUP_KEY を入れると、送る前に暗号にする（合言葉から鍵を作る）。
 *
 * レシートの読み取り（OpenAI）
 *   GET    /v1/ocr/status  → { key, r2, model, strongModel, reasoning, maxTokens }（鍵は返さない）
 *   POST   /v1/ocr/receipt → 本文 {fileId} → { data:{store,date,total,items,…}, model, retried, usage }
 *   POST   /v1/menu        → 本文 {budget,slots,servings,genre,use,avoid,prices} → { data:{meals,shopping,total,note} }
 *                             use は使いたい食材の並び。入れると必ずそれを使った献立になる
 *   POST   /v1/menu/dish   → 本文 {budget,slot,role,keep,shopping,…} → { data:{dish,shopping,total,note} }
 *                             献立まるごとではなく、主菜・副菜など一品だけ出し直す
 *   POST   /v1/ocr/card    → 本文 {fileId} → { data:{company,contact,email,tel,address,…}, model, retried, usage }
 *                             R2 に置いた写真を読み、JSON だけ受け取る。
 *                             鍵は Worker の secret にだけ置き、アプリには渡さない
 *
 * 設定（wrangler.jsonc）
 *   KV 名前空間 SYNC を bind する
 *   R2 バケット FILES を bind する（ファイル共有を使うときだけ）
 *   ALLOW_ORIGIN にアプリの URL（省略時はどこからでも許可。合鍵で守る前提）
 *   通知を使うときだけ：
 *     triggers.crons に "* * * * *"
 *     secret VAPID_PUBLIC / VAPID_PRIVATE（アプリの設定画面で作れる）
 *     var VAPID_SUBJECT（"mailto:自分のメールアドレス"）
 *   レシートの読み取りを使うときだけ：
 *     secret OPENAI_API_KEY
 *     var OPENAI_MODEL / OPENAI_MODEL_STRONG / OPENAI_REASONING / OPENAI_MAX_TOKENS
 */

const MAX_BYTES = 20 * 1024 * 1024;   // KV の上限は25MBなので余裕をみる
const MIN_TOKEN = 24;                 // 合鍵の最低長
// Workers の受信上限（無料・Proは100MB）。これを超えるとそもそも届かない
const MAX_FILE_BYTES = 100 * 1024 * 1024;
// 絵1枚（dataURL の文字数）。ロゴくらいの大きさなら十分に収まる
const MAX_IMG_BYTES = 2 * 1024 * 1024;
// 外から預かる文字（FANBOX のページの文字）。表1枚ぶんに十分な大きさ
const MAX_INBOX_BYTES = 256 * 1024;
const INBOX_KEEP_DAYS = 14;
const MAX_INBOX_ROWS = 400;          // 月ごとの金額。30年ぶんあれば足りる
const BACKUP_HOUR_UTC = 15;          // 15:00 UTC ＝ 日本時間の 0時
const DISCORD_MAX = 20 * 1024 * 1024;   // Discord の添付の上限（既定 20MiB）

export default {
  async fetch(request, env, ctx) {
    const cors = corsHeaders(env, request);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    const url = new URL(request.url);

    // 生存確認。ブラウザでURLを開いたときに「動いているか」が分かるようにする。
    // 合鍵は要らないが、データは一切返さない（バインドの有無だけ）。
    if (url.pathname === '/' || url.pathname === '/health') {
      return json({
        ok: true,
        service: '案件ポータルの同期API',
        bindings: {
          kv: !!env.SYNC, r2: !!env.FILES, openai: !!env.OPENAI_API_KEY,
          // 夜のバックアップの支度ができているか（値そのものは出さない）
          discord: !!env.DISCORD_WEBHOOK, backupKey: !!env.BACKUP_KEY,
          // ひらめきメモ・書類の送り先（URL そのものは出さない）
          memoWebhook: !!env.DISCORD_MEMO_WEBHOOK,
          estimateWebhook: !!env.DISCORD_ESTIMATE_WEBHOOK,
          invoiceWebhook: !!env.DISCORD_INVOICE_WEBHOOK,
          receiptWebhook: !!env.DISCORD_RECEIPT_WEBHOOK,
          // 貯金口座（鍵が入っているかだけ。中身は出さない）
          bank: bankReady(env),
          plotWebhook: !!env.DISCORD_PLOT_WEBHOOK,
          fitbit: fitbitReady(env),
          menuWebhook: !!env.DISCORD_MENU_WEBHOOK,
          // メールの出し口（宛先そのものは出さない）
          mail: mailReady(env)
        },
        endpoints: ['/v1/meta', '/v1/state', '/v1/files', '/v1/img', '/v1/push', '/v1/inbox/fanbox', '/v1/inbox/orders', '/v1/inbox/weights', '/v1/inbox/weight/key', '/v1/inbox/card', '/v1/inbox/cards', '/v1/inbox/card/key', '/v1/ocr', '/v1/roomreserve', '/v1/roomwatch', '/v1/backup', '/v1/memo/send', '/v1/doc/send', '/v1/menu', '/v1/menu/dish', '/v1/menu/items', '/v1/menu/send', '/v1/keep',
          '/v1/event/key', '/v1/event/list', '/v1/event/one', '/v1/event/img', '/v1/event/close', '/v1/inbox/events', '/v1/reschedule', '/v1/bank/balance', '/v1/plot', '/v1/plot/send', '/v1/spend', '/v1/fit/plan', '/v1/fitbit'],
        // どの食事に対応しているか。deploy を忘れると古いままなのが分かる
        menuSlots: MENU_SLOTS,
        note: '各 /v1/... は Authorization: Bearer <合鍵> が必要です'
      }, 200, cors);
    }

    /* Fitbit からの戻り。ブラウザのリダイレクトなので合鍵は付いていない。
       誰か分からないと困るので、start のときに配った state で結びつける */
    if (url.pathname === '/v1/fitbit/callback') {
      return fitbitCallback(request, env, url);
    }

    /* 体重だけの合鍵。
       iPhone のショートカットで「ヘッダを足す」のが難しいので、
       体重を足すことしかできない合鍵を、URL に付けられるようにしておく。
       これが漏れても、できるのは体重を書き込むことだけ。
       本物の合鍵（読み書き全部）は、けっして URL に付けない。 */
    if (url.pathname === '/v1/inbox/weight' && url.searchParams.get('k')) {
      const k = String(url.searchParams.get('k'));
      if (env.SYNC && /^[0-9a-f]{32}$/.test(k)) {
        const owner = await env.SYNC.get('wkey:' + k, 'text');
        if (owner) return weights(request, env, cors, url, owner);
      }
      return json({ error: 'bad_key', hint: '体重用の合鍵が違います' }, 401, cors);
    }

    /* カードの決済通知だけの合鍵。体重と同じ考えかた。
       ショートカットは「URLの内容を取得」ひとつで済む。
       これが漏れても、できるのは預かり箱に文字を足すことだけ */
    if ((url.pathname === '/v1/inbox/card' || url.pathname === '/v1/inbox/card/try')
      && url.searchParams.get('k')) {
      const k = String(url.searchParams.get('k'));
      if (env.SYNC && /^[0-9a-f]{32}$/.test(k)) {
        const owner = await env.SYNC.get('ckey:' + k, 'text');
        if (owner) return cards(request, env, cors, url, owner);
      }
      return json({ error: 'bad_key', hint: 'カード用の合鍵が違います' }, 401, cors);
    }

    /* イベント当日用サイト（だてメテオ）の合鍵。体重・カードと同じ考えかた。
       会場では別の端末・別のサイトから触るので、本物の合鍵は渡さない。
       この合鍵でできるのは
         ・即売会の券と、そこへ持っていく頒布物を読むこと
         ・数えた在庫を預かり箱へ置くこと
       だけ。ほかの持ちものには手が届かない */
    if (url.pathname.indexOf('/v1/event/') === 0 && url.pathname !== '/v1/event/key'
      && url.searchParams.get('k')) {
      const k = String(url.searchParams.get('k'));
      if (env.SYNC && /^[0-9a-f]{32}$/.test(k)) {
        const owner = await env.SYNC.get('ekey:' + k, 'text');
        if (owner) return eventSite(request, env, cors, url, owner);
      }
      return json({ error: 'bad_key', hint: 'イベント用サイトの合鍵が違います' }, 401, cors);
    }

    const token = bearer(request);
    if (!token || token.length < MIN_TOKEN) {
      return json({ error: 'unauthorized' }, 401, cors);
    }
    const id = await sha256(token);

    // 共有ファイル（R2）
    if (url.pathname === '/v1/files' || url.pathname.startsWith('/v1/files/')) {
      return files(request, env, cors, url, id);
    }

    // 絵だけの置き場（本体とは別の道で運ぶ）
    if (url.pathname.startsWith('/v1/img/')) {
      return images(request, env, cors, url, id);
    }

    if (!env.SYNC) return json({ error: 'kv_not_bound' }, 500, cors);

    const dataKey = 'state:' + id;
    const metaKey = 'meta:' + id;

    try {
      if (url.pathname === '/v1/meta' && request.method === 'GET') {
        const meta = await env.SYNC.get(metaKey, 'json');
        return json(meta ? { exists: true, ...meta } : { exists: false, rev: 0 }, 200, cors);
      }

      if (url.pathname === '/v1/state' && request.method === 'GET') {
        const raw = await env.SYNC.get(dataKey, 'text');
        if (!raw) return json({ exists: false, rev: 0 }, 404, cors);
        const meta = (await env.SYNC.get(metaKey, 'json')) || {};
        return new Response(
          '{"exists":true,"rev":' + (meta.rev || 0) +
          ',"savedAt":' + JSON.stringify(meta.savedAt || '') +
          ',"updatedAt":' + JSON.stringify(meta.updatedAt || '') +
          ',"by":' + JSON.stringify(meta.by || '') +
          ',"data":' + raw + '}',
          { status: 200, headers: { ...cors, 'content-type': 'application/json; charset=utf-8' } }
        );
      }

      if (url.pathname === '/v1/state' && request.method === 'PUT') {
        let body;
        try { body = await request.json(); } catch (e) { return json({ error: 'bad_json' }, 400, cors); }
        if (!body || typeof body.data !== 'object' || body.data === null) {
          return json({ error: 'bad_body' }, 400, cors);
        }

        const payload = JSON.stringify(body.data);
        if (payload.length > MAX_BYTES) return json({ error: 'too_large' }, 413, cors);

        const cur = (await env.SYNC.get(metaKey, 'json')) || { rev: 0 };
        const sent = Number(body.rev) || 0;

        // 相手が進んでいたら、こちらの言い分だけで上書きしない
        if (!body.force && sent !== cur.rev) {
          const raw = await env.SYNC.get(dataKey, 'text');
          return new Response(
            '{"error":"conflict","rev":' + (cur.rev || 0) +
            ',"savedAt":' + JSON.stringify(cur.savedAt || '') +
            ',"updatedAt":' + JSON.stringify(cur.updatedAt || '') +
            ',"by":' + JSON.stringify(cur.by || '') +
            ',"data":' + (raw || 'null') + '}',
            { status: 409, headers: { ...cors, 'content-type': 'application/json; charset=utf-8' } }
          );
        }

        const meta = {
          rev: (cur.rev || 0) + 1,
          savedAt: String(body.savedAt || ''),
          updatedAt: new Date().toISOString(),
          size: payload.length,
          by: String(body.by || '').slice(0, 40)
        };
        await env.SYNC.put(dataKey, payload);
        await env.SYNC.put(metaKey, JSON.stringify(meta));
        return json({ ok: true, ...meta }, 200, cors);
      }

      if (url.pathname === '/v1/state' && request.method === 'DELETE') {
        await env.SYNC.delete(dataKey);
        await env.SYNC.delete(metaKey);
        return json({ ok: true }, 200, cors);
      }

      if (url.pathname.startsWith('/v1/push/')) {
        return push(request, env, cors, url, id);
      }

      if (url.pathname === '/v1/inbox/fanbox') {
        return inbox(request, env, cors, id);
      }

      if (url.pathname === '/v1/inbox/order' || url.pathname === '/v1/inbox/orders'
        || url.pathname.startsWith('/v1/inbox/orders/')) {
        return orders(request, env, cors, url, id, ctx);
      }

      if (url.pathname.startsWith('/v1/ocr/')) {
        return ocr(request, env, cors, url, id);
      }

      if (url.pathname.startsWith('/v1/backup/')) {
        return backupApi(request, env, cors, url, id);
      }

      if (url.pathname === '/v1/memo/send') {
        return memoSend(request, env, cors);
      }

      if (url.pathname === '/v1/doc/send') {
        return docSend(request, env, cors, id);
      }

      if (url.pathname === '/v1/menu/items') {
        return menuItems(request, env, cors);
      }

      if (url.pathname === '/v1/keep') {
        return keepDays(request, env, cors);
      }

      if (url.pathname === '/v1/menu') {
        return menu(request, env, cors);
      }

      if (url.pathname === '/v1/menu/dish') {
        return menuDish(request, env, cors);
      }

      if (url.pathname === '/v1/menu/send') {
        return menuSend(request, env, cors);
      }

      if (url.pathname === '/v1/reschedule') {
        return reschedule(request, env, cors);
      }

      if (url.pathname.indexOf('/v1/bank/') === 0) {
        return bank(request, env, cors, url);
      }

      if (url.pathname === '/v1/spend') {
        return spend(request, env, cors);
      }

      if (url.pathname === '/v1/plot') {
        return plot(request, env, cors);
      }

      if (url.pathname === '/v1/plot/send') {
        return plotSend(request, env, cors);
      }

      if (url.pathname === '/v1/fit/plan') {
        return fitPlan(request, env, cors);
      }

      if (url.pathname === '/v1/fitbit' || url.pathname.startsWith('/v1/fitbit/')) {
        return fitbit(request, env, cors, url, id);
      }

      if (url.pathname === '/v1/inbox/weight/key') {
        return weightKey(request, env, cors, id);
      }

      if (url.pathname === '/v1/inbox/card/key') {
        return cardKey(request, env, cors, id);
      }

      if (url.pathname === '/v1/inbox/card' || url.pathname === '/v1/inbox/cards'
        || url.pathname === '/v1/inbox/card/try') {
        return cards(request, env, cors, url, id);
      }

      if (url.pathname === '/v1/inbox/weight' || url.pathname === '/v1/inbox/weights') {
        return weights(request, env, cors, url, id);
      }

      // イベント当日用サイトの合鍵（作る・捨てる）
      if (url.pathname === '/v1/event/key') {
        return eventKey(request, env, cors, id);
      }

      // 会場から届いた在庫。取り込むのは持ち主だけ
      if (url.pathname === '/v1/inbox/events') {
        return eventInbox(request, env, cors, id);
      }

      if (url.pathname === '/v1/roomreserve') {
        return roomReserve(request, env, cors, url);
      }

      // ROOM RESERVE の見張り（1時間ごとの確かめと、溜まった変更）
      if (url.pathname === '/v1/roomwatch' || url.pathname.startsWith('/v1/roomwatch/')) {
        return roomWatchApi(request, env, cors, url, id);
      }
    } catch (e) {
      return json({ error: 'server_error', message: String(e && e.message || e) }, 500, cors);
    }

    return json({ error: 'not_found' }, 404, cors);
  },

  /* 毎分の Cron。時刻が来た通知を送る */
  async scheduled(event, env, ctx) {
    ctx.waitUntil(sendDue(env));
    ctx.waitUntil(dailyBackup(env));
    ctx.waitUntil(dailyBank(env));
    /* 見張りは「毎時00分」に動かしたい。Cron は毎分来るので、
       その回が属する時間（UTC の時）で1回だけにする。
       event.scheduledTime は、Cloudflare が「この回は何時何分ぶん」と
       言ってきた時刻。遅れて起きても、同じ時間ぶんは1回で済む */
    ctx.waitUntil(roomWatchAll(env, event && event.scheduledTime));
  }
};

/* ---------------- Discord への夜のバックアップ ----------------

   毎日 0時（日本時間）に、KV に入っているアプリのデータを丸ごと
   Discord のチャンネルへ送る。iPhone は寝ているので、送るのはここの役目。

   Cron は通知用の「毎分」に相乗りしている。毎分呼ばれても、
   その日ぶんを送ったかどうかを KV に控えて、1日1回だけにする。
   （通知を使わず毎分の Cron が無いときは、wrangler.jsonc の
     triggers.crons に "0 15 * * *" を足す）

   置き場が Discord である以上、送るものはそのまま人に読める。
   顧客管理の中身も入るので、secret BACKUP_KEY を入れて
   暗号にしておくことをすすめる。 */

const BK_MAGIC = 'M365BK1';          // 暗号にしたファイルの頭に置く目印

/** 日本時間での 'YYYY-MM-DD'（UTC+9） */
function jstDate(ms) {
  return new Date(ms + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

/** 日本時間の HH:MM */
function jstTime(ms) {
  return new Date(ms + 9 * 3600 * 1000).toISOString().slice(11, 16);
}

/** 何時（UTC）以降に送るか。var BACKUP_HOUR で変えられる（既定は日本の0時） */
function backupHour(env) {
  const n = Number(env.BACKUP_HOUR);
  return Number.isInteger(n) && n >= 0 && n <= 23 ? n : BACKUP_HOUR_UTC;
}

async function dailyBackup(env) {
  if (!env.SYNC || !env.DISCORD_WEBHOOK) return;
  const now = Date.now();
  // その時刻を過ぎるまでは何もしない（既定は 15:00 UTC ＝ 日本の 0時）
  if (new Date(now).getUTCHours() < backupHour(env)) return;

  const today = jstDate(now);
  const list = await env.SYNC.list({ prefix: 'state:' });
  for (const k of list.keys) {
    const id = k.name.slice('state:'.length);
    const doneKey = 'backup:' + id + ':day';
    if ((await env.SYNC.get(doneKey, 'text')) === today) continue;   // もう送った
    // 先に印を付ける。送信中にもう一度呼ばれても二度送らない
    await env.SYNC.put(doneKey, today, { expirationTtl: 60 * 60 * 24 * 40 });
    try {
      await sendBackup(env, id, 'auto');
    } catch (e) {
      // 失敗したら印を外して、次の回でやり直す
      await env.SYNC.delete(doneKey);
      await env.SYNC.put('backup:' + id + ':last', JSON.stringify({
        at: new Date(now).toISOString(), ok: false, why: String((e && e.message) || e).slice(0, 300)
      }), { expirationTtl: 60 * 60 * 24 * 90 });
    }
  }
}

/**
 * 1人ぶんを送る。
 * @param {'auto'|'manual'} how
 * @returns {Promise<object>} 送った結果（画面に出すため）
 */
async function sendBackup(env, id, how) {
  if (!env.DISCORD_WEBHOOK) throw new Error('DISCORD_WEBHOOK が入っていません');

  const raw = await env.SYNC.get('state:' + id, 'text');
  if (!raw) throw new Error('まだデータがありません');
  const meta = (await env.SYNC.get('meta:' + id, 'json')) || {};

  const state = JSON.parse(raw);
  const counts = countOf(state);
  // 合言葉の潰した形は持ち出さない。4桁ならその場で総当たりされる。
  // 戻したあとは、顧客管理の合言葉を決め直してもらう
  if (state.settings) delete state.settings.crmPass;
  /* METEO LOCK の金庫（settings.lock）は、ここには暗号のかたまりのまま乗る。
     鍵は合言葉からしか作れず、こちらにも端末にも残っていないので、
     この控えだけでは開かない。戻せば、そのまま同じ合言葉で開く。 */

  const body = new TextEncoder().encode(JSON.stringify(state));
  const gz = await gzip(body);

  let file = gz, name = 'meteo365-' + jstDate(Date.now()) + '.json.gz';
  let locked = false;
  if (env.BACKUP_KEY) {
    file = await encrypt(gz, env.BACKUP_KEY);
    name += '.enc';
    locked = true;
  }
  if (file.byteLength > DISCORD_MAX) {
    throw new Error('大きすぎて送れません（' + mb(file.byteLength) + '）');
  }

  const lines = [
    '**METEO365 バックアップ** ' + jstDate(Date.now()) + (how === 'manual' ? '（手動）' : ''),
    '案件 ' + counts.projects + '件／顧客 ' + counts.clients + '件／書類 ' + counts.docs
      + '件／レシート ' + counts.expenses + '件',
    'もとの大きさ ' + mb(body.byteLength) + ' → 送った大きさ ' + mb(file.byteLength)
      + (locked ? '（暗号あり）' : '（暗号なし）'),
    meta.savedAt ? '最後の保存 ' + meta.savedAt : ''
  ].filter(Boolean);

  const form = new FormData();
  form.append('payload_json', JSON.stringify({
    content: lines.join('\n'),
    allowed_mentions: { parse: [] }        // 文中の @ で人を呼ばない
  }));
  form.append('files[0]', new Blob([file], { type: 'application/octet-stream' }), name);

  const res = await fetch(env.DISCORD_WEBHOOK, { method: 'POST', body: form });
  if (!res.ok) {
    const text = (await res.text().catch(() => '')).slice(0, 300);
    throw new Error('Discord が受け取りませんでした（' + res.status + '）' + text);
  }

  const done = {
    at: new Date().toISOString(), ok: true, how: how,
    name: name, size: file.byteLength, raw: body.byteLength, locked: locked, counts: counts
  };
  await env.SYNC.put('backup:' + id + ':last', JSON.stringify(done),
    { expirationTtl: 60 * 60 * 24 * 90 });
  return done;
}

function countOf(state) {
  const s = (state && state.settings) || {};
  let docs = 0;
  (state.projects || []).forEach(function (p) { docs += ((p.docs || []).length); });
  return {
    projects: (state.projects || []).length,
    clients: (s.clients || []).length,
    expenses: (s.expenses || []).length,
    docs: docs
  };
}

function mb(n) {
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(2) + 'MB';
  if (n >= 1024) return (n / 1024).toFixed(1) + 'KB';
  return n + 'B';
}

async function gzip(bytes) {
  const cs = new CompressionStream('gzip');
  const stream = new Blob([bytes]).stream().pipeThrough(cs);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/* 合言葉から鍵を作って、AES-GCM で包む。
   出来上がりは  目印(7) | 塩(16) | iv(12) | 中身  の並び。
   アプリ側（js/backup.js）が同じ形で開ける。 */
async function encrypt(bytes, pass) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(pass, salt);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, key, bytes));

  const magic = new TextEncoder().encode(BK_MAGIC);
  const out = new Uint8Array(magic.length + salt.length + iv.length + sealed.length);
  out.set(magic, 0);
  out.set(salt, magic.length);
  out.set(iv, magic.length + salt.length);
  out.set(sealed, magic.length + salt.length + iv.length);
  return out;
}

/* 鍵の作り直し回数。Workers は10万回までしか受け付けないので、そこが上限。
   回数を増やせないぶんは、合言葉を長くして補う（README に書いてある）。
   ここを変えると前に送ったファイルが開かなくなるので、動かさないこと。 */
const BK_ITER = 100000;

async function deriveKey(pass, salt) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass),
    'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: salt, iterations: BK_ITER, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/* ---------------- 様子を見る・いま送る ---------------- */

async function backupApi(request, env, cors, url, id) {
  if (url.pathname === '/v1/backup/status' && request.method === 'GET') {
    const last = await env.SYNC.get('backup:' + id + ':last', 'json');
    return json({
      webhook: !!env.DISCORD_WEBHOOK,      // URL そのものは返さない
      encrypted: !!env.BACKUP_KEY,
      hour: backupHour(env),               // 既定は 15（日本時間の 0時）
      today: (await env.SYNC.get('backup:' + id + ':day', 'text')) || '',
      last: last || null
    }, 200, cors);
  }

  if (url.pathname === '/v1/backup/run' && request.method === 'POST') {
    try {
      const done = await sendBackup(env, id, 'manual');
      return json({ ok: true, ...done }, 200, cors);
    } catch (e) {
      return json({ ok: false, error: 'backup_failed', message: String((e && e.message) || e) }, 502, cors);
    }
  }

  return json({ error: 'not_found' }, 404, cors);
}

/* ---------------- ひらめきメモを Discord へ ----------------

   送り先の Webhook URL は secret（DISCORD_MEMO_WEBHOOK）にだけ置く。
   アプリ側には持たせない。持たせると、公開しているコードや端末、
   バックアップのファイルにまで URL が乗ってしまう。
   URL を知っていれば誰でもそのチャンネルに書き込めるため。

   ファイルではなく、そのまま読める文として送る。 */

const DISCORD_LIMIT = 2000;      // 1通に入れられる字数

async function memoSend(request, env, cors) {
  if (request.method !== 'POST') return json({ error: 'not_found' }, 404, cors);
  if (!env.DISCORD_MEMO_WEBHOOK) return json({ error: 'no_memo_webhook' }, 503, cors);

  let body;
  try { body = await request.json(); } catch (e) { return json({ error: 'bad_json' }, 400, cors); }

  const title = String((body && body.title) || '').trim().slice(0, 120);
  const text = String((body && body.text) || '').trim().slice(0, 4000);
  const date = String((body && body.date) || '').trim().slice(0, 10);
  if (!text && !title) return json({ error: 'empty' }, 400, cors);

  const head = (title ? '**' + escapeMd(title) + '**' : '**ひらめきメモ**')
    + (date ? '　' + date : '');
  const parts = chunk(head + '\n' + text, DISCORD_LIMIT);

  // 長いものは何通かに分ける。順番が入れ替わらないよう、1通ずつ送る
  for (let i = 0; i < parts.length; i++) {
    const res = await fetch(env.DISCORD_MEMO_WEBHOOK + '?wait=true', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        content: parts[i],
        allowed_mentions: { parse: [] }        // 文中の @ で人を呼ばない
      })
    });
    if (!res.ok) {
      const msg = (await res.text()).slice(0, 300);
      return json({ error: 'discord_error', status: res.status, message: msg }, 502, cors);
    }
  }
  return json({ ok: true, parts: parts.length }, 200, cors);
}

/* 見出しに使う記号だけ逃がす。本文はそのままの見た目で送りたいので触らない */
function escapeMd(s) { return s.replace(/([*_`~|\\])/g, '\\$1'); }

/* 字数で切る。切れ目はなるべく行の変わり目にする */
function chunk(s, max) {
  const out = [];
  let rest = String(s);
  while (rest.length > max) {
    let at = rest.lastIndexOf('\n', max);
    if (at < max * 0.5) at = max;         // 行が長すぎるときは、そこで切る
    out.push(rest.slice(0, at));
    rest = rest.slice(at).replace(/^\n/, '');
  }
  if (rest) out.push(rest);
  return out.length ? out : [''];
}

/* ---------------- 今日の献立を考える ----------------

   今日あと使える金額から、自炊の献立と買い物の一覧を出す。
   写真は関わらないので、読み取り（/v1/ocr）とは別の入口にする。

   決まりごと（頼みかたに入れてある）：
     ・お米はいつも家にあるものとして、買い物に入れない
     ・冷凍食品は使ってよいが、頼りすぎない
     ・値段はスーパーの並の売値。買う単位（1袋・1パック）で数える
     ・予算に収める。余らせるのは構わないが、超えない */

/* ---- 料理の「方向」 ----

   放っておくと「鶏の照り焼き」「豚の生姜焼き」あたりばかりが出てくる。
   名前だけを避けさせても、豚の生姜焼き→豚の味噌炒め のように
   「名前は別・中身は同じ」が出てしまう。

   そこで一品ごとに、主役の食材・作りかた・味の方向を名乗ってもらう。
   こちらはそれを控えておき、次に頼むときに
   「最近はこの方向ばかりなので、別の方向で」と渡せるようにする。
   アプリ側（js/menu.js の AXES）と同じ中身をそろえてある。 */

const DISH_BASE = ['鶏', '豚', '牛', 'ひき肉', '魚', 'えび・いか・貝',
  '卵', '豆腐・大豆製品', '野菜', 'その他'];
const DISH_HOW = ['焼く', '炒める', '煮る', '揚げる', '蒸す', '茹でる',
  '和える', '炊く', '鍋', 'オーブン', '生'];
const DISH_TASTE = ['しょうゆ', 'みそ', '塩', 'だし', '甘辛', '酢', 'ごま',
  'バター', 'トマト', 'クリーム', 'カレー・スパイス', '中華', 'オイスター',
  'にんにく', '柚子こしょう', 'ナンプラー', 'キムチ', 'チーズ', 'ポン酢', 'その他'];

const MENU_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['meals', 'shopping', 'total', 'note'],
  properties: {
    meals: {
      type: 'array',
      description: '献立。頼まれた食事のぶんだけ',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['slot', 'name', 'dishes', 'minutes'],
        properties: {
          slot: {
            type: 'string', enum: ['breakfast', 'lunch', 'dinner'],
            description: 'breakfast=朝 lunch=昼 dinner=夕'   // MENU_SLOTS と同じ順・同じ中身
          },
          name: { type: 'string', description: '献立の呼び名。例）鶏の照り焼き定食' },
          dishes: {
            type: 'array',
            description: '一品ずつ。大きめの主菜1品と副菜1品は必ず入れる',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['role', 'name', 'base', 'how', 'taste', 'items', 'seasonings', 'steps'],
              properties: {
                role: {
                  type: 'string', enum: ['主菜', '副菜', '汁物', '主食'],
                  description: 'その一品の役どころ'
                },
                name: { type: 'string', description: '品名。例）鶏の照り焼き' },
                /* その一品がどの方向の料理か。次に頼むときの「別の方向で」に使う。
                   当てはまるものが無ければ「その他」 */
                base: {
                  type: 'string', enum: DISH_BASE,
                  description: '主役の食材。副菜など主役がはっきりしないものは「野菜」か「その他」'
                },
                how: {
                  type: 'string', enum: DISH_HOW,
                  description: '主な作りかた'
                },
                taste: {
                  type: 'string', enum: DISH_TASTE,
                  description: '味の方向'
                },
                /* その一品が使う食材。買い物（shopping）のどれを使うかを
                   結び付けるためのもの。品名は shopping と同じ字で書いてもらう。
                   一品を入れ替えたとき、その一品のためだけに買うものを
                   買い物から下ろせるようにするため */
                items: {
                  type: 'array',
                  description: 'この一品に使う食材。調味料は入れない（seasonings のほう）。'
                    + '品名は shopping に書いたものと同じ字にすること',
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['name', 'qty'],
                    properties: {
                      name: { type: 'string', description: 'shopping と同じ品名。例）豚ロース' },
                      qty: { type: 'string', description: 'この一品に使う量。例）150g / 1/2個' }
                    }
                  }
                },
                seasonings: {
                  type: 'array',
                  description: '使う調味料と分量。家にある調味料でも分量は必ず書く',
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['name', 'qty'],
                    properties: {
                      name: { type: 'string', description: '例）しょうゆ' },
                      qty: { type: 'string', description: '分量。例）大さじ2 / 小さじ1/2 / 100ml' }
                    }
                  }
                },
                steps: {
                  type: 'array',
                  description: 'その一品の作り方。2〜5行。材料と調味料の分量も書く',
                  items: { type: 'string' }
                }
              }
            }
          },
          minutes: { type: 'number', description: '作るのにかかるおよその分' }
        }
      }
    },
    shopping: {
      type: 'array',
      description: '買うもの。お米は入れない。家にある調味料も入れない',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'qty', 'price'],
        properties: {
          name: { type: 'string', description: '品名' },
          qty: { type: 'string', description: '買う単位。例）1パック / 1袋 / 200g' },
          price: { type: 'number', description: 'スーパーの並の売値（円・税込）' }
        }
      }
    },
    total: { type: 'number', description: '買い物の合計（円）' },
    note: { type: 'string', description: 'ひとこと。使い切りかたや作り置きの助言など' }
  }
};

const MENU_SLOTS = ['breakfast', 'lunch', 'dinner'];
const SLOT_JA = { breakfast: '朝食', lunch: '昼食', dinner: '夕飯' };
/* 料理の系統。選ばれていなければ何も言わない（向こうの好きにしてもらう） */
const GENRE_JA = { washoku: '和食', yoshoku: '洋食', chuka: '中華' };

/* 献立ぜんぶでも、一品の差し替えでも変わらない決まりごと。
   one=true は「いまある献立の一品だけ」を頼むとき */
function menuCommonLines(o, one) {
  const lines = [
    'お米はいつも家にあるので、買い物には入れないでください（ごはんは献立に入れて構いません）。',
    '塩・こしょう・しょうゆ・みそ・砂糖・みりん・酒・油などの基本の調味料も、'
      + '家にあるものとして買い物には入れないでください。',
    /* 基本の調味料だけでは足りない。この人が家に持っているものは
       名指しで伝えて、買い物に入らないようにする */
    (o.pantry && o.pantry.length)
      ? '次の調味料も家にあります。使うのは構いませんが、買い物（shopping）には'
        + '絶対に入れないでください：' + o.pantry.join('、')
      : null,
    /* その料理のためだけに買う調味料。カレールウ、コチュジャン、
       オイスターソースなど、家に常備していないものを「家にあるもの」として
       扱われると、買い忘れてその料理が作れない。
       これだけは予算より優先して、必ず買い物に入れてもらう */
    '上に挙げた基本の調味料と、家にあると伝えたものを除いて、'
      + 'その料理のために買う必要がある調味料・ソース・ルウ'
      + '（カレールウ、シチューのルウ、カレー粉、コチュジャン、豆板醤、'
      + 'オイスターソース、甜麺醤、ナンプラー、デミグラスソース、'
      + 'トマト缶、ココナッツミルク、チーズ、など）は、'
      + '必ず買い物（shopping）に入れて、使う一品の items にも書いてください。'
      + 'これらは「家にあるもの」として省いてはいけません。',
    'その料理に欠かせない調味料のぶんで予算を超えてしまうときは、'
      + '超えて構いません。買い物から外さないでください'
      + '（ほかの食材を安くして収める努力はしてください）。',
    'ただし使う調味料は、一品ごとに seasonings へ必ず分量まで書いてください'
      + '（大さじ1、小さじ1/2、100ml、ひとつまみ など）。「適量」は使わないでください。',
    /* 一品ごとの食材。買い物のどれがどの一品のためのものかを結び付ける。
       一品を入れ替えたとき、その一品のためだけに買うものを下ろせるようにする */
    '買い物（shopping）に入れた食材は、どの一品で使うかを、その一品の items にも'
      + '書いてください。品名は shopping とまったく同じ字にしてください'
      + '（表記がずれると結び付けられません）。'
      + '複数の一品で使うものは、使うすべての一品の items に書いてください。',
    '冷凍食品は使ってもよいですが、頼りすぎないでください（使うなら1品まで）。',
    /* 値段は「東京のふつうのスーパー」を目安にしてもらう。
       生鮮は特売でぶれるので、特売ではない平常の棚値で見てもらう。
       ここは見当でしかないので、実際に払った額の控えがあれば
       アプリ側でそちらに置き替える（prices） */
    '値段は東京都内のスーパー（ライフなど）の平常の店頭価格（税込）を目安に、'
      + '特売やセールではない値段で、買う単位（1パック・1袋など）で数えてください。',
    '買ったものは使い切るか、余りの使い道を note に書いてください。',
    '手順は一品ごとに、家庭の台所でできる範囲で2〜5行。'
      + '手順の中でも材料と調味料の分量が分かるように書いてください。'
  ];
  // 系統を選んであれば、そこにそろえてもらう
  if (GENRE_JA[o.genre]) {
    lines.push(one
      ? 'この一品も' + GENRE_JA[o.genre] + 'にしてください。ほかの系統の料理は混ぜないでください。'
      : '献立は' + GENRE_JA[o.genre] + 'でまとめてください。'
        + '主菜も副菜も' + GENRE_JA[o.genre] + 'にそろえ、ほかの系統の料理は混ぜないでください。');
  }
  /* 冷蔵庫にある食材。切れそうなものから先に使ってほしい。
     作り置き（もう料理になっているもの）はここへ入れない——
     献立は「これから作るもの」を決める場なので、出来合いを混ぜない */
  if (o.have && o.have.length) {
    lines.push('冷蔵庫に次の食材があります。日もちしないので、できるだけ先に使い切ってください：'
      + o.have.map((x) => x.name + (x.qty ? '（' + x.qty + '）' : '')
        + (x.until ? ' ' + x.until + 'まで' : '')).join('、'));
    lines.push('家にある食材で足りるところは、新しく買わないでください。');
  }
  /* 使いたい食材。入れてあれば、ここがいちばん強い縛りになる。
     予算に収まらないときは、量を減らすか安い部位に替えて、
     ともかくその食材を使うほうを取ってもらう */
  if (o.use && o.use.length) {
    lines.push('この人が使いたい食材です。'
      + (one ? 'この一品には' : '今回の献立には') + '必ず全部を使ってください：'
      + o.use.join('、'));
    lines.push('使いたい食材のうち肉・魚にあたるものは、副菜ではなく主菜の主役にしてください。');
    lines.push('予算に収まらないときは、量を減らすか安い部位・安い切り身に替えて、'
      + 'その食材を使うほうを優先してください。使わずに済ませてはいけません。');
  }
  /* 作りたいもの。料理の名前そのものを指されている。
     その料理のレシピを、この予算の中で組んでもらう。
     役どころを指していないものは、向こうの判断で置いてもらう。
     指されていない役どころは、これまでどおり予算の中で考えてもらう */
  if (o.want && o.want.length) {
    const names = o.want.map((w) => '「' + w.name + '」'
      + (w.role ? '（' + w.role + 'として）' : '')).join('、');
    lines.push('この人が作りたい料理です。'
      + (one ? 'この一品は、' : '今回の献立には、')
      + '次の料理そのものを作ってください：' + names);
    /* ここがいちばん外されやすい。「カレー」と言われて
       「さばのカレー風味竜田揚げ」を出す、のような取り違えを名指しで止める */
    lines.push('これは「味つけの参考」でも「使う材料の指定」でもありません。'
      + 'その料理そのものを作ってください。'
      + '指された料理を、別の料理の風味づけ・アレンジに使ってはいけません。');
    lines.push('例：「カレー」と指されたら、作るのはカレー（カレーライス・'
      + 'チキンカレー・キーマカレーなど、カレーの一種）です。'
      + '「カレー風味の竜田揚げ」「カレー味の炒めもの」のような、'
      + 'カレーではない料理にしてはいけません。');
    lines.push('料理の名前（dishes の name）は、指された名前そのままにするか、'
      + 'その料理の一種だと誰が見ても分かる名前にしてください'
      + '（「カレー」→「チキンカレー」は可。'
      + '「さばのカレー風味竜田揚げ焼き」は不可）。');
    lines.push('材料・分量・手順は、家の台所で作れる形に組んでください。'
      + '予算に収まらないときは、量を減らすか安い部位・安い切り身に替えて、'
      + 'その料理を作るほうを優先してください。'
      + '別の料理に替えて予算を守る、ということはしないでください。');
    /* 上のほうに「毎回ちがう食材・調理法・味つけで」と書いてある。
       指された料理には、それを当てはめられると困る */
    lines.push('料理の幅を広げる・毎回ちがう方向から選ぶ・今回の方向を指す、'
      + 'という決まりは、指された料理には当てはめないでください。'
      + 'それらは指されたとおりに作り、幅を広げるのは残りの一品でしてください。');
    if (!one) {
      lines.push('役どころを指していない一品（指された料理以外）は、'
        + 'これまでどおり残りの予算の中で考えてください。');
    }
  }
  if (o.avoid && o.avoid.length) {
    lines.push((one ? 'この一品は、次のものとは別の料理にしてください：'
      : '次の料理は最近出したので、それとは別のものにしてください'
        + '（名前を少し変えただけのもの、味つけを変えただけの同じ料理も駄目です）：')
      + o.avoid.slice(0, 80).join('、'));
  }
  /* 最近どの方向ばかり出ているか。名前を避けさせるだけでは
     「豚の生姜焼き → 豚の味噌炒め」のように、名前だけ別のものが出る。
     主役・作りかた・味の、どれが続いているかを名指しで渡す */
  if (o.recentAxes) {
    const a = o.recentAxes;
    const say = (label, list) => {
      if (!list || !list.length) return;
      lines.push('最近の' + label + 'は ' + list.join('・')
        + ' が続いています。今回はこれら以外から選んでください。');
    };
    say('主役の食材', a.base);
    say('作りかた', a.how);
    say('味の方向', a.taste);
  }
  /* 今回の方向。こちらで振ってから渡す。
     「毎回ちがう方向で」と頼むだけでは、向こうは前回を知らないので
     結局いつもの一皿に寄る。方向をこちらから指せば、必ず散る */
  if (o.direction && (o.direction.base || o.direction.how || o.direction.taste)) {
    const d = o.direction;
    const bits = [];
    if (d.base) bits.push('主役の食材は「' + d.base + '」');
    if (d.how) bits.push('作りかたは「' + d.how + '」');
    if (d.taste) bits.push('味の方向は「' + d.taste + '」');
    lines.push('今回の' + (one ? 'この一品' : '主菜') + 'は、' + bits.join('、')
      + ' で組んでください。');
    lines.push('この3つの取り合わせで無理のない料理が思いつかないときだけ、'
      + 'いちばん近いものに替えて構いません。'
      + 'ただし「いつもの定番」に戻すのではなく、'
      + 'その方向からできるだけ外れない料理にしてください。');
    if (!one) {
      lines.push('副菜・汁物は、主菜と重ならない方向で組んでください'
        + '（主菜と同じ主役の食材・同じ味の方向にしないこと）。');
    }
  }
  /* 一品ごとに、その料理がどの方向かを名乗ってもらう。
     次に頼むときの「別の方向で」に使う */
  lines.push('一品ごとに、その料理の 主役の食材（base）・作りかた（how）・'
    + '味の方向（taste）を、決められた選択肢から選んで書いてください。'
    + '副菜など主役がはっきりしないものは base を「野菜」か「その他」にしてください。');
  // 作ってみて口に合わなかったもの。避けきれないときも、頻度は落としてもらう
  if (o.disliked && o.disliked.length) {
    lines.push('次の料理はこの人の好みに合いませんでした。避けてください：'
      + o.disliked.join('、'));
  }
  /* 前に作ったときのメモ。同じ料理を出すなら、ここを踏まえてもらう */
  if (o.notes && o.notes.length) {
    lines.push('この人が前に作ったときのメモです。同じ料理を出すときは必ず踏まえてください：'
      + o.notes.map((x) => x.name + '（' + (x.stars ? '星' + x.stars + '・' : '') + x.memo + '）').join('、'));
  }
  if (o.season) lines.push('いまの季節は' + o.season + 'です。旬のものがあれば使ってください。');
  /* この人が実際に払った額。いつも行く店の値段そのものなので、
     見当より優先してもらう（合計がそれで狂わないように） */
  if (o.prices && o.prices.length) {
    lines.push('次の品は、この人がいつも行く店で実際に払った値段です。'
      + 'これらを使うときは、必ずこの値段で数えてください：'
      + o.prices.map((x) => x.name + ' ' + x.price + '円').join('、'));
  }
  return lines.filter(Boolean);      // 出番の無かった行は落とす
}

function menuPrompt(o) {
  const slots = (o.slots || []).map((s) => SLOT_JA[s] || s).join('と');
  const people = o.servings === 2 ? '成人男性2人分' : '成人男性1人分';
  const lines = [
    '日本のスーパーで買える材料で、自炊の献立を考えてください。',
    '予算は買い物の合計で ' + o.budget + ' 円まで。これを超えないでください。',
    '作るのは ' + slots + '。量は' + people + 'です。',
    '1食は、大きめの主菜を1品と、副菜を1品の、あわせて2品以上にしてください。'
      + '予算と手間に余裕があれば汁物やごはんを足しても構いません。',
    '副菜はもやし・豆腐・卵・きのこ・旬の野菜など、安く作れるもので構いません。',
    /* 放っておくと「鶏の照り焼き」「豚の生姜焼き」あたりばかりが出てくる。
       手を広げてもらうために、選べる幅をこちらから並べて見せておく */
    '料理の幅を広く取ってください。定番のいつもの一皿に寄せず、'
      + '家庭でよく作られるものから、ふだんあまり作らないけれど'
      + '家の台所で作れるものまで、毎回ちがう方向から選んでください。',
    '主菜の食材は 鶏・豚・牛・ひき肉・魚（切り身／刺身／缶詰）・えび・いか・貝・'
      + '卵・豆腐・厚揚げ・大豆製品 のどれかから、毎回ちがうものを選んでください。',
    '調理のしかたも 焼く・炒める・煮る・揚げる（少ない油の揚げ焼きも可）・蒸す・'
      + '茹でる・和える・炊き込む・鍋・オーブン から、毎回ちがうものを選んでください。',
    '味つけの方向も しょうゆ・みそ・塩・だし・甘辛・酢・ごま・バター醤油・'
      + 'トマト・クリーム・カレー／スパイス・中華だれ・オイスター・にんにく・'
      + '柚子こしょう・ナンプラー・キムチ・チーズ から、毎回ちがうものを選んでください。',
    '和食・洋食・中華のほかに、韓国風・タイ風・台湾風・インド風・イタリア風なども'
      + '使って構いません（系統の指定があるときは、そちらを優先してください）。'
  ];
  /* 何日かぶんをまとめて作っているとき。名前を変えただけの
     似たような献立が並ばないよう、はっきり別のものにしてもらう */
  if (o.variety) {
    lines.push('これは何日かぶんをまとめて考えているうちの、1日ぶんです。'
      + '前の日までのものと、主菜の食材（肉・魚・卵・豆腐など）・調理のしかた'
      + '（焼く・煮る・炒める・揚げる・和える）・味つけの方向（しょうゆ・みそ・塩・'
      + 'トマト・カレー・中華だれなど）のどれもが重ならないように、'
      + 'はっきり別のものにしてください。');
  }
  // 朝はそこまで作り込めないので、手早いものにしてもらう
  if ((o.slots || []).indexOf('breakfast') >= 0) {
    lines.push('朝食は10分ほどで作れる軽いものにしてください（主菜1品と副菜1品の決まりは、朝食には当てはめなくて構いません）。');
  }
  return lines.concat(menuCommonLines(o, false)).join('\n');
}

/* 一品だけ差し替えるときの頼みかた。
   ほかの一品はそのままなので、それを伝えて重ならないようにしてもらう。
   買い物は献立ぜんぶぶんを作り直してもらう（そのままの一品に要るものも含めて）。 */
function dishPrompt(o) {
  const people = o.servings === 2 ? '成人男性2人分' : '成人男性1人分';
  const meal = SLOT_JA[o.slot] || '食事';
  const lines = [
    'いまある献立のうち、' + meal + 'の' + o.role + 'を1品だけ、別のものに差し替えます。',
    /* 作りたいものを指されているときは、そちらが勝つ。
       「違う料理に」と言うと、指された料理を外してしまう */
    (o.want && o.want.length)
      ? 'その' + o.role + 'を、下に挙げる作りたい料理で組み直してください。'
      : (o.old ? 'いまの' + o.role + 'は「' + o.old + '」です。これとは違う料理にしてください。'
        : 'その' + o.role + 'を新しく1品考えてください。'),
    '量は' + people + 'です。'
  ];
  if (o.keep && o.keep.length) {
    lines.push('同じ' + meal + 'の次の一品はそのまま残します：'
      + o.keep.map((x) => (x.role ? x.role + '「' + x.name + '」' : '「' + x.name + '」')).join('、'));
    lines.push('残る一品と、食材や味つけが重ならないようにしてください。');
  }
  /* 残る一品で使っている食材は、こちらでは使わない。
     主菜で鶏もも肉を使っているのに副菜でも鶏もも肉、では
     同じ皿が2つ並んだようになるし、買う量も読めなくなる */
  if (o.keepItems && o.keepItems.length) {
    lines.push('残る一品で次の食材を使っています。この一品には使わないでください：'
      + o.keepItems.join('、'));
    lines.push('味つけ（調味料）が重なるのは構いませんが、'
      + '主役になる食材は必ず別のものにしてください。');
  }
  if (o.role === '主菜') {
    lines.push('主菜なので、肉か魚か卵を主にした、食べごたえのある一品にしてください。');
  } else if (o.role === '副菜') {
    lines.push('副菜なので、もやし・豆腐・卵・きのこ・旬の野菜など、安く作れる軽い一品で構いません。');
  }
  lines.push('買い物の合計は、献立ぜんぶで ' + o.budget + ' 円まで。これを超えないでください。');
  /* その一品だけの予算を決められている。献立ぜんぶの枠より内側の縛り。
     「副菜は300円まで」のように使う */
  if (o.dishBudget > 0) {
    lines.push('そのうえで、この一品に新しく買うものは ' + o.dishBudget
      + ' 円までにしてください。家にあるもので足りるぶんは、ここに数えません。');
  }
  if (o.shopping && o.shopping.length) {
    lines.push('いまの買い物リストはこれです：'
      + o.shopping.map((x) => x.name + (x.qty ? '（' + x.qty + '）' : '') + ' ' + x.price + '円').join('、'));
    lines.push('差し替えたあとの買い物リストを、献立ぜんぶぶん shopping に作り直してください。'
      + 'そのまま残る一品に要るものは、いまと同じ品名・同じ値段で残し、'
      + '差し替える一品にだけ要るものを入れ替えてください。');
  } else {
    lines.push('この一品に要るものを shopping に書いてください。');
  }
  lines.push('差し替えたあとの、その食事ぜんぶの呼び名を name に書いてください'
    + '（そのまま残る一品も含めた呼び名。例：鶏の照り焼き定食）。');
  return lines.concat(menuCommonLines(o, true)).join('\n');
}

/* 一品ぶんの返り。dish は MENU_SCHEMA の一品と同じ形 */
const DISH_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['dish', 'name', 'shopping', 'total', 'note'],
  properties: {
    dish: MENU_SCHEMA.properties.meals.items.properties.dishes.items,
    name: { type: 'string', description: '差し替えたあとの、その食事の呼び名。例）鶏の照り焼き定食' },
    shopping: MENU_SCHEMA.properties.shopping,
    total: { type: 'number', description: '買い物の合計（円）。献立ぜんぶぶん' },
    note: { type: 'string', description: 'ひとこと。無ければ空でよい' }
  }
};

async function askDish(env, model, o) {
  return askJson(env, model, dishPrompt(o), 'dish', DISH_SCHEMA,
    Number(env.OPENAI_DISH_MAX_TOKENS || env.OPENAI_MENU_MAX_TOKENS || 3000));
}

/* 献立ぜんぶでも、一品の差し替えでも同じように受け取るところ */
function menuOpts(body) {
  const o = menuOptsRaw(body);
  /* 作りたいものに挙がっている料理は、「避けて」の並びから外す。
     残しておくと「これを作って」と「これは避けて」で言うことが食い違う */
  if (o.want.length) {
    /* 「カレー」と指されているのに「チキンカレー」が避ける側に居ると、
       そこを避けようとして別の料理になってしまう。
       字が重なるものは、どちらからでも外す */
    const near = (a) => o.want.some((w) =>
      a === w.name || a.indexOf(w.name) >= 0 || w.name.indexOf(a) >= 0);
    o.avoid = o.avoid.filter((a) => !near(a));
    o.disliked = o.disliked.filter((a) => !near(a));
  }
  return o;
}

/* 最近の方向。決めてある選択肢に無い字は落とす */
function pickAxes(v) {
  if (!v || typeof v !== 'object') return null;
  const take = (list, ok) => (Array.isArray(list) ? list : [])
    .map((x) => String(x || '').trim())
    .filter((x) => ok.indexOf(x) >= 0)
    .slice(0, 8);
  const out = {
    base: take(v.base, DISH_BASE),
    how: take(v.how, DISH_HOW),
    taste: take(v.taste, DISH_TASTE)
  };
  return (out.base.length || out.how.length || out.taste.length) ? out : null;
}

/* 今回の方向。1つずつ。選択肢に無い字は空にする */
function pickOne(v) {
  if (!v || typeof v !== 'object') return null;
  const one = (x, ok) => {
    const t = String(x || '').trim();
    return ok.indexOf(t) >= 0 ? t : '';
  };
  const out = {
    base: one(v.base, DISH_BASE),
    how: one(v.how, DISH_HOW),
    taste: one(v.taste, DISH_TASTE)
  };
  return (out.base || out.how || out.taste) ? out : null;
}

function menuOptsRaw(body) {
  return {
    servings: Number(body.servings) === 2 ? 2 : 1,
    // 知らない値は指定なし扱い（古いアプリからは そもそも来ない）
    genre: GENRE_JA[String(body.genre || '')] ? String(body.genre) : '',
    /* 最近出した料理の名前。幅を持たせたいので、広めに受ける
       （窓が狭いと、ひと回りして同じものが戻ってくる） */
    avoid: (Array.isArray(body.avoid) ? body.avoid : []).slice(0, 120)
      .map((s) => String(s || '').slice(0, 40)).filter(Boolean),
    /* 最近どの方向ばかり出ているか。{base:[], how:[], taste:[]} */
    recentAxes: pickAxes(body.recentAxes),
    /* 今回の方向。アプリ側で振ってから渡ってくる */
    direction: pickOne(body.direction),
    // 使いたい食材。入れてあれば必ず使ってもらう
    use: (Array.isArray(body.use) ? body.use : []).slice(0, 8)
      .map((s) => String(s || '').trim().slice(0, 30)).filter(Boolean),
    /* 作りたいもの（料理そのもの）。role は '主菜' / '副菜' / 空（おまかせ）。
       指した役どころはこの料理に決め打ち、指していない役どころは
       これまでどおり予算の中で考えてもらう */
    want: (Array.isArray(body.want) ? body.want : []).slice(0, 4)
      .map((w) => ({
        name: String((w && w.name) || '').trim().slice(0, 40),
        role: DISH_ROLES.indexOf(String(w && w.role)) >= 0 ? String(w.role) : ''
      })).filter((w) => w.name),
    /* 冷蔵庫にある食材。先に使い切ってもらう。
       作り置きは渡さない（献立は、これから作るものを決める場なので）。
       leftovers は前の呼び名。古いアプリから来たものも受ける */
    have: (Array.isArray(body.have) ? body.have
      : Array.isArray(body.leftovers) ? body.leftovers : []).slice(0, 12)
      .map((x) => ({
        name: String((x && x.name) || '').slice(0, 40),
        qty: String((x && x.qty) || '').slice(0, 20),
        until: /^\d{4}-\d{2}-\d{2}$/.test(String(x && x.until)) ? x.until : ''
      })).filter((x) => x.name),
    season: String(body.season || '').slice(0, 10),
    // 口に合わなかった料理。避けてもらう
    disliked: (Array.isArray(body.disliked) ? body.disliked : []).slice(0, 20)
      .map((s) => String(s || '').slice(0, 40)).filter(Boolean),
    // 前に作ったときのメモ
    notes: (Array.isArray(body.notes) ? body.notes : []).slice(0, 24)
      .map((x) => ({
        name: String((x && x.name) || '').slice(0, 40),
        stars: Math.min(5, Math.max(0, Math.round(Number(x && x.stars) || 0))),
        memo: String((x && x.memo) || '').slice(0, 200)
      })).filter((x) => x.name && x.memo),
    // 実際に払った値段の控え。見当より、こちらを優先してもらう
    prices: (Array.isArray(body.prices) ? body.prices : []).slice(0, 60)
      .map((x) => ({
        name: String((x && x.name) || '').slice(0, 40),
        price: Math.max(0, Math.round(Number(x && x.price) || 0))
      })).filter((x) => x.name && x.price),
    /* 家にある調味料。買い物に入れないよう先に伝える。
       できたあとの呼び方の突き合わせにも、そのまま使う */
    pantry: (Array.isArray(body.pantry) ? body.pantry : []).slice(0, 60)
      .map((s) => String(s || '').trim().slice(0, 40)).filter(Boolean)
  };
}

async function menu(request, env, cors) {
  if (request.method !== 'POST') return json({ error: 'not_found' }, 404, cors);
  if (!env.OPENAI_API_KEY) return json({ error: 'no_api_key' }, 503, cors);

  let body;
  try { body = await request.json(); } catch (e) { return json({ error: 'bad_json' }, 400, cors); }

  const budget = Math.round(Number(body && body.budget) || 0);
  if (!(budget > 0)) return json({ error: 'no_budget' }, 400, cors);

  // 1日の順（朝→昼→夕）にそろえる。押した順のままだと言い回しが逆になる
  const asked = Array.isArray(body.slots) ? body.slots : [];
  const slots = MENU_SLOTS.filter((s) => asked.indexOf(s) >= 0);
  if (!slots.length) return json({ error: 'no_slots' }, 400, cors);

  const o = Object.assign(menuOpts(body), {
    budget: Math.min(budget, 100000), slots,
    // 何日かぶんをまとめて作っているか（似たものが並ばないようにする）
    variety: !!body.variety
  });

  const model = String(body.model || env.OPENAI_MENU_MODEL || env.OPENAI_MODEL || OCR_DEFAULTS.model);
  const pass = await askMenu(env, model, o);
  if (!pass.ok) return json(pass.body, pass.status, cors);

  // 献立ができてから、家にある調味料と呼び方を突き合わせる。
  // 買うものの名前も見て、家にあるものが混ざっていたらアプリ側で外せるようにする。
  // 失敗しても献立は返す（アプリ側が言い換え表で当てる）
  const matchModel = String(env.OPENAI_MATCH_MODEL || model);
  const match = await askMatch(env, matchModel, usedSeasonings(pass.data), o.pantry);

  return json({ ok: true, data: pass.data, match: match, model: pass.model, usage: pass.usage },
    200, cors);
}

/* ---- 一品だけ出し直す ----

   献立をまるごと考え直すと、気に入っていた主菜まで変わってしまう。
   主菜だけ・副菜だけ、と差し替えられるようにする。
   買い物は献立ぜんぶぶんを作り直してもらう（そのままの一品のぶんも含めて）。 */

const DISH_ROLES = ['主菜', '副菜', '汁物', '主食'];   // アプリ側の DISH_ROLES と同じ

async function menuDish(request, env, cors) {
  if (request.method !== 'POST') return json({ error: 'not_found' }, 404, cors);
  if (!env.OPENAI_API_KEY) return json({ error: 'no_api_key' }, 503, cors);

  let body;
  try { body = await request.json(); } catch (e) { return json({ error: 'bad_json' }, 400, cors); }

  const budget = Math.round(Number(body && body.budget) || 0);
  if (!(budget > 0)) return json({ error: 'no_budget' }, 400, cors);

  const role = DISH_ROLES.indexOf(String(body && body.role)) >= 0 ? String(body.role) : '';
  if (!role) return json({ error: 'no_role' }, 400, cors);

  const o = Object.assign(menuOpts(body), {
    budget: Math.min(budget, 100000),
    slot: MENU_SLOTS.indexOf(String(body.slot)) >= 0 ? String(body.slot) : 'dinner',
    role,
    // いま出ているその一品。これとは別のものにしてもらう
    old: String(body.old || '').slice(0, 60),
    // その一品だけの予算（0 なら決めていない）
    dishBudget: Math.max(0, Math.round(Number(body && body.dishBudget) || 0)),
    // 同じ食事で、そのまま残す一品
    keep: (Array.isArray(body.keep) ? body.keep : []).slice(0, 8)
      .map((x) => ({
        role: DISH_ROLES.indexOf(String(x && x.role)) >= 0 ? String(x.role) : '',
        name: String((x && x.name) || '').slice(0, 60)
      })).filter((x) => x.name),
    // 残る一品で使っている食材。この一品では使わせない
    keepItems: (Array.isArray(body.keepItems) ? body.keepItems : []).slice(0, 24)
      .map((x) => String(x || '').trim().slice(0, 40)).filter(Boolean),
    // いまの買い物リスト。そのまま残る一品のぶんは、この値段のまま残してもらう
    shopping: (Array.isArray(body.shopping) ? body.shopping : []).slice(0, 40)
      .map((x) => ({
        name: String((x && x.name) || '').slice(0, 60),
        qty: String((x && x.qty) || '').slice(0, 24),
        price: Math.max(0, Math.round(Number(x && x.price) || 0))
      })).filter((x) => x.name)
  });

  const model = String(body.model || env.OPENAI_MENU_MODEL || env.OPENAI_MODEL || OCR_DEFAULTS.model);
  const pass = await askDish(env, model, o);
  if (!pass.ok) return json(pass.body, pass.status, cors);

  // 新しい一品で使う調味料と、組み直した買うものを、家にあるものと突き合わせる
  const matchModel = String(env.OPENAI_MATCH_MODEL || model);
  const match = await askMatch(env, matchModel, usedSeasonings({
    meals: [{ dishes: [pass.data && pass.data.dish] }],
    shopping: pass.data && pass.data.shopping
  }), o.pantry);

  return json({ ok: true, data: pass.data, match: match, model: pass.model, usage: pass.usage },
    200, cors);
}

/* ---- 一品の食材を割り出す ----

   前に作った献立には、一品ごとの食材（items）が入っていないものがある。
   それを入れ替えると、どの買い物がどの一品のためのものか分からず、
   前の一品の食材が買い物に残ってしまう。

   料理の名前・調味料・作りかたから、スーパーで買う食材を割り出してもらい、
   一品に結び付け直す。献立そのものは変えない（材料を数えるだけ）。 */

const ITEMS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['dishes'],
  properties: {
    dishes: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'items'],
        properties: {
          name: { type: 'string', description: '料理の名前。渡されたものと同じ字で返す' },
          items: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['name', 'qty', 'price'],
              properties: {
                name: { type: 'string', description: 'スーパーで買う食材の名前' },
                qty: { type: 'string', description: '買う量。例）200g、1束、2切' },
                price: { type: 'number', description: '買う単位ぶんの値段（円・税込）' }
              }
            }
          }
        }
      }
    }
  }
};

function itemsPrompt(o) {
  const people = o.servings === 2 ? '成人男性2人分' : '成人男性1人分';
  const lines = [
    '次の料理をそれぞれ作るのに、スーパーで買う食材を挙げてください。量は' + people + 'です。',
    '料理ごとに、その料理だけに要る食材を items に書いてください。',
    'お米と、塩・こしょう・しょうゆ・みそ・砂糖・みりん・酒・油などの基本の調味料は、'
      + '家にあるものとして入れないでください。'
  ];
  if (o.pantry && o.pantry.length) {
    lines.push('次の調味料も家にあるので、入れないでください：' + o.pantry.join('、'));
  }
  /* その料理のためだけに買うもの。これを省かれると買い忘れる */
  lines.push('ただし、上の基本の調味料と家にあるものを除いて、'
    + 'その料理のために買う必要がある調味料・ソース・ルウ'
    + '（カレールウ、シチューのルウ、カレー粉、コチュジャン、豆板醤、'
    + 'オイスターソース、甜麺醤、ナンプラー、デミグラスソース、'
    + 'トマト缶、ココナッツミルク、チーズ、など）は、必ず items に入れてください。');
  lines.push('値段は東京都内のスーパーの平常の店頭価格（税込）を目安に、'
    + '特売ではない値段で、買う単位（1パック・1袋など）で数えてください。');
  if (o.prices && o.prices.length) {
    lines.push('次の品は、この人がいつも行く店で実際に払った値段です。'
      + 'これらを使うときは、必ずこの値段で数えてください：'
      + o.prices.map((x) => x.name + ' ' + x.price + '円').join('、'));
  }
  lines.push('料理：');
  (o.dishes || []).forEach((d) => {
    lines.push('・「' + d.name + '」'
      + (d.role ? '（' + d.role + '）' : '')
      + (d.seasonings && d.seasonings.length
        ? ' 使う調味料：' + d.seasonings.map((x) => x.name + (x.qty ? ' ' + x.qty : '')).join('、') : '')
      + (d.steps && d.steps.length ? ' 作りかた：' + d.steps.join(' / ') : ''));
  });
  lines.push('name は渡した料理の名前と同じ字で返してください。');
  return lines.join('\n');
}

async function menuItems(request, env, cors) {
  if (request.method !== 'POST') return json({ error: 'not_found' }, 404, cors);
  if (!env.OPENAI_API_KEY) return json({ error: 'no_api_key' }, 503, cors);

  let body;
  try { body = await request.json(); } catch (e) { return json({ error: 'bad_json' }, 400, cors); }

  const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
  const dishes = (Array.isArray(body.dishes) ? body.dishes : []).slice(0, 8).map((d) => ({
    name: str(d && d.name, 60),
    role: DISH_ROLES.indexOf(String(d && d.role)) >= 0 ? String(d.role) : '',
    seasonings: (Array.isArray(d && d.seasonings) ? d.seasonings : []).slice(0, 12)
      .map((x) => ({ name: str(x && x.name, 40), qty: str(x && x.qty, 20) }))
      .filter((x) => x.name),
    steps: (Array.isArray(d && d.steps) ? d.steps : []).slice(0, 6).map((x) => str(x, 200)).filter(Boolean)
  })).filter((d) => d.name);
  if (!dishes.length) return json({ error: 'empty' }, 400, cors);

  const o = {
    dishes,
    servings: Number(body.servings) === 2 ? 2 : 1,
    pantry: (Array.isArray(body.pantry) ? body.pantry : []).slice(0, 60)
      .map((x) => str(x, 40)).filter(Boolean),
    prices: (Array.isArray(body.prices) ? body.prices : []).slice(0, 60)
      .map((x) => ({ name: str(x && x.name, 40), price: Math.max(0, Math.round(Number(x && x.price) || 0)) }))
      .filter((x) => x.name && x.price)
  };

  const model = String(body.model || env.OPENAI_MENU_MODEL || env.OPENAI_MODEL || OCR_DEFAULTS.model);
  const pass = await askJson(env, model, itemsPrompt(o), 'items', ITEMS_SCHEMA,
    Number(env.OPENAI_ITEMS_MAX_TOKENS || 2000));
  if (!pass.ok) return json(pass.body, pass.status, cors);

  return json({ ok: true, data: pass.data, model: pass.model, usage: pass.usage }, 200, cors);
}

/* ---- 作り置きの日もち ----

   作った料理が何日もつかは、料理名と置き場でだいたい決まる。
   そこだけ見てもらう。返すのは日数とひとことだけで、
   アプリ側はそれを期限の初期値に入れる（直せる）。

   食べものの話なので、短めに言ってもらう。
   迷ったら短いほうへ——あとで腹をこわすより、早く食べるほうがいい。 */

const KEEP_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['days', 'note'],
  properties: {
    days: { type: 'number', description: '何日もつか（作った日を1日目と数えない。冷蔵なら1〜5が普通）' },
    note: { type: 'string', description: '気をつけることを40字以内で。無ければ空' }
  }
};

const KEEP_WHERE = { fridge: '冷蔵庫（4℃前後）', freezer: '冷凍庫（-18℃前後）', room: '常温' };

function keepPrompt(o) {
  const food = o.kind === 'food';
  const lines = food ? [
    '買ってきた食材の日もちを見てください。',
    '食材：' + o.name,
    '置き場：' + (KEEP_WHERE[o.where] || KEEP_WHERE.fridge),
    o.opened ? '封は開けてあります。' : '封は開けていません（未開封）。',
    o.memo ? 'メモ：' + o.memo : '',
    '',
    '決まりごと',
    '・日数は「しまった翌日から数えて何日まで食べられるか」。しまった日は数えない',
    '・迷ったら短いほうにしてください。腹をこわすより早く食べるほうがいいので',
    '・封を開けたものは、未開封よりずっと短くしてください'
      + '（ウィンナーやハムは開封後2〜3日、牛乳は開封後2〜3日など）',
    '・ひき肉・魚の切り身・もやし・葉物は特に短く。根菜・卵は長めで構いません',
    '・冷凍は、味が落ちるところまでを日数にしてください',
    '・袋の表示が分からない前提で、家庭でのふつうの持ちを答えてください',
    '・note は「開けたら早めに」「水気を切って」のような、短い注意だけ。'
      + '無ければ空にしてください。言い訳や前置きは書かないでください'
  ] : [
    '家庭で作った料理の日もちを見てください。',
    '料理：' + o.name,
    '置き場：' + (KEEP_WHERE[o.where] || KEEP_WHERE.fridge),
    o.memo ? 'メモ：' + o.memo : '',
    '',
    '決まりごと',
    '・日数は「作った翌日から数えて何日まで食べられるか」。作った日は数えない',
    '・迷ったら短いほうにしてください。腹をこわすより早く食べるほうがいいので',
    '・生もの（刺身・生卵を使ったもの）、和え物、芋のサラダは特に短く',
    '・冷凍でも、味が落ちるところまでを日数にしてください',
    '・note は「取り分けて小分けに」「よく火を通してから」のような、短い注意だけ。'
      + '無ければ空にしてください。言い訳や前置きは書かないでください'
  ];
  return lines.filter(Boolean).join('\n');
}

async function keepDays(request, env, cors) {
  if (request.method !== 'POST') return json({ error: 'not_found' }, 404, cors);
  if (!env.OPENAI_API_KEY) return json({ error: 'no_api_key' }, 503, cors);

  let body;
  try { body = await request.json(); } catch (e) { return json({ error: 'bad_json' }, 400, cors); }

  const name = String(body.name == null ? '' : body.name).trim().slice(0, 60);
  if (!name) return json({ error: 'empty' }, 400, cors);
  const o = {
    name,
    // 食材（買ってきたもの）か、作り置き（作ったもの）か
    kind: String(body.kind) === 'food' ? 'food' : 'cooked',
    where: KEEP_WHERE[String(body.where)] ? String(body.where) : 'fridge',
    opened: !!body.opened,
    memo: String(body.memo == null ? '' : body.memo).trim().slice(0, 120)
  };

  const model = String(body.model || env.OPENAI_MENU_MODEL || env.OPENAI_MODEL || OCR_DEFAULTS.model);
  const pass = await askJson(env, model, keepPrompt(o), 'keep', KEEP_SCHEMA,
    Number(env.OPENAI_KEEP_MAX_TOKENS || 400));
  if (!pass.ok) return json(pass.body, pass.status, cors);

  const days = Math.min(365, Math.max(1, Math.round(Number(pass.data && pass.data.days) || 0)));
  return json({
    ok: true,
    data: { days, note: String((pass.data && pass.data.note) || '').slice(0, 120) },
    model: pass.model, usage: pass.usage
  }, 200, cors);
}

/* ---- 献立を Discord へ送る ----

   買い物と作りかたを、そのまま台所で見られるように流す。
   送り先の Webhook URL は secret（DISCORD_MENU_WEBHOOK）にだけ置く。 */

async function menuSend(request, env, cors) {
  if (request.method !== 'POST') return json({ error: 'not_found' }, 404, cors);
  if (!env.DISCORD_MENU_WEBHOOK) return json({ error: 'no_menu_webhook' }, 503, cors);

  let body;
  try { body = await request.json(); } catch (e) { return json({ error: 'bad_json' }, 400, cors); }

  const m = (body && body.menu) || {};
  const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
  const meals = (Array.isArray(m.meals) ? m.meals : []).slice(0, 3);
  const shopping = (Array.isArray(m.shopping) ? m.shopping : []).slice(0, 40);
  if (!meals.length && !shopping.length) return json({ error: 'empty' }, 400, cors);

  const date = str(body && body.date, 10);
  const yen = (v) => '¥' + Math.max(0, Math.round(Number(v) || 0)).toLocaleString('en-US');
  const total = Math.max(0, Math.round(Number(m.total) || 0));
  const serv = Number(m.servings) === 2 ? '2人分' : '1人分';

  const lines = ['**' + (date ? date.replace(/^\d{4}-/, '').replace('-', '/') + ' の献立' : '献立')
    + '**　' + serv + (total ? '　買い物 ' + yen(total) : '')];

  meals.forEach((meal) => {
    const ja = SLOT_JA[meal && meal.slot] || '';
    const mins = Math.max(0, Math.round(Number(meal && meal.minutes) || 0));
    lines.push('', '__' + (ja ? ja + '：' : '') + escapeMd(str(meal && meal.name, 60)) + '__'
      + (mins ? '（' + mins + '分）' : ''));
    (Array.isArray(meal && meal.dishes) ? meal.dishes : []).slice(0, 6).forEach((d) => {
      const se = (Array.isArray(d && d.seasonings) ? d.seasonings : []).slice(0, 12)
        .map((s) => str(s && s.name, 30) + (s && s.qty ? ' ' + str(s.qty, 20) : ''))
        .filter(Boolean).join('、');
      lines.push('・' + (d && d.role ? '［' + str(d.role, 6) + '］' : '') + escapeMd(str(d && d.name, 60)));
      if (se) lines.push('　　調味料：' + escapeMd(se));
      (Array.isArray(d && d.steps) ? d.steps : []).slice(0, 8).forEach((s, i) => {
        const t = str(s, 300);
        if (t) lines.push('　　' + (i + 1) + '. ' + escapeMd(t));
      });
    });
  });

  if (shopping.length) {
    lines.push('', '＜買うもの＞');
    shopping.forEach((s) => {
      const price = Math.max(0, Math.round(Number(s && s.price) || 0));
      lines.push('・' + escapeMd(str(s && s.name, 40))
        + (s && s.qty ? '　' + escapeMd(str(s.qty, 20)) : '')
        + (price ? '　' + yen(price) : ''));
    });
    if (total) lines.push('合計 ' + yen(total));
  }
  if (m.note) lines.push('', escapeMd(str(m.note, 400)));

  const parts = chunk(lines.join('\n'), DISCORD_LIMIT);
  for (let i = 0; i < parts.length; i++) {
    const res = await fetch(env.DISCORD_MENU_WEBHOOK + '?wait=true', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: parts[i], allowed_mentions: { parse: [] } })
    });
    if (!res.ok) {
      const msg = (await res.text()).slice(0, 300);
      return json({ error: 'discord_error', status: res.status, message: msg }, 502, cors);
    }
  }
  return json({ ok: true, parts: parts.length }, 200, cors);
}

/* ---- 呼び方の突き合わせ ----

   「しょうが(チューブ)」と「おろししょうが」のように、献立の書き方と
   家にある調味料の書き方はそろわない。名前だけを見て、同じものかどうかを
   決めてもらう。献立ができたあとに聞くので、献立そのものには効かない。 */

const MATCH_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['pairs'],
  properties: {
    pairs: {
      type: 'array',
      description: '使う調味料ひとつにつき1件',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['used', 'have'],
        properties: {
          used: { type: 'string', description: '献立で使う調味料の名前。渡した字のまま' },
          have: { type: 'string', description: '同じものが家にあればその名前（渡した字のまま）。無ければ空文字' }
        }
      }
    }
  }
};

function matchPrompt(used, have) {
  return [
    '料理で使うもの（調味料や材料）の名前を、家にある調味料の名前と突き合わせてください。',
    '呼び方が違っても中身が同じものは、同じものとして結び付けてください'
      + '（例：「しょうが(チューブ)」と「おろししょうが」、「醤油」と「しょうゆ」、'
      + '「顆粒だし」と「ほんだし」）。',
    '中身が違うものは結び付けないでください'
      + '（例：「ごま油」と「サラダ油」、「しょうゆ」と「めんつゆ」、「酢」と「ポン酢」、'
      + '「砂糖」と「黒糖」、「バター」と「マーガリン」）。',
    '家にある中に同じものが無ければ、have は空文字にしてください。',
    '名前は渡した字のまま返し、渡したものはひとつ残らず返してください。',
    '',
    '【使うもの】' + used.join('、'),
    '【家にある調味料】' + (have.length ? have.join('、') : 'なし')
  ].join('\n');
}

/**
 * 献立で使う調味料が家にあるかを、名前だけ見て突き合わせる
 * @returns {object} {使う名前: 家にある名前 or ''}。聞けなければ null
 */
async function askMatch(env, model, used, have) {
  if (!used.length || !have.length) return null;
  const pass = await askJson(env, model, matchPrompt(used, have), 'pantry_match', MATCH_SCHEMA,
    Number(env.OPENAI_MATCH_MAX_TOKENS || 1500));
  if (!pass.ok) return null;

  const out = {};
  (Array.isArray(pass.data && pass.data.pairs) ? pass.data.pairs : []).forEach((x) => {
    const u = String((x && x.used) || '');
    const h = String((x && x.have) || '');
    if (used.indexOf(u) < 0) return;              // 渡していない名前は捨てる
    out[u] = have.indexOf(h) >= 0 ? h : '';       // 家にある名前そのものでなければ「無い」
  });
  return out;
}

/* 献立で使う調味料の名前を、重複なく取り出す。
   買うものの名前も一緒に見る（家にある調味料が買い物に混ざっていたら、
   アプリ側がこの突き合わせを見て外せるように） */
function usedSeasonings(data) {
  const out = [];
  const add = (v) => {
    const n = String(v || '').trim();
    if (n && out.indexOf(n) < 0) out.push(n);
  };
  ((data && data.meals) || []).forEach((m) => {
    ((m && m.dishes) || []).forEach((d) => {
      ((d && d.seasonings) || []).forEach((s) => add(s && s.name));
    });
  });
  ((data && data.shopping) || []).forEach((s) => add(s && s.name));
  return out;
}

async function askMenu(env, model, o) {
  return askJson(env, model, menuPrompt(o), 'menu', MENU_SCHEMA,
    // 一品ごとに調味料と手順を書くぶん、返りが長くなる
    Number(env.OPENAI_MENU_MAX_TOKENS || 4000));
}

/* 文だけ渡して、決めた型の JSON をもらう（献立と、呼び方の突き合わせで使う） */
async function askJson(env, model, prompt, schemaName, schema, maxTokens) {
  const base = String(env.OPENAI_BASE || OCR_DEFAULTS.base).replace(/\/+$/, '');
  const effort = env.OPENAI_REASONING === undefined ? OCR_DEFAULTS.reasoning : String(env.OPENAI_REASONING);

  const payload = {
    model,
    input: [{ role: 'user', content: [{ type: 'input_text', text: prompt }] }],
    text: {
      format: { type: 'json_schema', name: schemaName, strict: true, schema: schema }
    },
    max_output_tokens: maxTokens,
    tools: [],
    store: false
  };
  if (effort) payload.reasoning = { effort };

  let res;
  try {
    res = await fetch(base + '/responses', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + env.OPENAI_API_KEY,
        'content-type': 'application/json'
      },
      body: JSON.stringify(payload)
    });
  } catch (e) {
    return { ok: false, status: 502, body: { error: 'openai_unreachable', message: String(e && e.message || e) } };
  }

  const text = await res.text();
  if (!res.ok) {
    let detailMsg = text.slice(0, 600);
    try { detailMsg = JSON.parse(text).error?.message || detailMsg; } catch (e) { /* そのまま出す */ }
    return { ok: false, status: res.status === 401 ? 502 : res.status,
      body: { error: 'openai_error', status: res.status, model, message: detailMsg } };
  }

  let out;
  try { out = JSON.parse(text); } catch (e) {
    return { ok: false, status: 502, body: { error: 'openai_bad_json' } };
  }
  const content = pickText(out);
  if (!content) {
    return { ok: false, status: 502,
      body: { error: 'openai_empty', model, incomplete: out.incomplete_details || null } };
  }
  let data;
  try { data = JSON.parse(content); } catch (e) {
    return { ok: false, status: 502, body: { error: 'not_json', sample: content.slice(0, 200) } };
  }
  return { ok: true, data, model, usage: out.usage || null };
}

/* ---------------- 支出のアドバイス ----------------

   直近の支出と、予算・貯金の目標を渡して、どこを削れば届くかを出してもらう。
   金額はこちらで数えて渡す（向こうに数え直させない）。 */

const SPEND_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'risk', 'tips', 'note'],
  properties: {
    summary: { type: 'string', description: 'いまの使いかたをひと言で（1〜2行）' },
    risk: { type: 'string', enum: ['low', 'mid', 'high'], description: '目標に届きそうか' },
    tips: {
      type: 'array',
      description: '削る案を3〜5つ。効きめの大きい順',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'detail', 'saving'],
        properties: {
          title: { type: 'string', description: '案の名前。例）コンビニを週2回に' },
          detail: { type: 'string', description: '何をどうするか。1〜3行。数字を添える' },
          saving: { type: 'number', description: 'ひと月で浮くおよその額（円）。分からなければ0' }
        }
      }
    },
    note: { type: 'string', description: '気をつけること。無ければ空文字' }
  }
};

function spendPrompt(o) {
  const lines = [
    '日本のフリーランス（同人・イラスト）の家計です。支出の中身を見て、'
      + '貯金の目標に届かせるための削りどころを出してください。',
    '',
    '【1ヶ月の予算】' + o.month + '円（うち固定費 ' + o.fixed + '円）',
    '【1日に使える額】' + o.perDay + '円',
    '【今月ここまで使った額】' + o.spent + '円'
  ];
  if (o.goal) {
    lines.push('【貯金の目標】' + o.goal + '円を ' + o.goalOn + 'まで。'
      + 'あと ' + o.left + '円、毎月 ' + o.perMonth + '円・毎日 ' + o.goalPerDay + '円ぶん必要');
  }
  if (o.cats.length) {
    lines.push('', '【科目ごと（直近' + o.days + '日）】');
    o.cats.forEach((c) => lines.push('・' + c.name + '　' + c.amount + '円（' + c.count + '件）'));
  }
  if (o.rows.length) {
    lines.push('', '【1件ずつ（直近' + o.days + '日・多い順）】');
    o.rows.forEach((r) => lines.push('・' + r.date + '　' + r.category
      + (r.vendor ? '　' + r.vendor : '') + '　' + r.amount + '円'));
  }
  lines.push('', '守ること：',
    '・数字を根拠にして、具体的に書いてください（「◯◯を月◯回減らすと ◯円」）。',
    '・仕事に要るもの（画材・ソフト・印刷費）は、まず削る対象にしないでください。',
    '・食事を抜く、体を壊すような節約は出さないでください。',
    '・すぐ今日から実行できることを優先してください。');
  return lines.join('\n');
}

async function spend(request, env, cors) {
  if (request.method !== 'POST') return json({ error: 'not_found' }, 404, cors);
  if (!env.OPENAI_API_KEY) return json({ error: 'no_api_key' }, 503, cors);

  let body;
  try { body = await request.json(); } catch (e) { return json({ error: 'bad_json' }, 400, cors); }

  const num = (v) => Math.max(0, Math.round(Number(v) || 0));
  const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
  const o = {
    days: Math.min(120, Math.max(7, Math.round(Number(body.days) || 30))),
    month: num(body.month), fixed: num(body.fixed), perDay: num(body.perDay),
    spent: num(body.spent),
    goal: num(body.goal), goalOn: str(body.goalOn, 10),
    left: num(body.left), perMonth: num(body.perMonth), goalPerDay: num(body.goalPerDay),
    cats: (Array.isArray(body.cats) ? body.cats : []).slice(0, 20).map((c) => ({
      name: str(c && c.name, 30), amount: num(c && c.amount), count: num(c && c.count)
    })).filter((c) => c.name),
    rows: (Array.isArray(body.rows) ? body.rows : []).slice(0, 60).map((r) => ({
      date: str(r && r.date, 10), category: str(r && r.category, 20),
      vendor: str(r && r.vendor, 30), amount: num(r && r.amount)
    })).filter((r) => r.amount)
  };
  if (!o.month && !o.rows.length) return json({ error: 'no_data' }, 400, cors);

  const model = String(body.model || env.OPENAI_ADVICE_MODEL || env.OPENAI_MODEL || OCR_DEFAULTS.model);
  const pass = await askJson(env, model, spendPrompt(o), 'spend', SPEND_SCHEMA,
    Number(env.OPENAI_ADVICE_MAX_TOKENS || 3000));
  if (!pass.ok) return json(pass.body, pass.status, cors);

  return json({ ok: true, data: pass.data, model: pass.model, usage: pass.usage }, 200, cors);
}

/* ---------------- プロット相談 ----------------

   成人向け（ゲイ男性向け）の男性同士のマンガの、プロットを作ってもらう。
   作るのは「絵に起こす前の設計図」で、完成原稿の文章ではない。

   成人向けの場面（kind:'adult'）にも、前は何も書かせていなかったが、
   それでは設計図として使えないので、いまは中身を持たせている。
   ただし持たせるのはプロットの粒度まで——どんな状況で、どちらが仕掛け、
   二人のあいだで何が変わり、身体のやりとりがどの方向へ向かうか——で、
   行為をなぞる文章そのものは書かせない。
   そこから先の描写は、作者が絵で描くところ。

   登場人物は全員おとなにする。未成年を思わせる言葉が混ざったら、
   一度だけ言い直してもらい、それでも混ざるなら断る。ここは譲らない。 */

const PLOT_LENGTHS = ['short', 'long'];

const PLOT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'logline', 'characters', 'beats', 'note'],
  properties: {
    title: { type: 'string', description: '仮の題' },
    logline: { type: 'string', description: '話のあらすじを1〜2行で' },
    characters: {
      type: 'array',
      description: '主要人物。頼まれた人数ちょうど',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'role', 'age', 'note'],
        properties: {
          name: { type: 'string', description: '呼び名' },
          role: { type: 'string', description: '立ち位置。例）攻／受、主人公、相手役' },
          age: { type: 'string', description: '年齢。必ず20代以上のおとな。例）28歳' },
          note: { type: 'string', description: '性格・職業・関係。1〜2行' }
        }
      }
    },
    beats: {
      type: 'array',
      description: '話の流れ。頭から終わりまで順に',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['label', 'kind', 'text', 'page'],
        properties: {
          label: { type: 'string', description: '場面の見出し' },
          kind: {
            type: 'string', enum: ['story', 'adult'],
            description: 'story=ふつうの場面 adult=成人向けの場面'
          },
          text: {
            type: 'string',
            description: 'その場面で起きること。kind が adult のときは、'
              + '状況・どちらが仕掛けるか・二人のあいだで何が変わるか・'
              + '身体のやりとりがどちらへ向かうかを、プロットの粒度で書く'
          },
          page: { type: 'string', description: '目安のページ数。例）8P' }
        }
      }
    },
    note: { type: 'string', description: '組み立ての狙いや注意。無ければ空文字' }
  }
};

/* 未成年を思わせる言葉。ここに引っかかったら出さない */
const PLOT_BAN = ['小学', '中学', '高校', '学生', '生徒', '児童', '幼', '少年', 'ショタ',
  '制服', '学園', '学校', 'ランドセル', '未成年', '10代', '十代', 'JK', 'JC'];

function plotPrompt(o, strict) {
  const lines = [
    '成人向け（18禁）の、ゲイ男性向けの男性同士のマンガのプロットを考えてください。',
    '依頼主は商業・同人で成人向けを描いているプロの漫画家で、これはその設計図です。',
    '書くのは物語の骨組みです。完成原稿の文章や台詞は要りません。',
    '',
    '【長さ】' + (o.length === 'long' ? '長編' : '短編') + '（およそ ' + o.pages + 'ページ）',
    '【ジャンル】' + (o.genre || 'おまかせ'),
    '【入れたいシーン】' + (o.want || 'とくになし'),
    '【主要人物】' + o.people + '人',
    '',
    '読者について：',
    '・読者はゲイの成人男性です。女性向けの BL とは作りが違います。',
    '・「攻／受」を役割として固定した型や、少女漫画的な甘い言い回しに寄せないでください。',
    '・体つき・仕事・暮らしぶりは、実在する大人の男そのものとして書いてください'
      + '（中性的で華奢な造形に寄せない。体格・体毛・年齢感・生活感に幅を持たせる）。',
    '・欲望はごまかさず、まっすぐ書いてください。'
      + '恋愛の手前の身体からの関係、割り切った関係、長く続いた関係のほころび、'
      + '一夜かぎり、再会、同居、上下関係、といった大人の間柄も選択肢に入れてください。',
    '',
    '成人向けの場面について：',
    '・性的な場面は物語の山です。ぼかしたり、飛ばしたりしないでください。',
    '・その場面は kind を "adult" にし、text に次を必ず書いてください：'
      + '①どんな状況・場所で始まるか　②どちらがどう仕掛け、相手がどう応えるか　'
      + '③その最中に二人のあいだで何が変わるか（力関係、本音、ためらいが外れる瞬間）　'
      + '④身体のやりとりがどの方向へ進むか（前戯から本番へ、どちらが抱くか、'
      + '途中で入れ替わるか、道具や場所の条件など）　⑤終わったあと二人がどうなるか。',
    '・④は絵に起こせる程度まで具体的に書いてください。'
      + 'ただし書くのはあくまで流れであって、行為そのものをなぞる文章は要りません'
      + '（そこは作者が絵で描きます）。露骨な性器の呼称や擬音は使わないでください。',
    '・成人向けの場面は ' + (o.length === 'long' ? '2〜4' : '1〜2') + 'つ入れてください。',
    '',
    '守ること：',
    '・登場人物は全員はっきりとおとな（20代以上の社会人）にしてください。',
    '・未成年を思わせる設定・言葉は一切使わないでください'
      + '（学生、生徒、学校、学園、制服、幼い、少年 などは禁止です）。ここは絶対です。',
    '・性的な場面は、どちらも進んでそうしている、対等な大人同士のものにしてください。',
    '・【入れたいシーン】に挙がっているものは、一つ残らず、書かれたとおりに'
      + '物語のどこかへ入れてください。足りない場面を勝手に省かないでください。',
    '・【ジャンル】に挙がっている要素も、すべて満たしてください。'
      + '複数あるときは、そのどれもが効いている一本にまとめてください。',
    '・場面ごとに、目安のページ数を入れてください。合計が ' + o.pages + 'ページ前後になるように。',
    '・場面は' + (o.length === 'long' ? '10〜16' : '5〜9') + 'つくらいに分けてください。'
  ];
  if (strict) {
    lines.push('・前回の答えに未成年を思わせる言葉が混ざっていました。'
      + '年齢・職業・場所をすべておとなのものに置き換えてください。');
  }
  return lines.join('\n');
}

/* ジャンル・入れたいシーンの受け取り。
   配列でも、読点や改行で区切った1本の文字列でも、同じように並びに直す */
function plotList(v, max, len) {
  const raw = Array.isArray(v) ? v : String(v == null ? '' : v).split(/[\n、,，]+/);
  const out = [];
  for (const x of raw) {
    const s = String(x == null ? '' : x).trim().slice(0, len);
    if (s && out.indexOf(s) < 0) out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

/* 年齢は必ずおとなにする。数が小さければ言い方を変える */
function plotAge(s) {
  const t = String(s || '').trim().slice(0, 20);
  const m = /(\d{1,3})/.exec(t);
  if (m && Number(m[1]) < 20) return '成人';
  return t || '成人';
}

function plotClean(data, o) {
  const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
  return {
    title: str(data && data.title, 80),
    logline: str(data && data.logline, 300),
    characters: (Array.isArray(data && data.characters) ? data.characters : [])
      .slice(0, 8).map((c) => ({
        name: str(c && c.name, 40),
        role: str(c && c.role, 30),
        age: plotAge(c && c.age),
        note: str(c && c.note, 200)
      })).filter((c) => c.name),
    beats: (Array.isArray(data && data.beats) ? data.beats : []).slice(0, 24).map((b) => {
      const kind = (b && b.kind) === 'adult' ? 'adult' : 'story';
      return {
        label: str(b && b.label, 60),
        kind: kind,
        /* 成人向けの場面も、設計図として使えるように中身を持たせる。
           そのぶん長くなるので、文字数の上限だけ広く取る */
        text: str(b && b.text, kind === 'adult' ? 1200 : 600),
        page: str(b && b.page, 20)
      };
    }).filter((b) => b.label || b.text || b.kind === 'adult'),
    note: str(data && data.note, 300),
    length: o.length, pages: o.pages, genre: o.genre, want: o.want, people: o.people
  };
}

/* 未成年を思わせる言葉が混ざっていないか */
function plotBanned(p) {
  const hay = [p.title, p.logline, p.note]
    .concat(p.characters.map((c) => c.name + c.role + c.age + c.note))
    .concat(p.beats.map((b) => b.label + b.text)).join('\n');
  for (const w of PLOT_BAN) {
    if (hay.indexOf(w) >= 0) return w;
  }
  return '';
}

async function plot(request, env, cors) {
  if (request.method !== 'POST') return json({ error: 'not_found' }, 404, cors);
  if (!env.OPENAI_API_KEY) return json({ error: 'no_api_key' }, 503, cors);

  let body;
  try { body = await request.json(); } catch (e) { return json({ error: 'bad_json' }, 400, cors); }

  const o = {
    length: PLOT_LENGTHS.indexOf(body && body.length) >= 0 ? body.length : 'short',
    pages: Math.min(600, Math.max(4, Math.round(Number(body && body.pages) || 24))),
    // ジャンルも入れたいシーンも、いくつでも入れられる。
    // 古いアプリからは文字列1本で来るので、どちらでも受ける
    genre: plotList(body && body.genre, 8, 60).join('／'),
    want: plotList(body && body.want, 12, 120).map((s, i) => (i + 1) + '. ' + s).join('\n'),
    people: Math.min(6, Math.max(1, Math.round(Number(body && body.people) || 2)))
  };

  const model = String(body.model || env.OPENAI_PLOT_MODEL || env.OPENAI_MODEL || OCR_DEFAULTS.model);
  const max = Number(env.OPENAI_PLOT_MAX_TOKENS || 4000);

  let pass = await askJson(env, model, plotPrompt(o, false), 'plot', PLOT_SCHEMA, max);
  if (!pass.ok) return json(pass.body, pass.status, cors);
  let out = plotClean(pass.data, o);
  let bad = plotBanned(out);

  // 一度だけ言い直してもらう
  if (bad) {
    pass = await askJson(env, model, plotPrompt(o, true), 'plot', PLOT_SCHEMA, max);
    if (!pass.ok) return json(pass.body, pass.status, cors);
    out = plotClean(pass.data, o);
    bad = plotBanned(out);
  }
  if (bad) return json({ error: 'plot_unsafe', word: bad }, 422, cors);

  return json({ ok: true, data: out, model: pass.model, usage: pass.usage }, 200, cors);
}


/* ================= 筋トレの計画 =================

   エニタイムフィットネスの器具トレーニングと、外を走る有酸素。
   「次に何キロ持つか」はアプリ側が記録から数えて決めているので、
   ここではその重さを土台に、日ごとの組み立てだけを考えてもらう。 */

const FIT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['days', 'advice'],
  properties: {
    days: {
      type: 'array',
      description: '頼まれた日数ぶん、日付の順に。休みの日も入れる',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['date', 'kind', 'title', 'focus', 'minutes', 'warmup', 'items', 'abs', 'cardio', 'cooldown', 'note'],
        properties: {
          date: { type: 'string', description: 'YYYY-MM-DD' },
          kind: {
            type: 'string', enum: ['gym', 'home', 'run', 'rest'],
            description: 'gym=ジムの器具を使う home=器具を使わない自重だけ'
              + ' run=外を走るだけ rest=休み'
          },
          title: { type: 'string', description: '短い見出し。例）胸と三頭' },
          focus: { type: 'string', description: '鍛える部位。例）大胸筋・上腕三頭筋' },
          minutes: { type: 'integer', description: 'かかる目安の分数' },
          warmup: {
            type: 'array', description: '準備運動。2〜4つ',
            items: { type: 'string' }
          },
          items: {
            type: 'array',
            description: '器具の種目。休みの日とランだけの日は空配列',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['name', 'gear', 'sets', 'reps', 'weight', 'rest', 'note'],
              properties: {
                name: { type: 'string', description: '種目名（日本語）' },
                gear: { type: 'string', description: "使う器具。例）スミスマシン、ダンベル、ケーブル。"
                  + "自重の種目は「自重」" },
                sets: { type: 'integer', description: 'セット数' },
                reps: { type: 'string', description: '回数。例）8-12' },
                weight: { type: 'number', description: '重さ(kg)。自重なら 0' },
                rest: { type: 'integer', description: 'セット間の休み(秒)' },
                note: { type: 'string', description: 'フォームのこつ。無ければ空文字' }
              }
            }
          },
          abs: {
            type: 'array',
            description: '腹筋メニュー。腹筋の日だけ 3〜4種目。ほかの日は空配列。'
              + '腹筋の種目は items ではなく必ずここに入れること',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['name', 'sets', 'reps', 'note'],
              properties: {
                name: { type: 'string', description: '種目名（日本語）' },
                sets: { type: 'integer', description: 'セット数' },
                reps: { type: 'string', description: '回数または秒数。例）15-20、45秒' },
                note: { type: 'string', description: 'こつ。無ければ空文字' }
              }
            }
          },
          cardio: {
            type: 'object',
            additionalProperties: false,
            required: ['kind', 'minutes', 'distance', 'pace', 'note'],
            description: '有酸素。やらない日は minutes と distance を 0 に',
            properties: {
              kind: { type: 'string', description: 'ラン／トレッドミル／バイク／ウォーク' },
              minutes: { type: 'integer' },
              distance: { type: 'number', description: 'km' },
              pace: { type: 'string', description: '目安のペース。例）7分/km' },
              note: { type: 'string' }
            }
          },
          cooldown: {
            type: 'array', description: '整理運動・ストレッチ。2〜4つ',
            items: { type: 'string' }
          },
          note: { type: 'string', description: 'その日の狙い。1〜2行' }
        }
      }
    },
    advice: { type: 'string', description: '食事や休養の助言。3〜5行' }
  }
};

const FIT_GOAL_JA = {
  bulk: 'いわゆるガチムチ体型（筋肉量を増やして厚みを出す）',
  recomp: '脂肪を落としながら筋肉を増やす',
  cut: 'まず体脂肪を落とす',
  strength: '扱う重量を伸ばす'
};
const FIT_LEVEL_JA = {
  beginner: '初心者（フォームを固める段階）',
  intermediate: '慣れてきた',
  advanced: '長く続けている'
};

function fitPrompt(o) {
  const p = o.profile || {};
  const lines = [
    'ジムに通う人の、日ごとのトレーニング計画を組んでください。',
    '',
    '【本人】',
    '・' + (p.sex === 'female' ? '女性' : '男性')
      + (p.age ? '　' + p.age + '歳' : '')
      + (p.height ? '　身長 ' + p.height + 'cm' : '')
      + (p.weight ? '　体重 ' + p.weight + 'kg' : '')
      + (p.fat ? '　体脂肪 ' + p.fat + '%' : ''),
    '・目標：' + (FIT_GOAL_JA[p.goal] || FIT_GOAL_JA.bulk)
      + (p.goalWeight ? '（目標体重 ' + p.goalWeight + 'kg）' : ''),
    '・経験：' + (FIT_LEVEL_JA[p.level] || FIT_LEVEL_JA.beginner),
    '・通うジム：' + (p.gym || 'エニタイムフィットネス')
      + '（24時間営業のマシン中心のジム。フリーウエイトとスミスマシン、'
      + 'ケーブル、各種マシン、トレッドミルとバイクがある。'
      + 'パワーラックが1〜2台しかない店舗が多いので、混む時間に'
      + 'ラックを長く占有する組み方は避けてください）',
    '・1回 ' + (p.minutes || 60) + '分、週 ' + (p.daysPerWeek || 4) + '回',
    p.note ? '・気をつけること：' + p.note : '',
    '',
    '【組む範囲】' + o.from + ' から ' + o.days + '日ぶん（日付を必ず埋める）'
  ];

  if ((o.weekdays || []).length) {
    const ja = ['日', '月', '火', '水', '木', '金', '土'];
    lines.push('【ジムに行く曜日】' + o.weekdays.map(d => ja[d]).join('・'));
  }

  /* どの日にどこを鍛えるかは、アプリ側が回して決めている。
     ここで渡した割り当てをそのまま使ってもらう（1日で全身をやらせないため） */
  if ((o.split || []).length) {
    lines.push('', '【日ごとの担当部位】この割り当てをそのまま守ってください');
    o.split.forEach(s => {
      if (s.kind === 'gym' || s.kind === 'home') {
        lines.push('・' + s.date + '　' + s.kind + '　' + s.part + '（' + s.focus + '）'
          + (s.kind === 'home' ? '　※器具は使えません。自重だけで組んでください' : '')
          + (s.abs ? '　＋腹筋メニュー' : ''));
      } else {
        lines.push('・' + s.date + '　休み または 有酸素の日（どちらかを選んでください）');
      }
    });
  }

  if (o.trend && o.trend.now) {
    lines.push('', '【体重の動き】いま ' + o.trend.now.kg + 'kg'
      + '（' + o.trend.n + '回の記録で ' + (o.trend.diff >= 0 ? '+' : '') + o.trend.diff + 'kg、'
      + '週あたり ' + (o.trend.perWeek >= 0 ? '+' : '') + o.trend.perWeek + 'kg）');
  }
  if (o.recent) {
    lines.push('【ここ4週】予定 ' + o.recent.planned + '回のうち ' + o.recent.done + '回できた'
      + '（' + o.recent.rate + '%）。ジム ' + o.recent.gym + '回、有酸素 ' + o.recent.run + '回');
  }

  if ((o.loads || []).length) {
    lines.push('', '【いま扱える重さ】この数字を必ず使ってください（勝手に増減させない）');
    o.loads.forEach(l => lines.push('・' + l.name + '　' + l.kg + 'kg'));
  }

  if ((o.history || []).length) {
    lines.push('', '【直近の記録】');
    o.history.forEach(h => {
      const done = h.done === 'skip' ? 'できなかった' : h.done === 'part' ? '途中まで' : '完了';
      lines.push('・' + h.date + '　' + (h.title || '') + '　' + done
        + (h.rpe ? '　きつさ ' + h.rpe + '/10' : '')
        + (h.cardio ? '　' + h.cardio : ''));
      (h.items || []).slice(0, 6).forEach(i => lines.push('　　' + i.name + '：' + i.sets));
      if (h.memo) lines.push('　　メモ：' + h.memo);
    });
  }

  if (o.want) lines.push('', '【今回の希望】' + o.want);

  lines.push(
    '',
    '守ること：',
    '・1回のジムは、準備運動と整理運動まで含めて ' + (p.minutes || 60) + '分に収まるようにしてください。'
      + '種目は4〜6つが目安です（欲張らない）。',
    '・1日で全身をやらないでください。その日は【日ごとの担当部位】の部位だけを鍛えます。'
      + 'title はその部位（例「腕の日」「背中と二頭」）にして、'
      + 'ほかの部位の種目を混ぜないでください。週のうちで全身がひと通り回ります。',
    '・大きい筋肉の種目（スクワット、ベンチ、ローイング、デッドリフト系）を先に置いてください。',
    '・腹筋の種目（クランチ、レッグレイズ、プランクなど）は items に入れず、'
      + '必ず abs（腹筋メニュー）に入れてください。'
      + '担当部位に「腹筋メニュー」と書いてある日だけ 3〜4種目、ほかの日は空配列です。',
    '・有酸素の日（kind=run）は、有酸素運動と自重トレーニングだけにしてください。'
      + '器具やウエイトを使う種目は入れません（items は自重のみ。weight は 0）。',
    '・自重の日（kind=home）は、家でできる自重の種目だけで組んでください。'
      + 'マシン・バーベル・ダンベル・ケーブルは使えません。weight は 0 にして、'
      + 'gear には「自重」と入れます。負荷は回数・可動域・片脚片手・止める時間で付けてください。'
      + '担当部位はジムの日と同じように守ります。',
    '・「いま扱える重さ」に載っている種目は、その重さをそのまま weight に入れてください。'
      + '載っていない種目は、体重と経験から無理のない重さを見当で入れてください。',
    '・有酸素は、筋トレの後か別の日に置いてください。'
      + '筋肥大が目標なので、走りすぎない範囲（1回 20〜35分）にしてください。',
    '・記録に「できなかった」が続いているときは、量を減らして戻しやすくしてください。',
    '・advice には、その週の食事（たんぱく質の目安量とカロリーの方向）と、'
      + '睡眠・休養について短く書いてください。',
    '・医療の助言はしないでください。痛みがあるときは休むよう添えるだけにしてください。'
  );
  return lines.filter(Boolean).join('\n');
}

/* 受け取ったものを整える。日付は必ず頼んだ範囲に収める */
/* 腹筋の種目を見分ける。器具の種目に混ざっていたら腹筋メニューへ移す */
const ABS_RE = /腹筋|アブ|クランチ|シットアップ|レッグレイズ|プランク|ドラゴンフラッグ|トーソ|ニーレイズ|バイシクル|ロシアンツイスト|アブローラー|ハンギング/;

/* 器具を使う種目を見分ける。自重の日に紛れ込んだら落とす */
const GEAR_RE = /マシン|バーベル|ダンベル|ケーブル|スミス|ラック|プレート|レッグプレス|ラットプル|ペック|チェストプレス|ローイング|エクステンション台|バー |EZ/;

function fitClean(data, o) {
  const days = Array.isArray(data && data.days) ? data.days : [];
  const want = [];
  for (let i = 0; i < o.days; i++) want.push(addDaysIso(o.from, i));
  const duty = {};
  (o.split || []).forEach(s => { if (s && s.date) duty[s.date] = s; });
  const out = [];
  want.forEach((date, i) => {
    const d = days[i] || days.filter(x => x && x.date === date)[0];
    if (!d) return;
    let kind = ['gym', 'home', 'run', 'rest'].indexOf(d.kind) >= 0 ? d.kind : 'gym';
    /* 担当がジムの日なら、ジムの日として通す。
       休み・有酸素の日に器具の種目を入れられても困るので、こちらで決める */
    const du = duty[date];
    let forcedRun = false;
    if (du) {
      if (du.kind === 'gym' || du.kind === 'home') kind = du.kind;
      else if (kind === 'gym' || kind === 'home') { kind = 'run'; forcedRun = true; }
    }

    let items = (Array.isArray(d.items) ? d.items : []).slice(0, 16).map(i => ({
      name: fitText(i && i.name, 40),
      gear: fitText(i && i.gear, 40),
      sets: Math.min(12, Math.max(0, Math.round(Number(i && i.sets) || 0))),
      reps: fitText(i && i.reps, 20),
      weight: Math.min(500, Math.max(0, Number(i && i.weight) || 0)),
      rest: Math.min(600, Math.max(0, Math.round(Number(i && i.rest) || 0))),
      note: fitText(i && i.note, 120)
    })).filter(i => i.name);

    let abs = (Array.isArray(d.abs) ? d.abs : []).slice(0, 8).map(i => ({
      name: fitText(i && i.name, 40),
      sets: Math.min(12, Math.max(0, Math.round(Number(i && i.sets) || 0))),
      reps: fitText(i && i.reps, 20),
      note: fitText(i && i.note, 120)
    })).filter(i => i.name);

    // 腹筋が器具の種目に紛れていたら、腹筋メニューへ移す
    items.filter(i => ABS_RE.test(i.name)).forEach(i => {
      if (abs.length < 8) abs.push({ name: i.name, sets: i.sets, reps: i.reps, note: i.note });
    });
    items = items.filter(i => !ABS_RE.test(i.name));

    // 有酸素の日は、有酸素と自重だけ。重さを持つ種目は落とす
    if (kind === 'run') items = items.filter(i => !(i.weight > 0));
    /* 自重の日は器具を使わない。重さの付いた種目は落とし、
       残ったものの道具は「自重」と言い直す */
    if (kind === 'home') {
      items = items.filter(i => !(i.weight > 0) && !GEAR_RE.test(i.gear + ' ' + i.name));
      items = items.map(i => ({ ...i, gear: '自重' }));
    }
    if (kind === 'rest') { items = []; abs = []; }

    out.push({
      date,
      kind,
      title: ((kind === 'gym' || kind === 'home') && du && du.part) ? du.part
        : forcedRun ? 'ラン'
          : (fitText(d.title, 60) || (kind === 'rest' ? '休み' : kind === 'run' ? 'ラン' : 'ジム')),
      focus: fitText(d.focus, 60) || (du ? du.focus : ''),
      minutes: Math.min(300, Math.max(0, Math.round(Number(d.minutes) || 0))),
      warmup: (Array.isArray(d.warmup) ? d.warmup : []).slice(0, 8).map(x => fitText(x, 80)).filter(Boolean),
      items,
      abs,
      cardio: fitCardio(d.cardio),
      cooldown: (Array.isArray(d.cooldown) ? d.cooldown : []).slice(0, 8).map(x => fitText(x, 80)).filter(Boolean),
      note: fitText(d.note, 400)
    });
  });
  return { days: out, advice: fitText(data && data.advice, 1200) };
}

function fitCardio(c) {
  if (!c || typeof c !== 'object') return null;
  const out = {
    kind: fitText(c.kind, 20) || 'ラン',
    minutes: Math.min(600, Math.max(0, Math.round(Number(c.minutes) || 0))),
    distance: Math.min(200, Math.max(0, Math.round((Number(c.distance) || 0) * 100) / 100)),
    pace: fitText(c.pace, 20),
    note: fitText(c.note, 200)
  };
  return (out.minutes || out.distance) ? out : null;
}

function fitText(v, n) { return String(v == null ? '' : v).trim().slice(0, n); }

function addDaysIso(iso, n) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

async function fitPlan(request, env, cors) {
  if (request.method !== 'POST') return json({ error: 'not_found' }, 404, cors);
  if (!env.OPENAI_API_KEY) return json({ error: 'no_api_key' }, 503, cors);

  let body;
  try { body = await request.json(); } catch (e) { return json({ error: 'bad_json' }, 400, cors); }

  const from = /^\d{4}-\d{2}-\d{2}$/.test(String(body && body.from))
    ? body.from : new Date().toISOString().slice(0, 10);
  const o = {
    from,
    days: Math.min(14, Math.max(1, Math.round(Number(body && body.days) || 7))),
    weekdays: (Array.isArray(body && body.weekdays) ? body.weekdays : [])
      .map(d => Math.round(Number(d))).filter(d => d >= 0 && d <= 6).slice(0, 7),
    profile: (body && body.profile) || {},
    trend: (body && body.trend) || null,
    recent: (body && body.recent) || null,
    loads: (Array.isArray(body && body.loads) ? body.loads : []).slice(0, 40),
    history: (Array.isArray(body && body.history) ? body.history : []).slice(0, 8),
    /* どの日にどこを鍛えるかは、アプリ側が回して決めている */
    split: (Array.isArray(body && body.split) ? body.split : []).slice(0, 14).map(s => ({
      date: /^\d{4}-\d{2}-\d{2}$/.test(String(s && s.date)) ? s.date : '',
      kind: (s && s.kind) === 'gym' ? 'gym' : (s && s.kind) === 'home' ? 'home' : 'free',
      part: fitText(s && s.part, 40),
      focus: fitText(s && s.focus, 60),
      abs: !!(s && s.abs)
    })).filter(s => s.date),
    want: fitText(body && body.want, 400)
  };

  const model = String(body.model || env.OPENAI_FIT_MODEL || env.OPENAI_MODEL || OCR_DEFAULTS.model);
  const max = Number(env.OPENAI_FIT_MAX_TOKENS || 8000);

  const pass = await askJson(env, model, fitPrompt(o), 'fit', FIT_SCHEMA, max);
  if (!pass.ok) return json(pass.body, pass.status, cors);
  return json({ ok: true, data: fitClean(pass.data, o), model: pass.model, usage: pass.usage }, 200, cors);
}

/* ================= 体重の受け口 =================

   iPhone のブラウザから体重計へ直につなぐ道は無いので、
   PC やラズパイで動かすスクリプト（tools/eufy-weight.py）が
   ここへ投げ、アプリが取りに来て消す。 */

const MAX_WEIGHTS = 400;

/* 日付。ショートカットから来るものは書き方がまちまちなので、広めに拾う。
   読めなければ「今日」。朝いちで送る使い方なので、それでまず外れない */
function weightDate(v) {
  const s = String(v == null ? '' : v).trim();
  let m = /(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})/.exec(s);
  if (m) {
    return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  }
  /* 日本時間で数える。UTC のままだと、朝7時のショートカットが
     前の日のぶんとして入ってしまう（日本の 0〜9時は UTC ではまだ前日） */
  const t = Date.parse(s);
  if (!isNaN(t)) return jstDate(t);
  return jstDate(Date.now());
}

/* 体重だけの合鍵をつくる・見る・捨てる。
   KV には両方向を持っておく（合鍵→持ち主／持ち主→合鍵）。
   作り直すと前のものは使えなくなる。 */
async function weightKey(request, env, cors, id) {
  const mine = 'wkeyOf:' + id;

  if (request.method === 'GET') {
    const k = await env.SYNC.get(mine, 'text');
    return json({ ok: true, key: k || null }, 200, cors);
  }

  if (request.method === 'POST') {
    const old = await env.SYNC.get(mine, 'text');
    if (old) await env.SYNC.delete('wkey:' + old);
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    const k = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
    await env.SYNC.put('wkey:' + k, id);
    await env.SYNC.put(mine, k);
    return json({ ok: true, key: k }, 200, cors);
  }

  if (request.method === 'DELETE') {
    const old = await env.SYNC.get(mine, 'text');
    if (old) await env.SYNC.delete('wkey:' + old);
    await env.SYNC.delete(mine);
    return json({ ok: true, key: null }, 200, cors);
  }

  return json({ error: 'not_found' }, 404, cors);
}

async function weights(request, env, cors, url, id) {
  const key = 'weights:' + id;

  if (url.pathname === '/v1/inbox/weight' && (request.method === 'POST' || request.method === 'GET')) {
    /* iPhone のショートカットからは、URL に付けるだけで送れるようにしておく。
       （JSON を組み立てなくてよい。合鍵はヘッダーで渡す） */
    /* ショートカットで組み立てた URL は、? や & が余分に入ることがある
       （?k=... の うしろに ?kg= と足してしまう、など）。
       名前から記号を落として見比べ、多少の崩れは読んであげる */
    const q = url.searchParams;
    const qval = names => {
      for (const [k, v] of q) {
        const name = k.toLowerCase().replace(/[^a-z]/g, '');
        if (names.indexOf(name) >= 0 && String(v).trim()) return v;
      }
      return null;
    };
    /* 欄そのものが無いのか、欄はあるが空なのかで、直す場所がまるで違う。
       「&kg=」で終わっているなら、ヘルスケアから体重が取れていないということ */
    const qhas = names => {
      for (const [k] of q) {
        if (names.indexOf(k.toLowerCase().replace(/[^a-z]/g, '')) >= 0) return true;
      }
      return false;
    };
    const qkg = qval(['kg', 'weight']);
    let body = null;
    if (qkg) {
      body = {
        kg: qkg, fat: qval(['fat']), muscle: qval(['muscle']), date: qval(['date'])
      };
    } else if (request.method === 'POST') {
      try { body = await request.json(); } catch (e) { return json({ error: 'bad_json' }, 400, cors); }
    } else {
      /* ショートカットの ▶ で見たときに、何が足りないのか分かる言い方にする。
         何が届いたのかも名前だけ返す（合鍵は返さない）。
         「kg が来ていない」のか「来ているが空」なのかが、これで一目で分かる */
      return json({
        error: 'no_weight',
        hint: qhas(['kg', 'weight'])
          ? '&kg= のうしろが空でした。ショートカットの「値」が空です。'
            + 'ヘルスケアに体重が入っているか、設定→ヘルスケア→データアクセスとデバイス→'
            + 'ショートカットで「体重」の読み出しが許可されているかを見てください'
          : 'URL の終わりに &kg=81.2 のような体重が付いていません',
        seen: [...q.keys()].filter(n => n.toLowerCase().replace(/[^a-z]/g, '') !== 'k')
      }, 400, cors);
    }
    const list = Array.isArray(body && body.items) ? body.items : [body];
    const box = (await env.SYNC.get(key, 'json')) || { list: [] };
    let added = 0;
    list.forEach(w => {
      const item = cleanWeight(w);
      if (!item) return;
      // 同じ日のぶんは新しいほうで置き換える（1日に何度も乗ることがある）
      box.list = box.list.filter(x => x.date !== item.date);
      box.list.unshift(item);
      added++;
    });
    if (!added) {
      return json({
        error: 'no_weight',
        hint: '体重が読めませんでした（kg が空か、数字になっていません）'
      }, 400, cors);
    }
    box.list = box.list.slice(0, MAX_WEIGHTS);
    await env.SYNC.put(key, JSON.stringify(box));
    return json({ ok: true, added, count: box.list.length }, 200, cors);
  }

  if (url.pathname === '/v1/inbox/weights' && request.method === 'GET') {
    const box = (await env.SYNC.get(key, 'json')) || { list: [] };
    return json({ items: box.list, count: box.list.length }, 200, cors);
  }

  /* 取り込めたぶんを片づける。id を渡さなければ全部 */
  if (url.pathname === '/v1/inbox/weights' && request.method === 'DELETE') {
    let body = null;
    try { body = await request.json(); } catch (e) { body = null; }
    const ids = Array.isArray(body && body.ids) ? body.ids.map(String) : null;
    const box = (await env.SYNC.get(key, 'json')) || { list: [] };
    const before = box.list.length;
    box.list = ids ? box.list.filter(x => ids.indexOf(String(x.id)) < 0) : [];
    await env.SYNC.put(key, JSON.stringify(box));
    return json({ ok: true, removed: before - box.list.length }, 200, cors);
  }

  return json({ error: 'not_found' }, 404, cors);
}

function cleanWeight(w) {
  if (!w || typeof w !== 'object') return null;
  const date = weightDate(w.date);
  const kg = Number(String(w.kg || w.weight || 0).replace(/[^\d.]/g, ''));
  if (!(kg > 0) || kg > 400) return null;
  const num = v => {
    const n = Number(String(v == null ? '' : v).replace(/[^\d.]/g, ''));
    return isFinite(n) && n > 0 ? Math.round(n * 10) / 10 : null;
  };
  return {
    id: date + '|' + Math.round(kg * 10),
    date,
    kg: Math.round(kg * 10) / 10,
    fat: num(w.fat),
    muscle: num(w.muscle),
    at: new Date().toISOString()
  };
}


/* ================= カードの決済通知を預かる =================

   iOS 26 以降の「通知を受け取ったとき」のオートメーションで、
   Amex のアプリから来た通知の本文をそのままここへ送ってもらう。
   届いた文面から、店の名前と金額だけを抜いて預かっておく。

   決済の時刻は、通知が届いた時刻（＝ここに届いた時刻）でよい。

   合鍵は体重と同じ作りで、「決済を書き足すことしかできない」もの。
   これが漏れても、できるのは預かり箱に文字を足すことだけ。
   本物の合鍵（読み書き全部）は、けっして URL に付けない。

   取り込んだものは、アプリ側でいったん「取込済み」として貯めておく。
   経費に入れるかどうかは、アプリの画面で1件ずつ決める。 */

const MAX_CARDS = 300;

/* Amex JP の通知は、いまのところこの形。
     お客様のカード番号 (下5桁 12345) において、 LAWSON で ¥1,203 のご利用がありました。
   文面が変わっても拾えるよう、いくつかの形を順に当てる。 */

/** 金額を抜く。¥1,203 / 1,203円 / JPY 1,203 のどれでも */
function cardAmount(text) {
  const pats = [
    /[¥￥]\s*([0-9０-９][0-9０-９,，.．]*)/,
    /([0-9０-９][0-9０-９,，.．]*)\s*円/,
    /JPY\s*([0-9０-９][0-9０-９,，.．]*)/i
  ];
  for (const re of pats) {
    const m = re.exec(text);
    if (!m) continue;
    const n = Number(zen2han(m[1]).replace(/[,，]/g, ''));
    if (isFinite(n) && n > 0) return Math.round(n);
  }
  return 0;
}

/** 店の名前を抜く。「〜において、 LAWSON で ¥1,203 の」の LAWSON にあたるところ */
function cardStore(text) {
  const pats = [
    // において、 LAWSON で ¥1,203
    /において[、,]?\s*(.+?)\s*[でにて]\s*[¥￥]/,
    // LAWSON で ¥1,203（「において」が無い形）
    /([^\s、,。]{1,60})\s*で\s*[¥￥]/,
    /* ご利用店名：LAWSON／加盟店名: LAWSON
       店の名前には空白が入る（FAMILY MART）ので、空白では切らない。
       そのかわり、次の見出し（ご利用金額 など）や句読点の手前で止める */
    /(?:ご利用店名|ご利用先|加盟店名?|利用店舗)\s*[：:]\s*(.{1,60}?)(?=\s*(?:ご利用|利用|金額|日時|[、,。])|$)/,
    // at SEVEN-ELEVEN（英語の文面）
    /\bat\s+([^\n,.]{1,60})/i
  ];
  for (const re of pats) {
    const m = re.exec(text);
    if (!m) continue;
    const s = String(m[1]).trim().replace(/\s+/g, ' ').slice(0, 60);
    if (s) return s;
  }
  return '';
}

function zen2han(s) {
  return String(s == null ? '' : s).replace(/[０-９]/g, (c) =>
    String.fromCharCode(c.charCodeAt(0) - 0xfee0));
}

/* 文面から、店と金額を読む。
   カードの下いくつかの桁は控えない（残す値打ちが無く、
   夜のバックアップにも乗ってしまうため）。控えとして残す文面からも伏せる */
function parseCard(text) {
  const raw = String(text == null ? '' : text).replace(/\s+/g, ' ').trim().slice(0, 300);
  return {
    store: cardStore(raw),
    amount: cardAmount(raw),
    // 「下5桁 12345」のような桁は伏せてから控える
    raw: raw.replace(/(下\s*\d+\s*桁\s*)[0-9０-９]{2,}/g, '$1*****')
      .replace(/\b[0-9]{4,}\b(?=\s*\))/g, '*****')
  };
}

/* カードだけの合鍵。体重のものと同じ作り */
async function cardKey(request, env, cors, id) {
  const mine = 'ckeyOf:' + id;

  if (request.method === 'GET') {
    const k = await env.SYNC.get(mine, 'text');
    return json({ ok: true, key: k || null }, 200, cors);
  }
  if (request.method === 'POST') {
    const old = await env.SYNC.get(mine, 'text');
    if (old) await env.SYNC.delete('ckey:' + old);
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    const k = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
    await env.SYNC.put('ckey:' + k, id);
    await env.SYNC.put(mine, k);
    return json({ ok: true, key: k }, 200, cors);
  }
  if (request.method === 'DELETE') {
    const old = await env.SYNC.get(mine, 'text');
    if (old) await env.SYNC.delete('ckey:' + old);
    await env.SYNC.delete(mine);
    return json({ ok: true, key: null }, 200, cors);
  }
  return json({ error: 'not_found' }, 404, cors);
}

async function cards(request, env, cors, url, id) {
  const key = 'cards:' + id;

  /* 預ける。ショートカットからは、本文にそのまま通知の文面を入れてもらう。
     JSON でも、素のテキストでも、?t= でも受ける */
  if (url.pathname === '/v1/inbox/card') {
    let text = '';
    if (request.method === 'POST' || request.method === 'PUT') {
      const body = await request.text().catch(() => '');
      if (body) {
        try {
          const o = JSON.parse(body);
          text = String((o && (o.text || o.body || o.message)) || '');
          if (!text && typeof o === 'string') text = o;
        } catch (e) { text = body; }
      }
    }
    if (!text) text = url.searchParams.get('t') || url.searchParams.get('text') || '';

    if (!String(text).trim()) {
      /* ショートカットの ▶ で見たときに、どこが足りないのか分かる言い方にする */
      return json({
        error: 'no_text',
        hint: '通知の文面が届いていません。ショートカットの「URLの内容を取得」を'
          + 'POST にして、本文（要求を本文に追加 → テキスト）に'
          + '通知の「メッセージ」を入れてください'
      }, 400, cors);
    }

    const p = parseCard(text);
    if (!p.amount) {
      return json({
        error: 'no_amount',
        hint: '文面から金額を読めませんでした',
        seen: p.raw.slice(0, 120)
      }, 400, cors);
    }

    const at = new Date().toISOString();
    const item = {
      id: 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      at,
      date: jstDate(Date.now()),
      // 通知が届いた時刻（日本時間の HH:MM）。決済の時刻として使う
      time: jstTime(Date.now()),
      store: p.store,
      amount: p.amount,
      raw: p.raw
    };
    const box = (await env.SYNC.get(key, 'json')) || { list: [] };
    /* 同じ通知が二度届くことがある（オートメーションの取りこぼし直し）。
       同じ日・同じ店・同じ額が1分以内に来たら、同じものとみなす */
    const dup = box.list.some(x => x.store === item.store && x.amount === item.amount
      && Math.abs(Date.parse(x.at) - Date.parse(item.at)) < 60000);
    if (!dup) {
      box.list.unshift(item);
      box.list = box.list.slice(0, MAX_CARDS);
      await env.SYNC.put(key, JSON.stringify(box));
    }
    return json({
      ok: true, dup, store: item.store, amount: item.amount,
      time: item.date + ' ' + item.time, count: box.list.length
    }, 200, cors);
  }

  if (url.pathname === '/v1/inbox/cards' && request.method === 'GET') {
    const box = (await env.SYNC.get(key, 'json')) || { list: [] };
    return json({ items: box.list, count: box.list.length }, 200, cors);
  }

  /* 取り込めたぶんを片づける。id を渡さなければ全部 */
  if (url.pathname === '/v1/inbox/cards' && request.method === 'DELETE') {
    let body = null;
    try { body = await request.json(); } catch (e) { body = null; }
    const ids = Array.isArray(body && body.ids) ? body.ids.map(String) : null;
    const box = (await env.SYNC.get(key, 'json')) || { list: [] };
    const before = box.list.length;
    box.list = ids ? box.list.filter(x => ids.indexOf(String(x.id)) < 0) : [];
    await env.SYNC.put(key, JSON.stringify(box));
    return json({ ok: true, removed: before - box.list.length }, 200, cors);
  }

  /* 文面をためす。預けずに、どう読めるかだけ返す */
  if (url.pathname === '/v1/inbox/card/try' && request.method === 'POST') {
    let text = '';
    const body = await request.text().catch(() => '');
    try {
      const o = JSON.parse(body);
      text = String((o && (o.text || o.body)) || '');
    } catch (e) { text = body; }
    const p = parseCard(text);
    return json({ ok: true, store: p.store, amount: p.amount, raw: p.raw }, 200, cors);
  }

  return json({ error: 'not_found' }, 404, cors);
}

/* ================= Fitbit から体重を取る =================

   Eufy の体重計は EufyLife 経由で Fitbit へ同期できる。
   そこまで行っていれば、あとは Fitbit から読むだけでよい。
   iPhone で何かを動かす必要もなくなる。

   鍵の置き場
     FITBIT_CLIENT_ID / FITBIT_CLIENT_SECRET … Worker の secret
     つなぎ終えた印（リフレッシュトークン）  … KV の fitbit:<id>
   端末には何も置かない。

   つなぎ方（一度だけ）
     アプリ →「Fitbit とつなぐ」→ /v1/fitbit/start が入口の URL を返す
     → Fitbit で許可 → /v1/fitbit/callback に戻ってくる → KV に控える
   合鍵の無い callback を誰かに叩かれても困らないよう、state で結びつける。 */

const FITBIT_DEFAULTS = {
  auth: 'https://www.fitbit.com/oauth2/authorize',
  api: 'https://api.fitbit.com'
};
const FITBIT_SCOPE = 'weight';
const FITBIT_STATE_TTL = 900;        // 入口の URL の有効時間（秒）

/* 動きを手元で確かめるときだけ、入口を差し替えられるようにしておく */
function fitbitApi(env) { return String(env.FITBIT_API || FITBIT_DEFAULTS.api).replace(/\/+$/, ''); }
function fitbitAuthUrl(env) { return String(env.FITBIT_AUTH || FITBIT_DEFAULTS.auth); }

function fitbitReady(env) { return !!(env.FITBIT_CLIENT_ID && env.FITBIT_CLIENT_SECRET); }

function fitbitRedirect(url) { return url.origin + '/v1/fitbit/callback'; }

function b64url(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomStr(n) {
  return b64url(crypto.getRandomValues(new Uint8Array(n || 32)));
}

async function pkceChallenge(verifier) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return b64url(buf);
}

async function fitbit(request, env, cors, url, id) {
  if (!fitbitReady(env)) return json({ error: 'no_fitbit_key' }, 503, cors);
  const key = 'fitbit:' + id;

  /* つないであるか */
  if (url.pathname === '/v1/fitbit/status' && request.method === 'GET') {
    const saved = await env.SYNC.get(key, 'json');
    return json({
      ready: true, linked: !!(saved && saved.refresh),
      at: (saved && saved.at) || '', redirect: fitbitRedirect(url)
    }, 200, cors);
  }

  /* つなぎ始める。返した URL を、その場で開いてもらう */
  if (url.pathname === '/v1/fitbit/start' && (request.method === 'POST' || request.method === 'GET')) {
    const state = randomStr(24);
    const verifier = randomStr(48);
    await env.SYNC.put('fbstate:' + state, JSON.stringify({ id, verifier }),
      { expirationTtl: FITBIT_STATE_TTL });
    const q = new URLSearchParams({
      client_id: env.FITBIT_CLIENT_ID,
      response_type: 'code',
      scope: FITBIT_SCOPE,
      redirect_uri: fitbitRedirect(url),
      state,
      code_challenge: await pkceChallenge(verifier),
      code_challenge_method: 'S256',
      prompt: 'consent'
    });
    return json({ url: fitbitAuthUrl(env) + '?' + q.toString(), redirect: fitbitRedirect(url) }, 200, cors);
  }

  /* 体重を取ってくる */
  if (url.pathname === '/v1/fitbit/weight' && request.method === 'GET') {
    const days = Math.min(31, Math.max(1, Math.round(Number(url.searchParams.get('days')) || 30)));
    const tok = await fitbitToken(env, key);
    if (!tok.ok) return json(tok.body, tok.status, cors);

    const end = new Date();
    const start = new Date(end.getTime() - (days - 1) * 86400000);
    const path = '/1/user/-/body/log/weight/date/'
      + start.toISOString().slice(0, 10) + '/' + end.toISOString().slice(0, 10) + '.json';

    let res;
    try {
      res = await fetch(fitbitApi(env) + path, {
        headers: {
          authorization: 'Bearer ' + tok.access,
          // これを付けないと、地域によっては ポンド で返ってくる
          'accept-language': 'ja_JP'
        }
      });
    } catch (e) {
      return json({ error: 'fitbit_unreachable', message: String(e && e.message || e) }, 502, cors);
    }
    const text = await res.text();
    if (!res.ok) {
      return json({ error: 'fitbit_error', status: res.status, message: text.slice(0, 400) },
        res.status === 401 ? 401 : 502, cors);
    }
    let data;
    try { data = JSON.parse(text); } catch (e) { return json({ error: 'fitbit_bad_json' }, 502, cors); }

    const items = (Array.isArray(data.weight) ? data.weight : []).map(w => ({
      date: String(w.date || '').slice(0, 10),
      kg: Math.round(Number(w.weight) * 10) / 10,
      fat: w.fat ? Math.round(Number(w.fat) * 10) / 10 : null,
      time: String(w.time || '')
    })).filter(w => /^\d{4}-\d{2}-\d{2}$/.test(w.date) && w.kg > 0 && w.kg < 400);

    // 1日に何度も乗ったぶんは、いちばん遅い時刻のものを残す
    const by = {};
    items.forEach(w => {
      const cur = by[w.date];
      if (!cur || String(w.time) >= String(cur.time)) by[w.date] = w;
    });
    const out = Object.keys(by).sort().map(d => by[d]);
    return json({ items: out, count: out.length, days }, 200, cors);
  }

  /* つなぎを外す */
  if (url.pathname === '/v1/fitbit' && request.method === 'DELETE') {
    await env.SYNC.delete(key);
    return json({ ok: true }, 200, cors);
  }

  return json({ error: 'not_found' }, 404, cors);
}

/**
 * 使えるアクセストークンを用意する。
 * 期限が近ければ、リフレッシュトークンで取り直して控え直す
 * （Fitbit はリフレッシュトークンも毎回入れ替わるので、必ず上書きする）。
 */
async function fitbitToken(env, key) {
  const saved = await env.SYNC.get(key, 'json');
  if (!saved || !saved.refresh) {
    return { ok: false, status: 409, body: { error: 'fitbit_not_linked' } };
  }
  // まだ5分以上もつなら、そのまま使う
  if (saved.access && saved.exp && Date.now() < saved.exp - 300000) {
    return { ok: true, access: saved.access };
  }
  const got = await fitbitExchange(env, {
    grant_type: 'refresh_token',
    refresh_token: saved.refresh
  });
  if (!got.ok) {
    // 縁が切れている（許可を取り消した・古すぎる）ときは、控えも捨てる
    if (got.status === 400 || got.status === 401) await env.SYNC.delete(key);
    return { ok: false, status: got.status, body: got.body };
  }
  await fitbitSave(env, key, got.data);
  return { ok: true, access: got.data.access_token };
}

async function fitbitExchange(env, params) {
  const body = new URLSearchParams(Object.assign({ client_id: env.FITBIT_CLIENT_ID }, params));
  let res;
  try {
    res = await fetch(fitbitApi(env) + '/oauth2/token', {
      method: 'POST',
      headers: {
        authorization: 'Basic ' + btoa(env.FITBIT_CLIENT_ID + ':' + env.FITBIT_CLIENT_SECRET),
        'content-type': 'application/x-www-form-urlencoded'
      },
      body: body.toString()
    });
  } catch (e) {
    return { ok: false, status: 502, body: { error: 'fitbit_unreachable', message: String(e && e.message || e) } };
  }
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch (e) { data = null; }
  if (!res.ok || !data || !data.access_token) {
    return { ok: false, status: res.status === 401 ? 401 : 502,
      body: { error: 'fitbit_auth_error', status: res.status, message: text.slice(0, 400) } };
  }
  return { ok: true, data };
}

async function fitbitSave(env, key, data) {
  await env.SYNC.put(key, JSON.stringify({
    refresh: data.refresh_token,
    access: data.access_token,
    exp: Date.now() + (Number(data.expires_in) || 28800) * 1000,
    at: new Date().toISOString()
  }));
}

/* Fitbit から戻ってくるところ。合鍵は付いていないので、state で人を割り出す */
async function fitbitCallback(request, env, url) {
  const page = (title, body) => new Response(
    '<!doctype html><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>' + title + '</title>'
    + '<style>body{font-family:-apple-system,sans-serif;margin:0;padding:40px 24px;'
    + 'background:#0b0f15;color:#e7eef7;line-height:1.9}h1{font-size:19px;margin:0 0 12px}'
    + 'p{font-size:14px;color:#8ba0b8;margin:0 0 8px}</style>'
    + '<h1>' + title + '</h1>' + body,
    { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });

  if (!fitbitReady(env)) return page('つなげません', '<p>Worker に Fitbit の鍵が入っていません。</p>');
  if (!env.SYNC) return page('つなげません', '<p>置き場（KV）が見つかりません。</p>');

  const err = url.searchParams.get('error');
  if (err) return page('許可されませんでした', '<p>' + escapeHtml(err) + '</p>');

  const code = url.searchParams.get('code') || '';
  const state = url.searchParams.get('state') || '';
  if (!code || !state) return page('つなげません', '<p>戻り方がおかしいようです。</p>');

  const holder = await env.SYNC.get('fbstate:' + state, 'json');
  if (!holder || !holder.id) {
    return page('時間切れです', '<p>アプリの「Fitbit とつなぐ」から、もう一度やり直してください。</p>');
  }
  await env.SYNC.delete('fbstate:' + state);

  const got = await fitbitExchange(env, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: fitbitRedirect(url),
    code_verifier: holder.verifier
  });
  if (!got.ok) {
    return page('つなげませんでした',
      '<p>' + escapeHtml((got.body && got.body.message) || '') + '</p>');
  }
  await fitbitSave(env, 'fitbit:' + holder.id, got.data);
  return page('つながりました',
    '<p>この画面は閉じて、アプリの「筋トレ」タブへ戻ってください。</p>'
    + '<p>体重は、画面を開いたときに自動で入ります。</p>');
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* できたプロットを Discord のチャンネルへ送る */
async function plotSend(request, env, cors) {
  if (request.method !== 'POST') return json({ error: 'not_found' }, 404, cors);
  if (!env.DISCORD_PLOT_WEBHOOK) return json({ error: 'no_plot_webhook' }, 503, cors);

  let body;
  try { body = await request.json(); } catch (e) { return json({ error: 'bad_json' }, 400, cors); }
  const p = plotClean(body && body.plot, {
    length: (body && body.plot && body.plot.length) || 'short',
    pages: (body && body.plot && body.plot.pages) || 0,
    genre: (body && body.plot && body.plot.genre) || '',
    want: (body && body.plot && body.plot.want) || '',
    people: (body && body.plot && body.plot.people) || 0
  });
  if (!p.title && !p.beats.length) return json({ error: 'empty' }, 400, cors);

  const head = '**' + escapeMd(p.title || 'プロット') + '**'
    + '　' + (p.length === 'long' ? '長編' : '短編') + (p.pages ? ' ' + p.pages + 'P' : '')
    + (p.genre ? '　' + escapeMd(p.genre) : '');
  const lines = [head];
  if (p.logline) lines.push(p.logline);
  if (p.characters.length) {
    lines.push('', '＜人物＞');
    p.characters.forEach((c) => {
      lines.push('・' + c.name + '（' + c.age + (c.role ? '／' + c.role : '') + '）'
        + (c.note ? ' ' + c.note : ''));
    });
  }
  lines.push('', '＜流れ＞');
  p.beats.forEach((b, i) => {
    // 成人向けの場面も中身を送る。どこがそれなのかは見出しで分かるようにする
    const mark = b.kind === 'adult' ? '🔞 ' : '';
    lines.push((i + 1) + '. ' + mark + (b.label || '成人向けシーン')
      + (b.page ? '（' + b.page + '）' : ''));
    if (b.text) lines.push('　　' + b.text);
  });
  if (p.note) lines.push('', p.note);

  const parts = chunk(lines.join('\n'), DISCORD_LIMIT);
  for (let i = 0; i < parts.length; i++) {
    const res = await fetch(env.DISCORD_PLOT_WEBHOOK + '?wait=true', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: parts[i], allowed_mentions: { parse: [] } })
    });
    if (!res.ok) {
      const msg = (await res.text()).slice(0, 300);
      return json({ error: 'discord_error', status: res.status, message: msg }, 502, cors);
    }
  }
  return json({ ok: true, parts: parts.length }, 200, cors);
}

/* ---------------- 貯金口座の残高 ----------------

   GMOあおぞらネット銀行の API（個人向け）から、貯蓄用口座の残高を読む。
   鍵はここ（Worker の secret）にだけ置き、アプリには渡さない。
   アプリが受け取るのは「いくらあるか」という数字だけ。

   secret（wrangler secret put ...）
     BANK_ACCESS_TOKEN     …… アクセストークンをそのまま使うとき（sunabar など）
     BANK_CLIENT_ID        …┐
     BANK_CLIENT_SECRET    …┼ OAuth で更新しながら使うとき
     BANK_REFRESH_TOKEN    …┘

   var（wrangler.jsonc の vars か、ダッシュボードで足す）
     BANK_BASE          …… API の入口（既定は本番の個人向け）
     BANK_BALANCE_PATH  …… 残高の道（既定 /accounts/balances）
     BANK_TOKEN_PATH    …… トークンの道（既定 /oauth/token）
     BANK_ACCOUNT_ID    …… 口座を1つに絞るとき
     BANK_LIST_KEY / BANK_AMOUNT_KEY / BANK_NAME_KEY / BANK_ID_KEY
                        …… 返ってくる JSON の名前が違うときの逃げ道

   道や名前が合っているかは /v1/bank/debug で確かめられる（鍵は出ない）。 */

const BANK_DEFAULTS = {
  base: 'https://api.gmo-aozora.com/ganb/api/personal/v1',
  balancePath: '/accounts/balances',
  tokenPath: '/oauth/token',
  listKey: 'balances',
  amountKey: 'balance',
  nameKey: 'accountTypeName',
  idKey: 'accountId'
};

function bankConf(env) {
  const v = (k, d) => (env[k] === undefined || env[k] === '' ? d : String(env[k]));
  return {
    base: v('BANK_BASE', BANK_DEFAULTS.base).replace(/\/+$/, ''),
    balancePath: v('BANK_BALANCE_PATH', BANK_DEFAULTS.balancePath),
    tokenPath: v('BANK_TOKEN_PATH', BANK_DEFAULTS.tokenPath),
    accountId: v('BANK_ACCOUNT_ID', ''),
    listKey: v('BANK_LIST_KEY', BANK_DEFAULTS.listKey),
    amountKey: v('BANK_AMOUNT_KEY', BANK_DEFAULTS.amountKey),
    nameKey: v('BANK_NAME_KEY', BANK_DEFAULTS.nameKey),
    idKey: v('BANK_ID_KEY', BANK_DEFAULTS.idKey)
  };
}

function bankReady(env) {
  return !!(env.BANK_ACCESS_TOKEN
    || (env.BANK_CLIENT_ID && env.BANK_CLIENT_SECRET && env.BANK_REFRESH_TOKEN));
}

/**
 * 使えるアクセストークンを1つ用意する。
 * そのまま渡されていればそれを、OAuth なら更新して KV に取っておく。
 */
async function bankToken(env) {
  if (env.BANK_ACCESS_TOKEN) return String(env.BANK_ACCESS_TOKEN);
  if (!(env.BANK_CLIENT_ID && env.BANK_CLIENT_SECRET && env.BANK_REFRESH_TOKEN)) return '';

  const cached = env.SYNC ? await env.SYNC.get('bank:token', 'json') : null;
  if (cached && cached.token && cached.until > Date.now() + 60000) return cached.token;

  const c = bankConf(env);
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: String(env.BANK_REFRESH_TOKEN),
    client_id: String(env.BANK_CLIENT_ID),
    client_secret: String(env.BANK_CLIENT_SECRET)
  });
  const res = await fetch(c.base + c.tokenPath, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: body.toString()
  });
  const text = await res.text();
  if (!res.ok) throw new Error('token ' + res.status + ' ' + text.slice(0, 200));
  let out;
  try { out = JSON.parse(text); } catch (e) { throw new Error('token が JSON ではありません'); }
  const token = String(out.access_token || '');
  if (!token) throw new Error('token が入っていません');
  const life = Math.max(60, Number(out.expires_in) || 3600) * 1000;
  if (env.SYNC) {
    await env.SYNC.put('bank:token', JSON.stringify({ token, until: Date.now() + life }),
      { expirationTtl: Math.ceil(life / 1000) + 60 });
  }
  return token;
}

/* 返ってきた JSON から口座の並びを探す。
   名前が違っても拾えるよう、最後は中を舐めて「数字を持った並び」を探す */
function bankPickList(data, c) {
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data[c.listKey])) return data[c.listKey];
  const seen = [];
  const walk = (o, depth) => {
    if (!o || typeof o !== 'object' || depth > 4 || seen.length) return;
    for (const k of Object.keys(o)) {
      const v = o[k];
      if (Array.isArray(v) && v.length && typeof v[0] === 'object') { seen.push(v); return; }
      if (v && typeof v === 'object') walk(v, depth + 1);
    }
  };
  walk(data, 0);
  return seen[0] || [];
}

/* HTML のエラーページから、題と1行目だけ取り出す */
function htmlSummary(text) {
  const title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(text) || [])[1] || '';
  const h1 = (/<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(text) || [])[1] || '';
  const body = (title + (h1 && h1 !== title ? '／' + h1 : '')).replace(/\s+/g, ' ').trim();
  return body ? body.slice(0, 120) : 'HTML のエラーページが返りました';
}

function bankNum(v) {
  const n = Number(String(v == null ? '' : v).replace(/[,\s円]/g, ''));
  return Number.isFinite(n) ? Math.round(n) : 0;
}

/* 1口座ぶんを、こちらの形にそろえる */
function bankAccount(row, c) {
  const pick = (keys) => {
    for (const k of keys) {
      if (row && row[k] !== undefined && row[k] !== null && row[k] !== '') return row[k];
    }
    return '';
  };
  const amount = pick([c.amountKey, 'balance', 'currentBalance', 'amount', 'balanceAmount']);
  return {
    id: String(pick([c.idKey, 'accountId', 'accountNumber', 'id'])).slice(0, 40),
    name: String(pick([c.nameKey, 'accountTypeName', 'accountName', 'name', 'branchName'])).slice(0, 40),
    balance: bankNum(amount)
  };
}

/** 残高を読んで、こちらの形にして返す */
async function bankFetch(env) {
  const c = bankConf(env);
  const token = await bankToken(env);
  if (!token) return { ok: false, status: 503, body: { error: 'no_bank_token' } };

  let res, text;
  try {
    res = await fetch(c.base + c.balancePath, {
      headers: { authorization: 'Bearer ' + token, accept: 'application/json' }
    });
    text = await res.text();
  } catch (e) {
    return { ok: false, status: 502,
      body: { error: 'bank_unreachable', message: String((e && e.message) || e).slice(0, 200) } };
  }
  if (!res.ok) {
    // API まで届かず、途中の入口が HTML のエラーページを返すことがある。
    // そのまま出すと読めないので、要点だけにする
    const html = /^\s*<(!doctype|html)/i.test(text);
    return { ok: false, status: res.status === 401 ? 502 : res.status,
      body: {
        error: 'bank_error', status: res.status, html: html,
        message: html ? htmlSummary(text) : text.slice(0, 300)
      } };
  }
  let data;
  try { data = JSON.parse(text); } catch (e) {
    return { ok: false, status: 502, body: { error: 'bank_not_json', sample: text.slice(0, 200) } };
  }

  const all = bankPickList(data, c).map((r) => bankAccount(r, c)).filter((a) => a.name || a.id);
  let accounts = all;
  if (c.accountId) accounts = all.filter((a) => a.id === c.accountId);
  // 絞り込みが合っていないのを、0円と取り違えないようにする
  if (c.accountId && !accounts.length && all.length) {
    return { ok: false, status: 409, body: {
      error: 'bank_no_match', wanted: c.accountId, ids: all.map((a) => a.id).slice(0, 10)
    } };
  }
  const total = accounts.reduce((n, a) => n + a.balance, 0);
  return { ok: true, data: { accounts, total, at: new Date().toISOString() } };
}

/* その日ぶんを控える。日ごとに1つで、上書きしていく */
async function bankSnap(env, data) {
  if (!env.SYNC || !data) return;
  const day = jstDate(Date.now());
  await env.SYNC.put('bank:day:' + day, JSON.stringify({ total: data.total, at: data.at }),
    { expirationTtl: 60 * 60 * 24 * 400 });
  await env.SYNC.put('bank:last', JSON.stringify(data), { expirationTtl: 60 * 60 * 24 * 400 });
}

async function bankHistory(env, days) {
  if (!env.SYNC) return {};
  const n = Math.min(400, Math.max(1, Number(days) || 180));
  const out = {};
  const list = await env.SYNC.list({ prefix: 'bank:day:' });
  const from = jstDate(Date.now() - n * 86400000);
  for (const k of list.keys) {
    const day = k.name.slice('bank:day:'.length);
    if (day < from) continue;
    const v = await env.SYNC.get(k.name, 'json');
    if (v) out[day] = v.total;
  }
  return out;
}

async function bank(request, env, cors, url) {
  const path = url.pathname.slice('/v1/bank/'.length);

  if (path === 'balance') {
    if (!bankReady(env)) return json({ error: 'no_bank_token' }, 503, cors);
    let pass;
    try { pass = await bankFetch(env); } catch (e) {
      return json({ error: 'bank_error', message: String((e && e.message) || e).slice(0, 300) }, 502, cors);
    }
    if (!pass.ok) return json(pass.body, pass.status, cors);
    await bankSnap(env, pass.data);
    const history = await bankHistory(env, url.searchParams.get('days'));
    return json({ ok: true, data: pass.data, history }, 200, cors);
  }

  if (path === 'history') {
    const last = env.SYNC ? await env.SYNC.get('bank:last', 'json') : null;
    return json({ ok: true, data: last, history: await bankHistory(env, url.searchParams.get('days')) },
      200, cors);
  }

  /* つながるかを確かめる。どこで詰まっているかが分かるよう、
     返ってきた中身を少しだけ見せる（鍵は出さない） */
  if (path === 'debug') {
    const c = bankConf(env);
    const info = {
      base: c.base, balancePath: c.balancePath,
      auth: env.BANK_ACCESS_TOKEN ? 'token' : bankReady(env) ? 'oauth' : 'none',
      accountId: c.accountId || '(絞っていません)'
    };
    if (!bankReady(env)) return json({ ok: false, error: 'no_bank_token', conf: info }, 503, cors);
    let token = '';
    try { token = await bankToken(env); } catch (e) {
      return json({ ok: false, error: 'token_failed', conf: info,
        message: String((e && e.message) || e).slice(0, 300) }, 502, cors);
    }
    let res, text;
    try {
      res = await fetch(c.base + c.balancePath, {
        headers: { authorization: 'Bearer ' + token, accept: 'application/json' }
      });
      text = await res.text();
    } catch (e) {
      return json({ ok: false, error: 'bank_unreachable', conf: info,
        message: String((e && e.message) || e).slice(0, 200) }, 502, cors);
    }
    let parsed = null;
    try { parsed = JSON.parse(text); } catch (e) { /* そのまま出す */ }
    const accounts = parsed ? bankPickList(parsed, c).map((r) => bankAccount(r, c)) : [];
    return json({
      ok: res.ok, status: res.status, conf: info,
      accounts,
      // 名前が合わないときのために、返ってきた形をそのまま少しだけ
      sample: text.slice(0, 900)
    }, 200, cors);
  }

  return json({ error: 'not_found' }, 404, cors);
}

/* 1日1回、夜のうちに残高を控えておく（アプリを開いていなくても残る） */
async function dailyBank(env) {
  if (!env.SYNC || !bankReady(env)) return;
  const now = Date.now();
  if (new Date(now).getUTCHours() < backupHour(env)) return;
  const today = jstDate(now);
  if ((await env.SYNC.get('bank:day:' + today, 'text'))) return;   // もう控えてある
  try {
    const pass = await bankFetch(env);
    if (pass.ok) await bankSnap(env, pass.data);
  } catch (e) { /* next time */ }
}

/* ---------------- 遅れたときの立て直し ----------------

   締切に間に合いそうにないとき、どこを削るか・どれだけ上げるか・
   いつまで延ばせるかを、いくつかの案として出してもらう。
   ここでは案を出すだけで、予定そのものは書き換えない。 */

const PLAN_KINDS = ['pace', 'cut', 'move', 'help', 'other'];

const RESCHEDULE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'risk', 'plans', 'note'],
  properties: {
    summary: { type: 'string', description: 'いまの状況をひと言で（1〜2行）' },
    risk: { type: 'string', enum: ['low', 'mid', 'high'], description: 'このままで間に合うか' },
    plans: {
      type: 'array',
      description: '立て直しの案を2〜3つ。効きめの大きい順',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'kind', 'detail', 'perDay', 'risk'],
        properties: {
          title: { type: 'string', description: '案の名前。例）仕上げを軽くする' },
          kind: {
            type: 'string', enum: PLAN_KINDS,
            description: 'pace=ペースを上げる cut=減らす move=締切を動かす help=人に頼む other=その他'
          },
          detail: { type: 'string', description: '何をどうするか。2〜4行' },
          perDay: { type: 'number', description: 'その案での1日あたりの目安。数で出せなければ0' },
          risk: { type: 'string', enum: ['low', 'mid', 'high'], description: 'この案の危うさ' }
        }
      }
    },
    note: { type: 'string', description: '気をつけること。無ければ空文字' }
  }
};

function reschedulePrompt(o) {
  const lines = [
    '同人・フリーランスで漫画とイラストを描いている人の作業計画です。',
    '締切に間に合いそうにありません。立て直しの案を2〜3つ出してください。',
    '',
    '【案件】' + o.title + '（' + o.kind + '）',
    '【締切】' + o.deadline + '（今日は ' + o.today + '。あと ' + o.daysLeft + '日。'
      + '今日と締切日を入れて、作業できる日は ' + o.workdaysLeft + '日）'
  ];
  if (o.tasks.length) {
    lines.push('【残っている工程】');
    o.tasks.forEach((t) => {
      lines.push('・' + t.name + '：残り ' + t.remaining + t.unit
        + (t.behind ? '（' + t.behind + t.unit + '遅れ）' : '')
        + '、割り当ては ' + t.days + '日で1日 ' + t.perDay + t.unit
        + (t.end ? '、' + t.end + 'まで' : ''));
    });
  }
  if (o.pace) lines.push('【いつものペース】作業した日で1日あたり ' + o.pace + '（直近60日）');
  if (o.otherLoad) lines.push('【ほかの案件】同じころに1日あたり ' + o.otherLoad + ' のノルマがあります');
  if (o.limit) lines.push('【1日の上限】' + o.limit + '（本人が決めた上限）');
  if (o.note) lines.push('【本人のメモ】' + o.note);
  lines.push('');
  lines.push('案は、この人がひとりで今日から実行できることにしてください。');
  lines.push('「ペースを上げる」だけで終わらせず、削れるところ（作画の手間、ページ数、'
    + '仕上げの度合い、新刊を減らす）や、締切そのものを動かせるか'
    + '（印刷所の割増や、相手への連絡）も考えてください。');
  lines.push('数で言えるところは数で書いてください（1日◯ページ、◯日短縮 など）。');
  lines.push('できない約束や、体を壊すような案は出さないでください。');
  return lines.join('\n');
}

async function reschedule(request, env, cors) {
  if (request.method !== 'POST') return json({ error: 'not_found' }, 404, cors);
  if (!env.OPENAI_API_KEY) return json({ error: 'no_api_key' }, 503, cors);

  let body;
  try { body = await request.json(); } catch (e) { return json({ error: 'bad_json' }, 400, cors); }

  const str = (v, n) => String(v == null ? '' : v).slice(0, n);
  const num = (v) => Math.max(0, Math.round(Number(v) || 0));
  const o = {
    title: str(body.title, 60) || '（名前なし）',
    kind: str(body.kind, 20) || '案件',
    deadline: /^\d{4}-\d{2}-\d{2}$/.test(String(body.deadline)) ? body.deadline : '',
    today: /^\d{4}-\d{2}-\d{2}$/.test(String(body.today)) ? body.today : '',
    daysLeft: num(body.daysLeft),
    workdaysLeft: num(body.workdaysLeft),
    limit: num(body.limit),
    otherLoad: num(body.otherLoad),
    pace: str(body.pace, 20),
    note: str(body.note, 300),
    tasks: (Array.isArray(body.tasks) ? body.tasks : []).slice(0, 12).map((t) => ({
      name: str(t && t.name, 40),
      unit: str(t && t.unit, 8),
      remaining: num(t && t.remaining),
      behind: num(t && t.behind),
      days: num(t && t.days),
      perDay: num(t && t.perDay),
      end: /^\d{4}-\d{2}-\d{2}$/.test(String(t && t.end)) ? t.end : ''
    })).filter((t) => t.name)
  };
  if (!o.deadline || !o.today) return json({ error: 'no_deadline' }, 400, cors);

  const model = String(body.model || env.OPENAI_ADVICE_MODEL || env.OPENAI_MODEL || OCR_DEFAULTS.model);
  const pass = await askJson(env, model, reschedulePrompt(o), 'reschedule', RESCHEDULE_SCHEMA,
    Number(env.OPENAI_ADVICE_MAX_TOKENS || 3000));
  if (!pass.ok) return json(pass.body, pass.status, cors);

  return json({ ok: true, data: pass.data, model: pass.model, usage: pass.usage }, 200, cors);
}

/* ---------------- 書類を Discord へ ----------------

   見積書・請求書・領収書は、それぞれ別のチャンネルへ送る。
   送り先はどれも secret にだけ置く（アプリ側には持たせない）。

   置いてある PDF を R2 から出して、そのまま添える。 */

const DOC_HOOKS = {
  estimate: { env: 'DISCORD_ESTIMATE_WEBHOOK', label: '見積書' },
  invoice: { env: 'DISCORD_INVOICE_WEBHOOK', label: '請求書' },
  receipt: { env: 'DISCORD_RECEIPT_WEBHOOK', label: '領収書' }
};

async function docSend(request, env, cors, id) {
  if (request.method !== 'POST') return json({ error: 'not_found' }, 404, cors);
  if (!env.FILES) return json({ error: 'r2_not_bound' }, 500, cors);

  let body;
  try { body = await request.json(); } catch (e) { return json({ error: 'bad_json' }, 400, cors); }

  const kind = DOC_HOOKS[String(body && body.type || '')];
  if (!kind) return json({ error: 'bad_type' }, 400, cors);
  const hook = env[kind.env];
  if (!hook) return json({ error: 'no_doc_webhook', which: kind.env, label: kind.label }, 503, cors);

  const fileId = String(body.fileId || '');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(fileId)) return json({ error: 'bad_id' }, 400, cors);

  const obj = await env.FILES.get('files/' + id + '/' + fileId);
  if (!obj) return json({ error: 'not_found' }, 404, cors);
  if (obj.size > DISCORD_MAX) {
    return json({ error: 'too_large', size: obj.size, max: DISCORD_MAX }, 413, cors);
  }

  const name = String(body.name || (kind.label + '.pdf')).slice(0, 120);
  const lines = [
    '**' + kind.label + '**' + (body.number ? '　No. ' + escapeMd(String(body.number)) : ''),
    body.client ? '宛先　' + escapeMd(String(body.client).slice(0, 80)) : '',
    body.total ? '金額　' + escapeMd(String(body.total)) : '',
    body.issueDate ? '発行日　' + escapeMd(String(body.issueDate)) : '',
    body.project ? '案件　' + escapeMd(String(body.project).slice(0, 80)) : ''
  ].filter(Boolean);

  const form = new FormData();
  form.append('payload_json', JSON.stringify({
    content: lines.join('\n'),
    allowed_mentions: { parse: [] }
  }));
  form.append('files[0]', new Blob([await obj.arrayBuffer()], { type: 'application/pdf' }), name);

  const res = await fetch(hook + '?wait=true', { method: 'POST', body: form });
  if (!res.ok) {
    const msg = (await res.text()).slice(0, 300);
    return json({ error: 'discord_error', status: res.status, message: msg }, 502, cors);
  }
  return json({ ok: true, label: kind.label, size: obj.size }, 200, cors);
}

/* ---------------- イベント当日用サイト（だてメテオ） ----------------

   即売会の当日、会場で在庫を数えるための別サイト。
   https://github.com/vj2wh9-oss/torani

   会場では別の端末から触るので、本物の合鍵は渡さない。
   ここ専用の合鍵（32桁）を配って、できることを次の3つに絞る。

     GET  /v1/event/list?k=…            即売会の券の一覧
     GET  /v1/event/one?k=…&id=券ID     その券に持っていく頒布物
     GET  /v1/event/img?k=…&r=img:…     表紙・ロゴの絵
     POST /v1/event/close?k=…           数えた在庫を預ける

   state そのものは渡さない。券と頒布物の、見せるぶんだけを組み立てて返す。
   預かった在庫は、アプリ（METEO365）が取りに来るまで預かり箱に置く。 */

const EVENT_IN_MAX = 40;        // 預かっておく件数

async function eventKey(request, env, cors, id) {
  const mine = 'ekeyOf:' + id;

  if (request.method === 'GET') {
    const k = await env.SYNC.get(mine, 'text');
    return json({ ok: true, key: k || null }, 200, cors);
  }
  if (request.method === 'POST') {
    const old = await env.SYNC.get(mine, 'text');
    if (old) await env.SYNC.delete('ekey:' + old);
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    const k = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    await env.SYNC.put('ekey:' + k, id);
    await env.SYNC.put(mine, k);
    return json({ ok: true, key: k }, 200, cors);
  }
  if (request.method === 'DELETE') {
    const old = await env.SYNC.get(mine, 'text');
    if (old) await env.SYNC.delete('ekey:' + old);
    await env.SYNC.delete(mine);
    return json({ ok: true, key: null }, 200, cors);
  }
  return json({ error: 'not_found' }, 404, cors);
}

/* 持ち主の控えを読む。無ければ null */
async function ownerState(env, id) {
  const raw = await env.SYNC.get('state:' + id, 'text');
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}

/* 絵の指し先。'img:…' はそのまま返し、画面側が /v1/event/img で引く。
   dataURL をそのまま持っているぶんは、そのまま渡す */
function imgRef(v) {
  const s = String(v == null ? '' : v);
  if (/^img:[0-9a-f]{8,64}$/.test(s)) return s;
  if (/^data:image\//.test(s)) return s;
  return '';
}

/* 券1枚の、見せるぶん */
function eventFace(t) {
  return {
    id: String(t.id || ''),
    name: String(t.name || ''),
    date: String(t.date || ''),
    venue: String(t.venue || ''),
    space: String(t.space || ''),
    logo: imgRef(t.logo)
  };
}

async function eventSite(request, env, cors, url, id) {
  if (!env.SYNC) return json({ error: 'kv_not_bound' }, 500, cors);
  const path = url.pathname;

  /* 絵。持ち主の置き場から出すだけ（合鍵では置けない） */
  if (path === '/v1/event/img') {
    if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405, cors);
    const ref = String(url.searchParams.get('r') || '').replace(/^img:/, '');
    if (!/^[0-9a-f]{8,64}$/.test(ref)) return json({ error: 'bad_id' }, 400, cors);
    let data = null;
    if (env.FILES) {
      const obj = await env.FILES.get('img/' + id + '/' + ref);
      if (obj) data = await obj.text();
    }
    if (data === null) data = await env.SYNC.get('img:' + id + ':' + ref, 'text');
    if (data === null) return json({ error: 'not_found' }, 404, cors);
    return json({ url: data }, 200, cors);
  }

  /* 在庫を預ける。できるのは「置く」ことだけ */
  if (path === '/v1/event/close') {
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, cors);
    let body;
    try { body = await request.json(); } catch (e) { return json({ error: 'bad_json' }, 400, cors); }
    const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
    const num = (v) => Math.max(0, Math.min(99999, Math.round(Number(v) || 0)));
    const ticketId = str(body && body.ticketId, 40);
    if (!ticketId) return json({ error: 'no_ticket' }, 400, cors);
    const lines = (Array.isArray(body && body.lines) ? body.lines : []).slice(0, 120)
      .map((x) => ({
        itemId: str(x && x.itemId, 40),
        title: str(x && x.title, 80),
        bring: num(x && x.bring),
        back: (x && (x.back === '' || x.back == null)) ? null : num(x.back)
      })).filter((x) => x.itemId || x.title);
    if (!lines.length) return json({ error: 'empty' }, 400, cors);

    const key = 'events:' + id;
    const box = (await env.SYNC.get(key, 'json')) || [];
    box.unshift({
      id: crypto.randomUUID(),
      at: new Date().toISOString(),
      ticketId,
      ticketName: str(body && body.ticketName, 80),
      lines
    });
    await env.SYNC.put(key, JSON.stringify(box.slice(0, EVENT_IN_MAX)));
    return json({ ok: true, lines: lines.length }, 200, cors);
  }

  // ここから先は読むだけ
  if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405, cors);
  const st = await ownerState(env, id);
  if (!st) return json({ error: 'no_state', hint: 'まず METEO365 から同期してください' }, 404, cors);
  const sets = (st && st.settings) || {};
  const tickets = (sets.tickets || []).filter((t) => t && t.kind === 'event');

  if (path === '/v1/event/list') {
    /* 新しい日付のものから。日付の無いものは後ろへ */
    const list = tickets.map(eventFace).sort((a, b) => {
      if (!a.date) return 1;
      if (!b.date) return -1;
      return a.date < b.date ? 1 : a.date > b.date ? -1 : 0;
    });
    return json({ ok: true, events: list, name: 'だてメテオ' }, 200, cors);
  }

  if (path === '/v1/event/one') {
    const want = String(url.searchParams.get('id') || '');
    const t = tickets.filter((x) => String(x.id) === want)[0];
    if (!t) return json({ error: 'not_found' }, 404, cors);
    const items = sets.items || [];
    const byId = {};
    items.forEach((x) => { if (x && x.id) byId[x.id] = x; });
    const face = (x, row) => ({
      itemId: String(x.id),
      title: String(x.title || ''),
      kind: x.kind === 'goods' ? 'goods' : 'book',
      price: Math.max(0, Math.round(Number(x.price) || 0)),
      cover: imgRef(x.cover),
      bring: row ? Math.max(0, Math.round(Number(row.bring) || 0)) : 0,
      back: (row && row.back != null) ? Math.max(0, Math.round(Number(row.back) || 0)) : null
    });
    const lines = (t.stock || []).map((row) => {
      const x = byId[row.itemId];
      return x ? face(x, row) : null;
    }).filter(Boolean);
    const taken = {};
    lines.forEach((l) => { taken[l.itemId] = true; });
    // 券に入っていない頒布物。会場で足したくなったとき用
    const rest = items.filter((x) => x && x.id && !taken[x.id] && !x.archived).map((x) => face(x, null));
    return json({ ok: true, event: eventFace(t), lines, more: rest }, 200, cors);
  }

  return json({ error: 'not_found' }, 404, cors);
}

/* 会場から届いた在庫。取り込むのは持ち主だけ */
async function eventInbox(request, env, cors, id) {
  const key = 'events:' + id;

  if (request.method === 'GET') {
    const box = (await env.SYNC.get(key, 'json')) || [];
    return json({ ok: true, items: box }, 200, cors);
  }
  if (request.method === 'DELETE') {
    let body = null;
    try { body = await request.json(); } catch (e) { /* 本文なしは「ぜんぶ」 */ }
    const ids = (body && Array.isArray(body.ids)) ? body.ids.map(String) : null;
    if (!ids) { await env.SYNC.delete(key); return json({ ok: true, left: 0 }, 200, cors); }
    const box = ((await env.SYNC.get(key, 'json')) || [])
      .filter((x) => ids.indexOf(String(x && x.id)) < 0);
    await env.SYNC.put(key, JSON.stringify(box));
    return json({ ok: true, left: box.length }, 200, cors);
  }
  return json({ error: 'method_not_allowed' }, 405, cors);
}

/* ---------------- ROOM RESERVE の予定を取り次ぐ ----------------

   ルームシェアの予定表（別に立てている Next.js のアプリ）は CORS を返さないので、
   ブラウザから直には読めない。ここが代わりに取りに行って、そのまま返す。

   向こうのアプリには一切さわらない。GET で読むだけ。
   踏み台にされないよう、行き先は vercel.app の /api/rooms/<id>/events に限る。 */

const ROOM_HOST = /(^|\.)vercel\.app$/;
const ROOM_ID = /^[A-Za-z0-9_-]{6,64}$/;

async function roomReserve(request, env, cors, url) {
  if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405, cors);

  const base = String(url.searchParams.get('base') || '').trim();
  const room = String(url.searchParams.get('room') || '').trim();
  if (!ROOM_ID.test(room)) return json({ error: 'bad_room' }, 400, cors);

  let origin;
  try { origin = new URL(base); } catch (e) { return json({ error: 'bad_base' }, 400, cors); }
  if (origin.protocol !== 'https:' || !ROOM_HOST.test(origin.hostname)) {
    return json({ error: 'base_not_allowed', message: 'vercel.app の https だけ通します' }, 400, cors);
  }

  const target = origin.origin + '/api/rooms/' + encodeURIComponent(room) + '/events';
  let res;
  try {
    res = await fetch(target, { headers: { accept: 'application/json' }, cf: { cacheTtl: 0 } });
  } catch (e) {
    return json({ error: 'room_unreachable', message: String(e && e.message || e) }, 502, cors);
  }

  const text = await res.text();
  if (!res.ok) {
    return json({ error: 'room_error', status: res.status, message: text.slice(0, 300) }, 502, cors);
  }
  let data;
  try { data = JSON.parse(text); } catch (e) {
    return json({ error: 'room_not_json', message: text.slice(0, 300) }, 502, cors);
  }
  /* 予定のほかに、日付へ付けたもの（勤務種別など）が入っていることがある。
     向こうがどのキーで返すかは決められないので、events 以外をそのまま渡し、
     どれが勤務種別かはアプリ側で見分ける。大きすぎるものは落とす */
  const extra = {};
  const take = (into, k, v) => {
    if (!v || typeof v !== 'object') return;
    if (JSON.stringify(v).length > 200000) return;
    into[k] = v;
  };
  Object.keys(data || {}).forEach((k) => {
    if (k !== 'events') take(extra, k, data[k]);
  });

  /* 向こうでは「日付に付けた印」（勤務種別）が予定とは別のもので、
     /events には入っていないことがある。そのときだけ、隣の入口も見に行く。
     読むだけで、無ければ黙って諦める（予定の取り込みは止めない） */
  const tried = [];
  if (!Object.keys(extra).length) {
    for (const path of ROOM_MARK_PATHS) {
      const at = origin.origin + '/api/rooms/' + encodeURIComponent(room) + '/' + path;
      tried.push(path);
      try {
        const r = await fetch(at, { headers: { accept: 'application/json' }, cf: { cacheTtl: 0 } });
        if (!r.ok) continue;
        const t = await r.text();
        let d;
        try { d = JSON.parse(t); } catch (e) { continue; }
        take(extra, path, d);
        if (extra[path]) break;              // 見つかったら、そこでやめる
      } catch (e) { /* つながらない入口は飛ばす */ }
    }
  }

  return json({
    ok: true,
    events: Array.isArray(data.events) ? data.events : [],
    extra,
    keys: Object.keys(data || {}).slice(0, 40),
    tried
  }, 200, cors);
}

/* 「日付に付けた印」がありそうな入口。/events に入っていないときだけ見に行く */
const ROOM_MARK_PATHS = ['day-marks', 'daymarks', 'marks', 'day-mark'];

/* ---------------- ROOM RESERVE の見張り ----------------

   1時間ごとに向こうの予定表を見に行き、前に見たときと違っていたら
   ・持ち主のメールへ知らせる
   ・アプリのホームに出すぶんを、ここに溜めておく
   の2つをする。アプリは閉じているあいだ動けないので、ここの役目になる。

   向こうのアプリには一切さわらない（読むだけ）のは、取り込みと同じ。

   KV
     roomwatch:<id>        見張りの設定と、前に見たときの姿、溜めてある変更
     roomwatch:<id>:hour   その時間ぶんを見たかどうかの印（1時間に1回にする）

   メールの出し口は2つ。どちらか片方が入っていれば送る。
     1) env.MAIL        … Cloudflare Email Routing の send_email バインド（無料）
     2) env.RESEND_KEY  … Resend の API キー（env.MAIL_FROM に差出人）
   どちらも無いときは、メールは送らずホームに出すぶんだけ溜める。 */

const RW_MAX_CHANGES = 60;      // 溜めておく変更の数（これを超えたら古いほうから捨てる）
const RW_KEEP_DAYS = 30;        // 見張りの控えを置いておく日数（触られなければ消える）

function rwKey(id) { return 'roomwatch:' + id; }

/** 見張りの設定を読む。無ければ null */
async function rwGet(env, id) {
  return (await env.SYNC.get(rwKey(id), 'json')) || null;
}

async function rwPut(env, id, v) {
  await env.SYNC.put(rwKey(id), JSON.stringify(v),
    { expirationTtl: 60 * 60 * 24 * RW_KEEP_DAYS });
}

/**
 * 向こうの1件を、見くらべられる形にする。
 * 取り込みのほう（js/roomreserve.js の toPlan）は「時間の登録」だけを見るが、
 * 見張りは何が変わっても知らせたいので、締切やイベントも入れる。
 */
function rwItem(e) {
  if (!e || typeof e !== 'object') return null;
  const id = String(e.id || '');
  if (!id) return null;
  return {
    id,
    kind: String(e.kind || '').slice(0, 20),
    date: String(e.date || e.dateKey || '').slice(0, 10),
    start: String(e.startTime || e.start || '').slice(0, 5),
    min: Number.isFinite(+e.durationMin) ? Math.round(+e.durationMin) : 0,
    title: String(e.title || e.name || '').slice(0, 60),
    home: rwHome(e),
    note: rwNote(e)
  };
}

/* 備考。向こうの画面で自由に書けるところ。
   どのキーで入ってくるかは向こう次第なので、それらしい名前を順に見て、
   見つからなければ題（title / name）を使う。
   在宅の可否は別に持つので、ここでは拾わない。 */
const RW_NOTE_FIELDS = [
  'memo', 'note', 'notes', 'comment', 'remark', 'remarks',
  'description', 'detail', 'details', 'text', 'body', '備考', 'メモ'
];

function rwNote(e) {
  for (const k of RW_NOTE_FIELDS) {
    const t = String(e[k] == null ? '' : e[k]).trim();
    if (t) return t.slice(0, 120);
  }
  /* それらしいキーが無ければ、題を備考として扱う。
     向こうは1行ぶんの自由入力をここへ入れてくることがある */
  return String(e.title || e.name || '').trim().slice(0, 120);
}

/* 画面とメールに出す備考。在宅の可否と、自由入力をつなげる */
function rwMemo(x) {
  const bits = [];
  const home = rwHomeJa(x && x.home);
  if (home) bits.push('在宅' + home);
  const note = String((x && x.note) || '').trim();
  // 題をそのまま備考にしていると、在宅の可否と同じ字になることがある
  if (note && bits.indexOf(note) < 0 && note !== home) bits.push(note);
  return bits.join(' / ');
}

/* 在宅の可否。アプリ側と同じ見かたをする（ok / ng と、日本語の「可」「不可」） */
const RW_HOME_FIELDS = ['homeStatus', 'home', 'homeOk', 'stayHome', '在宅'];

function rwHome(e) {
  for (const k of RW_HOME_FIELDS) {
    const v = e[k];
    if (v === true) return 'ok';
    if (v === false) return 'ng';
    const t = String(v == null ? '' : v).trim();
    if (!t || t.length > 20) continue;
    if (/^(ng|no|false)$/i.test(t) || t.includes('不可')) return 'ng';
    if (/^(ok|yes|true)$/i.test(t) || t.includes('可')) return 'ok';
  }
  return '';
}

/** 見くらべるときの持ち物。中身が同じなら同じ字になる */
function rwFinger(x) {
  return [x.kind, x.date, x.start, x.min, x.title, x.home, x.note].join('\u0001');
}

/**
 * 前に見たときと、いまの姿のちがい。
 * @returns {Array} [{what:'added'|'changed'|'removed', now, was}]
 */
function rwDiff(before, after) {
  const was = {};
  (before || []).forEach((x) => { if (x && x.id) was[x.id] = x; });
  const out = [];
  (after || []).forEach((x) => {
    const b = was[x.id];
    if (!b) { out.push({ what: 'added', now: x }); return; }
    if (rwFinger(b) !== rwFinger(x)) out.push({ what: 'changed', now: x, was: b });
    delete was[x.id];
  });
  Object.keys(was).forEach((k) => out.push({ what: 'removed', was: was[k] }));
  return out;
}

/**
 * 勤務種別の変わりぶん。向こうを正とするので、
 * 付いた・変わった・外れたをそのまま並べる。
 * @returns {Array} [{what, duty:{date, now, was}}]
 */
function rwDutyDiff(before, after) {
  const was = (before && typeof before === 'object') ? before : {};
  const now = (after && typeof after === 'object') ? after : {};
  const out = [];
  Object.keys(now).sort().forEach((date) => {
    if (was[date] === now[date]) return;
    out.push({ what: was[date] ? 'duty-changed' : 'duty-added',
      duty: { date, now: now[date], was: was[date] || '' } });
  });
  Object.keys(was).sort().forEach((date) => {
    if (now[date] === undefined) {
      out.push({ what: 'duty-removed', duty: { date, now: '', was: was[date] } });
    }
  });
  return out;
}

const RW_DUTY_JA = { office: '出社', remote: 'リモートワーク', stay: '泊まり勤務' };

/** 変更1つを、人が読める1行にする */
function rwLine(c) {
  if (c.duty) {
    const d = c.duty;
    const ja = (k) => RW_DUTY_JA[k] || k || 'なし';
    if (c.what === 'duty-added') return '勤務　' + d.date + '　' + ja(d.now);
    if (c.what === 'duty-removed') return '勤務　' + d.date + '　' + ja(d.was) + ' → なし';
    return '勤務　' + d.date + '　' + ja(d.was) + ' → ' + ja(d.now);
  }
  const x = c.now || c.was || {};
  const when = rwWhen(x);
  if (c.what === 'added') return '追加　' + when + rwTail(x);
  if (c.what === 'removed') return '取消　' + when + rwTail(x);
  const b = c.was || {};
  const parts = [];
  if (rwWhen(b) !== when) parts.push(rwWhen(b) + ' → ' + when);
  if ((b.home || '') !== (x.home || '')) {
    parts.push('在宅 ' + (rwHomeJa(b.home) || 'なし') + ' → ' + (rwHomeJa(x.home) || 'なし'));
  }
  if ((b.note || '') !== (x.note || '')) {
    parts.push('備考 ' + (b.note || '(なし)') + ' → ' + (x.note || '(なし)'));
  }
  if ((b.kind || '') !== (x.kind || '')) parts.push('種類 ' + (b.kind || '-') + ' → ' + (x.kind || '-'));
  return '変更　' + when + '（' + (parts.join(' / ') || '中身') + '）';
}

function rwWhen(x) {
  if (!x) return '';
  const t = x.start ? ' ' + x.start + (x.min > 0 ? '〜' + rwEnd(x.start, x.min) : '〜') : '';
  return (x.date || '日付なし') + t;
}

function rwTail(x) {
  const bits = [];
  const memo = rwMemo(x);
  if (memo) bits.push(memo);
  if (x.kind && x.kind !== 'normal') bits.push(x.kind);
  return bits.length ? '（' + bits.join(' / ') + '）' : '';
}

function rwHomeJa(v) { return v === 'ok' ? '可能' : v === 'ng' ? '不可' : ''; }

function rwEnd(hhmm, min) {
  const p = String(hhmm).split(':');
  const t = (((+p[0] * 60 + +p[1] + min) % 1440) + 1440) % 1440;
  const two = (n) => (n < 10 ? '0' : '') + n;
  return two(Math.floor(t / 60)) + ':' + two(t % 60);
}

/* ---- 勤務種別（日付に付けた印） ----

   向こうにも「出社／リモート／泊まり勤務」を日付に付けてある。
   どのキーで返ってくるかは向こう次第なので、決め打ちにしない。
   「勤務らしい名前のキー」を探し、その中身の言葉で3つに振り分ける。
   アプリ側（js/roomreserve.js）と同じ見かたをする。 */

const RW_DUTY_WORDS = [
  { kind: 'stay', re: /泊|stay|overnight|宿泊/i },
  { kind: 'remote', re: /リモート|在宅|テレワーク|remote|wfh|telework/i },
  { kind: 'office', re: /出社|出勤|通勤|office|onsite|on-site|commute/i }
];

const RW_DUTY_KEY = new RegExp(
  'duty|dutie|day ?mark|daymark|work ?style|work ?type|work ?kind'
  + '|shift|attendance|kinmu|勤務|出勤形態|勤務形態|勤務種別'
  + '|^type$|^mark$|^kind$|^status$', 'i');

function rwDutyWord(v) {
  if (typeof v === 'number' || typeof v === 'boolean') return '';
  const t = String(v == null ? '' : v).trim();
  if (!t || t.length > 40) return '';
  for (const w of RW_DUTY_WORDS) if (w.re.test(t)) return w.kind;
  return '';
}

/* ひとかたまりの中から、勤務らしいキーを探す。入れ子は3段まで */
function rwDutyIn(o, any, depth) {
  if (!o || typeof o !== 'object' || (depth || 0) > 3) return '';
  for (const k of Object.keys(o)) {
    const v = o[k];
    const looks = any || RW_DUTY_KEY.test(k);
    if (looks) {
      const d = rwDutyWord(v);
      if (d) return d;
    }
    if (v && typeof v === 'object') {
      const deep = rwDutyIn(v, looks, (depth || 0) + 1);
      if (deep) return deep;
    }
  }
  return '';
}

const RW_DATE_FIELDS = ['dateKey', 'date', 'day', 'ymd', 'on'];
const RW_ISO = /^\d{4}-\d{2}-\d{2}$/;

function rwDateOf(x) {
  if (!x || typeof x !== 'object') return '';
  for (const k of RW_DATE_FIELDS) if (RW_ISO.test(String(x[k] || ''))) return String(x[k]);
  return '';
}

/** 向こうの返事から「日付 → 勤務」を組み立てる */
function rwDutiesFrom(events, extra) {
  const map = {};
  const put = (date, kind) => { if (RW_ISO.test(date) && kind) map[date] = kind; };

  (events || []).forEach((e) => {
    const date = rwDateOf(e);
    if (!date) return;
    put(date, rwDutyIn(e, false, 0));
  });

  const walk = (o, depth) => {
    if (!o || typeof o !== 'object' || depth > 4) return;
    if (Array.isArray(o)) {
      o.forEach((x) => {
        const date = rwDateOf(x);
        if (date) put(date, rwDutyIn(x, true, 0));
        else walk(x, depth + 1);
      });
      return;
    }
    Object.keys(o).forEach((k) => {
      const v = o[k];
      if (RW_ISO.test(k)) {
        put(k, typeof v === 'object' ? rwDutyIn(v, true, 0) : rwDutyWord(v));
        return;
      }
      walk(v, depth + 1);
    });
  };
  walk(extra, 0);
  return map;
}

/** 向こうの予定表を取ってきて、見くらべられる形にして返す */
async function rwFetch(base, room) {
  if (!ROOM_ID.test(String(room || ''))) throw new Error('bad_room');
  let origin;
  try { origin = new URL(String(base || '')); } catch (e) { throw new Error('bad_base'); }
  if (origin.protocol !== 'https:' || !ROOM_HOST.test(origin.hostname)) {
    throw new Error('base_not_allowed');
  }
  const at = origin.origin + '/api/rooms/' + encodeURIComponent(room);
  const res = await fetch(at + '/events', { headers: { accept: 'application/json' }, cf: { cacheTtl: 0 } });
  if (!res.ok) throw new Error('room_error_' + res.status);
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch (e) { throw new Error('room_not_json'); }
  const raw = Array.isArray(data) ? data : (Array.isArray(data.events) ? data.events : []);
  const out = [];
  raw.forEach((e) => { const x = rwItem(e); if (x) out.push(x); });
  // 並びは向こう任せなので、こちらでそろえる（並びだけの違いを変更と見ないため）
  out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  /* 日付に付けた印（勤務種別）。events に混ざっていることもあるし、
     別の入口にあることもある。無ければ黙って諦める（予定の見張りは止めない） */
  const extra = {};
  if (!Array.isArray(data)) {
    Object.keys(data || {}).forEach((k) => {
      if (k === 'events') return;
      const v = data[k];
      if (v && typeof v === 'object' && JSON.stringify(v).length <= 200000) extra[k] = v;
    });
  }
  if (!Object.keys(extra).length) {
    for (const path of ROOM_MARK_PATHS) {
      try {
        const r = await fetch(at + '/' + path, { headers: { accept: 'application/json' }, cf: { cacheTtl: 0 } });
        if (!r.ok) continue;
        const d = JSON.parse(await r.text());
        if (d && typeof d === 'object' && JSON.stringify(d).length <= 200000) {
          extra[path] = d;
          break;
        }
      } catch (e) { /* 無ければ次へ */ }
    }
  }

  return { items: out, duties: rwDutiesFrom(raw, extra) };
}

/**
 * 1人ぶんを見に行く。
 * @param {boolean} [force] 1時間の決まりを飛ばす（手で確かめるとき）
 * @returns {Promise<object>} 何が起きたか（画面に出すため）
 */
async function roomWatchOne(env, id, now, force) {
  const w = await rwGet(env, id);
  if (!w || !w.enabled || !w.base || !w.room) return { ran: false, why: 'off' };

  /* 見に行くのは、その時間のうち1回だけ。
     Cron は毎分来るので、00分の回で走り、01分から59分の回は見送る。
     「00分ちょうどでなければ走らない」にはしない——Cloudflare の Cron は
     少し遅れて起きることがあり、そうすると、その時間ぶんが丸ごと
     抜け落ちてしまうため。その時間の最初の回で走る、としてある */
  const hourKey = rwKey(id) + ':hour';
  const hour = new Date(now).toISOString().slice(0, 13);   // 'YYYY-MM-DDTHH'
  if (!force) {
    if ((await env.SYNC.get(hourKey, 'text')) === hour) return { ran: false, why: 'done' };
    // 先に印を付ける。同じ時間にもう一度呼ばれても二度見に行かない
    await env.SYNC.put(hourKey, hour, { expirationTtl: 60 * 60 * 3 });
  }

  let got;
  try {
    got = await rwFetch(w.base, w.room);
  } catch (e) {
    w.lastAt = new Date(now).toISOString();
    w.lastOk = false;
    w.why = String((e && e.message) || e).slice(0, 200);
    await rwPut(env, id, w);
    return { ran: true, ok: false, why: w.why };
  }

  const after = got.items;
  const duties = got.duties || {};
  const first = !Array.isArray(w.snap);
  const found = first ? [] : rwDiff(w.snap, after)
    /* 勤務種別の変わりぶんも、同じ並びに混ぜる。
       向こうを正として取り込むので、変わったことは知らせる */
    .concat(first ? [] : rwDutyDiff(w.duties, duties));

  w.snap = after;
  w.duties = duties;
  w.lastAt = new Date(now).toISOString();
  w.lastOk = true;
  w.why = '';
  w.count = after.length;

  const at = new Date(now).toISOString();
  let mailed = false, pushed = false, put = null;

  /* カレンダーへは先に入れる。知らせを見てアプリを開いたときには、
     もう入っているようにしたい。
     はじめの1回でも入れる——知らせないだけで、向こうにいま載っているぶんは
     こちらにも要る（入れないと、最初の一式はずっと入らないままになる）。
     二度入れは seen が止めるので、押し直しても増えない */
  if (w.auto !== false && (first || found.length)) {
    try { put = await rwImport(env, id, after, duties, now); } catch (e) { put = null; }
    if (put && put.wrote) w.importedAt = at;
  }

  if (found.length) {
    /* 溜めるのは新しいものから。同じ予定の続けざまの変更も、
       そのまま並べる（あとで見て経緯が分かるように） */
    const rows = found.map((c) => ({ at, what: c.what, line: rwLine(c), date: (c.now || c.was || {}).date || '' }));
    w.changes = rows.concat(Array.isArray(w.changes) ? w.changes : []).slice(0, RW_MAX_CHANGES);
    w.changedAt = at;
    mailed = await rwMail(env, w, found);
    if (mailed) w.mailedAt = at;
    pushed = await rwPush(env, id, found);
  }
  await rwPut(env, id, w);

  return {
    ran: true, ok: true, first,
    changed: found.length, total: after.length, mailed, pushed,
    put: put || null,
    lines: found.map(rwLine).slice(0, 20)
  };
}

/* 知らせの題。持ち主が決めた文言 */
const RW_SUBJECT = '[要確認]ROOM RESERVEに更新';

/**
 * 変更1つを、メールに並べる3行にする。
 *   ・追加　
 *   2026-11-05 10:00〜11:00
 *   （在宅不可）
 * メモ（在宅の可否）が付いていない回は、3行目を出さない。
 */
function rwMailBlock(c) {
  if (c.duty) {
    const ja = (k) => RW_DUTY_JA[k] || k || 'なし';
    const label = c.what === 'duty-removed' ? '勤務を外す' : '勤務';
    return ['・' + label + '　', c.duty.date,
      '（' + (c.what === 'duty-added' ? ja(c.duty.now)
        : ja(c.duty.was) + ' → ' + ja(c.duty.now)) + '）'].join('\n');
  }
  const x = c.now || c.was || {};
  const label = c.what === 'added' ? '追加' : c.what === 'removed' ? '取消' : '変更';
  const when = c.what === 'changed' && c.was && rwWhen(c.was) !== rwWhen(x)
    ? rwWhen(c.was) + ' → ' + rwWhen(x)
    : rwWhen(x);
  const memo = rwMemo(x);
  const lines = ['・' + label + '　', when];
  if (memo) lines.push('（' + memo + '）');
  return lines.join('\n');
}

/** 溜まった変更をメールにして送る。送れたかどうかだけ返す */
async function rwMail(env, w, found) {
  const to = String(w.email || env.MAIL_TO || '').trim();
  if (!to || !/^[^@\s]+@[^@\s.]+\.[^@\s]+$/.test(to)) return false;
  const body = [
    'ROOM RESERVE の予定表に',
    '変更がありました。(自動検知)',
    '',
    found.map(rwMailBlock).join('\n\n'),
    '',
    '',
    '（このメールはMETEO365 のサーバから自動で送信しています）'
  ].join('\n');
  try {
    return await sendMail(env, to, RW_SUBJECT, body);
  } catch (e) {
    return false;
  }
}

/** 端末へも知らせる（通知を登録してあるときだけ） */
async function rwPush(env, id, found) {
  if (!env.VAPID_PUBLIC || !env.VAPID_PRIVATE) return false;
  const subs = (await env.SYNC.get('push:' + id + ':subs', 'json')) || [];
  if (!subs.length) return false;
  const head = rwLine(found[0]);
  const item = {
    id: 'roomwatch-' + Date.now(),
    title: RW_SUBJECT,
    body: found.length > 1 ? head + '　ほか' + (found.length - 1) + '件' : head,
    tag: 'roomwatch',
    url: '#/calendar'
  };
  try {
    const r = await deliver(env, subs, item);
    return r.sent > 0;
  } catch (e) {
    return false;
  }
}

/** メールを出せる支度があるか（/health で出す。宛先そのものは出さない） */
function mailReady(env) {
  if (!env || !env.MAIL_FROM) return false;      // 差出人はどちらの出し口でも要る
  return !!(env.MAIL || env.RESEND_KEY);
}

/**
 * メールを1通送る。出し口は2つ。どちらも差出人（MAIL_FROM）が要る。
 *   1) Cloudflare の send_email バインド（env.MAIL）
 *      確認済みの宛先（Destination address）へ出すぶんは、どの料金帯でも無料。
 *      差出人のドメインは Email Service に通しておくこと
 *      （wrangler email sending enable <ドメイン>）
 *   2) Resend（env.RESEND_KEY）
 * どちらも無ければ false。
 */
async function sendMail(env, to, subject, text) {
  const from = String((env && env.MAIL_FROM) || '').trim();
  if (!from) return false;
  if (env.MAIL) {
    await env.MAIL.send({ from, to, subject, text });
    return true;
  }
  if (env.RESEND_KEY) {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + env.RESEND_KEY,
        'content-type': 'application/json'
      },
      body: JSON.stringify({ from, to: [to], subject, text })
    });
    return res.ok;
  }
  return false;
}

/* ---------------- 見つけたぶんを、そのままカレンダーへ ----------------

   見張りが変更を見つけたら、こちらのカレンダー（同期の中身）にも入れる。
   アプリを開くのを待たなくてよいように、ここで書き込む。

   アプリ側の取り込み（js/roomreserve.js の pull）と同じ決まりで動く。
     ・入れるのは「時間の登録」（kind が normal）だけ
     ・向こうの id とこちらの予定の id を roomReserve.seen で結び付ける
     ・手で入れた予定には触らない（題が ROOM RESERVE のものだけ直す）
     ・向こうから消えたものは、今日からあとのぶんだけ下ろす
   同じ控え（seen）を使うので、アプリ側で取り込み直しても二重にならない。

   勤務種別（日付に付けた印）はここでは写さない。
   どのキーで来るかが向こう任せで、見分けはアプリ側に置いてあるため。 */

const RW_TITLE = 'ROOM RESERVE';

function rwUid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

/** 向こうの1件を、日常の予定の形にする。時間の登録でなければ null */
function rwPlan(x) {
  if (!x || x.kind !== 'normal') return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(x.date)) return null;
  if (!/^([01]?\d|2[0-3]):([0-5]\d)$/.test(x.start)) return null;
  const p = x.start.split(':');
  const start = (p[0].length < 2 ? '0' : '') + p[0] + ':' + p[1];
  const open = !(x.min > 0);
  return {
    srcId: x.id,
    date: x.date,
    start,
    end: open ? '' : rwEnd(start, x.min),
    memo: rwMemo(x)
  };
}

/**
 * 見つけたぶんを、同期の中身へ書き込む。
 * @returns {Promise<object|null>} 入れた数など。中身がまだ無ければ null
 */
async function rwImport(env, id, after, duties, now) {
  const raw = await env.SYNC.get('state:' + id, 'text');
  if (!raw) return null;
  let st;
  try { st = JSON.parse(raw); } catch (e) { return null; }
  if (!st || !st.settings) return null;

  const list = Array.isArray(st.settings.events) ? st.settings.events : (st.settings.events = []);
  const rr = st.settings.roomReserve || (st.settings.roomReserve = {});
  const link = (rr.seen && typeof rr.seen === 'object') ? rr.seen : {};
  const color = /^#[0-9a-fA-F]{6}$/.test(String(rr.color)) ? rr.color : '#00b3d4';

  const plans = [];
  after.forEach((x) => { const p = rwPlan(x); if (p) plans.push(p); });

  const mark = {}, used = {};
  let added = 0, changed = 0, removed = 0;

  const mine = (ev) => ev && ev.title === RW_TITLE;
  const byId = (eid) => list.filter((ev) => ev.id === eid)[0] || null;

  plans.forEach((p) => {
    let was = null;
    if (typeof link[p.srcId] === 'string') was = byId(link[p.srcId]);
    if (was && used[was.id]) was = null;
    if (!was) {
      // 控えに無いぶんは、日と時刻で探す（手で入れてあったものと重ねないため）
      was = list.filter((ev) => !used[ev.id] && ev.date === p.date
        && String(ev.start || '') === p.start
        && (!p.end || !ev.end || ev.end === p.end))[0] || null;
    }

    if (was) {
      used[was.id] = true;
      if (mine(was)) {
        let hit = false;
        if (was.date !== p.date) { was.date = p.date; hit = true; }
        if (String(was.start || '') !== p.start) { was.start = p.start; hit = true; }
        if (String(was.end || '') !== p.end) { was.end = p.end; hit = true; }
        if (String(was.memo || '') !== p.memo) { was.memo = p.memo; hit = true; }
        if (hit) changed++;
        mark[p.srcId] = was.id;
      } else {
        // 手で入れてあったぶん。重ねて入れないだけで、中身には触らない
        mark[p.srcId] = true;
      }
      return;
    }

    const ev = {
      id: rwUid(), date: p.date, days: 1, title: RW_TITLE,
      start: p.start, end: p.end, memo: p.memo, color,
      important: false, reminders: [], repeat: '', until: '', images: [],
      createdAt: new Date(now).toISOString()
    };
    list.push(ev);
    used[ev.id] = true;
    mark[p.srcId] = ev.id;
    added++;
  });

  // 向こうで消されたぶんを下ろす。過ぎた日は記録として残す
  const today = jstDate(now);
  Object.keys(link).forEach((src) => {
    if (mark[src]) return;
    const eid = link[src];
    if (typeof eid !== 'string') return;
    const ev = byId(eid);
    if (!ev || !mine(ev)) return;
    if (ev.date < today) { mark[src] = eid; return; }
    st.settings.events = st.settings.events.filter((o) => o.id !== ev.id);
    removed++;
  });

  /* 勤務種別は、向こうを正として取り込む。
     こちらで決めてある日も、向こうと食い違っていれば向こうに合わせる
     （向こうは人と共有の予定表で、そこが決まりごとの出どころなので）。
     泊まり勤務の日は案件のほうも休みにする——アプリの setDuty と同じ後始末 */
  let duty = 0;
  if (duties && typeof duties === 'object') {
    const map = st.settings.duties || (st.settings.duties = {});
    Object.keys(duties).forEach((date) => {
      if (!RW_ISO.test(date)) return;
      const next = duties[date];
      if (!RW_DUTY_JA[next] || map[date] === next) return;
      const wasStay = map[date] === 'stay';
      map[date] = next;
      if (next === 'stay' && !wasStay) rwAddStayHoliday(st, date);
      else if (wasStay && next !== 'stay') rwDropStayHoliday(st, date);
      duty++;
    });
  }

  if (!added && !changed && !removed && !duty) {
    return { added: 0, changed: 0, removed: 0, duty: 0, wrote: false };
  }

  rr.seen = mark;
  rr.lastAt = new Date(now).toISOString();
  st.savedAt = new Date(now).toISOString();

  const payload = JSON.stringify(st);
  if (payload.length > MAX_BYTES) {
    return { added, changed, removed, duty, wrote: false, why: 'too_large' };
  }
  const cur = (await env.SYNC.get('meta:' + id, 'json')) || { rev: 0 };
  await env.SYNC.put('state:' + id, payload);
  await env.SYNC.put('meta:' + id, JSON.stringify({
    rev: (cur.rev || 0) + 1,
    savedAt: st.savedAt,
    updatedAt: new Date(now).toISOString(),
    size: payload.length,
    by: '見張り'
  }));
  return { added, changed, removed, duty, wrote: true };
}

/* 泊まり勤務の日は、案件のほうも休みにする。
   もともと自分で休みにしていた日は、そのまま自分のものとして扱う
   （あとで勤務が外れたときに、勝手に休みを消さないため）。
   アプリの store.js と同じ決まりで動かす */
function rwAddStayHoliday(st, date) {
  const s2 = st.settings;
  if ((s2.holidays || []).indexOf(date) >= 0) return;
  s2.holidays = (s2.holidays || []).concat([date]);
  if ((s2.stayHolidays || []).indexOf(date) < 0) {
    s2.stayHolidays = (s2.stayHolidays || []).concat([date]);
  }
}

/* 自分で付けた休みはそのまま。泊まり勤務で付いたものだけ外す */
function rwDropStayHoliday(st, date) {
  const s2 = st.settings;
  if ((s2.stayHolidays || []).indexOf(date) < 0) return;
  s2.stayHolidays = s2.stayHolidays.filter((d) => d !== date);
  s2.holidays = (s2.holidays || []).filter((d) => d !== date);
}

/** 毎分の Cron から。見張りを登録してある人ぶんだけ回る */
async function roomWatchAll(env, scheduledTime) {
  if (!env.SYNC) return;
  const now = Number(scheduledTime) || Date.now();
  const list = await env.SYNC.list({ prefix: 'roomwatch:' });
  for (const k of list.keys) {
    if (k.name.endsWith(':hour')) continue;
    const id = k.name.slice('roomwatch:'.length);
    try { await roomWatchOne(env, id, now, false); } catch (e) { /* 1人で止めない */ }
  }
}

/* アプリとのやりとり。
     GET    /v1/roomwatch        いまの様子と、溜まっている変更
     PUT    /v1/roomwatch        見張りの登録（URL・宛先・入切）
     POST   /v1/roomwatch/run    いますぐ1回見に行く
     POST   /v1/roomwatch/seen   溜まっている変更を片づける */
async function roomWatchApi(request, env, cors, url, id) {
  if (!env.SYNC) return json({ error: 'kv_not_bound' }, 500, cors);
  const tail = url.pathname.slice('/v1/roomwatch'.length);

  if (tail === '' && request.method === 'GET') {
    const w = (await rwGet(env, id)) || {};
    return json({
      enabled: !!w.enabled,
      // 見つけたぶんを、そのままカレンダーへ入れるか（既定は入れる）
      auto: w.auto !== false,
      base: w.base || '', room: w.room || '',
      // 宛先は控えてあるかどうかだけ出す（そのまま返さない）
      mail: !!w.email,
      mailReady: mailReady(env),
      lastAt: w.lastAt || '', lastOk: w.lastOk !== false, why: w.why || '',
      count: w.count || 0,
      changedAt: w.changedAt || '', mailedAt: w.mailedAt || '',
      importedAt: w.importedAt || '',
      changes: Array.isArray(w.changes) ? w.changes : []
    }, 200, cors);
  }

  if (tail === '' && request.method === 'PUT') {
    const body = await request.json().catch(() => ({}));
    const w = (await rwGet(env, id)) || {};
    if (body.base !== undefined || body.room !== undefined) {
      const base = String(body.base || '').trim();
      const room = String(body.room || '').trim();
      if (!ROOM_ID.test(room)) return json({ error: 'bad_room' }, 400, cors);
      let origin;
      try { origin = new URL(base); } catch (e) { return json({ error: 'bad_base' }, 400, cors); }
      if (origin.protocol !== 'https:' || !ROOM_HOST.test(origin.hostname)) {
        return json({ error: 'base_not_allowed' }, 400, cors);
      }
      // 見る先が変わったら、前の姿は当てにならない
      if (w.base !== origin.origin || w.room !== room) { delete w.snap; w.changes = []; }
      w.base = origin.origin;
      w.room = room;
    }
    if (body.email !== undefined) {
      const m = String(body.email || '').trim().slice(0, 254);
      if (m && !/^[^@\s]+@[^@\s.]+\.[^@\s]+$/.test(m)) {
        return json({ error: 'bad_email' }, 400, cors);
      }
      w.email = m;
    }
    if (body.enabled !== undefined) w.enabled = !!body.enabled;
    if (body.auto !== undefined) w.auto = !!body.auto;
    if (!w.base || !w.room) return json({ error: 'bad_room' }, 400, cors);
    await rwPut(env, id, w);
    return json({ ok: true, enabled: !!w.enabled, auto: w.auto !== false,
      mail: !!w.email, mailReady: mailReady(env) }, 200, cors);
  }

  if (tail === '/run' && request.method === 'POST') {
    const r = await roomWatchOne(env, id, Date.now(), true);
    return json(r, 200, cors);
  }

  if (tail === '/seen' && request.method === 'POST') {
    const w = await rwGet(env, id);
    if (w) { w.changes = []; w.seenAt = new Date().toISOString(); await rwPut(env, id, w); }
    return json({ ok: true }, 200, cors);
  }

  return json({ error: 'not_found' }, 404, cors);
}


/* ---------------- レシートの読み取り（OpenAI） ----------------

   アプリが R2 に置いた写真を、ここから OpenAI へ渡して JSON で受け取る。
   鍵はここ（Worker の secret）にだけ置き、アプリ側には一切渡さない。

   使う量を抑えるための決めごと
     ・返すのは JSON だけ。レシート全文の書き起こしは求めない
     ・道具（Web検索・ファイル検索）は付けない
     ・max_output_tokens で頭を打つ
     ・推論の出力は既定で切る（OPENAI_REASONING）
     ・まず軽いほう（OPENAI_MODEL）で読む。
       合計が合わない・不鮮明だと言われたときだけ、強いほう
       （OPENAI_MODEL_STRONG）で読み直す

   設定（Worker の Settings）
     secret OPENAI_API_KEY        …… OpenAI の API キー
     var    OPENAI_MODEL          …… ふだん使うモデルID
     var    OPENAI_MODEL_STRONG   …… 読み直すときのモデルID
     var    OPENAI_REASONING      …… 推論の深さ（空にすると項目ごと送らない）
     var    OPENAI_MAX_TOKENS     …… 返してよい長さ
     var    OPENAI_BASE           …… 既定 https://api.openai.com/v1 */

const OCR_DEFAULTS = {
  model: 'gpt-5.6-luna',
  strong: 'terra',
  reasoning: 'none',
  maxTokens: 1200,
  base: 'https://api.openai.com/v1'
};
const OCR_MAX_IMAGE = 8 * 1024 * 1024;    // これより大きい画像は送らない

/* 受け取りたい形。ここから外れた返事は通さない */
const RECEIPT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['store', 'date', 'total', 'items', 'itemsComplete', 'confidence', 'unclear'],
  properties: {
    store: { type: ['string', 'null'], description: '店舗名。読めなければ null' },
    date: { type: ['string', 'null'], description: 'YYYY-MM-DD。読めなければ null' },
    total: { type: ['number', 'null'], description: '合計金額（税込・円）。読めなければ null' },
    items: {
      type: 'array',
      description: '購入品目',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'price', 'qty'],
        properties: {
          name: { type: 'string' },
          price: { type: ['number', 'null'], description: 'その行の金額（円）' },
          qty: { type: ['number', 'null'], description: '個数。書いていなければ null' }
        }
      }
    },
    itemsComplete: { type: 'boolean', description: '品目をすべて拾えたか' },
    confidence: { type: 'number', description: '0〜1。読み取りの確からしさ' },
    unclear: { type: 'boolean', description: '字が潰れている・影で読めない箇所があるか' }
  }
};

const RECEIPT_PROMPT =
  'レシートの写真から次の項目だけを取り出し、指定の JSON で返してください。' +
  '全文の書き起こしや説明は不要です。' +
  '金額は円の数値のみ（記号・カンマなし）。日付は YYYY-MM-DD。' +
  '年が書かれていなければ、月日から最も近い過去の年を補ってください。' +
  '合計は「合計」「お買上げ計」など税込の総額を採り、お預り・お釣り・ポイントは合計にしません。' +
  '品目は商品名と金額の行だけを拾い、小計・値引・税・ポイントは品目に入れません。' +
  '読み取れない項目は null にし、推測で埋めないでください。' +
  '字が潰れて自信が持てないときは unclear を true にしてください。';

/* 名刺から拾いたいところ。顧客管理の欄にそのまま入る形にしておく */
const CARD_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['company', 'contact', 'title', 'email', 'tel', 'fax', 'zip', 'address', 'url', 'note', 'confidence', 'unclear'],
  properties: {
    company: { type: ['string', 'null'], description: '会社名・団体名。読めなければ null' },
    contact: { type: ['string', 'null'], description: '担当者の氏名。読めなければ null' },
    title: { type: ['string', 'null'], description: '部署・役職。読めなければ null' },
    email: { type: ['string', 'null'], description: 'メールアドレス。読めなければ null' },
    tel: { type: ['string', 'null'], description: '電話番号。携帯と代表があれば代表を優先' },
    fax: { type: ['string', 'null'], description: 'FAX番号。読めなければ null' },
    zip: { type: ['string', 'null'], description: '郵便番号。ハイフンあり（100-0001）' },
    address: { type: ['string', 'null'], description: '住所。郵便番号は含めない' },
    url: { type: ['string', 'null'], description: 'ウェブサイト。読めなければ null' },
    note: { type: ['string', 'null'], description: 'そのほか名刺に書いてあること。無ければ null' },
    confidence: { type: 'number', description: '0〜1。読み取りの確からしさ' },
    unclear: { type: 'boolean', description: '字が潰れている・影で読めない箇所があるか' }
  }
};

const CARD_PROMPT =
  '名刺の写真から次の項目だけを取り出し、指定の JSON で返してください。' +
  '全文の書き起こしや説明は不要です。' +
  '会社名は法人格（株式会社・有限会社など）も書いてあるとおりに含めてください。' +
  '氏名は姓と名のあいだを全角空白ひとつにそろえ、ふりがなやローマ字表記は含めないでください。' +
  '部署と役職が別々に書いてあるときは「部署 役職」の順につなげて title に入れてください。' +
  '電話番号は書いてあるとおりの区切りで返し、携帯（090・080・070）と代表番号が' +
  '両方あるときは代表番号を tel にしてください。' +
  '郵便番号は 100-0001 の形にし、address には含めないでください。' +
  '両面が写っているときは、日本語の面を優先して拾ってください。' +
  '読み取れない項目は null にし、推測で埋めないでください。' +
  '字が潰れて自信が持てないときは unclear を true にしてください。';

/* 読み取りの種類。増やすときはここに足す */
const OCR_KINDS = {
  receipt: { name: 'receipt', prompt: RECEIPT_PROMPT, schema: RECEIPT_SCHEMA, retry: needsRetry },
  card: { name: 'card', prompt: CARD_PROMPT, schema: CARD_SCHEMA, retry: cardNeedsRetry }
};

async function ocr(request, env, cors, url, id) {
  const rest = url.pathname.slice('/v1/ocr/'.length);

  // 設定できているかだけ返す。鍵そのものは絶対に返さない
  if (rest === 'status' && request.method === 'GET') {
    return json({
      ok: true,
      key: !!env.OPENAI_API_KEY,
      r2: !!env.FILES,
      model: env.OPENAI_MODEL || OCR_DEFAULTS.model,
      strongModel: env.OPENAI_MODEL_STRONG || OCR_DEFAULTS.strong,
      reasoning: env.OPENAI_REASONING === undefined ? OCR_DEFAULTS.reasoning : env.OPENAI_REASONING,
      maxTokens: Number(env.OPENAI_MAX_TOKENS || OCR_DEFAULTS.maxTokens),
      kinds: Object.keys(OCR_KINDS)
    }, 200, cors);
  }

  const spec = OCR_KINDS[rest];
  if (!spec || request.method !== 'POST') return json({ error: 'not_found' }, 404, cors);
  if (!env.OPENAI_API_KEY) return json({ error: 'no_api_key' }, 503, cors);
  if (!env.FILES) return json({ error: 'r2_not_bound' }, 500, cors);

  let body;
  try { body = await request.json(); } catch (e) { return json({ error: 'bad_json' }, 400, cors); }

  const fileId = String(body && body.fileId || '');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(fileId)) return json({ error: 'bad_id' }, 400, cors);

  const obj = await env.FILES.get('files/' + id + '/' + fileId);
  if (!obj) return json({ error: 'not_found' }, 404, cors);
  if (obj.size > OCR_MAX_IMAGE) return json({ error: 'too_large', max: OCR_MAX_IMAGE }, 413, cors);

  const type = (obj.httpMetadata && obj.httpMetadata.contentType) || 'image/jpeg';
  if (type.indexOf('image/') !== 0) return json({ error: 'not_image', type }, 400, cors);
  const dataUrl = 'data:' + type + ';base64,' + b64(new Uint8Array(await obj.arrayBuffer()));

  const light = String(body.model || env.OPENAI_MODEL || OCR_DEFAULTS.model);
  const strong = String(body.strongModel || env.OPENAI_MODEL_STRONG || OCR_DEFAULTS.strong);

  // 1回目は軽いほうで、画像も控えめに
  let pass = await askOpenAI(env, light, dataUrl, 'auto', spec);
  if (!pass.ok) return json(pass.body, pass.status, cors);

  let why = spec.retry(pass.data);
  let retried = false;
  // 2回目は強いほうで、画像も細かく見てもらう
  if (why && strong && !body.noRetry) {
    const again = await askOpenAI(env, strong, dataUrl, 'high', spec);
    if (again.ok) {
      retried = true;
      pass = again;
    }
  }

  return json({
    ok: true,
    data: pass.data,
    model: pass.model,
    retried,
    retryReason: retried ? why : '',
    usage: pass.usage
  }, 200, cors);
}

/* 読み直したほうがよいか。合わない・不鮮明のときだけ true */
function needsRetry(d) {
  if (!d) return 'no_data';
  if (d.unclear) return 'unclear';
  if (typeof d.confidence === 'number' && d.confidence < 0.6) return 'low_confidence';
  if (d.total === null || d.total === undefined || !(d.total > 0)) return 'no_total';
  if (!d.date) return 'no_date';

  const items = Array.isArray(d.items) ? d.items : [];
  const sum = items.reduce((a, x) => a + (Number(x && x.price) || 0), 0);
  // 品目の合計が総額を超えるのは読み違い。値引きや税で下回るのはふつうなので見逃す
  if (sum > d.total * 1.05 + 1) return 'items_over_total';
  // すべて拾えたと言うのに、総額と離れすぎているとき（税・値引きの幅を超える）
  if (items.length && d.itemsComplete && sum > 0 && sum < d.total * 0.7) return 'items_short';
  return '';
}

/* 名刺を読み直したほうがよいか。
   会社名か担当者名のどちらかは必ず載っているので、両方空なら読めていない */
function cardNeedsRetry(d) {
  if (!d) return 'no_data';
  if (d.unclear) return 'unclear';
  if (typeof d.confidence === 'number' && d.confidence < 0.6) return 'low_confidence';
  if (!String(d.company || '').trim() && !String(d.contact || '').trim()) return 'no_name';
  // 名刺に連絡先が1つも無いことはまずない
  if (!String(d.email || '').trim() && !String(d.tel || '').trim()
    && !String(d.address || '').trim()) return 'no_contact';
  return '';
}

/**
 * OpenAI に1回だけ聞く。
 * @param {string} detail 画像の見かた 'auto' | 'high'
 * @param {object} spec 読み取りの種類 {name, prompt, schema}
 */
async function askOpenAI(env, model, dataUrl, detail, spec) {
  const base = String(env.OPENAI_BASE || OCR_DEFAULTS.base).replace(/\/+$/, '');
  const maxTokens = Number(env.OPENAI_MAX_TOKENS || OCR_DEFAULTS.maxTokens);
  const effort = env.OPENAI_REASONING === undefined ? OCR_DEFAULTS.reasoning : String(env.OPENAI_REASONING);

  const payload = {
    model,
    input: [{
      role: 'user',
      content: [
        { type: 'input_text', text: spec.prompt },
        { type: 'input_image', image_url: dataUrl, detail }
      ]
    }],
    text: {
      format: {
        type: 'json_schema',
        name: spec.name,
        strict: true,
        schema: spec.schema
      }
    },
    max_output_tokens: maxTokens,
    // 道具は付けない（Web検索・ファイル検索を使わせない）
    tools: [],
    // 送った画像を向こうに残さない
    store: false
  };
  // 推論の深さ。空にしておけば項目ごと送らない（対応していないモデル向け）
  if (effort) payload.reasoning = { effort };

  let res;
  try {
    res = await fetch(base + '/responses', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + env.OPENAI_API_KEY,
        'content-type': 'application/json'
      },
      body: JSON.stringify(payload)
    });
  } catch (e) {
    return { ok: false, status: 502, body: { error: 'openai_unreachable', message: String(e && e.message || e) } };
  }

  const text = await res.text();
  if (!res.ok) {
    let detailMsg = text.slice(0, 600);
    try { detailMsg = JSON.parse(text).error?.message || detailMsg; } catch (e) { /* そのまま出す */ }
    return { ok: false, status: res.status === 401 ? 502 : res.status,
      body: { error: 'openai_error', status: res.status, model, message: detailMsg } };
  }

  let out;
  try { out = JSON.parse(text); } catch (e) {
    return { ok: false, status: 502, body: { error: 'openai_bad_json' } };
  }

  const content = pickText(out);
  if (!content) {
    return { ok: false, status: 502,
      body: { error: 'openai_empty', model, status: out.status || '', incomplete: out.incomplete_details || null } };
  }

  let data;
  try { data = JSON.parse(content); } catch (e) {
    return { ok: false, status: 502, body: { error: 'not_json', sample: content.slice(0, 200) } };
  }
  return { ok: true, data, model, usage: out.usage || null };
}

/* Responses の返事から、本文の文字だけを取り出す */
function pickText(out) {
  if (typeof out.output_text === 'string' && out.output_text) return out.output_text;
  const parts = [];
  for (const item of out.output || []) {
    for (const c of item.content || []) {
      if (typeof c.text === 'string') parts.push(c.text);
    }
  }
  return parts.join('');
}

/* バイト列を base64 に。まとめて渡すと積みが溢れるので小分けにする */
function b64(bytes) {
  let s = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(s);
}

/* ---------------- 外から届くもの（FANBOX の取り込み） ---------------- */

/**
 * FANBOX のページで動くブックマークレットからの預かり所。
 * 読み取りはしない。文字をそのまま置いておき、アプリ側が読み解く
 * （読み取りの決まりごとを1か所に集めておきたいため）。
 */
async function inbox(request, env, cors, id) {
  const key = 'inbox:' + id + ':fanbox';

  if (request.method === 'GET') {
    const rec = await env.SYNC.get(key, 'json');
    if (!rec) return json({ exists: false }, 200, cors);
    return json({
      exists: true, at: rec.at, from: rec.from || '', source: rec.source || '',
      rows: rec.rows || null, text: rec.text || ''
    }, 200, cors);
  }

  if (request.method === 'DELETE') {
    await env.SYNC.delete(key);
    return json({ ok: true }, 200, cors);
  }

  if (request.method === 'POST' || request.method === 'PUT') {
    let body;
    try { body = await request.json(); } catch (e) { return json({ error: 'bad_json' }, 400, cors); }

    // FANBOX の窓口から取れたとき（月ごとの金額そのもの）
    const rows = cleanRows(body && body.rows);
    const text = String(body && body.text || '');
    if (!rows.length && !text.trim()) return json({ error: 'empty' }, 400, cors);
    if (text.length > MAX_INBOX_BYTES) return json({ error: 'too_large' }, 413, cors);

    const rec = {
      at: new Date().toISOString(),
      from: String(body && body.from || '').slice(0, 80),
      source: rows.length ? 'api' : 'page',
      rows: rows.length ? rows : null,
      text: rows.length ? '' : text
    };
    // 置きっぱなしにしない。取り込まれなくても2週間で消える
    await env.SYNC.put(key, JSON.stringify(rec), { expirationTtl: INBOX_KEEP_DAYS * 24 * 3600 });
    return json({ ok: true, at: rec.at, rows: rows.length, length: rec.text.length }, 200, cors);
  }

  return json({ error: 'not_found' }, 404, cors);
}

/* ---------------- 外から届くもの（発注フォーム） ----------------

   発注は「1件ずつ」ではなく、1つの入れ物にまとめて置く。
   数が少なく（1日に数件）、アプリ側は常に一覧で見るため、
   出し入れが1回で済むほうが簡単で、KV の読み書きも減る。

   置き場： orders:<持ち主> → { list:[発注…] }

   照合の結果（status）はここに書く。PC と iPhone のどちらから触っても
   同じものを見るので、出先で受領にした案件が、家の PC でも受領になっている。 */

const MAX_ORDERS = 300;              // これを超えたら古いものから落とす
const ORDER_KEEP_DAYS = 180;         // 触っていない発注を置いておく日数
const ORDER_STATUS = ['new', 'matched', 'unmatched', 'done'];

async function orders(request, env, cors, url, id, ctx) {
  const key = 'orders:' + id;

  /* 発注ページの受け口から1件届いた */
  if (url.pathname === '/v1/inbox/order' && request.method === 'POST') {
    let body;
    try { body = await request.json(); } catch (e) { return json({ error: 'bad_json' }, 400, cors); }

    const order = cleanOrder(body);
    if (!order) return json({ error: 'bad_body' }, 400, cors);

    const box = (await env.SYNC.get(key, 'json')) || { list: [] };
    // 同じ受付番号が二度届いても増やさない（送り直しがあるため）
    if (box.list.some(o => o.id === order.id)) {
      return json({ ok: true, id: order.id, duplicate: true }, 200, cors);
    }
    box.list.unshift(order);
    await putOrders(env, key, box);

    // 届いたことに気付けるよう、登録してある端末へ知らせる。
    // 通知が送れなくても、発注を預かったことは変わらない
    const tell = notifyOrder(env, id, order);
    if (ctx && ctx.waitUntil) ctx.waitUntil(tell); else await tell.catch(() => {});

    return json({ ok: true, id: order.id }, 200, cors);
  }

  /* アプリが一覧を取りに来た */
  if (url.pathname === '/v1/inbox/orders' && request.method === 'GET') {
    const box = (await env.SYNC.get(key, 'json')) || { list: [] };
    return json({
      orders: box.list,
      count: box.list.length,
      unread: box.list.filter(o => o.status === 'new').length
    }, 200, cors);
  }

  /* 照合の結果を控える／消す */
  if (url.pathname.startsWith('/v1/inbox/orders/')) {
    const target = decodeURIComponent(url.pathname.slice('/v1/inbox/orders/'.length));
    const box = (await env.SYNC.get(key, 'json')) || { list: [] };
    const hit = box.list.filter(o => o.id === target)[0];
    if (!hit) return json({ error: 'not_found' }, 404, cors);

    if (request.method === 'DELETE') {
      box.list = box.list.filter(o => o.id !== target);
      await putOrders(env, key, box);
      return json({ ok: true }, 200, cors);
    }

    if (request.method === 'PATCH' || request.method === 'PUT') {
      let body;
      try { body = await request.json(); } catch (e) { return json({ error: 'bad_json' }, 400, cors); }
      if (body && ORDER_STATUS.indexOf(body.status) >= 0) {
        hit.status = body.status;
        hit.statusAt = new Date().toISOString();
      }
      if (body && typeof body.memo === 'string') hit.memo = orderText(body.memo, 500);
      if (body && typeof body.projectId === 'string') hit.projectId = orderText(body.projectId, 40);
      await putOrders(env, key, box);
      return json({ ok: true, order: hit }, 200, cors);
    }
  }

  return json({ error: 'not_found' }, 404, cors);
}

/**
 * 発注が届いたことを、登録してある端末へ知らせる。
 * 予定表（queue）は時刻が来たら送る仕組みなので、そちらには載せずに直接送る。
 */
async function notifyOrder(env, id, order) {
  if (!env.VAPID_PUBLIC || !env.VAPID_PRIVATE) return;      // 通知の鍵が無い
  const subsKey = 'push:' + id + ':subs';
  const subs = (await env.SYNC.get(subsKey, 'json')) || [];
  if (!subs.length) return;                                  // 宛先がまだ無い

  const r = await deliver(env, subs, {
    id: 'order-' + order.id,
    title: '新規発注が届きました',
    // 誰からかが分かると、開く前に見当がつく
    body: order.company + (order.serviceLabel ? '　' + order.serviceLabel : ''),
    tag: 'order-' + order.id,        // 発注ごとに分ける（まとめられて消えないように）
    url: '#/orders'
  });

  // 期限切れの宛先は落としておく（機種変のあとなど）
  if (r.gone.length) {
    await env.SYNC.put(subsKey, JSON.stringify(subs.filter(x => r.gone.indexOf(x.endpoint) < 0)));
  }
}

/* 古いものを落としてから置き直す。触っていないものは半年で消える */
async function putOrders(env, key, box) {
  const limit = new Date(Date.now() - ORDER_KEEP_DAYS * 24 * 3600 * 1000).toISOString();
  box.list = box.list
    .filter(o => o.status === 'new' || (o.statusAt || o.at || '') > limit)
    .slice(0, MAX_ORDERS);
  box.at = new Date().toISOString();
  await env.SYNC.put(key, JSON.stringify(box));
}

/* 届いた発注の形を整える。中身は信用せず、型と長さだけを見る */
function cleanOrder(o) {
  if (!o || typeof o !== 'object') return null;
  const id = orderText(o.id, 40);
  const company = orderText(o.company, 100);
  if (!id || !company) return null;

  return {
    id,
    at: /^\d{4}-\d{2}-\d{2}T/.test(String(o.at || '')) ? String(o.at) : new Date().toISOString(),
    company,
    person: orderText(o.person, 60),
    email: orderText(o.email, 254),
    service: orderText(o.service, 40),
    serviceLabel: orderText(o.serviceLabel, 80),
    deadline: /^\d{4}-\d{2}-\d{2}$/.test(String(o.deadline || '')) ? String(o.deadline) : '',
    format: orderText(o.format, 40),
    formatLabel: orderText(o.formatLabel, 80),
    note: orderText(o.note, 1000),
    country: orderText(o.country, 4),
    status: 'new',        // 照合はこれから。アプリ側で変える
    statusAt: '',
    memo: '',
    projectId: ''        // カレンダーに入れた案件。二度作らないための目印
  };
}

function orderText(v, max) {
  if (typeof v !== 'string') return '';
  return v.replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F\u200B-\u200D\uFEFF]/g, '')
    .trim()
    .slice(0, max);
}

/* 送られてきた月ごとの金額を、形だけ整える（中身は信用せず、型と桁だけ見る） */
function cleanRows(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const r of list.slice(0, MAX_INBOX_ROWS)) {
    const ym = String(r && r.ym || '');
    const amount = Math.round(Number(r && r.amount));
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym)) continue;
    if (!isFinite(amount) || amount < 0 || amount > 1e9) continue;
    out.push({
      ym,
      amount,
      fee: Math.max(0, Math.round(Number(r && r.fee) || 0)),
      net: Math.max(0, Math.round(Number(r && r.net) || 0))
    });
  }
  return out;
}

/* ---------------- 絵だけの置き場 ----------------

   チケットのロゴのような小さな絵を、本体（state）とは別の道で運ぶ。
   鍵はアプリ側が中身から作った16進（同じ絵なら同じ鍵）なので、
     ・同じ絵を二度置かない
     ・上書きが起きない＝端末どうしでぶつからない
   置き先は R2（無ければ KV）。持ち主ごとに分ける。 */

async function images(request, env, cors, url, id) {
  const key = url.pathname.slice('/v1/img/'.length);
  // 鍵に使えるのは16進だけ（パスを抜けられないように）
  if (!/^[0-9a-f]{8,64}$/.test(key)) return json({ error: 'bad_id' }, 400, cors);
  const r2key = 'img/' + id + '/' + key;
  const kvkey = 'img:' + id + ':' + key;

  try {
    if (request.method === 'PUT') {
      let body;
      try { body = await request.json(); } catch (e) { return json({ error: 'bad_json' }, 400, cors); }
      const data = String((body && body.url) || '');
      if (!/^data:image\//.test(data)) return json({ error: 'bad_body' }, 400, cors);
      if (data.length > MAX_IMG_BYTES) return json({ error: 'too_large', max: MAX_IMG_BYTES }, 413, cors);
      if (env.FILES) {
        await env.FILES.put(r2key, data, { httpMetadata: { contentType: 'text/plain; charset=utf-8' } });
      } else if (env.SYNC) {
        await env.SYNC.put(kvkey, data);
      } else {
        return json({ error: 'kv_not_bound' }, 500, cors);
      }
      return json({ ok: true, key: key, size: data.length }, 200, cors);
    }

    if (request.method === 'GET' || request.method === 'HEAD') {
      let data = null;
      if (env.FILES) {
        const obj = await env.FILES.get(r2key);
        if (obj) data = await obj.text();
      }
      if (data === null && env.SYNC) data = await env.SYNC.get(kvkey, 'text');
      if (data === null) return json({ error: 'not_found' }, 404, cors);
      if (request.method === 'HEAD') return new Response(null, { status: 200, headers: cors });
      return json({ url: data }, 200, cors);
    }

    if (request.method === 'DELETE') {
      if (env.FILES) await env.FILES.delete(r2key);
      if (env.SYNC) await env.SYNC.delete(kvkey);
      return json({ ok: true }, 200, cors);
    }
  } catch (e) {
    return json({ error: 'server', message: String(e && e.message || e) }, 500, cors);
  }

  return json({ error: 'method_not_allowed' }, 405, cors);
}

/* ---------------- 共有ファイル（R2） ---------------- */

async function files(request, env, cors, url, id) {
  if (!env.FILES) return json({ error: 'r2_not_bound' }, 500, cors);

  const prefix = 'files/' + id + '/';
  const rest = url.pathname.slice('/v1/files'.length).replace(/^\//, '');

  try {
    // 一覧
    if (!rest && request.method === 'GET') {
      const out = [];
      let cursor;
      let total = 0;
      // 1000件ずつしか返らないので最後まで辿る
      do {
        const page = await env.FILES.list({ prefix, cursor, include: ['customMetadata', 'httpMetadata'] });
        for (const o of page.objects) {
          const m = o.customMetadata || {};
          total += o.size;
          out.push({
            id: o.key.slice(prefix.length),
            name: m.name ? decodeURIComponent(m.name) : o.key.slice(prefix.length),
            // 置いたときのフォルダ。まだ同期していない端末でも置き場所が分かるようにする
            folder: m.folder ? decodeURIComponent(m.folder) : '',
            size: o.size,
            type: (o.httpMetadata && o.httpMetadata.contentType) || '',
            uploadedAt: m.uploadedAt || o.uploaded,
            projectId: m.projectId || '',
            by: m.by || ''
          });
        }
        cursor = page.truncated ? page.cursor : null;
      } while (cursor);
      out.sort((a, b) => String(b.uploadedAt).localeCompare(String(a.uploadedAt)));
      return json({ files: out, total }, 200, cors);
    }

    if (!rest) return json({ error: 'not_found' }, 404, cors);

    // ファイルIDに使えるのは英数字とハイフンだけ（パスを抜けられないように）
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(rest)) return json({ error: 'bad_id' }, 400, cors);
    const key = prefix + rest;

    // 受け取り
    if (request.method === 'PUT') {
      const declared = Number(request.headers.get('content-length') || 0);
      if (declared > MAX_FILE_BYTES) return json({ error: 'too_large', max: MAX_FILE_BYTES }, 413, cors);

      // 本文はそのまま R2 へ流す（Worker のメモリに溜めない）
      const obj = await env.FILES.put(key, request.body, {
        httpMetadata: { contentType: request.headers.get('x-file-type') || 'application/octet-stream' },
        customMetadata: {
          name: request.headers.get('x-file-name') || rest,   // URLエンコード済みで受け取る
          folder: request.headers.get('x-file-folder') || '', // 同上。'資料/ラフ' のようなパス
          projectId: request.headers.get('x-file-project') || '',
          by: (request.headers.get('x-file-by') || '').slice(0, 40),
          uploadedAt: new Date().toISOString()
        }
      });
      if (!obj) return json({ error: 'upload_failed' }, 500, cors);
      return json({ ok: true, id: rest, size: obj.size }, 200, cors);
    }

    /* 名前だけ付け直す。R2 はメタ情報だけの書き替えができないので、
       中身をそのまま入れ直す（Worker のメモリには溜めず、流したまま渡す） */
    if (request.method === 'PATCH') {
      const cur = await env.FILES.get(key);
      if (!cur) return json({ error: 'not_found' }, 404, cors);
      const m = cur.customMetadata || {};
      const name = request.headers.get('x-file-name');
      const folder = request.headers.get('x-file-folder');
      const meta = {
        name: name === null ? (m.name || rest) : name,       // URLエンコード済みで受け取る
        folder: folder === null ? (m.folder || '') : folder,
        projectId: m.projectId || '',
        by: m.by || '',
        uploadedAt: m.uploadedAt || new Date().toISOString()  // 撮った日は変えない
      };
      const put = await env.FILES.put(key, cur.body, {
        httpMetadata: cur.httpMetadata, customMetadata: meta
      });
      if (!put) return json({ error: 'rename_failed' }, 500, cors);
      return json({ ok: true, id: rest, name: decodeURIComponent(meta.name) }, 200, cors);
    }

    // 取り出し
    if (request.method === 'GET') {
      const obj = await env.FILES.get(key);
      if (!obj) return json({ error: 'not_found' }, 404, cors);
      const m = obj.customMetadata || {};
      const name = m.name || rest;                       // URLエンコードされたまま使える
      const headers = new Headers(cors);
      obj.writeHttpMetadata(headers);
      headers.set('content-length', String(obj.size));
      headers.set('content-disposition', "attachment; filename*=UTF-8''" + name);
      headers.set('cache-control', 'no-store');
      return new Response(obj.body, { status: 200, headers });
    }

    if (request.method === 'DELETE') {
      await env.FILES.delete(key);
      return json({ ok: true }, 200, cors);
    }
  } catch (e) {
    return json({ error: 'server_error', message: String(e && e.message || e) }, 500, cors);
  }

  return json({ error: 'not_found' }, 404, cors);
}

/* ---------------- 通知（Web Push） ----------------

   仕組み
     アプリ側が「いつ・何を出すか」をぜんぶ決めて、その一覧をここへ預ける。
     ここは時刻が来たものを送るだけで、予定の中身は解釈しない。
     こうしておくと、通知の種別を増やすときにこちら側を触らずに済む。 */

const SENT_KEEP_MS = 30 * 24 * 3600 * 1000;   // 送った印を残す期間
const LATE_MS = 6 * 3600 * 1000;              // これより古くなったものは送らない

async function push(request, env, cors, url, id) {
  const subsKey = 'push:' + id + ':subs';
  const queueKey = 'push:' + id + ':queue';
  const sentKey = 'push:' + id + ':sent';

  if (url.pathname === '/v1/push/sub' && request.method === 'PUT') {
    let body;
    try { body = await request.json(); } catch (e) { return json({ error: 'bad_json' }, 400, cors); }
    const sub = body && body.sub;
    if (!sub || !sub.endpoint || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) {
      return json({ error: 'bad_sub' }, 400, cors);
    }
    const device = String(body.deviceId || '').slice(0, 64) || (await sha256(sub.endpoint)).slice(0, 16);
    const subs = (await env.SYNC.get(subsKey, 'json')) || [];
    // 同じ端末・同じ宛先は入れ替える（機種変や再登録で増えないように）
    const next = subs.filter(x => x.deviceId !== device && x.endpoint !== sub.endpoint);
    next.push({
      deviceId: device,
      endpoint: String(sub.endpoint).slice(0, 800),
      p256dh: String(sub.keys.p256dh).slice(0, 200),
      auth: String(sub.keys.auth).slice(0, 100),
      name: String(body.name || '').slice(0, 40),
      addedAt: new Date().toISOString()
    });
    await env.SYNC.put(subsKey, JSON.stringify(next.slice(-10)));
    return json({ ok: true, subs: next.length }, 200, cors);
  }

  if (url.pathname === '/v1/push/sub' && request.method === 'DELETE') {
    let body = {};
    try { body = await request.json(); } catch (e) { /* 本文なしなら全部消す */ }
    const subs = (await env.SYNC.get(subsKey, 'json')) || [];
    const device = body && body.deviceId;
    const next = device ? subs.filter(x => x.deviceId !== device) : [];
    await env.SYNC.put(subsKey, JSON.stringify(next));
    return json({ ok: true, subs: next.length }, 200, cors);
  }

  if (url.pathname === '/v1/push/queue' && request.method === 'PUT') {
    let body;
    try { body = await request.json(); } catch (e) { return json({ error: 'bad_json' }, 400, cors); }
    const items = Array.isArray(body && body.items) ? body.items : null;
    if (!items) return json({ error: 'bad_body' }, 400, cors);
    const clean = items.slice(0, 500).map(x => ({
      id: String(x.id || '').slice(0, 120),
      at: String(x.at || '').slice(0, 30),
      title: String(x.title || '').slice(0, 80),
      body: String(x.body || '').slice(0, 200),
      tag: String(x.tag || '').slice(0, 60),
      url: String(x.url || '').slice(0, 200)
    })).filter(x => x.id && x.at && x.title);
    await env.SYNC.put(queueKey, JSON.stringify(clean));
    return json({ ok: true, queued: clean.length }, 200, cors);
  }

  if (url.pathname === '/v1/push/state' && request.method === 'GET') {
    const subs = (await env.SYNC.get(subsKey, 'json')) || [];
    const queue = (await env.SYNC.get(queueKey, 'json')) || [];
    const sent = (await env.SYNC.get(sentKey, 'json')) || {};
    const last = (await env.SYNC.get('push:' + id + ':last', 'json')) || null;
    const now = Date.now();
    return json({
      ok: true,
      vapid: !!(env.VAPID_PUBLIC && env.VAPID_PRIVATE),
      // 公開鍵は名前のとおり公開してよいもの。ブラウザが購読するのに要る
      vapidPublic: env.VAPID_PUBLIC || '',
      subject: env.VAPID_SUBJECT || '',
      subs: subs.map(x => ({ deviceId: x.deviceId, name: x.name, addedAt: x.addedAt })),
      // 最後に送ったときの結果（端末ごとの返事つき）。届かないときの手がかり
      last: last,
      queued: queue.length,
      pending: queue.filter(x => Date.parse(x.at) > now).length,
      sent: Object.keys(sent).length,
      next: queue.filter(x => Date.parse(x.at) > now)
        .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0] || null
    }, 200, cors);
  }

  // 今すぐ1件送ってみる（設定できているかの確認用）
  if (url.pathname === '/v1/push/test' && request.method === 'POST') {
    const subs = (await env.SYNC.get(subsKey, 'json')) || [];
    if (!subs.length) return json({ error: 'no_subscription' }, 400, cors);
    const r = await deliver(env, subs, {
      id: 'test', title: 'METEO365', body: '通知はここに出ます', tag: 'test', url: '#/home'
    });
    if (r.gone.length) {
      await env.SYNC.put(subsKey, JSON.stringify(subs.filter(x => r.gone.indexOf(x.endpoint) < 0)));
    }
    await notePush(env, id, 'test', r);
    return json({ ok: r.sent > 0, sent: r.sent, failed: r.failed, detail: r.detail }, 200, cors);
  }

  return json({ error: 'not_found' }, 404, cors);
}

/* 時刻が来たものを送る。持ち主ごとに回す */
async function sendDue(env) {
  if (!env.SYNC || !env.VAPID_PUBLIC || !env.VAPID_PRIVATE) return;
  const now = Date.now();
  // 合鍵の一覧は持たないので、通知を使っている持ち主だけを引く
  const list = await env.SYNC.list({ prefix: 'push:' });
  const owners = {};
  for (const k of list.keys) {
    const m = /^push:([^:]+):queue$/.exec(k.name);
    if (m) owners[m[1]] = true;
  }
  for (const id of Object.keys(owners)) {
    try { await sendDueOne(env, id, now); } catch (e) { /* 1人で止めない */ }
  }
}

async function sendDueOne(env, id, now) {
  const subsKey = 'push:' + id + ':subs';
  const queueKey = 'push:' + id + ':queue';
  const sentKey = 'push:' + id + ':sent';

  const subs = (await env.SYNC.get(subsKey, 'json')) || [];
  if (!subs.length) return;
  const queue = (await env.SYNC.get(queueKey, 'json')) || [];
  if (!queue.length) return;
  const sent = (await env.SYNC.get(sentKey, 'json')) || {};

  const due = queue.filter(x => {
    const t = Date.parse(x.at);
    return t && t <= now && t > now - LATE_MS && !sent[x.id];
  }).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).slice(0, 20);
  if (!due.length) return;

  let live = subs;
  let last = null;
  for (const item of due) {
    const r = await deliver(env, live, item);
    if (r.gone.length) live = live.filter(x => r.gone.indexOf(x.endpoint) < 0);
    sent[item.id] = now;      // 送れなくても印を付ける（毎分ぶつけ続けない）
    last = r;
  }
  if (last) await notePush(env, id, 'due', last);

  // 古い印を落とす
  for (const k of Object.keys(sent)) if (now - sent[k] > SENT_KEEP_MS) delete sent[k];

  await env.SYNC.put(sentKey, JSON.stringify(sent));
  if (live.length !== subs.length) await env.SYNC.put(subsKey, JSON.stringify(live));
}

/* 1件を、登録されている端末すべてへ送る */
async function deliver(env, subs, item) {
  const payload = JSON.stringify({
    title: item.title, body: item.body || '', tag: item.tag || item.id, url: item.url || '#/home'
  });
  let sentN = 0, failed = 0;
  const gone = [], detail = [];
  for (const s of subs) {
    try {
      const packet = await encryptPayload(payload, s.p256dh, s.auth);
      const auth = await vapidHeader(s.endpoint, env.VAPID_SUBJECT || 'mailto:noreply@example.com',
        env.VAPID_PUBLIC, env.VAPID_PRIVATE);
      const res = await fetch(s.endpoint, {
        method: 'POST',
        headers: {
          authorization: auth,
          'content-encoding': 'aes128gcm',
          'content-type': 'application/octet-stream',
          ttl: '86400',
          urgency: 'normal'
        },
        body: packet
      });
      if (res.status === 404 || res.status === 410) { gone.push(s.endpoint); failed++; }
      else if (res.ok || res.status === 201) sentN++;
      else failed++;
      /* うまくいかなかったときは、向こうの言い分も短く控える。
         403 は鍵（VAPID）の食い違い、410 は宛先が切れている、が多い */
      let note = '';
      if (!(res.ok || res.status === 201)) {
        note = await res.text().then(t => String(t || '').slice(0, 120)).catch(() => '');
      }
      detail.push({ device: s.deviceId, name: s.name || '', status: res.status, note: note });
    } catch (e) {
      failed++;
      detail.push({ device: s.deviceId, name: s.name || '', error: String(e && e.message || e).slice(0, 80) });
    }
  }
  return { sent: sentN, failed: failed, gone: gone, detail: detail };
}

/* 最後に送ったときの結果。あとから「なぜ届かなかったか」を見るために残す */
async function notePush(env, id, where, r) {
  try {
    await env.SYNC.put('push:' + id + ':last', JSON.stringify({
      at: new Date().toISOString(),
      where: where, sent: r.sent, failed: r.failed, detail: r.detail.slice(0, 10)
    }));
  } catch (e) { /* 控えが取れなくても、送るほうは止めない */ }
}

/* ---------------- Web Push の暗号化（RFC 8291 aes128gcm / RFC 8292 VAPID） ----------------
   参照実装（http_ece）で復号できることを確かめてある */

const PUSH_ENC = new TextEncoder();

function b64u(buf) {
  const b = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64u(str) {
  const s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
  const bin = atob(s + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function catBytes(...parts) {
  let n = 0;
  for (const a of parts) n += a.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const a of parts) { out.set(a, o); o += a.length; }
  return out;
}

async function hkdf(salt, ikm, info, len) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt, info }, key, len * 8);
  return new Uint8Array(bits);
}

async function encryptPayload(payload, p256dh, authSecretB64) {
  const clientPub = unb64u(p256dh);
  const authSecret = unb64u(authSecretB64);
  const salt = crypto.getRandomValues(new Uint8Array(16));

  const eph = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const ephPub = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));

  const clientKey = await crypto.subtle.importKey(
    'raw', clientPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'ECDH', public: clientKey }, eph.privateKey, 256));

  const ikm = await hkdf(authSecret, shared,
    catBytes(PUSH_ENC.encode('WebPush: info\0'), clientPub, ephPub), 32);
  const cek = await hkdf(salt, ikm, PUSH_ENC.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, PUSH_ENC.encode('Content-Encoding: nonce\0'), 12);

  // 中身のうしろに区切りの 0x02 を付けてから暗号化する
  const body = catBytes(PUSH_ENC.encode(payload), new Uint8Array([2]));
  const aesKey = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, body));

  // 見出し: salt(16) + レコード長(4) + 鍵の長さ(1) + 使い捨て公開鍵(65)
  const rs = 4096;
  const header = new Uint8Array(86);
  header.set(salt, 0);
  header[16] = (rs >>> 24) & 255; header[17] = (rs >>> 16) & 255;
  header[18] = (rs >>> 8) & 255; header[19] = rs & 255;
  header[20] = 65;
  header.set(ephPub, 21);
  return catBytes(header, ct);
}

async function vapidHeader(endpoint, subject, pub, priv) {
  const aud = new URL(endpoint).origin;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const head = b64u(PUSH_ENC.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64u(PUSH_ENC.encode(JSON.stringify({ aud, exp, sub: subject })));
  const pubRaw = unb64u(pub), privRaw = unb64u(priv);
  const key = await crypto.subtle.importKey('jwk', {
    kty: 'EC', crv: 'P-256', ext: true,
    d: b64u(privRaw), x: b64u(pubRaw.slice(1, 33)), y: b64u(pubRaw.slice(33, 65))
  }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' }, key, PUSH_ENC.encode(head + '.' + body)));
  return 'vapid t=' + head + '.' + body + '.' + b64u(sig) + ', k=' + pub;
}

function bearer(request) {
  const h = request.headers.get('authorization') || '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
}

/**
 * CORS のヘッダ。
 * ALLOW_ORIGIN を決めているときでも、FANBOX のページからの送信だけは通す
 * （取り込みのブックマークレットがそこで動くため）。合鍵で守るので開けても危なくない。
 *
 * 作者ごとのページは datemeteo.fanbox.cc のように下の階層に付くので、
 * fanbox.cc とその下の名前をまとめて許す。
 */
const FANBOX_ORIGIN = /^https:\/\/([a-z0-9-]+\.)*fanbox\.cc$/i;

function corsHeaders(env, request) {
  const from = request && request.headers.get('origin');
  const allow = env.ALLOW_ORIGIN && from && FANBOX_ORIGIN.test(from)
    ? from
    : (env.ALLOW_ORIGIN || '*');
  return {
    'access-control-allow-origin': allow,
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'access-control-allow-headers': 'authorization, content-type, x-file-name, x-file-folder, x-file-type, x-file-project, x-file-by',
    'access-control-expose-headers': 'content-disposition, content-length',
    'access-control-max-age': '86400',
    'cache-control': 'no-store'
  };
}

function json(obj, status, cors) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { ...cors, 'content-type': 'application/json; charset=utf-8' }
  });
}

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}
