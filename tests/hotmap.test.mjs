// The Hot Map's ratings: same inputs always give the same ratings; closed
// seasons and missing data switch a rating off instead of guessing; the
// ratings files hold no measured values, and the page's explanation (the
// same code, reading the report) gives back exactly the stored scores.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import YAML from 'yaml';
const require = createRequire(import.meta.url);
import { buildRatings, loadRules, hoursFor, tideEvents, currentEvents } from '../src/hotmap.mjs';
import { band, word, grade, gradeAt, rankKey, compareRank, partialText, conditionFlags, cutPoints, required, NEEDS_DATA, PILLS, bestWindow, scoreAt, contextFrom, hourCaps, capFor, capsFor, peakOf, currentStage, tideStage, explain } from '../site/map/score.js';
import { summary, peakWords, yesterdayWords } from '../src/hotmap.mjs';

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

test('a place with no tide prediction close enough is "not rated" under rules without a partial rule, never guessed', () => {
  const wp = rulesOf('white-perch'); delete wp.partial;
  const r = build([wp])['white-perch'];
  const c = r.spots.find(s => s.id === 'creek-1');
  assert.ok(c.sc.every(x => x == null));
  assert.equal(c.pa, undefined);
  assert.match(c.nr, /no NOAA tide prediction within 12 miles/);
});

test('with the partial rule (Corey, 15 Dec 2026) the same place is rated on what it has, marked partial, and held at Good', () => {
  const rules = rulesOf('white-perch');
  assert.equal(rules.partial.cap, 'good'); assert.equal(rules.partial.basis, 'judgement'); assert.match(rules.partial.note, /Corey, 15 Dec 2026/);
  const r = build([rules])['white-perch'];
  assert.deepEqual(r.partial, { cap: 'good' });
  const c = r.spots.find(s => s.id === 'creek-1');
  assert.ok(c.sc.some(x => x != null), 'rated');
  assert.ok(c.sc.every((x, i) => (x == null) === !c.pa[i]), 'every rated hour is marked partial');
  assert.match(c.nr, /no NOAA tide prediction within 12 miles and no NOAA current prediction within 8 miles/);
  // Nothing missing is given a value: the score is the weighted mean of
  // the factors present (structure, temperature, salinity, light), only.
  const p = places.spots.find(x => x.id === 'creek-1'), i = c.sc.findIndex(x => x != null);
  const res = scoreAt(p, rules, contextFrom(report, r, p, c, DAY), Date.parse(r.hours[i]));
  assert.deepEqual(res.parts.map(x => x.key).sort(), ['light', 'seasonal_temp', 'structure', 'temperature']);
  const w = res.parts.reduce((a, q) => a + (q.key === 'structure' ? rules.structure.weight : rules.factors[q.key].weight), 0);
  const sum = res.parts.reduce((a, q) => a + q.s * (q.key === 'structure' ? rules.structure.weight : rules.factors[q.key].weight), 0);
  assert.equal(Math.round(c.sc[i]), Math.round(Math.round(sum / w * 100)));
  assert.equal(res.basis, 'structure, water temperature and light');
  assert.equal(partialText(res.partial, res.basis), 'Partial: no NOAA tide prediction within 12 miles and no NOAA current prediction within 8 miles. Rated on structure, water temperature and light');
  // The cut points come only from the places with full data.
  assert.equal(r.cuts_from[DAY], 'full');
  for (const [k, x] of c.sc.entries()) if (x != null) assert.ok(['good', 'fair', 'poor'].includes(gradeAt(x / 100, rules, null, true)), `hour ${k}`);
});

test('a partial rating is graded against the day\'s spread, then held at the cap; full ratings are unchanged', () => {
  const rules = rulesOf('striped-bass');
  const cut = { prime: 0.9, very_good: 0.8, good: 0.7, fair: 0.6 };
  assert.equal(gradeAt(0.99, rules, cut, false), 'prime');
  assert.equal(gradeAt(0.99, rules, cut, true), 'good');
  assert.equal(gradeAt(0.86, rules, cut, true), 'good');
  assert.equal(gradeAt(0.65, rules, cut, true), 'fair', 'below the cap the spread decides');
  assert.equal(gradeAt(0.3, rules, cut, true), 'poor');
  for (const x of [0.1, 0.5, 0.66, 0.76, 0.88, 0.95, 1]) assert.equal(gradeAt(x, rules, cut, false), grade(x, rules, cut));
  const noRule = rulesOf('striped-bass'); delete noRule.partial;
  assert.equal(gradeAt(0.99, noRule, cut, true), 'prime', 'no partial rule, no cap');
  // Ranking: every place with full data first, then the partial ones; within each the better word, then score.
  const cut2 = { prime: 0.95, very_good: 0.9, good: 0.8, fair: 0.7 };
  const items = [['full good', 0.82, false], ['partial good 0.99', 0.99, true], ['full very good', 0.91, false], ['partial good 0.81', 0.81, true], ['full fair', 0.72, false], ['full prime', 0.97, false], ['partial poor', 0.65, true], ['full poor', 0.5, false]];
  const order = [...items].sort((a, b) => compareRank(rankKey(a[1], rules, cut2, a[2]), rankKey(b[1], rules, cut2, b[2]))).map(x => x[0]);
  assert.deepEqual(order, ['full prime', 'full very good', 'full good', 'full fair', 'full poor', 'partial good 0.99', 'partial good 0.81', 'partial poor']);
});

test('a partial rating is never better than the best full-data word at that hour; with no full-data place, Good holds', () => {
  const rules = rulesOf('largemouth-bass');
  const cut = { prime: 0.9, very_good: 0.8, good: 0.7, fair: 0.6 };
  assert.equal(gradeAt(0.99, rules, cut, true, 'fair'), 'fair', 'held at the best full-data word');
  assert.equal(gradeAt(0.99, rules, cut, true, 'poor'), 'poor');
  assert.equal(gradeAt(0.99, rules, cut, true, 'prime'), 'good', 'the cap still holds');
  assert.equal(gradeAt(0.99, rules, cut, true, null), 'good', 'no full-data place that hour: Good, as before');
  assert.equal(gradeAt(0.65, rules, cut, true, 'good'), 'fair', 'below both, the spread decides');
  assert.equal(gradeAt(0.99, rules, cut, false, 'poor'), grade(0.99, rules, cut), 'a full rating is never capped');
  // hourCaps: the best word of a full-data place at each hour; partial hours and gaps are ignored.
  const spots = [{ sc: [0.95, 0.65, null, 0.99], pa: [0, 0, 0, 1] }, { sc: [0.5, 0.75, null, 0.99], pa: [0, 1, 0, 1] }];
  assert.deepEqual(hourCaps(spots, 4, () => cut, rules).map(c => c.all), [grade(0.95, rules, cut), grade(0.65, rules, cut), null, null]);
  assert.deepEqual(hourCaps([{ sc: [95, 65], pa: [0, 0] }], 2, () => cut, rules, 100), hourCaps([{ sc: [0.95, 0.65], pa: [0, 0] }], 2, () => cut, rules));
});

// 16 Dec 2026: with one cap for the whole Bay, a region's list led with its
// measured Poor places while its partial places were Good and glowed
// brightest there (blue catfish, Potomac, 10 am 14 Dec). The cap is now the
// best full-data word in the place's own part of the Bay that hour; with
// none there, the best on the Bay; with none at all, Good.
test('the hour cap is per part of the Bay: a partial place is never above the measured places of its own part', () => {
  const rules = rulesOf('blue-catfish');
  const cut = { prime: 0.9, very_good: 0.8, good: 0.7, fair: 0.6 };
  const spots = [
    { id: 'p-full', rg: 'potomac', sc: [0.5, null], pa: [0, 0] },
    { id: 'p-part', rg: 'potomac', sc: [0.99, 0.99], pa: [1, 1] },
    { id: 'm-full', rg: 'middle', sc: [0.75, 0.75], pa: [0, 0] },
    { id: 'u-part', rg: 'upper', sc: [0.99, 0.99], pa: [1, 1] },
  ];
  const caps = hourCaps(spots, 2, () => cut, rules);
  assert.deepEqual(caps[0], { all: grade(0.75, rules, cut), by: { potomac: grade(0.5, rules, cut), middle: grade(0.75, rules, cut) } });
  // Hour 0: the Potomac's partial place is held at the Potomac's own measured word.
  assert.equal(gradeAt(0.99, rules, cut, true, capFor(caps, 0, 'potomac')), grade(0.5, rules, cut));
  // The upper Bay has no measured place: the best on the Bay holds.
  assert.equal(capFor(caps, 0, 'upper'), grade(0.75, rules, cut));
  // Hour 1: the Potomac's measured place has no rating, so the Bay-wide best.
  assert.equal(capFor(caps, 1, 'potomac'), grade(0.75, rules, cut));
  // No full-data place at all: null, the rules' cap (Good) alone.
  const none = hourCaps([{ rg: 'upper', sc: [0.99], pa: [1] }], 1, () => cut, rules);
  assert.equal(capFor(none, 0, 'upper'), null);
  assert.equal(gradeAt(0.99, rules, cut, true, capFor(none, 0, 'upper')), 'good');
  // A place's caps for peakOf and bestWindow; a place with no region: the Bay-wide one.
  assert.deepEqual(capsFor(caps, 'potomac'), [grade(0.5, rules, cut), grade(0.75, rules, cut)]);
  assert.deepEqual(capsFor(caps, null), [grade(0.75, rules, cut), grade(0.75, rules, cut)]);
  // An older file without rg: the region comes from regionOf.
  const old = hourCaps(spots.map(({ rg, ...x }) => x), 2, () => cut, rules, 1, s => spots.find(y => y.id === s.id).rg);
  assert.deepEqual(old, caps);
});

test('14 Dec, the cold-day case: no partial place ranks above a full-data one, at any hour, for any fish in season', async () => {
  const zlib = await import('node:zlib'), fs = await import('node:fs');
  const dir = path.join(ROOT, 'archive/2026/12/14');
  const rep = JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8'));
  const raw14 = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dir, 'raw.json.gz'))));
  const allPlaces = JSON.parse(fs.readFileSync(path.join(ROOT, 'site/map/places.json'), 'utf8'));
  const cal = JSON.parse(fs.readFileSync(path.join(ROOT, 'season/striped-bass.json'), 'utf8'));
  const SP = ['striped-bass', 'white-perch', 'blue-catfish', 'channel-catfish', 'largemouth-bass'];
  const all = buildRatings({ rulesList: SP.map(rulesOf), places: allPlaces, report: rep, raw: raw14, calendar: rep.season?.calendar || cal, now: new Date(rep.generated_at) });
  const ix = { prime: 5, very_good: 4, good: 3, fair: 2, poor: 1 };
  for (const sp of SP) {
    const r = JSON.parse(JSON.stringify(all[sp])), rules = rulesOf(sp);
    const cutAt = i => { const c = r.cuts[Object.keys(r.cuts)[Math.floor(i / 18)]]; return c && Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v == null ? null : v / 100])); };
    const caps = hourCaps(r.spots, r.hours.length, cutAt, rules, 100);
    for (const s of r.spots) assert.ok(['upper', 'middle', 'lower', 'potomac'].includes(s.rg), `${sp}: ${s.id} keeps its part of the Bay`);
    for (let i = 0; i < r.hours.length; i++) {
      const rated = r.spots.filter(s => s.sc[i] != null);
      const bestFull = rg => Math.max(0, ...rated.filter(s => !s.pa?.[i] && (rg == null || s.rg === rg)).map(s => ix[gradeAt(s.sc[i] / 100, rules, cutAt(i), false)]));
      for (const s of rated.filter(x => x.pa?.[i])) {
        // Never above the measured places of its own part of the Bay, else of the Bay, else Good.
        const w = gradeAt(s.sc[i] / 100, rules, cutAt(i), true, capFor(caps, i, s.rg));
        assert.ok(ix[w] <= (bestFull(s.rg) || bestFull(null) || ix.good), `${sp} hour ${i}: partial ${w} at ${s.id} above the best full-data word`);
      }
      // The list, of the whole Bay and of each part: every full-data place before any partial one.
      for (const rg of [null, 'upper', 'middle', 'lower', 'potomac']) {
        const keys = rated.filter(s => rg == null || s.rg === rg).map(s => rankKey(s.sc[i] / 100, rules, cutAt(i), !!s.pa?.[i], capFor(caps, i, s.rg))).sort(compareRank);
        assert.ok(keys.findIndex(k => k[0] === 0) < 0 || keys.slice(keys.findIndex(k => k[0] === 0)).every(k => k[0] === 0), `${sp} hour ${i}: a partial place listed above a full one`);
        // And a region's list never leads with a word below a partial one's: the top word of a part of the Bay is a full-data place's.
        if (keys.length && keys.some(k => k[0] === 1)) assert.ok(keys.every(k => k[1] <= keys[0][1]), `${sp} hour ${i} ${rg}: a partial place has a better word than the list's first`);
      }
    }
    if (sp === 'largemouth-bass') {
      // 10 am: every full-data place is Fair or Poor, so no partial place is Good (387 were before).
      const i = r.hours.indexOf('2026-12-14T15:00:00.000Z');
      assert.equal(caps[i].all, 'fair');
      assert.equal(r.spots.filter(s => s.sc[i] != null && s.pa?.[i] && gradeAt(s.sc[i] / 100, rules, cutAt(i), true, capFor(caps, i, s.rg)) === 'good').length, 0);
      // Before this rule 387 of them were Good: the cap is what changed.
      assert.ok(r.spots.filter(s => s.sc[i] != null && s.pa?.[i] && gradeAt(s.sc[i] / 100, rules, cutAt(i), true) === 'good').length > 300);
    }
    // The index's best word for the day comes from the full-data places when there are any.
    const sm = summary(r, rules), pw = peakWords(r, rules);
    const fullBest = r.spots.filter(s => s.peak != null && !s.pp).map(s => pw[s.id]).sort((a, b) => ix[b] - ix[a])[0];
    if (fullBest) assert.equal(sm.top_word, fullBest, sp);
  }
});

test('yesterday\'s word: the one kept that day, else a partial peak held at that day\'s best full-data word', () => {
  const rules = rulesOf('largemouth-bass');
  const cut = { prime: 90, very_good: 80, good: 70, fair: 60 };
  const y = { cut, spots: [{ id: 'a', peak: 65 }, { id: 'b', peak: 99, pp: 1 }, { id: 'c', peak: 99, pp: 1, w: 'poor' }] };
  assert.deepEqual(yesterdayWords(y, rules), { a: grade(0.65, rules, { prime: 0.9, very_good: 0.8, good: 0.7, fair: 0.6 }), b: 'fair', c: 'poor' });
  assert.deepEqual(yesterdayWords({ cut: null, spots: [{ id: 'a', peak: 65 }] }, rules), {}, 'no cut points kept: nothing said');
});

test('the page\'s list order: every full-data place first, then the partial ones, each by word, score, then distance', async () => {
  const { compareBy } = await import('../site/map/order.js');
  const items = [{ name: 'Partial high', s: 0.99, w: 3, pt: true, d: 1 }, { name: 'Full good', s: 0.72, w: 3, d: 9 }, { name: 'Full prime', s: 0.95, w: 5, d: 20 }, { name: 'Full fair', s: 0.65, w: 2, d: 0.5 }, { name: 'Partial good near', s: 0.75, w: 3, pt: true, d: 0.2 }, { name: 'None', s: null, w: 0, d: 0.1 }];
  assert.deepEqual([...items].sort(compareBy('best')).map(x => x.name), ['Full prime', 'Full good', 'Full fair', 'Partial high', 'Partial good near', 'None']);
  const tie = [{ name: 'Far', s: 0.7, w: 2, pt: true, d: 9 }, { name: 'Near', s: 0.7, w: 2, pt: true, d: 1 }];
  assert.deepEqual([...tie].sort(compareBy('best')).map(x => x.name), ['Near', 'Far'], 'partial ones: same order, distance breaks a tie');
  assert.deepEqual([...items].sort(compareBy('near')).map(x => x.name), ['None', 'Partial good near', 'Full fair', 'Partial high', 'Full good', 'Full prime']);
});

test('best window: a full-data hour beats a partial hour, and a window spans one kind; a partial window takes the hour cap', () => {
  const rules = rulesOf('striped-bass'), hours = Array.from({ length: 6 }, (_, i) => new Date(Date.UTC(2026, 11, 13, 11 + i)).toISOString());
  const cut = { prime: 0.95, very_good: 0.9, good: 0.75, fair: 0.6 };
  const bw = bestWindow(hours, [0.99, 0.98, 0.80, 0.79, 0.5, null], rules, 0, 6, cut, [1, 1, 0, 0, 0, 0]);
  assert.equal(bw.from, hours[2]); assert.equal(bw.to, hours[4]); assert.equal(bw.word, 'good'); assert.equal(bw.partial, undefined);
  const only = bestWindow(hours, [0.99, 0.98, null, null, null, null], rules, 0, 6, cut, [1, 1, 0, 0, 0, 0]);
  assert.equal(only.word, 'good'); assert.equal(only.partial, true); assert.equal(only.to, hours[2]);
  assert.equal(bestWindow(hours, [0.99, 0.98, 0.80, 0.79, 0.5, null], rules, 0, 6, cut).from, hours[0], 'no partial hours: the best score, as before');
  const capped = bestWindow(hours, [0.99, 0.98, null, null, null, null], rules, 0, 6, cut, [1, 1, 0, 0, 0, 0], ['fair', 'fair', null, null, null, null]);
  assert.equal(capped.word, 'fair'); assert.equal(capped.partial, true);
});

test('a day with no full-data place-hour takes its cut points from the partial ones; zones prefer full-data members', () => {
  const rules = rulesOf('striped-bass');
  const noTemp = structuredClone(report); for (const g of noTemp.regions) for (const st of g.stations) delete st.readings.water_temperature;
  const zp = { ...places, zones: [{ id: 'zone-1', name: 'Zone', region: 'middle', geometry: { type: 'Polygon', coordinates: [[[-76.6, 38.9], [-76.3, 38.9], [-76.3, 39.1], [-76.6, 39.1], [-76.6, 38.9]]] } }] };
  const r = buildRatings({ rulesList: [rules], places: zp, report: noTemp, raw, calendar: open, now: NOW })['striped-bass'];
  assert.equal(r.cuts_from[DAY], 'partial');
  assert.ok(r.spots.filter(s => s.sc.some(x => x != null)).every(s => s.pa.every((x, i) => x === (s.sc[i] != null ? 1 : 0))));
  const sm = summary(r, rules);
  assert.ok(sm.rated > 0 && sm.partial === sm.rated);
  assert.ok(['good', 'fair', 'poor'].includes(sm.top_word));
  // With the readings back, the zone takes the bridge (full data) over the creek (partial).
  const full = buildRatings({ rulesList: [rules], places: zp, report, raw, calendar: open, now: NOW })['striped-bass'];
  const z = full.zones.find(x => x.id === 'zone-1'), b = full.spots.find(s => s.id === 'bridge-1');
  assert.deepEqual(z.sc.slice(0, 18), b.sc.slice(0, 18)); assert.equal(z.pa, undefined);
});

test('wind, gust and wave flags say which number was reached and whose it is', () => {
  const fs = require('node:fs');
  const c = YAML.parse(fs.readFileSync(path.join(ROOT, 'rules/shared/conditions.yaml'), 'utf8'));
  assert.deepEqual(conditionFlags({ wspd: 12, gust: 20, wave: 2 }, c), []);
  assert.deepEqual(conditionFlags({ wspd: 19, gust: 20, wave: 2 }, c).map(x => [x.flag, x.line]), [['Strong wind: 19 kn', 'Strong wind: forecast 19 kn (NWS small craft range starts at 18 kn)']]);
  assert.deepEqual(conditionFlags({ wspd: 17.9, gust: null, wave: 4.2 }, c).map(x => x.flag), ['Waves 4 ft+']);
  assert.match(conditionFlags({ wspd: 10, gust: 4.2, wave: 4.2 }, c)[0].line, /^Waves 4 ft\+: forecast 4\.2 ft \(the Weather Service's Wakefield office/);
  const g = conditionFlags({ wspd: 15, gust: 26, wave: null }, c);
  assert.deepEqual(g.map(x => x.flag), ['Gusts 26 kn']); assert.match(g[0].line, /NVR's own setting, 25 kn/);
  assert.equal(conditionFlags({ wspd: 20, gust: 30, wave: 5 }, c).length, 3);
  assert.deepEqual(conditionFlags(null, c), []);
  // In mph the setting is given in both, never a line in two units with no conversion.
  const mph = kn => `${Math.round(kn * 1.15078)} mph`;
  assert.deepEqual(conditionFlags({ wspd: 18.3, gust: 26, wave: null }, c, mph).map(x => x.line), [
    'Strong wind: forecast 21 mph (NWS small craft range starts at 18 kn ≈ 21 mph)',
    'Gusts: forecast 30 mph (NVR\'s own setting, 25 kn ≈ 29 mph; the Weather Service publishes no gust number for this)']);
});

test('the gold heat is scaled to the best word present: it glows on a cold day, as it would with Prime', async () => {
  const { heatWeight } = await import('../site/map/hotgl.js');
  assert.deepEqual([5, 4, 3, 2, 1].map(g => heatWeight(g, 5)), [1, 0.45, 0.15, 0, 0], 'a day with Prime: as before');
  assert.deepEqual([2, 1].map(g => heatWeight(g, 2)), [1, 0.45], 'best Fair: Fair glows as Prime would, Poor as Very good');
  // 16 Dec 2026: two or more words below the best keep their own weight, so the map still picks out the best places.
  assert.deepEqual([3, 2, 1].map(g => heatWeight(g, 3)), [1, 0.45, 0], 'best Good: Fair as Very good, Poor no heat');
  assert.deepEqual([4, 3, 2, 1].map(g => heatWeight(g, 4)), [1, 0.45, 0, 0], 'best Very good: Good as Very good, Fair and Poor none');
  assert.equal(heatWeight(1, 1), 1);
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

test('every factor a species uses is needed for a full rating: without the partial rule, no temperature or current means not rated', () => {
  const rules = rulesOf('striped-bass'); delete rules.partial;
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
  delete bc.partial;
  assert.match(scoreAt(p, bc, { ...ctx, sal: null }, t).not_rated, /no measured salinity within/);
  // With the partial rule the same place is rated on the rest, and says so.
  const pr = scoreAt(p, rulesOf('striped-bass'), { ...ctx, temp: null, current: null }, t);
  assert.ok(pr.score != null); assert.equal(pr.partial, 'no measured water temperature within 15 miles and no NOAA current prediction within 8 miles');
  assert.deepEqual(pr.lacking, ['temperature', 'current']); assert.equal(pr.basis, 'structure, tide and light');
  assert.equal(scoreAt(p, rulesOf('striped-bass'), ctx, t).partial, undefined, 'full data: not partial');
});

test('the ratings file carries each day\'s cut points and the required factors; the words come from them', () => {
  const r = build([rulesOf('striped-bass')])['striped-bass'];
  assert.deepEqual(Object.keys(r.cuts), [DAY, '2026-12-14', '2026-12-15']);
  assert.deepEqual(r.grade_spread, { ...rulesOf('striped-bass').grade_spread });
  assert.deepEqual(r.required, ['temperature', 'tide', 'current']);
  for (const c of Object.values(r.cuts)) if (c) for (const v of Object.values(c)) assert.ok(v == null || Number.isInteger(v));
});

test('Fells Point (no measured temperature, no current) is only a partial rating on 14 Dec, never above Good; full ratings are as before; Prime is a small top slice', async () => {
  const zlib = await import('node:zlib'), fs = await import('node:fs');
  const dir = path.join(ROOT, 'archive/2026/12/14');
  const rep = JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8'));
  const raw14 = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dir, 'raw.json.gz'))));
  const allPlaces = JSON.parse(fs.readFileSync(path.join(ROOT, 'site/map/places.json'), 'utf8'));
  const cal = JSON.parse(fs.readFileSync(path.join(ROOT, 'season/striped-bass.json'), 'utf8'));
  const sb = RULES.find(x => x.species === 'striped-bass');
  const r = buildRatings({ rulesList: [sb], places: allPlaces, report: rep, raw: raw14, calendar: rep.season?.calendar || cal, now: new Date(rep.generated_at) })['striped-bass'];
  const fells = r.spots.find(s => s.id === 'fells-point-point');
  assert.equal(fells.nr, 'no measured water temperature within 15 miles and no NOAA current prediction within 8 miles');
  const cutOfDay = day => Object.fromEntries(Object.entries(r.cuts[day]).map(([k, c]) => [k, c / 100]));
  const days = Object.keys(r.cuts);
  assert.ok(fells.sc.some(x => x != null), 'Fells Point has a partial rating');
  fells.sc.forEach((x, i) => { if (x == null) return; assert.equal(fells.pa[i], 1); assert.ok(['good', 'fair', 'poor'].includes(gradeAt(x / 100, sb, cutOfDay(days[Math.floor(i / 18)]), true)), `hour ${i}: never above Good`); });
  // Without the partial rule: the same cut points and the same scores for every place with full data.
  const strict = structuredClone(sb); delete strict.partial;
  const r0 = buildRatings({ rulesList: [strict], places: allPlaces, report: rep, raw: raw14, calendar: rep.season?.calendar || cal, now: new Date(rep.generated_at) })['striped-bass'];
  assert.deepEqual(r.cuts, r0.cuts);
  const before = new Map(r0.spots.map(s => [s.id, s]));
  for (const s of r.spots) s.sc.forEach((x, i) => { if (!s.pa?.[i]) assert.equal(x, before.get(s.id).sc[i], `${s.id} hour ${i}`); });
  assert.ok(r0.spots.find(s => s.id === 'fells-point-point').sc.every(x => x == null));
  for (const [i, day] of days.entries()) {
    const all = r.spots.flatMap(s => s.sc.slice(i * 18, i * 18 + 18).map((x, k) => [x, !!s.pa?.[i * 18 + k]])).filter(([x]) => x != null);
    const prime = all.filter(([x, pt]) => gradeAt(x / 100, sb, cutOfDay(day), pt) === 'prime').length;
    assert.ok(prime / all.length <= 0.05, `${day}: ${prime} of ${all.length} place-hours Prime`);
    assert.ok(all.filter(([x, pt]) => pt && gradeAt(x / 100, sb, cutOfDay(day), pt) !== 'good' && gradeAt(x / 100, sb, cutOfDay(day), pt) !== 'fair' && gradeAt(x / 100, sb, cutOfDay(day), pt) !== 'poor').length === 0);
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

test('the wind, wave and warning settings say whose number each is, are approved by both owners, and every place\'s zone is a real one', async () => {
  const fs = await import('node:fs');
  const c = YAML.parse(fs.readFileSync(path.join(ROOT, 'rules/shared/conditions.yaml'), 'utf8'));
  assert.equal(c.status, 'approved'); assert.deepEqual(c.reviewed_by, ['Corey', 'James']); assert.equal(c.note, 'numbers checked against NWS criteria 15 Dec 2026');
  // Checked against the Weather Service's own criteria (15 Dec 2026).
  assert.equal(c.strong_wind.wind_kn, 18); assert.equal(c.strong_wind.basis, 'source'); assert.match(c.strong_wind.source, /Small Craft Advisory \(18-33 knots\)/); assert.match(c.strong_wind.link, /weather\.gov\/media\/lwx/);
  assert.equal(c.waves.waves_ft, 4); assert.equal(c.waves.basis, 'source'); assert.match(c.waves.source, /Wakefield/); assert.match(c.waves.source, /18-33 Kt\/4\+ Ft/);
  assert.equal(c.gusts.gust_kn, 25); assert.equal(c.gusts.basis, 'judgement'); assert.match(c.gusts.note, /No published gust criterion/);
  const mz = JSON.parse(fs.readFileSync(path.join(ROOT, 'site/map/marine-zones.json'), 'utf8'));
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/stations.json'), 'utf8'));
  const ids = new Set(cfg.regions.flatMap(r => r.zones));
  const spots = new Set(JSON.parse(fs.readFileSync(path.join(ROOT, 'site/map/places.json'), 'utf8')).spots.map(s => s.id));
  for (const [id, z] of Object.entries(mz.place)) { assert.ok(spots.has(id), id); assert.ok(ids.has(z), z); }
  for (const [id, mi] of Object.entries(mz.near)) assert.ok(mz.place[id] && mi <= 5, id);
  for (const r of RULES) {
    assert.equal(r.status, 'approved', r.species); assert.deepEqual(r.reviewed_by, ['Corey'], r.species); assert.equal(r.version, '0.6', r.species);
    assert.equal(r.review_note, "Partial ratings as a fallback below measured places: Corey's decision of 15 Dec 2026; the per-region hour cap and list order implement it (16 Dec 2026). James approved 0.4.", r.species); assert.equal(r.partial.cap, 'good', r.species); assert.equal(r.partial.basis, 'judgement', r.species);
  }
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

// 16 Dec 2026: the live file of 15 Dec held "The Small Craft Advisory has
// been cancelled." records. A cancellation is never in force, and an
// Update replaces the message it names.
test('warnings in force: a cancellation is dropped, and an Update replaces the earlier issue', async () => {
  const { alertsInForce, isCancel } = await import('../site/when.js');
  const now = Date.parse('2026-12-15T09:00:00-05:00');
  const sca = { id: 'a1', event: 'Small Craft Advisory', area: 'Chesapeake Bay from Drum Point MD to Smith Point VA', zones: ['ANZ534'], regions: ['lower'], until: '2026-12-15T18:00:00-05:00', sent: '2026-12-14T21:22:00-05:00', messageType: 'Alert', headline: 'issued' };
  // A cancellation on its own: nothing in force (the old code counted it).
  assert.deepEqual(alertsInForce([{ ...sca, id: 'c1', messageType: 'Cancel', headline: 'The Small Craft Advisory has been cancelled.' }], now), []);
  // By words only (the 15 Dec records carry no message type).
  const words = { event: 'Small Craft Advisory', headline: 'The Small Craft Advisory has been cancelled.', regions: ['lower'], ends: '2026-12-15T18:00:00-05:00' };
  assert.equal(isCancel(words), true);
  assert.equal(isCancel({ headline: 'x', description: 'The Gale Warning is cancelled.' }), true);
  assert.equal(isCancel(sca), false);
  assert.deepEqual(alertsInForce([words], now), []);
  // A cancellation takes away the message it names, and only that one.
  const other = { ...sca, id: 'a2', area: 'Tidal Potomac from Indian Head to Cobb Island MD', zones: ['ANZ536'], regions: ['potomac'] };
  const c = { ...sca, id: 'c1', messageType: 'Cancel', headline: 'The Small Craft Advisory has been cancelled.', refs: ['a1'], sent: '2026-12-15T05:48:00-05:00' };
  assert.deepEqual(alertsInForce([sca, other, c], now).map(a => a.id), ['a2']);
  // Without refs, it takes away the earlier issue for the same area and end, never a later issue.
  const later = { ...sca, id: 'a3', until: '2026-12-16T11:00:00-05:00', sent: '2026-12-15T05:48:00-05:00' };
  assert.deepEqual(alertsInForce([sca, { ...c, refs: [] }, later], now).map(a => a.id), ['a3']);
  // An Update replaces the message it names, even with an earlier end.
  const upd = { ...sca, id: 'u1', messageType: 'Update', until: '2026-12-15T12:00:00-05:00', sent: '2026-12-15T04:00:00-05:00', refs: ['a1'], headline: 'updated' };
  const got = alertsInForce([upd, sca], now);
  assert.equal(got.length, 1); assert.equal(got[0].id, 'u1'); assert.equal(got[0].until, '2026-12-15T12:00:00-05:00');
  // Without refs, the earlier issue for the same area.
  assert.deepEqual(alertsInForce([sca, { ...upd, refs: [] }], now).map(a => [a.id, a.until]), [['u1', '2026-12-15T12:00:00-05:00']]);
  // An Update that ends before now: nothing left in force.
  assert.deepEqual(alertsInForce([sca, { ...upd, until: '2026-12-15T08:00:00-05:00' }], now), []);
  // The real file of 15 Dec 2026 9 am: the four cancellations are gone; two warnings left (two lines).
  const { alertGroups } = await import('../site/when.js');
  const { LIVE15 } = await import('./warn-cases.mjs');
  assert.equal(LIVE15.filter(isCancel).length, 4);
  const live = alertsInForce(LIVE15, now);
  assert.ok(live.every(a => !isCancel(a)));
  assert.equal(live.length, 8);
  assert.deepEqual(alertGroups(live).map(g => g.event), ['Gale Watch', 'Small Craft Advisory']);
});

// Corey, 15 Dec 2026: many warnings filled the screen. The same event with
// the same end is one line of the warnings screen naming every part of the
// Bay, in Bay order.
test('warnings grouped: one line per event and end, parts of the Bay in order', async () => {
  const { alertGroups, bayParts, groupArea } = await import('../site/when.js');
  const sca = (regions, area) => ({ event: 'Small Craft Advisory', severity: 'Minor', area, regions, until: '2026-12-15T18:00:00-05:00', link: `https://x/${area}` });
  const four = [sca(['lower'], 'A'), sca(['middle', 'potomac'], 'B'), sca(['upper', 'potomac'], 'C'), sca(['potomac'], 'D')];
  const g = alertGroups(four);
  assert.equal(g.length, 1);
  assert.equal(groupArea(g[0]), 'Upper, Middle and Lower Bay, Tidal Potomac');
  assert.deepEqual(g[0].alerts.map(a => a.area), ['A', 'B', 'C', 'D'], 'every Weather Service area kept for Details');
  assert.equal(bayParts(['lower']), 'Lower Bay');
  assert.equal(bayParts(['potomac', 'middle']), 'Middle Bay, Tidal Potomac');
  assert.equal(bayParts(['lower', 'upper']), 'Upper and Lower Bay');
  // A later end is its own line; a gale comes first.
  const gale = { event: 'Gale Warning', severity: 'Moderate', area: 'E', regions: ['upper'], until: '2026-12-15T12:00:00-05:00' };
  const mixed = alertGroups([...four, { ...sca(['middle'], 'F'), until: '2026-12-16T06:00:00-05:00' }, gale]);
  assert.deepEqual(mixed.map(x => `${x.event} ${x.until}`), ['Gale Warning 2026-12-15T12:00:00-05:00', 'Small Craft Advisory 2026-12-15T18:00:00-05:00', 'Small Craft Advisory 2026-12-16T06:00:00-05:00']);
  // No parts of the Bay given: the Weather Service's own area, or how many.
  assert.equal(groupArea(alertGroups([{ event: 'X', area: 'Eastern Bay', until: null }])[0]), 'Eastern Bay');
  assert.equal(groupArea(alertGroups([{ event: 'X', area: 'P', until: null }, { event: 'X', area: 'Q', until: null }])[0]), '2 areas, see Details');
  // Some with parts of the Bay, some without: the others are counted, not left out.
  assert.equal(groupArea(alertGroups([{ event: 'X', area: 'P', regions: ['upper'], until: null }, { event: 'X', area: 'Q', regions: [], until: null }])[0]), 'Upper Bay + 1 other area');
  assert.equal(groupArea(alertGroups([{ event: 'X', area: 'P', regions: ['upper'], until: null }, { event: 'X', area: 'Q', until: null }, { event: 'X', area: 'R', until: null }])[0]), 'Upper Bay + 2 other areas');
});

// Corey, 16 Dec 2026: "Give me the warning for that specific area ... one
// warning at a time ... one bar at the top of the screen." The bar names
// the most serious warning in force for the zone under the map's centre,
// and how many others are in force; "No warning here" when none covers it.
test('the warnings bar: the zone under the map centre, the most serious warning there, and how many others', async () => {
  const { zoneUnder, warnBar, warningsHere, alertsInForce, alertGroups, coversHere } = await import('../site/when.js');
  const { LIVE, TWELVE, CENTRES, AT, warning } = await import('./warn-cases.mjs');
  const mz = JSON.parse((await import('node:fs')).readFileSync(path.join(ROOT, 'site/map/marine-zones.json'), 'utf8'));
  const now = Date.parse(AT);
  // The zone under each centre, from the Weather Service's shapes.
  for (const [part, x] of Object.entries(CENTRES)) {
    const z = zoneUnder(mz, x.c);
    assert.equal(z.zone, x.zone, part); assert.equal(z.part, part);
  }
  // Every shape is a Maryland zone with its part of the Bay.
  assert.deepEqual(Object.keys(mz.shapes).sort(), Object.keys(mz.zones).sort());
  for (const z of Object.keys(mz.zones)) assert.ok(['upper', 'middle', 'lower', 'potomac'].includes(mz.part[z]), z);
  // A centre on land near the water takes the zone within 5 miles; far inland, none.
  assert.equal(zoneUnder(mz, [-76.49, 38.98])?.part, 'middle', 'Annapolis, on the shore');
  assert.equal(zoneUnder(mz, [-77.5, 39.4]), null, 'Frederick, far from any zone');
  assert.equal(zoneUnder({ zones: {} }, [-76.4, 39.15]), null, 'no shapes: no zone');

  // The live-site case: twelve in the file, four over, eight in force.
  const live = alertsInForce(LIVE, now);
  assert.equal(live.length, 8);
  assert.equal(alertGroups(live).length, 4, 'four lines on the warnings screen');
  for (const [part, x] of Object.entries(CENTRES)) {
    const here = zoneUnder(mz, x.c), b = warnBar(live, here, now);
    assert.equal(b.kind, 'warn'); assert.equal(b.text, x.live, part); assert.equal(b.more, '+3 more', 'the other three lines of the warnings screen');
    for (const a of warningsHere(live, here)) assert.ok(a.zones.includes(x.zone), `${part}: ${a.event} covers ${x.zone}`);
  }
  // Shorter forms for a narrow screen: "+7", no part of the Bay, no end.
  const up = zoneUnder(mz, CENTRES.upper.c);
  assert.deepEqual([1, 2, 3].map(f => { const b = warnBar(live, up, now, f); return `${b.text} ${b.more}`; }),
    ['Gale Watch · Upper Bay · until Wed 6 am +3', 'Gale Watch · until Wed 6 am +3', 'Gale Watch +3']);
  // The same day: no day name.
  assert.equal(warnBar(live, CENTRES.middle && zoneUnder(mz, CENTRES.middle.c), Date.parse('2026-12-15T01:00:00-05:00')).text, 'Gale Warning · Middle Bay · until 6 am');
  // Twelve in force (the same kind and area reissued is one), on four lines
  // of the warnings screen: "+3 more", the screen's other three lines.
  const twelve = alertsInForce([...TWELVE, { ...TWELVE[0], headline: 'reissued' }], now);
  assert.equal(twelve.length, 12);
  assert.equal(alertGroups(twelve).length, 4);
  assert.equal(warnBar(twelve, up, now).more, '+3 more');
  // Nothing for the water in view, some elsewhere: a calm bar that says so.
  const one = alertsInForce([warning('Small Craft Advisory', 'LP', '2026-12-15T18:00:00-05:00', 'Minor')], now);
  const calm = warnBar(one, up, now);
  assert.equal(calm.kind, 'calm'); assert.equal(calm.text, 'No warning here · 1 elsewhere on the Bay'); assert.equal(calm.top, null);
  assert.equal(warnBar(one, up, now, 2).text, '1 warning elsewhere');
  assert.equal(warnBar(one, zoneUnder(mz, CENTRES.lower.c), now).text, 'Small Craft Advisory · Lower Bay · until Tue 6 pm');
  // None in force: no bar. Before the map knows where it is: the most serious anywhere, no place named.
  assert.equal(warnBar([], up, now), null);
  assert.equal(warnBar(live, null, now).text, 'Gale Warning · until Tue 6 am');
  // An older report's warning without zones covers its parts of the Bay.
  assert.equal(coversHere({ event: 'X', regions: ['upper'] }, up), true);
  assert.equal(coversHere({ event: 'X', regions: ['lower'] }, up), false);
  // A Warning before a Watch before an Advisory, then the earliest end.
  const rank = warningsHere(alertsInForce(TWELVE, now), zoneUnder(mz, [-76.3, 38.9])).map(a => a.event);
  assert.deepEqual(rank, ['Gale Warning', 'Gale Watch', 'Dense Fog Advisory', 'Small Craft Advisory'], 'Eastern Bay');
});

// 16 Dec 2026: the bar named the zone's part of the Bay (Prison Point, a
// Lower Bay place in zone ANZ542: "Middle Bay") while the page said "Lower
// Bay". The bar now takes the part of the Bay the page names, with its
// zones from config/stations.json, and "+N" counts the warnings screen's
// other lines.
test('the warnings bar names the part of the Bay the page shows, from that part\'s zones; +N is the screen\'s other lines', async () => {
  const { regionView, warnBar, alertsInForce, alertGroups, coversHere } = await import('../site/when.js');
  const fs = await import('node:fs');
  const mz = JSON.parse(fs.readFileSync(path.join(ROOT, 'site/map/marine-zones.json'), 'utf8'));
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/stations.json'), 'utf8'));
  // The page's parts of the Bay have exactly the configured zones.
  for (const r of cfg.regions) assert.deepEqual(regionView(mz, r.id).zones.sort(), [...r.zones].sort(), r.id);
  const pl = JSON.parse(fs.readFileSync(path.join(ROOT, 'site/map/places.json'), 'utf8'));
  const pp = pl.spots.find(p => p.name === 'Prison Point');
  assert.equal(pp.region, 'lower'); assert.equal(mz.place[pp.id], 'ANZ542'); assert.equal(mz.part.ANZ542, 'middle');
  const now = Date.parse('2026-12-15T09:00:00-05:00');
  const mid = { event: 'Gale Warning', severity: 'Moderate', zones: ['ANZ542'], regions: ['middle'], until: '2026-12-15T18:00:00-05:00' };
  const low = { event: 'Small Craft Advisory', severity: 'Minor', zones: ['ANZ534', 'ANZ543'], regions: ['lower'], until: '2026-12-15T18:00:00-05:00' };
  const alerts = alertsInForce([mid, low], now);
  // The Lower Bay in view: the Lower Bay's warning, named Lower Bay; never "Middle Bay".
  const lower = regionView(mz, 'lower');
  assert.equal(warnBar(alerts, lower, now).text, 'Small Craft Advisory · Lower Bay · until 6 pm');
  assert.equal(warnBar(alerts, lower, now).more, '+1 more');
  // Prison Point open (Lower Bay, its own zone ANZ542): its own zone's warning, still named Lower Bay, as its card says.
  const open = regionView(mz, pp.region, [mz.place[pp.id]]);
  assert.equal(warnBar(alerts, open, now).text, 'Gale Warning · Lower Bay · until 6 pm');
  assert.equal(coversHere(mid, lower), false);
  // Warnings kept without zones (the live file of 15 Dec): by their parts of the Bay.
  assert.equal(coversHere({ event: 'X', regions: ['lower'] }, lower), true);
  // The live file of 15 Dec 9 am: Gale Watch shown, the screen has two lines, so "+1 more".
  const { LIVE15 } = await import('./warn-cases.mjs');
  const live = alertsInForce(LIVE15, now);
  assert.equal(alertGroups(live).length, 2);
  for (const part of ['upper', 'middle', 'lower', 'potomac']) {
    const b = warnBar(live, regionView(mz, part), now);
    assert.equal(b.text, `Gale Watch · ${{ upper: 'Upper Bay', middle: 'Middle Bay', lower: 'Lower Bay', potomac: 'Tidal Potomac' }[part]} · until Wed 6 pm`);
    assert.equal(b.more, '+1 more');
  }
  // The calm bar counts the same lines.
  const onlyLower = alertsInForce([low, { ...low, event: 'Gale Watch', severity: 'Moderate' }], now);
  assert.equal(warnBar(onlyLower, regionView(mz, 'upper'), now).text, 'No warning here · 2 elsewhere on the Bay');
});
