/**
 * アプリ本体をキャッシュし、オフラインでも開けるようにする。（セキュリティレビュー対象）
 *
 * - 入れるのは、ビルド時に作った一覧（FILES）の静的ファイルだけ。API の応答は扱わない
 * - 取得時に SHA-256 を照合する。配信の途中で新旧のファイルが混ざっていたら、登録に失敗して前の版を使い続ける
 * - 新しい版は待機させ、利用者が「更新する」を押したときだけ切り替える
 */
const VERSION = "__VERSION__";
const FILES = __FILES__;
const PREFIX = "app-";
const CACHE = PREFIX + VERSION;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) =>
        cache.addAll(FILES.map(([url, integrity]) => new Request(url, { integrity, cache: "reload" }))),
      ),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith(PREFIX) && name !== CACHE) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data === "activate") self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  const path = request.mode === "navigate" && url.pathname === "/" ? "/index.html" : url.pathname;
  if (!FILES.some(([file]) => file === path)) return;
  event.respondWith(
    caches
      .open(CACHE)
      .then((cache) => cache.match(path))
      .then((hit) => hit ?? fetch(request)),
  );
});
