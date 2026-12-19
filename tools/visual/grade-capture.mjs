// Pictures for the High tier's colour grade (tools/visual/grade.py): each of
// the five views on High with the grade switched off (so the Standard paint),
// once with USGS's real tiles and once with every satellite tile one magenta
// colour. Where the second screenshot is magenta, the first shows the
// picture's land, with nothing drawn over it.
//
//   node tools/visual/grade-capture.mjs --tiles /tmp/usgs-tiles --out /tmp/grade
//   python3 tools/visual/grade.py /tmp/grade
//
// --tiles is the real-tile cache (tiles.mjs, mode cache; kept outside the
// repository, filled from USGS on the first run). --views bay-bridge,tangier
// for a few; --dpr 3 for a 3x phone (2 by default).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { serveFixtures, phoneContext, openMap, settle, VIEWS, REPO } from './page.mjs';
import { png, routeTiles, USGS } from './tiles.mjs';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = createRequire(process.cwd() + '/')('playwright')); }

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const TILES = arg('tiles', null), OUT = arg('out', null), DPR = +arg('dpr', 2);
const ONLY = arg('views', null)?.split(',');
if (!TILES || !OUT) { console.error('usage: node tools/visual/grade-capture.mjs --tiles <cache dir> --out <dir> [--views a,b] [--dpr 2]'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const MAGENTA = png(256, 256, () => [255, 0, 255]);

const server = await serveFixtures(REPO);
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
try {
  for (const v of VIEWS.filter(x => !ONLY || ONLY.includes(x.id))) for (const mode of ['real', 'magenta']) {
    const store = { 'nvr-hot-base': 'sat', 'nvr-hot-tour': 'done', ...(v.center ? { 'nvr-hot-view': { center: v.center, zoom: v.zoom, layers: [], heat: true } } : {}) };
    const ctx = await phoneContext(browser, { dpr: DPR, tiles: { mode: 'cache', dir: TILES }, store });
    // Routes added later are tried first: the satellite tiles magenta, everything else from the cache.
    if (mode === 'magenta') await ctx.route(USGS, r => (/USGSImageryOnly/.test(r.request().url()) ? r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'image/png' }, body: MAGENTA }) : r.fallback()));
    const page = await openMap(ctx, `${server.url}/map/?quality=high&fx=-grade&waves=0&tour=0`);
    await page.waitForFunction(() => { const s = window.nvrQuality.imagery(); return !s.wantHd || s.hd === 'shown'; }, null, { timeout: 90000 }).catch(() => console.error(`${v.id}: the sharp copy did not show`));
    await settle(page); await page.waitForTimeout(1500);
    const file = path.join(OUT, `${v.id}-${mode}.png`);
    await page.screenshot({ path: file });
    console.log(file);
    await ctx.close();
  }
} finally { await browser.close(); await server.close(); }
