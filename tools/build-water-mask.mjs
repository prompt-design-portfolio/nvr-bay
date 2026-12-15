// Builds the Hot Map's two water pictures, from NOAA's chart tiles
// (bay.pmtiles) and, where there are no charts, USGS's National
// Hydrography water (public domain):
//   site/map/water.png  where it is water (1) or land (0), in plain longitude
//                       and latitude; the forecast colour is drawn on water only.
//   site/map/water-fill.png  navy where it is water outside the fine charts,
//                       see-through elsewhere, in the map's own (Mercator)
//                       projection; it covers the satellite picture's gaps over
//                       open water (USGS has no imagery there from zoom 9 in).
//   site/map/water.js   where each picture lies, read by the map.
// Run: node tools/build-water-mask.mjs   (needs the network for USGS)
import { createRequire } from 'module';
import http from 'http'; import fs from 'fs'; import path from 'path'; import zlib from 'zlib';
const { chromium } = createRequire(import.meta.url)('playwright');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'site');
// The whole area the map can be moved over (its maxBounds), and the sizes made.
export const MASK = { lon0: -78.2, lon1: -75.0, lat0: 37.4, lat1: 40.1, w: 2304, h: 2496 };
const RENDER = { w: 2600, h: 2900 };
const HYDRO = 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSHydroCached/MapServer/tile/{z}/{y}/{x}';
const IMAGERY = 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}';
export const FILL = [23, 58, 89]; // #173a59, the chart's middle depth blue
export const LAND = [58, 62, 56];  // a dull land green-grey, where USGS shows black over land (for example a military range)

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const srv = http.createServer((q, r) => {
  const p = decodeURIComponent(new URL(q.url, 'http://x').pathname);
  if (p === '/mask.html') { r.writeHead(200, { 'content-type': 'text/html' }); return r.end(`<!doctype html><body style="margin:0"><div id="m" style="width:${RENDER.w}px;height:${RENDER.h}px"></div><script src="/map/vendor/maplibre-gl.js"></script><script src="/map/vendor/pmtiles.js"></script></body>`); }
  const f = path.join(ROOT, p); if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  const st = fs.statSync(f), range = q.headers.range;
  if (range) { const [a, b] = range.replace('bytes=', '').split('-').map(Number); const end = isNaN(b) ? st.size - 1 : b; r.writeHead(206, { 'content-range': `bytes ${a}-${end}/${st.size}`, 'content-length': end - a + 1, 'accept-ranges': 'bytes' }); return fs.createReadStream(f, { start: a, end }).pipe(r); }
  r.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
}).listen(0);
const port = srv.address().port;
const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await b.newPage({ viewport: { width: RENDER.w, height: RENDER.h } });
page.setDefaultTimeout(600000);
await page.goto(`http://localhost:${port}/mask.html`);
const out = await page.evaluate(async ({ M, R, port, HYDRO, IMAGERY }) => {
  const protocol = new pmtiles.Protocol(); maplibregl.addProtocol('pmtiles', protocol.tile);
  const W = '#fff', K = '#000', fill = (id, layer) => ({ id, type: 'fill', source: 'bay', 'source-layer': layer, layout: { visibility: 'none' }, paint: { 'fill-color': W, 'fill-antialias': false } });
  const map = new maplibregl.Map({ container: 'm', attributionControl: false, interactive: false, fadeDuration: 0, preserveDrawingBuffer: true, pixelRatio: 1,
    bounds: [[M.lon0, M.lat0], [M.lon1, M.lat1]], fitBoundsOptions: { padding: 0 },
    style: { version: 8, sources: { bay: { type: 'vector', url: `pmtiles://http://localhost:${port}/map/bay.pmtiles` }, hydro: { type: 'raster', tiles: [HYDRO], tileSize: 256, maxzoom: 16 }, img: { type: 'raster', tiles: [IMAGERY], tileSize: 256, maxzoom: 16 } }, layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': K } },
      { id: 'hydro', type: 'raster', source: 'hydro', layout: { visibility: 'none' }, paint: { 'raster-fade-duration': 0 } },
      { id: 'img', type: 'raster', source: 'img', layout: { visibility: 'none' }, paint: { 'raster-fade-duration': 0 } },
      fill('d4', 'depth4'), fill('d5', 'depth5'), fill('l4', 'land4'), fill('l5', 'land5'),
    ] } });
  await new Promise(ok => map.once('idle', ok));
  const cw = map.getCanvas().width, ch = map.getCanvas().height;
  // One render: which layers show, and which colour each draws in; returns a 0/1 grid.
  async function shot(show, colours = {}, test = d => d[0] > 127) {
    for (const id of ['hydro', 'img', 'd4', 'd5', 'l4', 'l5']) map.setLayoutProperty(id, 'visibility', show.includes(id) ? 'visible' : 'none');
    for (const [id, c] of Object.entries(colours)) map.setPaintProperty(id, 'fill-color', c);
    map.triggerRepaint(); await new Promise(ok => map.once('idle', ok)); await new Promise(ok => setTimeout(ok, 300)); map.triggerRepaint(); await new Promise(ok => map.once('idle', ok));
    const sc = document.createElement('canvas'); sc.width = cw; sc.height = ch; const g = sc.getContext('2d'); g.drawImage(map.getCanvas(), 0, 0);
    const d = g.getImageData(0, 0, cw, ch).data, o = new Uint8Array(cw * ch);
    for (let i = 0; i < o.length; i++) o[i] = test(d.subarray(i * 4, i * 4 + 3)) ? 1 : 0;
    return o;
  }
  const chartWater = await shot(['d4', 'd5', 'l4', 'l5'], { d4: W, d5: W, l4: K, l5: K });
  const charted = await shot(['d4', 'd5', 'l4', 'l5'], { d4: W, d5: W, l4: W, l5: W });
  const charted5 = await shot(['d5', 'l5'], { d5: W, l5: W });
  // USGS water: its light blue (about 203, 231, 255). Creek lines and lettering
  // are thin, so they are opened away (shrink by 2 pixels, then grow back).
  let hyd = await shot(['hydro'], {}, d => d[2] > 200 && d[1] > 180 && d[0] > 140);
  const morph = (a, grow) => { const o = new Uint8Array(a.length);
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) { let v = grow ? 0 : 1;
      for (let dy = -1; dy <= 1 && (grow ? !v : v); dy++) for (let dx = -1; dx <= 1; dx++) { const yy = y + dy, xx = x + dx; const p = yy < 0 || yy >= ch || xx < 0 || xx >= cw ? 0 : a[yy * cw + xx]; if (grow ? p : !p) { v = grow ? 1 : 0; break; } }
      o[y * cw + x] = v; } return o; };
  hyd = morph(morph(morph(morph(hyd, false), false), true), true);
  // The display fill: water outside the fine (band 5) charts, in render space.
  // Where the satellite picture is black over land: shown in a plain land colour.
  let gap = await shot(['img'], {}, d => d[0] < 14 && d[1] < 14 && d[2] < 14);
  gap = morph(morph(gap, false), true);
  const fillBits = new Uint8Array(cw * ch);
  // Outside the fine charts the fill uses the same water as the forecast mask:
  // the coarse (band 4) chart's water where it is charted, USGS water
  // elsewhere. USGS alone (thinned as above) drops creeks narrower than about
  // half a kilometre, so the navy stopped in a straight line at the edge of a
  // fine chart cell, for example in the creek at Breedens Point (red team P26).
  for (let i = 0; i < fillBits.length; i++) { const wet = charted[i] ? chartWater[i] : hyd[i]; fillBits[i] = wet && !charted5[i] ? 1 : (gap[i] && !wet ? 2 : 0); }
  const tl = map.unproject([0, 0]), br = map.unproject([cw, ch]);
  // The forecast mask: chart water where charted, USGS water elsewhere, in longitude and latitude.
  const water = new Uint8Array(M.w * M.h);
  for (let y = 0; y < M.h; y++) { const lat = M.lat1 - (y + 0.5) / M.h * (M.lat1 - M.lat0);
    for (let x = 0; x < M.w; x++) { const lon = M.lon0 + (x + 0.5) / M.w * (M.lon1 - M.lon0);
      const p = map.project([lon, lat]); const px = Math.min(cw - 1, Math.max(0, Math.round(p.x))), py = Math.min(ch - 1, Math.max(0, Math.round(p.y))), i = py * cw + px;
      water[y * M.w + x] = charted[i] ? chartWater[i] : hyd[i]; } }
  const pack = (a, w, h, depth = 1) => { const per = 8 / depth, rb = Math.ceil(w / per), o = new Uint8Array(rb * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = a[y * w + x]; if (v) o[y * rb + Math.floor(x / per)] |= v << (8 - depth * (x % per + 1)); }
    let s = ''; for (let i = 0; i < o.length; i += 0x8000) s += String.fromCharCode(...o.subarray(i, i + 0x8000)); return btoa(s); };
  return { water: pack(water, M.w, M.h), fill: pack(fillBits, cw, ch, 2), cw, ch, corners: [[tl.lng, tl.lat], [br.lng, tl.lat], [br.lng, br.lat], [tl.lng, br.lat]] };
}, { M: MASK, R: RENDER, port, HYDRO, IMAGERY });
await b.close(); srv.close();

// One-bit PNGs: greyscale for the mask, a two-colour palette (see-through, navy) for the fill.
const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = buf => { let c = 0xffffffff; for (const x of buf) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
function png(b64, w, h, palette, depth = 1) {
  const bits = Buffer.from(b64, 'base64'), rb = Math.ceil(w * depth / 8), raw = Buffer.alloc((rb + 1) * h);
  for (let y = 0; y < h; y++) bits.copy(raw, y * (rb + 1) + 1, y * rb, (y + 1) * rb);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = depth; ihdr[9] = palette ? 3 : 0;
  const extra = palette ? [chunk('PLTE', Buffer.from([0, 0, 0, ...palette.flat()])), chunk('tRNS', Buffer.from([0, ...palette.map(() => 255)]))] : [];
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), ...extra, chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
fs.writeFileSync(path.join(ROOT, 'map/water.png'), png(out.water, MASK.w, MASK.h));
fs.writeFileSync(path.join(ROOT, 'map/water-fill.png'), png(out.fill, out.cw, out.ch, [FILL, LAND], 2));
const r6 = x => Math.round(x * 1e6) / 1e6;
fs.writeFileSync(path.join(ROOT, 'map/water.js'), `// Made by tools/build-water-mask.mjs; do not edit by hand.
// water.png: water (1) or land (0) in plain longitude and latitude, for the forecast colour.
// water-fill.png: navy over water outside the fine charts, and a land colour where the satellite\n// picture is black over land, in the map's projection; its corners.
export const WATER = { src: 'water.png', lon0: ${MASK.lon0}, lon1: ${MASK.lon1}, lat0: ${MASK.lat0}, lat1: ${MASK.lat1} };
export const WATER_FILL = { src: 'water-fill.png', coordinates: ${JSON.stringify(out.corners.map(p => p.map(r6)))} };
`);
for (const f of ['water.png', 'water-fill.png']) console.log(f, Math.round(fs.statSync(path.join(ROOT, 'map', f)).size / 1024) + ' KB');
