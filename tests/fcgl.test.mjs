// The forecast layer's arithmetic that needs no browser (site/map/fcgl.js and
// site/map/fctrails.js, Stage 4): the High streaks' quick blend gives the
// same numbers as the Standard one, and the High particle count. The
// drawing itself is checked in a real browser by tests/streaks.browser.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { blend } from '../site/map/fcgl.js';
import { blendInto, hiCount, TRAILS } from '../site/map/fctrails.js';

// A small random generator with a seed, so a failure can be repeated.
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// A vector field like forecast.js vectors(): Float32 east, north and
// strength, NaN where there is no value (here land, and a few holes).
function field(r, w, h, holes) {
  const n = w * h, u = new Float32Array(n), v = new Float32Array(n), m = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (r() < holes) { u[i] = v[i] = m[i] = NaN; continue; }
    const s = r() * 30, t = r() * Math.PI * 2;
    u[i] = s * Math.sin(t); v[i] = s * Math.cos(t); m[i] = s;
  }
  return { u, v, m, w, h, lon0: -77.3, lat1: 39.7, d: 0.03 };
}

test('the High streaks\' quick blend gives exactly what blend() gives, value for value', () => {
  const r = rng(20261220), out = [0, 0, 0];
  let compared = 0, nulls = 0;
  for (const [w, h, holes] of [[59, 61, 0.25], [88, 91, 0.4], [7, 5, 0.6], [2, 2, 0], [1, 1, 0.5]]) {
    const vec = field(r, w, h, holes);
    for (let k = 0; k < 40000; k++) {
      // Points over the grid and a little beyond it on every side, some on exact grid lines.
      let lon = vec.lon0 + (r() * (w + 2) - 1.5) * vec.d, lat = vec.lat1 - (r() * (h + 2) - 1.5) * vec.d;
      if (k % 7 === 0) lon = vec.lon0 + Math.round((lon - vec.lon0) / vec.d * 2) / 2 * vec.d;
      if (k % 11 === 0) lat = vec.lat1 - Math.round((vec.lat1 - lat) / vec.d * 2) / 2 * vec.d;
      const a = blend(vec, lon, lat), got = blendInto(vec, lon, lat, out);
      if (a === null) { assert.equal(got, false, `null at ${lon}, ${lat}`); nulls++; continue; }
      assert.equal(got, true, `a value at ${lon}, ${lat}`);
      assert.ok(Object.is(out[0], a[0]) && Object.is(out[1], a[1]) && Object.is(out[2], a[2]), `the same numbers at ${lon}, ${lat}: ${out} against ${a}`);
      compared++;
    }
  }
  assert.ok(compared > 50000 && nulls > 10000, `both kinds of answer were tried (${compared} values, ${nulls} nulls)`);
});

test('High draws about five times the Standard streaks, within its bounds, and half after a slow strike', () => {
  const std = (W, H) => Math.max(90, Math.min(420, Math.round(W * H / 1500)));   // fcgl.js streaks()
  for (const [W, H] of [[390, 844], [390, 600], [430, 932], [360, 740]]) {
    const hi = hiCount(W, H), ratio = hi / std(W, H);
    assert.ok(ratio > 4.8 && ratio < 5.2, `${W} x ${H}: ${hi} against ${std(W, H)}`);
    assert.equal(hiCount(W, H, true), Math.round(hi / 2));
  }
  assert.equal(hiCount(100, 100), TRAILS.min);
  assert.equal(hiCount(2560, 1440), TRAILS.max);
  assert.ok(TRAILS.showMs >= 1800 && TRAILS.showMs <= 2000 && TRAILS.showMs <= (TRAILS.ring - 2) * TRAILS.pushMs, 'a trail of about 1.9 s, which the ring always holds');
});
