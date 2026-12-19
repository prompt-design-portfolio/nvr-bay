// The hourly light refresh on the page (owners, 18 Dec 2026), in a real
// browser (Chromium through Playwright) at phone width, 390 x 844, with the
// clock held at 2:40 pm Maryland time on 18 Dec 2026, after the 2:30 pm
// light refresh of the 12:30 pm update the site's committed data is from.
// Run: node --test tests/live.browser.mjs
//
// The light file (data/live.json) is built by hand here and served in
// place of the job's: the header names both times; a reading more than
// 2 hours old says "old"; a warning issued since the update shows; a newer
// reading or warning that works against a rating is a note beside the
// grade, which is not changed; a light file for another update is ignored.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = path.join(ROOT, 'site');
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = createRequire(process.cwd() + '/')('playwright')); }

// The rules files the page reads are built from rules/*.yaml with the map.
if (!fs.existsSync(path.join(SITE, 'map/rules/striped-bass.json'))) execFileSync('node', ['src/run.mjs', '--rebuild-map'], { cwd: ROOT, stdio: 'ignore' });
// The 12:30 pm update of 18 Dec 2026 (tests/fixtures/light-2026-12-18)
// stands in for the site's own report and ratings, so a later update
// cannot change what the tests see.
const FIX = path.join(ROOT, 'tests', 'fixtures', 'light-2026-12-18');
const fixture = f => { const b = fs.readFileSync(path.join(FIX, f)); return f.endsWith('.gz') ? zlib.gunzipSync(b) : b; };
const OVER = { '/data/latest.json': 'latest.json.gz', '/map/ratings/index.json': 'index.json', '/map/ratings/stations.json': 'stations.json', '/map/ratings/striped-bass.json': 'striped-bass.json.gz' };
const REPORT = JSON.parse(fixture('latest.json.gz'));
const RATED = JSON.parse(fixture('striped-bass.json.gz'));

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.pmtiles': 'application/octet-stream' };
// The site as GitHub Pages serves it; the light file is whatever the test
// sets in `serve.live` (none: not found, as before the light refresh).
// `serve.report` replaces data/latest.json when set; `serve.hang` holds the
// light file's answer back (a slow or hanging request).
const serve = { live: null, report: null, hang: false };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/data/live.json') {
    if (serve.hang) return; // never answers
    if (!serve.live) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(serve.live));
  }
  if (p === '/data/latest.json' && serve.report) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(serve.report)); }
  if (OVER[p]) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(fixture(OVER[p])); }
  let f = path.join(SITE, p);
  if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
  if (!f.startsWith(SITE) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  const size = fs.statSync(f).size, type = TYPES[path.extname(f)] || 'application/octet-stream';
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
  if (m) { const a = +m[1], b = m[2] ? +m[2] : size - 1; res.writeHead(206, { 'content-type': type, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 }); return fs.createReadStream(f, { start: a, end: b }).pipe(res); }
  res.writeHead(200, { 'content-type': type, 'content-length': size }); fs.createReadStream(f).pipe(res);
});
await new Promise(r => server.listen(0, r));
const BASE = `http://localhost:${server.address().port}`;
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
after(async () => { await browser.close(); server.close(); });

const AT = '2026-12-18T14:40:00-05:00';
// A place rated for striped bass at 2 pm on the water measured at Annapolis
// (8575512, 49.1°F at 12:24 pm in the update), in marine zone ANZ531.
const SPOT = 'ninefoot-knoll-shoal';
const ANNAPOLIS = '8575512', TOLCHESTER = '8573364';
// The light file of the 2:30 pm refresh, by hand: Annapolis now reads
// 41.0°F at 2:24 pm (below striped bass' poor_below of 42°F: lower by the
// same rules), Tolchester's wind is new, and the Weather Service has issued
// a Gale Warning for ANZ531 that was not in the update.
function liveFile(over = {}) {
  return {
    format: 'nvr-live/1', group: 'md', base_run: REPORT.run.id, slot: '14:30', label: '2:30 pm', checked_at: '2026-12-18T14:31:12-05:00',
    alerts: [{ event: 'Gale Warning', headline: 'Gale Warning issued December 18 at 2:05PM EST until December 19 at 6:00AM EST by NWS Baltimore MD/Washington DC', severity: 'Moderate', area: 'Chesapeake Bay from Pooles Island to Sandy Point MD', zones: ['ANZ531'], ends: '2026-12-19T06:00:00-05:00', expires: '2026-12-18T22:00:00-05:00', until: '2026-12-19T06:00:00-05:00', sent: '2026-12-18T14:05:00-05:00', ids: ['urn:test:gale'], messageType: 'Alert', refs: [], regions: ['upper'], link: 'https://forecast.weather.gov/shmrn.php?mz=anz531' }],
    alerts_error: null,
    stations: {
      [ANNAPOLIS]: { readings: { water_temperature: { ok: true, at: '2026-12-18T19:24:00.000Z', value: 41.0, unit: '°F', flagged: false }, wind: { ok: true, at: '2026-12-18T19:24:00.000Z', speed: 14.2, gust: 19.1, dir: 'NW', deg: 315, unit: 'kn', flagged: false } } },
      [TOLCHESTER]: { readings: { wind: { ok: true, at: '2026-12-18T19:18:00.000Z', speed: 11.3, gust: 16.0, dir: 'NW', deg: 312, unit: 'kn', flagged: false } } },
    },
    rivers: {}, health: [],
    ...over,
  };
}

async function open(live, hash = '', qs = '') {
  serve.live = live;
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  await ctx.route('https://basemap.nationalmap.gov/**', r => r.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') }));
  await ctx.route('**/map/spots.json', r => r.fulfill({ status: 404, body: '' }));
  const page = await ctx.newPage(); page.errors = []; page.on('pageerror', e => page.errors.push(e.message));
  page.asked = []; page.on('request', r => { if (r.url().includes('/data/live')) page.asked.push(r.url()); });
  await page.clock.install({ time: new Date(AT) });
  await page.goto(`${BASE}/map/?tour=0&waves=0${qs}${hash}`); await page.waitForSelector('body[data-ready]', { timeout: 60000 });
  await page.waitForTimeout(1200);
  return { ctx, page };
}
const text = (page, sel) => page.$eval(sel, e => e.innerText.replace(/\s+/g, ' ').trim());
async function tab(page, id) {
  if (await page.$eval('#panel', e => e.dataset.state) === 'closed') { await page.click('#sheet-head'); await page.waitForTimeout(350); }
  await page.evaluate(t => document.getElementById(`tab-${t}`).click(), id); await page.waitForTimeout(400);
}

test('the rating used for the works-against check is what the test expects', () => {
  const s = RATED.spots.find(x => x.id === SPOT), i = RATED.hours.indexOf('2026-12-18T19:00:00.000Z');
  assert.ok(s && i >= 0 && s.sc[i] != null && !s.pa?.[i], `${SPOT} is rated with full data at 2 pm`);
  assert.equal(s.temp.st, ANNAPOLIS);
  assert.equal(REPORT.regions.flatMap(r => r.stations).find(x => x.id === ANNAPOLIS).readings.water_temperature.value, 49.1);
});

test('header: "Ratings updated 12:30 pm. Readings 2:30 pm." with a light file; as before without', async () => {
  const a = await open(liveFile());
  assert.equal(await text(a.page, '#t-upd'), 'Ratings updated 12:30 pm. Readings 2:30 pm.');
  assert.ok(a.page.asked.some(u => /\/data\/live\.json$/.test(u)), 'the light file is asked for beside latest.json');
  assert.deepEqual(a.page.errors, []);
  await a.ctx.close();
  const b = await open(null);
  assert.equal(await text(b.page, '#t-upd'), 'Updated 12:32 pm, next update 7:45 pm');
  assert.deepEqual(b.page.errors, []);
  await b.ctx.close();
});

test('a light file for another update is ignored: the update\'s readings, warnings and header', async () => {
  const { ctx, page } = await open(liveFile({ base_run: '2026-12-18T04:30' }));
  assert.equal(await text(page, '#t-upd'), 'Updated 12:32 pm, next update 7:45 pm');
  await tab(page, 'report');
  const rep = await text(page, '#pane-report');
  assert.doesNotMatch(rep, /Gale Warning/);
  assert.match(rep, /Small Craft Advisory/);
  assert.match(rep, /49\.1°F/, 'Annapolis as the update measured it');
  assert.doesNotMatch(rep, /41\.0°F/);
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('readings: the light file\'s, each with its own time; one over 2 hours old says "old"', async () => {
  const { ctx, page } = await open(liveFile());
  await tab(page, 'conditions');
  await page.click('[data-card="wind"]'); await page.waitForTimeout(500);
  const rows = await page.$$eval('#cond-detail .row', els => els.map(e => ({ t: e.innerText.replace(/\s+/g, ' ').trim(), old: !!e.querySelector('.old') })));
  // The part of the Bay in view is the Middle Bay.
  const ann = rows.find(r => r.t.startsWith('Annapolis NW')), cam = rows.find(r => r.t.startsWith('Cambridge'));
  assert.ok(ann && cam, `the Middle Bay's wind stations are listed: ${rows.map(r => r.t).join(' | ')}`);
  assert.match(ann.t, /NW 14\.2 kn, gusts 19\.1 · 2:24 pm, 16 min ago$/, 'the light file\'s reading with its time and age');
  assert.ok(!ann.old, 'measured 16 minutes ago: not old');
  // Cambridge is not in the light file: the update's reading, 12:24 pm,
  // more than 2 hours before 2:40 pm.
  assert.match(cam.t, /12:24 pm, 2 h ago old$/);
  assert.ok(cam.old, 'over 2 hours old: marked old');
  // The Report's Every station list says the same.
  await tab(page, 'report');
  const annRep = await page.$$eval('#pane-report details:not(.rsec)', els => els.map(e => e.textContent.replace(/\s+/g, ' ')).find(t => t.startsWith('Annapolis') && !t.startsWith('Annapolis buoy')));
  assert.match(annRep || '', /WindNW 14\.2 kn, gusts 19\.1 · 2:24 pm, 16 min ago/);
  assert.match(annRep || '', /Water temperature41\.0°F · 2:24 pm, 16 min ago/);
  assert.ok(await page.$('#pane-report .old'), 'old readings are marked in the Report too');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('a warning issued since the update shows from the light file; the update\'s own that the light file no longer has drops', async () => {
  const { ctx, page } = await open(liveFile());
  await tab(page, 'report');
  const cards = await page.$$eval('#pane-report .alert', els => els.map(e => e.innerText.replace(/\s+/g, ' ')));
  assert.equal(cards.length, 1, cards.join(' | '));
  assert.match(cards[0], /^Gale Warning until Sat 6 am/);
  assert.ok(await page.$('#warn-bar'), 'the warnings bar is up');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('works against: a note beside the unchanged grade, and first under "Working against it"', async () => {
  const none = await open(null, `#spot=${SPOT}`);
  await none.page.waitForSelector('#ctx .head .word');
  const gradeBefore = await text(none.page, '#ctx .head .word');
  const meterBefore = await none.page.$eval('#ctx .meter', e => e.dataset.pills);
  assert.equal(await none.page.$('#ctx [data-since]'), null, 'no light file: no note');
  await none.ctx.close();

  const { ctx, page } = await open(liveFile(), `#spot=${SPOT}`);
  await page.waitForSelector('#ctx .head .word');
  assert.equal(await text(page, '#ctx .head .word'), gradeBefore, 'the grade is not changed');
  assert.equal(await page.$eval('#ctx .meter', e => e.dataset.pills), meterBefore, 'nor its pills');
  const note = await text(page, '#ctx .head [data-since]');
  // Colder by the temperature band and, in December, colder than most of the
  // Bay by the seasonal rule: one item for the one reading.
  assert.match(note, /^Since the 12:30 pm rating: water now 41\.0°F at Annapolis \(2:24 pm, 16 min ago\), colder than most of the Bay; Gale Warning now in force until Sat 6 am\. Grade not changed\.$/);
  assert.equal(await text(page, '#ctx .head .flag'), 'Gale Warning', 'the flag beside the grade is the light file\'s warning');
  const against = await page.$$eval('#ctx ul.hurts li', els => els.map(e => e.innerText.replace(/\s+/g, ' ').trim()));
  assert.equal(against[0], note, 'the same note heads "Working against it"');
  // The reasons for the rating still name the reading it was made from.
  assert.match(await text(page, '#ctx'), /49\.1°F water at Annapolis/);
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('nothing working against it: nothing extra beside the grade', async () => {
  // Warmer water (a better score) and no new warning.
  const live = liveFile({ alerts: [], stations: { [ANNAPOLIS]: { readings: { water_temperature: { ok: true, at: '2026-12-18T19:24:00.000Z', value: 50.2, unit: '°F' } } } } });
  const { ctx, page } = await open(live, `#spot=${SPOT}`);
  await page.waitForSelector('#ctx .head .word');
  assert.equal(await page.$('#ctx [data-since]'), null);
  assert.equal(await text(page, '#t-upd'), 'Ratings updated 12:30 pm. Readings 2:30 pm.');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('the Bay report page: the same header, readings and warnings from the light file', async () => {
  // Tolchester Beach's water is newer too: the week and month comparisons,
  // which compare the update's value, are left out beside it.
  const live = liveFile(); live.stations[TOLCHESTER].readings.water_temperature = { ok: true, at: '2026-12-18T19:18:00.000Z', value: 45.1, unit: '°F' };
  serve.live = live;
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  const page = await ctx.newPage(); page.errors = []; page.on('pageerror', e => page.errors.push(e.message));
  await page.clock.install({ time: new Date(AT) });
  await page.goto(`${BASE}/?region=upper`); await page.waitForSelector('#region [data-glance]'); await page.waitForTimeout(500);
  assert.match(await text(page, '#when'), /· Ratings updated 12:30 pm\. Readings 2:30 pm\.$/);
  assert.match(await text(page, '#alerts'), /^Gale Warning until Sat 6 am/);
  const glance = await text(page, '#region [data-glance]');
  assert.match(glance, /Wind NW 11\.3 kn, gusts 16\.0 kn at Tolchester Beach, 2:18 pm, 22 min ago/);
  assert.match(glance, /^UPPER BAY.* 45\.1°F Water at Tolchester Beach, 2:18 pm, 22 min ago /i);
  assert.doesNotMatch(glance, /than a week ago|than a month ago/, 'no week or month comparison beside a newer reading');
  assert.match(glance, /Salinity 10\.0 PSU at Baltimore, 12:24 pm, 2 h ago old/, 'the update\'s own reading, marked old');
  serve.live = liveFile({ base_run: 'nope' });
  await page.reload(); await page.waitForSelector('#region [data-glance]'); await page.waitForTimeout(500);
  assert.match(await text(page, '#when'), /· Updated 12:32 pm, next update 7:45 pm$/);
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

// The 3:30 pm light file, for the five-minute re-read: Annapolis' wind is newer.
const at330 = () => { const l = liveFile({ slot: '15:30', label: '3:30 pm', checked_at: '2026-12-18T15:31:05-05:00' }); l.stations[ANNAPOLIS].readings.wind = { ok: true, at: '2026-12-18T20:24:00.000Z', speed: 9.9, gust: 12.0, dir: 'N', deg: 0, unit: 'kn', flagged: false }; return l; };

test('the five-minute re-read: the header moves with the readings, and the waiting-list form keeps what is typed', async () => {
  // As on nvrbaits.com (embed=store), where the form takes an address.
  const { ctx, page } = await open(liveFile(), '', '&embed=store');
  assert.equal(await text(page, '#t-upd'), 'Ratings updated 12:30 pm. Readings 2:30 pm.');
  await page.evaluate(() => document.getElementById('joinbar').requestSubmit());
  await page.waitForSelector('#join-email');
  await page.fill('#join-email', 'angler@example.com');
  await page.evaluate(() => document.activeElement?.blur());
  serve.live = at330();
  await page.clock.runFor(5 * 60000 + 1000); await page.waitForTimeout(800);
  assert.equal(await text(page, '#t-upd'), 'Ratings updated 12:30 pm. Readings 3:30 pm.', 'the header says the new readings\' time at once');
  assert.equal(await page.$eval('#join-email', e => e.value), 'angler@example.com', 'the form is not drawn again');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('the five-minute re-read: an open spot card shows the newer file, the grade unchanged', async () => {
  const { ctx, page } = await open(liveFile(), `#spot=${SPOT}`);
  await page.waitForSelector('#ctx .head .word');
  const grade = await text(page, '#ctx .head .word');
  serve.live = at330();
  await page.clock.runFor(5 * 60000 + 1000); await page.waitForTimeout(800);
  assert.equal(await text(page, '#t-upd'), 'Ratings updated 12:30 pm. Readings 3:30 pm.');
  assert.equal(await text(page, '#ctx .head .word'), grade);
  assert.ok(await page.$('#ctx .head [data-since]'), 'the note is still there');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('a light file that never answers does not hold up the map or the report page', async () => {
  serve.hang = true;
  try {
    const { ctx, page } = await open(null);
    assert.equal(await text(page, '#t-upd'), 'Updated 12:32 pm, next update 7:45 pm', 'shown without it, as before the light refresh');
    assert.deepEqual(page.errors, []);
    await ctx.close();
    const c2 = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
    const p2 = await c2.newPage(); p2.errors = []; p2.on('pageerror', e => p2.errors.push(e.message));
    await p2.clock.install({ time: new Date(AT) });
    await p2.goto(`${BASE}/?region=upper`);
    await p2.clock.runFor(3000);
    await p2.waitForSelector('#region [data-glance]', { timeout: 10000 });
    assert.match(await text(p2, '#when'), /· Updated 12:32 pm, next update 7:45 pm$/);
    assert.deepEqual(p2.errors, []);
    await c2.close();
  } finally { serve.hang = false; }
});

test('Water quality: a newer oxygen reading from the same buoy never reads as "no NOAA buoy is reporting"', async () => {
  // A report where the Annapolis buoy (44063) had dissolved oxygen at 11 am,
  // and the 2:30 pm light file has a newer one from it.
  const rep = structuredClone(REPORT);
  const mid = rep.regions.find(r => r.stations.some(s => s.id === '44063'));
  mid.stations.find(s => s.id === '44063').readings.oxygen = { ok: true, at: '2026-12-18T16:00:00.000Z', value: 9.1, unit: 'mg/L' };
  mid.lines.oxygen = 'Dissolved oxygen 9.1 mg/L at Annapolis buoy, 11:00 am';
  const live = liveFile(); live.stations['44063'] = { readings: { oxygen: { ok: true, at: '2026-12-18T19:00:00.000Z', value: 8.7, unit: 'mg/L' } } };
  serve.report = rep; serve.live = live;
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
    const page = await ctx.newPage(); page.errors = []; page.on('pageerror', e => page.errors.push(e.message));
    await page.clock.install({ time: new Date(AT) });
    await page.goto(`${BASE}/?region=${mid.id}`); await page.waitForSelector('#region [data-glance]'); await page.waitForTimeout(500);
    assert.match(await text(page, '#when'), /Readings 2:30 pm\.$/);
    assert.doesNotMatch(await text(page, '#water'), /no NOAA buoy is reporting/);
    assert.match(await text(page, '#region'), /Dissolved oxygen 8\.7 mg\/L at Annapolis buoy/);
    // Without oxygen anywhere it is still said.
    serve.report = null; serve.live = liveFile();
    await page.reload(); await page.waitForSelector('#region [data-glance]'); await page.waitForTimeout(500);
    assert.match(await text(page, '#water'), /no NOAA buoy is reporting/);
    assert.deepEqual(page.errors, []);
    await ctx.close();
  } finally { serve.report = null; }
});

test('the five-minute re-read keeps the reader\'s place: open sections stay open (report page and the map\'s Report)', async () => {
  serve.live = liveFile();
  const c = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  const page = await c.newPage(); page.errors = []; page.on('pageerror', e => page.errors.push(e.message));
  await page.clock.install({ time: new Date(AT) });
  await page.goto(`${BASE}/?region=upper`); await page.waitForSelector('#region details'); await page.waitForTimeout(500);
  const name = await page.$eval('#region details', d => { d.open = true; return d.querySelector('summary').textContent; });
  serve.live = at330();
  await page.clock.runFor(5 * 60000 + 1000); await page.waitForTimeout(800);
  assert.match(await text(page, '#when'), /Readings 3:30 pm\.$/, 'the newer file is shown');
  assert.equal(await page.$eval('#region details', d => [d.open, d.querySelector('summary').textContent]).then(([o, n]) => o && n), name, 'the open station stays open');
  assert.deepEqual(page.errors, []);
  await c.close();

  const { ctx, page: map } = await open(liveFile());
  await tab(map, 'report');
  await map.$$eval('#pane-report details.rsec', ds => { for (const d of ds) if (/Water quality/.test(d.querySelector('summary').textContent)) d.open = true; });
  serve.live = at330();
  await map.clock.runFor(5 * 60000 + 1000); await map.waitForTimeout(800);
  assert.match(await text(map, '#pane-report'), /Readings 3:30 pm\./);
  assert.ok(await map.$$eval('#pane-report details.rsec', ds => ds.find(d => /Water quality/.test(d.querySelector('summary').textContent))?.open), 'Water quality stays open');
  assert.deepEqual(map.errors, []);
  await ctx.close();
});
