// Stage 1 of the visual upgrade in a real browser (Chromium through
// Playwright, software graphics): the quality tiers (site/map/quality.js),
// the High tier's satellite picture (site/map/imagery.js), the flat
// north-up map, the imagery server failing, and the credits.
// Run: npm run test:quality (not part of `npm test`, which has no browser).
//
// The pictures here are stand-ins of one known colour, so what the page did
// to them can be read back exactly from a screenshot: the Standard paint
// turns (90, 120, 70) into STD below, the High grade into HIGH.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serveFixtures, phoneContext, openMap, settle, setState, fxOff, STATES, REPO, launchChromium } from '../tools/visual/page.mjs';
import { png, USGS } from '../tools/visual/tiles.mjs';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = createRequire(process.cwd() + '/')('playwright')); }

const server = await serveFixtures(REPO);
const browser = await launchChromium(chromium);
after(async () => { await browser.close(); await server.close(); });

const BRIDGE = { center: [-76.385, 38.99], zoom: 12.5 };
const POTOMAC = { center: [-76.55, 38.12], zoom: 10.5 };
const TILE = [90, 120, 70];
// MapLibre's raster maths (raster.fragment.glsl), for the expected colours.
const sat = s => (s > 0 ? 1 - 1 / (1.001 - s) : -s), con = c => (c > 0 ? 1 / (1 - c) : 1 + c);
function paint(rgb, { c = 0, s = 0, lo = 0, hi = 1 }) {
  const v = rgb.map(x => x / 255), avg = (v[0] + v[1] + v[2]) / 3;
  return v.map(x => x + (avg - x) * sat(s)).map(x => (x - 0.5) * con(c) + 0.5).map(x => Math.round(255 * Math.min(1, Math.max(0, lo + (hi - lo) * x))));
}
const STD = paint(TILE, { s: -0.15, hi: 0.92 });
const HIGH = paint(TILE, { c: 0.1, s: 0.15, lo: 0.02, hi: 0.92 });
const GROUND_STD = [0x2b, 0x2e, 0x31], GROUND_HIGH = [0x6a, 0x71, 0x5c];

// A context whose USGS pictures are all one colour, with the zoom of every tile asked for.
// stub: per-tile stand-ins (tiles.mjs: each tile its own colour), to tell the levels apart.
async function context({ dpr = 2, latency = 0, fail = false, store = {}, reduced = false, stub = false } = {}) {
  const ctx = await phoneContext(browser, { dpr, tiles: { mode: stub ? 'stub' : 'net' }, store: { 'nvr-hot-base': 'sat', 'nvr-hot-tour': 'done', ...store } });
  if (reduced) await ctx.addInitScript(() => { const mm = window.matchMedia.bind(window); window.matchMedia = q => (/prefers-reduced-motion: *reduce/.test(q) ? { matches: true, media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : mm(q)); });
  ctx.zooms = [];
  if (stub) return ctx;
  const body = png(256, 256, () => TILE);
  await ctx.route(USGS, async r => {
    const m = /\/tile\/(\d+)\/\d+\/\d+/.exec(r.request().url());
    if (m && /USGSImageryOnly/.test(r.request().url())) ctx.zooms.push(+m[1]);
    if (latency) await new Promise(x => setTimeout(x, latency));
    if (fail) return r.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: '' });
    return r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'image/png' }, body });
  });
  return ctx;
}
const at = view => ({ 'nvr-hot-view': { center: view.center, zoom: view.zoom, layers: [], heat: false } });
// Without the seafloor (?fx=-seafloor): it fades in over the water after the
// first view, and has its own suite (tests/seafloor.browser.mjs).
const open = (ctx, query) => openMap(ctx, `${server.url}/map/?${fxOff(query, 'seafloor')}&waves=0&tour=0`);
const hdShown = page => page.waitForFunction(() => window.nvrQuality.imagery().hd === 'shown', null, { timeout: 60000 });
// The High tier's depth and sharp shoreline (Stage 2) come after the first
// view and fade in: wait until both are done, so two pictures of the map
// taken one after the other differ only by what the test changed.
const waterShown = page => page.waitForFunction(() => {
  const d = window.nvrQuality.depth(), s = window.nvrQuality.shore();
  const g = Object.values(s.groups);
  return (d.state === 'shown' || d.state === 'failed') && s.settled && g.length > 0 && g.every(x => /^shown/.test(x));
}, null, { timeout: 90000 });
const style = (page, id) => page.evaluate(i => { const m = window.__nvrMap(); return m.getStyle().layers.find(l => l.id === i) || null; }, id);

// Share of the map (below the top controls, above the sign-up and time bar) within 3 levels of a colour.
async function share(page, rgb) {
  const buf = await page.screenshot({ clip: { x: 0, y: 120, width: 390, height: 440 }, scale: 'css' });
  return page.evaluate(async ([b64, c]) => {
    const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
    const cv = new OffscreenCanvas(img.width, img.height), g = cv.getContext('2d'); g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, img.width, img.height).data; let n = 0;
    for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - c[0]) <= 3 && Math.abs(d[i + 1] - c[1]) <= 3 && Math.abs(d[i + 2] - c[2]) <= 3) n++;
    return n / (d.length / 4);
  }, [buf.toString('base64'), rgb]);
}

test('first visit: the phone is measured once the map is still, and the tier is saved and shown', async () => {
  const ctx = await context({ store: at(BRIDGE) });
  try {
    const page = await open(ctx, 'quality=probe');
    await page.waitForFunction(() => !!window.nvrQuality.info().measured, null, { timeout: 60000 });
    const info = await page.evaluate(() => window.nvrQuality.info());
    assert.equal(info.source, 'first-visit');
    assert.ok(['high', 'standard'].includes(info.measured.tier));
    assert.equal(info.tier, info.measured.tier, 'the visit follows the measurement (down at once; it started on High)');
    assert.equal(await page.evaluate(() => document.body.dataset.quality), info.tier);
    const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('nvr-hot-quality')));
    assert.equal(kept.tier, info.measured.tier); assert.equal(kept.v, info.version);
    assert.match(await page.textContent('#quality-readout'), new RegExp(`quality ${info.tier} \\(first-visit\\)`));
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('a saved tier is used at once, with no measuring', async () => {
  const ctx = await context({ store: { ...at(BRIDGE), 'nvr-hot-quality': { tier: 'standard', v: 1, at: Date.parse('2026-12-18T12:00:00Z') } } });
  try {
    const page = await open(ctx, 'x=1');
    await settle(page);
    const info = await page.evaluate(() => window.nvrQuality.info());
    assert.deepEqual([info.tier, info.source, info.measured], ['standard', 'saved', null]);
    assert.equal(await page.$('#quality-readout'), null, 'no readout without ?quality=probe');
  } finally { await ctx.close(); }
});

test('High at 2x: the sharp copy, one level deeper, fades in; base-img stops loading', async () => {
  const ctx = await context({ store: at(BRIDGE) });
  try {
    const page = await open(ctx, 'quality=high');
    await hdShown(page); await settle(page);
    const z = await page.evaluate(() => window.nvrView().zoom);
    const hd = Math.round(z + 2), base = Math.round(z + 1), lo = Math.round(z - 2);
    assert.ok(ctx.zooms.includes(hd), `sharp tiles at level ${hd} (asked: ${[...new Set(ctx.zooms)]})`);
    assert.ok(ctx.zooms.includes(lo), `the coarse copy at level ${lo}`);
    const hdLayer = await style(page, 'base-img-hd');
    assert.equal(hdLayer.paint['raster-opacity'], 1, 'faded in to full');
    assert.equal(hdLayer.minzoom, 8);
    assert.equal((await style(page, 'base-img')).maxzoom, 8, 'base-img only below zoom 8 now');
    // Moving on: only the sharp copy and the coarse one are asked for, not base-img's level.
    ctx.zooms.length = 0;
    await page.evaluate(() => window.__nvrMap().panBy([300, 200], { duration: 0 }));
    await settle(page);
    assert.ok(ctx.zooms.length > 0, 'new tiles after the move');
    assert.ok(!ctx.zooms.includes(base), `no base-img tiles (level ${base}) after the sharp copy is in: ${[...new Set(ctx.zooms)]}`);
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('High at 1x, and the whole Bay: no sharp copy where it gains nothing', async () => {
  const ctx = await context({ dpr: 1, store: at(BRIDGE) });
  try {
    const page = await open(ctx, 'quality=high');
    await settle(page); await page.waitForTimeout(1500);
    const s = await page.evaluate(() => window.nvrQuality.imagery());
    assert.deepEqual([s.wantHd, s.hd], [false, 'off'], 'a 1x screen already gets a picture pixel per screen pixel');
    assert.equal(await style(page, 'base-img-hd'), null);
    assert.ok(s.graded, 'the grade still applies on High');
  } finally { await ctx.close(); }
  const whole = await context({ dpr: 3 });
  try {
    const page = await open(whole, 'quality=high');
    await hdShown(page); await settle(page);
    const z = await page.evaluate(() => window.nvrView().zoom);
    assert.ok(z < 8, `the whole Bay opens below zoom 8 (${z})`);
    assert.ok(!whole.zooms.includes(Math.round(z + 2)), `no sharp tiles below zoom 8: ${[...new Set(whole.zooms)]}`);
  } finally { await whole.close(); }
});

test('High is graded; a step down puts the Standard picture back exactly', async () => {
  const std = await context({ store: at(POTOMAC) });
  let want;
  try {
    const page = await open(std, 'quality=standard');
    await settle(page);
    want = await share(page, STD);
    assert.ok(want > 0.1, `Standard: land shows the Standard paint ${STD} (${(want * 100).toFixed(1)}%)`);
    assert.equal(await share(page, HIGH), 0, 'and never the High grade');
  } finally { await std.close(); }
  const ctx = await context({ store: at(POTOMAC) });
  try {
    const page = await open(ctx, 'quality=high');
    await hdShown(page); await settle(page);
    const graded = await share(page, HIGH);
    assert.ok(Math.abs(graded - want) < 0.02, `High: the same land, graded ${HIGH} (${(graded * 100).toFixed(1)}% against ${(want * 100).toFixed(1)}%)`);
    assert.ok(await share(page, STD) < 0.002, 'and no Standard paint left');
    assert.ok(await share(page, GROUND_HIGH) < 0.002, 'no bare ground once the tiles are in');
    await page.evaluate(() => window.nvrQuality.stepDown('test'));
    await page.waitForFunction(() => window.nvrQuality.imagery().hd === 'off', null, { timeout: 10000 });
    await page.waitForTimeout(600); await settle(page);
    const back = await share(page, STD);
    assert.ok(Math.abs(back - want) < 0.01, `after the step down: Standard paint on the same land (${(back * 100).toFixed(1)}%)`);
    assert.equal(await share(page, HIGH), 0, 'no graded picture left');
    assert.equal(await style(page, 'base-img-hd'), null, 'the sharp copy is gone');
    assert.equal((await page.evaluate(() => window.nvrQuality.info())).tier, 'standard');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('nvr-hot-quality')).tier), 'standard', 'kept for the next visit');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('reduced motion: the sharp copy comes in without a fade', async () => {
  const ctx = await context({ store: at(BRIDGE), reduced: true });
  try {
    const page = await open(ctx, 'quality=high');
    await hdShown(page);
    const hd = await style(page, 'base-img-hd');
    assert.equal(hd.paint['raster-fade-duration'], 0, 'no tile fade');
    assert.equal(hd.paint['raster-opacity-transition']?.duration, 0, 'and the sharp copy comes in at once, not over 0.4 s');
    assert.equal((await style(page, 'base-img')).paint['raster-fade-duration'], 0, 'the base picture too');
  } finally { await ctx.close(); }
});

// The coarse copy is only a fallback: it lies under base-img and the sharp
// copy, so wherever they have their tiles it cannot be seen. With per-tile
// stand-ins, hiding it changes nothing on a settled map, below zoom 8 (the
// whole Bay, base-img's own picture) or above (the sharp copy).
test('High: the coarse copy lies under the picture and never covers it', async () => {
  for (const [name, store] of [['whole Bay', {}], ['Lower Potomac', at(POTOMAC)]]) {
    const ctx = await context({ stub: true, store });
    try {
      const page = await open(ctx, 'quality=high');
      await hdShown(page); await waterShown(page); await settle(page);
      const ids = await page.evaluate(() => window.__nvrMap().getStyle().layers.map(l => l.id));
      const i = id => ids.indexOf(id);
      assert.ok(i('land') < i('base-img-lo') && i('base-img-lo') < i('base-img') && i('base-img') < i('base-img-hd') && i('base-img-hd') < i('base-fill'),
        `${name}: land, base-img-lo, base-img, base-img-hd, base-fill (${ids.slice(0, 8).join(' ')})`);
      const clip = { x: 0, y: 120, width: 390, height: 440 };
      const a = await page.screenshot({ clip });
      await page.evaluate(() => window.__nvrMap().setLayoutProperty('base-img-lo', 'visibility', 'none'));
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      const b = await page.screenshot({ clip });
      const diff = await page.evaluate(async ([x, y]) => {
        const px = async b64 => { const im = new Image(); im.src = `data:image/png;base64,${b64}`; await im.decode(); const c = new OffscreenCanvas(im.width, im.height).getContext('2d'); c.drawImage(im, 0, 0); return c.getImageData(0, 0, im.width, im.height).data; };
        const p = await px(x), q = await px(y); let n = 0;
        for (let k = 0; k < p.length; k += 4) if (Math.abs(p[k] - q[k]) + Math.abs(p[k + 1] - q[k + 1]) + Math.abs(p[k + 2] - q[k + 2]) > 6) n++;
        return n / (p.length / 4);
      }, [a.toString('base64'), b.toString('base64')]);
      assert.ok(diff < 0.001, `${name}: hiding the coarse copy changes ${(diff * 100).toFixed(2)}% of the map (should be none)`);
    } finally { await ctx.close(); }
  }
});

// A step down after moving to a place base-img has never drawn (its tiles
// are not in MapLibre's cache): the sharp copy stays until base-img's tiles
// are in, so the land never shows bare ground.
// The moving watch steps down from inside the map's 'render' event, so the
// test does both: from outside, and from inside a render listener.
for (const from of ['outside', 'a render listener']) test(`a step down after moving (${from}): no bare ground while the Standard picture loads`, async t => {
  const ctx = await context({ store: at(POTOMAC) });
  try {
    const page = await open(ctx, 'quality=high');
    await hdShown(page); await settle(page);
    await page.evaluate(() => window.__nvrMap().jumpTo({ center: [-76.2, 38.4], zoom: 11.5 }));
    await settle(page);
    // From here every picture takes 1.2 s.
    await ctx.unroute(USGS);
    const body = png(256, 256, () => TILE);
    await ctx.route(USGS, async r => { await new Promise(x => setTimeout(x, 1200)); r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'image/png' }, body }); });
    if (from === 'outside') await page.evaluate(() => window.nvrQuality.stepDown('test'));
    else await page.evaluate(() => new Promise(done => {
      const m = window.__nvrMap();
      const on = () => { m.off('render', on); window.nvrQuality.stepDown('test'); done(); };
      m.on('render', on); m.triggerRepaint();
    }));
    const bare = [], t0 = Date.now();
    for (const ms of [50, 250, 600, 1000]) { await page.waitForTimeout(Math.max(0, ms - (Date.now() - t0))); bare.push(await share(page, GROUND_STD)); }
    t.diagnostic(`bare ground after the step down: ${bare.map(x => (x * 100).toFixed(2) + '%').join(', ')}`);
    assert.ok(Math.max(...bare) < 0.005, `no bare ground at 50, 250, 600 and 1000 ms (${bare.map(x => (x * 100).toFixed(2)).join(', ')}%)`);
    await page.waitForFunction(() => !window.__nvrMap().getLayer('base-img-hd'), null, { timeout: 15000 });
    await page.waitForTimeout(300);
    assert.ok(await share(page, STD) > 0.1, 'then the Standard picture, with the sharp copy gone');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

// The forecast's still arrows work on High as on Standard: with reduced
// motion, and as the slow-phone fallback (here forced by slowing the CPU).
test('High: reduced motion shows still arrows, with the reason', async () => {
  const ctx = await context({ store: at(POTOMAC), reduced: true });
  try {
    const page = await open(ctx, 'quality=high');
    await hdShown(page);
    await setState(page, STATES.find(x => x.id === 'wind'));
    await page.waitForFunction(() => { const n = document.querySelector('#fc-still'); return n && !n.hidden; }, null, { timeout: 30000 });
    assert.match(await page.textContent('#fc-still'), /reduced motion/);
    const st = await page.evaluate(() => window.nvrForecastStats.get());
    assert.equal(st.still, true, 'nothing moves');
    assert.ok(st.marks > 10, `still arrows are drawn (${st.marks})`);
  } finally { await ctx.close(); }
});

test('High: a phone too slow for the streaks gets the slow-phone fallback, then still arrows', async () => {
  const ctx = await context({ store: at(POTOMAC) });
  try {
    const page = await openMap(ctx, `${server.url}/map/?quality=high&fx=-seafloor&waves=0&tour=0`, { hold: false });
    await hdShown(page);
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
    await setState(page, STATES.find(x => x.id === 'wind'));
    await page.waitForFunction(() => window.nvrForecastStats.get().still === true, null, { timeout: 120000 });
    assert.match(await page.textContent('#fc-still'), /keep the map smooth/);
    assert.equal((await page.evaluate(() => window.nvrQuality.info())).tier, 'high', 'pinned: the streaks step down on their own, as before');
  } finally { await ctx.close(); }
});

test('panning with slow pictures: High shows no more bare ground than Standard', async t => {
  const bare = {};
  for (const tier of ['standard', 'high']) {
    const ctx = await context({ store: at(POTOMAC) });
    try {
      const page = await open(ctx, `quality=${tier}`);
      if (tier === 'high') await hdShown(page);
      await settle(page);
      // From here every picture takes 800 ms.
      await ctx.unroute(USGS);
      const body = png(256, 256, () => TILE);
      await ctx.route(USGS, async r => { await new Promise(x => setTimeout(x, 800)); r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'image/png' }, body }); });
      const ground = tier === 'high' ? GROUND_HIGH : GROUND_STD, frames = [];
      await page.mouse.move(330, 520); await page.mouse.down();
      for (let i = 1; i <= 12; i++) { await page.mouse.move(330 - i * 22, 520 - i * 28, { steps: 3 }); frames.push(await share(page, ground)); }
      await page.mouse.up();
      bare[tier] = Math.max(...frames);
    } finally { await ctx.close(); }
  }
  t.diagnostic(`worst frame bare: High ${(bare.high * 100).toFixed(2)}%, Standard ${(bare.standard * 100).toFixed(2)}%`);
  assert.ok(bare.high <= Math.max(0.01, bare.standard + 0.002), `worst frame: High ${(bare.high * 100).toFixed(2)}% bare, Standard ${(bare.standard * 100).toFixed(2)}%`);
});

test('the imagery server failing: the dark chart, a note, and a map that still works, on both tiers', async () => {
  for (const tier of ['standard', 'high']) {
    const ctx = await context({ store: at(BRIDGE), fail: true });
    try {
      const page = await open(ctx, `quality=${tier}`);
      await page.waitForFunction(() => { const n = document.querySelector('#base-note'); return n && !n.hidden; }, null, { timeout: 30000 });
      assert.match(await page.textContent('#base-note'), /not answering/);
      assert.ok(await page.$eval('#layer-list input[data-base][value="chart"]', e => e.checked), `${tier}: the dark background is chosen`);
      const before = await page.evaluate(() => window.nvrView());
      await page.mouse.move(200, 400); await page.mouse.down(); await page.mouse.move(120, 330, { steps: 5 }); await page.mouse.up();
      await page.waitForTimeout(500);
      const now = await page.evaluate(() => window.nvrView());
      assert.ok(Math.abs(now.lng - before.lng) + Math.abs(now.lat - before.lat) > 1e-4, `${tier}: the map still moves`);
      assert.deepEqual(page.errors, [], `${tier}: no page errors`);
    } finally { await ctx.close(); }
  }
});

test('flat and north up: Shift with the arrow keys and a two-finger twist neither turn nor tilt the map', async () => {
  const ctx = await context({ store: at(BRIDGE) });
  try {
    const page = await open(ctx, 'quality=standard');
    await settle(page);
    assert.equal((await page.evaluate(() => window.nvrCamera())).maxPitch, 0);
    await page.focus('canvas.maplibregl-canvas');
    for (const k of ['Shift+ArrowLeft', 'Shift+ArrowRight', 'Shift+ArrowUp', 'Shift+ArrowDown', 'Shift+ArrowLeft']) { await page.keyboard.press(k); await page.waitForTimeout(350); }
    let cam = await page.evaluate(() => window.nvrCamera());
    assert.deepEqual([cam.bearing, cam.pitch], [0, 0], 'keys');
    // Two fingers turning 60 degrees about the screen's middle.
    const cdp = await ctx.newCDPSession(page), cx = 195, cy = 400, r = 80;
    const pts = a => [0, Math.PI].map((o, i) => ({ x: cx + r * Math.cos(a + o), y: cy + r * Math.sin(a + o), id: i, radiusX: 2, radiusY: 2, force: 1 }));
    const twist = async () => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts(0) });
      for (let i = 1; i <= 12; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts((i * Math.PI) / 36) }); await page.waitForTimeout(30); }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.waitForTimeout(500);
      return page.evaluate(() => window.nvrCamera());
    };
    cam = await twist();
    assert.deepEqual([cam.bearing, cam.pitch], [0, 0], 'two-finger twist');
    // The same gesture does turn a map that allows turning, so the check above means something.
    await page.evaluate(() => window.__nvrMap().touchZoomRotate.enableRotation());
    cam = await twist();
    assert.ok(Math.abs(cam.bearing) > 10, `control: the twist turns a map that allows it (${cam.bearing.toFixed(1)} degrees)`);
  } finally { await ctx.close(); }
});

test('credits: the About page credits every source of the map and links NOAA\u2019s chart agreement', async () => {
  const ctx = await context();
  try {
    const page = await open(ctx, 'quality=standard');
    assert.match(await page.getAttribute('#about-link', 'href'), /^about\.html/, 'the map links to the About page');
    await page.goto(`${server.url}/map/about.html`);
    const text = await page.textContent('main');
    for (const s of ['USGS The National Map', 'NAIP', 'Blue Marble', 'Landsat', 'Geographic Names Information System', 'National Hydrography Dataset', 'MapLibre', 'NOAA'])
      assert.ok(text.includes(s), `About credits ${s}`);
    assert.ok(await page.$('a[href="https://charts.noaa.gov/ENCs/Agreement.shtml"]'), 'the ENC user agreement is linked');
    assert.ok(await page.$('a[href="https://charts.noaa.gov/"]'), 'NOAA\u2019s chart site is linked');
  } finally { await ctx.close(); }
});
