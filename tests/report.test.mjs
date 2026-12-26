// The Bay report against real answers recorded from the sources at 04:51 UTC
// on 13 Dec 2026, and against changed copies of them for each failure case:
// a buoy offline, a source timing out, a stale reading, an advisory in force,
// a no-targeting closure, a day the calendar does not cover, and no data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { build } from '../src/report.mjs';
import { caption, hashtags } from '../src/caption.mjs';
import { cardSvg } from '../src/card.mjs';
import { sunTimes, moon } from '../src/sun.mjs';
import { NEVER, ROCKFISH, FOOTER } from '../src/words.mjs';
import { runDay } from '../src/run.mjs';
import { plan } from '../src/sources.mjs';
import { mdDate, mdMidnight, fmtTime } from '../src/time.mjs';
import { loadGroup } from '../src/groups.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Maryland's configuration as the update reads it: config/stations.json
// plus each part of the Bay's agency (the Tidal Potomac's is PRFC, D8).
const config = loadGroup(ROOT, 'md').config;
const RAW = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'tests/fixtures/2026-12-13T0451Z-raw.json.gz'))));
const NOW = new Date('2026-12-13T04:51:32Z');
const EMPTY = { periods: [] };
const raw = () => structuredClone(RAW);
const make = (o = {}) => build({ raw: o.raw || raw(), config, calendar: o.calendar || EMPTY, now: o.now || NOW, previous: o.previous || null });
const region = (r, id) => r.regions.find(x => x.id === id);
const allText = r => [caption(r), ...r.regions.flatMap(g => Object.values(g.lines).filter(Boolean)), cardSvg(r)].join('\n');

test('every number is the source\'s own, with its station and time', () => {
  const r = make();
  const mid = region(r, 'middle');
  const ann = mid.stations.find(s => s.id === '8575512');
  assert.equal(ann.readings.water_temperature.value, 50.2);
  assert.equal(ann.readings.water_temperature.at, '2026-12-13T04:42:00.000Z');
  assert.equal(ann.link, 'https://tidesandcurrents.noaa.gov/stationhome.html?id=8575512');
  assert.equal(mid.lines.water, 'Water 50.2°F at Annapolis, 11:42 pm');
  assert.equal(mid.lines.wind, 'Wind SSE 2.9 kn, gusts 6.0 kn at Annapolis, 11:42 pm');
  assert.equal(mid.lines.tide, 'Tides at Annapolis: high 7:35 pm');
  // The month of hourly readings gives the trend; the report says by how much.
  assert.match(mid.lines.week, /^\d+° (colder|warmer) than a week ago$|^about the same/);
});

test('the Upper Bay leads with open-Bay water and shows Baltimore\'s difference, not hides it', () => {
  const r = make();
  const up = region(r, 'upper');
  assert.equal(up.lines.water.startsWith('Water 48.0°F at Tolchester Beach'), true);
  const balt = up.stations.find(s => s.id === '8574680').readings.water_temperature;
  assert.equal(balt.ok, true);
  assert.equal(balt.value, 60.8);
  assert.match(balt.disagrees, /differs from Tolchester Beach by 12\.8 °F; both shown as reported/);
  assert.match(up.lines.water, /differs from Baltimore by 12\.8 °F/);
});

test('a value flagged by NOAA\'s own check is not shown; a routine outlier count is not a flag', () => {
  // Water level flags are O,F,R,L. O counts one-second samples outside the
  // 3-sigma band (a 1 is routine); F, R or L set means the value is suspect.
  const withFlag = f => { const x = raw(); const k = 'coops:8575512:water_level'; const d = JSON.parse(x[k].body); d.data[0].f = f; x[k] = { ...x[k], body: JSON.stringify(d) }; return x; };
  const lvl = f => region(make({ raw: withFlag(f) }), 'middle').stations.find(s => s.id === '8575512').readings.water_level;
  assert.equal(lvl('1,0,0,0').ok, true, 'an outlier count of 1 is not a flag');
  assert.equal(lvl('0,0,0,0').ok, true);
  for (const f of ['0,1,0,0', '0,0,1,0', '0,0,0,1']) {
    const v = lvl(f);
    assert.equal(v.ok, false, f);
    assert.equal(v.why, 'marked as suspect by the source');
    assert.match(v.text, /^not reporting/);
  }
  // Other products' flags (max, min, rate of change) are each pass or fail.
  const x = raw(); const k = 'coops:8575512:water_temperature'; const d = JSON.parse(x[k].body); d.data[0].f = '1,0,0'; x[k] = { ...x[k], body: JSON.stringify(d) };
  assert.equal(region(make({ raw: x }), 'middle').stations.find(s => s.id === '8575512').readings.water_temperature.ok, false);
});

test('an advisory in force goes at the top, in the Weather Service\'s own headline, with a link', () => {
  const r = make();
  assert.equal(r.alerts.length, 1);
  assert.equal(r.alerts[0].event, 'Gale Watch');
  assert.match(r.alerts[0].headline, /^Gale Watch issued December 12 at 8:58PM EST/);
  assert.match(r.alerts[0].link, /^https:\/\/forecast\.weather\.gov\/shmrn\.php\?mz=anz5\d\d$/);
  const cap = caption(r).split('\n');
  assert.equal(cap[1], `⚠️ ${r.alerts[0].headline}`, 'right under the title');
  assert.match(cardSvg(r), /Gale Watch in effect/);
});

test('the caption prints each warning headline once, in the order the Weather Service sent them', () => {
  // As on 26 Dec 2026: the Weather Service sends one alert per area, and six
  // areas' Gale Watch alerts all carried the same headline.
  const r = make();
  const gale = r.alerts[0];
  const sca = { ...gale, id: 'sca-1', event: 'Small Craft Advisory', headline: 'Small Craft Advisory issued December 12 at 9:10PM EST until December 13 at 6:00AM EST by NWS Baltimore MD/Washington DC' };
  const zones = ['ANZ530', 'ANZ531', 'ANZ532', 'ANZ533', 'ANZ534', 'ANZ537'];
  // The Small Craft Advisory comes first, so a caption that sorted the
  // headlines would put them the wrong way round.
  r.alerts = [
    sca,
    ...zones.slice(0, 3).map((z, i) => ({ ...gale, id: `gale-${i}`, area: z, regions: [z] })),
    { ...sca, id: 'sca-2', area: 'ANZ535', regions: ['ANZ535'] },
    ...zones.slice(3).map((z, i) => ({ ...gale, id: `gale-${i + 3}`, area: z, regions: [z] })),
    { ...sca, id: 'sca-3', messageType: 'Cancel', headline: 'The Small Craft Advisory has been cancelled.' },
  ];
  const cap = caption(r).split('\n');
  assert.deepEqual(cap.slice(1, 4), [`⚠️ ${sca.headline}`, `⚠️ ${gale.headline}`, ''], 'each headline once, in the order sent, no cancellation');
  assert.equal(cap.filter(l => l.startsWith('⚠️')).length, 2);
  // Nothing else in the caption changes.
  const one = make();
  one.alerts = [sca, gale];
  assert.equal(caption(r), caption(one));
});

test('no advisories in force: none shown, and the post can still go', () => {
  const x = raw();
  x['nws:alerts'].body = JSON.stringify({ type: 'FeatureCollection', features: [] });
  const r = make({ raw: x });
  assert.deepEqual(r.alerts, []);
  assert.equal(r.post.skip, false);
  assert.doesNotMatch(caption(r), /⚠️/);
});

test('a buoy offline: its readings say not reporting, the rest of the region carries on', () => {
  const x = raw();
  x['ndbc:TPLM2'] = { ...x['ndbc:TPLM2'], status: 404, body: 'Not Found' };
  const r = make({ raw: x });
  const tp = region(r, 'middle').stations.find(s => s.id === 'TPLM2');
  assert.equal(tp.readings.wind.ok, false);
  assert.equal(tp.readings.wind.why, 'answered 404');
  assert.equal(region(r, 'middle').lines.water, 'Water 50.2°F at Annapolis, 11:42 pm');
  assert.ok(r.health.find(h => h.name === 'NOAA buoys (NDBC)').failed >= 3);
});

test('a source timing out: not reporting, with the last good time from yesterday\'s report', () => {
  const x = raw();
  for (const k of Object.keys(x)) if (k.startsWith('coops:8575512:')) x[k] = { key: k, url: x[k].url, status: 0, error: 'timed out', fetched_at: x[k].fetched_at };
  const previous = { last_good: { '8575512:water_temperature': '2026-12-12T09:42:00.000Z' } };
  const r = make({ raw: x, previous });
  const ann = region(r, 'middle').stations.find(s => s.id === '8575512');
  assert.equal(ann.readings.water_temperature.ok, false);
  assert.equal(ann.readings.water_temperature.why, 'timed out');
  assert.equal(ann.readings.water_temperature.text, 'not reporting since Sat 12 Dec, 4:42 am');
  // The region falls to the next reporting station; Annapolis's value is not carried forward.
  assert.equal(region(r, 'middle').lines.water.startsWith('Water 50.2°F'), false);
  assert.match(region(r, 'middle').lines.water, /at Cambridge/);
  assert.equal(r.last_good['8575512:water_temperature'], '2026-12-12T09:42:00.000Z', 'kept for tomorrow');
});

test('a stale reading: older than its limit, shown as not reporting since its own time', () => {
  const later = new Date(NOW.getTime() + 4 * 3600000); // water temperature allows 3 hours
  const r = make({ now: later });
  const mid = region(r, 'middle');
  const ann = mid.stations.find(s => s.id === '8575512');
  assert.equal(ann.readings.water_temperature.ok, false);
  assert.match(ann.readings.water_temperature.why, /hours old/);
  assert.equal(ann.readings.water_temperature.text, 'not reporting since Sat 12 Dec, 11:42 pm');
  assert.match(mid.lines.water, /^Water temperature: not reporting since/);
});

test('an out-of-range value is not shown', () => {
  const x = raw();
  const b = JSON.parse(x['coops:8575512:water_temperature'].body);
  b.data[0].v = '120.0';
  x['coops:8575512:water_temperature'].body = JSON.stringify(b);
  const ann = region(make({ raw: x }), 'middle').stations.find(s => s.id === '8575512');
  assert.equal(ann.readings.water_temperature.ok, false);
  assert.match(ann.readings.water_temperature.why, /outside the believable range/);
});

test('a day the calendar does not cover: "check Maryland DNR" (PRFC on the Potomac) and a flag for the owners', () => {
  const r = make();
  for (const g of r.regions.filter(x => x.id !== 'potomac')) assert.equal(g.season.line, 'Striped bass: check Maryland DNR\u2019s current rules.');
  // D8 (owners, 17 Dec 2026): the Potomac main stem is PRFC's. Until then this said "check Maryland DNR" with DNR's link.
  assert.equal(region(r, 'potomac').season.line, 'Striped bass: check PRFC\u2019s current rules.');
  assert.equal(region(r, 'potomac').season.link, 'https://prfc.us/fishing_potomac.html');
  assert.deepEqual(r.season.flags, ['The season calendar has no entry covering 2026-12-12.']);
  assert.equal(r.season.calendar_stale, true, 'never checked yet');
  assert.match(caption(r), /Upper Bay and Baltimore: Striped bass: check Maryland DNR\u2019s current rules\./);
  assert.match(caption(r), /Tidal Potomac: Striped bass: check PRFC\u2019s current rules\./);
});

test('entries that disagree are treated as not covered', () => {
  const calendar = { checked_at: '2026-12-10T10:00:00-05:00', periods: [
    { from: '2026-12-01', to: '2026-12-31', status: 'open' },
    { from: '2026-12-10', to: '2026-12-15', status: 'no-targeting' }] };
  const r = make({ calendar });
  assert.equal(region(r, 'upper').season.status, 'unknown');
  assert.match(r.season.flags[0], /entries that disagree/);
});

test('a no-targeting closure: the season line, and no rockfish word, picture or hashtag anywhere else', () => {
  const calendar = { checked_at: '2026-12-10T10:00:00-05:00', checked_by: 'Corey', periods: [
    { from: '2026-12-01', to: '2026-12-31', status: 'no-targeting', source: 'https://dnr.maryland.gov/fisheries/Pages/sb_reg_maps.aspx' },
    // The Potomac follows PRFC (D8): closed there too, so every season line is the closure's.
    { from: '2026-12-01', to: '2026-12-31', status: 'no-targeting', agency: 'prfc' }] };
  const r = make({ calendar });
  assert.equal(r.season.no_targeting, true);
  const cap = caption(r);
  assert.match(cap, /Striped bass: no targeting allowed\./);
  assert.ok(!hashtags(r).some(t => ROCKFISH.some(re => re.test(t))));
  const withoutSeason = cap.replaceAll('Striped bass: no targeting allowed.', '');
  for (const re of ROCKFISH) assert.doesNotMatch(withoutSeason, re);
  const svg = cardSvg(r).replaceAll('Striped bass: no targeting allowed.', '');
  for (const re of ROCKFISH) assert.doesNotMatch(svg, re);
});

test('open season everywhere is the only time the rockfish hashtag appears; at most five hashtags', () => {
  // Open everywhere: Maryland DNR's parts of the Bay and PRFC's Potomac (D8).
  const open = { checked_at: '2026-12-10T10:00:00-05:00', periods: [{ from: '2026-12-01', to: '2026-12-31', status: 'open' }, { from: '2026-12-01', to: '2026-12-31', status: 'open', agency: 'prfc' }] };
  assert.ok(!hashtags(make({ calendar: { periods: [open.periods[0]] } })).includes('#Rockfish'), 'not while the Potomac has no PRFC entry');
  assert.ok(hashtags(make({ calendar: open })).includes('#Rockfish'));
  const cr = { checked_at: '2026-12-10T10:00:00-05:00', periods: [{ from: '2026-12-01', to: '2026-12-31', status: 'catch-and-release' }] };
  assert.ok(!hashtags(make({ calendar: cr })).includes('#Rockfish'));
  assert.ok(hashtags(make({ calendar: open })).length <= 5);
  const tags = caption(make({ calendar: open })).match(/#\w+/g);
  assert.ok(tags.length <= 5);
});

test('a region can have its own season entry', () => {
  const calendar = { checked_at: '2026-12-10T10:00:00-05:00', periods: [{ from: '2026-12-01', to: '2026-12-31', status: 'catch-and-release', regions: ['upper', 'middle', 'lower'] }] };
  const r = make({ calendar });
  assert.equal(region(r, 'middle').season.status, 'catch-and-release');
  assert.equal(region(r, 'potomac').season.status, 'unknown');
});

test('a day with no data at all: nothing invented, every line not reporting, no post', () => {
  const x = raw();
  for (const k of Object.keys(x)) x[k] = { key: k, url: x[k].url, status: 0, error: 'timed out', fetched_at: x[k].fetched_at };
  const r = make({ raw: x });
  assert.equal(r.alerts, null);
  assert.equal(r.post.skip, true);
  assert.deepEqual(r.post.reasons, ['the Weather Service advisories could not be read', 'fewer than three regions have a tide prediction', 'fewer than three regions have a water temperature']);
  for (const g of r.regions) {
    assert.match(g.lines.water, /not reporting/);
    assert.match(g.lines.tide, /not reporting/);
    assert.match(g.lines.wind, /not reporting/);
    assert.equal(g.forecast.ok, false);
  }
  assert.doesNotMatch(allText(r), /\d+\.\d°F/, 'no temperature shown');
  assert.match(caption(r), /advisories could not be read/);
});

test('the skip rule: two regions missing water temperature means no post', () => {
  const x = raw();
  for (const k of Object.keys(x)) if (/water_temperature/.test(k) && /(8574680|8573364|8575512|8571892)/.test(k)) x[k] = { ...x[k], status: 500, body: '' };
  x['ndbc:TPLM2'] = { ...x['ndbc:TPLM2'], status: 500, body: '' };
  const r = make({ raw: x });
  assert.equal(r.post.skip, true);
  assert.deepEqual(r.post.reasons, ['fewer than three regions have a water temperature']);
});

test('nothing published says safe, predicts fishing, or leaves out the warning line', () => {
  const r = make();
  const text = [caption(r), ...r.regions.flatMap(g => Object.values(g.lines).filter(Boolean))].join('\n');
  for (const re of NEVER) assert.doesNotMatch(text, re);
  assert.match(caption(r), new RegExp(FOOTER.replace('.', '\\.')));
  assert.match(cardSvg(r), /Not for navigation\. Check the official marine forecast before you go\./);
});

test('sunrise and sunset within two minutes of an independent library (astral 3.2)', () => {
  const near = (d, hhmmss) => {
    const [h, m, s] = hhmmss.split(':').map(Number);
    const local = new Date(d.getTime() - 5 * 3600000); // EST
    return Math.abs((local.getUTCHours() * 3600 + local.getUTCMinutes() * 60 + local.getUTCSeconds()) - (h * 3600 + m * 60 + s)) <= 120;
  };
  const a = sunTimes('2026-12-13', 38.9839, -76.48);
  assert.ok(near(a.rise, '07:16:27') && near(a.set, '16:43:50'), `${a.rise.toISOString()} ${a.set.toISOString()}`);
  const b = sunTimes("2026-06-21", 39.2667, -76.5783); // summer time: UTC−4, one hour later than EST
  assert.ok(near(new Date(b.rise.getTime() + 3600000), '05:40:18') && near(new Date(b.set.getTime() + 3600000), '20:36:02'));
  const c = sunTimes('2027-03-20', 38.8733, -77.0217);
  assert.ok(near(new Date(c.rise.getTime() + 3600000), '07:12:02') && near(new Date(c.set.getTime() + 3600000), '19:19:39'));
});

test('moon phase within a day of an independent library (astral 3.2)', () => {
  for (const [d, astral] of [['2026-12-13', 3.77], ['2026-12-24', 14.34], ['2027-01-03', 24.38], ['2027-01-18', 9.6]]) {
    const ours = moon(new Date(`${d}T00:00:00Z`)).age / 29.530588853;
    const theirs = astral / 28;
    const gap = Math.min(Math.abs(ours - theirs), 1 - Math.abs(ours - theirs));
    assert.ok(gap < 1 / 29.5 * 1.2, `${d}: ours ${ours.toFixed(3)} astral ${theirs.toFixed(3)}`);
  }
  assert.equal(moon(new Date('2026-12-24T12:00:00Z')).name, 'Full moon');
});

test('Maryland time: the day changes at Maryland midnight, and summer time is handled', () => {
  assert.equal(mdDate(new Date('2026-12-13T04:59:00Z')), '2026-12-12');
  assert.equal(mdDate(new Date('2026-12-13T05:00:00Z')), '2026-12-13');
  assert.equal(mdMidnight('2026-07-04').toISOString(), '2026-07-04T04:00:00.000Z');
  assert.equal(fmtTime(new Date('2026-07-04T16:05:00Z')), '12:05 pm');
});

test('the run plan asks every source with GMT times and the Weather Service with all Maryland zones', () => {
  const p = plan(config, NOW);
  assert.ok(p.every(r => !r.url.includes('coops') || r.url.includes('time_zone=gmt')));
  const al = p.find(r => r.key === 'nws:alerts').url;
  for (const z of ['ANZ530', 'ANZ531', 'ANZ532', 'ANZ533', 'ANZ534', 'ANZ535', 'ANZ536', 'ANZ537', 'ANZ538', 'ANZ539', 'ANZ540', 'ANZ541', 'ANZ542', 'ANZ543']) assert.ok(al.includes(z), z);
});

test('the archive: a day is written once and never overwritten', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bay-'));
  for (const d of ['config', 'season', 'fonts']) fs.cpSync(path.join(ROOT, d), path.join(root, d), { recursive: true });
  const first = await runDay({ root, raw: raw(), now: NOW });
  const dir = path.join(root, 'archive/2026/12/12');
  assert.equal(first.dir, dir);
  for (const f of ['raw.json.gz', 'report.json', 'caption.txt', 'card.svg', 'card.png']) assert.ok(fs.existsSync(path.join(dir, f)), f);
  const report = JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8'));
  assert.equal(report.regions[1].stations[0].readings.water_temperature.series, undefined, 'the month of readings stays in the raw answers');
  assert.match(report.card.fingerprint, /^[0-9a-f]{64}$/);
  const before = fs.readFileSync(path.join(dir, 'report.json'));
  const second = await runDay({ root, raw: raw(), now: new Date(NOW.getTime() + 5 * 60000) }); // same Maryland day
  assert.equal(second.already, true);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'report.json')), before);
  // The PNG is a real 1080 × 1350 image.
  const png = fs.readFileSync(path.join(dir, 'card.png'));
  assert.equal(png.readUInt32BE(16), 1080);
  assert.equal(png.readUInt32BE(20), 1350);
});

// A second recording, taken at 12:49 am on 13 Dec 2026 after the NOAA buoys
// were added. Nothing on the card or caption goes out of date in the morning.
const RAW2 = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'tests/fixtures/2026-12-13T0549Z-raw.json.gz'))));
const NOW2 = new Date('2026-12-13T05:49:06Z');
const make2 = (o = {}) => build({ raw: o.raw || structuredClone(RAW2), config, calendar: o.calendar || EMPTY, now: NOW2 });

test('the card and caption show the whole day\'s tides and the forecast wind, not the state at run time', () => {
  const r = make2();
  const mid = region(r, 'middle');
  assert.equal(mid.lines.tide, 'Tides at Annapolis: low 2:08 am, high 7:21 am, low 1:26 pm, high 8:13 pm');
  assert.equal(mid.lines.forecast_wind, 'Forecast (Sun): S winds 10 to 15 kt with gusts to 20 kt.');
  const cap = caption(r), svg = cardSvg(r);
  // (An advisory keeps its own end time, in the Weather Service's words.)
  assert.doesNotMatch(cap + svg, /Rising|Falling/);
  for (const g of r.regions) assert.doesNotMatch(g.lines.tide + (g.lines.forecast_wind || ''), /until/);
  assert.match(svg, /High 7:21 am, 8:13 pm/);
  assert.match(svg, /Low 2:08 am, 1:26 pm/);
  // The forecast sentence is the Weather Service's own, word for word.
  const fc = mid.forecast.periods.map(p => p.text).join(' ');
  assert.ok(fc.includes('S winds 10 to 15 kt with gusts to 20 kt.'));
  // The water temperature prints its station and time.
  assert.match(svg, /water at Annapolis, 12:42 am/);
});

test('NOAA buoys add waves and salinity; buoys pulled for winter say not reporting and are not counted as a failure', () => {
  const r = make2();
  const mid = region(r, 'middle');
  assert.equal(mid.lines.waves, 'Waves 1.3 ft at Annapolis buoy, 12:12 am (converted from metres)');
  assert.equal(mid.lines.salinity, 'Salinity 12.6 PSU at Annapolis buoy, 12:24 am');
  const ann = mid.stations.find(s => s.id === '44063');
  assert.equal(ann.readings.waves.ok, true);
  assert.equal(ann.readings.oxygen.ok, false);      // the column is there but empty
  assert.equal(ann.readings.turbidity.ok, false);
  assert.equal(mid.lines.oxygen, null);
  const pat = region(r, 'upper').stations.find(s => s.id === '44043');
  assert.equal(pat.readings.water_temperature.ok, false);
  assert.equal(r.optional_buoys.find(b => b.id === '44043').reporting.length, 0);
  const ndbc = r.health.find(h => h.name === 'NOAA buoys (NDBC)');
  assert.ok(!ndbc.notes.some(n => /Patapsco|Susquehanna|Upper Potomac/.test(n)));
  // The same buoy in two regions is fetched once and shown the same.
  const keys = plan(config, NOW2).map(q => q.key);
  assert.equal(keys.filter(k => k === 'ndbc:44042').length, 1);
  assert.equal(region(r, 'lower').lines.waves, region(r, 'potomac').lines.waves);
  // Nothing is averaged: each line names one buoy.
  assert.match(region(r, 'lower').lines.waves, /^Waves 1\.0 ft at Potomac buoy \(river mouth\), 12:12 am/);
});

test('no address is printed until the owners\' page on nvrbaits.com is open', () => {
  const r = make2();
  assert.doesNotMatch(caption(r) + cardSvg(r), /github\.io|Full report and sources/);
  const addr = 'nvrbaits.com/pages/bay-report';
  assert.match(caption(r, { address: addr }), /Full report and sources: nvrbaits\.com\/pages\/bay-report/);
  assert.match(cardSvg(r, { address: addr }), /nvrbaits\.com\/pages\/bay-report/);
});

test('the season calendar needs a check when it is empty or more than 60 days old', () => {
  const cal = (days, periods = [{ from: '2026-01-01', to: '2026-12-31', status: 'open' }]) => ({ checked_by: 'Corey', checked_at: new Date(NOW2 - days * 86400000).toISOString(), periods });
  assert.equal(make2({ calendar: cal(59) }).season.calendar_stale, false);
  assert.equal(make2({ calendar: cal(61) }).season.calendar_stale, true);
  const e = make2({ calendar: cal(1, []) }).season;
  assert.equal(e.calendar_stale, true);
  assert.equal(e.calendar_empty, true);
});
