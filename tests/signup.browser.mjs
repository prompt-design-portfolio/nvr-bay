// The First 1,000 sign-up in a real browser (Chromium through Playwright):
// how it looks in every state and size, and that nothing covers it on a
// first visit (Corey's UI polish, 19 Dec 2026). Run: npm run test:signup.
// Like test:layout it is not part of `npm test`; run it before changing the
// sign-up's look.
//
// The pictures: each state is photographed with the map hidden behind a
// plain colour and every animation stopped, so only the sign-up's own look
// can change the picture. They are compared with the saved pictures in
// tests/fixtures/signup/. After a change to the sign-up's look that an owner
// has approved, save new ones with:
//   SIGNUP_SNAPSHOTS=update npm run test:signup
// and look at every changed picture before committing it. Text is drawn a
// little differently by other browser versions and computers, so a few
// pixels may differ; a real change differs by many. On a failure the new
// picture and a diff (changed pixels in magenta) are written to
// tests/fixtures/signup/failed/ (not kept in the repository).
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
const SHOTS = path.join(ROOT, 'tests/fixtures/signup');
const FAILED = path.join(SHOTS, 'failed');
const UPDATE = process.env.SIGNUP_SNAPSHOTS === 'update';
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = createRequire(process.cwd() + '/')('playwright')); }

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

// spots.json as the scheduled job writes it, always fresh.
const SPOTS = {
  open: () => ({ open: 796, updated: new Date(Date.now() - 10 * 60e3).toISOString() }),
  full: () => ({ open: 0, updated: new Date(Date.now() - 10 * 60e3).toISOString() }),
  none: () => null,
};
// The page as someone sees it: first visit (nothing stored, the tour on) or
// a visitor who has seen the tour. Phone sizes are touch screens.
async function open({ w, h, phone = w < 1000 || h < 500, insets, first = false, query = '', spots = 'open', ls = {} }) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: phone && w < 1000, hasTouch: phone, serviceWorkers: 'block' });
  const body = SPOTS[spots]();
  await ctx.route('**/map/spots.json', r => body == null ? r.fulfill({ status: 404, body: '' }) : r.fulfill({ contentType: 'application/json', body: JSON.stringify(body) }));
  const seed = first ? {} : { 'nvr-hot-tour': 6, 'nvr-hot-species': 'white-perch', ...ls };
  await ctx.addInitScript(o => { if (!sessionStorage.getItem('seeded')) { for (const [k, v] of Object.entries(o)) localStorage.setItem(k, JSON.stringify(v)); sessionStorage.setItem('seeded', '1'); } }, seed);
  const page = await ctx.newPage(); page.errors = []; page.on('pageerror', e => page.errors.push(e.message));
  if (insets) { const cdp = await ctx.newCDPSession(page); await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets }); }
  // The map's own ready mark is the wait; the load event can lag behind a slow tile.
  await page.goto(URL_ + '?waves=0' + (first ? '' : '&tour=0') + query, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('body[data-map-ready]', { timeout: 90000 });
  await page.waitForSelector('#joinbar label .jb-nm, #joinbar.done', { state: 'attached', timeout: 10000 });
  await page.waitForTimeout(600);
  return { ctx, page };
}

// ---------- Nothing covers the sign-up on a first visit ----------
// Open and whole on screen, inside the notch and home-bar areas, and on top:
// every point of it is the sign-up itself, not something drawn over it. On a
// short landscape map it shows as its folded chip (decision 1, 19 Dec 2026).
// Checked twice: with the tour's first card up, as a first visit opens, and
// once the card is closed. The card's ring around the sign-up lets touches
// through and is not counted. Each check waits for the card, which comes
// when the opening layer has settled: before stage 2 the check ran 600 ms
// after the map was ready and so passed or failed by timing.
// On a phone on its side, and on a 390 phone at 130% text, the first card is
// taller than the room above or beside the sign-up and covers part of it
// while it is up (found 20 Dec 2026; it did since stage 1). The owners
// accepted that (stage 2, question 1, option A, Corey, 20 Dec 2026): at those
// sizes the card alone may cover the sign-up, nothing else may, and once it
// is closed nothing does. Where the map is short (740 x 360, 667 x 375) the
// card sits right of the chip instead (option B) and covers nothing.
const FIRST_VISIT = [
  { w: 360, h: 740 }, { w: 390, h: 844 }, { w: 412, h: 915 }, { w: 430, h: 932 },
  { w: 390, h: 844, insets: { top: 47, bottom: 34, left: 0, right: 0 } },
  { w: 430, h: 932, insets: { top: 59, bottom: 34, left: 0, right: 0 } },
  { w: 300, h: 649, note: 'a 390 phone with text at 130%', cardOver: true },
  { w: 768, h: 1024 }, { w: 820, h: 1180 }, { w: 1024, h: 768 }, { w: 1440, h: 900 },
  { w: 844, h: 390, cardOver: true }, { w: 932, h: 430, cardOver: true },
  { w: 844, h: 390, insets: { top: 0, bottom: 21, left: 47, right: 47 }, cardOver: true },
  { w: 932, h: 430, insets: { top: 0, bottom: 21, left: 59, right: 59 }, cardOver: true },
  { w: 740, h: 360 }, { w: 667, h: 375 },
  { w: 740, h: 360, insets: { top: 0, bottom: 21, left: 47, right: 47 } },
];
async function signupClear(page, insets, cardMayCover = false) {
  const r = await page.evaluate(([insets, cardMayCover]) => {
    const jb = document.getElementById('joinbar'), short = document.getElementById('mapwrap').classList.contains('short');
    const target = jb.classList.contains('folded') ? document.getElementById('jb-chip') : jb;
    const b = target.getBoundingClientRect(), s = getComputedStyle(jb);
    const i = insets || { top: 0, bottom: 0, left: 0, right: 0 };
    const covered = [];
    for (let i = 0; i < 12; i++) for (const fy of [0.2, 0.5, 0.8]) {
      const x = b.left + (i + 0.5) / 12 * b.width, y = b.top + fy * b.height;
      const hit = document.elementFromPoint(x, y);
      if (cardMayCover && hit && hit.closest('#tour')) continue;
      if (!hit || !jb.contains(hit)) covered.push(`${Math.round(x)},${Math.round(y)}: ${hit ? (hit.id ? '#' + hit.id : hit.tagName.toLowerCase() + '.' + [...hit.classList].join('.')) : 'nothing'}`);
    }
    // Nor does it sit over anything else on the map (it could be drawn on top and still hide a button).
    const vis = el => { const c = getComputedStyle(el), r = el.getBoundingClientRect(); return c.display !== 'none' && c.visibility !== 'hidden' && +c.opacity > 0 && r.width > 0 && r.height > 0; };
    const over = [];
    for (const sel of ['#timebar', '#panel', '#fc-tap', '.maplibregl-ctrl-bottom-right .maplibregl-ctrl-group', '.maplibregl-ctrl-attrib', '#tour', '.top-dock .tools', '.keys .fc-legend', '.nav-note', '#banners', '#warn-bar', '#zoomhint', '#layers'])
      for (const el of document.querySelectorAll(sel)) {
        if (cardMayCover && sel === '#tour') continue;
        if (!vis(el) || el.contains(jb) || jb.contains(el)) continue;
        const r = el.getBoundingClientRect(), ix = Math.min(b.right, r.right) - Math.max(b.left, r.left), iy = Math.min(b.bottom, r.bottom) - Math.max(b.top, r.top);
        if (ix > 0.5 && iy > 0.5) over.push(`${sel} (${Math.round(ix)} x ${Math.round(iy)} px)`);
      }
    return { short, folded: jb.classList.contains('folded'), over, shown: s.display !== 'none' && s.visibility !== 'hidden' && +s.opacity > 0.9 && b.width > 0,
      rect: [b.left, b.top, b.right, b.bottom].map(Math.round), inside: b.left >= i.left - 0.5 && b.right <= innerWidth - i.right + 0.5 && b.top >= i.top - 0.5 && b.bottom <= innerHeight - i.bottom + 0.5,
      field: document.getElementById('joinbar-email').getBoundingClientRect().width, covered };
  }, [insets, cardMayCover]);
  assert.ok(r.shown, `the sign-up shows (${JSON.stringify(r)})`);
  assert.equal(r.folded, r.short, r.short ? 'a short landscape map shows the folded chip' : 'the sign-up is open on a first visit');
  if (!r.folded) assert.ok(r.field >= 100, `the email box has room (${Math.round(r.field)} px)`);
  assert.ok(r.inside, `inside the screen and its safe areas (${r.rect})`);
  assert.deepEqual(r.covered, [], 'nothing is drawn over the sign-up');
  assert.deepEqual(r.over, [], 'the sign-up sits over nothing else');
}
for (const size of FIRST_VISIT) {
  const label = `${size.w} x ${size.h}${size.insets ? ' with notch and home bar' : ''}${size.note ? ` (${size.note})` : ''}`;
  test(`first visit at ${label}: the sign-up is on screen and ${size.cardOver ? 'nothing but the tour\'s first card (accepted) covers it' : 'nothing covers it, with the tour\'s first card up'}`, async () => {
    const { ctx, page } = await open({ ...size, first: true });
    await page.waitForSelector('#tour', { timeout: 20000 }); await page.waitForTimeout(400);
    await signupClear(page, size.insets, !!size.cardOver);
    assert.deepEqual(page.errors, []);
    await ctx.close();
  });
  test(`first visit at ${label}: the sign-up is on screen and nothing covers it, once the tour card is closed`, async () => {
    const { ctx, page } = await open({ ...size, first: true });
    await page.waitForSelector('#tour', { timeout: 20000 });
    await page.click('#tour button.tskip'); await page.waitForSelector('#tour', { state: 'detached', timeout: 5000 }); await page.waitForTimeout(400);
    await signupClear(page, size.insets);
    assert.deepEqual(page.errors, []);
    await ctx.close();
  });
}

// The tour's first card points at the sign-up: its buttons must all be on
// screen too. On a short landscape map the card points at nothing (the chip
// has no room beside it), as before the sign-up showed there.
for (const size of FIRST_VISIT) {
  const label = `${size.w} x ${size.h}${size.insets ? ' with notch and home bar' : ''}${size.note ? ` (${size.note})` : ''}`;
  test(`first visit at ${label}: the tour card's buttons are on screen`, async () => {
    const { ctx, page } = await open({ ...size, first: true });
    await page.waitForSelector('#tour', { timeout: 20000 });
    const off = await page.$$eval('#tour button', (bs, i) => { i = i || { top: 0, bottom: 0, left: 0, right: 0 };
      return bs.map(b => [b.textContent, b.getBoundingClientRect()]).filter(([, r]) => r.top < i.top - 0.5 || r.bottom > innerHeight - i.bottom + 0.5 || r.left < i.left - 0.5 || r.right > innerWidth - i.right + 0.5).map(([t, r]) => `${t} (${Math.round(r.top)}-${Math.round(r.bottom)})`); }, size.insets);
    assert.deepEqual(off, [], 'every button on the card can be reached');
    await ctx.close();
  });
}

// A notice that comes in after the page has opened (here a second line under
// the warning) pushes the Hot Map switch down. On a short map the chip then
// steps aside, as it does when the panel is raised, rather than lie under it.
test('740 x 360: a notice that arrives later never leaves the chip under the Hot Map switch', async () => {
  const { ctx, page } = await open({ w: 740, h: 360 });
  // Notices are added until the Hot Map switch has come down to where the chip was.
  const chipTop = await page.$eval('#jb-chip', e => e.getBoundingClientRect().top);
  for (let i = 0; i < 4 && await page.$eval('#heat-btn', e => e.getBoundingClientRect().bottom) <= chipTop; i++) {
    await page.evaluate(() => { const p = document.createElement('div'); p.className = 'pill info'; p.append(Object.assign(document.createElement('span'), { className: 'tx', textContent: 'No buoy is reporting in this part of the Bay. Tap the water for its forecast.' })); document.getElementById('banners').append(p); });
    await page.waitForTimeout(300);
  }
  assert.ok(await page.$eval('#heat-btn', e => e.getBoundingClientRect().bottom) > chipTop, 'the switch came down past where the chip was');
  await page.waitForTimeout(300);
  const over = await page.evaluate(() => { const c = document.getElementById('jb-chip'), h = document.getElementById('heat-btn'); if (!c.getClientRects().length) return 0; const a = c.getBoundingClientRect(), b = h.getBoundingClientRect(); return Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)) * Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)); });
  assert.equal(over, 0, 'the chip and the Hot Map switch do not overlap');
  await ctx.close();
});

// Opened from its chip on a short map with notices above, the bar can be
// taller than the room between the top buttons and the time bar. It then
// lies over the time bar until it is folded or sent (option B, Corey,
// 20 Dec 2026), and covers none of the top buttons. The room is set exactly
// (a spacer in the notices), so the check doesn't hang on the day's notices.
async function squeeze(page, room) {
  const gap = () => page.evaluate(() => document.getElementById('timebar').getBoundingClientRect().top - document.querySelector('.top-dock .tools').getBoundingClientRect().bottom);
  let g = await gap();
  if (g > room) {
    await page.evaluate(() => { const d = document.createElement('div'); d.id = 'test-spacer'; document.getElementById('banners').append(d); });
    for (let i = 0; i < 3 && Math.abs(g - room) > 0.5; i++) {
      await page.evaluate(dh => { const d = document.getElementById('test-spacer'); d.style.height = Math.max(0, d.offsetHeight + dh) + 'px'; }, g - room);
      await page.waitForTimeout(300); g = await gap();
    }
  }
  return g;
}
for (const { w, h } of [{ w: 740, h: 360 }, { w: 667, h: 375 }, { w: 640, h: 360 }]) {
  test(`${w} x ${h} with notices: the opened sign-up lies over the time bar and covers no top button`, async () => {
    const { ctx, page } = await open({ w, h });
    const g = await squeeze(page, 62);
    assert.ok(g >= 58 && g < 77, `room for the chip but not the open bar (${Math.round(g)} px)`);
    await page.click('#jb-chip'); await page.waitForTimeout(600);
    const r = await page.evaluate(() => {
      const jb = document.getElementById('joinbar'), b = jb.getBoundingClientRect(), t = document.getElementById('timebar').getBoundingClientRect(), m = document.getElementById('mapwrap').getBoundingClientRect();
      const over = [];
      for (const sel of ['.top-dock .tools', '#heat-btn', '.nav-note', '#banners', '#warn-bar', '.keys .fc-legend', '.maplibregl-ctrl-bottom-right .maplibregl-ctrl-group'])
        for (const el of document.querySelectorAll(sel)) {
          const r = el.getBoundingClientRect(); if (!el.getClientRects().length || getComputedStyle(el).visibility === 'hidden') continue;
          const ix = Math.min(b.right, r.right) - Math.max(b.left, r.left), iy = Math.min(b.bottom, r.bottom) - Math.max(b.top, r.top);
          if (ix > 0.5 && iy > 0.5) over.push(`${sel} (${Math.round(ix)} x ${Math.round(iy)} px)`);
        }
      const pts = []; for (let i = 0; i < 10; i++) for (const fy of [0.3, 0.7]) { const x = b.left + (i + 0.5) / 10 * b.width, y = b.top + fy * b.height, hit = document.elementFromPoint(x, y); if (!hit || !jb.contains(hit)) pts.push(`${Math.round(x)},${Math.round(y)}`); }
      return { cls: jb.className, over, pts, bottom: Math.round(b.bottom), tbBottom: Math.round(t.bottom), inside: b.top >= m.top - 0.5 && b.bottom <= m.bottom + 0.5 && b.left >= m.left - 0.5 && b.right <= m.right + 0.5 };
    });
    assert.match(r.cls, /\bover-tb\b/, 'the bar is marked to lie over the time bar');
    assert.doesNotMatch(r.cls, /\bfolded\b|\bno-room\b/, 'and it is open');
    assert.equal(r.bottom, r.tbBottom, 'its bottom is on the time bar\'s');
    assert.ok(r.inside, 'inside the map');
    assert.deepEqual(r.over, [], 'it covers none of the top buttons or notices');
    assert.deepEqual(r.pts, [], 'and nothing is drawn over it');
    // Folded again with ▾, the chip is back and the time bar is clear.
    await page.click('#jb-fold'); await page.waitForTimeout(600);
    const after = await page.evaluate(() => ({ cls: document.getElementById('joinbar').className, chip: !!document.getElementById('jb-chip').getClientRects().length }));
    assert.match(after.cls, /\bfolded\b/); assert.doesNotMatch(after.cls, /\bover-tb\b/); assert.ok(after.chip, 'the chip shows again');
    await ctx.close();
  });
}
// On phones that shorten the page for the keyboard (Firefox on Android, older
// Chrome), a phone on its side leaves little map while typing. The bar must
// stay, with the email box and the button on screen and the box still in use.
test('740 x 360: the keyboard shortens the page while typing, and the sign-up stays with the box in use', async () => {
  const { ctx, page } = await open({ w: 740, h: 360 });
  await page.click('#jb-chip'); await page.waitForTimeout(500);
  await page.focus('#joinbar-email'); await page.keyboard.type('angler@exa');
  for (const hh of [250, 200, 160]) {
    await page.setViewportSize({ width: 740, height: hh }); await page.waitForTimeout(500);
    const r = await page.evaluate(() => {
      const jb = document.getElementById('joinbar'), f = document.getElementById('joinbar-email').getBoundingClientRect(), s = document.querySelector('#joinbar button[type=submit]').getBoundingClientRect();
      const on = b => b.width > 0 && b.top >= -0.5 && b.bottom <= innerHeight + 0.5;
      return { shown: getComputedStyle(jb).display !== 'none', field: on(f), btn: on(s), focused: document.activeElement && document.activeElement.id, value: document.getElementById('joinbar-email').value };
    });
    assert.ok(r.shown && r.field && r.btn, `at ${hh} px high the bar, box and button are on screen (${JSON.stringify(r)})`);
    assert.equal(r.focused, 'joinbar-email', `at ${hh} px high the box is still in use`);
    assert.equal(r.value, 'angler@exa', 'and what was typed is kept');
  }
  await ctx.close();
});

// ---------- Pictures of every state ----------
const HIDE_MAP = `#map canvas, #map .maplibregl-canvas-container { opacity: 0 !important; }
  #map, .mapwrap { background: #3d5566 !important; }
  *, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }`;
const SIZES = [
  { id: '360', w: 360, h: 740 }, { id: '390', w: 390, h: 844 }, { id: '430', w: 430, h: 932 },
  { id: 'desk', w: 1440, h: 900 }, { id: '740L', w: 740, h: 360 },
  // The join form in the panel at a phone's width, on a tall screen so the
  // half-open panel shows the whole form in the picture.
  { id: '360T', w: 360, h: 1000 },
];
const sub = async (page, sel) => { await page.click(sel); await page.waitForTimeout(500); };
async function toJoinForm(page) {
  await page.fill('#joinbar-email', 'angler@example.com'); await page.click('#joinbar button[type=submit]');
  await page.waitForSelector('#ctx form.join'); await page.waitForTimeout(600);
}
// Each state: [name, open options, what to do, what to photograph, which sizes].
const BAR = ['360', '390', '430', 'desk'];
const ALL = [...BAR, '740L'];
const STATES = [
  ['open', {}, async () => {}, '#joinbar', ALL.filter(s => s !== '740L')],
  ['open-no-count', { spots: 'none' }, async () => {}, '#joinbar', BAR],
  ['full', { spots: 'full' }, async () => {}, '#joinbar', BAR],
  ['focus', {}, async page => { await page.focus('#joinbar-email'); }, '#joinbar', BAR],
  ['typing', {}, async page => { await page.focus('#joinbar-email'); await page.keyboard.type('striper.fan@exam'); }, '#joinbar', BAR],
  ['pressed', {}, async page => { const r = await page.locator('#joinbar button[type=submit]').boundingBox(); await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2); await page.mouse.down(); }, '#joinbar', BAR],
  ['folded', {}, async page => { if (await page.isVisible('#jb-fold')) await sub(page, '#jb-fold'); }, '#joinbar', ['390', '430', 'desk', '740L']],
  ['chip-focus', {}, async page => { if (await page.isVisible('#jb-fold')) await sub(page, '#jb-fold'); await page.focus('#jb-chip'); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab'); }, '#joinbar', ['390', 'desk', '740L']],
  ['chip-opened', {}, async page => { await sub(page, '#jb-chip'); }, '#joinbar', ['740L']],
  ['joined', { ls: { 'nvr-hot-joined': true } }, async () => {}, '#joinbar', BAR],
  ['preview-form', {}, async page => { await toJoinForm(page); }, '#ctx form.join', ['360T', 'desk']],
  ['live-form', { query: '&embed=store' }, async page => { await toJoinForm(page); }, '#ctx form.join', ['360T', 'desk']],
  ['invalid', { query: '&embed=store' }, async page => { await toJoinForm(page); await page.fill('#join-email', 'angler@example'); await sub(page, 'form.join button.live'); }, '#ctx form.join', ['360T', 'desk']],
  ['sending', { query: '&embed=store' }, async page => { await page.clock.install(); await toJoinForm(page); await page.click('form.join button.live'); }, '#ctx form.join', ['360T', 'desk']],
  ['noreach', { query: '&embed=store' }, async page => { await page.clock.install(); await toJoinForm(page); await page.click('form.join button.live'); await page.clock.runFor(4500); await page.waitForTimeout(300); }, '#ctx form.join', ['360T', 'desk']],
  // The store sends people back with ?joinerr=1 or ?joined=1, and the panel opens by itself.
  ['failed', { query: '&embed=store&joinerr=1' }, async page => { await page.waitForSelector('#ctx form.join .err'); await page.waitForTimeout(500); }, '#ctx form.join', ['360T', 'desk']],
  ['joined-panel', { query: '&embed=store&joined=1' }, async page => { await page.waitForSelector('#ctx p.ok'); await page.waitForTimeout(500); }, '#ctx p.ok', ['360T', 'desk']],
];

// Compare two PNGs in the browser: the share of pixels that differ by more
// than a faint anti-aliasing shade, and a diff picture.
async function compare(page, a, b) {
  return page.evaluate(async ([a, b]) => {
    const load = src => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = 'data:image/png;base64,' + src; });
    const [A, B] = await Promise.all([load(a), load(b)]);
    if (A.width !== B.width || A.height !== B.height) return { size: `${A.width}x${A.height} was ${B.width}x${B.height}` };
    const px = img => { const c = new OffscreenCanvas(img.width, img.height), x = c.getContext('2d'); x.drawImage(img, 0, 0); return x.getImageData(0, 0, img.width, img.height); };
    const da = px(A), db = px(B), out = new ImageData(A.width, A.height);
    let n = 0;
    for (let i = 0; i < da.data.length; i += 4) {
      const d = Math.max(Math.abs(da.data[i] - db.data[i]), Math.abs(da.data[i + 1] - db.data[i + 1]), Math.abs(da.data[i + 2] - db.data[i + 2]));
      const hit = d > 48; if (hit) n++;
      out.data[i] = hit ? 255 : da.data[i] / 3; out.data[i + 1] = hit ? 0 : da.data[i + 1] / 3; out.data[i + 2] = hit ? 255 : da.data[i + 2] / 3; out.data[i + 3] = 255;
    }
    const c = new OffscreenCanvas(A.width, A.height); c.getContext('2d').putImageData(out, 0, 0);
    const blob = await c.convertToBlob({ type: 'image/png' });
    const diff = btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())));
    return { share: n / (A.width * A.height), n, diff };
  }, [a.toString('base64'), b.toString('base64')]);
}

for (const [name, opts, act, sel, sizes] of STATES) for (const id of sizes) {
  const size = SIZES.find(s => s.id === id);
  test(`picture: the sign-up ${name} at ${id}`, async () => {
    const { ctx, page } = await open({ ...size, ...opts });
    await page.addStyleTag({ content: HIDE_MAP });
    await act(page); await page.waitForTimeout(250);
    const shot = await page.locator(sel).first().screenshot({ animations: 'disabled', caret: 'hide' });
    const file = path.join(SHOTS, `${name}@${id}.png`);
    if (UPDATE || !fs.existsSync(file)) {
      fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(file, shot);
      if (!UPDATE) assert.fail(`no saved picture yet: wrote ${path.relative(ROOT, file)}; look at it, then run again`);
    } else {
      const c = await compare(page, shot, fs.readFileSync(file));
      if (c.size || c.share > 0.004) {
        fs.mkdirSync(FAILED, { recursive: true });
        fs.writeFileSync(path.join(FAILED, `${name}@${id}.png`), shot);
        if (c.diff) fs.writeFileSync(path.join(FAILED, `${name}@${id}.diff.png`), Buffer.from(c.diff, 'base64'));
      }
      assert.ok(!c.size, `the picture changed size: ${c.size}`);
      assert.ok(c.share <= 0.004, `${c.n} pixels (${(100 * c.share).toFixed(2)}%) differ from the saved picture; see tests/fixtures/signup/failed/`);
    }
    assert.deepEqual(page.errors, []);
    await ctx.close();
  });
}
