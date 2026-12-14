// The forecast colour is drawn on water only, using site/map/water.png. Its
// corners in fcgl.js must match the script that builds it, and the file must
// be the size that script makes.
import test from 'node:test'; import assert from 'node:assert/strict';
import fs from 'fs'; import path from 'path';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const num = (src, k) => Number(src.match(new RegExp(`${k}: (-?[\\d.]+)`))[1]);
test('the water mask and the forecast layer agree on where it lies', () => {
  const gl = fs.readFileSync(path.join(ROOT, 'site/map/fcgl.js'), 'utf8').match(/export const WATER = \{[^}]*\}/)[0];
  const build = fs.readFileSync(path.join(ROOT, 'tools/build-water-mask.mjs'), 'utf8').match(/export const MASK = \{[^}]*\}/)[0];
  for (const k of ['lon0', 'lon1', 'lat0', 'lat1']) assert.equal(num(gl, k), num(build, k), k);
  const png = fs.readFileSync(path.join(ROOT, 'site/map/water.png'));
  assert.equal(png.readUInt32BE(16), num(build, 'w')); assert.equal(png.readUInt32BE(20), num(build, 'h'));
  assert.equal(png[24], 1, 'one bit per pixel'); assert.ok(png.length < 80 * 1024, 'small enough for a phone');
});
