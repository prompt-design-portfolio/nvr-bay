// Stage 3 of the visual upgrade in a real browser (Chromium through
// Playwright, software graphics): the crossfades (site/map/xfade.js), the
// first load (site/map/intro.js), the camera (site/map/camera.js) and how
// each one stands down on Standard, under reduced motion and on a step down.
// Run: npm run test:motion (not part of `npm test`, which has no browser).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serveFixtures, phoneContext, openMap, settle, tick, REPO, launchChromium } from '../tools/visual/page.mjs';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = createRequire(process.cwd() + '/')('playwright')); }

const server = await serveFixtures(REPO);
const browser = await launchChromium(chromium);
after(async () => { await browser.close(); await server.close(); });

const BRIDGE = { center: [-76.385, 38.99], zoom: 11 };
const at = view => ({ 'nvr-hot-view': { center: view.center, zoom: view.zoom } });

// A phone (1x, for speed) with the stand-in imagery. `record` keeps the map's
// drawing buffer, so each animation frame's picture (the map and any fading
// copy over it) can be read back: see startRec.
async function context({ store = {}, reduced = false, record = false, latency = 0, clock = 'shim' } = {}) {
  const ctx = await phoneContext(browser, { dpr: 1, clock, tiles: { mode: 'stub', latency }, store: { 'nvr-hot-base': 'sat', 'nvr-hot-tour': 'done', ...store } });
  if (reduced) await ctx.addInitScript(() => { const mm = window.matchMedia.bind(window); window.matchMedia = q => (/prefers-reduced-motion: *reduce/.test(q) ? { matches: true, media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : mm(q)); });
  await ctx.addInitScript(rec => {
    if (rec) { const g = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (t, o) { if (/webgl/.test(t)) o = { ...(o || {}), preserveDrawingBuffer: true }; return g.call(this, t, o); }; }
    // Every crossfade copy that was ever put over the map, and every phase of the first load.
    window.__copies = 0; window.__phases = [];
    new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (n.classList?.contains('nvr-xfade')) window.__copies++; }).observe(document, { childList: true, subtree: true });
    const ph = () => { const p = document.body?.dataset.intro; if (p && p !== window.__phases.at(-1)) window.__phases.push(p); requestAnimationFrame(ph); }; requestAnimationFrame(ph);
  }, record);
  return ctx;
}
const open = (ctx, query, hash = '') => openMap(ctx, `${server.url}/map/?${query}&tour=0${hash}`);
const ready = async page => { await page.waitForFunction(() => !document.body.dataset.intro || document.body.dataset.intro === 'done', null, { timeout: 60000 }); await settle(page); };
const xstate = page => page.evaluate(() => window.nvrXfade.state());
const ended = (page, n) => page.waitForFunction(k => window.nvrXfade.state().done >= k && !window.nvrXfade.state().running, n, { timeout: 20000 });

// Each animation frame: the map's picture with any fading copy over it, at
// 39 x 84 px: mean brightness and the count of water-blue pixels.
const startRec = page => page.evaluate(() => {
  const S = document.createElement('canvas'); S.width = 39; S.height = 84; const c = S.getContext('2d', { willReadFrequently: true });
  const out = []; window.__rec = out; const t0 = performance.now();
  const step = () => {
    if (window.__rec !== out) return;
    const gl = document.querySelector('.maplibregl-canvas'), ov = document.querySelector('.nvr-xfade');
    c.globalAlpha = 1; c.drawImage(gl, 0, 0, 39, 84);
    const a = ov ? +getComputedStyle(ov).opacity : 0;
    if (ov) { c.globalAlpha = a; c.drawImage(ov, 0, 0, 39, 84); }
    const d = c.getImageData(0, 0, 39, 84).data; let lum = 0, blue = 0;
    for (let i = 0; i < d.length; i += 4) { lum += (d[i] + d[i + 1] + d[i + 2]) / 3; if (d[i + 2] > d[i] + 25) blue++; }
    out.push({ t: performance.now() - t0, copy: ov ? a : null, lum: lum / (d.length / 4), blue });
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
});
const stopRec = page => page.evaluate(() => { const r = window.__rec; window.__rec = null; return r; });
// No frame darker or emptier of water than both ends allow.
function noBlank(rec, label) {
  const head = rec.slice(0, 5), tail = rec.slice(-5);
  const lo = k => Math.min(Math.min(...head.map(r => r[k])), Math.min(...tail.map(r => r[k])));
  for (const r of rec) {
    assert.ok(r.lum >= 0.8 * lo('lum'), `${label}: a frame at ${Math.round(r.t)} ms went dark (${r.lum.toFixed(1)} against ${lo('lum').toFixed(1)})`);
    assert.ok(r.blue >= 0.8 * lo('blue'), `${label}: a frame at ${Math.round(r.t)} ms lost the water (${r.blue} against ${lo('blue')})`);
  }
}

test('High: a forecast layer, the Hot Map switch and the background crossfade, with no blank frame, and end clean', async () => {
  const ctx = await context({ store: at(BRIDGE), record: true });
  try {
    const page = await open(ctx, 'quality=high');
    await ready(page);
    const base = (await xstate(page)).done;
    const steps = [
      ['waves to wind', () => tick(page, '#layer-list input[data-layer="fc-wind"]')],
      ['wind off', () => tick(page, '#layer-list input[data-layer="fc-wind"]')],
      ['Hot Map off', () => tick(page, '#heat-btn')],
      ['Hot Map on', () => tick(page, '#heat-btn')],
      ['Satellite to Dark', () => tick(page, '#layer-list input[data-base][value="chart"]')],
      ['Dark to Satellite', () => tick(page, '#layer-list input[data-base][value="sat"]')],
    ];
    let n = base;
    for (const [label, go] of steps) {
      await startRec(page); await page.waitForTimeout(250);
      await go(); n++;
      await ended(page, n); await page.waitForTimeout(300);
      const rec = await stopRec(page);
      const fading = rec.filter(r => r.copy != null && r.copy > 0.02 && r.copy < 0.98);
      assert.ok(fading.length >= 1, `${label}: the copy faded (frames in between: ${fading.length})`);
      noBlank(rec, label);
      assert.equal(await page.$$eval('.nvr-xfade', e => e.length), 0, `${label}: the copy is gone after`);
      assert.equal(rec.at(-1).copy, null, `${label}: the last frame is the map itself`);
    }
    const last = (await xstate(page)).last;
    assert.ok(last.ended && last.kind === 'base' && last.held <= 800 + 400, `the background waited for its tiles at most 0.8 s (${last.held} ms)`);
    assert.equal(await page.evaluate(() => window.__nvrMap().getLayoutProperty('land4', 'visibility')), 'none', 'back on Satellite');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

for (const [label, opts, query] of [['Standard', {}, 'quality=standard'], ['reduced motion on High', { reduced: true }, 'quality=high']]) {
  test(`${label}: layers, the Hot Map and the background change at once, with no copy over the map`, async () => {
    const ctx = await context({ store: at(BRIDGE), ...opts });
    try {
      const page = await open(ctx, query);
      await ready(page);
      await tick(page, '#layer-list input[data-layer="fc-wind"]'); await page.waitForTimeout(400);
      await tick(page, '#heat-btn');
      assert.equal(await page.evaluate(() => window.__nvrMap().getLayoutProperty('heat', 'visibility')), 'none', 'the Hot Map is off at once');
      await tick(page, '#layer-list input[data-base][value="chart"]');
      assert.equal(await page.evaluate(() => window.__nvrMap().getLayoutProperty('land4', 'visibility')), 'visible', 'Dark at once');
      await page.waitForTimeout(600);
      assert.equal(await page.evaluate(() => window.__copies), 0, 'no copy was put over the map');
      assert.equal((await xstate(page)).done, 0);
      assert.deepEqual(page.errors, []);
    } finally { await ctx.close(); }
  });
}

test('a step down to Standard during a crossfade ends it at once', async () => {
  // Slow tiles: the copy waits up to 0.8 s for Dark's tiles, time to step down.
  const ctx = await context({ store: at(BRIDGE), latency: 1500 });
  try {
    const page = await open(ctx, 'quality=high');   // pinned, but a step down still goes through (quality.js)
    await ready(page);
    await tick(page, '#layer-list input[data-base][value="topo"]');
    await page.waitForFunction(() => window.nvrXfade.state().running, null, { timeout: 5000 });
    await page.evaluate(() => window.nvrQuality.stepDown('test'));
    assert.equal(await page.$$eval('.nvr-xfade', e => e.length), 0, 'the copy is gone');
    assert.equal((await xstate(page)).running, false);
    assert.equal(await page.evaluate(() => window.nvrQuality.info().tier), 'standard');
    // The background still changed.
    await page.waitForFunction(() => window.__nvrMap().getLayoutProperty('base-topo', 'visibility') === 'visible', null, { timeout: 5000 });
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('first load on High: the outline where the map draws the water, then the picture, then the layers', async () => {
  const ctx = await context({ latency: 400 });
  // The map library held back 3 s, so the outline is placed by the page's
  // own sums before the map exists, as on a slow connection.
  await ctx.route('**/vendor/maplibre-gl.js', async r => { await new Promise(t => setTimeout(t, 3000)); await r.continue(); });
  try {
    const page = await ctx.newPage();
    page.errors = []; page.on('pageerror', e => page.errors.push(e.message));
    // Not waiting for the load event: it waits for the held-back library.
    await page.goto(`${server.url}/map/?quality=high&tour=0`, { waitUntil: 'domcontentloaded' });
    // The page is black from the start (no white flash), before the stylesheets.
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor), 'rgb(0, 0, 0)');
    await page.waitForFunction(() => document.querySelector('#map-intro img')?.isConnected && +getComputedStyle(document.querySelector('#map-intro img')).opacity > 0, null, { timeout: 30000 });
    const before = await page.evaluate(() => {
      const r = document.querySelector('#map-intro img').getBoundingClientRect(), w = document.querySelector('#map').getBoundingClientRect();
      return { map: !!document.querySelector('#map .maplibregl-canvas'), left: r.left - w.left, top: r.top - w.top, width: r.width, height: r.height };
    });
    assert.equal(before.map, false, 'the outline shows before the map exists');
    await page.waitForFunction(() => !!window.__nvrMap?.(), null, { timeout: 60000 });
    const fit = await page.evaluate(async b => {
      const { WATER_FILL } = await import('/map/water.js'), m = window.__nvrMap(), c = WATER_FILL.coordinates;   // Maryland's, the group this page opens
      const a = m.project(c[0]), d = m.project(c[2]);
      return { left: b.left - a.x, top: b.top - a.y, width: b.width - (d.x - a.x), height: b.height - (d.y - a.y) };
    }, before);
    for (const [k, v] of Object.entries(fit)) assert.ok(Math.abs(v) <= 2, `the outline sat on the map's water before the map existed (${k} off by ${v.toFixed(2)} px)`);
    await page.waitForFunction(() => document.body.dataset.intro === 'done', null, { timeout: 60000 });
    assert.deepEqual(await page.evaluate(() => window.__phases), ['wait', 'reveal', 'done']);
    assert.equal(await page.$('#map-intro'), null, 'the veil is gone');
    // The heat and spots came in after the picture, faded.
    await page.waitForFunction(() => window.__nvrMap().getLayoutProperty('heat', 'visibility') === 'visible' && !window.nvrXfade.state().running, null, { timeout: 20000 });
    assert.ok((await xstate(page)).done >= 1, 'the layers faded in');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('first load: a spot link opens on plain black, and Standard has no intro at all', async () => {
  for (const [query, hash, want] of [['quality=high', '#spot=cedar-point-artificial-reef-reef', 'black'], ['quality=standard', '', null]]) {
    const ctx = await context();
    try {
      const page = await open(ctx, query, hash);
      await ready(page);
      const st = await page.evaluate(() => window.nvrIntro.state());
      if (want) {
        assert.equal(st.mode, want);
        assert.deepEqual(await page.evaluate(() => window.__phases), ['wait', 'reveal', 'done']);
      } else {
        assert.equal(st.mode, 'off');
        assert.deepEqual(await page.evaluate(() => window.__phases), [], 'no intro on Standard');
      }
      assert.deepEqual(page.errors, []);
    } finally { await ctx.close(); }
  }
});

test('camera on High: a spot chosen from the open list waits for the sheet to close and lands in the middle of the map', async () => {
  const SPOT = { id: 'cedar-point-artificial-reef-reef', lon: -76.37878, lat: 38.31224 };
  const ctx = await context();
  try {
    const page = await open(ctx, 'quality=high');
    await ready(page);
    await tick(page, 'a.skip');                       // the list, full height
    await page.waitForTimeout(500);
    const z0 = await page.evaluate(() => window.__nvrMap().getZoom());
    // The list's own way to a spot: select it and close the sheet.
    await page.evaluate(id => { const b = document.createElement('button'); b.dataset.spot = id; document.querySelector('#sheet-body').append(b); b.click(); b.remove(); }, SPOT.id);
    // The map is resized once the sheet is down (280 ms), and only then does the camera move.
    const early = await page.evaluate(() => new Promise(r => setTimeout(() => r(window.__nvrMap().isMoving()), 150)));
    assert.equal(early, false, 'the camera waits for the sheet');
    await page.waitForFunction(() => window.__nvrMap().isMoving(), null, { timeout: 3000 });
    const t0 = Date.now();
    await page.waitForFunction(() => !window.__nvrMap().isMoving(), null, { timeout: 10000 });
    const took = Date.now() - t0;
    await page.waitForTimeout(150);
    const r = await page.evaluate(p => {
      const m = window.__nvrMap(), c = m.getContainer(), q = m.project([p.lon, p.lat]);
      return { dx: q.x - c.clientWidth / 2, dy: q.y - c.clientHeight / 2, z: m.getZoom() };
    }, SPOT);
    assert.ok(Math.hypot(r.dx, r.dy) <= 2, `the spot is in the middle of the map (${r.dx.toFixed(1)}, ${r.dy.toFixed(1)} px off)`);
    assert.ok(r.z > z0 && Math.abs(r.z - 12.5) < 0.01, `zoomed to the reef's zoom (${r.z})`);
    assert.ok(took >= 300 && took <= 2500, `the move took ${took} ms (software graphics, so loose bounds)`);
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('camera under reduced motion: the same spot is reached at once', async () => {
  const SPOT = { id: 'cedar-point-artificial-reef-reef', lon: -76.37878, lat: 38.31224 };
  const ctx = await context({ reduced: true });
  try {
    const page = await open(ctx, 'quality=high');
    await ready(page);
    // Chosen, then looked at 0.1 s later: a move of any length would still be under way.
    const r = await page.evaluate(async p => {
      const b = document.createElement('button'); b.dataset.spot = p.id; document.body.append(b); b.click(); b.remove();
      await new Promise(t => setTimeout(t, 100));
      const m = window.__nvrMap(), c = m.getContainer(), q = m.project([p.lon, p.lat]);
      return { dx: q.x - c.clientWidth / 2, dy: q.y - c.clientHeight / 2, z: m.getZoom(), moving: m.isMoving() };
    }, SPOT);
    assert.ok(Math.hypot(r.dx, r.dy) <= 2, `the spot is in the middle at once (${r.dx.toFixed(1)}, ${r.dy.toFixed(1)} px off)`);
    assert.ok(Math.abs(r.z - 12.5) < 0.01, `at the reef's zoom at once (${r.z})`);
    assert.equal(r.moving, false);
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});
