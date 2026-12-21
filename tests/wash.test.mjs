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
import { mono, washAt, ease, fadeShares, washCompose, washBlend, marksFrom } from '../site/map/fcgl.js';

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
  // An hour going out with under 3% left is let go, and the newest has its share.
  const m = marksFrom([[h0, 0.02], [h1, 0.4], [h2, 0.28], [h3, 0.3]]);
  assert.deepEqual(m.map(x => x[0]), [h1, h2, h3]);
  assert.ok(Math.abs(m[2][1] - 0.32) < 1e-12, JSON.stringify(m));
  // Hours joined into one (no flow of their own) are passed over; the newest has their share.
  assert.deepEqual(marksFrom([[{ blend: true }, 0.6], [h2, 0.1], [h3, 0.3]]).map(x => x[0]), [h2, h3]);
  assert.ok(Math.abs(marksFrom([[{ blend: true }, 0.6], [h3, 0.4]])[0][1] - 1) < 1e-12);
  // An hour going out with no share left: the newest alone.
  assert.deepEqual(marksFrom([[h2, 0], [h3, 1]]), [[h3, 1]]);
  // The newest just in (no share yet): the hour going out, in full.
  assert.deepEqual(marksFrom([[h2, 1], [h3, 0]]), [[h2, 1], [h3, 0]]);
  // Eight hours at most: the newest and the seven strongest going out, in their order.
  const many = [];
  for (let k = 0; k < 10; k++) many.push([h(k), k === 9 ? 0.1 : 0.1 - (k % 3) * 0.01]);
  const tot = many.reduce((a, b) => a + b[1], 0); many.forEach(e => { e[1] /= tot; });
  const mm = marksFrom(many), ks = mm.slice(0, -1).map(x => x[0].k);
  assert.equal(mm.length, 8);
  assert.equal(mm.at(-1)[0].k, 9);
  assert.deepEqual(ks, [...ks].sort((a, b) => a - b), 'oldest first');
  assert.ok(!ks.includes(2) || !ks.includes(5) || !ks.includes(8), 'the weakest are the ones left out');
  assert.ok(Math.abs(mm.reduce((a, b) => a + b[1], 0) - 1) < 1e-12);
});

test('a dragged or tapped time bar: no hour\'s weight in the streaks and arrows jumps from one frame to the next', () => {
  // A new hour every `stepMs`, read every 16.7 ms: the largest one-frame
  // change in the hours' weights (half the sum of the changes). The wash's
  // own shares move up to about 0.08 a frame; choosing two hours afresh
  // each frame (the first Stage 4 fix) could move all the weight at once.
  const tv = (p, q) => { const m = new Map(); for (const [s, w] of p) m.set(s, (m.get(s) || 0) - w); for (const [s, w] of q) m.set(s, (m.get(s) || 0) + w); let x = 0; for (const v of m.values()) x += Math.abs(v); return x / 2; };
  for (const stepMs of [16.7, 33, 50, 100, 200, 400]) {
    const b = washBlend(420, 12, list => ({ blend: true, of: list })), hr = [];
    for (let k = 0; k <= 12; k++) hr.push({ k, vec: { k } });
    b.add(hr[0], 0);
    let prev = null, worst = 0, most = 0, last = 0;
    for (let t = 0; t <= stepMs * 12 + 600; t += 16.67) {
      const want = Math.min(12, Math.floor(t / stepMs)); if (want !== last) { last = want; b.add(hr[want], t); }
      const m = marksFrom(b.at(t).list);
      if (prev) worst = Math.max(worst, tv(prev, m));
      prev = m; most = Math.max(most, m.length);
    }
    assert.ok(worst <= 0.15, `${stepMs} ms steps: the largest one-frame change is ${worst.toFixed(3)}`);
    assert.ok(most <= 8, `${stepMs} ms steps: ${most} hours at most`);
  }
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
