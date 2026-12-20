// Depth-shaded water on the high tier (site/map/depth.js), from our tiles
// of NOAA's BlueTopo (tools/depth/build-depth.py, site/map/depth.pmtiles):
// the tiles cover every group's charts, every licence is one the build
// allows and every provider it must credit is on the About page, the colours
// are the charts' own blues, and the layer goes under the forecast colour
// and the land and over the chart's contour lines (kept in that order when
// another group's charts come later), only where the tier wants it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path';
import { createDepth, DEPTH_RAMP, DEPTH_ENCODING, DEPTH_LAYER, DEPTH_SOURCE } from '../site/map/depth.js';
import { fakeStyle, fakeQuality, tick } from './fake-style.mjs';
import { pmHeader } from './pm-header.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const site = p => path.join(ROOT, 'site', p);
const groups = fs.readdirSync(path.join(ROOT, 'config/groups')).filter(f => f.endsWith('.json')).map(f => JSON.parse(fs.readFileSync(path.join(ROOT, 'config/groups', f), 'utf8')));

test('the depth tiles cover every group\'s chart tiles, so the shading never stops in a straight line on charted water', () => {
  const d = pmHeader(site('map/depth.pmtiles'));
  assert.equal(d.tileType, 4, 'WebP'); assert.equal(d.minZoom, 5); assert.equal(d.maxZoom, 12);
  for (const g of groups) {
    if (!g.files?.tiles || !fs.existsSync(site(g.files.tiles))) continue;
    const c = pmHeader(site(g.files.tiles));
    assert.ok(d.w <= c.w + 1e-6 && d.s <= c.s + 1e-6 && d.e >= c.e - 1e-6 && d.n >= c.n - 1e-6, `${g.id}: charts ${JSON.stringify(c)} outside depth ${JSON.stringify(d)}`);
  }
  // Small enough to host with the site (owners' brief: keep the added size small).
  assert.ok(fs.statSync(site('map/depth.pmtiles')).size < 13e6);
});

test('sources.json: only licences the build allows, and the About page credits BlueTopo and every provider under CC BY', () => {
  const rec = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/depth/sources.json'), 'utf8'));
  const share = rec.licences.reduce((s, l) => s + l.share_of_cells, 0);
  assert.ok(Math.abs(share - 1) < 1e-4, 'the shares add up');
  const about = fs.readFileSync(site('map/about.html'), 'utf8').replace(/&amp;/g, '&');
  assert.match(about, /BlueTopo/); assert.match(about, /NOAA Office of Coast Survey/); assert.match(about, /not for navigation/i);
  for (const l of rec.licences) {
    if (l.licence === 'cc0-1.0') continue;
    if (l.licence === 'none given') { for (const p of l.providers) assert.match(p.provider, /NOAA\/NOS\/OCS|Office of Coast Survey/, 'a survey with no licence named must be Coast Survey\'s own'); continue; }
    assert.equal(l.licence, 'cc-by-4.0', `licence ${l.licence} is not one the build allows`);
    assert.match(about, /creativecommons\.org\/licenses\/by\/4\.0/);
    for (const p of l.providers) assert.ok(about.includes(p.provider), `About page does not credit ${p.provider}`);
  }
});

// The ramp as the map interpolates it, per channel (0-255).
const hex = c => { const m = c.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i); return m ? [1, 2, 3].map(i => parseInt(m[i], 16)) : c.match(/[\d.]+/g).slice(0, 3).map(Number); };
const stops = []; for (let i = 0; i < DEPTH_RAMP.length; i += 2) stops.push([DEPTH_RAMP[i], hex(DEPTH_RAMP[i + 1])]);
const colour = d => { for (let i = 1; i < stops.length; i++) if (d <= stops[i][0]) { const [a, ca] = stops[i - 1], [b, cb] = stops[i], t = (d - a) / (b - a); return ca.map((v, k) => v + (cb[k] - v) * t); } return stops[stops.length - 1][1]; };

test('the depth colours are the charts\' own blues, never near the heat\'s gold', () => {
  const map = fs.readFileSync(site('map/map.js'), 'utf8');
  assert.match(map, /'#1f4a6e', 1\.8, '#173a59', 5, '#0e2740'/, 'map.js chart blues');
  assert.equal(DEPTH_RAMP[3], '#1f4a6e', 'the shallowest depth is the chart\'s shallow blue, so the edge meets the chart water unseen');
  assert.match(DEPTH_RAMP[1], /rgba\(\s*31,\s*74,\s*110,\s*0\s*\)/, 'no depth is see-through, in the same blue (no dark fringe)');
  // A gap beside deep water is stored as 63.75 (tools/depth/build-depth.py):
  // see-through in the deepest navy, after the deepest colour held to 60 m,
  // so the blend into a gap never passes through the shallow blues.
  assert.deepEqual(DEPTH_RAMP.slice(-6), [28, '#08192c', 60, '#08192c', 63.75, 'rgba(8,25,44,0)']);
  for (let d = 7; d <= 63.75; d += 0.25) { const c = colour(d); assert.ok(c[2] <= hex('#0e2740')[2] + 0.5, `${d} m is no lighter than the 7 m blue`); }
  const py = fs.readFileSync(path.join(ROOT, 'tools/depth/build-depth.py'), 'utf8');
  assert.match(py, /^MAX_R = 240 /m); assert.match(py, /^DEEP_EDGE = 7\.0 /m);
  assert.match(py, /deep = ~have & \(n > 0\) & \(s >= DEEP_EDGE \* n\)\n    r\[deep\] = 255/);
  for (const [, c] of stops) { const [r, g, b] = c; assert.ok(b > g && g > r, `${c} is blue`); }
});

test('the tiles\' rounding (0.5 m past 7 m, 1 m past 14 m) never changes a colour by a whole level', () => {
  for (let d = 7; d < 60; d += 0.05) {
    const half = d > 14 ? 0.5 : 0.25; // the most the rounding moves a depth
    const a = colour(d), b = colour(d + half);
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(a[k] - b[k]) < 1, `at ${d.toFixed(2)} m channel ${k} moves ${Math.abs(a[k] - b[k]).toFixed(2)}`);
  }
  // And the build rounds where this test says it does.
  const py = fs.readFileSync(path.join(ROOT, 'tools/depth/build-depth.py'), 'utf8');
  assert.match(py, /np\.where\(d > 14, np\.rint\(d\), np\.where\(d > 7, np\.rint\(d \* 2\) \/ 2, d\)\)/);
  assert.deepEqual({ ...DEPTH_ENCODING }, { encoding: 'custom', redFactor: 0.25, greenFactor: 64, blueFactor: 16384, baseShift: 0 });
});

// ---------- the layer on the map ----------
const ORDER = ['land', 'base-img', 'base-fill', 'deep4', 'deep5', 'contour', 'fc-gl', 'land4', 'land5', 'shore5', 'spot'];
async function started(flags, order = ORDER) {
  const m = fakeStyle(order), q = fakeQuality(flags);
  const d = createDepth({ getMap: () => m, quality: q, url: 'pmtiles://x/depth.pmtiles', reduced: () => true });
  d.applyBase('sat'); d.start(); m.fire('idle'); await tick();
  return { m, q, d };
}

test('Standard: no depth source or layer is ever added', async () => {
  const { m, d } = await started({});
  assert.equal(m.getSource(DEPTH_SOURCE), undefined); assert.equal(m.getLayer(DEPTH_LAYER), undefined);
  assert.equal(d.state().state, 'off');
});

test('High: the depth goes over the chart water, under its contour lines and the forecast colour, which getStyle() does not list', async () => {
  const { m, d } = await started({ depth: true });
  const ids = m.ids();
  assert.deepEqual(ids.slice(ids.indexOf('deep5'), ids.indexOf('fc-gl') + 1), ['deep5', DEPTH_LAYER, 'contour', 'fc-gl'], ids.join(' '));
  assert.equal(m.getLayer(DEPTH_LAYER).paint['color-relief-opacity'], 0, 'added unseen');
  m.loadedSources.add(DEPTH_SOURCE); m.fire('idle'); await tick(80);
  assert.equal(m.getLayer(DEPTH_LAYER).paint['color-relief-opacity'], 1);
  assert.equal(d.state().state, 'shown');
  const src = m.getSource(DEPTH_SOURCE);
  assert.equal(src.type, 'raster-dem'); assert.equal(src.encoding, 'custom'); assert.match(src.attribution, /BlueTopo/);
});

test('High with no forecast colour yet: under the contour lines and the first land', async () => {
  const { m } = await started({ depth: true }, ORDER.filter(x => x !== 'fc-gl'));
  const ids = m.ids(); assert.deepEqual(ids.slice(ids.indexOf(DEPTH_LAYER), ids.indexOf('land4') + 1), [DEPTH_LAYER, 'contour', 'land4']);
});

test('another group\'s charts coming later: the depth moves over its water, and every contour line over the depth', async () => {
  const { m } = await started({ depth: true });
  // As map.js addGroupMap does: the new group's water just after the others'.
  for (const id of ['deep4-va', 'deep5-va', 'contour-va']) m.addLayer({ id }, 'fc-gl');
  m.fire('styledata');
  const ids = m.ids();
  assert.deepEqual(ids.slice(ids.indexOf('deep4'), ids.indexOf('fc-gl') + 1), ['deep4', 'deep5', 'deep4-va', 'deep5-va', DEPTH_LAYER, 'contour', 'contour-va', 'fc-gl'], ids.join(' '));
  // Settled: another style change moves nothing.
  const moves = m.log.filter(x => x.startsWith('~')).length; m.fire('styledata');
  assert.equal(m.log.filter(x => x.startsWith('~')).length, moves);
});

test('Standard: a style change moves no layer', async () => {
  const { m } = await started({});
  m.fire('styledata'); assert.ok(!m.log.some(x => x.startsWith('~')));
});

test('stepping down takes the depth away; the Map background hides it', async () => {
  const { m, q, d } = await started({ depth: true });
  m.loadedSources.add(DEPTH_SOURCE); m.fire('idle'); await tick(80);
  d.applyBase('topo'); assert.equal(m.getLayer(DEPTH_LAYER).layout.visibility, 'none');
  d.applyBase('chart'); assert.equal(m.getLayer(DEPTH_LAYER).layout.visibility, 'visible');
  q.set({}); await tick(80);
  assert.equal(m.getLayer(DEPTH_LAYER), undefined); assert.equal(m.getSource(DEPTH_SOURCE), undefined);
  assert.equal(d.state().state, 'off');
});

test('a depth file that fails: the depth is taken away and not tried again; one tile failing leaves it', async () => {
  const { m, q, d } = await started({ depth: true });
  m.fire('error', { sourceId: DEPTH_SOURCE, tile: {}, error: new Error('network') });
  assert.ok(m.getLayer(DEPTH_LAYER), 'one tile: the chart water shows in that square, the depth stays');
  m.fire('error', { sourceId: DEPTH_SOURCE, error: new Error('404') });
  assert.equal(m.getLayer(DEPTH_LAYER), undefined); assert.equal(m.getSource(DEPTH_SOURCE), undefined);
  assert.equal(d.state().state, 'failed');
  m.loadedSources.add(DEPTH_SOURCE); m.fire('idle'); await tick(80);
  q.set({}); q.set({ depth: true }); await tick(80);
  assert.equal(m.getLayer(DEPTH_LAYER), undefined); assert.equal(d.state().state, 'failed');
});
