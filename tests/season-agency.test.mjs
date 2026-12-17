// The striped bass season by agency, beyond Maryland DNR (owners' Stage 1
// plan, 17 Dec 2026):
// - "closed": PRFC closes the Potomac main stem from 7 Jul to 20 Aug, and
//   VMRC's season is closed outside its dates. It is another agency's status
//   only: Maryland DNR's statuses and wording are unchanged. Never rated.
// - D8b: places on Maryland's map in Virginia water follow VMRC for the
//   season only (config/groups/md.json "place_agency").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { seasonFor, LINES, linesFor, STATUSES, statusesFor } from '../src/season.mjs';
import { build } from '../src/report.mjs';
import { loadRules, buildRatings } from '../src/hotmap.mjs';
import { agenciesOf, placeAgenciesOf, seasonLines } from '../src/run.mjs';
import { loadGroup } from '../src/groups.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = p => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
const gz = p => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, p))));
const PRFC = 'https://prfc.us/fishing_potomac.html';
const VMRC = 'https://mrc.virginia.gov/regulations/swrecfishingrules.shtm';
const DNR = 'https://dnr.maryland.gov/fisheries/Pages/sb_reg_maps.aspx';
const md = loadGroup(ROOT, 'md');
const links = md.config.links;

test('"closed" is another agency\u2019s status: PRFC\u2019s summer closure, VMRC outside its seasons; Maryland DNR\u2019s are unchanged', () => {
  assert.deepEqual(STATUSES, ['open', 'catch-and-release', 'no-targeting']);
  assert.deepEqual(statusesFor('md-dnr'), STATUSES);
  assert.deepEqual(statusesFor('prfc'), [...STATUSES, 'closed']);
  assert.equal(LINES.closed, undefined, 'Maryland DNR has no closed line');
  assert.equal(linesFor('prfc').closed, 'Striped bass: closed season under PRFC rules.');
  assert.equal(linesFor('vmrc').closed, 'Striped bass: closed season under VMRC rules.');
  const cal = { periods: [{ from: '2026-07-07', to: '2026-08-20', status: 'closed', agency: 'prfc', source: PRFC }] };
  assert.deepEqual(seasonFor(cal, '2026-07-20', 'potomac', links, 'prfc'), { status: 'closed', line: 'Striped bass: closed season under PRFC rules.', link: PRFC, covered: true });
  assert.equal(seasonFor(cal, '2026-08-21', 'potomac', links, 'prfc').status, 'unknown');
  // A Maryland DNR period marked "closed" is not read: the day stays "check Maryland DNR".
  const dnr = seasonFor({ periods: [{ from: '2026-07-01', to: '2026-07-31', status: 'closed' }] }, '2026-07-20', 'middle', links);
  assert.deepEqual([dnr.status, dnr.line, dnr.link], ['unknown', LINES.unknown, DNR]);
  const va = seasonFor({ periods: [{ from: '2026-06-16', to: '2026-10-03', status: 'closed', agency: 'vmrc' }] }, '2026-07-20', 'york', {}, 'vmrc');
  assert.deepEqual([va.status, va.line, va.link], ['closed', 'Striped bass: closed season under VMRC rules.', VMRC]);
});

test('a closed season is never rated (no heat), shows its line, and keeps striped bass words off the post', () => {
  const raw = gz('tests/fixtures/2026-12-13T0451Z-raw.json.gz');
  const now = new Date('2026-12-13T04:51:32Z');
  const calendar = { periods: [{ from: '2026-12-01', to: '2026-12-31', status: 'catch-and-release' }, { from: '2026-12-01', to: '2026-12-31', status: 'closed', agency: 'prfc' }] };
  const report = build({ raw, config: md.config, calendar, now });
  const pot = report.regions.find(r => r.id === 'potomac').season;
  assert.deepEqual([pot.status, pot.line, pot.link], ['closed', 'Striped bass: closed season under PRFC rules.', PRFC]);
  assert.equal(report.season.no_targeting, true);
  const places = readJson('site/map/places.json');
  const sub = { spots: places.spots.filter(p => p.region === 'potomac' || p.region === 'lower'), zones: [] };
  const rules = loadRules(path.join(ROOT, 'rules')).filter(r => r.species === 'striped-bass');
  const r = buildRatings({ rulesList: rules, places: sub, report, raw, calendar, now, agencies: agenciesOf(md.config) })['striped-bass'];
  assert.deepEqual(r.gate[r.day].regions.potomac, { status: 'closed', line: 'Striped bass: closed season under PRFC rules.', link: PRFC });
  assert.ok(r.spots.filter(s => s.rg === 'potomac').every(s => s.sc.every(v => v == null) && s.peak == null), 'no heat on the closed Potomac');
  assert.ok(r.spots.some(s => s.rg === 'lower' && s.peak != null), 'the Lower Bay is still rated under DNR\u2019s catch and release');
});

test('D8b: a Maryland place in Virginia water follows VMRC for the striped bass season only', () => {
  const raw = gz('tests/fixtures/2026-12-13T0451Z-raw.json.gz');
  const now = new Date('2026-12-13T04:51:32Z');
  const placeAgency = placeAgenciesOf(md.group);
  assert.equal(Object.keys(placeAgency).length, md.group.place_agency.length);
  assert.ok(Object.values(placeAgency).every(a => a === 'vmrc'));
  const places = readJson('site/map/places.json');
  for (const p of md.group.place_agency) assert.equal(places.spots.find(s => s.id === p.id)?.name, p.name, `${p.id} is on Maryland's map by that name`);
  // A test-only case: a Lower Bay place given to VMRC, with DNR's catch and
  // release in the Lower Bay and a VMRC closure entered.
  const test = { ...placeAgency, 'watkins-point-point': 'vmrc' };
  const calendar = { periods: [{ from: '2026-12-01', to: '2026-12-31', status: 'catch-and-release' }, { from: '2026-12-01', to: '2026-12-31', status: 'closed', agency: 'vmrc' }] };
  const report = build({ raw, config: md.config, calendar, now });
  const sub = { spots: places.spots.filter(p => p.region === 'potomac' || p.region === 'lower'), zones: [] };
  const rules = loadRules(path.join(ROOT, 'rules')).filter(r => ['striped-bass', 'white-perch'].includes(r.species));
  const out = buildRatings({ rulesList: rules, places: sub, report, raw, calendar, now, agencies: agenciesOf(md.config), placeAgency: test });
  const sb = out['striped-bass'], g = sb.gate[sb.day].regions;
  assert.deepEqual(Object.keys(g), ['upper', 'middle', 'lower', 'potomac', 'lower@vmrc', 'potomac@vmrc']);
  assert.deepEqual(g['lower@vmrc'], { status: 'closed', line: 'Striped bass: closed season under VMRC rules.', link: VMRC });
  assert.deepEqual(g['potomac@vmrc'], g['lower@vmrc']);
  assert.equal(g.lower.status, 'catch-and-release', 'the Lower Bay itself is unchanged');
  const wp = sb.spots.find(s => s.id === 'watkins-point-point');
  assert.deepEqual([wp.rg, wp.sa, wp.peak], ['lower', 'lower@vmrc', null]);
  assert.ok(wp.sc.every(v => v == null));
  for (const s of sb.spots) assert.equal(s.sa, test[s.id] ? `${s.rg}@vmrc` : undefined, s.id);
  // Only the season: other fish have no such keys and rate the place as before.
  const wpe = out['white-perch'];
  assert.ok(Object.keys(wpe.gate[wpe.day].regions).every(k => !k.includes('@')));
  assert.ok(wpe.spots.every(s => !('sa' in s)));
  // The page's season lines carry the keys, so a spot card names VMRC.
  const lines = seasonLines(out, rules);
  assert.deepEqual(lines[sb.day]['lower@vmrc'], g['lower@vmrc']);
  // Maryland's own list, as configured: no heat either way today (an empty VMRC calendar).
  const none = buildRatings({ rulesList: rules.slice(-1).concat(rules.filter(r => r.species === 'striped-bass')), places: sub, report, raw, calendar: { periods: calendar.periods.slice(0, 1) }, now, agencies: agenciesOf(md.config), placeAgency })['striped-bass'];
  assert.deepEqual(none.gate[none.day].regions['potomac@vmrc'], { status: 'unknown', line: 'Striped bass: check VMRC\u2019s current rules.', link: VMRC });
  assert.ok(!('lower@vmrc' in none.gate[none.day].regions));
});
