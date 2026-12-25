// The hourly light refresh on the page (owners, 18 Dec 2026): the pure parts
// in site/live.js and site/when.js. The light file is used only when it is
// for the same update; its readings and warnings take the report's place;
// a reading more than 2 hours old is marked old; expired warnings still
// drop on the phone; a newer reading or warning that works against a rating
// is a note beside the grade, never a change to it. The browser side is in
// tests/live.browser.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { livePath, liveFits, loadLive, withLive, headerLine, alertsLabel, worksAgainst, ratedAt, notReportingLine, LIVE_FORMAT, LIVE_WAIT } from '../site/live.js';
import { isOld, measuredText, OLD_AFTER, alertsInForce, updateLine, mark, plainAges } from '../site/when.js';
import { loadRules } from '../src/hotmap.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The Maryland report and striped bass ratings of the 12:30 pm update of
// 18 Dec 2026, kept as a fixture so a later update cannot change the test.
const FIX = path.join(ROOT, 'tests', 'fixtures', 'light-2026-12-18');
const gz = f => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(FIX, f))).toString('utf8'));
const REPORT = gz('latest.json.gz');
const RULES = loadRules(path.join(ROOT, 'rules'));
const STRIPER = RULES.find(r => r.species === 'striped-bass');
const AT = Date.parse('2026-12-18T14:40:00-05:00'); // 2:40 pm, after the 2:30 pm light refresh

// A light file built by hand: Tolchester Beach's water is newer and colder,
// one station has stopped answering, a new Gale Warning covers ANZ531, and
// the morning's Small Craft Advisory is gone.
function liveFile(over = {}) {
  return {
    format: LIVE_FORMAT, group: 'md', base_run: REPORT.run.id, slot: '14:30', label: '2:30 pm', checked_at: '2026-12-18T14:31:12-05:00',
    alerts: [{ event: 'Gale Warning', headline: 'Gale Warning issued December 18 at 2:05PM EST', severity: 'Moderate', area: 'Chesapeake Bay from Pooles Island to Sandy Point MD', zones: ['ANZ531'], ends: '2026-12-19T06:00:00-05:00', expires: '2026-12-18T22:00:00-05:00', until: '2026-12-19T06:00:00-05:00', sent: '2026-12-18T14:05:00-05:00', ids: ['urn:test:gale'], messageType: 'Alert', refs: [], regions: ['upper'], link: 'https://forecast.weather.gov/shmrn.php?mz=anz531' }],
    alerts_error: null,
    stations: {
      8573364: { readings: { water_temperature: { ok: true, at: '2026-12-18T19:18:00.000Z', value: 41.2, unit: '°F' }, wind: { ok: true, at: '2026-12-18T19:18:00.000Z', speed: 12.1, gust: 18.4, dir: 'NW', deg: 315, unit: 'kn' } } },
      8574680: { readings: { water_temperature: { ok: false, why: 'answered 503', last_good: '2026-12-18T17:24:00.000Z', text: 'not reporting since 12:24 pm' } } },
    },
    rivers: {},
    health: [],
    ...over,
  };
}
const upper = rep => rep.regions.find(r => r.id === 'upper');
const st = (rep, id) => rep.regions.flatMap(r => r.stations).find(s => s.id === id);

test('the light file sits beside the report file: latest becomes live', () => {
  assert.equal(livePath('data/latest.json'), 'data/live.json');
  assert.equal(livePath('data/latest-va.json'), 'data/live-va.json');
  assert.equal(livePath('../data/latest-va.json'), '../data/live-va.json');
  assert.equal(livePath('/x/latest/data/latest.json'), '/x/latest/data/live.json', 'only the file name changes');
});

test('overlay choice: used only when it loaded, is nvr-live/1 and is for the same update', async () => {
  assert.ok(liveFits(liveFile(), REPORT));
  assert.ok(!liveFits(null, REPORT), 'no file');
  assert.ok(!liveFits(liveFile({ format: 'nvr-live/2' }), REPORT), 'another format');
  assert.ok(!liveFits(liveFile({ base_run: '2026-12-18T04:30' }), REPORT), 'another update');
  assert.ok(!liveFits({ ...liveFile(), base_run: undefined, run: REPORT.run }, REPORT), 'a file naming `run` is not a light file');
  // `run` alone, without base_run, never makes a file fit, and a fitting
  // light file's own `run`, if one were there, never becomes the page's.
  assert.ok(!liveFits({ ...liveFile(), base_run: undefined, run: { ...REPORT.run } }, REPORT));
  const withRun = withLive(REPORT, { ...liveFile(), run: { id: 'light', at: '2026-12-18T14:30:00-05:00' } });
  assert.deepEqual(withRun.run, REPORT.run, 'the update id stays the report\'s');
  // Without a fitting file the report is shown exactly as it is (the same object).
  assert.equal(withLive(REPORT, null), REPORT);
  assert.equal(withLive(REPORT, liveFile({ base_run: 'nope' })), REPORT);
  // loadLive: no-store, and null for a failed, broken, saved or wrong file.
  const asked = [];
  const ok = body => async (url, opts) => { asked.push(opts); return { ok: true, headers: { get: () => null }, json: async () => body }; };
  assert.deepEqual(await loadLive('data/live.json', REPORT, ok(liveFile())), liveFile());
  assert.equal(asked[0].cache, 'no-store');
  assert.equal(await loadLive('data/live.json', REPORT, ok(liveFile({ base_run: 'x' }))), null);
  assert.equal(await loadLive('data/live.json', REPORT, async () => ({ ok: false, status: 404 })), null);
  assert.equal(await loadLive('data/live.json', REPORT, async () => { throw new Error('offline'); }), null);
  assert.equal(await loadLive('data/live.json', REPORT, async () => ({ ok: true, headers: { get: () => null }, json: async () => { throw new SyntaxError('bad'); } })), null);
  assert.equal(await loadLive('data/live.json', REPORT, async () => ({ ok: true, headers: { get: k => (k === 'x-nvr-cached' ? 'saved' : null) }, json: async () => liveFile() })), null, 'a saved copy is never current');
});

test('overlay: the light file\'s readings replace the report\'s, trends stay out of a newer value, the report is untouched', () => {
  const before = JSON.stringify(REPORT);
  const shown = withLive(REPORT, liveFile());
  assert.equal(JSON.stringify(REPORT), before, 'the report itself is not changed');
  assert.deepEqual(shown.run, REPORT.run, 'the update id is the report\'s');
  assert.equal(shown.generated_at, REPORT.generated_at);
  const tb = st(shown, '8573364').readings;
  assert.equal(tb.water_temperature.value, 41.2);
  assert.equal(tb.water_temperature.at, '2026-12-18T19:18:00.000Z');
  assert.equal(tb.water_temperature.week_ago, undefined, 'no week comparison beside a newer value');
  assert.equal(tb.water_temperature.month_ago, undefined);
  assert.ok(tb.water_temperature.series?.length, 'the report\'s hourly series stays for its chart');
  assert.equal(tb.wind.speed, 12.1);
  assert.deepEqual(tb.air_pressure, st(REPORT, '8573364').readings.air_pressure, 'a reading the light file lacks stays the report\'s');
  const bal = st(shown, '8574680').readings.water_temperature;
  assert.equal(bal.ok, false); assert.equal(bal.last_good, '2026-12-18T17:24:00.000Z');
  // The region's week and month lines compare the report's value: left out.
  assert.equal(upper(shown).lines.week, null); assert.equal(upper(shown).lines.month, null);
  assert.ok(upper(REPORT).lines.week, 'the report had them');
  // A part of the Bay the light file says nothing new about keeps its lines.
  assert.equal(shown.regions.find(r => r.id === 'middle').lines.week, REPORT.regions.find(r => r.id === 'middle').lines.week);
  // Warnings: the light file's.
  assert.deepEqual(shown.alerts.map(a => a.event), ['Gale Warning']);
  assert.equal(shown.alerts_from, 'live');
  assert.equal(shown.live.label, '2:30 pm');
});

test('a reading that stopped answering is "not reporting since" its own last good time, never the report\'s value', () => {
  const live = liveFile({ stations: { 8573364: { readings: { water_temperature: { ok: false, why: 'answered 503', last_good: '2026-12-18T17:18:00.000Z', text: 'not reporting since 12:18 pm' } } }, 8574680: { readings: { water_temperature: { ok: false, why: 'answered 503', last_good: '2026-12-18T17:24:00.000Z', text: 'not reporting since 12:24 pm' } } } } });
  const u = upper(withLive(REPORT, live));
  assert.ok(!u.stations.some(s => s.readings.water_temperature?.ok), 'no station in the Upper Bay reads water now');
  assert.match(u.lines.water, /^Water temperature: not reporting since (Fri )?12:24 pm$/);
  assert.ok(!u.lines.water.includes('46.0'), 'the report\'s value is not shown as current');
});

test('a Conditions card never says "Not reporting at this update" for the light check\'s gap', () => {
  // The Upper Bay had water readings at the 12:30 pm update; the 2:30 pm
  // check read none: the card says since when, from the light file.
  const live = liveFile({ stations: { 8573364: { readings: { water_temperature: { ok: false, why: 'answered 503', last_good: '2026-12-18T17:18:00.000Z', text: 'not reporting since 12:18 pm' } } }, 8574680: { readings: { water_temperature: { ok: false, why: 'answered 503', last_good: '2026-12-18T17:24:00.000Z', text: 'not reporting since 12:24 pm' } } } } });
  assert.ok(upper(REPORT).stations.some(s => s.readings.water_temperature?.ok), 'the update had it');
  const u = upper(withLive(REPORT, live));
  assert.match(notReportingLine(u.stations, 'water_temperature'), /^Not reporting since (Fri )?12:24 pm$/);
  // Without a light file the readings are the update's own: the card keeps its words.
  assert.equal(notReportingLine(upper(REPORT).stations, 'water_temperature'), null);
  // No last good time anywhere: plain "Not reporting", never an invented time.
  const none = liveFile({ stations: { 8573364: { readings: { water_temperature: { ok: false, why: 'answered 503', last_good: null, text: 'not reporting' } } }, 8574680: { readings: { water_temperature: { ok: false, why: 'answered 503', last_good: null, text: 'not reporting' } } } } });
  const un = upper(withLive(REPORT, none));
  assert.ok(!un.stations.some(s => s.readings.water_temperature?.ok));
  assert.equal(notReportingLine(un.stations, 'water_temperature'), 'Not reporting');
  // The map's card uses it (map.js cardData).
  const map = fs.readFileSync(path.join(ROOT, 'site', 'map', 'map.js'), 'utf8');
  assert.match(map, /notReportingLine\(rr\.stations, k\) \|\| 'Not reporting at this update'/);
});

test('rivers: matched by USGS id to the report\'s gauge', () => {
  const r = upper(REPORT).river;
  const live = liveFile({ rivers: { 'USGS-01578310': { ok: true, name: r.name, link: r.link, at: '2026-12-18T19:15:00.000Z', value: 81000, unit: 'cfs', provisional: true, text: 'x' } } });
  assert.equal(upper(withLive(REPORT, live)).river.value, 81000);
  // Matched by the id alone: the light file's link differs from the report's.
  const id = /monitoring-location\/(?:USGS-)?(\d+)\//.exec(r.link)?.[1];
  assert.ok(id, `the report's gauge link names its USGS id: ${r.link}`);
  const byId = liveFile({ rivers: { [`USGS-${id}`]: { ok: true, name: r.name, link: 'https://example.invalid/other', at: '2026-12-18T19:15:00.000Z', value: 82000, unit: 'cfs', text: 'x' } } });
  assert.equal(upper(withLive(REPORT, byId)).river.value, 82000);
  const other = liveFile({ rivers: { 'USGS-99999999': { ok: true, name: 'Elsewhere', link: 'https://example.invalid/other', at: '2026-12-18T19:15:00.000Z', value: 1, unit: 'cfs', text: 'x' } } });
  assert.equal(upper(withLive(REPORT, other)).river, r, 'another gauge is not matched');
  assert.equal(upper(withLive(REPORT, liveFile())).river, r, 'no live gauge: the report\'s');
});

test('"old": a reading measured more than 2 hours ago', () => {
  const now = AT;
  assert.equal(OLD_AFTER, 2 * 3600000);
  assert.ok(!isOld(now - 2 * 3600000, now), 'exactly 2 hours is not old');
  assert.ok(isOld(now - 2 * 3600000 - 60000, now), 'just over 2 hours is old');
  assert.ok(!isOld(now - 25 * 60000, now));
  assert.ok(!isOld('not a time', now));
  assert.match(measuredText(now - 3 * 3600000, now), /, 3 h ago, old$/);
  assert.doesNotMatch(measuredText(now - 30 * 60000, now), /old/);
});

test('header: "Ratings updated 12:30 pm. Readings 2:30 pm." with a light file, as before without', () => {
  const shown = withLive(REPORT, liveFile());
  assert.equal(headerLine(shown, AT), 'Ratings updated 12:30 pm. Readings 2:30 pm.');
  assert.equal(headerLine(REPORT, AT), updateLine(REPORT, AT), 'without a light file: as today');
  assert.equal(headerLine(withLive(REPORT, liveFile({ base_run: 'x' })), AT), updateLine(REPORT, AT));
  // The next night (the 7:45 pm update never came): both name their day,
  // and the missing update is said.
  const next = Date.parse('2026-12-19T03:00:00-05:00');
  assert.equal(headerLine(shown, next), 'Ratings updated Fri 12:30 pm. Readings Fri 2:30 pm. Fri 7:45 pm update not in yet');
  // An overdue update is still said, by updateLine's own rule.
  const late = Date.parse('2026-12-18T21:30:00-05:00');
  assert.match(updateLine(REPORT, late), /7:45 pm update not in yet$/);
  assert.equal(headerLine(shown, late), 'Ratings updated 12:30 pm. Readings 2:30 pm. 7:45 pm update not in yet');
  assert.equal(ratedAt(REPORT, AT), '12:30 pm');
});

test('warnings: the light file\'s when it read them, the update\'s (labelled) when it could not', () => {
  const live = withLive(REPORT, liveFile());
  assert.deepEqual(alertsInForce(live.alerts, AT).map(a => a.event), ['Gale Warning'], 'a warning issued since the update shows; one ended since drops');
  assert.equal(alertsLabel(live), null);
  const none = withLive(REPORT, liveFile({ alerts: null, alerts_error: 'answered 500' }));
  assert.equal(none.alerts, REPORT.alerts, 'the update\'s own warnings');
  assert.equal(none.alerts_from, 'update');
  // Written out in full, the day included, so a wrong time or day from ratedAt fails.
  assert.equal(REPORT.run.at.slice(0, 16), '2026-12-18T12:30');
  const today = 'Warnings as read at the 12:30 pm update: the 2:30 pm check could not read them.';
  const label = alertsLabel(none);
  assert.ok(label === today || label === today.replace('the 12:30 pm', 'the Fri 12:30 pm'), label);
  assert.equal(ratedAt(none, AT), '12:30 pm');
  assert.equal(ratedAt(none, Date.parse('2026-12-19T09:00:00-05:00')), 'Fri 12:30 pm');
  assert.equal(alertsLabel(REPORT), null, 'no label without a light file');
});

test('an expired or cancelled live warning still drops on the phone (alertsInForce)', () => {
  const ended = { event: 'Small Craft Advisory', zones: ['ANZ531'], until: '2026-12-18T14:00:00-05:00', ends: '2026-12-18T14:00:00-05:00', sent: '2026-12-18T10:00:00-05:00', ids: ['a'] };
  const later = { event: 'Gale Warning', zones: ['ANZ531'], until: '2026-12-18T15:00:00-05:00', sent: '2026-12-18T11:00:00-05:00', ids: ['b'] };
  const cancel = { event: 'Gale Warning', zones: ['ANZ531'], messageType: 'Cancel', refs: ['b'], sent: '2026-12-18T14:20:00-05:00', ids: ['c'] };
  const shown = withLive(REPORT, liveFile({ alerts: [ended, later] }));
  assert.deepEqual(alertsInForce(shown.alerts, AT - 30 * 60000).map(a => a.event), ['Gale Warning'], 'ended at 2 pm: gone at 2:10 pm');
  assert.deepEqual(alertsInForce(shown.alerts, Date.parse('2026-12-18T15:01:00-05:00')), [], 'and the Gale Warning at its own end, with the page open');
  assert.deepEqual(alertsInForce(withLive(REPORT, liveFile({ alerts: [later, cancel] })).alerts, AT), [], 'a cancelled one is never in force');
});

// The works-against decision. Thomas Point-like place in the Upper Bay,
// rated on Tolchester Beach's water (46.0°F at 12:18 pm: Poor band edge for
// striped bass is 42, good from 48).
const rs = { temp: { st: '8573364', mi: 3.2 }, sal: { st: '8574680', mi: 9.1 } };
test('works against: a newer, lower-scoring reading at the station the rating used', () => {
  const shown = withLive(REPORT, liveFile());
  const w = worksAgainst({ base: REPORT, shown, rs, rules: STRIPER, zone: null, t: AT, now: AT });
  assert.ok(w, 'colder water scores lower by score.js band');
  assert.equal(w.items.length, 1);
  assert.equal(plainAges(w.text), 'Since the 12:30 pm rating: water now 41.2°F at Tolchester Beach (2:18 pm, 22 min ago). Grade not changed.'.replace('2:18 pm, 22 min ago', plainAges(mark('2026-12-18T19:18:00.000Z'))));
  // Warmer water (a better score) works for it: nothing extra.
  const warm = withLive(REPORT, liveFile({ alerts: [], stations: { 8573364: { readings: { water_temperature: { ok: true, at: '2026-12-18T19:18:00.000Z', value: 50, unit: '°F' } } } } }));
  assert.equal(worksAgainst({ base: REPORT, shown: warm, rs, rules: STRIPER, zone: 'ANZ531', t: AT, now: AT }), null);
  // Another station's reading never counts against this place.
  assert.equal(worksAgainst({ base: REPORT, shown, rs: { temp: { st: '8575512', mi: 2 } }, rules: STRIPER, t: AT, now: AT }), null);
  // The same reading as the rating's (no newer one): nothing.
  const same = withLive(REPORT, liveFile({ alerts: [], stations: { 8573364: { readings: { water_temperature: st(REPORT, '8573364').readings.water_temperature } } } }));
  assert.equal(worksAgainst({ base: REPORT, shown: same, rs, rules: STRIPER, zone: 'ANZ531', t: AT, now: AT }), null);
  // No light file: nothing.
  assert.equal(worksAgainst({ base: REPORT, shown: REPORT, rs, rules: STRIPER, t: AT, now: AT }), null);
});

test('works against: a warning in the light file that was not in the report now covers the place', () => {
  const shown = withLive(REPORT, liveFile({ stations: {} }));
  const w = worksAgainst({ base: REPORT, shown, rs, rules: STRIPER, zone: 'ANZ531', t: AT, now: AT });
  assert.deepEqual(w.items, ['Gale Warning now in force until Sat 6 am']);
  assert.equal(w.text, 'Since the 12:30 pm rating: Gale Warning now in force until Sat 6 am. Grade not changed.');
  // Elsewhere: nothing. A warning already in the report: nothing.
  assert.equal(worksAgainst({ base: REPORT, shown, rs, rules: STRIPER, zone: 'ANZ542', t: AT, now: AT }), null);
  const sca = REPORT.alerts.find(a => a.zones?.includes('ANZ531'));
  const again = withLive(REPORT, liveFile({ stations: {}, alerts: [sca] }));
  assert.equal(worksAgainst({ base: REPORT, shown: again, rs, rules: STRIPER, zone: 'ANZ531', t: AT, now: AT }), null);
  // The light job could not read warnings: the report's are shown, nothing new.
  const unread = withLive(REPORT, liveFile({ stations: {}, alerts: null }));
  assert.equal(worksAgainst({ base: REPORT, shown: unread, rs, rules: STRIPER, zone: 'ANZ531', t: AT, now: AT }), null);
});

test('a slow light file never holds up the page: with a timeout it counts as missing', async () => {
  const hang = () => new Promise(() => {});
  const t0 = Date.now();
  assert.equal(await loadLive('data/live.json', REPORT, hang, { timeout: 50 }), null);
  assert.ok(Date.now() - t0 < 1000);
  const quick = async () => ({ ok: true, headers: { get: () => null }, json: async () => liveFile() });
  assert.deepEqual(await loadLive('data/live.json', REPORT, quick, { timeout: 1000 }), liveFile(), 'one in time is used');
  assert.ok(LIVE_WAIT > 0 && LIVE_WAIT <= 5000);
});

test('oxygen and clarity: a newer reading empties the line, but the station still reports', () => {
  // A report whose Annapolis buoy (44063) has dissolved oxygen at 11 am.
  const rep = structuredClone(REPORT);
  const mid = rep.regions.find(r => r.stations.some(s => s.id === '44063'));
  const buoy = mid.stations.find(s => s.id === '44063');
  buoy.readings.oxygen = { ok: true, at: '2026-12-18T16:00:00.000Z', value: 9.1, unit: 'mg/L' };
  mid.lines.oxygen = 'Dissolved oxygen 9.1 mg/L at Annapolis buoy, 11:00 am';
  const shown = withLive(rep, liveFile({ stations: { 44063: { readings: { oxygen: { ok: true, at: '2026-12-18T19:00:00.000Z', value: 8.7, unit: 'mg/L' } } } } }));
  const m = shown.regions.find(r => r.id === mid.id);
  assert.equal(m.lines.oxygen, null, 'the line named the older value');
  assert.equal(m.stations.find(s => s.id === '44063').readings.oxygen.value, 8.7, 'the station reports the newer one');
  // app.js waterParts decides "no NOAA buoy is reporting" from the stations
  // too (checked in the browser: tests/live.browser.mjs).
});

// The seasonal rule (rules' seasonal_temp: in the cool months, warmer water
// than most of the Bay is better), by the same scoring code.
const RATINGS = gz('striped-bass.json.gz');
const PLACES = JSON.parse(fs.readFileSync(path.join(ROOT, 'site/map/places.json'), 'utf8'));
test('works against: the seasonal water rule, by the same scoring code', () => {
  const spot = PLACES.spots.find(x => x.id === 'ninefoot-knoll-shoal');
  const rsA = RATINGS.spots.find(x => x.id === spot.id); // rated on Annapolis (8575512), 49.1°F
  assert.equal(rsA.temp.st, '8575512');
  const seasonal = { spot, ratings: RATINGS, day: '2026-12-18' };
  // Annapolis' own reading unchanged, but newer, warmer readings elsewhere
  // lift the Bay's middle: Annapolis is now colder than most of the Bay.
  const warmer = {};
  for (const id of ['8573364', '8571892', '44063', '8571421', '8594900', '8635027']) warmer[id] = { readings: { water_temperature: { ok: true, at: '2026-12-18T19:18:00.000Z', value: 60, unit: '°F' } } };
  const shown = withLive(REPORT, liveFile({ alerts: [], stations: warmer }));
  const w = worksAgainst({ base: REPORT, shown, rs: rsA, rules: STRIPER, t: AT, now: AT, seasonal });
  assert.ok(w, 'the seasonal factor scores lower');
  assert.equal(w.items.length, 1);
  // Annapolis' own 12:24 pm reading, marked so the page shows its age; the
  // words are compared with the mark, not today's date ("Fri Dec 18, ..."
  // once the day is a week behind).
  assert.equal(w.items[0], `water at Annapolis (49.1°F, ${mark('2026-12-18T17:24:00.000Z')}) now colder than most of the Bay`);
  // Without the seasonal option: as before (the temperature band alone).
  assert.equal(worksAgainst({ base: REPORT, shown, rs: rsA, rules: STRIPER, t: AT, now: AT }), null);
  // A newer, colder Annapolis reading: one item, the band and the seasonal rule together.
  const cold = withLive(REPORT, liveFile({ alerts: [], stations: { 8575512: { readings: { water_temperature: { ok: true, at: '2026-12-18T19:24:00.000Z', value: 41.0, unit: '°F' } } } } }));
  const c = worksAgainst({ base: REPORT, shown: cold, rs: rsA, rules: STRIPER, t: AT, now: AT, seasonal });
  assert.deepEqual(c.items.map(plainAges), [`water now 41.0°F at Annapolis (${plainAges(mark('2026-12-18T19:24:00.000Z'))}), colder than most of the Bay`]);
  // Warmer at Annapolis (better on both): nothing.
  const warm = withLive(REPORT, liveFile({ alerts: [], stations: { 8575512: { readings: { water_temperature: { ok: true, at: '2026-12-18T19:24:00.000Z', value: 51.5, unit: '°F' } } } } }));
  assert.equal(worksAgainst({ base: REPORT, shown: warm, rs: rsA, rules: STRIPER, t: AT, now: AT, seasonal }), null);
});
