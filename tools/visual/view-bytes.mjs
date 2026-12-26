// What each of the five views costs a phone to look at, in bytes: for each
// view, a fresh phone (no HTTP cache) opens the map, waits until everything is
// in, then goes to the view and counts every byte that arrives until the map
// is still again. The seafloor's own bytes are counted on their own, and its
// files' requests listed, so the cost of the seafloor at that view is plain.
//
//   node tools/visual/view-bytes.mjs --out <dir> [--query quality=high]
//     [--dpr 2,3] [--views whole,bay-bridge] [--tiles <tile cache dir>]
//     [--seafloor stub|<dir>]
//
// --seafloor serves a folder shaped like site/map/seafloor/ (a build's staged
// out/seafloor/) in its place, as measure.mjs does; with
// --query quality=high&fx=-seafloor the same views without it. The whole Bay
// is the map's first view, so its figure is the first load's seafloor only
// (the rest of the first load is measure.mjs --mode load's).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { REPO, VIEWS, SEAFLOOR_FIXTURES, launchChromium, serveFixtures, phoneContext, openMap, highSettled, goView } from './page.mjs';

const { chromium } = createRequire(REPO + '/')('playwright');
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const list = (k, d) => arg(k, d).split(',');
if (!arg('out')) { console.error('Usage: node tools/visual/view-bytes.mjs --out <dir> [options]; see the top of this file.'); process.exit(2); }
const OUT = path.resolve(arg('out')), QUERY = arg('query', 'quality=high');
const DPRS = list('dpr', '2,3').map(Number);
const VIEW_LIST = VIEWS.filter(v => !arg('views') || list('views').includes(v.id));
const T = arg('tiles', 'stub');
const TILES = T === 'stub' || T === 'net' ? { mode: T } : { mode: 'cache', dir: T };
const SEAFLOOR = arg('seafloor') ? (arg('seafloor') === 'stub' ? path.join(SEAFLOOR_FIXTURES, 'seafloor-stub') : path.resolve(arg('seafloor'))) : null;
if (SEAFLOOR && !fs.existsSync(path.join(SEAFLOOR, 'seafloor.json'))) { console.error(`--seafloor: no seafloor.json in ${SEAFLOOR}`); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });

const kind = u => {
  const p = new URL(u).pathname;
  if (/\/map\/seafloor\//.test(p)) return 'seafloor';
  if (/\/map\/(depth|shore)[^/]*\.pmtiles$|\/map\/depth\//.test(p)) return 'depth+shore';
  if (/arcgis|usgs|nationalmap|\/tiles?\//i.test(u)) return 'imagery+chart';
  return 'other';
};

const browser = await launchChromium(chromium, { args: ['--ignore-gpu-blocklist'] });
const srv = await serveFixtures(REPO, { seafloor: SEAFLOOR });
const rows = [];
try {
  for (const dpr of DPRS) {
    for (const view of VIEW_LIST) {
      const ctx = await phoneContext(browser, { dpr, tiles: TILES });
      const page = await openMap(ctx, `${srv.url}/map/?${[QUERY, 'tour=0'].filter(Boolean).join('&')}`);
      const cdp = await ctx.newCDPSession(page);
      await cdp.send('Network.enable');
      await cdp.send('Network.setCacheDisabled', { cacheDisabled: false });
      const urls = new Map(), seen = [];
      let counting = view.id === 'whole';
      cdp.on('Network.requestWillBeSent', e => urls.set(e.requestId, { url: e.request.url, range: e.request.headers.Range || e.request.headers.range || null }));
      cdp.on('Network.loadingFinished', e => {
        const r = urls.get(e.requestId);
        if (!counting || !r || !/^https?:/.test(r.url)) return;
        seen.push({ kind: kind(r.url), url: new URL(r.url).pathname.split('/').pop(), range: r.range, bytes: e.encodedDataLength });
      });
      if (await highSettled(page) < 0) throw new Error(`${view.id} ${dpr}x: first view not settled: ${page.highPending}`);
      const first = await page.evaluate(() => { const m = window.__nvrMap(); const c = m.getCenter(); return { lng: c.lng, lat: c.lat, zoom: m.getZoom() }; });
      if (view.id !== 'whole') {
        counting = true;
        await goView(page, view, first);
        if (await highSettled(page) < 0) throw new Error(`${view.id} ${dpr}x: not settled: ${page.highPending}`);
      }
      counting = false;
      const by = {};
      for (const s of seen) by[s.kind] = (by[s.kind] || 0) + s.bytes;
      const sea = await page.evaluate(() => window.nvrQuality.seafloor?.() ?? null);
      const row = { view: view.id, dpr, query: QUERY, seafloorDir: SEAFLOOR, bytes: Object.values(by).reduce((a, b) => a + b, 0), by, seafloorRequests: seen.filter(s => s.kind === 'seafloor').map(s => [s.url, s.range, s.bytes]), seafloor: sea && { state: sea.state, files: sea.files } };
      rows.push(row);
      console.log(`${view.id} ${dpr}x: ${Math.round(row.bytes / 1024)} KB in all, seafloor ${Math.round((by.seafloor || 0) / 1024)} KB in ${row.seafloorRequests.length} requests (${sea?.state ?? 'none'})`);
      await ctx.close();
    }
  }
} finally {
  fs.writeFileSync(path.join(OUT, 'view-bytes.json'), JSON.stringify({ query: QUERY, seafloor: SEAFLOOR, tiles: TILES, rows }, null, 1));
  await browser.close();
  await srv.close?.();
}
process.exit(0);
