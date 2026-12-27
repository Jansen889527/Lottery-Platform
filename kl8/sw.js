/* 快乐8 Service Worker：仅缓存静态资源，开奖数据与版本检查实时走网络 */
const CACHE = "kl8-static-v2026.12.27";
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
  // 缓存 key 忽略版本号查询参数，保证 install 的离线快照与带 ?v= 的在线请求共用一份
  const key = url.origin + url.pathname;
  // 网络优先且绕过浏览器 HTTP 缓存（Pages 的 max-age=600 会让「点更新」后仍拿到旧 JS）
  e.respondWith(
    fetch(e.request, { cache: "no-store" }).then((res) => {
      if (res && res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(key, copy));
      }
      return res;
    }).catch(() => caches.match(key).then((hit) => hit || caches.match("./index.html")))
  );
});
