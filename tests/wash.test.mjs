// The forecast colour wash on the High tier (site/map/fcgl.js, switch
// 'wash'): the sums its shader does, run on the processor. Between the
// forecast's squares the value follows a monotone cubic that never leaves
// the values of the four squares around it, keeps each square's own value
// at its centre, draws a straight ramp straight, and shows colour exactly
// where the Standard way does. The hour to hour blend: no jump when a new
// hour comes mid-blend, and no hour left on screen longer than the blend;
// and the hours the High streaks and arrows follow, taken from it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mono, washAt, ease, fadeShares, washCompose, washBlend, marksFrom, joinParts } from '../site/map/fcgl.js';

// A small repeatable random source, so a failure can be run again.
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const lerp = (p, q, t) => p + (q - p) * t;

// A field like the forecast's: plateaus in steps (the nearest-square
// resampling), some smooth parts, and gaps with no value.
function field(r, w, h, { gaps = 0.2, steps = true, frac = false } = {}) {
  const v = new Float32Array(w * h), a = new Float32Array(w * h);
  const fx = r() * 0.5, fy = r() * 0.5, ph = r() * 6;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const k = j * w + i;
    let x = 0.5 + 0.4 * Math.sin(i * fx + ph) * Math.cos(j * fy) + (r() - 0.5) * 0.3;
    if (steps) x = Math.round(x * 12) / 12;
    v[k] = Math.max(0, Math.min(1, x));
    a[k] = r() < gaps ? 0 : frac ? (r() < 0.5 ? 1 : r()) : 1;
    if (!a[k]) v[k] = 0;
  }
  return { w, h, v, a };
}
// The Standard way at a point: the share with a value and the value, both
// blended between the four squares (the GPU's own blending, done here).
function standard(f, x, y) {
  const c = (i, j) => Math.max(0, Math.min(f.h - 1, j)) * f.w + Math.max(0, Math.min(f.w - 1, i));
  const i0 = Math.floor(x), j0 = Math.floor(y), tx = x - i0, ty = y - j0;
  const k = [c(i0, j0), c(i0 + 1, j0), c(i0, j0 + 1), c(i0 + 1, j0 + 1)];
  const w = lerp(lerp(f.a[k[0]], f.a[k[1]], tx), lerp(f.a[k[2]], f.a[k[3]], tx), ty);
  return { w, k };
}

test('a monotone cubic never leaves the two squares it runs between', () => {
  const r = rng(1);
  for (let n = 0; n < 200000; n++) {
    const a = r(), b = r(), c = r(), d = r(), t = r(), v = mono(a, b, c, d, t);
    assert.ok(v >= Math.min(b, c) - 1e-12 && v <= Math.max(b, c) + 1e-12, `mono(${a}, ${b}, ${c}, ${d}, ${t}) = ${v}`);
  }
  // A step (the forecast's plateaus): a smooth S, flat at both squares.
  assert.equal(mono(0, 0, 1, 1, 0.5), 0.5);
  assert.equal(mono(0, 0, 0, 1, 0.7), 0, 'flat before a step: no dip');
  assert.equal(mono(0, 1, 1, 1, 0.3), 1, 'flat after a step: no bump');
});

test('the High wash never goes outside the values of the four squares around it, gaps or not', () => {
  const r = rng(2);
  let points = 0, edges = 0;
  for (let n = 0; n < 300; n++) {
    const f = field(r, 6 + Math.floor(r() * 10), 6 + Math.floor(r() * 10), { gaps: r() * 0.6, steps: r() < 0.7, frac: r() < 0.3 });
    for (let m = 0; m < 300; m++) {
      const x = -0.5 + r() * f.w, y = -0.5 + r() * f.h, got = washAt(f, x, y), st = standard(f, x, y);
      if (!got) { assert.ok(st.w < 0.002, 'nothing drawn only where the Standard way draws nothing'); continue; }
      const valid = st.k.filter(k => f.a[k] > 0).map(k => f.v[k]);
      assert.ok(valid.length > 0);
      const lo = Math.min(...valid), hi = Math.max(...valid);
      assert.ok(got.v >= lo - 1e-9 && got.v <= hi + 1e-9, `value ${got.v} outside ${lo}..${hi} at ${x}, ${y}`);
      // Where colour shows is the Standard way's: the same share with a value.
      assert.ok(Math.abs(got.w - st.w) < 1e-9, `coverage ${got.w} against ${st.w}`);
      points++; if (valid.length < 4) edges++;
    }
  }
  assert.ok(points > 50000 && edges > 5000, `enough points (${points}) and points at a gap's edge (${edges})`);
});

test('each square keeps its own value at its centre, and a straight ramp is drawn straight', () => {
  const r = rng(3);
  for (let n = 0; n < 50; n++) {
    const f = field(r, 9, 7, { gaps: 0.3 });
    for (let j = 0; j < f.h; j++) for (let i = 0; i < f.w; i++) {
      if (!f.a[j * f.w + i]) continue;
      assert.ok(Math.abs(washAt(f, i, j).v - f.v[j * f.w + i]) < 1e-9, 'the square\'s value at its centre');
    }
  }
  // A ramp: the Standard way bends at every square's edge, the High way does not.
  const w = 12, h = 5, v = new Float32Array(w * h), a = new Float32Array(w * h).fill(1);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) v[j * w + i] = 0.05 + 0.07 * i;
  const f = { w, h, v, a };
  for (let x = 1; x <= w - 2; x += 0.0625) assert.ok(Math.abs(washAt(f, x, 2.3).v - (0.05 + 0.07 * x)) < 1e-6, `straight at ${x}`);
});

test('the High wash is smooth across the squares\' edges: no bend where the Standard way bends', () => {
  const r = rng(4);
  // Slope just left and right of each edge between squares, for a smooth
  // field with no gaps: the High way's slopes agree, the Standard way's
  // (straight ramps between centres) jump.
  let hi = 0, std = 0, n = 0;
  const e = 1e-4;
  for (let m = 0; m < 40; m++) {
    const f = field(r, 10, 10, { gaps: 0, steps: false });
    for (let j = 2; j < 8; j++) for (let i = 2; i < 8; i++) {
      const y = j + 0.37;
      const sl = (washAt(f, i, y).v - washAt(f, i - e, y).v) / e, sr = (washAt(f, i + e, y).v - washAt(f, i, y).v) / e;
      const lin = x => { const i0 = Math.floor(x), t = x - i0, row = k => lerp(f.v[j * 10 + k], f.v[(j + 1) * 10 + k], 0.37); return lerp(row(i0), row(i0 + 1), t); };
      const ll = (lin(i) - lin(i - e)) / e, lr = (lin(i + e) - lin(i)) / e;
      hi += Math.abs(sr - sl); std += Math.abs(lr - ll); n++;
    }
  }
  assert.ok(hi / n < 0.01, `High: the slope carries on across an edge (mean jump ${(hi / n).toFixed(5)})`);
  assert.ok(std / n > 0.05, `Standard: the slope jumps at an edge (mean jump ${(std / n).toFixed(4)})`);
  // And it never jumps in value anywhere, gaps included.
  for (let m = 0; m < 40; m++) {
    const f = field(r, 8, 8, { gaps: 0.3 });
    for (let j = 0; j < 7; j++) for (let i = 1; i < 8; i++) {
      const y = j + r(), p = washAt(f, i - 1e-7, y), q = washAt(f, i + 1e-7, y);
      if (p && q && p.w > 0.01) assert.ok(Math.abs(p.v - q.v) < 1e-4, `no step at an edge (${p.v} against ${q.v})`);
    }
  }
});

test('blending hours square by square is the Standard way\'s blend', () => {
  const r = rng(5), w = 7, h = 6, n = w * h, vmax = 32.5;
  const hour = () => { const x = new Float32Array(n); for (let i = 0; i < n; i++) x[i] = r() < 0.25 ? NaN : r() * 30; return { w, h, wspd: x }; };
  const A = hour(), B = hour(), m = 0.37, out = washCompose([[A, 1 - m], [B, m]], 'wspd', vmax, n, new Float32Array(2 * n));
  const q = y => Math.max(0, Math.min(255, Math.round(y / vmax * 255))) / 255;
  for (let i = 0; i < n; i++) {
    const a = Number.isNaN(A.wspd[i]) ? 0 : 1, b = Number.isNaN(B.wspd[i]) ? 0 : 1, wsum = (1 - m) * a + m * b;
    assert.ok(Math.abs(out[2 * i + 1] - wsum) < 1e-6, 'share with a value');
    if (wsum > 0) assert.ok(Math.abs(out[2 * i] - ((1 - m) * a * (a ? q(A.wspd[i]) : 0) + m * b * (b ? q(B.wspd[i]) : 0)) / wsum) < 1e-6, 'value');
  }
  // An earlier blend of two hours, put in with its share, gives the same as the three hours in one go.
  const C = hour(), ab = washCompose([[A, 0.6], [B, 0.4]], 'wspd', vmax, n, new Float32Array(2 * n));
  const j = { blend: true, v: ab.filter((_, i) => i % 2 === 0), a: ab.filter((_, i) => i % 2 === 1) };
  const once = washCompose([[A, 0.3], [B, 0.2], [C, 0.5]], 'wspd', vmax, n, new Float32Array(2 * n)), twice = washCompose([[j, 0.5], [C, 0.5]], 'wspd', vmax, n, new Float32Array(2 * n));
  for (let i = 0; i < 2 * n; i++) assert.ok(Math.abs(once[i] - twice[i]) < 1e-5);
});

test('hour to hour: eased, and a new hour mid-blend starts from what is on screen', () => {
  assert.equal(ease(0), 0); assert.equal(ease(1), 1); assert.equal(ease(0.5), 0.5);
  assert.ok(ease(0.1) < 0.1 && ease(0.9) > 0.9, 'slow at both ends');
  const MS = 420, join = list => ({ blend: true, of: list });
  const b = washBlend(MS, 12, join);
  b.add('h1', 0);
  assert.deepEqual(b.at(10).list, [['h1', 1]]);
  b.add('h2', 100);
  const mid = b.at(310).list;       // 210 ms in: half way
  assert.deepEqual(mid.map(x => x[0]), ['h1', 'h2']);
  assert.ok(Math.abs(mid[1][1] - 0.5) < 1e-9);
  // h3 comes at 310 ms: the shares on screen just before and just after are the same.
  b.add('h3', 310);
  const after = b.at(310).list;
  assert.deepEqual(after.map(x => x[0]), ['h1', 'h2', 'h3']);
  assert.ok(Math.abs(after[0][1] - 0.5) < 1e-9 && Math.abs(after[1][1] - 0.5) < 1e-9 && after[2][1] < 1e-9, JSON.stringify(after));
  // h1 had its time left at 100 ms and is gone by 520; h2 (left at 310) by 730.
  assert.ok(b.at(519).list.some(x => x[0] === 'h1'));
  assert.ok(!b.at(520).list.some(x => x[0] === 'h1'), 'no hour longer than the blend after its time was left');
  assert.deepEqual(b.at(730).list, [['h3', 1]]);
  assert.equal(b.busy(), false);
});

test('a dragged slider: shares never jump, add up to one, and every hour left is gone within the blend', () => {
  const MS = 420, r = rng(6), joins = [];
  const b = washBlend(MS, 12, list => { const j = { blend: true, of: list }; joins.push(j); return j; });
  // What each hour has on screen, joined blends opened up.
  const per = list => { const m = new Map(); const put = (s, w) => { if (s.blend) for (const [x, y] of s.of) put(x, w * y); else m.set(s, (m.get(s) || 0) + w); }; for (const [s, w] of list) put(s, w); return m; };
  let t = 0, last = null, worst = 0;
  const left = new Map();   // hour -> when its time was left
  let cur = null;
  for (let step = 0; step < 400; step++) {
    // Hours every 8 to 60 ms (two a frame on a 120 Hz phone, to a slow drag), sometimes going back.
    const hr = Math.floor(r() * 30);
    if (hr !== cur) { if (cur != null) left.set(cur, t); left.delete(hr); b.add(hr, t); cur = hr; }
    const dt = 8 + r() * 52;
    for (let s = 0; s < 4; s++) {
      const now = t + (dt * s) / 4, { list } = b.at(now), m = per(list);
      const sum = [...m.values()].reduce((x, y) => x + y, 0);
      assert.ok(Math.abs(sum - 1) < 1e-9, `shares add up to one (${sum})`);
      for (const [hh, w] of m) if (hh !== cur && w > 1e-12) assert.ok(now - left.get(hh) < MS, `hour ${hh} still on screen ${now - left.get(hh)} ms after its time was left`);
      if (last) for (const k of new Set([...m.keys(), ...last.keys()])) worst = Math.max(worst, Math.abs((m.get(k) || 0) - (last.get(k) || 0)) / Math.max(1e-9, (now - last.t)));
      last = m; last.t = now;
    }
    t += dt;
  }
  // The steepest an hour's share can change is the eased curve's (1.5 per blend), times a little for blends joined early.
  assert.ok(worst * MS < 3, `no jump: the fastest change of a share was ${(worst * MS).toFixed(2)} per blend time`);
  assert.ok(joins.length > 0, 'the cap on hours going out was reached and two were joined');
});

test('after an hour with no picture the next one fades in; a step is never longer than the blend', () => {
  const b = washBlend(420, 12, () => null);
  b.add('h5', 1000, true);
  assert.equal(b.at(1000).op, 0);
  assert.ok(Math.abs(b.at(1210).op - 0.5) < 1e-9);
  assert.equal(b.at(1420).op, 1);
  assert.equal(b.busy(), false);
  // Without a gap the first hour is there at once.
  const c = washBlend(420, 12, () => null); c.add('h1', 0); assert.equal(c.at(0).op, 1);
  // Play: a step every 800 ms is over well inside the step.
  const d = washBlend(420, 12, () => null); d.add('h1', 0); d.add('h2', 800);
  assert.deepEqual(d.at(800 + 420).list, [['h2', 1]]);
  assert.deepEqual(fadeShares([{ w0: 0.8, t0: 0 }], 420, 420), [0]);
});

test('the High streaks and arrows follow the wash\'s hours, each at its own share', () => {
  const h = k => ({ k, vec: { k } });
  const [h0, h1, h2, h3] = [0, 1, 2, 3].map(h);
  // One hour on screen: that hour alone.
  assert.deepEqual(marksFrom([[h3, 1]]), [[h3, 1]]);
  // Two: as they are.
  assert.deepEqual(marksFrom([[h2, 0.25], [h3, 0.75]]), [[h2, 0.25], [h3, 0.75]]);
  // Several: each at its own share.
  assert.deepEqual(marksFrom([[h0, 0.1], [h1, 0.4], [h2, 0.2], [h3, 0.3]]), [[h0, 0.1], [h1, 0.4], [h2, 0.2], [h3, 0.3]]);
  // An hour going out with under 1.5% left is let go, the others' shares made to add up to one.
  const m = marksFrom([[h0, 0.015], [h1, 0.4], [h2, 0.285], [h3, 0.3]]);
  assert.deepEqual(m.map(x => x[0]), [h1, h2, h3]);
  for (const [i, w] of [[0, 0.4], [1, 0.285], [2, 0.3]]) assert.ok(Math.abs(m[i][1] - w / 0.985) < 1e-12, JSON.stringify(m));
  // From 3% up an hour keeps its share; between 1.5 and 3% it fades out of
  // the marks with it, never all at once.
  assert.ok(Math.abs(marksFrom([[h0, 0.03], [h1, 0.4], [h2, 0.27], [h3, 0.3]])[0][1] - 0.03) < 1e-12);
  let prev = 0.03;
  for (let x = 0.03; x >= 0.0149; x -= 0.0005) {
    const w = marksFrom([[h0, x], [h3, 1 - x]]).find(e => e[0] === h0)?.[1] ?? 0;
    assert.ok(w <= prev + 1e-12 && prev - w <= 0.002, `at ${x.toFixed(4)}: ${w} after ${prev}`);
    prev = w;
  }
  assert.ok(prev < 1e-9, 'gone at 1.5%');
  // The same hour twice (a tap back to an hour still going out): counted once.
  const tw = marksFrom([[h3, 0.2], [h1, 0.3], [h3, 0.5]]);
  assert.deepEqual(tw.map(x => x[0]), [h1, h3]);
  assert.ok(Math.abs(tw[1][1] - 0.7) < 1e-12);
  // An entry with no flow is passed over in the same way.
  const nb = marksFrom([[{ blend: true }, 0.6], [h2, 0.1], [h3, 0.3]]);
  assert.deepEqual(nb.map(x => x[0]), [h2, h3]);
  assert.ok(Math.abs(nb[0][1] - 0.25) < 1e-12 && Math.abs(nb[1][1] - 0.75) < 1e-12, JSON.stringify(nb));
  assert.ok(Math.abs(marksFrom([[{ blend: true }, 0.6], [h3, 0.4]])[0][1] - 1) < 1e-12);
  // An hour going out with no share left: the newest alone.
  assert.deepEqual(marksFrom([[h2, 0], [h3, 1]]), [[h3, 1]]);
  // The newest just in (no share yet): the hour going out, in full.
  assert.deepEqual(marksFrom([[h2, 1], [h3, 0]]), [[h2, 1], [h3, 0]]);
  // Twelve hours going out, as many as the wash keeps, each 3% or more: all
  // kept by default (13 at most).
  const twelve = []; for (let k = 0; k < 13; k++) twelve.push([h(k), 1 / 13]);
  assert.equal(marksFrom(twelve).length, 13);
  // Nine hours going out: with 8 at most, the newest and the seven strongest, in their order.
  const many = [];
  for (let k = 0; k < 10; k++) many.push([h(k), k === 9 ? 0.1 : 0.1 - (k % 3) * 0.01]);
  const tot = many.reduce((a, b) => a + b[1], 0); many.forEach(e => { e[1] /= tot; });
  assert.equal(marksFrom(many).length, 10);
  const mm = marksFrom(many, 8), ks = mm.slice(0, -1).map(x => x[0].k);
  assert.equal(mm.length, 8);
  assert.equal(mm.at(-1)[0].k, 9);
  assert.deepEqual(ks, [...ks].sort((a, b) => a - b), 'oldest first');
  const out = [0, 1, 2, 3, 4, 5, 6, 7, 8].filter(k => !ks.includes(k));
  assert.equal(out.length, 2);
  for (const k of out) assert.ok([2, 5, 8].includes(k), `hour ${k} left out: only the weakest (2, 5, 8) are`);
  assert.ok(Math.abs(mm.reduce((a, b) => a + b[1], 0) - 1) < 1e-12);
});

// The colour's own mix of hours: an hour the wash joined (washBlend's join)
// spread back into the hours in it, worked out here from the joins
// themselves (`of`), not from the page's parts.
const spread = (src, w, m) => { if (src.of) for (const [x, f] of src.of) spread(x, w * f, m); else m.set(src, (m.get(src) || 0) + w); return m; };
const colourMix = list => { const m = new Map(); for (const [x, w] of list) if (w > 0) spread(x, w, m); return m; };
const pageJoin = list => ({ blend: true, of: list, ...joinParts(list) });
const asMap = m => { const out = new Map(); for (const [x, w] of m) out.set(x, (out.get(x) || 0) + w); return out; };
const tv = (p, q) => { let x = 0; for (const k of new Set([...p.keys(), ...q.keys()])) x += Math.abs((p.get(k) || 0) - (q.get(k) || 0)); return x / 2; };
// Time bar sequences: [time, hour], played through washBlend frame by frame.
const uniform = (n, step) => Array.from({ length: n + 1 }, (_, k) => [k * step, k]);
const speeding = () => { let t = 0; const s = [[0, 0]]; [1, 3, 3, 3, 2, 2, 2, 2, 1, 1, 1, 2].forEach((g, k) => { t += g * 16.67; s.push([t, k + 1]); }); return s; };
const taps = seed => { let s = seed, t = 0, hr = 3; const r = () => (s = (s * 16807) % 2147483647) / 2147483647, out = [[0, 3]]; for (let k = 0; k < 40; k++) { t += 30 + r() * 200; hr = Math.max(0, Math.min(6, hr + (r() < 0.5 ? -1 : 1) * (1 + Math.floor(r() * 2)))); out.push([t, hr]); } return out; };
// Frame times: steady, or a phone that sometimes misses a refresh.
const steady = ms => () => ms;
const missing = seed => { let s = seed; const r = () => (s = (s * 16807) % 2147483647) / 2147483647; return () => (r() < 0.4 ? 33.33 : r() < 0.1 ? 50 : 16.67); };
// A fast screen that sometimes misses a refresh (miss: the chance), and a
// drag that moves the hour on only some frames (q: the chance), as a thumb
// does: hours that come at uneven gaps leave many going out at much the
// same share.
const uneven = (seed, ms, miss, q) => { let s = seed; const r = () => (s = (s * 16807) % 2147483647) / 2147483647; return [() => (r() < miss ? 2 * ms : ms), () => r() < q]; };
// The worst drags a wider search found (in review, 21 Dec 2026), played
// frame by frame: add, the frames that move the hour on; skip, how many
// refreshes each frame missed. And a drag back and forth at one hour a
// frame on a steady 90 Hz screen.
const SEARCHED = [
  [13.89, '0100100000000000000001001001000010011111111100000000001001001101010101', '20012011020022110110201200000021200010000000010000000122220111222000022011212112200012022222010120222201122011'],
  [16.67, '111000001001110011100001101111100000000001111010101110110100', '1111000111001000101000000000000001100110110001110110100101100011000111100111000100010010100101010010'],
  [8.33, '0010100101000000100101101011111111111111111111110000010000110111101101', '11111000001000100100010000000100010000000000000111101101111101010100110010001000001100100011011100101110001010'],
];
const replay = (ms, add, skip) => { let fi = 0, ai = 0; return [() => ms * (1 + +(skip[fi++] ?? 0)), [...add].filter(c => c === '1').length, () => add[ai++] === '1']; };
const backForth = (ms, turns) => { const hrs = [turns[0]]; for (let i = 1; i < turns.length; i++) { const d = Math.sign(turns[i] - turns[i - 1]); for (let h = turns[i - 1] + d; h !== turns[i] + d; h += d) hrs.push(h); } let t = 0; return hrs.map((h, k) => { if (k) t += ms; return [t, h]; }); };
function marksCases() {
  const cases = [];
  for (const [fname, ms] of [['8.33', 8.33], ['16.67', 16.67], ['33.33', 33.33], ['33.35', 33.35], ['50', 50]]) {
    // The slider moves at most one hour a frame (map.js), so a drag is at most one hour a frame.
    for (const n of [7, 12, 13, 24, 48, 96]) for (const per of [1, 2, 6]) cases.push([`${n} hours, one every ${per} frames of ${fname} ms`, uniform(n, per * ms), steady(ms)]);
    cases.push([`a drag that speeds up, frames of ${fname} ms`, speeding(), steady(ms)]);
    for (let sd = 1; sd <= 40; sd++) cases.push([`taps ${sd}, frames of ${fname} ms`, taps(sd), steady(ms)]);
  }
  for (let sd = 1; sd <= 12; sd++) for (const n of [24, 48]) cases.push([`${n} hours, one a frame, missed refreshes ${sd}`, null, missing(sd), n]);
  for (let sd = 1; sd <= 6; sd++) for (const ms of [8.33, 11.11, 16.67]) for (const miss of [0, 0.2]) for (const q of [1, 0.5, 0.25]) {
    const [fr, adv] = uneven(sd * 7919 + Math.round(ms * 100), ms, miss, q);
    cases.push([`48 hours on ${q * 100}% of frames of ${ms} ms, ${miss * 100}% missed, ${sd}`, null, fr, 48, adv]);
  }
  for (const [ms, add, skip] of SEARCHED) { const [fr, n, adv] = replay(ms, add, skip); cases.push([`a searched drag, frames of ${ms} ms`, null, fr, n, adv]); }
  cases.push(['back and forth at 90 Hz, one hour a frame', backForth(11.11, [18, 33, 0, 44, 24, 42]), steady(11.11)]);
  return cases;
}
// Play a case: each frame, the wash's list, the marks (marksFrom) and the colour's own mix.
function play([name, seq, frame, n, adv]) {
  const b = washBlend(420, 12, pageJoin), hr = new Map(), H = k => { if (!hr.has(k)) hr.set(k, { k, vec: { k } }); return hr.get(k); };
  const out = [];
  let t = 0, i = 1;
  if (!seq) { b.add(H(0), 0); for (let k = 1; k <= n;) { t += frame(); if (!adv || adv()) b.add(H(k++), t); out.push({ t, list: b.at(t).list }); } for (let e = t + 600; t < e;) { t += frame(); out.push({ t, list: b.at(t).list }); } }
  else { b.add(H(seq[0][1]), 0); for (; t <= seq.at(-1)[0] + 600; t += frame()) { while (i < seq.length && seq[i][0] <= t) b.add(H(seq[i++][1]), t); out.push({ t, list: b.at(t).list }); } }
  return out.map(f => ({ ...f, m: marksFrom(f.list), c: colourMix(f.list), joined: f.list.some(e => e[0].of) }));
}

test('the streaks and arrows follow every hour the colour shows at its share, joined hours too; only faint hours are let go', () => {
  // Each frame, the marks against the colour's own mix: they differ only by
  // the hours under 3% (let go, or fading out of the marks) and, past 13
  // hours, the weakest: what they leave goes to the others in proportion.
  let joins = 0, capped = 0, frames = 0;
  for (const c of marksCases()) for (const f of play(c)) {
    frames++; if (f.joined) joins++;
    const m = asMap(f.m), newest = f.list.at(-1)[0];
    assert.equal(f.m.at(-1)[0], newest, `${c[0]}: the newest is the wash's`);
    assert.ok(Math.abs(f.m.reduce((x, y) => x + y[1], 0) - 1) < 1e-9, `${c[0]}: the shares add up to one`);
    const old = [...f.c].filter(([x]) => x !== newest).sort((a, b) => b[1] - a[1]);
    const strong = old.filter(([, w]) => w >= 0.03);
    let lost = old.filter(([, w]) => w < 0.03).reduce((a, [, w]) => a + w, 0);
    if (strong.length > 12) { capped++; lost += strong.slice(12).reduce((a, [, w]) => a + w, 0); }
    for (const [x] of strong.slice(0, 12)) assert.ok(m.has(x), `${c[0]} at ${f.t.toFixed(0)} ms: hour ${x.k} at ${f.c.get(x).toFixed(3)} of the colour is followed`);
    for (const x of m.keys()) assert.ok(f.c.has(x) || x === newest, `${c[0]}: hour ${x.k} is one the colour shows`);
    const d = tv(m, f.c);
    assert.ok(d <= lost + 1e-9, `${c[0]} at ${f.t.toFixed(0)} ms: the marks differ from the colour by ${d.toFixed(4)}, more than the faint hours' ${lost.toFixed(4)}`);
    assert.ok(f.m.length <= 13);
  }
  assert.ok(joins > 500, `the wash joined hours in ${joins} of ${frames} frames`);
  assert.ok(capped > 0 && capped < frames / 10, `more than 12 hours of 3% or more going out in ${capped} of ${frames} frames`);
});

test('a dragged or tapped time bar: the streaks and arrows change hours as the colour does, never all at once', t => {
  // The largest change in the marks' weights by hour in one frame (half the
  // sum of the changes) beyond the colour's own change in the same frame.
  // Choosing two hours afresh each frame (the first Stage 4 fix) moved up to
  // all the weight at once; following a joined hour as one, up to 0.36.
  // Where no more than 12 hours going out are over 1.5% of the colour
  // (free), mostly under 0.05, but several hours fading out of the marks in
  // one long frame (3% to 1.5% of the colour) reach about 0.1 (the searched
  // drag at 13.89 ms). Where more (the marks' cap: capped), the weakest are
  // let go, and in a fast uneven drag many hours are at much the same share,
  // so which are let go can change from one frame to the next: about 0.3
  // (the searched drag at 8.33 ms).
  const worst = { free: [0, ''], capped: [0, ''] };
  const strong = f => [...f.c].filter(([x, w]) => w > 0.015 && x !== f.list.at(-1)[0]).length > 12;
  for (const c of marksCases()) {
    let prev = null;
    for (const f of play(c)) {
      const m = asMap(f.m), cap = strong(f);
      if (prev) { const x = tv(prev.m, m) - tv(prev.c, f.c), w = worst[cap || prev.cap ? 'capped' : 'free']; if (x > w[0]) { w[0] = x; w[1] = `${c[0]} at ${f.t.toFixed(0)} ms`; } }
      prev = { m, c: f.c, cap };
    }
  }
  t.diagnostic(`beyond the colour's own change in a frame: ${worst.free[0].toFixed(4)} (${worst.free[1]}); with more than 12 hours over 1.5% going out ${worst.capped[0].toFixed(4)} (${worst.capped[1]})`);
  assert.ok(worst.free[0] <= 0.1, `the marks moved ${worst.free[0].toFixed(4)} more than the colour in one frame (${worst.free[1]})`);
  assert.ok(worst.capped[0] <= 0.31, `with more than 12 hours over 1.5% going out, ${worst.capped[0].toFixed(4)} (${worst.capped[1]})`);
  // Mostly under 0.05 where free: in all but the searched drags.
  let most = 0;
  for (const c of marksCases().filter(c => !/searched/.test(c[0]))) { let prev = null; for (const f of play(c)) { const m = asMap(f.m), cap = strong(f); if (prev && !cap && !prev.cap) most = Math.max(most, tv(prev.m, m) - tv(prev.c, f.c)); prev = { m, c: f.c, cap }; } }
  assert.ok(most <= 0.05, `free, outside the searched drags: ${most.toFixed(4)}`);
});

test('two hours the wash joins: the hours in them at their shares, and the stronger one\'s number', () => {
  const a = { k: 4, vec: { k: 4 } }, b = { k: 5, vec: { k: 5 } }, c = { k: 6, vec: { k: 6 } };
  assert.deepEqual(joinParts([[a, 0.6], [b, 0.4]]), { parts: [[a, 0.6], [b, 0.4]], k: 4 });
  assert.deepEqual(joinParts([[a, 0.3], [b, 0.7]]).k, 5);
  // A joined hour joined again: spread into its own hours.
  const ab = { blend: true, ...joinParts([[a, 0.6], [b, 0.4]]) }, abc = joinParts([[ab, 0.5], [c, 0.5]]);
  assert.deepEqual(abc.parts.map(([x, w]) => [x.k, +w.toFixed(12)]), [[4, 0.3], [5, 0.2], [6, 0.5]]);
  // The same hour on both sides: once.
  assert.deepEqual(joinParts([[ab, 0.5], [a, 0.5]]).parts.map(([x, w]) => [x.k, +w.toFixed(12)]), [[4, 0.8], [5, 0.2]]);
  // The marks follow the hours inside a joined hour.
  const mk = marksFrom([[{ blend: true, ...abc }, 0.5], [c, 0.5]]);
  assert.deepEqual(mk.map(([x, w]) => [x.k, +w.toFixed(12)]), [[4, 0.15], [5, 0.1], [6, 0.75]]);
});

test('a dragged slider: the streaks and arrows leave the hour the drag began on, as the wash does', () => {
  const MS = 420, b = washBlend(MS, 12, list => ({ blend: true, of: list }));
  const hr = [];
  for (let k = 0; k <= 12; k++) hr.push({ k, vec: { k } });
  b.add(hr[0], 0);
  // A new hour every 100 ms, the wash and the marks read every 16 ms.
  for (let t = 0; t <= 1300; t += 16) {
    b.add(hr[Math.min(12, Math.floor(t / 100))], t);
    const { list } = b.at(t), m = marksFrom(list), on = new Set(list.map(x => x[0]));
    assert.equal(m.at(-1)[0], list.at(-1)[0], 'the marks\' newest hour is the wash\'s');
    for (const [s] of m) assert.ok(on.has(s), `at ${t} ms the marks follow hour ${s.k}, which the wash still shows`);
    assert.ok(Math.abs(m.reduce((x, y) => x + y[1], 0) - 1) < 1e-9, 'their shares add up to one');
    // No hour stays in the marks once its time on the wash has run out.
    if (t >= 520) assert.ok(!m.some(x => x[0] === hr[0]), `the hour the drag began on is gone from the marks by ${t} ms`);
  }
});
