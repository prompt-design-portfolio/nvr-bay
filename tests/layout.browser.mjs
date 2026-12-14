// The Hot Map's layout in a real browser (Chromium through Playwright).
// Run: npm run test:layout. Not part of `npm test`, which the 4:35 am job
// runs without a browser; run this before changing the map page.
//
// The map is the screen (Corey, 13 Dec 2026): on a phone the map must be at
// least 60% of the screen height on first load; on a tablet or desktop the
// list sits beside the map, not stacked above or below it. Everything else
// lives in the tabbed panel (Spots, Conditions, Report, About), so the page
// itself never scrolls and a finger on the map only ever moves the map.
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
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = createRequire(process.cwd() + '/')('playwright')); }

// The ratings files are built from the archive, not kept in the repository.
if (!fs.existsSync(path.join(SITE, 'map/ratings/index.json'))) execFileSync('node', ['src/run.mjs', '--rebuild-map'], { cwd: ROOT, stdio: 'ignore' });

// A static server like GitHub Pages: compressed text files, byte ranges for the map tiles.
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.pmtiles': 'application/octet-stream' };
const server = http.createServer((req, res) => {
  let f = path.join(SITE, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
  if (!f.startsWith(SITE) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  const size = fs.statSync(f).size, type = TYPES[path.extname(f)] || 'application/octet-stream';
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
  if (m) { const a = +m[1], b = m[2] ? +m[2] : size - 1; res.writeHead(206, { 'content-type': type, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 }); return fs.createReadStream(f, { start: a, end: b }).pipe(res); }
  if (/\.(html|js|css|json)$/.test(f)) { const z = zlib.gzipSync(fs.readFileSync(f)); res.writeHead(200, { 'content-type': type, 'content-encoding': 'gzip' }); return res.end(z); }
  res.writeHead(200, { 'content-type': type, 'content-length': size }); fs.createReadStream(f).pipe(res);
});
await new Promise(r => server.listen(0, r));
const URL_ = `http://localhost:${server.address().port}/map/`;
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
after(async () => { await browser.close(); server.close(); });

async function open(width, height, phone = true, query = '') {
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone });
  const page = await ctx.newPage(); page.errors = []; page.on('pageerror', e => page.errors.push(e.message));
  await page.goto(URL_ + query); await page.waitForSelector('body[data-map-ready]', { timeout: 60000 });
  await page.waitForTimeout(500);
  return { ctx, page };
}
const box = (page, sel) => page.$eval(sel, el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });

for (const [w, h] of [[390, 844], [412, 915]]) {
  test(`phone ${w} x ${h}: the map is at least 60% of the screen on first load`, async () => {
    const { ctx, page } = await open(w, h);
    const map = await box(page, '#map');
    assert.ok(map.h >= 0.6 * h, `map ${Math.round(map.h)} px of ${h} (${Math.round(100 * map.h / h)}%)`);
    assert.ok(map.y <= 60, `the map starts under a slim header (at ${Math.round(map.y)} px)`);
    assert.ok(map.w >= w - 1, 'the map is the full width');
    // Only small things float over it: nothing but the sheet's one line below it.
    const sheet = await box(page, '#panel');
    assert.ok(sheet.h <= 80, `the sheet starts closed (${Math.round(sheet.h)} px)`);
    assert.equal(await page.$eval('#panel', el => el.dataset.state), 'closed');
    assert.ok(await page.isVisible('.nav-note'), '"Not for navigation" is on the map');
    // Warnings sit at the top; the bottom of the map is the sign-up box.
    const note = await box(page, '.nav-note'), join = await box(page, '#joinbar');
    assert.ok(note.y + note.h < map.y + map.h * 0.4, '"Not for navigation" is at the top of the map');
    assert.ok(join.y > map.y + map.h * 0.6 && join.x >= 0 && join.x + join.w <= w, 'the sign-up box is at the bottom of the map, on screen');
    assert.ok(await page.isVisible('#joinbar-email') && await page.isVisible('#joinbar button'), 'it has an email field and a Join button');
    assert.equal(await page.$$eval('#peek .adv', e => e.filter(x => !/not read/.test(x.textContent)).length), 0, 'an advisory is not repeated in the bottom line');
    if (await page.$('#banners .pill.adv')) assert.ok((await box(page, '#banners .pill.adv')).y < map.y + map.h * 0.3, 'the advisory stays at the top');
    // The sheet opens to half with the map still visible above it, and a spot tapped there flies the map and closes it.
    await page.click('#sheet-head'); await page.waitForTimeout(400);
    assert.equal(await page.$eval('#panel', el => el.dataset.state), 'half');
    assert.ok((await box(page, '#map')).h >= 0.4 * h, 'half: the map is still visible above the sheet');
    await page.click('#top li button'); await page.waitForTimeout(400);
    assert.equal(await page.$eval('#panel', el => el.dataset.state), 'closed', 'a spot tapped in the list drops the sheet to closed');
    assert.match(await page.innerText('#peek'), /Why/);
    assert.deepEqual(page.errors, []);
    await ctx.close();
  });

  test(`phone ${w} x ${h}: the page never scrolls; four tabs hold everything`, async () => {
    const { ctx, page } = await open(w, h);
    const scroll = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
    assert.ok(scroll <= 1, `the page itself does not scroll (${scroll} px too tall)`);
    // The closed line is the day in one line, from measured and official values only.
    const peek = await page.innerText('#peek');
    const data = await page.evaluate(() => fetch('../data/latest.json').then(r => r.json()));
    const temps = data.regions.flatMap(r => r.stations).map(s => s.readings.water_temperature).filter(r => r?.ok).map(r => `${r.value.toFixed(1)}°F`);
    const t = /Water (\d+\.\d°F)/.exec(peek);
    assert.ok(t && temps.includes(t[1]), `the summary's water temperature is a station's own reading (${peek})`);
    // An advisory in force is the pill at the top of the map (never hidden), and is not repeated in the bottom line.
    const top = await page.innerText('#banners');
    for (const a of data.alerts || []) if (a.regions.includes('middle')) { assert.ok(top.includes(a.event), 'an advisory for the part in view is in the pill at the top'); assert.ok(!peek.includes(a.event), 'and not repeated in the summary'); }
    await page.click('#sheet-head'); await page.waitForTimeout(350);
    for (const tab of ['spots', 'conditions', 'report', 'about']) {
      await page.click(`#tab-${tab}`); await page.waitForTimeout(250);
      assert.equal(await page.getAttribute(`#tab-${tab}`, 'aria-selected'), 'true');
      assert.ok(await page.isVisible(`#pane-${tab}`), `${tab} pane shows`);
      assert.ok((await page.innerText(`#pane-${tab}`)).length > 40, `${tab} pane has content`);
    }
    assert.match(await page.innerText('#pane-about'), /Not for navigation/);
    assert.ok(await page.$('#pane-about a[href="about.html"]'), 'About links to the full rules, sources and licences');
    // The last tab is remembered.
    await page.reload(); await page.waitForSelector('body[data-ready]'); await page.click('#sheet-head'); await page.waitForTimeout(350);
    assert.equal(await page.getAttribute('#tab-about', 'aria-selected'), 'true', 'the last tab is remembered');
    assert.deepEqual(page.errors, []);
    await ctx.close();
  });

  test(`phone ${w} x ${h}: region chips, Conditions cards, context and back, the plain list, the sign-up`, async () => {
    const { ctx, page } = await open(w, h);
    await page.click('#sheet-head'); await page.waitForTimeout(350);
    // A region chip filters every tab.
    await page.click('[data-region="upper"]'); await page.waitForTimeout(500);
    await page.click('#tab-spots'); await page.waitForTimeout(250);
    const rows = await page.$$eval('#top li', els => els.map(e => e.querySelector('.rs').textContent));
    assert.ok(rows.length && rows.every(r => r.includes('Upper Bay')), 'Spots shows only the Upper Bay');
    await page.click('#tab-conditions'); await page.waitForTimeout(250);
    assert.match(await page.innerText('#cond-where'), /^Upper Bay/);
    const IDS = ['forecast', 'river', 'salinity', 'sun', 'tide', 'water', 'waves', 'wind'];
    assert.deepEqual(await page.$$eval('#cards .ccard', e => e.map(x => x.dataset.card)).then(ids => [...ids].sort()),
      IDS, 'eight cards: tide, wind, water, waves, salinity, river, sun and moon, forecast');
    await page.click('[data-card="wind"]'); await page.waitForTimeout(300);
    assert.equal(await page.isChecked('#layer-list [data-layer="wind"]'), true, 'tapping a card switches its layer on');
    assert.match(await page.innerText('#cond-detail'), /wind/i);
    // Switched-on layers label each station with its own reading, buoys included.
    const labels = await page.$$eval('.mk', e => e.map(x => x.textContent));
    assert.ok(labels.some(t => / kn$/.test(t)), `wind readings labelled on the map (${labels.join(', ')})`);
    await page.click('[data-card="waves"]'); await page.waitForTimeout(300);
    const waves = await page.$$eval('.mk', e => e.map(x => x.textContent));
    assert.ok(waves.some(t => / ft/.test(t)), `wave heights from the buoys are labelled (${waves.join(', ')})`);
    await page.click('#tab-report'); await page.waitForTimeout(300);
    assert.deepEqual(await page.$$eval('[data-region-sec]', e => e.map(x => x.dataset.regionSec)), ['upper'], 'Report shows only the Upper Bay');
    await page.click('[data-region="all"]'); await page.waitForTimeout(500);
    assert.equal(await page.$$eval('[data-region-sec]', e => e.length), 4, 'All: every part of the Bay, the one in view first and open');
    // A spot opens in context; Back returns to the tab.
    await page.click('#tab-spots'); await page.waitForTimeout(250);
    await page.click('#top li button'); await page.waitForTimeout(400);
    await page.click('#sheet-head'); await page.waitForTimeout(350);
    assert.ok(await page.isVisible('#ctx'), 'the spot fills the panel');
    assert.ok(!(await page.isVisible('#pane-spots')));
    await page.click('#ctx [data-mine]'); await page.waitForTimeout(200);
    await page.click('#ctx [data-back]'); await page.waitForTimeout(300);
    assert.ok(await page.isVisible('#pane-spots'), 'Back returns to the full list');
    // One gentle prompt, after saving a spot.
    assert.ok(await page.isVisible('#prompt .prompt'), 'the waiting-list prompt shows after a spot is saved');
    await page.click('#prompt .x'); await page.waitForTimeout(200);
    assert.ok(!(await page.isVisible('#prompt .prompt')));
    // The plain list holds zones and places.
    await page.click('#list summary'); await page.waitForTimeout(200);
    assert.ok(await page.$$eval('#list-body tbody tr', e => e.length) > 60, 'zones and places in the plain list');
    // The waiting-list button opens the sign-up in the panel; it is about the baits.
    await page.click('.morning'); await page.waitForTimeout(300);
    assert.match(await page.innerText('#ctx'), /Join the NVR Baits waiting list/i);
    assert.doesNotMatch(await page.innerText('#ctx'), /morning report/i);
    assert.deepEqual(page.errors, []);
    await ctx.close();
  });
}

for (const [w, h] of [[820, 1180], [1440, 900]]) {
  test(`${w} x ${h}: the list sits beside the map`, async () => {
    const { ctx, page } = await open(w, h, false);
    const map = await box(page, '#map'), panel = await box(page, '#panel');
    assert.ok(panel.x + panel.w <= map.x + 1, 'the panel is to the left of the map');
    assert.ok(map.h >= 0.8 * h && map.y + map.h <= h + 1, `the map fills the height and no more (${Math.round(map.h)} px)`);
    for (const tab of ['spots', 'conditions', 'report', 'about']) { await page.click(`#tab-${tab}`); await page.waitForTimeout(250); assert.ok(await page.isVisible(`#pane-${tab}`), `${tab} in the side panel`); }
    assert.ok((await box(page, '#map')).w > 0.5 * w, 'the map keeps its place beside the tabs');
    assert.deepEqual(page.errors, []);
    await ctx.close();
  });
}

// Inside the store's Bay page (option B, owners 14 Dec 2026) the store carries
// Shopify's own sign-up form, so the map's own sign-up never shows there; the
// warnings at the top stay. No draft tag anywhere once the owners approved.
test('store page frame (?embed=store): no sign-up of its own, warnings kept, no draft tag', async () => {
  const { ctx, page } = await open(390, 844, true, '?embed=store');
  assert.ok(await page.$eval('body', b => b.classList.contains('embed')));
  for (const sel of ['#joinbar', '.morning']) assert.ok(!(await page.isVisible(sel)), `${sel} hidden in the store page`);
  assert.ok(await page.isVisible('.nav-note'), 'Not for navigation stays');
  assert.equal(await page.$('.draft'), null, 'no draft tag');
  assert.ok((await box(page, '#map')).h >= 0.6 * 844);
  assert.deepEqual(page.errors, []);
  await ctx.close();
});
test('on its own address the sign-up box is about the waiting list', async () => {
  const { ctx, page } = await open(412, 915);
  assert.match(await page.innerText('#joinbar'), /Join the waiting list/);
  assert.equal(await page.$('.draft'), null, 'no draft tag');
  await ctx.close();
});
