// The Hot Map on a phone with no signal: the page and the last day's data
// are kept, and shown with a note saying how old they are. The map tiles
// are read in pieces as needed and kept as they are seen.
const SHELL = 'nvr-hot-shell-v61', DATA = 'nvr-hot-data', TILES = 'nvr-hot-tiles';
const FILES = ['./', 'index.html', 'about.html', 'about.js', 'map.css', 'map.js', 'forecast.js', 'fctable.js', 'fctable.css', 'fcgl.js', 'fctrails.js', 'hotgl.js', 'quality.js', 'imagery.js', 'camera.js', 'xfade.js', 'intro.js', 'sheetfx.js', 'motion.js', 'watermask.js', 'water.js', 'score.js', 'order.js', 'spots.js', '../app.js', '../when.js', '../live.js', '../glossary.js', '../regions.js', 'vendor/maplibre-gl.js', 'vendor/maplibre-gl.css', 'vendor/pmtiles.js', 'fonts/archivo.woff2', 'fonts/hanken-grotesk.woff2', 'manifest.webmanifest', 'icon-192.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
// Earlier versions saved the forecast's .json files (meta, tables,
// measured) with the other data; this version never reads them, so they go.
const FC = /\/map\/fc(-[a-z]+)?\//;
const dropOldForecast = () => caches.open(DATA).then(d => d.keys().then(rs => Promise.all(rs.filter(r => FC.test(new URL(r.url).pathname)).map(r => d.delete(r))))).catch(() => {});
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('nvr-hot-shell') && k !== SHELL).map(k => caches.delete(k)))).then(dropOldForecast).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.endsWith('.pmtiles')) return; // range requests go straight to the server
  // The hourly light file (data/live.json, data/live-<group>.json; owners,
  // 18 Dec 2026): always from the network, never saved, so a phone never
  // shows an earlier hour's readings or warnings as current. With no
  // signal it is simply missing, and the page shows the update's own.
  if (/\/data\/live(-[a-z0-9-]+)?\.json$/.test(url.pathname)) {
    e.respondWith(fetch(new Request(e.request, { cache: 'no-store' })));
    return;
  }
  // The forecast's files (map/fc/, map/fc-va/ ...: the pictures, which change
  // with every update under the same names, and meta, tables, the water
  // squares' tables, measured.json) come only from the network, revalidated.
  // With no signal the page shows the copy it kept of each of the last
  // places opened, whole and from one run, with when it was issued; buoy
  // readings are never kept (owners, 19 Dec 2026). Mixing a saved meta.json
  // with another run's tables could show one run's numbers under another's
  // times, so this worker keeps none of them.
  if (FC.test(url.pathname)) {
    e.respondWith(fetch(new Request(e.request, { cache: 'no-cache' })));
    return;
  }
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
  const keep = res => { if (res.ok && !res.redirected && url.pathname.includes('/map/')) { const c = res.clone(); caches.open(SHELL).then(d => d.put(e.request, c)); } return res; };
  // The page itself: the network first, so a phone never opens an old or
  // half-swapped page after an update; the saved copy only with no signal.
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).then(keep).catch(async () => (await caches.match(e.request, { ignoreSearch: true })) || (await caches.match('index.html')) || Response.error()));
    return;
  }
  // The page's files: this version's saved copy, never an older version's.
  e.respondWith(caches.open(SHELL).then(c => c.match(e.request)).then(hit => hit || fetch(e.request).then(keep)));
});
