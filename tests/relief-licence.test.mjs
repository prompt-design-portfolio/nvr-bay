// The seafloor build's licence stop (tools/relief/licence.py, standard library
// only), run with `python3 -I` on made-up BlueTopo attribute tables
// (tests/fixtures/relief-licence/*.aux.xml): CC0 passes, CC BY with a provider
// passes, a blank licence passes only from NOAA's Office of Coast Survey and
// only with blank_licence ocs_only; everything else stops the build, and so do
// contributor ids that differ between tiles and any file that does not match
// its SHA-256 in the lock. Its rules are the depth build's own text. Also
// checks the committed tools/relief/inputs.lock.json. Skipped if there is no
// python3.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const LICENCE = path.join(ROOT, 'tools', 'relief', 'licence.py');
const FIX = path.join(ROOT, 'tests', 'fixtures', 'relief-licence');
const fx = f => path.join(FIX, f);
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const hasPython = spawnSync('python3', ['--version']).status === 0;
const OCS = 'DOC/NOAA/NOS/OCS -- Office of Coast Survey';

// Runs licence.py; returns { status, out (the --json object), err }.
function licence(args) {
  const r = spawnSync('python3', ['-I', LICENCE, ...args, '--json'], { cwd: ROOT, encoding: 'utf8', timeout: 60e3 });
  if (r.error) throw r.error;
  let out = null;
  try { out = JSON.parse(r.stdout); } catch { /* no JSON: a usage error */ }
  return { status: r.status, out, err: r.stderr };
}
const tally = (files, blank = 'ocs_only') => licence(['tally', '--blank-licence', blank, ...files.map(fx)]);

test('CC0 passes, and licence names are read in any letter case', t => {
  if (!hasPython) return t.skip('python3 not found');
  const r = tally(['cc0.aux.xml']);
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(r.out.licences, [{ licence: 'cc0-1.0', share_of_cells: 1, providers: [] }]);
  assert.equal(r.out.contributors, 2);
});

test('CC BY 4.0 with a provider named passes, and the provider is listed for the credits', t => {
  if (!hasPython) return t.skip('python3 not found');
  const r = tally(['cc0.aux.xml', 'cc-by.aux.xml']);
  assert.equal(r.status, 0, r.err);
  // Shares of cells over both tiles (420 CC0, 50 CC BY), as tools/depth/build-depth.py licences() gives them.
  assert.deepEqual(r.out.licences, [
    { licence: 'cc0-1.0', share_of_cells: 0.893617, providers: [] },
    { licence: 'cc-by-4.0', share_of_cells: 0.106383, providers: [{ provider: 'Example Survey Co.', surveys: ['W00002_VB_4m_MLLW_1of1'] }] },
  ]);
  // Contributor 101 is in both tiles, the same in each: one contributor, no stop.
  assert.equal(r.out.contributors, 3);
});

test('a blank licence passes only from the Office of Coast Survey, and only with blank_licence ocs_only', t => {
  if (!hasPython) return t.skip('python3 not found');
  const ok = tally(['blank-ocs.aux.xml']);
  assert.equal(ok.status, 0, ok.err);
  assert.deepEqual(ok.out.licences, [{ licence: 'none given', share_of_cells: 1, providers: [{ provider: OCS, surveys: ['T00001', 'T00001.interpolated'] }] }]);
  const never = tally(['blank-ocs.aux.xml'], 'never');
  assert.equal(never.status, 1);
  assert.equal(never.out.ok, false);
  assert.match(never.out.message, /none given \(DOC\/NOAA\/NOS\/OCS -- Office of Coast Survey; blank_licence is never\)/);
  const other = tally(['blank-other.aux.xml']);
  assert.equal(other.status, 1);
  assert.match(other.out.message, /none given \(Example Survey Co\.\)/);
});

test('these stop the build: CC BY with no provider, any other licence, conflicting ids, a malformed table', t => {
  if (!hasPython) return t.skip('python3 not found');
  const cases = [
    [['cc-by-no-provider.aux.xml'], /cc-by-4\.0 \(a survey with no provider named\)/],
    [['other-licence.aux.xml'], /\['cc-by-nc-4\.0'\]/],
    [['cc0.aux.xml', 'other-licence.aux.xml'], /cc-by-nc-4\.0/],
    [['cc0.aux.xml', 'conflict.aux.xml'], /contributor 101 is not the same in cc0\.aux\.xml and conflict\.aux\.xml: source_survey_id differs/],
    [['short-row.aux.xml'], /row 1 has 15 values for 18 fields/],
  ];
  for (const [files, re] of cases) {
    const r = tally(files);
    assert.equal(r.status, 1, `${files}: ${r.err}`);
    assert.equal(r.out.ok, false);
    assert.match(r.out.message, re, files.join(' '));
    assert.match(r.err, /^Stopped: /);
  }
  // Stops under either setting: blank_licence widens nothing else.
  assert.equal(tally(['other-licence.aux.xml'], 'never').status, 1);
  // A file that is not there is missing (exit 3), not a pass.
  assert.equal(tally(['no-such.aux.xml']).status, 3);
});

test('check: every GeoTIFF, attribute table and chart must match its SHA-256 in the lock', t => {
  if (!hasPython) return t.skip('python3 not found');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nvr-licence-'));
  try {
    const cache = path.join(tmp, 'cache'), repo = path.join(tmp, 'repo');
    fs.mkdirSync(cache); fs.mkdirSync(path.join(repo, 'site', 'map'), { recursive: true });
    const chart = path.join(repo, 'site', 'map', 'bay.pmtiles');
    fs.writeFileSync(chart, 'a made-up chart');
    const tiles = [['TA000001', 'cc0.aux.xml'], ['TA000002', 'cc-by.aux.xml'], ['TA000003', 'blank-ocs.aux.xml']].map(([tile, rat]) => {
      const file = `BlueTopo_${tile}_20260101.tiff`;
      const tif = Buffer.from(`not a real GeoTIFF ${tile}`), xml = fs.readFileSync(fx(rat));
      fs.writeFileSync(path.join(cache, file), tif); fs.writeFileSync(path.join(cache, `${file}.aux.xml`), xml);
      const url = `https://example.invalid/BlueTopo/${tile}/${file}`;
      return { tile, file, tiff_sha256: sha(tif), rat_sha256: sha(xml), delivered: '2026-01-01 00:00:00', resolution: '4m', utm: '18',
        bbox: [-76.5, 38, -76.425, 38.075], tiff_url: url, rat_url: `${url}.aux.xml` };
    });
    const lock = { format: 1, box: [-77, 37, -76, 39], scheme: { name: 'BlueTopo_Tile_Scheme_20260101_000000.gpkg', sha256: sha('scheme') },
      charts: { 'site/map/bay.pmtiles': sha('a made-up chart') }, tiles };
    const lockPath = path.join(tmp, 'inputs.lock.json');
    const write = l => fs.writeFileSync(lockPath, JSON.stringify(l, null, 1));
    const check = (blank = 'ocs_only') => licence(['check', '--lock', lockPath, '--cache', cache, '--repo', repo, '--blank-licence', blank]);
    write(lock);
    const ok = check();
    assert.equal(ok.status, 0, ok.err);
    assert.deepEqual([ok.out.tiles, ok.out.charts, ok.out.contributors], [3, 1, 5]);
    assert.deepEqual(ok.out.licences.map(l => l.licence), ['cc0-1.0', 'cc-by-4.0', 'none given']);
    assert.equal(check('never').status, 1, 'blank_licence never stops a blank-licence survey');

    // An attribute table, a GeoTIFF or a chart changed by one byte: exit 1, and nothing passes.
    const rat2 = path.join(cache, `${tiles[1].file}.aux.xml`), tif1 = path.join(cache, tiles[0].file);
    for (const [file, why] of [[rat2, /do not match the SHA-256 in inputs\.lock\.json: BlueTopo_TA000002_20260101\.tiff\.aux\.xml/],
      [tif1, /do not match the SHA-256 in inputs\.lock\.json: BlueTopo_TA000001_20260101\.tiff\b/],
      [chart, /the charts changed since inputs\.lock\.json was made \(site\/map\/bay\.pmtiles\)/]]) {
      const keep = fs.readFileSync(file);
      fs.appendFileSync(file, ' ');
      const r = check();
      assert.equal(r.status, 1, `${path.basename(file)}: ${r.err}`);
      assert.match(r.out.message, why);
      fs.writeFileSync(file, keep);
    }
    assert.equal(check().status, 0, 'put back, it passes again');

    // A file the lock names that is not in the cache: exit 3 (run fetch).
    fs.renameSync(tif1, `${tif1}.away`);
    const gone = check();
    assert.equal(gone.status, 3);
    assert.match(gone.out.message, /1 input files are not there: BlueTopo_TA000001_20260101\.tiff\. Run `build-relief\.py fetch`/);
    fs.renameSync(`${tif1}.away`, tif1);

    // A lock out of order, or with a broken hash, is refused (exit 2) before anything is read.
    write({ ...lock, tiles: [...tiles].reverse() });
    assert.equal(check().status, 2);
    write({ ...lock, tiles: [{ ...tiles[0], rat_sha256: 'x' }, ...tiles.slice(1)] });
    assert.equal(check().status, 2);
    // A lock whose hash is right in form but not the file's: exit 1.
    write({ ...lock, tiles: [{ ...tiles[0], rat_sha256: sha('another table') }, ...tiles.slice(1)] });
    assert.equal(check().status, 1);
    write(lock);
    assert.equal(check().status, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('the rules are the depth build\'s own text: ALLOWED and OWN_SURVEYS match tools/depth/build-depth.py', () => {
  const line = (file, name) => {
    const m = fs.readFileSync(file, 'utf8').match(new RegExp(`^${name} = (.+)$`, 'm'));
    assert.ok(m, `${name} in ${path.relative(ROOT, file)}`);
    return m[1].trim();
  };
  const depth = path.join(ROOT, 'tools', 'depth', 'build-depth.py');
  assert.equal(line(LICENCE, 'ALLOWED'), line(depth, 'ALLOWED'));
  assert.equal(line(LICENCE, 'OWN_SURVEYS'), line(depth, 'OWN_SURVEYS'));
  assert.equal(line(LICENCE, 'ALLOWED'), "{'cc0-1.0', 'cc-by-4.0'}");
  // Standard library only, so this test and the build's first step need no packages.
  const imports = [...fs.readFileSync(LICENCE, 'utf8').matchAll(/^(?:import|from) ([\w.]+)/gm)].map(m => m[1].split('.')[0]);
  assert.deepEqual(imports.filter(m => !['argparse', 'hashlib', 'json', 'os', 're', 'sys', 'xml', 'contract'].includes(m)), []);
});

test('inputs.lock.json pins the 630 BlueTopo tiles over the charts\' box, each with both SHA-256s', t => {
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'relief', 'inputs.lock.json'), 'utf8'));
  const depth = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'depth', 'sources.json'), 'utf8'));
  assert.deepEqual(Object.keys(lock).sort(), ['box', 'charts', 'format', 'scheme', 'tiles']);
  assert.equal(lock.format, 1);
  assert.deepEqual(lock.box, depth.box, 'the same box as the depth tiles');
  assert.match(lock.scheme.name, /^BlueTopo_Tile_Scheme_\d{8}_\d{6}\.gpkg$/);
  assert.deepEqual(Object.keys(lock.charts).sort(), ['site/map/bay-va.pmtiles', 'site/map/bay.pmtiles']);
  assert.equal(lock.tiles.length, 630);
  const names = lock.tiles.map(x => x.tile);
  assert.deepEqual(names, [...names].sort(), 'sorted by tile: the lock order');
  assert.equal(new Set(names).size, names.length);
  for (const x of lock.tiles) {
    assert.match(x.file, new RegExp(`^BlueTopo_${x.tile}_\\d{8}\\.tiff$`));
    assert.match(x.tiff_sha256, /^[0-9a-f]{64}$/); assert.match(x.rat_sha256, /^[0-9a-f]{64}$/);
    assert.equal(x.tiff_url, `https://noaa-ocs-nationalbathymetry-pds.s3.amazonaws.com/BlueTopo/${x.tile}/${x.file}`);
    assert.equal(x.rat_url, `${x.tiff_url}.aux.xml`);
    const [w, s, e, n] = x.bbox;
    assert.ok(e > lock.box[0] && w < lock.box[2] && n > lock.box[1] && s < lock.box[3], `${x.tile} overlaps the box`);
  }
  if (!hasPython) return t.skip('python3 not found: the format check in licence.py was not run');
  const r = spawnSync('python3', ['-I', '-c', 'import json, sys; sys.path.insert(0, sys.argv[1]); import licence; ' +
    'print(json.dumps(licence.validate_lock(json.load(open(sys.argv[2], encoding="utf-8")))))',
  path.join(ROOT, 'tools', 'relief'), path.join(ROOT, 'tools', 'relief', 'inputs.lock.json')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), []);
});
