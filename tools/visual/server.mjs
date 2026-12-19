// A static server for the Hot Map like GitHub Pages: the page's code from a
// working tree's site/, text files gzipped as Pages sends them, byte ranges
// for the chart tiles (.pmtiles). For the visual tools and tests.
//
//   node tools/visual/server.mjs [--root <worktree>] [--port 8080]
//        [--snap <dir> [--record]] [--overlay /map/fc/=<dir>]
//
// --snap: the data (the report, ratings, rules, forecast, spots count) comes
// from a frozen copy instead of site/, so two working trees can be compared
// on the same data and differ only in code. A data file the copy lacks is a
// 404, as Pages answers for a file an update did not publish; with --record
// it is fetched once from the live site and kept in the copy. A file may be
// kept gzipped (name.json.gz) and is then sent as Pages sends it.
// --overlay: every file under a path from a folder (tests/fixtures/
// forecast-2026-12-19/fc for /map/fc/); nothing under it comes from site/.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LIVE = 'https://prompt-design-portfolio.github.io/nvr-bay';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.pmtiles': 'application/octet-stream', '.pbf': 'application/x-protobuf', '.svg': 'image/svg+xml' };
const TEXT = /\.(html|js|mjs|css|json|svg|webmanifest)$/;
// The files each update writes (as the scheduled job publishes them).
export const isData = p => /^\/(data\/|map\/ratings\/|map\/rules\/|map\/fc(-[a-z]+)?\/|map\/spots\.json$)/.test(p);

// A file in a folder, kept plain or gzipped: { file, gz } or null.
function find(dir, rel) {
  const f = path.join(dir, rel);
  if (!f.startsWith(path.resolve(dir))) return null;
  if (fs.existsSync(f) && fs.statSync(f).isFile()) return { file: f, gz: false };
  if (fs.existsSync(`${f}.gz`)) return { file: `${f}.gz`, gz: true };
  return null;
}

export async function startServer({ root = REPO, snap = null, overlays = [], record = false, port = 0, log = null } = {}) {
  const SITE = path.join(path.resolve(root), 'site');
  const counts = { requests: 0, bytes: 0, missing: [] };
  const server = http.createServer(async (req, res) => {
    try {
      const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      let hit = null;
      const ov = overlays.find(o => p.startsWith(o.prefix));
      if (ov) hit = find(ov.dir, p.slice(ov.prefix.length));
      else if (snap && isData(p)) {
        hit = find(snap, p);
        if (!hit && record && !fs.existsSync(path.join(snap, `${p}.404`))) {
          const r = await fetch(LIVE + p).catch(() => null), f = path.join(snap, p);
          fs.mkdirSync(path.dirname(f), { recursive: true });
          if (r?.ok) { fs.writeFileSync(f, Buffer.from(await r.arrayBuffer())); hit = { file: f, gz: false }; } else fs.writeFileSync(`${f}.404`, '');
        }
      } else {
        let f = path.join(SITE, p);
        if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
        if (f.startsWith(SITE) && fs.existsSync(f)) hit = { file: f, gz: false };
      }
      if (!hit) { if (ov || (snap && isData(p))) counts.missing.push(p); res.writeHead(404); return res.end(); }
      counts.requests++;
      const type = TYPES[path.extname(hit.gz ? hit.file.slice(0, -3) : hit.file)] || 'application/octet-stream';
      const head = { 'content-type': type, 'access-control-allow-origin': '*', 'cache-control': 'max-age=600' };
      if (hit.gz) { const z = fs.readFileSync(hit.file); counts.bytes += z.length; res.writeHead(200, { ...head, 'content-encoding': 'gzip', 'content-length': z.length }); return res.end(z); }
      const size = fs.statSync(hit.file).size;
      const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
      if (m) {
        const a = +m[1], b = m[2] ? Math.min(+m[2], size - 1) : size - 1; counts.bytes += b - a + 1;
        res.writeHead(206, { ...head, 'accept-ranges': 'bytes', 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 });
        return fs.createReadStream(hit.file, { start: a, end: b }).pipe(res);
      }
      if (TEXT.test(hit.file)) { const z = zlib.gzipSync(fs.readFileSync(hit.file)); counts.bytes += z.length; res.writeHead(200, { ...head, 'content-encoding': 'gzip', 'content-length': z.length }); return res.end(z); }
      counts.bytes += size;
      res.writeHead(200, { ...head, 'accept-ranges': 'bytes', 'content-length': size }); fs.createReadStream(hit.file).pipe(res);
    } catch (e) { log?.(`server: ${e.message}`); res.writeHead(500); res.end(); }
  });
  await new Promise(r => server.listen(port, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, counts, close: () => new Promise(r => server.close(r)) };
}

// As a command: serve until stopped.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = k => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : null; };
  const overlays = process.argv.flatMap((a, i) => (a === '--overlay' ? [process.argv[i + 1]] : [])).map(o => { const [prefix, dir] = o.split('='); return { prefix, dir: path.resolve(dir) }; });
  const srv = await startServer({ root: arg('root') || REPO, snap: arg('snap') && path.resolve(arg('snap')), overlays, record: process.argv.includes('--record'), port: +(arg('port') || 8080), log: console.log });
  console.log(`Serving ${path.join(path.resolve(arg('root') || REPO), 'site')} at ${srv.url}/map/`);
}
