// The sideways forecast table (site/map/fctable.js) in a real browser
// (Chromium through Playwright), on its own in a small test page at phone
// widths (360, 390, 430 px) and in a desktop side panel (1280 px).
// Run: node --test tests/fctable.browser.mjs
//
// The forecast here is SYNTHETIC: made-up numbers, written in this file
// only, shaped like fc/tables/<tile>.json (hourly to 48 h with the wind
// every 3 hours from 36 h, then 3-hourly, then 6-hourly; 12-hour rain
// chances), so every rule can be checked without a built forecast. The
// colour scales are read from forecast.js itself, so the table is checked
// against the map's own scales.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = path.join(ROOT, 'site');
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = createRequire(process.cwd() + '/')('playwright')); }

// ---------- the map's own scales, read from forecast.js ----------
const FJS = fs.readFileSync(path.join(SITE, 'map/forecast.js'), 'utf8');
const WASH = JSON.parse(/const WASH = (\[\[[^;]+\]\]);/.exec(FJS)[1]);
const ALPHA = Number(/const WASH_ALPHA = ([\d.]+);/.exec(FJS)[1]);
const BREAKS = Function(`return ${/const BREAKS = (\{[^;]+\});/.exec(FJS)[1]}`)();
const MPH = Number(/const MPH = ([\d.]+);/.exec(FJS)[1]);
const SCALES = { wash: WASH, alpha: ALPHA, breaks: BREAKS };

// ---------- the synthetic forecast (made up; not a real forecast) ----------
const BASE = '2026-12-18T12:00:00Z'; // 7 am Friday in Maryland
const HOURS = [...Array(48).keys(), ...[48, 51, 54, 57, 60, 63, 66, 69], ...Array.from({ length: 17 }, (_, i) => 72 + 6 * i)];
const fill = f => HOURS.map((hr, x) => f(hr, x));
const ndfd = (hr, v) => (hr < 36 || hr % 3 === 0 ? v : null); // the wind grid goes 3-hourly at 36 h
const N = {
  src: [38.55, -76.42],
  v: {
    wspd: fill(hr => ndfd(hr, Math.round(((hr * 1.7) % 30) * 2) / 2)),
    gust: fill(hr => (hr === 10 ? null : ndfd(hr, Math.round(((hr * 1.7) % 30) * 2) / 2 + 5))),
    wdir: fill(hr => ndfd(hr, (hr * 22) % 360)),
    air: fill(hr => ndfd(hr, 40 + (hr % 12))),
    sky: fill(hr => ndfd(hr, (hr * 13) % 101)),
  },
};
const W = { src: [38.55, -76.42], v: { wave: fill(hr => (hr <= 47 || hr % 3 === 0 ? Math.round((hr % 7) * 1.1 * 10) / 10 : null)), per: fill(hr => (hr <= 47 || hr % 3 === 0 ? 2 + (hr % 5) : null)), wvdir: fill(() => 180) } };
const C = { src: [38.55, -76.42], v: { water: fill(hr => (hr <= 47 ? 44.25 : null)), cur: fill(hr => (hr <= 47 ? (hr % 8) * 0.2 : null)), curdir: fill(hr => (hr <= 47 ? 90 : null)), salt: fill(hr => (hr <= 47 ? 12.4 : null)) } };
const POP12 = [[0, 12, 20], [12, 24, 60], [24, 36, 5], [36, 48, 0], [48, 60, 100], [60, 72, 45], [72, 84, 30], [84, 96, 30], [96, 108, 70], [108, 120, 10], [120, 132, 15], [132, 144, 25], [144, 156, 35], [156, 168, 50]];
const META = {
  format: 'nvr-hot-forecast/1', base: BASE, table_hours: HOURS,
  layers: {
    wind: { ok: true, short: 'NWS forecast grid', issued: '2026-12-18T12:30:00Z' },
    sky: { ok: true, short: 'NWS forecast grid', issued: '2026-12-18T12:30:00Z' },
    pop12: { ok: true, short: 'NWS forecast grid', issued: '2026-12-18T12:30:00Z' },
    waves: { ok: true, short: 'NWS nearshore wave model', run: '2026-12-18T06:00:00Z' },
    water: { ok: true, short: 'NOAA Chesapeake Bay model', run: '2026-12-18T06:00:00Z' },
  },
};
const NOW = Date.parse(BASE) + 2 * 3600000; // 9 am Friday: hours from 1 on are shown
const OPTS = { series: { n: N, w: W, c: C }, pop12: POP12, meta: META, selectedHour: 6, units: 'kn', detail: 'basic', now: NOW, scales: SCALES };

// ---------- a test page and a static server for site/ ----------
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="map.css"><link rel="stylesheet" href="fctable.css">
<style>#panel{padding:0 14px} @media (min-width:768px){#panel{width:360px;margin-left:auto;border-left:1px solid #262626}}</style></head>
<body><div id="panel"><div id="box"></div></div>
<script type="module">
import { renderStrip, chipColours, inkFor } from './fctable.js';
window.picks = [];
window.mount = o => { window.picks = []; window.strip = renderStrip(document.getElementById('box'), { ...o, onPickHour: hr => window.picks.push(hr) }); };
window.helpers = { chipColours, inkFor };
window.ready = true;
</script></body></html>`;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (u === '/map/__fctable.html') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(PAGE); }
  const f = path.join(SITE, u);
  if (!f.startsWith(SITE) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
});
await new Promise(r => server.listen(0, r));
const URL_ = `http://localhost:${server.address().port}/map/__fctable.html`;
const browser = await chromium.launch();
after(async () => { await browser.close(); server.close(); });

const WIDTHS = [[360, 740, true], [390, 844, true], [430, 932, true], [1280, 800, false]];
async function open(width, height, mobile, opts = OPTS) {
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile });
  const page = await ctx.newPage(); page.errors = []; page.on('pageerror', e => page.errors.push(e.message));
  await page.goto(URL_); await page.waitForFunction(() => window.ready);
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(o => window.mount(o), opts);
  await page.waitForTimeout(100);
  return { ctx, page };
}
const cellAt = (page, row, hr) => page.evaluate(([row, hr]) => {
  const ths = [...document.querySelectorAll('th.fcs-hr')], i = ths.findIndex(t => t.querySelector('button').dataset.hr === String(hr));
  if (i < 0) return null;
  const td = document.querySelector(`tbody tr${row} td[data-c="${i}"]`);
  return td ? { text: td.innerText.replace(/\s+/g, ' ').trim(), cls: td.className, bg: getComputedStyle(td).backgroundColor, color: getComputedStyle(td).color } : null;
}, [row, hr]);
const parse = c => c.match(/[\d.]+/g).slice(0, 3).map(Number);
const lum = c => { const l = c.map(x => { x /= 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2]; };
const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

for (const [width, height, mobile] of WIDTHS) {
  test(`${width} px: label column fixed, about 12 columns, nothing cut off, 44 px targets`, async () => {
    const { ctx, page } = await open(width, height, mobile);
    // FCS_SHOTS=<folder> saves a picture of the table at each width, for a look by eye.
    if (process.env.FCS_SHOTS) for (const d of ['basic', 'detailed']) { await page.evaluate(x => window.strip.update({ detail: x, limits: { wind: 12 } }), d); await page.screenshot({ path: path.join(process.env.FCS_SHOTS, `fctable-${width}-${d}.png`), fullPage: true }); }
    if (process.env.FCS_SHOTS) { await page.evaluate(() => { document.querySelector('.fcs-wrap').scrollLeft = 830; }); await page.waitForTimeout(100); await page.screenshot({ path: path.join(process.env.FCS_SHOTS, `fctable-${width}-later.png`), fullPage: true }); await page.evaluate(() => window.strip.update({ limits: {} })); }
    const m = await page.evaluate(() => {
      const wrap = document.querySelector('.fcs-wrap'), lab = document.querySelector('tr.fcs-wind .fcs-lab');
      const col = document.querySelector('th.fcs-hr').getBoundingClientRect().width;
      const before = lab.getBoundingClientRect().left;
      wrap.scrollLeft = 400;
      const after = lab.getBoundingClientRect().left;
      // Is the label column drawn on top of the cells scrolled under it?
      const r = lab.getBoundingClientRect(), top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { before, after, scrolled: wrap.scrollLeft, across: (wrap.clientWidth - lab.getBoundingClientRect().width) / col, onTop: !!top?.closest('.fcs-lab'), pageW: document.documentElement.scrollWidth, vw: innerWidth };
    });
    assert.ok(m.scrolled > 300, 'the table scrolls sideways');
    assert.equal(m.after, m.before, 'the row names stay where they were');
    assert.ok(m.onTop, 'the row names are drawn over the scrolled cells');
    assert.ok(m.pageW <= m.vw, `the page itself never scrolls sideways (${m.pageW} > ${m.vw})`);
    if (width === 390) assert.ok(m.across >= 11.5 && m.across <= 13.5, `about 12 to 13 columns across a 390 px phone (${m.across.toFixed(1)})`);
    assert.ok(m.across >= 10, `at least 10 columns in view (${m.across.toFixed(1)})`);

    for (const detail of ['basic', 'detailed']) {
      await page.evaluate(d => window.strip.update({ detail: d }), detail);
      const clipped = await page.evaluate(() => {
        const bad = [];
        for (const el of document.querySelectorAll('.fcs-t th, .fcs-t td')) {
          if (el.colSpan > 1 || el.classList.contains('fcs-corner')) {
            // Day, step note and rain: the text fits the cell's own width.
            const s = el.querySelector('.fcs-sticky'); if (!s) continue;
            if (s.getBoundingClientRect().width > el.getBoundingClientRect().width + 1) bad.push(`${el.className}: ${el.innerText}`);
            continue;
          }
          if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) bad.push(`${el.className}: "${el.innerText.replace(/\s+/g, ' ')}" ${el.scrollWidth}>${el.clientWidth} or ${el.scrollHeight}>${el.clientHeight}`);
        }
        for (const el of document.querySelectorAll('.fcs-rib-days span')) if (el.textContent && el.scrollWidth > el.clientWidth + 1) bad.push(`ribbon ${el.textContent}`);
        return bad;
      });
      assert.deepEqual(clipped, [], `${detail}: no text cut off`);
    }
    await page.evaluate(() => window.strip.update({ detail: 'basic' }));

    const t = await page.evaluate(() => {
      const out = [];
      const ths = [...document.querySelectorAll('th.fcs-hr')];
      const rows = [...document.querySelectorAll('.fcs-t tbody tr')];
      for (const th of ths.slice(0, 20)) {
        const i = th.dataset.c, cells = [th, ...rows.map(r => r.querySelector(`td[data-c="${i}"]`)).filter(Boolean)];
        const top = Math.min(...cells.map(c => c.getBoundingClientRect().top)), bot = Math.max(...cells.map(c => c.getBoundingClientRect().bottom));
        out.push(['column', bot - top, th.getBoundingClientRect().height]);
      }
      for (const b of document.querySelectorAll('.fcs button:not(th.fcs-hr button)')) { const r = b.getBoundingClientRect(); out.push(['button', r.height, r.width]); }
      const rib = document.querySelector('.fcs-rib').getBoundingClientRect();
      out.push(['ribbon', rib.height, rib.width]);
      return out;
    });
    for (const [what, a, b] of t) {
      if (what === 'column') { assert.ok(a >= 44, `a column is a tall target (${a})`); assert.ok(b >= 44, `the hour cell is 44 px tall (${b})`); }
      else { assert.ok(a >= 44 && b >= 44, `${what} is at least 44 by 44 (${a} x ${b})`); }
    }
    assert.deepEqual(page.errors, []);
    await ctx.close();
  });
}

test('one column per forecast time, a note where the step changes, nulls never filled', async () => {
  const { ctx, page } = await open(390, 844, true);
  const hrs = await page.evaluate(() => window.strip.columns);
  // Hour 0 is gone (more than an hour past); hourly to 47 (waves and water
  // are hourly there), then every 3, then every 6 hours. No column at 49.
  assert.equal(hrs[0], 1);
  assert.ok(hrs.includes(37) && hrs.includes(47) && !hrs.includes(49) && hrs.includes(51) && !hrs.includes(75) && hrs.includes(78) && hrs.includes(168));
  const notes = await page.$$eval('td.fcs-note', es => es.map(e => e.innerText.trim()));
  assert.deepEqual(notes, ['Wind, air and sky every 3 hours', 'Every 3 hours from here', 'Every 6 hours from here']);
  // In the 36-47 h stretch the wind grid has no value at 37: a dot, never a number.
  assert.equal((await cellAt(page, '.fcs-wind', 37)).text, '·');
  assert.equal((await cellAt(page, '.fcs-wind', 39)).text.split(' ')[0], String(Math.round(N.v.wspd[HOURS.indexOf(39)])), 'the 3-hourly value at 39 h is shown');
  // An odd missing gust between hourly values is a dash.
  assert.equal((await cellAt(page, ':nth-child(2)', 10)).text, '—');
  // Every number shown is the source's own for that exact slot.
  const shown = await page.evaluate(() => [...document.querySelectorAll('th.fcs-hr')].map(th => {
    const i = th.dataset.c, td = document.querySelector(`tr.fcs-wind td[data-c="${i}"]`);
    return [Number(th.querySelector('button').dataset.hr), td.querySelector('.fcs-n')?.textContent ?? null];
  }));
  for (const [hr, txt] of shown) {
    const v = N.v.wspd[HOURS.indexOf(hr)];
    assert.equal(txt, v == null ? null : String(Math.round(v)), `wind at ${hr} h`);
  }
  // Waves after 47 h exist only every 3 hours, so hour 51 has a value and the water row is empty (dash) there.
  await page.evaluate(() => window.strip.update({ detail: 'detailed' }));
  assert.equal((await cellAt(page, '.fcs-cur', 51)).text, '—');
  assert.match((await cellAt(page, '.fcs-waves', 51)).text, /^\d\.\d \d\.\d$/);
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('rain is one cell over its own 12 hours, labelled 12 h, never repeated per hour', async () => {
  const { ctx, page } = await open(390, 844, true);
  const cells = await page.$$eval('td.fcs-rain', es => es.map(e => ({ p: e.dataset.p, span: e.colSpan, text: e.querySelector('.fcs-sticky').innerText.replace(/\s+/g, ' ').trim(), w: e.getBoundingClientRect().width })));
  const by = Object.fromEntries(cells.map(c => [c.p, c]));
  assert.equal(by['12-24'].span, 12, 'hourly: 12 columns');
  assert.equal(by['12-24'].text, '60% 12 h');
  assert.equal(by['48-60'].span, 4, '3-hourly: 48, 51, 54, 57');
  assert.equal(by['96-108'].span, 2, '6-hourly: 96, 102');
  assert.equal(by['0-12'].span, 11, 'the period already under way still shows its whole 12-hour chance once');
  assert.equal(by['0-12'].text, '20% 12 h');
  assert.equal(by['48-60'].text, '100% 12 h');
  assert.equal(cells.length, POP12.length, 'one cell per period');
  const total = await page.$$eval('tr.fcs-rainrow td', es => es.reduce((a, e) => a + e.colSpan, 0));
  assert.equal(total, (await page.evaluate(() => window.strip.columns)).length, 'the rain row covers every column once');
  // No rain chances given: a dash in each column, nothing made up.
  await page.evaluate(() => window.strip.update({ pop12: [] }));
  assert.equal(await page.$$eval('td.fcs-rain', es => es.length), 0);
  assert.ok(await page.$$eval('tr.fcs-rainrow td.fcs-na', es => es.every(e => e.textContent === '—')));
  await ctx.close();
});

test('a tap on a column picks its hour; scrolling never does', async () => {
  const { ctx, page } = await open(390, 844, true);
  // Opens at the chosen hour, marked in gold.
  const sel = await page.$eval('th.fcs-hr.fcs-sel button', b => [b.dataset.hr, getComputedStyle(b.closest('th')).backgroundColor]);
  assert.deepEqual(sel, ['6', 'rgb(235, 185, 42)']);
  const box = await page.$eval('.fcs-wrap', w => { const r = w.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  await page.mouse.move(box.x + box.w / 2, box.y + box.h / 2);
  await page.mouse.wheel(300, 0); await page.waitForTimeout(150);
  await page.evaluate(() => { document.querySelector('.fcs-wrap').scrollLeft += 200; }); await page.waitForTimeout(150);
  assert.deepEqual(await page.evaluate(() => window.picks), [], 'scrolling picks nothing');
  // Tap the wind cell of a column in view.
  const target = await page.evaluate(() => {
    const wrap = document.querySelector('.fcs-wrap').getBoundingClientRect();
    const th = [...document.querySelectorAll('th.fcs-hr')].find(t => t.getBoundingClientRect().left > wrap.left + 120);
    const td = document.querySelector(`tr.fcs-wind td[data-c="${th.dataset.c}"]`).getBoundingClientRect();
    return { hr: Number(th.querySelector('button').dataset.hr), x: td.left + td.width / 2, y: td.top + td.height / 2 };
  });
  await page.touchscreen.tap(target.x, target.y); await page.waitForTimeout(100);
  assert.deepEqual(await page.evaluate(() => window.picks), [target.hr]);
  assert.equal(await page.$eval('th.fcs-hr.fcs-sel button', b => Number(b.dataset.hr)), target.hr, 'the tapped column is marked');
  // A tap on the rain cell picks the column under the finger.
  const rain = await page.evaluate(() => {
    const td = document.querySelector('td.fcs-rain[data-p="12-24"]'); td.scrollIntoView({ inline: 'center' });
    const r = td.getBoundingClientRect(), x = r.left + r.width - 13;
    const th = [...document.querySelectorAll('th.fcs-hr')].find(t => { const b = t.getBoundingClientRect(); return x >= b.left && x < b.right; });
    return { x, y: r.top + r.height / 2, hr: Number(th.querySelector('button').dataset.hr) };
  });
  await page.touchscreen.tap(rain.x, rain.y); await page.waitForTimeout(100);
  assert.equal((await page.evaluate(() => window.picks)).at(-1), rain.hr);
  // The time bar moved: select() marks the hour without a redraw (the scroll place is kept).
  const left = await page.$eval('.fcs-wrap', w => w.scrollLeft);
  await page.evaluate(() => window.strip.select(30));
  assert.equal(await page.$eval('.fcs-wrap', w => w.scrollLeft), left);
  assert.equal(await page.$eval('th.fcs-hr.fcs-sel button', b => b.dataset.hr), '30');
  assert.equal((await page.evaluate(() => window.picks)).length, 2, 'select() never calls back');
  // Keyboard: the table scrolls and the hours can be walked with the arrows.
  assert.equal(await page.$eval('.fcs-wrap', w => w.tabIndex), 0);
  await page.focus('th.fcs-hr.fcs-sel button');
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('Enter');
  assert.equal((await page.evaluate(() => window.picks)).at(-1), 31);
  await ctx.close();
});

test('the ribbon follows the scroll and a tap on a day jumps there', async () => {
  const { ctx, page } = await open(390, 844, true);
  const f0 = await page.$eval('.fcs-rib-frame', e => e.getBoundingClientRect().left);
  await page.evaluate(() => { document.querySelector('.fcs-wrap').scrollLeft = 900; }); await page.waitForTimeout(150);
  const f1 = await page.$eval('.fcs-rib-frame', e => e.getBoundingClientRect().left);
  assert.ok(f1 > f0, 'the frame moved with the table');
  const days = await page.$$eval('.fcs-rib-days span', es => es.map(e => e.textContent));
  assert.deepEqual(days.filter(Boolean).slice(0, 3), ['Fri', 'Sat', 'Sun']);
  // Tap the middle of Sunday on the ribbon: the table goes to Sunday's first hour.
  const sun = await page.$eval('.fcs-rib-days span:nth-child(3)', e => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.touchscreen.tap(sun.x, sun.y); await page.waitForTimeout(150);
  const first = await page.evaluate(() => {
    const wrap = document.querySelector('.fcs-wrap'), lab = document.querySelector('.fcs-lab').getBoundingClientRect();
    const th = [...document.querySelectorAll('th.fcs-hr')].find(t => t.getBoundingClientRect().left >= lab.right - 1);
    return th.getAttribute('aria-label') || th.querySelector('button').getAttribute('aria-label');
  });
  assert.match(first, /^Sun 12 am/);
  assert.deepEqual(await page.evaluate(() => window.picks), [], 'the ribbon moves the table, not the hour');
  // Day band over the hours, Maryland time, a line at midnight.
  const band = await page.$$eval('th.fcs-day', es => es.map(e => e.innerText.trim()));
  assert.deepEqual(band.slice(0, 3), ['FRI 18 DEC', 'SAT 19 DEC', 'SUN 20 DEC']);
  assert.ok(await page.$eval('th.fcs-day:nth-child(3)', e => e.classList.contains('fcs-mid')));
  await ctx.close();
});

test('mph converts wind and gust only, rounded as the old table rounds', async () => {
  const { ctx, page } = await open(390, 844, true);
  await page.evaluate(() => window.strip.update({ units: 'mph' }));
  for (const hr of [5, 20, 33]) {
    const x = HOURS.indexOf(hr);
    assert.equal((await cellAt(page, '.fcs-wind', hr)).text.split(' ')[0], String(Math.round(N.v.wspd[x] * MPH)));
    assert.equal((await cellAt(page, ':nth-child(2)', hr)).text, String(Math.round(N.v.gust[x] * MPH)));
    assert.equal((await cellAt(page, '.fcs-waves', hr)).text.split(' ')[0], W.v.wave[x].toFixed(1), 'waves stay in feet');
  }
  assert.equal(await page.$eval('tr.fcs-wind .fcs-u', e => e.textContent), 'mph');
  // The colour still comes from the knots, as on the map.
  const kn = await cellAt(page, '.fcs-wind', 20);
  await page.evaluate(() => window.strip.update({ units: 'kn' }));
  assert.equal((await cellAt(page, '.fcs-wind', 20)).bg, kn.bg);
  await ctx.close();
});

test('colours: the map\'s own scale, readable text, gold never a value', async () => {
  const { ctx, page } = await open(390, 844, true, { ...OPTS, detail: 'detailed', limits: { wind: 12 } });
  const cells = await page.$$eval('td.fcs-paint', es => es.map(e => [getComputedStyle(e).backgroundColor, getComputedStyle(e).color, e.closest('tr').className]));
  assert.ok(cells.length > 50);
  const chips = WASH.map(c => c.map(x => Math.round(x * ALPHA)));
  const seen = new Set();
  for (const [bg, fg, row] of cells) {
    const b = parse(bg), f = parse(fg);
    assert.ok(chips.some(c => c.join() === b.join()), `${row}: ${bg} is one of the map's chip colours`);
    seen.add(b.join());
    assert.ok(contrast(b, f) >= 4.5, `${row}: text ${fg} on ${bg} is ${contrast(b, f).toFixed(2)}:1`);
  }
  assert.equal(seen.size, 6, 'every step of the scale was drawn and checked');
  // The page's other text: ash on black, black on the chosen gold hour.
  assert.ok(contrast([163, 163, 163], [0, 0, 0]) >= 4.5);
  assert.ok(contrast([0, 0, 0], [235, 185, 42]) >= 4.5);
  // Gold is never the fill of a value cell.
  const goldFill = await page.$$eval('.fcs-t td', es => es.filter(e => /235, 185, 42/.test(getComputedStyle(e).backgroundColor)).length);
  assert.equal(goldFill, 0);
  // The hours inside the visitor's limits: a gold bar under the hour, never a fill.
  const lim = await page.$$eval('th.fcs-hr', es => es.map(e => [Number(e.querySelector('button').dataset.hr), e.classList.contains('fcs-in'), getComputedStyle(e).boxShadow, e.classList.contains('fcs-sel') ? null : getComputedStyle(e).backgroundColor]));
  for (const [hr, inside, shadow, bg] of lim) {
    const x = HOURS.indexOf(hr), v = N.v.wspd[x];
    assert.equal(inside, v != null && v <= 12, `limits at ${hr} h`);
    if (inside) assert.match(shadow, /235, 185, 42/);
    if (bg) assert.doesNotMatch(bg, /235, 185, 42/);
  }
  await ctx.close();
});

test('neighbouring steps of the map\'s scale stay apart (CIEDE2000)', () => {
  // As drawn in the table: the wash at its strength over black.
  const chips = WASH.map(c => c.map(x => Math.round(x * ALPHA)));
  for (let i = 1; i < chips.length; i++) {
    const d = ciede2000(lab(chips[i - 1]), lab(chips[i]));
    assert.ok(d >= 8, `steps ${i - 1} and ${i}: ${d.toFixed(1)}`);
  }
});

test('offline: the banner with the issue time, past hours greyed, no colour on them', async () => {
  const issued = '2026-12-18T12:30:00Z', later = Date.parse(BASE) + 10 * 3600000;
  const { ctx, page } = await open(390, 844, true, { ...OPTS, now: undefined, offline: { issued, now: later }, selectedHour: 10 });
  assert.equal(await page.$eval('.fcs-off', e => e.textContent), 'No signal. Forecast issued Fri 7:30 am.');
  const cols = await page.evaluate(() => window.strip.columns);
  assert.equal(cols[0], 0, 'offline the hours already gone stay, greyed');
  const past = await page.$$eval('th.fcs-hr', es => es.map(e => [Number(e.querySelector('button').dataset.hr), e.classList.contains('fcs-past')]));
  for (const [hr, p] of past) assert.equal(p, hr < 10, `hour ${hr}`);
  assert.equal(await page.$$eval('td.fcs-past.fcs-paint', es => es.length), 0, 'no colour on past hours');
  const ash = await page.$$eval('tr.fcs-wind td.fcs-past', es => es.map(e => getComputedStyle(e).color));
  assert.ok(ash.length && ash.every(c => c === 'rgb(163, 163, 163)'));
  await ctx.close();
});

test('sky icons, night after sunset, words for screen readers, and the labels in sight', async () => {
  const { ctx, page } = await open(390, 844, true);
  const sky = await page.$$eval('tbody tr:nth-child(4) td[data-c]', es => es.map(e => [e.title, e.querySelector('.vh')?.textContent, !!e.querySelector('svg')]));
  const day = sky.find(([t]) => t && !/night/.test(t));
  assert.ok(day && day[2] && /\d+% cloud cover/.test(day[1]), 'an icon with its cloud cover in words');
  assert.ok(sky.some(([t]) => /night/.test(t || '')), 'a night icon after sunset');
  // 5 pm Friday (hour 10) is after sunset in December at the Bay; noon (hour 5) is not.
  const at = async hr => page.evaluate(hr => { const i = [...document.querySelectorAll('th.fcs-hr button')].findIndex(b => b.dataset.hr === String(hr)); return document.querySelector(`tbody tr:nth-child(4) td[data-c="${i}"]`).title; }, hr);
  assert.match(await at(10), /night/);
  assert.doesNotMatch(await at(5), /night/);
  const head = await page.$eval('.fcs-head', e => e.innerText);
  assert.match(head, /Forecast/i); assert.match(head, /Not for navigation/);
  assert.match(await page.$eval('caption', e => e.textContent), /Not for navigation/);
  assert.equal(await page.$$eval('th[scope=row]', es => es.length), 7, 'hour and six rows have row headers');
  const src = await page.$eval('.fcs-src', e => e.innerText);
  assert.match(src, /Wind, gust and air: NWS forecast grid, issued Fri 7:30 am/);
  assert.match(src, /Rain chance: NWS forecast grid, issued/);
  assert.doesNotMatch(await page.$eval('.fcs', e => e.innerText), /\bsafe\b|\bshould (go|head)\b|\bgo out\b|good to go|upgrade|\bpro\b|\bad\b|null|undefined|NaN/i);
  await ctx.close();
});

// ---------- CIEDE2000 (Sharma, Wu and Dalal 2005) ----------
function lab([r, g, b]) {
  const f = x => { x /= 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
  const [R, G, B] = [f(r), f(g), f(b)];
  const X = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047, Y = 0.2126 * R + 0.7152 * G + 0.0722 * B, Z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  const k = t => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  return [116 * k(Y) - 16, 500 * (k(X) - k(Y)), 200 * (k(Y) - k(Z))];
}
function ciede2000([L1, a1, b1], [L2, a2, b2]) {
  const rad = Math.PI / 180, C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2), Cm = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Cm ** 7 / (Cm ** 7 + 25 ** 7)));
  const a1p = a1 * (1 + G), a2p = a2 * (1 + G), C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);
  const hp = (b, a) => { if (a === 0 && b === 0) return 0; const x = Math.atan2(b, a) / rad; return x < 0 ? x + 360 : x; };
  const h1 = hp(b1, a1p), h2 = hp(b2, a2p);
  const dL = L2 - L1, dC = C2p - C1p;
  let dh = 0; if (C1p * C2p !== 0) { dh = h2 - h1; if (dh > 180) dh -= 360; else if (dh < -180) dh += 360; }
  const dH = 2 * Math.sqrt(C1p * C2p) * Math.sin((dh / 2) * rad);
  const Lm = (L1 + L2) / 2, Cmp = (C1p + C2p) / 2;
  let hm = h1 + h2; if (C1p * C2p !== 0) { if (Math.abs(h1 - h2) > 180) hm = h1 + h2 < 360 ? (h1 + h2 + 360) / 2 : (h1 + h2 - 360) / 2; else hm = (h1 + h2) / 2; }
  const T = 1 - 0.17 * Math.cos((hm - 30) * rad) + 0.24 * Math.cos(2 * hm * rad) + 0.32 * Math.cos((3 * hm + 6) * rad) - 0.2 * Math.cos((4 * hm - 63) * rad);
  const dT = 30 * Math.exp(-(((hm - 275) / 25) ** 2)), Rc = 2 * Math.sqrt(Cmp ** 7 / (Cmp ** 7 + 25 ** 7));
  const SL = 1 + (0.015 * (Lm - 50) ** 2) / Math.sqrt(20 + (Lm - 50) ** 2), SC = 1 + 0.045 * Cmp, SH = 1 + 0.015 * Cmp * T, RT = -Math.sin(2 * dT * rad) * Rc;
  return Math.sqrt((dL / SL) ** 2 + (dC / SC) ** 2 + (dH / SH) ** 2 + RT * (dC / SC) * (dH / SH));
}
