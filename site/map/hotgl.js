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

import { waterImage, waterTexture, GLSL_WATER, WBOX } from './watermask.js';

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
      // Draw again once the water outline has arrived, so the clipping starts at once.
      askOnLoad(waterImage());
    },
    onRemove() { gl = null; },
    // The heat is summed off screen before the map is drawn.
    prerender(_gl, args) {
      if (!ok) return;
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
      if (!on || !ok) return;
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
    setPoints(list) { pts = list.filter(p => p.g >= 1); top = Math.max(1, ...pts.map(p => p.g)); dirty = true; getMap()?.triggerRepaint(); },
    setVisible(v) { on = v; getMap()?.triggerRepaint(); },
    // The tier changed: draw again, the Standard way if it stepped down.
    tierChanged() { void fx; void reducedNow; getMap()?.triggerRepaint(); },
    supported: () => ok,
    // For the tests: what was drawn last.
    stats: () => ({ ok, on, points: pts.length, top, partial: pts.filter(p => p.pa).length, heat: nHeat, glow: nGlow, zoom: zoom(), fbo: !!fbo, pre: npre, drawn: ndraw }),
  };
}
