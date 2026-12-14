// The Hot Map on a phone with no signal: the page and the last day's data
// are kept, and shown with a note saying how old they are. The map tiles
// are read in pieces as needed and kept as they are seen.
const SHELL = 'nvr-hot-shell-v8', DATA = 'nvr-hot-data', TILES = 'nvr-hot-tiles';
const FILES = ['./', 'index.html', 'about.html', 'about.js', 'map.css', 'map.js', 'forecast.js', 'fcgl.js', 'score.js', '../app.js', 'vendor/maplibre-gl.js', 'vendor/maplibre-gl.css', 'vendor/pmtiles.js', 'fonts/archivo.woff2', 'fonts/hanken-grotesk.woff2', 'manifest.webmanifest', 'icon-192.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('nvr-hot-shell') && k !== SHELL).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.endsWith('.pmtiles')) return; // range requests go straight to the server
  if (url.pathname.endsWith('.json')) {
    // Data: the network first; with no signal, the saved copy, marked.
    e.respondWith(fetch(e.request).then(res => { if (res.ok) { const c = res.clone(); caches.open(DATA).then(d => d.put(url.pathname, c)); } return res; }).catch(async () => {
      const hit = await caches.open(DATA).then(d => d.match(url.pathname));
      if (!hit) throw new Error('offline');
      const body = await hit.blob();
      const when = hit.headers.get('last-modified') || 'saved earlier';
      return new Response(body, { headers: { 'content-type': 'application/json', 'x-nvr-cached': when } });
    }));
    return;
  }
  e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(res => { if (res.ok && url.pathname.includes('/map/')) { const c = res.clone(); caches.open(SHELL).then(d => d.put(e.request, c)); } return res; })));
});
