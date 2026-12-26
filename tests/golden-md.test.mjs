// Maryland's map must not change (owners' Stage 1 rule, 17 Dec 2026). Seven
// archived updates are rebuilt from their raw answers exactly as
// src/run.mjs builds them, and every part (the report, the day's caption and
// card, each species' ratings, the page's index, rules and station
// positions, and the map's places, zones, labels, tiles and water mask) must
// hash as it did before Virginia (tests/fixtures/golden-md/expected.json).
//
// The approved changes are checked on their own: D8, the Tidal Potomac's
// striped bass line and link, and each warning headline printed once in the
// caption (Corey, 26 Dec 2026). The page's code is reported when it differs,
// never failed: later stages change it on purpose.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { HERE, RUNS, computeAll } from './fixtures/golden-md/golden.mjs';

// D8, the approved change (owners, 17 Dec 2026): the Potomac main stem's
// striped bass rules are PRFC's, so the Tidal Potomac's line and link name
// PRFC (src/season.mjs, by the region's agency in config/groups/md.json).
// Before Stage 1 they read "check Maryland DNR's current rules" with DNR's
// link. Nothing else in expected.json changes for D8.
export const EXPECTED_D8 = { line: 'Striped bass: check PRFC\u2019s current rules.', link: 'https://prfc.us/fishing_potomac.html' };

// D8b, approved with D8 (17 Dec 2026; owners' rule: Virginia's rules come
// from VMRC): the places on Maryland's map in Virginia water
// (config/groups/md.json "place_agency") follow VMRC for the striped bass
// season only. With no VMRC period entered their line is "check VMRC's
// current rules" with VMRC's link, and they have no striped bass heat, as
// they had none before (the Tidal Potomac's calendar was empty). golden.mjs
// takes the new keys out; every hash stays as it was.
export const EXPECTED_D8B = {
  entries: [
    { key: 'potomac@vmrc', status: 'unknown', line: 'Striped bass: check VMRC\u2019s current rules.', link: 'https://mrc.virginia.gov/regulations/swrecfishingrules.shtm' },
    { key: 'potomac@vmrc', status: 'unknown' },
  ],
  places: ['back-creek-mouth-creek-9', 'booker-bar-shoal', 'bridge-creek-mouth-creek', 'cat-point-creek-mouth-creek', 'cod-creek-mouth-creek', 'ellyson-creek-mouth-creek',
    'flood-point-point', 'king-point-point', 'little-carter-creek-mouth-creek', 'little-totuskey-creek-mouth-creek', 'lowery-point-point', 'sharps-creek-mouth-creek',
    'slough-creek-mouth-creek', 'spring-cove-mouth-creek-3', 'totuskey-bridge-bridge', 'totuskey-creek-mouth-creek', 'willis-creek-mouth-creek'],
};

const expected = JSON.parse(fs.readFileSync(path.join(HERE, 'expected.json'), 'utf8'));
let got;
const all = () => (got ||= computeAll());

test('Maryland\u2019s seven archived updates rebuild exactly as before (report, caption, card, ratings, map files)', () => {
  const diff = [];
  for (const rel of RUNS) {
    const e = expected.runs[rel], g = all().runs[rel];
    for (const k of new Set([...Object.keys(e), ...Object.keys(g)])) if (e[k] !== g[k]) diff.push(`${rel}: ${k} ${!(k in g) ? 'missing' : !(k in e) ? 'new' : 'changed'}`);
  }
  assert.deepEqual(diff, [], `Maryland's output changed:\n  ${diff.join('\n  ')}`);
});

test('the map\u2019s places, zones, labels, tiles and water mask are unchanged', () => {
  const diff = Object.keys(expected.static).filter(f => expected.static[f] !== all().static[f]);
  assert.deepEqual(diff, []);
});

test('D8: the Potomac\u2019s striped bass line and link, everywhere they appear', () => {
  assert.equal(all().d8_count, expected.d8_count, 'the line appears in as many places as before');
  assert.deepEqual(all().d8, [EXPECTED_D8]);
});

test('D8b: Maryland places in Virginia water follow VMRC for the striped bass season only, with no heat, and nothing else changes', () => {
  const d = all().d8b;
  assert.deepEqual(d.entries, EXPECTED_D8B.entries);
  // In every update: three days of gate and of the index's season lines, and the index's summary.
  assert.equal(d.count, RUNS.length * 7);
  assert.deepEqual(d.places.map(p => p.id), EXPECTED_D8B.places);
  for (const p of d.places) assert.deepEqual([p.file, p.sa, p.rated, p.peak], ['striped-bass.json', 'potomac@vmrc', 0, null], p.id);
  const md = JSON.parse(fs.readFileSync(path.join(HERE, '..', '..', '..', 'config', 'groups', 'md.json'), 'utf8'));
  assert.deepEqual(md.place_agency.map(p => p.id).sort(), EXPECTED_D8B.places);
  assert.ok(md.place_agency.every(p => p.agency === 'vmrc' && p.name && p.why));
});

// The caption prints each warning headline once (Corey, 26 Dec 2026): the
// Weather Service sends one alert per area, often with the same headline,
// which does not name the area. golden.mjs rebuilds the caption as it was
// before, one line per alert that is not a cancellation, which hashes as in
// expected.json (the test above); left without its repeated warning lines,
// it must be the caption now, so nothing else in it changes. Lines left out
// of each day's caption as rebuilt here (15 Dec's archived caption.txt also
// printed its cancellations, from before the 16 Dec rule):
export const EXPECTED_ONCE = [['2026/12/14', 1], ['2026/12/15', 6], ['2026/12/16', 4], ['2026/12/17', 0]];
test('the caption prints each warning headline once, and nothing else in it changes', () => {
  const once = all().once;
  assert.deepEqual(once.map(x => [x.rel, x.removed]), EXPECTED_ONCE);
  for (const x of once) assert.equal(x.same, true, x.rel);
});

test('the page\u2019s code (reported, not failed: later stages change it)', () => {
  const g = all().page, e = expected.page;
  const changed = [...new Set([...Object.keys(e), ...Object.keys(g)])].filter(f => e[f] !== g[f]).sort();
  if (changed.length) console.log(`golden-md: page files differ from 17 Dec 2026 (information only): ${changed.join(', ')}`);
  assert.ok(Object.keys(g).length > 0);
});

// The page's list of groups (site/data/regions.json), new with Stage 1 and
// public: it lists Maryland only, with today's names, until Virginia is
// switched on. Pinned by its content and its bytes as src/run.mjs writes it.
import crypto from 'node:crypto';
import { regionsIndex } from '../src/run.mjs';
import { listGroups } from '../src/groups.mjs';
export const REGIONS_JSON_SHA = 'a9cc6a01ae2fc3d068c0b02925bee83d818a45ea44cfb8e9ee4176287249dd17';
test('the page\u2019s regions list (site/data/regions.json): Maryland\u2019s entry exactly as pinned, then Virginia (public from 17 Dec 2026)', () => {
  const ROOT = path.resolve(HERE, '..', '..', '..');
  const groups = listGroups(ROOT);
  // Maryland alone gives the list pinned before Virginia: Maryland's part is unchanged.
  const mdOnly = regionsIndex(ROOT, groups.filter(g => g.id === 'md'));
  assert.deepEqual(mdOnly.groups[0].regions.map(r => [r.id, r.name, r.short]), [['upper', 'Upper Bay', 'Upper'], ['middle', 'Middle Bay', 'Middle'], ['lower', 'Lower Bay', 'Lower'], ['potomac', 'Tidal Potomac', 'Potomac']]);
  assert.equal(mdOnly.groups[0].default_region, 'middle');
  assert.equal(crypto.createHash('sha256').update(JSON.stringify(mdOnly, null, 1) + '\n').digest('hex'), REGIONS_JSON_SHA);
  // The published list: the public groups, Maryland first with the same entry.
  const idx = regionsIndex(ROOT, groups.filter(g => g.public === true));
  assert.deepEqual(idx.groups.map(g => g.id), ['md', 'va']);
  assert.deepEqual(idx.groups[0], mdOnly.groups[0]);
  const text = JSON.stringify(idx, null, 1) + '\n';
  const file = path.join(ROOT, 'site', 'data', 'regions.json');
  if (fs.existsSync(file)) assert.equal(fs.readFileSync(file, 'utf8'), text, 'the file in site/ is the one the update writes');
});
