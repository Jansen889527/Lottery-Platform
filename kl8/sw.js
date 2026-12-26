/* 快乐8 Service Worker：仅缓存静态资源，开奖数据与版本检查实时走网络 */
const CACHE = "kl8-static-v2026.12.12";
const STATIC = [
  "./", "./index.html", "./style.css", "./app.js", "./data.js",
  "./manifest.webmanifest", "./icon-192.png", "./icon-512.png",
  "./icon-maskable-512.png", "./apple-touch-icon.png"
];

self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(STATIC)).catch(() => {}));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  // 动态数据、版本检查、外部云函数一律不缓存
  if (url.pathname.endsWith("data.json") ||
      url.pathname.endsWith("version.json") ||
      url.hostname !== self.location.hostname) {
    return;
  }
  if (e.request.method !== "GET") return;
  // 网络优先：每次联网打开都拿最新网页代码，离线时回退缓存快照
  e.respondWith(
    fetch(e.request).then((res) => {
      if (res && res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
      }
      return res;
    }).catch(() => caches.match(e.request).then((hit) => hit || caches.match("./index.html")))
  );
});
