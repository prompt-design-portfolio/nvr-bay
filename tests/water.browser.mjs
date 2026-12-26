// Stage 2 of the visual upgrade in a real browser (Chromium through
// Playwright, software graphics): the depth-shaded water (site/map/depth.js)
// and the crisp shoreline over the satellite (site/map/shore.js) on the
// High tier, for both groups. Run: npm run test:water (not part of
// `npm test`, which has no browser).
//
// The satellite pictures are stand-ins of one green (tools/visual/tiles.mjs),
// so water (the charts' blues, the depth, the navy fill) and the picture can
// be told apart in a screenshot: water is blue, the picture is not.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { serveFixtures, phoneContext, openMap, settle, setState, fxOff, STATES, REPO, DATA, launchChromium } from '../tools/visual/page.mjs';
import { png, USGS } from '../tools/visual/tiles.mjs';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = createRequire(process.cwd() + '/')('playwright')); }

// Virginia's data after the visual tests' copy: moving the map into Virginia
// brings Virginia's charts (tests/fixtures/water-va-2026-12-19/README.md).
const server = await serveFixtures(REPO, { snap: [DATA, path.join(REPO, 'tests', 'fixtures', 'water-va-2026-12-19')] });
const browser = await launchChromium(chromium);
after(async () => { await browser.close(); await server.close(); });

// Shore views: Maryland's coarse chart only (Deal Island), Virginia's (Saxis),
// and Maryland's fine chart (Kent Island), close in.
const DEAL = { center: [-75.94, 38.17], zoom: 14 };
const SAXIS = { center: [-75.72, 37.93], zoom: 13, va: true };
const KENT = { center: [-76.33, 38.97], zoom: 14 };
const TILE = [90, 120, 70];

async function context({ store = {}, route = null } = {}) {
  const ctx = await phoneContext(browser, { dpr: 2, tiles: { mode: 'net' }, store: { 'nvr-hot-base': 'sat', 'nvr-hot-tour': 'done', ...store } });
  const body = png(256, 256, () => TILE);
  await ctx.route(USGS, r => r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'image/png' }, body }));
  if (route) await route(ctx);
  return ctx;
}
const at = view => ({ 'nvr-hot-view': { center: view.center, zoom: view.zoom, layers: [], heat: false } });
// Without the seafloor (?fx=-seafloor): it fades in over the depth after the
// first view, and has its own suite (tests/seafloor.browser.mjs).
const open = (ctx, query) => openMap(ctx, `${server.url}/map/?${fxOff(query, 'seafloor')}&waves=0&tour=0`);
const ready = page => page.waitForFunction(() => {
  const d = window.nvrQuality.depth(), s = window.nvrQuality.shore();
  return d.state === 'shown' && s.settled && Object.keys(s.groups).length > 0 && Object.values(s.groups).every(x => x === 'shown');
}, null, { timeout: 90000 });
const jump = (page, v) => page.evaluate(([c, z]) => window.nvrJump(c, z), [v.center, v.zoom]);
// Virginia's charts come onto the map when Virginia is shown: the map opens
// on Maryland and switches when it is moved into Virginia's places (as
// tests/va.browser.mjs does), then goes to the view.
async function toView(page, v) {
  if (v.va) {
    await jump(page, { center: [-76.2, 37.1], zoom: 9.5 });
    await page.waitForFunction(() => window.nvrGroup()?.id === 'va' && !window.nvrGroup().switching, null, { timeout: 30000 });
    await page.waitForFunction(() => window.nvrQuality.shore().groups['-va'] === 'shown', null, { timeout: 90000 });
    await jump(page, v);
  }
  await ready(page); await settle(page);
}

// The map's pixels (below the top controls, above the time bar), read in the
// page, as a mask kept there under a name: 1 where the test says so.
const KINDS = {
  // Water: the charts' blues, the depth, the navy fill (blue above green above red).
  blue: 'd[i + 2] > d[i] + 15 && d[i + 2] >= d[i + 1] && d[i + 2] > 40',
  magenta: 'd[i] > 200 && d[i + 1] < 60 && d[i + 2] > 200',
  black: 'd[i] < 8 && d[i + 1] < 8 && d[i + 2] < 8',
  // The green put behind the water showing through, wholly or in part (no
  // water layer is green, so a gap the fill's soft edge half covers counts).
  green: 'd[i + 1] > d[i + 2] + 20 && d[i + 1] > d[i] + 20',
};
async function mask(page, name, kind) {
  const buf = await page.screenshot({ clip: { x: 0, y: 120, width: 390, height: 440 }, scale: 'css' });
  return page.evaluate(async ([b64, name, test]) => {
    const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
    const cv = new OffscreenCanvas(img.width, img.height), g = cv.getContext('2d'); g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, img.width, img.height).data, f = new Function('d', 'i', `return ${test};`), m = new Uint8Array(d.length / 4);
    for (let i = 0; i < d.length; i += 4) m[i / 4] = f(d, i) ? 1 : 0;
    (window.__masks ||= {})[name] = m;
    return m.reduce((s, x) => s + x, 0);
  }, [buf.toString('base64'), name, KINDS[kind]]);
}
// How many pixels are in every one of `all` and in none of `none`.
const count = (page, all, none = []) => page.evaluate(([a, n]) => {
  const M = window.__masks; let c = 0;
  for (let i = 0; i < M[a[0]].length; i++) if (a.every(k => M[k][i]) && !n.some(k => M[k][i])) c++;
  return c;
}, [all, none]);

test('High: the depth goes under the forecast colour; each group gets its sharp water and its fill taken back', async () => {
  const ctx = await context({ store: at(DEAL) });
  try {
    const page = await open(ctx, 'quality=high');
    await ready(page);
    await setState(page, STATES.find(x => x.id === 'wind'));
    await page.waitForFunction(() => window.__nvrMap().getLayersOrder().includes('fc-gl'), null, { timeout: 30000 });
    const ids = await page.evaluate(() => window.__nvrMap().getLayersOrder());
    const i = id => ids.indexOf(id);
    assert.ok(i('depth') > i('deep5') && i('depth') < i('contour') && i('contour') < i('fc-gl'), `depth between the chart water and its contour lines: ${ids.join(' ')}`);
    assert.ok(i('shorewater') > i('base-fill') && i('shorewater') < i('deep4'), 'the sharp water over the fill, under the chart water');
    let s = await page.evaluate(() => window.nvrQuality.shore());
    assert.equal(s.fills[''], 'water-fill-hd.png');
    // Once Virginia is shown, its charts come on and so do its own sharp
    // water and fill; where the two fills overlap, each leaves the water both
    // groups chart to one of them (tools/depth/build-shore.py).
    await toView(page, SAXIS);
    s = await page.evaluate(() => window.nvrQuality.shore());
    assert.deepEqual(s.fills, { '': 'water-fill-hd-xva.png', '-va': 'water-fill-va-hd-xmd.png' });
    const ids2 = await page.evaluate(() => window.__nvrMap().getLayersOrder());
    assert.ok(ids2.indexOf('shorewater-va') < ids2.indexOf('deep4'), ids2.join(' '));
    // Over Virginia's chart water too, under both groups' contour lines and
    // all the land (Virginia's forecast is not in the test data, so the
    // forecast colour may be gone).
    const land = ids2.findIndex(x => /^land4(-|$)/.test(x));
    assert.ok(ids2.indexOf('depth') > ids2.indexOf('deep5-va') && ids2.indexOf('depth') < land, `Virginia's chart water under the depth: ${ids2.join(' ')}`);
    for (const c of ['contour', 'contour-va']) assert.ok(ids2.indexOf(c) > ids2.indexOf('depth') && ids2.indexOf(c) < land, `${c} over the depth: ${ids2.join(' ')}`);
    if (ids2.includes('fc-gl')) assert.ok(ids2.indexOf('depth') < ids2.indexOf('fc-gl'));
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('Standard: no depth, no sharp water, the fill pictures as before', async () => {
  const ctx = await context({ store: at(DEAL) });
  try {
    const page = await open(ctx, 'quality=standard');
    await settle(page); await page.waitForTimeout(1500);
    const d = await page.evaluate(() => window.nvrQuality.depth()), s = await page.evaluate(() => window.nvrQuality.shore());
    assert.equal(d.state, 'off'); assert.deepEqual(s.groups, {}); assert.equal(s.fills[''], 'water-fill.png');
    const ids = await page.evaluate(() => window.__nvrMap().getLayersOrder());
    assert.ok(!ids.some(x => /^(depth|shorewater)/.test(x)), ids.join(' '));
  } finally { await ctx.close(); }
});

// The charts' land as the builds read it (fine land, and coarse land where
// there is no fine chart) in magenta, the fine chart's water in navy, on
// black; the depth and the sharp water drawn over them. Neither may cover
// the land, and together they leave no black (no gap) inside the charts.
// The black each view may show (measured 20 Dec 2026: 2946, 126 and 0 px):
// places the charts leave out, which the fill draws on the map. More means
// the sharp water or the depth stopped drawing somewhere.
const BLACK_MAX = { 'Deal Island': 3400, Saxis: 200, 'Kent Island': 50 };
for (const [name, view] of [['Deal Island', DEAL], ['Saxis', SAXIS], ['Kent Island', KENT]]) test(`${name}: the depth and the sharp water stay off the charts' land and leave no gap at the shore`, async t => {
  const ctx = await context({ store: at(view) });
  try {
    const page = await open(ctx, 'quality=high');
    await toView(page, view);
    await page.evaluate(() => {
      const m = window.__nvrMap(), keep = /^(land|land4|deep5|land5|shorewater|depth)(-|$)/;
      for (const id of m.getLayersOrder()) if (!keep.test(id)) m.setLayoutProperty(id, 'visibility', 'none');
      m.setPaintProperty('land', 'background-color', '#000');
      const first = m.getLayersOrder().find(x => /^shorewater/.test(x));
      for (const re of [/^land4(-|$)/, /^deep5(-|$)/, /^land5(-|$)/]) for (const id of m.getLayersOrder().filter(x => re.test(x))) {
        m.moveLayer(id, first); m.setLayoutProperty(id, 'visibility', 'visible');
        m.setPaintProperty(id, 'fill-color', /^deep5/.test(id) ? '#000080' : '#ff00ff');
      }
      window.__show = on => { for (const id of m.getLayersOrder()) if (/^(shorewater|depth)/.test(id)) m.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'); };
      window.__show(false);
    });
    await settle(page);
    const land = await mask(page, 'land', 'magenta');
    await page.evaluate(() => window.__show(true)); await settle(page);
    await mask(page, 'landNow', 'magenta'); await mask(page, 'gap', 'black'); await mask(page, 'water', 'blue');
    const covered = await count(page, ['land'], ['landNow']), black = await count(page, ['gap']);
    // A gap at the shore: black within 2 px of both the land and the water.
    // Black away from either is a place the charts leave out altogether (a
    // harbour basin at Deal Island has neither water nor land in the chart);
    // the satellite picture and the fill draw there, as on Standard.
    const seams = await page.evaluate(() => {
      const M = window.__masks, W = 390, H = 440, r = 2;
      const near = m => { const o = new Uint8Array(m.length); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { if (!m[y * W + x]) continue; for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const X = x + dx, Y = y + dy; if (X >= 0 && Y >= 0 && X < W && Y < H) o[Y * W + X] = 1; } } return o; };
      const L = near(M.landNow), Wt = near(M.water); let c = 0;
      for (let i = 0; i < M.gap.length; i++) if (M.gap[i] && L[i] && Wt[i]) c++;
      return c;
    });
    const px = 390 * 440, edge = await page.evaluate(() => { const M = window.__masks, W = 390; let c = 0; for (let i = 0; i < M.landNow.length; i++) if (M.landNow[i] && ((i % W) + 1 < W && M.water[i + 1] || i + W < M.landNow.length && M.water[i + W])) c++; return c; });
    t.diagnostic(`${name}: land ${(land / px * 100).toFixed(1)}% of the map; covered by water ${covered} px; black ${black} px, of which at the shore ${seams} px; land next to water ${edge} px`);
    assert.ok(land > 0.05 * px, 'the view has land');
    assert.ok(edge > 300, 'the view has shore');
    assert.ok(covered <= 0.003 * land, `${covered} land pixels under the depth or the sharp water (${(covered / land * 100).toFixed(2)}%)`);
    assert.ok(seams <= 0.02 * edge, `${seams} black pixels at the shore for ${edge} of shore`);
    assert.ok(black <= BLACK_MAX[name], `${black} black pixels (at most ${BLACK_MAX[name]})`);
  } finally { await ctx.close(); }
});

// A step down: the full fill comes back before the sharp water goes, so no
// frame shows the picture where both tiers draw water.
for (const [name, view] of [['Deal Island', DEAL], ['Saxis', SAXIS]]) test(`${name}: a step down never shows the picture where water was`, async t => {
  const ctx = await context({ store: at(view) });
  try {
    const page = await open(ctx, 'quality=high');
    await toView(page, view);
    await mask(page, 'high', 'blue');
    await page.evaluate(() => window.nvrQuality.stepDown('test'));
    const frames = [], t0 = Date.now();
    for (const ms of [30, 120, 250, 450, 700, 1000, 1500]) { await page.waitForTimeout(Math.max(0, ms - (Date.now() - t0))); frames.push(`f${ms}`); await mask(page, `f${ms}`, 'blue'); }
    await page.waitForFunction(() => Object.keys(window.nvrQuality.shore().groups).length === 0 && window.nvrQuality.depth().state === 'off', null, { timeout: 30000 });
    await settle(page);
    const std = await mask(page, 'std', 'blue'), both = await count(page, ['high', 'std']);
    const lost = [];
    for (const f of frames) lost.push(await count(page, ['high', 'std'], [f]));
    t.diagnostic(`${name}: water in both tiers ${both} px; not water in a frame: ${lost.join(', ')}`);
    assert.ok(std > 0.1 * 390 * 440, 'Standard draws water here');
    assert.ok(Math.max(...lost) <= 0.002 * both, `water lost in a frame: ${lost.join(', ')} of ${both}`);
    for (const f of Object.values((await page.evaluate(() => window.nvrQuality.shore())).fills)) assert.doesNotMatch(f, /-hd\.png$/, 'the full fills are back');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

// The files failing to load: the map keeps the Standard water.
test('the depth and shore files failing: the map keeps its water as on Standard', async () => {
  const ctx = await context({ store: at(DEAL), route: c => c.route(/\/(depth|shore(-[a-z]+)?)\.pmtiles$/, r => r.fulfill({ status: 404, body: '' })) });
  try {
    const page = await open(ctx, 'quality=high');
    await settle(page); await page.waitForTimeout(3000); await settle(page);
    const s = await page.evaluate(() => window.nvrQuality.shore());
    assert.equal(s.fills[''], 'water-fill.png', 'the full fill stays');
    assert.notEqual((await page.evaluate(() => window.nvrQuality.depth())).state, 'shown');
    assert.ok(await mask(page, 'w', 'blue') > 0.1 * 390 * 440, 'water is still drawn');
  } finally { await ctx.close(); }
});

// Where Maryland's and Virginia's fills overlap (37.36 to 38.9), the other
// group's fill once came over Maryland's taken-back one and put the blur back
// on the land: zooming out past the Bay's mouth brings Virginia's fill alone
// (no charts), and a visit to Virginia brings its charts too. Each way, the
// land the water layers cover stays as low as on a fresh visit, and no place
// is left with no water where the standard tier draws some.
const SMITH = { center: [-75.98, 38.0], zoom: 12 };
const TILGHMAN = { center: [-76.33, 38.72], zoom: 12 };
// The water and land layers alone, the land in magenta under the fills, on
// green: where the green shows, nothing draws water or chart land.
async function waterOnly(page) {
  await page.evaluate(() => {
    const m = window.__nvrMap(), keep = /^(land|land4|land5|deep5|base-fill|shorewater|depth)(-|$)/;
    for (const id of m.getLayersOrder()) if (!keep.test(id)) m.setLayoutProperty(id, 'visibility', 'none');
    m.setPaintProperty('land', 'background-color', '#00ff00');
    const firstFill = m.getLayersOrder().find(x => /^base-fill/.test(x));
    for (const re of [/^land4(-|$)/, /^land5(-|$)/]) for (const id of m.getLayersOrder().filter(x => re.test(x))) {
      m.moveLayer(id, firstFill); m.setLayoutProperty(id, 'visibility', 'visible'); m.setPaintProperty(id, 'fill-color', '#ff00ff');
    }
    window.__water = on => { for (const id of m.getLayersOrder()) if (/^(shorewater|depth|base-fill|deep5)/.test(id)) m.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'); };
  });
  await page.evaluate(() => window.__water(false)); await settle(page);
  const land = await mask(page, 'land', 'magenta');
  await page.evaluate(() => window.__water(true)); await settle(page);
  await mask(page, 'landNow', 'magenta'); await mask(page, 'open', 'green');
  const covered = await count(page, ['land'], ['landNow']);
  const open = await page.evaluate(() => Array.from(window.__masks.open).join(''));
  return { land, covered, open };
}
const settledFills = (page, want) => page.waitForFunction(w => {
  const s = window.nvrQuality.shore();
  return s.settled && Object.entries(w).every(([k, v]) => s.fills[k] === v);
}, want, { timeout: 90000 });

for (const [name, view] of [['Smith Island', SMITH], ['Tilghman', TILGHMAN]]) test(`${name}: with the other group's fill or charts on the map too, no blur comes back on the land and no water goes`, async t => {
  const std = await context({ store: at(view) }), fresh = await context({ store: at(view) }), out = await context({ store: at(view) }), va = await context({ store: at(view) });
  try {
    const sp = await open(std, 'quality=standard'); await settle(sp); await sp.waitForTimeout(1500); await settle(sp);
    const S = await waterOnly(sp);
    const fp = await open(fresh, 'quality=high'); await ready(fp);
    assert.deepEqual((await fp.evaluate(() => window.nvrQuality.shore())).fills, { '': 'water-fill-hd.png' }, 'a fresh visit has Maryland\'s fill alone');
    const F = await waterOnly(fp);
    // Zoomed out past the Bay's mouth and back: Virginia's fill alone.
    const op = await open(out, 'quality=high'); await ready(op);
    await jump(op, { center: view.center, zoom: 7 });
    await op.waitForFunction(() => window.__nvrMap().getSource('waterfill-va') && !window.__nvrMap().getSource('bay-va'), null, { timeout: 30000 });
    await settledFills(op, { '': 'water-fill-hd.png', '-va': 'water-fill-va-xmd.png' });
    await jump(op, view); await ready(op); await settle(op);
    const O = await waterOnly(op);
    // Into Virginia and back: both groups' charts and fills.
    const vp = await open(va, 'quality=high'); await toView(vp, { ...SAXIS, va: true });
    await jump(vp, view); await ready(vp);
    await settledFills(vp, { '': 'water-fill-hd-xva.png', '-va': 'water-fill-va-hd-xmd.png' }); await settle(vp);
    const V = await waterOnly(vp);
    const px = 390 * 440, gone = m => { let c = 0; for (let i = 0; i < px; i++) if (m.open[i] === '1' && S.open[i] !== '1') c++; return c; };
    t.diagnostic(`${name}: land ${S.land} px; covered by water: Standard ${S.covered}, fresh ${F.covered}, after zooming out ${O.covered}, after Virginia ${V.covered}; no water where Standard has some: fresh ${gone(F)}, zoomed out ${gone(O)}, Virginia ${gone(V)}`);
    assert.ok(S.land > 0.02 * px, 'the view has land');
    for (const [k, m] of [['zoomed out', O], ['after Virginia', V]]) {
      assert.ok(m.covered <= F.covered + 0.002 * S.land, `${k}: ${m.covered} land px under water against ${F.covered} on a fresh visit`);
      assert.ok(gone(m) <= 0.0005 * px, `${k}: ${gone(m)} px with no water where Standard draws some`);
    }
    assert.ok(gone(F) <= 0.0005 * px, `fresh: ${gone(F)} px with no water where Standard draws some`);
    for (const p of [fp, op, vp]) assert.deepEqual(p.errors, []);
  } finally { await Promise.all([std, fresh, out, va].map(c => c.close())); }
});

// The chart tiles carry depth areas and land but not dredged channels, so
// each channel is a gap in the charts' water. The taken-back fill keeps its
// water wherever a pixel reaches into such a gap (tools/depth/build-shore.py);
// without that, Smith Island's channels showed the picture under the water
// as long strips across it.
test('Smith Island\'s dredged channels: the water stays whole where the charts leave a channel out', async t => {
  const view = { center: [-76.03, 37.995], zoom: 13 };
  const std = await context({ store: at(view) }), high = await context({ store: at(view) });
  try {
    const sp = await open(std, 'quality=standard'); await settle(sp); await sp.waitForTimeout(1500); await settle(sp);
    const S = await waterOnly(sp);
    const hp = await open(high, 'quality=high'); await ready(hp);
    const H = await waterOnly(hp);
    const px = 390 * 440; let gone = 0;
    for (let i = 0; i < px; i++) if (H.open[i] === '1' && S.open[i] !== '1') gone++;
    t.diagnostic(`Smith Island channels: no water where Standard has some: ${gone} px; land covered by water: Standard ${S.covered}, High ${H.covered} of ${S.land}`);
    assert.ok(gone <= 0.0005 * px, `${gone} px with no water where Standard draws some`);
    assert.ok(H.covered < 0.5 * S.covered, 'the shore is still taken back');
    assert.deepEqual(hp.errors, []);
  } finally { await Promise.all([std, high].map(c => c.close())); }
});
