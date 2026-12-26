// The sculpted seafloor (site/map/seafloor.js) in a real browser (Chromium
// through Playwright, software graphics), on the High tier only. Run:
// npm run test:seafloor (not part of `npm test`, which has no browser).
//
// The seafloor's files come from a test fixture shaped like
// site/map/seafloor/, served at /map/seafloor/ in its place
// (tools/visual/page.mjs seafloorFixture): the newest real cut
// (tests/fixtures/seafloor-<date>/, tools/relief/pack.py fixture) once there
// is one, else the stub (tests/fixtures/seafloor-stub/, pack.py stub: the
// depth tiles through the seafloor's colours, with no light). SEAFLOOR_FIXTURE
// names another folder, or 'site' for site/map/seafloor/ itself. A fixture
// holds zooms 7 and 8 over the whole box and each test view's own screen
// (VIEWS below, the same as pack.py FIXTURE_VIEWS); off them the map finds no
// tile and shows the depth. The pictures of the shore and the wash under the
// forecast are the seafloor's own only on a real cut: on the stub they are
// measured, printed and skipped.
//
// The satellite pictures are stand-ins of one green, so water (the charts'
// blues, the depth, the seafloor) and the picture can be told apart. The
// pixel tests read the map's own canvas (its drawing buffer kept), so no
// part of the interface over the map is counted.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { serveFixtures, phoneContext, openMap, settle, highSettled, setState, setBase, fxOff, seafloorFixture, STATES, REPO, DATA, SETTLE_MS, launchChromium } from '../tools/visual/page.mjs';
import { png, USGS } from '../tools/visual/tiles.mjs';
import { route } from './seafloor-manifest.mjs';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = createRequire(process.cwd() + '/')('playwright')); }

const FIX = seafloorFixture();
const M = FIX.manifest;
// The pictures are the seafloor's own (lit, with its own shoreline) only on a
// real cut or the built files; the stub is flat colour with the depth's shore.
const REAL = FIX.kind === 'cut' || FIX.kind === 'site' || FIX.kind === 'build';
// Virginia's data after the visual tests' copy: moving the map into Virginia
// brings Virginia's charts (tests/fixtures/water-va-2026-12-19/README.md).
const server = await serveFixtures(REPO, { snap: [DATA, path.join(REPO, 'tests', 'fixtures', 'water-va-2026-12-19')], seafloor: FIX.dir });
const browser = await launchChromium(chromium);
after(async () => { await browser.close(); await server.close(); });
console.log(`# seafloor fixture: ${FIX.label} (${FIX.kind}, build ${M.build})`);

// The test views (tools/relief/pack.py FIXTURE_VIEWS): the shore views of
// the water tests, the Bay Bridge, mid-Bay at zoom 9 (the top file), GAP
// (open water where the fixture leaves one tile out) and the Bay's mouth.
const DEAL = { center: [-75.94, 38.17], zoom: 14 };
const SAXIS = { center: [-75.72, 37.93], zoom: 13, va: true };
const KENT = { center: [-76.33, 38.97], zoom: 14 };
const BRIDGE = { center: [-76.385, 38.99], zoom: 12.5 };
const MID = { center: [-76.42, 38.62], zoom: 9 };
const GAP = { center: [-76.38, 38.45], zoom: 13 };
const MOUTH = { center: [-76.02, 37.03], zoom: 12 };
const VIEWS = { DEAL, SAXIS, KENT, BRIDGE, MID, GAP, MOUTH };
// Land inside the box, in a band's rows: the fixture has no tile there, as
// the build writes none over land.
const LAND = { center: [-76.75, 39.15], zoom: 12 };
const TILE = [90, 120, 70];
// The map's pixels counted: below the top controls, above the sign-up and time bar (CSS px).
const REGION = { x: 0, y: 120, w: 390, h: 440 };

// ---------- the page ----------
// In the page: the map's picture read from its canvas (the drawing buffer is
// kept), masks of it kept under a name, and the seafloor's state and opacity
// at every frame.
const LIB = () => {
  const K = {
    green: (r, g, b) => g > 200 && r < 80 && b < 80,
    magenta: (r, g, b) => r > 200 && g < 60 && b > 200,
    // Water: the charts' blues, the depth, the seafloor (blue above green above red).
    blue: (r, g, b) => b > r + 15 && b >= g && b > 40,
  };
  const S = window.__sf = { shots: {}, masks: {}, states: [], ops: null, errors: [], marks: {} };
  S.map = () => window.__nvrMap?.();
  // The map's last frame at CSS pixels, from its own canvas (no interface over it).
  S.grab = name => {
    const c = document.querySelector('.maplibregl-canvas'), r = c.getBoundingClientRect(), w = Math.round(r.width), h = Math.round(r.height);
    const o = new OffscreenCanvas(w, h), g = o.getContext('2d', { willReadFrequently: true }); g.drawImage(c, 0, 0, w, h);
    S.shots[name] = { w, h, x: r.left, y: r.top, d: g.getImageData(0, 0, w, h).data };
    return [w, h];
  };
  // A region of the page (CSS px) in a shot's own pixels.
  const box = (s, R) => ({ x0: Math.max(0, Math.round(R.x - s.x)), y0: Math.max(0, Math.round(R.y - s.y)), x1: Math.min(s.w, Math.round(R.x - s.x + R.w)), y1: Math.min(s.h, Math.round(R.y - s.y + R.h)) });
  S.mask = (name, shot, kind, R) => {
    // kind: a name in K, or '!name' for its opposite.
    const s = S.shots[shot], b = box(s, R), W = b.x1 - b.x0, H = b.y1 - b.y0, m = new Uint8Array(W * H), not = kind[0] === '!', f = K[not ? kind.slice(1) : kind];
    let n = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = ((b.y0 + y) * s.w + b.x0 + x) * 4; if (f(s.d[i], s.d[i + 1], s.d[i + 2]) !== not) { m[y * W + x] = 1; n++; } }
    m.W = W; m.H = H; S.masks[name] = m;
    return n;
  };
  // Pixels in every one of `all` and in none of `none`.
  S.count = (all, none = []) => { const A = all.map(k => S.masks[k]), N = none.map(k => S.masks[k]); let c = 0; for (let i = 0; i < A[0].length; i++) if (A.every(m => m[i]) && !N.some(m => m[i])) c++; return c; };
  // A mask grown by r pixels each way.
  S.grow = (src, dst, r) => {
    const m = S.masks[src], W = m.W, H = m.H, o = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { if (!m[y * W + x]) continue; for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const X = x + dx, Y = y + dy; if (X >= 0 && Y >= 0 && X < W && Y < H) o[Y * W + X] = 1; } }
    o.W = W; o.H = H; S.masks[dst] = o;
  };
  // Two shots compared in a region: how many pixels, and how many within tol on every channel.
  S.same = (a, b, R, tol = 2) => {
    const A = S.shots[a], B = S.shots[b], q = box(A, R); let n = 0, same = 0;
    for (let y = q.y0; y < q.y1; y++) for (let x = q.x0; x < q.x1; x++) { const i = (y * A.w + x) * 4; n++; if (Math.abs(A.d[i] - B.d[i]) <= tol && Math.abs(A.d[i + 1] - B.d[i + 1]) <= tol && Math.abs(A.d[i + 2] - B.d[i + 2]) <= tol) same++; }
    return { n, same };
  };
  // The same, over the union of some map tiles' squares inside a region.
  S.sameInTiles = (a, b, tiles, R, tol = 2) => {
    const A = S.shots[a], B = S.shots[b], q = box(A, R), seen = new Uint8Array(A.w * A.h); let n = 0, same = 0;
    for (const [z, x, y] of tiles) {
      const t = S.tileRect(z, x, y), u = box(A, t);
      for (let yy = Math.max(u.y0, q.y0); yy < Math.min(u.y1, q.y1); yy++) for (let xx = Math.max(u.x0, q.x0); xx < Math.min(u.x1, q.x1); xx++) {
        const k = yy * A.w + xx; if (seen[k]) continue; seen[k] = 1; n++;
        const i = k * 4; if (Math.abs(A.d[i] - B.d[i]) <= tol && Math.abs(A.d[i + 1] - B.d[i + 1]) <= tol && Math.abs(A.d[i + 2] - B.d[i + 2]) <= tol) same++;
      }
    }
    return { n, same };
  };
  // A map tile's square on the page (CSS px).
  S.tileRect = (z, x, y) => {
    const m = S.map(), n = 2 ** z, lon = i => (i / n) * 360 - 180, lat = j => (Math.atan(Math.sinh(Math.PI * (1 - (2 * j) / n))) * 180) / Math.PI;
    const a = m.project([lon(x), lat(y)]), b = m.project([lon(x + 1), lat(y + 1)]), r = m.getCanvas().getBoundingClientRect();
    return { x: r.left + a.x, y: r.top + a.y, w: b.x - a.x, h: b.y - a.y };
  };
  // Everything but the seafloor hidden, over one colour (the background 'land').
  S.alone = bg => {
    const m = S.map();
    for (const id of m.getLayersOrder()) if (id !== 'land' && id !== 'seafloor') m.setLayoutProperty(id, 'visibility', 'none');
    m.setPaintProperty('land', 'background-color', bg);
  };
  // The seafloor's opacity as drawn (MapLibre's value in its transition), or null.
  S.drawn = () => { const l = S.map()?.style?.getLayer('seafloor'); return l ? l.paint.get('raster-opacity') : null; };
  // Every frame: the seafloor's state, and while S.ops is a list, its opacity drawn and set.
  const loop = () => {
    const st = window.nvrQuality?.seafloor?.();
    if (st && st.state !== S.states.at(-1)?.[1]) S.states.push([performance.now(), st.state]);
    if (S.ops && st) S.ops.push([performance.now(), S.drawn(), st.opacity]);
    if (S.rec) S.rec.step();
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  // Each frame's picture at 39 x 84 px: mean brightness, water-blue pixels,
  // and pixels not of the background colour (green) when the seafloor is alone.
  S.startRec = () => {
    const C = new OffscreenCanvas(39, 84), g = C.getContext('2d', { willReadFrequently: true }), out = [], t0 = performance.now();
    S.rec = { out, step() {
      const c = document.querySelector('.maplibregl-canvas'); if (!c) return;
      g.drawImage(c, 0, 0, 39, 84);
      const d = g.getImageData(0, 0, 39, 84).data; let lum = 0, blue = 0, sea = 0;
      for (let i = 0; i < d.length; i += 4) { lum += (d[i] + d[i + 1] + d[i + 2]) / 3; if (K.blue(d[i], d[i + 1], d[i + 2])) blue++; if (!K.green(d[i], d[i + 1], d[i + 2])) sea++; }
      out.push({ t: performance.now() - t0, lum: lum / (d.length / 4), blue, sea, state: window.nvrQuality?.seafloor?.().state });
    } };
  };
  S.stopRec = () => { const r = S.rec?.out || []; S.rec = null; return r; };
  // When the page said the map was ready, and the map's first idle (the
  // seafloor may load only after both), and when each of the seafloor's
  // files was first asked for (the browser's own timings).
  new MutationObserver(() => { if (!S.marks.ready && document.body?.dataset.mapReady) S.marks.ready = performance.now(); })
    .observe(document, { subtree: true, attributes: true, attributeFilter: ['data-map-ready'] });
  let ml;
  Object.defineProperty(window, 'maplibregl', { configurable: true, get: () => ml, set(v) {
    ml = v; const fire = v.Map.prototype.fire;
    v.Map.prototype.fire = function (e, ...a) {
      const t = typeof e === 'string' ? e : e?.type;
      if (t === 'idle' && !S.marks.idle) S.marks.idle = performance.now();
      // A tile of the seafloor that failed: its square, for the tests of failures.
      if (t === 'error' && e?.sourceId === 'seafloor') S.errors.push(e.tile ? { tile: e.tile.tileID?.canonical ? { z: e.tile.tileID.canonical.z, x: e.tile.tileID.canonical.x, y: e.tile.tileID.canonical.y } : null } : { tile: null, message: String(e.error?.message || e.error) });
      return fire.call(this, e, ...a);
    };
  } });
  try { performance.setResourceTimingBufferSize(20000); } catch { /* old browser */ }
  S.files = [];
  new PerformanceObserver(l => { for (const e of l.getEntries()) if (/\/map\/seafloor(\.js|\/)/.test(new URL(e.name).pathname)) S.files.push({ t: e.startTime, end: e.responseEnd, path: new URL(e.name).pathname }); }).observe({ type: 'resource', buffered: true });
};

// A phone (1x unless asked) on Satellite at a view, the stand-in imagery all
// one green, the map's drawing buffer kept (each frame can be read back),
// and every request for the seafloor's code or files kept in ctx.sea.
async function context({ view = BRIDGE, store = {}, reduced = false, saveData = false, dpr = 1, route = null } = {}) {
  const ctx = await phoneContext(browser, { dpr, clock: 'shim', tiles: { mode: 'net' }, store: { 'nvr-hot-base': 'sat', 'nvr-hot-tour': 'done', ...(view ? at(view) : {}), ...store } });
  const body = png(256, 256, () => TILE);
  await ctx.route(USGS, r => r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'image/png' }, body }));
  await ctx.addInitScript(() => { const g = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (t, o) { if (/webgl/.test(t)) o = { ...(o || {}), preserveDrawingBuffer: true }; return g.call(this, t, o); }; });
  if (reduced) await ctx.addInitScript(() => { const mm = window.matchMedia.bind(window); window.matchMedia = q => (/prefers-reduced-motion: *reduce/.test(q) ? { matches: true, media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : mm(q)); });
  // A browser told to save data (quality.js reads navigator.connection.saveData).
  if (saveData) await ctx.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'connection', { configurable: true, get: () => ({ saveData: true, effectiveType: '4g', addEventListener() {}, removeEventListener() {} }) }); });
  await ctx.addInitScript(LIB);
  ctx.sea = [];
  ctx.on('request', r => { const u = new URL(r.url()); if (/^\/map\/seafloor(\.js$|\/)/.test(u.pathname)) ctx.sea.push({ t: Date.now(), path: u.pathname, range: r.headers().range || null }); });
  if (route) await route(ctx);
  return ctx;
}
const at = view => ({ 'nvr-hot-view': { center: view.center, zoom: view.zoom, layers: [], heat: false } });
const open = (ctx, query = 'quality=high') => openMap(ctx, `${server.url}/map/?${query}&waves=0&tour=0`);
const sea = page => page.evaluate(() => window.nvrQuality.seafloor());
const ids = page => page.evaluate(() => window.__nvrMap().getLayersOrder());
const jump = (page, v) => page.evaluate(([c, z]) => { window.nvrJump(c, z); }, [v.center, v.zoom]);
const frames = (page, n = 2) => page.evaluate(k => new Promise(r => { const f = () => (k-- > 0 ? requestAnimationFrame(f) : r()); f(); }), n);
// The seafloor in a final state (shown or failed), then every High extra in and the map still.
async function shown(page, want = ['shown']) {
  await page.waitForFunction(w => w.includes(window.nvrQuality.seafloor().state), want, { timeout: SETTLE_MS });
  assert.ok(await highSettled(page) >= 0, `the High extras were not in: ${page.highPending?.join(', ')}`);
}
// Virginia's charts come onto the map when Virginia is shown: the map opens
// on Maryland and switches when it is moved into Virginia's places (as
// tests/water.browser.mjs does), then goes to the view.
async function toView(page, v) {
  if (v.va) {
    await jump(page, { center: [-76.2, 37.1], zoom: 9.5 });
    await page.waitForFunction(() => window.nvrGroup()?.id === 'va' && !window.nvrGroup().switching, null, { timeout: 30000 });
    await page.waitForFunction(() => window.nvrQuality.shore().groups['-va'] === 'shown', null, { timeout: SETTLE_MS });
  }
  await jump(page, v);
  await settle(page);
}
const headers = ctx => ctx.sea.filter(r => /\.pmtiles$/.test(r.path) && /^bytes=0-/.test(r.range || ''));
const pct = (a, b) => (b ? ((100 * a) / b).toFixed(2) : '0.00');
// No frame darker, emptier of water or emptier of seafloor than both ends allow.
function noBlank(rec, label, keys = ['lum', 'blue']) {
  const head = rec.slice(0, 5), tail = rec.slice(-5);
  const lo = k => Math.min(Math.min(...head.map(r => r[k])), Math.min(...tail.map(r => r[k])));
  for (const k of keys) for (const r of rec) assert.ok(r[k] >= 0.8 * lo(k), `${label}: a frame at ${Math.round(r.t)} ms lost its ${k} (${r[k].toFixed?.(1) ?? r[k]} against ${lo(k).toFixed?.(1) ?? lo(k)})`);
}

// The fixture holds the views this suite looks at (its README lists them).
test('the fixture holds the views this suite uses', t => {
  if (!FIX.dir) return t.skip(`${FIX.label}: the built seafloor covers every view`);
  const readme = path.join(FIX.dir, 'README.md');
  if (!fs.existsSync(readme)) return t.skip(`${FIX.label} has no README.md listing its views`);
  const text = fs.readFileSync(readme, 'utf8');
  for (const [name, v] of Object.entries(VIEWS)) {
    const m = new RegExp(`- ${name}: (-?[\\d.]+), (-?[\\d.]+) at map zoom ([\\d.]+)`).exec(text);
    assert.ok(m, `${FIX.label}/README.md lists the ${name} view`);
    assert.deepEqual([+m[1], +m[2], +m[3]], [...v.center, v.zoom], `${name}: the fixture's view is this suite's`);
  }
  assert.ok(!M.fixture || M.fixture.left_out, 'the fixture leaves one tile out on purpose');
});

// 1. The first view: nothing of the seafloor before the map is ready and
// first idle; then it is added and fades in, with no blank frame.
test('first view: no seafloor request before the map is ready and still; then adding, then shown, with no blank frame', async t => {
  const ctx = await context({ view: BRIDGE });
  try {
    const page = await open(ctx);
    await page.evaluate(() => window.__sf.startRec());
    await page.waitForFunction(() => ['shown', 'failed'].includes(window.nvrQuality.seafloor().state), null, { timeout: SETTLE_MS });
    await page.waitForTimeout(600);
    const rec = await page.evaluate(() => window.__sf.stopRec());
    const { marks, files, states } = await page.evaluate(() => ({ marks: window.__sf.marks, files: window.__sf.files, states: window.__sf.states }));
    t.diagnostic(`map ready ${Math.round(marks.ready)} ms, first idle ${Math.round(marks.idle)} ms, first seafloor request ${Math.round(files[0]?.t)} ms (${files[0]?.path}); states ${states.map(s => `${s[1]}@${Math.round(s[0])}`).join(' ')}; ${rec.length} frames`);
    assert.ok(marks.ready > 0 && marks.idle > 0, 'the map was ready and idle');
    assert.ok(files.length > 0, 'the seafloor was asked for');
    assert.equal(files[0].path, '/map/seafloor.js', 'its code first');
    for (const f of files) assert.ok(f.t >= marks.ready && f.t >= marks.idle, `${f.path} asked for at ${Math.round(f.t)} ms, before the map was ready (${Math.round(marks.ready)}) and idle (${Math.round(marks.idle)})`);
    assert.deepEqual(states.map(s => s[1]), ['off', 'adding', 'shown'], 'off, then adding, then shown');
    const s = await sea(page);
    assert.equal(s.opacity, 1); assert.equal(s.level, 1); assert.equal(s.build, M.build);
    assert.ok(s.files.length >= 2 && s.files[0] === M.files[0].name, `the top file's header first, then a band's: ${s.files}`);
    assert.ok(rec.length > 10, `frames were recorded (${rec.length})`);
    noBlank(rec, 'first view');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

// 2. A slow server: the seafloor never holds the map up, and reads as
// adding until its tiles are in.
test('slow seafloor files: the map is ready as soon as without them, and the seafloor reads adding until its tiles are in', async t => {
  // The page's own clock throughout: when the map was ready, when the
  // seafloor's state changed (checked every frame), and when each of its
  // files was asked for and came in (the browser's timings, which include
  // the 2.5 s each slow file waits).
  const runs = {};
  for (const slow of [false, true]) {
    const ctx = await context({ view: BRIDGE, route: slow ? c => c.route('**/map/seafloor/**', async r => { await new Promise(x => setTimeout(x, 2500)); await r.continue().catch(() => {}); }) : null });
    try {
      const page = await open(ctx);
      await page.waitForFunction(() => ['shown', 'failed'].includes(window.nvrQuality.seafloor().state), null, { timeout: SETTLE_MS });
      runs[slow] = await page.evaluate(() => ({ marks: window.__sf.marks, files: window.__sf.files, states: window.__sf.states }));
      assert.equal((await sea(page)).state, 'shown', `${slow ? 'slow' : 'normal'}: the seafloor is shown in the end`);
      assert.deepEqual(page.errors, []);
    } finally { await ctx.close(); }
  }
  const fast = runs.false, { marks, files, states } = runs.true;
  const at = st => states.find(x => x[1] === st)?.[0];
  const sf = files.filter(f => f.path.startsWith('/map/seafloor/')), adding = at('adding'), shownAt = at('shown');
  const before = sf.filter(f => f.t < shownAt), late = before.filter(f => f.end > shownAt);
  t.diagnostic(`map ready ${Math.round(fast.marks.ready)} ms, with slow seafloor files ${Math.round(marks.ready)} ms; adding at ${Math.round(adding)} ms, the list asked for at ${Math.round(sf[0]?.t)} ms, shown at ${Math.round(shownAt)} ms; ${before.length} files in before it, the last at ${Math.round(Math.max(...before.map(f => f.end)))} ms`);
  // Ready no later than the delay itself would push it (each file waits 2.5 s).
  assert.ok(marks.ready - fast.marks.ready < 2500, `the map was ready ${Math.round(marks.ready - fast.marks.ready)} ms later with slow seafloor files`);
  assert.ok(sf.length >= 3 && sf[0].t >= marks.ready, 'its files were asked for after the map was ready');
  assert.deepEqual(states.map(x => x[1]), ['off', 'adding', 'shown'], 'off, adding, shown');
  // Adding while the list was on its way (the state is read once a frame), until the files asked for before then were all in.
  assert.ok(adding < sf[0].end, `adding (${Math.round(adding)} ms) while the list was on its way (${Math.round(sf[0].t)} to ${Math.round(sf[0].end)} ms)`);
  assert.deepEqual(late.map(f => f.path), [], 'shown only once the files asked for before it were in');
  // The list, then a header, then the tiles: at least three waits of 2.5 s one after another.
  assert.ok(shownAt - sf[0].t >= 3 * 2500 - 50, `shown ${Math.round(shownAt - sf[0].t)} ms after the list was asked for (each file waits 2.5 s)`);
});

// 3. Reduced motion: no fade in, and no fade between levels.
test('reduced motion: the seafloor comes in with no fade and no transition', async () => {
  const ctx = await context({ view: BRIDGE, reduced: true });
  try {
    const page = await open(ctx);
    await page.evaluate(() => { window.__sf.ops = []; });
    await shown(page);
    const p = await page.evaluate(() => { const m = window.__nvrMap(); return { fade: m.getPaintProperty('seafloor', 'raster-fade-duration'), tr: m.getPaintProperty('seafloor', 'raster-opacity-transition') }; });
    assert.equal(p.fade, 0, 'raster-fade-duration 0');
    assert.equal(p.tr?.duration, 0, 'raster-opacity-transition 0');
    const ops = await page.evaluate(() => window.__sf.ops.filter(o => o[1] != null));
    const between = ops.filter(o => o[1] > 0.02 && o[1] < 0.98);
    assert.ok(ops.length > 0, 'frames were drawn with the seafloor');
    assert.deepEqual(between, [], 'no frame drew the seafloor part way faded');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

// 4. Where it is drawn: over the depth and every group's chart water, under
// every group's contour lines, the forecast colour and the land.
function orderProblems(L) {
  const i = id => L.indexOf(id), all = re => L.map((x, k) => (re.test(x) ? k : -1)).filter(k => k >= 0), sf = i('seafloor'), out = [];
  if (sf < 0) return ['no seafloor layer'];
  for (const k of all(/^deep[45](-|$)/)) if (k > sf) out.push(`${L[k]} over the seafloor`);
  if (i('depth') > sf) out.push('depth over the seafloor');
  for (const k of all(/^contour(-|$)/)) if (k < sf) out.push(`${L[k]} under the seafloor`);
  for (const k of [...all(/^land[45](-|$)/), ...all(/^shore[45](-|$)/), i('fc-gl')].filter(k => k >= 0)) if (k < sf) out.push(`${L[k]} under the seafloor`);
  // The chain of the unit test (tests/seafloor.test.mjs), for the layers present.
  const chain = ['deep5-va', 'depth', 'seafloor', 'contour', 'contour-va', 'fc-gl', 'land4'].filter(x => i(x) >= 0);
  for (let k = 1; k < chain.length; k++) if (i(chain[k - 1]) > i(chain[k])) out.push(`${chain[k - 1]} over ${chain[k]}`);
  return out;
}
test('order on Satellite: over the depth and chart water, under the contours, the forecast and the land, in Maryland and Virginia, and it stays put', async t => {
  const ctx = await context({ view: KENT });
  try {
    const page = await open(ctx);
    await shown(page);
    let L = await ids(page);
    assert.deepEqual(orderProblems(L), [], `Maryland: ${L.join(' ')}`);
    await setState(page, STATES.find(x => x.id === 'wind'));
    await page.waitForFunction(() => window.__nvrMap().getLayersOrder().includes('fc-gl'), null, { timeout: 30000 });
    L = await ids(page);
    assert.deepEqual(orderProblems(L), [], `Maryland with the wind: ${L.join(' ')}`);
    await toView(page, SAXIS);
    await page.waitForFunction(() => { const L = window.__nvrMap().getLayersOrder(); return L.includes('contour-va') && L.includes('deep5-va'); }, null, { timeout: 30000 });
    await settle(page);
    L = await ids(page);
    t.diagnostic(`Virginia: ${L.filter(x => /^(deep|depth|seafloor|contour|fc-gl|land4)/.test(x)).join(' ')}`);
    assert.deepEqual(orderProblems(L), [], `Virginia: ${L.join(' ')}`);
    assert.equal((await sea(page)).state, 'shown', 'still shown after the move');
    // Ten more style changes (a layer moved to where it already is): nothing moves.
    const n = await page.evaluate(async () => {
      const m = window.__nvrMap(); let n = 0; const on = () => n++; m.on('styledata', on);
      for (let k = 0; k < 10; k++) { const L = m.getLayersOrder(); m.moveLayer('piers', L[L.indexOf('piers') + 1]); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); }
      m.off('styledata', on); return n;
    });
    assert.ok(n >= 10, `ten styledata events (${n})`);
    assert.deepEqual(await ids(page), L, 'nothing moved');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

// 5. Standard, ?fx=-seafloor and a browser saving data download none of it.
test('who gets nothing: Standard, ?fx=-seafloor and save-data ask for no seafloor over two views, a forecast and a background change', async t => {
  for (const [label, query, opts] of [['Standard', 'quality=standard', {}], ['?fx=-seafloor', fxOff('quality=high', 'seafloor'), {}], ['save-data', 'quality=high', { saveData: true }]]) {
    const ctx = await context({ view: BRIDGE, ...opts });
    try {
      const page = await open(ctx, query);
      await settle(page); await page.waitForTimeout(1500); await settle(page);
      const info = await page.evaluate(() => window.nvrQuality.info());
      if (label === 'save-data') assert.ok(info.saveData && info.tier === 'high', `the browser saves data, on High: ${JSON.stringify(info)}`);
      await jump(page, GAP); await settle(page);
      await setState(page, STATES.find(x => x.id === 'wind'));
      await page.waitForFunction(() => document.body.classList.contains('fc-on'), null, { timeout: 30000 });
      await settle(page);
      await setBase(page, 'chart'); await settle(page);
      await setBase(page, 'sat'); await settle(page); await page.waitForTimeout(1500);
      const s = await sea(page);
      t.diagnostic(`${label}: ${ctx.sea.length} seafloor requests; state ${s.state}, want ${s.want}`);
      assert.deepEqual(ctx.sea.map(r => r.path), [], `${label}: no request for the seafloor's code or files`);
      assert.equal(s.state, 'off'); assert.equal(s.want, false);
      assert.ok(!(await ids(page)).includes('seafloor'), `${label}: no seafloor layer`);
      assert.deepEqual(page.errors, []);
    } finally { await ctx.close(); }
  }
});

// 6. Under a forecast colour the seafloor fades to under_forecast, so the
// forecast's colours read; a change of forecast never lifts it in between.
test('forecast: on gives under_forecast, off gives 1, wind to waves never rises, and a forecast that fails to load gives 1 again', async t => {
  const dim = M.under_forecast;
  // A visit whose saved forecast fails to load at the start: the map clears it, and the seafloor is full.
  const failing = await context({ view: BRIDGE, store: { 'nvr-hot-view': { ...at(BRIDGE)['nvr-hot-view'], layers: ['fc-wind'] } }, route: c => c.route('**/map/fc/**', r => r.fulfill({ status: 404, body: '' })) });
  try {
    const page = await open(failing);
    await shown(page);
    const s = await sea(page);
    assert.deepEqual([s.level, s.opacity], [1, 1], `a forecast that failed at the start leaves the seafloor full: ${JSON.stringify(s)}`);
    assert.ok(!(await page.evaluate(() => document.body.classList.contains('fc-on'))), 'no forecast is drawn');
    assert.deepEqual(page.errors, []);
  } finally { await failing.close(); }

  // Virginia's forecast fails to load (404) when the map moves there.
  const ctx = await context({ view: BRIDGE, route: c => c.route('**/map/fc-va/**', r => r.fulfill({ status: 404, body: '' })) });
  try {
    const page = await open(ctx);
    await shown(page);
    const level = want => page.waitForFunction(w => { const s = window.nvrQuality.seafloor(), d = window.__sf.drawn(); return s.level === w && s.opacity === w && d != null && Math.abs(d - w) < 0.005; }, want, { timeout: 15000 });
    await setState(page, STATES.find(x => x.id === 'wind'));
    await level(dim);
    assert.equal(await page.evaluate(() => window.__nvrMap().getPaintProperty('seafloor', 'raster-opacity')), dim, `wind on: ${dim}`);
    await setState(page, STATES.find(x => x.id === 'heat'));
    await level(1);
    await setState(page, STATES.find(x => x.id === 'wind'));
    await level(dim);
    // Wind to waves, every frame watched: drawn and set, never above the dim.
    await page.evaluate(() => { window.__sf.ops = []; });
    const n = await page.evaluate(() => window.nvrXfade.state().done);
    await setState(page, STATES.find(x => x.id === 'waves'));
    await page.waitForFunction(k => window.nvrXfade.state().done >= k && !window.nvrXfade.state().running && document.querySelector('#layer-list input[data-layer="fc-waves"]').checked, n + 1, { timeout: 20000 });
    await page.waitForTimeout(1000);
    const ops = await page.evaluate(() => { const o = window.__sf.ops; window.__sf.ops = null; return o; });
    const top = Math.max(...ops.map(o => Math.max(o[1] ?? 0, o[2] ?? 0)));
    t.diagnostic(`wind to waves: ${ops.length} frames, highest opacity ${top.toFixed(3)} (dim ${dim})`);
    assert.ok(ops.length > 5, 'frames were watched');
    assert.ok(top <= dim + 0.02, `the seafloor rose to ${top.toFixed(3)} between wind and waves`);
    assert.equal((await sea(page)).level, dim, 'still dim under the waves');
    // Into Virginia, whose forecast fails to load: the map clears the forecast, and the seafloor is full again.
    await toView(page, SAXIS);
    await level(1);
    assert.ok(!(await page.evaluate(() => document.body.classList.contains('fc-on'))), 'no forecast is drawn in Virginia');
    assert.equal((await sea(page)).state, 'shown');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

// The seafloor dims once a forecast colour is drawn, not when a layer is
// ticked: pictures that cannot be loaded, or a layer that cannot be drawn this
// run after one that was, leave it full.
test('forecast not drawn: pictures that fail, or a layer not drawn this run after one that was, leave it full', async t => {
  const dim = M.under_forecast;
  const level = (page, want) => page.waitForFunction(w => { const s = window.nvrQuality.seafloor(); return s.level === w && s.opacity === w; }, want, { timeout: 15000 });
  // The wind's pictures fail (no signal); its list loads.
  const noPics = await context({ view: BRIDGE, route: c => c.route('**/map/fc/wind/*.png', r => r.fulfill({ status: 404, body: '' })) });
  try {
    const page = await open(noPics);
    await shown(page);
    await setState(page, STATES.find(x => x.id === 'wind'));
    await page.waitForTimeout(3000);
    const s = await sea(page), on = await page.evaluate(() => document.body.classList.contains('fc-on'));
    t.diagnostic(`wind ticked, its pictures failing: fc-on ${on}, level ${s.level}, opacity ${s.opacity}`);
    assert.ok(on, 'the wind is ticked');
    assert.deepEqual([s.level, s.opacity], [1, 1], 'nothing drawn: full');
    assert.deepEqual(page.errors, []);
  } finally { await noPics.close(); }
  // Currents cannot be drawn this run (the forecast's own list says so).
  const META = path.join(REPO, 'tests', 'fixtures', 'forecast-2026-12-19', 'fc', 'meta.json');
  const meta = JSON.parse(fs.readFileSync(META, 'utf8'));
  meta.layers.current = { ...meta.layers.current, ok: false, why: 'the current model did not run (test)' };
  const notOk = await context({ view: BRIDGE, route: c => c.route('**/map/fc/meta.json', r => r.fulfill({ status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(meta) })) });
  try {
    const page = await open(notOk);
    await shown(page);
    await setState(page, STATES.find(x => x.id === 'wind'));
    await level(page, dim);
    await setState(page, STATES.find(x => x.id === 'current'));
    await level(page, 1);
    assert.ok(await page.evaluate(() => document.querySelector('#layer-list input[data-layer="fc-current"]').checked), 'Currents stays ticked');
    assert.deepEqual(page.errors, []);
  } finally { await notOk.close(); }
});

// 7. On the Map background the seafloor is hidden and asks for nothing.
test('Map background: hidden, and nothing asked for while panning; back on Satellite with no header asked for again, still shown', async () => {
  const ctx = await context({ view: BRIDGE });
  try {
    const page = await open(ctx);
    await shown(page);
    const before = await sea(page);
    await setBase(page, 'topo');
    await page.waitForFunction(() => window.__nvrMap().getLayoutProperty('seafloor', 'visibility') === 'none', null, { timeout: 10000 });
    await settle(page);
    const n0 = ctx.sea.length;
    for (const [dx, dy] of [[260, 0], [0, 300], [-260, 0], [0, -300]]) { await page.evaluate(d => window.__nvrMap().panBy(d, { duration: 0 }), [dx, dy]); await settle(page); }
    await jump(page, GAP); await settle(page);
    assert.deepEqual(ctx.sea.slice(n0).map(r => `${r.path} ${r.range}`), [], 'nothing of the seafloor asked for on the Map background');
    assert.equal((await sea(page)).base, 'topo');
    await jump(page, BRIDGE); await settle(page);
    const n1 = headers(ctx).length;
    await setBase(page, 'sat');
    await page.waitForFunction(() => window.__nvrMap().getLayoutProperty('seafloor', 'visibility') === 'visible', null, { timeout: 10000 });
    await settle(page); await page.waitForTimeout(500);
    const s = await sea(page);
    assert.equal(s.state, 'shown');
    assert.deepEqual(s.files, before.files, 'no file opened again');
    assert.equal(headers(ctx).length, n1, 'no header asked for again');
    const per = {}; for (const h of headers(ctx)) per[h.path] = (per[h.path] || 0) + 1;
    assert.ok(Object.values(per).every(k => k === 1), `each header asked for once: ${JSON.stringify(per)}`);
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

// 8. A step down to Standard: the seafloor fades out over the depth, which
// fades back to the Standard water, and no water goes missing in any frame.
test('step-down: no water lost in any frame from 30 to 1500 ms; the layer and source go and nothing more is asked for; a step-down while adding ends off', async t => {
  const ctx = await context({ view: BRIDGE });
  try {
    const page = await open(ctx);
    await shown(page);
    await page.evaluate(() => window.__sf.grab('high'));
    const all = await page.evaluate(R => window.__sf.mask('high', 'high', 'blue', R), REGION);
    await page.evaluate(() => window.nvrQuality.stepDown('test'));
    const t0 = Date.now(), fr = [];
    for (const ms of [30, 120, 250, 450, 700, 1000, 1500]) {
      await page.waitForTimeout(Math.max(0, ms - (Date.now() - t0)));
      fr.push(`f${ms}`);
      await page.evaluate(([n, R]) => { window.__sf.grab(n); return window.__sf.mask(n, n, 'blue', R); }, [`f${ms}`, REGION]);
    }
    await page.waitForFunction(() => window.nvrQuality.seafloor().state === 'off' && window.nvrQuality.depth().state === 'off' && Object.keys(window.nvrQuality.shore().groups).length === 0, null, { timeout: 30000 });
    await settle(page);
    await page.evaluate(R => { window.__sf.grab('std'); return window.__sf.mask('std', 'std', 'blue', R); }, REGION);
    const both = await page.evaluate(() => window.__sf.count(['high', 'std']));
    const lost = [];
    for (const f of fr) lost.push(await page.evaluate(f => window.__sf.count(['high', 'std'], [f]), f));
    t.diagnostic(`water on High ${all} px, in both tiers ${both} px; not water in a frame: ${lost.join(', ')}`);
    assert.ok(both > 0.1 * REGION.w * REGION.h, 'water in both tiers');
    assert.ok(Math.max(...lost) <= 0.002 * both, `water lost in a frame: ${lost.join(', ')} of ${both}`);
    const gone = await page.evaluate(() => { const m = window.__nvrMap(); return { layer: m.getLayer('seafloor') ?? null, source: m.getSource('seafloor') }; });
    assert.equal(gone.layer, null, 'the layer is gone');
    assert.equal(gone.source, undefined, 'the source is gone');
    const n0 = ctx.sea.length;
    for (const [dx, dy] of [[260, 0], [0, 300]]) { await page.evaluate(d => window.__nvrMap().panBy(d, { duration: 0 }), [dx, dy]); await settle(page); }
    await page.waitForTimeout(500);
    assert.deepEqual(ctx.sea.slice(n0).map(r => r.path), [], 'nothing asked for after');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }

  // While adding: the tiles held back (the headers come at once), so the step down comes before the fade.
  const slow = await context({ view: BRIDGE, route: c => c.route(/\/map\/seafloor\/.*\.pmtiles$/, async r => { if (!/^bytes=0-/.test(r.request().headers().range || '')) await new Promise(x => setTimeout(x, 5000)); await r.continue().catch(() => {}); }) });
  try {
    const page = await open(slow);
    await page.waitForFunction(() => window.nvrQuality.seafloor().state === 'adding' && !!window.__nvrMap().getLayer('seafloor'), null, { timeout: SETTLE_MS });
    await page.evaluate(() => window.nvrQuality.stepDown('test'));
    await page.waitForFunction(() => window.nvrQuality.seafloor().state === 'off', null, { timeout: 10000 });
    await page.waitForTimeout(6000);
    const s = await sea(page), states = await page.evaluate(() => window.__sf.states.map(x => x[1]));
    assert.equal(s.state, 'off', 'off in the end');
    assert.ok(!states.includes('shown'), `never shown: ${states}`);
    const gone = await page.evaluate(() => { const m = window.__nvrMap(); return { layer: m.getLayer('seafloor') ?? null, source: m.getSource('seafloor') ?? null }; });
    assert.deepEqual(gone, { layer: null, source: null }, 'nothing left on the map');
    assert.deepEqual(page.errors, []);
  } finally { await slow.close(); }
});

// 9. Files that fail: the depth under the seafloor is the map.
test('failures: a missing list or band gives failed over the depth; tiles that fail leave their squares to the depth; a missing shore file still settles; the tile left out draws nothing; land reaches idle', async t => {
  const cases = [
    ['the list missing (404)', BRIDGE, c => c.route('**/map/seafloor/seafloor.json', r => r.fulfill({ status: 404, body: '' })), 'failed'],
    ['a band missing (404)', BRIDGE, c => c.route(/\/map\/seafloor\/b\d+-[0-9a-f]{8}\.pmtiles$/, r => r.fulfill({ status: 404, body: '' })), 'failed'],
  ];
  for (const [label, view, route, want] of cases) {
    const ctx = await context({ view, route });
    try {
      const page = await open(ctx);
      await shown(page, ['shown', 'failed']);
      const s = await sea(page), d = await page.evaluate(() => window.nvrQuality.depth());
      const gone = await page.evaluate(() => { const m = window.__nvrMap(); return { layer: m.getLayer('seafloor') ?? null, source: m.getSource('seafloor') ?? null }; });
      t.diagnostic(`${label}: ${s.state}, files ${s.files.join(' ') || 'none'}; depth ${d.state}`);
      assert.equal(s.state, want, label);
      assert.deepEqual(gone, { layer: null, source: null }, `${label}: taken away`);
      assert.equal(d.state, 'shown', `${label}: the depth is shown`);
      assert.deepEqual(page.errors, [], label);
    } finally { await ctx.close(); }
  }

  // Every read but the headers (the first 16 KB of each file, bytes 0 to
  // 16383) answered 500: the tiles and any leaf directory, wherever they lie.
  const bad = await context({ view: BRIDGE, route: c => c.route(/\/map\/seafloor\/.*\.pmtiles$/, async r => { if (!/^bytes=0-/.test(r.request().headers().range || '')) return r.fulfill({ status: 500, body: '' }); await r.continue().catch(() => {}); }) });
  try {
    const page = await open(bad);
    await shown(page, ['shown', 'failed']);
    const s = await sea(page);
    const errs = await page.evaluate(() => window.__sf.errors);
    const tiles = errs.filter(e => e.tile).map(e => e.tile);
    assert.equal(s.state, 'shown', `the layer stays: ${s.state}`);
    assert.ok(await page.evaluate(() => !!window.__nvrMap().getLayer('seafloor')), 'the layer is on the map');
    assert.ok(tiles.length > 0, 'tiles failed');
    assert.equal(errs.filter(e => !e.tile).length, 0, 'only tile errors');
    // Those squares show what the map shows with no seafloor at all.
    await page.evaluate(() => window.__sf.grab('on'));
    await page.evaluate(() => window.__nvrMap().setLayoutProperty('seafloor', 'visibility', 'none')); await settle(page);
    await page.evaluate(() => window.__sf.grab('off'));
    const { n, same } = await page.evaluate(([T, R]) => window.__sf.sameInTiles('on', 'off', T, R), [tiles.map(k => [k.z, k.x, k.y]), REGION]);
    t.diagnostic(`reads past the headers failing: ${tiles.length} tiles failed; in their squares (${pct(n, REGION.w * REGION.h)}% of the view) ${pct(same, n)}% of the pixels as with no seafloor`);
    assert.ok(n > 0.25 * REGION.w * REGION.h, `the failed tiles cover the view (${n} px)`);
    assert.ok(same >= 0.995 * n, `the failed squares show the depth: ${pct(same, n)}% the same`);
    assert.deepEqual(page.errors, []);
  } finally { await bad.close(); }

  // The crisp shoreline's own file missing (404): shore.js gives the group
  // its whole fill back and lists it as failed. The seafloor is not touched,
  // and the harness counts a failed shore as done, so highSettled (in
  // shown) does not wait out its limit.
  const noShore = await context({ view: BRIDGE, route: c => c.route(/\/map\/shore[^/]*\.pmtiles$/, r => r.fulfill({ status: 404, body: '' })) });
  try {
    const page = await open(noShore);
    await page.waitForFunction(() => window.nvrQuality.shore().failed.length > 0, null, { timeout: SETTLE_MS });
    const t0 = Date.now();
    await shown(page);
    const sh = await page.evaluate(() => window.nvrQuality.shore());
    t.diagnostic(`the shore file missing: shore failed [${sh.failed.map(x => x || 'md').join(' ')}], groups ${JSON.stringify(sh.groups)}; all in after ${Date.now() - t0} ms`);
    assert.deepEqual(sh.groups, {}, 'no shore group left on the map');
    assert.equal((await sea(page)).state, 'shown', 'the seafloor is shown');
    assert.deepEqual(page.errors, []);
  } finally { await noShore.close(); }

  // The tile the fixture leaves out on purpose: the empty picture, nothing
  // drawn there, still shown. On a 2x screen, whose tile zoom (map zoom + 1)
  // the fixture's tiles were cut for: a 1x screen asks for the zoom below.
  const left = M.fixture?.left_out;
  if (left) {
    const ctx = await context({ view: GAP, dpr: 2 });
    try {
      const page = await open(ctx);
      await shown(page);
      await page.evaluate(() => window.__sf.grab('on'));
      await page.evaluate(() => window.__nvrMap().setLayoutProperty('seafloor', 'visibility', 'none')); await settle(page);
      await page.evaluate(() => window.__sf.grab('off'));
      const [z, x, y] = left;
      const cut = (q, R) => { const a = { x: Math.max(q.x, R.x), y: Math.max(q.y, R.y) }, b = { x: Math.min(q.x + q.w, R.x + R.w), y: Math.min(q.y + q.h, R.y + R.h) }; return { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y }; };
      const rect = cut(await page.evaluate(([z, x, y]) => window.__sf.tileRect(z, x, y), [z, x, y]), REGION);
      assert.ok(rect.w > 50 && rect.h > 50, `the tile left out is on screen: ${JSON.stringify(rect)}`);
      // Inset by 2 px: the squares meet at the edge.
      const inside = await page.evaluate(([R]) => window.__sf.same('on', 'off', R), [{ x: rect.x + 2, y: rect.y + 2, w: rect.w - 4, h: rect.h - 4 }]);
      let nb = 0, differ = 0;
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const q = cut(await page.evaluate(([z, x, y]) => window.__sf.tileRect(z, x, y), [z, x + dx, y + dy]), REGION);
        if (q.w <= 4 || q.h <= 4) continue;
        const r = await page.evaluate(([R]) => window.__sf.same('on', 'off', R), [{ x: q.x + 2, y: q.y + 2, w: q.w - 4, h: q.h - 4 }]);
        nb += r.n; differ += r.n - r.same;
      }
      const s = await sea(page);
      t.diagnostic(`tile ${left.join('/')} left out: ${pct(inside.same, inside.n)}% of ${inside.n} px as with no seafloor; its neighbours: ${pct(differ, nb)}% of ${nb} px drawn by the seafloor`);
      assert.equal(s.state, 'shown', 'still shown');
      assert.ok(inside.same >= 0.995 * inside.n, `nothing drawn in the tile left out: ${pct(inside.same, inside.n)}% the same`);
      assert.ok(differ > 0.3 * nb, `the seafloor draws around it: ${pct(differ, nb)}% of its neighbours`);
      assert.deepEqual(page.errors, []);
    } finally { await ctx.close(); }
  } else t.diagnostic(`${FIX.label} leaves no tile out: that case is not run`);

  // Land inside the box: the files hold no tile there; the map still comes to rest.
  const land = await context({ view: BRIDGE });
  try {
    const page = await open(land);
    await shown(page);
    const n0 = land.sea.length;
    await jump(page, LAND);
    const ms = await settle(page);
    const asked = land.sea.slice(n0).filter(r => /\.pmtiles$/.test(r.path)).length;
    t.diagnostic(`land at ${LAND.center} z${LAND.zoom}: idle after ${ms} ms, ${asked} reads of the files`);
    assert.ok(ms >= 0, 'the map reached idle over land');
    assert.ok(await page.evaluate(() => window.__nvrMap().areTilesLoaded()), 'every tile loaded');
    assert.equal((await sea(page)).state, 'shown');
    assert.deepEqual(page.errors, []);
  } finally { await land.close(); }
});

// 10. The shore on Satellite: the seafloor covers no land and leaves no
// water uncovered at the shore. The charts' land (fine land, and coarse land
// where no fine chart covers it) in magenta and everything else in green,
// under the seafloor alone: land it covers loses its magenta, water it leaves
// uncovered shows green. Seafloor pixels are whatever is neither.
// Land covered counts only land past its outermost pixel (the coast ring:
// land within 1 px of what is not land). The seafloor's alpha at the coast
// is the exact share of water in each partly wet texel, and the map filters
// it linearly, so it reaches under 1 px onto the hard-edged chart land. On
// the Bay Bridge pilot every covered land pixel was in that ring (0.39 to
// 0.66% of the land at z12.5 to z14, all within 1 px of water; see
// tools/relief/README.md, C8). The ring's covered pixels are printed.
async function shore(view, dpr = 2) {
  const ctx = await context({ view: view.va ? BRIDGE : view, dpr });
  try {
    const page = await open(ctx);
    if (view.va) await toView(page, view);
    await shown(page);
    if (view.zoom !== (await page.evaluate(() => window.nvrView().zoom))) { await jump(page, view); await settle(page); }
    const order = await page.evaluate(() => {
      const S = window.__sf, m = S.map();
      S.alone('#00ff00');
      for (const re of [/^land4(-|$)/, /^deep5(-|$)/, /^land5(-|$)/]) for (const id of m.getLayersOrder().filter(x => re.test(x))) {
        m.moveLayer(id, 'seafloor'); m.setLayoutProperty(id, 'visibility', 'visible');
        m.setPaintProperty(id, 'fill-color', /^deep5/.test(id) ? '#00ff00' : '#ff00ff');
      }
      m.setLayoutProperty('seafloor', 'visibility', 'none');
      return m.getLayersOrder();
    });
    const sf = order.indexOf('seafloor');
    assert.ok(order.filter(x => /^(land[45]|deep5)(-|$)/.test(x)).every(x => order.indexOf(x) < sf), `the charts' land under the seafloor: ${order.join(' ')}`);
    await settle(page);
    await page.evaluate(R => { const S = window.__sf; S.grab('a'); S.mask('land', 'a', 'magenta', R); S.mask('notLand', 'a', '!magenta', R); S.grow('notLand', 'ring', 1); }, REGION);
    await page.evaluate(() => window.__nvrMap().setLayoutProperty('seafloor', 'visibility', 'visible'));
    await settle(page);
    return await page.evaluate(R => {
      const S = window.__sf; S.grab('b');
      S.mask('landNow', 'b', 'magenta', R); S.mask('bare', 'b', 'green', R);
      S.grow('land', 'nearLand', 3);
      const land = S.count(['land']), covered = S.count(['land'], ['landNow', 'ring']);
      const ring = S.count(['land', 'ring']), ringCovered = S.count(['land', 'ring'], ['landNow']);
      const shoreWater = S.count(['nearLand'], ['land']), uncovered = S.count(['nearLand', 'bare'], ['land']);
      return { land, covered, ring, ringCovered, shoreWater, uncovered, px: R.w * R.h };
    }, REGION);
  } finally { await ctx.close(); }
}
test('shore on Satellite: no land covered, no shore water left uncovered (DEAL z14, SAXIS z13, KENT z14, BRIDGE z12.5; DEAL z15.5 reported)', async t => {
  const out = [];
  for (const [name, view, report] of [['DEAL', DEAL, false], ['SAXIS', SAXIS, false], ['KENT', KENT, false], ['BRIDGE', BRIDGE, false], ['DEAL z15.5', { ...DEAL, zoom: 15.5 }, true]]) {
    const r = await shore(view);
    const line = `${name}: land ${pct(r.land, r.px)}% of the map, ${r.covered} px of it covered past the coast ring (${pct(r.covered, r.land)}%); the ring ${r.ring} px, ${r.ringCovered} covered (${pct(r.ringCovered, r.land)}% of the land); shore water within 3 px ${r.shoreWater} px, ${r.uncovered} left uncovered (${pct(r.uncovered, r.shoreWater)}%)`;
    t.diagnostic(line);
    out.push({ name, report, line, ...r });
  }
  if (!REAL) return t.skip(`${FIX.label} is the stub: its shoreline is the depth tiles', not the seafloor's (figures above); the shore is checked on a real cut`);
  for (const r of out.filter(x => !x.report)) {
    assert.ok(r.land > 0.02 * r.px && r.shoreWater > 300, `${r.name}: the view has land and shore`);
    assert.ok(r.covered <= 0.003 * r.land, `${r.line}: land covered past the coast ring`);
    assert.ok(r.uncovered <= 0.02 * r.shoreWater, `${r.line}: shore water uncovered`);
  }
});

// 11. Gold is the heat's alone: the seafloor, drawn alone on black, has no
// pixel whose red and green both pass its blue.
test('gold: the seafloor alone has no pixel with min(r, g) above b', async t => {
  const sums = [];
  for (const [name, view] of [['MID', MID], ['BRIDGE', BRIDGE], ['DEAL', DEAL], ['MOUTH', MOUTH]]) {
    const ctx = await context({ view });
    try {
      const page = await open(ctx);
      await shown(page);
      await page.evaluate(() => window.__sf.alone('#000000')); await settle(page);
      const r = await page.evaluate(() => {
        const S = window.__sf; S.grab('g'); const d = S.shots.g.d; let gold = 0, px = 0, drawn = 0;
        for (let i = 0; i < d.length; i += 4) { const v = Math.min(d[i], d[i + 1]) - d[i + 2]; if (v > 0) { gold += v; px++; } if (d[i] + d[i + 1] + d[i + 2] > 0) drawn++; }
        return { gold, px, drawn };
      });
      sums.push(`${name}: ${r.gold} over ${r.px} px, ${r.drawn} px drawn`);
      assert.ok(r.drawn > 1000, `${name}: the seafloor is drawn (${r.drawn} px)`);
      assert.equal(r.gold, 0, `${name}: gold in ${r.px} px (sum ${r.gold})`);
      assert.deepEqual(page.errors, []);
    } finally { await ctx.close(); }
  }
  t.diagnostic(`sum of max(0, min(r, g) - b): ${sums.join('; ')}`);
});

// 11b. Under the gold heat (zoomed out) the seafloor is at the list's share,
// coming back to full as the heat fades out by zoom 11, so the heat's gold
// reads as it does without the seafloor (25 Dec 2026: at full strength the
// lit relief under it turned the gold khaki and green). The heat's pixels are
// those gold without the seafloor; the colour difference (CIEDE2000) with the
// seafloor at its level and, for scale, at full is printed and capped, with
// the share of the heat's pixels still gold, and of its strong gold (min(r, g)
// over b by more than 60, the glow's middle; the rest is its faint edge).
// Measured on the built files (25 Dec 2026, build ccec4552e7b8470c, MID at
// zoom 9, 12,951 heat pixels, 4,623 strong): mean 1.82 at 0.35 against 5.14 at
// full; still gold 94.6% against 83.7%, the strong gold 100% against 99.2%.
// The share lost at 0.35 is the glow's faint edge. (A first figure, 97.6%,
// was measured on the stub, which has no light, and set a bar of 95% the
// built files do not meet; at 0.25 they keep 96.1%, at 0.3 95.3%.) The bar
// for the strong gold, 99.5%, sits between the two figures, 100% at 0.35 and
// 99.2% at full, so it fails if the seafloor is not dimmed under the heat.
const HEAT_DE_CAP = 2, HEAT_GOLD_MIN = 0.93, HEAT_STRONG_MIN = 0.995;
test('under the heat: dimmed where the heat is full, full again by zoom 11, and the gold still reads', async t => {
  const u = M.under_forecast;
  const ctx = await context({ view: MID, reduced: true, store: { 'nvr-hot-view': { center: MID.center, zoom: MID.zoom, layers: [], heat: true } } });
  try {
    const page = await open(ctx);
    await shown(page);
    const level = want => page.waitForFunction(w => { const s = window.nvrQuality.seafloor(), d = window.__sf.drawn(); return Math.abs(s.level - w) < 0.005 && Math.abs(s.opacity - w) < 0.005 && d != null && Math.abs(d - w) < 0.005; }, want, { timeout: 15000 });
    await level(u);
    assert.deepEqual(await page.evaluate(() => window.__nvrMap().getPaintProperty('seafloor', 'raster-opacity')), ['interpolate', ['linear'], ['zoom'], 9, u, 11, 1]);
    // The gold, with the seafloor at its level, at full, and without it.
    await settle(page); await frames(page, 4);
    await page.evaluate(() => window.__sf.grab('with'));
    await page.evaluate(() => window.__nvrMap().setPaintProperty('seafloor', 'raster-opacity', 1)); await settle(page); await frames(page, 4);
    await page.evaluate(() => window.__sf.grab('full'));
    await page.evaluate(() => window.__nvrMap().setLayoutProperty('seafloor', 'visibility', 'none')); await settle(page); await frames(page, 4);
    await page.evaluate(() => window.__sf.grab('without'));
    const r = await page.evaluate(de => {
      const S = window.__sf, A = S.shots.with, F = S.shots.full, B = S.shots.without, dist = eval(de);
      let n = 0, sa = 0, sf = 0, goldA = 0, goldF = 0, ns = 0, strongA = 0, strongF = 0;
      const gold = (d, i) => Math.min(d[i], d[i + 1]) - d[i + 2] > 30;
      for (let i = 0; i < B.d.length; i += 4) {
        if (!gold(B.d, i)) continue;
        n++; const b = [B.d[i], B.d[i + 1], B.d[i + 2]];
        sa += dist([A.d[i], A.d[i + 1], A.d[i + 2]], b); sf += dist([F.d[i], F.d[i + 1], F.d[i + 2]], b);
        if (gold(A.d, i)) goldA++; if (gold(F.d, i)) goldF++;
        if (Math.min(B.d[i], B.d[i + 1]) - B.d[i + 2] > 60) { ns++; if (gold(A.d, i)) strongA++; if (gold(F.d, i)) strongF++; }
      }
      return { n, deWith: sa / n, deFull: sf / n, goldWith: goldA / n, goldFull: goldF / n, ns, strongWith: strongA / ns, strongFull: strongF / ns };
    }, ciede2000);
    t.diagnostic(`MID z${MID.zoom}, ${r.n} heat pixels: mean CIEDE2000 against no seafloor ${r.deWith.toFixed(2)} at ${u} (full: ${r.deFull.toFixed(2)}); still gold ${(100 * r.goldWith).toFixed(1)}% (full: ${(100 * r.goldFull).toFixed(1)}%), ${r.ns} strong ${(100 * r.strongWith).toFixed(1)}% (full: ${(100 * r.strongFull).toFixed(1)}%)`);
    assert.ok(r.n > 2000, `the heat is drawn (${r.n} px)`);
    assert.ok(r.deWith < HEAT_DE_CAP, `the gold under the heat changes by ${r.deWith.toFixed(2)} (cap ${HEAT_DE_CAP})`);
    assert.ok(r.deWith < r.deFull, 'closer to the gold than at full');
    assert.ok(r.goldWith >= HEAT_GOLD_MIN, `${(100 * r.goldWith).toFixed(1)}% of the heat's pixels still gold (at least ${100 * HEAT_GOLD_MIN}%)`);
    assert.ok(r.ns > 1000 && r.strongWith >= HEAT_STRONG_MIN, `${(100 * r.strongWith).toFixed(1)}% of the heat's ${r.ns} strong pixels still gold (at least ${100 * HEAT_STRONG_MIN}%)`);
    await page.evaluate(() => { const m = window.__nvrMap(); m.setLayoutProperty('seafloor', 'visibility', 'visible'); });
    // The Hot Map switched off and on (each tells the seafloor): full, then the ramp again.
    await page.click('#heat-btn');
    await level(1);
    await page.click('#heat-btn');
    await level(u);
    // Then by zoom.
    await jump(page, { center: MID.center, zoom: 10 }); await settle(page);
    await level((u + 1) / 2);
    await jump(page, { center: MID.center, zoom: 11.5 }); await settle(page);
    await level(1);
    await jump(page, MID); await settle(page);
    await level(u);
    // A forecast colour wins: flat at the share, then the ramp again.
    await setState(page, STATES.find(x => x.id === 'wind'));
    await page.waitForFunction(w => window.__nvrMap().getPaintProperty('seafloor', 'raster-opacity') === w, u, { timeout: 20000 });
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

// 11c. The spots' glow over the seafloor at full. Past zoom 11 the heat's wide
// glow is gone and the seafloor is at full, but hotgl.js still draws a small
// gold glow round each Very good and Prime spot. At the Bay Bridge (2x, the
// heat on) the glow's pixels are those the heat changes by more than 12
// levels with the seafloor hidden (today's map); of them, the share gold
// (min(r, g) over b by more than 30) with the seafloor may fall by at most
// GLOW_GOLD_DROP, and its strong gold (over b by more than 60, the glow's
// middle) must all stay gold. Measured on the built files (26 Dec 2026, build
// ccec4552e7b8470c, 2x): BRIDGE at zoom 12.5, 1,254 glow pixels, gold 52.5%
// today and 51.0% with the seafloor, its 368 strong pixels all gold in both;
// at zoom 11.2 50.4% and 48.0%; Tangier Sound at zoom 12 70.0% and 70.0%. The
// rest of the glow is its faint edge, not gold today either. Real pictures only.
const GLOW_GOLD_DROP = 0.05;
test('the spots\' glow: gold over the seafloor at full, past zoom 11', async t => {
  if (!REAL) return t.skip(`the ${FIX.kind} has no light: the glow is checked on a real cut or the built files`);
  const ctx = await context({ view: BRIDGE, reduced: true, dpr: 2, store: { 'nvr-hot-view': { center: BRIDGE.center, zoom: BRIDGE.zoom, layers: [], heat: true } } });
  try {
    const page = await open(ctx);
    await shown(page);
    const grab = async k => { await settle(page); await frames(page, 4); await page.evaluate(n => window.__sf.grab(n), k); };
    assert.ok(Math.abs((await sea(page)).level - 1) < 0.005, 'the seafloor is at full here');
    await grab('hs');
    await page.evaluate(() => window.__nvrMap().setLayoutProperty('seafloor', 'visibility', 'none'));
    await grab('h0');
    await page.click('#heat-btn');
    await grab('n0');
    const r = await page.evaluate(() => {
      const S = window.__sf, HS = S.shots.hs.d, H0 = S.shots.h0.d, N0 = S.shots.n0.d;
      const over = (d, i) => Math.min(d[i], d[i + 1]) - d[i + 2];
      let n = 0, g0 = 0, gs = 0, ns = 0, s0 = 0, ss = 0;
      for (let i = 0; i < H0.length; i += 4) {
        if (Math.max(Math.abs(H0[i] - N0[i]), Math.abs(H0[i + 1] - N0[i + 1]), Math.abs(H0[i + 2] - N0[i + 2])) <= 12) continue;
        n++; if (over(H0, i) > 30) g0++; if (over(HS, i) > 30) gs++;
        if (over(H0, i) > 60) { ns++; if (over(H0, i) > 30) s0++; if (over(HS, i) > 30) ss++; }
      }
      return { n, today: g0 / n, with: gs / n, ns, strongToday: ns ? s0 / ns : 0, strongWith: ns ? ss / ns : 0 };
    });
    t.diagnostic(`BRIDGE z${BRIDGE.zoom} 2x, ${r.n} glow pixels: gold ${(100 * r.today).toFixed(1)}% today, ${(100 * r.with).toFixed(1)}% with the seafloor; ${r.ns} strong, ${(100 * r.strongWith).toFixed(1)}% still gold`);
    assert.ok(r.n > 500, `the glow is drawn (${r.n} px)`);
    assert.ok(r.with >= r.today - GLOW_GOLD_DROP, `the glow's gold: ${(100 * r.with).toFixed(1)}% with the seafloor against ${(100 * r.today).toFixed(1)}% today (at most ${100 * GLOW_GOLD_DROP} points less)`);
    assert.ok(r.ns > 100 && r.strongWith >= 0.995, `${(100 * r.strongWith).toFixed(1)}% of the glow's ${r.ns} strong pixels still gold`);
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

// 12. The wash under the forecast still reads: the same view and hour with
// and without the seafloor, each water pixel matched to the nearest step of
// the forecast's key. The share whose step changes is printed and, on a real
// cut or the built files, capped from the pilot's figure (WASH_CHANGE_CAP).
// Reduced motion: the forecast shows still arrows, so both pictures differ
// only by the seafloor.
// The Bay Bridge pilot (25 Dec 2026, its own out/seafloor): BRIDGE 12.65% of
// 72,798 water pixels sampled, MID 5.44% of 5,219. For scale, the depth layer
// alone, on and off at BRIDGE, changes the step of 8.13%. The cap is the
// pilot's BRIDGE figure plus about 2.4 points.
const WASH_CHANGE_CAP = 0.15;
const ciede2000 = `(a, b) => {
  const lab = c => { const f = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; const [r, g, b] = c.map(f);
    const x = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047, y = 0.2126 * r + 0.7152 * g + 0.0722 * b, z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
    const h = t => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116); return [116 * h(y) - 16, 500 * (h(x) - h(y)), 200 * (h(y) - h(z))]; };
  const [L1, a1, b1] = lab(a), [L2, a2, b2] = lab(b), R = Math.PI / 180;
  const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2), Cm = (C1 + C2) / 2, G = 0.5 * (1 - Math.sqrt(Cm ** 7 / (Cm ** 7 + 25 ** 7)));
  const A1 = (1 + G) * a1, A2 = (1 + G) * a2, c1 = Math.hypot(A1, b1), c2 = Math.hypot(A2, b2);
  const hh = (bb, aa) => { if (!bb && !aa) return 0; const v = Math.atan2(bb, aa) / R; return v < 0 ? v + 360 : v; };
  const h1 = hh(b1, A1), h2 = hh(b2, A2), dL = L2 - L1, dC = c2 - c1;
  let dh = c1 * c2 === 0 ? 0 : h2 - h1; if (dh > 180) dh -= 360; else if (dh < -180) dh += 360;
  const dH = 2 * Math.sqrt(c1 * c2) * Math.sin((dh / 2) * R), Lm = (L1 + L2) / 2, cm = (c1 + c2) / 2;
  let hm = h1 + h2; if (c1 * c2 !== 0) { if (Math.abs(h1 - h2) > 180) hm += hm < 360 ? 360 : -360; hm /= 2; }
  const T = 1 - 0.17 * Math.cos((hm - 30) * R) + 0.24 * Math.cos(2 * hm * R) + 0.32 * Math.cos((3 * hm + 6) * R) - 0.2 * Math.cos((4 * hm - 63) * R);
  const SL = 1 + (0.015 * (Lm - 50) ** 2) / Math.sqrt(20 + (Lm - 50) ** 2), SC = 1 + 0.045 * cm, SH = 1 + 0.015 * cm * T;
  const RT = -2 * Math.sqrt(cm ** 7 / (cm ** 7 + 25 ** 7)) * Math.sin(60 * Math.exp(-(((hm - 275) / 25) ** 2)) * R);
  return Math.sqrt((dL / SL) ** 2 + (dC / SC) ** 2 + (dH / SH) ** 2 + RT * (dC / SC) * (dH / SH));
}`;
test('wash spot check: under the wind, the share of water whose nearest forecast step changes with the seafloor', async t => {
  const out = [];
  for (const [name, view] of [['BRIDGE', BRIDGE], ['MID', MID]]) {
    const ctx = await context({ view, reduced: true });
    try {
      const page = await open(ctx);
      await shown(page);
      await setState(page, STATES.find(x => x.id === 'wind'));
      await page.waitForFunction(d => window.nvrQuality.seafloor().opacity === d && window.__nvrMap().getLayersOrder().includes('fc-gl'), M.under_forecast, { timeout: 20000 });
      await settle(page); await frames(page, 4);
      await page.evaluate(() => window.__sf.grab('with'));
      await page.evaluate(() => window.__nvrMap().setLayoutProperty('seafloor', 'visibility', 'none')); await settle(page); await frames(page, 4);
      await page.evaluate(() => window.__sf.grab('without'));
      await page.evaluate(() => { window.__nvrMap().setLayoutProperty('seafloor', 'visibility', 'visible'); window.__sf.alone('#00ff00'); }); await settle(page); await frames(page, 4);
      const r = await page.evaluate(async ([R, de]) => {
        const S = window.__sf; S.grab('alone'); S.mask('water', 'alone', '!green', R);
        const { SCALES } = await import('/map/forecast.js');
        const steps = SCALES.wash.map(c => c.map(v => Math.round(v * SCALES.alpha)));
        const dist = eval(de), A = S.shots.with, B = S.shots.without, m = S.masks.water, x0 = Math.round(R.x - A.x), y0 = Math.round(R.y - A.y);
        const memo = new Map();
        const near = (d, i) => {
          const key = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
          if (!memo.has(key)) { let k = 0, best = Infinity; steps.forEach((c, j) => { const e = dist([d[i], d[i + 1], d[i + 2]], c); if (e < best) { best = e; k = j; } }); memo.set(key, k); }
          return memo.get(key);
        };
        let water = 0, changed = 0;
        for (let y = 0; y < m.H; y++) for (let x = 0; x < m.W; x++) {
          if (!m[y * m.W + x] || (x + y) % 2) continue;   // every other pixel: enough for a share
          const i = ((y0 + y) * A.w + x0 + x) * 4; water++;
          if (near(A.d, i) !== near(B.d, i)) changed++;
        }
        return { water, changed };
      }, [REGION, ciede2000]);
      out.push(`${name}: ${pct(r.changed, r.water)}% of ${r.water} water px change step`);
      t.diagnostic(`${name}: under the wind at ${M.under_forecast}, ${r.changed} of ${r.water} water pixels sampled (${pct(r.changed, r.water)}%) take another step of the key with the seafloor`);
      assert.ok(r.water > 1000, `${name}: water in view`);
      if (REAL) {
        assert.ok(WASH_CHANGE_CAP != null, 'set WASH_CHANGE_CAP from the pilot\'s figure');
        assert.ok(r.changed <= WASH_CHANGE_CAP * r.water, `${name}: ${pct(r.changed, r.water)}% change step (cap ${(100 * WASH_CHANGE_CAP).toFixed(2)}%)`);
      }
      assert.deepEqual(page.errors, []);
    } finally { await ctx.close(); }
  }
  if (!REAL) return t.skip(`${FIX.label} is the stub (flat colours, no light): the figures above are printed only; ${out.join('; ')}`);
});

// 13. A zoom change from the top file's zooms (7 to 11) to a band's (12 to
// 14): one source, so the top file's tiles stand in while the band's header
// and tiles load, and no frame is blank. Tiles are 256 px, so the map asks
// for tile zoom round(map zoom + 1): the top file serves map zooms below
// 10.5. The fixture keeps each view's own zooms only, so the jump goes from
// GAP at map zoom 9.4 (z10, top) to 12.1 (z13, band), with the band's reads
// held back 1.5 s; the seafloor is drawn alone on green so each frame's
// seafloor pixels can be counted. On a 2x screen (256-pixel tiles; a 1x
// screen draws them at 512, one zoom lower).
test('zoom change from the top file to a band: no frame without the seafloor', async t => {
  const FROM = { center: GAP.center, zoom: 9.4 }, TO = { center: GAP.center, zoom: 12.1 };
  const ctx = await context({ view: FROM, dpr: 2, route: c => c.route(/\/map\/seafloor\/b\d+-[0-9a-f]{8}\.pmtiles$/, async r => { await new Promise(x => setTimeout(x, 1500)); await r.continue().catch(() => {}); }) });
  try {
    const page = await open(ctx);
    await shown(page);
    const before = await sea(page);
    assert.deepEqual(before.files, [M.files[0].name], `only the top file opened at map zoom ${FROM.zoom}: ${before.files}`);
    await page.evaluate(() => window.__sf.alone('#00ff00')); await settle(page);
    await page.evaluate(() => window.__sf.startRec()); await page.waitForTimeout(400);
    await jump(page, TO);
    await settle(page); await page.waitForTimeout(400);
    const rec = await page.evaluate(() => window.__sf.stopRec());
    const after = await sea(page);
    const band = route(M, 13, ...tileOf(TO.center, 13));
    t.diagnostic(`${rec.length} frames; seafloor px (of ${39 * 84}) at the start ${rec[0]?.sea}, lowest ${Math.min(...rec.map(r => r.sea))}, at the end ${rec.at(-1)?.sea}; files ${after.files.join(' ')}`);
    assert.ok(band && after.files.includes(band), `the band ${band} was opened after the jump: ${after.files}`);
    assert.ok(rec.length > 10, 'frames were recorded');
    assert.ok(rec[0].sea > 0.2 * 39 * 84 && rec.at(-1).sea > 0.2 * 39 * 84, 'the seafloor is drawn at both ends');
    noBlank(rec, 'top to band', ['sea']);
    assert.equal(after.state, 'shown');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

// A band's header that never comes (a dead zone on the water): tiles the map
// asks for and then leaves must let go of their places in MapLibre's queue of
// pictures at once. Before they did, a few pans with a band's header held
// stalled the satellite, the chart and the depth for good. Then a band held
// in view past the header time limit: its squares fail (the depth shows
// there), the seafloor stays, and the header, once it comes, serves the band.
test('band headers held, pans through the bands: the tiles left behind let go at once, the satellite of the next view loads; a band held past the time limit fails its squares only', async t => {
  const held = [], asked = [];
  let holding = true;
  // The band that holds a view's middle, by the map's own routing rule
  // (seafloor.json, any band zoom), so this holds for the stub, a cut and a
  // build alike.
  const bandOf = v => route(M, 13, ...tileOf(v.center, 13));
  // Views in three bands, then open water at map zoom 9.8 inside the box: on a
  // 2x screen tile zoom round(10.8) = 11, the top file's, so no band.
  const HOPS = [BRIDGE, GAP, MOUTH].map(v => [v, bandOf(v)]);
  assert.equal(new Set(HOPS.map(h => h[1])).size, 3, `three bands: ${HOPS.map(h => h[1])}`);
  const [BRIDGE_BAND, GAP_BAND] = [HOPS[0][1], HOPS[1][1]];
  const NEXT = { center: [-76.12, 38.05], zoom: 9.8 };
  const ctx = await context({ view: MID, dpr: 2, route: c => c.route(/\/map\/seafloor\/b\d+-[0-9a-f]{8}\.pmtiles$/, async r => {
    if (/^bytes=0-/.test(r.request().headers().range || '')) {
      asked.push(new URL(r.request().url()).pathname.split('/').pop());
      if (holding) { held.push(r); return; }
    }
    await r.continue().catch(() => {});
  }) });
  const heldNames = () => held.map(r => new URL(r.request().url()).pathname.split('/').pop());
  const headersOf = name => asked.filter(n => n === name).length;
  const timeLimitErrors = page => page.evaluate(() => window.__sf.errors.filter(e => e.tile).length);
  try {
    const page = await open(ctx);
    await shown(page);
    // At each view: that band's header asked for and held, and tiles of the
    // band waiting on it inside the seafloor's protocol (each holding one of
    // MapLibre's 16 places for pictures until it settles).
    let parked = 0;
    for (const [v, k] of HOPS) {
      await jump(page, v);
      for (let i = 0; i < 150 && !heldNames().includes(k); i++) await page.waitForTimeout(100);
      assert.ok(heldNames().includes(k), `${k}'s header was asked for: ${heldNames()}`);
      await page.waitForFunction(() => window.nvrQuality.seafloor().pending >= 4, null, { timeout: 15000 });
      await page.waitForTimeout(300);
      parked += (await sea(page)).pending;
    }
    // Pan on, timed in the page: every parked tile lets go within a few frames.
    const freed = await page.evaluate(([c, z]) => new Promise(res => {
      const t0 = performance.now(); window.nvrJump(c, z);
      const f = () => { const p = window.nvrQuality.seafloor().pending; if (p === 0) res({ ms: performance.now() - t0 }); else if (performance.now() - t0 > 7000) res({ ms: null, left: p }); else requestAnimationFrame(f); };
      requestAnimationFrame(f);
    }), [NEXT.center, NEXT.zoom]);
    const asked = Date.now();
    // Before the fix the satellite never loaded here, however long the wait.
    await page.waitForFunction(ids => { const m = window.__nvrMap(); const on = ids.filter(id => m.getSource(id) && m.getStyle().layers.some(l => l.source === id)); return on.length > 0 && on.every(id => m.isSourceLoaded(id)); }, ['usgsImg', 'usgsImgHD'], { timeout: 30000 });
    const ms = Date.now() - asked;
    t.diagnostic(`held ${heldNames().join(' ')}; ${parked} tiles parked on them over ${HOPS.length} views; after the pan every one let go in ${freed.ms?.toFixed(0)} ms (in the page); the satellite loaded ${ms} ms after that`);
    assert.ok(parked >= 16, `more tiles parked (${parked}) than MapLibre's 16 places: before the fix this stalled every picture`);
    assert.ok(freed.ms != null, `every parked tile let go after the pan (${freed.left} left)`);
    // Let go because the map left them, not by the header time limit: no
    // seafloor tile failed (an aborted tile is not an error to MapLibre).
    assert.equal(await timeLimitErrors(page), 0, 'no tile failed: they were let go');
    assert.equal((await sea(page)).state, 'shown');

    // Back into GAP's band, still held, and left there past the header time limit.
    await jump(page, GAP);
    await page.waitForFunction(() => window.nvrQuality.seafloor().pending >= 4, null, { timeout: 15000 });
    await page.waitForFunction(() => window.nvrQuality.seafloor().pending === 0, null, { timeout: 15000 });
    const failed = await timeLimitErrors(page);
    const s = await sea(page);
    t.diagnostic(`${GAP_BAND} held in view: ${failed} squares failed at the time limit; state ${s.state}; its header requests ${headersOf(GAP_BAND)}`);
    assert.ok(failed >= 4, 'its squares failed at the time limit');
    assert.equal(s.state, 'shown', 'the seafloor stays');
    assert.ok(await page.evaluate(() => !!window.__nvrMap().getLayer('seafloor')));
    // Two pans inside that band, each after its tiles' time limit: the header still
    // on its way serves the new tiles, so the band is not opened afresh per
    // pan (once at most, past SEAFLOOR_STALE_MS, 30 s, since it was asked for).
    const n0 = headersOf(GAP_BAND);
    for (const lon of [-76.30, -76.22]) {
      const before = await timeLimitErrors(page);
      await jump(page, { center: [lon, GAP.center[1]], zoom: GAP.zoom });
      await page.waitForFunction(() => window.nvrQuality.seafloor().pending >= 4, null, { timeout: 15000 });
      await page.waitForFunction(() => window.nvrQuality.seafloor().pending === 0, null, { timeout: 15000 });
      assert.ok(await timeLimitErrors(page) > before, 'the new squares failed at the time limit too');
    }
    t.diagnostic(`two pans inside ${GAP_BAND} after the time limit: its header asked for ${headersOf(GAP_BAND) - n0} more times`);
    assert.ok(headersOf(GAP_BAND) - n0 <= 1, `${GAP_BAND}'s header asked for ${headersOf(GAP_BAND) - n0} more times over two pans`);
    assert.equal((await sea(page)).state, 'shown');
    assert.deepEqual(page.errors, []);
    // The headers come at last: the bands work.
    holding = false;
    for (const r of held.splice(0)) await r.continue().catch(() => {});
    await jump(page, BRIDGE); await settle(page);
    const after = await sea(page);
    t.diagnostic(`after the headers came: files ${after.files.join(' ')}; header requests ${HOPS.map(([, k]) => `${k} ${headersOf(k)}`).join(', ')}`);
    assert.equal(after.state, 'shown');
    assert.ok(after.files.includes(BRIDGE_BAND), `${BRIDGE_BAND} opened once its header came: ${after.files}`);
    assert.equal(after.pending, 0);
    assert.deepEqual(page.errors, []);
  } finally { holding = false; for (const r of held) await r.continue().catch(() => {}); await ctx.close(); }
});

// A 1x screen draws the 512-pixel pictures at their own size: the map asks
// for the tiles of its own zoom, not the zoom above, and fewer of them.
test('a 1x screen asks for the seafloor tiles of its own zoom, fewer than a 2x screen', async t => {
  const seen = {};
  for (const dpr of [1, 2]) {
    const ctx = await context({ view: BRIDGE, dpr });
    try {
      const page = await open(ctx);
      await shown(page);
      seen[dpr] = await page.evaluate(() => { const m = window.__nvrMap(), tm = m.style.tileManagers.seafloor; return { size: m.getSource('seafloor').tileSize, zooms: [...new Set(tm.getIds().map(id => tm.getTileByID(id).tileID.canonical.z))], n: tm.getIds().length }; });
      assert.deepEqual(page.errors, []);
    } finally { await ctx.close(); }
  }
  t.diagnostic(`BRIDGE at map zoom ${BRIDGE.zoom}: 1x ${JSON.stringify(seen[1])}; 2x ${JSON.stringify(seen[2])}`);
  assert.equal(seen[1].size, 512); assert.equal(seen[2].size, 256);
  assert.deepEqual(seen[1].zooms, [Math.round(BRIDGE.zoom)], 'the map\'s own zoom');
  assert.deepEqual(seen[2].zooms, [Math.round(BRIDGE.zoom + 1)], 'the zoom above');
  assert.ok(seen[1].n < seen[2].n, `fewer tiles at 1x (${seen[1].n} against ${seen[2].n})`);
});

// Pages gives every file a new ETag at each publish; a browser that holds part
// of a file asks for more "if it is still the same" (If-Range, added by the
// browser's HTTP cache, below fetch), and after a publish gets the whole file
// back. A fetch made with cache 'no-store' never touches that cache, so it
// never sends If-Range: every fetch of a seafloor file is made so (seen from
// inside the page; Playwright's routing turns the HTTP cache off, so If-Range
// itself cannot be watched here).
test('every read of a seafloor file is made with cache no-store, past the HTTP cache', async t => {
  const ctx = await context({ view: BRIDGE, dpr: 2 });
  await ctx.addInitScript(() => {
    const f = window.fetch; window.__seaFetch = [];
    window.fetch = function (input, init) {
      const u = typeof input === 'string' ? input : input?.url || String(input);
      if (/\/map\/seafloor\/.*\.pmtiles/.test(u)) { const h = new Headers(init?.headers); window.__seaFetch.push({ file: u.split('/').pop(), cache: init?.cache ?? null, ifRange: h.get('if-range'), range: h.get('range') }); }
      return f.apply(this, arguments);
    };
  });
  try {
    const page = await open(ctx);
    await shown(page);
    await jump(page, KENT); await settle(page);
    await jump(page, BRIDGE); await settle(page);
    const reads = await page.evaluate(() => window.__seaFetch);
    t.diagnostic(`${reads.length} reads of ${[...new Set(reads.map(r => r.file))].join(' ')}; cache modes ${[...new Set(reads.map(r => r.cache))].join(' ')}`);
    assert.ok(reads.length >= 3 && reads.some(r => /^b\d/.test(r.file)), 'the top file and a band were read');
    assert.deepEqual(reads.filter(r => r.cache !== 'no-store'), [], 'every read past the HTTP cache');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

// The tile holding a point at zoom z (route() above, from
// tests/seafloor-manifest.mjs, names the file the map reads it from).
function tileOf([lon, lat], z) {
  const n = 2 ** z, r = (lat * Math.PI) / 180;
  return [Math.floor(((lon + 180) / 360) * n), Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)];
}
