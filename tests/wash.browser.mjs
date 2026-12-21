// Stage 4 of the visual upgrade in a real browser (Chromium through
// Playwright, software graphics): the forecast wash on the High tier
// (site/map/fcgl.js, switch 'wash'). Its smooth value between the
// forecast's squares, its dither, its eased hour to hour blend and the
// fade-in after an hour with no picture; and the Standard way, kept as it
// was on Standard, on WebGL 1, with ?fx=-wash, and when the High way fails.
// Run: npm run test:wash (not part of `npm test`, which has no browser).
//
// Most tests draw the layer on a canvas of its own (the harness below):
// the layer is given made-up or frozen hours and a clock of its own, and
// each picture is read back exactly. The last ones use the whole page.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serveFixtures, phoneContext, openMap, settle, setState, STATES, REPO, launchChromium } from '../tools/visual/page.mjs';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = createRequire(process.cwd() + '/')('playwright')); }

const server = await serveFixtures(REPO);
const browser = await launchChromium(chromium);
after(async () => { await browser.close(); await server.close(); });

// ---------- the harness: fcgl.js's layer on a canvas of its own ----------
// Runs in the page. H.make() gives a layer drawn at a view, at a time of
// the test's choosing (performance.now is the harness's clock), with its
// picture read back (premultiplied RGBA, bottom row first).
function harness() {
  let T = 0;
  performance.now = () => T;
  const mods = Promise.all([import('/map/fcgl.js'), import('/map/watermask.js'), import('/map/forecast.js')]);
  const merX = lon => (lon + 180) / 360;
  const merY = lat => { const s = Math.sin(lat * Math.PI / 180); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); };
  let meta = null;
  // A frozen hour, read from its picture as forecast.js reads it.
  async function frame(name, k) {
    meta ||= await (await fetch('/map/fc/meta.json')).json();
    const bmp = await createImageBitmap(await (await fetch(`/map/fc/${name}/${String(k).padStart(2, '0')}.png`)).blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0);
    const px = g.getImageData(0, 0, bmp.width, bmp.height).data, n = bmp.width * bmp.height;
    const out = { w: bmp.width, h: bmp.height, k, name };
    meta.layers[name].channels.forEach((ch, ci) => { const a = new Float32Array(n); for (let i = 0; i < n; i++) { const b = px[i * 4 + ci]; a[i] = b === meta.missing ? NaN : b * ch.step + ch.offset; } out[ch.field] = a; });
    return out;
  }
  // The layer's settings, as forecast.js gives them.
  const DRAW = { wind: { field: 'wspd', floor: 8, mode: 'streaks' }, waves: { field: 'wave', floor: 1, mode: 'arrows' }, current: { field: 'cur', floor: 0.4, mode: 'streaks' } };
  async function cfgOf(name) {
    meta ||= await (await fetch('/map/fc/meta.json')).json();
    const { SCALES } = (await mods)[2], b = SCALES.breaks[name], vmax = b[b.length - 1] * 1.3;
    const stops = [b[0] / 2, ...b.slice(1).map((x, i) => (x + b[i]) / 2), b[b.length - 1] * 1.15];
    return { name, ...DRAW[name], vmax, colors: SCALES.wash, stops, alpha: SCALES.alpha, grid: meta.grid, stride: meta.layers[name].stride };
  }
  // A made-up hour: value(i, j) in the layer's units (NaN for none).
  function made(name, cfg, w, h, value, k = 0) { const a = new Float32Array(w * h); for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) a[j * w + i] = value(i, j); return { w, h, k, name, [cfg.field]: a }; }
  // All water: a white picture over the whole map. Or the map's own water.
  async function allWater() {
    const c = document.createElement('canvas'); c.width = 64; c.height = 64; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 64, 64);
    const { setWater, waterImage } = (await mods)[1];
    setWater({ src: c.toDataURL('image/png'), lon0: -80, lon1: -70, lat0: 30, lat1: 45 });
    const img = waterImage(); if (!img.complete || !img.naturalWidth) await new Promise(r => img.addEventListener('load', r, { once: true }));
  }
  async function realWater() {
    const { setWater, waterImage } = (await mods)[1];
    setWater({ src: 'water.png', lon0: -78.2, lon1: -75, lat0: 37.4, lat1: 40.1 });
    const img = waterImage(); if (!img.complete || !img.naturalWidth) await new Promise(r => img.addEventListener('load', r, { once: true }));
  }
  // The flow of a real hour, as forecast.js vectors() works it out, for the
  // streaks and arrows.
  function vectors(fr) {
    const g = meta.grid, d = g.step * meta.layers[fr.name].stride, n = fr.w * fr.h;
    const u = new Float32Array(n), v = new Float32Array(n), m = new Float32Array(n);
    const mag = fr[DRAW[fr.name].field], dir = fr.name === 'wind' ? fr.wdir : fr.name === 'waves' ? fr.wvdir : fr.curdir, turn = fr.name === 'current' ? 0 : 180;
    for (let i = 0; i < n; i++) {
      if (!(mag[i] >= 0) || Number.isNaN(dir[i])) { m[i] = NaN; continue; }
      const t = (dir[i] + turn) * Math.PI / 180, s = fr.name === 'waves' ? 1 : mag[i];
      u[i] = s * Math.sin(t); v[i] = s * Math.cos(t); m[i] = mag[i];
    }
    return (fr.vec = { u, v, m, w: fr.w, h: fr.h, lon0: g.lon0, lat1: g.lat1, d });
  }
  // kind: 'webgl2' or 'webgl'; fx: the 'wash' switch; marks and streaks:
  // those switches (off unless asked for, so the marks are drawn the
  // Standard way); reduced: reduced motion; broken: the High program does
  // not compile.
  async function make({ kind = 'webgl2', fx = true, marks = false, streaks = false, reduced = false, W = 390, Hh = 844, dpr = 1, broken = false } = {}) {
    const { createFcGl } = (await mods)[0];
    const cv = document.createElement('canvas'); cv.width = Math.round(W * dpr); cv.height = Math.round(Hh * dpr);
    cv.style.width = `${W}px`; cv.style.height = `${Hh}px`;
    const gl = cv.getContext(kind, { premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true, alpha: true });
    if (!gl) return null;
    if (broken) { const ss = gl.shaderSource.bind(gl); gl.shaderSource = (s, src) => ss(s, src.startsWith('#version 300 es') ? src.replace('void main', 'void broken') : src); }
    // asks: how many times the layer asked the map to draw; run: whether it may animate.
    const o = { reduced, fx, marks, streaks, asks: 0, run: false };
    // The map's view, for the streaks and arrows (only drawn when an hour comes with its flow).
    const ws = () => 512 * 2 ** view.zoom, lonAt = x => view.lon + (x - W / 2) / ws() * 360;
    const latAt = y => Math.atan(Math.sinh(Math.PI * (1 - 2 * (merY(view.lat) + (y - Hh / 2) / ws())))) * 180 / Math.PI;
    const map = { triggerRepaint() { o.asks++; }, getCanvas: () => cv, getCenter: () => (view ? { lng: view.lon, lat: view.lat } : { lng: 0, lat: 0 }), getZoom: () => (view ? view.zoom : 10),
      getBounds: () => (view ? { getWest: () => lonAt(0), getEast: () => lonAt(W), getNorth: () => latAt(0), getSouth: () => latAt(Hh) } : null) };
    const fc = createFcGl({ getMap: () => map, canRun: () => o.run, onSlow() {}, fx: n => (n === 'wash' && o.fx) || (n === 'marks' && o.marks) || (n === 'streaks' && o.streaks), reducedNow: () => o.reduced });
    fc.layer.onAdd(map, gl);
    let view = null;
    return {
      gl, fc, o, w: cv.width, h: cv.height, dpr,
      setView(lon, lat, zoom) { view = { lon, lat, zoom }; },
      get view() { return view; },
      draw(t) {
        T = t;
        const ws = 512 * 2 ** view.zoom, sx = ws * 2 / W, sy = -ws * 2 / Hh, cx = merX(view.lon), cy = merY(view.lat);
        const M = [sx, 0, 0, 0, 0, sy, 0, 0, 0, 0, 1, 0, -cx * sx, -cy * sy, 0, 1];
        gl.viewport(0, 0, cv.width, cv.height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
        fc.layer.render(gl, M);
        const px = new Uint8Array(cv.width * cv.height * 4); gl.readPixels(0, 0, cv.width, cv.height, gl.RGBA, gl.UNSIGNED_BYTE, px);
        return px;
      },
      // Screen position (device px, top row first) of a longitude and latitude.
      px(lon, lat) { const ws = 512 * 2 ** view.zoom * dpr; return [cv.width / 2 + (merX(lon) - merX(view.lon)) * ws, cv.height / 2 + (merY(lat) - merY(view.lat)) * ws]; },
    };
  }
  // Largest difference in any channel, and its mean, over pixels where either picture has colour.
  function diff(p, q) { let m = 0, s = 0, n = 0; for (let i = 0; i < p.length; i += 4) { if (!(p[i + 3] || q[i + 3])) continue; const d = Math.max(Math.abs(p[i] - q[i]), Math.abs(p[i + 1] - q[i + 1]), Math.abs(p[i + 2] - q[i + 2]), Math.abs(p[i + 3] - q[i + 3])); m = Math.max(m, d); s += d; n++; } return { max: m, mean: n ? s / n : 0, n }; }
  const setT = t => { T = t; };
  window.H = { mods, frame, cfgOf, made, make, allWater, realWater, vectors, merX, merY, diff, setT };
}

const hctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
const hp = await hctx.newPage();
hp.errors = []; hp.on('pageerror', e => hp.errors.push(e.message));
// Any page under /map/ will do (this one is the server's "not found"): the modules load from there.
await hp.goto(`${server.url}/map/wash-harness`);
await hp.addScriptTag({ content: `(${harness})()` });
await hp.evaluate(() => window.H.mods);
const run = (fn, arg) => hp.evaluate(fn, arg);

// ---------- the High way's picture ----------

test('High: between squares the value never leaves the range of its four squares, read back through the colour scale', async t => {
  const r = await run(async () => {
    const { washCompose, washAt } = (await H.mods)[0];
    await H.allWater();
    const cfg = await H.cfgOf('wind'), g = cfg.grid, d = g.step * cfg.stride, w = 59, h = 61, n = w * h;
    // A rough field: random values, and one square in ten with none.
    let seed = 20261221; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const fr = H.made('wind', cfg, w, h, () => (rnd() < 0.1 ? NaN : rnd() * cfg.vmax * 0.95));
    const lon = g.lon0 + 29 * d, lat = g.lat1 - 30 * d, zoom = 10;
    const a = await H.make({ fx: true, W: 390, Hh: 400 });
    a.fc.setLayer(cfg); a.fc.setFrame(fr, null); a.setView(lon, lat, zoom);
    const px = a.draw(1000), used = a.fc.stats().wash;
    // The reference: the hour as the layer puts it in its picture, and the colour scale (fcgl.js buildLut).
    const c2 = washCompose([[fr, 1]], cfg.field, cfg.vmax, n, new Float32Array(2 * n));
    const f = { w, h, v: c2.filter((x, i) => i % 2 === 0), a: c2.filter((x, i) => i % 2 === 1) };
    const lut = new Uint8Array(256 * 3);
    for (let i = 0; i < 256; i++) {
      const v = i / 255 * cfg.vmax; let k = 0; while (k < cfg.stops.length - 1 && v > cfg.stops[k + 1]) k++;
      const A = cfg.colors[k], B = cfg.colors[Math.min(cfg.colors.length - 1, k + 1)];
      const t = k >= cfg.stops.length - 1 ? 1 : Math.max(0, Math.min(1, (v - cfg.stops[k]) / (cfg.stops[k + 1] - cfg.stops[k])));
      for (let c = 0; c < 3; c++) lut[i * 3 + c] = Math.round(A[c] + (B[c] - A[c]) * t);
    }
    const L = (pos, c) => { const i = Math.max(0, Math.min(255, Math.floor(pos))), j = Math.min(255, i + 1), t = Math.max(0, Math.min(1, pos - i)); return lut[i * 3 + c] + (lut[j * 3 + c] - lut[i * 3 + c]) * t; };
    // Each pixel's place in squares, through the layer's mesh (24 rows of equal latitude).
    const lonA = g.lon0 - d / 2, lonB = g.lon0 + (w - 0.5) * d, latA = g.lat1 + d / 2, latB = g.lat1 - (h - 0.5) * d;
    const rows = Array.from({ length: 25 }, (_, r) => H.merY(latA + (latB - latA) * r / 24));
    const ws = 512 * 2 ** zoom, xA = H.merX(lonA), xB = H.merX(lonB);
    let checked = 0, outside = 0, worst = 0, refMax = 0, refSum = 0, bare = 0;
    for (let Y = 0; Y < a.h; Y++) {
      const my = H.merY(lat) + (Y + 0.5 - a.h / 2) / ws;
      let r = 0; while (r < 23 && my > rows[r + 1]) r++;
      const y = (r + (my - rows[r]) / (rows[r + 1] - rows[r])) / 24 * h - 0.5;
      for (let X = 0; X < a.w; X++) {
        const x = (H.merX(lon) + (X + 0.5 - a.w / 2) / ws - xA) / (xB - xA) * w - 0.5;
        const i4 = ((a.h - 1 - Y) * a.w + X) * 4, A = px[i4 + 3], ref = washAt(f, x, y);
        if (A && (!ref || ref.w < 0.28)) bare++;
        if (A < 100 || !ref) continue;
        const i0 = Math.floor(x), j0 = Math.floor(y), vals = [];
        for (const [i, j] of [[i0, j0], [i0 + 1, j0], [i0, j0 + 1], [i0 + 1, j0 + 1]]) { const k = Math.max(0, Math.min(h - 1, j)) * w + Math.max(0, Math.min(w - 1, i)); if (f.a[k] > 0) vals.push(f.v[k]); }
        if (!vals.length) continue;
        const lo = Math.min(...vals) * 255, hi = Math.max(...vals) * 255, at = [lo, hi];
        for (let p = Math.ceil(lo); p < hi; p++) at.push(p);
        checked++;
        for (let c = 0; c < 3; c++) {
          const cs = at.map(p => L(p, c) * A / 255), out = px[i4 + c];
          const ex = Math.max(Math.min(...cs) - out, out - Math.max(...cs));
          if (ex > 1.5) outside++;
          worst = Math.max(worst, ex);
          const e = Math.abs(out - L(ref.v * 255, c) * A / 255); refMax = Math.max(refMax, e); refSum += e;
        }
      }
    }
    return { used, checked, outside, worst, refMax, refMean: refSum / (3 * checked), bare };
  });
  t.diagnostic(JSON.stringify(r));
  assert.equal(r.used, 'high', 'drawn the High way');
  assert.ok(r.checked > 50000, `enough pixels checked (${r.checked})`);
  assert.equal(r.outside, 0, `no pixel's colour is outside the colours of its four squares' values (worst by ${r.worst.toFixed(2)} levels)`);
  assert.equal(r.bare, 0, 'no colour where the reference sums show none');
  assert.ok(r.refMean < 1 && r.refMax < 8, `the picture follows the reference sums in fcgl.js (mean ${r.refMean.toFixed(2)}, most ${r.refMax.toFixed(1)} levels)`);
});

// A field of terraces (the forecast's values come in steps), and a slow
// ramp, across the wind grid; all water; one row of the picture measured.
async function profiles() {
  return run(async () => {
    await H.allWater();
    const cfg = await H.cfgOf('wind'), g = cfg.grid, d = g.step * cfg.stride, w = 59, h = 61;
    const W = 2000, Hh = 300, res = {};
    const lon = g.lon0 + 29 * d, lat = g.lat1 - 30 * d;
    // Each column's colour (the three channels added), averaged over the rows.
    const profile = (px, cw, ch) => { const p = new Float64Array(cw); for (let y = 20; y < ch - 20; y++) for (let x = 0; x < cw; x++) { const i = (y * cw + x) * 4; p[x] += px[i] + px[i + 1] + px[i + 2]; } return p.map(v => v / (ch - 40)); };
    for (const [label, fn] of [['terraces', i => 0.5 * Math.round(2 * (12 + 6 * Math.sin(i * 0.37) + 2 * Math.sin(i * 1.1)))], ['ramp', i => 4 + i * 0.25]]) {
      for (const fx of [false, true]) {
        const a = await H.make({ fx, W, Hh });
        a.fc.setLayer(cfg); a.fc.setFrame(H.made('wind', cfg, w, h, i => fn(i)), null);
        a.setView(lon, lat, label === 'ramp' ? 9.6 : 11);
        const px = a.draw(1000), p = profile(px, a.w, a.h), key = `${label}-${fx ? 'high' : 'std'}`;
        if (label === 'terraces') {
          // How sharply the colour bends at the squares' centres, and halfway between.
          const k = 12; let node = 0, mid = 0, nn = 0;
          for (let i = -40; i < 40; i++) {
            const X = Math.round(a.px(lon + i * d, lat)[0]), Xm = Math.round(a.px(lon + (i + 0.5) * d, lat)[0]);
            if (X - k < 0 || X + k >= a.w || Xm - k < 0 || Xm + k >= a.w) continue;
            const kink = x => Math.abs((p[x + k] - p[x]) - (p[x] - p[x - k])) / k;
            node += kink(X); mid += kink(Xm); nn++;
          }
          res[key] = { cell: a.px(lon + d, lat)[0] - a.px(lon, lat)[0], nodes: nn, node: node / nn, mid: mid / nn };
        } else {
          // Runs of one colour (green) along a row.
          const y = 150; let runs = 0, run = 1, longest = 1;
          for (let x = 1; x < a.w; x++) { const i = (y * a.w + x) * 4; if (px[i + 1] === px[i + 1 - 4]) run++; else { runs++; longest = Math.max(longest, run); run = 1; } }
          res[key] = { meanRun: a.w / (runs + 1), longest, profile: Array.from(p) };
        }
      }
    }
    const P = res['ramp-high'].profile, Q = res['ramp-std'].profile; let sd = 0; for (let x = 0; x < P.length; x++) sd += P[x] - Q[x];
    res.rampMean = sd / P.length;
    delete res['ramp-high'].profile; delete res['ramp-std'].profile;
    return res;
  });
}
const prof = profiles();

test('High: no grid squares: the colour does not bend at the forecast\'s squares, where the Standard way\'s does', async t => {
  const r = await prof;
  t.diagnostic(JSON.stringify({ std: r['terraces-std'], high: r['terraces-high'] }));
  const s = r['terraces-std'], h = r['terraces-high'];
  assert.ok(s.cell > 60 && s.nodes > 15, `squares big enough to measure (${s.cell.toFixed(0)} px, ${s.nodes})`);
  // The Standard way bends sharply at every square's centre: its value is straight between centres.
  assert.ok(s.node > 2.5 * s.mid, `the Standard way shows the squares (bend ${s.node.toFixed(3)} at centres, ${s.mid.toFixed(3)} between)`);
  assert.ok(h.node < 0.5 * s.node, `the High way bends far less at the centres (${h.node.toFixed(3)} against ${s.node.toFixed(3)})`);
  assert.ok(h.node < 2 * h.mid, `and about as much there as between them (${h.node.toFixed(3)} and ${h.mid.toFixed(3)})`);
});

test('High: less banding on a slow ramp, and the same colour on average', async t => {
  const r = await prof;
  t.diagnostic(JSON.stringify({ std: r['ramp-std'], high: r['ramp-high'], mean: r.rampMean }));
  const s = r['ramp-std'], h = r['ramp-high'];
  assert.ok(s.meanRun > 5, `the Standard way shows bands (runs of ${s.meanRun.toFixed(1)} px of one colour)`);
  assert.ok(h.meanRun < 0.5 * s.meanRun, `the High way's runs are far shorter (${h.meanRun.toFixed(1)} px against ${s.meanRun.toFixed(1)})`);
  assert.ok(Math.abs(r.rampMean) < 0.25, `the dither keeps the mean colour (difference ${r.rampMean.toFixed(3)} levels, three channels added)`);
});

// ---------- the blend ----------

// Current hours 1, 6 and 11 at the Bay Bridge, a new hour arriving mid-blend.
async function blendCase(opts, at) {
  return run(async ([opts, at]) => {
    await H.realWater();
    const cfg = await H.cfgOf('current'), fr = {};
    for (const k of [1, 6, 11]) fr[k] = await H.frame('current', k);
    const view = a => { a.setView(-76.385, 38.99, 10.5); return a; };
    const alone = async k => { const b = view(await H.make({ ...opts, Hh: 600 })); b.fc.setLayer(cfg); b.fc.setFrame(fr[k], null); return b.draw(0); };
    const a = view(await H.make({ ...opts, Hh: 600 }));
    a.fc.setLayer(cfg); H.setT(0); a.fc.setFrame(fr[1], null); a.draw(0); a.draw(600);
    H.setT(1000); a.fc.setFrame(fr[6], null);
    const mid = a.draw(1000 + at), midStats = a.fc.stats();
    H.setT(1000 + at); a.fc.setFrame(fr[11], null);
    const next = a.draw(1000 + at), nextStats = a.fc.stats();
    // Frames every 16 ms after it.
    let last = next, step = 0;
    for (let t = 1000 + at + 16; t <= 1000 + at + 500; t += 16) { const q = a.draw(t); step = Math.max(step, H.diff(last, q).max); last = q; }
    const endStats = a.fc.stats();
    return { jump: H.diff(mid, next), step, midStats, nextStats, endStats, end: H.diff(last, await alone(11)), vsFirst: H.diff(next, await alone(1)), vsSecond: H.diff(next, await alone(6)) };
  }, [opts, at]);
}

test('High: an hour picked mid-blend carries on from the picture on screen, with no jump', async t => {
  for (const at of [150, 250]) {
    const r = await blendCase({ fx: true }, at);
    t.diagnostic(`at ${at} ms: jump ${r.jump.max}, frame to frame ${r.step}, shares ${JSON.stringify(r.nextStats.washShares)}`);
    assert.equal(r.midStats.wash, 'high');
    assert.ok(r.midStats.mix > 0 && r.midStats.mix < 1, `mid-blend (mix ${r.midStats.mix})`);
    const sh = r.nextStats.washShares;
    assert.equal(sh.length, 3, `three hours on screen just after the change (${JSON.stringify(sh)})`);
    assert.ok(Math.abs(sh.reduce((x, y) => x + y[1], 0) - 1) < 1e-3, 'their shares add up to one');
    assert.ok(r.jump.max <= 2, `no jump when the hour changes at ${at} ms (most ${r.jump.max} levels)`);
    assert.ok(r.step <= 24, `no jump in the frames after it (most ${r.step} levels a frame)`);
    assert.equal(r.end.max, 0, 'within 420 ms the new hour alone, exactly as drawn on its own');
    assert.deepEqual(r.endStats.washShares, [[11, 1]]);
    assert.equal(r.endStats.washGoing, 0);
  }
});

test('Standard, and reduced motion on High: the hour picked mid-blend snaps as before', async t => {
  for (const opts of [{ fx: false }, { fx: true, reduced: true }]) {
    const label = opts.fx ? 'reduced motion on High' : 'Standard';
    // Past half way: the hour being blended to stays; before it: the hour blended from.
    const late = await blendCase(opts, 250), early = await blendCase(opts, 150);
    t.diagnostic(`${label}: snap ${late.jump.max} and ${early.jump.max}, frame to frame ${late.step}`);
    assert.equal(late.midStats.wash, opts.fx ? 'high' : 'standard', label);
    assert.ok(Math.abs(late.midStats.mix - 250 / 420) < 0.01, `${label}: the straight blend (mix ${late.midStats.mix})`);
    assert.equal(late.vsSecond.max, 0, `${label}: past half way, the picture snaps to the hour blended to`);
    assert.equal(early.vsFirst.max, 0, `${label}: before half way, it snaps back to the hour blended from`);
    assert.ok(late.jump.max > 20 && early.jump.max > 20, `${label}: the snap is still there (${late.jump.max}, ${early.jump.max} levels)`);
    assert.equal(late.end.max, 0, `${label}: then the new hour alone`);
    if (opts.reduced) assert.equal(late.nextStats.washGoing, 0, 'no hours kept for the High blend under reduced motion');
  }
});

test('High: after an hour with no picture the next fades in over 420 ms; at once on Standard and under reduced motion', async t => {
  const r = await run(async () => {
    await H.realWater();
    const cfg = await H.cfgOf('current'), f1 = await H.frame('current', 1), f2 = await H.frame('current', 2), out = {};
    const mean = p => { let s = 0; for (let i = 3; i < p.length; i += 4) s += p[i]; return s / (p.length / 4); };
    for (const [tag, opts] of [['high', { fx: true }], ['std', { fx: false }], ['reduced', { fx: true, reduced: true }]]) {
      const a = await H.make({ ...opts, Hh: 600 }); a.setView(-76.385, 38.99, 10.5);
      a.fc.setLayer(cfg); H.setT(0); a.fc.setFrame(f1, null); a.draw(0); const full1 = mean(a.draw(2000));
      // The bar moves to an hour with no picture (forecast.js show()), then to one with.
      H.setT(3000); a.fc.setLayer(cfg); a.fc.afterGap();
      H.setT(5000); a.fc.setFrame(f2, null);
      const s = [0, 105, 210, 315, 420, 600].map(t => mean(a.draw(5000 + t)));
      out[tag] = { full1, s, op: a.fc.stats().washOp };
      // A first picture after a layer is picked (no gap) does not fade.
      a.fc.setLayer(cfg); H.setT(7000); a.fc.setFrame(f2, null); out[tag].first = mean(a.draw(7000)) / s[5];
    }
    return out;
  });
  const h = r.high.s;
  t.diagnostic(JSON.stringify(r));
  assert.ok(h[0] < 0.01 * h[5], `High: nothing at first (${h[0].toFixed(2)} of ${h[5].toFixed(2)})`);
  for (let i = 1; i < h.length; i++) assert.ok(h[i] >= h[i - 1], 'High: it only grows');
  assert.ok(Math.abs(h[2] / h[5] - 0.5) < 0.05, `High: half way at 210 ms (${(h[2] / h[5]).toFixed(3)})`);
  assert.ok(Math.abs(h[4] - h[5]) < 0.01, 'High: in full by 420 ms');
  assert.equal(r.high.op, 1);
  assert.ok(Math.abs(r.high.first - 1) < 1e-6, 'High: a first picture after a layer is picked is drawn in full at once');
  for (const tag of ['std', 'reduced']) assert.ok(r[tag].s.every(x => Math.abs(x - r[tag].s[5]) < 1e-6), `${tag}: in full at once (${r[tag].s.map(x => x.toFixed(1)).join(', ')})`);
});

test('High: the blend and the fade-in ask for frames only while they run, and none while the page is hidden', async t => {
  const r = await run(async () => {
    await H.realWater();
    const cfg = await H.cfgOf('waves'), f1 = await H.frame('waves', 1), f6 = await H.frame('waves', 6), f2 = await H.frame('waves', 2), out = {};
    const wait = ms => new Promise(res => setTimeout(res, ms));
    let hidden = false; Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    for (const [tag, opts] of [['high', { fx: true }], ['std', { fx: false }]]) {
      const a = await H.make({ ...opts, Hh: 300 }); a.setView(-76.385, 38.99, 10.5);
      // Still arrows (as under reduced motion or after the slow-phone fallback): nothing moves by itself.
      a.o.run = true; a.fc.setStill(true);
      a.fc.setLayer(cfg); H.setT(0); a.fc.setFrame(f1, null); a.draw(0); a.draw(600);
      const asked = async ms => { const n = a.o.asks; await wait(ms); return a.o.asks - n; };
      const r = { still: await asked(300) };
      H.setT(1000); a.fc.setFrame(f6, null); a.draw(1100);
      r.blend = await asked(300);
      hidden = true; await asked(60); r.hidden = await asked(300); hidden = false; a.fc.kick();
      a.draw(1600); await asked(60);
      r.after = await asked(300);
      // The fade-in after an hour with no picture.
      H.setT(3000); a.fc.setLayer(cfg); a.fc.afterGap(); H.setT(4000); a.fc.setFrame(f2, null); a.draw(4000);
      r.fade = await asked(300);
      a.draw(4500); await asked(60);
      r.fadeAfter = await asked(300);
      a.fc.stop(); a.o.run = false;
      out[tag] = r;
    }
    delete document.hidden;
    return out;
  });
  t.diagnostic(JSON.stringify(r));
  for (const tag of ['high', 'std']) {
    const x = r[tag];
    assert.equal(x.still, 0, `${tag}: no frames asked for while nothing changes`);
    assert.ok(x.blend >= 3, `${tag}: frames asked for during the blend (${x.blend})`);
    assert.equal(x.hidden, 0, `${tag}: none while the page is hidden`);
    assert.equal(x.after, 0, `${tag}: none once the blend has ended`);
    assert.equal(x.fadeAfter, 0, `${tag}: none once the fade-in has ended`);
  }
  assert.ok(r.high.fade >= 3, `High: frames asked for during the fade-in (${r.high.fade})`);
  assert.equal(r.std.fade, 0, 'Standard: no fade-in, so no frames for it');
});

// ---------- the streaks and arrows over the High wash ----------

// A dragged time bar: a new hour every 100 ms, the layer drawn every 20 ms,
// the waves' arrows and the wind's streaks at the Bay Bridge. opts: the
// harness's switches.
async function dragCase(opts) {
  return run(async opts => {
    await H.realWater();
    const out = {};
    for (const name of ['waves', 'wind']) {
      const cfg = await H.cfgOf(name), fr = [];
      for (let k = 0; k <= 8; k++) { const f = await H.frame(name, k); H.vectors(f); fr.push(f); }
      const a = await H.make({ ...opts, marks: true, streaks: true, Hh: 600 });
      a.setView(-76.385, 38.99, 10.5);
      a.fc.setLayer(cfg); H.setT(0); a.fc.setFrame(fr[0], fr[0].vec); a.draw(0); a.draw(600);
      const rows = [];
      for (let i = 1; i <= 8; i++) {
        const t0 = 1000 + (i - 1) * 100;
        H.setT(t0); a.fc.setFrame(fr[i], fr[i].vec);
        for (let t = t0; t < t0 + 100; t += 20) {
          a.draw(t);
          const s = a.fc.stats();
          rows.push({ t: t - 1000, used: s.wash, path: s.path, wash: s.washShares, marks: s.marksHours, from: s.from, hour: s.hour, mix: s.mix, n: s.marks });
        }
      }
      out[name] = rows;
    }
    return out;
  }, opts);
}

test('High: through a fast run of hour changes the streaks and arrows follow the wash\'s hours, not the hour the run began on', async t => {
  const r = await dragCase({ fx: true });
  for (const name of ['waves', 'wind']) {
    const rows = r[name];
    t.diagnostic(`${name}: ${rows.filter((x, i) => i % 5 === 4).map(x => `${x.t} ms wash ${JSON.stringify(x.wash)} marks ${JSON.stringify(x.marks)}`).join('; ')}`);
    let two = 0;
    for (const x of rows) {
      assert.equal(x.used, 'high', `${name} at ${x.t} ms: the High wash`);
      assert.equal(x.path, name === 'wind' ? 'gpu' : 'cpu', `${name}: the High streaks, or the arrows`);
      assert.ok(x.n > 0, `${name} at ${x.t} ms: marks drawn`);
      const ks = new Set(x.wash.map(w => w[0]));
      // The newest hour is the wash's (and the bar's).
      assert.equal(x.marks.at(-1)[0], x.hour, `${name} at ${x.t} ms: the newest hour`);
      for (const [k] of x.marks) assert.ok(ks.has(k), `${name} at ${x.t} ms: hour ${k} is on the wash (${JSON.stringify(x.wash)})`);
      // Every hour going out with 3% or more of the wash is followed, and
      // each hour (the newest too) in proportion to its share of the wash;
      // one between 3% and 1.5% fades out of the marks as its share falls
      // (fcgl.js marksFrom).
      const olds = x.marks.slice(0, -1);
      const big = x.wash.slice(0, -1).filter(w => w[0] != null && w[1] > 0.031).map(w => w[0]);
      for (const k of big) assert.ok(olds.some(m => m[0] === k), `${name} at ${x.t} ms: hour ${k} is followed (${JSON.stringify(x.marks)})`);
      const washOf = k => x.wash.find(e => e[0] === k)[1];
      const eff = w => (w >= 0.03 ? w : w > 0.015 ? w * (w - 0.015) / 0.015 : 0);
      const tot = x.wash.at(-1)[1] + x.wash.slice(0, -1).reduce((a, w) => a + eff(w[1]), 0);
      for (const [k, sh] of [...olds, x.marks.at(-1)]) {
        const w = k === x.marks.at(-1)[0] ? x.wash.at(-1)[1] : eff(washOf(k));
        assert.ok(Math.abs(sh - w / tot) < 0.003 && (k === x.marks.at(-1)[0] || washOf(k) > 0.0149), `${name} at ${x.t} ms: hour ${k} at ${sh}, the wash's ${washOf(k)} (${w.toFixed(4)} in the marks) of ${tot.toFixed(4)}`);
      }
      if (x.marks.length > 1) two++;
      // Once the wash has let it go, the hour the run began on is gone from the marks too.
      if (x.t >= 540) assert.ok(!x.marks.some(m => m[0] === 0), `${name} at ${x.t} ms: hour 0 is no longer followed (${JSON.stringify(x.marks)})`);
    }
    assert.ok(two > rows.length / 2, `${name}: more than one hour followed through most of the run (${two} of ${rows.length})`);
    // The Standard blend, which the wash no longer follows on High, is still on the hour the run began on.
    assert.equal(rows.at(-1).from, 0, `${name}: the Standard blend's first hour`);
  }
});

test('the Standard wash on High (?fx=-wash): the streaks and arrows follow the Standard blend, as before', async () => {
  const r = await dragCase({ fx: false });
  for (const name of ['waves', 'wind']) {
    for (const x of r[name]) {
      assert.equal(x.used, 'standard');
      const want = x.from !== x.hour ? [[x.from, Math.round((1 - x.mix) * 1e4) / 1e4], [x.hour, Math.round(x.mix * 1e4) / 1e4]] : [[x.hour, 1]];
      assert.deepEqual(x.marks, want, `${name} at ${x.t} ms`);
    }
  }
});

test('High: after an hour with no picture the arrows fade in with the wash; at once with the Standard wash', async t => {
  const r = await run(async () => {
    await H.realWater();
    const cfg = await H.cfgOf('waves'), f1 = await H.frame('waves', 1), f2 = await H.frame('waves', 2), out = {};
    H.vectors(f1); H.vectors(f2);
    for (const [tag, opts] of [['high', { fx: true }], ['std', { fx: false }]]) {
      const a = await H.make({ ...opts, marks: true, Hh: 600 }); a.setView(-76.385, 38.99, 10.5);
      a.fc.setLayer(cfg); H.setT(0); a.fc.setFrame(f1, f1.vec); a.draw(0); a.draw(2000);
      // The bar moves to an hour with no picture (forecast.js show()), then to one with.
      H.setT(3000); a.fc.setLayer(cfg); a.fc.afterGap();
      H.setT(5000); a.fc.setFrame(f2, f2.vec);
      out[tag] = [0, 105, 210, 420, 600].map(dt => { a.draw(5000 + dt); const s = a.fc.stats(); return { op: s.washOp, n: s.marks }; });
    }
    return out;
  });
  t.diagnostic(JSON.stringify(r));
  assert.equal(r.high[0].op, 0);
  assert.equal(r.high[0].n, 0, 'High: no arrows over a wash not yet there');
  assert.ok(r.high[2].n > 0 && r.high[4].n > 0, 'High: then the arrows, with the wash');
  assert.ok(r.std.every(x => x.op === 1 && x.n > 0), 'Standard wash: the arrows at once, as before');
});

test('High: when an arrow fade ends, the layer asks for one more frame, and that frame draws the end of the fade', async t => {
  const r = await run(async () => {
    await H.realWater();
    const cfg = await H.cfgOf('waves'), f1 = await H.frame('waves', 1); H.vectors(f1);
    const wait = ms => new Promise(res => setTimeout(res, ms)), out = {};
    for (const [tag, opts] of [['high', { fx: true, marks: true }], ['std', { fx: false, marks: false }]]) {
      const a = await H.make({ ...opts, Hh: 600 }); a.setView(-76.385, 38.99, 10.5); a.o.run = true;
      // Moving wave arrows, then still (as after the slow-phone fallback): they fade over 400 ms.
      a.fc.setLayer(cfg); H.setT(0); a.fc.setFrame(f1, f1.vec); a.draw(0); a.draw(100);
      H.setT(1000); a.fc.setStill(true); a.draw(1100);
      const r = { mid: a.fc.stats().fading };
      await wait(150);
      // The time is up before another frame is drawn.
      let n = a.o.asks; H.setT(1450); await wait(200);
      r.last = a.o.asks - n; n = a.o.asks; await wait(300); r.after = a.o.asks - n;
      // The frame asked for (the map draws it).
      a.draw(1450); r.end = a.fc.stats().fading;
      // A zoom that changes the arrows' spacing: a 250 ms fade, then the same.
      a.setView(-76.385, 38.99, 11.5); a.draw(2000); r.zoom = a.fc.stats().fading;
      await wait(150);
      n = a.o.asks; H.setT(2300); await wait(200);
      r.zoomLast = a.o.asks - n; n = a.o.asks; await wait(300); r.zoomAfter = a.o.asks - n;
      a.draw(2300); r.zoomEnd = a.fc.stats().fading;
      a.fc.stop(); a.o.run = false;
      out[tag] = r;
    }
    return out;
  });
  t.diagnostic(JSON.stringify(r));
  const h = r.high;
  assert.ok(h.mid.still > 0 && h.mid.still < 1 && h.mid.from === 'waves', `High: mid-fade to still (${JSON.stringify(h.mid)})`);
  assert.equal(h.last, 1, 'High: one more frame asked for as the fade ends');
  assert.equal(h.after, 0, 'High: then none');
  assert.deepEqual(h.end, { spacing: 1, still: 1, from: null }, 'High: that frame draws the end');
  assert.ok(h.zoom.spacing < 1, `High: the spacing fades (${h.zoom.spacing})`);
  assert.equal(h.zoomLast, 1, 'High: one more frame as the spacing fade ends');
  assert.equal(h.zoomAfter, 0);
  assert.deepEqual(h.zoomEnd, { spacing: 1, still: 1, from: null });
  for (const k of ['last', 'after', 'zoomLast', 'zoomAfter']) assert.equal(r.std[k], 0, `Standard: no fades, no frames asked for (${k})`);
});

// ---------- the water clip ----------

const VIEWS = [['whole', -76.6, 38.765, 7.44], ['bay-bridge', -76.385, 38.99, 12.5], ['baltimore', -76.57, 39.255, 12.8], ['lower-potomac', -76.55, 38.12, 10.5], ['tangier', -75.93, 38.05, 10.5], ['close', -76.42, 38.98, 15.5]];

test('High: the wash never colours a pixel that the Standard way leaves bare, at every view, in every layer, at 2x', async t => {
  const r = await run(async VIEWS => {
    await H.realWater();
    const res = [];
    const std = await H.make({ fx: false, dpr: 2 }), hi = await H.make({ fx: true, dpr: 2 });
    for (const name of ['wind', 'waves', 'current']) {
      const cfg = await H.cfgOf(name), fr = await H.frame(name, 2);
      for (const a of [std, hi]) { a.fc.setLayer(cfg); a.fc.setFrame(fr, null); }
      for (const [id, lon, lat, z] of VIEWS) {
        std.setView(lon, lat, z); hi.setView(lon, lat, z);
        const p = std.draw(1000), q = hi.draw(1000);
        let bare = 0, both = 0;
        for (let i = 0; i < p.length; i += 4) {
          if (!p[i + 3] && !p[i] && !p[i + 1] && !p[i + 2]) { if (q[i] || q[i + 1] || q[i + 2] || q[i + 3]) bare++; } else if (q[i + 3]) both++;
        }
        res.push({ name, id, bare, both, used: hi.fc.stats().wash });
      }
    }
    return res;
  }, VIEWS);
  t.diagnostic(r.map(x => `${x.name}/${x.id} ${x.bare}/${x.both}`).join(', '));
  for (const x of r) {
    assert.equal(x.used, 'high', `${x.name}, ${x.id}: drawn the High way`);
    assert.equal(x.bare, 0, `${x.name}, ${x.id}: ${x.bare} pixels coloured where the Standard way has none`);
  }
  assert.ok(r.filter(x => x.both > 10000).length >= 15, 'the wash is on screen at most views');
});

test('High: mid-blend, colour only where one of the two hours has it', async () => {
  const r = await run(async () => {
    await H.realWater();
    const cfg = await H.cfgOf('current'), f1 = await H.frame('current', 1), f6 = await H.frame('current', 6);
    const one = async fr => { const a = await H.make({ fx: false, dpr: 2 }); a.setView(-76.55, 38.12, 10.5); a.fc.setLayer(cfg); a.fc.setFrame(fr, null); return a.draw(0); };
    const p1 = await one(f1), p6 = await one(f6);
    const a = await H.make({ fx: true, dpr: 2 }); a.setView(-76.55, 38.12, 10.5);
    a.fc.setLayer(cfg); H.setT(0); a.fc.setFrame(f1, null); a.draw(0); H.setT(1000); a.fc.setFrame(f6, null);
    let bare = 0;
    for (const t of [1050, 1210, 1370]) { const q = a.draw(t); for (let i = 3; i < q.length; i += 4) if (q[i] && !p1[i] && !p6[i]) bare++; }
    return { bare };
  });
  assert.equal(r.bare, 0);
});

// ---------- the Standard way stays where the High way cannot run ----------

test('WebGL 1, ?fx=-wash, or a High program that does not compile: the Standard way, drawn as before', async () => {
  const r = await run(async () => {
    await H.realWater();
    const cfg = await H.cfgOf('waves'), fr = await H.frame('waves', 2), out = {};
    const pic = async opts => {
      const a = await H.make({ ...opts, Hh: 600 }); if (!a) return null;
      a.setView(-76.385, 38.99, 10.5); a.fc.setLayer(cfg); a.fc.setFrame(fr, null);
      const px = a.draw(1000), st = a.fc.stats(); let n = 0; for (let i = 3; i < px.length; i += 4) if (px[i]) n++;
      return { px, wash: st.wash, ok: st.ok, n };
    };
    const ref = await pic({ fx: false }), ref1 = await pic({ kind: 'webgl', fx: false });
    for (const [tag, opts] of [['webgl1', { kind: 'webgl', fx: true }], ['off', { fx: false }], ['broken', { fx: true, broken: true }]]) {
      const p = await pic(opts);
      if (!p) { out[tag] = null; continue; }
      out[tag] = { wash: p.wash, ok: p.ok, n: p.n, same: H.diff(p.px, tag === 'webgl1' ? ref1.px : ref.px).max };
    }
    out.ref = ref.n;
    return out;
  });
  const warned = hp.errors.slice();
  assert.ok(r.webgl1, 'this browser has WebGL 1');
  for (const tag of ['webgl1', 'off', 'broken']) {
    assert.equal(r[tag].wash, 'standard', `${tag}: the Standard way`);
    assert.equal(r[tag].ok, true, `${tag}: the layer is still working`);
    assert.ok(r[tag].n > 10000, `${tag}: the wash is drawn (${r[tag].n} pixels)`);
    assert.equal(r[tag].same, 0, `${tag}: exactly as the Standard way draws it`);
  }
  assert.deepEqual(warned, []);
});

// ---------- the whole page ----------

const stats = page => page.evaluate(() => window.nvrForecastStats.get());
async function pageAt(query, { reduced = false } = {}) {
  const ctx = await phoneContext(browser, { dpr: 1, store: { 'nvr-hot-base': 'sat', 'nvr-hot-tour': 'done' } });
  if (reduced) await ctx.addInitScript(() => { const mm = window.matchMedia.bind(window); window.matchMedia = q => (/prefers-reduced-motion: *reduce/.test(q) ? { matches: true, media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : mm(q)); });
  const page = await openMap(ctx, `${server.url}/map/?${query}&waves=0&tour=0`);
  await settle(page);
  return { ctx, page };
}
// Waits until the layer shows an hour, and the map is still.
async function shown(page, layer) {
  await setState(page, STATES.find(s => s.layer === layer));
  await page.waitForFunction(() => window.nvrForecastStats.get().hour != null, null, { timeout: 60000 });
  await settle(page);
}
// The layer's stats every animation frame for ms, from the page itself.
const watch = (page, ms) => page.evaluate(ms => new Promise(res => {
  const out = [], t0 = performance.now();
  const step = () => { const s = window.nvrForecastStats.get(); out.push({ t: performance.now() - t0, frames: s.frames, hour: s.hour, mix: s.mix, shares: s.washShares, op: s.washOp, going: s.washGoing }); if (performance.now() - t0 < ms) requestAnimationFrame(step); else res(out); };
  requestAnimationFrame(step);
}), ms);

test('the page: High draws the wash the High way; Standard and ?fx=-wash the Standard way', async () => {
  const runs = await Promise.all(['quality=high', 'quality=high&fx=-wash', 'quality=standard'].map(async q => {
    const { ctx, page } = await pageAt(q);
    try { await shown(page, 'fc-current'); return { q, st: await stats(page), errors: page.errors }; } finally { await ctx.close(); }
  }));
  const want = { 'quality=high': 'high', 'quality=high&fx=-wash': 'standard', 'quality=standard': 'standard' };
  for (const { q, st, errors } of runs) {
    assert.equal(st.wash, want[q], `?${q}`);
    assert.equal(st.ok, true, `?${q}: the layer works`);
    assert.deepEqual(errors, [], `?${q}`);
  }
});

test('the page, High: an hour change blends, the shares adding up to one', async t => {
  const { ctx, page } = await pageAt('quality=high');
  try {
    await shown(page, 'fc-waves');
    const h0 = (await stats(page)).hour;
    const [rec] = await Promise.all([watch(page, 2000), page.click('#t-prev')]);
    const during = rec.filter(r => r.hour !== h0);
    assert.ok(during.length > 0, 'the hour changed');
    const mid = during.filter(r => r.shares && r.shares.length >= 2);
    t.diagnostic(`shares through the blend: ${JSON.stringify(mid.map(r => r.shares))}`);
    assert.ok(mid.length > 0, 'two hours on screen during the blend');
    for (const r of mid) assert.ok(Math.abs(r.shares.reduce((x, y) => x + y[1], 0) - 1) < 1e-3, 'their shares add up to one');
    assert.ok(during.some(r => r.mix > 0 && r.mix < 1), 'mix is between 0 and 1 during the blend');
    assert.equal(during.at(-1).going, 0, 'no hour left going out');
    assert.deepEqual(during.at(-1).shares, [[during.at(-1).hour, 1]], 'then the new hour alone');
    assert.deepEqual(page.errors, []);
  } finally { await ctx.close(); }
});

test('the page: after the hour with no current picture, the next fades in on High, and at once on Standard', async () => {
  const runs = await Promise.all(['quality=high', 'quality=standard'].map(async q => {
    const { ctx, page } = await pageAt(q);
    try {
      await shown(page, 'fc-current');
      // The bar opens on the last hour with a picture; the next has none.
      const last = (await stats(page)).hour;
      await page.click('#t-next');
      await page.waitForFunction(() => window.nvrForecastStats.get().hour == null, null, { timeout: 20000 });
      await page.waitForTimeout(300);
      const [rec] = await Promise.all([watch(page, 1200), page.click('#t-prev')]);
      return { q, last, rec: rec.filter(r => r.hour != null), errors: page.errors };
    } finally { await ctx.close(); }
  }));
  const [hi, std] = runs;
  assert.ok(hi.rec.length > 0 && std.rec.length > 0, 'the hour came back');
  assert.equal(hi.rec[0].hour, hi.last);
  assert.ok(hi.rec.some(r => r.op < 1), `High: the picture fades in (${hi.rec.map(r => r.op.toFixed(2)).join(', ')})`);
  assert.equal(hi.rec.at(-1).op, 1, 'High: in full at the end');
  assert.ok(std.rec.every(r => r.op === 1), 'Standard: in full at once');
  for (const r of runs) assert.deepEqual(r.errors, [], r.q);
});
