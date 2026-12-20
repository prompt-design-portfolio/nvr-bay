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
import * as W from './warn-cases.mjs';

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
// A test can serve its own copy of the report (`serve.latest`), or the site's
// own committed files with no fixture at all (`serve.site`).
const serve = { latest: null, site: false };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/data/latest.json' && serve.latest) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(serve.latest)); }
  const sp = /^\/map\/ratings\/([a-z-]+)\.json$/.exec(p)?.[1];
  const fx = serve.site ? null : OVER[p] || (sp && fs.existsSync(path.join(FIX, `${sp}.json.gz`)) ? `${sp}.json.gz` : null) || (/^\/map\/fc\/(wind|waves|water)\/\d\d\.png$/.test(p) ? p.slice(5) : null);
  if (fx) {
    const body = fs.readFileSync(path.join(FIX, fx));
    res.writeHead(200, { 'content-type': TYPES[path.extname(p)] });
    return res.end(fx.endsWith('.gz') ? zlib.gunzipSync(body) : body);
  }
  if (!serve.site && (p.startsWith('/map/fc/') || p.startsWith('/map/ratings/'))) { res.writeHead(404); return res.end(); }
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
  const phone = width < 768;
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone, serviceWorkers: 'block' });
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
  // One bar (Corey, 16 Dec 2026): the advisory for the water in view, and
  // how many other lines the screen lists; today, so no day name. The four
  // advisories end at the same time: one line, so no "+N".
  assert.match(await text(page, '#warn-bar'), /^Small Craft Advisory · (Upper Bay|Middle Bay|Lower Bay|Tidal Potomac) · until 6 pm ›$/, 'four advisories to 6 pm, one line on the screen');
  await page.click('#warn-bar'); await page.waitForTimeout(300);
  // The same event and end: one line naming every part of the Bay, in Bay order.
  assert.deepEqual(await page.$$eval('#warn-list > li', e => e.map(x => `${x.querySelector('.wt').innerText} · ${x.querySelector('.wa').innerText}`)), ['Small Craft Advisory until Tue 6 pm · Upper, Middle and Lower Bay, Tidal Potomac']);
  await page.click('#warn-list .wmore'); await page.waitForTimeout(200);
  const areas = await page.$$eval('#warn-list .wdet .area', e => e.map(x => ({ t: x.textContent, a: x.querySelector('a').href })));
  assert.equal(areas.length, 4, 'Details gives each Weather Service area with its link');
  for (const x of areas) { assert.match(x.t, /^Area: .*(Chesapeake Bay|Tidal Potomac)/); assert.match(x.a, /^https:\/\/forecast\.weather\.gov\//); }
  await page.click('#warn-x'); await page.waitForTimeout(200);
  await page.click('#sheet-head'); await page.waitForTimeout(300);
  await page.evaluate(() => document.getElementById('tab-report').click()); await page.waitForTimeout(400);
  assert.equal(await page.$$eval('#pane-report .alert', e => e.length), 4);
  // Six pm passes with the page open.
  await page.clock.fastForward('10:00'); await page.waitForTimeout(800);
  assert.equal(await page.$('#warn-bar'), null, 'the ended advisories are gone from the map: no bar');
  assert.equal(await page.$$eval('#banners .pill.adv', e => e.length), 0);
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
  // A buoy marker opens the buoy's table, so points by a buoy are skipped too.
  for (const [fx, fy] of [[0.62, 0.45], [0.55, 0.3], [0.75, 0.25], [0.68, 0.36], [0.45, 0.22]]) {
    if (await page.evaluate(([x, y]) => window.nvrBuoyNear(x, y), [m.x + m.w * fx, m.y + m.h * fy])) continue;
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

// The bottom strip on a phone (red team P1, plan 1d/1f): every measured
// value shows with its time and age at every phone width. The line wraps
// between its parts rather than cut one off, and the closed sheet grows to
// fit it. Checked by geometry, not only by the text.
test('the strip on a phone: the reading time and age are on screen, never cut off', async () => {
  for (const [width, height] of [[360, 740], [390, 844], [412, 915], [390, 580]]) {
    const { ctx, page } = await open('2026-12-14T22:30:00-05:00', '?tour=0&waves=0', { width, height });
    await toNow(page);
    const g = await page.$eval('#peek', pk => {
      const r = pk.getBoundingClientRect(), panel = document.getElementById('panel').getBoundingClientRect();
      const ago = [...pk.querySelectorAll('.ago')].map(a => { const q = a.getBoundingClientRect(); return { t: a.textContent, l: q.left, r: q.right, top: q.top, b: q.bottom }; });
      return { sw: pk.scrollWidth, cw: pk.clientWidth, sh: pk.scrollHeight, ch: pk.clientHeight, r: r.right, l: r.left, panelTop: panel.top, panelBottom: panel.bottom, vw: innerWidth, vh: innerHeight, ago, over: getComputedStyle(pk).textOverflow };
    });
    assert.ok(g.ago.length >= 1, `${width}: the strip names when it was measured`);
    assert.ok(g.sw <= g.cw + 1 && g.sh <= g.ch + 1, `${width}: nothing in the strip overflows (${g.sw}/${g.cw}, ${g.sh}/${g.ch})`);
    for (const a of g.ago) {
      assert.match(a.t, AGE);
      assert.ok(a.l >= g.l - 1 && a.r <= g.r + 1 && a.r <= g.vw, `${width}: "${a.t}" is inside the strip (${Math.round(a.l)}–${Math.round(a.r)} of ${Math.round(g.r)})`);
      assert.ok(a.top >= g.panelTop && a.b <= Math.min(g.panelBottom, g.vh) + 1, `${width}: "${a.t}" is inside the closed sheet`);
    }
    // The update line is on the main map screen of a phone (plan 1e).
    assert.ok(await page.isVisible('#t-upd'), `${width}: the update line shows on the time bar`);
    assert.equal(await text(page, '#t-upd'), 'Updated 10:20 pm, next update 4:30 am');
    await updFits(page, `${width}x${height}`);
    assert.deepEqual(page.errors, []);
    await ctx.close();
  }
});

// Plan 1h, by the clock (red team P10): a morning visit whose 4:30 am update
// did not come in opens on now, not on the next morning, and the update line
// says the update is late; the store's embed shows the same line.
// Every part of the update line inside the bar and on screen, clear of the
// (i) button and the time label (the late line ran under the button and off
// a 360 px screen; with the default waves layer the label is "Wed 6 am
// Forecast", the longest it gets, and the line moves to its own row).
async function updFits(page, label) {
  const g = await page.$eval('#t-upd', e => {
    const box = x => { const q = x.getBoundingClientRect(); return { l: q.left, r: q.right, t: q.top, b: q.bottom }; };
    const bar = box(document.getElementById('timebar'));
    return { i: box(document.getElementById('time-info-btn')), lab: box(document.querySelector('.tlabel')), bar, sw: e.scrollWidth, cw: e.clientWidth, vw: innerWidth, parts: [...e.querySelectorAll('.nw')].map(s => ({ t: s.textContent, ...box(s) })) };
  });
  const hit = (a, b) => a.l < b.r - 1 && a.r > b.l + 1 && a.t < b.b - 1 && a.b > b.t + 1;
  assert.ok(g.sw <= g.cw + 1, `${label}: the update line does not overflow (${g.sw}/${g.cw})`);
  for (const p of g.parts) {
    assert.ok(p.l >= g.bar.l && p.r <= g.bar.r && p.r <= g.vw && p.t >= g.bar.t && p.b <= g.bar.b, `${label}: "${p.t}" is inside the bar (${Math.round(p.l)}–${Math.round(p.r)}, bar ${Math.round(g.bar.l)}–${Math.round(g.bar.r)})`);
    assert.ok(!hit(p, g.i), `${label}: "${p.t}" is clear of (i) (${Math.round(p.l)}–${Math.round(p.r)}, (i) ${Math.round(g.i.l)})`);
    assert.ok(!hit(p, g.lab), `${label}: "${p.t}" is clear of the time label`);
  }
}

test('a missed update: a 9 am visit opens on now and says the 4:30 am update is late', async () => {
  for (const q of ['?tour=0', '?embed=store&tour=0']) {
    const { ctx, page } = await open('2026-12-15T09:00:00-05:00', q);
    assert.equal(await text(page, '#time-label'), 'Tue 9 am');
    assert.equal(await text(page, '#time-kind'), 'Now');
    assert.ok(await page.isVisible('#t-upd'));
    assert.equal(await text(page, '#t-upd'), 'Updated Mon 10:20 pm. 4:30 am update not in yet');
    await updFits(page, q);
    assert.equal(await page.$$eval('#banners .pill.info', e => e.filter(x => /not come in/.test(x.textContent)).length), 0, 'no separate banner for it');
    await spots(page);
    assert.match(await text(page, '#top-head'), /^Top spots now$/i);
    assert.deepEqual(page.errors, []);
    await ctx.close();
  }
  // At 7:30 pm, before the evening update's time, still now; after 7:45 pm, tomorrow morning.
  { const { ctx, page } = await open('2026-12-14T19:30:00-05:00'); assert.equal(await text(page, '#time-label'), 'Mon 7 pm'); await ctx.close(); }
  { const { ctx, page } = await open('2026-12-14T20:10:00-05:00'); assert.equal(await text(page, '#time-label'), 'Tue 6 am'); await ctx.close(); }
});

// In the default view (waves on), so the time label is as long as it gets.
test('a late update line fits the time bar at every phone size and names the day of the missing update', async () => {
  for (const [at, want] of [['2026-12-15T21:30:00-05:00', 'Updated Mon 10:20 pm. 4:30 am update not in yet'], ['2026-12-16T09:00:00-05:00', 'Updated Mon 10:20 pm. Tue 4:30 am update not in yet']]) {
    for (const [width, height] of [[360, 740], [390, 844], [412, 915], [390, 580]]) {
      for (const q of ['?tour=0', '?embed=store&tour=0']) {
        const { ctx, page } = await open(at, q, { width, height });
        assert.ok(await page.isVisible('#t-upd'), `${width}x${height}: the line shows`);
        assert.equal(await text(page, '#t-upd'), want);
        if (at.startsWith('2026-12-15T21')) assert.equal(await text(page, '.tlabel'), 'Wed 6 am Forecast', 'the long label, waves on');
        await updFits(page, `${at} ${width}x${height} ${q}`);
        assert.deepEqual(page.errors, []);
        await ctx.close();
      }
    }
  }
});

// A report from before updates named the next one (the site data committed
// on 14 Dec, made at 7:18 am, kept as a fixture because the site's own data
// changes with every update): once the 12:30 pm update is 90 minutes overdue
// the line says a newer one is not in yet, as it does for new reports.
test('an old-format report says a newer update is not in yet once one is overdue', async () => {
  serve.site = true;
  serve.latest = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'old-format-2026-12-14-latest.json.gz'))));
  try {
    for (const [at, want] of [['2026-12-14T12:10:00-05:00', 'Updated 7:18 am'], ['2026-12-14T20:45:00-05:00', 'Updated 7:18 am. Newer update not in yet']]) {
      const { ctx, page } = await open(at, '?tour=0', { width: 360, height: 740 });
      assert.equal(await text(page, '#t-upd'), want);
      assert.equal(await page.$eval('#t-upd', e => e.classList.contains('late')), want.endsWith('not in yet'));
      await updFits(page, `site data ${at}`);
      assert.deepEqual(page.errors, []);
      await ctx.close();
    }
  } finally { serve.site = false; serve.latest = null; }
});

// Plan 1c: a warning that ends leaves the grade flags and "Working against
// it" at the same time as the warnings bar; a reissue of the same warning for the
// same area with a new end time counts once, with the later end.
test('an ended warning leaves the flags and the open spot with the bar; a reissue counts once', async () => {
  const rep = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(FIX, 'latest.json.gz'))));
  const zones = [...new Set(rep.alerts.flatMap(a => a.zones))], a0 = rep.alerts[0];
  rep.alerts.push({ event: 'Gale Warning', headline: 'Gale Warning (test)', area: 'Every Maryland Bay zone (test)', zones, ends: '2026-12-14T20:40:00-05:00', until: '2026-12-14T20:40:00-05:00', regions: ['upper', 'middle', 'lower', 'potomac'], link: 'https://www.weather.gov/lwx/' },
    { ...a0, ends: '2026-12-15T21:00:00-05:00', until: '2026-12-15T21:00:00-05:00', headline: `${a0.headline} (reissued)` });
  serve.latest = rep;
  try {
    const { ctx, page } = await open('2026-12-14T20:30:00-05:00', '?tour=0&waves=0#spot=thomas-point-shoal-shoal&species=striped-bass', { width: 1440, height: 900 });
    await toNow(page);
    assert.match(await text(page, '#warn-bar'), /^Gale Warning · Middle Bay · until 8:40 pm \+2 more ›$/, 'the gale first, named for the open place\'s part of the Bay, and the screen\'s two other lines (the reissue is its own line)');
    await page.click('#warn-bar'); await page.waitForTimeout(300);
    assert.deepEqual(await page.$$eval('#warn-list > li', e => e.map(x => `${x.querySelector('.wt').innerText} · ${x.querySelector('.wa').innerText}`)), ['Gale Warning until Mon 8:40 pm · Upper, Middle and Lower Bay, Tidal Potomac', 'Small Craft Advisory until Tue 6 pm · Upper and Middle Bay, Tidal Potomac', 'Small Craft Advisory until Tue 9 pm · Lower Bay'], 'the reissue counts once, with its later end kept');
    await page.keyboard.press('Escape'); await page.waitForTimeout(200);
    assert.equal(await page.isVisible('#warn-screen'), false, 'Escape closes the warnings screen');
    assert.equal(await text(page, '#ctx .head .flag'), 'Gale Warning');
    assert.match(await text(page, '#ctx ul.hurts'), /Gale Warning in force until Mon 8:40 pm/);
    await page.clock.fastForward('16:00'); await page.waitForTimeout(800);
    assert.match(await text(page, '#warn-bar'), /^Small Craft Advisory · /);
    assert.equal(await text(page, '#ctx .head .flag'), 'Small Craft Advisory', 'the spot\'s flag follows the bar');
    assert.doesNotMatch(await text(page, '#ctx'), /Gale/);
    await page.click('[data-back]'); await page.waitForTimeout(400);
    assert.ok(!(await page.$$eval('#top .flag', e => e.map(x => x.textContent))).includes('Gale Warning'), 'and so do the lists');
    assert.deepEqual(page.errors, []);
    await ctx.close();
  } finally { serve.latest = null; }
});

// Red team P11, plan 2d: best first, then nearest; with no position shared,
// nearest the centre of the map view, and the list says so. Never A to Z.
test('lists: by score, then nearest the map centre, and the list says so', async () => {
  const { ctx, page } = await open('2026-12-14T22:30:00-05:00', '?tour=0&waves=0', { width: 1440, height: 900 });
  assert.match(await text(page, '#sort-note'), /Best first, then nearest the map centre/);
  const places = JSON.parse(fs.readFileSync(path.join(SITE, 'map/places.json'), 'utf8')).spots, R = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(FIX, 'striped-bass.json.gz'))));
  const at = R.hours.findIndex(x => Date.parse(x) === Date.parse('2026-12-15T06:00:00-05:00'));
  const check = async () => {
    const { ids, centre } = await page.evaluate(() => ({ centre: window.nvrView(), ids: [...document.querySelectorAll('#top [data-spot]')].map(b => b.dataset.spot) }));
    const mi = p => { const r = Math.PI / 180, a = Math.sin((p.lat - centre.lat) * r / 2) ** 2 + Math.cos(centre.lat * r) * Math.cos(p.lat * r) * Math.sin((p.lon - centre.lng) * r / 2) ** 2; return 2 * 3958.8 * Math.asin(Math.sqrt(a)); };
    return ids.map(id => ({ id, s: R.spots.find(s => s.id === id).sc[at], d: mi(places.find(p => p.id === id)) }));
  };
  // The list follows the map: move it and the ties re-order.
  for (const [lng, lat] of [[null, null], [-76.39, 38.33], [-76.3, 39.1]]) {
    if (lng != null) { await page.evaluate(([x, y]) => window.nvrFly([x, y]), [lng, lat]); await page.waitForTimeout(1200); }
    const list = await check();
    assert.ok(list.length >= 5);
    for (let k = 1; k < list.length; k++) {
      assert.ok(list[k - 1].s >= list[k].s, 'by score');
      if (list[k - 1].s === list[k].s) assert.ok(list[k - 1].d <= list[k].d + 1e-6, `a tie goes to the place nearer the map centre: ${list[k - 1].id} ${list[k - 1].d.toFixed(2)} mi, ${list[k].id} ${list[k].d.toFixed(2)} mi`);
    }
  }
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

// Red team P38, plan 2h: a place whose only reading close enough was set
// aside for disagreeing with its neighbour says exactly that.
test('a temperature set aside for disagreeing with a neighbour is named as such, on the partial rating it leaves', async () => {
  const { ctx, page } = await open('2026-12-14T22:30:00-05:00', '?tour=0&waves=0#spot=tolchester-artificial-reef-reef&species=striped-bass', { width: 1440, height: 900 });
  await page.waitForSelector('#ctx .head', { state: 'attached' });
  const t = await text(page, '#ctx');
  assert.match(t, /Partial: Tolchester Beach's 50\.0°F \(10:06 pm, 24 min ago\) was set aside: it disagrees with Baltimore's reading\. Rated on structure, tide, current and light\./);
  assert.match(await text(page, '#ctx .head'), /· Partial/);
  assert.doesNotMatch(t, /no measured water temperature within/);
  await ctx.close();
});

// The spot card's head: the warning flag wraps under the word when the row
// is full, and is never cut off at the edge (360 px phone, 1440 side panel).
test('the warning flag beside the grade is whole at 360 px and in the desktop panel', async () => {
  for (const [width, height] of [[360, 740], [1440, 900]]) {
    const { ctx, page } = await open('2026-12-14T22:30:00-05:00', '?tour=0&waves=0#spot=brickhouse-bar-shoal&species=striped-bass', { width, height });
    if (width < 768) { await page.click('#sheet-head'); await page.waitForTimeout(500); }
    const g = await page.$eval('#ctx .head', e => { const c = e.getBoundingClientRect(), f = e.querySelector('.flag').getBoundingClientRect(), body = document.getElementById('sheet-body').getBoundingClientRect(); return { hr: c.right, fl: f.left, fr: f.right, br: body.right, t: e.querySelector('.flag').textContent, sw: e.querySelector('.flag').scrollWidth, cw: e.querySelector('.flag').clientWidth }; });
    assert.equal(g.t, 'Small Craft Advisory');
    assert.ok(g.fr <= g.hr + 1 && g.fr <= g.br && g.sw <= g.cw + 1, `${width}: the flag is whole (${JSON.stringify(g)})`);
    await ctx.close();
  }
});

// Red team P13: an hour ahead, the Wind card's detail gives the forecast
// first and no "latest at each station" measurements.
test('an hour ahead, the Wind detail is the forecast, with no station measurements', async () => {
  const { ctx, page } = await open('2026-12-14T22:30:00-05:00', '?tour=0&waves=0', { width: 1440, height: 900 });
  await page.evaluate(() => document.getElementById('tab-conditions').click()); await page.waitForTimeout(800);
  await page.click('.ccard[data-card=wind]'); await page.waitForTimeout(1200);
  const d = await text(page, '#cond-detail');
  assert.match(d, /^Wind Forecast Tue 6 am at /i, d);
  assert.doesNotMatch(d, /latest at each station/i);
  assert.doesNotMatch(d, AGE, 'no measurement with its age for an hour ahead');
  await toNow(page);
  assert.match(await text(page, '#cond-detail'), /Measured latest at each station/i);
  await ctx.close();
});

// Plan 1d: a report that is not today's names its day on its tide times and
// sunrise and sunset, so they never read as today's.
test('an old report: its tide times and sunrise name their day', async () => {
  const { ctx, page } = await open('2026-12-16T09:00:00-05:00', '?tour=0&waves=0');
  await page.click('#sheet-head'); await page.waitForTimeout(300);
  await page.evaluate(() => document.getElementById('tab-report').click()); await page.waitForTimeout(500);
  const rep = await text(page, '#pane-report');
  assert.match(rep, /Tides at Annapolis, Mon 14 Dec: low 2:45 am/);
  assert.match(rep, /Mon 14 Dec: Sunrise 7:16 am/);
  assert.match(rep, /\(National Weather Service, issued Mon \d{1,2}:\d\d [ap]m\)/, 'the forecast\'s issue time names its day');
  assert.doesNotMatch(rep, /\(National Weather Service, issued \d/);
  assert.doesNotMatch(rep, /(^|[^,] )Tides at Annapolis: /);
  await ctx.close();
});

// Red team P35 with the committed report, kept before reports held their
// season calendar: the spot card and the Report read the same lines (the
// ratings index's), on the report's own day and on later days (the default
// evening view opens on tomorrow 6 am), and striped bass are rated on the
// report's own day as the calendar says.
test('an older report with no calendar of its own: the card and the Report say the same rockfish line on any day', async () => {
  serve.site = true;
  try {
    for (const at of ['2026-12-14T12:10:00-05:00', '2026-12-14T20:45:00-05:00', '2026-12-15T09:00:00-05:00']) {
      const { ctx, page } = await open(at, '?tour=0&waves=0#spot=thomas-point-shoal-shoal&species=striped-bass');
      await page.waitForSelector('#ctx p.line', { state: 'attached', timeout: 20000 });
      const label = await text(page, '#time-label');
      const card = await page.$$eval('#ctx p.line', ps => ps.map(p => ({ t: p.textContent.trim(), a: p.querySelector('a')?.href })).filter(x => /Striped bass:/.test(x.t)));
      assert.equal(card.length, 1, `${at}: one line on the card`);
      assert.doesNotMatch(await text(page, '#ctx .head'), /not rated/i, `${at} (${label}): striped bass are rated`);
      await page.evaluate(() => document.getElementById('tab-report').click()); await page.waitForTimeout(400);
      const rep = await page.$$eval('#pane-report p.line', ps => ps.map(p => ({ t: p.textContent.trim(), a: p.querySelector('a')?.href })).filter(x => /Striped bass:/.test(x.t)));
      // The Middle Bay line for the bar's day (named when the days differ).
      const day = label.split(' ')[0];
      const mine = rep.filter(x => /Middle Bay|^Striped bass:/.test(x.t) && (!/^\w{3} \d/.test(x.t) || x.t.startsWith(day)));
      assert.ok(mine.length === 1 && mine[0].t.endsWith(card[0].t) && mine[0].a === card[0].a, `${at} (${label}): card "${card[0].t}", Report ${JSON.stringify(rep.map(x => x.t))}`);
      await spots(page);
      assert.doesNotMatch(await text(page, '#top'), /Nothing rated/, `${at}: the list has rated places`);
      assert.deepEqual(page.errors, []);
      await ctx.close();
    }
  } finally { serve.site = false; }
});

// ---------- map layout, second round (checkers, 15 Dec 2026) ----------
const rect = (page, sel) => page.$eval(sel, e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, r: r.right, b: r.bottom }; });
// Gold-ish pixels in the middle of the map, counted in the page from a screenshot.
async function goldCount(page) {
  await page.waitForTimeout(500);
  const b64 = (await page.screenshot()).toString('base64');
  return page.evaluate(async b64 => {
    const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const x = c.getContext('2d'); x.drawImage(img, 0, 0);
    const m = document.getElementById('map').getBoundingClientRect(), tb = document.getElementById('timebar').getBoundingClientRect();
    // The map's own gold only: the sign-up bar above the time bar (its gold
    // Claim spot button, UI polish stage 1) is left out of the count.
    const jbEl = document.getElementById('joinbar'), jb = jbEl && jbEl.getClientRects().length ? jbEl.getBoundingClientRect() : null;
    const X = Math.round(m.x), Y = Math.round(m.y + 150), W = Math.round(m.width);
    const d = x.getImageData(X, Y, W, Math.round(tb.top - m.y - 160)).data; let n = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (jb) { const px = X + (i / 4) % W, py = Y + Math.floor(i / 4 / W); if (px >= jb.left && px < jb.right && py >= jb.top && py < jb.bottom) continue; }
      const r = d[i], g = d[i + 1], b = d[i + 2]; if (r > b + 50 && g > b + 15 && r > 110 && r - g < 110 && g <= r) n++;
    }
    return n;
  }, b64);
}

for (const [w, hgt] of [[390, 844], [1440, 900]]) test(`${w} x ${hgt}: the gold heat shows over the wave colour, with both on`, async () => {
  const { ctx, page } = await open('2026-12-14T22:30:00-05:00', '?tour=0', { width: w, height: hgt });
  assert.ok(await page.$eval('#layer-list input[data-layer="fc-waves"]', e => e.checked), 'the waves are on');
  assert.equal(await page.$eval('#heat-btn', e => e.getAttribute('aria-checked')), 'true', 'the Hot Map is on');
  const on = await goldCount(page);
  await page.evaluate(() => window.nvrHeatOnly(false));
  const off = await goldCount(page);
  // Off, only the dots are gold; on, the heat adds a clear gold glow.
  assert.ok(on >= 2 * off && on - off >= 1500, `gold pixels with the heat on ${on}, off ${off}`);
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

for (const [w, hgt] of [[390, 844], [1440, 900]]) test(`${w} x ${hgt}: the wave numbers never cover a place name (landmarks, towns, waters, rivers, islands)`, async () => {
  const { ctx, page } = await open('2026-12-14T22:30:00-05:00', '?tour=0', { width: w, height: hgt });
  await page.waitForTimeout(1500);
  const r = await page.evaluate(() => {
    const m = document.getElementById('map').getBoundingClientRect();
    const bub = [...document.querySelectorAll('#fc-bubbles > *')].filter(e => !e.hidden).map(e => { const r = e.getBoundingClientRect(); return { x0: r.left - m.left, x1: r.right - m.left, y0: r.top - m.top, y1: r.bottom - m.top, t: e.textContent }; });
    const names = window.nvrLabelBoxes();
    const hits = bub.filter(b => names.some(n => b.x1 > n.x0 && b.x0 < n.x1 && b.y1 > n.y0 && b.y0 < n.y1)).map(b => b.t);
    return { bubbles: bub.length, names: names.length, hits };
  });
  assert.ok(r.bubbles >= 3 && r.names >= 3, `numbers and names are shown (${r.bubbles}, ${r.names})`);
  assert.deepEqual(r.hits, [], 'no number on a name');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

// Station labels near the edge of a phone's map slide in to stay whole on
// screen, with their time and age (red team P1: the age was cut off), and
// never sit under a control drawn over the map (the locate and zoom buttons,
// the sign-up bar and the time bar covered their age) nor under a wave
// number: each label shown is the topmost thing all along its length.
for (const [width, height] of [[360, 740], [390, 844], [390, 580]]) {
  test(`${width} x ${height}: station labels with three layers on are whole, on screen and uncovered`, async () => {
    const { ctx, page } = await open('2026-12-14T22:30:00-05:00', '?tour=0', { width, height });
    await toNow(page);
    await page.evaluate(() => { for (const id of ['wind', 'water_temperature', 'waves']) { const b = document.querySelector(`#layer-list input[data-layer="${id}"]`); if (b && !b.checked) b.click(); } });
    await page.waitForTimeout(1500); await page.evaluate(() => document.body.click()); await page.waitForTimeout(800);
    let total = 0;
    for (const v of [null, [[-76.45, 38.95], 10], [[-76.6, 39.2], 9]]) {
      if (v) { await page.evaluate(([c, z]) => window.nvrFly(c, z), v); await page.waitForTimeout(2000); }
      const mk = await page.$$eval('button.mk', els => {
        const m = document.getElementById('map').getBoundingClientRect();
        return els.filter(e => getComputedStyle(e).visibility !== 'hidden' && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0).map(e => {
          const r = e.getBoundingClientRect(), cov = [];
          for (let i = 0; i <= 10; i++) { const t = document.elementFromPoint(r.left + 2 + (r.width - 4) * i / 10, r.top + r.height / 2); if (!t || !(t === e || e.contains(t))) cov.push(t ? t.id || t.className || t.tagName : 'off screen'); }
          for (const b of document.querySelectorAll('#fc-bubbles > .fcb')) { if (b.hidden) continue; const q = b.getBoundingClientRect(); if (q.width && q.left < r.right && q.right > r.left && q.top < r.bottom && q.bottom > r.top) cov.push(`wave number ${b.textContent}`); }
          return { t: e.textContent, l: r.left, r: r.right, ml: m.left, mr: m.right, cov: [...new Set(cov)] };
        });
      });
      total += mk.length;
      for (const x of mk) {
        assert.ok(x.l >= x.ml - 1 && x.r <= x.mr + 1, `"${x.t}" is on screen (${Math.round(x.l)}–${Math.round(x.r)})`);
        assert.deepEqual(x.cov, [], `${width}x${height} ${JSON.stringify(v)}: "${x.t}" is not covered`);
        if (x.t !== '—') assert.match(x.t, AGE, `"${x.t}" gives its time and age`);
      }
    }
    assert.ok(total >= 6, `labels shown (${total})`);
    assert.deepEqual(page.errors, []);
    await ctx.close();
  });
}

test('360 px: on the warnings screen each line shows its whole area, wrapping rather than cut', async () => {
  const { ctx, page } = await open('2026-12-14T20:30:00-05:00', '?tour=0', { width: 360, height: 740 });
  await page.click('#warn-bar'); await page.waitForTimeout(300);
  const lines = await page.$$eval('#warn-list > li', els => els.map(li => { const a = li.querySelector('.wa'), r = a.getBoundingClientRect(), l = li.getBoundingClientRect(); return { text: a.textContent, cut: a.scrollWidth > a.clientWidth + 1, inside: r.left >= l.left && r.right <= l.right + 0.5, right: l.right }; }));
  assert.ok(lines.length >= 1, 'warnings listed');
  for (const l of lines) { assert.equal(l.cut, false, `not cut off: ${l.text}`); assert.ok(l.inside && l.right <= 360, `inside its line and the screen: ${l.text}`); }
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

for (const [w, hgt] of [[390, 580], [360, 740]]) test(`${w} x ${hgt}: Layers shows "More" when rows are below, and the zoom hint stands aside`, async () => {
  const { ctx, page } = await open('2026-12-14T22:30:00-05:00', '?tour=0', { width: w, height: hgt });
  await page.click('#layers-btn'); await page.waitForTimeout(300);
  await page.click('#layer-list input[data-layer="tide"]'); await page.waitForTimeout(500);
  assert.equal(await page.$eval('#layers', e => e.classList.contains('more')), true, 'a cue at the bottom edge');
  const hint = await page.$eval('#zoomhint', e => !e.hidden && getComputedStyle(e).display !== 'none');
  assert.equal(hint, false, 'the zoom hint is not drawn over the open panel');
  await page.$eval('#layers', e => { e.scrollTop = e.scrollHeight; }); await page.waitForTimeout(200);
  assert.equal(await page.$eval('#layers', e => e.classList.contains('more')), false, 'no cue at the end');
  // Every row has its own name.
  const names = await page.$$eval('#layer-list label', e => e.map(x => x.textContent.trim()));
  assert.equal(new Set(names).size, names.length, `no two rows share a name: ${names.join(', ')}`);
  assert.ok(names.includes('Wind forecast') && names.includes('Wind at stations') && names.includes('Waves at buoys') && names.includes('Current predictions'), names.join(', '));
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

for (const [w, hgt] of [[390, 580], [360, 740], [390, 844]]) test(`${w} x ${hgt}: a tapped spot stays in sight above its card, and one tap on the head shows the reasons`, async () => {
  const { ctx, page } = await open('2026-12-14T22:30:00-05:00', '?tour=0', { width: w, height: hgt });
  // Put a top spot low on the map, where the card will rise over it, and tap it.
  await page.evaluate(() => window.nvrFly([-76.37348, 39.25])); await page.waitForTimeout(800);
  let pt = await page.evaluate(() => window.nvrDotPoint());
  assert.ok(pt, 'a dot to tap');
  // Low, but where a finger can reach it: above the sign-up bar when it
  // shows (the taller bar of 18 Dec 2026 reaches higher on a short phone).
  const jb = await page.$eval('#joinbar', e => (e.offsetParent !== null && !e.hidden ? e.getBoundingClientRect().top : null));
  if (jb != null && pt.y > jb - 16) {
    const c = await page.evaluate(() => { const m = window.nvrScreen(-76.37348, 39.25), n = window.nvrScreen(-76.37348, 39.26); return (m.y - n.y) / 0.01; });
    await page.evaluate(lat => window.nvrFly([-76.37348, lat]), 39.25 - (pt.y - (jb - 16)) / c); await page.waitForTimeout(800);
    pt = await page.evaluate(() => window.nvrDotPoint());
  }
  assert.equal(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.classList.contains('maplibregl-canvas'), [pt.x, pt.y]), true, `the dot (y ${Math.round(pt.y)}) is on the open map, under no control`);
  await page.touchscreen.tap(pt.x, pt.y); await page.waitForTimeout(1800);
  assert.equal(await page.$eval('#panel', e => e.dataset.state), 'half');
  const at = await page.evaluate(() => window.nvrSpotScreen());
  const tools = await rect(page, '.tools'), tb = await rect(page, '#timebar');
  assert.ok(at.y > tools.b && at.y < tb.y, `the spot (y ${Math.round(at.y)}) shows between the keys (${Math.round(tools.b)}) and the time bar (${Math.round(tb.y)})`);
  assert.ok((await rect(page, '#ctx .head')).b <= hgt, 'the card shows the name and word');
  // The first "Working for it" reason shows on first open, also on a short phone (red team P28).
  assert.ok((await rect(page, '#ctx .helps li')).b <= hgt + 1, 'the first reason shows on first open');
  await page.click('#sheet-head'); await page.waitForTimeout(500);
  assert.ok((await rect(page, '#ctx .helps li')).b <= hgt, 'the reasons show');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

// The tap forecast card on a phone sits in the free map between the top
// controls and the sign-up bar (or the time bar): it covers none of the
// warnings pill, the Hot Map switch, Layers, the sign-up bar, the time bar
// or the locate and zoom buttons, nor the ring it was opened for; a longer card scrolls inside itself.
for (const [w, hgt] of [[360, 740], [390, 844], [390, 580]]) for (const half of [false, true]) {
  test(`${w} x ${hgt}${half ? ', sheet half open' : ''}: the tap forecast card covers no control and not its ring`, async () => {
    const { ctx, page } = await open('2026-12-14T22:30:00-05:00', '?tour=0', { width: w, height: hgt });
    if (half) { await page.click('#sheet-head'); await page.waitForTimeout(600); }
    await page.evaluate(() => window.nvrFly([-76.42, 38.75])); await page.waitForTimeout(800);
    // Then, with the sheet closed, a tap high in the free map, so the card
    // goes low, where it used to cover the locate and zoom buttons.
    for (const fy of half ? [0.55] : [0.55, 'free 0.3']) {
    const m = await rect(page, '#map');
    // A buoy marker opens the buoy's table, so a tap by a buoy moves aside.
    const clear = async y => { for (const dx of [20, -50, 80, -110]) if (!(await page.evaluate(([x, yy]) => window.nvrBuoyNear(x, yy), [m.x + m.w / 2 + dx, y]))) return m.x + m.w / 2 + dx; return m.x + m.w / 2 + 20; };
    // Both taps land in the free map, between the keys and the sign-up bar
    // (or the time bar): a tap on a control is not a tap on the map.
    const top = Math.max(m.y, (await rect(page, '.tools')).b), jOn = await page.$eval('#joinbar', e => e.offsetParent !== null && !e.hidden), bot = Math.min(m.y + m.h, (await rect(page, jOn ? '#joinbar' : '#timebar')).y);
    const ty = fy === 0.55 ? Math.min(m.y + m.h * fy, bot - 24) : top + (bot - top) * 0.3;
    await page.touchscreen.tap(await clear(ty), ty);
    await page.waitForTimeout(1800);
    assert.equal(await page.$eval('#fc-tap', e => e.hidden), false, 'the card is open');
    assert.match(await text(page, '#fc-tap'), /Forecast Tue 6 am/i);
    const g = await page.evaluate(() => {
      const r = sel => { const e = document.querySelector(sel); if (!e || e.offsetParent === null) return null; const q = e.getBoundingClientRect(); return { l: q.left, r: q.right, t: q.top, b: q.bottom }; };
      const bubbles = [...document.querySelectorAll('.fcb')].filter(e => !e.hidden).map(e => { const q = e.getBoundingClientRect(); return { l: q.left, r: q.right, t: q.top, b: q.bottom }; });
      return { card: r('#fc-tap'), ring: r('.tapring'), warn: r('#warn-bar'), heat: r('#heat-btn'), layers: r('#layers-btn'), join: r('#joinbar'), tb: r('#timebar'), zoom: r('.maplibregl-ctrl-bottom-right .maplibregl-ctrl-group'), nav: r('.nav-note'), key: r('#fc-legend'), vh: innerHeight, bubbles };
    });
    const hit = (a, b) => a && b && a.l < b.r - 1 && b.l < a.r - 1 && a.t < b.b - 1 && b.t < a.b - 1;
    // "Not for navigation" stays in sight at all times; the wave key too.
    assert.ok(g.nav, '"Not for navigation" is shown');
    for (const k of ['warn', 'heat', 'layers', 'join', 'tb', 'ring', 'zoom', 'nav', 'key']) assert.ok(!hit(g.card, g[k]), `${w}x${hgt}${half ? ' half' : ''}: the card (${Math.round(g.card.t)}–${Math.round(g.card.b)}) does not cover ${k} (${g[k] && `${Math.round(g[k].t)}–${Math.round(g[k].b)}`})`);
    assert.ok(g.ring && g.ring.b <= (g.join || g.tb).t + 1 && g.ring.t >= g.layers.b - 1, 'the ring is in the free map');
    assert.ok(!g.bubbles.some(b => hit(b, g.ring)), 'no wave number covers the ring');
    assert.ok(g.card.b - g.card.t >= 60, 'the card shows at least its first row');
    // A card taller than its room scrolls, with "More" at its foot.
    const sc = await page.$eval('#fc-tap', e => ({ more: e.classList.contains('more'), over: e.scrollHeight > e.clientHeight + 6 }));
    assert.equal(sc.more, sc.over);
    await page.click('#fc-tap-x'); await page.waitForTimeout(500);
    if (half) assert.equal(await page.$eval('#panel', e => e.dataset.state), 'half', 'the sheet is back as it was');
    }
    assert.deepEqual(page.errors, []);
    await ctx.close();
  });
}

test('a spot sent as a link opens its card on a phone, and a tap on the head stays on it', async () => {
  const { ctx, page } = await open('2026-12-14T22:30:00-05:00', '?tour=0#spot=brickhouse-bar-ground', { width: 390, height: 844 });
  await page.waitForTimeout(1000);
  assert.equal(await page.$eval('#panel', e => e.dataset.state), 'half');
  assert.match(await text(page, '#ctx h3'), /Brickhouse Bar/i);
  await page.click('#sheet-head'); await page.waitForTimeout(500);
  assert.match(await text(page, '#ctx h3'), /Brickhouse Bar/i, 'still the spot, not Conditions');
  // A link opened while the map is open.
  await page.evaluate(() => { location.hash = 'spot=thomas-point-point-3'; }); await page.waitForTimeout(800);
  assert.match(await text(page, '#ctx h3'), /Thomas Point/i);
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('390 x 580: place search raises the sheet, shows the results, and reads Pt and St', async () => {
  const { ctx, page } = await open('2026-12-14T22:30:00-05:00', '?tour=0', { width: 390, height: 580 });
  await page.click('#sheet-head'); await page.waitForTimeout(500);
  await page.click('#find-q'); await page.waitForTimeout(500);
  assert.equal(await page.$eval('#panel', e => e.dataset.state), 'full', 'the sheet rises to full');
  await page.keyboard.type('sandy pt'); await page.waitForTimeout(700);
  const rows = await page.$$eval('#find-list li', e => e.map(x => ({ t: x.innerText.replace(/\s+/g, ' '), b: x.getBoundingClientRect().bottom })));
  assert.match(rows[0]?.t || '', /^Sandy Point/, 'sandy pt finds Sandy Point');
  assert.ok(rows.filter(r => r.b <= 580).length >= 3, 'several results on screen');
  for (const [q, want] of [['thomas pt.', /^Thomas Point/], ['st michaels', /^Saint Michaels/], ['sto', /^Sto/]]) {
    await page.fill('#find-q', q); await page.waitForTimeout(500);
    assert.match(await page.$eval('#find-list li', e => e.innerText.replace(/\s+/g, ' ')), want, q);
  }
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

for (const [w, hgt] of [[360, 740], [390, 580], [1440, 900]]) test(`${w} x ${hgt}: hour ticks under the time bar, with 12p and 6p and the day marks, none overlapping`, async () => {
  const { ctx, page } = await open('2026-12-14T22:30:00-05:00', '?tour=0', { width: w, height: hgt });
  const t = await page.evaluate(() => {
    const els = [...document.querySelectorAll('#ticks .hl, #ticks span')], r = els.map(e => e.getBoundingClientRect());
    let over = 0; for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) if (r[i].left < r[j].right && r[j].left < r[i].right && r[i].top < r[j].bottom && r[j].top < r[i].bottom) over++;
    const bar = document.getElementById('timebar').getBoundingClientRect();
    return { hours: document.querySelectorAll('#ticks .hk').length, six: document.querySelectorAll('#ticks .hk.h6').length, labels: [...document.querySelectorAll('#ticks .hl')].map(e => e.textContent), days: [...document.querySelectorAll('#ticks span')].map(e => e.textContent), over, inside: r.every(x => x.left >= bar.left && x.right <= bar.right && x.bottom <= bar.bottom) };
  });
  assert.ok(t.hours >= 40, `a tick each hour (${t.hours})`);
  assert.ok(t.six >= 6, 'taller ticks every 6 hours');
  assert.ok(t.labels.includes('12p') && t.labels.includes('6p'), t.labels.join(','));
  assert.ok(t.days.includes('Wed'), 'the day marks stay');
  assert.equal(t.over, 0, 'no label on another');
  assert.ok(t.inside, 'all inside the bar');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

// Corey, 16 Dec 2026: "when we load the app first, there's like 14 of them
// ... all the way down the screen ... I want one warning at a time ... one
// bar at the top of the screen." With 1, 4, 8 and 12 warnings in force
// (8: the live-site case, twelve in the file with four already over; 12:
// sixteen in the file), first visit and return, at every size: one bar,
// one line, at most 36 px, clear of the Hot Map switch, Layers and the
// keys; the tour still opens on top on a first visit. A tap opens the
// warnings screen with every warning in force, grouped, none that has
// ended; Close brings back the same map view.
function withWarnings(n) {
  const rep = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(FIX, 'latest.json.gz'))));
  rep.alerts = n === 1 ? [rep.alerts[0]] : n === 4 ? rep.alerts : n === 8 ? W.LIVE : W.TWELVE;
  return rep;
}
// Lines on the warnings screen (one per kind and end time), and the ended ones' end times.
const GROUPS = { 1: 1, 4: 1, 8: 4, 12: 4 }, ENDED = /Mon (8|9) pm/;
async function barGeom(page) {
  return page.evaluate(() => {
    // Strict (16 Dec 2026: a 1 px overflow passed and showed "until Tue 6 p…"): the text's own width within its box.
    const fitsStrict = tx => { if (tx.scrollWidth > tx.clientWidth) return false; const g = document.createRange(); g.selectNodeContents(tx); return g.getBoundingClientRect().width <= tx.getBoundingClientRect().width + 0.01; };
    const r = e => { const q = e.getBoundingClientRect(); return { l: q.left, r: q.right, t: q.top, b: q.bottom, h: q.height }; };
    const bar = document.getElementById('warn-bar'), tx = bar?.querySelector('.tx');
    const others = ['#heat-btn', '#layers-btn', '.keys > *', '#note > *', '#fc-still'].flatMap(s => [...document.querySelectorAll(s)]).filter(e => !e.hidden && e.offsetParent && getComputedStyle(e).visibility !== 'hidden').map(e => ({ id: e.id || e.className, ...r(e) }));
    return {
      kids: [...document.getElementById('banners').children].filter(e => !e.hidden).map(e => e.className),
      text: bar?.innerText.replace(/\s+/g, ' ').trim(), bar: bar && r(bar), cut: tx && !fitsStrict(tx), txh: tx && tx.getBoundingClientRect().height,
      map: r(document.getElementById('map')), others,
    };
  });
}
const overlaps = (a, b) => a.l < b.r - 1 && b.l < a.r - 1 && a.t < b.b - 1 && b.t < a.b - 1;
for (const n of [1, 4, 8, 12]) for (const [w, hgt, q] of [[360, 740, ''], [390, 844, ''], [412, 915, ''], [390, 580, ''], [1440, 900, ''], [360, 740, '?embed=store']]) {
  test(`${n} warning${n > 1 ? 's' : ''} in force, ${w} x ${hgt}${q ? ' in the store' : ''}: one bar, one line, first visit and return; its screen lists them all`, async () => {
    serve.latest = withWarnings(n);
    try {
      const { ctx, page } = await open(W.AT, q, { width: w, height: hgt });
      // First visit: the tour opens on top as before.
      assert.ok(await page.isVisible('#tour'), 'the tour opens on a first visit');
      const onTop = await page.evaluate(() => { const t = document.getElementById('tour').getBoundingClientRect(), e = document.elementFromPoint(t.left + t.width / 2, t.top + 12); return !!e?.closest('#tour'); });
      assert.ok(onTop, 'the tour is on top');
      const skip = page.getByRole('button', { name: /^skip/i }).first();
      await skip.click(); await page.waitForTimeout(500);
      const calm = async when => {
        const g = await barGeom(page);
        assert.equal(g.kids.length, 1, `${when}: only the bar (${g.kids.join(', ')})`);
        assert.match(g.kids[0], /^warnbar (warn|calm)$/);
        assert.ok(g.bar.h <= 36, `${when}: the bar is ${g.bar.h} px tall`);
        assert.ok(!g.cut && g.txh <= 20, `${when}: one whole line (${g.text})`);
        assert.ok(g.bar.t >= g.map.t && g.bar.b <= g.map.t + 60 && g.bar.l >= g.map.l && g.bar.r <= g.map.r, `${when}: at the top of the map, inside it`);
        for (const o of g.others) assert.ok(!overlaps(g.bar, o), `${when}: the bar does not overlap ${o.id}`);
        // The Upper Bay has no warning when only the one Lower Bay advisory is in force.
        assert.match(g.text, n === 1 ? /^(No warning here · 1 elsewhere( on the Bay)?|1 warning elsewhere) ›$/ : n === 4 ? /^Small Craft Advisory( · Middle Bay)?( · until Tue 6 pm)? ›$/ : /^Gale Warning( · Middle Bay)?( · until Tue 6 am)? \+3( more)? ›$/, `${when}: ${g.text}`);
        return g;
      };
      await calm('first visit');
      await page.reload(); await page.waitForSelector('body[data-map-ready]'); await page.waitForTimeout(1200);
      assert.equal(await page.isVisible('#tour'), false, 'no tour on return');
      const g = await calm('return visit');
      // The screen: every warning in force, grouped, none ended.
      const view = await page.evaluate(() => window.nvrView());
      await page.click('#warn-bar'); await page.waitForTimeout(400);
      const s = await page.evaluate(() => {
        const el = document.getElementById('warn-screen'), q = el.getBoundingClientRect(), m = document.getElementById('map').getBoundingClientRect();
        const c = document.elementFromPoint(m.left + m.width * 0.7, m.top + m.height / 2);
        return { open: !el.hidden, l: q.left, t: q.top, w: q.width, h: q.height, title: document.getElementById('warn-title').textContent, nav: /Not for navigation/.test(el.innerText), focus: el.contains(document.activeElement),
          lines: [...document.querySelectorAll('#warn-list > li')].map(li => ({ t: li.querySelector('.wt').innerText, a: li.querySelector('.wa').innerText, here: li.classList.contains('here') })), mapSeen: !!c && !el.contains(c) };
      });
      assert.ok(s.open, 'the screen opens'); assert.equal(s.title, 'Weather warnings today'); assert.ok(s.nav, '"Not for navigation"'); assert.ok(s.focus, 'focus moves into it');
      if (w < 768) assert.ok(s.l <= 0 && s.t <= 0 && s.w >= w - 1 && s.h >= hgt - 1, 'full height on a phone');
      else { assert.ok(s.w <= 400 && s.h >= hgt - 60, 'a panel on a wide screen'); assert.ok(s.mapSeen, 'with the map still in view'); }
      assert.equal(s.lines.length, GROUPS[n], `one line per kind and end (${s.lines.map(x => x.t).join('; ')})`);
      for (const l of s.lines) assert.doesNotMatch(l.t, ENDED, `nothing ended: ${l.t}`);
      const events = [...new Set(serve.latest.alerts.filter(a => Date.parse(a.until) > Date.parse(W.AT)).map(a => a.event))];
      for (const e of events) assert.ok(s.lines.some(l => l.t.startsWith(e)), `${e} is listed`);
      // The warning on the bar is the first line, marked for the water in view.
      if (/^warnbar warn$/.test(g.kids[0])) { assert.ok(s.lines[0].here, 'the first line is for the water in view'); assert.ok(g.text.startsWith(s.lines[0].t.split(' until ')[0]), `the bar's warning first (${s.lines[0].t})`); }
      else assert.ok(!s.lines.some(l => l.here), 'none marked for the water in view');
      // For the report: lines the bar and the screen show.
      console.log(`# lines: ${n} in force, ${w}x${hgt}${q}: bar 1 + screen ${s.lines.length}`);
      if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `warn${n}-${w}x${hgt}${q ? '-embed' : ''}-screen.png`) }).catch(() => {});
      // Focus stays inside while it is open.
      for (let i = 0; i < 12; i++) await page.keyboard.press('Tab');
      assert.ok(await page.evaluate(() => document.getElementById('warn-screen').contains(document.activeElement)), 'Tab stays inside');
      await page.click('#warn-x'); await page.waitForTimeout(400);
      assert.equal(await page.isVisible('#warn-screen'), false, 'Close shuts it');
      assert.deepEqual(await page.evaluate(() => window.nvrView()), view, 'the same map view');
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'warn-bar', 'focus back on the bar');
      assert.deepEqual(page.errors, []);
      await ctx.close();
    } finally { serve.latest = null; }
  });
}

// The bar names the warning for the part of the Bay under the centre of the
// map, and follows the map as it moves (the live-site case: a different
// warning in the Upper Bay, the Middle Bay, the Lower Bay and the Potomac).
for (const [w, hgt] of [[390, 844], [360, 740], [1440, 900]]) test(`live-site case, ${w} x ${hgt}: the bar names the warning for the Upper, Middle, Lower Bay and Potomac in view; Back closes the screen`, async () => {
  serve.latest = withWarnings(8);
  try {
    const { ctx, page } = await open(W.AT, '?tour=0', { width: w, height: hgt });
    for (const [part, c] of Object.entries(W.CENTRES)) {
      await page.evaluate(c => window.nvrJump(c, 9.5), c.c); await page.waitForTimeout(700);
      const g = await barGeom(page);
      // The bar names the part of the Bay the line under the map names (16
      // Dec 2026); on a phone, at the Upper Bay centre, most places in view
      // are Middle Bay ones, and the page says so.
      const named = await page.$eval('#peek .where', e => e.textContent);
      const x = Object.values(W.CENTRES).find(y => y.part === named);
      assert.ok(x, `${part}: ${named}`);
      if (w >= 768) assert.equal(x, c, `${part}: on a wide screen the centre's own part of the Bay`);
      const [event, where, until] = x.live.split(' · ');
      // "+3": the warnings screen's other three lines (16 Dec 2026).
      if (w >= 390) assert.equal(g.text, `${x.live} +3 more ›`, part);
      else assert.match(g.text, new RegExp(`^${event}( · ${where})?( · ${until})? \\+3( more)? ›$`), `${part}: ${g.text}`);
      assert.ok(g.bar.h <= 36 && !g.cut && g.txh <= 20, `${part}: one line`);
      assert.match(await page.getAttribute('#warn-bar', 'aria-label'), new RegExp(`^Weather warning for the water in view: ${x.live}\\. 3 other warnings on the list\\.`));
      const view = await page.evaluate(() => window.nvrView());
      await page.click('#warn-bar'); await page.waitForTimeout(400);
      const first = await page.$eval('#warn-list > li', li => ({ t: li.querySelector('.wt').innerText, here: li.classList.contains('here') }));
      assert.ok(first.here && first.t.startsWith(`${event} ${until}`), `${part}: the first line is the bar's warning (${first.t})`);
      assert.match(await text(page, '#warn-sub'), new RegExp(`^4 warnings in force .*${where}`), `${part}: the screen says which water is in view`);
      if (part === 'potomac') { await page.goBack(); await page.waitForTimeout(400); assert.equal(await page.isVisible('#warn-screen'), false, 'Back closes it'); }
      else { await page.keyboard.press('Escape'); await page.waitForTimeout(300); assert.equal(await page.isVisible('#warn-screen'), false, 'Escape closes it'); }
      assert.deepEqual(await page.evaluate(() => window.nvrView()), view, `${part}: the same map view after closing`);
    }
    assert.deepEqual(page.errors, []);
    await ctx.close();
  } finally { serve.latest = null; }
});

// A warning that ends while the page is open leaves the bar and the open
// screen at the next five-minute check, and the bar names the next one.
test('live-site case: at the five-minute check an ended warning leaves the bar and the open screen', async () => {
  serve.latest = withWarnings(8);
  try {
    const { ctx, page } = await open('2026-12-15T05:50:00-05:00', '?tour=0', { width: 390, height: 844 });
    await page.evaluate(c => window.nvrJump(c, 9.5), W.CENTRES.middle.c); await page.waitForTimeout(700);
    assert.equal(await text(page, '#warn-bar'), 'Gale Warning · Middle Bay · until 6 am +3 more ›');
    await page.click('#warn-bar'); await page.waitForTimeout(300);
    assert.equal(await page.$$eval('#warn-list > li', e => e.length), 4);
    await page.clock.fastForward('15:00'); await page.waitForTimeout(800);
    assert.equal(await text(page, '#warn-bar'), 'Small Craft Advisory · Middle Bay · until 6 pm +2 more ›', 'the gale has ended');
    const lines = await page.$$eval('#warn-list > li .wt', e => e.map(x => x.innerText));
    assert.equal(lines.length, 3, lines.join('; '));
    assert.ok(!lines.some(t => t.startsWith('Gale Warning')), 'and it has left the screen');
    assert.deepEqual(page.errors, []);
    await ctx.close();
  } finally { serve.latest = null; }
});

// Red team recheck 4: station labels were left under controls or off screen
// after about one drag pan in twenty. Real drags (mouse, and touch on a
// phone), 32 of them: after each, every label shown is whole, on screen and
// uncovered.
async function touchDrag(page, x, y, dx, dy) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let i = 1; i <= 8; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx * i / 8, y: y + dy * i / 8 }] }); await page.waitForTimeout(16); }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}
for (const [w, hgt, q, touch] of [[360, 740, '?embed=store&tour=0', true], [390, 580, '?tour=0', false]]) {
  test(`${w} x ${hgt}: after 16 ${touch ? 'touch' : 'mouse'} drag pans, no station label is covered or off screen`, async () => {
    const { ctx, page } = await open('2026-12-14T22:30:00-05:00', q, { width: w, height: hgt });
    await page.evaluate(() => { for (const id of ['wind', 'water_temperature', 'waves']) { const b = document.querySelector(`#layer-list input[data-layer="${id}"]`); if (b && !b.checked) b.click(); } });
    await page.waitForTimeout(1200);
    await page.evaluate(() => { const l = document.getElementById('layers'); if (l && !l.hidden) document.getElementById('layers-btn')?.click(); });
    await toNow(page);
    const bad = []; let moved = 0;
    for (let n = 0; n < 16; n++) {
      const v0 = JSON.stringify(await page.evaluate(() => window.nvrView()));
      const dx = [70, -50, 20, -100, 60, -60, 90][n % 7], dy = [-80, 60, 180, -100, 120, -150, 40][n % 7];
      // A drag starts on open map, never on a control or a label.
      const c = await page.$eval('#map', e => {
        const r = e.getBoundingClientRect();
        for (const fy of [0.45, 0.4, 0.5, 0.35, 0.55, 0.3, 0.6]) for (const fx of [0.5, 0.35, 0.65]) { const x = r.left + r.width * fx, y = r.top + r.height * fy; if (document.elementFromPoint(x, y)?.classList.contains('maplibregl-canvas')) return { x, y }; }
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      if (touch) await touchDrag(page, c.x, c.y, dx, dy);
      else { await page.mouse.move(c.x, c.y); await page.mouse.down(); await page.mouse.move(c.x + dx, c.y + dy, { steps: 8 }); await page.mouse.up(); }
      await page.waitForTimeout(1500);
      if (JSON.stringify(await page.evaluate(() => window.nvrView())) !== v0) moved++;
      bad.push(...(await page.evaluate(() => {
        const out = [], m = document.getElementById('map').getBoundingClientRect();
        for (const e of document.querySelectorAll('button.mk')) {
          if (e.offsetParent === null || e.classList.contains('hid') || getComputedStyle(e).visibility === 'hidden') continue;
          const q = e.getBoundingClientRect();
          if (q.left < m.left - 1 || q.right > m.right + 1 || q.top < m.top - 1 || q.bottom > m.bottom + 1) { out.push(`${e.textContent} off screen`); continue; }
          for (let i = 0; i <= 12; i++) { const t = document.elementFromPoint(q.left + 2 + (q.width - 4) * i / 12, q.top + q.height / 2); if (!t || !(t === e || e.contains(t))) { out.push(`${e.textContent} under ${t ? t.id || t.className : 'nothing'}`); break; } }
        }
        return out;
      })).map(x => `pan ${n}: ${x}`));
    }
    assert.ok(moved >= 12, `the drags moved the map (${moved} of 16)`);
    assert.deepEqual(bad, []);
    assert.deepEqual(page.errors, []);
    await ctx.close();
  });
}

// Corey, 15 Dec 2026: "there always needs to be a hot map and areas
// showing". Every species in season that evening has rated places, gold and
// dots at Tue 6 am, also where few stations report (the Upper Bay, the
// catfish); a partial rating says so in the list, the card and the key, and
// is never better than Good.
test('a Hot Map shows for every species in season, and partial ratings are labelled everywhere', async () => {
  const index = JSON.parse(fs.readFileSync(path.join(FIX, 'index.json'), 'utf8'));
  const inSeason = index.species.filter(s => s.in_season).map(s => s.species);
  assert.deepEqual(inSeason.sort(), ['blue-catfish', 'channel-catfish', 'largemouth-bass', 'striped-bass', 'white-perch']);
  for (const sp of inSeason) {
    const { ctx, page } = await open('2026-12-14T22:30:00-05:00', `?tour=0&waves=0#species=${sp}`, { width: 1440, height: 900 });
    const r = await page.evaluate(() => window.nvrRated());
    assert.ok(r.rated > 0, `${sp}: places rated at Tue 6 am (${JSON.stringify(r)})`);
    const hot = await page.evaluate(() => window.nvrHot());
    assert.ok(hot.points > 0, `${sp}: gold and dots drawn (${JSON.stringify(hot)})`);
    assert.equal(await page.$eval('#t-note', e => e.hidden), true, `${sp}: no "nothing rated" note`);
    await page.evaluate(() => document.querySelector('[data-region="upper"]').click()); await page.waitForTimeout(600);
    const rows = await page.$$eval('#top li button[data-spot]', bs => bs.map(b => ({ word: b.querySelector('.word')?.innerText.replace(/\s+/g, ' ').trim(), text: b.innerText.replace(/\s+/g, ' ') })));
    assert.ok(rows.length >= 5, `${sp}: the Upper Bay list has places`);
    // Every partial row says so beside its word and on its line, is held at Good or below,
    // and no full-data row of the same word comes after a partial one.
    let seenPartial = {};
    for (const x of rows) {
      const w = x.word.replace(/ · PARTIAL$/i, '').toUpperCase(), partial = /· PARTIAL$/i.test(x.word);
      if (partial) {
        assert.match(x.text, /Partial: no .+\. Rated on |Partial: .+ was set aside: .+\. Rated on /, `${sp}: ${x.text}`);
        assert.ok(!['PRIME', 'VERY GOOD'].includes(w), `${sp}: a partial rating is never above Good (${x.word})`);
        seenPartial[w] = true;
      } else assert.ok(!seenPartial[w], `${sp}: a full-data ${w} comes before every partial ${w}`);
    }
    await ctx.close();
  }
  // A partial spot's card: the word with "Partial", what is missing and what it rests on.
  const { ctx, page } = await open('2026-12-14T22:30:00-05:00', '?tour=0&waves=0#spot=fells-point-point&species=striped-bass', { width: 390, height: 844 });
  await page.click('#sheet-head'); await page.waitForTimeout(500);
  const head = await text(page, '#ctx .head');
  assert.match(head, /^Fells Point (GOOD|FAIR|POOR) · Partial/i, head);
  // That evening Baltimore's reading was set aside (it disagreed with Tolchester Beach's), and it says so.
  assert.match(await text(page, '#ctx .partial-note'), /^Partial: no NOAA current prediction within 8 miles; Baltimore's 60\.1°F \(10:12 pm, 18 min ago\) was set aside: it disagrees with Tolchester Beach's reading\. Rated on structure, tide and light\. A partial rating is never better than Good/);
  // The key says what a fainter dot with a grey ring means.
  assert.match(await page.$eval('.key', e => e.textContent), /fainter dot with a grey ring is a partial rating/);
  await ctx.close();
});

// The cold-day case (14 Dec 2026, 10 am, the site's own ratings): partial
// places come after every full-data place, are never above the best
// full-data word that hour (largemouth bass: Fair, where 387 partial places
// were Good), and the gold heat still glows, scaled to the best word present.
test('a cold morning (10 am): full-data places first, partial never above them, and the heat glows for catfish and largemouth bass', async () => {
  serve.site = true;
  try {
    for (const sp of ['largemouth-bass', 'channel-catfish', 'blue-catfish']) {
      const { ctx, page } = await open('2026-12-14T10:00:00-05:00', `?tour=0&waves=0#species=${sp}`, { width: 1440, height: 900 });
      await page.waitForFunction(() => window.nvrHot && window.nvrHot().drawn > 0, null, { timeout: 20000 });
      const hot = await page.evaluate(() => window.nvrHot());
      assert.ok(hot.heat > 0, `${sp}: gold heat drawn (${JSON.stringify(hot)})`);
      await page.evaluate(() => document.getElementById('tab-spots').click()); await page.waitForTimeout(400);
      const rows = await page.$$eval('#top li button[data-spot]', bs => bs.map(b => b.querySelector('.word')?.innerText.replace(/\s+/g, ' ').trim().toUpperCase()));
      assert.equal(rows.length, 10, sp);
      const words = ['POOR', 'FAIR', 'GOOD', 'VERY GOOD', 'PRIME'], w = x => words.indexOf(x.replace(/ · PARTIAL$/, ''));
      const firstPartial = rows.findIndex(x => / · PARTIAL$/.test(x));
      if (firstPartial >= 0) assert.ok(rows.slice(firstPartial).every(x => / · PARTIAL$/.test(x)), `${sp}: a full-data place after a partial one: ${rows}`);
      const full = rows.filter(x => !/PARTIAL/.test(x)).map(w);
      // The heat's best word is the best word on the map at that hour.
      assert.equal(hot.top, Math.max(...rows.map(w)) + 1, `${sp}: heat scaled to the best word (${rows})`);
      // The site's own data changes with every update, so this checks the rule,
      // not one day's words: no partial word above the best measured word shown.
      if (full.length && firstPartial >= 0) assert.ok(rows.slice(firstPartial).every(x => w(x) <= Math.max(...full)), `${sp}: a partial place above the measured ones (${rows})`);
      const all = await page.evaluate(() => window.nvrRated());
      assert.ok(all && all.rated > 0, `${sp}: places rated (${JSON.stringify(all)})`);
      assert.match(await page.$eval('#glow-key', e => e.textContent), /^Glow shows the best places this hour, not a grade\./);
      assert.deepEqual(page.errors, []);
      await ctx.close();
    }
    // A partial largemouth bass card: the note, and the best window's word marked partial.
    const { ctx, page } = await open('2026-12-14T10:00:00-05:00', '?tour=0&waves=0#spot=fells-point-point&species=largemouth-bass', { width: 1440, height: 900 });
    await page.waitForSelector('#ctx .partial-note', { timeout: 20000 });
    assert.match(await text(page, '#ctx .partial-note'), /A partial rating is never better than Good, nor better than the best place with its full data in the Upper Bay this hour \(on the whole Bay when it has none\)\. Places rated on partial data come after every place with its full data\.$/);
    const strong = await page.$$eval('#ctx p strong', ps => ps.map(p => p.textContent));
    const win = strong.find(x => /^(Best window|In its best window)/.test(x));
    if (win && /, (Good|Fair|Poor)/.test(win)) assert.match(win, /, (Good|Fair|Poor) \(partial\)/, win);
    assert.deepEqual(page.errors, []);
    await ctx.close();
  } finally { serve.site = false; }
});

// A species with nothing rated at the hour says why on the time bar, never an empty map without a reason.
test('a species out of its months: the time bar and the list say why there is no Hot Map', async () => {
  const { ctx, page } = await open('2026-12-14T22:30:00-05:00', '?tour=0&waves=0#species=cobia', { width: 1440, height: 900 });
  assert.equal(await page.$eval('#t-note', e => e.hidden), false);
  assert.match(await text(page, '#t-note'), /Not rated yet: NVR doesn.t rate cobia in December/);
  await ctx.close();
});

// 16 Dec 2026, after the last check. The bar's words fit strictly (a 1 px
// overflow had cut "until Tue 6 p…" at 390 px), name the part of the Bay
// the page shows below them, and "+N" is the number of other lines on the
// warnings screen. With the live site's own file of 15 Dec 9 am (four
// cancellations, two warnings in force) and the site's own 14 Dec data at
// 10 am, at every width, in each part of the Bay.
const SIZES = [[360, 740, ''], [375, 812, ''], [390, 844, ''], [412, 915, ''], [390, 580, ''], [1440, 900, ''], [360, 740, '&embed=store']];
for (const [name, at, setup] of [
  ['live file of 15 Dec 9 am', W.AT15, () => { const rep = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(FIX, 'latest.json.gz')))); rep.alerts = W.LIVE15; serve.latest = rep; }],
  // The site's own files, with the 14 Dec report from the archive (never
  // overwritten): site/data/latest.json changes with every update.
  ['site\'s own 14 Dec data at 10 am', '2026-12-14T10:00:00-05:00', () => { serve.site = true; serve.latest = JSON.parse(fs.readFileSync(path.join(ROOT, 'archive/2026/12/14/report.json'), 'utf8')); }],
]) test(`warnings bar, ${name}: never cut off, the page's own part of the Bay, "+N" the screen's other lines`, async () => {
  setup();
  try {
    for (const [w, hgt, q] of SIZES) {
      const { ctx, page } = await open(at, `?tour=0&waves=0${q}#species=largemouth-bass`, { width: w, height: hgt });
      for (const [part, x] of Object.entries(W.CENTRES)) {
        await page.evaluate(c => window.nvrJump(c, 9.5), x.c); await page.waitForTimeout(700);
        const g = await barGeom(page), tag = `${w}x${hgt}${q} ${part}`;
        assert.ok(g.text, `${tag}: a bar`);
        assert.ok(!g.cut, `${tag}: the bar's words fit, no ellipsis (${g.text})`);
        assert.ok(!g.text.includes('…'), `${tag}: ${g.text}`);
        // The part of the Bay the bar names is the one the line below names.
        const where = await page.$eval('#peek .where', e => e.textContent).catch(() => null);
        const named = /· (Upper Bay|Middle Bay|Lower Bay|Tidal Potomac) ·/.exec(g.text)?.[1];
        if (named && where) assert.equal(named, where, `${tag}: bar ${g.text}, page ${where}`);
        // "+N": the screen lists N other lines (the calm bar: N lines elsewhere).
        const n = Number(/\+(\d+)/.exec(g.text)?.[1] || /(\d+) (?:warnings? )?elsewhere/.exec(g.text)?.[1] || 0);
        await page.click('#warn-bar'); await page.waitForTimeout(350);
        const lines = await page.$$eval('#warn-list > li', e => e.length);
        assert.equal(lines, /elsewhere/.test(g.text) ? n : n + 1, `${tag}: ${g.text} over a screen of ${lines} lines`);
        assert.match(await text(page, '#warn-sub'), new RegExp(`^${lines} warnings? in force`));
        if (name.startsWith('live')) {
          assert.equal(lines, 2, 'the cancellations are not listed');
          assert.doesNotMatch(await text(page, '#warn-screen'), /cancell?ed/i);
          assert.match(g.text, /^Gale Watch( · (Upper Bay|Middle Bay|Lower Bay|Tidal Potomac))?( · until Wed 6 pm)? \+1( more)? ›$/, tag);
        }
        await page.keyboard.press('Escape'); await page.waitForTimeout(300);
      }
      if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `bar-${name.split(' ')[0]}-${w}x${hgt}${q ? '-embed' : ''}.png`) }).catch(() => {});
      assert.deepEqual(page.errors, []);
      await ctx.close();
    }
  } finally { serve.latest = null; serve.site = false; }
});

// Prison Point is a Lower Bay place in the Weather Service's zone ANZ542,
// which config/stations.json puts in the Middle Bay. The bar named "Middle
// Bay" over its "Lower Bay" card. It now names the part of the Bay the page
// shows, and with the place open it also takes the place's own zone, so it
// agrees with the flag beside its grade.
test('Prison Point: the bar names the part of the Bay its card and the line below name', async () => {
  const rep = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(FIX, 'latest.json.gz'))));
  rep.alerts = [
    { event: 'Gale Warning', headline: 'Gale Warning (test) for ANZ542', severity: 'Moderate', area: 'Patuxent River to Broomes Island MD', zones: ['ANZ542'], ends: '2026-12-15T18:00:00-05:00', until: '2026-12-15T18:00:00-05:00', regions: ['middle'], link: 'https://forecast.weather.gov/shmrn.php?mz=anz542' },
    { event: 'Small Craft Advisory', headline: 'Small Craft Advisory (test) for the Lower Bay', severity: 'Minor', area: 'Chesapeake Bay from Drum Point MD to Smith Point VA', zones: ['ANZ534', 'ANZ543'], ends: '2026-12-15T18:00:00-05:00', until: '2026-12-15T18:00:00-05:00', regions: ['lower'], link: 'https://forecast.weather.gov/shmrn.php?mz=anz534' },
  ];
  serve.latest = rep;
  try {
    for (const [w, hgt] of [[390, 844], [1440, 900]]) {
      const { ctx, page } = await open('2026-12-14T22:30:00-05:00', '?tour=0#spot=prison-point-point&species=striped-bass', { width: w, height: hgt });
      await page.waitForSelector('#ctx .head', { timeout: 20000 }); await page.waitForTimeout(600);
      assert.match(await text(page, '#ctx p.sub'), /· Lower Bay ·/);
      const bar = await text(page, '#warn-bar');
      assert.match(bar, /^Gale Warning · Lower Bay · until Tue 6 pm \+1 more ›$/, `the place's own zone's warning, named Lower Bay as its card is: ${bar}`);
      assert.doesNotMatch(bar, /Middle Bay/);
      // Back on the map, centred on Prison Point: the bar and the line below name the same part of the Bay.
      await page.click('[data-back]'); await page.waitForTimeout(400);
      await page.evaluate(() => window.nvrJump([-76.6066, 38.4482], 11)); await page.waitForTimeout(800);
      const where = await page.$eval('#peek .where', e => e.textContent);
      const b2 = await text(page, '#warn-bar');
      if (/· (Upper Bay|Middle Bay|Lower Bay|Tidal Potomac) ·/.test(b2)) assert.ok(b2.includes(`· ${where} ·`), `bar ${b2}, line below ${where}`);
      else assert.match(b2, /^No warning here/);
      assert.deepEqual(page.errors, []);
      await ctx.close();
    }
  } finally { serve.latest = null; }
});

// The warnings panel on a wide screen is a dialog beside the map: a press
// on the map, or on the bar, while it is open closes it (16 Dec 2026: the
// map stayed clickable under it). On a phone it is the whole screen.
test('desktop warnings panel: a click on the map or on the bar closes it', async () => {
  serve.latest = withWarnings(8);
  try {
    const { ctx, page } = await open(W.AT, '?tour=0', { width: 1440, height: 900 });
    await page.click('#warn-bar'); await page.waitForTimeout(400);
    assert.equal(await page.isVisible('#warn-screen'), true);
    assert.equal(await page.getAttribute('#warn-screen', 'aria-modal'), 'true');
    const m = await page.$eval('#map', e => { const r = e.getBoundingClientRect(); return { x: r.right - 200, y: r.top + r.height / 2 }; });
    await page.mouse.click(m.x, m.y); await page.waitForTimeout(400);
    assert.equal(await page.isVisible('#warn-screen'), false, 'a click on the map closes it');
    assert.ok(!(await page.evaluate(() => document.getElementById('warn-screen').contains(document.activeElement))), 'focus is not held in a closed panel');
    await page.click('#warn-bar'); await page.waitForTimeout(400);
    assert.equal(await page.isVisible('#warn-screen'), true, 'the bar opens it');
    await page.click('#warn-bar'); await page.waitForTimeout(400);
    assert.equal(await page.isVisible('#warn-screen'), false, 'the bar closes it again');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'warn-bar', 'focus back on the bar');
    // A click inside the panel keeps it open.
    await page.click('#warn-bar'); await page.waitForTimeout(400);
    await page.click('#warn-list .wmore'); await page.waitForTimeout(200);
    assert.equal(await page.isVisible('#warn-screen'), true, 'Details keeps it open');
    assert.deepEqual(page.errors, []);
    await ctx.close();
  } finally { serve.latest = null; }
});

// 16 Dec 2026: the hour cap for partial ratings is per part of the Bay, so
// a part's list leads with its best word, and no partial place there glows
// above it (blue catfish, Potomac and Lower Bay, 10 am 14 Dec: the lists
// led with Poor while 86 and 168 partial Good places were brightest). And
// the heat: words two or more below the hour's best keep their own weight.
test('14 Dec 10 am: each part of the Bay\'s list leads with its best word, and no partial dot there is brighter', async () => {
  serve.site = true;
  try {
    for (const sp of ['blue-catfish', 'channel-catfish', 'largemouth-bass', 'white-perch', 'striped-bass']) {
      const { ctx, page } = await open('2026-12-14T10:00:00-05:00', `?tour=0&waves=0#species=${sp}`, { width: 1440, height: 900 });
      await page.evaluate(() => document.getElementById('tab-spots').click()); await page.waitForTimeout(400);
      const words = ['POOR', 'FAIR', 'GOOD', 'VERY GOOD', 'PRIME'];
      for (const rg of ['upper', 'middle', 'lower', 'potomac']) {
        const best = await page.evaluate(r => window.nvrBestIn(r), rg);
        if (!best.full && !best.partial) continue;
        await page.click(`#region-chips [data-region="${rg}"]`); await page.waitForTimeout(500);
        const first = await page.$eval('#top li button[data-spot] .word', e => e.innerText.replace(/\s+/g, ' ').trim().toUpperCase()).catch(() => null);
        assert.ok(first, `${sp} ${rg}: a list`);
        const w = words.indexOf(first.replace(/ · PARTIAL$/, '')) + 1;
        if (best.full) {
          assert.equal(w, best.full, `${sp} ${rg}: the list leads with the best full-data word (${first})`);
          assert.ok(best.partial <= best.full, `${sp} ${rg}: no partial dot brighter than the measured places (${JSON.stringify(best)})`);
        }
      }
      await page.click('#region-chips [data-region="all"]'); await page.waitForTimeout(300);
      assert.deepEqual(page.errors, []);
      await ctx.close();
    }
    // Blue catfish in the Potomac and the Lower Bay: Poor, like their measured places.
    const { ctx, page } = await open('2026-12-14T10:00:00-05:00', '?tour=0&waves=0#species=blue-catfish', { width: 1440, height: 900 });
    for (const rg of ['potomac', 'lower']) assert.deepEqual(await page.evaluate(r => window.nvrBestIn(r), rg), { full: 1, partial: 1 }, rg);
    await ctx.close();
    // The heat: channel catfish's best word is Good, so its Poor places have no heat; striped bass as before.
    for (const [sp, top] of [['channel-catfish', 3], ['striped-bass', 5]]) {
      const { ctx: c2, page: p2 } = await open('2026-12-14T10:00:00-05:00', `?tour=0&waves=0#species=${sp}`, { width: 1440, height: 900 });
      await p2.waitForFunction(() => window.nvrHot && window.nvrHot().drawn > 0, null, { timeout: 20000 });
      const hot = await p2.evaluate(() => window.nvrHot());
      assert.equal(hot.top, top, sp);
      assert.ok(hot.heat > 0 && hot.heat < hot.points, `${sp}: the heat picks out the best places (${hot.heat} of ${hot.points})`);
      await c2.close();
    }
  } finally { serve.site = false; }
});
