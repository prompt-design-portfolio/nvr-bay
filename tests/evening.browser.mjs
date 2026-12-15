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
// A test can serve its own copy of the report (`serve.latest`), or the site's
// own committed files with no fixture at all (`serve.site`).
const serve = { latest: null, site: false };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/data/latest.json' && serve.latest) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(serve.latest)); }
  const fx = serve.site ? null : OVER[p] || (/^\/map\/fc\/(wind|waves|water)\/\d\d\.png$/.test(p) ? p.slice(5) : null);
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
    const u = await page.$eval('#t-upd', e => { const r = e.getBoundingClientRect(), b = document.getElementById('time-info-btn').getBoundingClientRect(); return { r: r.right, b: b.left, sw: e.scrollWidth, cw: e.clientWidth }; });
    assert.ok(u.r <= u.b + 1 && u.sw <= u.cw + 1, `${width}: the update line is not cut off (${JSON.stringify(u)})`);
    assert.deepEqual(page.errors, []);
    await ctx.close();
  }
});

// Plan 1h, by the clock (red team P10): a morning visit whose 4:30 am update
// did not come in opens on now, not on the next morning, and the update line
// says the update is late; the store's embed shows the same line.
test('a missed update: a 9 am visit opens on now and says the 4:30 am update is late', async () => {
  for (const q of ['?tour=0&waves=0', '?embed=store&tour=0&waves=0']) {
    const { ctx, page } = await open('2026-12-15T09:00:00-05:00', q);
    assert.equal(await text(page, '#time-label'), 'Tue 9 am');
    assert.equal(await text(page, '#time-kind'), 'Now');
    assert.ok(await page.isVisible('#t-upd'));
    assert.match(await text(page, '#t-upd'), /^Updated Mon 10:20 pm\. The 4:30 am update has not come in yet$/);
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

// Plan 1c: a warning that ends leaves the grade flags and "Working against
// it" at the same time as the pill; a reissue of the same warning for the
// same area with a new end time counts once, with the later end.
test('an ended warning leaves the flags and the open spot with the pill; a reissue counts once', async () => {
  const rep = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(FIX, 'latest.json.gz'))));
  const zones = [...new Set(rep.alerts.flatMap(a => a.zones))], a0 = rep.alerts[0];
  rep.alerts.push({ event: 'Gale Warning', headline: 'Gale Warning (test)', area: 'Every Maryland Bay zone (test)', zones, ends: '2026-12-14T20:40:00-05:00', until: '2026-12-14T20:40:00-05:00', regions: ['upper', 'middle', 'lower', 'potomac'], link: 'https://www.weather.gov/lwx/' },
    { ...a0, ends: '2026-12-15T21:00:00-05:00', until: '2026-12-15T21:00:00-05:00', headline: `${a0.headline} (reissued)` });
  serve.latest = rep;
  try {
    const { ctx, page } = await open('2026-12-14T20:30:00-05:00', '?tour=0&waves=0#spot=thomas-point-shoal-shoal&species=striped-bass', { width: 1440, height: 900 });
    await toNow(page);
    assert.match(await text(page, '#banners .pill.adv.mini'), /^5 weather warnings in force/, 'four advisories (the reissue counted once) and the gale');
    await page.click('#banners .pill.adv.mini button'); await page.waitForTimeout(200);
    assert.ok((await page.$$eval('#banners .pill.adv:not(.mini) .tx', e => e.map(x => x.textContent))).includes(`Small Craft Advisory until Tue 9 pm · Lower Bay`), 'the reissue\'s later end is kept');
    assert.equal(await text(page, '#ctx .head .flag'), 'Gale Warning');
    assert.match(await text(page, '#ctx ul.hurts'), /Gale Warning in force until Mon 8:40 pm/);
    await page.clock.fastForward('16:00'); await page.waitForTimeout(800);
    assert.match(await text(page, '#banners .pill.adv.mini'), /^4 weather warnings in force/);
    assert.equal(await text(page, '#ctx .head .flag'), 'Small Craft Advisory', 'the spot\'s flag follows the pill');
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
test('a temperature set aside for disagreeing with a neighbour is named as such', async () => {
  const { ctx, page } = await open('2026-12-14T22:30:00-05:00', '?tour=0&waves=0#spot=tolchester-artificial-reef-reef&species=striped-bass', { width: 1440, height: 900 });
  await page.waitForSelector('#ctx .head', { state: 'attached' });
  const t = await text(page, '#ctx');
  assert.match(t, /Not rated today: Tolchester Beach's 50\.0°F \(10:06 pm, 24 min ago\) was set aside: it disagrees with Baltimore's reading\./);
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
  assert.doesNotMatch(rep, /(^|[^,] )Tides at Annapolis: /);
  await ctx.close();
});

// Red team P35 with the committed report, kept before reports held their
// season calendar: the spot card and the Report still say the same.
test('an older report with no calendar of its own: the card and the Report say the same rockfish line', async () => {
  serve.site = true;
  try {
    const { ctx, page } = await open('2026-12-14T12:10:00-05:00', '?tour=0&waves=0#spot=thomas-point-shoal-shoal&species=striped-bass');
    await page.waitForSelector('#ctx p.line', { state: 'attached', timeout: 20000 });
    const card = await page.$$eval('#ctx p.line', ps => ps.map(p => p.textContent.trim()).filter(t => /Striped bass:/.test(t)));
    await page.evaluate(() => document.getElementById('tab-report').click()); await page.waitForTimeout(400);
    const rep = await page.$$eval('#pane-report p.line', ps => ps.map(p => p.textContent.trim()).filter(t => /Striped bass:/.test(t)));
    assert.equal(card.length, 1);
    assert.ok(rep.length >= 1 && rep.every(t => t.endsWith(card[0])), `card "${card[0]}", Report ${JSON.stringify(rep)}`);
    assert.deepEqual(page.errors, []);
    await ctx.close();
  } finally { serve.site = false; }
});
