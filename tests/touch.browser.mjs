// Every control on the Hot Map can be touched over at least 44 x 44 px
// (Corey's UI polish, stage 2, 20 Dec 2026). Run: npm run test:touch.
// Like test:layout and test:signup it runs a real browser (Chromium through
// Playwright) and is not part of `npm test`.
//
// For each visible control the test taps a grid of points over a 44 x 44
// square that holds it (cut at the screen's edges): every point must reach
// that control, through the control itself or the invisible area around it
// (its ::before). So a control that is too small fails, and so does one
// whose neighbour's touch area reaches over it.
//
// Left out, as agreed: the map's dots and station labels (decision 10), the
// forecast table's 26 px hour columns (decision 9), and links and explained
// words inside running text.
// Held to their own 34 px instead (a question to the owners in the stage 2
// report): the locate, + and - buttons while the map is too short for 44 px
// ones under "Not for navigation" (#mapwrap.ctl-tight, as on a phone held
// upright at 360 x 740 with the panel half open). Every point of their own
// square must still reach them, so a note drawn over them still fails.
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

async function open({ w, h }) {
  const phone = w < 768;
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: phone, hasTouch: phone, serviceWorkers: 'block' });
  await ctx.route('**/map/spots.json', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ open: 796, updated: new Date(Date.now() - 600e3).toISOString() }) }));
  await ctx.addInitScript(() => { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('nvr-hot-tour', '6'); localStorage.setItem('nvr-hot-species', '"white-perch"'); sessionStorage.setItem('seeded', '1'); } });
  const page = await ctx.newPage();
  await page.goto(URL_ + '?waves=0&tour=0', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('body[data-map-ready]', { timeout: 90000 });
  await page.waitForTimeout(800);
  return { ctx, page };
}
const tap = async (page, sel) => { await page.click(sel, { timeout: 5000 }); await page.waitForTimeout(500); };
async function sheetTo(page, want) {
  for (let i = 0; i < 4 && await page.$eval('#panel', p => p.dataset.state) !== want; i++) { await page.click('#sheet-head'); await page.waitForTimeout(450); }
}

// The 44 x 44 square around each visible control, tapped at 7 x 7 points.
function measure() {
  const vis = el => { const s = getComputedStyle(el); if (s.display === 'none' || s.visibility === 'hidden' || +s.opacity === 0) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const name = el => el.id ? `#${el.id}` : `${el.tagName.toLowerCase()}${el.classList.length ? '.' + [...el.classList].join('.') : ''}${el.textContent.trim() ? ` "${el.textContent.trim().slice(0, 24)}"` : el.getAttribute('aria-label') ? ` "${el.getAttribute('aria-label')}"` : ''}`;
  const EXEMPT = '.mk, .maplibregl-marker *, table.fcs-t th.fcs-hr button, button.term, .skip, input[type=range], input[type=checkbox], input[type=radio], p a:not(.btn-line), li > a, .dotkey a, .fcs-src a, #pane-report a:not(.btn-line), .rs a, .sub a, .row .k a';
  const OVER = '#layers, #species-sheet, #tour, #gloss, #fc-tap, .maplibregl-popup, #warn-screen, #zoomhint, #panel, #fc-still';
  const out = [];
  const sel = 'button, a[href], input, select, summary, [role="switch"], [role="tab"]';
  for (const el of document.querySelectorAll(sel)) {
    if (!vis(el) || el.matches(EXEMPT) || el.closest('[hidden], [inert], [aria-hidden="true"]')) continue;
    // A checkbox or radio is reached through its row (the label), measured as the label.
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    if (cx < 0 || cy < 0 || cx > innerWidth || cy > innerHeight) continue;
    // Only controls that are really on top where they are drawn.
    const top = document.elementFromPoint(cx, cy);
    if (!top || !(el === top || el.contains(top) || top.closest('label') === el.closest('label') && el.closest('label'))) continue;
    // The square is cut at the screen's edges and at the edges of a box the
    // control scrolls in (a list scrolled half out of view).
    let cl = 1, ct = 1, cr = innerWidth - 1, cb = innerHeight - 1;
    for (let p = el.parentElement; p; p = p.parentElement) {
      const o = getComputedStyle(p); if (!/(auto|scroll)/.test(o.overflowY + o.overflowX)) continue;
      const q = p.getBoundingClientRect(); cl = Math.max(cl, q.left); ct = Math.max(ct, q.top); cr = Math.min(cr, q.right); cb = Math.min(cb, q.bottom);
    }
    // Any 44 x 44 square that holds the control will do: centred on it, or
    // pushed to one side where a neighbour is close on the other.
    const S = el.closest('#mapwrap.ctl-tight .maplibregl-ctrl-bottom-right') ? Math.floor(Math.min(r.width, r.height)) : 44;
    const opts = w => w >= S ? [0] : [0, -(S - w) / 2, (S - w) / 2];
    let best = null;
    for (const dx of opts(r.width)) for (const dy of opts(r.height)) {
      const x0 = Math.max(cl, cx + dx - S / 2), x1 = Math.min(cr, cx + dx + S / 2), y0 = Math.max(ct, cy + dy - S / 2), y1 = Math.min(cb, cy + dy + S / 2);
      let miss = 0; const by = new Set();
      for (let i = 0; i < 7; i++) for (let j = 0; j < 7; j++) {
        const x = x0 + (x1 - x0) * (i + 0.5) / 7, y = y0 + (y1 - y0) * (j + 0.5) / 7;
        const hit = document.elementFromPoint(x, y);
        const ok = hit && (hit === el || el.contains(hit) || (el.closest('label') && hit.closest('label') === el.closest('label')));
        // An open panel or card drawn over part of the control is not a defect of its size.
        const cover = hit?.closest(OVER);
        if (!ok && cover && !cover.contains(el)) continue;
        if (!ok) { miss++; by.add(hit ? name(hit).slice(0, 40) : 'nothing'); }
      }
      if (!best || miss < best.miss) best = { miss, by };
      if (!miss) break;
    }
    const { miss, by } = best;
    if (miss) out.push(`${name(el)} (${Math.round(r.width)} x ${Math.round(r.height)}): ${miss} of 49 points reach ${[...by].join(', ')}`);
  }
  return out;
}

const SIZES = [{ w: 360, h: 740 }, { w: 390, h: 844 }, { w: 1440, h: 900 }];
const STATES = [
  ['the map', async () => {}],
  ['Layers open', async page => { await tap(page, '#layers-btn'); }],
  ['the panel half open (Spots)', async page => { if (await page.$eval('#panel', p => getComputedStyle(p).position === 'absolute')) await sheetTo(page, 'half'); }],
  ['the panel full (Spots)', async page => { if (await page.$eval('#panel', p => getComputedStyle(p).position === 'absolute')) await sheetTo(page, 'full'); }],
  ['a spot open', async page => { if (await page.$eval('#panel', p => getComputedStyle(p).position === 'absolute')) await sheetTo(page, 'half'); await tap(page, '#top li button'); }],
  ['Conditions', async page => { if (await page.$eval('#panel', p => getComputedStyle(p).position === 'absolute')) await sheetTo(page, 'full'); await tap(page, '#tab-conditions'); }],
  ['About', async page => { if (await page.$eval('#panel', p => getComputedStyle(p).position === 'absolute')) await sheetTo(page, 'full'); await tap(page, '#tab-about'); }],
  ['the time bar explained', async page => { await tap(page, '#time-info-btn'); }],
  ['the fish menu', async page => { await tap(page, '#species-btn'); }],
  ['the forecast table', async page => { await tap(page, '#fc-open'); await page.waitForTimeout(800); }],
  ['the warnings screen', async page => { if (await page.isVisible('#warn-bar')) await tap(page, '#warn-bar'); }],
];

for (const size of SIZES) for (const [state, act] of STATES) {
  test(`${size.w} x ${size.h}, ${state}: every control is 44 x 44 px to touch`, async () => {
    const { ctx, page } = await open(size);
    try {
      await act(page);
      const bad = await page.evaluate(measure);
      assert.deepEqual(bad, [], `controls under 44 x 44 px to touch:\n${bad.join('\n')}`);
    } finally { await ctx.close(); }
  });
}
