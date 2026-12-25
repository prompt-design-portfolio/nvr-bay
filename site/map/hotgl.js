// The Hot Map's gold heat and the glow round the best spots, drawn inside the
// map's own WebGL context as a MapLibre custom layer and clipped to the water
// outline the forecast colour uses (water.png; red team P25: gold spilled
// over fields and towns). MapLibre's own heatmap and blurred circles cannot
// be clipped, so this draws the same picture itself:
//   - the heat: each rated spot adds a soft round bump (the same bell shape,
//     radius, weight by word and strength by zoom as the heatmap it replaces)
//     into a half-size picture off screen; the sum is then coloured, warm
//     gold to pale gold for Prime, and drawn on the water only. It fades out
//     by zoom 11, where the named dots take over. The faintest edge is
//     already a clear amber (not the old dark brown), and the bumps are a
//     little stronger than MapLibre's, so the heat reads over the blue wave
//     colour as well as over dark water (checkers, 15 Dec 2026).
//   - the heat is scaled to the best word present at the hour shown, for
//     the fish shown: that word draws at Prime strength and the next word
//     down at Very good strength (`top`, `heatWeight`); every word two or
//     more below the best keeps its own weight (Good faint, Fair and Poor
//     none). So on a cold day, when the best place is only Fair, the best
//     places still glow (Corey, 15 Dec 2026: "there always needs to be a hot
//     map"), and the map still picks them out rather than glowing
//     everywhere (16 Dec 2026). The key says so: "Glow shows the best places
//     this hour, not a grade". The dots and the glow discs below keep their
//     true word's colour.
//   - the glow: from zoom 8.5, a soft disc in the spot's own colour round
//     each Very good and Prime spot (the big places first, all from 10.5),
//     clipped to the water the same way.
// Nothing here is a value: the dots, lists and words carry the ratings.

import { waterImage, waterTexture, waterVersion, GLSL_WATER, WBOX } from './watermask.js';

const merX = lon => (lon + 180) / 360;
const merY = lat => { const s = Math.sin(lat * Math.PI / 180); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); };
const lerp = (z, stops) => { if (z <= stops[0][0]) return stops[0][1]; for (let i = 1; i < stops.length; i++) if (z <= stops[i][0]) { const [z0, a] = stops[i - 1], [z1, b] = stops[i]; return a + (b - a) * (z - z0) / (z1 - z0); } return stops[stops.length - 1][1]; };

// The heatmap's settings: radius, strength and fade by zoom, and the colour ramp.
const WEIGHT = { 1: 0, 2: 0, 3: 0.15, 4: 0.45, 5: 1 };
// The heat weight of a word g (5 Prime to 1 Poor) when the best word present
// is `top`: the best word draws as Prime would, the next word down as Very
// good would, and every word below that keeps its own weight. With Prime
// present this is the plain weight of each word.
export const heatWeight = (g, top) => {
  const t = Math.max(1, Math.min(5, top));
  return g >= t ? WEIGHT[5] : g === t - 1 ? WEIGHT[4] : WEIGHT[g] || 0;
};
const PARTIAL_FADE = 0.7;
const RADIUS = [[6, 8], [11, 20]], INTENSITY = [[6, 0.7], [11, 1.1]], OPACITY = [[9, 0.95], [11, 0]];
// The zooms over which the heat fades out (OPACITY): the seafloor (High)
// comes back to full over the same zooms (seafloor.js).
export const HEAT_FADE_ZOOMS = [OPACITY[0][0], OPACITY[1][0]];
const RAMP = [[0, [0, 0, 0, 0]], [0.06, [214, 150, 20, 0.42]], [0.3, [238, 180, 36, 0.72]], [0.65, [250, 214, 100, 0.9]], [1, [255, 241, 184, 0.95]]];
const GLOW_COLOR = { 4: [235, 185, 42], 5: [255, 241, 184] }, GLOW_R = [[8.5, 8], [14, 22]];
const ZERO = 1 / 255 / 16, GAUSS = 0.3989422804014327;

const HEAT_VS = `
attribute vec2 a_corner; attribute vec3 a_pt;
uniform mat4 u_m; uniform vec4 u_c; uniform vec2 u_half; uniform float u_r; uniform float u_int;
varying vec2 v_e; varying float v_w;
void main() {
  float s = sqrt(-2.0 * log(${ZERO} / (a_pt.z * u_int * ${GAUSS}))) / 3.0;
  v_e = a_corner * s; v_w = a_pt.z * u_int;
  vec4 c = u_c + u_m * vec4(a_pt.xy, 0.0, 0.0);
  gl_Position = vec4(c.xy / c.w + v_e * u_r / u_half, 0.0, 1.0);
}`;
const HEAT_FS = `
precision mediump float;
varying vec2 v_e; varying float v_w;
void main() { gl_FragColor = vec4(v_w * ${GAUSS} * exp(-4.5 * dot(v_e, v_e)), 0.0, 0.0, 1.0); }`;
const COMP_VS = `
attribute vec2 a_pos; attribute vec2 a_q;
varying vec2 v_uv; varying vec2 v_q;
void main() { v_uv = a_pos * 0.5 + 0.5; v_q = a_q; gl_Position = vec4(a_pos, 0.0, 1.0); }`;
const FS_HEAD = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform sampler2D u_w; uniform float u_wo;
float water(vec2 q) { if (u_wo < 0.5) return 1.0; if (q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) return 0.0; return smoothstep(0.2, 0.8, texture2D(u_w, q).r); }`;
const COMP_FS = `${FS_HEAD}
uniform sampler2D u_d; uniform sampler2D u_lut; uniform float u_op;
varying vec2 v_uv; varying vec2 v_q;
void main() {
  float d = texture2D(u_d, v_uv).r;
  if (d < 0.004) discard;
  vec4 c = texture2D(u_lut, vec2(d * (255.0 / 256.0) + 0.5 / 256.0, 0.5));
  float a = c.a * u_op * water(v_q);
  gl_FragColor = vec4(c.rgb * a, a);
}`;
const GLOW_VS = `
attribute vec2 a_corner; attribute vec4 a_pt; attribute vec4 a_col;
uniform mat4 u_m; uniform vec4 u_c; uniform vec2 u_half; uniform float u_r; uniform float u_degpx;
varying vec2 v_e; varying vec4 v_col; varying vec2 v_q;
${GLSL_WATER}
void main() {
  // a_pt: Mercator position from the centre (xy), longitude and latitude (zw).
  v_e = a_corner; v_col = a_col;
  vec2 off = a_corner * u_r;                       // CSS pixels from the spot
  v_q = waterAt(vec2(a_pt.z + off.x * u_degpx, a_pt.w + off.y * u_degpx * cos(radians(a_pt.w))));
  vec4 c = u_c + u_m * vec4(a_pt.xy, 0.0, 0.0);
  gl_Position = vec4(c.xy / c.w + off / u_half, 0.0, 1.0);   // u_half: half the screen in CSS pixels
}`;
const GLOW_FS = `${FS_HEAD}
varying vec2 v_e; varying vec4 v_col; varying vec2 v_q;
void main() {
  float t = clamp(1.0 - length(v_e), 0.0, 1.0);
  float a = t * t * (3.0 - 2.0 * t) * v_col.a * water(v_q);
  if (a < 0.003) discard;
  gl_FragColor = vec4(v_col.rgb * a, a);
}`;

// ---------- the High tier's way (Stage 4) ----------
// Drawn beside the Standard way above, which is left exactly as it was.
// heathd: the heat summed at the screen's full size in half floats where
// the phone can (else full size in bytes), at high precision, with a fine
// dither on the final colour and a soft edge at the shore; the sum is kept
// while nothing changes. heatfade: an hour or fish change fades over the
// forecast wash's blend time, and the glow comes in by zoom just above 8.5
// and 10.5 instead of popping. The colours, sizes and strengths are the
// same constants as above.
const FADE_MS = 420;       // the forecast wash's blend from hour to hour (fcgl.js MIX_MS)
const GLOW_RAMP = 0.3;     // zoom levels over which a glow comes in, above 8.5 and 10.5
const ease = u => 1 - (1 - u) * (1 - u);   // quick to start, so a dragged slider keeps up
const HD_PREC = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif`;
// a_pt: Mercator position from the centre (xy), the weight before and after
// a change (zw), mixed by u_e. A weight too faint to reach the edge of the
// bump (one fading to nothing) draws nothing.
const HD_HEAT_VS = `
attribute vec2 a_corner; attribute vec4 a_pt;
uniform mat4 u_m; uniform vec4 u_c; uniform vec2 u_half; uniform float u_r; uniform float u_int; uniform float u_e;
varying vec2 v_e; varying float v_w;
void main() {
  float w = mix(a_pt.z, a_pt.w, u_e) * u_int;
  v_e = vec2(0.0); v_w = w;
  if (w * ${GAUSS} <= ${ZERO}) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float s = sqrt(-2.0 * log(${ZERO} / (w * ${GAUSS}))) / 3.0;
  v_e = a_corner * s;
  vec4 c = u_c + u_m * vec4(a_pt.xy, 0.0, 0.0);
  gl_Position = vec4(c.xy / c.w + v_e * u_r / u_half, 0.0, 1.0);
}`;
const HD_HEAT_FS = `${HD_PREC}
varying vec2 v_e; varying float v_w;
void main() { gl_FragColor = vec4(v_w * ${GAUSS} * exp(-4.5 * dot(v_e, v_e)), 0.0, 0.0, 1.0); }`;
// The water clip. u_soft 0: the Standard edge (smoothstep 0.2 to 0.8 of the
// blended picture). u_soft 1: the picture read with a Catmull-Rom cubic (nine
// blended reads, only within a pixel of the shore), which keeps every water
// pixel at full strength, so narrow creeks keep their gold, but rounds the
// 120 m steps into a smooth curve; its 0.5 line is drawn with an edge about
// one screen pixel wide (u_aaw: the change in the picture over one screen
// pixel), times a factor that is 0 wherever the Standard edge is 0, so the
// gold never reaches a pixel the Standard edge keeps clear. u_wpx: the
// picture's size in pixels.
// dith(a): a fine dither of about half a level either way, for the final colour.
const HD_FS_HEAD = `${HD_PREC}
uniform sampler2D u_w; uniform float u_wo; uniform vec2 u_wpx; uniform float u_soft; uniform float u_aaw; uniform float u_dith;
float cubic(vec2 q) {
  vec2 st = q * u_wpx, t1 = floor(st - 0.5) + 0.5, f = st - t1;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f), w12 = w1 + w2;
  vec2 p0 = (t1 - 1.0) / u_wpx, p12 = (t1 + w2 / w12) / u_wpx, p3 = (t1 + 2.0) / u_wpx;
  return (texture2D(u_w, vec2(p0.x, p0.y)).r * w0.x + texture2D(u_w, vec2(p12.x, p0.y)).r * w12.x + texture2D(u_w, vec2(p3.x, p0.y)).r * w3.x) * w0.y
       + (texture2D(u_w, vec2(p0.x, p12.y)).r * w0.x + texture2D(u_w, p12).r * w12.x + texture2D(u_w, vec2(p3.x, p12.y)).r * w3.x) * w12.y
       + (texture2D(u_w, vec2(p0.x, p3.y)).r * w0.x + texture2D(u_w, vec2(p12.x, p3.y)).r * w12.x + texture2D(u_w, p3).r * w3.x) * w3.y;
}
float water(vec2 q) {
  if (u_wo < 0.5) return 1.0;
  if (q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) return 0.0;
  float m0 = texture2D(u_w, q).r, clip = smoothstep(0.2, 0.8, m0);
  // Four water pixels round q: the cubic is 1 or more there, so full strength.
  if (u_soft < 0.5 || clip <= 0.0 || m0 >= 0.999) return clip;
  return clamp((cubic(q) - 0.5) / u_aaw + 0.5, 0.0, 1.0) * smoothstep(0.2, 0.35, m0);
}
vec3 dith(float a) {
  float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  return vec3(u_dith * (n - 0.5) / 255.0 * min(1.0, a * 255.0));
}`;
const HD_COMP_FS = `${HD_FS_HEAD}
uniform sampler2D u_d; uniform sampler2D u_lut; uniform float u_op;
varying vec2 v_uv; varying vec2 v_q;
void main() {
  float d = texture2D(u_d, v_uv).r;
  if (d < 0.004) discard;
  vec4 c = texture2D(u_lut, vec2(min(d, 1.0) * (255.0 / 256.0) + 0.5 / 256.0, 0.5));
  float a = c.a * u_op * water(v_q);
  if (a <= 0.0) discard;
  gl_FragColor = vec4(c.rgb * a + dith(a), a);
}`;
// a_c0 and a_c1: the disc's colour and strength before and after a change;
// a_big: a big place (from 8.5) or not (from 10.5); u_zr: the share of each
// shown at this zoom.
const HD_GLOW_VS = `
attribute vec2 a_corner; attribute vec4 a_pt; attribute vec4 a_c0; attribute vec4 a_c1; attribute float a_big;
uniform mat4 u_m; uniform vec4 u_c; uniform vec2 u_half; uniform float u_r; uniform float u_degpx; uniform float u_e; uniform vec2 u_zr;
varying vec2 v_e; varying vec4 v_col; varying vec2 v_q;
${GLSL_WATER}
void main() {
  v_e = a_corner; v_col = mix(a_c0, a_c1, u_e);
  v_col.a *= mix(u_zr.y, u_zr.x, a_big);
  vec2 off = a_corner * u_r;
  v_q = waterAt(vec2(a_pt.z + off.x * u_degpx, a_pt.w + off.y * u_degpx * cos(radians(a_pt.w))));
  vec4 c = u_c + u_m * vec4(a_pt.xy, 0.0, 0.0);
  gl_Position = v_col.a > 0.0 ? vec4(c.xy / c.w + off / u_half, 0.0, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
}`;
const HD_GLOW_FS = `${HD_FS_HEAD}
varying vec2 v_e; varying vec4 v_col; varying vec2 v_q;
void main() {
  float t = clamp(1.0 - length(v_e), 0.0, 1.0);
  float a = t * t * (3.0 - 2.0 * t) * v_col.a * water(v_q);
  if (a < 0.003) discard;
  gl_FragColor = vec4(v_col.rgb * a + dith(a), a);
}`;

// fx(flag) says whether a High-tier visual is on (quality.js FLAGS); asked at
// each frame, so a step down to Standard takes effect at once.
export function createHotGl({ getMap, fx = () => false, reducedNow = () => false }) {
  let gl = null, ok = true, inst = null, on = true;
  let heatP, compP, glowP, cornerBuf, ptBuf, glowBuf, compBuf, lutTex = null, fbo = null, fboTex = null, fboW = 0, fboH = 0;
  let pts = [];               // [{lon, lat, g, big}] rated spots
  let top = 5;                // the best word among them
  let npre = 0, ndraw = 0;
  // The water pictures already asked to redraw the map when they arrive.
  const waiting = new WeakSet();
  const askOnLoad = im => { if (im.complete || waiting.has(im)) return; waiting.add(im); im.addEventListener('load', () => getMap()?.triggerRepaint(), { once: true }); };
  let heatData = null, glowData = null, nHeat = 0, nGlow = 0, ref = null, dirty = true, glowBig = null;

  function program(vs, fs) {
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const loc = {}; for (const m of (vs + fs).matchAll(/(uniform|attribute)\s+\w+\s+(\w+)/g)) loc[m[2]] = m[1] === 'uniform' ? gl.getUniformLocation(p, m[2]) : gl.getAttribLocation(p, m[2]);
    return { p, loc };
  }
  function tex(w, h, bytes, filter) {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  // The water picture of the group shown, shared with the forecast layer
  // (watermask.js owns it: never deleted here).
  const water = () => waterTexture(gl);
  function lut() {
    if (lutTex) return lutTex;
    const b = new Uint8Array(256 * 4);
    for (let i = 0; i < 256; i++) {
      const d = i / 255; let k = 0; while (k < RAMP.length - 2 && d > RAMP[k + 1][0]) k++;
      const [d0, a] = RAMP[k], [d1, c] = RAMP[k + 1], t = Math.max(0, Math.min(1, (d - d0) / (d1 - d0)));
      for (let j = 0; j < 3; j++) b[i * 4 + j] = Math.round(a[j] + (c[j] - a[j]) * t);
      b[i * 4 + 3] = Math.round(255 * (a[3] + (c[3] - a[3]) * t));
    }
    return (lutTex = tex(256, 1, b, gl.LINEAR));
  }
  function target(w, h) {
    if (fbo && w === fboW && h === fboH) return;
    if (fbo) { gl.deleteFramebuffer(fbo); gl.deleteTexture(fboTex); }
    fboTex = tex(w, h, null, gl.LINEAR);
    fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, fboTex, 0);
    fboW = w; fboH = h;
  }
  // Positions are kept relative to the middle of the spots, for precision when zoomed in.
  function build() {
    if (!pts.length) { nHeat = nGlow = 0; glowBig = []; dirty = false; return; }
    const cx = pts.reduce((a, p) => a + merX(p.lon), 0) / pts.length, cy = pts.reduce((a, p) => a + merY(p.lat), 0) / pts.length;
    ref = [cx, cy];
    const hs = pts.filter(p => heatWeight(p.g, top) > 0), gs = pts.filter(p => p.g >= 4);
    // A partial rating (some data missing, held at Good) is drawn a little
    // fainter than a full one of the same word.
    heatData = new Float32Array(hs.length * 3); hs.forEach((p, i) => heatData.set([merX(p.lon) - cx, merY(p.lat) - cy, heatWeight(p.g, top) * (p.pa ? PARTIAL_FADE : 1)], i * 3));
    glowData = new Float32Array(gs.length * 8); glowBig = gs.map(p => !!p.big);
    // The big places first, so below zoom 10.5 only the first ones are drawn.
    const order = gs.map((p, i) => i).sort((a, b) => glowBig[b] - glowBig[a]);
    order.forEach((k, i) => { const p = gs[k], c = GLOW_COLOR[p.g]; glowData.set([merX(p.lon) - cx, merY(p.lat) - cy, p.lon, p.lat, c[0] / 255, c[1] / 255, c[2] / 255, 0.8], i * 8); });
    nHeat = hs.length; nGlow = gs.length; glowBig = order.map(k => glowBig[k]);
    gl.bindBuffer(gl.ARRAY_BUFFER, ptBuf); gl.bufferData(gl.ARRAY_BUFFER, heatData, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, glowBuf); gl.bufferData(gl.ARRAY_BUFFER, glowData, gl.STATIC_DRAW);
    dirty = false;
  }
  const matrixOf = args => args?.defaultProjectionData?.mainMatrix || args?.modelViewProjectionMatrix || args;
  const at = (M, x, y) => [M[0] * x + M[4] * y + M[12], M[1] * x + M[5] * y + M[13], M[2] * x + M[6] * y + M[14], M[3] * x + M[7] * y + M[15]];
  const zoom = () => getMap()?.getZoom() ?? 0;
  // The canvas's size on the page as MapLibre last set it (its style), not
  // read from the page: a read there forced a layout on every frame of a pan
  // (Stage 3, 20 Dec 2026). It is the size the map draws at.
  const cssSize = c => [parseFloat(c.style.width) || c.clientWidth, parseFloat(c.style.height) || c.clientHeight];
  const dpr = () => gl.drawingBufferWidth / Math.max(1, cssSize(getMap().getCanvas())[0]);
  const heatShown = () => on && ok && nHeat > 0 && zoom() < 11;

  // ---------- the High tier's way (Stage 4) ----------
  // Its own programs, buffers and picture, so the Standard way's are never
  // touched. A failure here (a shader, a picture the phone cannot draw to)
  // falls back to the Standard way for the rest of the visit.
  let hP = null, hFailed = false, hHeatBuf = null, hGlowBuf = null, hCompBuf = null, hHighp = false;
  let hFmts = null, hFmt = null, hFbo = null, hTex = null, hW = 0, hH = 0, hFull = false, hCheck = false;
  // Each place drawn: weight and glow colour before (0) and after (1) the
  // last change, mixed by hE. Kept by place, so a change mid-fade starts
  // again from what is on the screen.
  let hPts = new Map(), hKey = null, hSeen = -1, hN = 0, hNG = 0, hRef = [0, 0], hVer = 0;
  let fading = false, fadeT0 = 0, hE = 1, nSet = 0, cutNext = false;
  let sumKey = null, meshKey = null, meshN = 0, ticked = false, framePath = false, lastPath = 'standard', hZr = [0, 0];
  let nsum = 0, nchange = 0, nfade = 0, ncut = 0, nretarget = 0, hCounts = [0, 0], hCountsAt = -1;

  // The fade: on with its switch, unless the visitor asks for reduced
  // motion; never run on a hidden page.
  const fadeOn = () => fx('heatfade') && !reducedNow();
  const fadeOk = () => fadeOn() && !(typeof document !== 'undefined' && document.hidden);
  const highWanted = () => !hFailed && (fx('heathd') || fadeOn());
  function hInit() {
    if (hP || hFailed) return !hFailed;
    try {
      hP = { heat: program(HD_HEAT_VS, HD_HEAT_FS), comp: program(COMP_VS, HD_COMP_FS), glow: program(HD_GLOW_VS, HD_GLOW_FS) };
      hHeatBuf = gl.createBuffer(); hGlowBuf = gl.createBuffer(); hCompBuf = gl.createBuffer();
      hHighp = (gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT)?.precision || 0) > 0;
    } catch (e) { hFailed = true; hP = null; console.warn('heat layer, High way:', e.message, '(the Standard way is used)'); }
    return !hFailed;
  }
  // The full-size picture's possible formats, best first: half floats where
  // the phone can draw into them, else bytes (with the dither).
  let hHalf = null;
  function formats() {
    if (hFmts) return hFmts;
    hHalf = { id: 'rgba8-half', ifmt: gl.RGBA, fmt: gl.RGBA, type: gl.UNSIGNED_BYTE };
    const gl2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext, out = [];
    if (gl2 && (gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'))) {
      out.push({ id: 'r16f', ifmt: gl.R16F, fmt: gl.RED, type: gl.HALF_FLOAT }, { id: 'rgba16f', ifmt: gl.RGBA16F, fmt: gl.RGBA, type: gl.HALF_FLOAT });
    } else if (!gl2) {
      const hf = gl.getExtension('OES_texture_half_float');
      if (hf && gl.getExtension('EXT_color_buffer_half_float')) out.push({ id: 'rgba16f', ifmt: gl.RGBA, fmt: gl.RGBA, type: hf.HALF_FLOAT_OES });
    }
    out.push({ id: 'rgba8', ifmt: gl.RGBA, fmt: gl.RGBA, type: gl.UNSIGNED_BYTE });
    return (hFmts = out);
  }
  function hFreeTarget() {
    if (hFbo) { gl.deleteFramebuffer(hFbo); gl.deleteTexture(hTex); }
    hFbo = hTex = null; hW = hH = 0; hFmt = null; sumKey = null;
  }
  // The picture the heat is summed into: full size in the best format that
  // works (checked with checkFramebufferStatus), or half size in bytes as the
  // Standard way has it when only the fade is on. Made again only when the
  // size or the format changes. False if none can be made.
  function hTarget(W, H, full) {
    const want = full ? formats().find(f => !f.bad) : (formats(), hHalf);
    if (hFbo && W === hW && H === hH && hFmt === want) return true;
    hFreeTarget();
    for (let f = want; f; f = full ? formats().find(x => !x.bad) : null) {
      const prevFb = gl.getParameter(gl.FRAMEBUFFER_BINDING);
      const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, f.ifmt, W, H, 0, f.fmt, f.type, null);
      // At full size each screen pixel reads its own texel, so no blending
      // between texels is needed (half floats cannot always be blended).
      const filt = full ? gl.NEAREST : gl.LINEAR;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filt); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filt);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      const done = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, prevFb);
      if (done) { hFbo = fb; hTex = t; hW = W; hH = H; hFmt = f; hFull = full; hCheck = f.type !== gl.UNSIGNED_BYTE; return true; }
      gl.deleteFramebuffer(fb); gl.deleteTexture(t);
      if (!full) break;
      f.bad = true;
    }
    return false;
  }

  // The points as drawn: one entry per place, kept in the order the
  // Standard way draws them once a change has finished.
  const keysOf = list => { const n = new Map(); return list.map(p => { const k = `${p.lon},${p.lat}`, i = n.get(k) || 0; n.set(k, i + 1); return i ? `${k}#${i}` : k; }); };
  const glowOf = g => { const c = GLOW_COLOR[g]; return c ? [c[0] / 255, c[1] / 255, c[2] / 255, 0.8] : null; };
  function fresh() {
    const m = new Map(), ks = keysOf(pts);
    pts.forEach((p, i) => {
      const w = heatWeight(p.g, top) * (p.pa ? PARTIAL_FADE : 1), c = glowOf(p.g);
      m.set(ks[i], { lon: p.lon, lat: p.lat, big: !!p.big, w0: w, w1: w, c0: c || [0, 0, 0, 0], c1: c || [0, 0, 0, 0] });
    });
    return m;
  }
  // A change: what is on the screen now becomes the start of a fade to the
  // new points (fade), or the new points are drawn at once (a cut).
  function take(now, fade) {
    if (!fade) { hPts = fresh(); fading = false; hE = 1; ncut++; upload(); return; }
    const e = fading ? ease(Math.min(1, (now - fadeT0) / FADE_MS)) : 1;
    if (fading) nretarget++; else nfade++;
    for (const s of hPts.values()) {
      s.w0 += (s.w1 - s.w0) * e; s.c0 = s.c0.map((v, j) => v + (s.c1[j] - v) * e);
      s.w1 = 0; s.c1 = [s.c0[0], s.c0[1], s.c0[2], 0];
    }
    const ks = keysOf(pts);
    pts.forEach((p, i) => {
      let s = hPts.get(ks[i]);
      if (!s) hPts.set(ks[i], s = { lon: p.lon, lat: p.lat, w0: 0, c0: [0, 0, 0, 0] });
      s.big = !!p.big; s.w1 = heatWeight(p.g, top) * (p.pa ? PARTIAL_FADE : 1);
      const c = glowOf(p.g);
      if (c) { s.c1 = c; if (!(s.c0[3] > 0)) s.c0 = [c[0], c[1], c[2], 0]; }
    });
    fading = true; fadeT0 = now; hE = 0;
    upload();
  }
  function finish() { hPts = fresh(); fading = false; hE = 1; upload(); }
  function upload() {
    const all = [...hPts.values()];
    hRef = all.length ? [all.reduce((a, s) => a + merX(s.lon), 0) / all.length, all.reduce((a, s) => a + merY(s.lat), 0) / all.length] : [0, 0];
    const hs = all.filter(s => s.w0 > 0 || s.w1 > 0);
    // The big places first, as the Standard way draws them.
    const gs = all.filter(s => s.c0[3] > 0 || s.c1[3] > 0).map((s, i) => [s, i]).sort((a, b) => (b[0].big - a[0].big) || (a[1] - b[1])).map(x => x[0]);
    const hd = new Float32Array(hs.length * 4), gd = new Float32Array(gs.length * 13);
    hs.forEach((s, i) => hd.set([merX(s.lon) - hRef[0], merY(s.lat) - hRef[1], s.w0, s.w1], i * 4));
    gs.forEach((s, i) => gd.set([merX(s.lon) - hRef[0], merY(s.lat) - hRef[1], s.lon, s.lat, ...s.c0, ...s.c1, s.big ? 1 : 0], i * 13));
    gl.bindBuffer(gl.ARRAY_BUFFER, hHeatBuf); gl.bufferData(gl.ARRAY_BUFFER, hd, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, hGlowBuf); gl.bufferData(gl.ARRAY_BUFFER, gd, gl.DYNAMIC_DRAW);
    hN = hs.length; hNG = gs.length; hVer++;
  }
  // Once a frame, before anything is drawn: take in a change of the points
  // (by their content: a call that changes nothing is not a change), and
  // move the fade on. A fade ends at once on a hidden page or under reduced
  // motion.
  function tick(now) {
    const fade = fadeOk();
    // The counts for stats(), kept as the Standard way keeps them.
    if (hCountsAt !== nSet) { hCountsAt = nSet; hCounts = [pts.filter(p => heatWeight(p.g, top) > 0).length, pts.filter(p => p.g >= 4).length]; }
    // A change made while the heat was hidden is drawn at once when it shows.
    if (on && hSeen !== nSet) {
      hSeen = nSet;
      const k = `${top};${pts.map(p => `${p.lon},${p.lat},${p.g},${p.pa ? 1 : 0},${p.big ? 1 : 0}`).join(';')}`;
      if (k !== hKey) { const first = hKey === null; hKey = k; nchange++; take(now, fade && !first && !cutNext); }
    }
    if (on) cutNext = false;
    if (fading) { const u = (now - fadeT0) / FADE_MS; if (!fade || u >= 1) finish(); else hE = ease(u); }
  }
  // Leaving the High way (a step down, or reduced motion with only the fade
  // on): its picture is freed and its points are taken in afresh next time.
  function hLeave() {
    if (hFbo) hFreeTarget();
    hKey = null; hSeen = -1; fading = false; hE = 1; meshKey = null;
  }
  // A step down for good (both switches off): the High way's programs and
  // buffers go too, as it is never drawn again in this visit. Not when
  // reduced motion turns the fade off: the High way may come back then.
  const hDone = () => !fx('heathd') && !fx('heatfade');
  function hDrop() {
    if (!hP) return;
    for (const x of [hP.heat, hP.comp, hP.glow]) { for (const s of gl.getAttachedShaders(x.p) || []) gl.deleteShader(s); gl.deleteProgram(x.p); }
    for (const b of [hHeatBuf, hGlowBuf, hCompBuf]) gl.deleteBuffer(b);
    hP = hHeatBuf = hGlowBuf = hCompBuf = null;
  }
  // A new context (the layer added again): nothing of the old one is kept.
  function hReset() {
    hP = null; hFailed = false; hFmts = null; hFbo = hTex = null; hW = hH = 0; hFmt = null;
    sumKey = meshKey = null; hKey = null; hSeen = -1; fading = false; hE = 1; ticked = false;
  }
  const sameKey = (a, b) => !!b && a.length === b.length && a.every((v, i) => v === b[i]);
  function hdPrerender(args) {
    tick(performance.now()); ticked = true;
    if (!(on && hN > 0 && zoom() < 11)) return;
    npre++;
    const M = matrixOf(args); if (!M || M.length !== 16) return;
    const full = fx('heathd'), z = zoom(), [cw, ch] = cssSize(getMap().getCanvas());
    const W = full ? gl.drawingBufferWidth : Math.max(1, Math.ceil(gl.drawingBufferWidth / 2)), H = full ? gl.drawingBufferHeight : Math.max(1, Math.ceil(gl.drawingBufferHeight / 2));
    if (!hTarget(W, H, full)) { hFailed = true; hLeave(); return; }
    // Nothing changed since the last sum: the picture is kept (heathd).
    const key = [...M, W, H, cw, ch, z, hVer, hE, hFmt.id];
    if (full && sameKey(key, sumKey)) return;
    for (let tries = 0; tries < 3; tries++) {
      const prevFb = gl.getParameter(gl.FRAMEBUFFER_BINDING), prevVp = gl.getParameter(gl.VIEWPORT);
      const check = hCheck; hCheck = false;
      if (check) for (let i = 0; i < 8 && gl.getError() !== gl.NO_ERROR; i++);
      gl.bindFramebuffer(gl.FRAMEBUFFER, hFbo); gl.viewport(0, 0, hW, hH);
      gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.STENCIL_TEST); gl.disable(gl.CULL_FACE);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
      const p = hP.heat; gl.useProgram(p.p);
      gl.bindBuffer(gl.ARRAY_BUFFER, cornerBuf); gl.enableVertexAttribArray(p.loc.a_corner); gl.vertexAttribPointer(p.loc.a_corner, 2, gl.FLOAT, false, 0, 0); inst.div(p.loc.a_corner, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, hHeatBuf); gl.enableVertexAttribArray(p.loc.a_pt); gl.vertexAttribPointer(p.loc.a_pt, 4, gl.FLOAT, false, 16, 0); inst.div(p.loc.a_pt, 1);
      gl.uniformMatrix4fv(p.loc.u_m, false, M); gl.uniform4fv(p.loc.u_c, at(M, hRef[0], hRef[1]));
      gl.uniform2f(p.loc.u_half, gl.drawingBufferWidth / 2, gl.drawingBufferHeight / 2);
      gl.uniform1f(p.loc.u_r, lerp(z, RADIUS) * dpr()); gl.uniform1f(p.loc.u_int, lerp(z, INTENSITY)); gl.uniform1f(p.loc.u_e, hE);
      inst.draw(gl.TRIANGLE_STRIP, 0, 4, hN);
      inst.div(p.loc.a_pt, 0); gl.disableVertexAttribArray(p.loc.a_pt);
      gl.bindFramebuffer(gl.FRAMEBUFFER, prevFb); gl.viewport(prevVp[0], prevVp[1], prevVp[2], prevVp[3]);
      // The first sum into half floats: a phone that cannot add into them
      // says so here, and the next format is used.
      if (check && gl.getError() !== gl.NO_ERROR) { hFmt.bad = true; if (!hTarget(W, H, full)) { hFailed = true; hLeave(); return; } continue; }
      break;
    }
    nsum++; sumKey = key;
  }
  // The screen mesh whose corners carry their place on the water picture
  // (as the Standard way's), made again only when the view changes.
  function hMesh(map, M, full) {
    const [cw, ch] = cssSize(map.getCanvas());
    const key = [...M, cw, ch, ...WBOX, waterVersion()];
    if (full && sameKey(key, meshKey)) return meshN;
    const COLS = 8, ROWS = 16, out = [], per = (COLS + 1) * 2, strip = [];
    const q = (x, y) => { const ll = map.unproject([x, y]); return [(ll.lng - WBOX[0]) / WBOX[2], (WBOX[1] - ll.lat) / WBOX[3]]; };
    for (let r = 0; r < ROWS; r++) for (let c = 0; c <= COLS; c++) for (const rr of [r, r + 1]) out.push(c / COLS * 2 - 1, 1 - rr / ROWS * 2, ...q(c / COLS * cw, rr / ROWS * ch));
    for (let r = 0; r < ROWS; r++) { const s = out.slice(r * per * 4, (r + 1) * per * 4); if (r) strip.push(...s.slice(0, 4), ...s.slice(0, 4)); strip.push(...s); if (r < ROWS - 1) strip.push(...s.slice(-4)); }
    gl.bindBuffer(gl.ARRAY_BUFFER, hCompBuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(strip), gl.DYNAMIC_DRAW);
    meshKey = full ? key : null; meshN = strip.length / 4;
    return meshN;
  }
  // The water clip's settings for one program: the soft edge and the dither
  // with heathd (and high precision, which they need), the Standard edge without.
  function hWater(p, wtex, full, z) {
    gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, wtex); gl.uniform1i(p.loc.u_w, 3); gl.uniform1f(p.loc.u_wo, 1);
    const img = waterImage(), iw = img.naturalWidth || 1, ih = img.naturalHeight || 1;
    // At a straight shore the cubic rises by about 1.25 over one of the
    // picture's pixels, so by 1.25 / pxPerTexel over one screen pixel: that
    // is the edge's width, one screen pixel. Zoomed out, where a screen pixel
    // covers more than one of the picture's, the width is held at 0.5 (the
    // cubic itself), so open water stays at full strength.
    const pxPerTexel = 512 * 2 ** z / 360 * WBOX[2] / iw * dpr();
    gl.uniform2f(p.loc.u_wpx, iw, ih); gl.uniform1f(p.loc.u_soft, full && hHighp ? 1 : 0);
    gl.uniform1f(p.loc.u_aaw, Math.min(0.5, Math.max(1e-3, 1.25 / pxPerTexel))); gl.uniform1f(p.loc.u_dith, full && hHighp ? 1 : 0);
  }
  function hdRender(args, wasTicked) {
    if (!wasTicked) tick(performance.now());
    const M = matrixOf(args); if (!M || M.length !== 16) return;
    const map = getMap(), z = zoom(), wtex = water(), full = fx('heathd'), fade = fadeOk();
    if (!wtex) { askOnLoad(waterImage()); return; }
    ndraw++;
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.STENCIL_TEST); gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    // ---- the heat ----
    if (hN > 0 && z < 11 && hFbo && sumKey) {
      const n = hMesh(map, M, full), p = hP.comp;
      gl.useProgram(p.p);
      gl.bindBuffer(gl.ARRAY_BUFFER, hCompBuf);
      gl.enableVertexAttribArray(p.loc.a_pos); gl.vertexAttribPointer(p.loc.a_pos, 2, gl.FLOAT, false, 16, 0);
      gl.enableVertexAttribArray(p.loc.a_q); gl.vertexAttribPointer(p.loc.a_q, 2, gl.FLOAT, false, 16, 8);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, hTex); gl.uniform1i(p.loc.u_d, 0);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, lut()); gl.uniform1i(p.loc.u_lut, 1);
      hWater(p, wtex, full, z);
      gl.uniform1f(p.loc.u_op, lerp(z, OPACITY));
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, n);
      gl.disableVertexAttribArray(p.loc.a_q);
    }

    // ---- the glow: each disc's share by zoom, ramped with heatfade ----
    const ramp = t => (z < t ? 0 : !fade ? 1 : z >= t + GLOW_RAMP ? 1 : ((s) => s * s * (3 - 2 * s))((z - t) / GLOW_RAMP));
    hZr = [ramp(8.5), ramp(10.5)];
    if (hNG && hZr[0] > 0) {
      const p = hP.glow; gl.useProgram(p.p);
      gl.bindBuffer(gl.ARRAY_BUFFER, cornerBuf); gl.enableVertexAttribArray(p.loc.a_corner); gl.vertexAttribPointer(p.loc.a_corner, 2, gl.FLOAT, false, 0, 0); inst.div(p.loc.a_corner, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, hGlowBuf);
      for (const [name, size, off] of [['a_pt', 4, 0], ['a_c0', 4, 16], ['a_c1', 4, 32], ['a_big', 1, 48]]) { gl.enableVertexAttribArray(p.loc[name]); gl.vertexAttribPointer(p.loc[name], size, gl.FLOAT, false, 52, off); inst.div(p.loc[name], 1); }
      gl.uniformMatrix4fv(p.loc.u_m, false, M); gl.uniform4fv(p.loc.u_c, at(M, hRef[0], hRef[1]));
      gl.uniform2f(p.loc.u_half, gl.drawingBufferWidth / 2 / dpr(), gl.drawingBufferHeight / 2 / dpr());
      gl.uniform1f(p.loc.u_r, lerp(z, GLOW_R)); gl.uniform1f(p.loc.u_degpx, 360 / (512 * 2 ** z));
      gl.uniform4fv(p.loc.u_wbox, WBOX); gl.uniform1f(p.loc.u_e, hE); gl.uniform2f(p.loc.u_zr, hZr[0], hZr[1]);
      hWater(p, wtex, full, z);
      inst.draw(gl.TRIANGLE_STRIP, 0, 4, hNG);
      for (const name of ['a_pt', 'a_c0', 'a_c1', 'a_big']) { inst.div(p.loc[name], 0); gl.disableVertexAttribArray(p.loc[name]); }
    }
    gl.activeTexture(gl.TEXTURE0);
    // A fade asks for the next frame only while it runs, and not on a hidden page.
    if (fading && !document.hidden) map.triggerRepaint();
  }

  const layer = {
    id: 'heat', type: 'custom', renderingMode: '2d',
    onAdd(map, context) {
      gl = context;
      try {
        const gl2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
        const ia = gl2 ? null : gl.getExtension('ANGLE_instanced_arrays');
        if (gl2) inst = { div: (l, n) => gl.vertexAttribDivisor(l, n), draw: (m, f, c, n) => gl.drawArraysInstanced(m, f, c, n) };
        else if (ia) inst = { div: (l, n) => ia.vertexAttribDivisorANGLE(l, n), draw: (m, f, c, n) => ia.drawArraysInstancedANGLE(m, f, c, n) };
        if (!inst) throw new Error('no instanced drawing');
        heatP = program(HEAT_VS, HEAT_FS); compP = program(COMP_VS, COMP_FS); glowP = program(GLOW_VS, GLOW_FS);
        cornerBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, cornerBuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
        ptBuf = gl.createBuffer(); glowBuf = gl.createBuffer(); compBuf = gl.createBuffer();
      } catch (e) { ok = false; console.warn('heat layer:', e.message); }
      lutTex = fbo = null; fboW = fboH = 0; dirty = true;
      hReset();
      // Draw again once the water outline has arrived, so the clipping starts at once.
      askOnLoad(waterImage());
    },
    onRemove() { gl = null; },
    // The heat is summed off screen before the map is drawn.
    prerender(_gl, args) {
      if (!ok) return;
      // The High tier's way when one of its switches is on (Stage 4); it
      // falls back to the Standard way below if it cannot draw.
      framePath = highWanted() && hInit(); ticked = false;
      if (framePath) { lastPath = 'high'; hdPrerender(args); if (!hFailed) return; framePath = ticked = false; }
      if (hFbo || hKey !== null) hLeave();
      if (hP && hDone()) hDrop();
      lastPath = 'standard';
      if (dirty) build();
      if (!heatShown()) return;
      npre++;
      const M = matrixOf(args); if (!M || M.length !== 16 || !nHeat) return;
      const W = Math.max(1, Math.ceil(gl.drawingBufferWidth / 2)), H = Math.max(1, Math.ceil(gl.drawingBufferHeight / 2));
      const prevFb = gl.getParameter(gl.FRAMEBUFFER_BINDING), prevVp = gl.getParameter(gl.VIEWPORT);
      target(W, H);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.viewport(0, 0, W, H);
      gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.STENCIL_TEST); gl.disable(gl.CULL_FACE);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(heatP.p);
      const z = zoom();
      gl.bindBuffer(gl.ARRAY_BUFFER, cornerBuf); gl.enableVertexAttribArray(heatP.loc.a_corner); gl.vertexAttribPointer(heatP.loc.a_corner, 2, gl.FLOAT, false, 0, 0); inst.div(heatP.loc.a_corner, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, ptBuf); gl.enableVertexAttribArray(heatP.loc.a_pt); gl.vertexAttribPointer(heatP.loc.a_pt, 3, gl.FLOAT, false, 12, 0); inst.div(heatP.loc.a_pt, 1);
      gl.uniformMatrix4fv(heatP.loc.u_m, false, M); gl.uniform4fv(heatP.loc.u_c, at(M, ref[0], ref[1]));
      gl.uniform2f(heatP.loc.u_half, gl.drawingBufferWidth / 2, gl.drawingBufferHeight / 2);
      gl.uniform1f(heatP.loc.u_r, lerp(z, RADIUS) * dpr()); gl.uniform1f(heatP.loc.u_int, lerp(z, INTENSITY));
      inst.draw(gl.TRIANGLE_STRIP, 0, 4, nHeat);
      inst.div(heatP.loc.a_pt, 0); gl.disableVertexAttribArray(heatP.loc.a_pt);
      gl.bindFramebuffer(gl.FRAMEBUFFER, prevFb); gl.viewport(prevVp[0], prevVp[1], prevVp[2], prevVp[3]);
    },
    render(_gl, args) {
      const wasTicked = ticked; ticked = false;
      if (!on || !ok) return;
      const high = wasTicked ? framePath : highWanted() && hInit();
      if (high) { lastPath = 'high'; return hdRender(args, wasTicked); }
      if (hFbo || hKey !== null) hLeave();
      lastPath = 'standard';
      if (dirty) build();
      const M = matrixOf(args); if (!M || M.length !== 16) return;
      const map = getMap(), z = zoom(), wtex = water();
      // Nothing until the water outline is in: drawn without it, the gold
      // would show over land (Stage 3 review, 20 Dec 2026). Its arrival, the
      // first time or when asked for again after a failed download, asks for
      // a new frame. Only frames drawn with it are counted.
      if (!wtex) { askOnLoad(waterImage()); return; }
      ndraw++;
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.STENCIL_TEST); gl.disable(gl.CULL_FACE);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      const useWater = p => { gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, wtex); gl.uniform1i(p.loc.u_w, 3); gl.uniform1f(p.loc.u_wo, wtex ? 1 : 0); };

      // ---- the heat: the summed picture, coloured, on the water ----
      if (heatShown() && fbo && nHeat) {
        // A screen-sized mesh whose corners carry their place on the water picture.
        const [cw, ch] = cssSize(map.getCanvas()), COLS = 8, ROWS = 16, out = [];
        const q = (x, y) => { const ll = map.unproject([x, y]); return [(ll.lng - WBOX[0]) / WBOX[2], (WBOX[1] - ll.lat) / WBOX[3]]; };
        for (let r = 0; r < ROWS; r++) for (let c = 0; c <= COLS; c++) for (const rr of [r, r + 1]) {
          const x = c / COLS * cw, y = rr / ROWS * ch;
          out.push(c / COLS * 2 - 1, 1 - rr / ROWS * 2, ...q(x, y));
        }
        // Each row of cells is a strip; joined with repeated vertices into one strip.
        const strip = []; const per = (COLS + 1) * 2;
        for (let r = 0; r < ROWS; r++) { const s = out.slice(r * per * 4, (r + 1) * per * 4); if (r) strip.push(...s.slice(0, 4), ...s.slice(0, 4)); strip.push(...s); if (r < ROWS - 1) strip.push(...s.slice(-4)); }
        gl.useProgram(compP.p);
        gl.bindBuffer(gl.ARRAY_BUFFER, compBuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(strip), gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(compP.loc.a_pos); gl.vertexAttribPointer(compP.loc.a_pos, 2, gl.FLOAT, false, 16, 0);
        gl.enableVertexAttribArray(compP.loc.a_q); gl.vertexAttribPointer(compP.loc.a_q, 2, gl.FLOAT, false, 16, 8);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, fboTex); gl.uniform1i(compP.loc.u_d, 0);
        gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, lut()); gl.uniform1i(compP.loc.u_lut, 1);
        useWater(compP);
        gl.uniform1f(compP.loc.u_op, lerp(z, OPACITY));
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, strip.length / 4);
        gl.disableVertexAttribArray(compP.loc.a_q);
      }

      // ---- the glow round Very good and Prime spots ----
      const n = z < 8.5 ? 0 : z < 10.5 ? glowBig.filter(Boolean).length : nGlow;
      if (n) {
        gl.useProgram(glowP.p);
        gl.bindBuffer(gl.ARRAY_BUFFER, cornerBuf); gl.enableVertexAttribArray(glowP.loc.a_corner); gl.vertexAttribPointer(glowP.loc.a_corner, 2, gl.FLOAT, false, 0, 0); inst.div(glowP.loc.a_corner, 0);
        gl.bindBuffer(gl.ARRAY_BUFFER, glowBuf);
        gl.enableVertexAttribArray(glowP.loc.a_pt); gl.vertexAttribPointer(glowP.loc.a_pt, 4, gl.FLOAT, false, 32, 0); inst.div(glowP.loc.a_pt, 1);
        gl.enableVertexAttribArray(glowP.loc.a_col); gl.vertexAttribPointer(glowP.loc.a_col, 4, gl.FLOAT, false, 32, 16); inst.div(glowP.loc.a_col, 1);
        gl.uniformMatrix4fv(glowP.loc.u_m, false, M); gl.uniform4fv(glowP.loc.u_c, at(M, ref[0], ref[1]));
        gl.uniform2f(glowP.loc.u_half, gl.drawingBufferWidth / 2 / dpr(), gl.drawingBufferHeight / 2 / dpr());
        gl.uniform1f(glowP.loc.u_r, lerp(z, GLOW_R)); gl.uniform1f(glowP.loc.u_degpx, 360 / (512 * 2 ** z));
        gl.uniform4fv(glowP.loc.u_wbox, WBOX);
        useWater(glowP);
        inst.draw(gl.TRIANGLE_STRIP, 0, 4, n);
        inst.div(glowP.loc.a_pt, 0); inst.div(glowP.loc.a_col, 0); gl.disableVertexAttribArray(glowP.loc.a_pt); gl.disableVertexAttribArray(glowP.loc.a_col);
      }
      gl.activeTexture(gl.TEXTURE0);
    },
  };
  return {
    layer,
    // The rated spots for the hour shown: [{lon, lat, g (word 0-5), big, pa (1: partial)}].
    // The heat is scaled to the best word among them (heatWeight).
    setPoints(list) { pts = list.filter(p => p.g >= 1); top = Math.max(1, ...pts.map(p => p.g)); dirty = true; nSet++; getMap()?.triggerRepaint(); },
    setVisible(v) { if (v && !on) cutNext = true; on = v; getMap()?.triggerRepaint(); },
    // Whether the heat is drawn at some zoom: switched on, drawable, and with
    // at least one spot of a word that gives heat (heatWeight above 0).
    heatDrawn: () => on && ok && pts.some(p => heatWeight(p.g, top) > 0),
    // The tier changed: the Standard way from the next frame, and the High
    // way's picture freed (at once, or at the next frame if this comes in
    // the middle of one), with its programs and buffers once both its
    // switches are off.
    tierChanged() { if (gl && !ticked && !highWanted()) { hLeave(); if (hDone()) hDrop(); } getMap()?.triggerRepaint(); },
    supported: () => ok,
    // For the tests: what was drawn last.
    // The rest is the High tier's (Stage 4): the way drawn last, whether its
    // picture and its programs are kept, the summed picture's size and
    // format, the sums made (the High way keeps its sum while nothing
    // changes), the fade, the glow's share by zoom (big places, all), the
    // shore's edge and the dither.
    stats: () => {
      const high = lastPath === 'high';
      return { ok, on, points: pts.length, top, partial: pts.filter(p => p.pa).length, heat: high ? hCounts[0] : nHeat, glow: high ? hCounts[1] : nGlow, zoom: zoom(), fbo: !!(fbo || hFbo), pre: npre, drawn: ndraw,
        path: lastPath, highFailed: hFailed, highTarget: !!hFbo, highPrograms: !!hP,
        target: high ? (hFbo ? { w: hW, h: hH, format: hFmt.id, full: hFull } : null) : (fbo ? { w: fboW, h: fboH, format: 'rgba8-half', full: false } : null),
        buffer: gl ? [gl.drawingBufferWidth, gl.drawingBufferHeight] : null, highp: hHighp,
        sums: nsum, fade: { running: fading, e: hE, changes: nchange, fades: nfade, retargets: nretarget, cuts: ncut, ms: FADE_MS }, glowZoom: hZr.slice(), glowRamp: GLOW_RAMP,
        edge: high && fx('heathd') && hHighp ? 'soft' : 'standard', dither: high && fx('heathd') && hHighp };
    },
  };
}
