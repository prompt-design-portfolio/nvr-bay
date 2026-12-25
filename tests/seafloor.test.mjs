// The sculpted seafloor on the high tier (site/map/seafloor.js), on a stand-in
// map: only the high tier with its flag gets it; it is added unseen just over
// the depth and under the contour lines, waits for its tiles, fades in, dims
// under a forecast colour, hides on the Map background, goes away on a
// step-down and for good when its list or a file fails. Its protocol sends
// each tile to the one file that holds it and always answers with a picture
// (a raster tile answered with no data never finishes loading), and its
// router gives the answers of tools/relief/contract.py (the contract:
// tools/relief/README.md, C7 and C8). The order with the depth layer is in
// tests/depth.test.mjs. Needs no Python and no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib'; import v8 from 'node:v8'; import vm from 'node:vm';
import {
  createSeafloor, route, SEAFLOOR_SOURCE, SEAFLOOR_LAYER, SEAFLOOR_FADE_MS, SEAFLOOR_PROTOCOL, SEAFLOOR_ATTRIBUTION, SEAFLOOR_EMPTY_PNG,
} from '../site/map/seafloor.js';
import { fakeStyle, fakeQuality, tick } from './fake-style.mjs';
import { route as reference, validateManifest, MIN_ZOOM, MAX_ZOOM, TILE_SIZE, BAND_ZOOM } from './seafloor-manifest.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const relief = p => path.join(ROOT, 'tools', 'relief', p);
const json = p => JSON.parse(fs.readFileSync(p, 'utf8'));
// The contract's example list (tools/relief/examples/seafloor.json): a top
// file and three bands, b1 rows 388-391, b2 392-395, b3 396-399.
const example = () => json(relief('examples/seafloor.json'));
const MANIFEST_URL = 'https://nvr.test/map/seafloor/seafloor.json';
const SRC = SEAFLOOR_SOURCE, LAYER = SEAFLOOR_LAYER;
const EMPTY = Buffer.from(SEAFLOOR_EMPTY_PNG, 'base64');
const ORDER = ['land', 'base-img', 'base-fill', 'deep4', 'deep5', 'depth', 'contour', 'fc-gl', 'land4', 'land5', 'shore5', 'spot'];

const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

// A stand-in for pmtiles.js's PMTiles: each file's header and tiles (by
// z/x/y, for every file), and a log of what was asked.
function fakeFiles({ tiles = new Map(), badHeader = new Set(), badRead = false, headerGate = null } = {}) {
  const log = [];
  class PMTiles {
    constructor(url) { this.url = url; this.name = url.split('/').pop(); log.push(['open', url]); }
    async getHeader() {
      log.push(['header', this.name]);
      if (headerGate) await headerGate;
      if (badHeader.has(this.name)) throw new Error(`${this.name}: 404`);
      return { tileType: 4 };
    }
    async getZxy(z, x, y, signal) {
      log.push(['zxy', this.name, z, x, y, signal]);
      if (badRead) throw new Error('range: 500');
      const t = tiles.get(`${z}/${x}/${y}`);
      return t ? { data: Uint8Array.from(t).buffer } : undefined;
    }
  }
  return { PMTiles, log, opened: () => log.filter(e => e[0] === 'open').map(e => e[1].split('/').pop()) };
}

// A seafloor on a stand-in map, started and given its first idle, as map.js's
// highOnly does once the tier is settled.
async function started({ flags = { seafloor: true }, order = ORDER, manifest = example(), fetchJson = null, files = fakeFiles(), reduced = true, base = 'sat' } = {}) {
  const m = fakeStyle(order), q = fakeQuality(flags), fc = { on: false }, motion = { reduced };
  const calls = { fetch: [], protocol: [] };
  const s = createSeafloor({
    getMap: () => m, quality: q, manifestUrl: MANIFEST_URL, forecastOn: () => fc.on, reduced: () => motion.reduced,
    fetchJson: (url, init) => { calls.fetch.push([url, init]); return fetchJson ? fetchJson(url, init) : Promise.resolve(structuredClone(manifest)); },
    PMTiles: files.PMTiles, addProtocol: (name, fn) => calls.protocol.push([name, fn]),
  });
  const listeners = () => ({ idle: m.listeners('idle'), sourcedata: m.listeners('sourcedata') });
  const atStart = listeners();
  s.applyBase(base); s.start(); m.fire('idle'); await tick();
  // The protocol as MapLibre calls it for one tile.
  const ask = (url, signal = new AbortController().signal) => calls.protocol[0][1]({ url, type: 'image' }, { signal });
  return { m, q, s, fc, motion, calls, files, listeners, atStart, ask };
}
// Its tiles for the view are in.
const tilesIn = (m, how = 'sourcedata') => { m.loadedSources.add(SRC); if (how === 'idle') m.fire('idle'); else m.fire('sourcedata', { sourceId: SRC, isSourceLoaded: true }); };
const paint = (m, k) => m.getLayer(LAYER)?.paint[k];
const tileUrl = (z, x, y, build = example().build) => `${SEAFLOOR_PROTOCOL}://${build}/${z}/${x}/${y}`;

// A PNG's size and its pixels' bytes (one filter byte a row).
function png(buf) {
  const b = Buffer.from(buf);
  assert.deepEqual([...b.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], 'a PNG');
  let p = 8, ihdr = null; const idat = [];
  while (p < b.length) {
    const len = b.readUInt32BE(p), type = b.toString('ascii', p + 4, p + 8), d = b.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') ihdr = d; if (type === 'IDAT') idat.push(d);
    p += 12 + len;
  }
  return { w: ihdr.readUInt32BE(0), h: ihdr.readUInt32BE(4), bits: ihdr[8], colour: ihdr[9], raw: [...zlib.inflateSync(Buffer.concat(idat))] };
}
const isEmptyTile = data => data instanceof ArrayBuffer && Buffer.from(data).equals(EMPTY);

// ---------- who gets it ----------

test('Standard and ?fx=-seafloor: nothing is fetched, opened or added, and a style change moves no layer', async () => {
  // Standard: no flag is on. ?fx=-seafloor: the other High flags are on, this one is not.
  for (const flags of [{}, { depth: true, shore: true, hd: true }]) {
    const { m, s, calls, files } = await started({ flags });
    m.fire('idle'); m.fire('styledata'); s.forecast(); await tick();
    assert.equal(m.getSource(SRC), undefined); assert.equal(m.getLayer(LAYER), undefined);
    assert.deepEqual(calls.fetch, []); assert.deepEqual(calls.protocol, []); assert.deepEqual(files.log, []);
    assert.ok(!m.log.some(x => x.startsWith('~')), m.log.join(' '));
    assert.deepEqual(s.state(), { state: 'off', want: false, base: 'sat', opacity: 0, level: 1, build: null, files: [] });
  }
});

test('High: the list is fetched afresh, the top file opened, then one raster source and one layer added unseen, over the depth and under the contours', async () => {
  for (const reduced of [true, false]) {
    const { m, s, calls, files } = await started({ reduced });
    const mf = example(), top = mf.files[0].name;
    assert.deepEqual(calls.fetch, [[MANIFEST_URL, { cache: 'no-cache' }]], 'network first: a rebuild is seen at once');
    assert.deepEqual(files.log, [['open', `https://nvr.test/map/seafloor/${top}`], ['header', top]], 'only the top file, beside the list');
    assert.equal(calls.protocol.length, 1); assert.equal(calls.protocol[0][0], 'nvrsea');
    assert.deepEqual(m.getSource(SRC), { type: 'raster', tiles: [`nvrsea://${mf.build}/{z}/{x}/{y}`], tileSize: 256, minzoom: 7, maxzoom: 14, bounds: mf.bounds, attribution: SEAFLOOR_ATTRIBUTION });
    const l = m.getLayer(LAYER);
    assert.equal(l.type, 'raster'); assert.equal(l.source, SRC);
    assert.deepEqual(l.layout, { visibility: 'visible' });
    assert.deepEqual(l.paint, { 'raster-opacity': 0, 'raster-fade-duration': reduced ? 0 : 300 });
    const ids = m.ids();
    assert.deepEqual(ids.slice(ids.indexOf('deep5'), ids.indexOf('land4') + 1), ['deep5', 'depth', LAYER, 'contour', 'fc-gl', 'land4'], ids.join(' '));
    assert.deepEqual(s.state(), { state: 'adding', want: true, base: 'sat', opacity: 0, level: 1, build: mf.build, files: [top] });
  }
});

test('High with no depth layer and no forecast colour yet: over the chart water, under the contours and the first land', async () => {
  const { m } = await started({ order: ORDER.filter(x => x !== 'depth' && x !== 'fc-gl') });
  const ids = m.ids();
  assert.deepEqual(ids.slice(ids.indexOf('deep4'), ids.indexOf('land4') + 1), ['deep4', 'deep5', LAYER, 'contour', 'land4'], ids.join(' '));
});

// ---------- fade in ----------

test('it waits for its raster tiles, then fades in to full over 400 ms, or at once under reduced motion', async () => {
  for (const [reduced, how] of [[false, 'sourcedata'], [true, 'idle']]) {
    const { m, s, listeners, atStart } = await started({ reduced });
    assert.deepEqual(listeners(), { idle: atStart.idle + 1, sourcedata: atStart.sourcedata + 1 }, 'waiting for its tiles');
    m.fire('idle'); m.fire('sourcedata', { sourceId: 'depth', isSourceLoaded: true }); await tick();
    assert.equal(paint(m, 'raster-opacity'), 0, 'no fade before its own tiles are in');
    assert.equal(s.state().state, 'adding');
    tilesIn(m, how);
    const ms = reduced ? 0 : SEAFLOOR_FADE_MS;
    assert.equal(SEAFLOOR_FADE_MS, 400);
    assert.deepEqual(paint(m, 'raster-opacity-transition'), { duration: ms, delay: 0 });
    assert.equal(paint(m, 'raster-opacity'), 1);
    assert.equal(s.state().state, 'adding', 'still fading');
    assert.deepEqual(listeners(), atStart, 'it stops listening once it fades in');
    await tick(ms + 100);
    assert.equal(s.state().state, 'shown'); assert.equal(s.state().opacity, 1);
  }
});

// ---------- forecast ----------

test('under a forecast colour it fades to the build\'s share (0.35), back to full without; a forecast that comes on while it loads makes the fade aim there', async () => {
  // The forecast comes on while the list is on its way: level() is 1 until the
  // list is in, then the build's share.
  const list = deferred();
  const a = await started({ fetchJson: () => list.promise, reduced: false });
  a.fc.on = true; a.s.forecast();
  assert.equal(a.s.state().level, 1, 'no list yet');
  list.resolve(example()); await tick();
  assert.equal(paint(a.m, 'raster-opacity'), 0, 'added unseen');
  assert.equal(a.s.state().level, 0.35);
  tilesIn(a.m);
  assert.equal(paint(a.m, 'raster-opacity'), 0.35);
  // Off and on again, with the same 400 ms transition.
  a.fc.on = false; a.s.forecast();
  assert.equal(paint(a.m, 'raster-opacity'), 1); assert.deepEqual(paint(a.m, 'raster-opacity-transition'), { duration: 400, delay: 0 });
  a.fc.on = true; a.s.forecast();
  assert.equal(paint(a.m, 'raster-opacity'), 0.35); assert.equal(a.s.state().opacity, 0.35);
  await tick(SEAFLOOR_FADE_MS + 100);
  assert.equal(a.s.state().state, 'shown');
  a.fc.on = false; a.s.forecast(); assert.equal(paint(a.m, 'raster-opacity'), 1);

  // The forecast comes on while its tiles are on their way: nothing shows yet,
  // and the fade aims at the share.
  const b = await started();
  b.fc.on = true; b.s.forecast();
  assert.equal(paint(b.m, 'raster-opacity'), 0, 'no fade before its tiles are in');
  tilesIn(b.m);
  assert.equal(paint(b.m, 'raster-opacity'), 0.35);

  // The share is the build's (under_forecast in the list), not a number of the map's.
  const half = example(); half.under_forecast = 0.5;
  const c = await started({ manifest: half });
  c.fc.on = true; tilesIn(c.m);
  assert.equal(paint(c.m, 'raster-opacity'), 0.5);
});

// ---------- step-down ----------

test('a step-down fades it out, then takes the layer and the source away, and its idle and sourcedata listeners with them', async () => {
  for (const [reduced, base] of [[false, 'sat'], [false, 'chart'], [true, 'sat'], [false, 'topo']]) {
    const { m, q, s, listeners, atStart, calls } = await started({ reduced, base });
    tilesIn(m); await tick(SEAFLOOR_FADE_MS + 100);
    assert.equal(s.state().state, 'shown');
    q.set({});
    const ms = reduced || base === 'topo' ? 0 : SEAFLOOR_FADE_MS;
    assert.equal(s.state().state, 'dropping'); assert.equal(paint(m, 'raster-opacity'), 0);
    assert.deepEqual(paint(m, 'raster-opacity-transition'), { duration: ms, delay: 0 }, `${base} reduced ${reduced}`);
    s.forecast(); assert.equal(paint(m, 'raster-opacity'), 0, 'a forecast change does not bring it back');
    await tick(ms + 100);
    assert.equal(m.getLayer(LAYER), undefined); assert.equal(m.getSource(SRC), undefined);
    assert.deepEqual(listeners(), atStart);
    assert.equal(s.state().state, 'off'); assert.equal(s.state().opacity, 0);
    // Not added again on this visit.
    q.set({ seafloor: true }); m.fire('idle'); await tick();
    assert.equal(m.getLayer(LAYER), undefined); assert.equal(calls.fetch.length, 1);
  }
});

test('a step-down while its tiles are on their way stops the wait at once and takes it away', async () => {
  const { m, q, s, listeners, atStart } = await started({ reduced: false });
  q.set({});
  assert.deepEqual(listeners(), atStart, 'no wait left behind');
  tilesIn(m, 'idle'); await tick(SEAFLOOR_FADE_MS + 100);
  assert.equal(m.getLayer(LAYER), undefined); assert.equal(m.getSource(SRC), undefined);
  assert.equal(s.state().state, 'off'); assert.equal(s.state().opacity, 0);
});

test('a step-down while the list or the top file\'s header is on its way adds nothing, then or later', async () => {
  // The list.
  const list = deferred();
  const a = await started({ fetchJson: () => list.promise });
  assert.equal(a.s.state().state, 'adding');
  a.q.set({});
  assert.equal(a.s.state().state, 'off');
  list.resolve(example()); await tick();
  a.q.set({ seafloor: true }); a.m.fire('idle'); await tick();
  assert.equal(a.m.getSource(SRC), undefined); assert.equal(a.m.getLayer(LAYER), undefined);
  assert.deepEqual(a.calls.protocol, []); assert.deepEqual(a.files.log, []); assert.equal(a.calls.fetch.length, 1);
  assert.equal(a.s.state().state, 'off');
  // The top file's header.
  const gate = deferred();
  const b = await started({ files: fakeFiles({ headerGate: gate.promise }) });
  assert.equal(b.files.log.length, 2, 'the header is on its way');
  b.q.set({});
  gate.resolve(); await tick();
  assert.equal(b.m.getSource(SRC), undefined); assert.equal(b.m.getLayer(LAYER), undefined); assert.deepEqual(b.calls.protocol, []);
  assert.equal(b.s.state().state, 'off');
  // A list that fails after the step-down is not a failure: it was not wanted.
  const late = deferred();
  const c = await started({ fetchJson: () => late.promise });
  c.q.set({}); late.reject(new Error('offline')); await tick();
  assert.equal(c.s.state().state, 'off');
});

// A full garbage collection, for the test below: node --test runs without
// --expose-gc, so the flag is set here and gc() taken from a fresh context.
const fullGc = (() => {
  try { v8.setFlagsFromString('--expose-gc'); return vm.runInNewContext('gc'); } catch { return null; }
})();

test('taken away by a step-down or a failure, it lets go of every file it opened, while a tile read on its way still finishes', { skip: !fullGc && 'no gc() in this Node' }, async () => {
  const mf = example(), [top, b1, b2] = mf.files.map(f => f.name);
  // Stand-in files, each watched with a WeakRef; a z13 read waits on `slow`,
  // so one can be on its way when the seafloor goes.
  const watched = opts => {
    const files = fakeFiles(opts), refs = [], slow = deferred();
    class Watched extends files.PMTiles {
      constructor(url) { super(url); refs.push(new WeakRef(this)); }
      async getZxy(z, x, y, signal) { if (z === 13) await slow.promise; return super.getZxy(z, x, y, signal); }
    }
    return { files: { ...files, PMTiles: Watched }, refs, slow };
  };
  const alive = async refs => { for (let i = 0; i < 4; i++) { fullGc(); await tick(10); } return refs.filter(r => r.deref()).length; };

  // A step-down once shown, with the top file and two bands open.
  {
    const { files, refs, slow } = watched({ tiles: new Map([['8/72/97', [1]], ['12/1150/1554', [2]], ['13/2300/3150', [3, 4]]]) });
    const { m, q, s, ask } = await started({ files });
    tilesIn(m); await tick(100); assert.equal(s.state().state, 'shown');
    await ask(tileUrl(8, 72, 97)); await ask(tileUrl(12, 1150, 1554));
    const onItsWay = ask(tileUrl(13, 2300, 3150)); await tick();
    assert.deepEqual(files.opened(), [top, b1, b2]);
    assert.equal(await alive(refs), 3, 'while shown, each opened file is kept for the next tile');
    q.set({}); await tick(100);
    assert.equal(s.state().state, 'off'); assert.equal(m.getSource(SRC), undefined);
    slow.resolve();
    assert.deepEqual([...new Uint8Array((await onItsWay).data)], [3, 4], 'the read on its way still answers');
    assert.equal(await alive(refs), 0, 'after the step-down no opened file is held');
    assert.deepEqual(s.state().files, [top, b1, b2], 'state() still lists the files that were opened');
  }
  // A band whose header fails: the top file and that band are let go too.
  {
    const { files, refs } = watched({ tiles: new Map([['8/72/97', [1]]]), badHeader: new Set([b2]) });
    const { m, s, ask } = await started({ files });
    tilesIn(m); await tick(100);
    await ask(tileUrl(8, 72, 97));
    await assert.rejects(ask(tileUrl(13, 2300, 3150)), /404/);
    assert.equal(s.state().state, 'failed');
    assert.deepEqual(files.opened(), [top, b2]);
    assert.equal(await alive(refs), 0, 'after a failure no opened file is held');
  }
});

// ---------- backgrounds ----------

test('the Map background hides it and Satellite and Dark show it; on Map it fades in without waiting for tiles it does not load', async () => {
  const { m, s } = await started({ base: 'topo' });
  assert.equal(m.getLayer(LAYER).layout.visibility, 'none');
  assert.equal(paint(m, 'raster-opacity'), 1, 'hidden, so nothing to wait for');
  await tick(100); assert.equal(s.state().state, 'shown');
  s.applyBase('sat'); assert.equal(m.getLayer(LAYER).layout.visibility, 'visible'); assert.equal(s.state().base, 'sat');
  s.applyBase('topo'); assert.equal(m.getLayer(LAYER).layout.visibility, 'none');
  s.applyBase('chart'); assert.equal(m.getLayer(LAYER).layout.visibility, 'visible'); assert.equal(s.state().base, 'chart');
  // A background chosen before it loads is the one it is added with.
  const b = await started({ base: 'chart' });
  assert.equal(b.m.getLayer(LAYER).layout.visibility, 'visible');
});

// ---------- failures ----------

test('a tile\'s error keeps the layer; a source error with no tile takes it away for the visit, with no retry after a tier change', async () => {
  const { m, q, s, listeners, atStart, calls } = await started();
  m.fire('error', { sourceId: SRC, tile: {}, error: new Error('range: 500') });
  m.fire('error', { sourceId: 'depth', error: new Error('404') });
  m.fire('error', { error: new Error('style') });
  assert.ok(m.getLayer(LAYER), 'one tile: that square shows the depth; another source\'s error is not the seafloor\'s');
  assert.equal(s.state().state, 'adding');
  m.fire('error', { sourceId: SRC, error: new Error('404') });
  assert.equal(m.getLayer(LAYER), undefined); assert.equal(m.getSource(SRC), undefined);
  assert.deepEqual(listeners(), atStart);
  assert.equal(s.state().state, 'failed'); assert.equal(s.state().opacity, 0);
  m.loadedSources.add(SRC); m.fire('idle'); await tick(80);
  q.set({}); q.set({ seafloor: true }); m.fire('idle'); await tick(80);
  assert.equal(m.getLayer(LAYER), undefined); assert.equal(s.state().state, 'failed'); assert.equal(calls.fetch.length, 1);
  // Shown first, then the source fails: failed at once, faded out (0 ms under
  // reduced motion), then the same.
  const b = await started();
  tilesIn(b.m); await tick(100);
  b.m.fire('error', { sourceId: SRC, error: new Error('404') });
  assert.equal(b.s.state().state, 'failed');
  assert.equal(paint(b.m, 'raster-opacity'), 0);
  await tick(60);
  assert.equal(b.m.getLayer(LAYER), undefined); assert.equal(b.m.getSource(SRC), undefined);
  assert.equal(b.s.state().state, 'failed');
});

test('a list that fails or cannot be read, or a top file whose header fails: nothing added, failed, not tried again', async () => {
  const bad = [
    ['the list is not there', { fetchJson: () => Promise.reject(new Error('404')) }],
    ['an empty list', { manifest: {} }],
    ['another format', { manifest: { ...example(), format: 2 } }],
    ['no build', { manifest: { ...example(), build: undefined } }],
    ['no share under a forecast', { manifest: { ...example(), under_forecast: undefined } }],
    ['a file outside the list\'s folder', { manifest: (m => { m.files[1].name = '../b1-c37a0ad0.pmtiles'; return m; })(example()) }],
    ['a band first', { manifest: (m => { m.files.reverse(); return m; })(example()) }],
    ['the top file\'s header fails', { files: fakeFiles({ badHeader: new Set([example().files[0].name]) }) }],
  ];
  for (const [why, opts] of bad) {
    const { m, q, s, calls } = await started(opts);
    assert.equal(s.state().state, 'failed', why);
    assert.equal(m.getSource(SRC), undefined, why); assert.equal(m.getLayer(LAYER), undefined, why);
    assert.deepEqual(calls.protocol, [], why); assert.deepEqual(s.state().files, [], why);
    q.set({}); q.set({ seafloor: true }); m.fire('idle'); await tick();
    assert.equal(calls.fetch.length, 1, why); assert.equal(s.state().state, 'failed', why);
  }
});

// ---------- the protocol ----------

test('the protocol reads each tile from the one file that holds it, opening a band\'s header the first time', async () => {
  const mf = example(), [top, b1, b2] = mf.files.map(f => f.name);
  const bytes = { '8/72/97': [1, 2, 3], '13/2300/3150': [4, 5], '13/2300/3160': [6] };
  const files = fakeFiles({ tiles: new Map(Object.entries(bytes)) });
  const { s, ask } = await started({ files });
  // z8: the top file.
  const signal = new AbortController().signal;
  let r = await ask(tileUrl(8, 72, 97), signal);
  assert.ok(r.data instanceof ArrayBuffer); assert.deepEqual([...new Uint8Array(r.data)], [1, 2, 3]);
  assert.deepEqual(files.log.at(-1), ['zxy', top, 8, 72, 97, signal], 'the map\'s abort signal goes with the read');
  // z13, row 3150 >> 3 = 393: b2; row 3160 >> 3 = 395: b2 again.
  assert.equal(route(mf, 13, 2300, 3150), b2);
  r = await ask(tileUrl(13, 2300, 3150)); assert.deepEqual([...new Uint8Array(r.data)], [4, 5]);
  r = await ask(tileUrl(13, 2300, 3160)); assert.deepEqual([...new Uint8Array(r.data)], [6]);
  assert.deepEqual(files.opened(), [top, b2], 'each file opened once, only when needed');
  assert.equal(files.log.filter(e => e[0] === 'header').length, 2);
  // z12, row 1554 >> 2 = 388: b1.
  await ask(tileUrl(12, 1150, 1554));
  assert.deepEqual(s.state().files, [top, b2, b1], 'in the order opened');
});

test('the protocol always answers with a picture: a tile no file holds, or one a file does not have, is a fresh 1 x 1 see-through PNG', async () => {
  const files = fakeFiles({ tiles: new Map([['12/1150/1560', []]]) });
  const { ask, s } = await started({ files });
  // Not in the file (land, or left out on purpose).
  const a = await ask(tileUrl(13, 2300, 3150)), b = await ask(tileUrl(13, 2300, 3150));
  assert.ok(isEmptyTile(a.data) && isEmptyTile(b.data));
  assert.notEqual(a.data, b.data, 'a fresh copy each time: the map may detach the one it is given');
  const p = png(a.data);
  assert.deepEqual([p.w, p.h, p.bits, p.colour], [1, 1, 8, 6], '1 x 1, 8-bit RGBA');
  assert.deepEqual(p.raw, [0, 0, 0, 0, 0], 'see-through');
  // A tile of no bytes.
  assert.ok(isEmptyTile((await ask(tileUrl(12, 1150, 1560))).data));
  // In no file at all: a z12 row north of b1, and outside the world. No file is opened for them.
  const before = files.log.length;
  for (const [z, x, y] of [[12, 1150, 1500], [13, 9000, 3150], [14, 0, 16384], [6, 18, 24], [15, 9332, 12600]]) assert.ok(isEmptyTile((await ask(tileUrl(z, x, y))).data), `${z}/${x}/${y}`);
  assert.equal(files.log.length, before);
  // Never null, at any zoom the map asks for.
  for (let z = 7; z <= 14; z++) {
    const n = 2 ** z, ys = [0, Math.floor(n * 0.38), Math.floor(n * 0.385), Math.floor(n * 0.39), n - 1];
    for (const x of [0, Math.floor(n * 0.29), n - 1]) for (const y of ys) {
      const r = await ask(tileUrl(z, x, y));
      assert.ok(r && r.data instanceof ArrayBuffer && r.data.byteLength > 0, `${z}/${x}/${y}`);
    }
  }
  assert.equal(s.state().state, 'adding');
});

test('a read that fails is that tile\'s error; a band whose header fails takes the seafloor away', async () => {
  // A read that fails: the handler rejects (a tile error); the layer stays.
  const a = await started({ files: fakeFiles({ badRead: true }) });
  await assert.rejects(a.ask(tileUrl(8, 72, 97)), /500/);
  assert.ok(a.m.getLayer(LAYER)); assert.equal(a.s.state().state, 'adding');
  // An aborted request (the tile left the view): rejected, as pmtiles.js's
  // own protocol does, and nothing else changes.
  const c = await started({ files: fakeFiles({ tiles: new Map([['8/72/97', [1]]]) }) });
  const gone = new AbortController(); gone.abort();
  await assert.rejects(c.ask(tileUrl(8, 72, 97), gone.signal), { name: 'AbortError' });
  assert.ok(!c.files.log.some(e => e[0] === 'zxy'), 'no range is read for it');
  assert.ok(c.m.getLayer(LAYER)); assert.equal(c.s.state().state, 'adding');
  // Not this build, or not a tile address.
  await assert.rejects(a.ask(tileUrl(8, 72, 97, '0'.repeat(16))));
  await assert.rejects(a.ask('nvrsea://x/8/72/97'));
  assert.ok(a.m.getLayer(LAYER));
  // A band's header fails: failed at once, faded out over SEAFLOOR_FADE_MS (not
  // cut in one frame), then layer and source removed; the depth shows.
  const b2 = example().files[2].name;
  const b = await started({ files: fakeFiles({ badHeader: new Set([b2]) }), reduced: false });
  tilesIn(b.m); await tick(SEAFLOOR_FADE_MS + 100); assert.equal(b.s.state().state, 'shown');
  await assert.rejects(b.ask(tileUrl(13, 2300, 3150)), /404/);
  assert.equal(b.s.state().state, 'failed');
  assert.ok(b.m.getLayer(LAYER), 'still there while it fades');
  assert.equal(paint(b.m, 'raster-opacity'), 0);
  assert.deepEqual(paint(b.m, 'raster-opacity-transition'), { duration: SEAFLOOR_FADE_MS, delay: 0 });
  // A square asked for while it fades: the empty tile, and no file opened.
  const during = b.files.log.length;
  assert.ok(isEmptyTile((await b.ask(tileUrl(12, 1150, 1554))).data), 'the empty tile while it fades out');
  assert.equal(b.files.log.length, during, 'nothing opened or read while it fades out');
  await tick(SEAFLOOR_FADE_MS + 100);
  assert.equal(b.s.state().state, 'failed');
  assert.equal(b.m.getLayer(LAYER), undefined); assert.equal(b.m.getSource(SRC), undefined);
  assert.deepEqual(b.s.state().files, [example().files[0].name], 'only files whose header opened');
  // With reduced motion, or before it had faded in: taken away at once.
  const r = await started({ files: fakeFiles({ badHeader: new Set([b2]) }) });
  tilesIn(r.m); await tick(100); assert.equal(r.s.state().state, 'shown');
  await assert.rejects(r.ask(tileUrl(13, 2300, 3150)), /404/);
  await tick(60);
  assert.equal(r.s.state().state, 'failed');
  assert.equal(r.m.getLayer(LAYER), undefined); assert.equal(r.m.getSource(SRC), undefined);
  const early = await started({ files: fakeFiles({ badHeader: new Set([b2]) }), reduced: false });
  await assert.rejects(early.ask(tileUrl(13, 2300, 3150)), /404/);
  assert.equal(early.s.state().state, 'failed');
  assert.equal(early.m.getLayer(LAYER), undefined, 'not faded in yet: removed at once');
});

// ---------- the router ----------

test('route() gives contract.py\'s answers for every case it lists, and the reference router\'s everywhere', () => {
  const m = example();
  assert.deepEqual(validateManifest(m), []);
  const { cases } = json(relief('examples/route-cases.json'));
  assert.ok(cases.length > 100);
  for (const c of cases) assert.equal(route(m, c.z, c.x, c.y), c.file, JSON.stringify(c));
  // Every zoom from 0 to 16, at the world's edges and across the box.
  for (let z = 0; z <= 16; z++) {
    const n = 2 ** z, xs = [-1, 0, 1, n >> 1, n - 1, n], ys = [...xs];
    for (let i = 0; i <= 64; i++) { xs.push(Math.floor(n * (0.2847 + 0.0061 * i / 64))); ys.push(Math.floor(n * (0.375 + 0.0156 * i / 64))); }
    for (const x of xs) for (const y of ys) assert.equal(route(m, z, x, y), reference(m, z, x, y), `${z}/${x}/${y}`);
  }
  // Not a tile address.
  for (const [z, x, y] of [[12.5, 1150, 1554], [12, 1150.5, 1554], [12, 1150, NaN], ['12', 1150, 1554]]) assert.equal(route(m, z, x, y), null);
});

test('route(): every tile of the box goes to exactly one file or to the empty tile, and the bands\' rows touch, do not overlap and cover the box', () => {
  const m = example();
  const lon2x = (lon, z) => Math.floor((lon + 180) / 360 * 2 ** z);
  const lat2y = (lat, z) => Math.floor((1 - Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) / Math.PI) / 2 * 2 ** z);
  const [w, s, e, n] = m.bounds;
  for (let z = MIN_ZOOM; z <= MAX_ZOOM; z++) {
    let counted = 0;
    for (let x = lon2x(w, z); x <= lon2x(e, z); x++) for (let y = lat2y(n, z); y <= lat2y(s, z); y++) {
      const holders = m.files.filter(f => z >= f.zooms[0] && z <= f.zooms[1] && (f.rows === null || (z >= BAND_ZOOM && f.rows[0] <= y >> (z - BAND_ZOOM) && y >> (z - BAND_ZOOM) <= f.rows[1])));
      assert.ok(holders.length <= 1, `${z}/${x}/${y} is in ${holders.length} files`);
      assert.equal(route(m, z, x, y), holders[0]?.name ?? null, `${z}/${x}/${y}`);
      assert.notEqual(route(m, z, x, y), null, `${z}/${x}/${y} lies in the box: a file holds it`);
      counted++;
    }
    assert.ok(counted > 0);
  }
  const rows = m.files.filter(f => f.rows).map(f => f.rows);
  for (let i = 1; i < rows.length; i++) assert.equal(rows[i][0], rows[i - 1][1] + 1, 'touch, no overlap');
  assert.ok(rows[0][0] <= lat2y(n, BAND_ZOOM) && rows.at(-1)[1] >= lat2y(s, BAND_ZOOM), 'cover the box');
});

// ---------- the contract ----------

test('the module keeps the contract\'s names, credit and empty picture, and imports nothing', () => {
  const py = fs.readFileSync(relief('contract.py'), 'utf8');
  const pyText = name => py.match(new RegExp(`^${name} = '([^']*)'`, 'm'))?.[1];
  assert.equal(SEAFLOOR_PROTOCOL, pyText('PROTOCOL'));
  assert.equal(SEAFLOOR_ATTRIBUTION, pyText('ATTRIBUTION'));
  assert.equal(SEAFLOOR_EMPTY_PNG, py.match(/^EMPTY_PNG = base64\.b64decode\('([^']*)'\)/m)?.[1]);
  assert.equal(SEAFLOOR_SOURCE, 'seafloor'); assert.equal(SEAFLOOR_LAYER, 'seafloor'); assert.equal(SEAFLOOR_FADE_MS, 400);
  assert.equal(TILE_SIZE, example().tileSize);
  assert.match(SEAFLOOR_ATTRIBUTION, /BlueTopo/); assert.match(SEAFLOOR_ATTRIBUTION, /Not for navigation/);
  assert.doesNotMatch(SEAFLOOR_ATTRIBUTION, /\d\s*(m|ft|metres|meters|feet)\b/i, 'no depth figure');
  // Loaded only by dynamic import, alone: it brings no other module with it.
  const src = fs.readFileSync(path.join(ROOT, 'site/map/seafloor.js'), 'utf8');
  assert.doesNotMatch(src, /^\s*import\s/m); assert.doesNotMatch(src, /\bimport\s*\(/);
  // Every name the contract's export block lists is exported.
  const readme = fs.readFileSync(relief('README.md'), 'utf8');
  const block = readme.slice(readme.indexOf('### C8.'), readme.indexOf('### C9.'));
  const names = [...block.matchAll(/export (?:const|function) (\w+)/g)].map(x => x[1]);
  assert.ok(names.length >= 6);
  for (const n of names) assert.match(src, new RegExp(`export (const|function) ${n}\\b`), n);
});

test('state() has the contract\'s fields', async () => {
  const { s } = await started();
  assert.deepEqual(Object.keys(s.state()).sort(), ['base', 'build', 'files', 'level', 'opacity', 'state', 'want']);
  assert.deepEqual(Object.keys(createSeafloor({ getMap: () => null, quality: fakeQuality({}), manifestUrl: MANIFEST_URL })).sort(), ['applyBase', 'forecast', 'start', 'state']);
});

test('the real fetch, pmtiles.js, MapLibre and reduced-motion functions are looked up only when first used', async () => {
  const saved = Object.fromEntries(['fetch', 'pmtiles', 'maplibregl', 'matchMedia'].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  const restore = () => { for (const [k, d] of Object.entries(saved)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; } };
  try {
    for (const k of ['pmtiles', 'maplibregl', 'matchMedia']) delete globalThis[k];
    const m = fakeStyle(ORDER), q = fakeQuality({ seafloor: true });
    // Made before any of them exist, as map.js may make it.
    const s = createSeafloor({ getMap: () => m, quality: q, manifestUrl: MANIFEST_URL, forecastOn: () => false });
    const files = fakeFiles(), asked = [], added = [];
    globalThis.fetch = async (url, init) => { asked.push([url, init]); return { ok: true, status: 200, json: async () => example() }; };
    globalThis.pmtiles = { PMTiles: files.PMTiles };
    globalThis.maplibregl = { addProtocol: (name, fn) => added.push(name) };
    globalThis.matchMedia = query => ({ matches: query === '(prefers-reduced-motion: reduce)' });
    s.start(); m.fire('idle'); await tick();
    assert.deepEqual(asked, [[MANIFEST_URL, { cache: 'no-cache' }]]);
    assert.deepEqual(added, ['nvrsea']); assert.deepEqual(files.opened(), [example().files[0].name]);
    assert.equal(m.getLayer(LAYER).paint['raster-fade-duration'], 0, 'reduced motion, from matchMedia');
    // The real fetch refuses an answer that is not ok: the list failed.
    globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => example() });
    const m2 = fakeStyle(ORDER), s2 = createSeafloor({ getMap: () => m2, quality: q, manifestUrl: MANIFEST_URL });
    s2.start(); m2.fire('idle'); await tick();
    assert.equal(s2.state().state, 'failed'); assert.equal(m2.getLayer(LAYER), undefined);
  } finally { restore(); }
});
