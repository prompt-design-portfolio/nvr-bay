// The groups loader: Maryland's configuration is config/stations.json
// exactly, plus each region's agency; Virginia loads its own four regions,
// is not public and builds only into preview/. The Python reader (the
// forecast build) reads the same.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { listGroups, loadGroup, outPaths } from '../src/groups.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stations = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'stations.json'), 'utf8'));

test('Maryland is config/stations.json unchanged, plus an agency per region only', () => {
  const { group, config } = loadGroup(ROOT, 'md');
  assert.equal(group.public, true);
  const expected = structuredClone(stations);
  const agency = { upper: 'md-dnr', middle: 'md-dnr', lower: 'md-dnr', potomac: 'prfc' };
  for (const r of expected.regions) r.agency = agency[r.id];
  assert.deepEqual(config, expected);
  // Nothing else added: stripping the agency gives back the file exactly.
  const stripped = structuredClone(config);
  for (const r of stripped.regions) delete r.agency;
  assert.deepEqual(stripped, stations);
});

test('Maryland writes where it always has', () => {
  const p = outPaths(ROOT, loadGroup(ROOT, 'md').group);
  assert.equal(p.report, path.join(ROOT, 'site', 'data', 'latest.json'));
  assert.equal(p.places, path.join(ROOT, 'site', 'map', 'places.json'));
  assert.equal(p.ratings, path.join(ROOT, 'site', 'map', 'ratings'));
  assert.equal(p.forecast, path.join(ROOT, 'site', 'map', 'fc'));
});

test('Virginia loads four regions, is public (17 Dec 2026), and builds into site/; not public, only into preview/', () => {
  const { group: live, config } = loadGroup(ROOT, 'va');
  assert.equal(live.public, true);
  for (const [k, abs] of Object.entries(outPaths(ROOT, live))) assert.equal(abs, path.join(ROOT, 'site', live.files[k]), k);
  const group = { ...live, public: false };
  assert.deepEqual(config.regions.map(r => r.id), ['va-north', 'bay-mouth', 'york', 'james']);
  for (const r of config.regions) assert.equal(r.agency, 'vmrc');
  assert.deepEqual(config.fresh_minutes, stations.fresh_minutes);
  assert.deepEqual(config.ranges, stations.ranges);
  assert.deepEqual(config.agree, []);
  assert.equal(config.links.agencies.vmrc, 'https://mrc.virginia.gov/regulations/swrecfishingrules.shtm');
  const p = outPaths(ROOT, group);
  for (const [k, abs] of Object.entries(p)) {
    assert.ok(abs.startsWith(path.join(ROOT, 'preview', 'site') + path.sep), `${k} is under preview/site/`);
    assert.equal(abs, path.join(ROOT, 'preview', 'site', group.files[k]));
  }
  assert.equal(p.report, path.join(ROOT, 'preview', 'site', 'data', 'latest-va.json'));
});

test('the job builds only the public groups (Maryland, then Virginia)', () => {
  assert.deepEqual(listGroups(ROOT).map(g => g.id).slice(0, 1), ['md']);
  const out = execFileSync(process.execPath, [path.join(ROOT, 'src', 'groups.mjs'), '--public'], { encoding: 'utf8' });
  assert.deepEqual(out.trim().split('\n'), ['md', 'va']);
});

test('a region may be given as the path of its own file', () => {
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR || '/tmp'), 'groups-'));
  fs.mkdirSync(path.join(tmp, 'config', 'groups'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'config', 'regions'));
  fs.copyFileSync(path.join(ROOT, 'config', 'stations.json'), path.join(tmp, 'config', 'stations.json'));
  fs.copyFileSync(path.join(ROOT, 'config', 'agencies.json'), path.join(tmp, 'config', 'agencies.json'));
  const va = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'groups', 'va.json'), 'utf8'));
  fs.writeFileSync(path.join(tmp, 'config', 'regions', 'york.json'), JSON.stringify(va.regions[2]));
  va.regions[2] = 'config/regions/york.json';
  fs.writeFileSync(path.join(tmp, 'config', 'groups', 'va.json'), JSON.stringify(va));
  assert.deepEqual(loadGroup(tmp, 'va').config.regions, loadGroup(ROOT, 'va').config.regions);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('the forecast build reads the groups the same way (forecast/groups.py)', t => {
  const py = spawnSync('python3', ['--version']);
  if (py.status !== 0) return t.skip('python3 not found');
  const code = 'import json,sys; sys.path.insert(0, sys.argv[1] + "/forecast"); import groups as G; ' +
    'print(json.dumps({g: dict(G.load_group(sys.argv[1], g), paths=G.out_paths(sys.argv[1], G.load_group(sys.argv[1], g)["group"])) for g in ["md", "va"]} | {"ids": [g["id"] for g in G.list_groups(sys.argv[1])]}))';
  const out = JSON.parse(execFileSync('python3', ['-I', '-c', code, ROOT], { encoding: 'utf8' }));
  assert.deepEqual(out.ids, listGroups(ROOT).map(g => g.id));
  for (const id of ['md', 'va']) {
    const js = loadGroup(ROOT, id);
    assert.deepEqual(out[id].group, js.group);
    assert.deepEqual(out[id].config, js.config);
    assert.deepEqual(out[id].paths, outPaths(ROOT, js.group));
  }
});
