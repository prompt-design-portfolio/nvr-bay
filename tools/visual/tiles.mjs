// The USGS background for the visual tools and tests, through Playwright's
// request routing, in one of two ways (or not at all: 'net'):
//
//   stub   a picture made here for each tile asked for, the same bytes every
//          time, so a test never depends on USGS's servers. Each tile has its
//          own colour (from z/x/y), a fine grid every 8 px, a 32 px checker
//          and its z/x/y written in the corner: how dense the tiles are on
//          screen (a sharper tier asks for more of them) shows in a screenshot.
//   cache  the real tiles, fetched once and kept in a folder outside the
//          repository (too many and too large for git), so screenshots and
//          frame rates are compared on the same pictures whatever USGS's
//          speed that day.
//
//   await routeTiles(ctx, { mode: 'stub', latency: 150 })
//   await routeTiles(ctx, { mode: 'cache', dir: '/tmp/usgs-tiles', offline: true })
//
// A routed request is answered here, so a network profile (4G, slow 4G) set
// in the browser does not slow it; load timings that must include the
// pictures use mode 'net' (no routing).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const USGS = 'https://basemap.nationalmap.gov/**';
const CORS = { 'access-control-allow-origin': '*' };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- a small PNG encoder (RGB, 8 bits, no filter) ----------
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = b => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length), t = Buffer.from(type, 'ascii');
  out.writeUInt32BE(data.length, 0); t.copy(out, 4); data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([t, data])), 8 + data.length);
  return out;
}
// pixel(x, y) returns [r, g, b], each 0 to 255.
export function png(w, h, pixel) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1); raw[row] = 0;   // filter: none
    for (let x = 0; x < w; x++) { const [r, g, b] = pixel(x, y); raw[row + 1 + x * 3] = r; raw[row + 2 + x * 3] = g; raw[row + 3 + x * 3] = b; }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;   // 8 bits, RGB
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// ---------- the stand-in tile ----------
// Digits 0 to 9 and "/" in a 3 x 5 font, one row of three bits per number.
const FONT = { 0: [7, 5, 5, 5, 7], 1: [2, 6, 2, 2, 7], 2: [7, 1, 7, 4, 7], 3: [7, 1, 7, 1, 7], 4: [5, 5, 7, 1, 1], 5: [7, 4, 7, 1, 7], 6: [7, 4, 7, 5, 7], 7: [7, 1, 1, 1, 1], 8: [7, 5, 7, 5, 7], 9: [7, 5, 7, 1, 7], '/': [1, 1, 2, 4, 4] };
// A colour for each tile from its z/x/y, the same on every run.
function tileColour(z, x, y) {
  let s = (z * 73856093) ^ (x * 19349663) ^ (y * 83492791);
  s = Math.imul(s ^ (s >>> 13), 0x5bd1e995); s ^= s >>> 15;
  const hue = ((s >>> 0) % 360) / 60, l = 0.32 + (z % 4) * 0.06, c = 0.35;
  const k = c * (1 - Math.abs((hue % 2) - 1)), m = l - c / 2;
  const [r, g, b] = [[c, k, 0], [k, c, 0], [0, c, k], [0, k, c], [k, 0, c], [c, 0, k]][Math.floor(hue) % 6];
  return [r + m, g + m, b + m].map(v => Math.round(255 * Math.min(1, Math.max(0, v))));
}
const cache = new Map();
export function stubTile(z, x, y, size = 256) {
  const key = `${z}/${x}/${y}/${size}`;
  if (cache.has(key)) return cache.get(key);
  const base = tileColour(z, x, y), label = `${z}/${x}/${y}`, S = 2;   // the label, 2 px a font pixel
  const inLabel = (px, py) => {
    const i = Math.floor((px - 6) / (4 * S)), cx = Math.floor(((px - 6) % (4 * S)) / S), cy = Math.floor((py - 6) / S);
    if (px < 6 || py < 6 || cy > 4 || i >= label.length || cx > 2) return null;
    return (FONT[label[i]][cy] >> (2 - cx)) & 1;
  };
  const body = png(size, size, (px, py) => {
    if (px < 8 + 4 * S * label.length && py < 8 + 5 * S + 2) { const on = inLabel(px, py); return on ? [255, 255, 255] : [0, 0, 0]; }
    const edge = px === 0 || py === 0;                       // the tile's own edge, one pixel
    const grid = px % 8 === 0 || py % 8 === 0;                // a fine grid every 8 px
    const check = ((px >> 5) + (py >> 5)) % 2 ? 1.12 : 0.88;  // a 32 px checker
    const ramp = 0.85 + 0.3 * ((px + py) / (2 * size));       // a soft diagonal shade
    if (edge) return [240, 240, 240];
    return base.map(v => Math.round(Math.min(255, v * check * ramp * (grid ? 0.7 : 1))));
  });
  cache.set(key, body);
  return body;
}
// z, y, x as USGS's tile address writes them (.../tile/{z}/{y}/{x}).
const address = url => { const m = /\/(\d+)\/(\d+)\/(\d+)(?:\.\w+)?(?:\?.*)?$/.exec(new URL(url).pathname); return m ? { z: +m[1], y: +m[2], x: +m[3] } : null; };

// ---------- the routes ----------
export async function routeTiles(ctx, { mode = 'stub', latency = 0, dir = null, offline = false, size = 256 } = {}) {
  const counts = { tiles: 0, bytes: 0, fetched: 0 };
  if (mode === 'net') return counts;   // not routed: USGS's own servers, through the browser's network
  if (mode === 'stub') {
    await ctx.route(USGS, async r => {
      const a = address(r.request().url());
      if (latency) await sleep(latency);
      if (!a) return r.fulfill({ status: 404, headers: CORS, body: '' });
      const body = stubTile(a.z, a.x, a.y, size); counts.tiles++; counts.bytes += body.length;
      return r.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'image/png' }, body });
    });
    return counts;
  }
  if (mode !== 'cache' || !dir) throw new Error('routeTiles: mode is stub, or cache with a dir');
  const root = path.resolve(dir);
  if (root === REPO || root.startsWith(REPO + path.sep)) throw new Error(`routeTiles: keep the tile cache outside the repository (${root})`);
  fs.mkdirSync(root, { recursive: true });
  await ctx.route(USGS, async r => {
    const u = new URL(r.request().url());
    const key = path.join(root, u.host, u.pathname.replace(/[^a-zA-Z0-9/._-]/g, '_'));
    if (latency) await sleep(latency);
    if (fs.existsSync(key)) { const body = fs.readFileSync(key); counts.tiles++; counts.bytes += body.length; return r.fulfill({ status: 200, headers: { ...CORS, 'content-type': fs.readFileSync(`${key}.type`, 'utf8') }, body }); }
    if (fs.existsSync(`${key}.status`)) return r.fulfill({ status: +fs.readFileSync(`${key}.status`, 'utf8'), headers: CORS, body: '' });
    if (offline) return r.fulfill({ status: 404, headers: CORS, body: '' });
    let res = null;
    for (let i = 0; i < 3 && !res; i++) res = await fetch(u.href).catch(() => null);
    if (!res) return r.abort();
    fs.mkdirSync(path.dirname(key), { recursive: true });
    // A tile USGS does not have (open water far in) is kept as its answer, so it is not asked for again.
    if (!res.ok) { fs.writeFileSync(`${key}.status`, String(res.status)); return r.fulfill({ status: res.status, headers: CORS, body: '' }); }
    const body = Buffer.from(await res.arrayBuffer()), type = res.headers.get('content-type') || 'image/jpeg';
    fs.writeFileSync(key, body); fs.writeFileSync(`${key}.type`, type); counts.fetched++; counts.tiles++; counts.bytes += body.length;
    return r.fulfill({ status: 200, headers: { ...CORS, 'content-type': type }, body });
  });
  return counts;
}
