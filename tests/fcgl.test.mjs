// The forecast layer's arithmetic that needs no browser (site/map/fcgl.js and
// site/map/fctrails.js, Stage 4): the High streaks' quick blend gives the
// same numbers as the Standard one, the High particle count, the wave
// arrows' brightness on High, and when the layer counts as too slow on
// each tier. The drawing itself is checked in a real browser by
// tests/streaks.browser.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { blend, slowWindow, HIGH_LINE, ASK_MS, ASK_HIGH, askMs, pinnedSlow } from '../site/map/fcgl.js';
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

test('too slow: as before Stage 4 on Standard (under 20 a second), and a median over 43 ms when drawn the High way', () => {
  const win = (pairs) => pairs.flatMap(([ms, n]) => Array(n).fill(ms));
  const all = (x, n = 90) => Array(n).fill(x);
  assert.equal(HIGH_LINE, 43);
  for (const costly of [null, all(false), win([[true, 45], [false, 45]])]) {
    // Standard: the average, over 50 ms, as before.
    assert.equal(slowWindow(all(50), costly).slow, false, 'a steady 20 a second holds');
    assert.equal(slowWindow(all(50.5), costly).slow, true, 'under 20 a second is slow');
    assert.equal(slowWindow(win([[33.3, 40], [50, 50]]), costly).slow, false, 'between 20 and 30 a second holds on Standard');
    assert.equal(slowWindow(all(44.4), costly).high, false);
    assert.equal(slowWindow(all(44.4), costly).slow, false);
  }
  const hi = all(true);
  assert.equal(slowWindow(all(36), hi).high, true);
  // High: a median over 43 ms.
  assert.equal(slowWindow(all(33.3), hi).slow, false, 'a steady 30 a second holds');
  assert.equal(slowWindow(all(42.9), hi).slow, false);
  assert.equal(slowWindow(all(43.1), hi).slow, true);
  assert.equal(slowWindow(win([[33.3, 50], [50, 40]]), hi).slow, false, 'mostly 30 a second holds');
  assert.equal(slowWindow(win([[33.3, 40], [50, 50]]), hi).slow, true, 'mostly 20 a second is slow on High');
  // And still under 20 a second on average, even with a fast median.
  assert.equal(slowWindow(win([[16.7, 60], [120, 30]]), hi).slow, true);
  // Drawn mostly the High way: more than half of the frames.
  assert.equal(slowWindow(all(45), win([[true, 46], [false, 44]])).slow, true);
  assert.equal(slowWindow(all(45), win([[true, 45], [false, 45]])).slow, false);
  assert.ok(Math.abs(slowWindow(win([[20, 45], [60, 45]]), hi).avg - 40) < 1e-9);
});

test('too slow on High: no healthy screen from 48 to 240 Hz is over the line, and one refresh late at 90 Hz and below is, but at about 70 Hz', () => {
  const all = (x, n = 90) => Array(n).fill(x), hi = all(true);
  // The layer asks for a frame on the first refresh at least `ask` after the
  // last (fcgl.js loop()): n refreshes, or with the clock's jitter, where
  // the ask falls within 0.02 of a refresh, one more.
  const healthy = (hz, ask) => { const T = 1000 / hz, r = ask / T, n = Math.ceil(r - 1e-9); return [n * T, Math.abs(r - Math.round(r)) < 0.02 ? Math.max(n, Math.round(r) + 1) * T : n * T]; };
  let worst = 0, at = 0, std = 0;
  for (let c = 4800; c <= 24000; c++) {
    const hz = c / 100, T = 1000 / hz;
    for (const ms of healthy(hz, askMs(true))) {
      if (ms > worst) { worst = ms; at = hz; }
      assert.equal(slowWindow(all(ms), hi).slow, false, `${hz} Hz: a steady ${ms.toFixed(2)} ms holds`);
      // Half the frames drawn while the map moves (one refresh each).
      assert.equal(slowWindow([...all(ms, 46), ...all(T, 44)], hi).slow, false, `${hz} Hz, a pan after a still spell`);
    }
    // At Standard's 30 ms some screens (66 to 70 Hz) would be over the line.
    std = Math.max(std, ...healthy(hz, askMs(false)));
  }
  assert.ok(worst < HIGH_LINE - 0.5, `the slowest healthy frame on High, ${worst.toFixed(2)} ms at ${at.toFixed(2)} Hz`);
  assert.ok(std > HIGH_LINE, 'why High asks at 28 ms');
  assert.equal(askMs(true), ASK_HIGH); assert.equal(askMs(false), ASK_MS);
  // And the layer's loop asks by it (loop() runs only in a browser).
  assert.match(readFileSync(new URL('../site/map/fcgl.js', import.meta.url), 'utf8'), /t - lastAsk < askMs\(fx\('streaks'\) \|\| fx\('wash'\)\)/);
  assert.equal(slowWindow(all(16.67), hi).slow, false, 'the map moving');
  // One refresh late: caught at 90 Hz and below (60 Hz, 50 ms; 90 Hz, 44.4 ms),
  // but from 69.8 to 71.4 Hz (42 to 43 ms).
  for (const hz of [50, 60, 69.7, 71.5, 72, 75, 90]) { const [ms] = healthy(hz, askMs(true)); assert.equal(slowWindow(all(ms + 1000 / hz), hi).slow, true, `${hz} Hz, one refresh late`); }
  for (const hz of [69.8, 70, 71.4]) { const [ms] = healthy(hz, askMs(true)); assert.equal(slowWindow(all(ms + 1000 / hz), hi).slow, false, `${hz} Hz, one refresh late`); }
  // From 100 Hz up, not: only two refreshes late (or the old rule) is.
  for (const hz of [100, 120, 144]) { const [ms] = healthy(hz, askMs(true)); assert.equal(slowWindow(all(ms + 1000 / hz), hi).slow, false, `${hz} Hz, one refresh late`); }
  assert.equal(slowWindow(all(6000 / 120), hi).slow, true, '120 Hz, two refreshes late');
});

test('a page fixed on High that gave up the High streaks: the old ladder, from the spells that were also under 20 a second', () => {
  // Today's rule counts a spell under 20 frames a second: fewer streaks
  // after one, still arrows after two.
  assert.equal(pinnedSlow(false, false), 0, 'neither: the Standard streaks, in full');
  assert.equal(pinnedSlow(true, false), 1, 'the first: fewer of them');
  assert.equal(pinnedSlow(false, true), 1, 'the second: fewer of them');
  assert.equal(pinnedSlow(true, true), 2, 'both: still arrows at once');
});
