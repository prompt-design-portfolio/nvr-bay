// The Hot Map's forecasts: moving wind, wave and current layers, a 48-hour
// play bar, the forecast at any point tapped on the water, and hourly tables
// for every spot and buoy with the visitor's own limits.
//
// Everything here is read from files the job built from official forecasts
// (fc/meta.json says which, and when each was issued or run). A value shown
// is the source's own value for its square of water, in the steps written in
// meta.json; nothing is smoothed, filled in or estimated. Forecasts are
// always labelled "Forecast" with their source and time; buoy readings are
// labelled "Measured" with the buoy and time, and are never mixed with them.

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
// One gold scale, dim to bright, for speed or height. Each layer's steps.
const RAMP = ['rgba(255,255,255,0.45)', '#8a6d1c', '#b8860b', '#ebb92a', '#ffd966', '#fff1b8'];
const BREAKS = { wind: [5, 10, 15, 20, 25], waves: [1, 2, 3, 4, 6], current: [0.25, 0.5, 0.75, 1, 1.5] };
const UNIT = { wind: 'kn', waves: 'ft', current: 'kn' };
const bucket = (layer, v) => { const b = BREAKS[layer]; let i = 0; while (i < b.length && v >= b[i]) i++; return i; };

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
  const { h, $, fmtTime, fmtDay, link, store, getMap, onHour, ratingHours } = deps;
  const settings = makeSettings(store);
  let meta = null, metaP = null, measured = null, measuredP = null, index = null, indexP = null;
  const tiles = {}, frames = {};
  let active = null, fh = 0, playing = null, raf = null, still = false, particles = [], lastT = 0, slow = 0, frameMs = [];
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---------- loading ----------
  const getJson = async url => { const r = await fetch(url, { cache: 'no-cache' }); if (!r.ok) throw new Error(`${url}: ${r.status}`); return r.json(); };
  const loadMeta = () => (metaP ||= getJson('fc/meta.json').then(m => { meta = m; fh = firstHour(); return m; }).catch(e => { metaP = null; throw e; }));
  const loadMeasured = () => (measuredP ||= getJson('fc/measured.json').then(m => (measured = m)).catch(() => (measured = null)));
  const loadIndex = () => (indexP ||= getJson('fc/tables/index.json').then(x => (index = x)));
  const loadTile = key => (tiles[key] ||= getJson(`fc/tables/${key}.json`));
  const hourIso = k => new Date(Date.parse(meta.base) + k * 3600000).toISOString();
  // The first hour not yet over.
  function firstHour() { const k = Math.floor((Date.now() - Date.parse(meta.base)) / 3600000); return Math.max(0, Math.min(meta.frames - 1, k)); }
  const lay = name => meta?.layers?.[name];
  // The frame for an hour, or the newest earlier one the source has (the
  // label then names the hour it is for).
  function frameFor(name, k) {
    const l = lay(name); if (!l?.ok) return null;
    let best = null; for (const f of l.frames) if (f <= k) best = f;
    return best;
  }
  async function loadFrame(name, k) {
    const key = `${name}/${k}`;
    if (!frames[key]) frames[key] = (async () => {
      const res = await fetch(`fc/${name}/${String(k).padStart(2, '0')}.png`);
      if (!res.ok) throw new Error(key);
      const bmp = await createImageBitmap(await res.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
      const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
      const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0);
      const px = g.getImageData(0, 0, bmp.width, bmp.height).data;
      const chans = lay(name).channels, n = bmp.width * bmp.height;
      const out = { w: bmp.width, h: bmp.height, k, name };
      chans.forEach((c, ci) => {
        const a = new Float32Array(n);
        for (let i = 0; i < n; i++) { const b = px[i * 4 + ci]; a[i] = b === meta.missing ? NaN : b * c.step + c.offset; }
        out[c.field] = a;
      });
      return out;
    })().catch(e => { delete frames[key]; throw e; });
    return frames[key];
  }
  // The value of a frame at a position: the sampled square containing it.
  function sample(fr, name, lon, lat) {
    const g = meta.grid, st = lay(name).stride, d = g.step * st;
    const r = Math.round((g.lat1 - lat) / d), c = Math.round((lon - g.lon0) / d);
    if (r < 0 || c < 0 || r >= fr.h || c >= fr.w) return null;
    return r * fr.w + c;
  }

  // ---------- the moving layers ----------
  const canvas = $('#fc-canvas');
  const ctx2 = canvas.getContext('2d');
  let view = null; // screen transform, rebuilt when the map moves
  function buildView() {
    const map = getMap(); if (!map) return null;
    const dpr = Math.min(1.5, devicePixelRatio || 1), el = map.getContainer();
    const W = el.clientWidth, H = el.clientHeight;
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) { canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); }
    canvas.style.width = `${W}px`; canvas.style.height = `${H}px`;
    // No rotation or tilt on this map: x is linear in longitude and y in
    // Mercator latitude. Two projected points give the transform.
    const merc = lat => Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360));
    const a = map.project([-77, 38]), b = map.project([-76, 39]);
    const ax = (b.x - a.x), bx = a.x - ax * -77;
    const ay = (b.y - a.y) / (merc(39) - merc(38)), by = a.y - ay * merc(38);
    view = { W, H, dpr, ax, bx, ay, by, merc, x: lon => ax * lon + bx, y: lat => ay * merc(lat) + by,
      lon: x => (x - bx) / ax, lat: y => (Math.atan(Math.exp((y - by) / ay)) - Math.PI / 4) * 360 / Math.PI };
    return view;
  }
  function vel(fr, name, i) {
    if (name === 'wind') { const s = fr.wspd[i], d = fr.wdir[i]; if (!(s >= 0) || Number.isNaN(d)) return null; const t = (d + 180) * Math.PI / 180; return [s * Math.sin(t), s * Math.cos(t), s]; }
    if (name === 'current') { const s = fr.cur[i], d = fr.curdir[i]; if (!(s >= 0) || Number.isNaN(d)) return null; const t = d * Math.PI / 180; return [s * Math.sin(t), s * Math.cos(t), s]; }
    const hgt = fr.wave[i], d = fr.wvdir[i], p = fr.per[i]; if (!(hgt >= 0)) return null;
    if (Number.isNaN(d)) return [0, 0, hgt];
    const t = (d + 180) * Math.PI / 180, sp = Math.max(1.5, p || 2);
    return [sp * Math.sin(t), sp * Math.cos(t), hgt];
  }
  // On-screen speed in pixels a frame for one unit, per layer.
  const PX = { wind: 0.12, current: 2.2, waves: 0.35 };
  function spawn(p) {
    p.x = Math.random() * view.W; p.y = Math.random() * view.H; p.age = Math.floor(Math.random() * 80);
  }
  function count() { const n = Math.round(view.W * view.H / (LAYER_OF[active] === 'waves' ? 900 : 380)); return Math.max(LAYER_OF[active] === 'waves' ? 200 : 400, Math.min(slow > 0 ? 700 : 1400, n)); }
  function step(now) {
    raf = null;
    if (!active || document.hidden || deps.panelFull()) return;
    const name = LAYER_OF[active], fr = cur;
    if (!fr || fr.name !== name || !view) return schedule();
    const dt0 = lastT ? now - lastT : 16; lastT = now;
    frameMs.push(dt0); if (frameMs.length > 90) frameMs.shift();
    // Holding under 20 frames a second for 3 seconds: fewer particles, then
    // the still arrows.
    if (frameMs.length === 90) {
      const avg = frameMs.reduce((a, b) => a + b, 0) / 90;
      if (avg > 50) { slow++; frameMs = []; if (slow >= 2) { setStill(true, 'This phone is drawing slowly, so the layer shows still arrows.'); return; } particles.length = Math.min(particles.length, 1200); }
    }
    const g = ctx2, dpr = view.dpr;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.globalCompositeOperation = 'destination-in'; g.fillStyle = name === 'waves' ? 'rgba(0,0,0,0.8)' : 'rgba(0,0,0,0.9)'; g.fillRect(0, 0, view.W, view.H);
    g.globalCompositeOperation = 'source-over';
    const n = count();
    while (particles.length < n) { const p = {}; spawn(p); particles.push(p); }
    const paths = RAMP.map(() => new Path2D());
    const k = PX[name];
    for (const p of particles) {
      p.age++;
      const i = sample(fr, name, view.lon(p.x), view.lat(p.y));
      const v = i == null ? null : vel(fr, name, i);
      if (!v || p.age > 90) { spawn(p); continue; }
      const nx = p.x + v[0] * k * 3, ny = p.y - v[1] * k * 3;
      const path = paths[bucket(name, v[2])];
      if (name === 'waves') {
        // A short crest across the direction of travel.
        const len = Math.hypot(v[0], v[1]) || 1, cx = -v[1] / len * 4, cy = -v[0] / len * 4;
        path.moveTo(nx - cx, ny + cy); path.lineTo(nx + cx, ny - cy);
      } else { path.moveTo(p.x, p.y); path.lineTo(nx, ny); }
      p.x = nx; p.y = ny;
      if (nx < 0 || ny < 0 || nx > view.W || ny > view.H) spawn(p);
    }
    g.lineWidth = name === 'waves' ? 1.6 : 1.2; g.lineCap = 'round';
    paths.forEach((path, b) => { g.strokeStyle = RAMP[b]; g.stroke(path); });
    schedule();
  }
  const schedule = () => { if (!raf && active && !still) raf = requestAnimationFrame(step); };
  function clear() { ctx2.setTransform(1, 0, 0, 1, 0, 0); ctx2.clearRect(0, 0, canvas.width, canvas.height); }
  // The still version: an arrow every 44 px, length and brightness by value.
  function drawStill() {
    if (!active || !cur || cur.name !== LAYER_OF[active] || !buildView()) return;
    clear();
    const name = LAYER_OF[active], g = ctx2; g.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
    for (let y = 22; y < view.H; y += 44) for (let x = 22; x < view.W; x += 44) {
      const i = sample(cur, name, view.lon(x), view.lat(y)); const v = i == null ? null : vel(cur, name, i);
      if (!v) continue;
      const len = Math.hypot(v[0], v[1]); if (!len) { g.fillStyle = RAMP[bucket(name, v[2])]; g.fillRect(x - 2, y - 2, 4, 4); continue; }
      const ux = v[0] / len, uy = -v[1] / len, L = 9 + Math.min(10, bucket(name, v[2]) * 2);
      g.strokeStyle = RAMP[bucket(name, v[2])]; g.lineWidth = 2; g.beginPath();
      g.moveTo(x - ux * L, y - uy * L); g.lineTo(x + ux * L, y + uy * L);
      g.moveTo(x + ux * L, y + uy * L); g.lineTo(x + ux * L - ux * 5 - uy * 4, y + uy * L - uy * 5 + ux * 4);
      g.moveTo(x + ux * L, y + uy * L); g.lineTo(x + ux * L - ux * 5 + uy * 4, y + uy * L - uy * 5 - ux * 4);
      g.stroke();
    }
  }
  function setStill(on, why = null) {
    still = on; canvas.dataset.still = on ? '1' : '';
    const note = $('#fc-still'); if (note) { note.hidden = !why; note.textContent = why || ''; }
    if (on) { if (raf) cancelAnimationFrame(raf); raf = null; drawStill(); } else { clear(); schedule(); }
  }
  let cur = null;
  async function show() {
    if (!active) return;
    const name = LAYER_OF[active], f = frameFor(name, fh);
    renderBar();
    if (f == null) { cur = null; clear(); return; }
    cur = await loadFrame(name, f);
    if (!active || LAYER_OF[active] !== name) return;
    buildView();
    if (still) drawStill(); else { particles = []; clear(); schedule(); }
    prefetch(name);
  }
  let prefetching = null;
  async function prefetch(name) {
    if (prefetching === name) return; prefetching = name;
    for (const k of lay(name).frames) { if (prefetching !== name) return; await loadFrame(name, k).catch(() => {}); }
  }

  // ---------- the play bar ----------
  const bar = $('#fcbar');
  function renderBar() {
    if (!meta || !active) return;
    const name = LAYER_OF[active], l = lay(name), f = frameFor(name, fh);
    requestAnimationFrame(() => document.body.style.setProperty('--fcb', `${bar.offsetHeight + 8}px`));
    const sl = $('#fc-slider'); sl.max = String(meta.frames - 1); sl.value = String(fh);
    const at = hourIso(fh);
    $('#fc-label').textContent = `${fmtDay(at)} ${fmtTime(at)}`;
    const src = l?.ok ? srcLine(name, hourIso(f ?? fh)) : 'not available this run';
    $('#fc-kind').textContent = 'Forecast';
    $('#fc-src').textContent = f == null ? `${name === 'wind' ? 'Wind' : name === 'waves' ? 'Waves' : 'Currents'}: no forecast for this hour · ${src}`
      : f !== fh ? `${name === 'wind' ? 'Wind' : name === 'waves' ? 'Waves' : 'Currents'} for ${fmtTime(hourIso(f))} (the grid's last time before this hour) · ${src}` : src;
    $('#fc-play').textContent = playing ? 'Pause' : 'Play';
    $('#fc-play').setAttribute('aria-pressed', String(!!playing));
    renderLegend(name);
    renderBand();
  }
  function renderLegend(name) {
    const b = BREAKS[name], u = name === 'wind' ? settings.su() : UNIT[name];
    const conv = v => (name === 'wind' ? Math.round(settings.speed(v)) : v);
    $('#fc-legend').replaceChildren(h('span.lt', name === 'wind' ? 'Wind' : name === 'waves' ? 'Wave height' : 'Current'),
      ...RAMP.map((c, i) => h('span.sw2', { style: `background:${c}` }, i === 0 ? `<${conv(b[0])}` : i === RAMP.length - 1 ? `${conv(b[b.length - 1])}+` : `${conv(b[i - 1])}`)), h('span.lt', u));
    $('#fc-legend').hidden = false;
  }
  // The hours inside the visitor's limits, for the place open in the panel.
  let bandRows = null;
  function renderBand() {
    const el = $('#fc-band'); el.replaceChildren();
    if (!meta || !bandRows) { el.hidden = true; return; }
    el.hidden = false;
    for (let k = 0; k < meta.frames; k++) {
      const r = bandRows[k], c = r && checkLimits(r, settings.limits(), settings);
      el.append(h(`i.${c ? c.state : 'none'}`, { title: c ? c.text : '' }));
    }
  }
  function setFh(k, fromSlider = false) {
    fh = Math.max(0, Math.min(meta.frames - 1, k));
    // The heat follows when the hour is one the ratings cover.
    const hrs = ratingHours(); const at = Date.parse(hourIso(fh));
    const ri = hrs ? hrs.findIndex(x => Date.parse(x) === at) : -1;
    if (ri >= 0) onHour(ri);
    show();
    if (!fromSlider) $('#fc-slider').value = String(fh);
  }
  function play() {
    if (playing) { clearInterval(playing); playing = null; renderBar(); return; }
    playing = setInterval(() => { const n = fh + 1 >= meta.frames ? firstHour() : fh + 1; setFh(n); }, 800);
    renderBar();
  }
  $('#fc-slider').addEventListener('input', e => { if (playing) play(); setFh(Number(e.target.value), true); });
  $('#fc-play').addEventListener('click', play);
  $('#fc-info-btn').addEventListener('click', () => { const i = $('#fc-info'); i.hidden = !i.hidden; $('#fc-info-btn').setAttribute('aria-expanded', String(!i.hidden)); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) { if (raf) cancelAnimationFrame(raf); raf = null; if (playing) play(); } else schedule(); });

  async function setLayer(id, on) {
    if (on) {
      for (const x of LAYER_IDS) if (x !== id) { const b = document.querySelector(`#layer-list [data-layer="${x}"]`); if (b) b.checked = false; }
      active = id; cur = null; particles = []; clear();
      bar.hidden = false; document.body.classList.add('fc-on');
      try { await loadMeta(); } catch { $('#fc-src').textContent = 'The forecast could not be loaded. Try again with a signal.'; return; }
      const l = lay(LAYER_OF[id]);
      if (!l?.ok) { renderBar(); clear(); $('#fc-src').textContent = l?.why || 'Not available this run.'; return; }
      if (reduced) setStill(true, 'Still arrows: this phone asks for reduced motion.');
      await show();
    } else if (active === id) {
      active = null; cur = null; bar.hidden = true; document.body.classList.remove('fc-on'); $('#fc-legend').hidden = true;
      if (playing) play(); if (raf) cancelAnimationFrame(raf); raf = null; clear();
    }
  }
  function moved() { if (!active) return; particles = []; buildView(); clear(); if (still) drawStill(); else schedule(); }
  function moving() { if (active && !still) { clear(); particles = []; } }

  // ---------- tap anywhere on the water ----------
  async function at(lngLat) {
    await loadMeta();
    const k = active ? fh : firstHour();
    const get = async name => { const f = frameFor(name, k); if (f == null) return null; const fr = await loadFrame(name, f).catch(() => null); if (!fr) return null; const i = sample(fr, name, lngLat.lng, lngLat.lat); return i == null ? null : { fr, i, f }; };
    const [w, v, c, t] = await Promise.all(['wind', 'waves', 'current', 'water'].map(get));
    await loadMeasured();
    return { k, w, v, c, t };
  }
  // The issue time for an hour: the grid's earlier issue covers the hours
  // just before the newest one starts.
  function issuedFor(name, at) { const l = lay(name); return (at && l?.earlier?.[at.replace('.000Z', 'Z')]) || l?.issued; }
  function srcLine(name, at) { const l = lay(name); if (!l?.ok) return l?.why || 'not available'; const is = issuedFor(name, at); return `${l.short}, ${is ? `issued ${fmtDay(is)} ${fmtTime(is)}` : `${fmtDay(l.run)} ${fmtTime(l.run)} run`}`; }
  const sp = kn => `${Math.round(settings.speed(kn))} ${settings.su()}`;
  async function tapCard(lngLat) {
    let d;
    try { d = await at(lngLat); } catch { return h('div.fcpop', h('p.sub', 'The forecast could not be loaded. Try again with a signal.')); }
    const { k, w, v, c, t } = d;
    const val = (x, f) => (x && Number.isFinite(x.fr[f][x.i]) ? x.fr[f][x.i] : null);
    const rows = [];
    const ws = val(w, 'wspd'), wg = val(w, 'gust'), wd = val(w, 'wdir');
    rows.push(['Wind', ws != null ? `${compass(wd)} ${sp(ws)}${wg != null ? `, gusts ${sp(wg)}` : ''}${w.f !== k ? ` (for ${fmtTime(hourIso(w.f))})` : ''}` : 'not forecast here', srcLine('wind', hourIso(w?.f ?? k))]);
    const wh = val(v, 'wave'), wp = val(v, 'per'), wvd = val(v, 'wvdir');
    rows.push(['Waves', wh != null ? `${wh.toFixed(1)} ft${wp != null ? `, ${wp.toFixed(1)} s` : ''}${wvd != null ? ` from ${compass(wvd)}` : ''}` : 'not forecast here', srcLine('waves')]);
    const cs = val(c, 'cur'), cd = val(c, 'curdir');
    rows.push(['Current', cs != null ? `${cs.toFixed(2)} kn toward ${compass(cd)}` : 'not forecast here', srcLine('current')]);
    const wt = val(t, 'water'), sa = val(t, 'salt');
    rows.push(['Water', wt != null ? `${wt.toFixed(1)}°F${sa != null ? `, salinity ${sa.toFixed(1)} PSU` : ''}` : 'not forecast here', srcLine('water')]);
    const box = h('div.fcpop', h('p.fch', h('span.tag', 'Forecast'), ` ${fmtDay(hourIso(k))} ${fmtTime(hourIso(k))}`),
      h('dl', ...rows.flatMap(([a, b, s]) => [h('dt', a), h('dd', b, h('span.sub', s))])));
    const near = nearestBuoy(lngLat.lat, lngLat.lng);
    if (near) {
      const r = near.b.readings?.wind;
      box.append(h('div.meas', h('p.fch', h('span.tag.m', 'Measured'), ` ${near.b.name}, ${near.mi.toFixed(1)} mi away`),
        h('p', r?.ok ? `Wind ${r.dir || ''} ${sp(r.speed)}${r.gust != null ? `, gusts ${sp(r.gust)}` : ''} at ${fmtTime(r.at)}` : 'Wind: not reporting'),
        link(near.b.link, 'NOAA buoy page')));
    }
    box.append(h('p.sub', 'Each forecast is the source\'s value for its own square of water. Not for navigation.'));
    return box;
  }
  function nearestBuoy(lat, lon) {
    if (!measured) return null;
    let best = null;
    for (const b of Object.values(measured.stations)) {
      if (b.lat == null) continue;
      const mi = miles(lat, lon, b.lat, b.lon);
      if (!best || mi < best.mi) best = { b, mi };
    }
    return best && best.mi <= 15 ? best : null;
  }

  // ---------- tables for a spot or a buoy ----------
  async function placeRows(pid) {
    await Promise.all([loadMeta(), loadIndex()]);
    const key = index[pid]; if (!key) return null;
    const T = await loadTile(key), ref = T.places[pid];
    const get = g => (ref[g] ? T.series[ref[g][0]] : null);
    const n = get('n'), w = get('w'), c = get('c');
    const rows = meta.table_hours.map((hr, x) => ({
      hr, at: hourIso(hr),
      wspd: n?.v.wspd[x] ?? null, gust: n?.v.gust[x] ?? null, wdir: n?.v.wdir[x] ?? null, air: n?.v.air[x] ?? null,
      wave: w?.v.wave[x] ?? null, per: w?.v.per[x] ?? null, wvdir: w?.v.wvdir[x] ?? null,
      water: c?.v.water[x] ?? null, cur: c?.v.cur[x] ?? null, curdir: c?.v.curdir[x] ?? null,
    }));
    return { rows, ref };
  }
  const shade = (v, max) => (v == null ? '' : `background: rgba(235,185,42,${Math.min(0.85, 0.08 + 0.77 * Math.min(1, v / max)).toFixed(2)}); color: ${v / max > 0.55 ? '#000' : '#fff'}`);
  function cell(v, txt, max) { return h('td', { style: max ? shade(v, max) : null }, v == null ? '—' : txt); }
  let views = store.get('nvr-hot-fcview', 'hours');
  function section(pid, { buoy = null } = {}) {
    const box = h('section.fc', { 'data-fc': pid });
    box.append(h('h2', 'Forecast'), h('p.sub', 'Loading the forecast…'));
    (async () => {
      let d;
      try { d = await placeRows(pid); if (buoy) await loadMeasured(); } catch { box.replaceChildren(h('h2', 'Forecast'), h('p.nr', 'The forecast could not be loaded. Try again with a signal.')); return; }
      if (!d) { box.replaceChildren(h('h2', 'Forecast'), h('p.nr', 'No forecast for this place.')); return; }
      bandRows = d.rows.slice(0, meta.frames); renderBand();
      const draw = () => {
        const lim = settings.limits();
        const hasLim = Object.values(lim).some(v => v != null);
        const tabs = h('div.fcviews', { role: 'group', 'aria-label': 'Forecast view' }, ...[['hours', 'Hourly'], ['days', 'Daily'], ['week', '7 days']].map(([id, t]) => h('button', { type: 'button', 'data-fcview': id, 'aria-pressed': String(views === id) }, t)));
        const now = Date.now() - 3600000;
        let table;
        const head = (...c) => h('thead', h('tr', ...c.map(x => h('th', x))));
        const su = settings.su();
        const limCell = r => { const c = checkLimits(r, lim, settings); return c ? h(`td.lim.${c.state}`, c.text) : null; };
        if (views === 'days') {
          const days = new Map();
          for (const r of d.rows) { if (r.hr >= 72 || Date.parse(r.at) < now) continue; const day = fmtDay(r.at); if (!days.has(day)) days.set(day, []); days.get(day).push(r); }
          const mx = (rs, f) => rs.reduce((a, r) => (r[f] != null && (a == null || r[f] > a[f]) ? r : a), null);
          const mn = (rs, f) => rs.reduce((a, r) => (r[f] != null && (a == null || r[f] < a[f]) ? r : a), null);
          table = h('table.fct', h('caption', 'Highest forecast hour of each day'), head('Day', `Wind ${su}`, `Gust ${su}`, 'Waves ft', 'Air °F', 'Water °F'),
            h('tbody', ...[...days.entries()].slice(0, 3).map(([day, rs]) => {
              const a = mx(rs, 'wspd'), g = mx(rs, 'gust'), wv = mx(rs, 'wave'), lo = mn(rs, 'air'), hi = mx(rs, 'air'), wl = mn(rs, 'water'), wh = mx(rs, 'water');
              return h('tr', h('th', day),
                cell(a?.wspd, a ? `${Math.round(settings.speed(a.wspd))} at ${fmtTime(a.at)}` : '', 30), cell(g?.gust, g ? `${Math.round(settings.speed(g.gust))} at ${fmtTime(g.at)}` : '', 35),
                cell(wv?.wave, wv ? `${wv.wave.toFixed(1)} at ${fmtTime(wv.at)}` : '', 5), h('td', lo ? `${Math.round(lo.air)}–${Math.round(hi.air)}` : '—'), h('td', wl ? `${wl.water.toFixed(1)}–${wh.water.toFixed(1)}` : '—'));
            })));
        } else {
          // Hourly runs as far as the grid is hourly; after that, every 3 then 6 hours.
          const th = meta.table_hours, hourlyEnd = th.find((x, i) => i > 0 && x - th[i - 1] > 1) ?? Infinity;
          const rs = d.rows.filter(r => (views === 'hours' ? r.hr < hourlyEnd : r.hr >= hourlyEnd) && Date.parse(r.at) >= now);
          let lastDay = null;
          table = h('table.fct', h('caption', views === 'hours' ? 'Hour by hour, next 48 hours' : 'Every 3 hours, then every 6 hours, as the forecast grid gives them'),
            head('Time', `Wind ${su}`, `Gust ${su}`, 'Dir', 'Waves ft', 'Period s', 'Air °F', 'Water °F', ...(hasLim ? ['Your limits'] : [])),
            h('tbody', ...rs.flatMap(r => {
              const day = fmtDay(r.at), out = [];
              if (day !== lastDay) { out.push(h('tr.day', h('th', { colspan: hasLim ? 9 : 8 }, day))); lastDay = day; }
              const c = checkLimits(r, lim, settings);
              out.push(h(`tr${c ? `.${c.state}` : ''}`, h('th', fmtTime(r.at)),
                cell(r.wspd, String(Math.round(settings.speed(r.wspd))), 30), cell(r.gust, String(Math.round(settings.speed(r.gust ?? 0))), 35), h('td', r.wdir == null ? '—' : compass(r.wdir)),
                cell(r.wave, r.wave?.toFixed(1), 5), cell(r.per, r.per?.toFixed(1), 10), h('td', r.air == null ? '—' : String(Math.round(r.air))), h('td', r.water == null ? '—' : r.water.toFixed(1)), limCell(r)));
              return out;
            })));
        }
        const srcs = [];
        const dist = g => (d.ref[g]?.[1] != null ? `, its square's centre ${d.ref[g][1]} mi away` : '');
        const early = Object.values(lay('wind')?.earlier || {});
        if (d.ref.n) srcs.push(h('li', `Wind, gust and air: ${srcLine('wind')}${dist('n')}.${early.length ? ` The first ${early.length === 1 ? 'hour comes' : `${early.length} hours come`} from its earlier issue (${fmtTime(early[0])}).` : ''}`));
        else srcs.push(h('li.nr', `Wind: ${lay('wind')?.why || 'not available'}`));
        if (d.ref.w) srcs.push(h('li', `Waves: ${srcLine('waves')}${dist('w')}.`));
        else srcs.push(h('li.nr', lay('waves')?.ok ? 'Waves: the wave model has no water within 2 squares of this place.' : `Waves: ${lay('waves')?.why || 'not available'}`));
        if (d.ref.c) srcs.push(h('li', `Water temperature: ${srcLine('water')}${dist('c')}. The Bay model runs 48 hours ahead.`));
        else srcs.push(h('li.nr', lay('water')?.ok ? 'Water: the Bay model has no water within 2 squares of this place.' : `Water: ${lay('water')?.why || 'not available'}`));
        box.replaceChildren(h('h2', h('span.tag', 'Forecast'), ' for this place'), tabs,
          ...(buoy ? [versus(buoy, d.rows)] : []),
          h('div.fcwrap', { tabindex: '0', role: 'region', 'aria-label': 'Forecast table' }, table),
          h('div.fcunits', h('span.sub', 'Speed in '), ...['kn', 'mph'].map(u => h('button', { type: 'button', 'data-fcunit': u, 'aria-pressed': String(settings.units() === u) }, u)),
            h('button', { type: 'button', 'data-fclimits': '' }, hasLim ? 'Change my limits' : 'Set my limits')),
          limitsForm(),
          ...(buoy ? [graphs(buoy)] : []),
          h('ul.sub', ...srcs),
          h('p.sub', 'Your limits only compare your numbers with the forecast. They say nothing about whether to head out. Check the official marine forecast. Not for navigation.'));
      };
      box.addEventListener('click', e => {
        const t = e.target.closest('[data-fcview],[data-fcunit],[data-fclimits],[data-fcsave],[data-fcclear]');
        if (!t) return;
        if (t.dataset.fcview) { views = t.dataset.fcview; store.set('nvr-hot-fcview', views); }
        else if (t.dataset.fcunit) settings.setUnits(t.dataset.fcunit);
        else if (t.hasAttribute('data-fclimits')) { const f = box.querySelector('.limform'); f.hidden = !f.hidden; return; }
        else if (t.hasAttribute('data-fcsave')) { const f = box.querySelector('.limform'); const num = n => f.querySelector(`[name=${n}]`).value; settings.setLimits({ wind: settings.fromSpeed(num('wind')), gust: settings.fromSpeed(num('gust')), wave: num('wave') === '' ? null : Number(num('wave')), period: num('period') === '' ? null : Number(num('period')) }); }
        else if (t.hasAttribute('data-fcclear')) settings.setLimits({});
        draw(); renderBand();
      });
      draw();
    })();
    return box;
  }
  function limitsForm() {
    const l = settings.limits(), su = settings.su();
    const v = x => (x == null ? '' : String(Math.round(settings.speed(x))));
    return h('div.limform', { hidden: true },
      h('p.sub', 'Your own numbers, kept on this phone only. Leave any blank.'),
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
    const pairs = [
      ['Wind', b.readings.wind, r => r.speed, 'wspd', v => sp(v)],
      ['Gust', b.readings.wind, r => r.gust, 'gust', v => sp(v)],
      ['Waves', b.readings.waves, r => r.value, 'wave', v => `${v.toFixed(1)} ft`],
      ['Wave period', b.extra?.period, r => r.value, 'per', v => `${v.toFixed(1)} s`],
      ['Air', b.extra?.air, r => r.value, 'air', v => `${v.toFixed(1)}°F`],
      ['Water', b.readings.water_temperature, r => r.value, 'water', v => `${v.toFixed(1)}°F`],
    ];
    const tb = h('tbody');
    for (const [name, m, get, f, fmt] of pairs) {
      if (!m) continue;
      if (!m.ok || get(m) == null) { tb.append(h('tr', h('th', name), h('td', '—'), h('td.nr', m.last_good ? `Not reporting since ${fmtDay(m.last_good)} ${fmtTime(m.last_good)}` : 'Not reporting'), h('td', ''))); continue; }
      const t = Date.parse(m.at);
      const r = rows.filter(x => x[f] != null).reduce((a, x) => (Math.abs(Date.parse(x.at) - t) < Math.abs(Date.parse(a?.at ?? 0) - t) ? x : a), null);
      const ok = r && Math.abs(Date.parse(r.at) - t) <= 90 * 60000;
      const mv = get(m), unitConv = f === 'wspd' || f === 'gust' ? v => settings.speed(v) : v => v;
      const diff = ok ? unitConv(mv) - unitConv(r[f]) : null;
      tb.append(h('tr', h('th', name),
        h('td', ok ? [h('span.tag', 'Forecast'), ` ${fmt(r[f])} for ${fmtTime(r.at)}`, ['wspd', 'gust', 'air'].includes(f) ? h('span.sub', ` (issued ${fmtTime(issuedFor('wind', r.at))})`) : ''] : h('span.nr', 'no forecast hour within 90 minutes')),
        h('td', [h('span.tag.m', 'Measured'), ` ${fmt(mv)} at ${fmtTime(m.at)}`]),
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
    box.append(h('p.sub', 'Hour-by-hour forecast at each buoy, beside what the buoy is measuring now. Tap a spot on the map for its own forecast.'), chips, holder);
    if (ids.length) draw(); else box.append(h('p.nr', 'No buoy in this part of the Bay.'));
    return box;
  }
  async function conditionsCard() {
    try { await loadMeta(); } catch { return { big: '—', line: 'Forecast could not be loaded', nr: true }; }
    const l = lay('wind');
    return l?.ok ? { big: '48 h', line: `Wind, waves, currents · issued ${fmtTime(l.issued)}` } : { big: '—', line: 'Not available this run', nr: true };
  }
  function clearBand() { bandRows = null; renderBand(); }
  return { setLayer, moved, moving, tapCard, section, conditionsDetail, conditionsCard, active: () => active, clearBand, settings, loadMeta, pause: () => { if (raf) cancelAnimationFrame(raf); raf = null; }, resume: schedule };
}

function miles(la1, lo1, la2, lo2) {
  const r = Math.PI / 180, a = Math.sin((la2 - la1) * r / 2) ** 2 + Math.cos(la1 * r) * Math.cos(la2 * r) * Math.sin((lo2 - lo1) * r / 2) ** 2;
  return 2 * 3958.8 * Math.asin(Math.sqrt(a));
}
