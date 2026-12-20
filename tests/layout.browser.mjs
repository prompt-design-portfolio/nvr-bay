// The Hot Map's layout in a real browser (Chromium through Playwright).
// Run: npm run test:layout. Not part of `npm test`, which the checks
// (checks.yml) run without a browser; run this before changing the map page.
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

// spots.json (The First 1,000 spots open) is written by the scheduled job,
// not kept here: by default the page finds none (no number), so these checks
// never depend on a file left in the tree. A test can pass its own body.
async function open(width, height, phone = true, query = '', spots = null) {
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone, serviceWorkers: 'block' });
  await routeSpots(ctx, spots);
  // These checks need rated spots. Striped bass, the first-visit fish, is not
  // rated while the owners' season calendar is empty, so open on white perch.
  await ctx.addInitScript(() => { if (!localStorage.getItem('nvr-hot-species')) localStorage.setItem('nvr-hot-species', JSON.stringify('white-perch')); });
  const page = await ctx.newPage(); page.errors = []; page.on('pageerror', e => page.errors.push(e.message));
  await page.goto(URL_ + (query ? query + '&' : '?') + 'waves=0&tour=0'); await page.waitForSelector('body[data-map-ready]', { timeout: 60000 });
  await page.waitForTimeout(500);
  return { ctx, page };
}
async function routeSpots(ctx, body) {
  await ctx.route('**/map/spots.json', r => body == null ? r.fulfill({ status: 404, body: '' })
    : r.fulfill({ contentType: 'application/json', body: typeof body === 'string' ? body : JSON.stringify(body) }));
}
const box = (page, sel) => page.$eval(sel, el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, r: r.right, b: r.bottom }; });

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
    if (await page.$('#warn-bar')) assert.ok((await box(page, '#warn-bar')).y < map.y + map.h * 0.3, 'the warnings bar stays at the top');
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
    // The closed line is the day in one line, from measured and official
    // values only. It follows the time bar: on the current hour it gives the
    // stations' own readings with when they were measured; ahead, a forecast.
    if (await page.$eval('#time-kind', e => e.textContent) !== 'Now') assert.match(await page.innerText('#peek'), /Forecast/i, 'an hour ahead is labelled Forecast');
    for (let i = 0; i < 60 && !(await page.$eval('#t-prev', e => e.disabled)); i++) await page.click('#t-prev');
    await page.waitForTimeout(300);
    const peek = await page.innerText('#peek');
    if (/Water \d/.test(peek)) assert.match(peek, /measured \d{1,2}(:\d\d)? (am|pm)|(am|pm), \d+ (min|h|days) ago/, 'with when it was measured');
    const data = await page.evaluate(() => fetch('../data/latest.json').then(r => r.json()));
    const temps = data.regions.flatMap(r => r.stations).map(s => s.readings.water_temperature).filter(r => r?.ok).map(r => `${r.value.toFixed(1)}°F`);
    const t = /Water (\d+\.\d°F)/.exec(peek);
    assert.ok(t && temps.includes(t[1]), `the summary's water temperature is a station's own reading (${peek})`);
    // A warning in force is the one bar at the top of the map (never hidden);
    // its screen lists every one, and none is repeated in the bottom line.
    const live = (data.alerts || []).filter(a => Date.parse(a.until || a.ends || a.expires) > Date.now());
    if (live.length) {
      assert.ok(await page.isVisible('#warn-bar'), 'one bar at the top');
      await page.click('#warn-bar'); await page.waitForTimeout(300);
      const top = await page.innerText('#warn-screen');
      for (const a of live) { assert.ok(top.includes(a.event), 'every warning is on the warnings screen'); assert.ok(!peek.includes(a.event), 'and not repeated in the summary'); }
      await page.click('#warn-x'); await page.waitForTimeout(200);
    }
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
    // Switched-on layers label each station with its own reading, buoys included
    // (with its time and age once the reading is from an earlier day).
    const labels = await page.$$eval('.mk', e => e.map(x => x.textContent));
    assert.ok(labels.some(t => / kn($| · )/.test(t)), `wind readings labelled on the map (${labels.join(', ')})`);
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
    assert.doesNotMatch(await page.textContent('#list-body'), /\bnull\b/, 'no stray null in the plain list');
    // The waiting-list button opens the sign-up in the panel; it is about the baits.
    // On a phone it shows with the sheet full, on its own line (red team P39).
    assert.ok(!(await page.isVisible('.morning')), 'the Join chip steps aside while the sheet is half way');
    await page.dispatchEvent('#sheet-head', 'keydown', { key: 'ArrowUp' }); await page.waitForTimeout(400);
    assert.equal(await page.$eval('#panel', e => e.dataset.state), 'full');
    await page.click('.morning'); await page.waitForTimeout(300);
    assert.match(await page.innerText('#ctx'), /Join The First 1,000/i);
    // One offer wording everywhere (plan 4d); the secrecy as a perk (4a);
    // what a peanut bunker is, in words only (4c).
    const join = await page.innerText('#ctx');
    assert.match(join, /The First 1,000: one week early \+ 15% off the first drop/i);
    assert.match(join, /under wraps until launch/);
    assert.match(join, /and The First 1,000 see it before anyone else/);
    assert.match(join, /young Atlantic menhaden/);
    assert.match(join, /The Hot Map is free, whether you join or not/);
    assert.doesNotMatch(join, /\b\d+(\.\d+)?\s*(-|\u2011)?\s*(inch|in\.|")|colou?rs?\b|\$\d/i, 'no size, colour or price');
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

// On the store's password page (owners, 13 Dec 2026) the map is the whole
// screen on every screen size, so its own sign-up box shows and hands the
// email to the store's Shopify form (Corey, 13 Dec 2026: desktop works like
// the phone). Warnings stay; no draft tag.
test('store frame on a phone: the sign-up box shows, warnings kept, no draft tag', async () => {
  const { ctx, page } = await open(390, 844, true, '?embed=store');
  assert.ok(await page.$eval('body', b => b.classList.contains('embed')));
  assert.ok(await page.isVisible('#joinbar'), 'the map carries the sign-up on a phone');
  assert.match(await page.innerText('#joinbar'), /The First 1,000/i);
  assert.ok(await page.isVisible('.nav-note'), 'Not for navigation stays');
  assert.equal(await page.$('.draft'), null, 'no draft tag');
  assert.ok((await box(page, '#map')).h >= 0.6 * 844);
  assert.deepEqual(page.errors, []);
  await ctx.close();
});
test('store frame on a wide screen: the map carries the sign-up, as on a phone', async () => {
  const { ctx, page } = await open(1440, 900, false, '?embed=store');
  assert.ok(await page.isVisible('#joinbar'), 'the map carries the sign-up on a wide screen too');
  assert.match(await page.innerText('#joinbar'), /The First 1,000/i);
  assert.ok(await page.isVisible('.nav-note'));
  assert.ok((await box(page, '#map')).h >= 0.6 * 900);
  await ctx.close();
});

// Nothing a visitor can tap leads to the map's own host or its repository,
// and Share sends an nvrbaits.com address (Corey, 13 Dec 2026).
test('links stay on nvrbaits.com or the official sources; Share sends nvrbaits.com', async () => {
  const { ctx, page } = await open(390, 844, true, '?embed=store');
  await page.evaluate(() => { navigator.share = undefined; navigator.canShare = undefined;
    window.__copied = []; Object.defineProperty(navigator, 'clipboard', { value: { writeText: t => { window.__copied.push(t); return Promise.resolve(); } } }); });
  for (const tab of ['spots', 'conditions', 'report', 'about']) { await page.evaluate(t => document.getElementById('tab-' + t)?.click(), tab); await page.waitForTimeout(200); }
  const hrefs = await page.$$eval('a[href]', as => as.map(a => a.href));
  const bad = hrefs.filter(u => /github|prompt-design/i.test(u));
  assert.deepEqual(bad, [], 'no link to the map host or repository');
  assert.match(await page.getAttribute('#rules-link', 'href'), /^about\.html\?embed=store#rules-/);
  assert.equal(await page.getAttribute('#about-link', 'href'), 'about.html?embed=store');
  await page.evaluate(() => document.getElementById('tab-spots').click());
  await page.waitForSelector('#top [data-spot]', { state: 'attached' }); await page.evaluate(() => document.querySelector('#top [data-spot]').click()); await page.waitForSelector('[data-share]', { state: 'attached' });
  await page.evaluate(() => { HTMLAnchorElement.prototype.click = function () {}; });
  await page.evaluate(() => document.querySelector('[data-share]').click()); await page.waitForFunction(() => window.__copied.length > 0, null, { timeout: 20000 });
  const url = await page.evaluate(() => window.__copied[0]);
  assert.match(url, /^https:\/\/nvrbaits\.com\/#spot=[\w%.-]+&species=[\w-]+$/);
  await ctx.close();
});
test('How it works: every species\' rules in full, links kept inside the store page', async () => {
  const { ctx, page } = await open(390, 844, true, '');
  await page.goto(URL_ + 'about.html?embed=store#rules-striped-bass');
  await page.waitForSelector('#rules-striped-bass', { timeout: 30000 });
  assert.match(await page.innerText('#rules-striped-bass'), /Striped bass.*rules/i);
  assert.match(await page.innerText('#rules-striped-bass'), /Source: Maryland DNR/);
  assert.ok((await page.$$('#rules-full section')).length >= 10, 'a card for each species');
  assert.equal(await page.getAttribute('#back', 'href'), './?embed=store&tour=0');
  // Inside the store nvrbaits.com is this same page (red team P20): the
  // footer goes back to the map's sign-up instead of reloading it.
  assert.equal(await page.getAttribute('.foot a', 'href'), './?embed=store&tour=0&join=1');
  assert.equal(await page.getAttribute('.foot a', 'target'), null);
  assert.equal((await page.innerText('.foot a')).trim(), 'Join The First 1,000');
  const bad = (await page.$$eval('a[href]', as => as.map(a => a.href))).filter(u => /github|prompt-design/i.test(u));
  assert.deepEqual(bad, []);
  await ctx.close();
});
test('on its own address the sign-up box is about the waiting list', async () => {
  const { ctx, page } = await open(412, 915);
  assert.match(await page.innerText('#joinbar'), /The First 1,000/i);
  // Off the store the sign-up is a preview: nothing typed is sent.
  await page.fill('#joinbar-email', 'a@example.com'); await page.press('#joinbar-email', 'Enter'); await page.waitForTimeout(400);
  assert.ok(await page.$eval('#join-email', e => e.disabled), 'the form is switched off on this address');
  assert.equal(await page.$('.draft'), null, 'no draft tag');
  await ctx.close();
});

// The sign-up hand-off: the map, framed by the store at nvrbaits.com, posts
// the email to the store page, which answers and submits Shopify's form. The
// store page is played here by a stand-in served at the real address.
test('the map hands the email to the store page, which acknowledges it', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  let got = null;
  // Both pages over https, as on the real store: the map is served from this
  // test's own server under a stand-in https address.
  const ROOT_ = URL_.replace(/map\/$/, ''), MAP = 'https://map.test/';
  await ctx.route(MAP + '**', async r => r.fulfill({ response: await r.fetch({ url: r.request().url().replace(MAP, ROOT_) }) }));
  await ctx.route('https://nvrbaits.com/test-frame', r => r.fulfill({ contentType: 'text/html', body: `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0">
    <iframe id="m" src="${MAP}map/?embed=store&tour=0" style="border:0;width:100vw;height:100vh"></iframe>
    <script>addEventListener('message', e => { if (e.data && e.data.type === 'nvr-join') { window.got = e.data.email; e.source.postMessage({ type: 'nvr-join-ack' }, e.origin); } });</script></body>` }));
  const page = await ctx.newPage(); page.errors = []; page.on('pageerror', e => page.errors.push(e.message));
  await page.goto('https://nvrbaits.com/test-frame');
  const fr = () => page.frames().find(f => f.url().startsWith(MAP));
  for (let i = 0; i < 120 && !(fr() && await fr().$('body[data-map-ready]')); i++) await page.waitForTimeout(500);
  const f = fr();
  await f.fill('#joinbar-email', 'angler@example.com'); await f.press('#joinbar-email', 'Enter'); await page.waitForTimeout(400);
  assert.equal(await f.inputValue('#join-email'), 'angler@example.com', 'the email typed on the map is carried into the sign-up');
  // The phone's own check accepts "angler@example" (no dot); the map's check refuses it.
  await f.fill('#join-email', 'angler@example'); await f.click('form.join button.live'); await page.waitForTimeout(300);
  assert.match(await f.innerText('form.join'), /does not look right/i);
  assert.equal(await page.evaluate(() => window.got ?? null), null, 'a bad email is never sent');
  await f.fill('#join-email', 'angler@example.com'); await f.click('form.join button.live'); await page.waitForTimeout(800);
  got = await page.evaluate(() => window.got);
  assert.equal(got, 'angler@example.com');
  assert.equal(await f.$eval('body', b => b.dataset.join), 'sent', 'the store page acknowledged it');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});
test('no answer from the store page: the map says it could not reach the store', async () => {
  const { ctx, page } = await open(390, 844, true, '?embed=store');
  await page.fill('#joinbar-email', 'angler@example.com'); await page.press('#joinbar-email', 'Enter'); await page.waitForTimeout(400);
  await page.click('form.join button.live'); await page.waitForTimeout(4600);
  assert.equal(await page.$eval('body', b => b.dataset.join), 'noreach');
  assert.match(await page.innerText('form.join'), /could not reach the store/i);
  await ctx.close();
});
test('the store page says how the sign-up went, inside the map', async () => {
  for (const [q, re] of [['joined=1', /You.re on the NVR Baits list/i], ['joinerr=1', /did not go through/]]) {
    const { ctx, page } = await open(390, 844, true, '?embed=store&' + q);
    await page.waitForTimeout(500);
    assert.ok(await page.isVisible('#ctx'), q + ': the sign-up panel opens');
    assert.match(await page.innerText('#ctx'), re);
    if (q === 'joined=1') assert.match(await page.innerText('#joinbar'), /on the NVR Baits list/);
    await ctx.close();
  }
});

// Weather warnings: one bar at the top on every visit, never more than one
// line (Corey, 16 Dec 2026); a tap opens the screen with all of them.
test('weather warnings: one bar at the top, one line; a tap opens the warnings screen and Close comes back', async () => {
  const { ctx, page } = await open(390, 844);
  const report = await page.evaluate(async () => (await (await fetch('../data/latest.json')).json()).alerts || []);
  const live = report.filter(a => Date.parse(a.until || a.ends || a.expires) > Date.now());
  if (!live.length) { assert.equal(await page.$('#warn-bar'), null, 'no bar with no warning in force'); assert.equal(await page.$$eval('#banners .pill.adv:not(.unread)', e => e.length), 0); await ctx.close(); return; } // none in force in today's data
  const map = await box(page, '#map'), c = await box(page, '#warn-bar');
  assert.ok(c.y < map.y + map.h * 0.3 && c.h <= 36, 'one small bar at the top');
  assert.equal(await page.$$eval('#banners > *', e => e.filter(x => /warn|adv/.test(x.className)).length), 1, 'one bar, no other warning line');
  await page.click('#warn-bar'); await page.waitForTimeout(300);
  assert.ok(await page.isVisible('#warn-screen'), 'the warnings screen opens');
  assert.equal(await page.$$eval('#warn-list > li', e => e.length), new Set(live.map(a => `${a.event}|${Date.parse(a.until || a.ends || a.expires)}`)).size, 'one line per kind and end');
  await page.click('#warn-x'); await page.waitForTimeout(300);
  assert.equal(await page.isVisible('#warn-screen'), false, 'Close shuts it');
  await page.reload(); await page.waitForSelector('body[data-map-ready]'); await page.waitForTimeout(500);
  assert.equal(await page.isVisible('#warn-screen'), false, 'closed on the next visit');
  await ctx.close();
});

// Restricted areas start switched off (owners, 14 Dec 2026); Layers turns them on.
test('restricted areas are off until switched on in Layers', async () => {
  const { ctx, page } = await open(390, 844);
  assert.equal(await page.$eval('[data-layer=restricted]', e => e.checked), false, 'unticked in Layers');
  await page.$eval('[data-layer=restricted]', e => e.click()); await page.waitForTimeout(300);
  assert.equal(await page.$eval('[data-layer=restricted]', e => e.checked), true, 'ticks on');
  await ctx.close();
});

// The background (owners, 14 Dec 2026): USGS satellite first, with place
// names; Map and Dark in Layers; the dark background if USGS does not answer.
// USGS is stood in for here, so the test never depends on its servers.
const PNG1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
test('background: satellite first, Map and Dark in Layers, kept on this phone', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.route('https://basemap.nationalmap.gov/**', r => r.fulfill({ contentType: 'image/png', body: PNG1 }));
  await ctx.addInitScript(() => localStorage.setItem('nvr-hot-tour', '4'));
  const page = await ctx.newPage(); await page.goto(URL_);
  await page.waitForFunction(() => window.nvrLayerVis && window.nvrLayerVis('names-city') !== null && document.querySelector('[data-base]'), null, { timeout: 30000 });
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => window.nvrLayerVis('base-img')), 'visible', 'satellite on first');
  assert.equal(await page.evaluate(() => window.nvrLayerVis('base-topo')), 'none');
  assert.equal(await page.evaluate(() => window.nvrLayerVis('names-city')), 'visible', 'place names on');
  assert.deepEqual(await page.$$eval('[data-base]', els => els.map(e => e.parentElement.textContent.trim())), ['Satellite', 'Map', 'Dark']);
  await page.$eval('[data-base][value=topo]', e => e.click()); await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.nvrLayerVis('base-topo')), 'visible', 'Map shows the USGS topo');
  assert.equal(await page.evaluate(() => window.nvrLayerVis('base-img')), 'none');
  assert.equal(await page.evaluate(() => window.nvrLayerVis('names-city')), 'none', 'topo has its own names');
  await page.reload(); await page.waitForFunction(() => window.nvrLayerVis && window.nvrLayerVis('base-topo') === 'visible', null, { timeout: 30000 }).catch(() => {});
  assert.equal(await page.evaluate(() => window.nvrLayerVis('base-topo')), 'visible', 'kept on this phone');
  assert.equal(await page.$eval('[data-base][value=topo]', e => e.checked), true);
  await ctx.close();
});
test('background: if USGS does not answer, the dark background is shown and the visitor is told', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.route('https://basemap.nationalmap.gov/**', r => r.fulfill({ status: 503, body: 'down' }));
  await ctx.addInitScript(() => localStorage.setItem('nvr-hot-tour', '4'));
  const page = await ctx.newPage(); await page.goto(URL_);
  await page.waitForFunction(() => document.querySelector('#base-note') && !document.querySelector('#base-note').hidden, null, { timeout: 30000 });
  assert.equal(await page.evaluate(() => window.nvrLayerVis('land4')), 'visible', 'our chart');
  assert.equal(await page.evaluate(() => window.nvrLayerVis('base-img')), 'none', 'satellite off');
  assert.match(await page.$eval('#base-note', e => e.textContent), /USGS background is not answering/);
  assert.equal(await page.$eval('#base-note', e => e.hidden), false);
  await ctx.close();
});

// First visit opens on striped bass (owners, 14 Dec 2026); a visitor's own choice is kept.
test('first visit: striped bass is the fish shown', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto(URL_); await page.waitForSelector('body[data-map-ready]', { timeout: 60000 });
  assert.match(await page.textContent('#species-btn'), /Striped bass/i);
  await page.evaluate(() => localStorage.setItem('nvr-hot-species', JSON.stringify('white-perch')));
  await page.reload(); await page.waitForSelector('body[data-map-ready]', { timeout: 60000 });
  assert.match(await page.textContent('#species-btn'), /White perch/i, 'a visitor\u2019s own pick is remembered');
  await ctx.close();
});

// The first-visit tour (Corey, 15 Dec 2026; red team P4): three short cards,
// Skip on every one, "Show me the map" closes it at once, shown once per
// device (seen or skipped), replayed from About.
const fresh = async (w = 390, h = 844) => { const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true }); await routeSpots(ctx, null); const page = await ctx.newPage(); page.errors = []; page.on('pageerror', e => page.errors.push(e.message)); return { ctx, page }; };
test('first visit: four tour cards with Skip on each; Show me the map closes it; not shown again', async () => {
  const { ctx, page } = await fresh();
  await page.goto(URL_); await page.waitForSelector('#tour', { timeout: 60000 });
  assert.equal(await page.getAttribute('#tour', 'role'), 'dialog');
  const first = await page.innerText('#tour');
  assert.match(first, /1 of 4/);
  assert.match(first, /Built for this water\./i);
  assert.match(first, /it’s yours, free/);
  // Corey's own wording for the first card, put back on 16 Dec 2026.
  assert.match(first, /we hope our baits earn a place in your tackle box\./);
  assert.match(first, /Our first drop is coming\. The first 1,000 on the list get in a week early\./);
  assert.doesNotMatch(first, /15% off/, 'the 15% stays in the sign-up panel');
  assert.doesNotMatch(first, /24 hours/, 'the full terms stay in the sign-up panel');
  assert.deepEqual(await page.$$eval('#tour button', b => b.map(x => x.textContent.trim())), ['Skip', 'Join the list', 'How it works', 'Show me the map']);
  assert.equal(await page.$eval('#tour button.gold', b => b.textContent.trim()), 'Show me the map', 'Show me the map is the gold main button');
  const seen = [first];
  for (let i = 2; i <= 4; i++) { await page.click('#tour [data-tour-next]'); await page.waitForTimeout(150); const t = await page.innerText('#tour'); seen.push(t); assert.match(t, new RegExp(`${i} of 4`)); assert.doesNotMatch(t, /\bnull\b/);
    assert.equal(await page.$eval('#tour .tskip', b => b.textContent.trim()), 'Skip', `Skip on card ${i}`);
    assert.equal(await page.$('#tour [data-tour-join]'), null, `no second waiting-list ask (card ${i})`);
    assert.doesNotMatch(t, /15% off|First 1,000/i, `the offer is not repeated (card ${i})`); }
  assert.match(seen[1], /gold/i); assert.match(seen[1], /dot/i); assert.match(seen[1], /wave forecast/i, 'the second card says what the gold and the wave colour mean'); assert.match(seen[1], /tap/i);
  // The forecast table's card (brief, 19 Dec 2026).
  assert.match(seen[2], /Tap the water for the hour-by-hour forecast\./);
  assert.match(seen[3], /bar/i); assert.match(seen[3], /Report/);
  // The first card is Corey's own words (16 Dec 2026), so it may run a little longer; the rest stay short.
  seen.forEach((t, i) => assert.ok(t.split(/\s+/).length < (i === 0 ? 85 : 75), `card ${i + 1} is short (${t.split(/\s+/).length} words)`));
  await page.click('#tour button.gold'); await page.waitForTimeout(200);
  assert.equal(await page.$('#tour'), null, 'Done closes it');
  await page.reload(); await page.waitForSelector('body[data-map-ready]'); await page.waitForTimeout(2500);
  assert.equal(await page.$('#tour'), null, 'not shown again on this device');
  await page.evaluate(() => { document.getElementById('tab-about').click(); }); await page.waitForTimeout(300);
  await page.evaluate(() => document.querySelector('[data-tour]').click());
  assert.ok(await page.$('#tour'), 'Show me around replays it');
  await page.keyboard.press('Escape'); await page.waitForTimeout(150);
  assert.equal(await page.$('#tour'), null, 'Esc closes it');
  // "Show me the map" on the first card closes the tour at once.
  await page.evaluate(() => localStorage.clear());
  await page.reload(); await page.waitForSelector('#tour', { timeout: 60000 });
  await page.click('#tour button.gold'); await page.waitForTimeout(200);
  assert.equal(await page.$('#tour'), null, 'Show me the map closes it');
  assert.equal(await page.evaluate(() => localStorage.getItem('nvr-hot-tour')), '6', 'and counts as seen');
  // Skip on the first card, and Join the list (which opens the sign-up), close it too.
  for (const sel of ['#tour .tskip', '#tour [data-tour-join]']) {
    await page.evaluate(() => localStorage.clear());
    await page.reload(); await page.waitForSelector('#tour', { timeout: 60000 });
    await page.click(sel); await page.waitForTimeout(300);
    assert.equal(await page.$('#tour'), null, `${sel} closes it`);
  }
  assert.ok(await page.isVisible('#ctx form.join, #ctx h3'), 'Join opens the sign-up');
  // Leaving in the middle counts as seen: no tour on the next visit.
  await page.evaluate(() => localStorage.clear());
  await page.reload(); await page.waitForSelector('#tour', { timeout: 60000 });
  await page.reload(); await page.waitForSelector('body[data-map-ready]'); await page.waitForTimeout(2500);
  assert.equal(await page.$('#tour'), null, 'once seen, not again');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

// Visitors from a social link (plan 4f): one landing card instead of the
// tour, once per device, from ?from=social on the map's own address or the
// hash the store's page passes on.
for (const q of ['?from=social', '#from=social', '#species=white-perch&from=social']) test(`from a social link (${q}): one landing card, never the tour as well`, async () => {
  const { ctx, page } = await fresh(360, 740);
  await page.goto(URL_ + q); await page.waitForSelector('#tour', { timeout: 60000 });
  const t = await page.innerText('#tour');
  assert.match(t, /isn’t out yet/i);
  assert.match(t, /free map/i);
  assert.match(t, /see the bait first/i);
  assert.doesNotMatch(t, /\d+ ?(in|inch|")\b|colou?r|\$/i, 'nothing about the bait’s size, colour or price');
  // The one offer wording, as everywhere else (plan 4d).
  assert.match(t, /The First 1,000: one week early \+ 15% off the first drop\./);
  assert.deepEqual(await page.$$eval('#tour button', b => b.map(x => x.textContent.trim())), ['Skip', 'Join the list', 'Show me the map']);
  const r = await box(page, '#tour'); assert.ok(r.x >= 0 && r.x + r.w <= 360, 'the card fits at 360 px');
  await page.click('#tour button.gold'); await page.waitForTimeout(1500);
  assert.equal(await page.$('#tour'), null, 'Show me the map closes it, and the tour does not follow');
  await page.reload(); await page.waitForSelector('body[data-map-ready]'); await page.waitForTimeout(3000);
  assert.equal(await page.$('#tour'), null, 'once seen, not again, and no tour either');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

// Ratings on the page (red team 14 Dec: P5, P11, P34): the pills follow the
// word, the lists are best first (score, then distance, then name), and
// "Near me" asks for the position only when tapped, never keeps it, and
// says so plainly when it is refused.
for (const geo of [true, false]) test(`ratings: pills by word, lists by score; Near me ${geo ? 'allowed' : 'refused'}`, async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, ...(geo ? { permissions: ['geolocation'], geolocation: { latitude: 38.98, longitude: -76.48 } } : {}) });
  await ctx.addInitScript(() => { if (!localStorage.getItem('nvr-hot-species')) localStorage.setItem('nvr-hot-species', JSON.stringify('white-perch')); });
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  // The committed data is for Mon 14 Dec (index.json day): the clock is set
  // to that morning, so the test checks the ratings, not today's date.
  await page.clock.install({ time: new Date('2026-12-14T10:00:00-05:00') });
  await page.goto(URL_ + '?waves=0&tour=0'); await page.waitForSelector('body[data-ready]', { timeout: 60000 });
  await page.click('#sheet-head'); await page.waitForTimeout(350);
  await page.evaluate(() => document.getElementById('tab-spots').click()); await page.waitForTimeout(300);
  const PILLS = { Prime: 5, 'Very good': 4, Good: 3, Fair: 2, Poor: 1 };
  const rows = await page.$$eval('#top li button[data-spot]', b => b.map(x => x.dataset.spot));
  assert.ok(rows.length > 1, 'top spots listed');
  // The order follows the ratings file's score for the hour shown, highest first.
  const order = await page.evaluate(async ids => {
    const sp = JSON.parse(localStorage.getItem('nvr-hot-species'));
    const r = await (await fetch(`ratings/${sp}.json`)).json();
    const hour = window.nvrHour();
    return ids.map(id => r.spots.find(s => s.id === id).sc[hour] ?? -1);
  }, rows);
  for (let i = 1; i < order.length; i++) assert.ok(order[i - 1] >= order[i], `best first: ${order.join(', ')}`);
  // Open a few spots: the meter's pills match the word.
  for (const id of rows.slice(0, 3)) {
    await page.waitForSelector(`#top [data-spot="${id}"]`, { state: 'attached' });
    await page.evaluate(i => document.querySelector(`#top [data-spot="${i}"]`).click(), id); await page.waitForTimeout(300);
    const w = await page.$eval('#ctx .head .word', e => e.textContent.trim());
    if (PILLS[w]) assert.equal(await page.$$eval('#ctx .meter i.on', e => e.length), PILLS[w], `${id}: ${w}`);
    await page.evaluate(() => document.querySelector('[data-back]').click()); await page.waitForTimeout(200);
  }
  assert.equal(await page.evaluate(() => localStorage.getItem('nvr-hot-sort')), null, 'nothing kept before a choice');
  await page.evaluate(() => document.querySelector('[data-sort="near"]').click()); await page.waitForTimeout(1500);
  const note = await page.textContent('#sort-note');
  if (geo) {
    assert.match(note, /never saved/);
    assert.equal(await page.getAttribute('[data-sort="near"]', 'aria-pressed'), 'true');
    const d = await page.$$eval('#top li .rs', e => e.map(x => (/^([\d.]+) mi ·/.exec(x.textContent) || [])[1]).filter(Boolean).map(Number));
    assert.ok(d.length > 1, 'each row shows its distance');
    for (let i = 1; i < d.length; i++) assert.ok(d[i - 1] <= d[i], `nearest first: ${d.join(', ')}`);
    assert.equal(await page.evaluate(() => localStorage.getItem('nvr-hot-sort')), '"near"', 'the choice is kept as a preference');
    const kept = await page.evaluate(() => Object.keys(localStorage).map(k => localStorage.getItem(k)).join(' '));
    // The visitor's own numbers, not a spot's that starts the same way (the
    // saved view's centre is the last spot opened: Breedens Point is -76.48264).
    assert.doesNotMatch(kept, /(?<![\d.])38\.980*(?!\d)|-76\.480*(?!\d)/, 'the position is never stored');
  } else {
    assert.match(note, /not shared/);
    assert.equal(await page.getAttribute('[data-sort="best"]', 'aria-pressed'), 'true', 'keeps the normal order');
  }
  assert.deepEqual(errors, []);
  await ctx.close();
});

// The opening state (Corey, 15 Dec 2026; red team P6): the wave forecast and
// the Hot Map (gold heat, zone glow, spot dots) on together, both keys small
// and at the top, and "Hot Map" a plain on/off switch for the heat.
const HEAT = ['heat', 'zone-glow', 'zone-fill', 'spot', 'spot-fc'];
for (const [w, h] of [[360, 740], [390, 844], [412, 915], [390, 580], [1440, 900]]) test(`${w} x ${h}: opens with the waves and the Hot Map together, both keys compact`, async () => {
  const phone = w < 1000;
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: phone, hasTouch: phone });
  await ctx.addInitScript(() => { if (!localStorage.getItem('nvr-hot-species')) localStorage.setItem('nvr-hot-species', JSON.stringify('white-perch')); });
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(URL_ + '?tour=0'); await page.waitForSelector('body[data-map-ready]', { timeout: 60000 });
  const fc = fs.existsSync(path.join(SITE, 'map/fc/meta.json'));
  if (fc) await page.waitForFunction(() => document.body.classList.contains('fc-on') && !document.querySelector('#fc-legend').hidden, null, { timeout: 30000 });
  await page.waitForTimeout(500);
  for (const id of HEAT) assert.equal(await page.evaluate(id => window.nvrLayerVis(id), id), 'visible', `${id} is on`);
  assert.equal(await page.getAttribute('#heat-btn', 'role'), 'switch');
  assert.equal(await page.getAttribute('#heat-btn', 'aria-checked'), 'true');
  assert.match(await page.innerText('#heat-btn'), /^Hot Map/);
  assert.ok(await page.isVisible('.legend-bar'), 'the Poor to Prime key shows');
  if (fc) {
    assert.ok(await page.$eval('#layer-list input[data-layer="fc-waves"]', e => e.checked), 'Waves is ticked under Layers');
    assert.ok(await page.isVisible('#fc-legend'), 'the wave-height key shows');
  }
  // Both keys, the switch, Layers and "Not for navigation" fit the width and
  // stay in the top part of the map, clear of its middle.
  const map = await box(page, '#map');
  for (const sel of ['#heat-btn', '#layers-btn', '.nav-note', ...(fc ? ['#fc-legend'] : [])]) {
    const r = await box(page, sel);
    assert.ok(r.x >= 0 && r.x + r.w <= w + 0.5, `${sel} fits the width (${Math.round(r.x)}–${Math.round(r.x + r.w)} of ${w})`);
    assert.ok(r.y + r.h <= map.y + map.h * 0.35, `${sel} stays at the top (bottom at ${Math.round(r.y + r.h - map.y)} of ${Math.round(map.h)} px)`);
    assert.ok(r.h <= 40, `${sel} is compact (${Math.round(r.h)} px)`);
  }
  const k1 = await box(page, '#heat-btn'), k2 = await box(page, '#layers-btn');
  assert.ok(k1.x + k1.w <= k2.x, 'the switch and Layers do not overlap');
  // The switch turns the heat and dots off and on; the waves stay.
  const look = () => page.$eval('#heat-btn', b => { const r = b.getBoundingClientRect(), cs = getComputedStyle(b), t = getComputedStyle(b.querySelector('.tog')), k = getComputedStyle(b.querySelector('.tog'), '::after');
    const tap = getComputedStyle(b, '::before'); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), color: cs.color, border: cs.borderColor, opacity: cs.opacity, track: t.backgroundColor, knob: k.transform, tapH: r.height - parseFloat(tap.top) - parseFloat(tap.bottom), label: b.querySelector('.hl').textContent }; });
  const on = await look();
  await page.click('#heat-btn'); await page.waitForTimeout(300);
  assert.equal(await page.getAttribute('#heat-btn', 'aria-checked'), 'false');
  // Corey, 15 Dec 2026: off, the switch stays where it was, the same size,
  // the same words at full contrast; only the track and knob change.
  const off = await look();
  assert.deepEqual([off.x, off.y, off.w, off.h, off.label, off.color, off.border, off.opacity], [on.x, on.y, on.w, on.h, on.label, on.color, on.border, on.opacity], 'same place, size, words and contrast');
  assert.equal(on.label, 'Hot Map');
  assert.notEqual(off.track, on.track, 'the track changes colour');
  assert.notEqual(off.knob, on.knob, 'the knob moves');
  if (phone) assert.ok(on.tapH >= 44, `a 44 px tap target (${on.tapH})`);
  for (const id of HEAT) assert.equal(await page.evaluate(id => window.nvrLayerVis(id), id), 'none', `${id} is off`);
  if (fc) assert.ok(await page.$eval('#layer-list input[data-layer="fc-waves"]', e => e.checked), 'the waves stay on');
  await page.click('#heat-btn'); await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => window.nvrLayerVis('heat')), 'visible');
  if (w === 360) await page.screenshot({ path: path.join(process.env.SHOTS || '/tmp', `opening-${w}x${h}.png`) }).catch(() => {});
  assert.deepEqual(errors, []);
  await ctx.close();
});

// A double tap zooms on every view and never opens anything (red team P41);
// a single tap on the water opens the forecast for the bar's hour.
for (const q of ['?tour=0', '?tour=0&waves=0']) test(`double tap zooms and opens nothing (${q})`, async () => {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
  await ctx.route('https://basemap.nationalmap.gov/**', r => r.abort());
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(URL_ + q); await page.waitForSelector('body[data-map-ready]', { timeout: 60000 }); await page.waitForTimeout(2500);
  // Open water west of the Bay's mouth with nothing on it: the forecast card.
  const pt = await page.evaluate(() => { const r = document.getElementById('map').getBoundingClientRect(); return { x: r.x + r.width * 0.7, y: r.y + r.height * 0.42 }; });
  const z0 = (await page.evaluate(() => window.nvrView())).zoom;
  await page.touchscreen.tap(pt.x, pt.y); await page.waitForTimeout(90); await page.touchscreen.tap(pt.x, pt.y);
  await page.waitForTimeout(1200);
  const z1 = (await page.evaluate(() => window.nvrView())).zoom;
  assert.ok(z1 > z0 + 0.5, `the map zoomed in (${z0.toFixed(2)} to ${z1.toFixed(2)})`);
  assert.equal(await page.$eval('#fc-tap', e => e.hidden), true, 'no forecast card');
  assert.equal(await page.$('.maplibregl-popup'), null, 'no popup');
  assert.equal(await page.$eval('#panel', e => e.dataset.state), 'closed', 'no spot opened');
  assert.deepEqual(errors, []);
  await ctx.close();
});

// Return visits (red team P12): the hour chosen (while it is ahead), the open
// spot, the layers, the Hot Map switch, the background, and the map's
// position and zoom come back; a shared spot link still opens as sent.
test('a return visit puts back the hour, spot, layers, switch, background and position', async () => {
  const { ctx, page } = await open(390, 844, true, '?tour=0');
  await page.evaluate(() => { const l = [...document.querySelectorAll('#layer-list input')]; l.find(e => e.dataset.layer === 'wind').click(); l.find(e => e.value === 'topo').click(); });
  await page.click('#heat-btn');
  await page.click('#t-next'); await page.click('#t-next'); await page.click('#t-next');
  const label = await page.innerText('#time-label');
  await page.click('#sheet-head'); await page.waitForTimeout(350);
  await page.evaluate(() => document.getElementById('tab-spots').click()); await page.waitForTimeout(300);
  await page.evaluate(() => document.querySelector('#list-body table:last-of-type tbody button[data-spot]').click()); await page.waitForTimeout(2500);
  const name = await page.$eval('#ctx h3', e => e.textContent);
  const v0 = await page.evaluate(() => window.nvrView());
  await page.reload(); await page.waitForSelector('body[data-map-ready]', { timeout: 60000 }); await page.waitForTimeout(1500);
  assert.equal(await page.innerText('#time-label'), label, 'the hour chosen');
  assert.equal(await page.$eval('#ctx h3', e => e.textContent), name, 'the spot that was open');
  assert.ok(await page.$eval('#layer-list input[data-layer="wind"]', e => e.checked), 'the wind layer');
  assert.equal(await page.evaluate(() => window.nvrLayerVis('base-topo')), 'visible', 'the background');
  assert.equal(await page.getAttribute('#heat-btn', 'aria-checked'), 'false', 'the Hot Map switch');
  assert.equal(await page.evaluate(() => window.nvrLayerVis('heat')), 'none');
  const v1 = await page.evaluate(() => window.nvrView());
  assert.ok(Math.abs(v1.zoom - v0.zoom) < 0.05 && Math.abs(v1.lng - v0.lng) < 0.001 && Math.abs(v1.lat - v0.lat) < 0.001, `the position and zoom (${JSON.stringify(v0)} / ${JSON.stringify(v1)})`);
  // An hour that has passed is not put back: the bar opens as usual.
  const usual = await page.evaluate(() => { const v = JSON.parse(localStorage.getItem('nvr-hot-view')); v.t = Math.floor(Date.now() / 3600000) * 3600000 - 3600000; localStorage.setItem('nvr-hot-view', JSON.stringify(v)); return true; });
  assert.ok(usual);
  await page.reload(); await page.waitForSelector('body[data-map-ready]', { timeout: 60000 }); await page.waitForTimeout(800);
  const opened = await page.innerText('#time-label');
  assert.notEqual(opened, label, 'a past hour is not restored');
  // A shared spot link opens on its own spot, not the saved one.
  const other = await page.evaluate(async () => (await (await fetch('places.json')).json()).spots.find(p => p.type === 'bridge').id);
  await page.goto(URL_ + `?waves=0&tour=0#spot=${other}`); await page.waitForSelector('body[data-map-ready]', { timeout: 60000 }); await page.waitForTimeout(800);
  assert.notEqual(await page.$eval('#ctx h3', e => e.textContent), name, 'the link’s spot, not the saved one');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

// Red team P36: a fish outside the months NVR rates it in is "Not rated
// yet", with the reason, never "out of season": no rules file sets a closed
// season (Maryland sets none for snakehead).
test('species outside NVR\'s months: "Not rated yet" with the reason, never "out of season"', async () => {
  const { ctx, page } = await open(390, 844);
  const menu = await page.$eval('#species-list', e => e.textContent);
  assert.doesNotMatch(menu, /out of season/i);
  assert.match(menu, /Not rated yet: NVR doesn’t rate snakehead in December\./);
  await page.evaluate(() => document.querySelector('[data-species="snakehead"]').click()); await page.waitForTimeout(1500);
  const top = await page.$eval('#top', e => e.textContent);
  assert.match(top, /Not rated yet: NVR doesn’t rate snakehead in December; its rules cover April to October\./);
  assert.doesNotMatch(await page.$eval('body', e => e.textContent), /out of season/i);
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

// One offer wording everywhere (plan 4d): the join bar, the Spots prompt,
// About and the sign-up panel.
test('one offer wording: join bar, prompt, About and the sign-up panel', async () => {
  const { ctx, page } = await open(390, 844, true, '?embed=store');
  assert.match(await page.$eval('#joinbar', e => e.innerText.replace(/\s+/g, ' ')), /THE FIRST 1,000 One week early \+ 15% off/);
  assert.equal(await page.$eval('#about-offer', e => e.textContent), 'The First 1,000: one week early + 15% off the first drop');
  assert.match(await page.$eval('#about-bait', e => e.textContent), /young Atlantic menhaden/);
  // Red team P20: inside the store the footer opens the sign-up, not the same page again.
  assert.equal(await page.$eval('#foot-link', e => e.tagName), 'BUTTON');
  await page.evaluate(() => document.getElementById('foot-link').click()); await page.waitForTimeout(400);
  assert.match(await page.$eval('#ctx', e => e.textContent), /The First 1,000: one week early \+ 15% off the first drop/);
  assert.deepEqual(page.errors, []);
  await ctx.close();
  // On the map's own address the footer stays a plain link to nvrbaits.com.
  const own = await open(390, 844);
  assert.equal(await own.page.$eval('#foot-link', e => e.href), 'https://nvrbaits.com/');
  await own.ctx.close();
});

// The First 1,000 spots open (Corey, 18 Dec 2026): from spots.json, beside
// the join button and in the sign-up panel. A number shows only from a file
// that is there, well formed and less than 24 hours old; when open is 0 the
// offer lines go and the sign-up still works. Checked at phone widths, in
// the store frame where the sign-up is live.
const SPOTS_STATES = {
  open: () => ({ open: 796, updated: new Date(Date.now() - 20 * 60e3).toISOString() }),
  full: () => ({ open: 0, updated: new Date(Date.now() - 20 * 60e3).toISOString() }),
  missing: () => null,
  stale: () => ({ open: 796, updated: new Date(Date.now() - 25 * 3600e3).toISOString() }),
  malformed: () => '{"open": 796, "updated": ',
};
// On a tablet or desktop the bar keeps a sensible width (not the whole map)
// and, from 1100 px, shows the offer under the count (Corey, 18 Dec 2026).
for (const [w, hgt] of [[1024, 768], [1440, 900]]) test(`The First 1,000 join bar at ${w} px: a clean width, nothing clipped`, async () => {
  for (const kind of ['open', 'full', 'missing']) {
    const { ctx, page } = await open(w, hgt, false, '?embed=store', SPOTS_STATES[kind]());
    await page.waitForSelector('body[data-spots]');
    const f = await page.$eval('#joinbar', b => { const L = b.querySelector('label'), r = b.getBoundingClientRect(), mr = b.parentElement.getBoundingClientRect();
      return { w: r.width, inMap: r.left >= mr.left && r.right <= mr.right, text: L.innerText.replace(/\s+/g, ' ').trim(), clipped: [L, ...L.querySelectorAll('*')].some(x => x.scrollWidth > x.clientWidth + 1), input: b.querySelector('input').getBoundingClientRect().width }; });
    assert.ok(f.w <= 702, `the bar is not stretched across the map (${Math.round(f.w)} px)`);
    assert.ok(f.inMap && !f.clipped && f.input >= 120, JSON.stringify(f));
    const wideOffer = w >= 1100;
    // The live ledger (Corey, 18 Dec 2026): the name in capitals, then the count and offer.
    if (kind === 'open') assert.equal(f.text, wideOffer ? 'THE FIRST 1,000 796 left of 1,000 · One week early + 15% off the first drop' : 'THE FIRST 1,000 796 left · One week early + 15% off');
    if (kind === 'full') assert.equal(f.text, 'THE FIRST 1,000 IS FULL. Join the list for the drop.');
    if (kind === 'missing') assert.equal(f.text, wideOffer ? 'THE FIRST 1,000 One week early + 15% off the first drop' : 'THE FIRST 1,000 One week early + 15% off');
    assert.equal(await page.$eval('#joinbar button', b => b.innerText), kind === 'full' ? 'JOIN' : 'CLAIM SPOT');
    assert.deepEqual(page.errors, []);
    await ctx.close();
  }
});
const SPOTS_CASES = [...[360, 390, 412].flatMap(w => ['open', 'full', 'missing'].map(k => [w, k])), [360, 'stale'], [390, 'malformed']];
for (const [w, kind] of SPOTS_CASES) test(`The First 1,000 at ${w} px: ${kind} spots.json`, async () => {
  const hgt = { 360: 740, 390: 844, 412: 915 }[w];
  const { ctx, page } = await open(w, hgt, true, '?embed=store', SPOTS_STATES[kind]());
  await page.waitForSelector('body[data-spots]');
  const state = kind === 'open' || kind === 'full' ? kind : 'none';
  assert.equal(await page.$eval('body', b => b.dataset.spots), state);
  // Beside the join button.
  const bar = await page.$eval('#joinbar label', e => e.innerText.replace(/\s+/g, ' ').trim()); // what the phone shows
  const week = w < 390 ? '1 week early' : 'One week early'; // a narrow phone says "1 week" (under 390 px since the stage 2 polish)
  if (state === 'open') assert.equal(bar, `THE FIRST 1,000 796 left · ${week} + 15% off`);
  if (state === 'full') { assert.equal(bar, 'THE FIRST 1,000 IS FULL. Join the list for the drop.'); assert.doesNotMatch(bar, /15%|week early/); }
  if (state === 'none') { assert.equal(bar, `THE FIRST 1,000 ${week} + 15% off`); assert.doesNotMatch(bar, /left|full/); }
  assert.equal(await page.$eval('#joinbar button', b => b.innerText), state === 'full' ? 'JOIN' : 'CLAIM SPOT');
  // Nothing clipped or overlapping: the words fit their box, the email box
  // keeps room to type, the button is whole, all on screen.
  const fit = await page.$eval('#joinbar', f => {
    const r = el => el.getBoundingClientRect(), L = f.querySelector('label');
    return { bar: r(f), label: r(L), input: r(f.querySelector('input')), btn: r(f.querySelector('button')),
      clipped: [L, ...L.querySelectorAll('*')].some(x => x.scrollWidth > x.clientWidth + 1), page: document.documentElement.scrollWidth };
  });
  assert.ok(fit.bar.left >= 0 && fit.bar.right <= w, `the join bar is on screen (${fit.bar.left}-${fit.bar.right})`);
  assert.ok(!fit.clipped, 'the join bar words are not clipped');
  // On a phone the words sit on a row above the email box and button.
  assert.ok(fit.label.bottom <= fit.input.top + 0.5 && fit.label.right <= fit.bar.right && fit.input.right <= fit.btn.left + 0.5 && fit.btn.right <= fit.bar.right, 'words above, email and button side by side, not overlapping');
  assert.ok(fit.input.width >= 140, `room to type an email (${Math.round(fit.input.width)} px)`);
  // 44 px to touch (Corey's UI polish, 19 Dec 2026): the bar grew from 64 to 69 px.
  assert.ok(fit.btn.height >= 44 && fit.input.height >= 44 && fit.bar.height <= 72, `big enough to tap, still a slim bar (${Math.round(fit.bar.height)} px)`);
  assert.ok(fit.page <= w, `no sideways scroll (${fit.page} px)`);
  // The sign-up panel.
  await page.click('#joinbar button'); await page.waitForSelector('#ctx form.join'); await page.waitForTimeout(400);
  const panel = (await page.$eval('#ctx', e => e.textContent)).replace(/\s+/g, ' ');
  const h3 = await page.$eval('#ctx h3', e => e.textContent);
  if (state === 'open') {
    assert.equal(h3, 'Join The First 1,000');
    assert.match(panel, /The First 1,000: one week early \+ 15% off the first drop/);
    assert.equal(await page.$eval('#ctx .offer .spots', e => e.textContent), '796 of The First 1,000 spots open');
  }
  if (state === 'full') {
    assert.equal(h3, 'Join the NVR Baits list');
    assert.equal(await page.$eval('#ctx .spots.full', e => e.textContent), 'The First 1,000 is full. Join the list for the drop.');
    assert.equal(await page.$('#ctx .offer'), null, 'no offer block');
    assert.doesNotMatch(panel, /15% off|one week early|week before everyone|See it first|First 1,000:/, 'no offer lines when full');
    // The rest of the page drops the offer too.
    assert.equal(await page.$eval('.region-row .morning', e => e.textContent), 'Join the list');
    assert.equal(await page.$eval('#about-offer', e => e.textContent), 'The First 1,000 is full. Join the list for the drop.');
    assert.equal(await page.$eval('#foot-link', e => e.textContent), 'Join the list');
  }
  if (state === 'none') {
    assert.equal(h3, 'Join The First 1,000');
    assert.match(panel, /The First 1,000: one week early \+ 15% off the first drop/);
    assert.equal(await page.$('#ctx .spots'), null, 'no number');
    assert.doesNotMatch(panel, /spots open|is full/);
    assert.equal(await page.$eval('.region-row .morning', e => e.textContent), 'Join The First 1,000');
  }
  // The sign-up itself works the same in every state.
  assert.ok(await page.$eval('#join-email', e => !e.disabled), 'the email box is live');
  assert.equal(await page.$eval('#ctx button.live', e => e.textContent), 'Join the list');
  const over = await page.$eval('#ctx', e => [...e.querySelectorAll('*')].filter(x => x.getBoundingClientRect().right > innerWidth + 0.5).map(x => x.tagName + '.' + x.className));
  assert.deepEqual(over, [], 'nothing in the panel runs off the screen');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= w, 'no sideways scroll with the panel open');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});
// Someone who has just joined: when all 1,000 are taken the panel makes no
// promise of a code or early access; while spots are open it still does.
test('The First 1,000: after joining, no offer promise when full', async () => {
  for (const kind of ['full', 'open']) {
    const { ctx, page } = await open(390, 844, true, '?embed=store&joined=1', SPOTS_STATES[kind]());
    await page.waitForSelector('body[data-spots]'); await page.waitForTimeout(400);
    assert.ok(await page.isVisible('#ctx'), kind + ': the sign-up panel opens');
    const panel = (await page.innerText('#ctx')).replace(/\s+/g, ' ');
    assert.match(panel, /You.re on the NVR Baits list/);
    if (kind === 'full') assert.doesNotMatch(panel, /code and early-access|15% off|week early/, 'no offer promise when full');
    else assert.match(panel, /code and early-access link come by email/);
    assert.deepEqual(page.errors, []);
    await ctx.close();
  }
});

// Red team P31: the dot colours are keyed, Poor to Prime, in the top key and in Layers.
test('the dot key: five dots Poor to Prime, and the Layers key says dot colour is the rating', async () => {
  const { ctx, page } = await open(390, 844);
  assert.deepEqual(await page.$$eval('.legend-bar i.d', e => e.map(x => x.className.replace('d ', ''))), ['poor', 'fair', 'good', 'very_good', 'prime']);
  assert.match(await page.$eval('#layers .key', e => e.textContent), /Dot colour is the rating: Prime Very good Good Fair Poor Not rated/);
  await ctx.close();
});

// Red team P18: landmark names from the NOAA chart positions in places.json,
// and a place search that flies there and opens a spot.
test('landmarks and place search: Bay Bridge, Sandy Point, Thomas Point, Love Point', async () => {
  const { ctx, page } = await open(390, 844);
  assert.equal(await page.evaluate(() => window.nvrLayerVis('names-landmark')), 'visible');
  await page.evaluate(() => document.getElementById('tab-spots').click());
  if (await page.$eval('#panel', e => e.dataset.state) === 'closed') await page.evaluate(() => document.querySelector('#sheet-head').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })));
  await page.waitForTimeout(300);
  await page.fill('#find-q', 'bay bridge'); await page.waitForTimeout(300);
  const rows = await page.$$eval('#find-list button', b => b.map(x => x.textContent));
  assert.equal(rows.length, 1); assert.match(rows[0], /^Bay Bridge · William P Lane Jr Memorial Bridge/);
  await page.click('#find-list button'); await page.waitForTimeout(2500);
  assert.match(await page.$eval('#ctx h3', e => e.textContent), /William P Lane Jr Memorial Bridge/);
  const v = await page.evaluate(() => window.nvrView());
  assert.ok(Math.abs(v.lat - 38.99348) < 0.01 && Math.abs(v.lng + 76.37476) < 0.01, `flew to the bridge (${v.lat}, ${v.lng})`);
  // A place name opens the nearest spot; names that repeat say where they are.
  await page.evaluate(() => document.querySelector('[data-back]')?.click()); await page.waitForTimeout(300);
  await page.fill('#find-q', 'kent island'); await page.waitForTimeout(600);
  const kent = await page.$$eval('#find-list button', b => b.map(x => x.textContent));
  assert.match(kent[0], /^Kent Island · Place name \(USGS\) · Middle Bay/);
  await page.fill('#find-q', 'zzzz'); await page.waitForTimeout(400);
  assert.match(await page.$eval('#find-note', e => e.textContent), /No place by that name/);
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

// Section 5 of the red team fixes, checked at every size the testers used.
const SIZES5 = [[360, 740], [390, 844], [412, 915], [390, 580], [1440, 900]];
const raise = page => page.evaluate(() => document.querySelector('#sheet-head').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })));

// P21, P42, P40: the Layers panel fits above the time bar and the sheet, and
// scrolls inside itself; nothing moves it while it is open; each thing on the
// map is listed once, under its kind; a tap outside closes it and does nothing else.
for (const [w, h] of SIZES5) for (const spotOpen of w < 768 ? [false, true] : [false]) test(`${w} x ${h}${spotOpen ? ', spot open' : ''}: the Layers panel fits, scrolls and stays put`, async () => {
  const { ctx, page } = await open(w, h, w < 768);
  if (spotOpen) { await page.evaluate(() => document.querySelector('#top li button').click()); await page.waitForTimeout(300); await raise(page); await page.waitForTimeout(500); }
  await page.click('#layers-btn'); await page.waitForTimeout(400);
  const L = await box(page, '#layers'), T = await box(page, '#timebar'), P = await box(page, '#panel');
  assert.ok(L.y >= 0 && L.x >= 0 && L.r <= w + 0.5, 'the panel is on screen');
  assert.ok(L.b <= T.y + 0.5, `the panel ends above the time bar (${Math.round(L.b)} vs ${Math.round(T.y)})`);
  if (w < 768) assert.ok(L.b <= P.y, 'and above the sheet');
  assert.ok(L.h >= 120, `it has room for rows (${Math.round(L.h)} px)`);
  // Every row can be reached by scrolling inside the panel.
  const last = await page.$eval('#layers', el => { el.scrollTop = el.scrollHeight; const r = el.querySelector('.key').getBoundingClientRect(), b = el.getBoundingClientRect(); return r.bottom <= b.bottom + 1; });
  assert.ok(last, 'the last part of the panel scrolls into view');
  await page.$eval('#layers', el => { el.scrollTop = 0; });
  // Grouped: one entry per thing on the map.
  assert.deepEqual(await page.$$eval('#layer-list legend', e => e.map(x => x.textContent)), ['Forecast (moving)', 'Measured at stations', 'Predictions', 'On the map', 'Background']);
  // Ticking Tide predictions (the zoom note appears) does not move the panel.
  const row = () => page.$eval('#layer-list input[data-layer="tide"]', e => e.closest('label').getBoundingClientRect().y);
  await page.$eval('#layer-list input[data-layer="tide"]', e => e.scrollIntoView({ block: 'nearest' }));
  const y0 = await row();
  await page.click('#layer-list input[data-layer="tide"]'); await page.waitForTimeout(300);
  if ((await page.evaluate(() => window.nvrView())).zoom < 9.5) assert.equal(await page.$eval('#zoomhint', e => e.hidden), false, 'zoomed out, the zoom note shows');
  assert.ok(Math.abs((await row()) - y0) < 1, `the row stayed under the finger (${y0} to ${await row()})`);
  // The forecast layers are one at a time, and the ticks say so.
  await page.click('#layer-list input[data-layer="fc-wind"]'); await page.waitForTimeout(300);
  await page.click('#layer-list input[data-layer="fc-current"]'); await page.waitForTimeout(300);
  assert.deepEqual(await page.$$eval('#layer-list input[data-layer^="fc-"]:checked', e => e.map(x => x.dataset.layer)), ['fc-current']);
  // A tap on the map outside it closes it and opens nothing.
  const m = await box(page, '#map');
  if (w < 768) await page.touchscreen.tap(m.x + 30, m.y + m.h * 0.45); else await page.mouse.click(m.x + 30, m.y + m.h * 0.45);
  await page.waitForTimeout(900);
  assert.equal(await page.$eval('#layers', e => e.hidden), true, 'the panel closed');
  assert.equal(await page.$eval('#fc-tap', e => e.hidden), true, 'no forecast card');
  assert.equal(await page.$$eval('.maplibregl-popup', e => e.length), 0, 'no popup');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

// P39: the part-of-the-Bay chips are all in view and nothing covers them.
for (const [w, h] of SIZES5) test(`${w} x ${h}: every region chip is in view and uncovered`, async () => {
  const { ctx, page } = await open(w, h, w < 768);
  if (w < 768) { await page.evaluate(() => document.querySelector('#top li button').click()); await page.waitForTimeout(300); await page.evaluate(() => document.querySelector('[data-back]').click()); await raise(page); await page.waitForTimeout(500); }
  const chips = await page.$$eval('#region-chips button', e => e.map(x => { const r = x.getBoundingClientRect(); return { t: x.textContent, x: r.x, r: r.right, y: r.y + r.height / 2, top: document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('button') === x }; }));
  const row = await box(page, '#region-chips');
  // Maryland's chips first, as always, then the other public groups' (Virginia
  // from 17 Dec 2026). Maryland's are in view and uncovered when the page
  // opens; on a phone the others follow in the row, which scrolls.
  const md = ['All', 'Upper', 'Middle', 'Lower', 'Potomac'];
  assert.deepEqual(chips.slice(0, 5).map(c => c.t), md);
  for (const c of chips.slice(0, 5)) { assert.ok(c.x >= row.x - 0.5 && c.r <= row.r + 0.5, `${c.t} is inside its row`); assert.ok(c.top, `${c.t} is not covered`); }
  for (const c of chips.slice(5)) if (c.x >= row.x - 0.5 && c.r <= row.r + 0.5) assert.ok(c.top, `${c.t} is not covered`);
  // Every other chip can be scrolled into view, uncovered.
  for (const t of chips.slice(5).map(c => c.t)) {
    const ok = await page.$$eval('#region-chips button', (e, t) => { const x = e.find(b => b.textContent === t); x.scrollIntoView({ block: 'nearest', inline: 'nearest' }); const r = x.getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('button') === x; }, t);
    assert.ok(ok, `${t} can be scrolled into view, uncovered`);
  }
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

// P28: a spot tapped on the map opens the sheet far enough to show its word
// and its first reasons.
for (const [w, h, need] of [[390, 844, 2], [390, 664, 2], [390, 580, 1], [360, 740, 2]]) test(`${w} x ${h}: a spot opened from the map shows its word and ${need} reason${need > 1 ? 's' : ''}`, async () => {
  const { ctx, page } = await open(w, h, w < 768);
  await page.waitForFunction(() => window.nvrDotPoint && window.nvrDotPoint(), null, { timeout: 20000 });
  const d = await page.evaluate(() => window.nvrDotPoint());
  await page.touchscreen.tap(d.x, d.y); await page.waitForTimeout(1200);
  assert.equal(await page.$eval('#panel', e => e.dataset.state), 'half');
  const seen = await page.evaluate(() => { const H = innerHeight, vis = el => { const r = el.getBoundingClientRect(); return r.height > 0 && r.top >= 0 && r.bottom <= H; }; return { head: vis(document.querySelector('#ctx .head')), word: vis(document.querySelector('#ctx .head .word')), reasons: [...document.querySelectorAll('#ctx .helps li')].filter(vis).length }; });
  assert.ok(seen.head && seen.word, 'the name and word are in view');
  assert.ok(seen.reasons >= need, `${seen.reasons} reasons in view`);
  // The map keeps a usable strip above: the time bar is below the top controls.
  const tools = await box(page, '.tools'), tb = await box(page, '#timebar');
  assert.ok(tb.y >= tools.b, `the time bar does not run over the top controls (${Math.round(tb.y)} vs ${Math.round(tools.b)})`);
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

// P29: the hourly table's columns all fit at 360 px, or a line says it
// scrolls; the hours with no wind (every 3 hours from about a day and a half
// ahead) show a dot and one line saying why; nothing is filled in.
test('360 x 740: the hourly table fits, and says where wind turns 3-hourly', async () => {
  const { ctx, page } = await open(360, 740);
  // The list down the page is the "List view" now (brief, 19 Dec 2026).
  await page.evaluate(() => localStorage.setItem('nvr-hot-fclist', 'true'));
  await page.goto(URL_ + '?waves=0&tour=0&t=1#spot=breedens-point-point'); await page.waitForSelector('body[data-map-ready]', { timeout: 60000 }); await page.waitForTimeout(800);
  await raise(page); await page.waitForTimeout(300); await raise(page); await page.waitForTimeout(400);
  await page.waitForSelector('#ctx .fcwrap table', { timeout: 20000 });
  const t = await page.$eval('#ctx .fcwrap', e => ({ over: e.scrollWidth > e.clientWidth + 2, hint: !e.parentElement.querySelector('.scrollhint').hidden, heads: [...e.querySelectorAll('thead th')].map(x => x.textContent) }));
  assert.deepEqual(t.heads, ['Time', 'Windkn', 'Gustkn', 'Dir', 'Wavesft', 'Periods', 'Air°F', 'Water°F']);
  assert.ok(!t.over || t.hint, 'every column fits, or the table says it scrolls sideways');
  if (fs.existsSync(path.join(SITE, 'map/fc/meta.json'))) {
    const rows = await page.$$eval('#ctx tbody tr:not(.day):not(.gapnote)', r => r.map(x => [...x.children].map(c => c.textContent)));
    const gap = await page.$('#ctx tr.gapnote');
    if (rows.some(r => r[1] === '·')) {
      assert.ok(gap, 'a note where the wind turns 3-hourly');
      assert.match(await gap.textContent(), /every 3 hours from here: that is how often the Weather Service grid gives them/);
    }
    for (const r of rows) if (r[1] === '·') assert.ok(r[4] !== '·', 'only the gaps in the wind grid are dotted');
  }
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

// P15: one-hour step buttons a thumb can hit, inside the screen, at every size.
for (const [w, h] of SIZES5) test(`${w} x ${h}: the hour step buttons are thumb-sized and on screen`, async () => {
  const { ctx, page } = await open(w, h, w < 768);
  for (const sel of ['#t-prev', '#t-next']) {
    const b = await box(page, sel);
    assert.ok(b.w >= 44 && b.h >= 44, `${sel} is ${Math.round(b.w)} x ${Math.round(b.h)}`);
    assert.ok(b.x >= 0 && b.r <= w && b.y >= 0 && b.b <= h, `${sel} is on screen`);
  }
  const s = await box(page, '#slider'), p = await box(page, '#t-prev'), n = await box(page, '#t-next');
  assert.ok(p.r <= s.x && s.r <= n.x, 'the steps sit either side of the slider');
  await ctx.close();
});

// P25: the gold heat and glow are drawn by the page's own layer, clipped to
// the water outline, with the same switch as before.
test('the heat and glow are drawn clipped to the water (custom layer)', async () => {
  const { ctx, page } = await open(390, 844);
  await page.waitForFunction(() => window.nvrHot && window.nvrHot().drawn > 0, null, { timeout: 20000 });
  const s = await page.evaluate(() => window.nvrHot());
  assert.ok(s.ok, 'the heat layer runs on this browser');
  assert.ok(s.heat > 0, `the heat has spots to draw (${s.heat})`);
  assert.equal(await page.evaluate(() => window.nvrLayerVis('spot-glow')), null, 'the old unclipped glow is gone');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

// P32: no black rectangle while a menu is open over the map. Chromium drew
// one above a scrolling box with a flat opaque background.
for (const sel of ['#layers', '.sheet-in']) test(`no flat background on the scrolling box ${sel} over the map`, async () => {
  const { ctx, page } = await open(1440, 900, false);
  const bg = await page.$eval(sel, e => getComputedStyle(e).backgroundImage);
  assert.match(bg, /gradient/, 'painted with a one-colour gradient');
  await ctx.close();
});

// ---------- the sideways forecast table and its ways in (brief, 19 Dec 2026) ----------
// A real Maryland forecast with the table's data (tests/fixtures/
// forecast-2026-12-19) stands in for site/map/fc, and the clock is set to
// just after it was built (9:40 pm Fri 18 Dec, Maryland time), so these
// checks need no network and no build. One tap reaches the table from a
// buoy, from the water (the card's "Full table") and from the Forecast
// button; every target is 44 px; the row names stay put; nothing is cut
// off; gold marks only the chosen hour; Forecast and Measured stay apart.
const FCX = path.join(ROOT, 'tests', 'fixtures', 'forecast-2026-12-19', 'fc');
const FC_AT = new Date('2026-12-19T02:40:00Z');
const GOOSES = [-76.415, 38.556], OPEN_WATER = [-76.28, 38.29];
async function routeFc(ctx, { fail = false } = {}) {
  await ctx.route('**/map/fc/**', r => {
    const rel = decodeURIComponent(new URL(r.request().url()).pathname).replace(/^\/map\/fc\//, '');
    if (fail && rel === 'meta.json') return r.fulfill({ status: 404, body: '' });
    const f = path.join(FCX, rel);
    if (fs.existsSync(f) && fs.statSync(f).isFile()) return r.fulfill({ contentType: rel.endsWith('.png') ? 'image/png' : 'application/json', body: fs.readFileSync(f) });
    if (fs.existsSync(`${f}.gz`)) return r.fulfill({ contentType: 'application/json', body: zlib.gunzipSync(fs.readFileSync(`${f}.gz`)) });
    return r.fulfill({ status: 404, body: '' });
  });
}
async function openFc(width, height, { hash = '', fail = false, store = {} } = {}) {
  const phone = width < 768;
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone, serviceWorkers: 'block' });
  await routeSpots(ctx, null); await routeFc(ctx, { fail });
  await ctx.route('https://basemap.nationalmap.gov/**', r => r.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') }));
  await ctx.addInitScript(s => { for (const [k, v] of Object.entries(s)) if (localStorage.getItem(k) == null) localStorage.setItem(k, JSON.stringify(v)); }, { 'nvr-hot-species': 'white-perch', ...store });
  const page = await ctx.newPage(); page.errors = []; page.on('pageerror', e => page.errors.push(e.message));
  await page.clock.install({ time: FC_AT });
  await page.goto(`${URL_}?waves=0&tour=0${hash}`); await page.waitForSelector('body[data-map-ready]', { timeout: 60000 });
  await page.waitForTimeout(1200);
  return { ctx, page };
}
// A tap like a finger on a place on the map, after the map is still.
async function tapAt(page, [lon, lat], zoom = 9.5) {
  await page.evaluate(([c, z]) => window.nvrJump(c, z), [[lon, lat], zoom]); await page.waitForTimeout(700);
  const p = await page.evaluate(([x, y]) => window.nvrScreen(x, y), [lon, lat]);
  await page.mouse.click(p.x, p.y); await page.waitForTimeout(900);
}
const tableOpen = page => page.waitForSelector('#ctx section.fc .fcs-t', { timeout: 20000 });
// What the table looks like, measured in the page.
const tableFacts = page => page.evaluate(() => {
  const sec = document.querySelector('#ctx section.fc'), wrap = sec.querySelector('.fcs-wrap');
  const r = e => e.getBoundingClientRect();
  const cut = [...sec.querySelectorAll('.fcs-t td, .fcs-t th')].filter(e => getComputedStyle(e).display !== 'none' && !e.classList.contains('fcs-rain') && !e.classList.contains('fcs-note') && !e.classList.contains('fcs-day'))
    .filter(e => e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1).map(e => e.textContent.trim()).slice(0, 5);
  const small = [...sec.querySelectorAll('button, [role="switch"], .fcs-rib')].filter(e => e.offsetParent)
    .map(e => ({ t: e.textContent.trim().slice(0, 20), w: r(e).width, h: r(e).height, hour: !!e.closest('th.fcs-hr') }))
    .filter(b => b.h < 44 || (!b.hour && b.w < 44));
  const gold = [...sec.querySelectorAll('td.fcs-v')].filter(e => /rgb\(235, 185, 42\)/.test(getComputedStyle(e).backgroundColor)).length;
  const sel = sec.querySelector('th.fcs-hr.fcs-sel button');
  return { cut, small, gold, sel: sel ? sel.getAttribute('aria-label') : null, label: document.getElementById('time-label').textContent,
    lab0: r(sec.querySelector('.fcs-lab')).left, wrapW: wrap.clientWidth, cols: sec.querySelectorAll('th.fcs-hr').length,
    pageW: document.scrollingElement.scrollWidth, text: sec.innerText };
});

for (const [w, hgt] of [[360, 740], [390, 844], [430, 932], [1440, 900]]) {
  test(`${w} x ${hgt}: one tap on a buoy opens its forecast table, measured on top`, async () => {
    const { ctx, page } = await openFc(w, hgt);
    await tapAt(page, GOOSES); await tableOpen(page); await page.waitForTimeout(400);
    const f = await tableFacts(page);
    assert.match(f.text, /MEASURED[\s\S]*Gooses Reef buoy[\s\S]*Wind[\s\S]*FORECAST/i, 'Measured on top, then the Forecast table');
    assert.ok(f.text.search(/MEASURED/i) < f.text.search(/FORECAST Hour by hour/i));
    assert.match(f.text, /Not for navigation/);
    assert.match(f.text, /NWS forecast grid, issued/);
    assert.deepEqual(f.cut, [], 'no text is cut off in the table');
    assert.deepEqual(f.small, [], 'every target is at least 44 px (hour columns: 44 px tall, the whole column)');
    assert.equal(f.gold, 0, 'no value cell is filled gold');
    assert.ok(f.pageW <= w, `the page never scrolls sideways (${f.pageW})`);
    // The chosen column is the time bar's hour.
    assert.ok(f.sel && f.label && f.sel.startsWith(f.label), `the gold column is the bar's hour (${f.sel} / ${f.label})`);
    // The row names stay put while the table scrolls.
    await page.$eval('#ctx .fcs-wrap', e => { e.scrollLeft = 300; }); await page.waitForTimeout(150);
    assert.ok(Math.abs((await tableFacts(page)).lab0 - f.lab0) < 1, 'the row names stay fixed on the left');
    // Wide: the side panel; phone: the bottom sheet, raised.
    const panel = await page.$eval('#panel', e => ({ state: e.dataset.state, r: e.getBoundingClientRect().toJSON() }));
    if (w < 768) assert.equal(panel.state, 'full'); else assert.ok(panel.r.width <= 440 && panel.r.width < w / 2, `in the side panel (${panel.r.width})`);
    // The table itself is in sight in the panel.
    const t = await box(page, '#ctx .fcs-t');
    assert.ok(t.y < hgt - 60, 'the table starts on screen');
    assert.deepEqual(page.errors, []);
    if (w === 390) await page.screenshot({ path: path.join(process.env.FCS_SHOTS || '/tmp', 'fc-table-44062-390.png') });
    await ctx.close();
  });

  // In the top row, left of Layers and above "Not for navigation" (Corey,
  // 19 Dec 2026), as tall as its neighbours with a 44 px tap area.
  test(`${w} x ${hgt}: the Forecast button sits left of Layers, above Not for navigation, 44 px to tap, covers nothing, and opens a table in one tap`, async () => {
    const { ctx, page } = await openFc(w, hgt);
    const b = await box(page, '#fc-open'), lay = await box(page, '#layers-btn'), heat = await box(page, '#heat-btn'), nav = await box(page, '.nav-note');
    const tap = await page.$eval('#fc-open', e => { const c = getComputedStyle(e, '::before'); return e.getBoundingClientRect().height - parseFloat(c.top) - parseFloat(c.bottom); });
    assert.ok(b.w >= 36 && b.h >= 36 && tap >= 44, `${Math.round(b.w)} x ${Math.round(b.h)}, tap area ${Math.round(tap)} px tall`);
    assert.ok(b.x >= 0 && b.r <= w && lay.r <= w, 'it and Layers are on screen');
    assert.ok(Math.abs(b.y - lay.y) <= 1 && b.r <= lay.x, 'beside Layers, on its left');
    assert.ok(b.x >= heat.r, 'clear of the Hot Map switch');
    assert.ok(b.b <= nav.y, 'above Not for navigation');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), w, 'no sideways scroll');
    if (w >= 380) assert.match(await page.innerText('#fc-open'), /Forecast/i, 'says Forecast');
    const over = await page.evaluate(sel => {
      const a = document.querySelector(sel).getBoundingClientRect(), hit = [];
      for (const s of ['#joinbar', '#timebar', '#heat-btn', '#layers-btn', '.keys', '#fc-legend', '.maplibregl-ctrl-group']) for (const e of document.querySelectorAll(s)) {
        if (!e.offsetParent) continue; const r = e.getBoundingClientRect();
        if (a.left < r.right && a.right > r.left && a.top < r.bottom && a.bottom > r.top) hit.push(s);
      }
      return hit;
    }, '#fc-open');
    assert.deepEqual(over, [], 'it covers nothing');
    // Nothing opened before on this device: the reporting buoy nearest the middle of the map.
    await page.evaluate(c => window.nvrJump(c, 9), GOOSES); await page.waitForTimeout(500);
    await page.click('#fc-open'); await tableOpen(page);
    assert.match(await page.$eval('#ctx h3', e => e.textContent), /Gooses Reef buoy/i);
    assert.deepEqual(page.errors, []);
    await ctx.close();
  });

  test(`${w} x ${hgt}: a tap on the water, then "Full table": the same squares as the card, and the nearest reporting buoy`, async () => {
    const { ctx, page } = await openFc(w, hgt);
    await tapAt(page, OPEN_WATER);
    const card = w < 600 ? '#fc-tap' : '.fc-popup';
    await page.waitForSelector(`${card} [data-fcfull]`, { timeout: 20000 });
    const cardText = await page.$eval(card, e => e.innerText);
    const fb = await box(page, `${card} [data-fcfull]`);
    assert.ok(fb.h >= 44 && fb.w >= 44, 'the Full table button is 44 px');
    const windKn = Number(/Wind\s+[NSEW]{1,3} (\d+) kn/.exec(cardText)?.[1]);
    await page.click(`${card} [data-fcfull]`); await tableOpen(page); await page.waitForTimeout(300);
    const f = await tableFacts(page);
    // 18 miles from the nearest buoy (44042): no buoy within 15 miles.
    assert.match(f.text, /No buoy within 15 miles of this point|no reporting buoy is within 15 miles/);
    assert.deepEqual(f.cut, []); assert.deepEqual(f.small, []);
    // The card's hour, in the table: the same wind number (the same square).
    const tableWind = await page.$eval('#ctx tr.fcs-wind td.fcs-sel .fcs-n', e => Number(e.textContent)).catch(() => null);
    if (Number.isFinite(windKn) && tableWind != null) assert.equal(tableWind, windKn, 'the table and the card read the same square');
    assert.ok(await page.$eval(card, e => e.closest('[hidden]') != null || !e.isConnected).catch(() => true), 'the card steps aside for the table');
    if (w === 390) await page.screenshot({ path: path.join(process.env.FCS_SHOTS || '/tmp', 'fc-table-water-390.png') });
    assert.deepEqual(page.errors, []);
    await ctx.close();
  });
}

test('forecast table: a double tap on the water still only zooms', async () => {
  const { ctx, page } = await openFc(390, 844);
  await page.evaluate(c => window.nvrJump(c, 9.5), OPEN_WATER); await page.waitForTimeout(700);
  const p = await page.evaluate(([x, y]) => window.nvrScreen(x, y), OPEN_WATER);
  const z0 = await page.evaluate(() => window.nvrView().zoom);
  await page.mouse.dblclick(p.x, p.y); await page.waitForTimeout(1200);
  assert.equal(await page.$eval('#fc-tap', e => e.hidden), true, 'no card');
  assert.equal(await page.$eval('#ctx', e => e.hidden), true, 'no table');
  assert.ok(await page.evaluate(() => window.nvrView().zoom) > z0, 'it zoomed');
  await ctx.close();
});

test('forecast table: a buoy that is not reporting says so, and its forecast still shows', async () => {
  const { ctx, page } = await openFc(390, 844);
  // Gooses Reef as if pulled for the winter: every reading not reporting.
  const m = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(FCX, 'measured.json.gz'))));
  for (const r of Object.values(m.stations['44062'].readings)) Object.assign(r, { ok: false, last_good: '2026-12-10T15:00:00.000Z' });
  await page.route('**/map/fc/measured.json', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify(m) }));
  await page.evaluate(() => { location.hash = 'fc=buoy:44062'; });
  await tableOpen(page);
  const t = await page.$eval('#ctx section.fc', e => e.innerText);
  assert.match(t, /Gooses Reef buoy is not reporting/);
  assert.match(t, /not reporting since|not reporting/i);
  assert.match(t, /FORECAST Hour by hour/i);
  await ctx.close();
});

test('forecast table: a point by a silent buoy names it and the nearest reporting one; a point with no water table says so', async () => {
  const { ctx, page } = await openFc(390, 844, { hash: '#fc=39.15,-76.39' });
  await page.waitForSelector('#ctx section.fc .fcmeas', { timeout: 20000 }); await page.waitForTimeout(500);
  const t = await page.$eval('#ctx section.fc', e => e.innerText);
  assert.match(t, /Patapsco buoy \([\d.]+ mi [NSEW]{1,3}\) is not reporting; nearest reporting: /);
  assert.ok(await page.$('#ctx [data-fcbuoy-open]'), 'a button to the reporting buoy\'s table');
  // The fixture keeps only two water files: no forecast here, nothing filled in.
  assert.match(t, /No forecast for this point/);
  assert.equal(await page.$('#ctx .fcs-t'), null);
  await page.click('#ctx [data-fcbuoy-open]'); await page.waitForSelector('#ctx section.fc .fcmeas', { timeout: 20000 });
  assert.match(await page.$eval('#ctx h3', e => e.textContent), /Annapolis|Thomas Point/);
  await ctx.close();
});

test('forecast table: night hours, the 3- and 6-hourly stretch, rain over its own 12 hours', async () => {
  const { ctx, page } = await openFc(390, 844, { hash: '#fc=buoy:44062' });
  await tableOpen(page);
  const f = await page.evaluate(() => ({
    notes: [...document.querySelectorAll('#ctx td.fcs-note')].map(e => e.textContent),
    night: [...document.querySelectorAll('#ctx .fcs-t td[title*="cloud cover"]')].map(e => e.title).filter(t => /night/.test(t)).length,
    day: [...document.querySelectorAll('#ctx .fcs-t td[title*="cloud cover"]')].map(e => e.title).filter(t => !/night/.test(t)).length,
    rain: [...document.querySelectorAll('#ctx td.fcs-rain')].map(e => [e.colSpan, e.textContent]),
  }));
  assert.ok(f.notes.some(n => /every 3 hours/i.test(n)) && f.notes.some(n => /Every 6 hours from here/.test(n)), `step notes: ${f.notes}`);
  assert.ok(f.night > 0 && f.day > 0, 'night and day sky icons');
  assert.ok(f.rain.length && f.rain.every(([, t]) => /\d+% ?12 h/.test(t)), 'each rain cell is one 12-hour value');
  await ctx.close();
});

test('forecast table: a forecast that failed to build shows "Forecast not available", nothing filled in', async () => {
  const { ctx, page } = await openFc(390, 844, { hash: '#fc=buoy:44062', fail: true });
  await page.waitForSelector('#ctx section.fc p.nr', { timeout: 20000 });
  assert.match(await page.$eval('#ctx section.fc', e => e.innerText), /Forecast not available/);
  assert.equal(await page.$('#ctx .fcs-t'), null);
  assert.equal(await page.$('#ctx table.fct'), null);
  await ctx.close();
});

test('forecast table: no signal shows the kept copy with its issue time, greys the hours gone, and no measured reading', async () => {
  const { ctx, page } = await openFc(390, 844, { hash: '#fc=buoy:44062' });
  await tableOpen(page); await page.waitForTimeout(800);
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('nvr-hot-fc-saved'))), ['fc|buoy:44062']);
  await page.click('#ctx [data-back]');
  await ctx.setOffline(true);
  await page.evaluate(() => { location.hash = 'fc=buoy:44062&again=1'; }); await tableOpen(page); await page.waitForTimeout(300);
  const t = await page.$eval('#ctx section.fc', e => e.innerText);
  assert.match(t, /No signal\. Forecast issued Fri 9:30 pm\./);
  assert.match(t, /No signal\. Measured readings are shown only with a signal/);
  assert.doesNotMatch(t, /gusts \d+ kn · /, 'no measured wind');
  assert.ok(await page.$$eval('#ctx th.fcs-hr.fcs-past', e => e.length) > 0, 'the hours already gone are greyed');
  // A place never opened on this device: no numbers.
  await page.evaluate(() => { location.hash = 'fc=buoy:44063'; }); await page.waitForTimeout(1200);
  const u = await page.$eval('#ctx section.fc', e => e.innerText);
  assert.match(u, /No signal/);
  assert.equal(await page.$('#ctx .fcs-t'), null);
  await ctx.close();
});

test('forecast table: a column tap moves the time bar; the bar moving moves the gold without drawing the table again', async () => {
  const { ctx, page } = await openFc(390, 844, { hash: '#fc=buoy:44062' });
  await tableOpen(page); await page.waitForTimeout(500);
  await page.$eval('#ctx .fcs-t', e => { e.dataset.same = '1'; });
  const btn = await page.$$('#ctx th.fcs-hr button');
  const target = await btn[12].getAttribute('aria-label');
  await page.$eval('#ctx .fcs-wrap', e => { e.scrollLeft = 200; });
  await btn[12].evaluate(b => b.click()); await page.waitForTimeout(300);
  assert.ok(target.startsWith(await page.$eval('#time-label', e => e.textContent)), `the bar went to ${target}`);
  const x0 = await page.$eval('#ctx .fcs-wrap', e => e.scrollLeft);
  assert.equal(x0, 200, 'a tap keeps the table where it was');
  // The slider: one drag step at a time.
  for (let k = 0; k < 3; k++) await page.evaluate(() => { const s = document.querySelector('#slider'); s.value = String(Number(s.value) + 1); s.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.waitForTimeout(300);
  const lab = await page.$eval('#time-label', e => e.textContent);
  assert.ok((await page.$eval('#ctx th.fcs-hr.fcs-sel button', e => e.getAttribute('aria-label'))).startsWith(lab), 'the gold follows the bar');
  assert.equal(await page.$eval('#ctx .fcs-t', e => e.dataset.same), '1', 'the same table, not drawn again');
  await ctx.close();
});

test('forecast table: a spot\'s card has the new table; kn/mph, Basic/Detailed and List view are kept on the device', async () => {
  const { ctx, page } = await openFc(390, 844, { hash: '#spot=gooses-reef-artificial-reef-reef' });
  await page.waitForSelector('#ctx section.fc .fcs-t', { timeout: 20000 });
  await page.click('#ctx section.fc [data-fcunit="mph"]'); await page.waitForTimeout(200);
  await page.click('#ctx section.fc [data-fcdetail="detailed"]'); await page.waitForTimeout(200);
  assert.match(await page.$eval('#ctx .fcs-t', e => e.innerText), /mph[\s\S]*Salinity/);
  await page.reload(); await page.waitForSelector('#ctx section.fc .fcs-t', { timeout: 20000 });
  assert.match(await page.$eval('#ctx .fcs-t', e => e.innerText), /mph[\s\S]*Salinity/, 'remembered on this device');
  await page.click('#ctx section.fc [data-fclist]'); await page.waitForSelector('#ctx section.fc table.fct');
  assert.equal(await page.$eval('#ctx [data-fclist]', e => e.getAttribute('aria-checked')), 'true');
  await page.reload(); await page.waitForSelector('#ctx section.fc table.fct', { timeout: 20000 });
  await ctx.close();
});

test('forecast table: the tour has the new card', async () => {
  const { ctx, page } = await openFc(390, 844);
  await page.evaluate(() => document.querySelector('[data-tour]').click()); await page.waitForSelector('#tour');
  const seen = [];
  for (let i = 0; i < 6 && await page.$('#tour'); i++) { seen.push(await page.$eval('#tour', e => e.innerText)); const n = await page.$('#tour [data-tour-next]'); if (!n) break; await n.click(); await page.waitForTimeout(150); }
  assert.ok(seen.some(t => /Tap the water for the hour-by-hour forecast\./.test(t)), seen.join(' | '));
  assert.ok(seen.every(t => !/of 3/.test(t)), 'four cards');
  await ctx.close();
});

// The join bar folds (customer panel C4, T10; Corey, 19 Dec 2026): on a phone
// it folds to a small "The First 1,000" chip while a spot or the panel is
// open, opens again when they close, opens on a tap of the chip, and folds
// for the day with ▾. It never folds by itself on a wide screen.
test('phone 390 x 844: the join bar folds to a chip while a spot or the panel is open', async () => {
  const { ctx, page } = await open(390, 844, true, '', SPOTS_STATES.open());
  const folded = () => page.$eval('#joinbar', b => b.classList.contains('folded'));
  assert.equal(await folded(), false, 'open on arrival');
  assert.ok(await page.isVisible('#joinbar-email') && !(await page.isVisible('#jb-chip')));
  const openH = (await box(page, '#joinbar')).h;
  // The panel raised: the bar folds to the chip, which keeps the count.
  await page.evaluate(() => document.getElementById('sheet-head').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }))); await page.waitForTimeout(400);
  assert.equal(await folded(), true, 'folded with the panel up');
  assert.ok(await page.isVisible('#jb-chip') && !(await page.isVisible('#joinbar-email')));
  assert.match(await page.$eval('#jb-chip', e => e.innerText.replace(/\s+/g, ' ')), /THE FIRST 1,000 · 796 left/);
  const chip = await box(page, '#jb-chip');
  assert.ok(chip.h >= 34 && chip.h < openH / 1.5 && chip.w < 390 * 0.75, `a small chip (${Math.round(chip.w)} x ${Math.round(chip.h)})`);
  // One tap on the chip opens the bar, with the email box ready.
  await page.click('#jb-chip'); await page.waitForTimeout(200);
  assert.equal(await folded(), false, 'the chip opens the bar');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'joinbar-email');
  // A spot opened from the list folds it again; closing everything opens it.
  await page.evaluate(() => document.activeElement.blur());
  await page.waitForSelector('#top [data-spot]', { state: 'attached' }); await page.evaluate(() => document.querySelector('#top [data-spot]').click()); await page.waitForTimeout(500);
  assert.equal(await folded(), true, 'folded with a spot open');
  await page.evaluate(() => document.querySelector('[data-back],[data-close]')?.click()); await page.waitForTimeout(300);
  await page.evaluate(() => { const p = document.getElementById('panel'); if (p.dataset.state !== 'closed') document.getElementById('sheet-head').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' })); });
  await page.evaluate(() => { const p = document.getElementById('panel'); if (p.dataset.state !== 'closed') document.getElementById('sheet-head').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' })); });
  await page.waitForTimeout(400);
  if (await page.$eval('#ctx', e => !e.hidden)) await page.evaluate(() => document.querySelector('#ctx [data-back],#ctx [data-close]')?.click());
  await page.waitForTimeout(300);
  assert.equal(await page.$eval('#panel', p => p.dataset.state), 'closed');
  assert.equal(await folded(), false, 'open again once the panel and spot are closed');
  // ▾ folds it by hand, and it stays folded on this phone for the day.
  await page.click('#jb-fold'); await page.waitForTimeout(150);
  assert.equal(await folded(), true, '▾ folds it');
  assert.ok(await page.evaluate(() => JSON.parse(localStorage.getItem('nvr-hot-jbfold'))?.day));
  await page.reload(); await page.waitForSelector('body[data-map-ready]', { timeout: 60000 }); await page.waitForTimeout(400);
  assert.equal(await folded(), true, 'still folded after a reload the same day');
  await page.click('#jb-chip'); await page.waitForTimeout(150);
  assert.equal(await folded(), false);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('nvr-hot-jbfold'))), null, 'a tap on the chip forgets the fold');
  // Never folds while the email box is in use.
  await page.focus('#joinbar-email'); await page.evaluate(() => document.getElementById('sheet-head').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }))); await page.waitForTimeout(400);
  await page.focus('#joinbar-email'); await page.waitForTimeout(100);
  assert.equal(await folded(), false, 'not while typing an email');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});
test('1440 x 900: the join bar does not fold by itself; ▾ and the chip still work', async () => {
  const { ctx, page } = await open(1440, 900, false, '', SPOTS_STATES.open());
  const folded = () => page.$eval('#joinbar', b => b.classList.contains('folded'));
  await page.waitForSelector('#top [data-spot]', { state: 'attached' }); await page.evaluate(() => document.querySelector('#top [data-spot]').click()); await page.waitForTimeout(500);
  assert.equal(await folded(), false, 'a spot open beside the map leaves the bar open');
  await page.click('#jb-fold'); await page.waitForTimeout(150);
  assert.equal(await folded(), true);
  await page.click('#jb-chip'); await page.waitForTimeout(150);
  assert.equal(await folded(), false);
  assert.deepEqual(page.errors, []);
  await ctx.close();
});
