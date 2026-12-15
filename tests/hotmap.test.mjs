// The Hot Map's ratings: same inputs always give the same ratings; closed
// seasons and missing data switch a rating off instead of guessing; the
// ratings files hold no measured values, and the page's explanation (the
// same code, reading the report) gives back exactly the stored scores.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRatings, loadRules, hoursFor, tideEvents, currentEvents } from '../src/hotmap.mjs';
import { band, word, grade, cutPoints, required, NEEDS_DATA, PILLS, bestWindow, scoreAt, contextFrom, currentStage, tideStage, explain } from '../site/map/score.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RULES = loadRules(path.join(ROOT, 'rules'));
const rulesOf = sp => structuredClone(RULES.find(r => r.species === sp));
const NOW = new Date('2026-12-13T11:00:00Z'); // 6 am in Maryland
const DAY = '2026-12-13';

// A small made-up Bay: two places, two stations. Values chosen by hand.
const report = {
  day: DAY, generated_at: NOW.toISOString(), links: { dnr_regulations: 'https://dnr.maryland.gov/fisheries/Pages/sb_reg_maps.aspx' },
  regions: [
    { id: 'middle', stations: [{ id: 'A', name: 'Station A', source: 'coops', lat: 38.98, lon: -76.48, link: 'https://example.test/A', readings: { water_temperature: { ok: true, value: 50, at: '2026-12-13T10:00:00Z' }, salinity: { ok: true, value: 12, at: '2026-12-13T10:00:00Z' } } }] },
    { id: 'upper', stations: [{ id: 'B', name: 'Station B', source: 'coops', lat: 39.21, lon: -76.24, link: 'https://example.test/B', readings: { water_temperature: { ok: true, value: 46, at: '2026-12-13T10:00:00Z' } } }] },
    { id: 'lower', stations: [] }, { id: 'potomac', stations: [] },
  ],
};
const places = {
  spots: [
    { id: 'bridge-1', name: 'Test Bridge', type: 'bridge', lon: -76.47, lat: 38.99, region: 'middle', depth_ft: [10, 20], edge_ft: 15, tide_station: { id: 'T1', name: 'Tide 1', miles: 1 }, current_station: { id: 'C1', name: 'Cur 1', bin: 1, miles: 1 } },
    { id: 'point-1', name: 'Test Point', type: 'point', lon: -76.25, lat: 39.2, region: 'upper', depth_ft: [2, 4], edge_ft: 1, tide_station: { id: 'T1', name: 'Tide 1', miles: 3 }, current_station: { id: 'C1', name: 'Cur 1', bin: 1, miles: 3 } },
    { id: 'creek-1', name: 'No Tide Creek', type: 'creek', lon: -76.48, lat: 38.97, region: 'middle', depth_ft: [3, 6], edge_ft: 2, tide_station: null, current_station: null },
  ],
  zones: [],
};
const coops = obj => ({ status: 200, body: JSON.stringify(obj) });
const tideRaw = coops({ predictions: [
  ['2026-12-13 08:00', 'L'], ['2026-12-13 14:10', 'H'], ['2026-12-13 20:30', 'L'], ['2026-12-14 02:40', 'H'], ['2026-12-14 08:50', 'L'], ['2026-12-14 15:00', 'H'],
  ['2026-12-14 21:20', 'L'], ['2026-12-15 03:30', 'H'], ['2026-12-15 09:40', 'L'], ['2026-12-15 15:50', 'H'], ['2026-12-15 22:00', 'L'], ['2026-12-16 04:10', 'H']].map(([t, type]) => ({ t, v: '1.0', type })) });
const curRaw = coops({ current_predictions: { cp: [
  ['2026-12-13 07:00', 'slack', 0], ['2026-12-13 10:00', 'flood', 1.2], ['2026-12-13 13:00', 'slack', 0], ['2026-12-13 16:00', 'ebb', -1.1], ['2026-12-13 19:10', 'slack', 0],
  ['2026-12-13 22:00', 'flood', 1.0], ['2026-12-14 01:30', 'ebb', -0.9], ['2026-12-14 07:40', 'slack', 0], ['2026-12-14 10:40', 'flood', 1.1], ['2026-12-14 13:40', 'slack', 0],
  ['2026-12-14 16:40', 'ebb', -1.0], ['2026-12-14 19:50', 'slack', 0], ['2026-12-15 08:20', 'slack', 0], ['2026-12-15 11:20', 'flood', 1.0], ['2026-12-15 14:20', 'slack', 0], ['2026-12-15 17:20', 'ebb', -1.0], ['2026-12-15 20:30', 'slack', 0]]
  .map(([Time, Type, v]) => ({ Time, Type, Velocity_Major: v })) } });
const raw = { 'hot:tide:T1': tideRaw, 'hot:cur:C1:1': curRaw };
const open = { periods: [{ from: '2026-12-01', to: '2026-12-31', status: 'open' }] };
const build = (rulesList, calendar = open, rep = report) => buildRatings({ rulesList, places, report: rep, raw, calendar, now: NOW });

test('a value against a band of good, poor and off', () => {
  const r = { off_above: 86, poor_above: 80, good_from: 48, good_to: 68, poor_below: 42 };
  assert.deepEqual(band(55, r), { s: 1, v: 'good' });
  assert.equal(band(90, r).off, true);
  assert.equal(band(40, r).s, 0.15);
  assert.ok(band(45, r).s > 0.15 && band(45, r).s < 1);
  assert.equal(band(3, { good_to: 5, poor_above: 10, off_above: 17 }).s, 1); // no lower edge
});

test('the rating words follow the rules file', () => {
  const r = rulesOf('striped-bass');
  assert.equal(word(0.93, r), 'prime'); assert.equal(word(0.86, r), 'very_good'); assert.equal(word(0.76, r), 'good'); assert.equal(word(0.63, r), 'fair'); assert.equal(word(0.5, r), 'poor'); assert.equal(word(null, r), null);
});

test('tide and current stages come from NOAA\'s predicted events', () => {
  const ev = tideEvents(tideRaw);
  assert.equal(tideStage(ev, Date.parse('2026-12-13T12:00:00Z')).stage, 'rising');
  assert.equal(tideStage(ev, Date.parse('2026-12-13T15:00:00Z')).stage, 'falling');
  const cev = currentEvents(curRaw);
  assert.equal(currentStage(cev, Date.parse('2026-12-13T13:20:00Z'), 40).stage, 'slack');
  assert.equal(currentStage(cev, Date.parse('2026-12-13T10:30:00Z'), 40).stage, 'flood');
  // A flood followed by an ebb with no slack listed: the turn is halfway.
  assert.equal(currentStage(cev, Date.parse('2026-12-13T23:45:00Z'), 40).stage, 'slack');
});

test('the same inputs always give the same ratings', () => {
  const a = JSON.stringify(build(RULES)), b = JSON.stringify(build(RULES));
  assert.equal(a, b);
});

test('every place is rated each hour from 4 am to 9 pm for three days', () => {
  const h = hoursFor(DAY);
  assert.equal(h.length, 54);
  assert.equal(h[0], '2026-12-13T09:00:00.000Z'); // 4 am EST
  assert.equal(h[17], '2026-12-14T02:00:00.000Z'); // 9 pm EST
});

test('the striped bass calendar governs: no calendar entry or a closure switches the heat off', () => {
  const sb = [rulesOf('striped-bass')];
  const none = build(sb, { periods: [] })['striped-bass'];
  assert.ok(none.spots.every(s => s.sc.every(x => x == null)), 'empty calendar: nothing rated');
  assert.equal(none.gate[DAY].regions.middle.status, 'unknown');
  const closed = build(sb, { periods: [{ from: '2026-12-01', to: '2026-12-31', status: 'no-targeting', regions: ['middle'] }, { from: '2026-12-01', to: '2026-12-31', status: 'open', regions: ['upper'] }] })['striped-bass'];
  assert.ok(closed.spots.find(s => s.id === 'bridge-1').sc.every(x => x == null), 'no targeting in the middle Bay');
  assert.ok(closed.spots.find(s => s.id === 'point-1').sc.some(x => x != null), 'open in the upper Bay');
  const open1 = build(sb)['striped-bass'];
  assert.ok(open1.spots.find(s => s.id === 'bridge-1').sc.some(x => x != null));
});

test('a species out of season is not rated', () => {
  const cobia = [rulesOf('cobia')]; // June to September
  const r = build(cobia)['cobia'];
  assert.equal(r.gate[DAY].in_season, false);
  assert.ok(r.spots.every(s => s.sc.every(x => x == null)));
});

test('a place with no tide prediction close enough is "not rated", never guessed', () => {
  const r = build([rulesOf('white-perch')])['white-perch'];
  const c = r.spots.find(s => s.id === 'creek-1');
  assert.ok(c.sc.every(x => x == null));
  assert.match(c.nr, /no NOAA tide prediction within 12 miles/);
});

test('water outside a species\' limit rates Poor with the reason', () => {
  const hot = structuredClone(report); hot.regions[0].stations[0].readings.water_temperature.value = 90;
  const sb = [rulesOf('striped-bass')];
  const r = build(sb, open, hot)['striped-bass'];
  const b = r.spots.find(s => s.id === 'bridge-1');
  assert.ok(b.sc.filter(x => x != null).every(x => x === 0));
  assert.ok(b.sc.some(x => x != null));
});

test('the ratings files hold no measured values, only which station and how far', () => {
  const all = build(RULES);
  const walk = (o, at) => { if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { assert.ok(!['value', 'water_temperature', 'salinity', 'wind', 'waves'].includes(k), `${at}.${k}`); walk(v, `${at}.${k}`); } };
  for (const [sp, r] of Object.entries(all)) {
    walk(r.spots, sp);
    for (const s of r.spots) for (const k of ['temp', 'sal']) if (s[k]) assert.deepEqual(Object.keys(s[k]).sort(), ['mi', 'st']);
  }
});

test('the page\'s explanation, built from the report, gives back exactly the stored scores', () => {
  const all = build(RULES);
  let checked = 0;
  for (const r of Object.values(all)) {
    const rules = RULES.find(x => x.species === r.species);
    for (const s of r.spots) {
      const p = places.spots.find(x => x.id === s.id);
      s.sc.forEach((v, i) => {
        if (v == null) return;
        const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(r.hours[i]));
        const ctx = contextFrom(report, r, p, s, day);
        assert.equal(Math.round(scoreAt(p, rules, ctx, Date.parse(r.hours[i])).score * 100), v);
        if (ctx.temp) assert.equal(ctx.temp.value, report.regions.flatMap(g => g.stations).find(x => x.id === s.temp.st).readings.water_temperature.value);
        checked++;
      });
    }
  }
  assert.ok(checked > 100, `checked ${checked}`);
});

test('every rating explains what helps and what hurts in plain words', () => {
  const r = build([rulesOf('white-perch')])['white-perch'];
  const s = r.spots.find(x => x.id === 'bridge-1'), p = places.spots[0];
  const i = s.sc.findIndex(x => x != null);
  const ctx = contextFrom(report, r, p, s, DAY);
  const ex = explain(scoreAt(p, RULES.find(x => x.species === 'white-perch'), ctx, Date.parse(r.hours[i])), ctx, iso => iso);
  assert.ok(ex.helps.length + ex.hurts.length > 0);
  assert.ok([...ex.helps, ...ex.hurts].some(t => /Station A/.test(t)), 'names the station');
  for (const t of [...ex.helps, ...ex.hurts]) assert.doesNotMatch(t, /\b(safe|biting|feeding|guarantee)\b/i);
});

test('every rules file is complete and says where each number came from', () => {
  assert.equal(RULES.length, 16);
  for (const r of RULES) {
    assert.ok(r.species && r.name && r.version && r.status && r.words && r.structure && r.factors, r.species);
    // Every factor the rules use that needs data is required (About: "a
    // place without the data it needs is not rated today").
    assert.deepEqual(r.not_rated_without, required(r), r.species);
    assert.deepEqual(required(r), NEEDS_DATA.filter(k => r.factors[k]), r.species);
    for (const [k, f] of Object.entries(r.factors)) assert.ok(['source', 'judgement'].includes(f.basis), `${r.species}.${k}`);
    assert.ok(r.regions.every(x => ['upper', 'middle', 'lower', 'potomac'].includes(x)));
  }
});

// ---------- grades by the day's spread, required data, the order of lists ----------

test('cut points: Prime is at most the top slice, and ties at a cut take the lower word', () => {
  const r = { words: { prime: 0.92, very_good: 0.85, good: 0.75, fair: 0.62 }, grade_spread: { prime: 5, very_good: 10, good: 20, fair: 30 } };
  const scores = Array.from({ length: 100 }, (_, i) => (100 - i) / 100); // 1.00, 0.99, ... 0.01
  const c = cutPoints(scores, r);
  assert.deepEqual(c, { prime: 0.96, very_good: 0.86, good: 0.66, fair: 0.36 });
  const count = w => scores.filter(s => grade(s, r, c) === w).length;
  assert.equal(count('prime'), 5); assert.equal(count('very_good'), 10);
  // Twelve places tied at the top of 100: more than 5% share the best score,
  // so none of them is Prime by the spread; they are Very good.
  const tied = [...Array(12).fill(1), ...Array.from({ length: 88 }, (_, i) => 0.9 - i / 1000)];
  const t = cutPoints(tied, r);
  assert.equal(t.prime, null);
  assert.equal(grade(1, r, t), 'very_good');
  assert.ok(tied.filter(s => grade(s, r, t) === 'prime').length === 0);
  assert.equal(cutPoints([], r), null);
  assert.equal(cutPoints(scores, { words: r.words }), null, 'no grade_spread: thresholds only');
});

test('a place never gets a better word than its score earns on the rules\' scale: a poor day has no Prime', () => {
  const r = { words: { prime: 0.92, very_good: 0.85, good: 0.75, fair: 0.62 }, grade_spread: { prime: 5, very_good: 10, good: 20, fair: 30 } };
  const poorDay = Array.from({ length: 200 }, (_, i) => 0.7 - i / 1000); // best 0.70
  const c = cutPoints(poorDay, r);
  assert.equal(grade(0.7, r, c), 'fair', 'top of a poor day is only Fair');
  assert.equal(poorDay.filter(s => ['prime', 'very_good', 'good'].includes(grade(s, r, c))).length, 0);
  // The spread can only lower a word, never raise it.
  for (const s of poorDay) assert.ok(PILLS[grade(s, r, c)] <= PILLS[word(s, r)]);
  // The best window uses the same word.
  const hours = poorDay.slice(0, 18).map((_, i) => new Date(Date.UTC(2026, 11, 14, 9 + i)).toISOString());
  assert.equal(bestWindow(hours, poorDay.slice(0, 18), r, 0, 18, c).word, 'fair');
});

test('the pills: five for Prime, four Very good, three Good, two Fair, one Poor', () => {
  assert.deepEqual(PILLS, { prime: 5, very_good: 4, good: 3, fair: 2, poor: 1 });
});

test('every factor a species uses is required: no temperature or current means not rated, never rated on the rest', () => {
  const rules = rulesOf('striped-bass');
  assert.deepEqual(required(rules), ['temperature', 'tide', 'current']);
  const p = places.spots[0], r = build([rules])['striped-bass'], s = r.spots.find(x => x.id === p.id);
  const ctx = contextFrom(report, r, p, s, DAY), t = Date.parse(r.hours[2]);
  assert.ok(scoreAt(p, rules, ctx, t).score != null);
  const noTemp = scoreAt(p, rules, { ...ctx, temp: null }, t);
  assert.equal(noTemp.score, null);
  assert.equal(noTemp.not_rated, 'no measured water temperature within 15 miles');
  const neither = scoreAt(p, rules, { ...ctx, temp: null, current: null }, t);
  assert.equal(neither.not_rated, 'no measured water temperature within 15 miles and no NOAA current prediction within 8 miles');
  // A species whose rules use salinity needs a measured salinity too.
  const bc = rulesOf('blue-catfish');
  assert.ok(required(bc).includes('salinity'));
  assert.match(scoreAt(p, bc, { ...ctx, sal: null }, t).not_rated, /no measured salinity within/);
});

test('the ratings file carries each day\'s cut points and the required factors; the words come from them', () => {
  const r = build([rulesOf('striped-bass')])['striped-bass'];
  assert.deepEqual(Object.keys(r.cuts), [DAY, '2026-12-14', '2026-12-15']);
  assert.deepEqual(r.grade_spread, { ...rulesOf('striped-bass').grade_spread });
  assert.deepEqual(r.required, ['temperature', 'tide', 'current']);
  for (const c of Object.values(r.cuts)) if (c) for (const v of Object.values(c)) assert.ok(v == null || Number.isInteger(v));
});

test('Fells Point (no measured temperature, no current) is not rated on 14 Dec; Prime is a small top slice', async () => {
  const zlib = await import('node:zlib'), fs = await import('node:fs');
  const dir = path.join(ROOT, 'archive/2026/12/14');
  const rep = JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8'));
  const raw14 = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dir, 'raw.json.gz'))));
  const allPlaces = JSON.parse(fs.readFileSync(path.join(ROOT, 'site/map/places.json'), 'utf8'));
  const cal = JSON.parse(fs.readFileSync(path.join(ROOT, 'season/striped-bass.json'), 'utf8'));
  const sb = RULES.find(x => x.species === 'striped-bass');
  const r = buildRatings({ rulesList: [sb], places: allPlaces, report: rep, raw: raw14, calendar: rep.season?.calendar || cal, now: new Date(rep.generated_at) })['striped-bass'];
  const fells = r.spots.find(s => s.id === 'fells-point-point');
  assert.ok(fells.sc.every(x => x == null), 'Fells Point is not rated');
  assert.equal(fells.nr, 'no measured water temperature within 15 miles and no NOAA current prediction within 8 miles');
  for (const [i, day] of Object.keys(r.cuts).entries()) {
    const v = r.spots.flatMap(s => s.sc.slice(i * 18, i * 18 + 18)).filter(x => x != null);
    const prime = v.filter(x => grade(x / 100, sb, Object.fromEntries(Object.entries(r.cuts[day]).map(([k, c]) => [k, c / 100]))) === 'prime').length;
    assert.ok(prime / v.length <= 0.05, `${day}: ${prime} of ${v.length} place-hours Prime`);
  }
});

test('tide and current read as one statement; a tide turn already past is not a plus', () => {
  const tide = { key: 'tide', s: 1, v: 'rising', match: true, until: '2026-12-15T14:11:00Z' };
  const ebb = { key: 'current', s: 1, v: 'ebb', peak_at: '2026-12-15T08:09:00Z' };
  const t = iso => (iso === tide.until ? '9:11 am' : iso);
  const ex = explain({ score: 0.9, parts: [tide, ebb] }, {}, t);
  assert.deepEqual(ex.helps, ['tide rising until 9:11 am, current still ebbing (NOAA predictions)']);
  const flood = explain({ score: 0.9, parts: [tide, { ...ebb, v: 'flood' }] }, {}, t);
  assert.deepEqual(flood.helps, ['tide rising until 9:11 am, current flooding (NOAA predictions)']);
  const slack = explain({ score: 0.9, parts: [tide, { key: 'current', s: 0.3, v: 'slack' }] }, {}, t);
  assert.deepEqual(slack.helps, ['tide rising until 9:11 am (NOAA prediction)']);
  assert.deepEqual(slack.hurts, ['slack water, little current (NOAA prediction)']);
  // Looking at 9:20 am, in the hour that starts at 9 am: the rising tide has turned.
  const late = explain({ score: 0.9, parts: [tide, ebb] }, {}, t, { now: Date.parse('2026-12-15T14:20:00Z') });
  assert.ok(!late.helps.some(x => /tide rising/.test(x)), 'not a plus');
  assert.ok(late.hurts.some(x => /rising tide turned at 9:11 am/.test(x)));
  assert.ok(late.helps.includes('current ebbing (NOAA prediction)'), 'no "still" with no tide beside it');
});

test('lists: by score, then distance when known, then name; Near me puts the nearest first', async () => {
  const { compareBy } = await import('../site/map/order.js');
  const items = [{ name: 'Zed', s: 0.9, d: 5 }, { name: 'Abe', s: 0.9, d: 2 }, { name: 'Mid', s: 0.95, d: 9 }, { name: 'Bob', s: null, d: 1 }, { name: 'Ann', s: 0.9, d: 2 }];
  assert.deepEqual([...items].sort(compareBy('best')).map(x => x.name), ['Mid', 'Abe', 'Ann', 'Zed', 'Bob']);
  assert.deepEqual([...items].sort(compareBy('near')).map(x => x.name), ['Bob', 'Abe', 'Ann', 'Zed', 'Mid']);
  const noPos = items.map(x => ({ ...x, d: null }));
  assert.deepEqual([...noPos].sort(compareBy('best')).map(x => x.name), ['Mid', 'Abe', 'Ann', 'Zed', 'Bob'], 'name only as the last tie-break');
});

test('the wind and warning settings are labelled as NVR\'s and approved by both owners, and every place\'s zone is a real one', async () => {
  const fs = await import('node:fs'), YAML = (await import('yaml')).default;
  const c = YAML.parse(fs.readFileSync(path.join(ROOT, 'rules/shared/conditions.yaml'), 'utf8'));
  assert.equal(c.strong_wind.basis, 'judgement'); assert.equal(c.status, 'approved'); assert.deepEqual(c.reviewed_by, ['Corey', 'James']);
  assert.ok(c.strong_wind.wind_kn > 0 && c.strong_wind.gust_kn > 0);
  const mz = JSON.parse(fs.readFileSync(path.join(ROOT, 'site/map/marine-zones.json'), 'utf8'));
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/stations.json'), 'utf8'));
  const ids = new Set(cfg.regions.flatMap(r => r.zones));
  const spots = new Set(JSON.parse(fs.readFileSync(path.join(ROOT, 'site/map/places.json'), 'utf8')).spots.map(s => s.id));
  for (const [id, z] of Object.entries(mz.place)) { assert.ok(spots.has(id), id); assert.ok(ids.has(z), z); }
  for (const [id, mi] of Object.entries(mz.near)) assert.ok(mz.place[id] && mi <= 5, id);
  for (const r of RULES) { assert.equal(r.status, 'approved', r.species); assert.deepEqual(r.reviewed_by, ['Corey', 'James'], r.species); assert.equal(r.version, '0.4', r.species); }
});

test('lists: with no position, the distance from the map centre breaks a tie before the name', async () => {
  const { compareBy } = await import('../site/map/order.js');
  const items = [{ name: 'Abe', s: 0.97, d: 12 }, { name: 'Zed', s: 0.97, d: 1.5 }, { name: 'Mid', s: 1, d: 30 }];
  assert.deepEqual([...items].sort(compareBy('best')).map(x => x.name), ['Mid', 'Zed', 'Abe'], 'never A to Z while the distance differs');
});

test('warnings in force: an ended one is dropped, and a reissue for the same area counts once with the later end', async () => {
  const { alertsInForce } = await import('../site/when.js');
  const now = Date.parse('2026-12-14T20:30:00-05:00');
  const sca = { event: 'Small Craft Advisory', area: 'Chesapeake Bay from Pooles Island to Sandy Point MD', zones: ['ANZ531'], regions: ['upper'], until: '2026-12-15T18:00:00-05:00', headline: 'first issue' };
  const list = alertsInForce([
    sca,
    { ...sca, until: '2026-12-15T21:00:00-05:00', headline: 'reissue' },
    { ...sca, until: '2026-12-15T06:00:00-05:00', headline: 'older issue' },
    { ...sca, area: 'Tidal Potomac from Key Bridge to Indian Head MD', zones: ['ANZ535'] },
    { event: 'Gale Warning', area: 'Chesapeake Bay from Pooles Island to Sandy Point MD', zones: ['ANZ531'], until: '2026-12-14T20:00:00-05:00' },
  ], now);
  assert.equal(list.length, 2, 'the reissues are one; the other area is its own; the ended gale is gone');
  const one = list.find(a => a.zones.includes('ANZ531'));
  assert.equal(one.until, '2026-12-15T21:00:00-05:00');
  assert.equal(one.headline, 'reissue', 'with the latest issue\'s own words');
});

// Corey, 15 Dec 2026: many warnings filled the screen. The same event with
// the same end is one line naming every part of the Bay, in Bay order; the
// pill names the kind, or the most serious kind and how many others.
test('warnings grouped: one line per event and end, parts of the Bay in order, a short pill', async () => {
  const { alertGroups, bayParts, groupArea, warningsPill } = await import('../site/when.js');
  const sca = (regions, area) => ({ event: 'Small Craft Advisory', severity: 'Minor', area, regions, until: '2026-12-15T18:00:00-05:00', link: `https://x/${area}` });
  const four = [sca(['lower'], 'A'), sca(['middle', 'potomac'], 'B'), sca(['upper', 'potomac'], 'C'), sca(['potomac'], 'D')];
  const g = alertGroups(four);
  assert.equal(g.length, 1);
  assert.equal(groupArea(g[0]), 'Upper, Middle and Lower Bay, Tidal Potomac');
  assert.deepEqual(g[0].alerts.map(a => a.area), ['A', 'B', 'C', 'D'], 'every Weather Service area kept for Details');
  assert.equal(warningsPill(g), 'Small Craft Advisory in force');
  assert.equal(bayParts(['lower']), 'Lower Bay');
  assert.equal(bayParts(['potomac', 'middle']), 'Middle Bay, Tidal Potomac');
  assert.equal(bayParts(['lower', 'upper']), 'Upper and Lower Bay');
  // A later end is its own line; a gale comes first.
  const gale = { event: 'Gale Warning', severity: 'Moderate', area: 'E', regions: ['upper'], until: '2026-12-15T12:00:00-05:00' };
  const mixed = alertGroups([...four, { ...sca(['middle'], 'F'), until: '2026-12-16T06:00:00-05:00' }, gale]);
  assert.deepEqual(mixed.map(x => `${x.event} ${x.until}`), ['Gale Warning 2026-12-15T12:00:00-05:00', 'Small Craft Advisory 2026-12-15T18:00:00-05:00', 'Small Craft Advisory 2026-12-16T06:00:00-05:00']);
  // The pill counts warnings, not kinds: one gale and five advisories.
  assert.equal(warningsPill(mixed), 'Gale Warning and 5 more warnings in force');
  assert.equal(warningsPill(mixed, 1), 'Gale Warning and 5 more warnings');
  assert.equal(warningsPill(mixed, 0), 'Gale Warning + 5 more');
  assert.equal(warningsPill(alertGroups([gale, sca(['lower'], 'A')])), 'Gale Warning and 1 more warning in force');
  // No parts of the Bay given: the Weather Service's own area, or how many.
  assert.equal(groupArea(alertGroups([{ event: 'X', area: 'Eastern Bay', until: null }])[0]), 'Eastern Bay');
  assert.equal(groupArea(alertGroups([{ event: 'X', area: 'P', until: null }, { event: 'X', area: 'Q', until: null }])[0]), '2 areas, see Details');
  // Some with parts of the Bay, some without: the others are counted, not left out.
  assert.equal(groupArea(alertGroups([{ event: 'X', area: 'P', regions: ['upper'], until: null }, { event: 'X', area: 'Q', regions: [], until: null }])[0]), 'Upper Bay + 1 other area');
  assert.equal(groupArea(alertGroups([{ event: 'X', area: 'P', regions: ['upper'], until: null }, { event: 'X', area: 'Q', until: null }, { event: 'X', area: 'R', until: null }])[0]), 'Upper Bay + 2 other areas');
});
