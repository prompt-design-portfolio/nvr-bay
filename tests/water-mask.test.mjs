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
