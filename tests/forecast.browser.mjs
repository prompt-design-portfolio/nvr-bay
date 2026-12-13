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

async function open(width, height, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true, ...opts });
  const page = await ctx.newPage(); page.errors = []; page.on('pageerror', e => page.errors.push(e.message));
  await page.goto(URL_); await page.waitForSelector('body[data-map-ready]', { timeout: 60000 });
  await page.waitForTimeout(500);
  return { ctx, page };
}
const layer = (page, id) => page.evaluate(id => [...document.querySelectorAll('#layer-list input')].find(e => e.dataset.layer === id).click(), id);
async function full(page) { for (let i = 0; i < 4 && await page.$eval('#panel', p => p.dataset.state) !== 'full'; i++) { await page.click('#sheet-head'); await page.waitForTimeout(350); } }

test('every frame the meta file lists is there', { skip }, () => {
  const meta = JSON.parse(fs.readFileSync(path.join(SITE, 'map/fc/meta.json'), 'utf8'));
  for (const [name, l] of Object.entries(meta.layers)) for (const k of l.frames || []) assert.ok(fs.existsSync(path.join(SITE, `map/fc/${name}/${String(k).padStart(2, '0')}.png`)), `${name} frame ${k}`);
});

test('one moving layer at a time, each named with its model', { skip }, async () => {
  const { ctx, page } = await open(390, 844);
  for (const id of ['fc-wind', 'fc-waves', 'fc-current']) {
    await layer(page, id); await page.waitForTimeout(1500);
    const on = await page.$$eval('#layer-list input:checked', e => e.map(x => x.dataset.layer).filter(x => x.startsWith('fc-')));
    assert.deepEqual(on, [id], 'only this moving layer is on');
    assert.equal(await page.$eval('#fcbar', e => e.hidden), false, 'the forecast bar shows');
    assert.match(await page.textContent('#fc-src'), /(NWS|NOAA).*(issued|run)/, 'the bar names the model and its time');
    assert.equal(await page.textContent('#fc-kind'), 'Forecast');
    const lit = await page.evaluate(() => { const c = document.querySelector('#fc-canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n; });
    assert.ok(lit > 1000, `${id} draws on the map (${lit} pixels)`);
  }
  await page.click('#fc-play'); await page.waitForTimeout(1800); await page.click('#fc-play');
  assert.ok(+(await page.$eval('#fc-slider', e => e.value)) > 0, 'Play moves through the hours');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('tapping open water: the forecast, labelled, and any buoy reading kept apart', { skip }, async () => {
  const { ctx, page } = await open(390, 844);
  await page.mouse.click(250, 300); await page.waitForTimeout(1500);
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
  await page.waitForSelector('section.fc table.fct', { timeout: 20000 });
  assert.ok(await page.$$eval('section.fc tbody tr:not(.day)', e => e.length) >= 48, 'at least 48 hourly rows');
  await page.click('section.fc [data-fcunit="mph"]');
  assert.match(await page.$eval('section.fc thead', e => e.textContent), /Wind mph/);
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
  await ctx.close();
});
