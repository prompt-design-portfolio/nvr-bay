// The crisp shoreline over the satellite on the high tier (site/map/shore.js,
// tools/depth/build-shore.py): every group has its files, the fill taken back
// only loses water and never gains any, two groups' copies never both leave
// out the same water, and on the map the order of steps never leaves water
// undrawn: the vector water goes on before the fill is taken back, a fill
// leaves out another group's water only while that group draws it, and the
// full fill is back before the vector water goes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib';
import { createShore, shoreUrl, hdUrl, stdUrl, fillUrl, fillKind, SHORE_LAYER, SHORE_SOURCE, SHORE_COLOR } from '../site/map/shore.js';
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
    for (const o of [{ x: 'va' }, { hd: true, x: 'md' }]) {
      const v = fillUrl(u, o);
      assert.deepEqual(fillKind(v), { hd: !!o.hd, x: o.x }); assert.equal(stdUrl(v), u); assert.equal(fillUrl(v, o), v);
    }
  }
  assert.equal(fillUrl('https://x.io/map/water-fill-va.png', { hd: true, x: 'md' }), 'https://x.io/map/water-fill-va-hd-xmd.png');
  assert.equal(fillUrl('https://x.io/map/water-fill.png', { x: 'va' }), 'https://x.io/map/water-fill-xva.png');
  // No group's own fill name reads as a copy.
  for (const g of groups) assert.deepEqual(fillKind(g.files.water_fill), { hd: false, x: null }, g.files.water_fill);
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

// Each group's fill corners, from its water.js (WATER_FILL).
const corners = g => {
  const js = fs.readFileSync(site(g.files.water.replace(/\.png$/, '.js')), 'utf8');
  const c = JSON.parse(/WATER_FILL\s*=\s*\{[^}]*coordinates:\s*(\[\[.*?\]\])\s*\}/.exec(js)[1]);
  return [Math.min(...c.map(p => p[0])), Math.min(...c.map(p => p[1])), Math.max(...c.map(p => p[0])), Math.max(...c.map(p => p[1]))];
};
const merc = lat => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
const unmerc = y => (360 / Math.PI) * Math.atan(Math.exp(y)) - 90;

for (const g of groups) test(`${g.id}: its shore tiles match its charts, and its fill taken back only loses water near the land, inside its charts`, () => {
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
  // Each pixel's place, from the fill's corners (rows on the map's own scale).
  const [w0, s0, e0, n0] = corners(g), lonOf = x => w0 + ((x + 0.5) / fill.w) * (e0 - w0), latOf = y => unmerc(merc(n0) - ((y + 0.5) / fill.h) * (merc(n0) - merc(s0)));
  // Not water in the fill itself (land, its land colour or see-through) within this many pixels.
  const R = 4, notWater = (x, y) => { for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) { const X = x + dx, Y = y + dy; if (X >= 0 && Y >= 0 && X < fill.w && Y < fill.h && fill.px[Y * fill.w + X] !== 1) return true; } return false; };
  let taken = 0, water = 0, far = 0, outside = 0;
  for (let i = 0; i < fill.px.length; i++) {
    if (fill.px[i] === 1) water++;
    if (hd.px[i] === fill.px[i]) continue;
    assert.ok(fill.px[i] === 1 && hd.px[i] === 0, `pixel ${i}: only water is taken away (${fill.px[i]} -> ${hd.px[i]})`);
    taken++;
    const x = i % fill.w, y = (i - x) / fill.w, lon = lonOf(x), lat = latOf(y);
    if (lon < c.w - 0.01 || lon > c.e + 0.01 || lat < c.s - 0.01 || lat > c.n + 0.01) outside++;
    if (!notWater(x, y)) far++;
  }
  assert.ok(taken > 0 && taken < 0.06 * water, `${taken} of ${water} water pixels taken back`);
  assert.equal(outside, 0, `${outside} pixels taken back outside the charts`);
  // The build takes back near the charts' land, which the fill draws a little
  // differently (another render of the same charts); nearly all of it is next
  // to the fill's own edge.
  assert.ok(far <= 0.02 * taken, `${far} of ${taken} pixels taken back far from the fill's edge`);
});

const overlapping = (a, b) => { const x = corners(a), y = corners(b); return x[0] < y[2] && y[0] < x[2] && x[1] < y[3] && y[1] < x[3]; };
const pairs = groups.flatMap(g => groups.filter(o => o.id !== g.id && overlapping(g, o)).map(o => [g, o]));

test('the groups whose fills overlap have their copies, which only leave out water', () => {
  assert.ok(pairs.length >= 2, 'Maryland and Virginia overlap');
  for (const [g, o] of pairs) {
    const plain = palettePixels(site(g.files.water_fill)), hd = palettePixels(hdUrl(site(g.files.water_fill)));
    for (const [from, opts] of [[plain, { x: o.id }], [hd, { hd: true, x: o.id }]]) {
      const f = fillUrl(site(g.files.water_fill), opts);
      assert.ok(fs.existsSync(f), `${path.basename(f)} is built (tools/depth/build-shore.py)`);
      const v = palettePixels(f);
      assert.equal(v.w, from.w); assert.equal(v.h, from.h); assert.deepEqual(v.plte.slice(0, 9), from.plte.slice(0, 9));
      let left = 0;
      for (let i = 0; i < v.px.length; i++) {
        if (v.px[i] === from.px[i]) continue;
        assert.ok(from.px[i] === 1 && v.px[i] === 0, `${path.basename(f)} pixel ${i}: only water is left out`);
        left++;
      }
      assert.ok(left > 1000, `${path.basename(f)}: ${left} water pixels left to ${o.id}`);
    }
  }
});

// Where both groups are taken back, each place's water is left out by at
// most one of them: read both pictures at the same places (every 0.002
// degrees over the two fills' overlap).
test('two groups taken back never both leave out the same water', () => {
  const reader = g => {
    const [w0, s0, e0, n0] = corners(g), hd = palettePixels(hdUrl(site(g.files.water_fill)));
    return { hd, at: (lon, lat) => Math.floor(((merc(n0) - merc(lat)) / (merc(n0) - merc(s0))) * hd.h) * hd.w + Math.floor(((lon - w0) / (e0 - w0)) * hd.w) };
  };
  for (const [g, o] of pairs) {
    if (g.id > o.id) continue;
    const A = reader(g), B = reader(o);
    const ax = palettePixels(fillUrl(site(g.files.water_fill), { hd: true, x: o.id })), bx = palettePixels(fillUrl(site(o.files.water_fill), { hd: true, x: g.id }));
    const [x0, y0, x1, y1] = corners(g), [p0, q0, p1, q1] = corners(o);
    let both = 0, leftA = 0, leftB = 0;
    for (let lon = Math.max(x0, p0) + 0.001; lon < Math.min(x1, p1); lon += 0.002) for (let lat = Math.max(y0, q0) + 0.001; lat < Math.min(y1, q1); lat += 0.002) {
      const i = A.at(lon, lat), j = B.at(lon, lat);
      const a = A.hd.px[i] === 1 && ax.px[i] === 0, b = B.hd.px[j] === 1 && bx.px[j] === 0;
      if (a) leftA++; if (b) leftB++; if (a && b) both++;
    }
    assert.ok(leftA > 100 && leftB > 100, `each leaves some water to the other (${g.id} ${leftA}, ${o.id} ${leftB})`);
    assert.equal(both, 0, `${both} places where ${g.id} and ${o.id} both leave the water out`);
  }
});

// ---------- on the map ----------
const ORDER = ['land', 'base-img', 'base-fill', 'base-fill-va', 'base-topo', 'deep4', 'deep5', 'contour', 'deep4-va', 'deep5-va', 'fc-gl', 'land4', 'land5'];
const FILLS = { '': 'https://x.io/map/water-fill.png', '-va': 'https://x.io/map/water-fill-va.png' };
const GID = { '': 'md', '-va': 'va' };
const name = u => u.split('/').pop();
async function started(flags, { base = 'sat', fail = [], charts = { '': true, '-va': true }, wait = 200 } = {}) {
  const m = fakeStyle(ORDER), q = fakeQuality(flags);
  for (const [suf, url] of Object.entries(FILLS)) { m.addSource(`waterfill${suf}`, { type: 'image', url, coordinates: [[0, 1], [1, 1], [1, 0], [0, 0]] }); for (const f of fail) m.getSource(`waterfill${suf}`).fail.add(`https://x.io/map/${f}`); }
  const ch = { ...charts };
  const groups = () => Object.keys(FILLS).map(suf => ({ id: GID[suf], suf, tiles: `https://x.io/map/bay${suf}.pmtiles`, charts: ch[suf] }));
  // Every picture asked for, in order, and each moment's pair of pictures drawn.
  const asked = [], seenPairs = [];
  for (const suf of Object.keys(FILLS)) {
    const src = m.getSource(`waterfill${suf}`), up = src.updateImage.bind(src);
    src.updateImage = o => { asked.push(`${GID[suf]} ${name(o.url)}`); return up(o); };
  }
  m.on('data', () => seenPairs.push(Object.keys(FILLS).map(suf => name(m.getSource(`waterfill${suf}`).image.url || FILLS[suf]))));
  const s = createShore({ getMap: () => m, quality: q, groups, reduced: () => true, wait, retryMs: 20 });
  s.applyBase(base); s.start(); m.fire('idle'); await tick();
  return { m, q, s, asked, seenPairs, ch };
}
const shown = async (m, sufs = Object.keys(FILLS)) => { for (const suf of sufs) m.loadedSources.add(`${SHORE_SOURCE}${suf}`); m.fire('idle'); await tick(150); };
// Both groups' copies left out the water both charts reach: a gap.
const gap = ([a, b]) => /-xva\.png$/.test(a) && !/-hd-xva/.test(a) && /-xmd\.png$/.test(b) || /-hd-xmd/.test(b) && /-xva\.png$/.test(a) && !/-hd-xva/.test(a);

test('Standard: no shore tiles, and the fill pictures stay as they are', async () => {
  const { m, s } = await started({});
  assert.ok(!m.ids().some(x => x.startsWith(SHORE_LAYER)));
  assert.deepEqual(s.state().fills, { '': 'water-fill.png', '-va': 'water-fill-va.png' });
});

test('High: each group\'s vector water goes over every fill and under all chart water, then the fills are taken back, each leaving the shared water to one', async () => {
  const { m, s, seenPairs } = await started({ shore: true });
  const ids = m.ids();
  for (const suf of Object.keys(FILLS)) {
    const id = `${SHORE_LAYER}${suf}`;
    assert.ok(ids.indexOf(id) > ids.indexOf('base-fill-va') && ids.indexOf(id) < ids.indexOf('deep4'), ids.join(' '));
    assert.equal(m.getSource(`${SHORE_SOURCE}${suf}`).url, `pmtiles://https://x.io/map/shore${suf}.pmtiles`);
    assert.deepEqual(m.getLayer(id).paint['fill-color'], SHORE_COLOR);
    assert.equal(m.getLayer(id)['source-layer'], 'water4');
    assert.equal(m.getLayer(id).layout.visibility, undefined, 'drawn on every background, so its tiles load');
  }
  // Not yet: the vector tiles are not in, so the full fills stay.
  assert.deepEqual(s.state().fills, { '': 'water-fill.png', '-va': 'water-fill-va.png' });
  await shown(m);
  assert.deepEqual(s.state().fills, { '': 'water-fill-hd-xva.png', '-va': 'water-fill-va-hd-xmd.png' });
  assert.deepEqual(s.state().groups, { '': 'shown', '-va': 'shown' });
  assert.ok(s.state().settled);
  for (const suf of Object.keys(FILLS)) assert.equal(m.getLayer(`${SHORE_LAYER}${suf}`).paint['fill-opacity'], 1);
  assert.ok(!seenPairs.some(gap), seenPairs.join(' | '));
});

test('a fill alone (its group\'s charts not on the map) leaves out the water of the group taken back, and gets no vector water', async () => {
  const { m, s } = await started({ shore: true }, { charts: { '': true, '-va': false } });
  assert.equal(m.getLayer(`${SHORE_LAYER}-va`), undefined);
  await shown(m, ['']);
  assert.deepEqual(s.state().fills, { '': 'water-fill-hd.png', '-va': 'water-fill-va-xmd.png' });
  assert.deepEqual(s.state().groups, { '': 'shown' });
});

test('only seen over the satellite: unseen on Dark and Map, its tiles still loading, and seen again on Satellite at once', async () => {
  const { m, s } = await started({ shore: true }); await shown(m);
  for (const [b, v] of [['chart', 0], ['topo', 0], ['sat', 1]]) {
    s.applyBase(b);
    assert.equal(m.getLayer(SHORE_LAYER).paint['fill-opacity'], v, b);
    assert.equal(m.getLayer(SHORE_LAYER).paint['fill-opacity-transition'].duration, 0);
    assert.equal(m.getLayer(SHORE_LAYER).layout.visibility, undefined);
  }
});

test('on Dark, the fill is taken back only once the vector tiles are in, so Satellite never opens on a gap', async () => {
  const { m, s } = await started({ shore: true }, { base: 'chart' });
  m.fire('idle'); await tick(150);
  assert.deepEqual(s.state().fills, { '': 'water-fill.png', '-va': 'water-fill-va.png' }, 'not before the tiles');
  await shown(m);
  assert.deepEqual(s.state().fills, { '': 'water-fill-hd-xva.png', '-va': 'water-fill-va-hd-xmd.png' });
  s.applyBase('sat'); assert.equal(m.getLayer(SHORE_LAYER).paint['fill-opacity'], 1);
});

test('stepping down: the full fills are back before the vector water goes', async () => {
  const { m, q, s, seenPairs } = await started({ shore: true }); await shown(m);
  q.set({});
  // While the full pictures load, the vector water stays.
  assert.ok(m.getLayer(SHORE_LAYER), 'vector water kept until the full fill is drawn');
  await tick(80);
  assert.equal(m.getLayer(SHORE_LAYER), undefined); assert.equal(m.getSource(SHORE_SOURCE), undefined);
  assert.deepEqual(s.state().fills, { '': 'water-fill.png', '-va': 'water-fill-va.png' });
  const order = m.log.filter(x => /waterfill|shorewater/.test(x));
  assert.deepEqual(order.filter(x => x.startsWith('-')), ['-layer shorewater', '-source shorewater', '-layer shorewater-va', '-source shorewater-va']);
  // Each full picture was drawn before any vector water went.
  const first = order.indexOf('-layer shorewater');
  for (const f of ['=image waterfill water-fill.png', '=image waterfill-va water-fill-va.png']) assert.ok(order.indexOf(f) >= 0 && order.indexOf(f) < first, order.join(' | '));
  assert.ok(!seenPairs.some(gap), seenPairs.join(' | '));
});

test('one group going back while the other stays: the other takes its shared water back first', async () => {
  const { m, s, asked, seenPairs } = await started({ shore: true }); await shown(m);
  asked.length = 0;
  m.fire('error', { sourceId: SHORE_SOURCE, tile: {}, error: new Error('network') });
  await tick(120);
  assert.deepEqual(asked, ['va water-fill-va-hd.png', 'md water-fill-xva.png'], 'Virginia keeps the shared water before Maryland leaves it');
  assert.deepEqual(s.state().fills, { '': 'water-fill-xva.png', '-va': 'water-fill-va-hd.png' });
  assert.equal(m.getLayer(SHORE_LAYER), undefined); assert.ok(m.getLayer(`${SHORE_LAYER}-va`));
  assert.ok(!seenPairs.some(gap), seenPairs.join(' | '));
});

test('if a taken-back fill cannot be loaded, the one drawn stays under the vector water, tried three times', async () => {
  const { m, s, asked } = await started({ shore: true }, { fail: ['water-fill-hd.png'], charts: { '': true, '-va': false } }); await shown(m, ['']); await tick(300);
  assert.equal(s.state().groups[''], 'shown-full');
  assert.equal(m.getSource('waterfill').image.url, undefined, 'the full picture is still the one drawn');
  assert.ok(m.getLayer(SHORE_LAYER));
  assert.equal(asked.filter(x => x === 'md water-fill-hd.png').length, 3);
  // The other fill may still leave Maryland's water to it: Maryland's full fill draws it.
  assert.deepEqual(s.state().fills, { '': 'water-fill.png', '-va': 'water-fill-va-xmd.png' });
});

test('going back: if the full fill cannot be loaded, the vector water stays, and goes once a later try loads it', async () => {
  const { m, q, s } = await started({ shore: true }, { charts: { '': true, '-va': false } }); await shown(m, ['']);
  const src = m.getSource('waterfill'); src.fail.add(FILLS['']);
  q.set({}); await tick(60);
  assert.ok(m.getLayer(SHORE_LAYER), 'kept: the taken-back fill is still the one drawn');
  assert.equal(name(src.image.url), 'water-fill-hd.png');
  src.fail.delete(FILLS['']); await tick(120);
  assert.equal(m.getLayer(SHORE_LAYER), undefined);
  assert.equal(name(src.image.url), 'water-fill.png');
  assert.deepEqual(s.state().fills, { '': 'water-fill.png', '-va': 'water-fill-va.png' });
});

test('a slow picture: until it answers, either may be drawn, so nothing that needs it is done', async () => {
  const { m, q, s } = await started({ shore: true }, { charts: { '': true, '-va': false }, wait: 30 });
  const src = m.getSource('waterfill'); src.ms = 120; // longer than the wait
  await shown(m, ['']); await tick(10);
  q.set({}); await tick(40);
  assert.ok(m.getLayer(SHORE_LAYER), 'vector water kept while the picture drawn is not known');
  await tick(400);
  assert.equal(m.getLayer(SHORE_LAYER), undefined);
  assert.deepEqual(s.state().fills, { '': 'water-fill.png', '-va': 'water-fill-va.png' });
});

test('another source\'s error changes nothing', async () => {
  const { m, s } = await started({ shore: true }); await shown(m);
  const before = JSON.stringify(s.state());
  m.fire('error', { sourceId: 'bay', error: new Error('x') }); m.fire('error', { sourceId: 'waterfill', error: new Error('x') }); m.fire('error', { error: new Error('x') });
  await tick(80);
  assert.equal(JSON.stringify(s.state()), before);
  assert.ok(m.getLayer(SHORE_LAYER) && m.getLayer(`${SHORE_LAYER}-va`));
});

test('a shore file that fails (MapLibre then calls it loaded): that group keeps its full fill and is not tried again', async () => {
  const { m, s } = await started({ shore: true });
  // Maryland's file fails before its tiles are in; Virginia's loads.
  m.fire('error', { sourceId: SHORE_SOURCE, error: new Error('404') });
  await shown(m);
  assert.deepEqual(s.state().fills, { '': 'water-fill-xva.png', '-va': 'water-fill-va-hd.png' });
  assert.equal(m.getLayer(SHORE_LAYER), undefined); assert.equal(m.getSource(SHORE_SOURCE), undefined);
  assert.deepEqual(s.state().failed, ['']);
  s.applyBase('sat'); m.fire('idle'); await tick(120);
  assert.equal(m.getLayer(SHORE_LAYER), undefined, 'not added again');
  // A tile failing later, once the fill is taken back: the full fills return first.
  m.fire('error', { sourceId: `${SHORE_SOURCE}-va`, tile: {}, error: new Error('network') });
  assert.ok(m.getLayer(`${SHORE_LAYER}-va`), 'vector water kept while the full fill loads');
  await tick(80);
  assert.equal(m.getLayer(`${SHORE_LAYER}-va`), undefined);
  assert.deepEqual(s.state().fills, { '': 'water-fill.png', '-va': 'water-fill-va.png' });
});

test('map.js lists every group with its fill on the map, with whether its charts are there', () => {
  const js = fs.readFileSync(new URL('../site/map/map.js', import.meta.url), 'utf8');
  assert.match(js, /const shoreGroups = \(\) => allGroups\(\)\.filter\(g => map\?\.getSource\(`waterfill\$\{SUF\(g\)\}`\)\)\.map\(g => \(\{\s*id: g\.id, suf: SUF\(g\), tiles: g\.files\.tiles \? .+? : null, charts: !!\(g\.files\.tiles && map\.getSource\(`bay\$\{SUF\(g\)\}`\)\) \}\)\)/);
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
