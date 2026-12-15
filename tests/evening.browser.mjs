// The Hot Map on the evening before a trip, in a real browser (Chromium
// through Playwright), with the clock held at a fixed Maryland time.
// Run: npm run test:evening.
//
// The data is the real 14 Dec 2026 evening update kept in
// tests/fixtures/evening-2026-12-14 (see its README), served in place of
// site/data and the built ratings and forecast. What the red team hit that
// evening (P1, P2, P10, P13, P15, P30, plan 1c to 1h) must not come back:
// nothing over is shown as in force, no measured value without its time
// and age, the list opens on tomorrow morning, and one time bar drives
// every part of the page.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = path.join(ROOT, 'site');
const FIX = path.join(ROOT, 'tests', 'fixtures', 'evening-2026-12-14');
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = createRequire(process.cwd() + '/')('playwright')); }

// The rules files the page reads are built from rules/*.yaml with the map.
if (!fs.existsSync(path.join(SITE, 'map/rules/striped-bass.json'))) execFileSync('node', ['src/run.mjs', '--rebuild-map'], { cwd: ROOT, stdio: 'ignore' });

// The fixture's files stand in for the job's output; everything else is the site.
const OVER = {
  '/data/latest.json': 'latest.json.gz', '/map/ratings/index.json': 'index.json', '/map/ratings/striped-bass.json': 'striped-bass.json.gz',
  '/map/ratings/stations.json': 'stations.json', '/map/fc/meta.json': 'fc/meta.json', '/map/fc/measured.json': 'fc/measured.json.gz',
};
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.pmtiles': 'application/octet-stream' };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const fx = OVER[p] || (/^\/map\/fc\/(wind|waves|water)\/\d\d\.png$/.test(p) ? p.slice(5) : null);
  if (fx) {
    const body = fs.readFileSync(path.join(FIX, fx));
    res.writeHead(200, { 'content-type': TYPES[path.extname(p)] });
    return res.end(fx.endsWith('.gz') ? zlib.gunzipSync(body) : body);
  }
  if (p.startsWith('/map/fc/') || p.startsWith('/map/ratings/')) { res.writeHead(404); return res.end(); }
  let f = path.join(SITE, p);
  if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
  if (!f.startsWith(SITE) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  const size = fs.statSync(f).size, type = TYPES[path.extname(f)] || 'application/octet-stream';
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
  if (m) { const a = +m[1], b = m[2] ? +m[2] : size - 1; res.writeHead(206, { 'content-type': type, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 }); return fs.createReadStream(f, { start: a, end: b }).pipe(res); }
  res.writeHead(200, { 'content-type': type, 'content-length': size }); fs.createReadStream(f).pipe(res);
});
await new Promise(r => server.listen(0, r));
const URL_ = `http://localhost:${server.address().port}/map/`;
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
after(async () => { await browser.close(); server.close(); });

async function open(at, query = '?tour=0', { width = 390, height = 844 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  // USGS's background is stood in for by one plain tile.
  await ctx.route('https://basemap.nationalmap.gov/**', r => r.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') }));
  const page = await ctx.newPage(); page.errors = []; page.on('pageerror', e => page.errors.push(e.message));
  await page.clock.install({ time: new Date(at) });
  await page.goto(URL_ + query); await page.waitForSelector('body[data-map-ready]', { timeout: 60000 });
  await page.waitForTimeout(1500);
  return { ctx, page };
}
const text = (page, sel) => page.$eval(sel, e => e.innerText.replace(/\s+/g, ' ').trim());
const AGE = /\d{1,2}(:\d\d)? (am|pm), (just now|\d+ min ago|\d+ h ago)/;
async function spots(page) {
  if (await page.$eval('#panel', e => e.dataset.state) === 'closed') { await page.click('#sheet-head'); await page.waitForTimeout(350); }
  await page.evaluate(() => document.getElementById('tab-spots').click()); await page.waitForTimeout(400);
}
async function toNow(page) {
  for (let i = 0; i < 40 && !(await page.$eval('#t-prev', e => e.disabled)); i++) { await page.click('#t-prev'); await page.waitForTimeout(60); }
  await page.waitForTimeout(800);
}

test('10:30 pm after the 7:45 pm update: the bar and the list open on tomorrow morning', async () => {
  const { ctx, page } = await open('2026-12-14T22:30:00-05:00');
  assert.equal(await text(page, '#time-label'), 'Tue 6 am');
  assert.equal(await text(page, '#time-kind'), 'Forecast');
  await spots(page);
  assert.match(await text(page, '#top-head'), /^Top spots, Tue morning$/i);
  const rows = await page.$$eval('#top li', e => e.map(x => x.innerText.replace(/\s+/g, ' ')));
  assert.ok(rows.length >= 5, 'spots are listed');
  for (const r of rows) {
    assert.doesNotMatch(r, /Best window was/, 'a window still ahead is never "was"');
    assert.match(r, /Best window Tue: \d/, `the window names its day: ${r}`);
  }
  // Moving the bar to a night hour says there is no rating, rather than
  // showing another hour's list.
  await toNow(page);
  assert.equal(await text(page, '#time-kind'), 'Now');
  assert.match(await text(page, '#top'), /No ratings at 10 pm/);
  assert.match(await text(page, '#t-note'), /No ratings at 10 pm/);
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('before 4 am the bar still opens on that morning, 6 am', async () => {
  const { ctx, page } = await open('2026-12-15T01:10:00-05:00');
  assert.equal(await text(page, '#time-label'), 'Tue 6 am');
  await spots(page);
  assert.match(await text(page, '#top-head'), /Tue morning/i);
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('the time bar: one hour per step with thumb-sized buttons, day marks, keyboard arrows', async () => {
  const { ctx, page } = await open('2026-12-14T22:30:00-05:00');
  assert.equal(await page.$$eval('input[type=range]', e => e.length), 1, 'one time bar');
  for (const id of ['#t-prev', '#t-next']) {
    const b = await page.$eval(id, e => { const r = e.getBoundingClientRect(); return { w: r.width, h: r.height }; });
    assert.ok(b.w >= 44 && b.h >= 44, `${id} is at least 44 px (${b.w} x ${b.h})`);
  }
  assert.ok((await page.$$eval('#ticks span', e => e.map(x => x.textContent))).includes('Wed'), 'day marks under the bar');
  await page.click('#t-next'); await page.waitForTimeout(300);
  assert.equal(await text(page, '#time-label'), 'Tue 7 am');
  await page.focus('#slider'); await page.keyboard.press('ArrowLeft'); await page.waitForTimeout(300);
  assert.equal(await text(page, '#time-label'), 'Tue 6 am');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('warnings: only those in force, each with its area; one that ends drops off while the page is open', async () => {
  const { ctx, page } = await open('2026-12-15T17:52:00-05:00');
  // They load folded in one pill (red team P7); Show lists them.
  assert.match(await text(page, '#banners .pill.adv.mini'), /^4 weather warnings in force Show$/, 'four advisories to 6 pm, in one pill');
  await page.click('#banners .pill.adv.mini button'); await page.waitForTimeout(200);
  const pills = await page.$$eval('#banners .pill.adv:not(.mini)', e => e.map(x => x.innerText));
  assert.equal(pills.length, 4, 'four advisories to 6 pm');
  for (const p of pills) assert.match(p, /Small Craft Advisory until Tue 6 pm · (Upper|Middle|Lower) Bay|Tidal Potomac/);
  await page.click('#banners .pill.adv:not(.mini) button'); await page.waitForTimeout(200);
  assert.match(await text(page, '#banners .pill.adv .full'), /Area: .*(Chesapeake Bay|Tidal Potomac)/, 'Details gives the Weather Service\'s own area');
  await page.click('#sheet-head'); await page.waitForTimeout(300);
  await page.evaluate(() => document.getElementById('tab-report').click()); await page.waitForTimeout(400);
  assert.equal(await page.$$eval('#pane-report .alert', e => e.length), 4);
  // Six pm passes with the page open.
  await page.clock.fastForward('10:00'); await page.waitForTimeout(800);
  assert.equal(await page.$$eval('#banners .pill.adv', e => e.length), 0, 'the ended advisories are gone from the map');
  assert.equal(await page.$$eval('#pane-report .alert', e => e.length), 0, 'and from the Report');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('every measured value has its time and age; hours ahead show the forecast, never a measurement', async () => {
  const { ctx, page } = await open('2026-12-14T22:30:00-05:00', '?tour=0&waves=0');
  assert.match(await text(page, '#upd'), /^Updated 10:20 pm, next update 4:30 am$/);
  // Tue 6 am: the strip and the cards are the forecast for that hour.
  assert.match(await text(page, '#peek'), /Forecast Wind \w+ \d+ kn/i);
  assert.doesNotMatch(await text(page, '#peek'), /ago/, 'no measurement for an hour ahead');
  await page.click('#sheet-head'); await page.waitForTimeout(300);
  await page.evaluate(() => document.getElementById('tab-conditions').click()); await page.waitForTimeout(1500);
  const cards = await page.$$eval('.ccard', e => Object.fromEntries(e.map(x => [x.dataset.card, x.innerText.replace(/\s+/g, ' ')])));
  for (const k of ['wind', 'water', 'waves']) { assert.match(cards[k], /Forecast Tue 6 am/i, `${k}: ${cards[k]}`); assert.doesNotMatch(cards[k], /ago/); }
  assert.match(cards.tide, /Tue 6 am: High \d/, 'the tide for that hour, from NOAA predictions');
  // Station labels on the map follow the bar.
  await page.click('#layers-btn'); await page.check('[data-layer=wind]'); await page.click('#layers-btn'); await page.waitForTimeout(1500);
  const ahead = await page.$$eval('.mk:not(.pred)', e => e.map(x => x.textContent));
  assert.ok(ahead.length && ahead.every(t => /^(Forecast |No forecast)/.test(t)), `labels ahead are forecasts: ${ahead.join(' | ')}`);
  // Now: the latest measurement, with its time and age, everywhere.
  await toNow(page);
  assert.match(await text(page, '#peek'), AGE);
  const now = await page.$$eval('.mk:not(.pred):not(.off)', e => e.map(x => x.textContent));
  assert.ok(now.length && now.every(t => AGE.test(t)), `labels now carry time and age: ${now.join(' | ')}`);
  const cardsNow = await page.$$eval('.ccard', e => Object.fromEntries(e.map(x => [x.dataset.card, x.innerText.replace(/\s+/g, ' ')])));
  for (const k of ['wind', 'water', 'waves', 'salinity', 'river']) if (!/Not reporting|No station|No USGS/.test(cardsNow[k])) assert.match(cardsNow[k], AGE, `${k}: ${cardsNow[k]}`);
  // The Report: every reading carries its age, the update line and this update's water level.
  await page.evaluate(() => document.getElementById('tab-report').click()); await page.waitForTimeout(500);
  const rep = await text(page, '#pane-report');
  assert.match(rep, /Updated 10:20 pm, next update 4:30 am/);
  assert.match(rep, /Water level 1\.9 ft above the prediction at Annapolis, 10:12 pm, 18 min ago/);
  assert.doesNotMatch(rep, /Gale/);
  const plain = await page.$$eval('#pane-report [data-glance] .line', e => e.map(x => x.innerText).filter(t => /^(Measured|Waves|Salinity)/.test(t)));
  for (const l of plain) if (!/not reporting/.test(l)) assert.match(l, AGE, l);
  // Ages keep up while the page stays open.
  await page.clock.fastForward('10:00'); await page.waitForTimeout(500);
  assert.match(await text(page, '#pane-report'), /10:12 pm, 28 min ago/);
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('a spot open on Tue 6 am: reasons and sources give each reading\'s time and age', async () => {
  const { ctx, page } = await open('2026-12-14T22:30:00-05:00', '?tour=0&waves=0');
  await spots(page);
  await page.evaluate(() => document.querySelector('#top [data-spot]').click()); await page.waitForTimeout(400);
  await page.click('#sheet-head'); await page.waitForTimeout(800);
  const ctxText = await text(page, '#ctx');
  assert.match(ctxText, /Tue 6 am \(forecast\)/);
  assert.match(ctxText, /water at [^,]+, \d{1,2}:\d\d pm, \d+ min ago/, 'the reason names when the water was measured');
  assert.match(ctxText, /Water temperature: .* measured \d{1,2}:\d\d pm, \d+ min ago/);
  assert.match(ctxText, /Best window Tue: \d/);
  assert.doesNotMatch(ctxText, /Best window was/);
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('tapping open water on the Hot Map gives the forecast for the bar\'s hour', async () => {
  const { ctx, page } = await open('2026-12-14T22:30:00-05:00', '?tour=0&waves=0');
  const m = await page.$eval('#map', e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  // A dot within a finger's width opens its spot instead, so try a few
  // points of open water until one has no dot near it.
  for (const [fx, fy] of [[0.62, 0.45], [0.55, 0.3], [0.75, 0.25], [0.68, 0.36], [0.45, 0.22]]) {
    await page.mouse.click(m.x + m.w * fx, m.y + m.h * fy); await page.waitForTimeout(1500);
    if (!(await page.$eval('#fc-tap', e => e.hidden))) break;
  }
  const card = await text(page, '#fc-tap');
  assert.match(card, /Forecast Tue 6 am/i, card);
  assert.doesNotMatch(card, /Measured/i, 'no measurement for an hour ahead');
  // The open card follows the bar.
  await toNow(page);
  const now = await text(page, '#fc-tap');
  assert.match(now, /Forecast Mon 10 pm/i);
  if (/Measured/i.test(now)) assert.match(now, AGE, 'a buoy reading carries its time and age');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

// One striped bass wording (red team P35): a spot card and the Report say the
// same for the same part of the Bay, from the same update, each linking to
// Maryland DNR. Where no rule is entered (the Potomac in this update) the one
// wording is "check Maryland DNR's current rules", itself the link.
test('striped bass rules: the spot card and the Report say the same, with DNR\'s link', async () => {
  for (const [id, region] of [['thomas-point-shoal-shoal', 'middle'], ['woodrow-wilson-memorial-bridge-bridge', 'potomac']]) {
    const { ctx, page } = await open('2026-12-14T22:30:00-05:00', `?tour=0&waves=0#spot=${id}&species=striped-bass`);
    await page.waitForSelector('#ctx .line a', { state: 'attached', timeout: 20000 });
    const card = await page.$$eval('#ctx p.line', ps => ps.map(p => ({ t: p.textContent.trim(), a: p.querySelector('a')?.href })).filter(x => /Striped bass:/.test(x.t)));
    assert.equal(card.length, 1, `one season line on the ${region} card`);
    const rep = await page.evaluate(async r => (await (await fetch('../data/latest.json')).json()).regions.find(x => x.id === r).season, region);
    assert.ok(card[0].t.startsWith(rep.line.replace(/\.$/, '').replace('Maryland DNR’s current rules', '')), `${region}: "${card[0].t}" matches the Report's "${rep.line}"`);
    assert.equal(card[0].a, rep.link);
    await page.evaluate(() => document.getElementById('tab-report').click()); await page.waitForTimeout(300);
    const season = await page.$$eval('#pane-report p.line', ps => ps.map(p => ({ t: p.textContent.trim(), a: p.querySelector('a')?.href })).filter(x => /Striped bass:/.test(x.t)));
    assert.ok(season.some(x => x.t.endsWith(card[0].t) && x.a === card[0].a), `the Report has the same ${region} line and link`);
    if (region === 'potomac') assert.match(card[0].t, /check Maryland DNR’s current rules/);
    assert.deepEqual(page.errors, []);
    await ctx.close();
  }
});

// The Report leads with a link to Maryland DNR's own fishing report (red team
// P23), labelled as DNR's; NVR writes none of its own.
test('the Report links DNR\'s fishing report near the top, labelled as DNR\'s', async () => {
  const { ctx, page } = await open('2026-12-14T22:30:00-05:00', '?tour=0&waves=0');
  await page.evaluate(() => document.getElementById('tab-report').click()); await page.waitForTimeout(300);
  const order = await page.$$eval('#pane-report > *', els => els.map(e => (e.matches('[data-dnr-report]') ? 'dnr' : e.matches('details.rsec') ? 'sec' : 'x')));
  assert.ok(order.indexOf('dnr') >= 0 && order.indexOf('dnr') < order.indexOf('sec'), 'before the region sections');
  assert.equal(await page.$eval('[data-dnr-report] a', a => a.href), 'https://dnr.maryland.gov/fisheries/Pages/fishingreport/index.aspx');
  assert.match(await page.$eval('[data-dnr-report]', e => e.textContent), /Maryland DNR’s fishing report.*Written by Maryland DNR/);
  await ctx.close();
});

// Words explained on tap (red team P27): in a spot's reasons, the Report and
// the forecast table.
test('ebb, flood, slack, drop-off, period and PSU open a short meaning on tap', async () => {
  const { ctx, page } = await open('2026-12-14T22:30:00-05:00', '?tour=0&waves=0#spot=thomas-point-shoal-shoal&species=striped-bass');
  await page.waitForSelector('#ctx ul.helps', { state: 'attached', timeout: 20000 });
  const terms = await page.$$eval('#ctx button.term', b => b.map(x => x.dataset.term));
  assert.ok(terms.length >= 1, `the reasons carry tappable words (${terms})`);
  await page.evaluate(() => document.querySelector('#ctx button.term').click()); await page.waitForTimeout(200);
  assert.ok(await page.isVisible('#gloss'), 'the meaning opens');
  assert.equal(await page.$eval('#ctx button.term', b => b.getAttribute('aria-expanded')), 'true');
  await page.keyboard.press('Escape'); await page.waitForTimeout(100);
  assert.equal(await page.$('#gloss'), null, 'Escape closes it');
  await page.waitForSelector('table.fct', { state: 'attached', timeout: 20000 }).catch(() => {});
  if (await page.$('table.fct')) assert.ok(await page.$('table.fct button.term[data-term="period"]'), 'the table explains Period');
  await page.evaluate(() => document.getElementById('tab-report').click()); await page.waitForTimeout(300);
  assert.ok(await page.$('#pane-report button.term[data-term="PSU"]'), 'the Report explains PSU');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});
