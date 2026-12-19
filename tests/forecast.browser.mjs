// The Hot Map's forecasts in a real browser (Chromium through Playwright).
// Run: npm run test:forecast-browser, after `python3 forecast/build.py`
// has built site/map/fc (it is built by the publishing jobs, not kept in the
// repository). Skipped, and says so, when there is no built forecast.
//
// The rules (NVR, 13 Dec 2026): every forecast value is labelled
// "Forecast" with its model and issue or run time; measured values keep
// their station and time and are never mixed with a forecast; one moving
// layer at a time; still arrows for reduced motion; the visitor's limits
// are kept on the phone; nothing ever says it is safe or that anyone should go.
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

const HAVE = fs.existsSync(path.join(SITE, 'map/fc/meta.json'));
const skip = HAVE ? false : 'no built forecast in site/map/fc (run python3 forecast/build.py --out site/map/fc)';
const BANNED = /\bsafe\b|\bshould (go|head)\b|\bgo out\b|good to go/i;

// The saved real forecast (tests/fixtures/forecast-2026-12-19) can stand in
// for site/map/fc, with the clock set to just after it was built (9:40 pm
// Fri 18 Dec, Maryland time), as layout.browser.mjs does: then a check needs
// no build and does not depend on the day's weather or the real clock.
const FCX = path.join(ROOT, 'tests', 'fixtures', 'forecast-2026-12-19', 'fc');
const FC_AT = new Date('2026-12-19T02:40:00Z');
async function routeFc(ctx) {
  await ctx.route('**/map/fc/**', r => {
    const rel = decodeURIComponent(new URL(r.request().url()).pathname).replace(/^\/map\/fc\//, '');
    const f = path.join(FCX, rel);
    if (fs.existsSync(f) && fs.statSync(f).isFile()) return r.fulfill({ contentType: rel.endsWith('.png') ? 'image/png' : 'application/json', body: fs.readFileSync(f) });
    if (fs.existsSync(`${f}.gz`)) return r.fulfill({ contentType: 'application/json', body: zlib.gunzipSync(fs.readFileSync(`${f}.gz`)) });
    return r.fulfill({ status: 404, body: '' });
  });
}
const mapShot = async page => { const box = await page.$eval('#map', e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; }); return (await page.screenshot({ clip: box })).toString('base64'); };

async function open(width, height, { fixture = false, ...opts } = {}, query = '?waves=0&tour=0') {
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true, ...opts });
  if (fixture) await routeFc(ctx);
  // USGS's background is stood in for by one plain tile, so the counts never depend on its servers.
  await ctx.route('https://basemap.nationalmap.gov/**', r => r.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') }));
  // Spot checks need rated spots. Striped bass, the first-visit fish, is not
  // rated while the owners' season calendar is empty, so open on white perch.
  await ctx.addInitScript(() => { if (!localStorage.getItem('nvr-hot-species')) localStorage.setItem('nvr-hot-species', JSON.stringify('white-perch')); });
  const page = await ctx.newPage(); page.errors = []; page.on('pageerror', e => page.errors.push(e.message));
  if (fixture) await page.clock.install({ time: FC_AT });
  await page.goto(URL_ + query); await page.waitForSelector('body[data-map-ready]', { timeout: 60000 });
  await page.waitForTimeout(500);
  // The map as it opened, with no forecast layer on, for the wash count.
  if (query.includes('waves=0')) { await page.waitForTimeout(1500); page.baseline = await mapShot(page); }
  return { ctx, page };
}
const layer = (page, id) => page.evaluate(id => [...document.querySelectorAll('#layer-list input')].find(e => e.dataset.layer === id).click(), id);
async function full(page) { for (let i = 0; i < 4 && await page.$eval('#panel', p => p.dataset.state) !== 'full'; i++) { await page.click('#sheet-head'); await page.waitForTimeout(350); } }

test('every frame the meta file lists is there', { skip }, () => {
  const meta = JSON.parse(fs.readFileSync(path.join(SITE, 'map/fc/meta.json'), 'utf8'));
  for (const [name, l] of Object.entries(meta.layers)) for (const k of l.frames || []) assert.ok(fs.existsSync(path.join(SITE, `map/fc/${name}/${String(k).padStart(2, '0')}.png`)), `${name} frame ${k}`);
});

// How much of the map is the forecast's blue wash: the screenshot is read
// back in the page. The base map is black, grey, white, red and gold, so a
// pixel clearly bluer than it is red is the wash.
async function washPixels(page) {
  const box = await page.$eval('#map', e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; });
  const png = (await page.screenshot({ clip: box })).toString('base64');
  // The water is blue under the satellite picture (14 Dec 2026), so the wash
  // is the cool colour the forecast adds: pixels of a cool colour that differ
  // from the same pixel on the map as it opened, before any forecast layer
  // was on (the ramp's navy steps darken the blue water, its pale steps
  // brighten it).
  return page.evaluate(async ([b64, base]) => {
    const read = async src => { const img = new Image(); img.src = `data:image/png;base64,${src}`; await img.decode();
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d'); g.drawImage(img, 0, 0);
      return g.getImageData(0, 0, c.width, c.height).data; };
    const d = await read(b64), o = base ? await read(base) : null; let wash = 0, gold = 0;
    for (let i = 0; i < d.length; i += 4) {
      const cool = d[i + 2] > d[i] + 25 && d[i + 2] > 40;
      if (cool && (!o || o.length !== d.length || Math.abs(d[i] - o[i]) + Math.abs(d[i + 1] - o[i + 1]) + Math.abs(d[i + 2] - o[i + 2]) > 30)) wash++;
      if (d[i] > 200 && d[i + 1] > 150 && d[i + 1] < 215 && d[i + 2] < 90) gold++;
    }
    return { wash, gold, all: d.length / 4 };
  }, [png, page.baseline]);
}
const stats = page => page.evaluate(() => window.nvrForecastStats.get());
const NUMBER = { 'fc-wind': /^\d+ (kn|mph)$/, 'fc-waves': /^\d+\.\d ft( · \d+ s)?$/, 'fc-current': /^\d+\.\d kn$/ };

test('one forecast layer at a time: wash, marks and numbers, each named with its model', async () => {
  const { ctx, page } = await open(390, 844, { fixture: true });
  // Measured at the current hour (the bar may open on tomorrow morning).
  for (let i = 0; i < 60 && !(await page.$eval('#t-prev', e => e.disabled)); i++) await page.click('#t-prev');
  // The baseline is the map at the hour measured: the heat differs between hours.
  await page.waitForTimeout(1500); page.baseline = await mapShot(page);
  const before = await washPixels(page);
  assert.ok(before.wash < before.all * 0.02, 'no wash before a forecast layer is on');
  for (const id of ['fc-wind', 'fc-waves', 'fc-current']) {
    await layer(page, id); await page.waitForTimeout(2500);
    const on = await page.$$eval('#layer-list input[data-layer]:checked', e => e.map(x => x.dataset.layer).filter(x => x.startsWith('fc-')));
    assert.deepEqual(on, [id], 'only this forecast layer is on');
    assert.equal(await page.$eval('#fc-play', e => e.hidden), false, 'Play shows on the time bar');
    assert.match(await page.textContent('#fc-src'), /^(Wind|Waves|Currents) forecast: .*(NWS|NOAA).*(issued|run)/, 'the bar names the forecast, its model and its time');
    const px = await washPixels(page);
    assert.ok(px.wash > px.all * 0.05, `${id}: the strength wash is drawn (${px.wash} of ${px.all} pixels)`);
    const st = await stats(page);
    assert.ok(st.ok && st.marks > 20, `${id}: streaks or arrows are drawn (${st.marks})`);
    const nums = await page.$$eval('.fcb:not([hidden])', e => e.map(x => x.textContent));
    assert.ok(nums.length >= 3 && nums.every(t => NUMBER[id].test(t)), `${id}: numbers on the map (${nums.join(', ')})`);
    // The scale is labelled, and nothing about the forecast is gold.
    assert.match(await page.textContent('#fc-legend'), /(Wind|Wave height|Current), (kn|mph|ft)/);
    const chips = await page.$$eval('#fc-legend .sw2', e => e.map(x => getComputedStyle(x).backgroundColor.match(/\d+/g).map(Number)));
    assert.ok(chips.length === 6 && chips.every(([r, , b]) => b > r), 'the scale is the cool ramp, not gold');
    // The fishing heat stays on with its own key (plan 3a).
    assert.notEqual(await page.$eval('.legend-bar', e => getComputedStyle(e).display), 'none', 'the heat key stays while a forecast is on');
    assert.equal(await page.evaluate(() => window.nvrLayerVis('heat')), 'visible', 'and so does the heat');
  }
  const v0 = +(await page.$eval('#slider', e => e.value));
  await page.click('#fc-play'); await page.waitForTimeout(1800); await page.click('#fc-play');
  assert.ok(+(await page.$eval('#slider', e => e.value)) !== v0, 'Play moves through the hours');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('dragging the map keeps the streaks: nothing is wiped', { skip }, async () => {
  const { ctx, page } = await open(390, 844, { isMobile: false, hasTouch: false });
  // This test machine draws with software graphics, slowly enough to set off
  // the slow-phone fallback (fewer streaks, then still arrows). That is held
  // off here so the test is only about what a drag does.
  await page.evaluate(() => window.nvrForecastStats.holdMoving(true));
  await layer(page, 'fc-wind'); await page.waitForTimeout(2500);
  const a = await stats(page);
  await page.mouse.move(195, 420); await page.mouse.down();
  const during = [];
  for (let i = 0; i < 12; i++) { await page.mouse.move(195 + i * 6, 420 - i * 8); await page.waitForTimeout(60); during.push((await stats(page)).marks); }
  const px = await washPixels(page);
  await page.mouse.up();
  const b = await stats(page);
  assert.equal(b.particles, a.particles, 'the same particles after the drag');
  assert.ok(during.every(m => m > a.marks * 0.5), `streaks are drawn all through the drag (${during.join(', ')})`);
  assert.ok(b.frames > a.frames + 5, 'the layer kept drawing while the map moved');
  assert.ok(px.wash > px.all * 0.05, 'the wash is on screen mid-drag');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('changing the hour blends: the picture is never blank', { skip }, async () => {
  const { ctx, page } = await open(390, 844);
  await layer(page, 'fc-current'); await page.waitForTimeout(2500);
  const seen = []; let blended = false;
  for (const hr of [8, 9, 20, 3]) {
    await page.$eval('#slider', (e, v) => { e.value = String(v); e.dispatchEvent(new Event('input', { bubbles: true })); }, hr);
    for (let i = 0; i < 4; i++) { const st = await stats(page); if (st.mix > 0 && st.mix < 1) blended = true; seen.push((await washPixels(page)).wash); await page.waitForTimeout(60); }
  }
  const floor = Math.min(...seen);
  assert.ok(floor > 3000, `the wash stays on screen through every change of hour (fewest wash pixels ${floor})`);
  assert.ok(blended, 'one hour blends into the next');
  await ctx.close();
});

test('Layers turns the forecast off; the Hot Map stays on', { skip }, async () => {
  const { ctx, page } = await open(390, 844);
  await layer(page, 'fc-waves'); await page.waitForTimeout(2000);
  assert.equal(await page.evaluate(() => window.nvrLayerVis('heat')), 'visible', 'the heat stays on over the forecast');
  await layer(page, 'fc-waves'); await page.waitForTimeout(600);
  assert.equal(await page.$eval('#fc-play', e => e.hidden), true, 'Play is gone from the time bar');
  assert.equal(await page.$$eval('#layer-list input[data-layer]:checked', e => e.filter(x => x.dataset.layer.startsWith('fc-')).length), 0, 'the layer is switched off in Layers');
  assert.equal(await page.$$eval('.fcb', e => e.length), 0, 'the numbers are gone');
  assert.equal(await page.$eval('#fc-legend', e => e.hidden), true, 'the wave key is gone');
  assert.notEqual(await page.$eval('.legend-bar', e => getComputedStyle(e).display), 'none', 'the heat key stays');
  const px = await washPixels(page);
  assert.ok(px.wash < px.all * 0.02, 'the wash is gone');
  await ctx.close();
});

test('tapping open water: the forecast, labelled, and any buoy reading kept apart', { skip }, async () => {
  const { ctx, page } = await open(390, 844);
  // Open water well away from any buoy marker (a buoy tap opens its table),
  // and clear of spot dots and zones, which change with each update's
  // ratings: the first of a few open-water points where a tap opens nothing else.
  let at = null;
  for (const [lon, lat] of [[-76.28, 38.29], [-76.25, 38.2], [-76.33, 38.4], [-76.2, 38.1], [-76.35, 38.75]]) {
    const p = await page.evaluate(([x, y]) => window.nvrScreen(x, y), [lon, lat]);
    if (await page.evaluate(([x, y]) => window.nvrTapTarget(x, y) === null && document.elementFromPoint(x, y)?.classList.contains('maplibregl-canvas'), [p.x, p.y])) { at = p; break; }
  }
  assert.ok(at, 'a point of open water with nothing else under it');
  await page.mouse.click(at.x, at.y); await page.waitForTimeout(1500);
  const card = await page.$eval('#fc-tap', e => ({ hidden: e.hidden, text: e.innerText, r: e.getBoundingClientRect().toJSON() }));
  assert.equal(card.hidden, false);
  assert.ok(card.r.x >= 0 && card.r.x + card.r.width <= 390, 'the card fits the screen');
  assert.match(card.text, /FORECAST/i);
  assert.match(card.text, /(NWS|NOAA)[^\n]*(issued|run)/);
  if (/MEASURED/i.test(card.text)) assert.ok(card.text.search(/MEASURED/i) > card.text.search(/FORECAST/i), 'measured is a separate box under the forecast');
  assert.doesNotMatch(card.text, BANNED);
  await page.click('#fc-tap-x');
  assert.equal(await page.$eval('#fc-tap', e => e.hidden), true);
  await ctx.close();
});

test('a spot\'s forecast table: views, units, limits kept on the phone, no "safe"', { skip }, async () => {
  const { ctx, page } = await open(390, 844);
  await full(page); await page.click('#tab-spots'); await page.click('#sheet-body [data-spot]'); await page.waitForTimeout(1200); await full(page);
  // It opens on the sideways table; the old list is behind "List view", remembered.
  await page.waitForSelector('section.fc .fcs-t', { timeout: 20000 });
  await page.click('section.fc [data-fclist]');
  await page.waitForSelector('section.fc table.fct', { timeout: 20000 });
  assert.equal(await page.evaluate(() => localStorage.getItem('nvr-hot-fclist')), 'true', 'List view is remembered');
  // Every hourly slot still ahead: 48 on a fresh build, fewer as the built
  // forecast in site/map/fc ages (the hours gone are not listed).
  const M = JSON.parse(fs.readFileSync(path.join(SITE, 'map/fc/meta.json'), 'utf8'));
  const hourNow = Math.floor(Date.now() / 3600000) * 3600000, b0 = Date.parse(M.base);
  const ahead = Math.min(48, M.table_hours.filter((hr, i) => i > 0 && hr - M.table_hours[i - 1] === 1 && b0 + hr * 3600000 >= hourNow).length);
  const rows = await page.$$eval('section.fc tbody tr:not(.day):not(.gapnote)', e => e.length);
  assert.ok(ahead > 0 && rows >= ahead, `at least ${ahead} hourly rows (${rows})`);
  await page.click('section.fc [data-fcunit="mph"]');
  assert.match(await page.$eval('section.fc thead', e => e.textContent), /Wind\s*mph/);
  await page.click('section.fc [data-fcunit="kn"]');
  for (const v of ['days', 'week', 'hours']) { await page.click(`section.fc [data-fcview="${v}"]`); assert.ok(await page.$('section.fc table.fct')); }
  await page.click('section.fc [data-fclimits]');
  await page.fill('section.fc .limform input[name=wind]', '40'); await page.fill('section.fc .limform input[name=gust]', '50');
  await page.click('section.fc [data-fcsave]'); await page.waitForTimeout(300);
  assert.deepEqual(JSON.parse(await page.evaluate(() => localStorage.getItem('nvr-hot-limits'))), { wind: 40, gust: 50, wave: null, period: null });
  const marks = await page.$$eval('section.fc td.lim', e => e.map(x => x.className));
  assert.ok(marks.length > 0 && marks.every(c => /\b(in|over|unknown)\b/.test(c)), 'every hour is marked against the limits');
  assert.doesNotMatch(await page.$eval('section.fc', e => e.innerText), BANNED);
  await ctx.close();
});

test('a buoy: forecast against measured, kept apart, and its last 24 hours', { skip }, async () => {
  const { ctx, page } = await open(390, 844);
  await full(page); await page.click('#tab-conditions'); await page.click('[data-card="forecast"]');
  await page.waitForSelector('section.fc .vs', { timeout: 20000 });
  const vs = await page.$eval('section.fc .vs', e => e.innerText);
  assert.match(vs, /Forecast against measured/i);
  for (const line of vs.split('\n').filter(l => /FORECAST \d/.test(l))) assert.match(line, /MEASURED/, 'each pair shows both, side by side');
  assert.ok(await page.$('section.fc svg'), 'the 24-hour graph is drawn');
  await ctx.close();
});

test('reduced motion: still arrows, and the reason', { skip }, async () => {
  const { ctx, page } = await open(390, 844, { reducedMotion: 'reduce' });
  await layer(page, 'fc-wind'); await page.waitForTimeout(1500);
  assert.equal(await page.$eval('#fc-still', e => e.hidden), false);
  assert.match(await page.textContent('#fc-still'), /reduced motion/);
  assert.doesNotMatch(await page.textContent('#fc-still'), /phone/i, 'the note never says "phone" (red team P16)');
  const st = await stats(page);
  assert.equal(st.still, true, 'nothing moves');
  assert.ok(st.marks > 10, `still arrows are drawn (${st.marks})`);
  const f0 = st.frames; await page.waitForTimeout(1200);
  assert.ok((await stats(page)).frames - f0 <= 2, 'the map is not redrawn over and over');
  { const wp = await washPixels(page); assert.ok(wp.wash > 3000, `the wash is still shown (${wp.wash} of ${wp.all} pixels)`); }
  // The note is small and closable, and stays closed on this device.
  await page.click('#fc-still .x'); await page.waitForTimeout(200);
  assert.equal(await page.$eval('#fc-still', e => e.hidden), true, 'closed');
  await page.reload(); await page.waitForSelector('body[data-map-ready]'); await layer(page, 'fc-wind'); await page.waitForTimeout(1500);
  assert.equal(await page.$eval('#fc-still', e => e.hidden), true, 'still closed on the next visit');
  assert.equal((await stats(page)).still, true, 'the arrows are still');
  await ctx.close();
});

// Every visit opens on the wave forecast and the Hot Map together (Corey,
// 15 Dec 2026, replacing the 13 Dec "waves first, heat hidden"); ?waves=0
// opens without the waves.
test('the map opens on the wave forecast with the Hot Map on as well', { skip }, async () => {
  const { ctx, page } = await open(390, 844, {}, '?tour=0');
  for (let i = 0; i < 40 && await page.isHidden('#fc-play'); i++) await page.waitForTimeout(500);
  assert.ok(await page.isVisible('#fc-play'), 'Play shows on the time bar');
  assert.match(await page.innerText('#fc-src'), /wave/i);
  assert.ok(await page.$eval('#layer-list input[data-layer="fc-waves"]', e => e.checked), 'Waves is ticked under Layers');
  const vis = await page.evaluate(() => ['spot-fc', 'spot', 'heat', 'zone-glow'].map(id => window.nvrLayerVis(id)));
  assert.deepEqual(vis, ['visible', 'visible', 'visible', 'visible'], 'the heat, zones and dots stay on over the waves');
  assert.ok(await page.isVisible('#fc-legend') && await page.isVisible('.legend-bar'), 'both keys show');
  await page.click('#heat-btn'); await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.nvrLayerVis('spot-fc')), 'none', 'Hot Map: off hides the heat and dots');
  assert.ok(await page.isVisible('#fc-play'), 'and leaves the waves on');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});
