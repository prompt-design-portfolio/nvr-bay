// The sideways forecast table on the Hot Map itself, in a real browser
// (Chromium through Playwright), with no network: the real Maryland forecast
// kept in tests/fixtures/forecast-2026-12-19 (see its README) stands in for
// site/map/fc, and the clock is held at 9:40 pm Fri 18 Dec 2026 in Maryland,
// just after that forecast was built.
// Run: node --test tests/fctable-map.browser.mjs
//
// tests/fctable.browser.mjs checks the table on its own with made-up
// numbers; tests/layout.browser.mjs checks the buoy, the Forecast button and
// a water tap 18 miles from any buoy. This file checks the rest of the ways
// in and the edge cases: a water tap near a reporting buoy (the card is the
// table's folded first state, one tap gets the full table), the rain cells,
// share links, "Show on map", the Forecast button's memory and the
// visitor's position, a point on land, pressure, kn/mph after a reload, and
// no signal at a point opened before.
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
const FCX = path.join(ROOT, 'tests', 'fixtures', 'forecast-2026-12-19', 'fc');
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = createRequire(process.cwd() + '/')('playwright')); }

// The ratings files are built from the archive, not kept in the repository.
if (!fs.existsSync(path.join(SITE, 'map/ratings/index.json'))) execFileSync('node', ['src/run.mjs', '--rebuild-map'], { cwd: ROOT, stdio: 'ignore' });

// A static server like GitHub Pages, with the fixture's forecast in place of site/map/fc.
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.pmtiles': 'application/octet-stream' };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.startsWith('/map/fc/')) {
    const f = path.join(FCX, p.slice('/map/fc/'.length));
    if (!f.startsWith(FCX)) { res.writeHead(404); return res.end(); }
    if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); return res.end(fs.readFileSync(f)); }
    if (fs.existsSync(`${f}.gz`)) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(zlib.gunzipSync(fs.readFileSync(`${f}.gz`))); }
    res.writeHead(404); return res.end();
  }
  if (p === '/map/spots.json') { res.writeHead(404); return res.end(); }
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

const FC_AT = new Date('2026-12-19T02:40:00Z'); // 9:40 pm Fri 18 Dec in Maryland
const GOOSES = [-76.415, 38.556];
// Open water in the fixture's tile 5-5, a few miles from Gooses Reef (44062):
// the first of these that gives a card (not a spot dot, not the buoy) is used.
const NEAR_GOOSES = [[-76.37, 38.52], [-76.36, 38.6], [-76.39, 38.5], [-76.33, 38.55], [-76.44, 38.5], [-76.35, 38.48]];
// Land in the fixture's tile 6-5: no wind, wave or Bay model square within
// 3 squares (Calvert County, by Cove Point).
const LAND = [38.38, -76.43];
const AGE = /\d{1,2}(:\d\d)? (am|pm), (just now|\d+ min ago|\d+ h ago)/;

async function openFc(width, height, { hash = '', store = {}, geo = null } = {}) {
  const phone = width < 768;
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone, serviceWorkers: 'block',
    ...(geo ? { geolocation: geo, permissions: ['geolocation'] } : {}) });
  await ctx.route('https://basemap.nationalmap.gov/**', r => r.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') }));
  // Share: the link the page would hand to the phone's share sheet, kept for the test.
  await ctx.addInitScript(s => {
    for (const [k, v] of Object.entries(s)) if (localStorage.getItem(k) == null) localStorage.setItem(k, JSON.stringify(v));
    window.__shared = []; navigator.share = async d => { window.__shared.push(d); };
  }, { 'nvr-hot-species': 'white-perch', ...store });
  const page = await ctx.newPage(); page.errors = []; page.on('pageerror', e => page.errors.push(e.message));
  await page.clock.install({ time: FC_AT });
  await page.goto(`${URL_}?waves=0&tour=0${hash}`); await page.waitForSelector('body[data-map-ready]', { timeout: 60000 });
  await page.waitForTimeout(1200);
  return { ctx, page };
}
const box = (page, sel) => page.$eval(sel, el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, r: r.right, b: r.bottom }; });
const tableOpen = page => page.waitForSelector('#ctx section.fc .fcs-t', { timeout: 20000 });
const secText = page => page.$eval('#ctx section.fc', e => e.innerText);
// Every tap target in the open table and its header, and anything cut off.
const targets = page => page.evaluate(() => {
  const sec = document.querySelector('#ctx'), r = e => e.getBoundingClientRect();
  const small = [...sec.querySelectorAll('section.fc button, section.fc [role="switch"], section.fc .fcs-rib, .acts button')].filter(e => e.offsetParent)
    .map(e => ({ t: e.textContent.trim().slice(0, 24), w: Math.round(r(e).width), h: Math.round(r(e).height), hour: !!e.closest('th.fcs-hr') }))
    .filter(b => b.h < 44 || (!b.hour && b.w < 44));
  const cut = [...sec.querySelectorAll('section.fc .fcs-t td, section.fc .fcs-t th')].filter(e => getComputedStyle(e).display !== 'none' && !e.classList.contains('fcs-rain') && !e.classList.contains('fcs-note') && !e.classList.contains('fcs-day'))
    .filter(e => e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1).map(e => e.textContent.trim()).slice(0, 5);
  // The header lines and buttons above the table fit the panel's width.
  const wide = [...sec.querySelectorAll('.fcmeas *, h3, .acts')].filter(e => e.offsetParent && r(e).right > r(sec).right + 1).map(e => e.textContent.trim().slice(0, 30));
  // The ribbon: one 44 px tall strip; each day's share of it, in px.
  const rib = sec.querySelector('.fcs-rib');
  const days = [...sec.querySelectorAll('.fcs-rib-days span')].map(s => ({ d: s.dataset.day, w: Math.round(r(s).width) }));
  return { small, cut, wide, rib: rib ? Math.round(r(rib).height) : null, days, pageW: document.scrollingElement.scrollWidth };
});

// Tap open water near Gooses Reef like a finger, and return the card it opened.
async function tapNearGooses(page, w) {
  const card = w < 600 ? '#fc-tap' : '.fc-popup';
  for (const pt of NEAR_GOOSES) {
    await page.evaluate(([c, z]) => window.nvrJump(c, z), [pt, 10]); await page.waitForTimeout(600);
    const p = await page.evaluate(([x, y]) => window.nvrScreen(x, y), pt);
    if (await page.evaluate(([x, y]) => window.nvrBuoyNear(x, y), [p.x, p.y])) continue;
    await page.mouse.click(p.x, p.y); await page.waitForTimeout(900);
    if (await page.$(`${card} [data-fcfull]`).catch(() => null)) return { card, pt };
    await page.waitForSelector(`${card} [data-fcfull]`, { timeout: 4000 }).catch(() => null);
    if (await page.$(`${card} [data-fcfull]`)) return { card, pt };
    if (await page.$('#ctx [data-back]')) await page.click('#ctx [data-back]').catch(() => {});
  }
  return null;
}

for (const [w, hgt] of [[360, 740], [390, 844], [430, 932], [1280, 800]]) {
  test(`${w} x ${hgt}: a water tap near a reporting buoy: the card is the table's first state, one tap gets the full table`, async t0 => {
    const { ctx, page } = await openFc(w, hgt);
    const got = await tapNearGooses(page, w);
    assert.ok(got, 'a tap on open water near Gooses Reef opens the card');
    const { card } = got;
    // The card: the bar's hour, the source's own numbers, the button to the full table.
    const c = await page.$eval(card, e => e.innerText);
    const bar = await page.$eval('#time-label', e => e.textContent.trim());
    assert.match(c, /Forecast/i);
    assert.ok(c.includes(bar), `the card is at the bar's hour (${bar})`);
    assert.match(c, /Not for navigation/);
    const fb = await box(page, `${card} [data-fcfull]`);
    assert.ok(fb.w >= 44 && fb.h >= 44, `Full table is ${Math.round(fb.w)} x ${Math.round(fb.h)}`);
    assert.ok(fb.x >= 0 && fb.r <= w && fb.y >= 0 && fb.b <= hgt, 'Full table is on screen');
    const windKn = Number(/Wind\s+[NSEW]{1,3} (\d+) kn/.exec(c)?.[1]);
    // One tap: the full table, in the raised sheet or the side panel.
    await page.click(`${card} [data-fcfull]`); await tableOpen(page); await page.waitForTimeout(400);
    assert.match(await page.$eval('#ctx h3', e => e.textContent), /A point on the water/);
    const t = await secText(page);
    // The header: the nearest reporting buoy, how far and which way, its newest wind and waves with the time.
    assert.match(t, /MEASURED Gooses Reef buoy, [\d.]+ mi (N|NNE|NE|ENE|E|ESE|SE|SSE|S|SSW|SW|WSW|W|WNW|NW|NNW) of this point/i);
    const head = await page.$eval('#ctx .fcmeas', e => e.innerText);
    assert.match(head, /Wind[\s\S]*kn/); assert.match(head, /Waves[\s\S]*ft/); assert.match(head, AGE, 'measured values carry their time and age');
    assert.ok(t.search(/MEASURED/i) < t.search(/FORECAST/i), 'Measured on top, Forecast below, never mixed');
    assert.match(t, /Not for navigation/);
    // The same square as the card: the same wind at the bar's hour.
    const tableWind = await page.$eval('#ctx tr.fcs-wind td.fcs-sel .fcs-n', e => Number(e.textContent)).catch(() => null);
    if (Number.isFinite(windKn) && tableWind != null) assert.equal(tableWind, windKn, 'the card and the table read the same square');
    // Every target 44 px, nothing cut off, the page never scrolls sideways.
    const f = await targets(page);
    assert.deepEqual(f.small, [], 'every target is at least 44 px (hour columns: 44 px tall, the whole column)');
    assert.deepEqual(f.cut, [], 'no text cut off in the table');
    assert.deepEqual(f.wide, [], 'the header fits the panel');
    assert.ok(f.rib >= 44, `the ribbon is a 44 px tall target (${f.rib})`);
    // Each day's share of the ribbon follows its number of forecast times, so
    // the 6-hourly days are narrow; the whole ribbon is the target and the
    // arrow keys step day by day. Reported here, not failed (see README).
    t0.diagnostic(`ribbon days at ${w} px: ${f.days.map(d => `${d.d} ${d.w}`).join(', ')}`);
    assert.ok(f.pageW <= w, 'the page never scrolls sideways');
    // The row names stay put while the hours scroll under them.
    const l0 = (await box(page, '#ctx .fcs-lab')).x;
    await page.$eval('#ctx .fcs-wrap', e => { e.scrollLeft = 260; }); await page.waitForTimeout(150);
    assert.ok(Math.abs((await box(page, '#ctx .fcs-lab')).x - l0) < 1, 'the label column stays fixed');
    // The buoy's own table, in one more tap.
    const bb = await box(page, '#ctx [data-fcbuoy-open]');
    assert.ok(bb.h >= 44 && bb.w >= 44);
    assert.match(await page.$eval('#ctx [data-fcbuoy-open]', e => e.textContent), /Gooses Reef buoy's table/);
    await page.click('#ctx [data-fcbuoy-open]'); await tableOpen(page);
    assert.match(await page.$eval('#ctx h3', e => e.textContent), /Gooses Reef buoy/);
    if (w === 1280) {
      const p = await box(page, '#panel');
      assert.ok(p.w <= 440 && p.x < w / 2, `the table is in the side panel on the left (${Math.round(p.x)}, ${Math.round(p.w)} wide)`);
    } else assert.equal(await page.$eval('#panel', e => e.dataset.state), 'full', 'the sheet is raised full');
    assert.deepEqual(page.errors, []);
    await ctx.close();
  });
}

test('rain: one cell over its own 12 hours, never one per hour; every hour column is covered once', async () => {
  const { ctx, page } = await openFc(390, 844, { hash: '#fc=buoy:44062' });
  await tableOpen(page);
  const f = await page.evaluate(() => {
    const cols = document.querySelectorAll('#ctx th.fcs-hr').length;
    const row = document.querySelector('#ctx tr.fcs-rainrow');
    const cells = [...row.querySelectorAll('td')].map(td => ({ span: td.colSpan, p: td.dataset.p || null, text: td.textContent.trim(), title: td.title }));
    return { cols, cells };
  });
  const rain = f.cells.filter(c => c.p);
  assert.ok(rain.length > 0, 'rain cells');
  assert.equal(f.cells.reduce((a, c) => a + c.span, 0), f.cols, 'every column is covered exactly once');
  assert.equal(new Set(rain.map(c => c.p)).size, rain.length, 'each 12-hour period appears once');
  assert.ok(rain.some(c => c.span >= 6), 'in the hourly stretch a period spans many columns');
  for (const c of rain) {
    assert.match(c.text, /^\d{1,3}% ?12 h/, `labelled 12 h: ${c.text}`);
    assert.match(c.title, /over the 12 hours from/);
  }
  // A column with no 12-hour period says so; nothing is filled in.
  for (const c of f.cells.filter(x => !x.p)) { assert.equal(c.span, 1); assert.equal(c.text, '—'); }
  await ctx.close();
});

test('pressure: the buoy\'s measured pressure in the header only where it reports it', async () => {
  const { ctx, page } = await openFc(390, 844, { hash: '#fc=buoy:TPLM2' });
  await page.waitForSelector('#ctx section.fc .fcmeas', { timeout: 20000 }); await page.waitForTimeout(400);
  const tp = await page.$eval('#ctx .fcmeas', e => e.innerText);
  assert.match(tp, /MEASURED Thomas Point Light/i);
  assert.match(tp, /Pressure\s+(1018\.4 mb · .*(am|pm)|not reporting)/, tp);
  // No pressure forecast row anywhere.
  assert.doesNotMatch(await secText(page), /Pressure[\s\S]*FORECAST[\s\S]*Pressure/i);
  await page.evaluate(() => { location.hash = 'fc=buoy:44062'; });
  await page.waitForFunction(() => /Gooses Reef/.test(document.querySelector('#ctx h3')?.textContent || ''), null, { timeout: 20000 });
  await page.waitForSelector('#ctx section.fc .fcmeas'); await page.waitForTimeout(400);
  assert.doesNotMatch(await page.$eval('#ctx .fcmeas', e => e.innerText), /Pressure/, 'Gooses Reef sends no pressure: no line');
  await ctx.close();
});

test('#fc= links: Share gives the link, and the link (encoded or not) opens the same table; a point link too', async () => {
  const { ctx, page } = await openFc(390, 844, { hash: '#fc=buoy:44062' });
  await tableOpen(page);
  const sb = await box(page, '#ctx [data-fcshare]');
  assert.ok(sb.w >= 44 && sb.h >= 44);
  await page.click('#ctx [data-fcshare]'); await page.waitForTimeout(200);
  const shared = await page.evaluate(() => window.__shared);
  assert.equal(shared.length, 1);
  assert.match(shared[0].url, /^https:\/\/nvrbaits\.com\/#fc=buoy(%3A|:)44062$/);
  assert.match(shared[0].title, /Gooses Reef buoy/);
  await ctx.close();
  // The shared link's hash, as a visitor would open it.
  const hash = new URL(shared[0].url).hash.slice(1);
  const b = await openFc(390, 844, { hash: `#${hash}` });
  await tableOpen(b.page);
  assert.match(await b.page.$eval('#ctx h3', e => e.textContent), /Gooses Reef buoy/);
  // A point link, then a hash change while the page is open.
  await b.page.evaluate(() => { location.hash = 'fc=38.5200,-76.3700'; });
  await b.page.waitForFunction(() => /A point on the water/.test(document.querySelector('#ctx h3')?.textContent || ''), null, { timeout: 20000 });
  await tableOpen(b.page);
  assert.match(await b.page.$eval('#ctx', e => e.innerText), /38\.520° N, 76\.370° W/);
  await b.page.click('#ctx [data-fcshare]'); await b.page.waitForTimeout(200);
  assert.match((await b.page.evaluate(() => window.__shared))[0].url, /#fc=38\.52(00)?(%2C|,)-76\.37(00)?$/);
  assert.deepEqual(b.page.errors, []);
  await b.ctx.close();
});

test('"Show on map" lowers the sheet and puts the buoy in view', async () => {
  const { ctx, page } = await openFc(390, 844, { hash: '#fc=buoy:44062' });
  await tableOpen(page);
  await page.evaluate(() => window.nvrJump([-76.0, 39.3], 9)); await page.waitForTimeout(300);
  await page.click('#ctx [data-fcfly]'); await page.waitForTimeout(2500);
  assert.equal(await page.$eval('#panel', e => e.dataset.state), 'closed');
  // In the part of the map that shows (clear of the controls, the sheet and the time bar).
  const v = await page.evaluate(g => window.nvrFrame([g]), GOOSES);
  assert.equal(v.clear, 1, `the buoy is in view (${JSON.stringify(v)})`);
  assert.ok(Math.abs(v.center[0] - GOOSES[0]) < 0.02, 'the map moved to it');
  await ctx.close();
});

test('the Forecast button: the last place opened on this device, in one tap', async () => {
  const { ctx, page } = await openFc(390, 844, { store: { 'nvr-hot-fc-last': { kind: 'point', lat: 38.52, lon: -76.37 } } });
  await page.click('#fc-open'); await tableOpen(page);
  assert.match(await page.$eval('#ctx h3', e => e.textContent), /A point on the water/);
  assert.match(await page.$eval('#ctx', e => e.innerText), /38\.520° N, 76\.370° W/);
  // A shared link opens as sent and is not kept as the last place.
  await page.evaluate(() => { location.hash = 'fc=buoy:44063'; });
  await page.waitForFunction(() => /Annapolis/.test(document.querySelector('#ctx h3')?.textContent || ''), null, { timeout: 20000 });
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('nvr-hot-fc-last'))), { kind: 'point', lat: 38.52, lon: -76.37 });
  // A buoy opened by the visitor (here from a point's header) is.
  await page.evaluate(() => { location.hash = 'fc=38.5200,-76.3700'; });
  await page.waitForSelector('#ctx [data-fcbuoy-open]', { timeout: 20000 });
  await page.click('#ctx [data-fcbuoy-open]');
  await page.waitForFunction(() => /Gooses Reef/.test(document.querySelector('#ctx h3')?.textContent || ''), null, { timeout: 20000 });
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('nvr-hot-fc-last'))), { kind: 'buoy', id: '44062' });
  await ctx.close();
});

test('the Forecast button: the visitor\'s position once they have shared it on this visit, never saved', async () => {
  const { ctx, page } = await openFc(390, 844, { geo: { latitude: 38.52, longitude: -76.37 }, store: { 'nvr-hot-fc-last': { kind: 'buoy', id: '44063' } } });
  // The position is shared through "Near me" on the Spots list.
  await page.evaluate(() => document.querySelector('[data-sort="near"]').click()); await page.waitForTimeout(1500);
  await page.click('#fc-open'); await tableOpen(page);
  assert.match(await page.$eval('#ctx h3', e => e.textContent), /A point on the water/);
  assert.match(await page.$eval('#ctx', e => e.innerText), /38\.520° N, 76\.370° W/);
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('nvr-hot-fc-last'))), { kind: 'buoy', id: '44063' }, 'the position is not kept as the last place');
  await ctx.close();
});

test('a point on land says there is no forecast there, nothing filled in', async () => {
  const { ctx, page } = await openFc(390, 844, { hash: `#fc=${LAND[0]},${LAND[1]}` });
  await page.waitForFunction(() => /No forecast for this point/.test(document.querySelector('#ctx section.fc')?.innerText || ''), null, { timeout: 20000 });
  assert.match(await secText(page), /none of the forecasts has a square of water here/);
  assert.equal(await page.$('#ctx .fcs-t'), null);
  assert.equal(await page.$('#ctx table.fct'), null);
  await ctx.close();
});

test('kn / mph: the whole table and the buoy header change, and the choice is kept after a reload', async () => {
  const { ctx, page } = await openFc(390, 844, { hash: '#fc=buoy:44062' });
  await tableOpen(page); await page.waitForTimeout(300);
  const kn = await page.$eval('#ctx tr.fcs-wind td.fcs-sel .fcs-n', e => Number(e.textContent));
  await page.click('#ctx section.fc [data-fcunit="mph"]'); await page.waitForTimeout(300);
  const mph = await page.$eval('#ctx tr.fcs-wind td.fcs-sel .fcs-n', e => Number(e.textContent));
  if (Number.isFinite(kn) && kn > 0) assert.ok(Math.abs(mph - kn * 1.15078) <= 1, `${kn} kn is ${mph} mph`);
  assert.match(await page.$eval('#ctx .fcs-t', e => e.innerText), /mph/);
  assert.doesNotMatch(await page.$eval('#ctx .fcs-t', e => e.innerText), /\bkn\b/, 'no knots left in the table');
  await page.reload(); await tableOpen(page); await page.waitForTimeout(300);
  assert.equal(await page.$eval('#ctx section.fc [data-fcunit="mph"]', e => e.getAttribute('aria-pressed')), 'true');
  assert.match(await page.$eval('#ctx .fcs-t', e => e.innerText), /mph/);
  assert.match(await page.$eval('#ctx .fcmeas', e => e.innerText), /mph/, 'the buoy\'s measured wind in the same unit');
  await ctx.close();
});

test('no signal at a point opened before: the kept copy with its issue time; the buoy header says No signal', async () => {
  const { ctx, page } = await openFc(390, 844, { hash: '#fc=38.5200,-76.3700' });
  await tableOpen(page); await page.waitForTimeout(800);
  await page.click('#ctx [data-back]');
  await ctx.setOffline(true);
  await page.evaluate(() => { location.hash = 'fc=38.5200,-76.3700&again=1'; }); await tableOpen(page); await page.waitForTimeout(300);
  const t = await secText(page);
  assert.match(t, /No signal\. Forecast issued Fri 9:30 pm\./);
  assert.match(t, /No signal\. Buoy readings are shown only with a signal\./);
  assert.doesNotMatch(t, AGE, 'no measured reading with no signal');
  assert.ok(await page.$$eval('#ctx th.fcs-hr.fcs-past', e => e.length) > 0, 'the hours already gone are greyed');
  // A point never opened here: no numbers.
  await page.evaluate(() => { location.hash = 'fc=38.6000,-76.3000'; }); await page.waitForTimeout(1500);
  assert.match(await secText(page), /No signal/);
  assert.equal(await page.$('#ctx .fcs-t'), null);
  await ctx.close();
});

test('Not for navigation stays in sight above and below the table, and gold is never a value', async () => {
  const { ctx, page } = await openFc(390, 844, { hash: '#fc=buoy:44062' });
  await tableOpen(page); await page.waitForTimeout(300);
  const f = await page.evaluate(() => {
    const sec = document.querySelector('#ctx section.fc'), t = sec.querySelector('.fcs-t').getBoundingClientRect();
    const nav = [...document.querySelectorAll('#ctx *')].filter(e => e.children.length === 0 && /Not for navigation/.test(e.textContent)).map(e => e.getBoundingClientRect().top);
    const gold = [...sec.querySelectorAll('td')].filter(e => /rgb\(235, 185, 42\)/.test(getComputedStyle(e).backgroundColor) || /rgb\(235, 185, 42\)/.test(getComputedStyle(e).color)).map(e => e.className);
    const line = sec.querySelector('.fcs-nav'), rib = line.previousElementSibling.getBoundingClientRect();
    return { above: nav.some(y => y < t.top), below: nav.some(y => y > t.bottom), gold, navNote: !!document.querySelector('.nav-note')?.offsetParent,
      pos: getComputedStyle(line).position, underRibbon: line.getBoundingClientRect().top >= rib.bottom - 1 };
  });
  assert.ok(f.above && f.below, 'above and below the table');
  assert.equal(f.pos, 'static', 'the line under the table sits in the flow and never covers a row (Corey, 19 Dec 2026)');
  assert.ok(f.underRibbon, 'the line sits under the ribbon');
  assert.deepEqual(f.gold, [], 'no value cell is gold: gold marks only the chosen hour (its header and outline) and the visitor\'s limits');
  await ctx.close();
});

test('no signal: a point is kept under its forecast squares, so a tap a few metres away finds it', async () => {
  const { ctx, page } = await openFc(390, 844, { hash: '#fc=38.5200,-76.3700' });
  await tableOpen(page); await page.waitForTimeout(800);
  const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('nvr-hot-fc-saved')));
  assert.equal(kept.length, 1); assert.match(kept[0], /^fc\|sq:/, 'kept under its squares, not the exact position');
  await page.click('#ctx [data-back]');
  await ctx.setOffline(true);
  await page.evaluate(() => { location.hash = 'fc=38.5203,-76.3702'; }); await tableOpen(page); await page.waitForTimeout(300);
  assert.match(await secText(page), /No signal\. Forecast issued Fri 9:30 pm\./);
  await ctx.close();
});

test('a table link with a region opens the table when the map is already open', async () => {
  const { ctx, page } = await openFc(390, 844);
  await page.evaluate(() => { location.hash = 'fc=buoy:44062&region=middle'; });
  await tableOpen(page);
  assert.match(await secText(page), /at this buoy/i);
  await ctx.close();
});

test('a table file from a newer run is read only with that run\'s meta, never the older one\'s hours', async () => {
  const META = JSON.parse(fs.readFileSync(path.join(FCX, 'meta.json'), 'utf8'));
  // The new run's hours are an hour later than the old run's (the same
  // values), so a table read with the old meta would show the old times.
  const NEW = { ...META, made: '2026-12-19T03:28:35Z', table_hours: META.table_hours.map(x => x + 1) };
  const before = await (async () => {
    const { ctx, page } = await openFc(390, 844, { hash: '#fc=buoy:44062' });
    await tableOpen(page); await page.waitForTimeout(300);
    const ms = await page.$$eval('#ctx th.fcs-hr button', b => b.map(e => e.dataset.hr));
    await ctx.close(); return ms.map(Number);
  })();
  // Mid-visit, a new run is published: meta.json is the old one at first, then the new one.
  for (const mixed of [false, true]) {
    const { ctx, page } = await openFc(390, 844);
    let published = false;
    await ctx.route('**/map/fc/meta.json', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify(published && !mixed ? NEW : META) }));
    await ctx.route('**/map/fc/tables/*-*.json', async r => {
      const res = await r.fetch(); const T = await res.json();
      await r.fulfill({ contentType: 'application/json', body: JSON.stringify({ ...T, made: published ? NEW.made : META.made }) });
    });
    published = true;
    await page.evaluate(() => { location.hash = 'fc=buoy:44062'; });
    if (!mixed) {
      await tableOpen(page); await page.waitForTimeout(300);
      const hrs = (await page.$$eval('#ctx th.fcs-hr button', b => b.map(e => e.dataset.hr))).map(Number);
      // The same values under the new run's hours: every column an hour later.
      assert.deepEqual(hrs.slice(-5), before.slice(-5).map(x => x + 1), 'the new run\'s own hours');
    } else {
      await page.waitForFunction(() => /Forecast not available/.test(document.querySelector('#ctx section.fc')?.innerText || ''), null, { timeout: 20000 });
      assert.equal(await page.$('#ctx .fcs-t'), null, 'files from two runs on the server: nothing shown');
    }
    await ctx.close();
  }
});

test('a buoy\'s measured wave period has its own line and its own time', async () => {
  const { ctx, page } = await openFc(390, 844, { hash: '#fc=buoy:44062' });
  await tableOpen(page); await page.waitForTimeout(300);
  const t = await page.$eval('#ctx .fcmeas', e => e.innerText);
  assert.doesNotMatch(t, /ft, period/, 'the period is not inside the waves line');
  if (/Period/.test(t)) assert.match(t, /Period\s+\d+\.\d s · /);
  await ctx.close();
});
