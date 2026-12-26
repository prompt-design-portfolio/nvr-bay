// The seafloor's files (site/map/seafloor/, made by tools/relief/pack.py) and
// the test fixtures shaped like them (tests/fixtures/seafloor-*/): the
// manifest keeps its contract (tests/seafloor-manifest.mjs); every file it
// lists is there, whole, named after its own SHA-256, under GitHub's limits,
// a clustered WebP archive of its zooms inside the charts' box, holding only
// tiles the router sends to it; no metadata holds a depth figure; the site's
// files match tools/relief/sources.json and build.json, and its settings are
// config.json's; a fixture is small, leaves its named tile out, and a cut was
// made from the files and the manifest that are in the site now. Before the
// seafloor is built, site/map/seafloor/ is absent and its tests skip with a
// note; once tools/relief/build.json records a build's files, or a cut is in
// tests/fixtures/, a missing site/map/seafloor/ fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { validateManifest, route, RUNTIME_KEYS } from './seafloor-manifest.mjs';
import { pmHeader } from './pm-header.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SITE = path.join(ROOT, 'site', 'map', 'seafloor');
const FIX = path.join(ROOT, 'tests', 'fixtures');
const json = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
const config = json(path.join(ROOT, 'tools', 'relief', 'config.json'));
// The charts' box (tools/depth/build-depth.py chart_box), which the seafloor never passes.
const BOX = [-77.475, 36.6, -75.3, 39.675];
const DEPTH_FIGURE = /\d\s*(m|ft|metres|meters|feet)\b/i;
const FILE_CAP = 45e6, GIT_LIMIT = 100e6, FIXTURE_CAP = 3.5e6;   // FIXTURE_CAP_BYTES in tools/relief/pack.py
const notes = o => (o && typeof o === 'object' && !Array.isArray(o)
  ? Object.fromEntries(Object.entries(o).filter(([k]) => !k.startsWith('_')).map(([k, v]) => [k, notes(v)])) : o);

// ---------- a small PMTiles v3 reader: header, metadata, every tile's place ----------
const u64 = (b, o) => Number(b.readBigUInt64LE(o));
function header(b) {
  return { rootOffset: u64(b, 8), rootLength: u64(b, 16), metadataOffset: u64(b, 24), metadataLength: u64(b, 32),
    leafOffset: u64(b, 40), leafLength: u64(b, 48), dataOffset: u64(b, 56), dataLength: u64(b, 64), addressed: u64(b, 72),
    clustered: b[96], internal: b[97], tileCompression: b[98], tileType: b[99], minZoom: b[100], maxZoom: b[101],
    bounds: [b.readInt32LE(102), b.readInt32LE(106), b.readInt32LE(110), b.readInt32LE(114)].map(v => v / 1e7) };
}
const inflate = (h, b) => (h.internal === 2 ? zlib.gunzipSync(b) : b);
function directory(buf) {
  let p = 0;
  const v = () => { let r = 0, s = 1, c; do { c = buf[p++]; r += (c & 0x7f) * s; s *= 128; } while (c & 0x80); return r; };
  const n = v(), e = [];
  let id = 0;
  for (let i = 0; i < n; i++) { id += v(); e.push({ id }); }
  for (const x of e) x.run = v();
  for (const x of e) x.length = v();
  e.forEach((x, i) => { const o = v(); x.offset = o === 0 && i > 0 ? e[i - 1].offset + e[i - 1].length : o - 1; });
  return e;
}
// The PMTiles tile id (Hilbert order within each zoom) back to z/x/y, as the spec has it.
function zxy(id) {
  let acc = 0;
  for (let z = 0; z < 27; z++) {
    const n = 4 ** z;
    if (acc + n > id) {
      let t = id - acc, s = 1, x = 0, y = 0;
      while (s < 2 ** z) {
        const rx = 1 & (t / 2), ry = 1 & (t ^ rx);
        if (ry === 0) { if (rx === 1) { x = s - 1 - x; y = s - 1 - y; } [x, y] = [y, x]; }
        x += s * rx; y += s * ry; t /= 4; s *= 2;
      }
      return [z, x, y];
    }
    acc += n;
  }
  throw new Error(`tile id ${id}`);
}
function archive(file) {
  const b = fs.readFileSync(file), h = header(b);
  const meta = inflate(h, b.subarray(h.metadataOffset, h.metadataOffset + h.metadataLength)).toString('utf8');
  const tiles = new Map();
  const walk = (off, len) => {
    for (const e of directory(inflate(h, b.subarray(off, off + len)))) {
      if (e.run === 0) { walk(h.leafOffset + e.offset, e.length); continue; }
      for (let k = 0; k < e.run; k++) tiles.set(zxy(e.id + k).join('/'), b.subarray(h.dataOffset + e.offset, h.dataOffset + e.offset + e.length));
    }
  };
  walk(h.rootOffset, h.rootLength);
  return { bytes: b, header: h, metaText: meta, meta: JSON.parse(meta), tiles };
}

// ---------- which folders there are ----------
const folders = [];
if (fs.existsSync(path.join(SITE, 'seafloor.json'))) folders.push({ label: 'site/map/seafloor', dir: SITE, site: true });
for (const n of fs.existsSync(FIX) ? fs.readdirSync(FIX).sort() : []) {
  if (/^seafloor-/.test(n) && fs.existsSync(path.join(FIX, n, 'seafloor.json'))) folders.push({ label: `tests/fixtures/${n}`, dir: path.join(FIX, n), site: false });
}
const groups = fs.readdirSync(path.join(ROOT, 'config/groups')).filter(f => f.endsWith('.json')).map(f => json(path.join(ROOT, 'config/groups', f)));
// build.json records the build that is in the site, and a cut is made from the
// site's files: with either, a missing site/map/seafloor/ is a fault, not a
// seafloor not built yet.
const RECORD = path.join(ROOT, 'tools', 'relief', 'build.json');
const record = fs.existsSync(RECORD) ? json(RECORD) : null;
const cuts = folders.filter(f => !f.site && json(path.join(f.dir, 'seafloor.json')).fixture?.kind === 'cut');
const missing = folders.some(f => f.site) ? null
  : Array.isArray(record?.files) && record.files.length > 0 ? `tools/relief/build.json records build ${record.build} but site/map/seafloor/seafloor.json is missing`
  : cuts.length > 0 ? `${cuts[0].label} is a cut of the built files but site/map/seafloor/seafloor.json is missing` : null;

test('the PMTiles header reader gives the clustered and compression bytes', () => {
  const d = pmHeader(path.join(ROOT, 'site', 'map', 'depth.pmtiles'));
  assert.equal(d.clustered, 1); assert.equal(d.internalCompression, 2); assert.equal(d.tileCompression, 1); assert.equal(d.tileType, 4);
  // And this file's own reader agrees with it.
  const a = archive(path.join(ROOT, 'site', 'map', 'depth.pmtiles'));
  assert.equal(a.header.clustered, d.clustered); assert.equal(a.header.minZoom, d.minZoom);
  assert.equal(a.tiles.size, a.header.addressed);
  for (const k of a.tiles.keys()) {
    const [z, x, y] = k.split('/').map(Number);
    assert.ok(z >= d.minZoom && z <= d.maxZoom && x >= 0 && y >= 0 && x < 2 ** z && y < 2 ** z, k);
  }
  assert.deepEqual([...new Set([...a.tiles.keys()].map(k => +k.split('/')[0]))].sort((p, q) => p - q),
    Array.from({ length: d.maxZoom - d.minZoom + 1 }, (_, i) => d.minZoom + i));
});

test('the Hilbert tile ids decode as the PMTiles spec says', () => {
  assert.deepEqual(zxy(0), [0, 0, 0]);
  assert.deepEqual([1, 2, 3, 4].map(zxy), [[1, 0, 0], [1, 0, 1], [1, 1, 1], [1, 1, 0]]);
  assert.deepEqual(zxy(19078479), [12, 3423, 1763]); // the spec's example
  assert.deepEqual(zxy(138161355), [14, 4715, 6293]); // the stub's tile left out (pmtiles.tile.zxy_to_tileid)
});

if (!folders.some(f => f.site)) test('site/map/seafloor/ is there once a build is recorded or cut', t => {
  if (missing) assert.fail(missing);
  t.skip('no site/map/seafloor/seafloor.json, and build.json lists no files: the seafloor is not built yet (tools/relief/README.md)');
});

for (const { label, dir, site } of folders) {
  const m = json(path.join(dir, 'seafloor.json'));

  test(`${label}: the manifest keeps its contract`, () => {
    assert.deepEqual(validateManifest(m), []);
    if (site) assert.ok(!('fixture' in m), 'the site\'s manifest is not a fixture');
    else assert.ok(['stub', 'cut'].includes(m.fixture?.kind), 'a fixture says what kind it is');
    for (const k of RUNTIME_KEYS) assert.ok(!(k in m.settings), `settings hold ${k}`);
    const b = m.bounds;
    assert.ok(b[0] >= BOX[0] - 1e-6 && b[1] >= BOX[1] - 1e-6 && b[2] <= BOX[2] + 1e-6 && b[3] <= BOX[3] + 1e-6, `bounds ${b} pass the charts' box`);
    if (m.settings.coverage === 'all') {
      for (const g of groups) {
        const f = g.files?.tiles && path.join(ROOT, 'site', g.files.tiles);
        if (!f || !fs.existsSync(f)) continue;
        const c = pmHeader(f);
        assert.ok(b[0] <= c.w + 1e-6 && b[1] <= c.s + 1e-6 && b[2] >= c.e - 1e-6 && b[3] >= c.n - 1e-6, `${g.id}: charts outside the seafloor's bounds`);
      }
    }
  });

  test(`${label}: every file is whole, named after its hash, under the caps, and holds only its own tiles`, () => {
    let total = 0;
    for (const f of m.files) {
      const p = path.join(dir, f.name);
      assert.ok(fs.existsSync(p), `${f.name} is missing`);
      const a = archive(p);
      total += a.bytes.length;
      assert.equal(a.bytes.length, f.bytes, `${f.name}: size`);
      const h = sha256(a.bytes);
      assert.equal(h, f.sha256, `${f.name}: SHA-256`);
      assert.equal(f.name.match(/-([0-9a-f]{8})\.pmtiles$/)[1], h.slice(0, 8), `${f.name}: the name carries its hash`);
      assert.ok(a.bytes.length < FILE_CAP, `${f.name} is ${a.bytes.length} bytes`);
      const ph = pmHeader(p);
      assert.equal(ph.tileType, 4, 'WebP'); assert.equal(ph.tileCompression, 1, 'no tile compression'); assert.equal(ph.clustered, 1, 'clustered');
      assert.deepEqual([ph.minZoom, ph.maxZoom], f.zooms);
      assert.deepEqual([ph.w, ph.s, ph.e, ph.n].map(v => Math.round(v * 1e7)), f.bounds.map(v => Math.round(v * 1e7)));
      assert.ok(ph.w >= BOX[0] - 1e-6 && ph.s >= BOX[1] - 1e-6 && ph.e <= BOX[2] + 1e-6 && ph.n <= BOX[3] + 1e-6, `${f.name}: header bounds`);
      assert.ok(a.header.rootOffset + a.header.rootLength <= 16384, 'the root directory is in the first 16384 bytes');
      // Metadata: no depth figure, no build id, and it says what the manifest says.
      assert.equal(DEPTH_FIGURE.exec(a.metaText), null, `${f.name}: a depth figure in the metadata`);
      assert.ok(!('build' in a.meta));
      assert.deepEqual([a.meta.kind, a.meta.zooms, a.meta.rows], [f.kind, f.zooms, f.rows]);
      assert.deepEqual(a.meta.settings, m.settings);
      assert.match(a.meta.attribution, /BlueTopo/); assert.match(a.meta.attribution, /Not for navigation/);
      assert.match(a.meta.description, /not for navigation/);
      assert.equal(a.tiles.size, a.header.addressed);
      for (const [k, t] of a.tiles) {
        const [z, x, y] = k.split('/').map(Number);
        assert.equal(route(m, z, x, y), f.name, `${f.name} holds ${k}, which the router sends to ${route(m, z, x, y)}`);
        assert.ok(t.subarray(0, 4).toString() === 'RIFF' && t.subarray(8, 12).toString() === 'WEBP', `${k} is not WebP`);
      }
    }
    assert.ok(total <= (m.settings.pack?.total_cap_bytes ?? 200e6), `the files add up to ${total} bytes`);
    if (!site) {
      const all = total + fs.statSync(path.join(dir, 'seafloor.json')).size;
      assert.ok(all <= FIXTURE_CAP, `the fixture is ${all} bytes: the cap is ${FIXTURE_CAP}`);
    }
  });

  if (site) {
    test(`${label}: the files match tools/relief/sources.json and build.json, and the settings are config.json's`, () => {
      const src = json(path.join(ROOT, 'tools', 'relief', 'sources.json')), rec = json(path.join(ROOT, 'tools', 'relief', 'build.json'));
      assert.deepEqual(src.files, m.files); assert.deepEqual(rec.files, m.files);
      assert.equal(rec.build, m.build);
      assert.deepEqual(rec.settings, m.settings); assert.deepEqual(src.settings, m.settings);
      const want = notes(config); for (const k of RUNTIME_KEYS) delete want[k];
      assert.deepEqual(m.settings, want, 'the seafloor was built with other settings than config.json now holds: build again');
      assert.equal(m.under_forecast, config.under_forecast);
      assert.equal(m.under_forecast, 0.35, 'the owners chose 35% under a forecast colour');
      assert.equal(rec.checks.gold_px, 0); assert.equal(rec.checks.read_back, 'passed');
      // Only the archives the manifest lists, and the manifest.
      const extra = fs.readdirSync(SITE).filter(n => n !== 'seafloor.json' && !m.files.some(f => f.name === n));
      assert.deepEqual(extra, [], 'files the manifest does not list');
    });
  } else {
    test(`${label}: leaves its named tile out, and was made from the files and the manifest there are now`, () => {
      const left = m.fixture.left_out;
      assert.ok(Array.isArray(left), 'a fixture leaves one water tile out on purpose');
      const file = route(m, ...left);
      assert.ok(file, `${left.join('/')} routes to no file`);
      assert.ok(!archive(path.join(dir, file)).tiles.has(left.join('/')), `${left.join('/')} should be left out`);
      const readme = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
      assert.ok(readme.includes(left.join('/')), 'the README names the tile left out');
      const sources = [...readme.matchAll(/^\| `([^`]+)` \| `([0-9a-f]{64})` \|$/gm)].map(x => ({ file: x[1], sha: x[2] }));
      assert.ok(sources.length > 0, 'the README records the SHA-256 of the files it was made from');
      if (m.fixture.kind === 'stub') {
        assert.deepEqual(sources.map(s => s.file), ['site/map/depth.pmtiles']);
        assert.equal(sources[0].sha, sha256(fs.readFileSync(path.join(ROOT, 'site/map/depth.pmtiles'))),
          'site/map/depth.pmtiles changed: make the stub again (python -I tools/relief/pack.py stub)');
        return;
      }
      if (!folders.some(f => f.site)) assert.fail(missing);
      const live = json(path.join(SITE, 'seafloor.json'));
      const again = 'cut it again (python -I tools/relief/pack.py fixture)';
      for (const s of sources) {
        const f = live.files.find(x => x.name === path.basename(s.file));
        assert.ok(f && f.sha256 === s.sha && s.file.startsWith('site/map/seafloor/'),
          `${label} was cut from ${s.file}, which is not in site/map/seafloor/ now: ${again}`);
      }
      // Its manifest is the site's, but for its own build id (made from its own
      // file names), its own files, its fixture note, and settings.pack.bands,
      // which pack.py sets to the build's band rows.
      assert.ok(typeof m.fixture.from === 'string' && m.fixture.from.startsWith(`build ${live.build} `),
        `${label} says it was cut from "${m.fixture.from}", not from the site's build ${live.build}: ${again}`);
      assert.deepEqual(Object.keys(m).sort(), [...Object.keys(live), 'fixture'].sort(), `${label}: its manifest's keys are not the site's`);
      for (const k of Object.keys(live).filter(x => !['build', 'files', 'settings'].includes(x))) {
        assert.deepEqual(m[k], live[k], `${label}: its ${k} is not the site's: ${again}`);
      }
      const bands = live.files.filter(f => f.rows != null).map(f => f.rows);
      assert.deepEqual(m.settings, { ...live.settings, pack: { ...live.settings.pack, bands } }, `${label}: its settings are not the site's: ${again}`);
    });
  }
}

test('every file git holds is under GitHub\'s 100 MB limit', t => {
  let list;
  try { list = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 2 ** 20 }).split('\0').filter(Boolean); }
  catch { return t.skip('git is not available'); }
  const big = list.filter(f => { try { return fs.statSync(path.join(ROOT, f)).size >= GIT_LIMIT; } catch { return false; } });
  assert.deepEqual(big, []);
  // The seafloor's own files stay well under it.
  for (const { dir } of folders) for (const n of fs.readdirSync(dir)) assert.ok(fs.statSync(path.join(dir, n)).size < FILE_CAP, n);
});
