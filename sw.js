/* 标前自查官 · Service Worker
 * 更新方法：静态资源变更后递增 CACHE_NAME（如 biaoqian-v2）并提交，客户端即自动换新。
 * 策略：同源 GET cache-first（命中即回；未命中走网络并写入缓存）；
 *       跨域请求（SCF AI 接口）与非 GET 一律不拦截、直接网络。
 * 路径全部相对 SW 自身位置，站点子路径 /biaoqian-checker/ 自动适配。
 */
const CACHE_NAME = 'biaoqian-v1';
const PRECACHE = [
  './', './index.html', './styles.css', './app.js', './data.js', './api-config.js',
  './manifest.json',
  './vendor/jszip.min.js', './vendor/pdf.min.js', './vendor/pdf.worker.min.js',
  './icons/icon-192.png', './icons/icon-512.png',
  './icons/icon-maskable-192.png', './icons/icon-maskable-512.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME)
      .then((c) => c.addAll(PRECACHE))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // 跨域（SCF AI 抽取）不缓存、直接网络
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then((hit) => {
      if (hit) return hit;
      return fetch(req).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, copy));
        }
        return res;
      }).catch(() => {
        if (req.mode === 'navigate') return caches.match('./index.html');
        return Response.error();
      });
    })
  );
});