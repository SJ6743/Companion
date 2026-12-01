/* Companion service worker: keeps the app working with no data or Wi-Fi */
const CACHE = 'companion-v1.2.0';
const FILES = ['./', 'index.html', 'app.js', 'brain-worker.js', 'manifest.json', 'minisearch.min.js', 'pdf.min.js', 'pdf.worker.min.js', 'mammoth.browser.min.js', 'icon-192.png', 'icon-512.png', 'icon-maskable.png'];
/* The AI files (about 35 MB) are kept in their own store, downloaded only when smart features are turned on,
   and kept across app updates so they never need downloading twice. */
const MODEL_CACHE = 'companion-model-1';
const MODEL_FILES = ['ort.wasm.min.js', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm', 'vocab.txt', 'minilm.onnx'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== MODEL_CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  const name = url.pathname.split('/').pop();
  if (MODEL_FILES.includes(name)) {
    e.respondWith(caches.open(MODEL_CACHE).then((c) => c.match(name).then((hit) => hit || fetch(new Request(name, { cache: 'reload' })).then((res) => {
      if (res.ok) c.put(name, res.clone());
      return res;
    }))));
    return;
  }
  if (req.mode === 'navigate') {
    e.respondWith(caches.match('index.html').then((r) => r || fetch(req)));
    return;
  }
  e.respondWith(caches.match(req, { ignoreSearch: true }).then((r) => r || fetch(req)));
});
