// Builds site/map/water.png: where the Bay is water (white) and where it is
// land or off the charts (black), in plain longitude and latitude, from the
// map's own NOAA chart tiles (bay.pmtiles). The forecast picture uses it so
// its colour is drawn on the water only, never over the land in the
// satellite picture. Run: node tools/build-water-mask.mjs
import { createRequire } from 'module';
import http from 'http'; import fs from 'fs'; import path from 'path'; import zlib from 'zlib';
const { chromium } = createRequire(import.meta.url)('playwright');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'site');
export const MASK = { lon0: -77.45, lon1: -75.55, lat0: 37.8, lat1: 39.72, w: 1536, h: 2000 };
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const srv = http.createServer((q, r) => {
  const p = decodeURIComponent(new URL(q.url, 'http://x').pathname);
  if (p === '/mask.html') { r.writeHead(200, { 'content-type': 'text/html' }); return r.end(`<!doctype html><body style="margin:0"><div id="m" style="width:${2 * MASK.w}px;height:${2 * MASK.h}px"></div><script src="/map/vendor/maplibre-gl.js"></script><script src="/map/vendor/pmtiles.js"></script></body>`); }
  const f = path.join(ROOT, p); if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  const st = fs.statSync(f), range = q.headers.range;
  if (range) { const [a, b] = range.replace('bytes=', '').split('-').map(Number); const end = isNaN(b) ? st.size - 1 : b; r.writeHead(206, { 'content-range': `bytes ${a}-${end}/${st.size}`, 'content-length': end - a + 1, 'accept-ranges': 'bytes' }); return fs.createReadStream(f, { start: a, end }).pipe(r); }
  r.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
}).listen(0);
const port = srv.address().port;
const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await b.newPage({ viewport: { width: 2 * MASK.w, height: 2 * MASK.h } });
await page.goto(`http://localhost:${port}/mask.html`);
const png = await page.evaluate(async ({ M, port }) => {
  const protocol = new pmtiles.Protocol(); maplibregl.addProtocol('pmtiles', protocol.tile);
  const water = '#fff', land = '#000';
  const map = new maplibregl.Map({ container: 'm', attributionControl: false, interactive: false, fadeDuration: 0, preserveDrawingBuffer: true, pixelRatio: 1,
    bounds: [[M.lon0, M.lat0], [M.lon1, M.lat1]], fitBoundsOptions: { padding: 0 },
    style: { version: 8, sources: { bay: { type: 'vector', url: `pmtiles://http://localhost:${port}/map/bay.pmtiles` } }, layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': land } },
      { id: 'd4', type: 'fill', source: 'bay', 'source-layer': 'depth4', paint: { 'fill-color': water, 'fill-antialias': false } },
      { id: 'd5', type: 'fill', source: 'bay', 'source-layer': 'depth5', paint: { 'fill-color': water, 'fill-antialias': false } },
      { id: 'l4', type: 'fill', source: 'bay', 'source-layer': 'land4', paint: { 'fill-color': land, 'fill-antialias': false } },
      { id: 'l5', type: 'fill', source: 'bay', 'source-layer': 'land5', paint: { 'fill-color': land, 'fill-antialias': false } },
    ] } });
  await new Promise(ok => map.once('idle', ok));
  const src = map.getCanvas(), sc = document.createElement('canvas'); sc.width = src.width; sc.height = src.height;
  const sg = sc.getContext('2d'); sg.drawImage(src, 0, 0); const sd = sg.getImageData(0, 0, sc.width, sc.height).data;
  // Resample to plain longitude and latitude: each output pixel reads the map
  // where its centre falls (the map is Mercator).
  const rowBytes = Math.ceil(M.w / 8), bits = new Uint8Array(rowBytes * M.h);
  for (let y = 0; y < M.h; y++) { const lat = M.lat1 - (y + 0.5) / M.h * (M.lat1 - M.lat0);
    for (let x = 0; x < M.w; x++) { const lon = M.lon0 + (x + 0.5) / M.w * (M.lon1 - M.lon0);
      const p = map.project([lon, lat]); const px = Math.min(sc.width - 1, Math.max(0, Math.round(p.x))), py = Math.min(sc.height - 1, Math.max(0, Math.round(p.y)));
      if (sd[(py * sc.width + px) * 4] > 127) bits[y * rowBytes + (x >> 3)] |= 0x80 >> (x & 7); } }
  let bin = ''; for (let i = 0; i < bits.length; i += 0x8000) bin += String.fromCharCode(...bits.subarray(i, i + 0x8000));
  return btoa(bin);
}, { M: MASK, port });
await b.close(); srv.close();
// A one-bit greyscale PNG: small, and read by the browser like any image.
const bits = Buffer.from(png, 'base64'), rowBytes = Math.ceil(MASK.w / 8);
const raw = Buffer.alloc((rowBytes + 1) * MASK.h);
for (let y = 0; y < MASK.h; y++) bits.copy(raw, y * (rowBytes + 1) + 1, y * rowBytes, (y + 1) * rowBytes);
const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = buf => { let c = 0xffffffff; for (const x of buf) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(MASK.w, 0); ihdr.writeUInt32BE(MASK.h, 4); ihdr[8] = 1; ihdr[9] = 0;
const file = path.join(ROOT, 'map', 'water.png');
fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]));
console.log(`water.png: ${MASK.w} x ${MASK.h}, ${Math.round(fs.statSync(file).size / 1024)} KB`);
