// Measures the Hot Map on a phone: screenshots with where the interface is,
// frame rates, where the main thread's time goes while panning, and the
// first load's timings and bytes. To compare two working trees, run it on
// each with the same options and compare the results.json files.
//
//   node tools/visual/measure.mjs --out <dir> [--root <worktree>]
//     [--mode shots,fps,profile,load] [--query quality=high]
//     [--snap <dir>] [--tiles stub|net|<cache dir>] [--latency ms] [--offline]
//     [--views whole,tangier] [--states heat,wind] [--dpr 2,3] [--cpu 1,4]
//     [--runs 3] [--hold 1] [--h2] [--seafloor stub|<dir>]
//
// The data is the visual tests' (tools/visual/page.mjs) unless --snap names
// a frozen copy of a live update (server.mjs). The imagery is the stand-in
// unless --tiles names a cache folder (real USGS tiles) or 'net'. This
// machine draws with software graphics, so frame rates are only for
// comparing two runs here, never a phone's own numbers.
//
// On High, every picture is taken once the tier's extras (the sharp copy,
// the depth, the shoreline, the seafloor) are in (page.mjs highSettled).
// The seafloor's files are counted on their own ('seafloor' in the bytes):
// they come after the first view. --seafloor serves a folder shaped like
// site/map/seafloor/ in its place (a build's staged out/ folder, or 'stub'
// for the test stub), to measure the seafloor before it is published; with
// --query quality=high&fx=-seafloor the same run without it.
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { REPO, AT, VIEWS, STATES, phoneContext, openMap, settle, highSettled, goView, setState, serveFixtures, collectBoxes, launchChromium, SEAFLOOR_FIXTURES } from './page.mjs';
import { startServer } from './server.mjs';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = createRequire(process.cwd() + '/')('playwright')); }
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const list = (k, d) => arg(k, d).split(',');
if (!arg('out')) { console.error('Usage: node tools/visual/measure.mjs --out <dir> [options]; see the top of this file.'); process.exit(2); }
const OUT = path.resolve(arg('out')), ROOT = path.resolve(arg('root', REPO));
const MODES = list('mode', 'shots'), QUERY = arg('query', ''), RUNS = +arg('runs', 3), HOLD = arg('hold', '1') === '1';
const DPRS = list('dpr', '2,3').map(Number), CPUS = list('cpu', '1,4').map(Number), AT_ = arg('at', AT);
const VIEW_LIST = VIEWS.filter(v => !arg('views') || list('views').includes(v.id));
const STATE_LIST = STATES.filter(s => !arg('states') || list('states').includes(s.id));
const T = arg('tiles', 'stub');
const TILES = T === 'stub' || T === 'net' ? { mode: T, latency: +arg('latency', 0) } : { mode: 'cache', dir: T, latency: +arg('latency', 0), offline: process.argv.includes('--offline') };
fs.mkdirSync(OUT, { recursive: true });

const sleep = ms => new Promise(r => setTimeout(r, ms));
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null; };
const r1 = x => (x == null ? null : Math.round(x * 10) / 10);
const q = extra => `?${[QUERY, extra].filter(Boolean).join('&')}`;

const H2 = process.argv.includes('--h2');
// The seafloor's files from a folder in place of site/map/seafloor/ ('stub': the test stub).
const SEAFLOOR = arg('seafloor') ? (arg('seafloor') === 'stub' ? path.join(SEAFLOOR_FIXTURES, 'seafloor-stub') : path.resolve(arg('seafloor'))) : null;
if (SEAFLOOR && !fs.existsSync(path.join(SEAFLOOR, 'seafloor.json'))) { console.error(`--seafloor: no seafloor.json in ${SEAFLOOR}`); process.exit(2); }
const browser = await launchChromium(chromium, { args: ['--ignore-gpu-blocklist', ...(H2 ? ['--ignore-certificate-errors'] : [])] });
const srv = arg('snap') ? await startServer({ root: ROOT, snap: path.resolve(arg('snap')), h2: H2, overlays: SEAFLOOR ? [{ prefix: '/map/seafloor/', dir: SEAFLOOR }] : [] }) : await serveFixtures(ROOT, { h2: H2, seafloor: SEAFLOOR });
const meta = { root: ROOT, git: null, query: QUERY, data: arg('snap') || 'tests/fixtures/visual-2026-12-19', seafloor: SEAFLOOR, tiles: TILES, at: AT_, chromium: browser.version(), gl: null };
try { meta.git = execSync('git rev-parse --short HEAD && git status --porcelain -- site | wc -l', { cwd: ROOT }).toString().trim().replace('\n', ' site-files-changed:'); } catch { /* not git */ }

// Frames and long tasks as the page sees them, and when the top spots and the map are in.
const RECORDER = () => {
  window.__marks = {};
  const mark = () => { const m = window.__marks, n = performance.now();
    if (!m.topSpots && document.querySelector('#top li')) m.topSpots = n;
    if (!m.mapReady && document.body?.dataset.mapReady) m.mapReady = n; };
  new MutationObserver(mark).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-map-ready'] });
  const rec = window.__rec = { on: false, t: [], lt: [], run: 0 };
  try { new PerformanceObserver(l => { if (rec.on) for (const e of l.getEntries()) rec.lt.push(e.duration); }).observe({ type: 'longtask' }); } catch { /* none */ }
  // One loop per recording: a stop then a start within a frame would otherwise
  // leave the old loop running beside the new one, counting every frame twice.
  window.__recStart = () => { const run = ++rec.run; rec.on = true; rec.t = []; rec.lt = []; const loop = ts => { if (!rec.on || run !== rec.run) return; rec.t.push(ts); requestAnimationFrame(loop); }; requestAnimationFrame(loop); };
  window.__recStop = () => { rec.on = false; return { t: rec.t, lt: rec.lt }; };
};
// Frame rates need the page's own animation frames: only Date is moved (clock 'shim').
async function context(dpr, store = {}) { const ctx = await phoneContext(browser, { dpr, clock: 'shim', at: AT_, tiles: TILES, store }); await ctx.addInitScript(RECORDER); return ctx; }
const glInfo = page => page.evaluate(() => { const c = document.createElement('canvas').getContext('webgl'); const d = c?.getExtension('WEBGL_debug_renderer_info'); return c ? { renderer: d ? c.getParameter(d.UNMASKED_RENDERER_WEBGL) : c.getParameter(c.RENDERER), maxTex: c.getParameter(c.MAX_TEXTURE_SIZE) } : null; });

// ---------- screenshots and where the interface is (as the tests open the page) ----------
async function shots() {
  const res = [];
  for (const dpr of DPRS) {
    const { boxes, errors } = await collectBoxes(browser, srv.url, { dpr, query: QUERY, views: VIEW_LIST, ctxOptions: { tiles: TILES, at: AT_ }, onView: async (page, v, st) => {
      const file = `shot-${v.id}-${st.id}-${dpr}x.png`;
      // On High, the sharp copy of the picture, the depth, the shoreline and
      // the seafloor are added after the first view, each faded in once its
      // tiles are in: wait for them all.
      if (await highSettled(page, { max: 60000 }) < 0) console.error(`${file}: not in after 60 s: ${page.highPending.join(', ')}`);
      await page.screenshot({ path: path.join(OUT, file), timeout: 180000 });
      meta.gl ??= await glInfo(page);
      res.push({ view: v.id, state: st.id, dpr, file, ...(await page.evaluate(() => ({ view: window.nvrView(), fc: window.nvrForecastStats?.get() ?? null, seafloor: window.nvrQuality?.seafloor?.() ?? null }))) });
      console.log('shot', file);
    } });
    for (const [k, b] of Object.entries(boxes)) { const [v, s] = k.split('/'); fs.writeFileSync(path.join(OUT, `ui-${v}-${s}-${dpr}x.json`), JSON.stringify(b)); }
    if (errors.length) res.push({ dpr, errors });
  }
  return res;
}

// ---------- frame rate: the layer running with the map still, then a finger panning ----------
async function touchDrag(cdp, x0, y0, dx, dy, ms) {
  const steps = Math.max(2, Math.round(ms / 16));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0 }] });
  for (let i = 1; i <= steps; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + (dx * i) / steps, y: y0 + (dy * i) / steps }] }); await sleep(16); }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
async function pan(cdp) { for (const [dx, dy] of [[-220, 0], [220, 0], [0, -220], [0, 220]]) { await touchDrag(cdp, 195, 430, dx, dy, 700); await sleep(300); } await sleep(400); }
const frameStats = ({ t, lt }) => {
  const d = t.slice(1).map((x, i) => x - t[i]), span = t.length > 1 ? t[t.length - 1] - t[0] : 0;
  return { frames: t.length, fps: span ? r1(((t.length - 1) * 1000) / span) : 0, p50: r1(pct(d, 0.5)), p95: r1(pct(d, 0.95)), max: r1(Math.max(0, ...d)), over33: d.length ? r1((100 * d.filter(x => x > 33.4).length) / d.length) : 0, longTasks: lt.length, longTaskMs: Math.round(lt.reduce((a, b) => a + b, 0)) };
};
// Bay Bridge at zoom 11: water, land, spots and stations together.
async function busyView(dpr, st) {
  const ctx = await context(dpr), page = await openMap(ctx, `${srv.url}/map/${q('waves=0&tour=0')}`, { hold: HOLD });
  await setState(page, st); await page.evaluate(() => window.nvrJump([-76.385, 38.99], 11)); await settle(page, { quiet: 1500 });
  // The High tier's extras in (the seafloor fades in after the first view), so frames are counted on the whole picture.
  if (await highSettled(page, { quiet: 1500 }) < 0) console.error(`fps: not in: ${page.highPending.join(', ')}`);
  await sleep(1500);
  return { ctx, page, cdp: await ctx.newCDPSession(page) };
}
async function fps() {
  const res = [];
  for (const cpu of CPUS) for (const dpr of DPRS) for (const st of STATE_LIST) for (let run = 0; run < RUNS; run++) {
    const { ctx, page, cdp } = await busyView(dpr, st);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
    await page.evaluate(() => window.nvrForecastStats?.reset?.());
    await page.evaluate(() => window.__recStart()); await sleep(5000);
    const idle = frameStats(await page.evaluate(() => window.__recStop()));
    await page.evaluate(() => window.__recStart()); await pan(cdp);
    const moving = frameStats(await page.evaluate(() => window.__recStop()));
    res.push({ cpu, dpr, hold: HOLD, state: st.id, run, idle, pan: moving, fc: await page.evaluate(() => window.nvrForecastStats?.get() ?? null), errors: page.errors.slice(0, 5) });
    console.log('fps', `cpu${cpu}`, `${dpr}x`, st.id, run, 'idle', idle.fps, 'pan', moving.fps, 'p95', moving.p95);
    await ctx.close();
  }
  return res;
}

// ---------- where the main thread's time goes while panning (4x slower CPU, 3x) ----------
async function profile() {
  const res = [];
  for (const st of STATES.slice(0, 2)) {
    const { ctx, page, cdp } = await busyView(3, st);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 }); await cdp.send('Profiler.start');
    await pan(cdp); await sleep(1100);
    const { profile: P } = await cdp.send('Profiler.stop');
    fs.writeFileSync(path.join(OUT, `profile-pan-${st.id}.cpuprofile`), JSON.stringify(P));
    // Self time by function, and time including what it calls for the page's own files.
    const byId = new Map(P.nodes.map(n => [n.id, n])), parent = new Map(), self = new Map(), incl = new Map();
    for (const n of P.nodes) for (const c of n.children || []) parent.set(c, n.id);
    const name = (f, line) => `${f.functionName || '(anon)'} ${f.url.split('/').pop()}${line ? `:${f.lineNumber + 1}` : ''}`;
    let total = 0;
    P.samples.forEach((id, i) => {
      const ms = (P.timeDeltas[i] || 0) / 1000; total += ms;
      const k = name(byId.get(id).callFrame, true); self.set(k, (self.get(k) || 0) + ms);
      const seen = new Set(); for (let n = id; n != null; n = parent.get(n)) { const kk = name(byId.get(n).callFrame); if (!seen.has(kk)) { seen.add(kk); incl.set(kk, (incl.get(kk) || 0) + ms); } }
    });
    const top = m => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => [k, Math.round(v)]);
    res.push({ state: st.id, totalMs: Math.round(total), selfTop: top(self), ourInclusive: top(new Map([...incl].filter(([k]) => /\b(map|fcgl|hotgl|forecast|watermask|quality)\.js$/.test(k)))) });
    console.log('profile', st.id, Math.round(total), 'ms sampled');
    await ctx.close();
  }
  return res;
}

// ---------- first load on a slow phone: timings and bytes ----------
// Network profiles as Chrome DevTools defines them (request-level latency).
const NET = {
  '4g': { offline: false, latency: 165, downloadThroughput: (9e6 * 0.9) / 8, uploadThroughput: (1.5e6 * 0.9) / 8 },
  slow4g: { offline: false, latency: 562.5, downloadThroughput: (1.6e6 * 0.9) / 8, uploadThroughput: (750e3 * 0.9) / 8 },
};
// The seafloor's files (its list and archives under /map/seafloor/) on their own, not with the charts.
const kind = u => { try { const x = new URL(u); if (x.origin !== new URL(srv.url).origin) return x.hostname; return x.pathname.startsWith('/map/seafloor/') ? 'seafloor' : /\.pmtiles$/.test(x.pathname) ? 'charts' : /\/(data|ratings|rules|fc(-[a-z]+)?)\/|spots\.json/.test(x.pathname) ? 'data' : /\.(woff2|pbf)$/.test(x.pathname) ? 'fonts' : /\.png$/.test(x.pathname) ? 'pictures' : 'code'; } catch { return 'other'; } };
async function load() {
  const res = [];
  for (const net of Object.keys(NET)) for (const dpr of DPRS) for (let run = 0; run < RUNS; run++) {
    // The first visit's default: the Hot Map with the waves.
    const ctx = await context(dpr), page = await ctx.newPage();
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Network.enable'); await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Network.emulateNetworkConditions', NET[net]); await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    // Bytes as the network carried them (CDP); requests in flight as the page sees them.
    const urls = new Map(), bytes = {}, reqs = {}; let inflight = 0, last = Date.now();
    cdp.on('Network.requestWillBeSent', e => urls.set(e.requestId, e.request.url));
    cdp.on('Network.loadingFinished', e => { const u = urls.get(e.requestId); if (!/^https?:/.test(u || '')) return; const k = kind(u); bytes[k] = (bytes[k] || 0) + e.encodedDataLength; reqs[k] = (reqs[k] || 0) + 1; });
    page.on('request', () => { inflight++; last = Date.now(); });
    for (const ev of ['requestfinished', 'requestfailed']) page.on(ev, () => { inflight = Math.max(0, inflight - 1); last = Date.now(); });
    const t0 = Date.now();
    await page.goto(`${srv.url}/map/${q('tour=0')}`, { timeout: 120000 }); await page.waitForSelector('body[data-map-ready]', { timeout: 120000 });
    const ready = Date.now() - t0;
    let settled = null; while (Date.now() - t0 < 90000) { if (inflight === 0 && Date.now() - last >= 2000) { settled = last - t0; break; } await sleep(100); }
    const m = await page.evaluate(() => ({ ...window.__marks, fcp: performance.getEntriesByName('first-contentful-paint')[0]?.startTime, dcl: performance.getEntriesByType('navigation')[0]?.domContentLoadedEventEnd, seafloor: window.nvrQuality?.seafloor?.()?.state ?? null }));
    const total = Object.values(bytes).reduce((a, b) => a + b, 0);
    res.push({ net, dpr, run, fcp: Math.round(m.fcp), dcl: Math.round(m.dcl), topSpots: Math.round(m.topSpots), mapReady: Math.round(m.mapReady), nodeReady: ready, settled, kb: Math.round(total / 1024), kbBy: Object.fromEntries(Object.entries(bytes).map(([k, v]) => [k, Math.round(v / 1024)])), requestsBy: reqs, seafloor: m.seafloor, errors: errors.slice(0, 5) });
    console.log('load', net, `${dpr}x`, run, 'map ready', Math.round(m.mapReady), 'settled', settled, 'KB', Math.round(total / 1024), ...(bytes.seafloor ? ['seafloor KB', Math.round(bytes.seafloor / 1024), m.seafloor] : []));
    await ctx.close();
  }
  return res;
}

const result = { meta };
for (const [mode, fn] of Object.entries({ shots, fps, profile, load })) if (MODES.includes(mode)) result[mode] = await fn();
const file = path.join(OUT, 'results.json');
const prev = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
fs.writeFileSync(file, JSON.stringify({ ...prev, ...result, meta: { ...prev.meta, ...meta } }, null, 1));
await browser.close(); await srv.close();
console.log('Wrote', file);
