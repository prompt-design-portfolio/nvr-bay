// The High tier's wind and current streaks (quality.js 'streaks', WebGL 2
// only), drawn inside the forecast layer (fcgl.js).
//
// The particles move on the processor by the Standard streaks' own rules
// (fcgl.js streaks()): the same blending of the forecast squares, the same
// water rules, spawning, lifetimes, fades and pace, and the same speed scale,
// so a streak's speed reads the same on both tiers. What is new:
//   - about five times as many particles, each fainter, so the field of
//     streaks is about as bright as before but finer;
//   - each particle keeps a ring of its last positions on the graphics chip
//     (one column of a float texture is written each time a position is
//     kept), and its trail is drawn from that ring as one smooth ribbon:
//     joined at the bends, tapering in width and brightness with the time
//     since each point was passed (so the taper glides, it never steps),
//     with a soft rounded head, a fading tail and an edge smoothed over one
//     screen pixel;
//   - the first particles of a layer start under way, as on Standard, and
//     their trails are traced back along the flow, so the field shows whole
//     from the first frame; a streak born later shows only once it has moved
//     a few pixels; so a new one is never a little square;
//   - across a change of hour the particles follow a blend of the hours the
//     colour wash shows, each at its share (fcgl.js marksFrom), in step
//     with the wash;
//   - a particle that runs into a square with no value fades out instead of
//     vanishing.
// Any failure here (a shader that does not compile, a texture that cannot be
// made) leaves fcgl.js drawing the Standard way.

import { isWater, GLSL_WATER } from './watermask.js';

const merX = lon => (lon + 180) / 360;
const merY = lat => { const s = Math.sin(lat * Math.PI / 180); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); };

export const TRAILS = Object.freeze({
  ring: 28,          // positions kept for each particle
  pushMs: 72,        // time between kept positions
  showMs: 26 * 72,   // how far back a trail reaches: about 1.9 s (Standard: about 1.4 s)
  per: 300,          // one particle for this many CSS px² of map (Standard: 1500)
  min: 400, max: 2400,
  alpha: 0.17,       // a streak's brightness at its head (Standard: 0.9), for about the same overall brightness
  dieMs: 300,        // a streak that reaches a square with no value fades out over this
  moved: 8,          // CSS px a new streak travels before it shows in full
});

// How many particles High draws on a map of W x H CSS px; half of that after
// the first slow strike.
export function hiCount(W, H, halved = false) {
  const n = Math.max(TRAILS.min, Math.min(TRAILS.max, Math.round(W * H / TRAILS.per)));
  return halved ? Math.round(n / 2) : n;
}

// fcgl.js blend() without making anything new: the result goes into `out`
// ([east, north, strength]) and the answer is true, or false where blend()
// gives null. The sums are made in the same order, so the numbers are the
// same to the last bit (tests/fcgl.test.mjs).
export function blendInto(vec, lon, lat, out) {
  const fx = (lon - vec.lon0) / vec.d, fy = (vec.lat1 - lat) / vec.d;
  if (fx < -0.5 || fy < -0.5 || fx > vec.w - 0.5 || fy > vec.h - 0.5) return false;
  const W = vec.w, U = vec.u, V = vec.v, Mg = vec.m;
  const x0 = Math.max(0, Math.min(W - 1, Math.floor(fx))), y0 = Math.max(0, Math.min(vec.h - 1, Math.floor(fy)));
  const x1 = Math.min(W - 1, x0 + 1), y1 = Math.min(vec.h - 1, y0 + 1);
  const tx = Math.max(0, Math.min(1, fx - x0)), ty = Math.max(0, Math.min(1, fy - y0));
  const near = (ty < 0.5 ? y0 : y1) * W + (tx < 0.5 ? x0 : x1);
  if (Number.isNaN(Mg[near])) return false;
  let u = 0, v = 0, m = 0, wsum = 0, i, wt;
  i = y0 * W + x0; wt = (1 - tx) * (1 - ty); if (!Number.isNaN(Mg[i])) { u += U[i] * wt; v += V[i] * wt; m += Mg[i] * wt; wsum += wt; }
  i = y0 * W + x1; wt = tx * (1 - ty); if (!Number.isNaN(Mg[i])) { u += U[i] * wt; v += V[i] * wt; m += Mg[i] * wt; wsum += wt; }
  i = y1 * W + x0; wt = (1 - tx) * ty; if (!Number.isNaN(Mg[i])) { u += U[i] * wt; v += V[i] * wt; m += Mg[i] * wt; wsum += wt; }
  i = y1 * W + x1; wt = tx * ty; if (!Number.isNaN(Mg[i])) { u += U[i] * wt; v += V[i] * wt; m += Mg[i] * wt; wsum += wt; }
  if (wsum < 0.01) return false;
  out[0] = u / wsum; out[1] = v / wsum; out[2] = m / wsum;
  return true;
}

// Wave arrows on High (quality.js 'marks'): brightness over each arrow's
// phase. As bright on average as the Standard pulse (0.3 + 0.65 sin², mean
// 0.625), and as bright at its peak (0.95), but dark at the moment an arrow
// jumps back to the start of its slide, so the jump is never seen.
export const PULSE_POW = 0.8961;
export const pulse = ph => 0.95 * Math.sin(Math.PI * ph) ** PULSE_POW;

// Several sets of arrows drawn one over another while one picture gives way
// to the next (an hour to the next, one spacing to the next): the alpha of
// an arrow of brightness `a` in a set of weight `w`, when the sets drawn
// before it weigh `before` in all. An arrow that is the same in every set
// then keeps its brightness all through, and one in a single set fades with
// its weight.
export const overAlpha = (a, w, before) => a * w / Math.max(0.05, 1 - a * before);

const R = TRAILS.ring;
const TRAIL_VS = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D u_ring;
uniform mat4 u_m; uniform vec4 u_c; uniform vec2 u_half; uniform vec2 u_o; uniform vec2 u_org;
uniform float u_age[${R}]; uniform int u_cur; uniform int u_nh; uniform float u_T; uniform float u_dpr;
in float a_v; in vec4 a_hs; in vec4 a_inf;
out float v_a; out float v_t; out float v_off; out float v_hw; out float v_along; out vec2 v_q;
${GLSL_WATER}
int nV; int row;
// Point k of a trail: 0 is the head, 1 to nV the kept positions (newest
// first), and past them the point where the particle started.
vec2 pt(int k) {
  if (k == 0) return a_hs.xy;
  if (k <= nV) return texelFetch(u_ring, ivec2((u_cur - k + 1 + ${R}) % ${R}, row), 0).xy;
  return a_hs.zw;
}
float ageAt(int k) {
  if (k == 0) return 0.0;
  if (k <= nV) return u_age[(u_cur - k + 1 + ${R}) % ${R}];
  return a_inf.z;
}
vec2 scr(vec2 p) { vec4 c = u_c + u_m * vec4(p + u_o, 0.0, 0.0); return c.xy / c.w * u_half; }
void main() {
  int kept = int(a_inf.y + 0.5); row = int(a_inf.w + 0.5);
  nV = min(kept, u_nh);
  int last = kept >= u_nh ? u_nh : kept + 1;
  int vid = int(a_v + 0.5), k = vid / 2 - 1;
  float side = (vid - (vid / 2) * 2) == 0 ? -1.0 : 1.0;
  // Points past the end sit on the last one, so the strip folds to nothing there.
  int kc = clamp(k, 0, last);
  vec2 p = pt(kc), s = scr(p);
  vec2 sh = kc > 0 ? scr(pt(kc - 1)) : s, st = kc < last ? scr(pt(kc + 1)) : s;
  // The ribbon's direction on each side of this point; a piece of no length
  // takes its neighbour's, and a point with none at all gets no width.
  vec2 f0 = sh - s, f1 = s - st; float l0 = length(f0), l1 = length(f1);
  vec2 d1 = l1 > 0.001 ? f1 / l1 : (l0 > 0.001 ? f0 / l0 : vec2(0.0));
  vec2 d0 = l0 > 0.001 ? f0 / l0 : d1;
  vec2 n0 = vec2(-d0.y, d0.x), n1 = vec2(-d1.y, d1.x), mt = n0 + n1;
  float ml = length(mt);
  vec2 nrm = ml > 0.001 ? mt / ml : n0;
  float miter = ml > 0.001 ? 1.0 / max(0.5, dot(nrm, n0)) : 1.0;
  // Taper by the time since the point was passed (to nothing at the start
  // point of a young streak), in the Standard widths.
  float T = max(1.0, min(u_T, a_inf.z));
  float t = 1.0 - ageAt(kc) / T;
  float hw = 0.5 * (0.5 + 1.4 * clamp(t, 0.0, 1.0)) * u_dpr, ext = hw + 1.0;
  vec2 pos = s + nrm * side * ext * miter;
  float along = 0.0;
  if (k < 0) { pos += d1 * ext; along = -ext; }   // the rounded head
  v_a = a_inf.x; v_t = t; v_off = side * ext; v_hw = hw; v_along = along;
  // Where on the water picture this point of the streak is, as fcgl.js SEG_VS.
  v_q = waterAt(llOfMerc(p + u_org));
  gl_Position = vec4(pos / u_half, 0.0, 1.0);
}`;
const TRAIL_FS = `#version 300 es
precision highp float;
uniform vec3 u_color; uniform sampler2D u_w; uniform float u_wo;
in float v_a; in float v_t; in float v_off; in float v_hw; in float v_along; in vec2 v_q;
out vec4 o_c;
void main() {
  // Water only, exactly as fcgl.js SEG_FS: a streak stops at the shore.
  float wm = 1.0;
  if (u_wo > 0.5) wm = (v_q.x < 0.0 || v_q.x > 1.0 || v_q.y < 0.0 || v_q.y > 1.0) ? 0.0 : texture(u_w, v_q).r;
  if (wm < 0.05) discard;
  float t = clamp(v_t, 0.0, 1.0);
  // Coverage of this pixel by a line of half-width v_hw (one pixel of
  // smoothing at the edge), rounded at the head.
  float d = length(vec2(min(v_along, 0.0), v_off));
  float a = v_a * t * sqrt(t) * clamp(v_hw + 0.5 - d, 0.0, 1.0) * smoothstep(0.2, 0.8, wm);
  if (a < 0.002) discard;
  o_c = vec4(u_color, 1.0) * a;
}`;

// The High streaks: particles and their trails. Throws if the graphics chip
// cannot draw them (fcgl.js then draws the Standard way). free() gives back
// everything made here.
export function createHiStreaks(gl, { color }) {
  const made = { shaders: [], prog: null, ring: null, bufs: [], vao: null };
  const free = () => {
    if (!gl) return;
    for (const s of made.shaders) gl.deleteShader(s);
    if (made.prog) gl.deleteProgram(made.prog);
    if (made.ring) gl.deleteTexture(made.ring);
    for (const b of made.bufs) gl.deleteBuffer(b);
    if (made.vao) gl.deleteVertexArray(made.vao);
    made.shaders = []; made.prog = null; made.ring = null; made.bufs = []; made.vao = null;
  };
  let cap = 0, loc = null, ringTex = null, instBuf = null;
  try {
    while (gl.getError() !== gl.NO_ERROR) { /* an earlier drawing's error is not ours */ }
    const sh = (type, src) => {
      const s = gl.createShader(type); made.shaders.push(s); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader');
      return s;
    };
    const p = made.prog = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, TRAIL_VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, TRAIL_FS)); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'link');
    loc = {};
    for (const n of ['u_ring', 'u_m', 'u_c', 'u_half', 'u_o', 'u_org', 'u_age', 'u_cur', 'u_nh', 'u_T', 'u_dpr', 'u_wbox', 'u_color', 'u_w', 'u_wo']) loc[n] = gl.getUniformLocation(p, n);
    for (const n of ['a_v', 'a_hs', 'a_inf']) { loc[n] = gl.getAttribLocation(p, n); if (loc[n] < 0) throw new Error(`no ${n}`); }
    // The ring of kept positions: one column per kept moment, one row per
    // particle; east and north from a fixed point, in Mercator units.
    cap = Math.min(TRAILS.max, gl.getParameter(gl.MAX_TEXTURE_SIZE));
    ringTex = made.ring = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, ringTex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RG32F, R, cap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    const idx = new Float32Array(2 * (R + 2)); for (let i = 0; i < idx.length; i++) idx[i] = i;
    const vbuf = gl.createBuffer(); made.bufs.push(vbuf);
    instBuf = gl.createBuffer(); made.bufs.push(instBuf);
    const vao = made.vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbuf); gl.bufferData(gl.ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(loc.a_v); gl.vertexAttribPointer(loc.a_v, 1, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(loc.a_v, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, instBuf); gl.bufferData(gl.ARRAY_BUFFER, cap * 8 * 4, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(loc.a_hs); gl.vertexAttribPointer(loc.a_hs, 4, gl.FLOAT, false, 32, 0); gl.vertexAttribDivisor(loc.a_hs, 1);
    gl.enableVertexAttribArray(loc.a_inf); gl.vertexAttribPointer(loc.a_inf, 4, gl.FLOAT, false, 32, 16); gl.vertexAttribDivisor(loc.a_inf, 1);
    gl.bindVertexArray(null); gl.bindBuffer(gl.ARRAY_BUFFER, null);
    const err = gl.getError(); if (err !== gl.NO_ERROR) throw new Error(`WebGL error ${err}`);
  } catch (e) { free(); throw e; }

  // ---- the particles (on the processor) ----
  let N = 0, px = null, py = null, age = null, life = null, born = null, sx = null, sy = null, die = null, lastA = null, kept = null;
  const col = new Float32Array(cap * 2), inst = new Float32Array(cap * 8), ages = new Float32Array(R);
  const pushT = new Float64Array(R).fill(-1e12), s = [0, 0, 0], sa = [0, 0, 0];
  let clock = 0, since = 0, cur = -1, ox = NaN, oy = NaN, count = 0, live = 0, nh = 1, pushed = false;
  // The whole ring, while the first particles' trails are traced back (sent
  // to the graphics chip in one piece by the next draw).
  let fill = null, checked = false;
  const back = { pxPerUnit: 0, degPerPx: 0 };
  function ensure(n) {
    if (n === N) return;
    const keep = Math.min(N, n), cp = (old, T = Float64Array) => { const a = new T(n); if (old) a.set(old.subarray(0, keep)); return a; };
    px = cp(px); py = cp(py); age = cp(age); life = cp(life); born = cp(born); sx = cp(sx); sy = cp(sy); die = cp(die); lastA = cp(lastA); kept = cp(kept, Uint8Array);
    for (let i = keep; i < n; i++) { life[i] = 0; die[i] = 0; }
    N = n;
  }
  // As fcgl.js spawn(), and the start of a new trail.
  function spawn(i, v, young, vec) {
    for (let tries = 0; tries < 12; tries++) {
      const lon = v.w + Math.random() * (v.e - v.w), lat = v.s + Math.random() * (v.n - v.s);
      if (!blendInto(vec, lon, lat, s) || !isWater(lon, lat)) continue;
      px[i] = lon; py[i] = lat; life[i] = 4000 + Math.random() * 3000; age[i] = young ? Math.random() * life[i] * 0.6 : 0;
      born[i] = clock - o.dt; sx[i] = merX(lon) - ox; sy[i] = merY(lat) - oy; kept[i] = 0; die[i] = 0; lastA[i] = 0;
      if (young && fill) trace(i, vec);
      return;
    }
    life[i] = 0;
  }
  const o = { dt: 0 };
  // A first particle's trail: where it would have been at each kept moment
  // of its age so far, going back along the flow and stopping at the shore
  // or at a square with no value. The newest kept moment is where it starts.
  function trace(i, vec) {
    let lon = px[i], lat = py[i], k = 1;
    const row = i * R * 2, sec = TRAILS.pushMs / 1000, f = back.pxPerUnit * sec * back.degPerPx;
    fill[row + (R - 1) * 2] = merX(lon) - ox; fill[row + (R - 1) * 2 + 1] = merY(lat) - oy;
    const most = Math.min(R - 1, Math.floor(age[i] / TRAILS.pushMs));
    for (let h = 1; h <= most; h++) {
      if (!blendInto(vec, lon, lat, sa)) break;
      const lon1 = lon - sa[0] * f, lat1 = lat - sa[1] * f * Math.cos(lat * Math.PI / 180);
      if (!isWater(lon1, lat1) || !blendInto(vec, lon1, lat1, sa)) break;
      lon = lon1; lat = lat1;
      fill[row + (R - 1 - h) * 2] = merX(lon) - ox; fill[row + (R - 1 - h) * 2 + 1] = merY(lat) - oy;
      k++;
    }
    kept[i] = k; sx[i] = merX(lon) - ox; sy[i] = merY(lat) - oy; born[i] = clock - o.dt - (k - 1) * TRAILS.pushMs;
  }

  return {
    get cap() { return cap; },
    // Advance the particles by dt ms and fill the list to draw.
    // v: fcgl.js viewOf(); vec: the hour shown; olds: the hours it is
    // blending from, [[flow, share], ...], vec having the rest (fcgl.js
    // marksHours()); pxPerUnit and vref: the pace (fcgl.js); want: how many
    // particles; mul: an extra fade (0 to 1).
    step({ v, dt, vec, olds = [], pxPerUnit, vref, want, mul = 1 }) {
      if (!(ox === ox)) {
        // The fixed point the trails are kept from: the middle of the grid,
        // so the positions keep their precision at the closest zoom.
        ox = merX(vec.lon0 + (vec.w - 1) * vec.d / 2); oy = merY(vec.lat1 - (vec.h - 1) * vec.d / 2);
      }
      o.dt = dt;
      const first = N === 0; ensure(Math.min(want, cap));
      const degPerPx = 360 / v.world, sec = dt / 1000, world = v.world;
      clock += dt;
      if (first) {
        // Every kept moment is in the past already: the first particles'
        // trails are traced back into them (trace()).
        fill = new Float32Array(N * R * 2); back.pxPerUnit = pxPerUnit; back.degPerPx = degPerPx;
        cur = R - 1; since = 0; pushed = false;
        for (let h = 0; h < R; h++) pushT[R - 1 - h] = clock - dt - h * TRAILS.pushMs;
      } else {
        since += dt; pushed = since >= TRAILS.pushMs;
        if (pushed) { since -= TRAILS.pushMs; if (since >= TRAILS.pushMs) since = 0; cur = (cur + 1) % R; pushT[cur] = clock - dt; }
      }
      const padX = (v.be - v.bw) * 0.05, padY = (v.bn - v.bs) * 0.05;
      const mixing = olds.some(o => o[1] > 0);
      count = 0; live = 0;
      for (let i = 0; i < N; i++) {
        let a = 0;
        if (die[i] > 0) {
          // Fading out where the forecast has no value: it stays where it is.
          die[i] -= dt;
          if (die[i] <= 0) { die[i] = 0; life[i] = 0; continue; }
          if (pushed) { col[2 * i] = merX(px[i]) - ox; col[2 * i + 1] = merY(py[i]) - oy; if (kept[i] < R) kept[i]++; }
          a = lastA[i] * die[i] / TRAILS.dieMs;
        } else {
          age[i] += dt;
          const out = px[i] < v.bw - padX || px[i] > v.be + padX || py[i] < v.bs - padY || py[i] > v.bn + padY;
          if (!(life[i] > 0) || age[i] > life[i] || out) { spawn(i, v, first, vec); if (!(life[i] > 0)) continue; }
          if (!blendInto(vec, px[i], py[i], s)) {
            if (lastA[i] > 0.003) { die[i] = TRAILS.dieMs; a = lastA[i]; } else { life[i] = 0; continue; }
          } else {
            let u = s[0], w = s[1], m = s[2];
            if (mixing) {
              // Each hour going out at its share where it has a value; the
              // hour shown has the rest.
              let k = 1, bu = 0, bw = 0, bm = 0;
              for (const [o, sh] of olds) if (sh > 0 && blendInto(o, px[i], py[i], sa)) { bu += sa[0] * sh; bw += sa[1] * sh; bm += sa[2] * sh; k -= sh; }
              u = bu + u * k; w = bw + w * k; m = bm + m * k;
            }
            // A streak that runs ashore fades out there (its tail stays on the water).
            if (age[i] < life[i] - 400 && !isWater(px[i], py[i])) age[i] = life[i] - 400;
            if (pushed) { col[2 * i] = merX(px[i]) - ox; col[2 * i + 1] = merY(py[i]) - oy; if (kept[i] < R) kept[i]++; }
            px[i] += u * pxPerUnit * sec * degPerPx;
            py[i] += w * pxPerUnit * sec * degPerPx * Math.cos(py[i] * Math.PI / 180);
            const fade = Math.min(1, age[i] / 500) * Math.min(1, (life[i] - age[i]) / 1000) * (0.4 + 0.6 * Math.min(1, m / vref));
            a = TRAILS.alpha * fade;
            // Shown in full only once its trail is a few pixels long (it has
            // moved that far since it started, and moves fast enough to draw
            // one that long), so a streak is never a little square.
            let len = Math.hypot(u, w) * pxPerUnit * TRAILS.showMs / 1000;
            if (kept[i] < R) len = Math.min(len, Math.hypot(merX(px[i]) - ox - sx[i], merY(py[i]) - oy - sy[i]) * world);
            const r = Math.min(1, len / TRAILS.moved); a *= r * r * (3 - 2 * r);
            lastA[i] = a;
          }
        }
        live++;
        const hx = merX(px[i]) - ox, hy = merY(py[i]) - oy;
        a *= mul;
        if (!(a > 0.003)) continue;
        const j = count * 8;
        inst[j] = hx; inst[j + 1] = hy; inst[j + 2] = sx[i]; inst[j + 3] = sy[i];
        inst[j + 4] = a; inst[j + 5] = kept[i]; inst[j + 6] = clock - born[i]; inst[j + 7] = i;
        count++;
      }
      // How old each kept column is, and how many reach back far enough.
      nh = R;
      for (let h = 0; h < R; h++) {
        const sl = (cur - h + R) % R, ag = clock - pushT[sl];
        if (ag >= TRAILS.showMs) { nh = h + 1; break; }
      }
      if (cur < 0) nh = 1;
      for (let sl = 0; sl < R; sl++) ages[sl] = Math.min(1e9, clock - pushT[sl]);
      return count;
    },
    // Draw the list made by step(). M: the map's matrix; uc: M times the
    // view's centre (cx, cy, in Mercator); wtex: the water picture.
    draw({ M, uc, cx, cy, wtex, wbox, dpr }) {
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, ringTex);
      if ((fill || pushed) && cur >= 0 && N > 0) {
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        if (fill) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, R, N, gl.RG, gl.FLOAT, fill, 0);
        else gl.texSubImage2D(gl.TEXTURE_2D, 0, cur, 0, 1, N, gl.RG, gl.FLOAT, col, 0);
        fill = null; pushed = false;
      }
      if (!count) return 0;
      gl.useProgram(made.prog); gl.bindVertexArray(made.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, instBuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, inst, 0, count * 8);
      gl.uniformMatrix4fv(loc.u_m, false, M); gl.uniform4fv(loc.u_c, uc);
      gl.uniform2f(loc.u_half, gl.drawingBufferWidth / 2, gl.drawingBufferHeight / 2);
      gl.uniform2f(loc.u_o, ox - cx, oy - cy); gl.uniform2f(loc.u_org, ox, oy);
      gl.uniform1fv(loc.u_age, ages); gl.uniform1i(loc.u_cur, Math.max(0, cur)); gl.uniform1i(loc.u_nh, nh);
      gl.uniform1f(loc.u_T, TRAILS.showMs); gl.uniform1f(loc.u_dpr, dpr);
      gl.uniform4fv(loc.u_wbox, wbox); gl.uniform3fv(loc.u_color, color);
      gl.uniform1i(loc.u_ring, 0);
      gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, wtex); gl.uniform1i(loc.u_w, 3); gl.uniform1f(loc.u_wo, wtex ? 1 : 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * (nh + 2), count);
      gl.bindVertexArray(null);
      // Once: an error in the first drawing means these streaks cannot be
      // drawn here (fcgl.js then draws the Standard way, in this same frame).
      if (!checked) { checked = true; const e = gl.getError(); if (e !== gl.NO_ERROR) throw new Error(`WebGL error ${e}`); }
      return count * (nh + 1);
    },
    // Every particle goes (a new layer, or an hour with no picture).
    kill() { for (let i = 0; i < N; i++) { life[i] = 0; die[i] = 0; } count = 0; live = 0; },
    // A smaller number (the first slow strike): the rest are kept as they are.
    get n() { return N; },
    get live() { return live; },
    get drawn() { return count; },
    // For the tests: up to `max` live particles as [index, lon, lat, age ms]
    // (none that are fading out at a square with no value).
    heads(max = 400) { const out = []; for (let i = 0; i < N && out.length < max; i++) if (life[i] > 0 && !(die[i] > 0)) out.push([i, px[i], py[i], age[i]]); return out; },
    free() { free(); N = 0; px = null; count = 0; live = 0; },
  };
}
