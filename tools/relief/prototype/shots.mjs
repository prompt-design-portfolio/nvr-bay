// Before/after screenshots of the five views on the real page (High, Satellite):
// today, option A (in place of the depth colour), option B (over it).
// Usage: node shots.mjs <view,...|all> [dpr] [state]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const REPO = '/home/user/nvr-bay';
const D = '/tmp/claude-0/s/032171818459/scratchpad/relief/';
const TC = '/tmp/claude-0/s/032171818459/scratchpad/harness/tilecache';
const { VIEWS, STATES, phoneContext, serveFixtures, launchChromium, openMap, goView, settle, setState, setBase } = await import(REPO + '/tools/visual/page.mjs');
const { chromium } = createRequire(REPO + '/')('playwright');
const want = process.argv[2] === 'all' ? VIEWS.map(v => v.id) : process.argv[2].split(',');
const dpr = +(process.argv[3] || 3);
const stateId = process.argv[4] || 'heat';
const state = STATES.find(s => s.id === stateId);
const EMPTY = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==', 'base64');
const browser = await launchChromium(chromium);
const srv = await serveFixtures(REPO);
const ctx = await phoneContext(browser, { dpr, tiles: { mode: 'cache', dir: TC } });
let asked = new Set();
await ctx.route('**/relief/**', async route => {
  const u = new URL(route.request().url()); const rel = u.pathname.replace(/^\/relief\//, '').replace(/\.webp$/, '');
  asked.add(rel);
  const f = path.join(D, 'out/tiles', rel + '.webp');
  if (fs.existsSync(f)) return route.fulfill({ status: 200, contentType: 'image/webp', body: fs.readFileSync(f) });
  return route.fulfill({ status: 200, contentType: 'image/png', body: EMPTY });
});
const page = await openMap(ctx, `${srv.url}/map/?quality=high&tour=0`);
await settle(page);
const first = await page.evaluate(() => { const m = window.__nvrMap(); const c = m.getCenter(); return { lng: c.lng, lat: c.lat, zoom: m.getZoom() }; });
const waitDepth = () => page.waitForFunction(() => { const m = window.__nvrMap(); return !!m.getLayer('depth') && m.getPaintProperty('depth', 'color-relief-opacity') !== 0; }, null, { timeout: 60000 }).catch(() => null);
if (state.layer) {
  const on = await page.$eval(`#layer-list input[data-layer="${state.layer}"]`, e => e.checked);
  if (!on) await setState(page, state);
} else await setState(page, state);
if (process.env.BASE) { await setBase(page, process.env.BASE); }
await settle(page);
const out = {};
const EXTRA = [{ id: 'mouth', name: 'Bay mouth', center: [-76.0, 37.1], zoom: 9.2 }];
for (const v of [...VIEWS, ...EXTRA].filter(v => want.includes(v.id))) {
  await goView(page, v, first); await settle(page); await waitDepth(); await settle(page);
  await page.waitForTimeout(1500); // the bottom bar names its area a moment after the move
  const tag = `${v.id}-${stateId}-${dpr}x` + (process.env.BASE ? "-" + process.env.BASE : "");
  await page.screenshot({ path: path.join(D, 'shots', `${tag}-today.png`) });
  out[v.id] = {};
  for (const opt of (process.env.OPTS || 'A,B').split(',')) {
    asked = new Set();
    await page.evaluate(([opt, url]) => {
      const m = window.__nvrMap(); const ids = m.getLayersOrder(); const i = ids.indexOf('depth');
      const dim = opt.endsWith('dim'), src = dim ? opt.slice(0, -3) : opt;
      m.addSource('relief' + opt, { type: 'raster', tiles: [url + '/relief/' + src + '/{z}/{x}/{y}.webp'], tileSize: 256, maxzoom: 14 });
      m.addLayer({ id: 'relief' + opt, type: 'raster', source: 'relief' + opt, paint: { 'raster-fade-duration': 0, 'raster-opacity': dim ? 0.35 : 1 } }, ids[i + 1]);
      if (opt === 'A' && i >= 0) m.setLayoutProperty('depth', 'visibility', 'none');
    }, [opt, srv.url]);
    await settle(page);
    await page.screenshot({ path: path.join(D, 'shots', `${tag}-${opt}.png`) });
    out[v.id][opt] = [...asked].sort();
    await page.evaluate(opt => { const m = window.__nvrMap(); m.removeLayer('relief' + opt); m.removeSource('relief' + opt); m.setLayoutProperty('depth', 'visibility', 'visible'); }, opt);
  }
  out[v.id].order = await page.evaluate(() => window.__nvrMap().getLayersOrder());
  console.log(v.id, Object.entries(out[v.id]).map(([k, t]) => k + ' tiles ' + t.length).join(', '));
}
{ const f = path.join(D, 'shots', `asked-${stateId}-${dpr}x.json`); const old = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {}; fs.writeFileSync(f, JSON.stringify({ ...old, ...out }, null, 1)); }
await browser.close(); process.exit(0);
