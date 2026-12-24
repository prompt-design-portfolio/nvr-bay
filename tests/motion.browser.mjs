// Stage 3 of the visual upgrade in a real browser (Chromium through
// Playwright, software graphics): the crossfades (site/map/xfade.js), the
// first load (site/map/intro.js), the camera (site/map/camera.js) and how
// each one stands down on Standard, under reduced motion and on a step down.
// Run: npm run test:motion (not part of `npm test`, which has no browser).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serveFixtures, phoneContext, openMap, settle, tick, fxOff, REPO, launchChromium } from '../tools/visual/page.mjs';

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
// Without the seafloor (?fx=-seafloor): it fades in over the water after the
// first view, and has its own suite (tests/seafloor.browser.mjs).
const open = (ctx, query, hash = '') => openMap(ctx, `${server.url}/map/?${fxOff(query, 'seafloor')}&tour=0${hash}`);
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

// What a tick shows and saves straight after the click, in the same task.
const tickNow = (page, id) => page.evaluate(i => {
  document.querySelector(`#layer-list input[data-layer="${i}"]`).click();
  const on = [...document.querySelectorAll('#layer-list input[data-layer]')].filter(b => b.checked).map(b => b.dataset.layer);
  return { on, saved: JSON.parse(localStorage.getItem('nvr-hot-view') || '{}').layers || [] };
}, id);

test('High: a forecast layer chosen in Layers is ticked and saved at once, though the map changes after its fade', async () => {
  const ctx = await context({ store: at(BRIDGE) });
  // The wind's pictures held back, so the switch waits for them.
  await ctx.route('**/map/fc/wind/*.png', async r => { await new Promise(t => setTimeout(t, 700)); await r.continue(); });
  try {
    const page = await open(ctx, 'quality=high');
    await ready(page);
    const n = (await xstate(page)).done;
    const now = await tickNow(page, 'fc-wind');
    assert.ok(now.on.includes('fc-wind') && !now.on.includes('fc-waves'), `ticked at once: ${now.on}`);
    assert.ok(now.saved.includes('fc-wind') && !now.saved.includes('fc-waves'), `saved at once: ${now.saved}`);
    await ended(page, n + 1);
    const after = await page.evaluate(() => [...document.querySelectorAll('#layer-list input[data-layer]')].filter(b => b.checked).map(b => b.dataset.layer));
    assert.ok(after.includes('fc-wind') && !after.includes('fc-waves'), `still ticked after the fade: ${after}`);
    assert.ok(await page.evaluate(() => document.body.classList.contains('fc-on')), 'the forecast is drawn');
    // Off again: unticked at once too.
    const off = await tickNow(page, 'fc-wind');
    assert.ok(!off.on.includes('fc-wind') && !off.saved.includes('fc-wind'), `unticked and saved at once: ${off.on} / ${off.saved}`);
    await ended(page, n + 2);
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('High: unticking a forecast still on its way leaves no forecast on, as on Standard', async () => {
  for (const q of ['quality=standard', 'quality=high']) {
    const ctx = await context({ store: at(BRIDGE) });
    // The wind's pictures held back, so the second click comes while the
    // first waits for them; refused during the first load, so none is kept.
    let slowOn = false;
    await ctx.route('**/map/fc/wind/*.png', async r => { if (!slowOn) return r.abort(); await new Promise(t => setTimeout(t, 3000)); await r.continue().catch(() => {}); });
    try {
      const page = await open(ctx, q);
      await ready(page);
      slowOn = true;
      const fcOn = () => page.evaluate(() => ({
        on: [...document.querySelectorAll('#layer-list input[data-layer]')].filter(b => b.checked).map(b => b.dataset.layer).filter(x => x.startsWith('fc-')),
        drawn: document.body.classList.contains('fc-on'),
        saved: (JSON.parse(localStorage.getItem('nvr-hot-view') || '{}').layers || []).filter(x => x.startsWith('fc-')),
      }));
      assert.deepEqual((await fcOn()).on, ['fc-waves'], `${q}: the waves forecast is on to start`);
      await tickNow(page, 'fc-wind');
      await page.waitForTimeout(100);
      await tickNow(page, 'fc-wind');
      await page.waitForTimeout(4500);
      assert.deepEqual(await fcOn(), { on: [], drawn: false, saved: [] }, `${q}: wind on, then off within 0.1 s`);
      assert.deepEqual(page.errors, []);
    } finally { await ctx.close(); }
  }
});

test('reduced motion on High: a forecast layer switches at once, with no wait for its picture', async () => {
  const ctx = await context({ store: at(BRIDGE), reduced: true });
  await ctx.route('**/map/fc/wind/*.png', async r => { await new Promise(t => setTimeout(t, 700)); await r.continue(); });
  try {
    const page = await open(ctx, 'quality=high');
    await ready(page);
    const now = await tickNow(page, 'fc-wind');
    assert.ok(now.on.includes('fc-wind') && !now.on.includes('fc-waves'), `ticked at once: ${now.on}`);
    // The switch itself happened in the click (setLayer marks the page at once).
    assert.ok(await page.evaluate(() => document.body.classList.contains('fc-on')));
    assert.equal(await page.evaluate(() => window.__copies), 0, 'no copy');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('High: the copy never stays more than its hold after the change, even while the change waits on the network', async () => {
  const ctx = await context({ store: at(BRIDGE) });
  // The wind's picture takes 6 s once the map is ready: the 1 s wait for it
  // runs out, and the change itself then waits for the download. Before
  // then it is refused, so the first load (which asks for every layer's
  // picture for the hour) does not leave it in memory.
  let slow = 0, slowOn = false;
  await ctx.route('**/map/fc/wind/*.png', async r => { if (!slowOn) return r.abort(); slow++; await new Promise(t => setTimeout(t, 6000)); await r.continue().catch(() => {}); });
  try {
    const page = await open(ctx, 'quality=high');
    await ready(page);
    slowOn = true;
    const n = (await xstate(page)).done;
    const t0 = Date.now();
    await tick(page, '#layer-list input[data-layer="fc-wind"]');
    await page.waitForFunction(k => window.nvrXfade.state().done >= k && !document.querySelector('.nvr-xfade'), n + 1, { timeout: 15000 });
    const took = Date.now() - t0;
    assert.ok(slow >= 1, 'the picture was asked for');
    // 1 s wait for the picture, one frame for the copy, 1 s hold, 0.4 s fade:
    // under 3.5 s with room for software graphics, against 6 s or more before.
    assert.ok(took < 3500, `the copy was gone ${took} ms after the tick`);
    assert.ok(took < 5500, 'before the picture arrived');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('first load on High: a map that never finishes loading is shown after 6 s anyway, with its buttons', async () => {
  // Every tile takes 30 s: MapLibre's load event does not come for that long.
  const ctx = await context({ latency: 30000 });
  try {
    const page = await ctx.newPage();
    page.errors = []; page.on('pageerror', e => page.errors.push(e.message));
    const t0 = Date.now();
    await page.goto(`${server.url}/map/?quality=high&fx=-seafloor&tour=0`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.body.dataset.intro === 'done', null, { timeout: 15000 });
    const took = Date.now() - t0;
    assert.ok(took < 8000, `the black lifted ${took} ms after the page started (cap 6 s, 0.4 s fade)`);
    assert.equal(await page.$('#map-intro'), null, 'the veil is gone');
    assert.deepEqual(await page.evaluate(() => window.__phases), ['wait', 'reveal', 'done']);
    assert.ok(await page.evaluate(() => { const b = document.querySelector('.maplibregl-ctrl-zoom-in'); return !!b && b.getClientRects().length > 0; }), 'the zoom buttons show');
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
    await page.goto(`${server.url}/map/?quality=high&fx=-seafloor&tour=0`, { waitUntil: 'domcontentloaded' });
    // The page's own background is black before the stylesheets (its first paint is black).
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
    // The heat and spots came in after the picture, faded; or, if the map
    // drew no frame within 150 ms to copy (this software renderer, busy
    // loading, now and then), at once, as designed. Either way through the
    // crossfade, not around it.
    // A copy fading out is no longer `running` but counts as done only when
    // it has gone (drop in xfade.js): wait for the count.
    await page.waitForFunction(() => { const x = window.nvrXfade.state(); return window.__nvrMap().getLayoutProperty('heat', 'visibility') === 'visible' && !x.running && x.done + x.missed >= 1; }, null, { timeout: 20000 }).catch(() => {});
    const st = await xstate(page);
    assert.ok(st.done >= 1 || st.missed >= 1, `the layers faded in: ${JSON.stringify(st)}`);
    if (!st.done) console.log(`# first load: no frame to copy in time, the layers came in at once (${JSON.stringify(st.last)})`);
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('first load on High: the picture comes in once its own tiles are in, not when the whole map has loaded (the outline, and a saved close view)', async () => {
  // A first visit opens on the outline; a visitor who left the map zoomed in
  // close opens on plain black, at that view, which the map keeps at load.
  for (const [name, store, mode] of [['first visit', {}, 'outline'], ['saved close view', at(BRIDGE), 'black']]) {
    // The place names and the charts held back 7 s: MapLibre's load event
    // waits for every source, theirs too; over the satellite, the picture
    // waits only for its own tiles and the water fill (the charts' tiles are
    // the largest on the page, the last in on a slow connection).
    const ctx = await context({ latency: 200, store });
    for (const f of ['labels.json', 'bay.pmtiles']) await ctx.route(`**/map/${f}`, async r => { await new Promise(t => setTimeout(t, 7000)); await r.continue(); });
    await ctx.addInitScript(() => {
      // When each phase of the first load began, and when the map fired load.
      window.__t = {};
      let ml;
      Object.defineProperty(window, 'maplibregl', { configurable: true, get: () => ml, set(v) {
        ml = v; const fire = v.Map.prototype.fire;
        v.Map.prototype.fire = function (e, ...a) {
          const t = typeof e === 'string' ? e : e?.type;
          if (t === 'load' && !window.__t.load) window.__t.load = performance.now();
          if (t === 'sourcedata' && e.tile && e.sourceId === 'usgsImg') window.__t.imgTiles = (window.__t.imgTiles || 0) + 1;
          return fire.call(this, e, ...a);
        };
      } });

      const ph = () => {
        const p = document.body?.dataset.intro; if (p && !window.__t[p]) window.__t[p] = performance.now();
        // The satellite's state in the first frame of the black lifting.
        if (p === 'reveal' && !window.__t.atReveal) { const m = window.__nvrMap?.(); window.__t.atReveal = { tiles: window.__t.imgTiles || 0, loaded: !!m?.isSourceLoaded('usgsImg') }; }
        // The first frame the buoys (always on) are drawn: under the black or a fading copy, or neither.
        const m = !window.__t.buoy && window.__t.load ? window.__nvrMap?.() : null;
        if (m?.getLayer('buoy') && m.getLayoutProperty('buoy', 'visibility') !== 'none') window.__t.buoy = { t: performance.now(), copy: !!document.querySelector('.nvr-xfade'), veil: !!document.querySelector('#map-intro') };
        requestAnimationFrame(ph);
      }; requestAnimationFrame(ph);
    });
    try {
      const page = await ctx.newPage();
      page.errors = []; page.on('pageerror', e => page.errors.push(e.message));
      await page.goto(`${server.url}/map/?quality=high&fx=-seafloor&tour=0`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.__t.load && document.body.dataset.intro === 'done', null, { timeout: 60000 });
      const t = await page.evaluate(() => window.__t);
      assert.equal(await page.evaluate(() => window.nvrIntro.state().mode), mode, name);
      assert.ok(t.reveal && t.reveal < t.load - 2000, `${name}: the picture came in ${Math.round(t.load - t.reveal)} ms before the map loaded (want 2 s or more): ${JSON.stringify(t)}`);
      // And not by the 6 s limit on the black (intro.js INTRO.cap), which also
      // comes before this map loads: by its own tiles.
      assert.ok(t.reveal - t.wait < 5500, `${name}: the picture came in ${Math.round(t.reveal - t.wait)} ms after the black began (the limit is 6 s): ${JSON.stringify(t)}`);
      // And once the satellite's tiles for the view were in, not before.
      assert.ok(t.atReveal && t.atReveal.tiles > 0 && t.atReveal.loaded, `${name}: the satellite's tiles were in when the black lifted: ${JSON.stringify(t.atReveal)}`);
      // The heat and spots still waited for the map, and came in through the
      // crossfade (or at once if no frame was drawn in time to copy).
      // A copy fading out is no longer `running` but counts as done only when
      // it has gone (drop in xfade.js): wait for the count.
      await page.waitForFunction(() => { const x = window.nvrXfade.state(); return window.__nvrMap().getLayoutProperty('heat', 'visibility') === 'visible' && !x.running && x.done + x.missed >= 1; }, null, { timeout: 20000 }).catch(() => {});
      const st = await xstate(page);
      assert.ok(st.done >= 1 || st.missed >= 1, `${name}: the layers faded in: ${JSON.stringify(st)}`);
      // The buoys came in with them, under the fading copy (or at once with
      // them if no frame was drawn in time to copy), never on their own.
      const b = await page.evaluate(() => window.__t.buoy);
      assert.ok(b, 'the buoys are drawn');
      if (st.done >= 1 && !st.missed) assert.ok(b.copy || b.veil, `${name}: the buoys came in under the fade: ${JSON.stringify(b)}`);
      assert.deepEqual(await page.evaluate(() => window.__phases), ['wait', 'reveal', 'done']);
      assert.deepEqual(page.errors, []);
    } finally { await ctx.close(); }
  }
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
    // The list's own way to a spot: select it and close the sheet. Watched
    // by the map's own events, not the clock (a timer here can fire late,
    // after the move has rightly begun): until the fly starts the zoom does
    // not change, and when it starts the map already has its final height.
    await page.evaluate(id => {
      const m = window.__nvrMap(), z = m.getZoom(), w = window.__cam = { start: null, zoomedEarly: false };
      const onMove = () => { if (!w.start && Math.abs(m.getZoom() - z) > 1e-6) w.zoomedEarly = true; };
      m.on('move', onMove);
      m.once('zoomstart', () => { w.start = { h: m.getContainer().clientHeight, z: m.getZoom(), after: performance.now() - w.t0, sliding: window.nvrSheetFx.state().running }; m.off('move', onMove); });
      w.t0 = performance.now();
      const b = document.createElement('button'); b.dataset.spot = id; document.querySelector('#sheet-body').append(b); b.click(); b.remove();
    }, SPOT.id);
    await page.waitForFunction(z => Math.abs(window.__nvrMap().getZoom() - z) > 0.01, z0, { timeout: 5000 });
    const cam = await page.evaluate(() => window.__cam);
    assert.ok(cam.start, 'the fly started');
    assert.equal(cam.zoomedEarly, false, 'the zoom did not change before the fly started');
    assert.ok(Math.abs(cam.start.z - z0) < 1e-6, `the fly started from the zoom before the tap (${cam.start.z} against ${z0})`);
    // It waited for the sheet: 280 ms at least (a late timer only adds to
    // this), and the sheet's slide had ended.
    assert.ok(cam.start.after >= 270, `the fly started ${Math.round(cam.start.after)} ms after the tap`);
    assert.equal(cam.start.sliding, false, 'the sheet had stopped sliding');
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
    // The sheet was down when the fly began: the map's height then is its height now.
    assert.equal(cam.start.h, await page.evaluate(() => window.__nvrMap().getContainer().clientHeight), 'the fly began once the map had its new size');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

// Each new visual can be switched off alone (?fx=-flag) and the map still
// works: the camera and the sheet's slide never undo each other. With the
// camera off the move is today's (Standard's): it starts at once, while the
// sheet closes, so it lands where Standard lands, half the map's growth above
// the middle; the camera flag is what brings it to the middle.
async function landing(query) {
  const SPOT = { id: 'cedar-point-artificial-reef-reef', lon: -76.37878, lat: 38.31224 };
  const ctx = await context();
  try {
    const page = await open(ctx, query);
    await ready(page);
    await tick(page, 'a.skip');
    await page.waitForTimeout(500);
    const z0 = await page.evaluate(() => window.__nvrMap().getZoom());
    await page.evaluate(id => { const b = document.createElement('button'); b.dataset.spot = id; document.querySelector('#sheet-body').append(b); b.click(); b.remove(); }, SPOT.id);
    await page.waitForFunction(z => Math.abs(window.__nvrMap().getZoom() - z) > 0.01, z0, { timeout: 5000 });
    await page.waitForFunction(() => !window.__nvrMap().isMoving() && !window.nvrSheetFx.state().running, null, { timeout: 15000 });
    await page.waitForTimeout(400);
    const r = await page.evaluate(p => {
      const m = window.__nvrMap(), c = m.getContainer(), q = m.project([p.lon, p.lat]);
      return { dx: q.x - c.clientWidth / 2, dy: q.y - c.clientHeight / 2, z: m.getZoom(), h: c.clientHeight, off: window.nvrQuality.info().off };
    }, SPOT);
    assert.deepEqual(page.errors, [], query);
    return r;
  } finally { await ctx.close(); }
}
test('any one of camera and sheet off alone: a spot chosen from the open list is still flown to, as on Standard or better', async () => {
  const std = await landing('quality=standard'), noCam = await landing('quality=high&fx=-camera'), noSheet = await landing('quality=high&fx=-sheet');
  assert.ok(noCam.off.includes('camera') && noSheet.off.includes('sheet'), 'the flags are off');
  for (const [k, r] of [['Standard', std], ['camera off', noCam], ['sheet off', noSheet]]) {
    assert.ok(Math.abs(r.z - 12.5) < 0.01, `${k}: at the reef's zoom (${r.z})`);
    assert.ok(Math.abs(r.dx) < r.h && r.dy > -r.h / 2 && r.dy < r.h / 2, `${k}: the spot is on the map (${r.dx.toFixed(1)}, ${r.dy.toFixed(1)})`);
  }
  assert.ok(Math.hypot(noSheet.dx, noSheet.dy) <= 2, `sheet off: in the middle (${noSheet.dx.toFixed(1)}, ${noSheet.dy.toFixed(1)} px off)`);
  assert.ok(Math.hypot(noCam.dx - std.dx, noCam.dy - std.dy) <= 2, `camera off: where Standard puts it (${noCam.dx.toFixed(1)}, ${noCam.dy.toFixed(1)} against ${std.dx.toFixed(1)}, ${std.dy.toFixed(1)})`);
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

test('camera under reduced motion: from the open list, the spot is reached at once, with no wait for the sheet', async () => {
  const SPOT = { id: 'cedar-point-artificial-reef-reef', lon: -76.37878, lat: 38.31224 };
  const ctx = await context({ reduced: true });
  try {
    const page = await open(ctx, 'quality=high');
    await page.emulateMedia({ reducedMotion: 'reduce' });   // the stylesheet's own rule as well
    await ready(page);
    await tick(page, 'a.skip');                       // the list, full height
    await page.waitForTimeout(500);
    const r = await page.evaluate(async p => {
      const b = document.createElement('button'); b.dataset.spot = p.id; document.querySelector('#sheet-body').append(b); b.click(); b.remove();
      await new Promise(t => setTimeout(t, 100));
      const m = window.__nvrMap(), c = m.getContainer(), q = m.project([p.lon, p.lat]);
      return { dx: q.x - c.clientWidth / 2, dy: q.y - c.clientHeight / 2, z: m.getZoom(), moving: m.isMoving() };
    }, SPOT);
    assert.ok(Math.abs(r.z - 12.5) < 0.01, `at the reef's zoom within 0.1 s (${r.z})`);
    assert.ok(Math.hypot(r.dx, r.dy) <= 2, `the spot is in the middle of the map (${r.dx.toFixed(1)}, ${r.dy.toFixed(1)} px off)`);
    assert.equal(r.moving, false);
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

// The bottom sheet (sheetfx.js): on High it slides with transforms, the map
// changes size once per move, and every place at the end is Standard's.
const sheetKey = async (page, k) => { await page.focus('#sheet-head'); await page.keyboard.press(k); };
const sheetLook = page => page.evaluate(() => {
  const r = s => { const e = document.querySelector(s); if (!e || !e.getClientRects().length) return null; const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)]; };
  const m = window.__nvrMap(), c = m.getCenter();
  return { state: document.querySelector('#panel').dataset.state, panel: r('#panel'), wrap: r('#mapwrap'), timebar: r('#timebar'), joinbar: r('#joinbar'), zoom: r('.maplibregl-ctrl-bottom-right'), canvas: r('.maplibregl-canvas'), center: [+c.lng.toFixed(6), +c.lat.toFixed(6)] };
});

test('the bottom sheet: on High every place at the end of each move is Standard\'s, and the map changes size once a move', async () => {
  const keys = ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown'];
  const ends = {};
  for (const q of ['quality=standard', 'quality=high']) {
    const ctx = await context({ store: at(BRIDGE) });
    try {
      const page = await open(ctx, q);
      await ready(page);
      // Real changes of the canvas's size (a new drawing buffer each).
      await page.evaluate(() => { window.__sizes = 0; const c = document.querySelector('.maplibregl-canvas'); new MutationObserver(rs => { for (const r of rs) if (r.oldValue !== c.getAttribute(r.attributeName)) window.__sizes++; }).observe(c, { attributes: true, attributeFilter: ['width', 'height'], attributeOldValue: true }); });
      ends[q] = [await sheetLook(page)];
      const sizes = [];
      for (const k of keys) {
        const n0 = await page.evaluate(() => window.__sizes);
        await sheetKey(page, k); await page.waitForTimeout(900);
        sizes.push(await page.evaluate(() => window.__sizes) - n0);
        ends[q].push(await sheetLook(page));
      }
      if (q === 'quality=high') {
        assert.equal(await page.evaluate(() => window.nvrSheetFx.state().on), true);
        // Half and back: the map changes size; full over half: it does not.
        // Half and back: the map's height changes once; full over half: not at all.
        assert.deepEqual(sizes, [1, 0, 0, 1], `real changes of the canvas's size per move: ${sizes}`);
        assert.equal(await page.$$eval('.mapwrap.sheet-glide, .panel[style*="translate"]', e => e.length), 0, 'nothing left part way');
      } else {
        assert.equal(await page.evaluate(() => document.querySelector('#stage').classList.contains('sheetfx')), false, 'Standard keeps the old transitions');
        assert.ok(sizes[0] > 2, `Standard resizes the map on every frame of a move, as before (${sizes[0]} changes)`);
      }
      assert.deepEqual(page.errors, []);
    } finally { await ctx.close(); }
  }
  assert.deepEqual(ends['quality=high'].map(e => e.state), ['closed', 'half', 'full', 'half', 'closed']);
  assert.deepEqual(ends['quality=high'], ends['quality=standard'], 'every place and the map\'s centre at the end of each move');
});

test('the bottom sheet, both tiers: the page never resizes the map at the size it has already (each resize makes its canvas anew)', async () => {
  for (const q of ['quality=standard', 'quality=high']) {
    const ctx = await context({ store: at(BRIDGE) });
    try {
      const page = await open(ctx, q);
      await ready(page);
      // Every map.resize() call: whether the map already had the container's
      // size, and whether MapLibre's own size watcher made it (the page
      // cannot reach that one).
      await page.evaluate(() => {
        const m = window.__nvrMap(), orig = m.resize.bind(m); window.__rz = [];
        m.resize = function (...a) {
          const c = m.getContainer(), v = m.getCanvas(), r = m.getPixelRatio();
          const same = v.style.width === `${c.clientWidth}px` && v.style.height === `${c.clientHeight}px` && v.width === Math.floor(c.clientWidth * r) && v.height === Math.floor(c.clientHeight * r);
          const by = (new Error().stack || '').split('\n')[2] || '';
          window.__rz.push({ same, h: c.clientHeight, ml: /maplibre-gl\.js/.test(by), by: by.trim() });
          return orig(...a);
        };
      });
      for (const k of ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown']) { await sheetKey(page, k); await page.waitForTimeout(900); }
      const rz = await page.evaluate(() => window.__rz);
      const again = rz.filter(r => r.same && !r.ml);
      assert.deepEqual(again, [], `${q}: the page's resizes at an unchanged size: ${JSON.stringify(again)}`);
      assert.ok(rz.some(r => !r.same && !r.ml), `${q}: the page still resizes the map to its new size`);
      assert.deepEqual(page.errors, []);
    } finally { await ctx.close(); }
  }
});

test('a window moved to a sharper screen, same size: the map is drawn again at the new density', async () => {
  const ctx = await context({ store: at(BRIDGE) });
  try {
    const page = await open(ctx, 'quality=standard');
    await ready(page);
    // The browser reports twice the density and a resize, as when a window is
    // dragged from a 1x monitor to a 2x laptop screen: its size is the same.
    const got = await page.evaluate(async () => {
      const m = window.__nvrMap(), c = m.getContainer(), v = m.getCanvas(), before = v.width;
      Object.defineProperty(window, 'devicePixelRatio', { configurable: true, get: () => 2 });
      dispatchEvent(new Event('resize'));
      await new Promise(r => setTimeout(r, 400));
      return { before, after: v.width, want: Math.floor(c.clientWidth * 2) };
    });
    assert.notEqual(got.before, got.want, 'the test starts at another density');
    assert.equal(got.after, got.want, `the map's canvas at twice the density: ${JSON.stringify(got)}`);
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('the bottom sheet part way: the map\'s picture always reaches the sheet, and what sits on its edge moves with the sheet', async () => {
  const ctx = await context({ store: at(BRIDGE) });
  try {
    const page = await open(ctx, 'quality=high');
    await ready(page);
    await page.addStyleTag({ content: ':root { --dur-2: 3000ms; }' });   // slowed, to look part way
    for (const k of ['ArrowUp', 'ArrowDown']) {
      await sheetKey(page, k);
      for (const t of [500, 1400]) {
        await page.waitForTimeout(t === 500 ? 500 : 900);
        const g = await page.evaluate(() => {
          const top = e => document.querySelector(e).getBoundingClientRect().top, bottom = e => document.querySelector(e).getBoundingClientRect().bottom;
          return { sheet: top('#panel'), canvas: bottom('.maplibregl-canvas'), timebar: bottom('#timebar') };
        });
        assert.ok(g.canvas >= g.sheet - 1, `${k} at ${t} ms: the map's picture reaches the sheet (${g.canvas} against ${g.sheet})`);
        assert.ok(Math.abs(g.sheet - g.timebar - 8) <= 2, `${k} at ${t} ms: the time bar rides 8 px above the sheet (${g.timebar} against ${g.sheet})`);
      }
      await page.waitForTimeout(2200);
    }
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('the bottom sheet on a small phone: quick moves end where Standard\'s do, the centre and the room for the buttons included', async () => {
  // Half and back on a 664 px phone, where the zoom buttons are smaller with
  // the sheet half open and full size again once it closes. Two moves come
  // 80 ms apart (a double tap): the sheet closing, then opening again.
  const steps = [['ArrowUp', 900], ['ArrowDown', 900], ['ArrowUp', 900], ['ArrowDown', 80], ['ArrowUp', 900], ['ArrowDown', 900]];
  const ends = {};
  for (const q of ['quality=standard', 'quality=high']) {
    const ctx = await context({ store: at(BRIDGE) });
    try {
      const page = await open(ctx, q);
      await page.setViewportSize({ width: 390, height: 664 });
      await ready(page); await page.waitForTimeout(400);
      ends[q] = [];
      for (const [k, w] of steps) {
        await sheetKey(page, k); await page.waitForTimeout(w);
        if (w < 500) continue;
        const room = await page.evaluate(() => ({ tight: document.querySelector('#mapwrap').classList.contains('ctl-tight'), noRoom: document.querySelector('#joinbar').classList.contains('no-room') }));
        ends[q].push({ ...(await sheetLook(page)), ...room });
      }
      assert.deepEqual(page.errors, []);
    } finally { await ctx.close(); }
  }
  const tight = ends['quality=standard'].map(e => e.tight);
  assert.ok(tight.includes(true) && tight.includes(false), `both sizes of the buttons are reached: ${tight}`);
  assert.deepEqual(ends['quality=high'].map(e => e.state), ['half', 'closed', 'half', 'half', 'closed']);
  assert.deepEqual(ends['quality=high'], ends['quality=standard'], 'every place, the centre and the room classes at the end of each move');
});

test('the bottom sheet: a drag caught mid-slide starts from the height on screen, with no jump', async () => {
  const ctx = await context({ store: at(BRIDGE) });
  try {
    const page = await open(ctx, 'quality=high');
    await ready(page);
    await page.addStyleTag({ content: ':root { --dur-2: 3000ms; }' });   // slowed, to catch it part way
    // Where the sheet is on screen at the moment the finger comes down.
    await page.evaluate(() => document.addEventListener('pointerdown', e => { window.__top = document.querySelector('#panel').getBoundingClientRect().top; window.__on = e.target.closest('#sheet-head')?.id; }, true));
    const top = () => page.evaluate(() => document.querySelector('#panel').getBoundingClientRect().top);
    await sheetKey(page, 'ArrowUp'); await page.waitForTimeout(1000);
    // Near the head's top edge: the sheet is still rising as the finger comes down.
    const h = await page.evaluate(() => { const r = document.querySelector('#sheet-head').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + 4 }; });
    await page.mouse.move(h.x, h.y); await page.mouse.down();
    await page.waitForTimeout(600);
    const t0 = await page.evaluate(() => window.__top), t1 = await top();
    assert.equal(await page.evaluate(() => window.__on), 'sheet-head', 'the finger came down on the sheet\'s head');
    assert.equal(await page.evaluate(() => window.nvrSheetFx.state().running), false, 'the slide has stopped');
    assert.ok(Math.abs(t1 - t0) <= 3, `the sheet stays under the finger (${t0} then ${t1})`);
    await page.mouse.move(h.x, h.y - 40, { steps: 4 }); await page.waitForTimeout(150);
    const t2 = await top();
    assert.ok(Math.abs(t2 - (t0 - 40)) <= 4, `40 px up, from the height on screen (${t2} against ${t0 - 40})`);
    await page.mouse.up(); await page.waitForTimeout(3600);
    assert.equal(await page.evaluate(() => window.nvrSheetFx.state().running), false);
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('entrances on High: when a banner pushes the rows down, the tap card under them is placed again once they stop', async () => {
  const ctx = await context({ store: at(BRIDGE) });
  try {
    const page = await open(ctx, 'quality=high');
    await ready(page);
    // A tap low on the free map: the card opens above the ring, just under the keys.
    const p = await page.evaluate(() => {
      const m = document.querySelector('#map').getBoundingClientRect(), jb = document.querySelector('#joinbar'), tb = document.querySelector('#timebar');
      const bot = (jb.offsetParent && !jb.hidden ? jb : tb).getBoundingClientRect().top;
      for (const dy of [50, 80, 110]) for (const dx of [0, -40, 40, -90, 90, -140, 140]) {
        const x = m.x + m.width / 2 + dx, y = bot - dy;
        if (window.nvrTapTarget(x, y) === null && document.elementFromPoint(x, y)?.classList.contains('maplibregl-canvas')) return { x, y };
      }
      return null;
    });
    assert.ok(p, 'a free point low on the map');
    await page.mouse.click(p.x, p.y); await page.waitForTimeout(1500);
    const place = () => page.evaluate(() => {
      const c = document.querySelector('#fc-tap'); if (c.hidden) return null;
      let b = document.querySelector('.top-dock .tools').getBoundingClientRect().bottom;
      for (const k of document.querySelectorAll('.keys > *')) if (!k.hidden && k.offsetParent) b = Math.max(b, k.getBoundingClientRect().bottom);
      return { card: Math.round(c.getBoundingClientRect().top), rows: Math.round(b) };
    });
    const p0 = await place();
    assert.ok(p0, 'the card is open');
    assert.ok(Math.abs(p0.card - (p0.rows + 6)) <= 1, `the card sits 6 px under the rows (${p0.card} against ${p0.rows})`);
    await page.evaluate(() => { const b = document.createElement('div'); b.className = 'pill info'; b.textContent = 'A test banner'; document.querySelector('#banners').append(b); });
    await page.waitForTimeout(900);
    const p1 = await place();
    assert.ok(p1.rows > p0.rows + 10, `the banner pushed the rows down (${p0.rows} to ${p1.rows})`);
    assert.ok(Math.abs(p1.card - (p1.rows + 6)) <= 1, `the card sits 6 px under the rows at rest (${p1.card} against ${p1.rows})`);
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('entrances: reduced motion turned on with the page open stops them and the sheet\'s slide', async () => {
  const ctx = await context({ store: at(BRIDGE) });
  try {
    const page = await open(ctx, 'quality=high');
    await ready(page);
    assert.equal(await page.evaluate(() => document.body.classList.contains('fx-motion')), true);
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => document.body.classList.contains('fx-motion')), false, 'the entrances are off');
    assert.equal(await page.evaluate(() => document.querySelector('#stage').classList.contains('sheetfx')), false, 'the sheet is back to the old way');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('reduced motion on High: the sheet and the page\'s parts change as before, with no slide and no entrance', async () => {
  const ctx = await context({ store: at(BRIDGE), reduced: true });
  try {
    const page = await open(ctx, 'quality=high');
    await ready(page);
    assert.equal(await page.evaluate(() => document.body.classList.contains('fx-motion')), false);
    assert.equal(await page.evaluate(() => window.nvrSheetFx.state().on), false);
    await page.evaluate(() => { window.__glide = 0; new MutationObserver(() => { if (document.querySelector('.mapwrap.sheet-glide')) window.__glide++; }).observe(document.querySelector('#mapwrap'), { attributes: true }); });
    await sheetKey(page, 'ArrowUp'); await page.waitForTimeout(600);
    assert.equal(await page.evaluate(() => window.__glide), 0);
    assert.equal(await page.evaluate(() => document.querySelector('#panel').dataset.state), 'half');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('entrances on High: a new banner fades in and the rows under it glide; the same banner drawn again does not', async () => {
  const ctx = await context({ store: at(BRIDGE) });
  try {
    const page = await open(ctx, 'quality=high');
    await ready(page);
    assert.equal(await page.evaluate(() => document.body.classList.contains('fx-motion')), true);
    const r = await page.evaluate(async () => {
      const b = document.querySelector('#banners'), tools = document.querySelector('.top-dock .tools');
      const p = document.createElement('div'); p.className = 'pill info'; p.textContent = 'A test banner';
      b.append(p);
      await new Promise(r => requestAnimationFrame(r));
      const fresh = p.classList.contains('nvr-new'), slid = tools.getAnimations().some(a => a.transitionProperty === 'translate');
      await new Promise(r => setTimeout(r, 700));
      // Drawn again with the same words: no entrance.
      const q = p.cloneNode(true); q.classList.remove('nvr-new'); p.replaceWith(q);
      await new Promise(r => requestAnimationFrame(r));
      const again = q.classList.contains('nvr-new');
      q.remove();
      await new Promise(r => setTimeout(r, 700));
      return { fresh, slid, again, after: tools.style.translate };
    });
    assert.equal(r.fresh, true, 'the new banner fades in');
    assert.equal(r.slid, true, 'the row under it glides');
    assert.equal(r.again, false, 'the same banner drawn again does not');
    assert.equal(r.after, '', 'nothing left on the row');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});
