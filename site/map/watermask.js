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
let img = null, small = null;
const SHRINK = 3;   // about 400 m a pixel: enough to keep streaks off land

export function waterImage() {
  if (img) return img;
  img = new Image(); img.decoding = 'async';
  try { img.src = new URL(WATER.src, location.href).href; } catch { /* no page: no mask */ }
  img.addEventListener('load', () => { small = null; }, { once: true });
  return img;
}

function grid() {
  if (small) return small;
  const im = waterImage(); if (!im.complete || !im.naturalWidth) return null;
  try {
    const w = Math.round(im.naturalWidth / SHRINK), h = Math.round(im.naturalHeight / SHRINK);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(im, 0, 0, w, h);
    const px = x.getImageData(0, 0, w, h).data, bits = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) bits[i] = px[i * 4] >= 128 ? 1 : 0;
    small = { w, h, bits };
  } catch { small = { w: 0, h: 0, bits: null }; }
  return small;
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
// water-<group>.js): the picture is loaded again, and the drawings that
// keep a copy of it (hotgl.js, fcgl.js) see waterVersion() change.
export function setWater(w) {
  if (!w?.src || (w.src === WATER.src && w.lon0 === WATER.lon0 && w.lat1 === WATER.lat1)) return false;
  WATER = { ...w };
  WBOX.splice(0, 4, WATER.lon0, WATER.lat1, WATER.lon1 - WATER.lon0, WATER.lat1 - WATER.lat0);
  img = null; small = null; ver++;
  return true;
}
export const waterVersion = () => ver;
// The outline's box now in use: { src, lon0, lon1, lat0, lat1 }.
export const waterBox = () => WATER;
