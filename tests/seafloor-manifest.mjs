// The seafloor manifest (site/map/seafloor/seafloor.json) checked against its
// contract, for the Node tests. The same rules as validate_manifest() in
// tools/relief/contract.py; tools/relief/README.md (Contracts, the manifest)
// says them in words. route() here is the reference the tests compare
// site/map/seafloor.js's route() with.
import crypto from 'node:crypto';

export const FORMAT = 1;
export const MIN_ZOOM = 7;
export const MAX_ZOOM = 14;
export const TOP_ZOOMS = [7, 11];
export const BAND_ZOOMS = [12, 14];
export const BAND_ZOOM = 10;
export const TILE_SIZE = 256;
export const RUNTIME_KEYS = ['status', 'under_forecast', 'guards', 'gates', 'verify'];
export const MANIFEST_KEYS = ['bounds', 'build', 'files', 'fixture', 'format', 'maxzoom', 'minzoom', 'option', 'settings', 'tileSize', 'under_forecast'];
export const FILE_KEYS = ['bounds', 'bytes', 'kind', 'name', 'rows', 'sha256', 'zooms'];
export const FILE_NAME = /^(top|b[1-9][0-9]*)-([0-9a-f]{8})\.pmtiles$/;

// The build id: 16 hex of the SHA-256 of the sorted file names, one a line.
export const buildId = names => crypto.createHash('sha256').update([...names].sort().join('\n') + '\n').digest('hex').slice(0, 16);

// The one file that holds tile z/x/y, or null (the map then answers the empty tile).
export function route(m, z, x, y) {
  if (z < m.minzoom || z > m.maxzoom) return null;
  const n = 2 ** z;
  if (!(x >= 0 && x < n && y >= 0 && y < n)) return null;
  for (const f of m.files) {
    if (z < f.zooms[0] || z > f.zooms[1]) continue;
    if (f.rows === null) return f.name;
    if (z < BAND_ZOOM) continue;
    const r = Math.floor(y / 2 ** (z - BAND_ZOOM));
    if (f.rows[0] <= r && r <= f.rows[1]) return f.name;
  }
  return null;
}

const isNum = v => typeof v === 'number' && Number.isFinite(v);
const isInt = v => Number.isInteger(v);
const boundsOk = b => Array.isArray(b) && b.length === 4 && b.every(isNum) && b[0] >= -180 && b[0] < b[2] && b[2] <= 180 && b[1] >= -85.06 && b[1] < b[3] && b[3] <= 85.06;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Every way a manifest breaks the contract (empty when it is good).
export function validateManifest(m) {
  const out = [];
  if (!m || typeof m !== 'object' || Array.isArray(m)) return ['the manifest must be an object'];
  for (const k of Object.keys(m)) if (!MANIFEST_KEYS.includes(k)) out.push(`${k} is not a manifest key`);
  for (const k of MANIFEST_KEYS) if (k !== 'fixture' && !(k in m)) out.push(`${k} is missing`);
  if (out.length) return out;
  if (m.format !== FORMAT) out.push(`format must be ${FORMAT}`);
  if (m.tileSize !== TILE_SIZE) out.push(`tileSize must be ${TILE_SIZE}`);
  if (m.minzoom !== MIN_ZOOM || m.maxzoom !== MAX_ZOOM) out.push(`zooms must be ${MIN_ZOOM} to ${MAX_ZOOM}`);
  if (!boundsOk(m.bounds)) out.push('bounds must be [west, south, east, north]');
  if (!isNum(m.under_forecast) || m.under_forecast < 0 || m.under_forecast > 1) out.push('under_forecast must be a number from 0 to 1');
  const s = m.settings && typeof m.settings === 'object' && !Array.isArray(m.settings) ? m.settings : null;
  if (!s || !Object.keys(s).length) out.push('settings must be the settings the tiles were made with');
  else for (const k of RUNTIME_KEYS) if (k in s) out.push(`settings must not hold ${k}`);
  if (!['A', 'B'].includes(m.option) || (s && m.option !== s.option)) out.push('option must be A or B, as in settings');
  if ('fixture' in m) {
    const f = m.fixture;
    const ok = f && typeof f === 'object' && same(Object.keys(f).sort(), ['from', 'kind', 'left_out']) && ['example', 'stub', 'cut'].includes(f.kind)
      && typeof f.from === 'string' && (f.left_out === null || (Array.isArray(f.left_out) && f.left_out.length === 3 && f.left_out.every(isInt)));
    if (!ok) out.push('fixture must be {"kind": "example"|"stub"|"cut", "from": text, "left_out": null or [z, x, y]}');
  }
  if (!Array.isArray(m.files) || !m.files.length) return [...out, 'files must list the archives'];
  const cap = s?.pack?.file_cap_bytes ?? 45e6, totalCap = s?.pack?.total_cap_bytes ?? 200e6;
  const names = [], tops = [], bands = [];
  m.files.forEach((f, i) => {
    const at = `files[${i}]`;
    if (!f || typeof f !== 'object' || !same(Object.keys(f).sort(), FILE_KEYS)) { out.push(`${at} must have exactly ${FILE_KEYS.join(', ')}`); return; }
    const mm = typeof f.name === 'string' && f.name.match(FILE_NAME);
    if (!mm) { out.push(`${at}.name must be top-<8 hex>.pmtiles or b<k>-<8 hex>.pmtiles`); return; }
    names.push(f.name);
    if (!(typeof f.sha256 === 'string' && /^[0-9a-f]{64}$/.test(f.sha256))) out.push(`${at}.sha256 must be 64 hex`);
    else if (mm[2] !== f.sha256.slice(0, 8)) out.push(`${at}.name must carry the first 8 hex of its sha256`);
    if (!isInt(f.bytes) || f.bytes <= 0) out.push(`${at}.bytes must be a whole number above 0`);
    else if (f.bytes >= cap) out.push(`${at} is ${f.bytes} bytes: the cap is ${cap}`);
    if (!boundsOk(f.bounds)) out.push(`${at}.bounds must be [west, south, east, north]`);
    else if (boundsOk(m.bounds)) {
      const [b, B] = [f.bounds, m.bounds];
      if (b[0] < B[0] - 1e-9 || b[1] < B[1] - 1e-9 || b[2] > B[2] + 1e-9 || b[3] > B[3] + 1e-9) out.push(`${at}.bounds must lie inside the manifest bounds`);
    }
    if (mm[1] === 'top') {
      tops.push(f);
      if (f.kind !== 'top' || !same(f.zooms, TOP_ZOOMS) || f.rows !== null) out.push(`${at}: the top file has kind "top", zooms [7, 11] and rows null`);
    } else {
      bands.push([Number(mm[1].slice(1)), f]);
      if (f.kind !== 'band' || !same(f.zooms, BAND_ZOOMS)) out.push(`${at}: a band has kind "band" and zooms [12, 14]`);
      if (!(Array.isArray(f.rows) && f.rows.length === 2 && f.rows.every(isInt) && f.rows[0] <= f.rows[1])) out.push(`${at}.rows must be [first, last] z10 rows`);
    }
  });
  if (tops.length !== 1) out.push('there must be exactly one top file');
  if (!same(bands.map(b => b[0]), bands.map((_, i) => i + 1))) out.push('bands must be b1, b2, ... in order, after the top file');
  else if (m.files[0] !== tops[0]) out.push('the top file comes first');
  for (let i = 1; i < bands.length; i++) {
    const [a, b] = [bands[i - 1][1], bands[i][1]];
    if (Array.isArray(a.rows) && Array.isArray(b.rows) && b.rows[0] !== a.rows[1] + 1) out.push(`${b.name} must start on the z10 row after ${a.name} ends`);
  }
  // The bands cover the box: from the z10 row of its north edge to that of its south
  // edge (pack's box rows), so no z12 to z14 tile inside it falls to the empty tile.
  if (boundsOk(m.bounds)) {
    const ty = lat => { const r = (lat * Math.PI) / 180; return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** BAND_ZOOM; };
    const y0 = Math.floor(ty(m.bounds[3])), y1 = Math.ceil(ty(m.bounds[1]));
    const first = bands[0]?.[1]?.rows, last = bands.at(-1)?.[1]?.rows;
    if (!bands.length || (Array.isArray(first) && first[0] > y0) || (Array.isArray(last) && last[1] < y1 - 1)) out.push(`the bands must cover the z10 rows of the bounds, ${y0} to ${y1 - 1}`);
  }
  if (new Set(names).size !== names.length) out.push('file names must differ');
  if (m.files.every(f => isInt(f?.bytes))) {
    const total = m.files.reduce((t, f) => t + f.bytes, 0);
    if (total > totalCap) out.push(`the files add up to ${total} bytes: the cap is ${totalCap}`);
  }
  if (!(typeof m.build === 'string' && /^[0-9a-f]{16}$/.test(m.build))) out.push('build must be 16 hex');
  else if (names.length && m.build !== buildId(names)) out.push('build must be buildId() of the file names');
  return out;
}
