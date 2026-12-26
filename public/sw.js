// Keeps the app usable without signal, so a report can still be sent. Always prefers the newest version.
const CACHE = 'watch-24';
const SHELL = ['/', '/css/app.css', '/fonts/overpass.woff2', '/vendor/leaflet/leaflet.js', '/vendor/leaflet/leaflet.css', '/icons/icon-192.png',
  '/js/app.js', '/js/core.js', '/js/gate.js', '/js/install.js', '/js/geo.js', '/js/hub.js', '/js/map.js', '/js/pocket.js', '/js/radio.js', '/js/report.js', '/js/seal.js', '/js/mic-worklet.js', '/js/speaker-worklet.js'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || !SHELL.includes(u.pathname)) return;
  e.respondWith(fetch(e.request).then(r => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(u.pathname, copy)); } return r; }).catch(() => caches.match(u.pathname)));
});
