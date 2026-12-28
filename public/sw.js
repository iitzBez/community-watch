// Keeps the app usable without signal, so a report can still be sent. Always prefers the newest version.
const CACHE = 'watch-62';
const SHELL = ['/', '/css/app.css', '/fonts/overpass.woff2', '/vendor/leaflet/leaflet.js', '/vendor/leaflet/leaflet.css', '/icons/icon-192.png',
  '/js/app.js', '/js/badges.js', '/js/core.js', '/js/gate.js', '/js/install.js', '/js/links.js', '/js/issues.js', '/js/frames.js', '/js/geo.js', '/js/hub.js', '/js/map.js', '/js/pocket.js', '/js/radio.js', '/js/reminders.js', '/js/report.js', '/js/seal.js', '/js/streets.js', '/js/theme.js', '/js/wards.js', '/js/mic-reader.js', '/js/mic-worklet.js', '/js/speaker-worklet.js'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || !SHELL.includes(u.pathname)) return;
  e.respondWith(fetch(e.request).then(r => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(u.pathname, copy)); } return r; }).catch(() => caches.match(u.pathname)));
});

// SOS alerts, shift reminders, and reports and new members for coordinators, sent by server/push.js. Every message must show something, or the phone takes the permission away.
self.addEventListener('push', e => {
  let m = {}; try { m = e.data.json(); } catch { /* shown in general words */ }
  // So the app knows that a test came, and whether the phone really shows it.
  const tag = m.tag ?? 'watch', tell = async problem => {
    const shown = !problem && (await self.registration.getNotifications({ tag })).length > 0;
    for (const c of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) c.postMessage({ arrived: true, shown, problem });
  };
  e.waitUntil(self.registration.showNotification(m.title ?? 'Watch It', { body: m.body ?? 'Open the app for your next shift.', tag, renotify: true, icon: '/icons/icon-192.png', vibrate: m.urgent ? [600, 150, 600, 150, 600, 150, 600] : [300, 150, 300], requireInteraction: !!m.urgent, data: { incident: m.incident } }).then(() => tell(), e => tell(String(e))));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const { tag, data } = e.notification, page = data?.incident ? `/#incident-${data.incident}` : { approval: '/#approvals', away: '/#away' }[tag];
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async open => {
    if (!open.length) return self.clients.openWindow(page ?? '/');
    await open[0].focus(); open[0].postMessage(data?.incident ? { incident: data.incident } : page ? tag : 'shift');
  }));
});
