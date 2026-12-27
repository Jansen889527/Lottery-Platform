/* 双色球 Service Worker：静态资源网络优先+离线兜底，开奖数据与版本检查实时走网络
 * 注意：本 SW 注册在仓库根作用域，必须放行快乐8 /kl8/ 子路径，由 kl8/sw.js 自行接管 */
const CACHE = "ssq-static-v2026.12.27.1";
const STATIC = [
  "./", "./index.html", "./style.css", "./app.js", "./data.js", "./data.json",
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
  if (e.request.method !== "GET") return;
  if (url.hostname !== self.location.hostname) return; // 腾讯云函数等跨域请求直连
  // 快乐8子目录与版本文件、动态 JSON 不拦截缓存
  if (url.pathname.indexOf("/kl8/") !== -1 ||
      url.pathname.endsWith("data.json") ||
      url.pathname.endsWith("version.json")) {
    return;
  }

  // 缓存 key 忽略 ?v= 版本参数，保证 install 预缓存与带版本号请求共用一份
  const key = url.origin + url.pathname;
  e.respondWith(
    fetch(e.request, { cache: "no-store" }).then((res) => {
      if (res && res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(key, copy));
      }
      return res;
    }).catch(() => caches.match(key).then((hit) => {
      if (hit) return hit;
      if (e.request.mode === "navigate") return caches.match("./index.html");
      return Response.error();
    }))
  );
});
