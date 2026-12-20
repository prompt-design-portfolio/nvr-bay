// Every control on the Hot Map has the same set of states (Corey's UI
// polish, stage 3, 20 Dec 2026). Run: npm run test:states. Like the other
// browser tests it runs Chromium through Playwright and is not part of
// `npm test`.
//
// For each visible control, in the views below, at a phone's size and at a
// desktop's, the browser is told to treat it as pressed, hovered or focused
// (Chrome's own switch for this, as its developer tools do), and the test
// reads what changed:
//   - pressed: its look changes (a wash, a darker shade, or a dimmed link);
//   - hovered, on the desktop (a phone has no hover): its look changes;
//   - focused from the keyboard: one 2 px solid white ring (a text field
//     shows its gold edge instead), drawn whole: not cut by the screen or by
//     a list, row or table it scrolls in;
//   - disabled: 40% (the sign-up's form keeps its own grey button);
//   - no grey flash on a tap (the pressed look replaces it).
// And: the page itself never stretches or pulls to reload, each area that
// scrolls keeps its scroll to itself, and with reduced motion no control
// fades between states.
// Left out: the map itself and what is drawn on it (dots, labels, the tap
// ring), which belong to the map, and links inside running text for hover.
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

async function open({ w, h }, { query = '', reducedMotion = 'no-preference' } = {}) {
  const phone = w < 768;
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: phone, hasTouch: phone, serviceWorkers: 'block', reducedMotion });
  await ctx.route('**/map/spots.json', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ open: 796, updated: new Date(Date.now() - 600e3).toISOString() }) }));
  await ctx.addInitScript(() => { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('nvr-hot-tour', '6'); localStorage.setItem('nvr-hot-species', '"white-perch"'); sessionStorage.setItem('seeded', '1'); } });
  const page = await ctx.newPage();
  await page.goto(URL_ + '?waves=0&tour=0' + query, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('body[data-map-ready]', { timeout: 90000 });
  await page.waitForTimeout(800);
  // Read the end of each state, not a frame of a fade between two.
  await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; }' });
  return { ctx, page };
}
const tap = async (page, sel) => { await page.click(sel, { timeout: 5000 }); await page.waitForTimeout(500); };
// Rest the pointer on bare map, so no control is read while the mouse is still over it.
async function restPointer(page) {
  const pt = await page.evaluate(() => { for (let y = 0.3; y < 1; y += 0.1) for (let x = 0.1; x < 1; x += 0.1) { const px = innerWidth * x, py = innerHeight * y; if (document.elementFromPoint(px, py)?.matches('.maplibregl-canvas')) return [px, py]; } return [1, 1]; });
  await page.mouse.move(pt[0], pt[1]);
}
const isSheet = page => page.$eval('#panel', p => getComputedStyle(p).position === 'absolute');
async function sheetTo(page, want) {
  for (let i = 0; i < 4 && await page.$eval('#panel', p => p.dataset.state) !== want; i++) { await page.click('#sheet-head'); await page.waitForTimeout(450); }
}

// The visible controls that are on top where they are drawn, each marked with
// data-st so the browser can be told which one to treat as pressed.
function mark() {
  const vis = el => { const s = getComputedStyle(el); if (s.display === 'none' || s.visibility === 'hidden' || +s.opacity === 0) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const name = el => el.id ? `#${el.id}` : `${el.tagName.toLowerCase()}${el.classList.length ? '.' + [...el.classList].join('.') : ''}${el.textContent.trim() ? ` "${el.textContent.trim().slice(0, 24)}"` : el.getAttribute('aria-label') ? ` "${el.getAttribute('aria-label')}"` : ''}`;
  const OFF = '.mk, .maplibregl-marker, .maplibregl-marker *, .maplibregl-canvas, .skip';
  const out = [];
  document.querySelectorAll('[data-st]').forEach(e => e.removeAttribute('data-st'));
  for (const el of document.querySelectorAll('button, a[href], input, select, summary, [role="switch"], [role="tab"], [tabindex]:not([tabindex="-1"])')) {
    if (!vis(el) || el.matches(OFF) || el.closest('[hidden], [inert], [aria-hidden="true"]')) continue;
    const r = el.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    if (cx < 0 || cy < 0 || cx > innerWidth || cy > innerHeight) continue;
    const top = document.elementFromPoint(cx, cy);
    const label = el.closest('label');
    if (!top || !(el === top || el.contains(top) || top.contains(el) && top === el.parentElement || label && top.closest('label') === label)) continue;
    el.setAttribute('data-st', out.length);
    out.push({ i: out.length, name: name(el), kind: el.matches('input[type="text"], input[type="email"], input[type="search"], input:not([type])') ? 'field' : el.matches('input') ? 'input' : 'control',
      text: el.matches('a[href]') && !!el.closest('p, li, dd, td, .sub') && !el.matches('.btn-line'), signup: !!el.closest('.joinbar, form.join'), disabled: el.matches(':disabled') });
  }
  return out;
}
// What a control looks like now (the parts a state may change).
function look(i) {
  const el = document.querySelector(`[data-st="${i}"]`); if (!el) return null;
  const c = getComputedStyle(el), lab = el.closest('label'), l = lab ? getComputedStyle(lab) : null;
  return { bg: c.backgroundColor, img: c.backgroundImage, color: c.color, border: c.borderTopColor, shadow: c.boxShadow, opacity: c.opacity, deco: c.textDecorationLine + ' ' + c.textDecorationStyle,
    label: l ? `${l.backgroundImage} ${l.boxShadow}` : '', ring: [c.outlineStyle, c.outlineWidth, c.outlineColor, c.outlineOffset], tap: c.webkitTapHighlightColor };
}
// Is the focus ring drawn whole? It is cut by the screen and by any box the
// control sits in that cuts what overflows it.
function ringWhole(i) {
  const el = document.querySelector(`[data-st="${i}"]`);
  // In a list that scrolls, focus it for real first: the keyboard scrolls the list to make room for the ring.
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const s = getComputedStyle(p); if (/(auto|scroll)/.test(s.overflowX + s.overflowY)) { el.focus(); break; } }
  const c = getComputedStyle(el), r = el.getBoundingClientRect();
  const o = parseFloat(c.outlineOffset), w = parseFloat(c.outlineWidth), out = o + w; // below 0: drawn inside the control
  const ring = { l: r.left - out, t: r.top - out, r: r.right + out, b: r.bottom + out };
  const cut = [];
  if (ring.l < -0.5 || ring.t < -0.5 || ring.r > innerWidth + 0.5 || ring.b > innerHeight + 0.5) cut.push('the screen');
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const s = getComputedStyle(p); if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
    const q = p.getBoundingClientRect(), bl = parseFloat(s.borderLeftWidth), bt = parseFloat(s.borderTopWidth);
    const box = { l: q.left + bl, t: q.top + bt, r: q.left + bl + p.clientWidth, b: q.top + bt + p.clientHeight };
    // A list scrolled part out of view cuts the control too: only a ring cut where the control itself shows counts.
    const vis = { l: Math.max(box.l, r.left), t: Math.max(box.t, r.top), r: Math.min(box.r, r.right), b: Math.min(box.b, r.bottom) };
    if (vis.r - vis.l < r.width - 0.5 || vis.b - vis.t < r.height - 0.5) continue;
    if ((s.overflowX !== 'visible' && (ring.l < box.l - 0.5 || ring.r > box.r + 0.5)) || (s.overflowY !== 'visible' && (ring.t < box.t - 0.5 || ring.b > box.b + 0.5))) cut.push(p.id ? `#${p.id}` : `${p.tagName.toLowerCase()}.${[...p.classList].join('.')}`);
  }
  return cut;
}

const SIZES = [{ w: 390, h: 844 }, { w: 1440, h: 900 }];
const VIEWS = [
  ['the map', async () => {}],
  ['Layers open', async page => { await tap(page, '#layers-btn'); }],
  ['the panel half open (Spots)', async page => { if (await isSheet(page)) await sheetTo(page, 'half'); }],
  ['a spot open', async page => { if (await isSheet(page)) await sheetTo(page, 'half'); await tap(page, '#top li button'); }],
  ['Conditions', async page => { if (await isSheet(page)) await sheetTo(page, 'full'); await tap(page, '#tab-conditions'); }],
  ['About', async page => { if (await isSheet(page)) await sheetTo(page, 'full'); await tap(page, '#tab-about'); }],
  ['the fish menu', async page => { await tap(page, '#species-btn'); }],
  ['the forecast table', async page => { await tap(page, '#fc-open'); await page.waitForTimeout(800); }],
  ['the warnings screen', async page => { if (await page.isVisible('#warn-bar')) await tap(page, '#warn-bar'); }],
  ['the sign-up form in the panel', async page => { if (await page.isVisible('#jb-chip')) await tap(page, '#jb-chip'); await page.fill('#joinbar-email', 'angler@example.com'); await page.click('#joinbar button[type=submit]'); await page.waitForSelector('#ctx form.join'); await page.waitForTimeout(600); }],
];
const diff = (a, b, keys) => keys.filter(k => a[k] !== b[k]);
const LOOK = ['bg', 'img', 'color', 'border', 'shadow', 'opacity', 'deco', 'label'];

for (const size of SIZES) for (const [view, act] of VIEWS) {
  test(`${size.w} x ${size.h}, ${view}: every control has its pressed${size.w >= 768 ? ', hover' : ''} and focus states`, async () => {
    const { ctx, page } = await open(size);
    try {
      await act(page); await restPointer(page);
      const ctls = await page.evaluate(mark);
      assert.ok(ctls.length > 3, `controls found (${ctls.length})`);
      const cdp = await ctx.newCDPSession(page); await cdp.send('DOM.enable'); await cdp.send('CSS.enable');
      const { root } = await cdp.send('DOM.getDocument', { depth: -1 });
      const bad = [];
      for (const c of ctls) {
        const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: `[data-st="${c.i}"]` });
        if (!nodeId) continue;
        const force = async on => { await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: on }); return page.evaluate(look, c.i); };
        const rest = await force([]);
        if (c.kind === 'control' && rest.tap !== 'rgba(0, 0, 0, 0)') bad.push(`${c.name}: the grey tap flash (${rest.tap})`);
        if (c.disabled) { if (!c.signup && rest.opacity !== '0.4') bad.push(`${c.name}: disabled at ${rest.opacity}, not 0.4`); await force([]); continue; }
        if (c.kind === 'control') {
          const p = await force(size.w >= 768 ? ['hover', 'active'] : ['active']), h = size.w >= 768 ? await force(['hover']) : null;
          const pd = diff(rest, p, LOOK); if (!pd.length) bad.push(`${c.name}: no pressed state`);
          if (h && !c.text && !diff(rest, h, LOOK).length) bad.push(`${c.name}: no hover state`);
        }
        const f = await force(['focus', 'focus-visible']);
        if (c.kind === 'field') { if (f.border === rest.border && f.shadow === rest.shadow) bad.push(`${c.name}: focus does not show`); }
        else {
          const [st, w, col] = f.ring;
          if (st !== 'solid' || w !== '2px' || col !== 'rgb(255, 255, 255)') bad.push(`${c.name}: focus ring ${f.ring.join(' ')}, not 2px solid white`);
          else { const cut = await page.evaluate(ringWhole, c.i); if (cut.length) bad.push(`${c.name}: focus ring cut by ${cut.join(', ')}`); }
        }
        await force([]);
      }
      assert.deepEqual(bad, [], `${bad.length} of ${ctls.length} controls:\n${bad.join('\n')}`);
    } finally { await ctx.close(); }
  });
}

for (const size of SIZES) {
  test(`${size.w} x ${size.h}: the page never stretches, and each area that scrolls keeps its scroll to itself`, async () => {
    const { ctx, page } = await open(size);
    try {
      const rootOb = await page.evaluate(() => getComputedStyle(document.documentElement).overscrollBehaviorY);
      assert.equal(rootOb, 'none', 'the page (html) never stretches or pulls to reload');
      const bad = [];
      for (const [view, act] of VIEWS) {
        if (view === 'the map') continue;
        await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForSelector('body[data-map-ready]', { timeout: 90000 }); await page.waitForTimeout(600);
        await act(page);
        bad.push(...(await page.evaluate(view => {
          const out = [];
          for (const el of document.querySelectorAll('body *')) {
            const s = getComputedStyle(el); if (s.display === 'none' || s.visibility === 'hidden') continue;
            const y = /(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 1, x = /(auto|scroll)/.test(s.overflowX) && el.scrollWidth > el.clientWidth + 1;
            if (el.closest('.maplibregl-map')) continue;
            if (y && s.overscrollBehaviorY === 'auto') out.push(`${view}: ${el.id ? '#' + el.id : el.tagName.toLowerCase() + '.' + [...el.classList].join('.')} scrolls up and down and passes its scroll on`);
            if (x && s.overscrollBehaviorX === 'auto') out.push(`${view}: ${el.id ? '#' + el.id : el.tagName.toLowerCase() + '.' + [...el.classList].join('.')} scrolls sideways and passes its scroll on`);
          }
          return out;
        }, view)));
      }
      assert.deepEqual([...new Set(bad)], []);
    } finally { await ctx.close(); }
  });
}

test('with reduced motion, no control fades between its states', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block', reducedMotion: 'reduce' });
  try {
    await ctx.addInitScript(() => { localStorage.setItem('nvr-hot-tour', '6'); });
    const page = await ctx.newPage();
    await page.goto(URL_ + '?waves=0&tour=0', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('body[data-map-ready]', { timeout: 90000 });
    const moving = await page.evaluate(() => [...document.querySelectorAll('button, a[href], [role="switch"], [role="tab"], .layers label')]
      .filter(el => getComputedStyle(el).transitionDuration.split(',').some(d => parseFloat(d) > 0)).map(el => el.id || el.className || el.tagName));
    assert.deepEqual(moving, []);
  } finally { await ctx.close(); }
});
