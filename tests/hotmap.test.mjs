// The Hot Map's ratings: same inputs always give the same ratings; closed
// seasons and missing data switch a rating off instead of guessing; the
// ratings files hold no measured values, and the page's explanation (the
// same code, reading the report) gives back exactly the stored scores.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRatings, loadRules, hoursFor, tideEvents, currentEvents } from '../src/hotmap.mjs';
import { band, word, scoreAt, contextFrom, currentStage, tideStage, explain } from '../site/map/score.js';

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
    { id: 'point-1', name: 'Test Point', type: 'point', lon: -76.25, lat: 39.2, region: 'upper', depth_ft: [2, 4], edge_ft: 1, tide_station: { id: 'T1', name: 'Tide 1', miles: 3 }, current_station: null },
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
  assert.match(c.nr, /no tide/);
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
    assert.deepEqual(r.not_rated_without, ['tide', 'structure']);
    for (const [k, f] of Object.entries(r.factors)) assert.ok(['source', 'judgement'].includes(f.basis), `${r.species}.${k}`);
    assert.ok(r.regions.every(x => ['upper', 'middle', 'lower', 'potomac'].includes(x)));
  }
});
