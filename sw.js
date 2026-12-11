// Keeps the app's own files for offline use, but always asks the network first (bypassing the
// browser cache) so a new version shows up on the next open. With no or weak signal it falls back to the
// saved copy after 4 s. Downloaded music lives in the app's own database (IndexedDB), not here.
const VERSION = '1.0.0';
const CACHE = 'pml-' + VERSION;
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'manifest.json', 'icon.svg', 'icon-180.png', 'icon-192.png', 'art/banner.webp', 'art/acorn-sm.webp', 'art/vinyl-sm.webp', 'art/lantern-sm.webp', 'art/radio-sm.webp', 'art/story-sm.webp', 'art/tutor-sm.webp', 'art/armchair-sm.webp'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' }))))); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin || e.request.method !== 'GET') return;
  const net = fetch(e.request, { cache: 'no-store' })
    .then(r => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); } return r; });
  const saved = () => caches.match(e.request, { ignoreSearch: true });
  e.respondWith(new Promise(resolve => {
    let done = false; const finish = r => { if (!done && r) { done = true; resolve(r); } };
    const t = setTimeout(() => saved().then(finish), 4000);
    net.then(r => { clearTimeout(t); finish(r); }, () => { clearTimeout(t); saved().then(r => finish(r || Response.error())); });
  }));
});
