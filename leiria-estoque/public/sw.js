// Service worker do app: permite instalar na tela inicial do celular e abre a
// tela do app mesmo com sinal fraco. Sempre busca a versão nova na rede
// primeiro; dados (/api) nunca ficam guardados no aparelho.
const CACHE = 'leiria-v4';
const SHELL = ['/', '/index.html', '/app.js', '/style.css', '/icons/favicon-64.png', '/logo.webp', '/manifest.webmanifest', '/vendor/zxing.min.js', '/vendor/inter.woff2'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
        return res;
      })
      .catch(() => caches.match(req).then((hit) => hit || (req.mode === 'navigate' ? caches.match('/index.html') : Response.error()))),
  );
});
