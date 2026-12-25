// Stage 4 of the visual upgrade in a real browser (Chromium through
// Playwright, software graphics): the marks (flag marks). On High the spot
// dots fade across the zooms where they used to pop, the forecast numbers
// and the station labels fade in and out; on Standard and under reduced
// motion each comes and goes exactly as before. Nothing moves or changes size.
// Run: node --test tests/marks.browser.mjs (not part of `npm test`, which
// has no browser).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { serveFixtures, phoneContext, REPO, launchChromium } from '../tools/visual/page.mjs';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = createRequire(process.cwd() + '/')('playwright')); }

const server = await serveFixtures(REPO);
const browser = await launchChromium(chromium);
after(async () => { await browser.close(); await server.close(); });

const view = (center, zoom, layers = []) => ({ 'nvr-hot-view': { center, zoom, layers } });
const MID_BAY = view([-76.3, 38.6], 7.5);
// The Bay Bridge to Annapolis, with the wave forecast's numbers and the
// wind stations' labels.
const BRIDGE = (layers = ['fc-waves']) => view([-76.42, 38.95], 10, layers);
// The whole Bay with the wave forecast: seven or eight of its numbers show.
const WHOLE = (layers = ['fc-waves']) => view([-76.3, 38.6], 7.6, layers);
const COLORS = { 1: [0x3a, 0x3a, 0x3a], 2: [0x6b, 0x54, 0x18], 3: [0xb8, 0x86, 0x0b], 4: [0xeb, 0xb9, 0x2a], 5: [0xff, 0xf1, 0xb8] };

// A phone (1x, for speed) on the dark background, with the real animation
// frames (only Date is moved to the saved forecast's time). The map's
// drawing buffer is kept, so a dot's pixels can be read back at any time.
async function open(query, { store = {}, reduced = false, waves = false } = {}) {
  const ctx = await phoneContext(browser, { dpr: 1, clock: 'shim', store: { 'nvr-hot-base': 'chart', 'nvr-hot-tour': 'done', ...store } });
  await ctx.addInitScript(() => { const g = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (t, o) { if (/webgl/.test(t)) o = { ...(o || {}), preserveDrawingBuffer: true }; return g.call(this, t, o); }; });
  const page = await ctx.newPage();
  page.errors = []; page.on('pageerror', e => page.errors.push(e.message));
  // Reduced motion as the phone asks for it: the page's scripts and its CSS both see it.
  if (reduced) await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`${server.url}/map/?${query}${waves ? '' : '&waves=0'}&tour=0`);
  await page.waitForSelector('body[data-map-ready]', { timeout: 90000 });
  // The slow-phone fallback is held off, as in the visual tests.
  await page.evaluate(() => window.nvrForecastStats?.holdMoving(true));
  await page.waitForFunction(() => !document.body.dataset.intro || document.body.dataset.intro === 'done', null, { timeout: 60000 });
  await still(page);
  page.ctx = ctx;
  return page;
}
// The map still with its tiles in, then two frames.
async function still(page, ms = 60000) {
  await page.waitForFunction(() => { const m = window.__nvrMap(); return !!m && m.loaded() && !m.isMoving() && m.areTilesLoaded(); }, null, { timeout: ms, polling: 100 });
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
}
const jump = async (page, c, z) => { await page.evaluate(([c, z]) => window.nvrJump(c, z), [c, z]); await still(page); await page.waitForTimeout(120); };

// ---------- the spot dots ----------
// Three places of the frozen data, each fully rated (no partial rating) and
// not saved: a named place (big), another place, and a day's top spot that
// is not a named place (drawn only by spot-fc below zoom 11).
const pickSpots = page => page.evaluate(() => {
  const m = window.__nvrMap(), out = {};
  for (const f of m.querySourceFeatures('spots')) {
    const p = f.properties, c = f.geometry.coordinates;
    if (!p.rated || p.pa || p.mine || c[1] < 38.3 || c[1] > 39.3) continue;
    const k = p.big ? (p.top ? null : 'big') : p.top ? 'top' : 'other';
    if (k && !out[k]) out[k] = { id: p.id, c, g: p.g };
  }
  return out;
});
// How opaque a dot is at its centre: its pixel against the same pixel with
// the dot layers hidden and against the dot's own colour.
async function dotAlpha(page, spot) {
  const px = () => page.evaluate(c => {
    const m = window.__nvrMap(), q = m.project(c), gl = m.getCanvas(), k = gl.width / gl.clientWidth;
    const s = document.createElement('canvas'); s.width = gl.width; s.height = gl.height;
    const x = s.getContext('2d'); x.drawImage(gl, 0, 0);
    return [...x.getImageData(Math.round(q.x * k), Math.round(q.y * k), 1, 1).data].slice(0, 3);
  }, spot.c);
  const show = on => page.evaluate(on => { const m = window.__nvrMap(); for (const id of ['spot', 'spot-fc']) m.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'); return new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); }, on);
  const P = await px(); await show(false); await page.waitForTimeout(80);
  const B = await px(); await show(true); await page.waitForTimeout(80);
  const C = COLORS[spot.g], d = [0, 1, 2].map(i => C[i] - B[i]), n = d.reduce((s, x) => s + x * x, 0);
  assert.ok(n > 400, `the dot's colour stands out from the map under it (${B} against ${C})`);
  return [0, 1, 2].reduce((s, i) => s + (P[i] - B[i]) * d[i], 0) / n;
}
// How many pixels round a place change when the given layers are hidden.
async function dotPixels(page, c, layers, r = 30) {
  const crop = () => page.evaluate(([c, r]) => {
    const m = window.__nvrMap(), q = m.project(c), gl = m.getCanvas();
    const s = document.createElement('canvas'); s.width = gl.width; s.height = gl.height;
    const x = s.getContext('2d'); x.drawImage(gl, 0, 0);
    return [...x.getImageData(Math.round(q.x) - r, Math.round(q.y) - r, 2 * r, 2 * r).data];
  }, [c, r]);
  const show = on => page.evaluate(([on, ids]) => { const m = window.__nvrMap(); for (const id of ids) m.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'); return new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res))); }, [on, layers]);
  const a = await crop(); await show(false); await page.waitForTimeout(80);
  const b = await crop(); await show(true); await page.waitForTimeout(80);
  let n = 0;
  for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 12) n++;
  return n;
}
const ZOOMS = { big: [8.4, 8.5, 8.55, 8.625, 8.7, 8.8, 9.5], top: [10, 10.25, 10.3, 10.375, 10.45, 10.5], other: [10.6, 10.99, 11, 11.05, 11.1, 11.25, 11.5, 12.2] };
async function alphas(page, spots) {
  const out = {};
  for (const [k, zs] of Object.entries(ZOOMS)) {
    out[k] = {};
    for (const z of zs) { await jump(page, spots[k].c, z); out[k][z] = await dotAlpha(page, spots[k]); }
  }
  return out;
}
const near = (a, b, tol = 0.03) => Math.abs(a - b) <= tol;

test('the spot dots: High fades them across 8.5, 10.5 and 11, Standard pops them as before, and none shows below 8.5', async () => {
  const [hi, st] = await Promise.all([open('quality=high', { store: MID_BAY }), open('quality=standard', { store: MID_BAY })]);
  try {
    assert.deepEqual(await hi.evaluate(() => window.nvrMarks()), { fx: true, spotHigh: true, numbers: { fade: true, shown: 0, going: 0, hidden: 0, leaving: 0 } });
    assert.equal((await st.evaluate(() => window.nvrMarks())).spotHigh, false);
    const spots = await pickSpots(hi);
    assert.ok(spots.big && spots.top && spots.other, `three kinds of dot to watch (${JSON.stringify(spots)})`);
    const [H, S] = await Promise.all([alphas(hi, spots), alphas(st, spots)]);
    const line = a => Object.entries(a).map(([k, v]) => `${k} ${Object.entries(v).map(([z, x]) => `${z}:${x.toFixed(2)}`).join(' ')}`).join('; ');
    const msg = `High ${line(H)}\nStandard ${line(S)}`;
    // Standard: the steps as they were.
    for (const [z, a] of [[8.4, 0], [8.5, 1], [8.55, 1], [9.5, 1]]) assert.ok(near(S.big[z], a), `Standard, a named place at ${z}: ${a}\n${msg}`);
    for (const [z, a] of [[10, 1], [10.45, 1], [10.5, 0]]) assert.ok(near(S.top[z], a), `Standard, a top spot at ${z}: ${a}\n${msg}`);
    for (const [z, a] of [[10.6, 0], [10.99, 0], [11, 1], [11.05, 1], [12.2, 1]]) assert.ok(near(S.other[z], a), `Standard, another place at ${z}: ${a}\n${msg}`);
    // High: a quarter of a zoom from nothing to full, on the side where the dot shows.
    for (const [z, a] of [[8.4, 0], [8.5, 0], [8.55, 0.2], [8.625, 0.5], [8.7, 0.8], [8.8, 1], [9.5, 1]]) assert.ok(near(H.big[z], a, 0.05), `High, a named place at ${z}: ${a}\n${msg}`);
    for (const [z, a] of [[10, 1], [10.25, 1], [10.3, 0.8], [10.375, 0.5], [10.45, 0.2], [10.5, 0]]) assert.ok(near(H.top[z], a, 0.05), `High, a top spot at ${z}: ${a}\n${msg}`);
    // The other places: from nothing at 11 to full by 11.25 (MapLibre's own curve between whole zooms).
    for (const [z, a] of [[10.6, 0], [10.99, 0], [11, 0], [11.25, 1], [11.5, 1], [12.2, 1]]) assert.ok(near(H.other[z], a), `High, another place at ${z}: ${a}\n${msg}`);
    for (const z of [11.05, 11.1]) assert.ok(H.other[z] > 0.1 && H.other[z] < 0.97, `High, another place at ${z} is part way in\n${msg}`);
    // Never a dot where Standard draws none, nor more of one.
    for (const k of Object.keys(ZOOMS)) for (const z of ZOOMS[k]) assert.ok(H[k][z] <= S[k][z] + 0.03, `High draws no more of a ${k} dot than Standard at ${z}\n${msg}`);
    // Below 8.5 the spot layer draws nothing at all round a named place, on
    // either tier (the top spots' own dots, spot-fc, are drawn from far out).
    for (const page of [hi, st]) {
      await jump(page, spots.big.c, 8.4);
      assert.equal(await dotPixels(page, spots.big.c, ['spot']), 0, 'no spot dot below 8.5');
    }
    assert.deepEqual([...hi.errors, ...st.errors], []);
  } finally { await hi.ctx.close(); await st.ctx.close(); }
});

test('the spot dots: a tap finds the same place on both tiers at every threshold, and at rest High draws them as Standard', async () => {
  const [hi, st, off] = await Promise.all([open('quality=high', { store: MID_BAY }), open('quality=standard', { store: MID_BAY }), open('quality=high&fx=-marks', { store: MID_BAY })]);
  try {
    const spots = await pickSpots(hi);
    const taps = async (page, z) => {
      const out = [];
      for (const k of ['big', 'top', 'other']) {
        await jump(page, spots[k].c, z);
        out.push(await page.evaluate(c => { const p = window.nvrScreen(c[0], c[1]); return [window.nvrTapTarget(p.x, p.y), window.nvrTapTarget(p.x + 9, p.y), window.nvrTapTarget(p.x, p.y + 30)]; }, spots[k].c));
      }
      return out;
    };
    for (const z of [8.4, 8.6, 10.3, 10.6, 11.1, 12]) {
      const [a, b] = await Promise.all([taps(hi, z), taps(st, z)]);
      assert.deepEqual(a, b, `the same taps at zoom ${z}`);
    }
    // At rest, away from the fades: the same picture as High with the marks
    // switched off (?fx=-marks), dot for dot. A partial rating's dot takes
    // its 75% in its colour on High, which may round one step of 255 apart.
    const crop = async (page, c) => page.evaluate(c => {
      const m = window.__nvrMap(), q = m.project(c), gl = m.getCanvas();
      const s = document.createElement('canvas'); s.width = gl.width; s.height = gl.height;
      const x = s.getContext('2d'); x.drawImage(gl, 0, 0);
      return [...x.getImageData(Math.round(q.x) - 60, Math.round(q.y) - 60, 120, 120).data];
    }, c);
    for (const [c, z] of [[spots.big.c, 9.5], [spots.top.c, 10], [spots.other.c, 12.2], [spots.other.c, 13.5]]) {
      await Promise.all([jump(hi, c, z), jump(off, c, z)]);
      await Promise.all([hi.waitForTimeout(800), off.waitForTimeout(800)]);
      const [a, b] = await Promise.all([crop(hi, c), crop(off, c)]);
      let worst = 0, n = 0;
      for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); if (d > worst) worst = d; if (d > 1) n++; }
      assert.ok(worst <= 1, `at zoom ${z} the dots are drawn as without the fades (largest difference ${worst} of 255, ${n} values over 1)`);
    }
    assert.deepEqual([...hi.errors, ...st.errors, ...off.errors], []);
  } finally { await hi.ctx.close(); await st.ctx.close(); await off.ctx.close(); }
});

// ---------- the forecast numbers and the station labels ----------
// Records an element's opacity and hidden state each frame for ms, after
// running act (a page function's source) in the same frame.
const watch = (page, act, ms = 700) => page.evaluate(([act, ms]) => new Promise(res => {
  const el = window.__el, out = [], t0 = performance.now();
  const step = () => {
    const cs = getComputedStyle(el);
    out.push({ t: Math.round(performance.now() - t0), op: +cs.opacity, hidden: el.hidden || el.classList.contains('hid'), vis: cs.visibility, on: el.isConnected });
    if (performance.now() - t0 < ms) requestAnimationFrame(step); else res(out);
  };
  new Function(act)();
  const tr = el.getAnimations().filter(a => a.transitionProperty === 'opacity').map(a => a.effect.getTiming().duration);
  window.__tr = tr;
  step();
}), [act, ms]);
const fadeOf = page => page.evaluate(() => window.__tr);
// A frame part way through a fade: at rest a number or label is at exactly 0
// or 1, so any value between can only come from a fade. (A slow machine may
// catch only one frame inside the 0.25 s fade, late in its strong ease-out:
// GitHub's runner read 0.956.)
const mid = rec => rec.filter(r => r.op > 0 && r.op < 1);
// A number on screen, far from the edges, as window.__el.
const pickNumber = page => page.evaluate(() => {
  const els = [...document.querySelectorAll('#fc-bubbles > .fcb:not([hidden])')].filter(e => { const r = e.getBoundingClientRect(); return r.left > 60 && r.right < innerWidth - 60 && getComputedStyle(e).opacity === '1'; });
  window.__el = els[0] || null;
  return els[0] ? { text: els[0].textContent, x: els[0].getBoundingClientRect().left } : null;
});
// The map moved sideways by dx px, at once, and back again.
const PAN = dx => `const m = window.__nvrMap(); window.__back = m.getCenter(); m.panBy([${dx}, 0], { duration: 0 });`;
const BACK = 'const m = window.__nvrMap(); m.jumpTo({ center: window.__back });';
const numbersSettled = (page, min = 3) => page.waitForFunction(k => { const s = window.nvrMarks().numbers; return s && s.going === 0 && s.leaving === 0 && s.shown >= k; }, min, { timeout: 30000 });
// Every number and label at rest is either hidden or fully shown.
const consistent = page => page.evaluate(() => {
  const bad = [];
  for (const e of document.querySelectorAll('#fc-bubbles > .fcb')) { const op = getComputedStyle(e).opacity; if (!e.hidden && op !== '1') bad.push(`number ${e.textContent} shown at ${op}`); }
  for (const e of document.querySelectorAll('button.mk')) {
    const cs = getComputedStyle(e), hid = e.classList.contains('hid');
    if (cs.display === 'none') continue;
    if (hid && cs.visibility !== 'hidden') bad.push(`label ${e.textContent} hidden but visible`);
    if (!hid && (cs.visibility !== 'visible' || cs.opacity !== '1')) bad.push(`label ${e.textContent} shown at ${cs.opacity} ${cs.visibility}`);
  }
  return bad;
});

test('High: a forecast number fades out, is hidden once faded, fades back in, and keeps its element from hour to hour', async () => {
  const page = await open('quality=high', { store: WHOLE(), waves: true });
  try {
    await numbersSettled(page);
    const n = await pickNumber(page);
    assert.ok(n, 'a number on screen');
    // Panned off to the left: it fades out where it is on the map, then is hidden.
    const out = await watch(page, PAN(n.x + 320));
    assert.deepEqual(await fadeOf(page), [250], 'an opacity fade of --dur-2 started');
    assert.ok(mid(out).length >= 1, `it passed through part opacity: ${JSON.stringify(out)}`);
    assert.ok(out.filter(r => r.hidden).every(r => r.t >= 200 && r.op === 0), `hidden only once the fade had ended: ${JSON.stringify(out)}`);
    assert.equal(out.at(-1).hidden, true, 'hidden at the end');
    // Back again: shown first, then faded in.
    const back = await watch(page, BACK);
    assert.deepEqual(await fadeOf(page), [250]);
    assert.equal(back[0].hidden, false, 'no longer hidden as it fades in');
    assert.ok(mid(back).length >= 1, `it passed through part opacity: ${JSON.stringify(back)}`);
    assert.equal(back.at(-1).op, 1);
    await numbersSettled(page);
    assert.deepEqual(await consistent(page), []);
    // Another hour (the one before: the bar opens on the forecast's last): the
    // same element, its number changed in place, no blink.
    const before = await page.$$eval('#fc-bubbles > .fcb', e => e.length);
    const hour = await watch(page, "const s = document.querySelector('#slider'); s.value = String(+s.value - 1); s.dispatchEvent(new Event('input', { bubbles: true }));", 1500);
    assert.ok(hour.every(r => r.on), 'the element is kept');
    if (!hour.at(-1).hidden) assert.ok(hour.every(r => !r.hidden && r.op === 1), `no blink: ${JSON.stringify(hour)}`);
    assert.equal(await page.$$eval('#fc-bubbles > .fcb', e => e.length), before, 'no number added or dropped for the same points');
    await numbersSettled(page);
    assert.deepEqual(await consistent(page), []);
    // The layer off: the numbers fade out with it, then are gone.
    await page.evaluate(() => document.querySelector('#layer-list input[data-layer="fc-waves"]').click());
    await page.waitForFunction(() => !document.querySelector('#fc-bubbles > .fcb'), null, { timeout: 3000 });
    assert.deepEqual(page.errors, []);
  } finally { await page.ctx.close(); }
});

for (const [name, query, reduced] of [['Standard', 'quality=standard', false], ['reduced motion on High', 'quality=high', true]]) {
  test(`${name}: a forecast number pops as before, and each hour brings new elements`, async () => {
    const page = await open(query, { store: WHOLE(), waves: true, reduced });
    try {
      assert.equal((await page.evaluate(() => window.nvrMarks())).fx, false);
      await page.waitForFunction(() => document.querySelectorAll('#fc-bubbles > .fcb:not([hidden])').length >= 3, null, { timeout: 30000 });
      const n = await pickNumber(page);
      const out = await watch(page, PAN(n.x + 320), 400);
      assert.deepEqual(await fadeOf(page), [], 'no fade');
      assert.ok(out.every(r => r.hidden), `hidden at once: ${JSON.stringify(out)}`);
      const back = await watch(page, BACK, 400);
      assert.ok(back.every(r => !r.hidden && r.op === 1), `shown at once: ${JSON.stringify(back)}`);
      const hour = await watch(page, "const s = document.querySelector('#slider'); s.value = String(+s.value - 1); s.dispatchEvent(new Event('input', { bubbles: true }));", 1500);
      assert.equal(hour.at(-1).on, false, 'the hour drew new elements, as before');
      assert.equal(await page.$$eval('.fcb-f, .fcb-out', e => e.length), 0);
      assert.deepEqual(page.errors, []);
    } finally { await page.ctx.close(); }
  });
}

// The numbers in #fc-bubbles against those the layer keeps (shown, going,
// hidden, leaving): one not kept is never moved or taken away again.
const tally = page => page.evaluate(() => {
  const s = window.nvrMarks().numbers, els = [...document.querySelectorAll('#fc-bubbles > .fcb')];
  return { ...s, children: els.length, visible: els.filter(e => !e.hidden && getComputedStyle(e).opacity !== '0').length, kept: s.shown + s.going + s.hidden + s.leaving };
});
test('reduced motion turned off mid-visit: at the next hour the numbers drawn the Standard way are kept or faded away, none left behind', async () => {
  const page = await open('quality=high', { store: WHOLE(), waves: true, reduced: true });
  try {
    await page.waitForFunction(() => document.querySelectorAll('#fc-bubbles > .fcb:not([hidden])').length >= 3, null, { timeout: 30000 });
    const t0 = await tally(page);
    assert.equal(t0.fade, false, 'drawn the Standard way under reduced motion');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.waitForFunction(() => window.nvrMarks().numbers.fade && document.body.classList.contains('fx-marks'), null, { timeout: 5000 });
    const t1 = await tally(page);
    assert.equal(t1.children, t1.kept, `every number is the layer's: ${JSON.stringify(t1)}`);
    // Another hour (the one before the bar's last), watched as it fades.
    await page.evaluate(() => { const s = document.querySelector('#slider'); s.value = String(+s.value - 1); s.dispatchEvent(new Event('input', { bubbles: true })); });
    const seen = [];
    for (let i = 0; i < 8; i++) { await page.waitForTimeout(60); seen.push(await tally(page)); }
    await numbersSettled(page, 1);
    await page.waitForTimeout(300);
    const t2 = await tally(page);
    for (const t of [...seen, t2]) assert.equal(t.children, t.kept, `every number on the map is one the layer keeps: ${JSON.stringify(t)}`);
    assert.ok(t2.shown >= 3, `the new hour's numbers show (${t2.shown})`);
    assert.equal(t2.visible, t2.shown, `no number is left from the old hour: ${JSON.stringify(t2)}`);
    assert.deepEqual(await consistent(page), []);
    assert.deepEqual(page.errors, []);
  } finally { await page.ctx.close(); }
});

// A station's label on screen, far from the edges, as window.__el.
const pickLabel = page => page.evaluate(() => {
  const els = [...document.querySelectorAll('button.mk:not(.hid)')].filter(e => { const r = e.getBoundingClientRect(); return e.offsetParent && r.left > 60 && r.right < innerWidth - 60 && r.top > 150 && r.bottom < innerHeight - 250; });
  window.__el = els[0] || null;
  return els[0] ? { text: els[0].textContent, x: els[0].getBoundingClientRect().left } : null;
});
for (const [name, query, reduced, fades] of [['High', 'quality=high', false, true], ['Standard', 'quality=standard', false, false], ['reduced motion on High', 'quality=high', true, false]]) {
  test(`${name}: a station label ${fades ? 'fades' : 'comes and goes at once, as before,'} when it is hidden and shown again`, async () => {
    const page = await open(query, { store: BRIDGE(['wind']), reduced });
    try {
      await page.waitForFunction(() => document.querySelectorAll('button.mk:not(.hid)').length >= 2, null, { timeout: 30000 });
      await page.waitForTimeout(600);
      const l = await pickLabel(page);
      assert.ok(l, 'a label on screen');
      const out = await watch(page, PAN(l.x + 300), 800);
      const back = await watch(page, BACK, 800);
      const rec = JSON.stringify({ out, back });
      assert.equal(out.at(-1).hidden, true, `hidden once its station is off the map: ${rec}`);
      assert.equal(out.at(-1).vis, 'hidden');
      assert.equal(back.at(-1).hidden, false, `shown again: ${rec}`);
      assert.equal(back.at(-1).op, 1);
      assert.equal(back.at(-1).vis, 'visible');
      if (fades) {
        assert.ok(mid(out).length >= 1 && mid(back).length >= 1, `it faded out and in: ${rec}`);
        assert.ok(out.filter(r => r.vis === 'hidden').every(r => r.op === 0), `invisible only once faded: ${rec}`);
      } else {
        assert.ok([...out, ...back].every(r => r.op === 1), `no fade: ${rec}`);
        assert.ok(out.filter(r => r.hidden).every(r => r.vis === 'hidden'), `hidden at once: ${rec}`);
      }
      await page.waitForTimeout(400);
      assert.deepEqual(await consistent(page), []);
      assert.deepEqual(page.errors, []);
    } finally { await page.ctx.close(); }
  });
}

test('High: a burst of label and number fades sorts the labels a few times, not once for each fade', async t => {
  // Close in at the Bay Bridge, with the numbers and the station, tide and current labels.
  const page = await open('quality=high', { store: view([-76.42, 38.95], 11, ['fc-waves', 'wind', 'water_temperature', 'tide', 'current']), waves: true });
  try {
    await page.waitForFunction(() => document.querySelectorAll('button.mk:not(.hid)').length >= 4, null, { timeout: 30000 });
    await page.waitForTimeout(1500);
    // The fades' own ends as they reach the map's box: every one, and the
    // labels that went (their visibility, once faded).
    await page.evaluate(() => { window.__ends = { all: 0, gone: 0 }; document.querySelector('#mapwrap').addEventListener('transitionend', e => { if (!e.target.closest?.('.mk, .fcb')) return; window.__ends.all++; if (e.propertyName === 'visibility') window.__ends.gone++; }); });
    const runs0 = await page.evaluate(() => window.nvrDeclutters());
    // Out at once, to where the labels crowd: some fade out, others in, and
    // numbers come and go.
    await page.evaluate(() => { window.__ends = { all: 0, gone: 0 }; window.__nvrMap().jumpTo({ zoom: 9.6 }); });
    await still(page);
    await page.waitForTimeout(1500);
    const ends = await page.evaluate(() => window.__ends), runs = await page.evaluate(() => window.nvrDeclutters()) - runs0;
    t.diagnostic(`fade ends ${ends.all}, labels gone ${ends.gone}; labels sorted ${runs} times`);
    assert.ok(ends.gone >= 2 && ends.all >= 8, `a burst of fades (${JSON.stringify(ends)})`);
    // The move itself sorts them a few times (its end, the moment after, the
    // map going idle); the fades' ends add none.
    assert.ok(runs <= 6, `sorted ${runs} times for ${ends.all} fade ends`);
    assert.deepEqual(await consistent(page), []);
    assert.deepEqual(page.errors, []);
  } finally { await page.ctx.close(); }
});

test('nothing moves or changes size: at rest the numbers and labels sit in the same boxes on High as on Standard', async () => {
  const boxes = page => page.evaluate(() => ({
    numbers: [...document.querySelectorAll('#fc-bubbles > .fcb:not([hidden])')].map(e => { const r = e.getBoundingClientRect(); return [e.textContent, ...[r.x, r.y, r.width, r.height].map(v => Math.round(v * 100) / 100)]; }).sort(),
    labels: [...document.querySelectorAll('button.mk:not(.hid)')].filter(e => e.offsetParent).map(e => { const r = e.getBoundingClientRect(); return [e.textContent, ...[r.x, r.y, r.width, r.height].map(v => Math.round(v * 100) / 100)]; }).sort(),
  }));
  let seen = 0;
  for (const [c, z, layers] of [[[-76.3, 38.6], 7.6, ['fc-waves', 'wind', 'tide']], [[-76.1, 38.1], 8.6, ['fc-waves', 'wind', 'tide']]]) {
    const store = view(c, z, layers);
    const [hi, st] = await Promise.all([open('quality=high', { store, waves: true }), open('quality=standard', { store, waves: true })]);
    try {
      for (const p of [hi, st]) { await p.waitForTimeout(2500); await still(p); }
      await hi.waitForFunction(() => { const s = window.nvrMarks().numbers; return s && s.going === 0 && s.leaving === 0; }, null, { timeout: 30000 });
      await hi.waitForTimeout(400);
      const [a, b] = await Promise.all([boxes(hi), boxes(st)]);
      assert.ok(a.labels.length >= 1, `labels to compare (${a.labels.length})`);
      seen += a.numbers.length;
      assert.deepEqual(a, b, `the same boxes at ${c} zoom ${z}`);
      assert.deepEqual(await consistent(hi), []);
      assert.deepEqual([...hi.errors, ...st.errors], []);
    } finally { await hi.ctx.close(); await st.ctx.close(); }
  }
  assert.ok(seen >= 3, `at least three numbers compared (${seen})`);
});

// The dot layers as the style lists them, and once a step down has drawn
// its first frames, no transition of its own left on them.
const spotStyle = page => page.evaluate(() => window.__nvrMap().getStyle().layers.filter(l => /^spot(-fc)?$/.test(l.id)).map(l => ({ id: l.id, paint: l.paint, minzoom: l.minzoom, maxzoom: l.maxzoom, filter: l.filter })));
const paintSettled = page => page.waitForFunction(() => !JSON.stringify(window.__nvrMap().getStyle().layers.filter(l => /^spot(-fc)?$/.test(l.id)).map(l => l.paint)).includes('-transition'), null, { timeout: 10000 });
test('a step down to Standard ends the fades at once and puts back Standard\'s dots', async () => {
  const store = WHOLE(['fc-waves', 'wind']);
  const [hi, st] = await Promise.all([open('quality=high', { store, waves: true }), open('quality=standard', { store, waves: true })]);
  try {
    await numbersSettled(hi, 1);
    const n = await pickNumber(hi);
    await hi.evaluate(dx => { window.__nvrMap().panBy([dx, 0], { duration: 0 }); }, n.x + 320);
    await hi.evaluate(() => window.nvrQuality.stepDown('test'));
    const m = await hi.evaluate(() => window.nvrMarks());
    assert.equal(m.fx, false); assert.equal(m.spotHigh, false);
    assert.deepEqual({ going: m.numbers.going, leaving: m.numbers.leaving }, { going: 0, leaving: 0 }, 'no number is left part way');
    assert.equal(await hi.$$eval('.fcb-f, .fcb-out', e => e.length), 0);
    assert.equal(await hi.evaluate(() => document.body.classList.contains('fx-marks')), false);
    await paintSettled(hi);
    assert.deepEqual(await spotStyle(hi), await spotStyle(st), 'the dots\' paint is Standard\'s again');
    assert.deepEqual(await consistent(hi), []);
    assert.deepEqual(hi.errors, []);
  } finally { await hi.ctx.close(); await st.ctx.close(); }
});

// The top spots' ring (spot-fc's stroke opacity) as MapLibre worked it out
// for each frame it drew.
const ringNow = page => page.evaluate(() => { const v = window.__nvrMap().style.getLayer('spot-fc').paint.get('circle-stroke-opacity'); return typeof v === 'number' ? v : v.value.value; });
// Records the ring in each frame drawn from the moment the page steps down
// (from='step': the step down is asked for in the same task, so no frame
// drawn before it, such as a seafloor tile fading in, is counted), or from
// the moment the page is told reduced motion was turned on (from='media':
// the browser tells it a little later; frames drawn before that cannot know).
const ringWatch = (page, from) => page.evaluate(on => {
  const m = window.__nvrMap(); window.__ring = [];
  window.__ringF = () => { const v = m.style.getLayer('spot-fc').paint.get('circle-stroke-opacity'); window.__ring.push(typeof v === 'number' ? v : v.value.value); };
  if (on === 'media') matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () => m.on('render', window.__ringF), { once: true });
  else { m.on('render', window.__ringF); window.nvrQuality.stepDown('test'); }
}, from);
const ringSeen = page => page.evaluate(() => { window.__nvrMap().off('render', window.__ringF); return window.__ring; });
test('at zoom 10.4 a step down, or reduced motion turned on, gives the top spots Standard\'s ring in the next frames drawn, with no fade', async () => {
  const [down, calm, st] = await Promise.all([open('quality=high', { store: MID_BAY }), open('quality=high', { store: MID_BAY }), open('quality=standard', { store: MID_BAY })]);
  try {
    const spots = await pickSpots(down);
    assert.ok(spots.top, 'a top spot to watch');
    for (const [page, name, from, act] of [[down, 'a step down', 'step', () => {}], [calm, 'reduced motion', 'media', () => calm.emulateMedia({ reducedMotion: 'reduce' })]]) {
      await jump(page, spots.top.c, 10.4);
      const before = await ringNow(page);
      assert.ok(near(before, 0.4, 0.02), `${name}: High's ring at 10.4 is part way out (${before})`);
      await ringWatch(page, from);
      await act();
      await page.waitForTimeout(800);
      const seen = await ringSeen(page);
      assert.equal((await page.evaluate(() => window.nvrMarks())).spotHigh, false, `${name}: Standard's dots`);
      assert.ok(seen.length >= 1, `${name}: frames drawn (${seen.length})`);
      assert.ok(seen.every(v => v === 1), `${name}: Standard's ring (1) in every frame drawn, no fade: ${seen.map(v => v.toFixed(3))}`);
      await paintSettled(page);
      assert.deepEqual(await spotStyle(page), await spotStyle(st), `${name}: the dots' paint is Standard's`);
      assert.deepEqual(page.errors, []);
    }
  } finally { await down.ctx.close(); await calm.ctx.close(); await st.ctx.close(); }
});
