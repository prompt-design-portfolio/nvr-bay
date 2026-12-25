// How map.js wires the sculpted seafloor (site/map/seafloor.js) in: through
// highOnly, so only the High tier with the seafloor flag loads its code, after
// the first view and once the tier is settled; its list at
// seafloor/seafloor.json beside the page; told of each background and of each
// forecast layer coming on or going off, so it dims under the forecast's
// colours; and its state given to the tests (window.nvrQuality.seafloor).
//
// map.js is the whole page and cannot run here, so its own highOnly and the
// seafloor's lines are taken out of it and run on a stand-in map
// (tests/fake-style.mjs), with the real seafloor.js and stand-ins for fetch,
// pmtiles.js and MapLibre. The module itself is tested in seafloor.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path';
import * as seafloorModule from '../site/map/seafloor.js';
import { HEAT_FADE_ZOOMS } from '../site/map/hotgl.js';
import { fakeStyle, tick } from './fake-style.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const JS = fs.readFileSync(path.join(ROOT, 'site/map/map.js'), 'utf8');
const example = () => JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/relief/examples/seafloor.json'), 'utf8'));
const PAGE = 'https://nvr.test/map/?waves=0';
const ORDER = ['land', 'base-img', 'base-fill', 'deep4', 'deep5', 'depth', 'contour', 'fc-gl', 'land4', 'land5', 'shore5', 'spot'];

// map.js's own text for highOnly and the seafloor.
function piece(start, end) {
  const i = JS.indexOf(start);
  assert.ok(i >= 0, `map.js has ${start}`);
  const j = JS.indexOf(end, i);
  assert.ok(j > i, `map.js: the end of ${start}`);
  return JS.slice(i, j + end.length);
}
const HIGH_ONLY = piece('function highOnly(flag, load, off) {', '\n}\n');
const FORECAST_ON = piece('const forecastOn = ', ';\n');
const SEAFLOOR = piece("const seafloor = highOnly('seafloor', ", ";\n");

// The seafloor as map.js makes it, on a stand-in page: the map, the tier,
// the page's address and the forecast (fc.drawn(): a layer is on and a
// colour has been drawn since the forecast came on).
function page({ on = true } = {}) {
  const m = fakeStyle(ORDER), fc = { id: null, colour: false, active: () => fc.id, drawn: () => !!fc.id && fc.colour }, imports = [];
  // The heat (hotgl.js): drawn or not, as heatDrawn() says.
  const hot = { drawn: false, heatDrawn: () => hot.drawn };
  const changes = new Set();
  const QUALITY = { on: f => f === 'seafloor' && on, onChange: f => changes.add(f), settled: () => Promise.resolve(), set(v) { on = v; for (const f of changes) f(); } };
  // import('./seafloor.js') is the real module, counted.
  const load = p => { imports.push(p); assert.equal(p, './seafloor.js'); return Promise.resolve(seafloorModule); };
  const body = `${HIGH_ONLY}\n${FORECAST_ON}\n${SEAFLOOR.replace("import('./seafloor.js')", "__import('./seafloor.js')")}\nreturn seafloor;`;
  // eslint-disable-next-line no-new-func
  const seafloor = new Function('map', 'QUALITY', 'location', 'fc', '__import', 'hot', 'HEAT_FADE_ZOOMS', body)(m, QUALITY, { href: PAGE }, fc, load, hot, HEAT_FADE_ZOOMS);
  return { m, fc, hot, QUALITY, seafloor, imports };
}

// Stand-ins for what seafloor.js looks up when first used: fetch, pmtiles.js,
// MapLibre's addProtocol and the reduced-motion query.
async function withGlobals(run, { reduced = false } = {}) {
  const was = Object.fromEntries(['fetch', 'pmtiles', 'maplibregl', 'matchMedia'].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  const asked = { fetch: [], open: [], protocol: [] };
  class FetchSource { constructor(url) { this.url = url; } }
  class PMTiles {
    constructor(src) { asked.open.push(src.url); asked.noStore = [...(asked.noStore || []), src.chromeWindowsNoCache === true]; }
    async getHeader() { return { tileType: 4 }; }
    async getZxy() { return undefined; }
  }
  const set = (k, v) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  set('fetch', async (url, init) => { asked.fetch.push([url, init]); return { ok: true, status: 200, json: async () => example() }; });
  set('pmtiles', { PMTiles, FetchSource });
  set('maplibregl', { addProtocol: (name, fn) => asked.protocol.push(name) });
  set('matchMedia', q => ({ matches: reduced && q === '(prefers-reduced-motion: reduce)' }));
  try { await run(asked); } finally {
    for (const [k, d] of Object.entries(was)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
  }
}

// The page's load: map.js passes the background, then starts the High visuals;
// highOnly waits for the first idle, the module for one more.
async function load(p, base = 'sat') {
  p.seafloor.applyBase(base); p.seafloor.start();
  p.m.fire('idle'); await tick();
  p.m.fire('idle'); await tick();
}
const paint = (m, k) => m.getLayer('seafloor')?.paint[k];

test('Standard (or no seafloor flag): its code is never loaded, and it answers as off with the background chosen', async () => {
  await withGlobals(async asked => {
    const p = page({ on: false });
    await load(p, 'chart');
    p.seafloor.forecast(); p.m.fire('idle'); await tick();
    assert.deepEqual(p.imports, []);
    assert.deepEqual(asked, { fetch: [], open: [], protocol: [] }, 'nothing fetched, opened or registered');
    assert.deepEqual(p.seafloor.state(), { want: false, base: 'chart', state: 'off' });
    assert.equal(p.m.getLayer('seafloor'), undefined);
  });
});

test('High: loaded after the first view, its list fetched afresh from seafloor/ beside the page, then faded in over the depth', async () => {
  await withGlobals(async asked => {
    const p = page();
    p.seafloor.applyBase('sat'); p.seafloor.start();
    assert.deepEqual(p.seafloor.state(), { want: true, base: 'sat', state: 'off' }, 'before its code is in');
    assert.deepEqual(p.imports, [], 'nothing before the first view is in');
    p.m.fire('idle'); await tick();
    assert.deepEqual(p.imports, ['./seafloor.js']);
    assert.deepEqual(asked.fetch, [], 'its own start waits for the next idle');
    p.m.fire('idle'); await tick();
    const mf = example();
    assert.deepEqual(asked.fetch, [['https://nvr.test/map/seafloor/seafloor.json', { cache: 'no-cache' }]]);
    assert.deepEqual(asked.open, [`https://nvr.test/map/seafloor/${mf.files[0].name}`]);
    assert.deepEqual(asked.noStore, [true], 'read past the HTTP cache');
    assert.deepEqual(asked.protocol, ['nvrsea']);
    const ids = p.m.ids();
    assert.deepEqual(ids.slice(ids.indexOf('depth'), ids.indexOf('contour') + 1), ['depth', 'seafloor', 'contour'], ids.join(' '));
    p.m.loadedSources.add('seafloor'); p.m.fire('sourcedata', { sourceId: 'seafloor', isSourceLoaded: true });
    assert.equal(paint(p.m, 'raster-opacity'), 1, 'no forecast: full');
    assert.deepEqual(paint(p.m, 'raster-opacity-transition'), { duration: 400, delay: 0 });
    const s = p.seafloor.state();
    assert.deepEqual([s.state, s.want, s.base, s.build, s.files], ['adding', true, 'sat', mf.build, [mf.files[0].name]]);
  });
});

test('a forecast layer coming on dims it to the list\'s share, going off brings it back; a forecast already on when it loads, from the start', async () => {
  await withGlobals(async () => {
    const p = page();
    await load(p);
    p.m.loadedSources.add('seafloor'); p.m.fire('sourcedata', { sourceId: 'seafloor', isSourceLoaded: true });
    // forecast.js: the layer is on (barChanged): nothing drawn yet, still full.
    p.fc.id = 'fc-wind'; p.seafloor.forecast();
    assert.equal(paint(p.m, 'raster-opacity'), 1, 'a forecast not drawn yet leaves it full');
    // Its first colour is drawn (colourChanged): dimmed to the list's share.
    p.fc.colour = true; p.seafloor.forecast();
    assert.equal(paint(p.m, 'raster-opacity'), example().under_forecast);
    assert.equal(p.seafloor.state().level, 0.35);
    p.fc.id = null; p.fc.colour = false; p.seafloor.forecast();
    assert.equal(paint(p.m, 'raster-opacity'), 1);
  });
  await withGlobals(async () => {
    const p = page();
    p.fc.id = 'fc-waves'; p.fc.colour = true; p.seafloor.forecast(); // before its code is in: nothing to tell
    await load(p);
    p.m.loadedSources.add('seafloor'); p.m.fire('sourcedata', { sourceId: 'seafloor', isSourceLoaded: true });
    assert.equal(paint(p.m, 'raster-opacity'), 0.35, 'fades in straight to the share');
  }, { reduced: true });
});

// Gold stays the heat's alone (25 Dec 2026): under the heat the seafloor is
// at the list's share where the heat is full, back to full by the zoom the
// heat is gone, as a ramp on the zoom that MapLibre draws; a forecast colour
// still dims it flat.
test('under the heat: the list\'s share where the heat is full, full again as it fades out by zoom; a forecast colour wins', async () => {
  assert.deepEqual(HEAT_FADE_ZOOMS, [9, 11], 'the heat fades out from zoom 9 to 11 (hotgl.js OPACITY)');
  await withGlobals(async () => {
    const p = page(), u = example().under_forecast;
    p.hot.drawn = true;
    await load(p);
    p.m.loadedSources.add('seafloor'); p.m.fire('sourcedata', { sourceId: 'seafloor', isSourceLoaded: true });
    const ramp = ['interpolate', ['linear'], ['zoom'], 9, u, 11, 1];
    assert.deepEqual(paint(p.m, 'raster-opacity'), ramp, 'faded in to the ramp');
    for (const [z, want] of [[7, u], [9, u], [10, (u + 1) / 2], [11, 1], [14, 1]]) {
      p.m.getZoom = () => z;
      assert.ok(Math.abs(p.seafloor.state().level - want) < 1e-9, `zoom ${z}: ${p.seafloor.state().level}, want ${want}`);
      assert.ok(Math.abs(p.seafloor.state().opacity - want) < 1e-9, `zoom ${z}: opacity ${p.seafloor.state().opacity}`);
    }
    p.m.getZoom = () => 8;
    p.fc.id = 'fc-wind'; p.fc.colour = true; p.seafloor.forecast();
    assert.equal(paint(p.m, 'raster-opacity'), u, 'a forecast colour: flat at the share');
    p.fc.id = null; p.fc.colour = false; p.seafloor.forecast();
    assert.deepEqual(paint(p.m, 'raster-opacity'), ramp, 'the forecast off: the ramp again');
    p.hot.drawn = false; p.seafloor.forecast();
    assert.equal(paint(p.m, 'raster-opacity'), 1, 'the heat off: full');
    assert.equal(p.seafloor.state().level, 1);
    p.hot.drawn = true; p.seafloor.forecast();
    assert.deepEqual(paint(p.m, 'raster-opacity'), ramp, 'the heat on: the ramp');
  });
});

// Every place map.js switches the heat or gives it new spots tells the
// seafloor straight after, so the ramp follows the heat. The one exception is
// the tests' nvrHeatOnly, which changes the heat alone so a test can compare
// the map with and without it.
test('each heat switch and each new set of spots in map.js is followed by seafloor.forecast()', () => {
  const calls = [...JS.matchAll(/hot\.(setVisible|setPoints)\(/g)];
  assert.ok(calls.length >= 5, `map.js switches the heat or sets its spots (${calls.length})`);
  let hook = 0;
  for (const c of calls) {
    const start = JS.lastIndexOf('\n', c.index) + 1, line = JS.slice(start, JS.indexOf('\n', c.index));
    if (line.startsWith('window.nvrHeatOnly = ')) { hook++; assert.doesNotMatch(line, /seafloor/, 'nvrHeatOnly changes the heat alone'); continue; }
    assert.match(line.slice(c.index - start), /seafloor\.forecast\(\)/, `followed by seafloor.forecast(): ${line.trim().slice(0, 90)}`);
  }
  assert.equal(hook, 1, 'the tests\' hook is there once');
  assert.match(SEAFLOOR, /heatOn: \(\) => hot\.heatDrawn\(\), heatZooms: HEAT_FADE_ZOOMS/);
});

test('the background chosen reaches it, before and after its code is in: hidden on Map, shown on Satellite and Dark', async () => {
  await withGlobals(async () => {
    const p = page();
    await load(p, 'topo');
    assert.equal(p.m.getLayer('seafloor').layout.visibility, 'none');
    p.seafloor.applyBase('chart');
    assert.equal(p.m.getLayer('seafloor').layout.visibility, 'visible');
    assert.equal(p.seafloor.state().base, 'chart');
  });
});

test('a step down takes it away (the module listens to the tier map.js passes it)', async () => {
  await withGlobals(async () => {
    const p = page();
    await load(p);
    p.m.loadedSources.add('seafloor'); p.m.fire('sourcedata', { sourceId: 'seafloor', isSourceLoaded: true });
    p.QUALITY.set(false);
    await tick(500);
    assert.equal(p.m.getLayer('seafloor'), undefined); assert.equal(p.m.getSource('seafloor'), undefined);
    assert.equal(p.seafloor.state().state, 'off');
  }, { reduced: false });
});

test('map.js starts it, passes it each background and each forecast change, and gives its state to the tests', () => {
  // The order matters, not the lines between: comments may come and go.
  const onLoad = piece("map.on('load', () => {", '\n  });\n');
  assert.match(onLoad, /^map\.on\('load', \(\) => \{\s*applyBase\(base\);/);
  assert.match(onLoad, /QUALITY\.start\(map\); imagery\.start\(\); depthShade\.start\(\); shore\.start\(\); seafloor\.start\(\);/);
  assert.ok(onLoad.indexOf('applyBase(base);') < onLoad.indexOf('seafloor.start();'), 'the background is set before the seafloor starts');
  const applyBase = piece('function applyBase(b) {', '\n}\n');
  assert.match(applyBase, /depthShade\.applyBase\(b\); shore\.applyBase\(b\); seafloor\.applyBase\(b\);/);
  // forecast.js calls barChanged once a layer is on and once it is off
  // (setLayer), each time after `active` is set, and colourChanged when its
  // first colour is drawn (show), so fc.drawn() is current each time.
  assert.match(JS, /barChanged: \(\) => \{ seafloor\.forecast\(\);/);
  assert.match(JS, /colourChanged: \(\) => seafloor\.forecast\(\)/);
  assert.match(JS, /const forecastOn = \(\) => !!fc\.drawn\?\.\(\);/);
  const FC = fs.readFileSync(path.join(ROOT, 'site/map/forecast.js'), 'utf8');
  const s = FC.indexOf('async function setLayer(id, on) {'), e = FC.indexOf('\n  function ', s + 1);
  assert.ok(s >= 0 && e > s, 'forecast.js has setLayer');
  const setLayer = FC.slice(s, e), split = setLayer.indexOf('} else if (active === id) {');
  assert.ok(split > 0, 'setLayer has its on and off branches');
  const onBranch = setLayer.slice(0, split), offBranch = setLayer.slice(split);
  const inOrder = (src, ...parts) => {
    let at = -1;
    for (const p of parts) { const i = src.indexOf(p, at + 1); if (i < 0) return false; at = i; }
    return true;
  };
  assert.ok(inOrder(onBranch, 'active = id;', 'deps.barChanged?.();', 'await loadMeta()'), 'on: active is set, then barChanged, before the forecast loads');
  assert.ok(inOrder(offBranch, 'active = null;', 'colourDrawn = false;', 'deps.barChanged?.();'), 'off: active and the drawn colour cleared, then barChanged');
  const sh = FC.indexOf('async function show() {'), she = FC.indexOf('\n  }\n', sh);
  assert.ok(inOrder(FC.slice(sh, she), 'cur = fr;', 'colourDrawn = true; deps.colourChanged?.();'), 'show: the first frame drawn sets it, then colourChanged');
  assert.match(FC, /drawn: \(\) => !!active && colourDrawn/);
  // A layer that cannot be drawn this run (its list failed, or not ok) clears it.
  // A layer that cannot be drawn this run (not ok) clears it. A list that fails
  // does not: no colour of this folder can have been drawn, and a stale call's
  // failure (after a group switch) must not brighten the new group's colour.
  assert.ok(onBranch.includes('if (!l?.ok) { undrawn();'), 'on: a layer that cannot be drawn clears the drawn colour');
  assert.ok(!/catch \{[^}]*undrawn\(\)/.test(onBranch), 'a failed list leaves the flag alone');
  assert.match(JS, /window\.nvrQuality = \{[^\n]*seafloor: \(\) => seafloor\.state\(\)/);
});
