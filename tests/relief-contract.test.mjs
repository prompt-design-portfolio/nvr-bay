// The seafloor relief build's contracts (tools/relief/README.md, Contracts):
// the settings' defaults are the owners' recommendations and are marked as not
// yet confirmed, every setting is documented, and the example manifest the
// map module and the browser suite are written against keeps the contract
// (tools/relief/examples/, made by tools/relief/contract.py). Needs no Python.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import path from 'node:path';
import { validateManifest, route, buildId, RUNTIME_KEYS } from './seafloor-manifest.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const relief = p => path.join(ROOT, 'tools', 'relief', p);
const json = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const config = json(relief('config.json'));
const example = () => json(relief('examples/seafloor.json'));
const notes = o => (o && typeof o === 'object' && !Array.isArray(o)
  ? Object.fromEntries(Object.entries(o).filter(([k]) => !k.startsWith('_')).map(([k, v]) => [k, notes(v)])) : o);

test('the settings\' defaults are the owners\' recommendations, not yet confirmed by them', () => {
  assert.equal(config.option, 'A');
  assert.deepEqual(config.shore, { mode: 'even', keep: 0.55, floor: 0.25 });
  assert.equal(config.coverage, 'all');
  assert.equal(config.blank_licence, 'ocs_only');
  assert.equal(config.under_forecast, 0.35);
  assert.equal(config.low_zoom, 'render');
  // 32, as the Stage 1 previews the owners judged were rendered.
  assert.equal(config.samples, 32);
  // The owners approved every recommendation on 24 Dec 2026 (tools/relief/README.md, The owners' settings).
  assert.equal(config.status.owners_confirmed, true);
  assert.match(config.status.note, /approved/i);
  assert.match(config.status.note, /24 Dec 2026/);
  assert.deepEqual(config.webp, { quality: 85, alpha_quality: 100, method: 6, exact: false });
  assert.equal(config.pack.file_cap_bytes, 45e6);
  assert.equal(config.pack.total_cap_bytes, 200e6);
});

test('every setting in config.json has its entry in tools/relief/README.md', () => {
  const readme = fs.readFileSync(relief('README.md'), 'utf8');
  const paths = (o, pre = '') => Object.entries(o).filter(([k]) => !k.startsWith('_')).flatMap(([k, v]) =>
    [pre + k, ...(v && typeof v === 'object' && !Array.isArray(v) && k !== 'status' ? paths(v, `${pre}${k}.`) : [])]);
  const missing = paths(config).filter(p => !readme.includes('`' + p + '`'));
  assert.deepEqual(missing, []);
});

test('the example manifest keeps the contract and carries today\'s settings', () => {
  const m = example();
  assert.deepEqual(validateManifest(m), []);
  assert.equal(m.fixture.kind, 'example');
  assert.match(m.fixture.from, /EXAMPLE ONLY/);
  assert.equal(m.under_forecast, config.under_forecast);
  const want = notes(config); for (const k of RUNTIME_KEYS) delete want[k];
  assert.deepEqual(m.settings, want);
  assert.equal(m.build, buildId(m.files.map(f => f.name)));
  assert.equal(m.files[0].name.slice(0, 4), 'top-');
});

test('the router sends every tile to one file or to the empty tile, as contract.py does', () => {
  const m = example();
  const { cases } = json(relief('examples/route-cases.json'));
  assert.ok(cases.length > 100);
  for (const c of cases) assert.equal(route(m, c.z, c.x, c.y), c.file, JSON.stringify(c));
  // Band rows touch, do not overlap, and cover the box's z10 rows.
  const rows = m.files.filter(f => f.rows).map(f => f.rows);
  for (let i = 1; i < rows.length; i++) assert.equal(rows[i][0], rows[i - 1][1] + 1);
  const n = 2 ** 10, lat = y => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) * 180 / Math.PI;
  const [, s, , north] = m.bounds;
  assert.ok(lat(rows[0][0]) >= north && lat(rows.at(-1)[1] + 1) <= s, 'the bands cover the box');
  for (let z = 7; z <= 14; z++) {
    const y = Math.floor((1 - Math.log(Math.tan(Math.PI / 4 + 38.5 * Math.PI / 360)) / Math.PI) / 2 * 2 ** z);
    assert.notEqual(route(m, z, 0, y), null, `z${z}`);
  }
  assert.equal(route(m, 6, 18, 24), null);
  assert.equal(route(m, 15, 9332, 12600), null);
});

test('a broken manifest is refused', () => {
  const bad = [
    m => { m.extra = 1; },
    m => { delete m.build; },
    m => { m.tileSize = 512; },
    m => { m.under_forecast = 2; },
    m => { m.settings.status = {}; },
    m => { m.files[1].name = 'b1-00000000.pmtiles'; },
    m => { m.files[1].rows = [388, 392]; },
    m => { m.files[2].rows = [393, 395]; },
    m => { m.files[1].bytes = 45e6; },
    m => { m.files.reverse(); },
    m => { m.build = '0'.repeat(16); },
    m => { m.files[0].rows = [388, 399]; },
  ];
  bad.forEach((f, i) => { const m = example(); f(m); assert.notDeepEqual(validateManifest(m), [], `case ${i}`); });
  // A list that lost its last band (or starts its first band late), with the build id made
  // again: the bands no longer cover the box, so its southern (northern) z12 to z14 tiles
  // would fall to the empty tile. That alone is refused.
  const lost = example(); lost.files.pop(); lost.build = buildId(lost.files.map(f => f.name));
  assert.deepEqual(validateManifest(lost), ['the bands must cover the z10 rows of the bounds, 388 to 399']);
  const late = example(); late.files[1].rows = [389, 391];
  assert.deepEqual(validateManifest(late), ['the bands must cover the z10 rows of the bounds, 388 to 399']);
  const none = example(); none.files = none.files.slice(0, 1); none.build = buildId(none.files.map(f => f.name));
  assert.deepEqual(validateManifest(none), ['the bands must cover the z10 rows of the bounds, 388 to 399']);
});

test('the example credits are in the shape of the depth tiles\' sources.json', () => {
  const s = json(relief('examples/sources.json')), d = json(path.join(ROOT, 'tools/depth/sources.json'));
  assert.deepEqual(Object.keys(s).sort(), ['box', 'built_from', 'bytes', 'files', 'licences', 'settings', 'zooms']);
  assert.deepEqual(s.licences, d.licences);
  const b = json(relief('examples/build.json'));
  assert.equal(b.settings.relief.exag, config.relief.exag);
  assert.match(b.note, /EXAMPLE ONLY/);
});

test('the Python tests run with the same deterministic environment as the build', () => {
  const block = (file, re) => fs.readFileSync(file, 'utf8').match(re)[1];
  const pairs = (text, re) => Object.fromEntries([...text.matchAll(re)].map(m => [m[1], m[2]]));
  const py = pairs(block(relief('contract.py'), /DETERMINISTIC_ENV = \{([^}]*)\}/), /'([A-Z_]+)': '([^']*)'/g);
  const js = pairs(block(path.join(ROOT, 'tests/relief-python.test.mjs'), /DETERMINISTIC_ENV = \{([^}]*)\}/), /([A-Z_]+): '([^']*)'/g);
  assert.ok(Object.keys(py).length >= 8);
  assert.deepEqual(js, py);
});
