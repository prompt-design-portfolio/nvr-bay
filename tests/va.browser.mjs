// The Hot Map with more than one group (owners' Stage 1 plan, 17 Dec 2026:
// Virginia), in a real browser (Chromium through Playwright).
// Run: node --test tests/va.browser.mjs (after the Virginia preview is built:
// node src/run.mjs --group va --no-archive ..., then node tools/preview.mjs,
// which this test runs again itself).
//
// Two pages are served. site/ as published, where data/regions.json is
// missing or lists Maryland only: no trace of Virginia may show. And the
// private preview (preview/site/, not in git), which lists Maryland and
// Virginia: one group's dataset at a time, its chips, its warnings, its
// agency's season line, its hidden reefs never shown, and "Not for
// navigation" in sight at every size.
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
const SITE = path.join(ROOT, 'site'), PREVIEW = path.join(ROOT, 'preview', 'site');
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = createRequire(process.cwd() + '/')('playwright')); }

// Maryland's ratings are built from the archive, not kept in the repository.
if (!fs.existsSync(path.join(SITE, 'map/ratings/index.json'))) execFileSync('node', ['src/run.mjs', '--rebuild-map'], { cwd: ROOT, stdio: 'ignore' });
// Virginia's files: since 17 Dec 2026 Virginia is public, so they are the
// published ones in site/ (its ratings rebuilt from the archive, as
// Maryland's are); tools/preview.mjs copies site/ into preview/site/, so the
// tests always see the page and Virginia's data as published. Before that,
// they came from a run into preview/ only.
const VA_NEEDED = ['data/latest-va.json', 'map/places-va.json', 'map/ratings/va/index.json', 'map/marine-zones-va.json'];
const VA_PUBLIC = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/groups/va.json'), 'utf8')).public === true;
if (VA_PUBLIC && !fs.existsSync(path.join(SITE, 'map/ratings/va/index.json')) && fs.existsSync(path.join(SITE, 'data/latest-va.json'))) execFileSync('node', ['src/run.mjs', '--group', 'va', '--rebuild-map'], { cwd: ROOT, stdio: 'ignore' });
const VA_BUILT = VA_NEEDED.every(f => fs.existsSync(path.join(VA_PUBLIC ? SITE : PREVIEW, f)));
if (VA_BUILT) execFileSync('node', ['tools/preview.mjs'], { cwd: ROOT, stdio: 'ignore' });
const skip = VA_BUILT ? false : VA_PUBLIC ? 'Virginia\'s published files are missing from site/' : 'the Virginia preview is not built (node src/run.mjs --group va --no-archive)';
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const VA_PLACES = VA_BUILT ? readJson(path.join(PREVIEW, 'map/places-va.json')) : { spots: [], hidden: [] };
const VA_ZONES = VA_BUILT ? readJson(path.join(PREVIEW, 'map/marine-zones-va.json')) : { place: {}, near: {} };
const VA_IDS = new Set(VA_PLACES.spots.map(s => s.id));
// Place ids are made per group, so a few names repeat in both (a Back Creek
// in each state); a place is Virginia's only when Maryland has no such id.
const MD_PLACES = readJson(path.join(SITE, 'map/places.json'));
const MD_IDS = new Set(MD_PLACES.spots.map(s => s.id));
const VA_ONLY = new Set([...VA_IDS].filter(id => !MD_IDS.has(id)));
const MD_UPPER_ZONE = Object.entries(readJson(path.join(SITE, 'map/marine-zones.json')).part).find(([, p]) => p === 'upper')[0];

// A static server like GitHub Pages: compressed text files, byte ranges for
// the map tiles. `over` maps a path to a body served in its place.
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.pmtiles': 'application/octet-stream' };
function serveDir(root, over = {}, slow = {}) {
  return http.createServer(async (req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (slow[p]) await new Promise(r => setTimeout(r, slow[p]));
    if (over[p]) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(over[p]())); }
    let f = path.join(root, p);
    if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
    if (!f.startsWith(root) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    const size = fs.statSync(f).size, type = TYPES[path.extname(f)] || 'application/octet-stream';
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    if (m) { const a = +m[1], b = m[2] ? +m[2] : size - 1; res.writeHead(206, { 'content-type': type, 'content-range': `bytes ${a}-${b}/${size}`, 'content-length': b - a + 1 }); return fs.createReadStream(f, { start: a, end: b }).pipe(res); }
    if (/\.(html|js|css|json)$/.test(f)) { const z = zlib.gzipSync(fs.readFileSync(f)); res.writeHead(200, { 'content-type': type, 'content-encoding': 'gzip' }); return res.end(z); }
    res.writeHead(200, { 'content-type': type, 'content-length': size }); fs.createReadStream(f).pipe(res);
  });
}
// The preview's reports, each with one warning of its own office's, so the
// warnings bar can be seen to follow the group shown.
const withAlert = (file, ...alerts) => () => { const r = readJson(path.join(PREVIEW, file)); r.alerts = [...(r.alerts || []), ...alerts]; return r; };
// Until the end of the hours the preview's Virginia ratings cover, so the
// test warnings are in force at every hour a spot card can show, whatever
// day the published data is from.
const VA_HOURS = VA_BUILT ? readJson(path.join(PREVIEW, 'map/ratings/va/white-perch.json')).hours : [];
const SOON = VA_HOURS.length ? new Date(Date.parse(VA_HOURS.at(-1)) + 3600e3).toISOString() : '2026-12-17T23:00:00-05:00';
const PRE_OVER = VA_BUILT ? {
  '/data/latest-va.json': withAlert('data/latest-va.json',
    { event: 'Small Craft Advisory', headline: 'Small Craft Advisory (test) for ANZ632', severity: 'Minor', area: 'Chesapeake Bay from New Point Comfort to Little Creek VA', zones: ['ANZ632'], ends: SOON, until: SOON, regions: ['bay-mouth'], link: 'https://forecast.weather.gov/shmrn.php?mz=anz632' },
    { event: 'Small Craft Advisory', headline: 'Small Craft Advisory (test) for ANZ636', severity: 'Minor', area: 'York River', zones: ['ANZ636'], ends: SOON, until: SOON, regions: ['york'], link: 'https://forecast.weather.gov/shmrn.php?mz=anz636' }),
  '/data/latest.json': withAlert('data/latest.json', { event: 'Gale Warning', headline: `Gale Warning (test) for ${MD_UPPER_ZONE}`, severity: 'Moderate', area: 'An Upper Bay zone (test)', zones: [MD_UPPER_ZONE], ends: SOON, until: SOON, regions: ['upper'], link: 'https://www.weather.gov/lwx/' }),
} : {};
// The third is the preview with data/regions.json answering slowly.
const SLOW_REGIONS = 2500;
// The preview as it was with no VMRC period in the season calendar (before
// Corey's entry of 18 Dec 2026): every part of Virginia "unknown", so the page
// says to check VMRC's rules and rates no striped bass; the same case
// tests/va-pipeline.test.mjs builds from the calendar.
const VMRC_LINK = VA_BUILT ? readJson(path.join(PREVIEW, 'data/regions.json')).agencies.vmrc.link : '';
const UNKNOWN = { status: 'unknown', line: 'Striped bass: check VMRC\u2019s current rules.', link: VMRC_LINK };
const allUnknown = o => Object.fromEntries(Object.keys(o).map(k => [k, { ...UNKNOWN }]));
const NO_VMRC = VA_BUILT ? {
  ...PRE_OVER,
  '/data/latest-va.json': () => { const r = PRE_OVER['/data/latest-va.json'](); for (const g of r.regions) g.season = { ...UNKNOWN, covered: false }; return r; },
  '/map/ratings/va/index.json': () => {
    const r = readJson(path.join(PREVIEW, 'map/ratings/va/index.json'));
    for (const d of Object.keys(r.season || {})) r.season[d] = allUnknown(r.season[d]);
    const sb = r.species.find(x => x.species === 'striped-bass');
    Object.assign(sb, { regions: Object.fromEntries(Object.keys(sb.regions).map(k => [k, 'unknown'])), rated: 0, partial: 0, top_word: null, peaks_by_word: {} });
    return r;
  },
  '/map/ratings/va/striped-bass.json': () => {
    const r = readJson(path.join(PREVIEW, 'map/ratings/va/striped-bass.json'));
    for (const d of Object.keys(r.gate)) r.gate[d].regions = allUnknown(r.gate[d].regions);
    for (const x of r.spots) Object.assign(x, { sc: x.sc.map(() => null), best: null, peak: null });
    return r;
  },
} : {};
// The fourth is the published page with a regions list naming Maryland
// alone, as before Virginia went public (17 Dec 2026).
const MD_ONLY_REGIONS = () => { const r = readJson(path.join(SITE, 'data/regions.json')); return { ...r, groups: r.groups.filter(g => g.id === 'md'), agencies: Object.fromEntries(Object.entries(r.agencies).filter(([a]) => a === 'md-dnr' || a === 'prfc')) }; };
const servers = [serveDir(SITE), serveDir(PREVIEW, PRE_OVER), serveDir(PREVIEW, PRE_OVER, { '/data/regions.json': SLOW_REGIONS }), serveDir(SITE, { '/data/regions.json': MD_ONLY_REGIONS }), serveDir(PREVIEW, NO_VMRC)];
for (const s of servers) await new Promise(r => s.listen(0, r));
const [SITE_URL, PRE_URL, SLOW_URL, MD_ONLY_URL, NO_VMRC_URL] = servers.map(s => `http://localhost:${s.address().port}/`);
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
after(async () => { await browser.close(); for (const s of servers) s.close(); });

// The morning of the preview's Virginia update, Maryland time.
const AT = '2026-12-17T10:00:00-05:00';
async function open(base, query = '', { width = 390, height = 844, species = null, ready = 'map', init = null, route = null } = {}) {
  const phone = width < 768;
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone, serviceWorkers: 'block' });
  if (init) await ctx.addInitScript(init);
  if (route) await ctx.route(route[0], route[1]);
  await ctx.route('https://basemap.nationalmap.gov/**', r => r.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') }));
  if (species) await ctx.addInitScript(sp => localStorage.setItem('nvr-hot-species', JSON.stringify(sp)), species);
  const page = await ctx.newPage(); page.errors = []; page.on('pageerror', e => page.errors.push(e.message));
  page.asked = []; page.on('request', r => { if (r.url().startsWith(base)) page.asked.push({ path: new URL(r.url()).pathname, at: Date.now() }); });
  await page.clock.install({ time: new Date(AT) });
  await page.goto(base + query);
  if (ready === 'map') { await page.waitForSelector('body[data-map-ready]', { timeout: 60000 }); await page.waitForTimeout(1200); }
  return { ctx, page };
}
const mapQ = (q = '') => `map/?waves=0&tour=0${q}`;
const group = page => page.evaluate(() => window.nvrGroup());
const waitGroup = (page, id) => page.waitForFunction(g => window.nvrGroup()?.id === g && !window.nvrGroup().switching, id, { timeout: 30000 });
async function sheet(page, state = 'half') {
  if (await page.evaluate(() => matchMedia('(min-width: 768px)').matches)) return;
  for (let i = 0; i < 3 && await page.$eval('#panel', e => e.dataset.state) !== state; i++) { await page.click('#sheet-head'); await page.waitForTimeout(350); }
}
async function find(page, q) {
  await sheet(page, 'full');
  await page.evaluate(() => document.getElementById('tab-spots').click()); await page.waitForTimeout(300);
  await page.fill('#find-q', q); await page.waitForTimeout(700);
  return page.$$eval('#find-list button', e => e.map(b => ({ spot: b.dataset.findSpot || null, t: b.innerText.replace(/\s+/g, ' ') })));
}
async function openSpot(page, id) {
  const p = VA_PLACES.spots.find(s => s.id === id);
  const hits = await find(page, p.name);
  assert.ok(hits.some(x => x.spot === id), `${p.name} is found by name`);
  await page.click(`#find-list button[data-find-spot="${id}"]`); await page.waitForTimeout(900);
  return page.$eval('#ctx', e => e.innerText.replace(/\s+/g, ' '));
}
const VA_WORDS = /Va\. North|Virginia|Bay Mouth|York River|James|VMRC|Wakefield/;

test('the page with a Maryland-only regions list (as before 17 Dec): no Virginia chip, dot, search hit or Conditions card', async () => {
  const { ctx, page } = await open(MD_ONLY_URL, mapQ());
  assert.deepEqual(await page.$$eval('#region-chips button', e => e.map(x => x.textContent)), ['All', 'Upper', 'Middle', 'Lower', 'Potomac']);
  const g = await group(page);
  assert.equal(g.id, 'md');
  const mdCount = MD_PLACES.spots.length;
  assert.equal(g.spots, mdCount, 'only places.json\'s spots are on the map');
  const ids = await page.evaluate(() => { const m = []; for (const b of document.querySelectorAll('[data-spot]')) m.push(b.dataset.spot); return m; });
  assert.ok(ids.length && !ids.some(id => VA_ONLY.has(id)), 'no Virginia place is listed');
  for (const q of ['Thimble Shoal', 'Bay Mouth', 'Kiptopeke']) {
    const hits = await find(page, q);
    assert.ok(!hits.some(x => x.spot && VA_ONLY.has(x.spot)), `no Virginia spot for "${q}"`);
    assert.ok(!hits.some(x => /Bay Mouth|York River|Va\. North|James & Hampton/.test(x.t)), `no Virginia part of the Bay for "${q}"`);
  }
  await page.fill('#find-q', '');
  await page.evaluate(() => document.getElementById('tab-conditions').click()); await page.waitForTimeout(500);
  assert.doesNotMatch(await page.$eval('#pane-conditions', e => e.innerText), VA_WORDS, 'Conditions names no Virginia water');
  await page.evaluate(() => document.getElementById('tab-report').click()); await page.waitForTimeout(500);
  assert.doesNotMatch(await page.$eval('#pane-report', e => e.innerText), /Va\. North|Virginia Bay North|Bay Mouth|York River|VMRC/, 'the Report names no Virginia water');
  assert.deepEqual(page.errors, []);
  await ctx.close();
  // How it works: no Virginia section.
  const a = await open(MD_ONLY_URL, 'map/about.html', { ready: 'none' });
  await a.page.waitForSelector('#rules li', { timeout: 30000 });
  assert.equal(await a.page.$$eval('.group-about', e => e.length), 0);
  await a.ctx.close();
});

for (const [w, h] of [[390, 844], [412, 915]]) {
  test(`preview ${w} x ${h}: eight chips and All on one row that scrolls, each reachable and uncovered`, { skip }, async () => {
    const { ctx, page } = await open(PRE_URL, mapQ(), { width: w, height: h });
    const want = ['All', 'Upper', 'Middle', 'Lower', 'Potomac', 'Va. North', 'Bay Mouth', 'York', 'James'];
    assert.deepEqual(await page.$$eval('#region-chips button', e => e.map(x => x.textContent)), want);
    await sheet(page, 'half');
    const row = await page.$eval('#region-chips', e => { const r = e.getBoundingClientRect(); return { x: r.x, r: r.right, sw: e.scrollWidth, cw: e.clientWidth }; });
    const ys = await page.$$eval('#region-chips button', e => e.map(x => Math.round(x.getBoundingClientRect().top)));
    assert.equal(new Set(ys).size, 1, `one row (tops ${[...new Set(ys)].join(', ')})`);
    for (const t of want) {
      const sel = `#region-chips button:text-is("${t}")`;
      await page.$eval(sel, e => e.scrollIntoView({ block: 'nearest', inline: 'nearest' })); await page.waitForTimeout(150);
      const c = await page.$eval(sel, x => { const r = x.getBoundingClientRect(); return { x: r.x, r: r.right, top: document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('button') === x, cut: x.scrollWidth > x.clientWidth }; });
      assert.ok(c.x >= row.x - 0.5 && c.r <= row.r + 0.5, `${t} scrolls fully into its row`);
      assert.ok(c.top, `${t} is not covered`);
      assert.ok(!c.cut, `${t}'s label is whole`);
    }
    assert.ok((await page.evaluate(() => innerWidth)) >= (await page.evaluate(() => document.documentElement.scrollWidth)), 'the page itself does not scroll sideways');
    assert.deepEqual(page.errors, []);
    await ctx.close();
  });
}

test('preview: tapping Bay Mouth shows Virginia\'s dataset and its own warnings', { skip }, async () => {
  const { ctx, page } = await open(NO_VMRC_URL, mapQ(), { species: 'white-perch' });
  assert.equal((await group(page)).id, 'md');
  // Maryland's own warning first (the test's Gale Warning, Upper Bay).
  await sheet(page, 'half');
  await page.click('#region-chips button[data-region="upper"]'); await page.waitForTimeout(1200);
  assert.match(await page.$eval('#warn-bar', e => e.innerText), /Gale Warning/);
  await sheet(page, 'half');
  await page.click('#region-chips button[data-region="bay-mouth"]');
  await waitGroup(page, 'va'); await page.waitForTimeout(1200);
  const g = await group(page);
  assert.equal(g.region, 'bay-mouth');
  assert.equal(g.spots, VA_PLACES.spots.length, 'the dots are places-va.json\'s spots');
  // The dots and heat: Virginia's places only.
  const ids = await page.evaluate(() => [...new Set([...document.querySelectorAll('#top [data-spot], #list-body [data-spot]')].map(b => b.dataset.spot))]);
  assert.ok(ids.length > 0, 'Virginia places are listed');
  assert.ok(ids.every(id => VA_IDS.has(id)) && ids.some(id => VA_ONLY.has(id)), 'every listed place is a Virginia place');
  // The warnings bar: Wakefield's advisory for ANZ632, never Sterling's gale.
  const bar = await page.$eval('#warn-bar', e => e.innerText.replace(/\s+/g, ' '));
  assert.match(bar, /Small Craft Advisory/);
  assert.match(bar, /Bay Mouth/);
  assert.doesNotMatch(bar, /Gale|elsewhere/);
  await page.click('#warn-bar'); await page.waitForTimeout(400);
  const list = await page.$eval('#warn-list', e => e.innerText);
  assert.match(list, /Small Craft Advisory/); assert.doesNotMatch(list, /Gale Warning/);
  await page.click('#warn-x'); await page.waitForTimeout(300);
  // Conditions and the Report: Virginia's stations and parts of the Bay.
  await page.evaluate(() => document.getElementById('tab-conditions').click()); await page.waitForTimeout(500);
  assert.match(await page.$eval('#cond-where', e => e.innerText), /^Bay Mouth/);
  await page.click('[data-card="river"]'); await page.waitForTimeout(300);
  const river = await page.$eval('#cond-detail', e => e.innerText);
  assert.match(river, /James River near Richmond/); assert.match(river, /Appomattox River/); assert.match(river, /Chickahominy River/);
  await page.evaluate(() => document.getElementById('tab-report').click()); await page.waitForTimeout(500);
  // textContent: the season and water quality sections start closed.
  const rep = await page.$eval('#pane-report', e => e.textContent);
  assert.match(rep, /Virginia Chesapeake report/);
  assert.match(rep, /check VMRC’s current rules/);
  assert.match(rep, /From VMRC: current rules/);
  assert.doesNotMatch(rep, /From Maryland DNR|Maryland DNR’s fishing report|Eyes on the Bay/);
  assert.equal(await page.$$eval('[data-region-sec]', e => e.length), 1, 'only Bay Mouth is shown');
  // The forecast follows: the tap card reads Virginia's forecast folder.
  const asked = [];
  page.on('request', r => { if (/\/map\/fc(-va)?\//.test(r.url())) asked.push(new URL(r.url()).pathname); });
  await page.click('#layers-btn'); await page.waitForTimeout(300);
  await page.check('#layer-list input[data-layer="fc-wind"]'); await page.waitForTimeout(1500);
  assert.ok(asked.length && asked.every(p => p.startsWith('/map/fc-va/')), `the forecast is Virginia's (${asked.slice(0, 3).join(', ')})`);
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('preview: #region=york opens on York; panning from Maryland to Virginia switches', { skip }, async () => {
  let { ctx, page } = await open(PRE_URL, mapQ('#region=york'));
  let g = await group(page);
  assert.equal(g.id, 'va'); assert.equal(g.region, 'york');
  assert.equal(await page.$eval('#region-chips [aria-pressed="true"]', e => e.textContent), 'York');
  const york = VA_PLACES.spots.filter(s => s.region === 'york');
  const v = await page.evaluate(() => window.nvrView());
  const lat = york.map(s => s.lat), lon = york.map(s => s.lon);
  assert.ok(v.lat > Math.min(...lat) - 0.1 && v.lat < Math.max(...lat) + 0.1 && v.lng > Math.min(...lon) - 0.1 && v.lng < Math.max(...lon) + 0.1, `the map is over the York (${v.lng.toFixed(2)}, ${v.lat.toFixed(2)})`);
  await ctx.close();
  // ?region= does the same.
  ({ ctx, page } = await open(PRE_URL, mapQ('&region=james')));
  g = await group(page); assert.equal(g.id, 'va'); assert.equal(g.region, 'james');
  await ctx.close();
  // Maryland first; the map moved south into Virginia's places.
  ({ ctx, page } = await open(PRE_URL, mapQ()));
  assert.equal((await group(page)).id, 'md');
  await page.evaluate(() => window.nvrJump([-76.15, 37.25], 9.5));
  await waitGroup(page, 'va');
  assert.equal((await group(page)).region, 'all');
  // And back north.
  await page.evaluate(() => window.nvrJump([-76.4, 38.9], 9.5));
  await waitGroup(page, 'md');
  // The group is kept for the next visit.
  await page.evaluate(() => window.nvrJump([-76.2, 37.0], 10));
  await waitGroup(page, 'va'); await page.waitForTimeout(800);
  const p2 = await ctx.newPage(); await p2.clock.install({ time: new Date(AT) }); await p2.goto(PRE_URL + mapQ()); await p2.waitForSelector('body[data-map-ready]', { timeout: 60000 });
  assert.equal((await p2.evaluate(() => window.nvrGroup())).id, 'va', 'a return visit opens on Virginia');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('preview: a Virginia spot says "check VMRC’s current rules" with VMRC\'s link, and no striped bass heat', { skip }, async () => {
  const { ctx, page } = await open(NO_VMRC_URL, mapQ('#region=bay-mouth'), { species: 'striped-bass' });
  const rated = await page.evaluate(() => window.nvrRated());
  assert.ok(!rated || rated.rated === 0, 'no striped bass is rated in Virginia with no season entered');
  assert.equal((await page.evaluate(() => window.nvrHot())).points ?? 0, 0, 'no gold heat');
  const card = await openSpot(page, 'thimble-shoal-shoal');
  assert.match(card, /Striped bass: check VMRC’s current rules\./);
  const a = await page.$$eval('#ctx a', e => e.filter(x => /VMRC’s current rules/.test(x.textContent)).map(x => x.href));
  const vmrc = readJson(path.join(PREVIEW, 'data/regions.json')).agencies.vmrc.link;
  assert.deepEqual(a, [vmrc], 'the words are the link, to VMRC');
  assert.doesNotMatch(card, /Maryland DNR/);
  // The species list names VMRC, never Maryland DNR.
  await page.click('#species-btn'); await page.waitForTimeout(300);
  const sp = await page.$eval('#species-list [data-species="striped-bass"]', e => e.innerText);
  assert.match(sp, /check VMRC rules/); assert.doesNotMatch(sp, /Maryland DNR/);
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('preview: a spot in the Regulated Navigation Area says so, with its CFR section', { skip }, async () => {
  const { ctx, page } = await open(PRE_URL, mapQ('#region=bay-mouth'), { species: 'white-perch' });
  const card = await openSpot(page, 'thimble-shoal-shoal');
  assert.ok(VA_PLACES.spots.find(s => s.id === 'thimble-shoal-shoal').notes?.includes('165.501'));
  assert.match(card, /Regulated Navigation Area \(33 CFR 165\.501\)/);
  await ctx.close();
});

test('preview: the reefs named only by VMRC are shown and found by name (owners, 17 Dec 2026)', { skip }, async () => {
  const { ctx, page } = await open(PRE_URL, mapQ('#region=bay-mouth'), { species: 'white-perch' });
  assert.deepEqual(VA_PLACES.hidden || [], [], 'nothing hidden');
  for (const q of ['Bluefish Rock', 'Cabbage Patch', 'Asphalt Pile']) {
    const hits = await find(page, q);
    assert.ok(hits.some(x => x.spot), `a spot for "${q}"`);
  }
  const shown = await page.evaluate(() => window.nvrGroup().spots);
  assert.equal(shown, VA_PLACES.spots.length);
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

for (const [w, h] of [[390, 844], [412, 915], [1440, 900]]) {
  test(`preview ${w} x ${h} in Virginia: "Not for navigation" stays in sight`, { skip }, async () => {
    const { ctx, page } = await open(PRE_URL, mapQ('#region=bay-mouth'), { width: w, height: h, species: 'white-perch' });
    const inSight = async what => {
      const v = await page.$eval('.nav-note', e => { const r = e.getBoundingClientRect(); const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return { vis: r.width > 0 && r.height > 0 && r.bottom <= innerHeight && r.top >= 0 && getComputedStyle(e).visibility !== 'hidden', top: !!top && e.contains(top) }; });
      assert.ok(v.vis && v.top, `"Not for navigation" is in sight ${what}`);
    };
    await inSight('on opening');
    await sheet(page, 'half'); await inSight('with the sheet half way');
    await openSpot(page, 'thimble-shoal-shoal'); await sheet(page, 'half'); await inSight('with a Virginia spot open');
    await ctx.close();
  });
}

test('preview: a Virginia spot takes its marine zone by Maryland\'s 5-mile rule; only one beyond it says no zone covers it', { skip }, async () => {
  // Beyond 5 miles of every zone: the no-zone line, and no zone's warning.
  const outside = VA_PLACES.spots.find(s => !VA_ZONES.place[s.id] && s.region === 'james') || VA_PLACES.spots.find(s => !VA_ZONES.place[s.id]);
  assert.ok(outside, 'the preview has places beyond every zone');
  const { ctx, page } = await open(PRE_URL, mapQ('#region=york'), { species: 'white-perch' });
  let card = await openSpot(page, outside.id);
  assert.match(card, /No Weather Service marine zone covers this water, so no marine warnings are issued here\./, `${outside.name}`);
  assert.doesNotMatch(card, /Small Craft Advisory|marine zone ANZ/, `${outside.name} borrows no zone's warning`);
  await page.click('#ctx [data-back]'); await page.waitForTimeout(300);
  // Sarah Creek mouth, 0.3 mi outside the York River zone (ANZ636): it takes
  // that zone and its warning, as a Maryland place would.
  assert.equal(VA_ZONES.place['sarah-creek-mouth-creek'], 'ANZ636');
  assert.ok(VA_ZONES.near['sarah-creek-mouth-creek'] > 0);
  card = await openSpot(page, 'sarah-creek-mouth-creek');
  assert.doesNotMatch(card, /No Weather Service marine zone covers/);
  assert.match(card, /Small Craft Advisory/, 'the York River advisory is on its card');
  assert.match(card, /the nearest marine zone, ANZ636 \(York River\), 0\.3 mi away/);
  await page.click('#ctx [data-back]'); await page.waitForTimeout(300);
  // A place farther out (2 mi or more) but within 5 miles also takes its zone.
  const near = VA_PLACES.spots.find(s => (VA_ZONES.near[s.id] ?? 0) >= 2 && VA_ZONES.place[s.id]);
  card = await openSpot(page, near.id);
  assert.doesNotMatch(card, /No Weather Service marine zone covers/, `${near.name}`);
  assert.match(card, new RegExp(`the nearest marine zone, ${VA_ZONES.place[near.id]}`));
  await page.click('#ctx [data-back]'); await page.waitForTimeout(300);
  // A place inside ANZ632 gets its zone's advisory.
  const inside = VA_PLACES.spots.find(s => VA_ZONES.place[s.id] === 'ANZ632' && VA_ZONES.near[s.id] == null);
  card = await openSpot(page, inside.id);
  assert.match(card, /marine zone ANZ632/);
  assert.match(card, /Small Craft Advisory/);
  // Far fewer than before: only places beyond every zone's 5 miles.
  const none = VA_PLACES.spots.filter(s => !VA_ZONES.place[s.id]).length;
  assert.ok(none < VA_PLACES.spots.length / 10, `${none} places have no zone`);
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('preview: the report page and How it works show Virginia when it is listed', { skip }, async t => {
  // About names the forecast's models only when Virginia's forecast is in the
  // preview (gitignored, fetched with forecast/keep_live.py); the report page
  // and every other name are checked either way.
  const hasFc = fs.existsSync(path.join(PREVIEW, 'map/fc-va/meta.json'));
  if (!hasFc) t.diagnostic('no Virginia forecast in preview/site/map/fc-va: the two forecast model names on About are not checked');
  let { ctx, page } = await open(NO_VMRC_URL, '?group=va', { ready: 'none' });
  await page.waitForSelector('#region .card', { timeout: 30000 });
  assert.equal(await page.$eval('header h1', e => e.textContent), 'Virginia Chesapeake report');
  await page.click('#regions [data-region="james"]'); await page.waitForTimeout(300);
  const reg = await page.$eval('#region', e => e.innerText);
  for (const r of ['James River near Richmond', 'Appomattox River at Matoaca', 'Chickahominy River near Providence Forge']) assert.match(reg, new RegExp(r), `every gauge: ${r}`);
  assert.match(await page.$eval('#season', e => e.innerText), /check VMRC’s current rules/);
  assert.doesNotMatch(await page.$eval('#water', e => e.innerText), /Eyes on the Bay/);
  assert.equal(await page.$$eval('[data-dnr-report]', e => e.length), 0);
  await ctx.close();
  ({ ctx, page } = await open(PRE_URL, 'map/about.html', { ready: 'none' }));
  await page.waitForSelector('#group-va h3', { timeout: 30000 });
  const about = await page.$eval('#group-va', e => e.innerText);
  const models = hasFc ? ['Chesapeake Bay Operational Forecast System', 'Nearshore Wave Prediction System'] : [];
  for (const x of ['NOAA Electronic Navigational Charts', 'Geographic Names', ...models, 'Virginia Marine Resources Commission', 'Potomac River Fisheries Commission', 'Virginia Department of Wildlife Resources', '33 CFR 334.220', 'Nandua-Pungoteague', 'Bluefish Rock', 'public artificial reef layer', 'Rules 0.7-va']) assert.ok(about.includes(x), `About names ${x}`);
  assert.ok(!about.includes('proposed, not approved'), 'the rules are shown as approved');
  assert.ok(await page.isVisible('text=Not for navigation'));
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

// ---------- Maryland's speed, and nothing of another group's until it is shown ----------
const MD_FILES = /^\/(data\/latest\.json|map\/places\.json|map\/ratings\/(index|stations|[a-z-]+)\.json|map\/bay\.pmtiles|map\/labels\.json|map\/marine-zones\.json|map\/water(-fill)?\.png|map\/fc\/.*)$/;
const VA_FILES = /(-va\.(json|png|pmtiles|js)|\/ratings\/va\/|\/rules\/va\/|\/fc-va\/)/;

test('Maryland opens without waiting for data/regions.json; the other chips come when it does, and nothing of Virginia loads', { skip }, async () => {
  const t0 = Date.now();
  const { ctx, page } = await open(SLOW_URL, mapQ(), { ready: 'none' });
  await page.waitForSelector('#top [data-spot]', { timeout: 30000, state: 'attached' });
  const topAt = Date.now();
  // Maryland's spots are listed while data/regions.json is still on its way.
  assert.equal(await page.$$eval('#region-chips button', e => e.length), 5, 'Maryland\'s chips first');
  assert.ok(topAt - t0 < SLOW_REGIONS, `Top spots in ${topAt - t0} ms, before regions.json (${SLOW_REGIONS} ms)`);
  const first = p => page.asked.find(x => x.path === p)?.at;
  assert.ok(first('/data/latest.json') - first('/data/regions.json') < SLOW_REGIONS / 2, 'the report is asked for at the same time as regions.json');
  // Then Virginia's chips join the row.
  await page.waitForFunction(() => document.querySelectorAll('#region-chips button').length === 9, null, { timeout: 30000 });
  await page.waitForSelector('body[data-map-ready]', { timeout: 60000 }); await page.waitForTimeout(1500);
  assert.equal((await group(page)).id, 'md');
  const va = page.asked.filter(x => VA_FILES.test(x.path)).map(x => x.path);
  assert.deepEqual(va, [], 'no Virginia tiles, labels, report or forecast for a Maryland visitor');
  assert.ok(!(await page.evaluate(() => window.nvrLayerOrder())).some(id => /-va$/.test(id)), 'no Virginia map layers');
  // Panning into Virginia loads Virginia's chart and names then, and only then.
  await page.evaluate(() => window.nvrJump([-76.2, 37.1], 9.5));
  await waitGroup(page, 'va'); await page.waitForTimeout(1500);
  assert.ok(page.asked.some(x => x.path === '/map/bay-va.pmtiles') && page.asked.some(x => x.path === '/map/labels-va.json'));
  const order = await page.evaluate(() => window.nvrLayerOrder());
  // Each group's chart layers go in two runs, Maryland's then Virginia's:
  // all the water (depths, contours), then all the land and lines. The map
  // redraws its tile masks each time the chart source changes between
  // layers; taking turns made panning stutter where both groups' charts show
  // (Corey, 17 Dec 2026). The forecast colour sits between all the water and
  // all the land, as it did with Maryland alone, so Virginia's depths never
  // cover it and the land still does.
  const WATER = ['deep4', 'deep5', 'contour'], LAND = ['land4', 'land5', 'shore4', 'shore5', 'piers', 'restricted', 'restricted-fill'];
  const run = ids => [...ids, ...ids.map(id => `${id}-va`)].map(id => order.indexOf(id));
  const w = run(WATER), l = run(LAND);
  assert.ok(w.every(x => x >= 0) && l.every(x => x >= 0), 'every chart layer of both groups is on the map');
  assert.deepEqual(w.map((x, k) => x - w[0] - k), w.map(() => 0), 'Maryland\'s water, then Virginia\'s, unbroken');
  assert.deepEqual(l.map((x, k) => x - l[0] - k), l.map(() => 0), 'Maryland\'s land and lines, then Virginia\'s, unbroken');
  const between = order.slice(w.at(-1) + 1, l[0]);
  assert.ok(between.every(id => !/^(deep|contour|land|shore|piers|restricted)/.test(id)), `nothing of the charts between the water and the land: ${between}`);
  // The forecast colour is a custom layer the style list leaves out: read the drawing order.
  const drawn = await page.evaluate(() => window.nvrDrawOrder());
  if (drawn.includes('fc-gl')) {
    const dw = run(WATER).map(i => drawn.indexOf(order[i])), dl = run(LAND).map(i => drawn.indexOf(order[i]));
    assert.ok(drawn.indexOf('fc-gl') > dw.at(-1) && drawn.indexOf('fc-gl') < dl[0], `the forecast colour is over all the water and under all the land: ${drawn.join(' ')}`);
  }
  assert.ok(l.at(-1) < order.indexOf('names-city'), 'both groups\' charts stay under the names');
  // Each group keeps its own water fill over the satellite's gaps.
  assert.equal(order.indexOf('base-fill-va'), order.indexOf('base-fill') + 1, 'Virginia\'s fill sits with Maryland\'s');
  assert.ok(order.indexOf('names-cdp-va') < order.indexOf('zone-glow'), 'Virginia\'s names stay under the Hot Map');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('published page: Maryland asks for data/regions.json alongside its own files, and opens the same without it', async () => {
  const { ctx, page } = await open(SITE_URL, mapQ());
  const paths = page.asked.map(x => x.path);
  assert.ok(paths.includes('/data/regions.json'));
  assert.ok(paths.indexOf('/map/ratings/index.json') < paths.indexOf('/data/regions.json'), 'Maryland\'s preloads go first');
  assert.equal((await group(page)).id, 'md');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('preview: Maryland with the waves on, then Virginia: the forecast colour stays over all the water and under all the land', { skip: skip || (!fs.existsSync(path.join(PREVIEW, 'map/fc/meta.json')) && 'no Maryland forecast in preview/site/map/fc') }, async () => {
  const { ctx, page } = await open(PRE_URL, 'map/?tour=0');
  await page.waitForFunction(() => window.nvrDrawOrder()?.includes('fc-gl'), null, { timeout: 30000 });
  let o = await page.evaluate(() => window.nvrDrawOrder());
  assert.ok(o.indexOf('fc-gl') > o.indexOf('contour') && o.indexOf('fc-gl') < o.indexOf('land4'), `Maryland alone, as before: ${o.join(' ')}`);
  await page.evaluate(() => window.nvrJump([-76.2, 37.1], 9.5)); await waitGroup(page, 'va'); await page.waitForTimeout(1500);
  o = await page.evaluate(() => window.nvrDrawOrder());
  const f = o.indexOf('fc-gl');
  for (const id of ['deep4', 'deep5', 'contour', 'deep4-va', 'deep5-va', 'contour-va']) assert.ok(o.indexOf(id) >= 0 && o.indexOf(id) < f, `${id} under the forecast colour: ${o.join(' ')}`);
  for (const id of ['land4', 'land5', 'shore5', 'land4-va', 'land5-va', 'shore5-va', 'spot', 'names-city-va']) assert.ok(o.indexOf(id) > f, `${id} over the forecast colour: ${o.join(' ')}`);
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

// Water the map can be moved over that only the other group's fill covers:
// that fill alone is drawn (no charts, data or forecast of that group), so
// the satellite's empty squares over open water never show the dark
// background (Corey, 18 Dec 2026: dark squares off Cape May).
for (const [w, hh] of [[1920, 1080], [1536, 864]]) {
  test(`preview: Maryland on a ${w} px screen loads nothing of Virginia at its opening view, not even its water fill`, { skip }, async () => {
    const { ctx, page } = await open(PRE_URL, mapQ(), { width: w, height: hh });
    await page.waitForFunction(() => document.querySelectorAll('#region-chips button').length > 5, null, { timeout: 30000 });
    await page.waitForTimeout(2500);
    assert.equal((await group(page)).id, 'md');
    assert.deepEqual(page.asked.filter(x => VA_FILES.test(x.path)).map(x => x.path), []);
    assert.ok(!(await page.evaluate(() => window.nvrLayerOrder())).some(id => /-va$/.test(id)));
    await ctx.close();
  });
}
test('preview: opened on Virginia, the ocean off Cape May gets Maryland\'s water fill and nothing else of Maryland', { skip }, async () => {
  const { ctx, page } = await open(PRE_URL, 'map/?tour=0#region=bay-mouth');
  assert.equal((await group(page)).id, 'va');
  assert.ok(!(await page.evaluate(() => window.nvrLayerOrder())).includes('base-fill'), 'no Maryland fill at the Bay mouth');
  await page.evaluate(() => window.nvrJump([-75.1, 39.0], 10));
  await page.waitForFunction(() => window.nvrLayerOrder().includes('base-fill'), null, { timeout: 15000 });
  const o = await page.evaluate(() => window.nvrLayerOrder());
  assert.equal((await group(page)).id, 'va', 'still Virginia shown');
  assert.ok(o.indexOf('base-fill') > o.indexOf('base-img') && o.indexOf('base-fill') < o.indexOf('deep4-va'), `Maryland's fill over the satellite, under the charts: ${o.join(' ')}`);
  assert.ok(!o.includes('deep5'), 'no Maryland chart layers');
  assert.ok(page.asked.some(x => x.path === '/map/water-fill.png'));
  assert.deepEqual(page.asked.filter(x => /^\/(data\/latest\.json|map\/places\.json|map\/bay\.pmtiles|map\/ratings\/(index|striped-bass)\.json)$/.test(x.path)).map(x => x.path), [], 'none of Maryland\'s data or chart');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});
test('preview: opened on Maryland, the Atlantic south of Virginia Beach gets Virginia\'s water fill; then Virginia shown keeps one fill', { skip }, async () => {
  const { ctx, page } = await open(PRE_URL, 'map/?tour=0');
  assert.equal((await group(page)).id, 'md');
  await page.waitForFunction(() => document.querySelectorAll('#region-chips button').length > 5, null, { timeout: 30000 });
  await page.evaluate(() => window.nvrJump([-75.3, 36.3], 10));
  await page.waitForFunction(() => window.nvrLayerOrder().includes('base-fill-va'), null, { timeout: 15000 });
  assert.equal((await group(page)).id, 'md', 'still Maryland shown');
  assert.ok(!page.asked.some(x => /bay-va\.pmtiles|latest-va\.json|places-va\.json/.test(x.path)), 'none of Virginia\'s data or chart');
  // Then into Virginia: its charts join, and its fill is not added twice.
  await page.evaluate(() => window.nvrJump([-76.2, 37.1], 9.5)); await waitGroup(page, 'va'); await page.waitForTimeout(1500);
  const o = await page.evaluate(() => window.nvrLayerOrder());
  assert.equal(o.filter(x => x === 'base-fill-va').length, 1);
  assert.ok(o.includes('deep5-va'));
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

for (const q of ['#region=bay-mouth', '&region=james']) {
  test(`preview: a link to Virginia (${q}) loads none of Maryland's files`, { skip }, async () => {
    const { ctx, page } = await open(PRE_URL, `map/?tour=0${q}`);
    await page.waitForTimeout(2500);
    assert.equal((await group(page)).id, 'va');
    const md = page.asked.filter(x => MD_FILES.test(x.path)).map(x => x.path);
    assert.deepEqual(md, [], 'no Maryland preload, report, places, tiles, labels, forecast or measured.json');
    assert.ok(page.asked.some(x => x.path === '/map/fc-va/meta.json'), 'Virginia\'s forecast is asked for');
    assert.ok(!(await page.evaluate(() => window.nvrLayerOrder())).some(id => id === 'deep5'), 'no Maryland chart layers');
    // Opened on Virginia, the forecast colour (once Virginia's forecast is
    // built) goes under Virginia's land, never on top of the dots and names.
    if (fs.existsSync(path.join(PREVIEW, 'map/fc-va/meta.json'))) {
      await page.waitForFunction(() => window.nvrDrawOrder()?.includes('fc-gl'), null, { timeout: 20000 });
      const o = await page.evaluate(() => window.nvrDrawOrder());
      assert.ok(o.indexOf('fc-gl') > o.indexOf('contour-va') && o.indexOf('fc-gl') < o.indexOf('land4-va'), `forecast colour between Virginia's water and land: ${o.join(' ')}`);
      // Then Maryland's charts join: the colour stays over all the water and under all the land.
      await page.evaluate(() => window.nvrJump([-76.4, 38.9], 9.5)); await waitGroup(page, 'md'); await page.waitForTimeout(1500);
      const o2 = await page.evaluate(() => window.nvrDrawOrder());
      const water = ['deep4', 'deep5', 'contour', 'deep4-va', 'deep5-va', 'contour-va'].map(id => o2.indexOf(id)), land = ['land4', 'land4-va', 'restricted-fill', 'restricted-fill-va'].map(id => o2.indexOf(id));
      assert.ok(water.every(x => x >= 0 && x < o2.indexOf('fc-gl')) && land.every(x => x > o2.indexOf('fc-gl')), `forecast colour over all the water, under all the land: ${o2.join(' ')}`);
      assert.ok(o2.indexOf('fc-gl') < o2.indexOf('spot'), 'the forecast colour stays under the spot dots');
    }
    assert.deepEqual(page.errors, []);
    await ctx.close();
  });
}

// ---------- each chip's view, and the chosen chip clear of the row's fade ----------
const MD_PLACE_PTS = rg => MD_PLACES.spots.filter(s => s.region === rg).map(s => [s.lon, s.lat]);
const VA_PLACE_PTS = rg => VA_PLACES.spots.filter(s => s.region === rg).map(s => [s.lon, s.lat]);
async function tapChip(page, rg) {
  await sheet(page, 'half');
  await page.$eval(`#region-chips button[data-region="${rg}"]`, e => e.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
  await page.click(`#region-chips button[data-region="${rg}"]`);
  await page.waitForFunction(() => !window.nvrGroup().switching, null, { timeout: 30000 }); await page.waitForTimeout(1400);
}
for (const [w, h] of [[390, 844], [412, 915], [1440, 900]]) {
  test(`preview ${w} x ${h}: each Virginia chip frames all its spots where the map shows; Maryland's chips frame as on the published page`, { skip }, async () => {
    const { ctx, page } = await open(PRE_URL, mapQ(), { width: w, height: h });
    for (const rg of ['va-north', 'bay-mouth', 'york', 'james']) {
      await tapChip(page, rg);
      const f = await page.evaluate(p => window.nvrFrame(p), VA_PLACE_PTS(rg));
      assert.equal(f.clear, f.n, `${rg}: ${f.clear} of ${f.n} spots clear of the keys, time bar and buttons (centre ${f.center})`);
    }
    // The York is framed on its own water, the James from Hampton Roads to Claremont.
    await tapChip(page, 'york');
    let v = await page.evaluate(() => window.nvrView());
    assert.ok(v.lng > -76.8 && v.lng < -76.35 && v.lat > 37.2 && v.lat < 37.5, `York centred on the York (${v.lng.toFixed(2)}, ${v.lat.toFixed(2)})`);
    await tapChip(page, 'va-north');
    // On a phone the part of the map that shows sits below the map's centre
    // (the keys above, the sheet below), so its own centre is what counts.
    const seen = (await page.evaluate(p => window.nvrFrame(p), VA_PLACE_PTS('va-north'))).seen;
    assert.ok(seen[1] < 37.9, `Va. North shown south of Smith Island (${seen[1]})`);
    // Maryland's chips: the same view as the published page gives.
    const site = await open(SITE_URL, mapQ(), { width: w, height: h });
    for (const rg of ['upper', 'potomac']) {
      await tapChip(page, rg); await tapChip(site.page, rg);
      const [a, b] = [await page.evaluate(() => window.nvrView()), await site.page.evaluate(() => window.nvrView())];
      for (const k of ['zoom', 'lng', 'lat']) assert.ok(Math.abs(a[k] - b[k]) < 0.01, `${rg} ${k}: preview ${a[k]} = published ${b[k]}`);
      const f = await page.evaluate(p => window.nvrFrame(p), MD_PLACE_PTS(rg));
      assert.equal(f.onMap, f.n, `${rg}: every spot on the map`);
    }
    assert.deepEqual(page.errors, []);
    await site.ctx.close(); await ctx.close();
  });
}
for (const [w, h] of [[390, 844], [412, 915]]) {
  test(`preview ${w} x ${h}: the chosen chip scrolls clear of the row's fade`, { skip }, async () => {
    const { ctx, page } = await open(PRE_URL, mapQ(), { width: w, height: h });
    for (const rg of ['potomac', 'va-north', 'bay-mouth', 'york', 'james', 'upper']) {
      await tapChip(page, rg);
      const c = await page.$eval('#region-chips', el => {
        const on = el.querySelector('[aria-pressed="true"]').getBoundingClientRect(), r = el.getBoundingClientRect();
        const m = getComputedStyle(el).maskImage || getComputedStyle(el).webkitMaskImage;
        const fade = m && m !== 'none' ? r.width * 0.14 : 0;
        return { left: on.left - r.left, right: r.right - on.right, fade, mask: m };
      });
      assert.ok(c.left >= -0.5 && c.right >= c.fade - 0.5, `${rg}: chip clear of the fade (${c.right.toFixed(1)} px from the edge, fade ${c.fade.toFixed(1)} px)`);
    }
    await ctx.close();
  });
}

// ---------- crossing the state line: nothing loaded twice (Virginia lag, 18 Dec 2026) ----------
// Counts, inside the page, each water picture's uploads to the graphics card
// (one channel: the copy the heat and the forecast share) and each read of
// its pixels for the coarse water grid.
function countWater() {
  const W = /\/water(-va)?\.png$/, n = window.__water = { tex: {}, read: {} };
  const bump = (o, k) => { o[k] = (o[k] || 0) + 1; };
  for (const C of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
    if (!C) continue;
    const up = C.prototype.texImage2D;
    C.prototype.texImage2D = function (...a) {
      const src = a.find(x => x instanceof HTMLImageElement);
      if (src && W.test(new URL(src.src).pathname) && a[2] === this.LUMINANCE) bump(n.tex, new URL(src.src).pathname);
      return up.apply(this, a);
    };
  }
  const draw = CanvasRenderingContext2D.prototype.drawImage, read = CanvasRenderingContext2D.prototype.getImageData;
  CanvasRenderingContext2D.prototype.drawImage = function (im, ...a) { if (im instanceof HTMLImageElement && W.test(new URL(im.src).pathname)) this.canvas.__water = new URL(im.src).pathname; return draw.call(this, im, ...a); };
  CanvasRenderingContext2D.prototype.getImageData = function (...a) { if (this.canvas.__water) bump(n.read, this.canvas.__water); return read.apply(this, a); };
}
const FC_FILE = /^\/map\/fc(-va)?\/(tables\/.*\.json|(wind|waves|current|water)\/\d+\.png)$/;
test('preview: Maryland, Virginia, Maryland, Virginia: each water picture is read and uploaded once, and no forecast table or hour is downloaded twice', { skip: skip || (!fs.existsSync(path.join(PREVIEW, 'map/fc-va/meta.json')) && 'no Virginia forecast in preview/site/map/fc-va') }, async () => {
  const { ctx, page } = await open(PRE_URL, 'map/?tour=0', { init: countWater });
  await page.waitForFunction(() => window.nvrDrawOrder()?.includes('fc-gl'), null, { timeout: 30000 });
  await page.waitForTimeout(2500);
  const MD = [-76.4, 38.9], VA = [-76.2, 37.1], marks = [];
  const fcAsked = (from, to = Infinity) => page.asked.filter(x => FC_FILE.test(x.path) && x.at >= from && x.at < to).map(x => x.path);
  // The first look at Virginia: its forecast's hours, and one Virginia place's table.
  marks.push(Date.now());
  await page.evaluate(c => window.nvrJump(c, 9.5), VA); await waitGroup(page, 'va'); await page.waitForTimeout(2500);
  const vaSpot = VA_PLACES.spots.find(s => s.region === 'bay-mouth' && VA_ONLY.has(s.id));
  await openSpot(page, vaSpot.id); await page.waitForTimeout(1500);
  await page.evaluate(c => window.nvrJump(c, 9.5), VA); await page.waitForTimeout(800);
  marks.push(Date.now());
  await page.evaluate(c => window.nvrJump(c, 9.5), MD); await waitGroup(page, 'md'); await page.waitForTimeout(2500);
  marks.push(Date.now());
  await page.evaluate(c => window.nvrJump(c, 9.5), VA); await waitGroup(page, 'va'); await page.waitForTimeout(2500);
  await openSpot(page, vaSpot.id); await page.waitForTimeout(1500);
  marks.push(Date.now());
  const first = { md: fcAsked(0, marks[0]), va: fcAsked(marks[0], marks[1]) };
  const again = { md: fcAsked(marks[1], marks[2]), va: fcAsked(marks[2]) };
  assert.ok(first.md.some(p => p.startsWith('/map/fc/')), `Maryland's forecast hours were loaded: ${first.md.length}`);
  assert.ok(first.va.some(p => p.startsWith('/map/fc-va/tables/') && !p.endsWith('index.json')), `a Virginia table was loaded on the first look: ${first.va.join(' ')}`);
  for (const k of ['md', 'va']) {
    const twice = again[k].filter(p => first[k].includes(p));
    assert.deepEqual(twice, [], `${k}: no forecast table or hour downloaded again on the return`);
  }
  const n = await page.evaluate(() => window.__water);
  for (const f of ['/map/water.png', '/map/water-va.png']) {
    assert.equal(n.tex[f], 1, `${f} uploaded once to the graphics card (${JSON.stringify(n.tex)})`);
    assert.ok((n.read[f] || 0) <= 1, `${f}'s pixels read at most once (${JSON.stringify(n.read)})`);
  }
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('preview: Virginia\'s files missing: one note, however often the map crosses into Virginia', { skip }, async () => {
  const { ctx, page } = await open(PRE_URL, mapQ(), { route: ['**/map/ratings/va/**', r => r.fulfill({ status: 404, body: '' })] });
  assert.equal((await group(page)).id, 'md');
  const notes = () => page.$$eval('#banners .pill', e => e.filter(x => /could not be loaded/.test(x.textContent)).length);
  const asks = () => page.asked.filter(x => x.path === '/map/ratings/va/index.json').length;
  const settle = async () => { await page.waitForFunction(() => !window.nvrGroup().switching, null, { timeout: 30000 }); await page.waitForTimeout(1200); };
  await page.evaluate(() => window.nvrJump([-76.15, 37.25], 9.5)); await settle();
  assert.equal((await group(page)).id, 'md', 'Maryland stays shown');
  assert.equal(await notes(), 1, 'one note');
  // Redrawing the notes (here: choosing another fish) keeps it while Virginia
  // is held back, so the map never shows Maryland's data over Virginia unsaid.
  await page.click('#species-btn'); await page.waitForTimeout(300);
  await page.click('#species-list [data-species="white-perch"]'); await page.waitForTimeout(800);
  assert.equal(await notes(), 1, 'the note stays when the notes are drawn again');
  const asked = asks();
  assert.ok(asked >= 1);
  // Moving about in Virginia, and back and forth over the line: Virginia is
  // not asked for again at once, and no second note is added.
  await page.evaluate(() => window.nvrJump([-76.2, 37.0], 9.5)); await settle();
  await page.evaluate(() => window.nvrJump([-76.4, 38.9], 9.5)); await settle();
  await page.evaluate(() => window.nvrJump([-76.15, 37.25], 9.5)); await settle();
  assert.equal(await notes(), 1, 'still one note after crossing twice');
  assert.equal(asks(), asked, 'Virginia is not asked for again within 30 s');
  // Tapping a Virginia chip does try again, and the note is replaced, not added to.
  await tapChip(page, 'bay-mouth');
  assert.equal(await notes(), 1, 'one note after a tap tries again');
  assert.ok(asks() > asked, 'the tap asked for Virginia again');
  await ctx.close();
});

test('preview: Virginia\'s water picture fails once: asked for again on the next visit, and then used', { skip }, async () => {
  let failed = 0;
  const { ctx, page } = await open(PRE_URL, 'map/?tour=0', { init: countWater, route: ['**/map/water-va.png', r => (failed++ ? r.continue() : r.fulfill({ status: 503, body: '' }))] });
  const asks = () => page.asked.filter(x => x.path === '/map/water-va.png').length;
  await page.evaluate(() => window.nvrJump([-76.2, 37.1], 9.5)); await waitGroup(page, 'va'); await page.waitForTimeout(2500);
  assert.ok(failed >= 1, 'the first request failed');
  await page.evaluate(() => window.nvrJump([-76.4, 38.9], 9.5)); await waitGroup(page, 'md'); await page.waitForTimeout(1500);
  await page.evaluate(() => window.nvrJump([-76.2, 37.1], 9.5)); await waitGroup(page, 'va'); await page.waitForTimeout(2500);
  assert.ok(failed >= 2, `Virginia's water picture was asked for again (${failed} requests)`);
  const n = await page.evaluate(() => window.__water);
  assert.equal(n.tex['/map/water-va.png'], 1, `then uploaded once (${JSON.stringify(n.tex)})`);
  await ctx.close();
});
