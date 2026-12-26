// The Hot Map's forecasts: moving wind, wave and current layers, the
// forecast at any point and hour (the tap card, and the strip, bubbles and
// Conditions cards for hours ahead), and hourly tables for every spot and
// buoy with the visitor's own limits. The hour comes from the page's one
// time bar (map.js); this file never shows one hour's forecast as another's.
//
// Everything here is read from files the job built from official forecasts
// (fc/meta.json says which, and when each was issued or run). Every number
// shown is the source's own value for its square of water, in the steps
// written in meta.json; nothing is filled in or estimated. The colour wash
// and the moving streaks are drawn from the same grid, blended between
// squares for display only (fcgl.js). Forecasts are
// always labelled "Forecast" with their source and time; buoy readings are
// labelled "Measured" with the buoy and time, and are never mixed with them.

import { createFcGl } from './fcgl.js';
import { isWater } from './watermask.js';
import { withTerms, termButton } from '../glossary.js';
import { renderStrip, chipColours, stepOf, inkFor } from './fctable.js';

const DIRS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const compass = d => (d == null ? '' : DIRS[Math.round(((d % 360) + 360) % 360 / 22.5) % 16]);
const MPH = 1.150779;
export const LAYER_IDS = ['fc-wind', 'fc-waves', 'fc-current'];
const LAYER_OF = { 'fc-wind': 'wind', 'fc-waves': 'waves', 'fc-current': 'current' };
export const FC_LAYERS = [
  { id: 'fc-wind', label: 'Wind forecast (moving)' },
  { id: 'fc-waves', label: 'Wave forecast (moving)' },
  { id: 'fc-current', label: 'Current forecast (moving)' },
];
// The strength wash: one cool scale, navy to pale blue, drawn at 65%
// strength over the water. It never uses gold: gold is the fishing heat.
// Red team P33: the old steps <1, 1 and 2 ft looked the same navy under
// deuteranopia (neighbouring steps only 4.7 apart in CIEDE2000). These six
// were chosen so lightness rises at every step and every pair of
// neighbouring steps is at least 8.4 apart in CIEDE2000, over black water
// and both charted-depth navies, with normal vision and with deuteranopia,
// protanopia and tritanopia simulated (Machado 2009, severity 1).
const WASH = [[28, 22, 74], [48, 75, 137], [63, 122, 182], [97, 166, 214], [152, 206, 234], [223, 242, 248]];
const WASH_ALPHA = 0.65;
const CHIP = WASH.map(c => `rgb(${c.map(x => Math.round(x * WASH_ALPHA)).join(',')})`);
const BREAKS = { wind: [5, 10, 15, 20, 25], waves: [1, 2, 3, 4, 6], current: [0.25, 0.5, 0.75, 1, 1.5] };
// The same scale for the forecast table's cells (fctable.js), so a colour
// means the same thing in the table as on the map.
export const SCALES = { wash: WASH, alpha: WASH_ALPHA, breaks: BREAKS };
// How each layer is drawn: the field the wash shows, the slowest "fastest
// value" the pace is set from (so calm water looks calm), and what carries
// direction.
const DRAW = { wind: { field: 'wspd', floor: 8, mode: 'streaks' }, waves: { field: 'wave', floor: 1, mode: 'arrows' }, current: { field: 'cur', floor: 0.4, mode: 'streaks' } };
const TITLE = { wind: 'Wind', waves: 'Wave height', current: 'Current' };
// A few fixed points on open water for the numbers on the map, besides the
// buoys. A number shows only where the forecast grid has a value.
const POINTS = [[39.28, -76.25], [39.03, -76.36], [38.75, -76.44], [38.66, -76.27], [38.38, -76.34], [38.17, -76.24], [38.05, -75.97], [37.95, -76.15], [38.23, -76.9], [38.36, -77.0]];
// Other squares a fixed point's number may be read from (degrees north,
// east), nearest first, when its own place is taken by a name or a dot.
const CAND = [[0, 0], [0.06, 0], [-0.06, 0], [0, 0.07], [0, -0.07], [0.06, 0.07], [-0.06, -0.07], [0.06, -0.07], [-0.06, 0.07]];
const UNIT = { wind: 'kn', waves: 'ft', current: 'kn' };

// ---------- the visitor's units and limits (on this phone only) ----------
export function makeSettings(store) {
  const s = {
    units: () => store.get('nvr-hot-units', 'kn'),
    setUnits: u => store.set('nvr-hot-units', u === 'mph' ? 'mph' : 'kn'),
    // Limits are kept in knots, feet and seconds, whatever the display unit.
    limits: () => store.get('nvr-hot-limits', {}),
    setLimits: l => store.set('nvr-hot-limits', l),
  };
  s.speed = kn => (kn == null ? null : s.units() === 'mph' ? kn * MPH : kn);
  s.fromSpeed = v => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : s.units() === 'mph' ? Number(v) / MPH : Number(v));
  s.su = () => s.units();
  return s;
}

// Inside, over, or cannot be checked: the visitor's own numbers against one
// hour of forecast. Never "safe": this only compares numbers.
export function checkLimits(row, lim, settings) {
  const set = Object.entries(lim || {}).filter(([, v]) => v != null && Number.isFinite(v));
  if (!set.length) return null;
  const over = [], missing = [];
  const fmt = (k, v) => (k === 'wave' ? `${v.toFixed(1)} ft` : k === 'period' ? `${v.toFixed(0)} s` : `${Math.round(settings.speed(v))} ${settings.su()}`);
  const NAME = { wind: 'Wind', gust: 'Gust', wave: 'Waves', period: 'Wave period' };
  for (const [k, L] of set) {
    const v = k === 'wind' ? row.wspd : k === 'gust' ? row.gust : k === 'wave' ? row.wave : row.per;
    if (v == null) { missing.push(NAME[k].toLowerCase()); continue; }
    if (k === 'period' ? v < L : v > L) over.push(`${NAME[k]} ${fmt(k, v)} ${k === 'period' ? '<' : '>'} ${fmt(k, L)}`);
  }
  if (over.length) return { state: 'over', text: over.join(' · ') };
  if (missing.length) return { state: 'unknown', text: `Can't check: ${missing.join(', ')} not forecast` };
  return { state: 'in', text: 'Inside your limits' };
}

export function createForecast(deps) {
  const { h, $, fmtTime, fmtDay, link, store, getMap } = deps;
  // A measured time with its age ("7:12 am, 5 h ago"), from the page.
  const when = deps.when || (t => fmtTime(t));
  const settings = makeSettings(store);
  let meta = null, metaP = null, measured = null, measuredP = null, index = null, indexP = null;
  let tiles = {}, frames = {};
  // Each forecast folder's files already loaded in this visit (meta, the
  // table index, the tables and the decoded hours), kept when the page
  // swaps to another group, so a return to a group does not download them
  // again (Virginia lag, 18 Dec 2026). They are used again only while they
  // are the same forecast run: meta.json is always fetched again on a
  // return, and if its run (made, run or base) has changed, or the files are
  // more than 15 minutes old, they are dropped and loaded afresh, so a new
  // forecast run is never hidden behind an old one.
  const kept = new Map(), KEEP_MS = 15 * 60000;
  const sameRun = (a, b) => !!a && !!b && a.made === b.made && a.run === b.run && a.base === b.base;
  const tileOk = new WeakSet();       // tables that arrived (only those are kept)
  let metaAt = 0, checking = null;   // when this folder's files were first loaded; a kept folder's meta being checked
  // barMs: the hour on the page's time bar (start of the hour, in ms).
  let active = null, barMs = Math.floor(Date.now() / 3600000) * 3600000, still = false, stillWhy = null, glCfg = null;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---------- loading ----------
  const getJson = async url => { const r = await fetch(url, { cache: 'no-cache' }); if (!r.ok) throw new Error(`${url}: ${r.status}`); return r.json(); };
  // The forecast's folder: Maryland's fc/, or the group shown's own (fc-va/).
  const base = () => deps.base?.() || 'fc';
  function loadMeta() {
    if (metaP) return metaP;
    const b = base(), k = kept.get(b);
    const p = metaP = getJson(`${b}/meta.json`).then(m => {
      if (metaP !== p) return m;          // the page swapped group meanwhile
      kept.delete(b);
      // The same run as the files kept from an earlier look at this folder:
      // they are used again (anything loaded since is kept as it is).
      if (k && sameRun(k.meta, m) && Date.now() - k.at < KEEP_MS) {
        if (!indexP && k.index) { index = k.index; indexP = Promise.resolve(index); }
        for (const [key, v] of Object.entries(k.tiles)) tiles[key] ||= v;
        for (const [key, v] of Object.entries(k.frames)) if (!frames[key]) { frames[key] = v; v.catch(() => { if (frames[key] === v) delete frames[key]; }); }
        metaAt = k.at;
      } else metaAt = Date.now();
      meta = m; return m;
    }).catch(e => { if (metaP === p) metaP = null; throw e; });
    // The tables wait for that check, so a kept copy is not fetched again.
    if (k) { checking = p.catch(() => {}).finally(() => { if (metaP === p || !metaP) checking = null; }); }
    return p;
  }
  // Asked for again after a failure (no signal earlier in the visit). A
  // table asks afresh (force) each time it opens, so a reading held from
  // earlier in the visit is never shown when nothing loads now: measured
  // readings are not kept for no signal (owners, 19 Dec 2026).
  const loadMeasured = (force = false) => {
    if (force) { const p = measuredP = getJson(`${base()}/measured.json`).then(m => (measuredP === p ? (measured = m) : m)).catch(() => { if (measuredP === p) { measuredP = null; measured = null; } return null; }); return p; }
    return (measuredP ||= getJson(`${base()}/measured.json`).then(m => (measured = m)).catch(() => { measuredP = null; return (measured = null); }));
  };
  function loadIndex() {
    if (indexP) return indexP;
    if (checking) return checking.then(loadIndex);
    const p = indexP = getJson(`${base()}/tables/index.json`).then(x => { if (indexP === p) index = x; return x; });
    return p;
  }
  function loadTile(key) {
    if (tiles[key]) return tiles[key];
    if (checking) return checking.then(() => loadTile(key));
    const p = tiles[key] = getJson(`${base()}/tables/${key}.json`);
    p.then(() => tileOk.add(p), () => {});
    return p;
  }
  const hourIso = k => new Date(Date.parse(meta.base) + k * 3600000).toISOString();
  // The table hours' times, worked out once per forecast run, not once per
  // place and hour (load times, 18 Dec 2026): [meta, ISO times, ms times].
  let hoursOf = null;
  const tableHours = () => {
    if (hoursOf?.[0] !== meta) { const ms = meta.table_hours.map(hr => Date.parse(meta.base) + hr * 3600000); hoursOf = [meta, ms.map(t => new Date(t).toISOString()), ms]; }
    return hoursOf;
  };
  const kOf = t => Math.round((t - Date.parse(meta.base)) / 3600000);
  const lay = name => meta?.layers?.[name];
  // The frame for exactly this hour, or null: where the source has no frame
  // for the hour (after about a day and a half the wind grid is every 3
  // hours), nothing from another hour stands in for it.
  function exactFrame(name, t) {
    const l = lay(name); if (!l?.ok || !meta) return null;
    const k = kOf(t);
    return k >= 0 && k < meta.frames && l.frames.includes(k) ? k : null;
  }
  // The last hour this run of the forecast covers.
  const lastHour = () => (meta ? Date.parse(meta.base) + (meta.frames - 1) * 3600000 : null);
  async function loadFrame(name, k) {
    const key = `${name}/${k}`;
    // This folder's hours and run, held for the whole load: a group swap
    // meanwhile never mixes one folder's picture with another's run.
    const F = frames, m = meta;
    if (!F[key]) F[key] = (async () => {
      // Revalidated like meta.json: each update reuses the pictures' names,
      // so a cached copy could be an earlier run's (17 Dec 2026 review).
      const res = await fetch(`${base()}/${name}/${String(k).padStart(2, '0')}.png`, { cache: 'no-cache' });
      if (!res.ok) throw new Error(key);
      const bmp = await createImageBitmap(await res.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
      const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
      const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0);
      const px = g.getImageData(0, 0, bmp.width, bmp.height).data;
      const chans = m.layers[name].channels, n = bmp.width * bmp.height;
      const out = { w: bmp.width, h: bmp.height, k, name };
      chans.forEach((c, ci) => {
        const a = new Float32Array(n);
        for (let i = 0; i < n; i++) { const b = px[i * 4 + ci]; a[i] = b === m.missing ? NaN : b * c.step + c.offset; }
        out[c.field] = a;
      });
      return out;
    })();
    const p = F[key];
    p.catch(() => { if (F[key] === p) delete F[key]; });
    return p;
  }
  // The value of a frame at a position: the sampled square containing it.
  function sample(fr, name, lon, lat) {
    const g = meta.grid, st = lay(name).stride, d = g.step * st;
    const r = Math.round((g.lat1 - lat) / d), c = Math.round((lon - g.lon0) / d);
    if (r < 0 || c < 0 || r >= fr.h || c >= fr.w) return null;
    return r * fr.w + c;
  }

  // ---------- the picture on the map ----------
  // Drawn by fcgl.js inside the map's own WebGL context. This file loads the
  // hours, hands them over, and keeps the numbers and the labels.
  // Why the layer shows still arrows, in words that fit any device (red team
  // P16: a desktop was told its "phone" was slow). Each note is small and
  // closable; once closed it stays closed on this device.
  const STILL = {
    slow: 'Showing still arrows to keep the map smooth.',
    reduced: 'Still arrows, as this device asks for reduced motion.',
    nomarks: 'The moving layer cannot be drawn here, so it shows the colours and numbers only.',
  };
  // fx(flag): is a High-tier visual on (quality.js)? reducedNow(): does the
  // visitor ask for reduced motion right now? onSlowHigh(): the High streaks
  // drew too slowly; true if the page stepped down to Standard (Stage 4).
  const glw = createFcGl({ getMap, canRun: () => !!active && !deps.panelFull(), onSlow: () => setStill(true, 'slow'),
    fx: deps.fx || (() => false), reducedNow: () => matchMedia('(prefers-reduced-motion: reduce)').matches, onSlowHigh: deps.stepDown || (() => false) });
  let attached = null;
  function attach() {
    const map = getMap(); if (!map || attached === map) return !!map;
    // Under the charts' land, so the colour shows on water only: the first
    // land layer of any group on the map (Virginia's, when the page opened on
    // Virginia; never on top of the dots and names).
    const land = map.getStyle().layers.find(l => /^land4(-|$)/.test(l.id))?.id;
    if (!map.getLayer('fc-gl')) map.addLayer(glw.layer, land);
    attached = map; map.on('move', placeBubbles);
    // The names settle a moment after the map stops; place the numbers again then.
    map.on('moveend', placeLater); map.on('sourcedata', e => { if (e.isSourceLoaded && (/^names(-|$)/.test(e.sourceId) || e.sourceId === 'landmarks')) placeLater(); });
    return true;
  }
  // East and north parts of each square's flow, with its strength, for the
  // streaks and arrows. Wind and wave directions are "from"; currents "toward".
  function vectors(fr, name) {
    if (fr.vec) return fr.vec;
    const g = meta.grid, d = g.step * lay(name).stride, n = fr.w * fr.h;
    const u = new Float32Array(n), v = new Float32Array(n), m = new Float32Array(n);
    const mag = fr[DRAW[name].field], dir = name === 'wind' ? fr.wdir : name === 'waves' ? fr.wvdir : fr.curdir, turn = name === 'current' ? 0 : 180;
    for (let i = 0; i < n; i++) {
      if (!(mag[i] >= 0) || Number.isNaN(dir[i])) { m[i] = NaN; continue; }
      const t = (dir[i] + turn) * Math.PI / 180, s = name === 'waves' ? 1 : mag[i];
      u[i] = s * Math.sin(t); v[i] = s * Math.cos(t); m[i] = mag[i];
    }
    return (fr.vec = { u, v, m, w: fr.w, h: fr.h, lon0: g.lon0, lat1: g.lat1, d });
  }
  function setStill(on, why = null) {
    still = on; stillWhy = on ? why : null;
    renderStill();
    document.body.dataset.fcStill = on ? '1' : '';
    glw.setStill(on);
  }
  function renderStill() {
    const note = $('#fc-still'); if (!note) return;
    const closed = store.get('nvr-hot-still-closed', []);
    const show = !!active && !!stillWhy && !(Array.isArray(closed) && closed.includes(stillWhy));
    note.hidden = !show; note.replaceChildren();
    if (!show) return;
    const x = h('button.x', { type: 'button', 'aria-label': 'Close this note' }, '\u00d7');
    x.addEventListener('click', () => { const c = store.get('nvr-hot-still-closed', []); store.set('nvr-hot-still-closed', [...new Set([...(Array.isArray(c) ? c : []), stillWhy])]); renderStill(); });
    note.append(h('span.tx', STILL[stillWhy]), x);
  }
  let cur = null, showing = 0;
  // A forecast colour has been drawn since the forecast was switched on (any
  // of its layers): the seafloor on the high tier dims under it (map.js). It
  // stays set through an hour with no frame and a switch to another layer that
  // can be drawn, so the relief does not flash, and is cleared when the
  // forecast goes off or a layer that cannot be drawn this run comes on.
  let colourDrawn = false;
  // The layer now on cannot be drawn at all this run: no colour is drawn.
  function undrawn() { if (colourDrawn) { colourDrawn = false; deps.colourChanged?.(); } }
  async function show() {
    if (!active || !meta) return;
    const name = LAYER_OF[active], f = exactFrame(name, barMs), mine = ++showing;
    renderBar();
    // No forecast for this hour: the picture and its numbers go, and the bar
    // says why. Another hour's picture is never left on screen for it.
    if (f == null) { if (cur) { cur = null; clearBubbles(); if (glCfg) { glw.setLayer(glCfg); glw.afterGap(); } } return; }
    // The hour on screen stays until the new one has loaded: no blank frame.
    const fr = await loadFrame(name, f).catch(() => null);
    if (mine !== showing || !active || LAYER_OF[active] !== name) return;
    // This hour's picture could not be loaded (no signal): the earlier hour's
    // picture and numbers go too, so they are never shown as this hour's.
    if (!fr) { if (cur) { cur = null; clearBubbles(); if (glCfg) { glw.setLayer(glCfg); glw.afterGap(); } } return; }
    cur = fr;
    if (!colourDrawn) { colourDrawn = true; deps.colourChanged?.(); }
    glw.setFrame(fr, vectors(fr, name));
    renderBubbles();
    prefetch(name);
  }
  let prefetching = null;
  async function prefetch(name) {
    if (prefetching === name) return; prefetching = name;
    for (const k of lay(name).frames) { if (prefetching !== name) return; await loadFrame(name, k).catch(() => {}); }
  }

  // ---------- the numbers on the map ----------
  // At each buoy and a few fixed points: the forecast grid's own value for
  // that square and the hour shown. Never a buoy's measurement.
  const bubbleBox = $('#fc-bubbles');
  let bubbles = [];
  function bubbleText(name, fr, i) {
    if (name === 'wind') return Number.isFinite(fr.wspd[i]) ? `${Math.round(settings.speed(fr.wspd[i]))} ${settings.su()}` : null;
    if (name === 'waves') return Number.isFinite(fr.wave[i]) ? `${fr.wave[i].toFixed(1)} ft${Number.isFinite(fr.per[i]) ? ` · ${Math.round(fr.per[i])} s` : ''}` : null;
    return Number.isFinite(fr.cur[i]) ? `${fr.cur[i].toFixed(1)} kn` : null;
  }
  function renderBubbles() {
    if (numFade()) return renderFading();
    bubbleBox.replaceChildren(); bubbles = [];
    if (!active || !cur || cur.name !== LAYER_OF[active]) return;
    const name = cur.name;
    const pts = [...Object.values(measured?.stations || {}).filter(b => b.lat != null).map(b => ({ lat: b.lat, lon: b.lon, buoy: true })), ...POINTS.map(([lat, lon]) => ({ lat, lon }))];
    // A fixed point whose number would cover a name, a dot or another number
    // may show the grid's own value for a square a few miles off instead,
    // drawn at that square (CAND); a buoy's number stays at the buoy.
    for (const p of pts) {
      const cands = (p.buoy ? [[0, 0]] : CAND).map(([dy, dx]) => {
        const c = { lat: p.lat + dy, lon: p.lon + dx, off: !!(dy || dx) }, i = sample(cur, name, c.lon, c.lat), txt = i == null ? null : bubbleText(name, cur, i);
        return txt ? { ...c, txt } : null;
      }).filter(Boolean);
      if (!cands.length) continue;
      const el = h(`span.fcb${p.buoy ? '.buoy' : ''}`, cands[0].txt);
      bubbleBox.append(el); bubbles.push({ ...p, cands, el });
    }
    placeBubbles(); placeLater();
  }
  // All the numbers go: another layer, no forecast for the hour, the layer off.
  function clearBubbles() {
    if (numFade()) { for (const b of bubbles) fadeAway(b); bubbles = []; return; }
    bubbleBox.replaceChildren(); bubbles = [];
  }

  // ---------- the numbers fade on High (Stage 4, flag marks) ----------
  // A number comes and goes with an opacity fade (map.css: .fcb-f, and
  // .fcb-out while it is gone or going), never restarted while it runs. One
  // that must go fades out where it is on the map and gets the hidden
  // attribute once the fade has ended; one that must show loses the hidden
  // attribute first, then fades in. A point keeps its element from hour to
  // hour, so its number changes in place, without a blink. On Standard and
  // under reduced motion the numbers come and go as before: hidden at once,
  // and new elements each hour.
  const numFade = () => !!deps.fx?.('marks') && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  let numMs = 0;
  const fadeMs = () => (numMs ||= parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dur-2')) || 250);
  const leaving = new Set();
  let following = null;
  const keyOf = p => `${p.buoy ? 'b' : 'p'}${p.lat},${p.lon}`;
  const moveTo = (el, at) => { const tf = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px) translate(-50%, -50%)`; if (el.style.transform !== tf) el.style.transform = tf; };
  // renderBubbles on High: the same points and squares (keep the two alike),
  // with each point's element kept.
  function renderFading() {
    // A number drawn the Standard way has no key of its own: it is known by
    // its point, so it is kept or faded away like any other.
    const old = new Map(bubbles.map(b => [b.key ?? keyOf(b), b]));
    bubbles = [];
    if (active && cur && cur.name === LAYER_OF[active]) {
      const name = cur.name;
      const pts = [...Object.values(measured?.stations || {}).filter(b => b.lat != null).map(b => ({ lat: b.lat, lon: b.lon, buoy: true })), ...POINTS.map(([lat, lon]) => ({ lat, lon }))];
      for (const p of pts) {
        const cands = (p.buoy ? [[0, 0]] : CAND).map(([dy, dx]) => {
          const c = { lat: p.lat + dy, lon: p.lon + dx, off: !!(dy || dx) }, i = sample(cur, name, c.lon, c.lat), txt = i == null ? null : bubbleText(name, cur, i);
          return txt ? { ...c, txt } : null;
        }).filter(Boolean);
        if (!cands.length) continue;
        const key = keyOf(p), was = old.get(key);
        old.delete(key);
        // A new one waits hidden, at nothing, until it has a place.
        const el = was?.el || h(`span.fcb.fcb-f.fcb-out${p.buoy ? '.buoy' : ''}`, { hidden: true }, cands[0].txt);
        if (!was) bubbleBox.append(el);
        bubbles.push({ ...p, key, cands, el, ll: was?.ll || null });
      }
    }
    // A point with no number this hour.
    for (const b of old.values()) fadeAway(b);
    placeBubbles(); placeLater();
  }
  function fadeIn(b, at, txt, map) {
    const el = b.el;
    b.ll = map.unproject(at);
    if (el.textContent !== txt) el.textContent = txt;
    moveTo(el, at);
    if (el.hidden) {
      // Drawn once at nothing, then faded in.
      el.hidden = false;
      void getComputedStyle(el).opacity;
      el.classList.remove('fcb-out');
    } else if (el.classList.contains('fcb-out')) { clearTimeout(el._fcbT); el.classList.remove('fcb-out'); }
  }
  function fadeOut(b, map) {
    const el = b.el;
    if (el.hidden) return;
    if (!el.classList.contains('fcb-out')) { el.classList.add('fcb-out'); el._fcbT = setTimeout(() => { el.hidden = true; }, fadeMs() + 20); }
    if (b.ll) moveTo(el, map.project(b.ll));
  }
  // A number that is no longer one of the layer's: it fades out, then goes.
  function fadeAway(b) {
    const el = b.el;
    clearTimeout(el._fcbT);
    if (el.hidden) { el.remove(); return; }
    el.classList.add('fcb-out'); leaving.add(b);
    el._fcbT = setTimeout(() => { leaving.delete(b); el.remove(); }, fadeMs() + 20);
    const map = getMap();
    if (map && following !== map) { following = map; map.on('move', () => { for (const x of leaving) if (x.ll) moveTo(x.el, map.project(x.ll)); }); }
  }
  // A step down to Standard, or reduced motion turned on: every fade ends
  // now, and the numbers carry on the Standard way. Reduced motion turned
  // off again: the numbers fade from now on. Those drawn the Standard way
  // meanwhile take their point as their key, so the next hour keeps their
  // elements; one hidden waits faded out, to fade in when it shows.
  function marksChanged() {
    if (numFade()) {
      for (const b of bubbles) { b.key ??= keyOf(b); if (b.el.hidden) b.el.classList.add('fcb-out'); b.el.classList.add('fcb-f'); }
      return;
    }
    for (const b of leaving) { clearTimeout(b.el._fcbT); b.el.remove(); }
    leaving.clear();
    for (const b of bubbles) {
      const el = b.el;
      clearTimeout(el._fcbT);
      if (el.classList.contains('fcb-out') && !el.hidden) el.hidden = true;
      el.classList.remove('fcb-f', 'fcb-out');
    }
  }
  matchMedia('(prefers-reduced-motion: reduce)').addEventListener?.('change', marksChanged);
  // For the tests: the numbers' fades.
  const numberStats = () => ({
    fade: numFade(), shown: bubbles.filter(b => !b.el.hidden && !b.el.classList.contains('fcb-out')).length,
    going: bubbles.filter(b => !b.el.hidden && b.el.classList.contains('fcb-out')).length, hidden: bubbles.filter(b => b.el.hidden).length, leaving: leaving.size,
  });
  let laterT = null;
  function placeLater() { clearTimeout(laterT); laterT = setTimeout(() => { placeBubbles(); laterT = setTimeout(placeBubbles, 900); }, 350); }
  // Each number's size on screen, by its text (Stage 3, 20 Dec 2026). It was
  // read from the page for every square tried, on every frame of a pan: a
  // fresh layout each time, most of a pan's cost with a forecast on. Now each
  // text is measured once, all in one pass, and again when the fonts change.
  const sizes = new Map(), sizeKey = (b, txt) => `${b.buoy ? 1 : 0}|${txt}`;
  function measure() {
    const need = new Map();
    for (const b of bubbles) for (const c of b.cands) { const k = sizeKey(b, c.txt); if (!sizes.has(k) && !need.has(k)) need.set(k, h(`span.fcb${b.buoy ? '.buoy' : ''}`, { style: 'visibility:hidden' }, c.txt)); }
    if (!need.size) return;
    if (sizes.size > 4000) sizes.clear();
    bubbleBox.append(...need.values());
    // Only sizes read where the numbers show are kept: a box out of the page
    // reads 0, and the numbers then use the stand-in size, as before.
    for (const [k, el] of need) { const w = el.offsetWidth, ht = el.offsetHeight; if (w && ht) sizes.set(k, { w, h: ht }); }
    for (const el of need.values()) el.remove();
  }
  document.fonts?.addEventListener?.('loadingdone', () => { sizes.clear(); placeBubbles(); });
  // Buoys first; a number that would sit on another is left out. Where each
  // goes is decided first, then the page is written once.
  function placeBubbles() {
    const map = getMap(); if (!map || !bubbles.length) return;
    measure();
    const box = map.getContainer().getBoundingClientRect(), W = box.width, shown = [];
    // Clear of the scale at the top and the notes and time bar at the bottom.
    const edge = (sel, side, fallback) => { const el = document.querySelector(sel); const r = el && !el.hidden && el.offsetParent ? el.getBoundingClientRect() : null; return r ? r[side] - box.top : fallback; };
    const top = Math.max(14, edge('#fc-legend', 'bottom', 0) + 14, edge('.tools', 'bottom', 0) + 14), bottom = Math.min(box.height - 14, edge('.joinbar', 'top', box.height) - 14, edge('#timebar', 'top', box.height) - 14);
    // A number never sits on one of the Hot Map's gold dots (plan 3a).
    const dots = deps.dotPoints?.() || [];
    // Nor on a landmark, city or town name, or a station's label with its
    // reading time: the name or label wins (red team P16, P18).
    const names = deps.labelBoxes?.() || [];
    // Nor on the ring of a tapped point while its forecast card is open.
    const ring = deps.ringPoint?.() || null;
    const plan = [];
    for (const b of bubbles) {
      let at = null, txt = null;
      for (const c of b.cands) {
        // A square off the point is used only where the map shows water.
        if (c.off && !isWater(c.lon, c.lat)) continue;
        const p = map.project([c.lon, c.lat]), s = sizes.get(sizeKey(b, c.txt));
        const hw = (s?.w || 74) / 2 + 2, hh = (s?.h || 22) / 2 + 1;
        const hit = p.x - hw < 4 || p.y - hh < top || p.x + hw > W - 4 || p.y + hh > bottom || shown.some(q => Math.abs(q.x - p.x) < 74 && Math.abs(q.y - p.y) < 26)
          || dots.some(q => Math.abs(q.x - p.x) < 44 && Math.abs(q.y - p.y) < 16)
          || (ring && Math.abs(ring.x - p.x) < hw + 16 && Math.abs(ring.y - p.y) < hh + 16)
          || names.some(r => p.x + hw > r.x0 && p.x - hw < r.x1 && p.y + hh > r.y0 && p.y - hh < r.y1);
        if (!hit) { at = p; txt = c.txt; break; }
      }
      plan.push([b, at, txt]); if (at) shown.push(at);
    }
    const fade = numFade();
    for (const [b, at, txt] of plan) {
      if (fade) { if (at) fadeIn(b, at, txt, map); else fadeOut(b, map); continue; }
      if (!at) { if (!b.el.hidden) b.el.hidden = true; continue; }
      if (b.el.textContent !== txt) b.el.textContent = txt;
      if (b.el.hidden) b.el.hidden = false;
      const tf = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px) translate(-50%, -50%)`;
      if (b.el.style.transform !== tf) b.el.style.transform = tf;
    }
  }

  // ---------- the forecast's part of the time bar ----------
  // The bar itself (hour, steps, Play) belongs to the page; here: which
  // forecast is drawn for the bar's hour, or why none is, and the legend.
  const NAME = { wind: 'Wind', waves: 'Waves', current: 'Currents' };
  function gapText(name, t) {
    const l = lay(name), k = kOf(t), nm = NAME[name];
    if (!l?.ok) return `${nm}: ${l?.why || 'not available at this update'}`;
    if (k < 0) return `${nm}: this forecast starts at ${fmtDay(hourIso(0))} ${fmtTime(hourIso(0))}`;
    if (k > l.frames[l.frames.length - 1]) return `${nm}: no forecast this far ahead; it runs to ${fmtDay(hourIso(l.frames[l.frames.length - 1]))} ${fmtTime(hourIso(l.frames[l.frames.length - 1]))}`;
    return `${nm}: no forecast for ${fmtTime(t)}. ${name === 'wind' ? 'The Weather Service grid gives every 3 hours this far ahead' : 'The source has no frame for this hour'}, and nothing is filled in.`;
  }
  function renderBar() {
    const el = $('#fc-src');
    if (!active) { if (el) { el.textContent = ''; el.hidden = true; } renderBand(); return; }
    if (!meta) return;
    const name = LAYER_OF[active], f = exactFrame(name, barMs);
    el.hidden = false;
    el.textContent = f != null ? `${NAME[name]} forecast: ${srcLine(name, hourIso(f))}` : gapText(name, barMs);
    el.classList.toggle('nr', f == null);
    renderLegend(name);
    renderBand();
  }
  function renderLegend(name) {
    const b = BREAKS[name], u = name === 'wind' ? settings.su() : UNIT[name];
    const conv = v => (name === 'wind' ? Math.round(settings.speed(v)) : v);
    // The wave bubbles read "1.2 ft · 5 s": under the title, say what the
    // seconds are (red team P27).
    $('#fc-legend').replaceChildren(h('span.lt', h('span.l1', `${TITLE[name]}, ${u}`), name === 'waves' ? h('span.per', 's = ', termButton(h, 'period')) : null),
      ...CHIP.map((c, i) => h(`span.sw2${i >= 4 ? '.dk' : ''}`, { style: `background:${c}` }, i === 0 ? `<${conv(b[0])}` : i === CHIP.length - 1 ? `${conv(b[b.length - 1])}+` : `${conv(b[i - 1])}`)));
    $('#fc-legend').hidden = false;
  }
  // The hours inside the visitor's limits, for the place open in the panel,
  // one mark per hour of the time bar.
  let bandRows = null;
  function renderBand() {
    const el = $('#fc-band'); el.replaceChildren();
    const hrs = deps.timeline?.() || [];
    if (!meta || !bandRows || !hrs.length) { el.hidden = true; return; }
    el.hidden = false;
    const byAt = new Map(bandRows.map(r => [Date.parse(r.at), r]));
    for (const t of hrs) {
      const r = byAt.get(t), c = r && checkLimits(r, settings.limits(), settings);
      el.append(h(`i.${c ? c.state : 'none'}`, { title: c ? c.text : '' }));
    }
  }
  // The page's time bar moved.
  function setTime(t) { barMs = t; if (active) show(); else renderBar(); followBar(); }
  document.addEventListener('visibilitychange', () => { if (document.hidden) glw.stop(); else glw.kick(); });

  async function setLayer(id, on) {
    if (on) {
      for (const x of LAYER_IDS) if (x !== id) { const b = document.querySelector(`#layer-list [data-layer="${x}"]`); if (b) b.checked = false; }
      const name = LAYER_OF[id];
      active = id; cur = null; clearBubbles();
      // The Hot Map's heat and dots stay on over the forecast (plan 3a): the
      // wash is drawn under them, and its own key sits beside theirs.
      document.body.classList.add('fc-on'); deps.barChanged?.();
      try { await loadMeta(); } catch { $('#fc-src').textContent = 'The forecast could not be loaded. Try again with a signal.'; return false; }
      if (active !== id) return null;
      const l = lay(name);
      if (!attach()) return null;
      const b = BREAKS[name], vmax = b[b.length - 1] * 1.3;
      // Each colour sits at the middle of its step, and blends to the next.
      const stops = [b[0] / 2, ...b.slice(1).map((x, i) => (x + b[i]) / 2), b[b.length - 1] * 1.15];
      glCfg = { name, ...DRAW[name], vmax, colors: WASH, stops, alpha: WASH_ALPHA, grid: meta.grid, stride: l?.stride || 1 };
      glw.setLayer(glCfg);
      if (!l?.ok) { undrawn(); renderBar(); return false; }
      loadMeasured().then(() => { if (active === id) renderBubbles(); });
      if (reduced) setStill(true, 'reduced');
      else if (!glw.canDrawMarks()) setStill(true, 'nomarks');
      else if (still && stillWhy) setStill(true, stillWhy);
      await show();
      return true;
    } else if (active === id) {
      active = null; cur = null; glCfg = null; colourDrawn = false; showing++; document.body.classList.remove('fc-on'); $('#fc-legend').hidden = true;
      clearBubbles(); renderStill();
      glw.stop(); glw.setLayer(null); renderBar(); deps.barChanged?.();
    }
  }
  function moved() { if (!active) return; glw.moved(); placeBubbles(); }
  function moving() { }

  // ---------- the forecast at a point and an hour ----------
  // Wind, gusts, waves, current, water temperature and salinity from the
  // forecast grid's own square at (lon, lat), for exactly the hour t (ms).
  // Each part is null with a reason when the source has no value there or
  // no frame for that hour; nothing from another hour or square is used.
  async function valuesAt(lon, lat, t) {
    await loadMeta();
    const at = new Date(t).toISOString();
    const get = async name => {
      const f = exactFrame(name, t);
      if (f == null) return { why: lay(name)?.ok ? `no ${name === 'water' ? 'Bay model' : name} forecast for this hour` : (lay(name)?.why || 'not available') };
      const fr = await loadFrame(name, f).catch(() => null);
      if (!fr) return { why: 'the forecast could not be loaded' };
      const i = sample(fr, name, lon, lat);
      return i == null ? { why: 'outside the forecast grid' } : { fr, i, f };
    };
    const [w, v, c, t2] = await Promise.all(['wind', 'waves', 'current', 'water'].map(get));
    const val = (x, f) => (x?.fr && Number.isFinite(x.fr[f][x.i]) ? x.fr[f][x.i] : null);
    const part = (x, name, fields) => {
      if (!x.fr) return { why: x.why };
      const o = Object.fromEntries(fields.map(f => [f, val(x, f)]));
      if (o[fields[0]] == null) return { why: 'not forecast here' };
      return { ...o, src: srcLine(name, at) };
    };
    return { at, wind: part(w, 'wind', ['wspd', 'gust', 'wdir']), waves: part(v, 'waves', ['wave', 'per', 'wvdir']), current: part(c, 'current', ['cur', 'curdir']), water: part(t2, 'water', ['water', 'salt']) };
  }
  // The issue time for an hour: the grid's earlier issue covers the hours
  // just before the newest one starts.
  function issuedFor(name, at) { const l = lay(name); return (at && l?.earlier?.[at.replace('.000Z', 'Z')]) || l?.issued; }
  function srcLine(name, at) { const l = lay(name); if (!l?.ok) return l?.why || 'not available'; const is = issuedFor(name, at); return `${l.short}, ${is ? `issued ${fmtDay(is)} ${fmtTime(is)}` : `${fmtDay(l.run)} ${fmtTime(l.run)} run`}`; }
  const sp = kn => `${Math.round(settings.speed(kn))} ${settings.su()}`;
  // Tap anywhere on the water: the forecast there for the bar's hour, on
  // every view (red team P30). The nearest reporting buoy's measured wind is
  // added only when the bar is on the current hour, with its time and age.
  // The card is the table's folded first state: "Full table" opens the
  // hour-by-hour table for exactly this point (Corey, 19 Dec 2026).
  async function tapCard(lngLat, t = barMs, isNow = false) {
    let d;
    try { await loadMeta(); d = await valuesAt(lngLat.lng, lngLat.lat, t); } catch { return h('div.fcpop', h('p.sub', 'The forecast could not be loaded. Try again with a signal.')); }
    const rows = [];
    const { wind: w, waves: v, current: c, water: tw } = d;
    rows.push(['Wind', w.wspd != null ? `${compass(w.wdir)} ${sp(w.wspd)}${w.gust != null ? `, gusts ${sp(w.gust)}` : ''}` : w.why, w.src || '']);
    rows.push(['Waves', v.wave != null ? `${v.wave.toFixed(1)} ft${v.per != null ? `, period ${v.per.toFixed(1)} s` : ''}${v.wvdir != null ? ` from ${compass(v.wvdir)}` : ''}` : v.why, v.src || '']);
    rows.push(['Current', c.cur != null ? `${c.cur.toFixed(2)} kn toward ${compass(c.curdir)}` : c.why, c.src || '']);
    rows.push(['Water', tw.water != null ? `${tw.water.toFixed(1)}°F${tw.salt != null ? `, salinity ${tw.salt.toFixed(1)} PSU` : ''}` : tw.why, tw.src || '']);
    // The whole table for this point, first under the hour so it is in sight
    // without scrolling: only where the job wrote the water squares' tables
    // (a forecast built before them has none).
    const full = meta?.water?.ok ? h('button.fcfull', { type: 'button', 'data-fcfull': `${lngLat.lat},${lngLat.lng}` }, 'Full table, hour by hour ›') : null;
    const box = h('div.fcpop', h('p.fch', h('span.tag', 'Forecast'), ` ${fmtDay(d.at)} ${fmtTime(d.at)}`), full,
      h('dl', ...rows.flatMap(([a, b, s2]) => [h('dt', a), h('dd', ...withTerms(h, b), s2 ? h('span.sub', s2) : null)])));
    await loadMeasured();
    const near = isNow ? nearestReporting(lngLat.lat, lngLat.lng) : null;
    if (near?.rep) {
      // The hourly light file's reading when the page has one (deps.liveReading).
      const r = deps.liveReading?.(near.rep.id, 'wind') || near.rep.b.readings?.wind;
      box.append(h('div.meas', h('p.fch', h('span.tag.m', 'Measured'), ` ${near.rep.b.name}, ${near.rep.mi.toFixed(1)} mi ${near.rep.dir}`),
        near.silent ? h('p.sub', `${near.silent.b.name} is not reporting; this is the nearest reporting buoy.`) : null,
        h('p', r?.ok ? [`Wind ${r.dir || ''} ${sp(r.speed)}${r.gust != null ? `, gusts ${sp(r.gust)}` : ''}, `, deps.whenEl ? deps.whenEl(r.at) : when(r.at)] : 'Wind: not reporting'),
        link(near.rep.b.link, 'NOAA buoy page')));
    } else if (near?.silent) box.append(h('div.meas', h('p.sub', `${near.silent.b.name}, ${near.silent.mi.toFixed(1)} mi ${near.silent.dir}, is not reporting, and no other buoy within 15 miles is.`)));
    box.append(h('p.sub', 'Each forecast is the source\'s value for its own square of water. Not for navigation.'));
    return box;
  }
  // A buoy is reporting when its wind, waves or water temperature came in.
  // The hourly light file's reading counts when the page has one (deps.liveReading).
  const reading = (b, id, k) => (id != null && deps.liveReading?.(id, k)) || b?.readings?.[k];
  const reporting = (b, id) => ['wind', 'waves', 'water_temperature'].some(k => reading(b, id, k)?.ok);
  // The buoys nearest a point: the nearest reporting one within `max` miles
  // (rep), and the nearest of all when it is nearer and not reporting
  // (silent), each with its distance and the compass way to it from the point.
  function nearestReporting(lat, lon, max = 15) {
    if (!measured) return null;
    let all = null, rep = null;
    for (const [id, b] of Object.entries(measured.stations || {})) {
      if (b.lat == null) continue;
      const mi = miles(lat, lon, b.lat, b.lon), x = { id, b, mi, dir: compass(bearing(lat, lon, b.lat, b.lon)) };
      if (!all || mi < all.mi) all = x;
      if (reporting(b, id) && (!rep || mi < rep.mi)) rep = x;
    }
    const ok = rep && rep.mi <= max ? rep : null;
    const silent = all && all !== rep && all.mi <= max && (!ok || all.mi < ok.mi) ? all : null;
    return ok || silent ? { rep: ok, silent } : null;
  }

  // ---------- tables for a spot, a buoy or any point on the water ----------
  // A network failure (no signal), as against a file the server does not
  // have (the forecast was not built): the first shows a saved copy, the
  // second "Forecast not available".
  const noSignal = e => !navigator.onLine || e instanceof TypeError || e?.offline;
  // The rows of one place from its three series, for the list view, the
  // daily view, the gold marks under the time bar and the wind flags.
  function rowsFrom(M, s) {
    const b = Date.parse(M.base);
    return M.table_hours.map((hr, x) => {
      const g = (o, f) => { const v = o?.v?.[f]?.[x]; return v == null ? null : v; };
      return { hr, at: new Date(b + hr * 3600000).toISOString(),
        wspd: g(s.n, 'wspd'), gust: g(s.n, 'gust'), wdir: g(s.n, 'wdir'), air: g(s.n, 'air'), sky: g(s.n, 'sky'),
        wave: g(s.w, 'wave'), per: g(s.w, 'per'), wvdir: g(s.w, 'wvdir'),
        water: g(s.c, 'water'), cur: g(s.c, 'cur'), curdir: g(s.c, 'curdir'), salt: g(s.c, 'salt') };
    });
  }
  // Each table file carries its run's "made" time. A page left open across
  // a new publish can get a newer run's file while it holds the older
  // meta.json: that file is read only with its own run's meta (fetched
  // again), never with the older one's hours, so two runs are never mixed.
  // If the files on the server are themselves from two runs (a publish
  // under way), nothing is shown.
  const runMetas = new Map();
  const stale = () => Object.assign(new Error('the forecast files are from two different runs'), { stale: true });
  async function metaOfRun(made) {
    if (!made || made === meta?.made) return meta;
    if (!runMetas.has(made)) {
      const p = getJson(`${base()}/meta.json`).then(m => { if (m.made !== made) throw stale(); return m; });
      runMetas.set(made, p); p.catch(() => runMetas.delete(made));
    }
    return runMetas.get(made);
  }
  async function placeRows(pid) {
    await Promise.all([loadMeta(), loadIndex()]);
    const key = index[pid]; if (!key) return null;
    const T = await loadTile(key), ref = T.places[pid];
    if (!ref) return null;
    const M = await metaOfRun(T.made);
    const get = g => (ref[g] ? T.series[ref[g][0]] : null);
    const series = { n: get('n'), w: get('w'), c: get('c') };
    return { rows: rowsFrom(M, series), ref, series, M };
  }
  // The water squares' tables (fc/water/): every water square's whole
  // table, keyed by exactly the square the tap card samples.
  let waterIx = null;
  const loadWaterIndex = () => (waterIx ||= getJson(`${base()}/water/index.json`).then(x => new Set(x)).catch(e => { waterIx = null; throw e; }));
  const waterTiles = {};
  function loadWaterTile(key) {
    const k = `${base()}/${key}`;
    if (!waterTiles[k]) { waterTiles[k] = getJson(`${base()}/water/${key}.json`); waterTiles[k].catch(() => { delete waterTiles[k]; }); }
    return waterTiles[k];
  }
  // The square of each group (n wind grid, w waves, c Bay model) at a
  // point, as sample() takes it: the same rounding and the same stride.
  const GROUP_OF = { n: 'wind', w: 'waves', c: 'water' };
  function squareOf(M, g, lat, lon) {
    const G = M.grid, st = M.layers?.[GROUP_OF[g]]?.stride || 1, d = G.step * st;
    const r = Math.round((G.lat1 - lat) / d), c = Math.round((lon - G.lon0) / d);
    const j = r * st, i = c * st;
    if (r < 0 || c < 0 || j >= G.ny || i >= G.nx) return null;
    const per = M.water?.per || Math.round((G.tile || 0.2) / G.step);
    return { key: `${Math.floor(j / per)}-${Math.floor(i / per)}`, sq: `${j},${i}` };
  }
  async function pointRows(lat, lon) {
    await loadMeta();
    let d = await pointFrom(meta, lat, lon);
    if (d.stale) {
      // A newer run's file: start again on that run's meta and files.
      waterIx = null; for (const k of Object.keys(waterTiles)) delete waterTiles[k];
      const M = await getJson(`${base()}/meta.json`);
      d = await pointFrom(M, lat, lon);
      if (d.stale) throw stale();
    }
    return d;
  }
  async function pointFrom(M, lat, lon) {
    if (!M.water?.ok) return { none: 'no-water' };
    const ix = await loadWaterIndex(), series = {}, ref = {};
    for (const g of ['n', 'w', 'c']) {
      const s = squareOf(M, g, lat, lon);
      if (!s || !ix.has(s.key)) { series[g] = null; continue; }
      const T = await loadWaterTile(s.key);
      if (T.made && T.made !== M.made) return { stale: true };
      series[g] = T[g]?.[s.sq] || null;
      if (series[g]) ref[g] = [`${g}:${s.sq}`, series[g].src ? +miles(lat, lon, series[g].src[0], series[g].src[1]).toFixed(1) : null];
    }
    if (!series.n && !series.w && !series.c) return { none: 'land' };
    return { rows: rowsFrom(M, series), ref, series, M };
  }

  // ---------- the last forecasts opened, kept for no signal ----------
  // Owners, 19 Dec 2026: the network first; each place's forecast, once
  // loaded, is kept whole on this device (the run's own times and steps
  // with that place's three series, all from one run), for the last 8
  // places opened. With no signal the kept copy shows, with "No signal.
  // Forecast issued ..." and the hours already gone greyed. A buoy's
  // measured readings are never kept: with no signal they say "No signal".
  const SAVE_KEY = 'nvr-hot-fc-saved', SAVE_N = 8, SAVE_CACHE = 'nvr-hot-fc-saved';
  const saveUrl = k => new URL(`fc-saved/${encodeURIComponent(k)}`, location.href).href;
  const slimMeta = M => ({ format: M.format, made: M.made, run: M.run, base: M.base, frames: M.frames, table_hours: M.table_hours, grid: M.grid,
    ...(M.water ? { water: { ok: M.water.ok, per: M.water.per } } : {}),
    layers: Object.fromEntries(Object.entries(M.layers || {}).map(([k, l]) => [k, { ok: l.ok, why: l.why, short: l.short, product: l.product, issued: l.issued, earlier: l.earlier, run: l.run, period_hours: l.period_hours, stride: l.stride }])) });
  // A point on the water is kept under its forecast squares (wind grid,
  // waves, Bay model), not the exact spot tapped, so a tap a few metres away
  // with no signal still finds it. The grid to work the squares out offline
  // is kept with the copies.
  const GRID_KEY = 'nvr-hot-fc-grid';
  const gridOf = M => ({ grid: M.grid, water: M.water ? { per: M.water.per } : null, layers: Object.fromEntries(Object.keys(GROUP_OF).map(g => [GROUP_OF[g], { stride: M.layers?.[GROUP_OF[g]]?.stride }])) });
  const pointKey = (M, lat, lon) => (M?.grid ? `sq:${['n', 'w', 'c'].map(g => squareOf(M, g, lat, lon)?.sq ?? '-').join('|')}` : null);
  const savedPointKey = (lat, lon) => pointKey(meta || store.get(GRID_KEY, {})[base()], lat, lon);
  async function keepCopy(pid, d) {
    if (!('caches' in self)) return;
    const k = `${base()}|${pid}`;
    try {
      const c = await caches.open(SAVE_CACHE);
      await c.put(saveUrl(k), new Response(JSON.stringify({ pid, base: base(), saved: new Date().toISOString(), meta: slimMeta(d.M), series: d.series, ref: d.ref }), { headers: { 'content-type': 'application/json' } }));
      const list = [k, ...store.get(SAVE_KEY, []).filter(x => x !== k)].slice(0, SAVE_N);
      store.set(SAVE_KEY, list);
      store.set(GRID_KEY, { ...store.get(GRID_KEY, {}), [base()]: gridOf(d.M) });
      // Anything kept that is no longer on the list (older ones, or the
      // list itself cleared) is removed.
      const want = new Set(list.map(saveUrl));
      for (const req of await c.keys()) if (!want.has(req.url)) await c.delete(req);
    } catch { /* no room on this device: nothing kept */ }
  }
  async function keptCopy(pid) {
    if (!('caches' in self)) return null;
    try {
      const r = await (await caches.open(SAVE_CACHE)).match(saveUrl(`${base()}|${pid}`));
      if (!r) return null;
      const x = await r.json();
      return { rows: rowsFrom(x.meta, x.series), ref: x.ref || {}, series: x.series, M: x.meta, offline: true };
    } catch { return null; }
  }

  // ---------- the table, its switches and what goes round it ----------
  // The issue time line of a source, for any run (a kept copy's own).
  function srcLineOf(M, name, at) {
    const l = M.layers?.[name]; if (!l?.ok) return l?.why || 'not available at this update';
    const is = (at && l.earlier?.[at.replace('.000Z', 'Z')]) || l.issued;
    return `${l.short}, ${is ? `issued ${fmtDay(is)} ${fmtTime(is)}` : `${fmtDay(l.run)} ${fmtTime(l.run)} run`}`;
  }
  // Values coloured from the map's own scale (the legend's chips), with
  // black or white text, whichever reads better. Never gold: gold is for the
  // chosen hour, headings and the visitor's limits (brief, 19 Dec 2026).
  const CHIPS = chipColours(SCALES);
  const shade = (v, scale) => {
    if (v == null || !scale) return '';
    const rgb = CHIPS[Math.min(CHIPS.length - 1, stepOf(v, scale))];
    return `background: rgb(${rgb.join(',')}); color: ${inkFor(rgb)}`;
  };
  function cell(v, txt, scale) { return h('td', { style: scale ? shade(v, scale) : null }, v == null ? '—' : txt); }
  // The list view's table in its box. If it is still wider than the screen
  // (a narrow phone with large text, or Your limits added), a line says it
  // scrolls sideways; the time column and the day names stay in view (red
  // team P29).
  function scrollable(table) {
    const wrap = h('div.fcwrap', { tabindex: '0', role: 'region', 'aria-label': 'Forecast table' }, table);
    const hint = h('p.sub.scrollhint', { hidden: true }, 'Swipe the table sideways for more columns ›');
    const check = () => { const more = wrap.scrollWidth > wrap.clientWidth + 2; hint.hidden = !more; wrap.classList.toggle('more', more && wrap.scrollLeft + wrap.clientWidth < wrap.scrollWidth - 2); };
    if ('ResizeObserver' in window) new ResizeObserver(check).observe(wrap);
    wrap.addEventListener('scroll', check, { passive: true });
    requestAnimationFrame(check);
    return [hint, wrap];
  }
  // The first row from which the wind runs every 3 hours: a row with no wind
  // after rows that had it, with wind again within the next 3 hours.
  function threeHourly(rs) {
    let seen = false;
    for (let i = 0; i < rs.length; i++) {
      if (rs[i].wspd != null) { seen = true; continue; }
      if (seen && rs.slice(i + 1, i + 3).some(r => r.wspd != null)) return i;
    }
    return null;
  }
  // The visitor's choices, kept on this device: the view (Hourly, Daily,
  // 7 days), the sideways table or the list down the page, and Basic or
  // Detailed. Speed units are nvr-hot-units, shared with the map.
  let views = store.get('nvr-hot-fcview', 'hours');
  const listOn = () => store.get('nvr-hot-fclist', false) === true;
  const detailOf = () => (store.get('nvr-hot-fcdetail', 'basic') === 'detailed' ? 'detailed' : 'basic');
  // The tables open now: each follows the time bar without being drawn again.
  const live = new Set();
  function followBar() {
    for (const e of [...live]) {
      if (!e.box.isConnected) { live.delete(e); continue; }
      const hr = Math.round((barMs - Date.parse(e.M.base)) / 3600000);
      if (e.hr === hr) continue;
      e.hr = hr; e.strip?.select(hr, { scroll: true });
    }
  }
  // The point's own words: "38.290° N, 76.280° W".
  const where = (lat, lon) => `${Math.abs(lat).toFixed(3)}° ${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(3)}° ${lon >= 0 ? 'E' : 'W'}`;
  // A measured reading's time and age, or "not reporting since ...".
  const at = r => (deps.whenEl ? deps.whenEl(r.at) : when(r.at));
  const notSince = r => (r?.last_good ? `not reporting since ${fmtDay(r.last_good)} ${fmtTime(r.last_good)}` : 'not reporting');
  // A buoy's newest measured reading, on top of its table: wind, waves,
  // water temperature, and pressure where the buoy reports it. Measured,
  // with the buoy and the time; never kept for no signal.
  function measuredHead(id, offline) {
    const box = h('div.fcmeas', h('p.fch', h('span.tag.m', 'Measured'), ` ${measured?.stations?.[id]?.name || `NOAA buoy ${id}`}`));
    if (offline) return box.append(h('p.nr', 'No signal. Measured readings are shown only with a signal.')), box;
    const b = measured?.stations?.[id];
    if (!b) return box.append(h('p.nr', 'This buoy\'s readings could not be loaded.')), box;
    if (!reporting(b, id)) box.append(h('p.nr', `${b.name} is not reporting.`));
    const line = (k, r, txt) => h('div.row', h('span.k', k), h('span.v', r?.ok ? [txt(r), h('span.sub', ' · ', at(r))] : h('span.nr', notSince(r))));
    const R = { wind: reading(b, id, 'wind'), waves: reading(b, id, 'waves'), water_temperature: reading(b, id, 'water_temperature') };
    if (R.wind) box.append(line('Wind', R.wind, r => `${r.dir ? `${r.dir} ` : ''}${sp(r.speed)}${r.gust != null ? `, gusts ${sp(r.gust)}` : ''}`));
    if (R.waves) box.append(line('Waves', R.waves, r => `${r.value.toFixed(1)} ft`));
    // The wave period is its own reading, with its own time.
    if (b.extra?.period) box.append(line('Period', b.extra.period, r => `${r.value.toFixed(1)} s`));
    if (R.water_temperature) box.append(line('Water', R.water_temperature, r => `${r.value.toFixed(1)}°F`));
    if (b.extra?.pressure) box.append(line('Pressure', b.extra.pressure, r => `${r.value.toFixed(1)} mb`));
    box.append(h('p.sub', link(b.link, 'NOAA buoy page')));
    return box;
  }
  // The hourly re-read: a kept buoy table's measured head is drawn again with
  // the newest readings; its table (scroll, chosen hour) is left as it is.
  function refreshHead(el) {
    const id = /^buoy:(.+)$/.exec(el?.dataset?.fc || '')?.[1], old = el?.querySelector('.fcmeas');
    if (!id || !old || !navigator.onLine) return;
    old.replaceWith(measuredHead(id, false));
  }
  // A point on the water: the nearest reporting buoy, how far and which way,
  // its newest measured wind and waves with the time, and a button to its
  // own table. A nearer buoy that is not reporting is named as such.
  function pointHead(lat, lon, offline) {
    const box = h('div.fcmeas');
    if (offline) return box.append(h('p.fch', h('span.tag.m', 'Measured')), h('p.nr', 'No signal. Buoy readings are shown only with a signal.')), box;
    if (!measured) return box.append(h('p.nr', 'The buoys\' readings could not be loaded.')), box;
    const n = nearestReporting(lat, lon);
    if (!n) return box.append(h('p.sub', 'No buoy within 15 miles of this point.')), box;
    if (!n.rep) return box.append(h('p.sub', `${n.silent.b.name}, ${n.silent.mi.toFixed(1)} mi ${n.silent.dir}, is not reporting, and no reporting buoy is within 15 miles of this point.`)), box;
    const b = n.rep.b, R = { wind: reading(b, n.rep.id, 'wind'), waves: reading(b, n.rep.id, 'waves') };
    box.append(h('p.fch', h('span.tag.m', 'Measured'), ` ${b.name}, ${n.rep.mi.toFixed(1)} mi ${n.rep.dir} of this point`));
    if (n.silent) box.append(h('p.sub', `${n.silent.b.name} (${n.silent.mi.toFixed(1)} mi ${n.silent.dir}) is not reporting; nearest reporting: ${b.name}.`));
    const part = (k, r, txt) => h('div.row', h('span.k', k), h('span.v', r?.ok ? [txt(r), h('span.sub', ' · ', at(r))] : h('span.nr', notSince(r))));
    if (R.wind) box.append(part('Wind', R.wind, r => `${r.dir ? `${r.dir} ` : ''}${sp(r.speed)}${r.gust != null ? `, gusts ${sp(r.gust)}` : ''}`));
    if (R.waves) box.append(part('Waves', R.waves, r => `${r.value.toFixed(1)} ft`));
    box.append(h('button.fcbtn', { type: 'button', 'data-fcbuoy-open': n.rep.id }, `${b.name}'s table ›`));
    return box;
  }
  // The sources under the table, each with its issue time.
  function sourceList(M, d) {
    const L = M.layers || {}, srcs = [];
    const dist = g => (d.ref[g]?.[1] != null ? `, its square's centre ${d.ref[g][1]} mi away` : '');
    // The times that come from an earlier issue of the same source, counted
    // by issue: anywhere in the table, not only the first hours (the 6-hourly
    // days can come from another file).
    const early = (name, one, many) => {
      if (!L[name]?.ok) return '';
      const by = new Map();
      for (const is of Object.values(L[name].earlier || {})) by.set(is, (by.get(is) || 0) + 1);
      return [...by].sort(([a], [b]) => a.localeCompare(b)).map(([is, n]) => ` ${n} ${n === 1 ? `${one} comes` : `${many} come`} from its earlier issue of ${fmtDay(is)} ${fmtTime(is)}.`).join('');
    };
    if (d.series.n) {
      srcs.push(h('li', `Wind, gust and air: ${srcLineOf(M, 'wind')}${dist('n')}.${early('wind', 'hour', 'hours')}`));
      srcs.push(h(`li${L.sky?.ok ? '' : '.nr'}`, `Sky: ${srcLineOf(M, 'sky')}.${early('sky', 'hour', 'hours')}`));
      srcs.push(h(`li${L.pop12?.ok ? '' : '.nr'}`, `Rain chance: ${srcLineOf(M, 'pop12')}, one value for each ${L.pop12?.period_hours || 12}-hour period, never spread over its hours.${early('pop12', 'period', 'periods')}`));
    } else srcs.push(h('li.nr', `Wind: ${L.wind?.ok ? 'the forecast grid has no value here.' : L.wind?.why || 'not available'}`));
    if (d.series.w) srcs.push(h('li', `Waves: ${srcLineOf(M, 'waves')}${dist('w')}.`));
    else srcs.push(h('li.nr', L.waves?.ok ? 'Waves: the wave model has no water within 2 squares of this place.' : `Waves: ${L.waves?.why || 'not available'}`));
    if (d.series.c) srcs.push(h('li', `Water temperature, current and salinity: ${srcLineOf(M, 'water')}${dist('c')}. The Bay model runs 48 hours ahead.`));
    else srcs.push(h('li.nr', L.water?.ok ? 'Water: the Bay model has no water within 2 squares of this place.' : `Water: ${L.water?.why || 'not available'}`));
    return h('ul.sub.fcsrc-list', ...srcs);
  }
  // The table for a place: a spot (its id), a buoy ("buoy:<id>") or a
  // point on the water ({point: {lat, lon}}, "pt:<lat>,<lon>"). Sideways
  // by default, or the list down the page; it follows the time bar, and a
  // tap on a column moves the bar.
  function section(pid, { buoy = null, point = null } = {}) {
    const box = h('section.fc', { 'data-fc': pid });
    box.append(h('h2', 'Forecast'), h('p.sub', 'Loading the forecast…'));
    const entry = { box, M: null, hr: null, strip: null };
    (async () => {
      let d = null, why = null;
      try {
        // No signal: the copy kept on this device, even when this visit
        // still holds the files in memory, so the page says so and shows
        // no measured reading.
        if (navigator.onLine === false) throw Object.assign(new Error('offline'), { offline: true });
        d = point ? await pointRows(point.lat, point.lon) : await placeRows(pid);
        if (d?.none) { why = d.none; d = null; }
      } catch (e) {
        if (noSignal(e)) { const k = point ? savedPointKey(point.lat, point.lon) : pid; d = k ? await keptCopy(k) : null; if (!d) why = 'signal'; } else why = 'failed';
      }
      if ((buoy || point) && !d?.offline && why !== 'signal') await loadMeasured(true);
      const head = buoy ? measuredHead(buoy, !!d?.offline || why === 'signal') : point ? pointHead(point.lat, point.lon, !!d?.offline || why === 'signal') : null;
      const title = h('h2', h('span.tag', 'Forecast'), point ? ' at this point' : buoy ? ' at this buoy' : ' for this place');
      if (!d) {
        const say = why === 'signal' ? 'No signal. This forecast has not been opened on this device before, so there is nothing to show until there is a signal.'
          : why === 'land' ? 'No forecast for this point: none of the forecasts has a square of water here.'
            : why === 'no-water' ? 'The hour-by-hour table for any point on the water is not in this forecast yet. Tap a spot or a buoy for its table.'
              : pid && !why ? 'No forecast for this place.' : 'Forecast not available. The forecast could not be built or loaded at this update, and nothing is filled in.';
        box.replaceChildren(...(head ? [head] : []), title, h('p.nr', say), h('p.sub', 'Not for navigation.'));
        return;
      }
      const L = d.M.layers || {};
      if (!['wind', 'waves', 'water'].some(k => L[k]?.ok)) {
        box.replaceChildren(...(head ? [head] : []), title, h('p.nr', 'Forecast not available. No forecast could be built at this update, and nothing is filled in.'), h('p.sub', 'Not for navigation.'));
        return;
      }
      if (!d.offline) keepCopy(point ? pointKey(d.M, point.lat, point.lon) : pid, d);
      entry.M = d.M; entry.hr = Math.round((barMs - Date.parse(d.M.base)) / 3600000);
      bandRows = d.offline ? null : d.rows.slice(0, d.M.frames); renderBand();
      const holder = h('div.fchold');
      const pickHour = hr => {
        const ms = Date.parse(d.M.base) + hr * 3600000;
        entry.hr = hr;
        // The bar moves to the column's hour; an hour the bar does not have
        // (already gone) puts the mark back on the bar's own hour.
        if (!deps.pickTime?.(ms)) { entry.hr = Math.round((barMs - Date.parse(d.M.base)) / 3600000); entry.strip?.select(entry.hr); }
      };
      const stripOpts = () => ({ series: d.series, meta: d.M, selectedHour: entry.hr, limits: settings.limits(), units: settings.units(), detail: detailOf(),
        onPickHour: pickHour, offline: d.offline ? { issued: L.wind?.issued || d.M.made, now: Date.now() } : null, scales: SCALES,
        place: point || (d.series.n?.src ? { lat: d.series.n.src[0], lon: d.series.n.src[1] } : null), sources: false });
      const draw = (keepScroll = false) => {
        const lim = settings.limits();
        const hasLim = Object.values(lim).some(v => v != null);
        const list = listOn();
        const tabs = h('div.fcviews', { role: 'group', 'aria-label': 'Forecast view' }, ...[['hours', 'Hourly'], ['days', 'Daily'], ['week', '7 days']].map(([id, t]) => h('button', { type: 'button', 'data-fcview': id, 'aria-pressed': String(views === id) }, t)));
        const switches = h('div.fcunits.fcswitch',
          h('button', { type: 'button', role: 'switch', 'data-fclist': '', 'aria-checked': String(list) }, 'List view'),
          ...(list ? [] : [h('span.sub', 'Rows: '), ...[['basic', 'Basic'], ['detailed', 'Detailed']].map(([id, t]) => h('button', { type: 'button', 'data-fcdetail': id, 'aria-pressed': String(detailOf() === id) }, t))]));
        const now = (d.offline ? -Infinity : Date.now() - 3600000);
        let main;
        if (views === 'days') {
          const days = new Map();
          const head2 = (...c) => h('thead', h('tr', ...c.map(x => { const [l, u] = Array.isArray(x) ? x : [x]; return h('th', ...withTerms(h, l), u ? h('span.u', u) : ''); })));
          const su = settings.su();
          for (const r of d.rows) { if (r.hr >= 72 || Date.parse(r.at) < now) continue; const day = fmtDay(r.at); if (!days.has(day)) days.set(day, []); days.get(day).push(r); }
          const mx = (rs, f) => rs.reduce((a, r) => (r[f] != null && (a == null || r[f] > a[f]) ? r : a), null);
          const mn = (rs, f) => rs.reduce((a, r) => (r[f] != null && (a == null || r[f] < a[f]) ? r : a), null);
          main = scrollable(h('table.fct', h('caption', 'Highest forecast hour of each day'), head2('Day', ['Wind', su], ['Gust', su], ['Waves', 'ft'], ['Air', '°F'], ['Water', '°F']),
            h('tbody', ...[...days.entries()].slice(0, 3).map(([day, rs]) => {
              const a = mx(rs, 'wspd'), g = mx(rs, 'gust'), wv = mx(rs, 'wave'), lo = mn(rs, 'air'), hi = mx(rs, 'air'), wl = mn(rs, 'water'), wh = mx(rs, 'water');
              return h('tr', h('th', day),
                cell(a?.wspd, a ? `${Math.round(settings.speed(a.wspd))} at ${fmtTime(a.at)}` : '', SCALES.breaks.wind), cell(g?.gust, g ? `${Math.round(settings.speed(g.gust))} at ${fmtTime(g.at)}` : '', SCALES.breaks.wind),
                cell(wv?.wave, wv ? `${wv.wave.toFixed(1)} at ${fmtTime(wv.at)}` : '', SCALES.breaks.waves), h('td', lo ? `${Math.round(lo.air)}–${Math.round(hi.air)}` : '—'), h('td', wl ? `${wl.water.toFixed(1)}–${wh.water.toFixed(1)}` : '—'));
            }))));
          entry.strip = null;
        } else if (list) {
          main = listTable(d, lim, hasLim, now);
          entry.strip = null;
        } else {
          const el = h('div.fcstrip');
          entry.strip = renderStrip(el, stripOpts());
          // Once on the page: Hourly opens at the time bar's hour (gold),
          // 7 days where the forecast turns 3-hourly.
          if (!keepScroll) {
            const th = d.M.table_hours, end = th.find((x, i) => i > 0 && x - th[i - 1] > 1);
            const k = views === 'week' ? entry.strip.columns.findIndex(hr => hr >= (end ?? Infinity)) : -1;
            const strip = entry.strip;
            // As soon as the table has its width (a closed sheet has none yet).
            const go = () => {
              if (entry.strip !== strip) return true;
              const w = el.querySelector('.fcs-wrap'), c = el.querySelector('th.fcs-hr');
              if (!w?.clientWidth || !c) return false;
              if (k >= 0) w.scrollLeft = Math.max(0, k * c.getBoundingClientRect().width);
              else strip.select(entry.hr, { scroll: true });
              return true;
            };
            if ('ResizeObserver' in window) { const ro = new ResizeObserver(() => { if (go()) ro.disconnect(); }); ro.observe(el); } else requestAnimationFrame(go);
          }
          main = [el];
        }
        holder.replaceChildren(...main);
        box.replaceChildren(...(head ? [head] : []), title, tabs, holder,
          h('div.fcunits', h('span.sub', 'Speed in '), ...['kn', 'mph'].map(u => h('button', { type: 'button', 'data-fcunit': u, 'aria-pressed': String(settings.units() === u) }, u)),
            h('button', { type: 'button', 'data-fclimits': '' }, hasLim ? 'Change my limits' : 'Set my limits')),
          switches,
          limitsForm(),
          ...(buoy && !d.offline ? [versus(buoy, d.rows), graphs(buoy)] : []),
          sourceList(d.M, d),
          h('p.sub', 'Your limits only compare your numbers with the forecast. They say nothing about whether to head out. Check the official marine forecast. Not for navigation.'));
      };
      box.addEventListener('click', e => {
        const t = e.target.closest('[data-fcview],[data-fcunit],[data-fclimits],[data-fcsave],[data-fcclear],[data-fclist],[data-fcdetail]');
        if (!t) return;
        if (t.dataset.fcview) { views = t.dataset.fcview; store.set('nvr-hot-fcview', views); }
        else if (t.dataset.fcunit) { settings.setUnits(t.dataset.fcunit); if (active) { renderBar(); renderBubbles(); } }
        else if (t.hasAttribute('data-fclimits')) { const f = box.querySelector('.limform'); f.hidden = !f.hidden; return; }
        else if (t.hasAttribute('data-fcsave')) { const f = box.querySelector('.limform'); const num = n => f.querySelector(`[name=${n}]`).value; settings.setLimits({ wind: settings.fromSpeed(num('wind')), gust: settings.fromSpeed(num('gust')), wave: num('wave') === '' ? null : Number(num('wave')), period: num('period') === '' ? null : Number(num('period')) }); }
        else if (t.hasAttribute('data-fcclear')) settings.setLimits({});
        else if (t.hasAttribute('data-fclist')) store.set('nvr-hot-fclist', !listOn());
        else if (t.dataset.fcdetail) store.set('nvr-hot-fcdetail', t.dataset.fcdetail);
        // kn/mph, Basic/Detailed and limits keep the table where it was.
        const sx = box.querySelector('.fcs-wrap')?.scrollLeft;
        const same = !!entry.strip && !t.dataset.fcview && !t.hasAttribute('data-fclist');
        draw(same);
        if (same && sx != null) { const w = box.querySelector('.fcs-wrap'); if (w) w.scrollLeft = sx; }
        // The switch tapped keeps the keyboard's place.
        const again = box.querySelector([...t.attributes].filter(a => a.name.startsWith('data-fc')).map(a => `[${a.name}${a.value ? `="${a.value}"` : ''}]`).join('') || 'x-none');
        again?.focus?.({ preventScroll: true });
        renderBand();
      });
      draw();
      live.add(entry);
    })();
    return box;
  }
  // The list down the page (the earlier table): one row per hour, kept for
  // screen readers and large text, behind "List view".
  function listTable(d, lim, hasLim, now) {
    const head = (...c) => h('thead', h('tr', ...c.map(x => { const [l, u] = Array.isArray(x) ? x : [x]; return h('th', ...withTerms(h, l), u ? h('span.u', u) : ''); })));
    const su = settings.su();
    const limCell = r => { const c = checkLimits(r, lim, settings); return c ? h(`td.lim.${c.state}`, c.text) : null; };
    // Hourly runs as far as the grid is hourly; after that, every 3 then 6 hours.
    const th = d.M.table_hours, hourlyEnd = th.find((x, i) => i > 0 && x - th[i - 1] > 1) ?? Infinity;
    const rs = d.rows.filter(r => (views === 'hours' ? r.hr < hourlyEnd : r.hr >= hourlyEnd) && Date.parse(r.at) >= now);
    let lastDay = null;
    // After about a day and a half the Weather Service grid gives wind
    // every 3 hours. The hours between stay empty (nothing is filled
    // in); they show a dot, and one line says why where it starts.
    const gapAt = threeHourly(rs), cols = hasLim ? 9 : 8;
    const wcell = (r, i, v, txt, scale) => (v == null && gapAt != null && i >= gapAt ? h('td.gap', { title: 'No value for this hour: the Weather Service grid gives wind and air every 3 hours here' }, '·') : cell(v, txt, scale));
    const B = SCALES.breaks;
    return scrollable(h('table.fct', h('caption', views === 'hours' ? 'Hour by hour, next 48 hours' : 'Every 3 hours, then every 6 hours, as the forecast grid gives them'),
      head('Time', ['Wind', su], ['Gust', su], 'Dir', ['Waves', 'ft'], ['Period', 's'], ['Air', '°F'], ['Water', '°F'], ...(hasLim ? ['Your limits'] : [])),
      h('tbody', ...rs.flatMap((r, i) => {
        const day = fmtDay(r.at), out = [];
        if (day !== lastDay) { out.push(h('tr.day', h('th', { colspan: cols }, h('span.d', day)))); lastDay = day; }
        if (i === gapAt) out.push(h('tr.gapnote', h('td', { colspan: cols }, h('span.d', 'Wind and air every 3 hours from here: that is how often the Weather Service grid gives them.'))));
        const c = checkLimits(r, lim, settings);
        out.push(h(`tr${c ? `.${c.state}` : ''}`, h('th', fmtTime(r.at)),
          wcell(r, i, r.wspd, String(Math.round(settings.speed(r.wspd))), B.wind), wcell(r, i, r.gust, String(Math.round(settings.speed(r.gust ?? 0))), B.wind), r.wdir == null ? wcell(r, i, null) : h('td', compass(r.wdir)),
          cell(r.wave, r.wave?.toFixed(1), B.waves), cell(r.per, r.per?.toFixed(1)), r.air == null ? wcell(r, i, null) : h('td', String(Math.round(r.air))), h('td', r.water == null ? '—' : r.water.toFixed(1)), limCell(r)));
        return out;
      }))));
  }
  // One place's forecast row for an hour (an ISO time on the hour), for the
  // wind and wave line and the "Strong wind" flag beside a rating. Null when
  // the forecast has no row for that exact hour (past its end, or between
  // the 3-hourly rows after the first day and a half): nothing is filled in.
  async function rowAt(pid, iso) {
    let d;
    try { d = await placeRows(pid); } catch { return null; }
    if (!d) return null;
    const ms = Date.parse(iso);
    const x = d.M === meta ? tableHours()[2].indexOf(ms) : d.rows.findIndex(r => Date.parse(r.at) === ms);
    return x >= 0 ? d.rows[x] : null;
  }
  function limitsForm() {
    const l = settings.limits(), su = settings.su();
    const v = x => (x == null ? '' : String(Math.round(settings.speed(x))));
    return h('div.limform', { hidden: true },
      h('p.sub', 'Your own numbers, kept on this device only. Leave any blank.'),
      h('label', `Wind up to (${su})`, h('input', { name: 'wind', type: 'number', inputmode: 'decimal', min: '0', value: v(l.wind) })),
      h('label', `Gusts up to (${su})`, h('input', { name: 'gust', type: 'number', inputmode: 'decimal', min: '0', value: v(l.gust) })),
      h('label', 'Waves up to (ft)', h('input', { name: 'wave', type: 'number', inputmode: 'decimal', min: '0', step: '0.5', value: l.wave ?? '' })),
      h('label', 'Wave period at least (s)', h('input', { name: 'period', type: 'number', inputmode: 'decimal', min: '0', value: l.period ?? '' })),
      h('div.acts', h('button.gold', { type: 'button', 'data-fcsave': '' }, 'Save my limits'), h('button', { type: 'button', 'data-fcclear': '' }, 'Clear')));
  }
  // Forecast against measured, at a buoy: the forecast hour closest to the
  // buoy's newest reading (within 90 minutes), side by side, never combined.
  function versus(id, rows) {
    const b = measured?.stations?.[id];
    const box = h('div.vs', h('h3', 'Forecast against measured'));
    if (!b) return box.append(h('p.nr', 'This buoy\'s readings could not be loaded.')), box;
    // The latest single readings from the hourly light file when the page
    // has one (deps.liveReading); the buoy's own file otherwise.
    const lr = k => deps.liveReading?.(id, k) || b.readings[k];
    const pairs = [
      ['Wind', lr('wind'), r => r.speed, 'wspd', v => sp(v)],
      ['Gust', lr('wind'), r => r.gust, 'gust', v => sp(v)],
      ['Waves', lr('waves'), r => r.value, 'wave', v => `${v.toFixed(1)} ft`],
      ['Wave period', b.extra?.period, r => r.value, 'per', v => `${v.toFixed(1)} s`],
      ['Air', b.extra?.air, r => r.value, 'air', v => `${v.toFixed(1)}°F`],
      ['Water', lr('water_temperature'), r => r.value, 'water', v => `${v.toFixed(1)}°F`],
    ];
    const tb = h('tbody');
    for (const [name, m, get, f, fmt] of pairs) {
      if (!m) continue;
      if (!m.ok || get(m) == null) { tb.append(h('tr', h('th', name), h('td', '—'), h('td.nr', m.last_good ? `Not reporting since ${when(m.last_good)}` : 'Not reporting'), h('td', ''))); continue; }
      const t = Date.parse(m.at);
      const r = rows.filter(x => x[f] != null).reduce((a, x) => (Math.abs(Date.parse(x.at) - t) < Math.abs(Date.parse(a?.at ?? 0) - t) ? x : a), null);
      const ok = r && Math.abs(Date.parse(r.at) - t) <= 90 * 60000;
      const mv = get(m), unitConv = f === 'wspd' || f === 'gust' ? v => settings.speed(v) : v => v;
      const diff = ok ? unitConv(mv) - unitConv(r[f]) : null;
      tb.append(h('tr', h('th', name),
        h('td', ok ? [h('span.tag', 'Forecast'), ` ${fmt(r[f])} for ${fmtTime(r.at)}`, ['wspd', 'gust', 'air'].includes(f) ? h('span.sub', ` (issued ${fmtTime(issuedFor('wind', r.at))})`) : ''] : h('span.nr', 'no forecast hour within 90 minutes')),
        h('td', [h('span.tag.m', 'Measured'), ` ${fmt(mv)}, `, deps.whenEl ? deps.whenEl(m.at) : when(m.at)]),
        h('td', diff == null ? '' : Math.abs(diff) < 0.05 ? 'the same' : `measured ${Math.abs(diff).toFixed(1)}${f === 'wave' ? ' ft' : f === 'per' ? ' s' : f === 'wspd' || f === 'gust' ? ' ' + settings.su() : '°F'} ${diff > 0 ? 'higher' : 'lower'}`)));
    }
    box.append(h('div.fcwrap', h('table.fct.vst', h('thead', h('tr', h('th', ''), h('th', 'Forecast'), h('th', 'Measured'), h('th', 'Difference'))), tb)),
      h('p.sub', `Measured: ${b.name} (NOAA buoy ${id}). Forecast: the squares named under the table.`));
    return box;
  }
  // The buoy's last 24 hours as measured: wind (speed and gust) and waves.
  function graphs(id) {
    const b = measured?.stations?.[id];
    if (!b?.series?.length) return h('p.nr', 'No readings from this buoy in the last 24 hours.');
    const s = b.series;
    return h('div.g24', h('h3', h('span.tag.m', 'Measured'), ' last 24 hours'),
      line2(s.filter(p => p.wspd != null).map(p => [p.at, settings.speed(p.wspd), p.gst == null ? null : settings.speed(p.gst)]), { unit: ` ${settings.su()}`, names: ['Wind', 'Gust'], label: `Wind and gusts measured at ${b.name}, last 24 hours` }),
      line2(s.filter(p => p.wvht != null).map(p => [p.at, p.wvht, null]), { unit: ' ft', names: ['Waves'], label: `Wave height measured at ${b.name}, last 24 hours` }),
      h('p.sub', `Every reading NOAA buoy ${id} sent in the last 24 hours, with the time measured.`));
  }
  // A small chart: one axis, one or two lines (solid gold, dashed white),
  // named in a legend, with a crosshair that reads out the values.
  function line2(pts, { unit, names, label }) {
    if (pts.length < 2) return h('p.nr', pts.length ? `${names[0]}: only one reading in the last 24 hours, too few to draw.` : `${names[0]}: this station sent no readings in the last 24 hours.`);
    const W = 340, H = 120, P = { l: 30, r: 8, t: 8, b: 20 };
    const xs = pts.map(p => Date.parse(p[0])), all = pts.flatMap(p => [p[1], p[2]]).filter(v => v != null);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = 0, y1 = Math.max(...all) * 1.1 || 1;
    const X = t => P.l + (t - x0) / (x1 - x0 || 1) * (W - P.l - P.r), Y = v => H - P.b - (v - y0) / (y1 - y0) * (H - P.t - P.b);
    const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('class', 'chart'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', label);
    const add = (n, a) => { const e = document.createElementNS(ns, n); for (const [k, v] of Object.entries(a)) e.setAttribute(k, v); svg.append(e); return e; };
    for (const v of [y0, y1 / 1.1 / 2, y1 / 1.1]) { add('line', { x1: P.l, x2: W - P.r, y1: Y(v), y2: Y(v), stroke: '#262626' }); add('text', { x: 2, y: Y(v) + 4, fill: '#a3a3a3', 'font-size': 10 }).textContent = v === 0 ? '0' : v.toFixed(v < 10 ? 1 : 0); }
    for (const [i, t] of [[0, x0], [1, x1]]) add('text', { x: X(t), y: H - 4, fill: '#a3a3a3', 'font-size': 10, 'text-anchor': i ? 'end' : 'start' }).textContent = fmtTime(new Date(t).toISOString());
    const path = j => pts.filter(p => p[j] != null).map((p, i) => `${i ? 'L' : 'M'}${X(Date.parse(p[0])).toFixed(1)},${Y(p[j]).toFixed(1)}`).join('');
    if (names[1]) add('path', { d: path(2), fill: 'none', stroke: '#fff', 'stroke-width': 1.5, 'stroke-dasharray': '4 3' });
    add('path', { d: path(1), fill: 'none', stroke: '#ebb92a', 'stroke-width': 2, 'stroke-linejoin': 'round' });
    const cross = add('line', { y1: P.t, y2: H - P.b, stroke: '#fff', opacity: 0 });
    const out = h('div.readout', { 'aria-live': 'polite' });
    const read = ev => {
      const r = svg.getBoundingClientRect(), px = (ev.clientX - r.left) / r.width * W;
      let b = 0; for (let i = 1; i < xs.length; i++) if (Math.abs(X(xs[i]) - px) < Math.abs(X(xs[b]) - px)) b = i;
      cross.setAttribute('x1', X(xs[b])); cross.setAttribute('x2', X(xs[b])); cross.setAttribute('opacity', 1);
      out.textContent = `${fmtDay(pts[b][0])} ${fmtTime(pts[b][0])}: ${names[0]} ${pts[b][1].toFixed(1)}${unit}${names[1] && pts[b][2] != null ? `, ${names[1]} ${pts[b][2].toFixed(1)}${unit}` : ''}`;
    };
    svg.addEventListener('pointerdown', read); svg.addEventListener('pointermove', e => { if (e.buttons || e.pointerType === 'mouse') read(e); });
    const legend = h('p.lg', h('span.l1'), ` ${names[0]}`, names[1] ? [' ', h('span.l2'), ` ${names[1]}`] : null, h('span.sub', ` (${unit.trim()})`));
    return h('div.c24', legend, svg, out);
  }

  // ---------- Conditions: the forecast card ----------
  async function conditionsDetail(regionBuoys) {
    const box = h('div');
    try { await Promise.all([loadMeta(), loadMeasured()]); } catch { return box.append(h('p.nr', 'The forecast could not be loaded. Try again with a signal.')), box; }
    const ids = regionBuoys.filter(id => measured?.stations?.[id]);
    let pick = store.get('nvr-hot-fcbuoy', ids[0]);
    if (!ids.includes(pick)) pick = ids[0];
    const chips = h('div.chips.fcbuoys', { role: 'group', 'aria-label': 'Buoy' }, ...ids.map(id => h('button', { type: 'button', 'data-fcbuoy': id, 'aria-pressed': String(id === pick) }, measured.stations[id].name)));
    const holder = h('div');
    const draw = async () => holder.replaceChildren(await section(`buoy:${pick}`, { buoy: pick }));
    chips.addEventListener('click', e => { const t = e.target.closest('[data-fcbuoy]'); if (!t) return; pick = t.dataset.fcbuoy; store.set('nvr-hot-fcbuoy', pick); for (const b of chips.children) b.setAttribute('aria-pressed', String(b.dataset.fcbuoy === pick)); draw(); });
    box.append(h('p.sub', 'Hour-by-hour forecast at each buoy, beside what the buoy is measuring now. Tap a buoy or the water on the map for its own forecast.'), chips, holder);
    if (ids.length) draw(); else box.append(h('p.nr', 'No buoy in this part of the Bay.'));
    return box;
  }
  function clearBand() { bandRows = null; renderBand(); }
  // Another group's forecast (the page swapped its dataset): what was
  // loaded from the old folder is put aside (kept, above) and the page
  // starts on the new folder. The layer shown is switched off; the page
  // switches it on again over the new folder.
  async function reset() {
    const was = active;
    if (was) await setLayer(was, false);
    if (meta && Date.now() - metaAt < KEEP_MS) kept.set(base(), { meta, index, tiles: Object.fromEntries(Object.entries(tiles).filter(([, p]) => tileOk.has(p))), frames, at: metaAt });
    else kept.delete(base());
    meta = null; metaP = null; measured = null; measuredP = null; index = null; indexP = null; cur = null; bandRows = null;
    tiles = {}; frames = {}; checking = null; metaAt = 0; waterIx = null; for (const k of Object.keys(waterTiles)) delete waterTiles[k]; live.clear();
    prefetching = null; runMetas.clear();
    return was;
  }
  // Frame timings, for the tests that measure how smoothly the layer draws.
  window.nvrForecastStats = { get: () => glw.stats(), reset: () => glw.resetStats(), holdMoving: on => glw.holdMoving(on) };
  return { refreshHead, reset, setLayer, moved, moving, tapCard, valuesAt, section, rowAt, conditionsDetail, nearestReporting, loadMeasured, measured: () => measured, reporting, active: () => active, drawn: () => !!active && colourDrawn, clearBand, settings, loadMeta, setTime, placeNumbers: () => placeBubbles(),
    // For the page's time bar: does the shown layer have a frame for hour t;
    // the forecast's run id and when it was made; the last hour it covers.
    hasFrame: t => !!active && exactFrame(LAYER_OF[active], t) != null, meta: () => meta, lastHour,
    pause: () => glw.stop(), resume: () => glw.kick(), stats: () => glw.stats(), resetStats: () => glw.resetStats(),
    // The quality tier changed (a silent step down to Standard): the layer
    // moves to the Standard way of drawing at its next frame.
    tierChanged: () => glw.tierChanged(),
    // The numbers' fades: whether they are on changed (Stage 4), and for the tests.
    marksChanged, numberStats,
    // Fetches a layer's picture for the hour on the bar, so a switch to it can
    // happen in one go (the crossfade in map.js, Stage 3). Draws nothing.
    preload: async id => { await loadMeta(); const name = LAYER_OF[id], f = name && exactFrame(name, barMs); if (f != null) await loadFrame(name, f); } };
}

// The compass bearing (degrees from north) from one point to another.
function bearing(la1, lo1, la2, lo2) {
  const r = Math.PI / 180, y = Math.sin((lo2 - lo1) * r) * Math.cos(la2 * r);
  const x = Math.cos(la1 * r) * Math.sin(la2 * r) - Math.sin(la1 * r) * Math.cos(la2 * r) * Math.cos((lo2 - lo1) * r);
  return (Math.atan2(y, x) / r + 360) % 360;
}
function miles(la1, lo1, la2, lo2) {
  const r = Math.PI / 180, a = Math.sin((la2 - la1) * r / 2) ** 2 + Math.cos(la1 * r) * Math.cos(la2 * r) * Math.sin((lo2 - lo1) * r / 2) ** 2;
  return 2 * 3958.8 * Math.asin(Math.sqrt(a));
}
