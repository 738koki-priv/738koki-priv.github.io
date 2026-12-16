/**
 * アプリ本体をキャッシュし、オフラインでも開けるようにする。（セキュリティレビュー対象）
 *
 * - 入れるのは、ビルド時に作った一覧（FILES）の静的ファイルだけ。API の応答は扱わない
 * - 取得時に SHA-256 を照合する。配信の途中で新旧のファイルが混ざっていたら、登録に失敗して前の版を使い続ける
 * - 表示するのは、利用者が承認した版だけ。ブラウザは、アプリがすべて閉じられると待機中の
 *   Service Worker を勝手に有効にする。そのため「有効になった版」と「表示する版」を分けて記録する
 */
const VERSION = "__VERSION__";
const FILES = __FILES__;
const PREFIX = "app-";
const CACHE = PREFIX + VERSION;
/** 承認済みの版の名前だけを入れておくキャッシュ */
const STATE = "state";
const APPROVED = "/approved";

async function readApproved() {
  const saved = await (await caches.open(STATE)).match(APPROVED);
  const name = saved && (await saved.text());
  return name && (await caches.has(name)) ? name : null;
}

async function approve(name) {
  await (await caches.open(STATE)).put(APPROVED, new Response(name));
}

/** 表示中の版と、承認待ちの版のほかを消す。 */
async function removeOthers(...keep) {
  for (const name of await caches.keys()) {
    if (name.startsWith(PREFIX) && !keep.includes(name)) await caches.delete(name);
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await cache.addAll(FILES.map(([url, integrity]) => new Request(url, { integrity, cache: "reload" })));
      await self.skipWaiting(); // 有効になっても、承認されるまで表示は前の版のまま
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      let approved = await readApproved();
      if (!approved) {
        // 初めての登録か、承認の記録がない 0.4.0 からの移行。0.4.0 の画面は案内を受け取れず、
        // 前の版を出し続けると取り残されるため、このときだけは次に開いたときに切り替える。
        // 開いたままの画面が困らないよう、前の版のファイルは次の更新まで残す
        approved = CACHE;
        await approve(approved);
      } else await removeOthers(approved, CACHE);
      await self.clients.claim();
      for (const client of await self.clients.matchAll()) client.postMessage({ update: approved !== CACHE });
    })(),
  );
});

self.addEventListener("message", (event) => {
  const { data, source } = event;
  if (data === "status") {
    event.waitUntil(readApproved().then((name) => source.postMessage({ update: !!name && name !== CACHE })));
  }
  if (data === "activate") {
    event.waitUntil(
      (async () => {
        await approve(CACHE);
        await removeOthers(CACHE);
        source.postMessage({ activated: true });
        // 0.4.0 の画面は上の知らせを受け取れないので、こちらから開き直す
        await source.navigate?.(source.url).catch(() => {});
      })(),
    );
  }
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  // 画面の遷移は、どのパスでも承認済みの index.html を返す。ほかは、承認済みの版にあるファイルだけを返す。
  // ほかのキャッシュやネットワークには取りに行かない（承認していない内容を、この配信元で表示しないため）
  const page = request.mode === "navigate";
  event.respondWith(
    (async () => {
      const cache = await caches.open((await readApproved()) ?? CACHE);
      const hit = await cache.match(page ? "/index.html" : url.pathname);
      if (hit) return hit;
      // 承認済みの版に index.html がない（壊れている）ときだけは、開けなくなるのを避けて取りに行く
      if (page) return fetch(request);
      return new Response("", { status: 404, statusText: "Not Found" });
    })(),
  );
});
