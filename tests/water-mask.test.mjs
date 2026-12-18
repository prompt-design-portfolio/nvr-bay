// The forecast colour is drawn on water only, using site/map/water.png. Its
// corners in fcgl.js must match the script that builds it, and the file must
// be the size that script makes.
import test from 'node:test'; import assert from 'node:assert/strict';
import fs from 'fs'; import path from 'path';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const num = (src, k) => Number(src.match(new RegExp(`${k}: (-?[\\d.]+)`))[1]);
test('the water mask and the forecast layer agree on where it lies', () => {
  const gl = fs.readFileSync(path.join(ROOT, 'site/map/water.js'), 'utf8').match(/export const WATER = \{[^}]*\}/)[0];
  const build = fs.readFileSync(path.join(ROOT, 'tools/build-water-mask.mjs'), 'utf8').match(/export const MASK = \{[^}]*\}/)[0];
  for (const k of ['lon0', 'lon1', 'lat0', 'lat1']) assert.equal(num(gl, k), num(build, k), k);
  const png = fs.readFileSync(path.join(ROOT, 'site/map/water.png'));
  assert.equal(png.readUInt32BE(16), num(build, 'w')); assert.equal(png.readUInt32BE(20), num(build, 'h'));
  assert.equal(png[24], 1, 'one bit per pixel'); assert.ok(png.length < 80 * 1024, 'small enough for a phone');
  // The navy fill: a two-bit palette picture (see-through, navy, land colour), small, with its corners.
  const fill = fs.readFileSync(path.join(ROOT, 'site/map/water-fill.png'));
  assert.equal(fill[24], 2); assert.equal(fill[25], 3, 'palette'); assert.ok(fill.length < 80 * 1024);
  const js = fs.readFileSync(path.join(ROOT, 'site/map/water.js'), 'utf8');
  const corners = JSON.parse(js.match(/coordinates: (\[\[.*\]\])/)[1]);
  assert.equal(corners.length, 4); assert.equal(corners[0][0], num(build, 'lon0')); assert.equal(corners[1][0], num(build, 'lon1'));
  assert.ok(corners[0][1] >= num(build, 'lat1') && corners[2][1] <= num(build, 'lat0'), 'covers the whole area the map can show');
});

// Virginia's water pictures (tools/build-water-mask.mjs --group va), built
// over the whole area the map can be moved over in Virginia, the Atlantic
// side included, so the satellite's gaps there are filled (17 Dec 2026). A
// copy is pinned in tests/fixtures/va-water/ (about 80 KB) and
// checked always; the preview's own are checked too where built: the size
// its group file gives, one bit a pixel, small, and the Bay only: water in
// the open Bay, none on the Atlantic side of the mouth line.
import zlib from 'zlib';
import { loadGroup, outPaths } from '../src/groups.mjs';
const va = (() => { const { group } = loadGroup(ROOT, 'va'); return { group, o: outPaths(ROOT, group) }; })();
const PINNED = path.join(ROOT, 'tests/fixtures/va-water');
const vaSets = [['the pinned copy', path.join(PINNED, path.basename(va.o.water)), path.join(PINNED, path.basename(va.o.water_fill))]];
if (fs.existsSync(va.o.water) && fs.existsSync(va.o.water_fill)) vaSets.push(['preview/', va.o.water, va.o.water_fill]);
for (const [what, waterFile, fillFile] of vaSets) test(`Virginia's water mask is the Bay only, and small (${what})`, () => {
  const M = va.group.map.water_mask, png = fs.readFileSync(waterFile);
  assert.equal(png.readUInt32BE(16), M.w); assert.equal(png.readUInt32BE(20), M.h);
  assert.equal(png[24], 1, 'one bit per pixel'); assert.ok(png.length < 80 * 1024, 'small enough for a phone');
  const fill = fs.readFileSync(fillFile);
  assert.equal(fill[24], 2); assert.equal(fill[25], 3, 'palette'); assert.ok(fill.length < 80 * 1024);
  // Read the mask's pixels (filter 0 on every row, as the build writes it).
  const idat = []; for (let at = 8; at < png.length;) { const len = png.readUInt32BE(at), type = png.toString('ascii', at + 4, at + 8); if (type === 'IDAT') idat.push(png.subarray(at + 8, at + 8 + len)); at += 12 + len; }
  const raw = zlib.inflateSync(Buffer.concat(idat)), rb = Math.ceil(M.w / 8);
  const at = (lon, lat) => { const x = Math.floor(((lon - M.lon0) / (M.lon1 - M.lon0)) * M.w), y = Math.floor(((M.lat1 - lat) / (M.lat1 - M.lat0)) * M.h); return (raw[y * (rb + 1) + 1 + (x >> 3)] >> (7 - (x & 7))) & 1; };
  assert.equal(at(-76.1, 37.4), 1, 'the open Bay off Cape Charles');
  assert.equal(at(-76.2, 37.0), 1, 'Thimble Shoal');
  assert.equal(at(-75.8, 36.95), 0, 'the Atlantic east of the mouth');
  assert.equal(at(-75.75, 37.3), 0, 'the Eastern Shore\'s Atlantic side');
  const js = fs.readFileSync(waterFile.replace(/\.png$/, '.js'), 'utf8');
  assert.match(js, new RegExp(`src: '${path.basename(va.o.water)}', lon0: ${M.lon0}, lon1: ${M.lon1}, lat0: ${M.lat0}, lat1: ${M.lat1}`));
  const corners = JSON.parse(js.match(/coordinates: (\[\[.*\]\])/)[1]);
  assert.ok(corners[0][1] >= M.lat1 && corners[2][1] <= M.lat0 && corners[0][0] <= M.lon0 && corners[1][0] >= M.lon1, 'covers the group\'s area');
  // The navy fill (two bits a pixel, in the map's projection) covers open
  // water on both sides of the mouth line, as Maryland's does: USGS has no
  // imagery over open water from zoom 9 in, and the Atlantic showed its
  // empty tiles as dark blocks without it (QA, 17 Dec 2026).
  const fidat = []; for (let at = 8; at < fill.length;) { const len = fill.readUInt32BE(at), type = fill.toString('ascii', at + 4, at + 8); if (type === 'IDAT') fidat.push(fill.subarray(at + 8, at + 8 + len)); at += 12 + len; }
  const fw = fill.readUInt32BE(16), fh = fill.readUInt32BE(20), frb = Math.ceil(fw / 4), fraw = zlib.inflateSync(Buffer.concat(fidat));
  const merc = lat => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
  const fillAt = (lon, lat) => { const x = Math.floor(((lon - corners[0][0]) / (corners[1][0] - corners[0][0])) * fw), y = Math.floor(((merc(corners[0][1]) - merc(lat)) / (merc(corners[0][1]) - merc(corners[2][1]))) * fh); return (fraw[y * (frb + 1) + 1 + (x >> 2)] >> (6 - 2 * (x & 3))) & 3; };
  assert.equal(fillAt(-75.6, 37.0), 1, 'navy on the Atlantic east of the mouth');
  assert.equal(fillAt(-75.3, 37.6), 1, 'navy on the Atlantic off the Eastern Shore');
  assert.equal(fillAt(-75.9, 37.6), 0, 'none on the Eastern Shore\'s land');
  // The bottom right the map can be moved to: the Atlantic off Virginia Beach and to the east.
  assert.equal(fillAt(-75.2, 36.0), 1, 'navy on the Atlantic south-east of the mouth');
  assert.equal(fillAt(-74.7, 36.6), 1, 'navy on the Atlantic at the map\'s east edge');
  // It reaches every edge the map can be moved to there (map.js groupLimits: half a degree west and north, a degree to the south, none east).
  const mb = va.group.map.max_bounds;
  assert.ok(corners[0][0] <= mb[0][0] - 0.5 && corners[1][0] >= mb[1][0] && corners[2][1] <= mb[0][1] - 1 && corners[0][1] >= mb[1][1] + 0.5, 'covers the whole area the map can show');
});

// Every place the map can be moved to on the Bay and ocean side lies under
// some group's water picture: where USGS has no satellite picture (open
// water from zoom 9 in), the picture's navy is all that covers the dark
// background. The box round all the groups (map.js MAX_BOUNDS, run here as
// written) once reached past Maryland's east edge north of Virginia's, and
// showed dark squares off Cape May (Corey, 18 Dec 2026).
test('the map can only be moved where a water picture lies under it', async () => {
  const { listGroups } = await import('../src/groups.mjs');
  const groups = listGroups(ROOT).filter(g => g.public !== false);
  const src = fs.readFileSync(path.join(ROOT, 'site/map/map.js'), 'utf8');
  const lim = src.match(/^const groupLimits = (g => .*);$/m)[1], line = src.match(/^const MAX_BOUNDS = (\(\) => \{.*\});$/m)[1];
  const mb = new Function('allGroups', `const groupLimits = ${lim}; return (${line})();`)(() => groups);
  const boxes = groups.map(g => {
    const js = fs.readFileSync(path.join(ROOT, 'site', g.files.water.replace(/\.png$/, '.js')), 'utf8');
    const c = JSON.parse(js.match(/coordinates: (\[\[.*\]\])/)[1]);
    return [Math.min(...c.map(p => p[0])), Math.min(...c.map(p => p[1])), Math.max(...c.map(p => p[0])), Math.max(...c.map(p => p[1]))];
  });
  const bare = [];
  // East of 76.5° W: the Bay, the Eastern Shore and the Atlantic (west of it is land, which the satellite picture covers).
  for (let lon = Math.max(mb[0][0], -76.5); lon <= mb[1][0] + 1e-9; lon += 0.05) for (let lat = mb[0][1]; lat <= mb[1][1] + 1e-9; lat += 0.05) {
    if (!boxes.some(b => lon >= b[0] - 1e-9 && lon <= b[2] + 1e-9 && lat >= b[1] - 1e-9 && lat <= b[3] + 1e-9)) bare.push([+lon.toFixed(2), +lat.toFixed(2)]);
  }
  assert.deepEqual(bare.slice(0, 5), [], `${bare.length} points the map can show with no water picture under them`);
  assert.ok(mb[1][0] <= -75.0 + 1e-9, 'no further east than Maryland\'s and Virginia\'s charts');
});
