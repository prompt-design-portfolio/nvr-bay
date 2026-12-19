// The three updates a day, the archive of every update, and the parts of
// the report that must be fresh at each one (warnings, water level, the
// zone forecast). Real recorded answers: the 14 Dec 2026 archive and the
// Weather Service and water-level answers recorded at 10:20 pm on 14 Dec.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { slotFor, runById, mdAt, archivedRuns, isArchived } from '../src/runs.mjs';
import { runDay, rebuildMap, calendarOf, seasonLines, agenciesOf } from '../src/run.mjs';
import { loadGroup } from '../src/groups.mjs';
import { build } from '../src/report.mjs';
import { coopsLatest, nwsAlerts, nwsForecast } from '../src/parse.mjs';
import { plan } from '../src/sources.mjs';
import { buildRatings, loadRules } from '../src/hotmap.mjs';
import { measured } from '../src/buoys.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const gz = p => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, p))));
const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/stations.json'), 'utf8'));
const EVENING = gz('tests/fixtures/2026-12-15T0320Z-nws-and-levels.json.gz');
const EVENING_NOW = new Date('2026-12-15T03:20:00Z'); // 10:20 pm Mon 14 Dec in Maryland
const DEC14 = () => gz('archive/2026/12/14/raw.json.gz');

const due = iso => slotFor(new Date(iso));

test('an update by its id (the scheduled job gives every other group Maryland\'s), whatever the clock says', () => {
  for (const id of ['2026-12-17T04:30', '2026-12-17T12:30', '2026-12-17T19:45', '2026-03-08T04:30', '2026-11-01T19:45']) {
    const r = runById(id);
    assert.equal(r.id, id); assert.deepEqual(r, slotFor(new Date(r.at)), id);
  }
  // Last night's 7:45 pm stays last night's, even when the job runs past 4:30 am.
  assert.equal(runById('2026-12-17T19:45').day, '2026-12-17');
  assert.equal(runById('2026-12-17T19:45').next.id, '2026-12-18T04:30');
  for (const bad of ['2026-12-17T19:46', '2026-12-17', '', null, 'tomorrow']) assert.equal(runById(bad), null, String(bad));
});

test('the update due: the latest that has started in Maryland, or last night\'s 7:45 pm before 4:30 am', () => {
  // Winter (EST, UTC-5).
  assert.equal(due('2026-12-14T09:29:00Z').id, '2026-12-13T19:45'); // 4:29 am
  assert.equal(due('2026-12-14T09:30:00Z').id, '2026-12-14T04:30'); // 4:30 am
  assert.equal(due('2026-12-14T17:29:00Z').id, '2026-12-14T04:30'); // 12:29 pm
  assert.equal(due('2026-12-14T17:30:00Z').id, '2026-12-14T12:30');
  assert.equal(due('2026-12-15T00:44:00Z').id, '2026-12-14T12:30'); // 7:44 pm
  assert.equal(due('2026-12-15T00:45:00Z').id, '2026-12-14T19:45');
  // Across midnight: still last night's update until 4:30 am.
  assert.equal(due('2026-12-15T04:59:00Z').id, '2026-12-14T19:45'); // 11:59 pm
  assert.equal(due('2026-12-15T05:00:00Z').id, '2026-12-14T19:45'); // midnight
  assert.equal(due('2026-12-15T09:00:00Z').id, '2026-12-14T19:45'); // 4:00 am
  // Across the year's end.
  assert.equal(due('2027-01-01T06:00:00Z').id, '2026-12-31T19:45');
});

test('the next update, for "next update 4:30 am"', () => {
  const r = due('2026-12-15T03:20:00Z');
  assert.equal(r.slot, '19:45');
  assert.equal(r.at, '2026-12-14T19:45:00-05:00');
  assert.deepEqual(r.next, { id: '2026-12-15T04:30', at: '2026-12-15T04:30:00-05:00', label: '4:30 am' });
  assert.equal(due('2026-12-14T12:00:00Z').next.label, '12:30 pm');
  assert.equal(due('2026-12-14T18:00:00Z').next.label, '7:45 pm');
});

test('the clocks going forward (14 Mar 2027) and back (7 Nov 2027)', () => {
  // Spring: 2 am EST becomes 3 am EDT. 4:30 am that day is 08:30 UTC.
  assert.equal(mdAt('2027-03-14', 270).toISOString(), '2027-03-14T08:30:00.000Z');
  assert.equal(due('2027-03-14T08:29:00Z').id, '2027-03-13T19:45');
  assert.equal(due('2027-03-14T08:30:00Z').id, '2027-03-14T04:30');
  assert.equal(due('2027-03-14T08:30:00Z').at, '2027-03-14T04:30:00-04:00');
  // The night before: 7:45 pm EST, next update 4:30 am EDT.
  assert.equal(due('2027-03-14T00:45:00Z').id, '2027-03-13T19:45');
  assert.equal(due('2027-03-14T00:45:00Z').next.at, '2027-03-14T04:30:00-04:00');
  assert.equal(due('2027-03-14T16:30:00Z').id, '2027-03-14T12:30');
  assert.equal(due('2027-03-14T23:45:00Z').id, '2027-03-14T19:45');
  // Autumn: 2 am EDT becomes 1 am EST. 4:30 am that day is 09:30 UTC.
  assert.equal(mdAt('2027-11-07', 270).toISOString(), '2027-11-07T09:30:00.000Z');
  assert.equal(due('2027-11-07T09:29:00Z').id, '2027-11-06T19:45');
  assert.equal(due('2027-11-07T09:30:00Z').id, '2027-11-07T04:30');
  assert.equal(due('2027-11-06T23:45:00Z').id, '2027-11-06T19:45'); // 7:45 pm EDT
  assert.equal(due('2027-11-07T05:30:00Z').id, '2027-11-06T19:45'); // 1:30 am, the second time
  assert.equal(due('2027-11-08T00:45:00Z').id, '2027-11-07T19:45'); // 7:45 pm EST
});

test('every firing in the schedule lands on its own update or on one already done', () => {
  const crons = fs.readFileSync(path.join(ROOT, '.github/workflows/bay-report.yml'), 'utf8').match(/cron: '(\d+) (\d+) \* \* \*'/g)
    .map(c => c.match(/'(\d+) (\d+)/).slice(1).map(Number));
  assert.equal(crons.length, 12);
  // For a winter day and a summer day, the updates the firings hit are
  // exactly the three of that day (or the night before's, already done).
  for (const day of ['2026-12-14', '2027-07-14']) {
    const hit = new Set(crons.map(([m, h]) => due(`${day}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`).id));
    for (const k of ['04:30', '12:30']) assert.ok(hit.has(`${day}T${k}`), `${day} ${k}`);
    // 7:45 pm is after midnight UTC in winter, so it is the firing of the next UTC day.
    const prev = new Date(Date.parse(`${day}T12:00:00Z`) - 86400000).toISOString().slice(0, 10);
    assert.ok(hit.has(`${day}T19:45`) || hit.has(`${prev}T19:45`), `${day} 19:45`);
    // And each update is hit on time (within 5 minutes of its start) by one firing.
    for (const k of [270, 750, 1185]) {
      const start = mdAt(day, k).getTime();
      assert.ok(crons.some(([m, h]) => { const t = Date.UTC(...day.split('-').map((x, i) => i === 1 ? x - 1 : +x), h, m); return [t, t + 86400000, t - 86400000].some(x => x >= start && x - start <= 5 * 60000); }), `${day} ${k}`);
    }
  }
});

test('the archive before three updates a day counts each day as one update', () => {
  const runs = archivedRuns(ROOT).filter(r => r.day <= '2026-12-14');
  assert.deepEqual(runs.map(r => r.id), ['2026-12-13T04:30', '2026-12-14T04:30']);
  assert.ok(isArchived(ROOT, due('2026-12-14T15:00:00Z')), '14 Dec 4:30 am update is the archived morning report');
  assert.ok(!isArchived(ROOT, due('2026-12-15T01:00:00Z')), '14 Dec 7:45 pm was never run');
});

// Two updates on one day: the first writes the day's files; the second adds
// its own and changes none of them.
const FIX1 = gz('tests/fixtures/2026-12-13T0451Z-raw.json.gz');
const FIX2 = gz('tests/fixtures/2026-12-13T0549Z-raw.json.gz');
const tempRoot = (extra = []) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bay-runs-'));
  for (const d of ['config', 'season', 'fonts', ...extra]) fs.cpSync(path.join(ROOT, d), path.join(root, d), { recursive: true });
  return root;
};

test('every update is archived; later ones never change the day\'s card, caption or report', async () => {
  const root = tempRoot();
  const noon = due('2026-12-12T18:00:00Z');
  const first = await runDay({ root, raw: structuredClone(FIX1), now: new Date('2026-12-13T04:51:32Z'), run: noon });
  const day = path.join(root, 'archive/2026/12/12');
  assert.equal(first.first, true);
  for (const f of ['raw.json.gz', 'report.json', 'caption.txt', 'card.svg', 'card.png', 'runs/1230/run.json']) assert.ok(fs.existsSync(path.join(day, f)), f);
  assert.ok(!fs.existsSync(path.join(day, 'runs/1230/report.json')), 'the first update\'s report is the day\'s own');
  const snap = f => fs.readFileSync(path.join(day, f));
  const before = Object.fromEntries(['raw.json.gz', 'report.json', 'caption.txt', 'card.svg', 'card.png'].map(f => [f, snap(f)]));
  const siteCard = fs.readFileSync(path.join(root, 'site/data/card.png'));
  const dayReport = JSON.parse(before['report.json']);
  assert.equal(dayReport.run.id, '2026-12-12T12:30');

  const later = await runDay({ root, raw: structuredClone(FIX2), now: new Date('2026-12-13T05:49:06Z') });
  assert.equal(later.run.id, '2026-12-12T19:45');
  assert.equal(later.first, false);
  for (const f of ['raw.json.gz', 'report.json', 'run.json']) assert.ok(fs.existsSync(path.join(day, 'runs/1945', f)), f);
  for (const [f, b] of Object.entries(before)) assert.deepEqual(snap(f), b, `${f} unchanged`);
  assert.deepEqual(fs.readFileSync(path.join(root, 'site/data/card.png')), siteCard, 'the page\'s card is the day\'s card');
  const latest = JSON.parse(fs.readFileSync(path.join(root, 'site/data/latest.json'), 'utf8'));
  assert.equal(latest.run.id, '2026-12-12T19:45');
  assert.equal(latest.run.next.label, '4:30 am');
  assert.equal(latest.generated_at, '2026-12-13T00:49:06-05:00');
  assert.deepEqual(latest.card, dayReport.card, 'the latest update names the day\'s card and caption');
  assert.deepEqual(latest.post, dayReport.post);

  const again = await runDay({ root, raw: structuredClone(FIX2), now: new Date('2026-12-13T05:55:00Z') });
  assert.equal(again.already, true);
  assert.deepEqual(archivedRuns(root).map(r => r.id), ['2026-12-12T12:30', '2026-12-12T19:45']);
});

test('a local snapshot (--no-archive) writes the page\'s files and leaves the archive alone', async () => {
  const root = tempRoot();
  const out = await runDay({ root, raw: structuredClone(FIX2), now: new Date('2026-12-13T05:49:06Z'), archive: false, png: false });
  assert.equal(out.run.id, '2026-12-12T19:45');
  assert.ok(!fs.existsSync(path.join(root, 'archive')));
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'site/data/latest.json'), 'utf8')).run.id, '2026-12-12T19:45');
  assert.ok(!fs.existsSync(path.join(root, 'site/data/card.png')));
});

test('Cambridge: the newest row of a "latest" answer, not the oldest (14 Dec 2026)', () => {
  const raw = DEC14()['coops:8571892:water_level'];
  assert.equal(JSON.parse(raw.body).data.length, 720, 'NOAA sent three days for "latest"');
  const v = coopsLatest(raw, 'water_level');
  assert.equal(v.at.toISOString(), '2026-12-14T12:12:00.000Z');
  assert.equal(v.value, 1.922);
  const r = build({ raw: DEC14(), config, calendar: { periods: [] }, now: new Date('2026-12-14T12:18:06Z') });
  const cam = r.regions.flatMap(g => g.stations).find(s => s.id === '8571892');
  assert.equal(cam.readings.water_level.ok, true);
  assert.equal(cam.readings.water_level.at, '2026-12-14T12:12:00.000Z');
});

test('warnings keep the Weather Service\'s area words, zones, end and expiry (10:20 pm, 14 Dec)', () => {
  const { alerts } = nwsAlerts(EVENING['nws:alerts']);
  assert.equal(alerts.length, 4);
  for (const a of alerts) {
    assert.equal(a.event, 'Small Craft Advisory');
    assert.equal(a.ends, '2026-12-15T18:00:00-05:00');
    assert.equal(a.expires, '2026-12-15T05:30:00-05:00');
    assert.equal(a.until, a.ends, 'the event ends at 6 pm; the message only expires at 5:30 am');
  }
  assert.deepEqual(alerts.map(a => a.area).sort(), [
    'Chesapeake Bay from Drum Point MD to Smith Point VA; Tangier Sound and the inland waters surrounding Bloodsworth Island',
    'Chesapeake Bay from Sandy Point to North Beach MD; Chesapeake Bay from North Beach to Drum Point MD; Tidal Potomac from Cobb Island MD to Smith Point VA; Eastern Bay; Choptank River to Cambridge MD and the Little Choptank River; Patuxent River to Broomes Island MD',
    'Chesapeake Bay north of Pooles Island MD; Chesapeake Bay from Pooles Island to Sandy Point MD; Tidal Potomac from Key Bridge to Indian Head MD; Patapsco River including Baltimore Harbor; Chester River to Queenstown MD',
    'Tidal Potomac from Indian Head to Cobb Island MD',
  ]);
  assert.deepEqual(alerts.find(a => a.area.startsWith('Tidal Potomac from Indian')).zones, ['ANZ536']);
  // In the report: all four, each with its area, zones and end.
  const r = build({ raw: structuredClone(EVENING), config, calendar: { periods: [] }, now: EVENING_NOW });
  assert.equal(r.alerts.length, 4);
  for (const a of r.alerts) { assert.ok(a.area); assert.ok(a.zones.length); assert.equal(a.ends, '2026-12-15T18:00:00-05:00'); assert.equal(a.expires, '2026-12-15T05:30:00-05:00'); }
});

test('exact repeats are one warning; the same event for different areas stays separate', () => {
  const body = JSON.parse(EVENING['nws:alerts'].body);
  const copy = structuredClone(body.features[0]);
  copy.properties.id += '.repeat';
  copy.properties.affectedZones = [...copy.properties.affectedZones, 'https://api.weather.gov/zones/forecast/ANZ999'];
  body.features.push(copy);
  const { alerts } = nwsAlerts({ status: 200, body: JSON.stringify(body) });
  assert.equal(alerts.length, 4);
  const merged = alerts.find(a => a.ids.length === 2);
  assert.ok(merged.zones.includes('ANZ999'));
});

test('the Weather Service\'s message type and the messages it replaces are kept; a cancellation is its own record', () => {
  const body = JSON.parse(EVENING['nws:alerts'].body);
  const cancel = structuredClone(body.features[0]);
  cancel.properties.id += '.cancel'; cancel.properties.messageType = 'Cancel';
  cancel.properties.headline = 'The Small Craft Advisory has been cancelled.';
  cancel.properties.references = [{ identifier: body.features[0].properties.id }];
  body.features.push(cancel);
  const { alerts } = nwsAlerts({ status: 200, body: JSON.stringify(body) });
  assert.equal(alerts.length, 5, 'the cancellation is not merged into the warning it cancels');
  const c = alerts.find(a => a.messageType === 'Cancel');
  assert.deepEqual(c.refs, [body.features[0].properties.id]);
  const r = build({ raw: { ...structuredClone(EVENING), 'nws:alerts': { status: 200, body: JSON.stringify(body) } }, config, calendar: { periods: [] }, now: EVENING_NOW });
  assert.ok(r.alerts.some(a => a.messageType === 'Cancel' && a.refs.length === 1), 'the report keeps them for the page');
});

test('a warning that has ended is not in force: the morning\'s gale is gone by the evening', () => {
  const raw = DEC14();
  const morning = build({ raw: structuredClone(raw), config, calendar: { periods: [] }, now: new Date('2026-12-14T12:18:06Z') });
  assert.equal(morning.alerts.length, 4);
  assert.ok(morning.alerts.some(a => a.event === 'Gale Warning' && a.ends === '2026-12-14T19:00:00-05:00'));
  const evening = build({ raw, config, calendar: { periods: [] }, now: EVENING_NOW });
  assert.deepEqual(evening.alerts.map(a => [a.event, a.ends]), [
    ['Small Craft Advisory', '2026-12-15T18:00:00-05:00'], ['Small Craft Advisory', '2026-12-15T18:00:00-05:00']]);
});

test('each update fetches the water level, the prediction and the zone forecast fresh, and labels the forecast with its issue time', () => {
  // The plan asks for the latest water level and the day's predictions on
  // every update, and the zone forecast as api.weather.gov serves it then.
  const p = plan(config, EVENING_NOW);
  const url = k => p.find(r => r.key === k).url;
  assert.match(url('coops:8575512:water_level'), /date=latest/);
  assert.match(url('coops:8575512:curve'), /begin_date=20261214%2005%3A00/);
  assert.equal(url('nws:forecast:ANZ532'), 'https://api.weather.gov/zones/forecast/ANZ532/forecast');
  // At 10:20 pm the report has the 10:12 pm water level against the
  // prediction for the same six minutes, and the forecast issued 9:57 pm.
  const r = build({ raw: structuredClone(EVENING), config, calendar: { periods: [] }, now: EVENING_NOW });
  const mid = r.regions.find(g => g.id === 'middle');
  const ann = mid.stations.find(s => s.id === '8575512');
  assert.equal(ann.readings.water_level.at, '2026-12-15T03:12:00.000Z');
  assert.equal(ann.tide.vs_prediction.at, '2026-12-15T03:12:00.000Z');
  assert.match(mid.lines.level, /10:12 pm/);
  const fc = nwsForecast(EVENING['nws:forecast:ANZ532']);
  assert.equal(mid.forecast.updated, fc.updated.toISOString());
  assert.equal(mid.forecast.updated, '2026-12-15T02:57:00.000Z');
  assert.equal(mid.forecast.periods[0].name, 'Rest Of Tonight');
});

test('the Report\'s striped bass line and the map\'s gate come from the same calendar, even when rebuilt later', () => {
  const places = JSON.parse(fs.readFileSync(path.join(ROOT, 'site/map/places.json'), 'utf8'));
  const rulesList = loadRules(path.join(ROOT, 'rules')).filter(r => r.season_calendar);
  assert.ok(rulesList.length, 'striped bass uses the calendar');
  const calendar = { periods: [{ from: '2026-12-14', to: '2026-12-16', status: 'catch-and-release', regions: ['upper', 'middle'] }] };
  const now = new Date('2026-12-14T12:18:06Z');
  // As the update runs it: Maryland's group configuration, with each part of the Bay's agency.
  const mdConfig = loadGroup(ROOT, 'md').config;
  const report = build({ raw: DEC14(), config: mdConfig, calendar, now });
  const ratings = buildRatings({ rulesList, places, report, raw: DEC14(), calendar, now, agencies: agenciesOf(mdConfig) });
  const gate = Object.values(ratings)[0].gate['2026-12-14'].regions;
  for (const g of report.regions) {
    if (gate[g.id].status === 'not_rated') continue;
    assert.equal(gate[g.id].line, g.season.line, g.id);
    assert.equal(gate[g.id].link, g.season.link, g.id);
  }
  assert.equal(report.regions.find(g => g.id === 'lower').season.line, 'Striped bass: check Maryland DNR’s current rules.');
  // D8: the Potomac's line and link name PRFC, in the report and the gate alike.
  assert.equal(gate.potomac.line, 'Striped bass: check PRFC’s current rules.');
  assert.equal(gate.potomac.link, 'https://prfc.us/fishing_potomac.html');
});

test('a rebuild (page publish) uses the calendar the update used, not a newer one', () => {
  const root = tempRoot(['rules']);
  fs.mkdirSync(path.join(root, 'site/map'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'site/map/places.json'), path.join(root, 'site/map/places.json'));
  const day = path.join(root, 'archive/2026/12/14');
  fs.mkdirSync(day, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'archive/2026/12/14/raw.json.gz'), path.join(day, 'raw.json.gz'));
  const report = JSON.parse(fs.readFileSync(path.join(ROOT, 'archive/2026/12/14/report.json'), 'utf8'));
  // The update ran with an empty calendar ("check Maryland DNR"); the owners
  // fill it in afterwards.
  report.season.calendar = { periods: [] };
  report.run = due('2026-12-14T12:18:06Z');
  fs.writeFileSync(path.join(day, 'report.json'), JSON.stringify(report));
  fs.writeFileSync(path.join(root, 'season/striped-bass.json'), JSON.stringify({ periods: [{ from: '2026-12-01', to: '2026-12-31', status: 'catch-and-release' }] }));
  const out = rebuildMap({ root });
  assert.equal(out.run, '2026-12-14T04:30');
  const sb = JSON.parse(fs.readFileSync(path.join(root, 'site/map/ratings/striped-bass.json'), 'utf8'));
  assert.equal(sb.run.id, '2026-12-14T04:30');
  assert.equal(sb.gate['2026-12-14'].regions.middle.status, 'unknown');
  const index = JSON.parse(fs.readFileSync(path.join(root, 'site/map/ratings/index.json'), 'utf8'));
  assert.equal(index.run.id, '2026-12-14T04:30');
});

test('the buoys\' file is built from the update\'s own answers and carries its id', () => {
  const run = due('2026-12-14T12:18:06Z');
  const m = measured(config, DEC14(), new Date('2026-12-14T12:18:06Z'), run);
  assert.equal(m.run.id, '2026-12-14T04:30');
  assert.equal(m.made, '2026-12-14T12:18:06.000Z');
  assert.ok(Object.keys(m.stations).length > 0);
});

test('a buoy\'s pressure comes with its own time, only where the buoy reports it', () => {
  const now = new Date('2026-12-14T12:18:06Z');
  const m = measured(config, DEC14(), now);
  // Thomas Point Light reports PRES; the Bay buoys send "MM" (no reading) in every row.
  assert.deepEqual(m.stations.TPLM2.extra.pressure, { ok: true, value: 1021.3, unit: 'mb', at: '2026-12-14T12:00:00.000Z' });
  for (const id of ['44062', '44063', '44042']) assert.equal(m.stations[id].extra.pressure, undefined, id);
  // Judged by the report's air pressure rule (fresh_minutes.air_pressure), not by waves'.
  const later = measured(config, DEC14(), new Date(now.getTime() + (config.fresh_minutes.air_pressure + 30) * 60000));
  assert.equal(later.stations.TPLM2.extra.pressure.ok, false);
  assert.equal(later.stations.TPLM2.extra.pressure.last_good, '2026-12-14T12:00:00.000Z');
  // A row with "MM" is no reading: the newest row that has a value is used.
  const raw = DEC14(), body = raw['ndbc:TPLM2'].body.split('\n');
  const col = body[0].replace(/^#/, '').trim().split(/\s+/).indexOf('PRES');
  body[2] = body[2].trim().split(/\s+/).map((v, i) => (i === col ? 'MM' : v)).join(' ');
  raw['ndbc:TPLM2'] = { ...raw['ndbc:TPLM2'], body: body.join('\n') };
  const p = measured(config, raw, now).stations.TPLM2.extra.pressure;
  assert.ok(p.ok && p.at < '2026-12-14T12:00:00.000Z', JSON.stringify(p));
});

// Red team P35: a report kept before reports held their calendar takes the
// calendar file as it is, for every day, its own included; the index the page
// reads carries the ratings' own striped bass lines, the one source for the
// spot cards and the Report.
test('an older report with no calendar of its own: the calendar file, one source of lines for the page', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nvr-cal-'));
  fs.mkdirSync(path.join(root, 'season'));
  const file = { checked_at: 'x', periods: [{ from: '2026-12-01', to: '2026-12-31', status: 'catch-and-release', regions: ['upper', 'middle', 'lower'] }] };
  fs.writeFileSync(path.join(root, 'season/striped-bass.json'), JSON.stringify(file));
  const report = { day: '2026-12-14', season: {}, regions: [
    { id: 'upper', season: { status: 'unknown', line: 'Striped bass: check Maryland DNR for current rules.' } }] };
  assert.deepEqual(calendarOf(report, root), file, 'its own day too: rated as the calendar says');
  const kept = { periods: [] };
  assert.equal(calendarOf({ ...report, season: { calendar: kept } }, root), kept, 'a report\'s own calendar is always used');
  const gate = { '2026-12-14': { regions: { upper: { status: 'catch-and-release', line: 'Striped bass: catch and release only.', link: 'https://dnr.maryland.gov/x' }, potomac: { status: 'not_rated', line: 'x is not rated here.' } } } };
  assert.deepEqual(seasonLines({ 'striped-bass': { gate } }, [{ species: 'striped-bass', season_calendar: 'striped-bass' }]),
    { '2026-12-14': { upper: { status: 'catch-and-release', line: 'Striped bass: catch and release only.', link: 'https://dnr.maryland.gov/x' } } });
  assert.equal(seasonLines({ spot: { gate } }, [{ species: 'spot' }]), null);
});

// The page's own copy of the schedule (site/when.js) agrees with this one,
// and a report with no next update named says a newer one is missing once
// the first scheduled update after it is 90 minutes overdue.
test('the page knows the schedule: old reports say a newer update is not in yet', async () => {
  const { nextUpdateAfter, updateLine, UPDATE_TIMES } = await import('../site/when.js');
  const { SLOTS } = await import('../src/runs.mjs');
  assert.deepEqual(UPDATE_TIMES, SLOTS.map(s => s.min));
  for (const t of ['2026-12-14T07:18:06-05:00', '2026-12-14T12:30:00-05:00', '2026-12-14T20:00:00-05:00', '2026-03-07T23:00:00-05:00', '2026-07-01T13:00:00-04:00', '2026-10-31T21:30:00-04:00']) {
    assert.equal(new Date(nextUpdateAfter(t)).toISOString(), new Date(slotFor(new Date(Date.parse(t) + 1000)).next.at).toISOString(), t);
  }
  const old = { generated_at: '2026-12-14T07:18:06-05:00' };
  assert.equal(updateLine(old, Date.parse('2026-12-14T12:10:00-05:00')), 'Updated 7:18 am');
  assert.equal(updateLine(old, Date.parse('2026-12-14T13:59:00-05:00')), 'Updated 7:18 am');
  assert.equal(updateLine(old, Date.parse('2026-12-14T20:45:00-05:00')), 'Updated 7:18 am. Newer update not in yet');
  assert.equal(updateLine(old, Date.parse('2026-12-15T09:00:00-05:00')), 'Updated Mon 7:18 am. Newer update not in yet');
});
