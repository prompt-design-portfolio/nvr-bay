// Stage 4 of the visual upgrade in a real browser (Chromium through
// Playwright, software graphics): the gold heat and the glow on the High
// tier (site/map/hotgl.js, switches heathd and heatfade), and how each part
// stands down on Standard, under reduced motion and on a step down.
// Run: node --test tests/heat.browser.mjs (not part of `npm test`, which has
// no browser).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serveFixtures, phoneContext, openMap, settle, tick, REPO, launchChromium, VIEWS } from '../tools/visual/page.mjs';
import { WATER } from '../site/map/water.js';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = createRequire(process.cwd() + '/')('playwright')); }

const server = await serveFixtures(REPO);
const browser = await launchChromium(chromium);
after(async () => { await browser.close(); await server.close(); });

const view = id => VIEWS.find(v => v.id === id);
const at = (center, zoom) => (center ? { 'nvr-hot-view': { center, zoom } } : {});
// The middle of the Bay at a zoom where the heat and the big places' glow both show.
const MID = { center: [-76.42, 38.62], zoom: 9 };
const HEAT_LAYERS_GL = ['zone-glow', 'zone-fill', 'zone-line', 'spot', 'spot-fc', 'spot-sel'];

// A phone with the stand-in imagery and the real animation frames (clock
// 'shim': only Date is moved). `record` keeps the map's drawing buffer, so
// each animation frame's picture can be read back.
async function context({ dpr = 2, store = {}, reduced = false, record = false } = {}) {
  const ctx = await phoneContext(browser, { dpr, clock: 'shim', tiles: { mode: 'stub' }, store: { 'nvr-hot-tour': 'done', ...store } });
  if (reduced) await ctx.addInitScript(() => { const mm = window.matchMedia.bind(window); window.matchMedia = q => (/prefers-reduced-motion: *reduce/.test(q) ? { matches: true, media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : mm(q)); });
  if (record) await ctx.addInitScript(() => { const g = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (t, o) { if (/webgl/.test(t)) o = { ...(o || {}), preserveDrawingBuffer: true }; return g.call(this, t, o); }; });
  return ctx;
}
const open = (ctx, query) => openMap(ctx, `${server.url}/map/?${query}&tour=0&waves=0`);
const hot = page => page.evaluate(() => window.nvrHot());
// Ready: the first load done, the High tier's depth and sharp shoreline
// (Stage 2) faded in, the map still and the heat drawn with no fade running.
const ready = async page => {
  await page.waitForFunction(() => !document.body.dataset.intro || document.body.dataset.intro === 'done', null, { timeout: 60000 });
  await page.waitForFunction(() => {
    const i = window.nvrQuality.info(); if (i.tier !== 'high') return true;
    const d = window.nvrQuality.depth(), s = window.nvrQuality.shore(), g = Object.values(s.groups);
    return (i.off.includes('depth') || d.state === 'shown' || d.state === 'failed') && (i.off.includes('shore') || (s.settled && g.length > 0 && g.every(x => /^shown/.test(x))));
  }, null, { timeout: 90000 });
  await settle(page);
  await page.waitForFunction(() => window.nvrHot().drawn > 0 && !window.nvrHot().fade.running, null, { timeout: 30000 });
};
const jump = async (page, c, z) => { await page.evaluate(([cc, zz]) => window.nvrJump(cc, zz), [c, z]); await settle(page); };
const frames = (page, n = 2) => page.evaluate(k => new Promise(r => { const f = () => (k-- > 0 ? requestAnimationFrame(f) : r()); f(); }), n);
// The dots and zones are MapLibre's own layers, which change at once with
// the hour: hidden, so the pictures below show the heat and the glow only.
const heatOnly = page => page.evaluate(ids => { const m = window.__nvrMap(); for (const id of ids) if (m.getLayer(id)) m.setLayoutProperty(id, 'visibility', 'none'); }, HEAT_LAYERS_GL);

// The map's pixels in a box (CSS px), as RGBA at the device's pixel ratio.
async function pixels(page, box) {
  const buf = await page.screenshot({ clip: box, scale: 'device' });
  return page.evaluate(async b64 => {
    const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
    const c = new OffscreenCanvas(img.width, img.height), g = c.getContext('2d'); g.drawImage(img, 0, 0);
    return { w: img.width, h: img.height, d: [...g.getImageData(0, 0, img.width, img.height).data] };
  }, buf.toString('base64'));
}
// The map between the top controls and the sign-up bar (its gold edge
// moves) or the time bar.
const mapBox = page => page.evaluate(() => {
  const m = document.getElementById('map').getBoundingClientRect(), tb = document.getElementById('timebar').getBoundingClientRect();
  const jb = document.getElementById('joinbar'), bottom = Math.min(tb.top, jb && jb.getClientRects().length ? jb.getBoundingClientRect().top : Infinity);
  return { x: 0, y: Math.round(m.y + 130), width: Math.round(m.width), height: Math.round(bottom - m.y - 140) };
});
// The heat's own pixels: the same box with the heat on and off.
async function heatPair(page, box) {
  const on = await pixels(page, box);
  await page.evaluate(() => window.nvrHeatOnly(false)); await frames(page, 3);
  const off = await pixels(page, box);
  await page.evaluate(() => window.nvrHeatOnly(true)); await frames(page, 3);
  return { on, off };
}

// The pixels of a box (device px) under the map's own buttons and markers,
// which sit over the map: left out of the water-clip check. The zoom-in
// button's icon over Tangier changes by one level between two captures with
// nothing changed, on both tiers (found on GitHub's machines and here).
async function overMap(page, box) {
  return page.evaluate(b => {
    const dpr = devicePixelRatio, w = Math.round(b.width * dpr), h = Math.round(b.height * dpr), out = new Uint8Array(w * h);
    for (const el of document.querySelectorAll('#map .maplibregl-ctrl, #map .maplibregl-marker')) {
      const r = el.getBoundingClientRect(); if (!r.width || !r.height) continue;
      const x0 = Math.max(0, Math.floor((r.left - b.x) * dpr) - 2), x1 = Math.min(w, Math.ceil((r.right - b.x) * dpr) + 2);
      const y0 = Math.max(0, Math.floor((r.top - b.y) * dpr) - 2), y1 = Math.min(h, Math.ceil((r.bottom - b.y) * dpr) + 2);
      for (let j = y0; j < y1; j++) out.fill(1, j * w + x0, j * w + Math.max(x0, x1));
    }
    return [...out];
  }, box);
}

// The water picture at each device pixel of a box, worked out here as the
// graphics card reads it (blended between its pixels, clamped at the edges),
// 0 to 255; 0 outside the picture. The Standard edge is 0 up to 0.2 (51).
async function waterAtPixels(page, box) {
  return page.evaluate(async ([b, W]) => {
    const img = new Image(); img.src = `/map/${W.src}`; await img.decode();
    const c = new OffscreenCanvas(img.width, img.height), g = c.getContext('2d'); g.drawImage(img, 0, 0);
    const px = g.getImageData(0, 0, img.width, img.height).data, iw = img.width, ih = img.height;
    const tx = (x, y) => px[(Math.min(ih - 1, Math.max(0, y)) * iw + Math.min(iw - 1, Math.max(0, x))) * 4] / 255;
    const m = window.__nvrMap(), dpr = devicePixelRatio, w = Math.round(b.width * dpr), h = Math.round(b.height * dpr), out = new Uint8Array(w * h);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const ll = m.unproject([b.x + (i + 0.5) / dpr, b.y - m.getContainer().getBoundingClientRect().y + (j + 0.5) / dpr]);
      const qx = (ll.lng - W.lon0) / (W.lon1 - W.lon0), qy = (W.lat1 - ll.lat) / (W.lat1 - W.lat0);
      if (qx < 0 || qx > 1 || qy < 0 || qy > 1) { out[j * w + i] = 0; continue; }
      const sx = qx * iw - 0.5, sy = qy * ih - 0.5, x0 = Math.floor(sx), y0 = Math.floor(sy), fx = sx - x0, fy = sy - y0;
      const v = (tx(x0, y0) * (1 - fx) + tx(x0 + 1, y0) * fx) * (1 - fy) + (tx(x0, y0 + 1) * (1 - fx) + tx(x0 + 1, y0 + 1) * fx) * fy;
      out[j * w + i] = Math.round(v * 255);
    }
    return [...out];
  }, [box, WATER]);
}

test('High: the heat is summed at the screen\'s full size, in half floats where this machine can; Standard keeps the half-size bytes', async t => {
  for (const [q, dpr] of [['high', 2], ['high', 3], ['standard', 2]]) {
    const ctx = await context({ dpr, store: at(MID.center, MID.zoom) });
    try {
      const page = await open(ctx, `quality=${q}`);
      await ready(page);
      const s = await hot(page);
      t.diagnostic(`${q} at ${dpr}x: path ${s.path}, target ${JSON.stringify(s.target)}, drawing buffer ${s.buffer}, high precision ${s.highp}, edge ${s.edge}, dither ${s.dither}`);
      assert.ok(s.drawn > 0 && s.heat > 0, 'the heat is drawn');
      if (q === 'high') {
        assert.equal(s.path, 'high');
        assert.deepEqual([s.target.w, s.target.h, s.target.full], [s.buffer[0], s.buffer[1], true], 'full size');
        assert.ok(['r16f', 'rgba16f', 'rgba8'].includes(s.target.format));
        assert.notEqual(s.target.format, 'rgba8', 'SwiftShader can draw into half floats (WebGL 2 with EXT_color_buffer_float)');
        assert.equal(s.edge, 'soft'); assert.equal(s.dither, true);
      } else {
        assert.equal(s.path, 'standard');
        assert.deepEqual([s.target.w, s.target.h, s.target.format], [Math.ceil(s.buffer[0] / 2), Math.ceil(s.buffer[1] / 2), 'rgba8-half']);
        assert.equal(s.sums, 0, 'no High sum on Standard');
      }
      assert.deepEqual(page.errors, []);
    } finally { await ctx.close(); }
  }
});

// High with its other new pictures off (sharper imagery, colour grade, depth,
// sharp shoreline, seafloor), so the map under the heat is the same as
// Standard's and only the heat differs.
const ONLY_HEAT = 'fx=-hd,-underlay,-grade,-depth,-shore,-seafloor';
test('High: more distinct gold levels and fewer flat bands at the rim of the heat than Standard', async t => {
  const res = {}, offs = {};
  for (const q of ['standard', 'high']) {
    const ctx = await context({ dpr: 2, store: { 'nvr-hot-base': 'chart' } });
    try {
      const page = await open(ctx, q === 'high' ? `quality=high&${ONLY_HEAT}` : 'quality=standard');
      await ready(page); await heatOnly(page); await settle(page);
      const box = await mapBox(page);
      const { on, off } = await heatPair(page, box);
      offs[q] = off;
      // The rim: pixels the heat changes by at most 40 levels (its faint
      // outer part), over open water, where the map under it is one flat
      // colour (the commonest colour under the rim), so each colour there is
      // one level of gold. Levels: the distinct colours there. Flat: the
      // share of side-by-side pairs there with the same colour (a band is flat).
      const W = on.w, n = on.d.length / 4, rim = new Uint8Array(n), cols = new Set(), under = new Map();
      const rgb = (d, i) => (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
      for (let k = 0, i = 0; k < n; i += 4, k++) {
        const dd = Math.max(Math.abs(on.d[i] - off.d[i]), Math.abs(on.d[i + 1] - off.d[i + 1]), Math.abs(on.d[i + 2] - off.d[i + 2]));
        if (dd > 0 && dd <= 40) { rim[k] = 1; under.set(rgb(off.d, i), (under.get(rgb(off.d, i)) || 0) + 1); }
      }
      const water = [...under].sort((a, b) => b[1] - a[1])[0][0];
      for (let k = 0, i = 0; k < n; i += 4, k++) if (rim[k] && rgb(off.d, i) !== water) rim[k] = 0; else if (rim[k]) cols.add(rgb(on.d, i));
      let pairs = 0, flat = 0;
      for (let k = 0; k < n - 1; k++) if (rim[k] && rim[k + 1] && (k + 1) % W) { pairs++; const i = k * 4; if (rgb(on.d, i) === rgb(on.d, i + 4)) flat++; }
      res[q] = { rim: rim.reduce((a, b) => a + b, 0), levels: cols.size, flat: +(flat / pairs).toFixed(4), under: `#${water.toString(16).padStart(6, '0')}` };
      assert.deepEqual(page.errors, []);
    } finally { await ctx.close(); }
  }
  t.diagnostic(`whole Bay at 2x, rim: Standard ${JSON.stringify(res.standard)}, High ${JSON.stringify(res.high)}`);
  let same = 0; for (let i = 0; i < offs.high.d.length; i++) if (offs.high.d[i] === offs.standard.d[i]) same++;
  assert.ok(same / offs.high.d.length > 0.999, 'the same map under the heat on both');
  assert.ok(res.standard.rim > 5000 && res.high.rim > 5000, 'a rim to measure on both');
  assert.ok(res.high.levels > 1.5 * res.standard.levels, `more distinct levels of gold at the rim on High (${res.high.levels} against ${res.standard.levels})`);
  assert.ok(res.high.flat < 0.7 * res.standard.flat, `fewer flat runs at the rim on High (${res.high.flat} against ${res.standard.flat})`);
});

// The five views of the visual harness, and the creeks by Solomons at zoom 10,
// where the heat meets the narrowest water (the Bay Bridge view has the glow
// only, zoomed in past the heat; Baltimore and the lower Potomac have neither
// at this hour, so they check only that nothing is drawn).
const CREEKS = { id: 'solomons-creeks', center: [-76.455, 38.33], zoom: 10 };
for (const id of ['whole', 'lower-potomac', 'tangier', 'bay-bridge', 'baltimore', CREEKS.id]) {
  test(`${id}: gold on High only where the Standard water clip lets it through`, async t => {
    const v = id === CREEKS.id ? CREEKS : view(id), out = {};
    for (const q of ['high', 'standard']) {
      const ctx = await context({ dpr: 2, store: { ...at(v.center, v.zoom), 'nvr-hot-base': 'chart' } });
      try {
        const page = await open(ctx, `quality=${q}`);
        await ready(page); await heatOnly(page); await settle(page);
        const box = await mapBox(page);
        const { on, off } = await heatPair(page, box);
        const wm = await waterAtPixels(page, box), over = await overMap(page, box);
        // Surely clear: the picture at most 0.15 here (a margin for the
        // graphics card's own rounding of the blend). Not under a button.
        let drawn = 0, clearN = 0, bad = 0, worst = 0, where = null;
        for (let k = 0, i = 0; i < on.d.length; i += 4, k++) {
          if (over[k]) continue;
          const dd = Math.max(Math.abs(on.d[i] - off.d[i]), Math.abs(on.d[i + 1] - off.d[i + 1]), Math.abs(on.d[i + 2] - off.d[i + 2]));
          if (dd > 0) drawn++;
          if (wm[k] <= 38) { clearN++; if (dd > 0) { bad++; if (dd > worst) { worst = dd; where = { x: k % on.w, y: Math.floor(k / on.w), water: wm[k] }; } } }
        }
        out[q] = { drawn, clear: clearN, bad, worst, where };
        assert.deepEqual(page.errors, []);
      } finally { await ctx.close(); }
    }
    t.diagnostic(`${id}: ${JSON.stringify(out)}`);
    if (out.standard.drawn > 2000) assert.ok(out.high.drawn > 0.5 * out.standard.drawn, `the heat or glow shows on High (${out.high.drawn} px against ${out.standard.drawn})`);
    assert.ok(out.high.clear > 1000, 'some of the box is surely clear of water');
    assert.equal(out.standard.bad, 0, 'the check itself: Standard draws nothing where its clip is 0');
    assert.equal(out.high.bad, 0, `High draws nothing where the Standard clip is 0 (${out.high.bad} px, worst ${out.high.worst} levels)`);
  });
}

// Each animation frame after a change of hour: the fade's state and the
// amount of gold on the map's own canvas (dots and zones hidden).
const startRec = page => page.evaluate(() => {
  const S = document.createElement('canvas'); S.width = 98; S.height = 211; const c = S.getContext('2d', { willReadFrequently: true });
  const out = []; window.__rec = out; const t0 = performance.now();
  const step = () => {
    if (window.__rec !== out) return;
    c.clearRect(0, 0, 98, 211); c.drawImage(document.querySelector('.maplibregl-canvas'), 0, 0, 98, 211);
    const d = c.getImageData(0, 0, 98, 211).data; let gold = 0;
    for (let i = 0; i < d.length; i += 4) gold += Math.max(0, Math.min(d[i], d[i + 1]) - d[i + 2]);
    const s = window.nvrHot();
    out.push({ t: performance.now() - t0, gold, e: s.fade.e, running: s.fade.running, path: s.path });
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
});
const stopRec = page => page.evaluate(() => { const r = window.__rec; window.__rec = null; return r; });
const slide = (page, v) => page.evaluate(x => { const e = document.getElementById('slider'); e.value = String(x); e.dispatchEvent(new Event('input', { bubbles: true })); }, v);
const calm = async page => { await page.waitForFunction(() => !window.nvrHot().fade.running, null, { timeout: 10000 }); await page.waitForTimeout(400); };
// Of the next twelve hours, the one whose heat differs most from the hour
// shown (by the number of places that glow); back on the hour shown after.
async function bigChange(page) {
  const v0 = await page.$eval('#slider', e => +e.value), h0 = (await hot(page)).heat;
  let best = null;
  for (let v = v0 + 1; v <= v0 + 12; v++) {
    await slide(page, v); await calm(page);
    const h = (await hot(page)).heat;
    if (!best || Math.abs(h - h0) > best.d) best = { v, d: Math.abs(h - h0) };
  }
  await slide(page, v0); await calm(page);
  return { from: v0, to: best.v, places: best.d };
}
async function nextChange(page) {
  for (let i = 0; i < 24; i++) {
    const c0 = (await hot(page)).fade.changes;
    await page.evaluate(() => document.getElementById('t-next').click());
    await calm(page);
    if ((await hot(page)).fade.changes > c0) return true;
  }
  return false;
}

for (const [label, opts, query, fades] of [['High', {}, 'quality=high', true], ['Standard', {}, 'quality=standard', false], ['reduced motion on High', { reduced: true }, 'quality=high', false]]) {
  test(`${label}: an hour that changes the heat ${fades ? 'fades through frames in between' : 'changes at once'}`, async t => {
    const ctx = await context({ dpr: 1, store: at(MID.center, MID.zoom), ...opts, record: true });
    try {
      const page = await open(ctx, query);
      await ready(page); await heatOnly(page); await settle(page);
      // The slider moved at once to an hour whose heat differs a lot.
      const hop = await bigChange(page);
      assert.ok(hop.places >= 50, `an hour within twelve changes the heat (${JSON.stringify(hop)})`);
      await startRec(page); await page.waitForTimeout(300);
      const s0 = await hot(page);
      await slide(page, hop.to);
      await page.waitForTimeout(1500);
      const rec = await stopRec(page), s1 = await hot(page);
      const g0 = rec[0].gold, g1 = rec.at(-1).gold, span = Math.abs(g1 - g0);
      const between = rec.filter(r => Math.abs(r.gold - g0) > 0.08 * span && Math.abs(r.gold - g1) > 0.08 * span);
      const mid = rec.filter(r => r.running && r.e > 0.02 && r.e < 0.98);
      t.diagnostic(`${label}: gold ${g0} -> ${g1}; frames ${rec.length}, in between ${between.length}, mid-fade ${mid.length}; fades ${s0.fade.fades} -> ${s1.fade.fades}, cuts ${s0.fade.cuts} -> ${s1.fade.cuts}`);
      assert.ok(span > 0.05 * Math.max(g0, g1), `the hour changes the gold (${g0} -> ${g1})`);
      if (fades) {
        assert.equal(s1.fade.fades, s0.fade.fades + 1, 'one fade');
        assert.ok(mid.length >= 1 && between.length >= 1, `frames in between (${between.length}, mid-fade ${mid.length})`);
      } else {
        assert.equal(s1.fade.fades, s0.fade.fades, 'no fade');
        assert.equal(between.length, 0, 'no frame in between');
        assert.equal(mid.length, 0);
      }
      assert.equal(s1.fade.running, false, 'ended');
      assert.deepEqual(page.errors, []);
    } finally { await ctx.close(); }
  });
}

test('High: a fade asks for frames only while it runs, and ends at once on a hidden page', async () => {
  const ctx = await context({ dpr: 1, store: at(MID.center, MID.zoom) });
  try {
    const page = await open(ctx, 'quality=high');
    await ready(page);
    assert.ok(await nextChange(page), 'an hour within a day changes the heat');
    await page.evaluate(() => { window.__renders = 0; window.__nvrMap().on('render', () => window.__renders++); });
    await page.waitForTimeout(400);
    // Still map, no forecast layer, no fade: no frames at all.
    await page.evaluate(() => { window.__renders = 0; });
    await page.waitForTimeout(1000);
    assert.equal(await page.evaluate(() => window.__renders), 0, 'no frames while nothing changes');
    // Back one hour, then hide the page at once: the fade ends at its next frame.
    await page.evaluate(() => document.getElementById('t-prev').click());
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
    await page.waitForTimeout(300);
    const s = await hot(page);
    assert.equal(s.fade.running, false, 'no fade runs on a hidden page');
    await page.evaluate(() => { window.__renders = 0; });
    await page.waitForTimeout(800);
    assert.ok(await page.evaluate(() => window.__renders) <= 1, 'no frames asked for on a hidden page');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('High: a call with the same points neither fades nor sums the heat again', async () => {
  const ctx = await context({ dpr: 2, store: at(MID.center, MID.zoom) });
  try {
    const page = await open(ctx, 'quality=high');
    await ready(page);
    const v0 = await page.evaluate(() => window.nvrView()), s0 = await hot(page);
    // Each tab (and each spot or back) draws the map's points again (refreshMap).
    for (const id of ['tab-report', 'tab-spots', 'tab-conditions']) { await page.evaluate(i => document.getElementById(i)?.click(), id); await page.waitForTimeout(500); }
    await settle(page);
    const v1 = await page.evaluate(() => window.nvrView()), s1 = await hot(page);
    assert.deepEqual(v1, v0, 'the map did not move');
    assert.ok(s1.drawn > s0.drawn, 'the map was drawn again');
    assert.deepEqual([s1.fade.changes, s1.fade.fades, s1.sums], [s0.fade.changes, s0.fade.fades, s0.sums], 'no change, no fade, no new sum');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('High: the sum is kept while the map is still and the wind streaks move; Standard sums every frame', async t => {
  for (const q of ['high', 'standard']) {
    const ctx = await context({ dpr: 1, store: at(MID.center, MID.zoom) });
    try {
      const page = await open(ctx, `quality=${q}`);
      await ready(page);
      await tick(page, '#layer-list input[data-layer="fc-wind"]');
      await page.waitForFunction(() => (window.nvrForecastStats?.get().frames || 0) > 10, null, { timeout: 30000 });
      await page.waitForTimeout(500);
      const a = await hot(page), f0 = await page.evaluate(() => window.nvrForecastStats.get().frames);
      await page.waitForTimeout(2000);
      const b = await hot(page), f1 = await page.evaluate(() => window.nvrForecastStats.get().frames);
      t.diagnostic(`${q}: streak frames ${f1 - f0}; heat frames drawn ${b.drawn - a.drawn}, sums ${b.sums - a.sums}, prerenders ${b.pre - a.pre}`);
      assert.ok(f1 - f0 >= 5 && b.drawn - a.drawn >= 5, 'the map kept drawing');
      if (q === 'high') assert.equal(b.sums, a.sums, 'no new sum while nothing changed');
      else assert.ok(b.pre - a.pre >= 5, 'Standard sums on every frame, as before');
      assert.deepEqual(page.errors, []);
    } finally { await ctx.close(); }
  }
});

test('a step down mid-visit goes back to the half-size target at the next frame, with no error', async () => {
  const ctx = await context({ dpr: 2, store: at(MID.center, MID.zoom) });
  try {
    const page = await open(ctx, 'quality=high');
    await ready(page);
    const s0 = await hot(page);
    assert.ok(s0.highTarget && s0.target.full);
    assert.equal(s0.highPrograms, true);
    await page.evaluate(() => window.nvrQuality.stepDown('test'));
    await frames(page, 3); await settle(page);
    const s1 = await hot(page);
    assert.equal(s1.path, 'standard');
    assert.equal(s1.highTarget, false, 'the full-size picture is freed');
    assert.equal(s1.highPrograms, false, 'the High way\'s programs and buffers are freed');
    assert.deepEqual([s1.target.w, s1.target.h, s1.target.format], [Math.ceil(s1.buffer[0] / 2), Math.ceil(s1.buffer[1] / 2), 'rgba8-half']);
    assert.ok(s1.drawn > s0.drawn && s1.heat > 0, 'the heat is still drawn');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('reduced motion turned on with only the fade switched on keeps the High way\'s programs, and it draws again when turned off', async () => {
  const ctx = await context({ dpr: 1, store: at(MID.center, MID.zoom) });
  try {
    const page = await open(ctx, 'quality=high&fx=-heathd');
    await ready(page);
    const redraw = async () => { await page.evaluate(() => window.__nvrMap().triggerRepaint()); await frames(page, 3); await settle(page); };
    const s0 = await hot(page);
    assert.deepEqual([s0.path, s0.highPrograms], ['high', true]);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await redraw();
    const s1 = await hot(page);
    assert.deepEqual([s1.path, s1.highTarget, s1.highPrograms], ['standard', false, true], 'the Standard way, its picture freed, its programs kept');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await redraw();
    const s2 = await hot(page);
    assert.deepEqual([s2.path, s2.highPrograms, s2.highFailed], ['high', true, false], 'the High way again');
    assert.ok(s2.drawn > s1.drawn && s2.heat > 0, 'the heat is still drawn');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

// A big Very good place (Bay Bridge), and Very good places that are not big
// (the Magothy), at the hour the tests show.
const BIG_GLOW = [-76.4027, 38.9896], SMALL_GLOW = [-76.5078, 39.15];
test('the glow comes in by zoom on High (a short ramp above 8.5 and 10.5) and steps on Standard', async t => {
  const res = {};
  for (const [label, query, opts] of [['high', 'quality=high', {}], ['nofade', 'quality=high&fx=-heatfade', {}], ['reduced', 'quality=high', { reduced: true }], ['standard', 'quality=standard', {}]]) {
    const ctx = await context({ dpr: 1, store: { ...at(BIG_GLOW, 8.6), 'nvr-hot-base': 'chart' }, ...opts });
    try {
      const page = await open(ctx, query);
      await ready(page); await heatOnly(page);
      const box = await mapBox(page);
      res[label] = {};
      for (const z of [8.45, 8.6, 9.2, 10.6, 11.2]) {
        await jump(page, z < 10 ? BIG_GLOW : SMALL_GLOW, z); await frames(page, 3);
        const s = await hot(page), px = await pixels(page, box);
        // The brightness right at the glowing place (its dot is hidden).
        const c = await page.evaluate(ll => window.nvrScreen(ll[0], ll[1]), z < 10 ? BIG_GLOW : SMALL_GLOW);
        const near = await pixels(page, { x: Math.round(c.x) - 3, y: Math.round(c.y) - 3, width: 7, height: 7 });
        let lum = 0; for (let i = 0; i < near.d.length; i += 4) lum += near.d[i] + near.d[i + 1] + near.d[i + 2];
        res[label][z] = { zr: s.glowZoom, px, lum: lum / (near.d.length / 4) / 3 };
      }
      assert.deepEqual(page.errors, []);
    } finally { await ctx.close(); }
  }
  const diff = (a, b) => { let n = 0; for (let i = 0; i < a.d.length; i += 4) if (a.d[i] !== b.d[i] || a.d[i + 1] !== b.d[i + 1] || a.d[i + 2] !== b.d[i + 2]) n++; return n; };
  t.diagnostic(`glow share by zoom, High: ${JSON.stringify(Object.fromEntries(Object.entries(res.high).map(([z, v]) => [z, v.zr.map(x => +x.toFixed(3))])))}`);
  // The share: 0 below each threshold, part way just above, whole after.
  const zr = z => res.high[z].zr;
  assert.deepEqual(zr(8.45), [0, 0]);
  assert.ok(zr(8.6)[0] > 0.05 && zr(8.6)[0] < 0.95 && zr(8.6)[1] === 0, `big places part way in at 8.6 (${zr(8.6)})`);
  assert.deepEqual(zr(9.2), [1, 0]);
  assert.ok(zr(10.6)[0] === 1 && zr(10.6)[1] > 0.05 && zr(10.6)[1] < 0.95, `the rest part way in at 10.6 (${zr(10.6)})`);
  assert.deepEqual(zr(11.2), [1, 1]);
  // Without the fade switch, and under reduced motion: steps, as Standard.
  for (const k of ['nofade', 'reduced']) assert.deepEqual([8.45, 8.6, 9.2, 10.6, 11.2].map(z => res[k][z].zr), [[0, 0], [1, 0], [1, 0], [1, 1], [1, 1]], k);
  // Pictures: with and without the ramp the same outside it, different inside.
  for (const z of [8.45, 9.2, 11.2]) assert.equal(diff(res.high[z].px, res.nofade[z].px), 0, `the same picture outside the ramp at ${z}`);
  for (const z of [8.6, 10.6]) assert.ok(diff(res.high[z].px, res.nofade[z].px) > 100, `a fainter glow inside the ramp at ${z}`);
  // At the big place itself: Standard's disc comes in whole just above 8.5,
  // High's only part way.
  const step = k => res[k][8.6].lum - res[k][8.45].lum;
  t.diagnostic(`brightness at the big place, 8.45 to 8.6: Standard +${step('standard').toFixed(1)}, High +${step('high').toFixed(1)}, High without the fade +${step('nofade').toFixed(1)}`);
  assert.ok(step('standard') > 20, 'Standard: the glow pops in');
  assert.ok(step('high') < 0.5 * step('standard'), 'High: the glow comes in part way');
});
