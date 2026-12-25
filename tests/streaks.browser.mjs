// Stage 4 of the visual upgrade in a real browser (Chromium through
// Playwright, software graphics): the High tier's wind and current streaks,
// drawn on the graphics chip from each particle's kept positions
// (site/map/fctrails.js), and the arrows' fades (site/map/fcgl.js); and how
// each one stands down on Standard, under reduced motion (also when asked
// for while the page is open), on a slow phone (the page steps down), on a
// step down and when the graphics chip cannot draw them.
// Run: node --test tests/streaks.browser.mjs (not part of `npm test`, which
// has no browser).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serveFixtures, phoneContext, openMap, settle, tick, REPO, AT, launchChromium } from '../tools/visual/page.mjs';
import { WATER } from '../site/map/water.js';
import { hiCount } from '../site/map/fctrails.js';
import { SEAFLOOR_FADE_MS } from '../site/map/seafloor.js';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = createRequire(process.cwd() + '/')('playwright')); }

const server = await serveFixtures(REPO);
const browser = await launchChromium(chromium);
after(async () => { await browser.close(); await server.close(); });

const POTOMAC = { center: [-76.55, 38.12], zoom: 10.5 };
const BRIDGE = { center: [-76.385, 38.99], zoom: 12.5 };
// The Hot Map's heat is off: it is drawn with the same kind of WebGL call
// as the streaks, and the tests below switch those off to find the marks.
const at = view => ({ 'nvr-hot-view': { center: view.center, zoom: view.zoom, layers: [], heat: false } });
const stdCount = (W, H, slow = 0) => Math.max(90, Math.min(slow ? 180 : 420, Math.round(W * H / 1500)));   // fcgl.js streaks()

// A phone (1x, for speed) with the stand-in imagery. In every page:
// window.__noMarks stops the streaks and arrows being drawn (they are the
// only instanced drawing with the heat off); window.__warp(k) makes the
// page's clock run k times as fast, so each frame looks k times as long (a
// slow phone, on this machine); window.__asks counts the layer's requests
// for a redraw once window.__count() has been called. `record` keeps the
// map's drawing buffer so it can be read back; `broken` makes the High
// streaks' shader fail to compile.
async function context({ store = {}, reduced = false, record = false, broken = false } = {}) {
  const ctx = await phoneContext(browser, { dpr: 1, clock: 'shim', tiles: { mode: 'stub' }, store: { 'nvr-hot-base': 'sat', 'nvr-hot-tour': 'done', ...store } });
  if (reduced) await ctx.addInitScript(() => { const mm = window.matchMedia.bind(window); window.matchMedia = q => (/prefers-reduced-motion: *reduce/.test(q) ? { matches: true, media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : mm(q)); });
  await ctx.addInitScript(([rec, bad]) => {
    if (rec) { const g = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (t, o) { if (/webgl/.test(t)) o = { ...(o || {}), preserveDrawingBuffer: true }; return g.call(this, t, o); }; }
    const P = WebGL2RenderingContext.prototype, draw = P.drawArraysInstanced;
    P.drawArraysInstanced = function (...a) { if (window.__noMarks) return; return draw.apply(this, a); };
    if (bad) { const src = P.shaderSource; P.shaderSource = function (s, t) { return src.call(this, s, /u_ring/.test(t) ? t.replace('void main()', 'void broken()') : t); }; }
    const now = performance.now.bind(performance); let base = now(), off = base, k = 1;
    performance.now = () => off + (now() - base) * k;
    window.__warp = x => { off = performance.now(); base = now(); k = x; };
    window.__asks = 0;
    window.__count = () => { const m = window.__nvrMap(); if (m.__counted) return; m.__counted = true; const t = m.triggerRepaint; m.triggerRepaint = function () { window.__asks++; return t.call(this); }; };
  }, [record, broken]);
  return ctx;
}
const open = (ctx, query, opts) => openMap(ctx, `${server.url}/map/?${query}&waves=0&tour=0`, opts);
const stats = page => page.evaluate(() => { const s = window.nvrForecastStats.get(); delete s.heads; return s; });
const layer = (page, id) => tick(page, `#layer-list input[data-layer="${id}"]`);
const size = page => page.evaluate(() => { const c = window.__nvrMap().getCanvas(); return [parseFloat(c.style.width), parseFloat(c.style.height)]; });
const drawing = (page, path, ms = 60000) => page.waitForFunction(p => { const s = window.nvrForecastStats.get(); return s.path === p && s.live > 0 && s.marks > 20; }, path, { timeout: ms });
const quality = page => page.evaluate(() => window.nvrQuality.info());
// The hour before on the time bar. The bar opens on the last hour these
// forecasts have a picture for, so the next one would have none.
const otherHour = async page => {
  const was = await page.textContent('#time-label');
  await page.evaluate(() => document.querySelector('#t-prev').click());
  await page.waitForFunction(w => document.querySelector('#time-label').textContent !== w, was, { timeout: 5000 });
};

// The streaks and arrows alone: the map's picture with them, less the same
// picture drawn again without them. Each pixel they changed is checked
// against the water picture (site/map/water.png): a pixel counts as on land
// when no water pixel lies within reach of the line through it (the
// layer's water test is made along each streak's middle, and the picture
// is blended between its pixels).
function marksOnLand(page) {
  return page.evaluate(async ([box]) => {
    const m = window.__nvrMap(), cv = m.getCanvas(), W = cv.width, H = cv.height, dpr = W / parseFloat(cv.style.width);
    const read = () => { const c = new OffscreenCanvas(W, H), g = c.getContext('2d'); g.drawImage(cv, 0, 0); return g.getImageData(0, 0, W, H).data; };
    const frame = () => new Promise(r => { m.once('render', () => requestAnimationFrame(() => r())); m.triggerRepaint(); });
    await frame(); const a = read();
    window.__noMarks = true; await frame(); await frame(); const b = read(); window.__noMarks = false;
    const img = await createImageBitmap(await (await fetch(new URL(box.src, location.href))).blob());
    const wc = new OffscreenCanvas(img.width, img.height), wg = wc.getContext('2d'); wg.drawImage(img, 0, 0);
    const wd = wg.getImageData(0, 0, img.width, img.height).data, IW = img.width, IH = img.height;
    const texPerPx = (360 / (512 * 2 ** m.getZoom())) / ((box.lon1 - box.lon0) / IW);
    const r = Math.ceil(4 * texPerPx) + 1;
    let marks = 0, land = 0; const where = [];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) < 10) continue;
      marks++;
      const ll = m.unproject([x / dpr, y / dpr]);
      const X = Math.floor((ll.lng - box.lon0) / (box.lon1 - box.lon0) * IW), Y = Math.floor((box.lat1 - ll.lat) / (box.lat1 - box.lat0) * IH);
      let wet = false;
      for (let dy = -r; dy <= r && !wet; dy++) for (let dx = -r; dx <= r && !wet; dx++) {
        const xx = X + dx, yy = Y + dy; if (xx < 0 || yy < 0 || xx >= IW || yy >= IH) continue;
        if (wd[(yy * IW + xx) * 4] >= 128) wet = true;
      }
      if (!wet) { land++; if (where.length < 5) where.push([x, y, ll.lng.toFixed(4), ll.lat.toFixed(4)]); }
    }
    return { marks, land, where, r };
  }, [WATER]);
}

// The screen speed of the streaks' heads, in CSS px for each second the
// particles moved: each particle seen twice, `gap` ms apart, that was not
// started again in between. The map stays still while they are read.
function headSpeeds(page, gap = 900) {
  return page.evaluate(async g => {
    const m = window.__nvrMap(), take = () => window.nvrForecastStats.get().heads();
    const a = take(); await new Promise(r => setTimeout(r, g)); const b = take();
    const was = new Map(a.map(h => [h[0], h])), pairs = b.map(h => [was.get(h[0]), h]).filter(([p]) => p);
    const ages = pairs.map(([p, q]) => q[3] - p[3]).sort((x, y) => x - y), moved = ages[ages.length >> 1];
    const out = [];
    for (const [p, q] of pairs) {
      if (Math.abs(q[3] - p[3] - moved) > 0.5 || !(moved > 0)) continue;
      const P = m.project([p[1], p[2]]), Q = m.project([q[1], q[2]]);
      out.push(Math.hypot(Q.x - P.x, Q.y - P.y) / (moved / 1000));
    }
    return out;
  }, gap);
}
const median = xs => { const s = [...xs].sort((x, y) => x - y); return s[s.length >> 1]; };

test('High draws the streaks on the graphics chip, about five times as many as Standard, with longer trails; Standard as before', async () => {
  const got = {};
  for (const tier of ['standard', 'high']) {
    const ctx = await context({ store: at(POTOMAC) });
    try {
      const page = await open(ctx, `quality=${tier}`);
      await settle(page);
      await layer(page, 'fc-wind');
      await drawing(page, tier === 'high' ? 'gpu' : 'cpu');
      await page.waitForTimeout(1500);
      got[tier] = { st: await stats(page), wh: await size(page) };
      assert.deepEqual(page.errors, []);
    } finally { await ctx.close(); }
  }
  const s = got.standard, h = got.high;
  assert.equal(s.st.path, 'cpu', 'Standard: the streaks drawn as before');
  assert.equal(s.st.particles, stdCount(...s.wh), `Standard: today's count (${s.st.particles})`);
  assert.equal(h.st.path, 'gpu', 'High: drawn on the graphics chip');
  assert.equal(h.st.particles, hiCount(...h.wh), `High: its own count (${h.st.particles})`);
  const ratio = h.st.particles / s.st.particles;
  assert.ok(ratio > 4.5 && ratio < 5.5, `about five times as many (${h.st.particles} against ${s.st.particles})`);
  assert.ok(h.st.live > h.st.particles * 0.5 && s.st.live > s.st.particles * 0.5, `most are alive (${h.st.live}, ${s.st.live})`);
  assert.ok(h.st.trail >= 1800 && h.st.trail > s.st.trail, `longer trails (${h.st.trail} ms against ${s.st.trail} ms)`);
});

test('no streak or arrow is drawn on land, on High as on Standard', async () => {
  for (const [tier, view, id] of [['high', BRIDGE, 'fc-wind'], ['high', POTOMAC, 'fc-current'], ['high', BRIDGE, 'fc-waves'], ['standard', BRIDGE, 'fc-wind']]) {
    const ctx = await context({ store: at(view), record: true });
    try {
      const page = await open(ctx, `quality=${tier}`);
      await settle(page);
      await layer(page, id);
      await page.waitForFunction(() => window.nvrForecastStats.get().marks > 20, null, { timeout: 60000 });
      await page.waitForTimeout(2500);
      const r = await marksOnLand(page);
      assert.ok(r.marks > 100, `${tier} ${id}: marks were found to check (${r.marks} pixels)`);
      assert.equal(r.land, 0, `${tier} ${id}: ${r.land} of ${r.marks} pixels on land, such as ${JSON.stringify(r.where)}`);
      assert.deepEqual(page.errors, []);
    } finally { await ctx.close(); }
  }
});

test('the streaks move across the screen as fast on High as on Standard', async t => {
  const med = {};
  for (const tier of ['standard', 'high']) {
    const ctx = await context({ store: at(POTOMAC) });
    try {
      const page = await open(ctx, `quality=${tier}`);
      await settle(page);
      await layer(page, 'fc-wind');
      await drawing(page, tier === 'high' ? 'gpu' : 'cpu');
      await page.waitForTimeout(3000);   // the pace has settled on both
      const all = [];
      for (let i = 0; i < 5; i++) { all.push(...await headSpeeds(page)); await page.waitForTimeout(600); }
      assert.ok(all.length > 100, `${tier}: enough particles seen twice (${all.length})`);
      med[tier] = median(all);
      t.diagnostic(`${tier}: median ${med[tier].toFixed(1)} CSS px/s over ${all.length} heads`);
    } finally { await ctx.close(); }
  }
  const r = med.high / med.standard;
  assert.ok(r > 0.9 && r < 1.1, `within 10% (High ${med.high.toFixed(1)}, Standard ${med.standard.toFixed(1)} px/s)`);
});

// A new streak used to show as a small bright square until it had moved
// (base-crops.png, Stage 4 baseline): most of all right after a layer comes
// on, when every particle starts at once. Counted here in the first frames
// on each tier: small isolated patches of the streaks' light (no wider or
// taller than 4 px at 1x) that are clearly seen. On High the first
// particles' trails are traced back along the flow, and a streak born later
// shows only once it has moved a few pixels.
function smallBlobs(page) {
  return page.evaluate(async () => {
    const m = window.__nvrMap(), cv = m.getCanvas(), W = cv.width, H = cv.height;
    const read = () => { const c = new OffscreenCanvas(W, H), g = c.getContext('2d'); g.drawImage(cv, 0, 0); return g.getImageData(0, 0, W, H).data; };
    const frame = () => new Promise(res => { m.once('render', () => requestAnimationFrame(() => res())); m.triggerRepaint(); });
    await frame(); const a = read(); window.__noMarks = true; await frame(); await frame(); const b = read(); window.__noMarks = false;
    const d = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) d[i] = Math.max(0, a[i * 4] - b[i * 4], a[i * 4 + 1] - b[i * 4 + 1], a[i * 4 + 2] - b[i * 4 + 2]);
    // Patches: pixels the streaks lit by 8 levels or more, joined at sides or corners.
    const seen = new Uint8Array(W * H), small = []; let n = 0;
    for (let i = 0; i < W * H; i++) {
      if (d[i] < 8 || seen[i]) continue;
      n++; let x0 = 1e9, x1 = -1, y0 = 1e9, y1 = -1, peak = 0; const st = [i]; seen[i] = 1;
      while (st.length) {
        const j = st.pop(), x = j % W, y = (j - x) / W; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); peak = Math.max(peak, d[j]);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
          const q = yy * W + xx; if (d[q] >= 8 && !seen[q]) { seen[q] = 1; st.push(q); }
        }
      }
      // Small, and about as bright as a High streak's head (some 34 levels
      // here; a Standard square is about 100).
      if (Math.max(x1 - x0 + 1, y1 - y0 + 1) <= 4 && peak >= 25) small.push([x0, y0, x1 - x0 + 1, y1 - y0 + 1, Math.round(peak)]);
    }
    return { n, small };
  });
}

test('no little squares where a streak starts: High\'s first frames against Standard\'s', async t => {
  const got = {};
  for (const tier of ['standard', 'high']) {
    const ctx = await context({ store: at(POTOMAC), record: true });
    try {
      const page = await open(ctx, `quality=${tier}`);
      await settle(page);
      await layer(page, 'fc-current');
      await page.waitForFunction(() => window.nvrForecastStats.get().marks > 20, null, { timeout: 60000 });
      got[tier] = [];
      for (let k = 0; k < 3; k++) {
        const r = await smallBlobs(page);
        got[tier].push(r.small.length);
        t.diagnostic(`${tier} frame ${k}: ${r.small.length} small bright patches of ${r.n}${r.small.length ? `, such as ${JSON.stringify(r.small.slice(0, 3))}` : ''}`);
      }
      assert.equal((await stats(page)).path, tier === 'high' ? 'gpu' : 'cpu');
      assert.deepEqual(page.errors, []);
    } finally { await ctx.close(); }
  }
  assert.ok(got.standard[0] >= 20, `the count finds Standard's squares (${got.standard[0]})`);
  assert.ok(got.high[0] <= Math.max(3, got.standard[0] / 10), `High's first frame: ${got.high[0]} against Standard's ${got.standard[0]}`);
  assert.ok(got.high.reduce((x, y) => x + y, 0) <= 12, `High's first frames: ${got.high}`);
});

test('a phone too slow for High\'s streaks: half as many, then the page steps down to Standard and its streaks carry on', async () => {
  const ctx = await context({ store: { ...at(POTOMAC), 'nvr-hot-quality': { tier: 'high', v: 2, at: Date.parse(AT) - 864e5 } } });
  try {
    const page = await open(ctx, '', { hold: false });
    assert.deepEqual([(await quality(page)).tier, (await quality(page)).source], ['high', 'saved']);
    await layer(page, 'fc-wind');
    await drawing(page, 'gpu');
    const p0 = (await stats(page)).particles;
    await page.evaluate(() => window.__warp(4));
    await page.waitForFunction(n => { const s = window.nvrForecastStats.get(); return s.hiSlow === 1 && s.particles === n; }, Math.round(p0 / 2), { timeout: 90000 });
    const half = await stats(page);
    assert.equal(half.path, 'gpu', 'first: still on the graphics chip');
    assert.ok(Math.abs(half.particles - Math.round(p0 / 2)) <= 1, `half as many (${half.particles} of ${p0})`);
    await page.waitForFunction(() => window.nvrQuality.info().tier === 'standard', null, { timeout: 90000 });
    const q = await quality(page);
    assert.equal(q.steps.at(-1).why, 'slow-streaks', 'then the page stepped down');
    await page.evaluate(() => window.__warp(1));
    await drawing(page, 'cpu', 2000);
    const st = await stats(page);
    assert.equal(st.still, false, 'the Standard streaks move');
    assert.ok(st.particles <= 420, `Standard's count (${st.particles})`);
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('High fixed in the address and too slow: half as many, then still arrows after the second slow spell, as before Stage 4; arrow fades ask for frames only while they run', async () => {
  const ctx = await context({ store: at(POTOMAC) });
  try {
    const page = await open(ctx, 'quality=high', { hold: false });
    await layer(page, 'fc-wind');
    await drawing(page, 'gpu');
    const p0 = (await stats(page)).particles;
    await page.evaluate(() => window.__warp(4));
    await page.waitForFunction(n => { const s = window.nvrForecastStats.get(); return s.hiSlow === 1 && s.particles === n; }, Math.round(p0 / 2), { timeout: 90000 });
    assert.equal((await stats(page)).path, 'gpu', 'first: half as many, still on the graphics chip');
    // Both slow spells were under 20 frames a second, today's rule: still
    // arrows after the second, as before Stage 4 (the halving was the
    // first step, in place of fewer Standard streaks): still at once, not a
    // spell later. How the fade to still began is read from the layer's own
    // record (stillStart), as at four times the clock it can end within a
    // frame or two, before the test can look.
    const gaveUp = await (await page.waitForFunction(() => { const s = window.nvrForecastStats.get(); return s.hiOff === 'slow' && { still: s.still, slow: s.slow, start: s.stillStart, fades: s.fades }; }, null, { timeout: 90000, polling: 5 })).jsonValue();
    assert.equal(gaveUp.still, true, 'still arrows in the same step as the High streaks were given up');
    assert.equal(gaveUp.slow, 2, 'two slow spells, as before');
    assert.match(await page.textContent('#fc-still'), /keep the map smooth/);
    assert.equal((await quality(page)).tier, 'high', 'fixed: the tier stays High');
    // The High streaks fade into the still arrows, then go.
    assert.ok(gaveUp.fades >= 1 && gaveUp.start?.from === 'gpu' && gaveUp.start?.held === true, `the High streaks fade into the still arrows (${JSON.stringify(gaveUp)})`);
    // And the fade's first frame still had them to draw (not freed at once).
    const first = await (await page.waitForFunction(() => { const s = window.nvrForecastStats.get().stillStart; return s && s.firstFromHi != null && s; }, null, { timeout: 10000 })).jsonValue();
    assert.equal(first.firstFromHi, true, `the fade's first frame drew the High streaks (${JSON.stringify(first)})`);
    await page.waitForFunction(() => { const s = window.nvrForecastStats.get(); return !s.held && s.fading.from == null; }, null, { timeout: 10000 });
    await page.evaluate(() => { window.__warp(1); window.__count(); });
    await page.waitForTimeout(1000);
    let f0 = (await stats(page)).frames, a0 = await page.evaluate(() => window.__asks);
    await page.waitForTimeout(1200);
    assert.ok((await stats(page)).frames - f0 <= 2, 'still: the map is not redrawn over and over');
    assert.ok(await page.evaluate(() => window.__asks) - a0 <= 1, 'and the layer asks for no redraws');
    // A zoom that changes the arrows' spacing: they fade, and then the frames stop.
    const fades = (await stats(page)).fades;
    await page.evaluate(v => window.nvrJump(v.center, v.zoom + 1), POTOMAC);
    await page.waitForFunction(n => window.nvrForecastStats.get().fades > n, fades, { timeout: 5000 });
    await page.waitForTimeout(1500);
    // The layer's own asks are counted from here, as before. The zoom also
    // brings new map tiles (on High the seafloor's too, which a slow machine
    // can still be loading and fading in here), and each one drawn is a
    // frame: the frames are counted once the map has gone quiet, within a
    // limit that a fade redrawing for ever would not meet.
    a0 = await page.evaluate(() => window.__asks);
    const quietBy = 8000, t0 = Date.now();
    for (let last = -1, since = Date.now(); Date.now() - t0 < quietBy; await page.waitForTimeout(50)) {
      const n = (await stats(page)).frames;
      if (n !== last) { last = n; since = Date.now(); } else if (Date.now() - since >= 400) break;
    }
    assert.ok(Date.now() - t0 < quietBy, `after the zoom the map goes quiet within ${quietBy} ms`);
    f0 = (await stats(page)).frames;
    await page.waitForTimeout(1200);
    assert.ok((await stats(page)).frames - f0 <= 2, 'the fade over, the map is not redrawn');
    assert.ok(await page.evaluate(() => window.__asks) - a0 <= 1, 'and the layer asks for no redraws');
    assert.deepEqual((await stats(page)).fading, { spacing: 1, still: 1, from: null }, 'the frame drawn last shows the fades\' end: no arrows of the old spacing left');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('a High phone too slow for the wave arrows over the High wash: the page steps down to Standard and the arrows keep moving', async () => {
  const ctx = await context({ store: { ...at(POTOMAC), 'nvr-hot-quality': { tier: 'high', v: 2, at: Date.parse(AT) - 864e5 } } });
  try {
    const page = await open(ctx, '', { hold: false });
    assert.deepEqual([(await quality(page)).tier, (await quality(page)).source], ['high', 'saved']);
    await layer(page, 'fc-waves');
    await page.waitForFunction(() => { const s = window.nvrForecastStats.get(); return s.wash === 'high' && s.marks > 20; }, null, { timeout: 60000 });
    // Every frame looks four times as long: about 8 a second.
    await page.evaluate(() => window.__warp(4));
    await page.waitForFunction(() => window.nvrQuality.info().tier === 'standard', null, { timeout: 90000 });
    await page.evaluate(() => window.__warp(1));
    const q = await quality(page);
    assert.equal(q.steps.at(-1).why, 'slow-layer', 'the page stepped down, for the layer');
    await page.waitForFunction(() => { const s = window.nvrForecastStats.get(); return s.wash === 'standard' && s.marks > 20; }, null, { timeout: 5000 });
    const st = await stats(page);
    assert.equal(st.still, false, 'the wave arrows still move');
    assert.equal(await page.$eval('#fc-still', e => e.hidden), true, 'and no note');
    assert.equal(st.washHeld, false, 'the High wash\'s graphics memory is given back');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('High fixed in the address and too slow for the wave arrows: today\'s rules, still arrows with the note, and the tier stays', async () => {
  const ctx = await context({ store: at(POTOMAC) });
  try {
    const page = await open(ctx, 'quality=high', { hold: false });
    await layer(page, 'fc-waves');
    await page.waitForFunction(() => { const s = window.nvrForecastStats.get(); return s.wash === 'high' && s.marks > 20; }, null, { timeout: 60000 });
    await page.evaluate(() => window.__warp(4));
    await page.waitForFunction(() => window.nvrForecastStats.get().still === true, null, { timeout: 90000 });
    await page.evaluate(() => window.__warp(1));
    assert.match(await page.textContent('#fc-still'), /keep the map smooth/);
    const q = await quality(page);
    assert.equal(q.tier, 'high', 'fixed: the tier stays High');
    assert.deepEqual(q.steps, [], 'and never stepped');
    assert.equal((await stats(page)).slow, 2, 'two slow strikes, as before');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('reduced motion asked for while the High streaks run: the Standard streaks at once, and the High ones again when it is turned off', async () => {
  const ctx = await context({ store: at(POTOMAC) });
  try {
    const page = await open(ctx, 'quality=high');
    await settle(page);
    await layer(page, 'fc-wind');
    await drawing(page, 'gpu');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const t0 = Date.now();
    await drawing(page, 'cpu', 2000);
    const st = await stats(page);
    assert.ok(Date.now() - t0 <= 2000, `the Standard streaks within ${Date.now() - t0} ms`);
    assert.equal(st.held, false, 'the High streaks\' graphics memory is given back');
    assert.ok(st.still === false && st.marks > 20, 'the Standard streaks move on, as before Stage 4');
    await page.waitForTimeout(800);
    assert.equal((await stats(page)).path, 'cpu', 'and stay while reduced motion is on');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await drawing(page, 'gpu', 5000);
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('High: while the hour is stepped back fast, the wave arrows follow the wash\'s hours', async t => {
  const ctx = await context({ store: at(POTOMAC) });
  try {
    const page = await open(ctx, 'quality=high');
    await settle(page);
    await layer(page, 'fc-waves');
    await page.waitForFunction(() => { const s = window.nvrForecastStats.get(); return s.wash === 'high' && s.marks > 20 && s.hour != null; }, null, { timeout: 60000 });
    // Every hour's picture loaded (forecast.js prefetch), so each step shows at once.
    await page.waitForTimeout(3000);
    const rows = await page.evaluate(() => new Promise(res => {
      const out = [], t0 = performance.now(); let clicks = 0;
      const step = () => {
        const s = window.nvrForecastStats.get();
        out.push({ t: performance.now() - t0, frames: s.frames, used: s.wash, hour: s.hour, wash: s.washShares, marks: s.marksHours });
        if (performance.now() - t0 < 1500) requestAnimationFrame(step); else res(out);
      };
      const click = () => { document.querySelector('#t-prev').click(); if (++clicks < 6) setTimeout(click, 100); };
      requestAnimationFrame(step); setTimeout(click, 50);
    }));
    // One record for each frame the layer drew.
    const drawn = rows.filter((x, i) => x.used === 'high' && x.hour != null && x.frames !== rows[i - 1]?.frames);
    t.diagnostic(drawn.filter((x, i) => i % 4 === 0).map(x => `${x.t.toFixed(0)} ms wash ${JSON.stringify(x.wash)} marks ${JSON.stringify(x.marks)}`).join('; '));
    // Each step redraws the bar, the map and the lists, so on a software
    // renderer steps that come within one frame are drawn together (the newest
    // hour wins): how many hours are drawn depends on the frame rate. It was 4,
    // the old minimum exactly, on GitHub before the seafloor, and 3 or 4 here
    // with the seafloor off as well as on (25 Dec 2026). Three (the first, one
    // between and the last) still show the hour moving on over more than one
    // step; the checks below are on every frame drawn.
    assert.ok(new Set(drawn.map(x => x.hour)).size >= 3, `the hour moved on (${[...new Set(drawn.map(x => x.hour))]})`);
    let two = 0;
    for (const x of drawn) {
      const ks = new Set(x.wash.map(w => w[0]));
      assert.equal(x.marks.at(-1)[0], x.wash.at(-1)[0], `at ${x.t.toFixed(0)} ms: the arrows' newest hour is the wash's`);
      for (const [k] of x.marks) assert.ok(ks.has(k), `at ${x.t.toFixed(0)} ms: the arrows follow hour ${k}, which the wash shows (${JSON.stringify(x.wash)})`);
      if (x.marks.length > 1) two++;
    }
    assert.ok(two > 0, 'two hours followed during the run');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('a step down mid-visit: the Standard streaks are drawn within a second, with no error', async () => {
  const ctx = await context({ store: at(POTOMAC) });
  try {
    const page = await open(ctx, 'quality=high');
    await layer(page, 'fc-current');
    await drawing(page, 'gpu');
    await page.evaluate(() => window.nvrQuality.stepDown('test'));
    const t0 = Date.now();
    await drawing(page, 'cpu', 1000);
    const st = await stats(page);
    assert.ok(Date.now() - t0 <= 1000 && st.marks > 20 && st.still === false, `streaks within ${Date.now() - t0} ms (${st.marks} pieces)`);
    assert.equal(st.held, false, 'the High streaks\' graphics memory is given back');
    assert.equal(st.wash, 'standard');
    assert.equal(st.washHeld, false, 'and the High wash\'s: its picture, program and vertex array');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('when the High streaks cannot be drawn, the Standard ones are, and the layer stays', async () => {
  const ctx = await context({ store: at(POTOMAC), broken: true });
  try {
    const page = await open(ctx, 'quality=high');
    await layer(page, 'fc-wind');
    await drawing(page, 'cpu');
    const st = await stats(page);
    assert.equal(st.hiOff, 'failed');
    assert.ok(st.ok && st.still === false && st.marks > 20, 'the Standard streaks, moving');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('reduced motion: still arrows exactly as Standard\'s, and no arrow fades on an hour change or a zoom', async () => {
  const got = {};
  for (const tier of ['standard', 'high']) {
    const ctx = await context({ store: at(POTOMAC), reduced: true });
    try {
      const page = await open(ctx, `quality=${tier}`);
      await settle(page);
      await layer(page, 'fc-wind');
      await page.waitForFunction(() => { const s = window.nvrForecastStats.get(); return s.still && s.marks > 10; }, null, { timeout: 30000 });
      await page.waitForTimeout(800);
      got[tier] = await stats(page);
      await otherHour(page);
      await page.waitForTimeout(800);
      await page.evaluate(v => window.nvrJump(v.center, v.zoom + 1), POTOMAC);
      await page.waitForTimeout(800);
      const after = got[tier + 'After'] = await stats(page);
      assert.equal(after.fades, 0, `${tier}: no fades`);
      assert.equal(after.path, 'cpu');
      assert.ok(after.still && after.marks > 10, `${tier}: still arrows after the hour and the zoom (${after.marks})`);
      assert.deepEqual(page.errors, []);
    } finally { await ctx.close(); }
  }
  for (const k of ['', 'After']) {
    const h = got['high' + k], s = got['standard' + k];
    assert.equal(h.marks, s.marks, `as many arrows${k && ' after'}`);
    assert.ok(Math.abs(h.sum - s.sum) < 1e-9, `the same arrows, to the last number${k && ' after'} (${h.sum} against ${s.sum})`);
  }
});

test('High wave arrows fade on a change of hour and of spacing', async () => {
  const ctx = await context({ store: at(POTOMAC) });
  try {
    const page = await open(ctx, 'quality=high');
    await settle(page);
    await layer(page, 'fc-waves');
    await page.waitForFunction(() => window.nvrForecastStats.get().marks > 20, null, { timeout: 30000 });
    const f0 = (await stats(page)).fades;
    await otherHour(page);
    await page.waitForFunction(n => window.nvrForecastStats.get().fades > n, f0, { timeout: 10000 });
    await page.waitForTimeout(800);
    const f1 = (await stats(page)).fades;
    await page.evaluate(v => window.nvrJump(v.center, v.zoom + 1), POTOMAC);
    await page.waitForFunction(n => window.nvrForecastStats.get().fades > n, f1, { timeout: 10000 });
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('the layer stops asking for frames when the page is hidden and when it is switched off', async () => {
  const ctx = await context({ store: at(POTOMAC) });
  try {
    const page = await open(ctx, 'quality=high');
    await settle(page);
    await layer(page, 'fc-wind');
    await drawing(page, 'gpu');
    await page.evaluate(() => window.__count());
    const hide = on => page.evaluate(h => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => h }); document.dispatchEvent(new Event('visibilitychange')); }, on);
    await page.waitForTimeout(600);
    assert.ok(await page.evaluate(() => window.__asks) > 5, 'the streaks ask for frames while shown');
    await hide(true); await page.waitForTimeout(300);
    let a0 = await page.evaluate(() => window.__asks), f0 = (await stats(page)).frames;
    await page.waitForTimeout(1200);
    assert.ok(await page.evaluate(() => window.__asks) - a0 <= 1, 'hidden: no frames asked for');
    assert.ok((await stats(page)).frames - f0 <= 1, 'hidden: none drawn');
    await hide(false); await page.waitForTimeout(800);
    assert.ok((await stats(page)).frames - f0 > 5, 'shown again: the streaks move again');
    await layer(page, 'fc-wind');
    // Switched off, the layer crossfades out and the seafloor (High) fades back
    // up from its level under the forecast colour over SEAFLOOR_FADE_MS; the map
    // asks for frames until both end. Then it must go quiet and stay quiet.
    const quietBy = 400 + SEAFLOOR_FADE_MS + 1600, t0 = Date.now();
    for (let last = -1, since = Date.now(); Date.now() - t0 < quietBy; await page.waitForTimeout(50)) {
      const n = await page.evaluate(() => window.__asks);
      if (n !== last) { last = n; since = Date.now(); } else if (Date.now() - since >= 300) break;
    }
    assert.ok(Date.now() - t0 < quietBy, `switched off: the map goes quiet within ${quietBy} ms`);
    a0 = await page.evaluate(() => window.__asks); f0 = (await stats(page)).frames;
    await page.waitForTimeout(1200);
    assert.ok(await page.evaluate(() => window.__asks) - a0 <= 1, 'switched off: no frames asked for');
    assert.ok((await stats(page)).frames - f0 <= 1, 'switched off: none drawn');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});
