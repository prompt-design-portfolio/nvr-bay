// The Hot Map's forecast picture, drawn inside the map's own WebGL context as
// a MapLibre custom layer, so it pans and zooms with the map.
//
// Three things are drawn, each carrying one meaning:
//   - a colour wash: strength (wind speed, wave height, current speed). The
//     forecast grid is a texture; the wash is blended between grid squares
//     for display only. It never uses gold: gold is the fishing heat.
//   - near-white streaks: direction and relative speed. The particles live in
//     geographic coordinates and are never wiped when the map moves.
//   - sparse arrows: wave direction, and the still picture for phones that
//     ask for reduced motion or draw slowly.
// The numbers on the map are not drawn here; they are the grid's own values.
//
// The particles are advanced on the processor (a few hundred, with blended
// sampling) and drawn on the GPU. A fully GPU simulation needs float render
// targets, which older iPhones do not give reliably; a few hundred particles
// cost far less than the map's own drawing.

import { waterTexture, waterVersion, waterBox, isWater, GLSL_WATER, WBOX } from './watermask.js';
import { createHiStreaks, hiCount, blendInto, pulse, overAlpha, TRAILS } from './fctrails.js';

const merX = lon => (lon + 180) / 360;
const merY = lat => { const s = Math.sin(lat * Math.PI / 180); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); };

const WASH_VS = `
attribute vec2 a_pos; attribute vec2 a_uv;
uniform mat4 u_m; uniform vec4 u_c; varying vec2 v_uv;
void main() { v_uv = a_uv; gl_Position = u_c + u_m * vec4(a_pos, 0.0, 0.0); }`;
const WASH_FS = `
precision mediump float;
uniform sampler2D u_a; uniform sampler2D u_b; uniform sampler2D u_lut; uniform float u_mix; uniform float u_alpha;
uniform sampler2D u_w; uniform vec4 u_wt; uniform float u_wo;
varying vec2 v_uv;
void main() {
  // Water only: the land in the satellite picture is never coloured.
  float wm = 1.0;
  if (u_wo > 0.5) { vec2 q = v_uv * u_wt.xy + u_wt.zw; wm = (q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) ? 0.0 : texture2D(u_w, q).r; }
  if (wm < 0.05) discard;
  vec4 a = texture2D(u_a, v_uv); vec4 b = texture2D(u_b, v_uv);
  float va = a.a > 0.001 ? a.r / a.a : 0.0; float vb = b.a > 0.001 ? b.r / b.a : 0.0;
  float wa = (1.0 - u_mix) * a.a; float wb = u_mix * b.a; float w = wa + wb;
  if (w < 0.002) discard;
  float v = (va * wa + vb * wb) / w;
  vec4 c = texture2D(u_lut, vec2(clamp(v, 0.0, 1.0) * (255.0 / 256.0) + 0.5 / 256.0, 0.5));
  // Fade out towards the edges of the forecast grid, so the colour ends softly, not in a straight line.
  float edge = smoothstep(0.0, 0.06, v_uv.x) * smoothstep(0.0, 0.06, 1.0 - v_uv.x) * smoothstep(0.0, 0.06, v_uv.y) * smoothstep(0.0, 0.06, 1.0 - v_uv.y);
  gl_FragColor = c * smoothstep(0.3, 0.6, w) * u_alpha * smoothstep(0.2, 0.8, wm) * edge;
}`;
const SEG_VS = `
attribute vec2 a_corner; attribute vec4 a_seg; attribute vec4 a_tw;
uniform mat4 u_m; uniform vec4 u_c; uniform vec2 u_half; uniform vec2 u_center;
varying float v_a; varying float v_side; varying float v_w; varying vec2 v_q;
${GLSL_WATER}
void main() {
  // Where on the water picture this point of the streak is (red team P25).
  v_q = waterAt(llOfMerc(mix(a_seg.xy, a_seg.zw, a_corner.x) + u_center));
  vec4 c0 = u_c + u_m * vec4(a_seg.xy, 0.0, 0.0); vec4 c1 = u_c + u_m * vec4(a_seg.zw, 0.0, 0.0);
  vec2 s0 = c0.xy / c0.w * u_half; vec2 s1 = c1.xy / c1.w * u_half;
  vec2 d = s1 - s0; float len = length(d);
  vec2 dir = len > 0.0001 ? d / len : vec2(1.0, 0.0);
  vec2 n = vec2(-dir.y, dir.x);
  float t = a_corner.x; float w = mix(a_tw.z, a_tw.w, t) + 1.0;
  vec2 p = mix(s0, s1, t) + n * a_corner.y * w * 0.5;
  v_a = mix(a_tw.x, a_tw.y, t); v_side = a_corner.y; v_w = w;
  gl_Position = vec4(p / u_half, 0.0, 1.0);
}`;
const SEG_FS = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec3 u_color; varying float v_a; varying float v_side; varying float v_w; varying vec2 v_q;
uniform sampler2D u_w; uniform float u_wo;
void main() {
  // Water only: a streak or arrow stops at the shore.
  float wm = 1.0;
  if (u_wo > 0.5) wm = (v_q.x < 0.0 || v_q.x > 1.0 || v_q.y < 0.0 || v_q.y > 1.0) ? 0.0 : texture2D(u_w, v_q).r;
  if (wm < 0.05) discard;
  float e = 1.0 - smoothstep(1.0 - 2.0 / v_w, 1.0, abs(v_side));
  gl_FragColor = vec4(u_color, 1.0) * v_a * e * smoothstep(0.2, 0.8, wm);
}`;

const TRAIL = 14;          // points kept behind each particle's head
const TRAIL_MS = 85;       // time between kept points: about 1.2 s of travel
const STREAK = [0.95, 0.97, 0.98];

// Blended value of a vector frame at a position, or null off the grid or
// where the source has no value. For display only.
export function blend(vec, lon, lat) {
  const fx = (lon - vec.lon0) / vec.d, fy = (vec.lat1 - lat) / vec.d;
  if (fx < -0.5 || fy < -0.5 || fx > vec.w - 0.5 || fy > vec.h - 0.5) return null;
  const x0 = Math.max(0, Math.min(vec.w - 1, Math.floor(fx))), y0 = Math.max(0, Math.min(vec.h - 1, Math.floor(fy)));
  const x1 = Math.min(vec.w - 1, x0 + 1), y1 = Math.min(vec.h - 1, y0 + 1);
  const tx = Math.max(0, Math.min(1, fx - x0)), ty = Math.max(0, Math.min(1, fy - y0));
  const near = (ty < 0.5 ? y0 : y1) * vec.w + (tx < 0.5 ? x0 : x1);
  if (Number.isNaN(vec.m[near])) return null;
  let u = 0, v = 0, m = 0, wsum = 0;
  const add = (i, wt) => { if (!Number.isNaN(vec.m[i])) { u += vec.u[i] * wt; v += vec.v[i] * wt; m += vec.m[i] * wt; wsum += wt; } };
  add(y0 * vec.w + x0, (1 - tx) * (1 - ty)); add(y0 * vec.w + x1, tx * (1 - ty)); add(y1 * vec.w + x0, (1 - tx) * ty); add(y1 * vec.w + x1, tx * ty);
  if (wsum < 0.01) return null;
  return [u / wsum, v / wsum, m / wsum];
}

// fx(flag) says whether a High-tier visual is on (quality.js FLAGS); it is
// asked again at each frame, so a step down to Standard takes effect at once.
export function createFcGl({ getMap, canRun, onSlow, fx = () => false, reducedNow = () => false, onSlowHigh = () => false }) {
  let gl = null, ok = true, inst = null, vao = null;
  let washP = null, segP = null, cornerBuf = null, segBuf = null, lutTex = null;
  // The water texture of the group shown, shared with the heat layer
  // (watermask.js owns it: never deleted here). Null until the picture has
  // arrived; until then nothing is drawn, as the colour must stay on the
  // water (Stage 3 review, 20 Dec 2026; it used to be drawn unmasked).
  const water = () => waterTexture(gl);
  let cfg = null;                     // the layer shown: { name, vmax, colors, stops, floor, mode }
  let mesh = null;                    // wash mesh for cfg's grid
  const texOf = new Map();            // frame key -> texture
  let A = null, B = null, mix = 0, mixT0 = 0;   // frames blending from A to B
  let vec = null;                     // the frame the particles follow
  let still = false, raf = null, lastT = 0, simT = 0, sinceTrail = 0;
  let N = 0, px = null, py = null, tx = null, ty = null, age = null, life = null, spd = null;
  let segData = new Float32Array(0), vref = 1, vrefTo = 1, slow = 0;
  const frameMs = [], cpuMs = []; let drawn = 0, lastCount = 0, hold = false;
  const MIX_MS = 420;
  // ---- High only (quality.js 'streaks' and 'marks'; Stage 4) ----
  // hi: the streaks drawn on the graphics chip (fctrails.js), made the first
  // time they are needed; hiOff: why they are not used for the rest of the
  // visit ('failed', or 'slow' when the page could not step down).
  let isGl2 = false, hi = null, hiOff = null, hiSlow = 0, vrefSnap = true, drewGpu = false, lastMoving = null;
  // Arrow fades: the spacing shown and the one before it, when that changed;
  // when the layer went still, and what was moving then.
  let latNow = 0, latPrev = 0, latT0 = -1e9, stillT0 = -1e9, stillFrom = null, fadesStarted = 0, fadeB = null;
  const FADE = { lattice: 250, still: 400 };
  const bs = [0, 0, 0];

  function program(vs, fs) {
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const loc = {}; for (const m of (vs + fs).matchAll(/(uniform|attribute)\s+\w+\s+(\w+)/g)) loc[m[2]] = m[1] === 'uniform' ? gl.getUniformLocation(p, m[2]) : gl.getAttribLocation(p, m[2]);
    return { p, loc };
  }
  function texture(w, h, bytes, filter) {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  // The strength of one hour as a texture: value in red, "has a value" in
  // alpha, both multiplied so blending between squares stays correct at the
  // edge of the data.
  function fieldTex(fr) {
    const key = `${fr.name}/${fr.k}`; let t = texOf.get(key); if (t) return t;
    const src = fr[cfg.field], n = fr.w * fr.h, bytes = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) { const v = src[i]; if (Number.isNaN(v)) continue; bytes[i * 4] = Math.max(0, Math.min(255, Math.round(v / cfg.vmax * 255))); bytes[i * 4 + 3] = 255; }
    t = texture(fr.w, fr.h, bytes, gl.LINEAR); texOf.set(key, t); return t;
  }
  function buildLut() {
    const bytes = new Uint8Array(256 * 4), { colors, stops } = cfg;
    for (let i = 0; i < 256; i++) {
      const v = i / 255 * cfg.vmax; let k = 0; while (k < stops.length - 1 && v > stops[k + 1]) k++;
      const a = colors[k], b = colors[Math.min(colors.length - 1, k + 1)];
      const t = k >= stops.length - 1 ? 1 : Math.max(0, Math.min(1, (v - stops[k]) / (stops[k + 1] - stops[k])));
      for (let c = 0; c < 3; c++) bytes[i * 4 + c] = Math.round(a[c] + (b[c] - a[c]) * t);
      bytes[i * 4 + 3] = 255;
    }
    if (lutTex) gl.deleteTexture(lutTex);
    lutTex = texture(256, 1, bytes, gl.LINEAR);
  }
  // A strip mesh over the grid, in rows of equal latitude so the picture
  // sits true on the Mercator map. Positions are relative to the grid's
  // centre, to keep precision when zoomed far in.
  function buildMesh(fr) {
    const g = cfg.grid, d = g.step * cfg.stride, ROWS = 24;
    const lonA = g.lon0 - d / 2, lonB = g.lon0 + (fr.w - 0.5) * d, latA = g.lat1 + d / 2, latB = g.lat1 - (fr.h - 0.5) * d;
    const cx = merX((lonA + lonB) / 2), cy = merY((latA + latB) / 2), out = [];
    for (let r = 0; r <= ROWS; r++) { const t = r / ROWS, y = merY(latA + (latB - latA) * t) - cy; out.push(merX(lonA) - cx, y, 0, t, merX(lonB) - cx, y, 1, t); }
    const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(out), gl.STATIC_DRAW);
    if (mesh) gl.deleteBuffer(mesh.buf);
    // The mesh's corner-to-corner texture position, carried over to the water picture.
    const W = waterBox(), wx = (W.lon1 - W.lon0), wy = (W.lat1 - W.lat0);
    const wt = [(lonB - lonA) / wx, (latA - latB) / wy, (lonA - W.lon0) / wx, (W.lat1 - latA) / wy];
    mesh = { buf, n: (ROWS + 1) * 2, cx, cy, wt, key: `${cfg.name}/${fr.w}x${fr.h}/${waterVersion()}` };
  }

  const layer = {
    id: 'fc-gl', type: 'custom', renderingMode: '2d',
    onAdd(map, context) {
      gl = context;
      if (hi) { hi.free(); hi = null; }
      isGl2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
      try {
        const gl2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
        const ia = gl2 ? null : gl.getExtension('ANGLE_instanced_arrays'), va = gl2 ? null : gl.getExtension('OES_vertex_array_object');
        if (gl2) inst = { div: (l, n) => gl.vertexAttribDivisor(l, n), draw: (m, f, c, n) => gl.drawArraysInstanced(m, f, c, n), mk: () => gl.createVertexArray(), bind: v => gl.bindVertexArray(v) };
        else if (ia && va) inst = { div: (l, n) => ia.vertexAttribDivisorANGLE(l, n), draw: (m, f, c, n) => ia.drawArraysInstancedANGLE(m, f, c, n), mk: () => va.createVertexArrayOES(), bind: v => va.bindVertexArrayOES(v) };
        washP = program(WASH_VS, WASH_FS); segP = program(SEG_VS, SEG_FS);
        cornerBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, cornerBuf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, -1, 1, -1, 0, 1, 1, 1]), gl.STATIC_DRAW);
        segBuf = gl.createBuffer();
        if (inst) vao = { wash: inst.mk(), seg: inst.mk() };
      } catch (e) { ok = false; console.warn('forecast layer:', e.message); }
      texOf.clear(); mesh = null; lutTex = null;
    },
    onRemove() { if (hi) { hi.free(); hi = null; } gl = null; texOf.clear(); mesh = null; lutTex = null; },
    render(_gl, args) {
      if (!ok || !cfg || !B || !water()) return;
      const map = getMap(), M = args?.defaultProjectionData?.mainMatrix || args?.modelViewProjectionMatrix || args;
      if (!M || M.length !== 16) return;
      const now = performance.now();
      if (lastT && now - lastT < 1000) { frameMs.push(now - lastT); if (frameMs.length > 120) frameMs.shift(); }
      const dt = lastT ? Math.min(60, now - lastT) : 16; lastT = now; drawn++;
      if (A !== B) { mix = Math.min(1, (now - mixT0) / MIX_MS); if (mix >= 1) { A = B; mix = 0; } }
      const at = (x, y) => [M[0] * x + M[4] * y + M[12], M[1] * x + M[5] * y + M[13], M[2] * x + M[6] * y + M[14], M[3] * x + M[7] * y + M[15]];
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.disable(gl.DEPTH_TEST); gl.disable(gl.STENCIL_TEST); gl.disable(gl.CULL_FACE);

      // ---- the wash ----
      if (!lutTex) buildLut();
      if (!mesh || mesh.key !== `${cfg.name}/${B.w}x${B.h}/${waterVersion()}`) buildMesh(B);
      const ta = fieldTex(A), tb = fieldTex(B);
      gl.useProgram(washP.p);
      if (vao) inst.bind(vao.wash);
      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.buf);
      gl.enableVertexAttribArray(washP.loc.a_pos); gl.vertexAttribPointer(washP.loc.a_pos, 2, gl.FLOAT, false, 16, 0);
      gl.enableVertexAttribArray(washP.loc.a_uv); gl.vertexAttribPointer(washP.loc.a_uv, 2, gl.FLOAT, false, 16, 8);
      gl.uniformMatrix4fv(washP.loc.u_m, false, M); gl.uniform4fv(washP.loc.u_c, at(mesh.cx, mesh.cy));
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, ta); gl.uniform1i(washP.loc.u_a, 0);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, tb); gl.uniform1i(washP.loc.u_b, 1);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, lutTex); gl.uniform1i(washP.loc.u_lut, 2);
      gl.uniform1f(washP.loc.u_mix, mix); gl.uniform1f(washP.loc.u_alpha, cfg.alpha);
      const wtex = water();
      gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, wtex); gl.uniform1i(washP.loc.u_w, 3);
      gl.uniform4fv(washP.loc.u_wt, mesh.wt); gl.uniform1f(washP.loc.u_wo, wtex ? 1 : 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, mesh.n);
      gl.activeTexture(gl.TEXTURE0);

      // ---- streaks or arrows ----
      if (inst && vec && !highMarks(map, M, at, now, dt, wtex)) {
        const c = map.getCenter(), cx = merX(c.lng), cy = merY(c.lat);
        const moving = !still && cfg.mode === 'streaks';
        const count = moving ? streaks(map, dt, cx, cy) : arrows(map, now, cx, cy);
        lastCount = count;
        if (count) {
          gl.useProgram(segP.p); inst.bind(vao.seg);
          gl.bindBuffer(gl.ARRAY_BUFFER, cornerBuf);
          gl.enableVertexAttribArray(segP.loc.a_corner); gl.vertexAttribPointer(segP.loc.a_corner, 2, gl.FLOAT, false, 0, 0); inst.div(segP.loc.a_corner, 0);
          gl.bindBuffer(gl.ARRAY_BUFFER, segBuf); gl.bufferData(gl.ARRAY_BUFFER, segData.subarray(0, count * 8), gl.DYNAMIC_DRAW);
          gl.enableVertexAttribArray(segP.loc.a_seg); gl.vertexAttribPointer(segP.loc.a_seg, 4, gl.FLOAT, false, 32, 0); inst.div(segP.loc.a_seg, 1);
          gl.enableVertexAttribArray(segP.loc.a_tw); gl.vertexAttribPointer(segP.loc.a_tw, 4, gl.FLOAT, false, 32, 16); inst.div(segP.loc.a_tw, 1);
          gl.uniformMatrix4fv(segP.loc.u_m, false, M); gl.uniform4fv(segP.loc.u_c, at(cx, cy));
          gl.uniform2f(segP.loc.u_half, gl.drawingBufferWidth / 2, gl.drawingBufferHeight / 2);
          gl.uniform3fv(segP.loc.u_color, STREAK);
          gl.uniform2f(segP.loc.u_center, cx, cy); gl.uniform4fv(segP.loc.u_wbox, WBOX);
          gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, wtex); gl.uniform1i(segP.loc.u_w, 3); gl.uniform1f(segP.loc.u_wo, wtex ? 1 : 0);
          gl.activeTexture(gl.TEXTURE0);
          inst.draw(gl.TRIANGLE_STRIP, 0, 4, count);
        }
      }
      // What moved in this frame, for a fade to still arrows (High).
      lastMoving = inst && vec && !still ? (cfg.mode === 'streaks' ? (drewGpu ? 'gpu' : 'cpu') : 'waves') : null;
      if (vao) inst.bind(null);
      cpuMs.push(performance.now() - now); if (cpuMs.length > 120) cpuMs.shift();
      watchSpeed();
    },
  };

  // The view in the terms the particles need.
  function viewOf(map) {
    // The size MapLibre last gave the canvas (its style), not read from the
    // page: a read there forced a layout on every frame (Stage 3).
    const c = map.getCanvas(), W = parseFloat(c.style.width) || c.clientWidth, H = parseFloat(c.style.height) || c.clientHeight, b = map.getBounds();
    const world = 512 * 2 ** map.getZoom(), g = cfg.grid, d = g.step * cfg.stride;
    const w = Math.max(b.getWest(), g.lon0), e = Math.min(b.getEast(), g.lon0 + (vec.w - 1) * d);
    const s = Math.max(b.getSouth(), g.lat1 - (vec.h - 1) * d), n = Math.min(b.getNorth(), g.lat1);
    return { W, H, world, w, e, s, n, bw: b.getWest(), be: b.getEast(), bs: b.getSouth(), bn: b.getNorth(), dpr: Math.min(2, devicePixelRatio || 1) };
  }
  // The pace: the fastest value in view crosses the screen in about 5 s.
  function pace(v) {
    let top = 0; const { u, m, w, lon0, lat1, d } = vec;
    for (let i = 0; i < m.length; i++) { const x = m[i]; if (!(x > top)) continue; const lon = lon0 + (i % w) * d, lat = lat1 - Math.floor(i / w) * d; if (lon >= v.w && lon <= v.e && lat >= v.s && lat <= v.n) top = x; }
    vrefTo = Math.max(cfg.floor, top); void u;
  }
  function ensure(n) {
    if (n === N) return;
    const keep = Math.min(N, n), cp = (old, len, k = 1) => { const a = new Float64Array(len * k); if (old) a.set(old.subarray(0, keep * k)); return a; };
    px = cp(px, n); py = cp(py, n); age = cp(age, n); life = cp(life, n); spd = cp(spd, n); tx = cp(tx, n, TRAIL); ty = cp(ty, n, TRAIL);
    for (let i = keep; i < n; i++) life[i] = 0;
    N = n;
  }
  function spawn(i, v, young) {
    for (let tries = 0; tries < 12; tries++) {
      const lon = v.w + Math.random() * (v.e - v.w), lat = v.s + Math.random() * (v.n - v.s);
      if (!blend(vec, lon, lat) || !isWater(lon, lat)) continue;
      px[i] = lon; py[i] = lat; life[i] = 4000 + Math.random() * 3000; age[i] = young ? Math.random() * life[i] * 0.6 : 0;
      const mx = merX(lon), my = merY(lat); for (let k = 0; k < TRAIL; k++) { tx[i * TRAIL + k] = mx; ty[i * TRAIL + k] = my; }
      return;
    }
    life[i] = 0;
  }
  function streaks(map, dt, cx, cy) {
    const v = viewOf(map); if (!(v.e > v.w && v.n > v.s)) return 0;
    if (!simT) pace(v);
    vref += (vrefTo - vref) * Math.min(1, dt / 400);
    const want = Math.max(90, Math.min(slow ? 180 : 420, Math.round(v.W * v.H / 1500)));
    const first = N === 0; ensure(want);
    const pxPerUnit = Math.min(160, v.W / 5) / vref;         // screen px a second for one unit
    const degPerPx = 360 / v.world, sec = dt / 1000;
    sinceTrail += dt; const push = sinceTrail >= TRAIL_MS; if (push) sinceTrail = 0;
    simT += dt;
    if (segData.length < N * TRAIL * 8) segData = new Float32Array(N * TRAIL * 8);
    const padX = (v.be - v.bw) * 0.05, padY = (v.bn - v.bs) * 0.05; let n = 0;
    for (let i = 0; i < N; i++) {
      age[i] += dt;
      const out = px[i] < v.bw - padX || px[i] > v.be + padX || py[i] < v.bs - padY || py[i] > v.bn + padY;
      if (!(life[i] > 0) || age[i] > life[i] || out) { spawn(i, v, first); if (!(life[i] > 0)) continue; }
      const s = blend(vec, px[i], py[i]);
      if (!s) { life[i] = 0; continue; }
      spd[i] = s[2];
      // A streak that runs ashore fades out there (its tail stays on the water).
      if (age[i] < life[i] - 400 && !isWater(px[i], py[i])) age[i] = life[i] - 400;
      const o = i * TRAIL;
      if (push) { tx.copyWithin(o + 1, o, o + TRAIL - 1); ty.copyWithin(o + 1, o, o + TRAIL - 1); tx[o] = merX(px[i]); ty[o] = merY(py[i]); }
      px[i] += s[0] * pxPerUnit * sec * degPerPx;
      py[i] += s[1] * pxPerUnit * sec * degPerPx * Math.cos(py[i] * Math.PI / 180);
      // Fade in over half a second and out over the last second; calmer
      // water draws fainter.
      const fade = Math.min(1, age[i] / 500) * Math.min(1, (life[i] - age[i]) / 1000) * (0.4 + 0.6 * Math.min(1, s[2] / vref));
      let ax = merX(px[i]) - cx, ay = merY(py[i]) - cy;
      for (let k = 0; k < TRAIL; k++) {
        const bx = tx[o + k] - cx, by = ty[o + k] - cy, t0 = 1 - k / TRAIL, t1 = 1 - (k + 1) / TRAIL, j = n * 8;
        segData[j] = ax; segData[j + 1] = ay; segData[j + 2] = bx; segData[j + 3] = by;
        segData[j + 4] = 0.9 * fade * t0 * Math.sqrt(t0); segData[j + 5] = 0.9 * fade * t1 * Math.sqrt(t1);
        segData[j + 6] = (0.5 + 1.4 * t0) * v.dpr; segData[j + 7] = (0.5 + 1.4 * t1) * v.dpr;
        ax = bx; ay = by; n++;
      }
    }
    return n;
  }
  // Arrows on a lattice fixed to the water, so they do not swim when the map
  // moves. Moving (waves): each slides a little along its direction, in
  // step with its neighbours, so fronts appear to travel.
  function arrows(map, now, cx, cy) {
    const v = viewOf(map); if (!(v.e > v.w && v.n > v.s)) return 0;
    const degPerPx = 360 / v.world, base = cfg.grid.step * cfg.stride;
    const step = base * 2 ** Math.round(Math.log2(Math.max(1e-6, 58 * degPerPx / base)));
    const stepLat = step * 0.78, move = !still && cfg.mode === 'arrows';
    const need = (Math.ceil((v.e - v.w) / step) + 2) * (Math.ceil((v.n - v.s) / stepLat) + 2) * 3 * 8;
    if (segData.length < need) segData = new Float32Array(need);
    let n = 0; const wpx = 1 / v.world;
    const seg = (x0, y0, x1, y1, a, w0, w1) => { const j = n * 8; segData[j] = x0; segData[j + 1] = y0; segData[j + 2] = x1; segData[j + 3] = y1; segData[j + 4] = a; segData[j + 5] = a; segData[j + 6] = w0 * v.dpr; segData[j + 7] = w1 * v.dpr; n++; };
    const g = cfg.grid;
    for (let lat = g.lat1 - Math.ceil((g.lat1 - v.n) / stepLat) * stepLat; lat >= v.s; lat -= stepLat) {
      for (let lon = g.lon0 + Math.ceil((v.w - g.lon0) / step) * step; lon <= v.e; lon += step) {
        const s = blend(vec, lon, lat); if (!s || !isWater(lon, lat)) continue;
        const len = Math.hypot(s[0], s[1]); if (!(len > 0)) continue;
        const ux = s[0] / len, uy = -s[1] / len;         // screen direction: north is up
        const L = 9 + 7 * Math.min(1, s[2] / cfg.vmax * 1.6);
        let mx = merX(lon) - cx, my = merY(lat) - cy, a = 0.9;
        if (move) {
          const along = (merX(lon) * ux + merY(lat) * uy) * v.world;
          const ph = ((now / 3400 - along / 190) % 1 + 1) % 1;
          a = 0.3 + 0.65 * Math.sin(Math.PI * ph) ** 2; mx += ux * (ph - 0.5) * 12 * wpx; my += uy * (ph - 0.5) * 12 * wpx;
        }
        const tipx = mx + ux * L * wpx, tipy = my + uy * L * wpx;
        seg(mx - ux * L * wpx, my - uy * L * wpx, tipx, tipy, a, 1.2, 2);
        const hx = 7 * wpx, c = -0.82, sn = 0.57;
        seg(tipx, tipy, tipx + (ux * c - uy * sn) * hx, tipy + (uy * c + ux * sn) * hx, a, 2, 1.4);
        seg(tipx, tipy, tipx + (ux * c + uy * sn) * hx, tipy + (uy * c - ux * sn) * hx, a, 2, 1.4);
      }
    }
    return n;
  }
  // Under 20 frames a second for 3 seconds: fewer streaks, then still.
  function watchSpeed() {
    if (hold || still || !running() || frameMs.length < 90) return;
    const recent = frameMs.slice(-90), avg = recent.reduce((a, b) => a + b, 0) / 90;
    if (avg > 50) { frameMs.length = 0; if (drewGpu && hiStrike()) return; slow++; if (slow >= 2) onSlow?.(); }
  }

  // ---------- High only (Stage 4): on Standard none of this draws ----------
  // The marks the High way: the streaks drawn on the graphics chip, and
  // arrows that fade rather than pop. False when this frame's marks are to be
  // drawn the Standard way (Standard, reduced motion, WebGL 1, a failure).
  function highMarks(map, M, at, now, dt, wtex) {
    drewGpu = false;
    if (hi && !fx('streaks')) dropHi();   // stepped down since the last frame
    const moving = !still && cfg.mode === 'streaks';
    if (moving && !hiReady()) return false;
    const fxMarks = fx('marks') && !reducedNow();
    if (!moving && !fxMarks) return false;
    const c = map.getCenter(), cx = merX(c.lng), cy = merY(c.lat);
    if (moving) {
      try { lastCount = hiDraw(map, M, at, dt, cx, cy, wtex, 1); drewGpu = true; return true; } catch (e) { hiFailed(e); return false; }
    }
    // Still arrows, or moving wave arrows; during a fade to still, what was
    // moving fades out under them.
    let n = 0;
    const g = stillFrom ? ease((now - stillT0) / FADE.still) : 1;
    if (g >= 1) stillFrom = null;
    if (stillFrom === 'gpu' && hi) {
      try { n += hiDraw(map, M, at, dt, cx, cy, wtex, 1 - g); } catch (e) { hiFailed(e); }
    } else if (stillFrom === 'cpu') {
      const k = streaks(map, dt, cx, cy);
      for (let j = 0; j < k; j++) { segData[j * 8 + 4] *= 1 - g; segData[j * 8 + 5] *= 1 - g; }
      if (k) segDraw(k, M, at, cx, cy, wtex);
      n += k;
    }
    const k = arrowsFx(map, now, cx, cy, stillFrom === 'gpu' || stillFrom === 'cpu' ? g : 1, stillFrom === 'waves' ? g : 1);
    if (k) segDraw(k, M, at, cx, cy, wtex);
    lastCount = n + k;
    return true;
  }
  const ease = x => { const t = Math.max(0, Math.min(1, x)); return t * t * (3 - 2 * t); };
  function fading() { const t = performance.now(); return t - latT0 < FADE.lattice || (!!stillFrom && t - stillT0 < FADE.still); }
  function hiReady() {
    if (hi) return true;
    if (hiOff || !isGl2 || !gl || !fx('streaks')) return false;
    try { hi = createHiStreaks(gl, { color: STREAK }); hiSlow = 0; vrefSnap = true; return true; } catch (e) { hiOff = 'failed'; console.warn('forecast streaks:', e.message); return false; }
  }
  function hiFailed(e) { console.warn('forecast streaks:', e.message); hiOff = 'failed'; dropHi(); }
  // The High streaks go; the Standard ones start afresh, already under way
  // (as on the first fill of a visit), so the map is never empty.
  function dropHi() {
    if (!hi) return;
    try { hi.free(); } catch { /* the context was lost: nothing to give back */ }
    hi = null; hiSlow = 0; drewGpu = false;
    N = 0; slow = 0; frameMs.length = 0;
  }
  // As streaks(), on the graphics chip: the same pace and speed scale; the
  // pace starts at its target; across an hour the flow follows the wash's mix.
  function hiDraw(map, M, at, dt, cx, cy, wtex, mul) {
    const v = viewOf(map); if (!(v.e > v.w && v.n > v.s)) return 0;
    if (!simT) pace(v);
    if (vrefSnap) { vref = vrefTo; vrefSnap = false; }
    vref += (vrefTo - vref) * Math.min(1, dt / 400);
    simT += dt;
    const blending = !!(A && B && A !== B && A.vec);
    hi.step({ v, dt, vec, vecA: blending ? A.vec : null, k: blending ? mix : 1, pxPerUnit: Math.min(160, v.W / 5) / vref, vref, want: hiCount(v.W, v.H, hiSlow > 0), mul });
    return hi.draw({ M, uc: at(cx, cy), cx, cy, wtex, wbox: WBOX, dpr: v.dpr });
  }
  // A slow strike while the High streaks were drawn: the first halves them;
  // the second asks the page to step down to Standard. Where it cannot (the
  // tier is fixed in the address), the Standard streaks carry on from today's
  // first strike (fewer streaks; the next strike makes them still). The page
  // is asked once this frame is drawn: a step down changes the map's style.
  let asking = false;
  function hiStrike() {
    if (!hiSlow) { hiSlow = 1; return true; }
    if (asking) return true;
    asking = true;
    setTimeout(() => {
      asking = false;
      if (!hi) return;
      const down = onSlowHigh('slow-streaks');
      dropHi();
      if (!down) { hiOff = 'slow'; slow = 1; }
      kick();
    }, 0);
    return true;
  }
  // Segments in segData, drawn as the Standard marks are.
  function segDraw(count, M, at, cx, cy, wtex) {
    gl.useProgram(segP.p); inst.bind(vao.seg);
    gl.bindBuffer(gl.ARRAY_BUFFER, cornerBuf);
    gl.enableVertexAttribArray(segP.loc.a_corner); gl.vertexAttribPointer(segP.loc.a_corner, 2, gl.FLOAT, false, 0, 0); inst.div(segP.loc.a_corner, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, segBuf); gl.bufferData(gl.ARRAY_BUFFER, segData.subarray(0, count * 8), gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(segP.loc.a_seg); gl.vertexAttribPointer(segP.loc.a_seg, 4, gl.FLOAT, false, 32, 0); inst.div(segP.loc.a_seg, 1);
    gl.enableVertexAttribArray(segP.loc.a_tw); gl.vertexAttribPointer(segP.loc.a_tw, 4, gl.FLOAT, false, 32, 16); inst.div(segP.loc.a_tw, 1);
    gl.uniformMatrix4fv(segP.loc.u_m, false, M); gl.uniform4fv(segP.loc.u_c, at(cx, cy));
    gl.uniform2f(segP.loc.u_half, gl.drawingBufferWidth / 2, gl.drawingBufferHeight / 2);
    gl.uniform3fv(segP.loc.u_color, STREAK);
    gl.uniform2f(segP.loc.u_center, cx, cy); gl.uniform4fv(segP.loc.u_wbox, WBOX);
    gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, wtex); gl.uniform1i(segP.loc.u_w, 3); gl.uniform1f(segP.loc.u_wo, wtex ? 1 : 0);
    gl.activeTexture(gl.TEXTURE0);
    inst.draw(gl.TRIANGLE_STRIP, 0, 4, count);
  }
  // arrows(), with fades: the old hour's arrows give way to the new hour's
  // over the wash's blend; when the spacing changes with the zoom, one
  // spacing fades into the other; moving wave arrows are dark as they jump
  // back; and moving arrows fade into still ones. Only the brightness
  // changes: places, shapes, sizes, widths and colour are arrows()'s own.
  // w: the weight of all the arrows (below 1 while streaks fade out over
  // them); g: how far moving wave arrows have faded into still ones.
  function arrowsFx(map, now, cx, cy, w = 1, g = 1) {
    const v = viewOf(map); if (!(v.e > v.w && v.n > v.s)) return 0;
    const degPerPx = 360 / v.world, base = cfg.grid.step * cfg.stride;
    const step = base * 2 ** Math.round(Math.log2(Math.max(1e-6, 58 * degPerPx / base)));
    if (!latNow) { latNow = step; latT0 = -1e9; } else if (step !== latNow) {
      // Back to the spacing it was leaving: the fade turns round where it is.
      const f = ease((now - latT0) / FADE.lattice);
      latT0 = step === latPrev && f < 1 ? now - (1 - f) * FADE.lattice : now;
      latPrev = latNow; latNow = step; fadesStarted++; kick();
    }
    const f = ease((now - latT0) / FADE.lattice);
    const hours = A && B && A !== B && A.vec ? [[A.vec, 1 - mix], [vec, mix]] : [[vec, 1]];
    if (hours.length > 1 && fadeB !== B) { fadeB = B; fadesStarted++; }
    const steps = f < 1 ? [[latPrev, 1 - f], [latNow, f]] : [[latNow, 1]];
    const moves = !still ? [[true, 1]] : g < 1 ? [[true, 1 - g], [false, g]] : [[false, 1]];
    const fine = Math.min(latNow, f < 1 ? latPrev : latNow);
    const need = (Math.ceil((v.e - v.w) / fine) + 2) * (Math.ceil((v.n - v.s) / (fine * 0.78)) + 2) * 3 * 8 * hours.length * steps.length * moves.length;
    if (segData.length < need) segData = new Float32Array(need);
    let n = 0, before = 0;
    for (const [mv, wm] of moves) for (const [vx, wh] of hours) for (const [st, ws] of steps) {
      const ww = wm * wh * ws * w;
      if (ww > 0.002) n = lattice(v, vx, st, mv, now, cx, cy, ww, before, n);
      before += ww;
    }
    return n;
  }
  // One set of arrows (arrows()'s loop) at weight ww, after sets weighing `before`.
  function lattice(v, vx, step, move, now, cx, cy, ww, before, n) {
    const stepLat = step * 0.78, wpx = 1 / v.world, g = cfg.grid;
    const seg = (x0, y0, x1, y1, a, w0, w1) => { const j = n * 8; segData[j] = x0; segData[j + 1] = y0; segData[j + 2] = x1; segData[j + 3] = y1; segData[j + 4] = a; segData[j + 5] = a; segData[j + 6] = w0 * v.dpr; segData[j + 7] = w1 * v.dpr; n++; };
    for (let lat = g.lat1 - Math.ceil((g.lat1 - v.n) / stepLat) * stepLat; lat >= v.s; lat -= stepLat) {
      for (let lon = g.lon0 + Math.ceil((v.w - g.lon0) / step) * step; lon <= v.e; lon += step) {
        if (!blendInto(vx, lon, lat, bs) || !isWater(lon, lat)) continue;
        const len = Math.hypot(bs[0], bs[1]); if (!(len > 0)) continue;
        const ux = bs[0] / len, uy = -bs[1] / len;
        const L = 9 + 7 * Math.min(1, bs[2] / cfg.vmax * 1.6);
        let mx = merX(lon) - cx, my = merY(lat) - cy, a = 0.9;
        if (move) {
          const along = (merX(lon) * ux + merY(lat) * uy) * v.world;
          const ph = ((now / 3400 - along / 190) % 1 + 1) % 1;
          a = pulse(ph); mx += ux * (ph - 0.5) * 12 * wpx; my += uy * (ph - 0.5) * 12 * wpx;
        }
        a = overAlpha(a, ww, before); if (!(a > 0.003)) continue;
        const tipx = mx + ux * L * wpx, tipy = my + uy * L * wpx;
        seg(mx - ux * L * wpx, my - uy * L * wpx, tipx, tipy, a, 1.2, 2);
        const hx = 7 * wpx, c = -0.82, sn = 0.57;
        seg(tipx, tipy, tipx + (ux * c - uy * sn) * hx, tipy + (uy * c + ux * sn) * hx, a, 2, 1.4);
        seg(tipx, tipy, tipx + (ux * c + uy * sn) * hx, tipy + (uy * c - ux * sn) * hx, a, 2, 1.4);
      }
    }
    return n;
  }
  // For the tests and the measuring tools: which way the streaks were drawn
  // ('gpu' on High, else 'cpu'), how many particles are alive, how far back
  // a trail reaches (ms), the arrow fades started, a sum of the arrows last
  // drawn (to compare two drawings), and heads(): the particles' places and
  // ages, asked for only by the tests (a function, so it is not copied into
  // the measuring tools' records).
  function highStats() {
    let live = 0; if (!drewGpu && life) for (let i = 0; i < N; i++) if (life[i] > 0) live++;
    let sum = 0; if (!drewGpu) for (let j = 0; j < lastCount * 8 && j < segData.length; j++) sum += segData[j];
    const heads = () => {
      if (drewGpu && hi) return hi.heads();
      const out = []; if (px) for (let i = 0; i < N && out.length < 400; i++) if (life[i] > 0) out.push([i, px[i], py[i], age[i]]);
      return out;
    };
    return { path: drewGpu ? 'gpu' : 'cpu', live: drewGpu && hi ? hi.live : live, trail: drewGpu ? TRAILS.showMs : TRAIL * TRAIL_MS,
      held: !!hi, hiSlow, hiOff, slow, fades: fadesStarted, sum, heads };
  }

  const transitioning = () => A && B && A !== B;
  const running = () => !!(cfg && B && canRun() && !document.hidden && (!still || transitioning() || fading()));
  // The layer asks the map to redraw about 30 times a second: enough for
  // smooth streaks, and half the work of redrawing on every screen refresh.
  // While a finger moves the map, the map redraws itself and the layer
  // draws with it.
  let lastAsk = 0;
  function loop(t) {
    raf = null;
    const map = getMap();
    if (!map || !running()) { lastT = 0; return; }
    if (!(t - lastAsk < 30)) { lastAsk = t; map.triggerRepaint(); }
    raf = requestAnimationFrame(loop);
  }
  const kick = () => { const map = getMap(); if (!map) return; map.triggerRepaint(); if (!raf && running()) raf = requestAnimationFrame(loop); };

  return {
    layer,
    supported: () => ok,
    canDrawMarks: () => ok && !!inst,
    // Start showing a layer. Old textures are dropped with the old layer.
    setLayer(c) {
      if (gl) { for (const t of texOf.values()) gl.deleteTexture(t); if (lutTex) gl.deleteTexture(lutTex); }
      texOf.clear(); lutTex = null; cfg = c; A = B = null; vec = null; mix = 0; simT = 0; slow = 0; frameMs.length = 0;
      if (px) for (let i = 0; i < N; i++) life[i] = 0;
      // High: the streaks go with the old layer, and the pace starts true.
      vrefSnap = true; hiSlow = 0; drewGpu = false; latNow = latPrev = 0; latT0 = stillT0 = -1e9; stillFrom = lastMoving = fadeB = null;
      if (hi) { if (c) hi.kill(); else { hi.free(); hi = null; } }
      kick();
    },
    // Show an hour. The picture blends from the hour on screen to this one;
    // nothing is cleared in between.
    setFrame(fr, v) {
      if (!cfg || fr.name !== cfg.name) return;
      if (!B) { A = B = fr; mix = 0; } else if (fr !== B) { if (A !== B && mix > 0.5) A = B; B = fr; mix = 0; mixT0 = performance.now(); }
      vec = v; simT = 0;
      kick();
    },
    setStill(on) {
      // High: a layer that goes still fades from what was moving to the still arrows.
      if (!on) stillFrom = null;
      else if (!still && lastMoving && fx('marks') && !reducedNow()) { stillFrom = lastMoving; stillT0 = performance.now(); fadesStarted++; }
      still = on; frameMs.length = 0; kick();
    },
    moved() { simT = 0; kick(); },
    kick,
    stop() { if (raf) cancelAnimationFrame(raf); raf = null; lastT = 0; },
    stats() { const a = frameMs.slice(); return { frames: drawn, n: a.length, avg: a.length ? a.reduce((x, y) => x + y, 0) / a.length : null, max: a.length ? Math.max(...a) : null, marks: lastCount, particles: drewGpu && hi ? hi.n : N, cpu: cpuMs.length ? cpuMs.reduce((x, y) => x + y, 0) / cpuMs.length : null, still, mix, ok, inst: !!inst, ...highStats() }; },
    // For measuring only: keep animating however slowly this machine draws.
    holdMoving(on) { hold = on; },
    resetStats() { frameMs.length = 0; cpuMs.length = 0; drawn = 0; },
    // The tier changed: draw again, the Standard way if it stepped down. The
    // High streaks go at once (their graphics memory too), and the Standard
    // ones start already under way, so the map is never empty.
    tierChanged() {
      if (!fx('streaks')) dropHi();
      if (!fx('marks')) { stillFrom = null; latT0 = -1e9; }
      kick();
    },
  };
}
