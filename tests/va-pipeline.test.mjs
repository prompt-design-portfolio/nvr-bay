// Virginia's update (owners' Stage 1 plan, 17 Dec 2026), against real
// answers recorded from the sources at 14:02 UTC (9:02 am) on 17 Dec 2026
// with `node src/run.mjs --group va --record`
// (tests/fixtures/va-2026-12-17-raw.json.gz), with the Hot Map's tide and
// current predictions for Virginia's places as they were built that morning
// with the Chickahominy edge at its mouth
// (tests/fixtures/va-places-2026-12-17.json.gz, a copy of
// preview/site/map/places-va.json, which is not kept in git).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { build } from '../src/report.mjs';
import { plan } from '../src/sources.mjs';
import { loadGroup } from '../src/groups.mjs';
import { loadRules, buildRatings, predictionPlan } from '../src/hotmap.mjs';
import { runDay, agenciesOf, regionsIndex } from '../src/run.mjs';
import { archivedRuns, isArchived } from '../src/runs.mjs';
import { buildPreview } from '../tools/preview.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RAW = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'tests/fixtures/va-2026-12-17-raw.json.gz'))));
const PLACES = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'tests/fixtures/va-places-2026-12-17.json.gz'))));
const NOW = new Date('2026-12-17T14:02:36.125Z');
const raw = () => structuredClone(RAW);
const va = loadGroup(ROOT, 'va').config;
const md = loadGroup(ROOT, 'md').config;
const VMRC = 'https://mrc.virginia.gov/regulations/swrecfishingrules.shtm';
const PRFC = 'https://prfc.us/fishing_potomac.html';
const DNR = 'https://dnr.maryland.gov/fisheries/Pages/sb_reg_maps.aspx';
const make = (calendar = { periods: [] }, config = va) => build({ raw: raw(), config, calendar, now: NOW, byAgency: config === va });
const region = (r, id) => r.regions.find(x => x.id === id);
const withPlaces = root => { fs.mkdirSync(path.join(root, 'preview/site/map'), { recursive: true }); fs.writeFileSync(path.join(root, 'preview/site/map/places-va.json'), JSON.stringify(PLACES)); return root; };
const tempRoot = (extra = []) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bay-va-'));
  for (const d of ['config', 'season', 'fonts', 'rules', ...extra]) fs.cpSync(path.join(ROOT, d), path.join(root, d), { recursive: true });
  return root;
};
// The same with Virginia switched off, as it was before 17 Dec 2026: what a
// group that is not public does (builds only into preview/site/).
const previewRoot = (extra = []) => {
  const root = tempRoot(extra);
  const file = path.join(root, 'config/groups/va.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), public: false }));
  return root;
};
const filesUnder = dir => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).filter(f => fs.statSync(path.join(dir, f)).isFile()).sort() : []);

test('the recording is a whole Virginia update: every request the plan makes, and the places\u2019 predictions', () => {
  const keys = [...plan(va, NOW), ...predictionPlan(PLACES, NOW)].map(r => r.key).sort();
  assert.deepEqual(Object.keys(RAW).sort(), keys);
  assert.ok(Object.keys(RAW).some(k => k.startsWith('hot:tide:')) && Object.keys(RAW).some(k => k.startsWith('hot:cur:')));
});

test('Virginia\u2019s report has its four parts of the Bay, with their names', () => {
  const r = make();
  assert.deepEqual(r.regions.map(g => [g.id, g.name]), [['va-north', 'Virginia Bay North'], ['bay-mouth', 'Bay Mouth'], ['york', 'York River'], ['james', 'James & Hampton Roads']]);
});

test('every configured station is in the report, each reading with its station and time or "not reporting"', () => {
  const r = make();
  for (const cr of va.regions) {
    const g = region(r, cr.id);
    assert.deepEqual(g.stations.map(s => s.id), cr.stations.map(s => s.id), cr.id);
    for (const cs of cr.stations) {
      const s = g.stations.find(x => x.id === cs.id);
      assert.equal(s.name, cs.name);
      assert.ok(s.link.startsWith('https://'), `${cs.id} links to its source`);
      for (const kind of cs.products) {
        const v = s.readings[kind];
        assert.ok(v, `${cs.id} ${kind} is listed`);
        if (v.ok) assert.ok(v.at && (v.value != null || v.speed != null), `${cs.id} ${kind} has a value and a time`);
        else assert.match(v.text, /not reporting/, `${cs.id} ${kind}`);
      }
    }
  }
  // Two buoys NDBC has not published for 45 days are shown as not reporting, never filled in.
  for (const id of ['44041', '44064']) {
    const s = r.regions.flatMap(g => g.stations).find(x => x.id === id);
    assert.ok(Object.values(s.readings).every(v => v.ok === false && /not reporting/.test(v.text)), id);
    assert.ok(r.optional_buoys.some(b => b.id === id && b.reporting.length === 0));
  }
});

test('the source\u2019s own numbers, with their station and time (checked against the recorded answers)', () => {
  const r = make();
  const yk = region(r, 'york').stations.find(s => s.id === '8637689');
  const ans = JSON.parse(RAW['coops:8637689:water_temperature'].body).data.at(-1);
  assert.equal(yk.readings.water_temperature.value, Number(ans.v));
  assert.equal(region(r, 'york').lines.water.startsWith(`Water ${Number(ans.v).toFixed(1)}°F at Yorktown`), true);
  // Taskinas Creek has only NDBC's .ocean file (no_txt): its temperature is the file's OTMP, converted from °C.
  const tc = region(r, 'york').stations.find(s => s.id === 'TCSV2');
  const row = RAW['ndbc-ocean:TCSV2'].body.split('\n')[2].trim().split(/\s+/);
  assert.equal(tc.readings.water_temperature.value, Number(row[6]) * 9 / 5 + 32);
  assert.equal(tc.readings.water_temperature.converted, true);
  assert.equal(tc.readings.salinity.value, Number(row[8]));
  assert.equal(tc.readings.water_temperature.at, new Date(Date.UTC(+row[0], +row[1] - 1, +row[2], +row[3], +row[4])).toISOString());
});

test('the plan fetches only the .ocean file for a no_txt station, and every river gauge of a part of the Bay', () => {
  const keys = plan(va, NOW).map(r => r.key);
  assert.ok(keys.includes('ndbc-ocean:TCSV2'));
  assert.ok(!keys.includes('ndbc:TCSV2'));
  for (const g of ['USGS-01668000', 'USGS-01673000', 'USGS-01674500', 'USGS-02037500', 'USGS-02041650', 'USGS-02042500']) assert.ok(keys.includes(`usgs:${g}`), g);
  // Maryland's plan is unchanged by this: one gauge each, every buoy's .txt.
  const mdKeys = plan(md, NOW).map(r => r.key);
  assert.deepEqual(mdKeys.filter(k => k.startsWith('usgs:')), ['usgs:USGS-01578310', 'usgs:USGS-01646500']);
  assert.equal(JSON.stringify(plan(md, NOW)), JSON.stringify(plan(JSON.parse(fs.readFileSync(path.join(ROOT, 'config/stations.json'), 'utf8')), NOW)));
});

test('a part of the Bay with several rivers lists them all; the first is its "river"', () => {
  const r = make();
  const j = region(r, 'james');
  assert.deepEqual(j.rivers.map(x => x.name), ['James River near Richmond', 'Appomattox River at Matoaca', 'Chickahominy River near Providence Forge']);
  assert.deepEqual(j.river, j.rivers[0]);
  for (const x of j.rivers) assert.ok(x.ok ? /cubic feet a second/.test(x.text) : /not reporting/.test(x.text));
  assert.equal(region(r, 'bay-mouth').river, null);
  assert.equal(region(r, 'bay-mouth').rivers, undefined);
});

test('with no VMRC period: "check VMRC\u2019s current rules", VMRC\u2019s link, a VMRC flag, no striped bass heat', () => {
  // The committed calendar has VMRC periods since 18 Dec 2026 (Corey); this
  // checks the case with none, so they are taken out here.
  const real = JSON.parse(fs.readFileSync(path.join(ROOT, 'season/striped-bass.json'), 'utf8'));
  const calendar = { ...real, periods: real.periods.filter(p => p.agency !== 'vmrc'), checked_by_agency: undefined };
  const r = make(calendar);
  for (const g of r.regions) {
    assert.equal(g.season.status, 'unknown', g.id);
    assert.equal(g.season.line, 'Striped bass: check VMRC\u2019s current rules.');
    assert.equal(g.season.link, VMRC);
  }
  assert.deepEqual(r.season.flags, [`VMRC: The season calendar has no entry covering ${r.day}.`]);
  assert.equal(r.season.agencies.vmrc.empty, true);
  assert.equal(r.season.agencies.vmrc.stale, true);
  assert.deepEqual(r.season.agencies.vmrc.regions, ['va-north', 'bay-mouth', 'york', 'james']);
  // The ratings' gate: unknown everywhere, so striped bass is not rated.
  const rules = loadRules(path.join(ROOT, 'rules'), 'va');
  const ratings = buildRatings({ rulesList: rules.filter(x => x.species === 'striped-bass'), places: { spots: [], zones: [] }, report: r, raw: raw(), calendar, now: NOW, agencies: agenciesOf(va) });
  const gate = ratings['striped-bass'].gate[r.day].regions;
  for (const g of r.regions) assert.deepEqual(gate[g.id], { status: 'unknown', line: g.season.line, link: VMRC });
});

test('a VMRC period with no regions covers every Virginia part of the Bay, and no Maryland one', () => {
  const calendar = { periods: [{ from: '2026-12-01', to: '2026-12-31', status: 'open', agency: 'vmrc' }] };
  for (const g of make(calendar).regions) assert.deepEqual([g.season.status, g.season.line, g.season.link], ['open', 'Striped bass: open season under VMRC rules.', VMRC], g.id);
  const mdRaw = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'tests/fixtures/2026-12-13T0451Z-raw.json.gz'))));
  const mdr = build({ raw: mdRaw, config: md, calendar, now: new Date('2026-12-13T04:51:32Z') });
  for (const g of mdr.regions) assert.equal(g.season.status, 'unknown', g.id);
});

test('a Maryland DNR period with no regions covers the Maryland Bay only: not Virginia, not the Potomac (PRFC)', () => {
  const calendar = { periods: [{ from: '2026-12-01', to: '2026-12-31', status: 'catch-and-release' }] };
  for (const g of make(calendar).regions) assert.equal(g.season.status, 'unknown', g.id);
  const mdRaw = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'tests/fixtures/2026-12-13T0451Z-raw.json.gz'))));
  const mdr = build({ raw: mdRaw, config: md, calendar, now: new Date('2026-12-13T04:51:32Z') });
  for (const id of ['upper', 'middle', 'lower']) assert.deepEqual([region(mdr, id).season.status, region(mdr, id).season.link], ['catch-and-release', DNR], id);
  const pot = region(mdr, 'potomac').season;
  assert.deepEqual([pot.status, pot.line, pot.link], ['unknown', 'Striped bass: check PRFC\u2019s current rules.', PRFC]);
  // Maryland's report keeps its shape: no agency block, the flag as before.
  assert.equal(mdr.season.agencies, undefined);
  assert.deepEqual(mdr.season.flags, ['The season calendar has no entry covering 2026-12-12.']);
});

test('the Tidal Potomac is PRFC\u2019s in the report and in the ratings\u2019 gate (D8)', () => {
  const mdRaw = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'tests/fixtures/2026-12-13T0451Z-raw.json.gz'))));
  const calendar = { periods: [{ from: '2026-12-01', to: '2026-12-31', status: 'no-targeting', agency: 'prfc' }] };
  const mdr = build({ raw: mdRaw, config: md, calendar, now: new Date('2026-12-13T04:51:32Z') });
  assert.deepEqual([region(mdr, 'potomac').season.status, region(mdr, 'potomac').season.link], ['no-targeting', PRFC]);
  for (const id of ['upper', 'middle', 'lower']) assert.equal(region(mdr, id).season.line, 'Striped bass: check Maryland DNR\u2019s current rules.');
  const rules = loadRules(path.join(ROOT, 'rules')).filter(x => x.species === 'striped-bass');
  const gate = buildRatings({ rulesList: rules, places: { spots: [], zones: [] }, report: mdr, raw: mdRaw, calendar, now: new Date('2026-12-13T04:51:32Z'), agencies: agenciesOf(md) })['striped-bass'].gate[mdr.day].regions;
  assert.deepEqual(gate.potomac, { status: 'no-targeting', line: 'Striped bass: no targeting allowed.', link: PRFC });
});

test('Maryland reads its rules files exactly; Virginia\u2019s overlay is version 0.7-va, approved by both owners, and changes only what it names', () => {
  const base = loadRules(path.join(ROOT, 'rules'));
  assert.deepEqual(loadRules(path.join(ROOT, 'rules'), 'md'), base);
  const v = loadRules(path.join(ROOT, 'rules'), 'va');
  assert.deepEqual(v.map(r => r.species), base.map(r => r.species));
  const by = Object.fromEntries(v.map(r => [r.species, r]));
  for (const r of v) {
    assert.equal(r.version, '0.7-va');
    assert.equal(r.status, 'approved');
    assert.deepEqual(r.reviewed_by, ['Corey', 'James']);
    assert.equal(r.base_version, base.find(b => b.species === r.species).version);
    assert.ok(r.regions.every(id => ['va-north', 'bay-mouth', 'york', 'james'].includes(id)), `${r.species} names Virginia parts only`);
    assert.match(r.overlay.basis_note, /Maryland DNR source, used for Virginia water \(D10\)/);
    // Scoring numbers are the Maryland file's.
    assert.deepEqual(r.factors, base.find(b => b.species === r.species).factors, r.species);
  }
  assert.equal(by['striped-bass'].agency, 'vmrc');
  assert.equal(by['striped-bass'].season_calendar, 'striped-bass');
  assert.equal(by['striped-bass'].page_link.link, VMRC);
  for (const sp of ['channel-catfish', 'largemouth-bass', 'snakehead', 'yellow-perch']) { assert.deepEqual(by[sp].regions, [], sp); assert.equal(by[sp].agency, 'va-dwr'); }
  assert.deepEqual(by['blue-catfish'].regions, ['va-north', 'york', 'james']);
  assert.deepEqual(by.croaker.in_season.months, [4, 5, 6, 7, 8, 9, 10]);
  assert.equal(by.croaker.in_season.basis, 'judgement');
  assert.deepEqual(by['summer-flounder'].in_season.months, [5, 6, 7, 8, 9, 10]);
  assert.deepEqual(by['black-drum'].in_season.months, [4, 5, 6]);
  assert.deepEqual(by['black-drum'].in_season, base.find(b => b.species === 'black-drum').in_season, 'black drum months: the owners\u2019 question, unchanged');
});

test('a group that is not public (Virginia before 17 Dec) writes only under preview/site/: no card, no caption, no post, nothing in site/ or the archive', async () => {
  const root = previewRoot();
  const out = await runDay({ root, raw: raw(), now: NOW, archive: false, png: false, group: 'va' });
  assert.equal(out.report.regions.length, 4);
  assert.equal(out.report.card, undefined);
  assert.equal(out.report.post.skip, true);
  assert.match(out.report.post.reasons[0], /D13/);
  assert.equal(out.report.title.startsWith('Virginia Chesapeake report, '), true);
  assert.deepEqual(out.report.group, { id: 'va', name: 'Virginia Chesapeake', public: false });
  assert.deepEqual(filesUnder(path.join(root, 'site')), []);
  assert.ok(!fs.existsSync(path.join(root, 'archive')));
  assert.deepEqual(filesUnder(path.join(root, 'preview')), ['site/data/latest-va.json']);
  const latest = JSON.parse(fs.readFileSync(path.join(root, 'preview/site/data/latest-va.json'), 'utf8'));
  assert.equal(latest.run.id, '2026-12-17T04:30');
  await assert.rejects(runDay({ root, raw: raw(), now: NOW, archive: true, png: false, group: 'va' }), /not public/);
});

test('once public, Virginia archives under groups/va/ with no card or caption, apart from Maryland\u2019s update', async () => {
  const root = tempRoot();
  const file = path.join(root, 'config/groups/va.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), public: true }));
  const out = await runDay({ root, raw: raw(), now: NOW, png: false, group: 'va' });
  const day = path.join(root, 'archive/2026/12/17');
  assert.equal(out.first, true);
  assert.deepEqual(filesUnder(day), ['groups/va/raw.json.gz', 'groups/va/report.json', 'groups/va/runs/0430/run.json']);
  assert.ok(isArchived(root, out.run, 'va'));
  assert.ok(!isArchived(root, out.run), 'Maryland\u2019s update is still due');
  assert.deepEqual(archivedRuns(root), []);
  assert.deepEqual(filesUnder(path.join(root, 'site')), ['data/latest-va.json', 'data/regions.json', 'map/about-va.json']);
  const about = JSON.parse(fs.readFileSync(path.join(root, 'site/map/about-va.json'), 'utf8'));
  assert.ok(about.excluded.some(x => x.id === '334.220') && /VMRC/.test(about.reefs), 'the How it works lines are written with the update');
  const idx = JSON.parse(fs.readFileSync(path.join(root, 'site/data/regions.json'), 'utf8'));
  assert.deepEqual(idx.groups.map(g => g.id), ['md', 'va']);
  assert.equal((await runDay({ root, raw: raw(), now: NOW, png: false, group: 'va' })).already, true);
});

test('Maryland\u2019s own update writes site/data/regions.json (the public groups: Maryland, then Virginia), so the published page finds it', async () => {
  const root = tempRoot();
  const mdRaw = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'tests/fixtures/2026-12-13T0549Z-raw.json.gz'))));
  await runDay({ root, raw: mdRaw, now: new Date('2026-12-13T05:49:06Z'), archive: false, png: false });
  const file = path.join(root, 'site/data/regions.json');
  assert.ok(fs.existsSync(file), 'written by the Maryland run');
  const want = JSON.stringify(regionsIndex(ROOT, [loadGroup(ROOT, 'md').group, loadGroup(ROOT, 'va').group]), null, 1) + '\n';
  assert.equal(fs.readFileSync(file, 'utf8'), want);
  assert.deepEqual(JSON.parse(want).groups.map(g => g.id), ['md', 'va']);
  assert.ok(!fs.existsSync(path.join(root, 'preview')), 'nothing written to the preview');
  // With Virginia off, Maryland's run lists Maryland alone, as before.
  const off = previewRoot();
  await runDay({ root: off, raw: mdRaw, now: new Date('2026-12-13T05:49:06Z'), archive: false, png: false });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(off, 'site/data/regions.json'), 'utf8')).groups.map(g => g.id), ['md']);
});

test('the page\u2019s regions list names the public groups only (Maryland alone today); the preview\u2019s names both', () => {
  const idx = regionsIndex(ROOT, [loadGroup(ROOT, 'md').group]);
  assert.equal(idx.format, 'nvr-bay-regions/1');
  assert.deepEqual(idx.groups.map(g => g.id), ['md']);
  assert.deepEqual(idx.groups[0].regions, [
    { id: 'upper', name: 'Upper Bay', short: 'Upper', agency: 'md-dnr' }, { id: 'middle', name: 'Middle Bay', short: 'Middle', agency: 'md-dnr' },
    { id: 'lower', name: 'Lower Bay', short: 'Lower', agency: 'md-dnr' }, { id: 'potomac', name: 'Tidal Potomac', short: 'Potomac', agency: 'prfc' }]);
  assert.equal(idx.groups[0].files.report, 'data/latest.json');
  assert.deepEqual(Object.keys(idx.agencies).sort(), ['md-dnr', 'prfc']);
  assert.ok(!JSON.stringify(idx).includes('_about'));
  const root = previewRoot();
  fs.mkdirSync(path.join(root, 'site/data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'site/data/latest.json'), '{}');
  const p = buildPreview(root);
  const pidx = JSON.parse(fs.readFileSync(path.join(root, 'preview/site/data/regions.json'), 'utf8'));
  assert.deepEqual(pidx.groups.map(g => g.id), ['md', 'va']);
  assert.deepEqual(pidx.groups[1].regions.map(r => [r.id, r.short, r.agency]), [['va-north', 'Va. North', 'vmrc'], ['bay-mouth', 'Bay Mouth', 'vmrc'], ['york', 'York', 'vmrc'], ['james', 'James', 'vmrc']]);
  assert.equal(pidx.groups[1].default_region, 'bay-mouth');
  assert.ok(pidx.agencies.vmrc.link === VMRC);
  assert.ok(fs.existsSync(path.join(root, 'preview/site/data/latest.json')), 'Maryland\u2019s page is copied');
  assert.ok(!fs.existsSync(path.join(root, 'site/data/regions.json')), 'the preview never writes into site/');
  assert.ok(p.missing.some(m => m.startsWith('va report')));
});

test('Virginia\u2019s ratings: its own places only, its own rules (0.7-va, approved), into preview/site/ while not public', async () => {
  const root = withPlaces(previewRoot());
  const out = await runDay({ root, raw: raw(), now: NOW, archive: false, png: false, group: 'va' });
  const VA = ['va-north', 'bay-mouth', 'york', 'james'];
  for (const [sp, r] of Object.entries(out.ratings)) {
    assert.equal(r.rules_version, '0.7-va', sp);
    assert.equal(r.rules_status, 'approved', sp);
    assert.ok(r.spots.every(x => VA.includes(x.rg)), `${sp}: Virginia places only`);
    assert.deepEqual(Object.keys(r.gate[r.day].regions), VA);
  }
  // Every place the rules name a part of Virginia for is listed; nothing else.
  const rules = Object.fromEntries(loadRules(path.join(ROOT, 'rules'), 'va').map(r => [r.species, r]));
  for (const [sp, r] of Object.entries(out.ratings)) assert.equal(r.spots.length, PLACES.spots.filter(p => rules[sp].regions.includes(p.region)).length, sp);
  // VMRC periods entered (Corey, 18 Dec 2026: VMRC's schedule is the same as
  // Maryland's), so striped bass is rated in Virginia on a covered day.
  assert.ok(out.ratings['striped-bass'].spots.some(x => x.sc.some(v => v != null)), 'striped bass is rated in Virginia');
  for (const sp of ['channel-catfish', 'largemouth-bass', 'snakehead', 'yellow-perch']) assert.equal(out.ratings[sp].spots.length, 0, sp);
  // Measured values are never in the ratings: a place points at its station.
  for (const x of out.ratings['white-perch'].spots.filter(x => x.temp)) assert.ok(out.report.regions.some(g => g.stations.some(st => st.id === x.temp.st)));
  // Files: the ratings, rules and report under preview/site/; nothing in site/.
  assert.deepEqual(filesUnder(path.join(root, 'site')), []);
  const prev = filesUnder(path.join(root, 'preview/site'));
  assert.ok(prev.includes('map/ratings/va/index.json') && prev.includes('map/ratings/va/striped-bass.json') && prev.includes('map/ratings/va/stations.json'));
  assert.ok(prev.includes('map/rules/va/striped-bass.json') && prev.includes('map/rules/va/conditions.json'));
  const idx = JSON.parse(fs.readFileSync(path.join(root, 'preview/site/map/ratings/va/index.json'), 'utf8'));
  assert.deepEqual(Object.values(idx.season[out.report.day]).map(v => v.link), VA.map(() => VMRC));
  const st = JSON.parse(fs.readFileSync(path.join(root, 'preview/site/map/ratings/va/stations.json'), 'utf8'));
  // 44042, the Potomac-mouth buoy, with Lewisetta in Va. North (plan section 5 rule 2).
  assert.deepEqual(Object.keys(st).sort(), ['44041', '44042', '44058', '44064', '44072', '44087', 'TCSV2'], 'the buoys\u2019 positions, from Virginia\u2019s configuration');
});
