// The water outline (water.png, made by tools/build-water-mask.mjs) shared by
// everything drawn on the map's water: the forecast colour, its streaks and
// arrows, and the Hot Map's gold heat and glow (red team P25). Gold or an
// arrow over a field reads as made up, so they are clipped to this outline.
//
// waterImage(): the picture, for a WebGL texture (one copy per page).
// isWater(lon, lat): a coarse answer on the processor, used to place arrows
// and streaks on water to begin with; the exact clipping is done on the GPU.
// Until the picture has arrived every point counts as water.

import { WATER as MD_WATER } from './water.js';

// Maryland's outline (water.js) until another group's is chosen (setWater).
let WATER = { ...MD_WATER }, ver = 0;
// Each outline's picture and coarse grid, by its file, kept for the visit:
// going back to a group uses them again instead of decoding the picture and
// reading its pixels once more (Virginia lag, 18 Dec 2026).
const pics = new Map();   // src -> { img, small }
const pic = () => { let p = pics.get(WATER.src); if (!p) pics.set(WATER.src, p = { img: null, small: null }); return p; };
const SHRINK = 3;   // about 400 m a pixel: enough to keep streaks off land

export function waterImage() {
  const p = pic();
  // A picture that failed to download (finished with no pixels) is asked
  // for again, as the page did before pictures were kept for the visit.
  if (p.img && !(p.img.complete && !p.img.naturalWidth)) return p.img;
  const img = p.img = new Image(); img.decoding = 'async';
  img.addEventListener('error', () => { if (p.img === img) p.img = null; }, { once: true });
  try { img.src = new URL(WATER.src, location.href).href; } catch { /* no page: no mask */ }
  return img;
}

// Made once per picture, from the picture once it is whole (until then
// every point counts as water and nothing is kept).
function grid() {
  const p = pic();
  if (p.small) return p.small;
  const im = waterImage(); if (!im.complete || !im.naturalWidth) return null;
  try {
    const w = Math.round(im.naturalWidth / SHRINK), h = Math.round(im.naturalHeight / SHRINK);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(im, 0, 0, w, h);
    const px = x.getImageData(0, 0, w, h).data, bits = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) bits[i] = px[i * 4] >= 128 ? 1 : 0;
    p.small = { w, h, bits };
  } catch { p.small = { w: 0, h: 0, bits: null }; }
  return p.small;
}

export function isWater(lon, lat) {
  const g = grid(); if (!g || !g.bits) return true;
  const x = Math.floor((lon - WATER.lon0) / (WATER.lon1 - WATER.lon0) * g.w), y = Math.floor((WATER.lat1 - lat) / (WATER.lat1 - WATER.lat0) * g.h);
  if (x < 0 || y < 0 || x >= g.w || y >= g.h) return false;
  return g.bits[y * g.w + x] === 1;
}

// Shader text: the water picture's position for a longitude and latitude,
// and for a Mercator position (vertex shaders only: they need full precision).
export const GLSL_WATER = `
uniform vec4 u_wbox;   // lon0, lat1, lon span, lat span
vec2 waterAt(vec2 ll) { return vec2((ll.x - u_wbox.x) / u_wbox.z, (u_wbox.y - ll.y) / u_wbox.w); }
vec2 llOfMerc(vec2 m) { float k = 3.14159265 * (1.0 - 2.0 * m.y); float s = 0.5 * (exp(k) - exp(-k)); return vec2(m.x * 360.0 - 180.0, degrees(atan(s))); }`;
export const WBOX = [WATER.lon0, WATER.lat1, WATER.lon1 - WATER.lon0, WATER.lat1 - WATER.lat0];

// Another group's outline ({ src, lon0, lon1, lat0, lat1 }, from its own
// water-<group>.js): its picture is loaded (or the copy kept from an
// earlier look is used), and the drawings that use it (hotgl.js, fcgl.js)
// see waterVersion() change.
export function setWater(w) {
  if (!w?.src || (w.src === WATER.src && w.lon0 === WATER.lon0 && w.lat1 === WATER.lat1)) return false;
  WATER = { ...w };
  WBOX.splice(0, 4, WATER.lon0, WATER.lat1, WATER.lon1 - WATER.lon0, WATER.lat1 - WATER.lat0);
  ver++;
  return true;
}

// The water picture on the graphics card, one copy per map (WebGL context)
// and picture, shared by the heat (hotgl.js) and the forecast (fcgl.js),
// and kept for the visit so a return to a group is not uploaded again
// (about 5.7 MB for Maryland's, 9 MB for Virginia's, as one byte a pixel:
// an estimate from the pictures' sizes). This file owns the textures: the
// drawings never delete them. A lost context loses its textures; they are
// dropped then and made again on the next draw. Null until the picture
// has arrived (the drawings then draw nothing, Stage 3).
const cards = new WeakMap();   // gl -> Map(src -> WebGLTexture)
export function waterTexture(gl) {
  if (!gl || gl.isContextLost?.()) return null;
  let m = cards.get(gl);
  if (!m) {
    cards.set(gl, m = new Map());
    gl.canvas?.addEventListener?.('webglcontextlost', () => m.clear());
  }
  const t = m.get(WATER.src); if (t) return t;
  const img = waterImage(); if (!img.complete || !img.naturalWidth) return null;
  // As both drawings made their own copies: one channel, blended between
  // pixels, clamped at the edges, not flipped or premultiplied. The texture
  // unit's binding is put back afterwards.
  const was = gl.getParameter(gl.TEXTURE_BINDING_2D);
  const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, gl.LUMINANCE, gl.UNSIGNED_BYTE, img);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D, was);
  m.set(WATER.src, tex);
  return tex;
}
export const waterVersion = () => ver;
// The outline's box now in use: { src, lon0, lon1, lat0, lat1 }.
export const waterBox = () => WATER;
