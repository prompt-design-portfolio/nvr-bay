// The forecast layer's arithmetic that needs no browser (site/map/fcgl.js and
// site/map/fctrails.js, Stage 4): the High streaks' quick blend gives the
// same numbers as the Standard one, the High particle count, the wave
// arrows' brightness on High, and when the layer counts as too slow on
// each tier. The drawing itself is checked in a real browser by
// tests/streaks.browser.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { blend, slowWindow, refreshFrom } from '../site/map/fcgl.js';
import { MOVING } from '../site/map/quality.js';
import { blendInto, hiCount, pulse, overAlpha, TRAILS } from '../site/map/fctrails.js';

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

test('High wave arrows: as bright on average as Standard\'s, as bright at the peak, and dark when they jump back', () => {
  const n = 100000; let sum = 0, top = 0, std = 0;
  for (let i = 0; i < n; i++) { const ph = (i + 0.5) / n, a = pulse(ph); sum += a; top = Math.max(top, a); std += 0.3 + 0.65 * Math.sin(Math.PI * ph) ** 2; }
  assert.ok(Math.abs(sum / n - std / n) < 0.001, `average ${(sum / n).toFixed(4)} against Standard's ${(std / n).toFixed(4)}`);
  assert.ok(Math.abs(top - 0.95) < 1e-6, 'the same peak');
  assert.equal(pulse(0), 0); assert.ok(pulse(0.9999) < 0.01 && pulse(0.0001) < 0.01, 'dark at the jump');
});

test('arrows drawn over one another during a fade keep their brightness where they are the same', () => {
  // Coverage after drawing sets one over another (premultiplied, "over").
  const cover = list => 1 - list.reduce((p, x) => p * (1 - x), 1);
  for (const a of [0.9, 0.5, 0.3]) {
    for (const w of [0, 0.1, 0.5, 0.9, 1]) {
      const two = [overAlpha(a, 1 - w, 0), overAlpha(a, w, 1 - w)];
      assert.ok(Math.abs(cover(two) - a) < 1e-9, `two sets at ${w}: ${cover(two)} against ${a}`);
      const four = [[0.3, 0], [0.2, 0.3], [0.4, 0.5], [0.1, 0.9]].map(([ww, before]) => overAlpha(a, ww, before));
      assert.ok(Math.abs(cover(four) - a) < 1e-9, 'four sets');
    }
    // An arrow in one set only fades with that set's weight.
    assert.ok(Math.abs(overAlpha(a, 0.25, 0) - a * 0.25) < 1e-12);
  }
});

test('too slow: as before Stage 4 on Standard (under 20 a second), and the page\'s own line when drawn the High way', () => {
  const win = (pairs) => pairs.flatMap(([ms, n]) => Array(n).fill(ms));
  const all = (x, n = 90) => Array(n).fill(x);
  assert.equal(MOVING.med, 35);
  for (const costly of [null, all(false), win([[true, 45], [false, 45]])]) {
    // Standard: the average, over 50 ms, as before.
    assert.equal(slowWindow(all(50), costly).slow, false, 'a steady 20 a second holds');
    assert.equal(slowWindow(all(50.5), costly).slow, true, 'under 20 a second is slow');
    assert.equal(slowWindow(win([[33.3, 40], [50, 50]]), costly).slow, false, 'between 20 and 30 a second holds on Standard');
    assert.equal(slowWindow(all(36), costly).high, false);
  }
  const hi = all(true);
  assert.equal(slowWindow(all(36), hi).high, true);
  // High: a median over 35 ms.
  assert.equal(slowWindow(all(33.3), hi).slow, false, 'a steady 30 a second holds');
  assert.equal(slowWindow(all(36), hi).slow, true, 'a steady 28 a second is slow');
  assert.equal(slowWindow(win([[33.3, 50], [50, 40]]), hi).slow, false, 'mostly 30 a second holds');
  assert.equal(slowWindow(win([[33.3, 40], [50, 50]]), hi).slow, true, 'mostly 20 a second is slow on High');
  // And still under 20 a second on average, even with a fast median.
  assert.equal(slowWindow(win([[16.7, 60], [120, 30]]), hi).slow, true);
  // Drawn mostly the High way: more than half of the frames.
  assert.equal(slowWindow(all(40), win([[true, 46], [false, 44]])).slow, true);
  assert.equal(slowWindow(all(40), win([[true, 45], [false, 45]])).slow, false);
  assert.ok(Math.abs(slowWindow(win([[20, 45], [60, 45]]), hi).avg - 40) < 1e-9);
});

test('too slow on High: judged against the frames the layer asks for on this screen, so no fast screen is called slow', () => {
  const all = (x, n = 90) => Array(n).fill(x), hi = all(true);
  // The layer asks for a frame on the first refresh at least 30 ms after the
  // last (fcgl.js loop()), so a healthy frame lasts a whole number of refreshes.
  for (const hz of [48, 50, 60, 72, 75, 85, 90, 100, 120, 144, 165, 240]) {
    const tick = 1000 / hz, n = Math.ceil(30 / tick - 1e-9), healthy = n * tick;
    assert.equal(slowWindow(all(healthy), hi, tick).slow, false, `${hz} Hz: a steady ${healthy.toFixed(1)} ms holds`);
    // At 100 Hz the clock's jitter can make it one refresh more.
    if (hz === 100) assert.equal(slowWindow(all(healthy + tick), hi, tick).slow, false, '100 Hz: 40 ms holds');
    // One refresh later than asked, where that is over the page's line (35 ms), is slow.
    const late = (n + (hz === 100 ? 2 : 1)) * tick;
    if (late > 35) assert.equal(slowWindow(all(late), hi, tick).slow, true, `${hz} Hz: a steady ${late.toFixed(1)} ms is slow`);
    // Standard: as before, only the average over 50 ms.
    assert.equal(slowWindow(all(healthy), null, tick).slow, false);
  }
  // Never below the page's own line.
  assert.equal(slowWindow(all(34.9), hi, 1000 / 165).slow, false);
  assert.equal(slowWindow(all(35.1), hi, 1000 / 165).slow, true);
  assert.equal(slowWindow(all(40), hi, 1000 / 75).line, 42);
  // Frames the map drew of its own accord (it moves, so it draws on every
  // refresh) are judged by the page's line, 35 ms, whatever the screen.
  const still = all(true), moving = all(false);
  assert.equal(slowWindow(all(40), hi, 1000 / 75, still).slow, false, '75 Hz, asked frames of 40 ms hold');
  assert.equal(slowWindow(all(40), hi, 1000 / 75, moving).slow, true, '75 Hz, 40 ms frames while the map moves are slow');
  assert.equal(slowWindow(all(40), hi, 1000 / 75, moving).line, 35);
  assert.equal(slowWindow(all(34), hi, 1000 / 75, moving).slow, false);
  // Mostly: more than half of the frames.
  assert.equal(slowWindow(all(40), hi, 1000 / 75, [...all(true, 46), ...all(false, 44)]).line, 42);
  assert.equal(slowWindow(all(40), hi, 1000 / 75, [...all(true, 45), ...all(false, 45)]).line, 35);
  // Standard: as before, whatever the frames.
  assert.equal(slowWindow(all(45), null, 1000 / 75, moving).slow, false);
});

test('the screen\'s refresh time, from the layer loop\'s refreshes while the map is still', () => {
  const all = (x, n) => Array(n).fill(x);
  assert.equal(refreshFrom([]), 1000 / 60, '60 Hz until 8 are known');
  assert.equal(refreshFrom(all(13.3, 7)), 1000 / 60);
  assert.ok(Math.abs(refreshFrom(all(1000 / 75, 30)) - 1000 / 75) < 1e-9, '75 Hz');
  assert.ok(Math.abs(refreshFrom([...all(1000 / 120, 30), ...all(1000 / 60, 30)]) - 1000 / 120) < 1e-9, '120 Hz with some slower refreshes');
  // A slow phone: each frame the layer asks for costs 2 refreshes or more,
  // but the refresh that asks is light, so half the times are one refresh.
  const slowPhone = []; for (let i = 0; i < 30; i++) slowPhone.push(1000 / 60, 50);
  assert.ok(Math.abs(refreshFrom(slowPhone) - 1000 / 60) < 1e-9, 'a slow phone at 60 Hz');
  // Kept between 4 and 21 ms.
  assert.equal(refreshFrom(all(41.7, 30)), 1000 / 48);
  assert.equal(refreshFrom(all(2, 30)), 4);
});
