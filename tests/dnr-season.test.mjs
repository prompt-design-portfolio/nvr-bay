// The striped bass calendar read from Maryland DNR's regulations page, saved
// as it was on 14 Dec 2026, and changed copies of it for the failure cases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDnr, merge, AUTO_BY, DNR_PAGE } from '../src/dnr-season.mjs';
import { seasonFor, calendarAge, calendarAgeByAgency, autoReadFlag, LINES, linesFor } from '../src/season.mjs';

const HTML = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'dnr-sb-reg-maps-2026-12-14.html'), 'utf8');
const NOW = new Date('2026-12-14T15:00:00Z');
const LINKS = { dnr_regulations: DNR_PAGE };

test('DNR\'s 2026 page: only the whole-Bay periods, Upper Bay only where the Flats agree', () => {
  const p = parseDnr(HTML);
  assert.equal(p.error, undefined);
  assert.equal(p.year, 2026);
  const all = ['upper', 'middle', 'lower'];
  assert.deepEqual(p.periods, [
    { from: '2026-01-01', to: '2026-02-28', status: 'catch-and-release', regions: all },
    { from: '2026-06-01', to: '2026-07-31', status: 'open', regions: all },
    { from: '2026-08-01', to: '2026-08-31', status: 'no-targeting', regions: all },
    { from: '2026-09-01', to: '2026-12-05', status: 'open', regions: all },
    { from: '2026-12-06', to: '2026-12-31', status: 'catch-and-release', regions: all },
  ]);
});

test('today (14 Dec 2026) reads catch and release in the Maryland Bay; the Potomac and spring stay "check DNR"', () => {
  const { calendar } = merge({ periods: [] }, parseDnr(HTML), NOW);
  for (const r of ['upper', 'middle', 'lower']) assert.equal(seasonFor(calendar, '2026-12-14', r, LINKS).status, 'catch-and-release');
  assert.equal(seasonFor(calendar, '2026-12-14', 'potomac', LINKS).status, 'unknown', 'the Potomac mainstem is PRFC’s');
  // D8 (owners, 17 Dec 2026): the Potomac follows PRFC, so DNR's periods never cover it and its line names PRFC.
  const pot = seasonFor(calendar, '2026-12-14', 'potomac', LINKS, 'prfc');
  assert.deepEqual([pot.status, pot.line, pot.link], ['unknown', 'Striped bass: check PRFC\u2019s current rules.', 'https://prfc.us/fishing_potomac.html']);
  assert.equal(seasonFor(calendar, '2026-04-15', 'middle', LINKS).status, 'unknown', 'spring rules vary by area, so not filled in');
  assert.equal(seasonFor(calendar, '2026-08-10', 'lower', LINKS).status, 'no-targeting');
  assert.equal(calendar.auto.ok, true);
  assert.equal(calendar.checked_by, undefined, 'the owners\u2019 own check stamp is never written by the robot');
  assert.ok(calendar.periods.every(p => p.auto && p.source === DNR_PAGE));
});

test('an owner’s own period is kept; a disagreeing one makes the day "check DNR"', () => {
  const own = { from: '2026-12-10', to: '2026-12-20', status: 'open', regions: ['lower'], added_by: 'Corey' };
  const { calendar } = merge({ periods: [own] }, parseDnr(HTML), NOW);
  assert.ok(calendar.periods.some(p => p.added_by === 'Corey'));
  assert.equal(seasonFor(calendar, '2026-12-14', 'lower', LINKS).status, 'unknown');
  assert.equal(seasonFor(calendar, '2026-12-14', 'middle', LINKS).status, 'catch-and-release');
});

test('a second read with nothing new changes nothing; earlier years are kept', () => {
  const first = merge({ periods: [{ from: '2025-12-06', to: '2025-12-31', status: 'catch-and-release', auto: true }] }, parseDnr(HTML), NOW).calendar;
  const again = merge(first, parseDnr(HTML), new Date('2026-12-15T15:00:00Z'));
  assert.equal(again.changed, false);
  assert.ok(again.calendar.periods.some(p => p.from === '2025-12-06'), 'last year kept');
  assert.equal(again.calendar.periods.find(p => p.from === '2026-12-06').added_at, first.periods.find(p => p.from === '2026-12-06').added_at);
});

test('a changed or broken page leaves the calendar as it was, and says why', () => {
  const before = { periods: [{ from: '2026-12-06', to: '2026-12-31', status: 'catch-and-release', auto: true }] };
  for (const [html, why] of [
    ['', /did not send its striped bass page/],
    [HTML.replace(/STRIPED BASS REGULATIONS/gi, 'FISHING RULES'), /year/],
    [HTML.replace('Susquehanna Flats, Lower Susquehanna River, and Northeast River', 'Upper Bay'), /tables/],
    [HTML.replace(/SEPT\. 1–DEC\. 5/, 'SEPT. 1–DEC. 7'), /gap or overlap/],
    [HTML.replace(/FEB\. 28/, 'FEB. 30'), /could not be read/],
  ]) {
    const p = parseDnr(html);
    assert.match(p.error || '', why);
    const out = merge(before, p, NOW);
    assert.equal(out.changed, false);
    assert.deepEqual(out.calendar.periods, before.periods);
    assert.equal(out.calendar.auto.ok, false);
  }
});

test('a row that is not for all areas is never taken, even with a status word in it', () => {
  const html = HTML.replace('All areas open.<', 'Most areas open.<'); // the first is the main table's June-July row
  assert.notEqual(html, HTML);
  const p = parseDnr(html);
  assert.ok(!p.periods.some(x => x.from === '2026-06-01'));
});

// The cases an independent check used to try to break it (14 Dec 2026).
const once = (s, a, b) => { const n = s.replace(a, b); assert.notEqual(n, s, `fixture edit did not apply: ${a}`); return n; };
const FLATS = 'Susquehanna Flats, Lower Susquehanna River, and Northeast River';

test('a whole-Bay row that names an exception is never taken', () => {
  const june = parseDnr(once(HTML, '<strong>All areas open.</strong>', '<strong>All areas open. EXCEPT&#58; Choptank River and Patuxent River closed to striped bass fishing.</strong>'));
  assert.ok(!june.periods.some(p => p.from === '2026-06-01'));
  const dec = HTML.lastIndexOf('DEC. 6–DEC. 31', HTML.indexOf(FLATS));
  const h = HTML.slice(0, dec) + HTML.slice(dec).replace('All areas open to catch and release fishing only.', 'All areas open to catch and release fishing only, except the Upper Bay spawning area and spawning rivers, which are closed.');
  const p = parseDnr(h);
  assert.ok(!p.periods.some(x => x.from === '2026-12-06'), 'the December row is left out');
});

test('an overlapping Flats row, or a third table read into the Flats, refuses the page', () => {
  const f = HTML.indexOf('DEC. 6–DEC. 31', HTML.indexOf(FLATS)), end = HTML.indexOf('</table>', f);
  const extra = '<tr><th>DEC. 10–DEC. 31</th><td>All waters upstream of a line from Abbey Point to Worton Point closed to striped bass fishing.</td><td>CLOSED</td><td>No targeting.</td></tr>';
  assert.match(parseDnr(HTML.slice(0, end) + extra + HTML.slice(end)).error || '', /Susquehanna Flats table has a gap or overlap/);
  const pot = HTML.indexOf('For regulations for the Potomac');
  const third = '<h2>Upper Bay Spawning Rivers</h2><table><tr><th>DEC. 6–DEC. 31</th><td>All areas open to catch and release fishing only.</td><td>No harvest.</td></tr></table>';
  assert.match(parseDnr(HTML.slice(0, pot) + third + HTML.slice(pot)).error || '', /gap or overlap/);
});

test('a page naming two years, or one that is not DNR\u2019s page, is refused', () => {
  assert.match(parseDnr(HTML.replace('2026 STRIPED BASS REGULATIONS MAPS', '2027 STRIPED BASS REGULATIONS MAPS')).error || '', /more than one year/);
  assert.match(parseDnr('<html><title>Just a moment...</title><body>Checking your browser</body></html>').error || '', /did not send its striped bass page/);
  assert.equal(parseDnr(HTML.replace('JAN. 1 – FEB. 28', 'JAN. 1 &ndash; FEB. 28')).error, undefined, 'an entity dash still reads');
});

test('a failed read reaches System status and the digest as a season flag', () => {
  const ok = merge({ periods: [] }, parseDnr(HTML), NOW).calendar;
  assert.equal(autoReadFlag(ok), null);
  const bad = merge(ok, { error: 'DNR\u2019s page answered 503.' }, new Date('2026-12-15T12:00:00Z')).calendar;
  assert.match(autoReadFlag(bad), /did not work: DNR\u2019s page answered 503/);
  assert.equal(bad.periods.length, ok.periods.length, 'the periods are kept');
  assert.equal(bad.auto.last_ok_at, ok.auto.checked_at, 'the last good read is remembered');
});

test('the owners\u2019 own check stamp stays; the 60-day rule counts the later of it and the last good read', () => {
  const cal = merge({ periods: [], checked_by: 'Corey', checked_at: '2026-12-10T18:00:00-05:00' }, parseDnr(HTML), NOW).calendar;
  assert.equal(cal.checked_by, 'Corey');
  assert.equal(cal.checked_at, '2026-12-10T18:00:00-05:00');
  const age = calendarAge(cal, NOW);
  assert.equal(age.by, 'Maryland DNR page (automatic)');
  assert.equal(age.stale, false);
  assert.equal(calendarAge({ ...cal, auto: { ...cal.auto, last_ok_at: '2026-09-01T05:00:00-04:00' }, checked_at: '2026-09-02T05:00:00-04:00' }, NOW).stale, true);
});

test('times are Maryland time, and the file is saved at most once a day unless something changed', () => {
  const first = merge({ periods: [] }, parseDnr(HTML), new Date('2026-12-15T03:35:00Z'));
  assert.equal(first.calendar.auto.checked_at, '2026-12-14T22:35:00-05:00', 'a 10:35 pm run is dated the 14th');
  assert.equal(first.write, true);
  const later = merge(first.calendar, parseDnr(HTML), new Date('2026-12-15T04:35:00Z'));
  assert.equal(later.write, false, 'the same day, nothing new');
  assert.equal(merge(first.calendar, parseDnr(HTML), new Date('2026-12-15T09:35:00Z')).write, true, 'a new Maryland day is recorded');
  assert.equal(merge(first.calendar, { error: 'x' }, new Date('2026-12-15T04:35:00Z')).write, true, 'a failure is recorded');
});

// Season by agency (owners' Stage 1 plan, 17 Dec 2026): Maryland DNR's
// wording is exactly as before; VMRC's and PRFC's periods are the owners'
// own and the automatic read never touches them.
test('Maryland DNR\u2019s wording is unchanged; other agencies are named in theirs', () => {
  assert.equal(linesFor('md-dnr'), LINES);
  assert.equal(LINES.open, 'Striped bass: open season under Maryland DNR rules.');
  assert.equal(LINES.unknown, 'Striped bass: check Maryland DNR\u2019s current rules.');
  assert.equal(linesFor('vmrc').open, 'Striped bass: open season under VMRC rules.');
  assert.equal(linesFor('prfc').open, 'Striped bass: open season under PRFC rules.');
  assert.equal(linesFor('vmrc').unknown, 'Striped bass: check VMRC\u2019s current rules.');
  assert.equal(linesFor('vmrc')['catch-and-release'], LINES['catch-and-release']);
  assert.throws(() => linesFor('nobody'), /Unknown agency/);
});

test('a period covers only its own agency\u2019s parts of the Bay; no regions means all of that agency\u2019s, never everywhere', () => {
  const cal = { periods: [
    { from: '2026-12-01', to: '2026-12-31', status: 'catch-and-release' },
    { from: '2026-12-01', to: '2026-12-31', status: 'open', agency: 'vmrc' },
    { from: '2026-12-10', to: '2026-12-31', status: 'no-targeting', agency: 'prfc', regions: ['potomac'] }] };
  assert.equal(seasonFor(cal, '2026-12-14', 'middle', LINKS).status, 'catch-and-release');
  assert.equal(seasonFor(cal, '2026-12-14', 'middle', LINKS).link, DNR_PAGE);
  const va = seasonFor(cal, '2026-12-14', 'york', LINKS, 'vmrc');
  assert.deepEqual([va.status, va.line, va.link], ['open', 'Striped bass: open season under VMRC rules.', 'https://mrc.virginia.gov/regulations/swrecfishingrules.shtm']);
  assert.equal(seasonFor(cal, '2026-12-14', 'potomac', LINKS, 'prfc').status, 'no-targeting');
  assert.equal(seasonFor(cal, '2026-12-05', 'potomac', LINKS, 'prfc').status, 'unknown', 'Maryland DNR\u2019s whole-Bay period does not reach the Potomac');
  // A period an owner gave a source link for keeps it.
  assert.equal(seasonFor({ periods: [{ from: '2026-12-01', to: '2026-12-31', status: 'open', agency: 'prfc', source: 'https://prfc.us/Commission_Orders_and_Policies.html' }] }, '2026-12-14', 'potomac', LINKS, 'prfc').link, 'https://prfc.us/Commission_Orders_and_Policies.html');
});

test('the automatic read keeps VMRC\u2019s and PRFC\u2019s periods exactly and fills only Maryland DNR\u2019s parts of the Bay', () => {
  const owners = [
    { from: '2026-05-16', to: '2026-06-15', status: 'open', agency: 'vmrc', added_by: 'Corey' },
    { from: '2026-01-01', to: '2026-05-15', status: 'catch-and-release', agency: 'prfc', regions: ['potomac'], added_by: 'James' },
    // Even one marked automatic: only Maryland DNR's automatic periods are replaced.
    { from: '2026-10-04', to: '2026-12-31', status: 'open', agency: 'vmrc', auto: true }];
  const { calendar } = merge({ periods: structuredClone(owners) }, parseDnr(HTML), NOW);
  for (const p of owners) assert.ok(calendar.periods.some(q => JSON.stringify(q) === JSON.stringify(p)), `${p.agency} ${p.from} kept`);
  const dnr = calendar.periods.filter(p => p.auto && !p.agency);
  assert.equal(dnr.length, 5);
  for (const p of dnr) assert.ok(p.regions.every(r => ['upper', 'middle', 'lower'].includes(r)));
  // The parts of the Bay given as Maryland DNR's are the only ones filled in.
  const narrow = merge({ periods: [] }, parseDnr(HTML), NOW, ['middle']).calendar;
  assert.ok(narrow.periods.every(p => JSON.stringify(p.regions) === '["middle"]'));
});

test('each agency has its own "checked" stamp; Maryland DNR\u2019s is calendarAge exactly', () => {
  const cal = merge({ periods: [], checked_by: 'Corey', checked_at: '2026-12-10T18:00:00-05:00' }, parseDnr(HTML), NOW).calendar;
  assert.deepEqual(calendarAgeByAgency(cal, NOW, 'md-dnr'), calendarAge(cal, NOW));
  assert.deepEqual(calendarAgeByAgency(cal, NOW, 'vmrc'), { checked_at: null, by: null, stale: true, empty: true });
  const withVa = { ...cal, periods: [...cal.periods, { from: '2026-10-04', to: '2026-12-31', status: 'open', agency: 'vmrc' }], checked_by_agency: { vmrc: { at: '2026-12-12T09:00:00-05:00', by: 'James' } } };
  assert.deepEqual(calendarAgeByAgency(withVa, NOW, 'vmrc'), { checked_at: '2026-12-12T09:00:00-05:00', by: 'James', stale: false, empty: false });
  assert.equal(calendarAgeByAgency(withVa, new Date('2027-03-01T12:00:00Z'), 'vmrc').stale, true, 'older than 60 days');
  assert.equal(autoReadFlag(withVa), null, 'only Maryland DNR\u2019s page is read automatically');
});
