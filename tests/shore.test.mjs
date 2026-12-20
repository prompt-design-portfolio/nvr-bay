// The crisp shoreline over the satellite on the high tier (site/map/shore.js,
// tools/depth/build-shore.py): every group has its files, the fill taken back
// only loses water and never gains any, and on the map the order of steps
// never leaves water undrawn: the vector water goes on before the fill is
// taken back, and the full fill is back before the vector water goes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib';
import { createShore, shoreUrl, hdUrl, stdUrl, SHORE_LAYER, SHORE_SOURCE, SHORE_COLOR } from '../site/map/shore.js';
import { fakeStyle, fakeQuality, tick } from './fake-style.mjs';
import { pmHeader } from './pm-header.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const site = p => path.join(ROOT, 'site', p);
const groups = fs.readdirSync(path.join(ROOT, 'config/groups')).filter(f => f.endsWith('.json')).map(f => JSON.parse(fs.readFileSync(path.join(ROOT, 'config/groups', f), 'utf8')))
  .filter(g => g.files?.tiles && g.files?.water_fill && fs.existsSync(site(g.files.tiles)));

test('the file names: "shore" for "bay", "-hd" before .png, and back', () => {
  assert.equal(shoreUrl('https://x.io/nvr-bay/map/bay.pmtiles'), 'https://x.io/nvr-bay/map/shore.pmtiles');
  assert.equal(shoreUrl('https://x.io/nvr-bay/map/bay-va.pmtiles'), 'https://x.io/nvr-bay/map/shore-va.pmtiles');
  for (const u of ['https://x.io/map/water-fill.png', 'https://x.io/map/water-fill-va.png', 'https://x.io/map/water-fill.png?v=2']) {
    const h = hdUrl(u);
    assert.match(h, /-hd\.png/); assert.equal(hdUrl(h), h, 'once only'); assert.equal(stdUrl(h), u); assert.equal(stdUrl(u), u);
  }
});

// A palette PNG's pixels (8-bit or less, no interlace), for the fill pictures.
function palettePixels(file) {
  const b = fs.readFileSync(file); let o = 8; const idat = []; let w, h, depth, plte, trns;
  while (o < b.length) {
    const len = b.readUInt32BE(o), type = b.toString('ascii', o + 4, o + 8), data = b.subarray(o + 8, o + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; assert.equal(data[9], 3, 'palette'); assert.equal(data[12], 0, 'not interlaced'); }
    if (type === 'PLTE') plte = [...data]; if (type === 'tRNS') trns = [...data]; if (type === 'IDAT') idat.push(data);
    o += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat)), rb = Math.ceil((w * depth) / 8), px = new Uint8Array(w * h);
  let prev = Buffer.alloc(rb);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (rb + 1)], line = Buffer.from(raw.subarray(y * (rb + 1) + 1, (y + 1) * (rb + 1)));
    const bpp = 1;
    for (let i = 0; i < rb; i++) {
      const a = i >= bpp ? line[i - bpp] : 0, up = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      if (f === 1) line[i] = (line[i] + a) & 255; else if (f === 2) line[i] = (line[i] + up) & 255;
      else if (f === 3) line[i] = (line[i] + ((a + up) >> 1)) & 255;
      else if (f === 4) { const p = a + up - c, pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - c); line[i] = (line[i] + (pa <= pb && pa <= pc ? a : pb <= pc ? up : c)) & 255; }
    }
    for (let x = 0; x < w; x++) { const bit = x * depth; px[y * w + x] = (line[bit >> 3] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1); }
    prev = line;
  }
  return { w, h, px, plte, trns };
}

for (const g of groups) test(`${g.id}: its shore tiles match its charts, and its fill taken back only loses water near the land`, () => {
  const tiles = site(g.files.tiles), shore = shoreUrl(tiles);
  assert.ok(fs.existsSync(shore), `${path.basename(shore)} is built (tools/depth/build-shore.py)`);
  const c = pmHeader(tiles), s = pmHeader(shore);
  assert.equal(s.tileType, 1, 'vector tiles'); assert.equal(s.minZoom, c.minZoom); assert.equal(s.maxZoom, Math.min(13, c.maxZoom));
  for (const k of ['w', 's', 'e', 'n']) assert.equal(s[k], c[k], k);
  assert.ok(fs.statSync(shore).size < 3e6, 'small');
  const fill = palettePixels(site(g.files.water_fill)), hd = palettePixels(hdUrl(site(g.files.water_fill)));
  assert.equal(hd.w, fill.w); assert.equal(hd.h, fill.h);
  assert.deepEqual(hd.plte.slice(0, 9), fill.plte.slice(0, 9), 'the same colours');
  assert.equal(hd.trns[0], 0, 'see-through where empty');
  let taken = 0, water = 0;
  for (let i = 0; i < fill.px.length; i++) {
    if (fill.px[i] === 1) water++;
    if (hd.px[i] === fill.px[i]) continue;
    assert.ok(fill.px[i] === 1 && hd.px[i] === 0, `pixel ${i}: only water is taken away (${fill.px[i]} -> ${hd.px[i]})`);
    taken++;
  }
  assert.ok(taken > 0 && taken < 0.1 * water, `${taken} of ${water} water pixels taken back`);
});

// ---------- on the map ----------
const ORDER = ['land', 'base-img', 'base-fill', 'base-fill-va', 'base-topo', 'deep4', 'deep5', 'contour', 'deep4-va', 'deep5-va', 'fc-gl', 'land4', 'land5'];
const FILLS = { '': 'https://x.io/map/water-fill.png', '-va': 'https://x.io/map/water-fill-va.png' };
async function started(flags, { base = 'sat', fail = false } = {}) {
  const m = fakeStyle(ORDER), q = fakeQuality(flags);
  for (const [suf, url] of Object.entries(FILLS)) { m.addSource(`waterfill${suf}`, { type: 'image', url, coordinates: [[0, 1], [1, 1], [1, 0], [0, 0]] }); if (fail) m.getSource(`waterfill${suf}`).fail.add(hdUrl(url)); }
  const groups = () => Object.keys(FILLS).map(suf => ({ suf, tiles: `https://x.io/map/bay${suf}.pmtiles` }));
  const s = createShore({ getMap: () => m, quality: q, groups, reduced: () => true, wait: 200 });
  s.applyBase(base); s.start(); m.fire('idle'); await tick();
  return { m, q, s };
}
const shown = async m => { for (const suf of Object.keys(FILLS)) m.loadedSources.add(`${SHORE_SOURCE}${suf}`); m.fire('idle'); await tick(120); };

test('Standard: no shore tiles, and the fill pictures stay as they are', async () => {
  const { m, s } = await started({});
  assert.ok(!m.ids().some(x => x.startsWith(SHORE_LAYER)));
  assert.deepEqual(s.state().fills, { '': 'water-fill.png', '-va': 'water-fill-va.png' });
});

test('High: each group\'s vector water goes over every fill and under all chart water, then the fills are taken back', async () => {
  const { m, s } = await started({ shore: true });
  const ids = m.ids();
  for (const suf of Object.keys(FILLS)) {
    const id = `${SHORE_LAYER}${suf}`;
    assert.ok(ids.indexOf(id) > ids.indexOf('base-fill-va') && ids.indexOf(id) < ids.indexOf('deep4'), ids.join(' '));
    assert.equal(m.getSource(`${SHORE_SOURCE}${suf}`).url, `pmtiles://https://x.io/map/shore${suf}.pmtiles`);
    assert.deepEqual(m.getLayer(id).paint['fill-color'], SHORE_COLOR);
    assert.equal(m.getLayer(id)['source-layer'], 'water4');
  }
  // Not yet: the vector tiles are not in, so the full fills stay.
  assert.deepEqual(s.state().fills, { '': 'water-fill.png', '-va': 'water-fill-va.png' });
  await shown(m);
  assert.deepEqual(s.state().fills, { '': 'water-fill-hd.png', '-va': 'water-fill-va-hd.png' });
  assert.deepEqual(s.state().groups, { '': 'shown', '-va': 'shown' });
  for (const suf of Object.keys(FILLS)) assert.equal(m.getLayer(`${SHORE_LAYER}${suf}`).paint['fill-opacity'], 1);
});

test('only over the satellite: hidden on Dark and Map, and shown again on Satellite', async () => {
  const { m, s } = await started({ shore: true }); await shown(m);
  for (const [b, v] of [['chart', 'none'], ['topo', 'none'], ['sat', 'visible']]) { s.applyBase(b); assert.equal(m.getLayer(SHORE_LAYER).layout.visibility, v, b); }
});

test('stepping down: the full fill is back before the vector water goes', async () => {
  const { m, q, s } = await started({ shore: true }); await shown(m);
  q.set({});
  // While the full picture loads, the vector water stays.
  assert.ok(m.getLayer(SHORE_LAYER), 'vector water kept until the full fill is drawn');
  await tick(60);
  assert.equal(m.getLayer(SHORE_LAYER), undefined); assert.equal(m.getSource(SHORE_SOURCE), undefined);
  assert.deepEqual(s.state().fills, { '': 'water-fill.png', '-va': 'water-fill-va.png' });
  const order = m.log.filter(x => /waterfill|shorewater/.test(x));
  assert.deepEqual(order.filter(x => x.startsWith('-')), ['-layer shorewater', '-source shorewater', '-layer shorewater-va', '-source shorewater-va']);
});

test('if a taken-back fill cannot be loaded, the full one stays under the vector water', async () => {
  const { m, s } = await started({ shore: true }, { fail: true }); await shown(m); await tick(250);
  assert.deepEqual(s.state().groups, { '': 'shown-full', '-va': 'shown-full' });
  for (const suf of Object.keys(FILLS)) assert.equal(m.getSource(`waterfill${suf}`).image.url, undefined, 'the full picture is still the one drawn');
  assert.ok(m.getLayer(SHORE_LAYER));
});

test('a shore file that fails (MapLibre then calls it loaded): that group keeps its full fill and is not tried again', async () => {
  const { m, s } = await started({ shore: true });
  // Maryland's file fails before its tiles are in; Virginia's loads.
  m.fire('error', { sourceId: SHORE_SOURCE, error: new Error('404') });
  m.loadedSources.add(SHORE_SOURCE); m.loadedSources.add(`${SHORE_SOURCE}-va`); m.fire('idle'); await tick(120);
  assert.deepEqual(s.state().fills, { '': 'water-fill.png', '-va': 'water-fill-va-hd.png' });
  assert.equal(m.getLayer(SHORE_LAYER), undefined); assert.equal(m.getSource(SHORE_SOURCE), undefined);
  assert.deepEqual(s.state().failed, ['']);
  s.applyBase('sat'); m.fire('idle'); await tick(120);
  assert.equal(m.getLayer(SHORE_LAYER), undefined, 'not added again');
  // A tile failing later, once the fill is taken back: the full fill returns first.
  m.fire('error', { sourceId: `${SHORE_SOURCE}-va`, tile: {}, error: new Error('network') });
  assert.ok(m.getLayer(`${SHORE_LAYER}-va`), 'vector water kept while the full fill loads');
  await tick(60);
  assert.equal(m.getLayer(`${SHORE_LAYER}-va`), undefined);
  assert.deepEqual(s.state().fills, { '': 'water-fill.png', '-va': 'water-fill-va.png' });
  // Another source's error changes nothing.
  m.fire('error', { sourceId: 'bay', error: new Error('x') });
});

test('a group with a fill but no charts on the map gets nothing: map.js lists only groups with both', () => {
  const js = fs.readFileSync(new URL('../site/map/map.js', import.meta.url), 'utf8');
  assert.match(js, /const shoreGroups = \(\) => allGroups\(\)\.filter\(g => g\.files\.tiles && map\?\.getSource\(`waterfill\$\{SUF\(g\)\}`\) && map\.getSource\(`bay\$\{SUF\(g\)\}`\)\)/);
  assert.match(js, /createShore\(\{ getMap: \(\) => map, quality: QUALITY, groups: shoreGroups \}\)/);
});

test('the depth and shore code is loaded only on High, after the first view: never preloaded, never imported up front', () => {
  const js = fs.readFileSync(new URL('../site/map/map.js', import.meta.url), 'utf8');
  const html = fs.readFileSync(new URL('../site/map/index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(js, /^import .*'\.\/(depth|shore)\.js'/m);
  assert.match(js, /highOnly\('depth', \(\) => import\('\.\/depth\.js'\)/);
  assert.match(js, /highOnly\('shore', \(\) => import\('\.\/shore\.js'\)/);
  assert.doesNotMatch(html, /href="(depth|shore)\.js"/);
});
