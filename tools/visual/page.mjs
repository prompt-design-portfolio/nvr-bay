// The Hot Map page as the visual tools and tests open it, and what they read
// from it: where every piece of the interface is, and the map's style.
//
// The setup is the forecast tests' (tests/forecast.browser.mjs): the saved
// real forecast (tests/fixtures/forecast-2026-12-19) with the clock at 9:40
// pm Fri 18 Dec, Maryland time, white perch (striped bass is not rated while
// the season calendar is empty), no spots count (404), no service worker,
// and USGS's background stood in for (tiles.mjs). The report and ratings are
// the repository's own from update 2026-12-19T12:30, kept frozen in
// tests/fixtures/visual-2026-12-19 (made by freeze.mjs), so a later update
// does not move a line of text and fail the comparison.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { startServer } from './server.mjs';
import { routeTiles } from './tiles.mjs';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DATA = path.join(REPO, 'tests', 'fixtures', 'visual-2026-12-19');
export const FC = path.join(REPO, 'tests', 'fixtures', 'forecast-2026-12-19', 'fc');
export const AT = '2026-12-19T02:40:00Z';
export const PHONE = { width: 390, height: 844 };

// The five views. "whole" is the page's own first view (no saved position).
export const VIEWS = [
  { id: 'whole', name: 'Whole Bay', center: null, zoom: null },
  { id: 'bay-bridge', name: 'Bay Bridge', center: [-76.385, 38.99], zoom: 12.5 },
  { id: 'baltimore', name: 'Baltimore harbour', center: [-76.57, 39.255], zoom: 12.8 },
  { id: 'lower-potomac', name: 'Lower Potomac', center: [-76.55, 38.12], zoom: 10.5 },
  { id: 'tangier', name: 'Tangier Sound', center: [-75.93, 38.05], zoom: 10.5 },
];
// The four states: the Hot Map alone, then with each moving forecast layer.
export const STATES = [
  { id: 'heat', name: 'Hot Map only', layer: null },
  { id: 'wind', name: '+ wind forecast', layer: 'fc-wind' },
  { id: 'waves', name: '+ wave forecast', layer: 'fc-waves' },
  { id: 'current', name: '+ current forecast', layer: 'fc-current' },
];
export const BASES = [{ id: 'sat', name: 'Satellite' }, { id: 'topo', name: 'Map' }, { id: 'chart', name: 'Dark' }];

// The browser, started as the machine that took the visual baselines starts
// its Chrome: fonts not hinted, no LCD text, colours in sRGB. With Chrome's
// own defaults it hints fonts and rounds glyph widths to whole pixels, and 48
// of the whole-Bay view's 157 boxes move by up to 4.5 px (Chrome 153 and 158
// alike; with these switches both match the baselines exactly). The GL
// switches are the forecast tests'.
export const GL_ARGS = ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'];
export const TEXT_ARGS = ['--font-render-hinting=none', '--disable-lcd-text', '--force-color-profile=srgb'];
export const launchChromium = (chromium, { args = [] } = {}) => chromium.launch({ args: [...GL_ARGS, ...TEXT_ARGS, ...args] });

// The server with the frozen data and the saved forecast over a working tree's site/.
// seafloor: a folder shaped like site/map/seafloor/ (a test fixture, or a
// build's staged out/ folder) served at /map/seafloor/ in its place.
export const serveFixtures = (root = REPO, { seafloor = null, ...extra } = {}) => {
  const o = { root, snap: DATA, overlays: [{ prefix: '/map/fc/', dir: FC }], ...extra };
  if (seafloor) o.overlays = [...o.overlays, { prefix: '/map/seafloor/', dir: seafloor }];
  return startServer(o);
};

// ---------- the seafloor's test fixture (tools/relief/pack.py) ----------
// The folder the seafloor tests serve at /map/seafloor/: SEAFLOOR_FIXTURE
// (a folder, or 'site' for the site's own site/map/seafloor/), else the newest
// real cut (tests/fixtures/seafloor-<date>/, pack.py fixture), else the stub
// (tests/fixtures/seafloor-stub/, pack.py stub: the depth tiles through the
// seafloor's colours, no light, so the shore and colour pictures are not the
// seafloor's). { dir (null for 'site'), label, manifest, kind: 'stub' | 'cut' | 'site' | ... }.
export const SEAFLOOR_FIXTURES = path.join(REPO, 'tests', 'fixtures');
export function seafloorFixture(want = process.env.SEAFLOOR_FIXTURE || '') {
  const read = dir => JSON.parse(fs.readFileSync(path.join(dir, 'seafloor.json'), 'utf8'));
  if (want === 'site') {
    const dir = path.join(REPO, 'site', 'map', 'seafloor');
    return { dir: null, label: 'site/map/seafloor', manifest: read(dir), kind: 'site' };
  }
  let dir = want ? path.resolve(want) : null;
  if (!dir) {
    const cuts = fs.readdirSync(SEAFLOOR_FIXTURES).filter(n => /^seafloor-\d{4}-\d{2}-\d{2}$/.test(n) && fs.existsSync(path.join(SEAFLOOR_FIXTURES, n, 'seafloor.json'))).sort();
    dir = path.join(SEAFLOOR_FIXTURES, cuts.at(-1) || 'seafloor-stub');
  }
  const manifest = read(dir);
  return { dir, label: path.relative(REPO, dir) || dir, manifest, kind: manifest.fixture?.kind || 'build' };
}

// A query with quality flags switched off (?fx=-a,-b), kept in one fx
// parameter (quality.js reads only the first): fxOff('quality=high&fx=-camera', 'seafloor').
export function fxOff(query, ...flags) {
  const q = new URLSearchParams(query), have = (q.get('fx') || '').split(',').map(s => s.trim()).filter(Boolean);
  for (const f of flags) if (!have.includes(`-${f}`)) have.push(`-${f}`);
  q.set('fx', have.join(','));
  return q.toString().replace(/%2C/g, ',');
}

// A phone's browser context. clock: 'install' is Playwright's clock (as the
// forecast tests use it), 'shim' moves only Date (the page's own animation
// frames stay real, for frame rates), null leaves the real time.
export async function phoneContext(browser, { dpr = 3, clock = 'install', at = AT, tiles = { mode: 'stub' }, store = {} } = {}) {
  // ignoreHTTPSErrors: the tools' HTTP/2 server (server.mjs --h2) has a throwaway certificate.
  const ctx = await browser.newContext({ viewport: PHONE, deviceScaleFactor: dpr, isMobile: true, hasTouch: true, serviceWorkers: 'block', locale: 'en-US', timezoneId: 'America/New_York', ignoreHTTPSErrors: true });
  ctx.tiles = await routeTiles(ctx, tiles);
  await ctx.addInitScript(([s, T, shim]) => {
    for (const [k, v] of Object.entries(s)) if (localStorage.getItem(k) == null) localStorage.setItem(k, JSON.stringify(v));
    if (shim) { const R = Date, off = T - R.now(); class D extends R { constructor(...a) { if (a.length) super(...a); else super(R.now() + off); } static now() { return R.now() + off; } } globalThis.Date = D; }
    // The map object, for reading its style and state without changing the
    // page's code: map.js keeps it private, so it is caught as nvrView reads it.
    window.__nvrMap = () => { const P = window.maplibregl?.Map.prototype; if (!P || !window.nvrView) return null; const g = P.getCenter; let m = null; P.getCenter = function () { m = this; return g.call(this); }; try { window.nvrView(); } finally { P.getCenter = g; } return m; };
  }, [{ 'nvr-hot-species': 'white-perch', ...store }, Date.parse(at), clock === 'shim']);
  ctx.at = clock === 'install' ? new Date(at) : null;
  return ctx;
}

// A page on the map, ready; requests in flight are counted for settle().
export async function openMap(ctx, url, { hold = true } = {}) {
  const page = await ctx.newPage();
  page.errors = []; page.on('pageerror', e => page.errors.push(e.message));
  let inflight = 0, last = Date.now();
  page.on('request', () => { inflight++; last = Date.now(); });
  const done = () => { inflight = Math.max(0, inflight - 1); last = Date.now(); };
  page.on('requestfinished', done); page.on('requestfailed', done);
  page.quiet = () => (inflight === 0 ? Date.now() - last : 0);
  if (ctx.at) await page.clock.install({ time: ctx.at });
  await page.goto(url); await page.waitForSelector('body[data-map-ready]', { timeout: 90000 });
  // Held off: the slow-phone fallback (fewer streaks, then still arrows and
  // a note), which this machine's software graphics would set off at a
  // different moment on each run. A phone that draws in time never sees it.
  if (hold) await page.evaluate(() => window.nvrForecastStats?.holdMoving(true));
  return page;
}

// Until the map is still with its tiles in, nothing has been asked for in
// `quiet` ms and the fonts are in; then two frames for what follows a move.
// The time it took in ms, or -1 if it never settled within `max`.
// VISUAL_SETTLE_MS raises the limit on a slow machine (the GitHub runner
// draws four 2x pages at once in software).
export const SETTLE_MS = +(process.env.VISUAL_SETTLE_MS || 45000);
export async function settle(page, { quiet = 600, max = SETTLE_MS } = {}) {
  const t0 = Date.now();
  let ms = -1;
  while (Date.now() - t0 < max) {
    const still = await page.evaluate(() => { const m = window.__nvrMap(); return !!m && m.loaded() && !m.isMoving() && m.areTilesLoaded() && document.fonts.status === 'loaded'; });
    if (still && page.quiet() >= quiet) { ms = Date.now() - t0; break; }
    await page.waitForTimeout(100);
  }
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.waitForTimeout(250);
  return ms;
}

// ---------- the High tier's extras ----------
// The pictures the High tier adds after the first view, each loaded and
// faded in on its own time: the sharp satellite copy (imagery.js), the depth
// shading (depth.js), the crisp shoreline (shore.js) and the sculpted
// seafloor (seafloor.js). Each is done when it is shown, has failed, or is
// off because this visit does not want it (Standard, ?fx=-flag, save-data, a
// step down, a 1x screen for the sharp copy). An extra this page does not
// have (an older working tree) counts as done.
export const HIGH_EXTRAS = ['imagery', 'depth', 'shore', 'seafloor'];
const HIGH_DONE = () => {
  const q = window.nvrQuality, i = q?.imagery?.(), d = q?.depth?.(), s = q?.shore?.(), f = q?.seafloor?.();
  const g = s ? Object.values(s.groups || {}) : [];
  const done = {
    imagery: !i || (i.wantHd ? i.hd === 'shown' : i.hd === 'off'),
    depth: !d || (d.want ? d.state === 'shown' || d.state === 'failed' : d.state === 'off'),
    // A group whose shore file failed leaves `groups` (its fill comes back
    // whole) and is listed in `failed`: done too, once nothing is left adding.
    shore: !s || (s.want ? s.settled && g.every(x => /^shown/.test(x)) && (g.length > 0 || (s.failed || []).length > 0) : g.length === 0),
    seafloor: !f || (f.want ? f.state === 'shown' || f.state === 'failed' : f.state === 'off'),
  };
  return { done, states: { imagery: i?.hd ?? null, depth: d?.state ?? null, shore: s ? (s.settled ? g.join(',') || 'none' : 'unsettled') : null, seafloor: f?.state ?? null } };
};
// Each extra's state now: { done: { imagery: true, ... }, states: { imagery: 'shown', ... } }.
export const highState = page => page.evaluate(HIGH_DONE);
// Until every extra is done and the map is still again (settle), so a
// picture of the map is not taken in the middle of a fade-in. The time it
// took in ms, or -1 if an extra was not done within `max` (page.highPending
// then names it and its state).
export async function highSettled(page, { max = SETTLE_MS, quiet = 600 } = {}) {
  const t0 = Date.now();
  page.highPending = [];
  while (true) {
    const { done, states } = await page.evaluate(HIGH_DONE);
    page.highPending = Object.keys(done).filter(k => !done[k]).map(k => `${k} ${states[k]}`);
    if (!page.highPending.length) break;
    if (Date.now() - t0 >= max) return -1;
    await page.waitForTimeout(100);
  }
  const left = Math.max(1000, max - (Date.now() - t0));
  return (await settle(page, { quiet, max: left })) < 0 ? -1 : Date.now() - t0;
}

// The page's own ways to the views, layers and backgrounds.
export async function goView(page, view, first) {
  const v = view.center ? view : { center: [first.lng, first.lat], zoom: first.zoom };
  await page.evaluate(([c, z]) => window.nvrJump(c, z), [v.center, v.zoom]);
}
export const tick = (page, sel) => page.evaluate(s => document.querySelector(s).click(), sel);
// One moving layer at a time: ticking one unticks the others (map.js setLayer).
export async function setState(page, state) {
  if (state.layer) return tick(page, `#layer-list input[data-layer="${state.layer}"]`);
  const on = await page.$$eval('#layer-list input[data-layer^="fc-"]:checked', e => e.map(x => x.dataset.layer));
  for (const id of on) await tick(page, `#layer-list input[data-layer="${id}"]`);
}
export const setBase = (page, base) => tick(page, `#layer-list input[data-base][value="${base}"]`);

// ---------- where the interface is ----------
// Interface: every element drawn over or around the map, outside the map's
// own canvas. Left out, with the reason, are the things drawn at a place on
// the map that move with it:
export const EXCLUDED = [
  ['.maplibregl-canvas-container', 'the map canvas and every maplibregl.Marker in it: the stations\' and predictions\' reading labels (map.js renderMarkers, slid sideways by declutter), the gold ring at a tapped point and at an open point\'s table (map.js showTapCard, syncPointMark) and the locate control\'s position dot'],
  ['#fc-bubbles > *', 'the forecast numbers on the map: placed at map.project of a buoy or grid square (forecast.js placeBubbles); the #fc-bubbles box itself is kept'],
  ['.maplibregl-popup', 'MapLibre popups (a restricted area, the forecast at a tapped point on a wide screen): anchored at the tapped point (map.js tap)'],
  ['#fc-tap', 'the forecast card of a tapped point: its top or bottom is set from map.project of that point (map.js placeTapCard); hidden in every state measured here'],
];
export async function uiBoxes(page) {
  return page.evaluate(skip => {
    const out = {}, W = innerWidth, H = innerHeight;
    const step = e => { const p = e.parentElement, c = e.classList[0]; const same = [...p.children].filter(x => x.tagName === e.tagName && x.classList[0] === c); return `${e.tagName.toLowerCase()}${c ? '.' + c : ''}:${same.indexOf(e)}`; };
    const key = e => { const parts = []; for (; e && e !== document.body; e = e.parentElement) { if (e.id) { parts.unshift('#' + e.id); break; } parts.unshift(step(e)); } return parts.join('>'); };
    for (const el of document.body.querySelectorAll('*')) {
      if (/^(SCRIPT|STYLE|LINK|META|TEMPLATE|NOSCRIPT|BR|CANVAS)$/.test(el.tagName) || el.closest(skip)) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0 || r.right <= 0 || r.bottom <= 0 || r.left >= W || r.top >= H) continue;
      if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      out[key(el)] = [r.x, r.y, r.width, r.height].map(v => Math.round(v * 100) / 100);
    }
    return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
  }, EXCLUDED.map(e => e[0]).join(', '));
}

// ---------- the map's style ----------
// As MapLibre reports it (map.getStyle()), with the drawing order that
// includes the page's own drawn layers (the heat, the forecast colour),
// which getStyle leaves out. Made comparable: keys in order, the local
// server's address as <site>, inline data and data: URLs as a SHA-256 of their content.
const LAYER_KEYS = ['id', 'type', 'source', 'source-layer', 'filter', 'layout', 'paint', 'minzoom', 'maxzoom'];
const sha = v => crypto.createHash('sha256').update(v).digest('hex').slice(0, 16);
const sorted = v => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted(v[k])])) : v);
// Also kept, for what the style itself does not show (the visual harness's
// check, 19 Dec 2026): the map's options that limit where it can go and how
// it can be turned; the CSS on the map's canvas and its containers (a filter
// there would recolour everything); the images the style can draw; and a
// SHA-256 of every file of this site that the style loads (the water's fill
// picture, the charts' tiles), so a changed file shows as a changed style.
export async function mapStyle(page) {
  const { style, order, camera, origin, options, css, images } = await page.evaluate(() => {
    const m = window.__nvrMap(), b = m.getMaxBounds();
    const look = el => { const c = getComputedStyle(el); return Object.fromEntries(['filter', 'opacity', 'transform', 'mix-blend-mode', 'image-rendering', 'background-color'].map(k => [k, c.getPropertyValue(k)])); };
    const canvas = m.getCanvas();
    return {
      style: m.getStyle(), order: window.nvrDrawOrder(), origin: location.origin,
      camera: { pitch: m.getPitch(), bearing: m.getBearing(), maxPitch: m.getMaxPitch() },
      options: { minZoom: m.getMinZoom(), maxZoom: m.getMaxZoom(), maxBounds: b ? b.toArray() : null, renderWorldCopies: m.getRenderWorldCopies(), dragRotate: m.dragRotate.isEnabled(), touchPitch: m.touchPitch.isEnabled(), pixelRatioPerDevicePixel: m.getPixelRatio() / devicePixelRatio },
      css: { canvas: look(canvas), container: look(canvas.parentElement), map: look(m.getContainer()) },
      images: m.listImages().filter(id => !id.startsWith('maplibre')).sort(),
    };
  });
  const clean = v => (typeof v === 'string' ? (v.startsWith('data:') ? `<data url ${sha(v)}>` : v.split(origin).join('<site>')) : Array.isArray(v) ? v.map(clean) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)])) : v);
  const { sources = {}, layers = [], ...top } = style;
  const src = Object.fromEntries(Object.entries(sources).map(([id, s]) => [id, { ...s, ...(s.type === 'geojson' && typeof s.data !== 'string' ? { data: `<inline data ${sha(JSON.stringify(sorted(s.data)))}>` } : {}) }]));
  const lay = layers.map(l => Object.fromEntries(LAYER_KEYS.filter(k => k in l).map(k => [k, l[k]])));
  const files = await siteFiles(page, { sources, sprite: style.sprite }, origin);
  return sorted(clean({ ...top, sources: src, layers: lay, drawOrder: order, camera, options, css, images, files }));
}
// SHA-256 (first 16 hex digits) of each of this site's files a style loads, by path.
async function siteFiles(page, refs, origin) {
  const urls = new Set();
  const walk = v => { if (typeof v === 'string') { const u = v.replace(/^pmtiles:\/\//, ''); if (u.startsWith(origin + '/') && !/[{}]/.test(u)) urls.add(u.split(/[?#]/)[0]); } else if (v && typeof v === 'object') Object.values(v).forEach(walk); };
  walk(refs);
  return page.evaluate(async list => {
    const out = {};
    for (const u of list.sort()) {
      const r = await fetch(u); if (!r.ok) { out[new URL(u).pathname] = `HTTP ${r.status}`; continue; }
      const h = new Uint8Array(await crypto.subtle.digest('SHA-256', await r.arrayBuffer()));
      out[new URL(u).pathname] = [...h.slice(0, 8)].map(x => x.toString(16).padStart(2, '0')).join('');
    }
    return out;
  }, [...urls]);
}

// ---------- what the baselines and the tests read ----------
// Every view in every state, as { 'whole/heat': boxes, ... }. One context
// per state, the four at once; the page opens without the waves (?waves=0),
// the state's layer is ticked in Layers and the views are visited with the
// page's own jump. A fresh load at each view and state (the view and layers
// kept on the phone) gave the same boxes on 19 Dec 2026, so one load per
// state is enough. `onView` (optional) runs at each view, e.g. a screenshot.
export async function collectBoxes(browser, url, { dpr = 3, query = '', views = VIEWS, onView = null, ctxOptions = {} } = {}) {
  const out = {}, errors = [];
  await Promise.all(STATES.map(async st => {
    const ctx = await phoneContext(browser, { dpr, ...ctxOptions });
    try {
      const page = await openMap(ctx, `${url}/map/?${query ? query + '&' : ''}waves=0&tour=0`);
      const first = await page.evaluate(() => window.nvrView());
      await setState(page, st);
      for (const v of views) {
        await goView(page, v, first);
        if (await settle(page) < 0) errors.push(`${st.name}, ${v.name}: the map was not still within ${SETTLE_MS / 1000} s`);
        out[`${v.id}/${st.id}`] = await uiBoxes(page);
        await onView?.(page, v, st);
      }
      errors.push(...page.errors.map(e => `${st.name}: ${e}`));
    } finally { await ctx.close(); }
  }));
  return { boxes: Object.fromEntries(views.flatMap(v => STATES.map(s => [`${v.id}/${s.id}`, out[`${v.id}/${s.id}`]]))), errors };
}
// The style at the whole-Bay view for each background, chosen in Layers as
// a visitor would (the same as a load with that background kept, 19 Dec 2026).
export async function collectStyles(browser, url, { dpr = 3, query = 'quality=standard' } = {}) {
  const ctx = await phoneContext(browser, { dpr }), styles = {};
  try {
    const page = await openMap(ctx, `${url}/map/?${query ? query + '&' : ''}waves=0&tour=0`);
    const errors = [];
    for (const b of BASES) { await setBase(page, b.id); if (await settle(page) < 0) errors.push(`${b.name}: the map was not still within ${SETTLE_MS / 1000} s`); styles[b.id] = await mapStyle(page); }
    return { styles, errors: [...errors, ...page.errors] };
  } finally { await ctx.close(); }
}
