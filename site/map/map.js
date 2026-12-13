// The NVR Hot Map page. It shows ratings the daily job already worked out
// (ratings/<species>.json) and explains each one with the same scoring code
// (score.js). Every measured number comes from the day's report
// (../data/latest.json) with its station, time and distance; nothing here
// estimates or fills in a value.
import { scoreAt, explain, word, WORD_LABEL, bestWindow, readingFor, contextFrom } from './score.js';
import { showReport } from '../app.js';

const TZ = 'America/New_York';
const $ = s => document.querySelector(s);
const h = (tag, attrs = {}, ...kids) => {
  if (attrs == null || typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs)) { kids.unshift(attrs); attrs = {}; }
  const [name, ...cls] = tag.split('.');
  const el = document.createElement(name);
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(attrs || {})) if (v != null && v !== false) el.setAttribute(k, v === true ? '' : v);
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k instanceof Node ? k : String(k));
  return el;
};
const FMTTIME_F = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
const fmtTime = iso => FMTTIME_F.format(new Date(iso)).toLowerCase().replace(':00', '');
const FMTDAY_F = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short' });
const fmtDay = iso => FMTDAY_F.format(new Date(iso));
const FMTDATE_F = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric' });
const fmtDate = iso => FMTDATE_F.format(new Date(iso));
const mdToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
const link = (href, text) => h('a', { href, target: '_blank', rel: 'noopener' }, text);
const TYPE = { bridge: 'Bridge', reef: 'Artificial reef', ground: 'Fishing ground', shoal: 'Shoal', point: 'Point', creek: 'Creek mouth' };
const REGION = { upper: 'Upper Bay', middle: 'Middle Bay', lower: 'Lower Bay', potomac: 'Tidal Potomac' };
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};

let places, index, report, rules, R, map, hour = null, selected = null, species = store.get('nvr-hot-species', 'striped-bass');
let listRegion = 'all';
const mine = new Set(store.get('nvr-hot-mine', []));
const cache = { ratings: {}, rules: {} };
let stale = null; // set when a copy saved on this phone is shown
let firstNote = null; // why striped bass is not the first map shown

async function getJson(url) {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  if (res.headers.get('x-nvr-cached')) stale = res.headers.get('x-nvr-cached');
  return res.json();
}

const byId = new WeakMap();
const indexOf = list => { if (!byId.has(list)) byId.set(list, new Map(list.map(x => [x.id, x]))); return byId.get(list); };
const placeById = id => indexOf(places.spots).get(id);
const rateById = id => indexOf(R.spots).get(id);
const stationReading = (ref, kind) => readingFor(report, ref, kind);
const YMD_F = new Intl.DateTimeFormat('en-CA', { timeZone: TZ });
const dayAtMemo = new Map();
const dayAt = i => { const k = R.hours[i]; if (!dayAtMemo.has(k)) dayAtMemo.set(k, YMD_F.format(new Date(k))); return dayAtMemo.get(k); };
const ctxFor = (p, rs, i) => contextFrom(report, R, p, rs, dayAt(i));
const wordOf = s => (s == null ? null : word(s, rules));
function meter(s) { const n = s == null ? 0 : Math.max(1, Math.min(5, Math.ceil(s * 5))); return h('span.meter', { 'aria-hidden': 'true' }, ...[1, 2, 3, 4, 5].map(i => h(`i${i <= n ? '.on' : ''}`))); }
const wordTag = s => { const w = wordOf(s); return h(`span.word.${w || 'none'}`, w ? WORD_LABEL[w] : 'Not rated'); };

// Why a place has no rating at this hour, in plain words.
function gateReason(p, i) {
  const day = dayAt(i);
  const g = R.gate[day];
  if (!g) return null;
  if (!g.in_season) return `${rules.name} is out of season in our rules this month.`;
  const rg = g.regions[p.region];
  if (rg && rg.status !== 'open' && rg.status !== 'catch-and-release') return rg.line;
  return null;
}

// ---------- the map ----------
// Colours by rating word, at the base thresholds (Fair 0.62, Good 0.75,
// Very good 0.85, Prime 0.92). The words on the page come from each
// species' own rules file.
const COLORS = ['step', ['get', 's'], '#3a3a3a', 0.62, '#6b5418', 0.75, '#b8860b', 0.85, '#ebb92a', 0.92, '#fff1b8'];
function spotsGeo() {
  const byId = new Map(R.spots.map(s => [s.id, s]));
  return { type: 'FeatureCollection', features: places.spots.map(p => {
    const r = byId.get(p.id), s = r?.sc[hour];
    return { type: 'Feature', id: places.spots.indexOf(p), geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
      properties: { id: p.id, type: p.type, rated: s != null ? 1 : 0, s: s ?? 0, big: ['bridge', 'reef', 'ground', 'shoal'].includes(p.type) ? 1 : 0, mine: mine.has(p.id) ? 1 : 0 } };
  }) };
}
function zonesGeo() {
  const byId = new Map(R.zones.map(z => [z.id, z]));
  return { type: 'FeatureCollection', features: places.zones.map((z, n) => ({ type: 'Feature', id: n, geometry: z.geometry, properties: { id: z.id, s: byId.get(z.id)?.sc[hour] ?? 0, rated: byId.get(z.id)?.sc[hour] != null ? 1 : 0 } })) };
}
function stationsGeo() {
  const f = [];
  for (const g of report.regions) for (const s of g.stations) {
    if (s.lat == null || f.some(x => x.properties.id === s.id)) continue;
    const kinds = Object.entries(s.readings || {});
    f.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [s.lon, s.lat] }, properties: {
      id: s.id, ok: kinds.some(([, v]) => v.ok) ? 1 : 0,
      water_temperature: s.readings.water_temperature?.ok ? 1 : s.readings.water_temperature ? 0 : -1,
      salinity: s.readings.salinity?.ok ? 1 : s.readings.salinity ? 0 : -1,
      wind: s.readings.wind?.ok ? 1 : s.readings.wind ? 0 : -1,
      waves: s.readings.waves?.ok ? 1 : s.readings.waves ? 0 : -1 } });
  }
  return { type: 'FeatureCollection', features: f };
}
function predGeo(kind) {
  const seen = new Map();
  for (const p of places.spots) {
    const st = kind === 'tide' ? p.tide_station : p.current_station;
    if (!st) continue;
    const key = kind === 'tide' ? st.id : `${st.id}:${st.bin}`;
    if (!seen.has(key) && (kind === 'tide' ? R.tide[key] : R.cur[key])) seen.set(key, st);
  }
  return { type: 'FeatureCollection', features: [...seen.entries()].map(([key, st]) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [st.lon ?? 0, st.lat ?? 0] }, properties: { key } })).filter(f => f.geometry.coordinates[0]) };
}

const LAYERS = [
  { id: 'water_temperature', label: 'Water temperature', on: false },
  { id: 'salinity', label: 'Salinity', on: false },
  { id: 'wind', label: 'Wind', on: false },
  { id: 'waves', label: 'Waves', on: false },
  { id: 'tide', label: 'Tide predictions', on: false },
  { id: 'current', label: 'Current predictions', on: false },
  { id: 'restricted', label: 'Restricted areas', on: true },
];

function initMap() {
  const protocol = new pmtiles.Protocol();
  maplibregl.addProtocol('pmtiles', protocol.tile);
  const tiles = new URL('bay.pmtiles', location.href).href;
  map = new maplibregl.Map({
    container: 'map', attributionControl: false,
    bounds: [[-77.35, 37.9], [-75.85, 39.62]], fitBoundsOptions: { padding: 10 },
    maxBounds: [[-78.2, 37.4], [-75.0, 40.1]], minZoom: 6.5, maxZoom: 15.5, dragRotate: false, pitchWithRotate: false, touchPitch: false,
    style: {
      version: 8,
      sources: {
        bay: { type: 'vector', url: `pmtiles://${tiles}`, attribution: 'Charts: NOAA ENC · Places: NOAA, Maryland DNR (MD iMAP) · Not for navigation' },
      },
      layers: [
        // Land, and everything outside NOAA's charts, is one dark grey, so the
        // edges of the chart sheets do not show. Water is black, a shade
        // lighter where it is shallow (under 6 ft and under 16 ft charted).
        { id: 'land', type: 'background', paint: { 'background-color': '#121212' } },
        { id: 'deep4', type: 'fill', source: 'bay', 'source-layer': 'depth4', paint: { 'fill-antialias': false, 'fill-color': ['step', ['to-number', ['get', 'DRVAL1'], 0], '#0a0a0a', 1.8, '#050505', 5, '#000'] } },
        { id: 'deep5', type: 'fill', source: 'bay', 'source-layer': 'depth5', paint: { 'fill-antialias': false, 'fill-color': ['step', ['to-number', ['get', 'DRVAL1'], 0], '#0a0a0a', 1.8, '#050505', 5, '#000'] } },
        { id: 'contour', type: 'line', source: 'bay', 'source-layer': 'contour', paint: { 'line-color': '#fff', 'line-opacity': ['interpolate', ['linear'], ['zoom'], 10, 0.05, 13, 0.18], 'line-width': 0.6 } },
        { id: 'land4', type: 'fill', source: 'bay', 'source-layer': 'land4', paint: { 'fill-antialias': false, 'fill-color': '#121212' } },
        { id: 'land5', type: 'fill', source: 'bay', 'source-layer': 'land5', paint: { 'fill-antialias': false, 'fill-color': '#121212' } },
        { id: 'shore4', type: 'line', source: 'bay', 'source-layer': 'coast4', maxzoom: 11, paint: { 'line-color': '#fff', 'line-opacity': 0.6, 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 0.35, 11, 0.9] } },
        { id: 'shore5', type: 'line', source: 'bay', 'source-layer': 'coast5', minzoom: 11, paint: { 'line-color': '#fff', 'line-opacity': 0.65, 'line-width': 1 } },
        { id: 'piers', type: 'line', source: 'bay', 'source-layer': 'piers', minzoom: 12, paint: { 'line-color': '#fff', 'line-opacity': 0.4, 'line-width': 0.8 } },
        { id: 'restricted', type: 'line', source: 'bay', 'source-layer': 'restricted', paint: { 'line-color': '#ff6b5e', 'line-opacity': 0.7, 'line-width': 1, 'line-dasharray': [2, 2] } },
        { id: 'restricted-fill', type: 'fill', source: 'bay', 'source-layer': 'restricted', paint: { 'fill-color': '#ff6b5e', 'fill-opacity': 0.05 } },
      ],
    },
  });
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
  map.addControl(new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: false }, trackUserLocation: false }), 'bottom-right');
  map.on('load', () => {
    map.addSource('zones', { type: 'geojson', data: zonesGeo() });
    map.addSource('spots', { type: 'geojson', data: spotsGeo() });
    map.addSource('stations', { type: 'geojson', data: stationsGeo() });
    map.addSource('tidest', { type: 'geojson', data: predGeo('tide') });
    map.addSource('curst', { type: 'geojson', data: predGeo('current') });
    const zoneOpacity = (hi, lo) => ['interpolate', ['linear'], ['zoom'], 7, hi, 11, lo];
    // Zones glow from far out; the glow fades as the named places appear.
    const zoneStrength = ['interpolate', ['linear'], ['get', 's'], 0.62, 0, 0.75, 0.25, 0.92, 1];
    map.addLayer({ id: 'zone-glow', type: 'line', source: 'zones', filter: ['==', ['get', 'rated'], 1], paint: { 'line-color': COLORS, 'line-width': ['interpolate', ['linear'], ['zoom'], 7, 5, 11, 12], 'line-blur': ['interpolate', ['linear'], ['zoom'], 7, 5, 11, 10], 'line-opacity': ['*', zoneStrength, 0.8] } });
    map.addLayer({ id: 'zone-fill', type: 'fill', source: 'zones', filter: ['==', ['get', 'rated'], 1], paint: { 'fill-color': COLORS, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 7, ['*', zoneStrength, 0.45], 12, ['*', zoneStrength, 0.1]] } });
    map.addLayer({ id: 'zone-line', type: 'line', source: 'zones', paint: { 'line-color': ['case', ['==', ['get', 'rated'], 1], COLORS, '#3a3a3a'], 'line-width': 1, 'line-opacity': zoneOpacity(0.9, 0.5) } });
    map.addLayer({ id: 'heat', type: 'heatmap', source: 'spots', maxzoom: 11, filter: ['==', ['get', 'rated'], 1], paint: {
      // Only Good and better glow; the glow grows to bright gold for Prime.
      'heatmap-weight': ['interpolate', ['linear'], ['get', 's'], 0.74, 0, 0.75, 0.15, 0.85, 0.45, 0.92, 1],
      'heatmap-intensity': ['interpolate', ['linear'], ['zoom'], 6, 0.35, 11, 0.9],
      'heatmap-radius': ['interpolate', ['linear'], ['zoom'], 6, 7, 11, 20],
      'heatmap-color': ['interpolate', ['linear'], ['heatmap-density'], 0, 'rgba(0,0,0,0)', 0.2, 'rgba(107,84,24,0.35)', 0.5, 'rgba(184,134,11,0.6)', 0.8, 'rgba(235,185,42,0.85)', 1, 'rgba(255,241,184,0.95)'],
      'heatmap-opacity': ['interpolate', ['linear'], ['zoom'], 9, 0.9, 11, 0] } });
    const minZ = ['case', ['==', ['get', 'big'], 1], 8.5, 10.5];
    const visible = ['>=', ['zoom'], 0];
    map.addLayer({ id: 'spot-glow', type: 'circle', source: 'spots', minzoom: 8.5, filter: ['all', ['==', ['get', 'rated'], 1], ['>=', ['get', 's'], 0.85]], paint: {
      'circle-color': COLORS, 'circle-radius': ['interpolate', ['linear'], ['zoom'], 8.5, 8, 14, 22], 'circle-blur': 1,
      'circle-opacity': ['step', ['zoom'], ['case', ['==', ['get', 'big'], 1], 0.8, 0], 10.5, 0.8] } });
    map.addLayer({ id: 'spot', type: 'circle', source: 'spots', minzoom: 8.5, filter: visible, paint: {
      'circle-color': ['case', ['==', ['get', 'rated'], 1], COLORS, '#000'],
      'circle-stroke-color': ['case', ['==', ['get', 'mine'], 1], '#fff', ['==', ['get', 'rated'], 1], '#000', '#6a6a6a'],
      'circle-stroke-width': ['case', ['==', ['get', 'mine'], 1], 2.5, 1],
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 8.5, ['case', ['==', ['get', 'big'], 1], 4, 2.5], 14, ['case', ['==', ['get', 'big'], 1], 9, 7]],
      'circle-opacity': ['step', ['zoom'], ['case', ['==', ['get', 'big'], 1], 1, 0], 10.5, 1],
      'circle-stroke-opacity': ['step', ['zoom'], ['case', ['==', ['get', 'big'], 1], 1, 0], 10.5, 1] } });
    void minZ;
    map.addLayer({ id: 'spot-sel', type: 'circle', source: 'spots', filter: ['==', ['get', 'id'], ''], paint: { 'circle-radius': 14, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
    // Condition layers: each station at its true position. Grey when not reporting.
    for (const k of ['water_temperature', 'salinity', 'wind', 'waves']) map.addLayer({ id: `st-${k}`, type: 'circle', source: 'stations', layout: { visibility: 'none' }, filter: ['>=', ['get', k], 0], paint: {
      'circle-radius': 8, 'circle-color': ['case', ['==', ['get', k], 1], '#fff', '#555'], 'circle-stroke-color': '#000', 'circle-stroke-width': 2 } });
    map.addLayer({ id: 'st-tide', type: 'circle', source: 'tidest', layout: { visibility: 'none' }, paint: { 'circle-radius': 5, 'circle-color': '#000', 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 } });
    map.addLayer({ id: 'st-current', type: 'circle', source: 'curst', layout: { visibility: 'none' }, paint: { 'circle-radius': 4, 'circle-color': '#fff', 'circle-stroke-color': '#000', 'circle-stroke-width': 1 } });
    for (const l of LAYERS) setLayer(l.id, l.on);
    const tap = e => {
      const f = map.queryRenderedFeatures(e.point, { layers: ['spot'] }).filter(x => map.getZoom() >= 10.5 || x.properties.big)[0];
      if (f) { select(f.properties.id, { fly: false }); return setSheet('half'); }
      const st = map.queryRenderedFeatures(e.point, { layers: LAYERS.filter(l => l.on && l.id !== 'restricted').map(l => `st-${l.id}`).filter(id => map.getLayer(id)) })[0];
      if (st) return stationPopup(st, e.lngLat);
      const z = map.queryRenderedFeatures(e.point, { layers: ['zone-fill', 'zone-line'] })[0];
      if (z) { select(z.properties.id, { fly: false }); return setSheet('half'); }
      const r = map.queryRenderedFeatures(e.point, { layers: ['restricted-fill'] })[0];
      if (r) new maplibregl.Popup({ maxWidth: '260px' }).setLngLat(e.lngLat).setDOMContent(h('div', h('strong', r.properties.OBJNAM || 'Restricted area'), h('p.sub', 'A restricted, security or military area on NOAA\'s chart. The map rates nothing inside it. Check the chart and the Coast Guard before you go near it.'))).addTo(map);
    };
    map.on('click', tap);
    for (const id of ['spot', 'zone-fill']) { map.on('mouseenter', id, () => { map.getCanvas().style.cursor = 'pointer'; }); map.on('mouseleave', id, () => { map.getCanvas().style.cursor = ''; }); }
    document.body.dataset.mapReady = '1';
  });
}
function refreshMap() {
  if (!map?.getSource('spots')) return;
  map.getSource('spots').setData(spotsGeo());
  map.getSource('zones').setData(zonesGeo());
  map.getSource('tidest')?.setData(predGeo('tide'));
  map.getSource('curst')?.setData(predGeo('current'));
  map.setFilter('spot-sel', ['==', ['get', 'id'], selected || '']);
}
function setLayer(id, on) {
  const l = LAYERS.find(x => x.id === id); l.on = on;
  if (!map?.getLayer) return;
  const ids = id === 'restricted' ? ['restricted', 'restricted-fill'] : [`st-${id}`];
  for (const x of ids) if (map.getLayer(x)) map.setLayoutProperty(x, 'visibility', on ? 'visible' : 'none');
}
function stationPopup(f, at) {
  const box = h('div');
  const id = f.properties.id ?? null, key = f.properties.key ?? null;
  if (key && R.tide[key]) {
    const t = R.tide[key];
    box.append(h('strong', t.name), h('p.sub', 'NOAA tide predictions'), ...t.events.filter(e => Date.parse(e.at) >= Date.now() - 3 * 3600000).slice(0, 4).map(e => h('div', `${e.type === 'high' ? 'High' : 'Low'} ${fmtDay(e.at)} ${fmtTime(e.at)}, ${e.ft.toFixed(1)} ft`)), link(`https://tidesandcurrents.noaa.gov/noaatidepredictions.html?id=${key}`, 'NOAA station page'));
  } else if (key && R.cur[key]) {
    const c = R.cur[key];
    box.append(h('strong', c.name), h('p.sub', 'NOAA current predictions'), ...c.events.filter(e => Date.parse(e.at) >= Date.now() - 3 * 3600000).slice(0, 4).map(e => h('div', `${e.type === 'slack' ? 'Slack' : `Max ${e.type}`} ${fmtDay(e.at)} ${fmtTime(e.at)}${e.type === 'slack' ? '' : `, ${e.kn.toFixed(1)} kn`}`)), link(`https://tidesandcurrents.noaa.gov/noaacurrents/predictions?id=${key.split(':')[0]}`, 'NOAA station page'));
  } else {
    let s = null; for (const g of report.regions) for (const x of g.stations) if (x.id === id) s = x;
    if (!s) return;
    const KIND = { water_temperature: ['Water', r => `${r.value.toFixed(1)}°F`], salinity: ['Salinity', r => `${r.value} PSU`], wind: ['Wind', r => `${r.dir ? r.dir + ' ' : ''}${r.speed.toFixed(1)} kn${r.gust != null ? `, gusts ${r.gust.toFixed(1)}` : ''}`], waves: ['Waves', r => `${r.value.toFixed(1)} ft`], air_pressure: ['Pressure', r => `${r.value.toFixed(1)} mb`], water_level: ['Water level', r => `${r.value.toFixed(2)} ft above MLLW`] };
    box.append(h('strong', s.name), ...Object.entries(s.readings).filter(([k]) => KIND[k]).map(([k, r]) => h('div', `${KIND[k][0]}: `, r.ok ? `${KIND[k][1](r)} at ${fmtTime(r.at)}` : h('span.sub', r.last_good ? `not reporting since ${fmtDate(r.last_good)} ${fmtTime(r.last_good)}` : 'not reporting'),
      r.ok && r.week_ago ? h('span.sub', ` (${r.value - r.week_ago.value >= 0 ? 'up' : 'down'} ${Math.abs(r.value - r.week_ago.value).toFixed(1)} on a week ago)`) : null)), link(s.link, s.source === 'coops' ? 'NOAA station page' : 'NOAA buoy page'));
  }
  new maplibregl.Popup({ maxWidth: '280px' }).setLngLat(at).setDOMContent(box).addTo(map);
}

// ---------- lists and the detail sheet ----------
function oneLine(p, rs, i) {
  if (rs.sc[i] == null) return gateReason(p, i) || (rs.nr ? `Not rated: ${rs.nr}` : 'Not rated');
  const res = scoreAt(p, rules, ctxFor(p, rs, i), Date.parse(R.hours[i]));
  const ex = explain(res, ctxFor(p, rs, i), fmtTime);
  return (ex.helps.slice(0, 2).join(' · ') || ex.hurts[0] || '');
}
function spotRow(id, i = hour, extra = null) {
  const p = placeById(id), rs = rateById(id);
  if (!p) return null;
  const s = rs?.sc[i];
  return h('li', h('button', { type: 'button', 'data-spot': id },
    h('span.nm', p.name), wordTag(s ?? null),
    h('span.rs', `${TYPE[p.type]} · ${REGION[p.region]}${rs ? ` · ${oneLine(p, rs, i)}` : ` · ${rules.name} is not rated in this part of the Bay`}`), extra ? h('span.rs', extra) : null));
}
function countdown(best) {
  if (!best) return 'No window rated Fair or better today';
  const now = Date.now(), a = Date.parse(best.from), b = Date.parse(best.to);
  if (now >= b) return `Best window was ${fmtTime(best.from)}–${fmtTime(best.to)}`;
  if (now >= a) return `In its best window now, until ${fmtTime(best.to)}`;
  const m = Math.round((a - now) / 60000);
  return `Best window ${fmtTime(best.from)}–${fmtTime(best.to)}, starts in ${m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`}`;
}
function changeLine(rs) {
  if (rs?.yd == null || rs.peak == null) return null;
  const a = wordOf(rs.yd), b = wordOf(rs.peak);
  return a === b ? `Same as yesterday (${WORD_LABEL[b]})` : `Yesterday ${WORD_LABEL[a]}, today ${WORD_LABEL[b]}`;
}
function renderLists() {
  const today = R.hours.map((x, i) => i).filter(i => i < 18);
  const ranked = R.spots.filter(s => s.peak != null).sort((a, b) => (b.sc[hour] ?? -1) - (a.sc[hour] ?? -1) || b.peak - a.peak || a.id.localeCompare(b.id));
  const top = $('#top'); top.replaceChildren();
  const ahead = hour > R.now_index;
  $('#top-head').textContent = ahead ? `Top spots, ${fmtDay(R.hours[hour])} ${fmtTime(R.hours[hour])} (predicted)` : 'Top spots now';
  const g = R.gate[R.day];
  if (!ranked.length) {
    const lines = [...new Set(Object.values(g?.regions || {}).filter(x => x.line && x.status !== 'not_rated').map(x => x.line))];
    top.append(h('li.sub', !g?.in_season ? `${rules.name} is out of season in our rules this month.` : lines.length ? lines.join(' ') : 'Nothing rated today.'),
      rules.page_link ? h('li', link(rules.page_link.link, rules.page_link.text)) : null,
      h('li.sub', 'Try another species: ', h('button.back', { type: 'button', 'data-open-species': '' }, 'choose species')));
  } else for (const s of ranked.slice(0, 10)) top.append(spotRow(s.id, hour, countdown(s.best)));
  const mb = $('#mine-box'), ml = $('#mine'); ml.replaceChildren();
  const ids = [...mine].filter(id => placeById(id));
  mb.hidden = !ids.length;
  for (const id of ids) { const rs = rateById(id); ml.append(spotRow(id, hour, rs ? [countdown(rs.best), changeLine(rs)].filter(Boolean).join(' · ') : null)); }
  void today;
}
function renderDetail() {
  const box = $('#detail'), lists = $('#lists');
  if (!selected) { box.hidden = true; lists.hidden = false; return; }
  const p = placeById(selected), rs = rateById(selected);
  box.hidden = false; lists.hidden = true;
  box.replaceChildren();
  const i = hour, s = rs?.sc[i];
  box.append(h('button.back', { type: 'button', 'data-back': '' }, '‹ Top spots'));
  box.append(h('div.head', h('h3', p.name), wordTag(s ?? null)));
  box.append(h('p.sub', `${TYPE[p.type]} · ${REGION[p.region]} · ${rules.name} · ${fmtDay(R.hours[i])} ${fmtTime(R.hours[i])}${i > R.now_index ? ' (predicted)' : ''}`), s != null ? meter(s) : null);
  if (!rs) box.append(h('p', `${rules.name} is not rated in this part of the Bay in our rules.`));
  else if (s == null) {
    const why = gateReason(p, i);
    box.append(h('p', why || `Not rated today: ${rs.nr || 'not enough data close enough'}.`));
    const day = dayAt(i);
    const rg = R.gate[day]?.regions[p.region];
    if (rg?.link) box.append(h('p', link(rg.link, 'Maryland DNR striped bass rules')));
  } else {
    const ctx = ctxFor(p, rs, i), res = scoreAt(p, rules, ctx, Date.parse(R.hours[i])), ex = explain(res, ctx, fmtTime);
    if (ex.note) box.append(h('p', h('strong', ex.note)));
    if (ex.helps.length) box.append(h('h2', 'Working for it'), h('ul.helps', ...ex.helps.map(x => h('li', x))));
    if (ex.hurts.length) box.append(h('h2', 'Working against it'), h('ul.hurts', ...ex.hurts.map(x => h('li', x))));
    const day = dayAt(i);
    if (R.gate[day]?.regions[p.region]?.status === 'catch-and-release') box.append(h('p', h('strong', 'Catch and release only. '), link(R.gate[day].regions[p.region].link, 'Maryland DNR')));
  }
  if (rs) {
    const dayIdx = Math.floor(i / 18) * 18;
    const bw = bestWindow(R.hours, rs.sc, rules, dayIdx, dayIdx + 18);
    box.append(h('p', h('strong', 'Best window '), dayIdx === 0 ? 'today' : fmtDay(R.hours[dayIdx]), ': ', bw ? `${fmtTime(bw.from)}–${fmtTime(bw.to)}, ${WORD_LABEL[bw.word]}` : 'nothing rated Fair or better'));
    const ch = changeLine(rs); if (ch) box.append(h('p.sub', ch));
  }
  const sources = [];
  if (rs?.temp) { const r = stationReading(rs.temp, 'water_temperature'); if (r) sources.push(h('li', 'Water temperature: ', link(r.link, r.name), `, ${r.miles} mi away, measured ${fmtTime(r.at)}`)); }
  if (rs?.sal) { const r = stationReading(rs.sal, 'salinity'); if (r) sources.push(h('li', 'Salinity: ', link(r.link, r.name), `, ${r.miles} mi away, measured ${fmtTime(r.at)}`)); }
  if (p.tide_station) sources.push(h('li', `Tide: NOAA predictions for ${p.tide_station.name}, ${p.tide_station.miles} mi away${rs?.tide ? '' : ' (not available today)'}`));
  if (p.current_station) sources.push(h('li', `Current: NOAA predictions for ${p.current_station.name}, ${p.current_station.miles} mi away${rs?.cur ? '' : ' (not available today)'}`));
  else sources.push(h('li', 'Current: no NOAA current prediction within 8 miles'));
  sources.push(h('li', `Chart: ${p.depth_ft?.[0] != null ? `${p.depth_ft[0]}${p.depth_ft[1] != null ? `–${p.depth_ft[1]}` : '+'} ft charted depth` : 'depth not charted here'}${p.edge_ft ? `, ${p.edge_ft} ft change in charted depth within 300 m` : ''}. ${p.source}.`));
  box.append(h('h2', 'Where the numbers come from'), h('ul.sub', ...sources));
  const isMine = mine.has(p.id);
  box.append(h('div.acts',
    h(`button${isMine ? '' : '.gold'}`, { type: 'button', 'data-mine': p.id, 'aria-pressed': String(isMine) }, isMine ? 'Saved in My spots' : 'Save to My spots'),
    h('button', { type: 'button', 'data-share': p.id }, 'Share'),
    h('button', { type: 'button', 'data-fly': p.id }, 'Show on map')));
  box.append(h('p.sub', 'A rating is NVR\'s model, not a measurement and not a promise of fish. Not for navigation.'));
}
function select(id, { fly = true } = {}) {
  selected = id; renderDetail(); refreshMap();
  if (fly) { const p = placeById(id); map?.flyTo({ center: [p.lon, p.lat], zoom: Math.max(map.getZoom(), p.type === 'ground' ? 11 : 12.5), speed: 1.6 }); }
  $('#sheet-body').scrollTop = 0;
  renderPeek();
}

// ---------- every place, as a list (screen readers, keyboards) ----------
function renderTable() {
  const regions = ['all', ...Object.keys(REGION)];
  const chips = $('#list-regions'); chips.replaceChildren(...regions.map(r => h('button', { type: 'button', 'data-lr': r, 'aria-pressed': String(listRegion === r) }, r === 'all' ? 'All' : REGION[r])));
  const rows = places.spots.filter(p => listRegion === 'all' || p.region === listRegion).map(p => ({ p, rs: rateById(p.id) }))
    .sort((a, b) => (b.rs?.sc[hour] ?? -1) - (a.rs?.sc[hour] ?? -1) || a.p.name.localeCompare(b.p.name));
  const shown = rows.slice(0, 60);
  $('#list-sub').textContent = `${rules.name}, ${fmtDay(R.hours[hour])} ${fmtTime(R.hours[hour])}${hour > R.now_index ? ' (predicted)' : ''}. ${rows.length} places${rows.length > shown.length ? `; the best ${shown.length} shown` : ''}.`;
  $('#list-body').replaceChildren(h('table', h('thead', h('tr', h('th', 'Place'), h('th', 'Rating'), h('th', 'Why'))),
    h('tbody', ...shown.map(({ p, rs }) => h('tr', h('td', h('button', { type: 'button', 'data-spot': p.id }, p.name), h('div.sub', `${TYPE[p.type]} · ${REGION[p.region]}`)),
      h('td', rs?.sc[hour] != null ? WORD_LABEL[wordOf(rs.sc[hour])] : 'Not rated'), h('td.sub', rs ? oneLine(p, rs, hour) : `${rules.name} is not rated here`))))));
}

// ---------- the time slider ----------
function renderTime() {
  const sl = $('#slider'); sl.max = String(R.hours.length - 1); sl.value = String(hour);
  const at = R.hours[hour];
  $('#time-label').textContent = `${fmtDay(at)} ${fmtTime(at)}`;
  const k = $('#time-kind');
  k.textContent = hour > R.now_index ? 'Predicted' : hour < R.now_index ? 'Earlier' : 'Now';
  k.className = `kind${hour > R.now_index ? ' ahead' : ''}`;
  $('#ticks').replaceChildren(...[0, 18, 36].map(i => h('span', fmtDay(R.hours[i]))), h('span', ''));
}
function setHour(i) { hour = i; renderTime(); refreshMap(); renderLists(); renderDetail(); renderTable(); renderPeek(); }

// ---------- species ----------
function renderSpecies() {
  const s = index.species.find(x => x.species === species);
  $('#species-btn').textContent = s ? s.name.replace(/ \(.*\)/, '') : 'Species';
  $('#species-list').replaceChildren(...index.species.map(x => h('button', { type: 'button', 'data-species': x.species, 'aria-pressed': String(x.species === species) },
    h('span', h('span.nm', x.name), h('div.st', !x.in_season ? 'Out of season in our rules' : x.rated ? `${x.rated} places rated today${x.top_word ? `, best ${WORD_LABEL[x.top_word]}` : ''}` : Object.values(x.regions).includes('unknown') ? 'Not rated: check Maryland DNR rules' : 'Not rated today')),
    x.top_word ? h(`span.word.${x.top_word}`, WORD_LABEL[x.top_word]) : null)));
}
async function loadSpecies(sp) {
  species = sp; store.set('nvr-hot-species', sp);
  [R, rules] = await Promise.all([cache.ratings[sp] ||= getJson(`ratings/${sp}.json`).then(normalise), cache.rules[sp] ||= getJson(`rules/${sp}.json`)]);
  if (hour == null || hour >= R.hours.length) hour = R.now_index;
  $('#rules-version').textContent = `${rules.name} rules version ${rules.version} (${rules.status === 'base' ? 'base: set by NVR, not yet reviewed' : rules.status}${rules.reviewed_by?.length ? `, reviewed by ${rules.reviewed_by.join(' and ')}` : ''}).`;
  $('#rules-link').href = `https://github.com/prompt-design-portfolio/nvr-bay/blob/main/rules/${sp}.yaml`;
  renderSpecies(); renderTime(); refreshMap(); renderLists(); renderDetail(); renderTable(); renderPeek();
  if (report) renderBanners();
}

// Scores arrive as whole numbers out of 100. "Now" is this phone's clock:
// the hour on the slider that holds the current time, if the ratings are
// for today; earlier hours are past, later ones predicted.
function normalise(r) {
  const k = r.scale || 1, f = v => (v == null ? null : v / k);
  for (const s of r.spots) { s.sc = s.sc.map(f); s.peak = f(s.peak); if (s.yd != null) s.yd = f(s.yd); if (s.best) s.best.score = f(s.best.score); }
  for (const z of r.zones) z.sc = z.sc.map(f);
  const t = Date.now();
  r.now_index = r.day === mdToday() ? Math.max(0, r.hours.findLastIndex(x => Date.parse(x) <= t)) : 0;
  return r;
}

// ---------- sharing ----------
async function share(id) {
  const p = placeById(id), rs = rateById(id), s = rs?.sc[hour];
  const ctx = rs ? ctxFor(p, rs, hour) : null;
  const ex = rs && s != null ? explain(scoreAt(p, rules, ctx, Date.parse(R.hours[hour])), ctx, fmtTime) : { helps: [], hurts: [] };
  const c = document.createElement('canvas'); c.width = 1080; c.height = 1350;
  const g = c.getContext('2d');
  await document.fonts.ready;
  g.fillStyle = '#000'; g.fillRect(0, 0, 1080, 1350);
  const grad = g.createRadialGradient(540, 520, 20, 540, 520, 520); grad.addColorStop(0, s != null && s >= 0.55 ? 'rgba(235,185,42,0.35)' : 'rgba(80,80,80,0.25)'); grad.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = grad; g.fillRect(0, 0, 1080, 1350);
  g.fillStyle = '#ebb92a'; g.font = '900 64px Archivo'; g.fillText('NVR', 72, 120);
  g.fillStyle = '#fff'; g.font = '800 30px Archivo'; g.fillText('HOT MAP', 230, 118);
  g.fillStyle = '#a3a3a3'; g.font = '500 34px "Hanken Grotesk"'; g.fillText(`${rules.name} · ${fmtDate(R.hours[hour])} ${fmtTime(R.hours[hour])}${hour > R.now_index ? ' (predicted)' : ''}`, 72, 200);
  g.fillStyle = '#fff'; g.font = '800 60px Archivo';
  const wrap = (text, x, y, w, lh) => { const words = text.split(' '); let line = ''; for (const wd of words) { if (g.measureText(line + wd).width > w && line) { g.fillText(line.trim(), x, y); y += lh; line = ''; } line += wd + ' '; } g.fillText(line.trim(), x, y); return y + lh; };
  let y = wrap(p.name.toUpperCase(), 72, 320, 936, 70);
  const w = wordOf(s);
  g.fillStyle = w ? '#ebb92a' : '#3a3a3a'; g.fillRect(72, y - 10, 420, 96);
  g.fillStyle = w ? '#000' : '#fff'; g.font = '900 52px Archivo'; g.fillText((w ? WORD_LABEL[w] : 'Not rated').toUpperCase(), 96, y + 58);
  y += 160;
  g.font = '500 36px "Hanken Grotesk"';
  for (const t of ex.helps.slice(0, 4)) { g.fillStyle = '#ebb92a'; g.fillText('+', 72, y); g.fillStyle = '#fff'; y = wrap(t, 116, y, 890, 46) + 8; }
  for (const t of ex.hurts.slice(0, 2)) { g.fillStyle = '#ff6b5e'; g.fillText('−', 72, y); g.fillStyle = '#d0d0d0'; y = wrap(t, 116, y, 890, 46) + 8; }
  g.fillStyle = '#a3a3a3'; g.font = '500 28px "Hanken Grotesk"';
  g.fillText('NVR\'s rating: a model, not a measurement. Not for navigation.', 72, 1220);
  g.fillStyle = '#ebb92a'; g.font = '700 32px "Hanken Grotesk"'; g.fillText(location.host + location.pathname.replace(/index\.html$/, ''), 72, 1275);
  const blob = await new Promise(r => c.toBlob(r, 'image/png'));
  const url = `${location.origin}${location.pathname}#spot=${encodeURIComponent(id)}&species=${species}`;
  const file = new File([blob], `nvr-hot-map-${id}.png`, { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file], title: `${p.name}: NVR Hot Map`, text: url }); return; } catch { /* cancelled */ } }
  const a = h('a', { href: URL.createObjectURL(blob), download: file.name }); document.body.append(a); a.click(); a.remove();
  try { await navigator.clipboard?.writeText(url); } catch { /* not allowed */ }
}

// ---------- banners: advisories, late or old data ----------
// Over the map: a one-line pill per advisory (tap Details for the Weather
// Service's full words; never hidden while one is in force), small pills
// for a late or saved copy, and one dismissible note on striped bass.
function pill(kind, text, ...extra) { return h(`div.pill.${kind}`, h('span.tx', text), ...extra); }
function renderBanners() {
  const b = $('#banners'); b.replaceChildren();
  if (!report.alerts) b.append(pill('adv', 'The Weather Service advisories could not be read this morning.', h('a.more', { href: 'https://www.weather.gov/lwx/', target: '_blank', rel: 'noopener' }, 'Check')));
  else for (const a of report.alerts) {
    const full = h('div.full', a.headline, ' ', link(a.link, 'Read it on weather.gov'));
    full.hidden = true;
    const btn = h('button', { type: 'button', 'aria-expanded': 'false' }, 'Details');
    const el = pill('adv', a.headline, btn, full); el.setAttribute('role', 'alert');
    btn.addEventListener('click', () => { const open = full.hidden; full.hidden = !open; el.classList.toggle('open', open); el.querySelector('.tx').hidden = open; btn.textContent = open ? 'Less' : 'Details'; btn.setAttribute('aria-expanded', String(open)); });
    b.append(el);
  }
  if (R.day !== mdToday()) b.append(pill('info', `Today's ratings are not in yet. Showing ${fmtDate(R.hours[0])}'s, worked out ${fmtTime(R.generated_at)}.`));
  if (stale) b.append(pill('info', `No signal: showing the copy saved on this phone (${stale}).`));
  const why = firstNote ? (firstNote.in_season ? 'Striped bass are not rated today: the map follows Maryland DNR\'s season rules, and today\'s are not entered yet.' : 'Striped bass are out of season in our rules.') : null;
  const sn = $('#species-note'); sn.hidden = !why; sn.textContent = why || '';
  const n = $('#note'); n.replaceChildren();
  const key = `nvr-hot-note-${mdToday()}`;
  if (why && species !== 'striped-bass' && !store.get(key, false)) {
    const x = h('button.x', { type: 'button', 'aria-label': 'Dismiss' }, '×');
    x.addEventListener('click', () => { store.set(key, true); n.replaceChildren(); });
    n.append(pill('info', 'Striped bass not rated today', h('button', { type: 'button', 'data-open-species': '' }, 'Why'), x));
  }
  $('#upd').textContent = `Updated ${fmtDate(R.generated_at)}, ${fmtTime(R.generated_at)}`;
}

// ---------- the bottom sheet (phone): closed, half or full ----------
const wide = () => matchMedia('(min-width: 768px)').matches;
let sheet = 'closed';
function sheetPx(state) {
  const H = $('#stage').clientHeight, safe = parseFloat(getComputedStyle($('#sheet-head')).paddingBottom) || 0;
  return state === 'full' ? Math.max(120, H - 8) : state === 'half' ? Math.round(H * 0.45) : $('#sheet-head').offsetHeight + safe * 0;
}
function setSheet(state) {
  sheet = state; renderPeek();
  const p = $('#panel'); p.dataset.state = state; p.style.height = '';
  $('#sheet-head').setAttribute('aria-expanded', String(state !== 'closed'));
  const st = $('#stage').style;
  if (wide() || state === 'closed') { st.removeProperty('--sheet-h'); st.removeProperty('--map-b'); if (wide()) return; }
  else {
    st.setProperty('--sheet-h', `${sheetPx(state)}px`);
    // Full: the sheet covers the map, which stays at its half size behind it.
    st.setProperty('--map-b', `${sheetPx('half')}px`);
  }
  setTimeout(() => map?.resize(), 280);
}
function renderPeek() {
  const pk = $('#peek'); if (!R) return;
  if (selected) {
    const p = placeById(selected), s = rateById(selected)?.sc[hour];
    pk.replaceChildren(p ? p.name : '', wordTag(s ?? null), sheet === 'closed' ? h('span.sub', ' · Why ▲') : '');
  } else {
    const n = R.spots.filter(x => x.sc[hour] != null).length;
    pk.replaceChildren(`${hour > R.now_index ? 'Top spots (predicted)' : 'Top spots now'} · ${n.toLocaleString('en-US')} rated`, sheet === 'closed' ? h('span.sub', ' ▲') : '');
  }
}
(function sheetGestures() {
  const head = $('#sheet-head'), panel = $('#panel');
  let y0 = null, h0 = 0, moved = false;
  head.addEventListener('pointerdown', e => { if (wide()) return; y0 = e.clientY; h0 = panel.offsetHeight; moved = false; head.setPointerCapture(e.pointerId); });
  head.addEventListener('pointermove', e => {
    if (y0 == null) return;
    const dy = y0 - e.clientY; if (Math.abs(dy) > 6) moved = true;
    if (moved) { panel.classList.add('dragging'); panel.style.height = `${Math.max(sheetPx('closed'), Math.min(sheetPx('full'), h0 + dy))}px`; }
  });
  const end = () => {
    if (y0 == null) return; y0 = null; panel.classList.remove('dragging');
    if (!moved) { setSheet(sheet === 'closed' ? 'half' : sheet === 'half' ? 'full' : 'closed'); renderPeek(); return; }
    const now = panel.offsetHeight, opts = ['closed', 'half', 'full'];
    setSheet(opts.reduce((a, b) => Math.abs(sheetPx(b) - now) < Math.abs(sheetPx(a) - now) ? b : a)); renderPeek();
  };
  head.addEventListener('pointerup', end); head.addEventListener('pointercancel', end);
  head.addEventListener('keydown', e => { if (e.key === 'ArrowUp') { setSheet(sheet === 'closed' ? 'half' : 'full'); renderPeek(); } if (e.key === 'ArrowDown') { setSheet(sheet === 'full' ? 'half' : 'closed'); renderPeek(); } });
  // Rotation, browser bars and desktop/phone changes: keep the sheet's size right.
  const fit = () => { if (sheet !== 'closed' || wide()) setSheet(sheet); map?.resize(); };
  addEventListener('resize', fit); addEventListener('orientationchange', fit);
  if ('ResizeObserver' in window) new ResizeObserver(() => map?.resize()).observe($('#mapwrap'));
})();
$('#time-info-btn').addEventListener('click', () => { const i = $('#time-info'); i.hidden = !i.hidden; $('#time-info-btn').setAttribute('aria-expanded', String(!i.hidden)); });

function renderSources() {
  $('#sources').replaceChildren(
    h('ul', ...report.health.map(x => h('li', `${x.name}: ${x.ok} reporting, ${x.failed} not${x.notes?.length ? ` (${x.notes.join('; ')})` : ''}`)),
      h('li', `NOAA tide predictions: ${Object.keys(R.tide).length} stations; current predictions: ${Object.keys(R.cur).length} stations.`)),
    h('p.sub', ...places.sources.map((s, n) => [n ? ' · ' : '', link(s.link, s.name)])),
    h('p.sub', 'Maryland DNR place data: freely distributed with its metadata unchanged (MD iMAP). NOAA charts and predictions: U.S. Government works. Map drawn with MapLibre (BSD licence) and PMTiles (BSD licence). Fonts: Archivo and Hanken Grotesk (SIL Open Font Licence).'),
    h('p.sub', report.credits));
}

// ---------- start ----------
document.addEventListener('click', e => {
  const t = e.target.closest('[data-spot],[data-back],[data-mine],[data-share],[data-fly],[data-species],[data-open-species],[data-close],[data-lr]');
  if (!t) return;
  if (t.dataset.spot) { select(t.dataset.spot); setSheet('closed'); if (t.closest('#list')) document.querySelector('#app').scrollIntoView({ behavior: 'smooth' }); }
  else if (t.hasAttribute('data-back')) { selected = null; renderDetail(); refreshMap(); renderPeek(); }
  else if (t.dataset.mine) { mine.has(t.dataset.mine) ? mine.delete(t.dataset.mine) : mine.add(t.dataset.mine); store.set('nvr-hot-mine', [...mine]); renderDetail(); renderLists(); refreshMap(); }
  else if (t.dataset.share) share(t.dataset.share);
  else if (t.dataset.fly) { select(t.dataset.fly, { fly: true }); setSheet('closed'); }
  else if (t.dataset.species) { $('#species-sheet').hidden = true; loadSpecies(t.dataset.species); }
  else if (t.hasAttribute('data-open-species')) { $('#species-sheet').hidden = false; $('#species-list button[aria-pressed="true"]')?.focus(); }
  else if (t.hasAttribute('data-close')) $('#species-sheet').hidden = true;
  else if (t.dataset.lr) { listRegion = t.dataset.lr; renderTable(); }
});
$('#species-btn').addEventListener('click', () => { $('#species-sheet').hidden = false; $('#species-list button[aria-pressed="true"]')?.focus(); });
$('#species-sheet').addEventListener('click', e => { if (e.target.id === 'species-sheet') e.target.hidden = true; });
document.addEventListener('keydown', e => { if (e.key === 'Escape') $('#species-sheet').hidden = true; });
$('#slider').addEventListener('input', e => setHour(Number(e.target.value)));
$('#layers-btn').addEventListener('click', () => { const l = $('#layers'); l.hidden = !l.hidden; $('#layers-btn').setAttribute('aria-expanded', String(!l.hidden)); });

// The map library (about 270 KB compressed) loads alongside the data and
// never holds up the lists: Top spots, the table and the report show first.
const loadScript = src => new Promise((ok, fail) => { const el = document.createElement('script'); el.src = src; el.onload = ok; el.onerror = fail; document.head.append(el); });
const mapLib = Promise.all([loadScript('vendor/maplibre-gl.js'), loadScript('vendor/pmtiles.js')]);

async function start() {
  try {
    [index, report, places] = await Promise.all([getJson('ratings/index.json'), getJson('../data/latest.json'), getJson('places.json')]);
  } catch {
    $('#banners').replaceChildren(pill('info', 'The Hot Map could not be loaded, and there is no copy saved on this phone. Try again with a signal.'));
    return;
  }
  // First visit: striped bass if it is rated today, otherwise the first
  // species in this order that is. A visitor's own choice is remembered.
  const ORDER = ['striped-bass', 'white-perch', 'blue-catfish', 'yellow-perch', 'channel-catfish', 'largemouth-bass', 'spot', 'croaker', 'bluefish', 'summer-flounder', 'speckled-trout', 'red-drum', 'black-drum', 'spanish-mackerel', 'cobia', 'snakehead'];
  if (!localStorage.getItem('nvr-hot-species') || !index.species.some(s => s.species === species)) {
    const rated = ORDER.map(sp => index.species.find(s => s.species === sp)).filter(s => s && s.rated);
    species = (rated[0] || index.species[0]).species;
    if (species !== 'striped-bass') firstNote = index.species.find(s => s.species === 'striped-bass');
  }
  const hash = new URLSearchParams(location.hash.slice(1));
  if (hash.get('species') && index.species.some(s => s.species === hash.get('species'))) species = hash.get('species');
  $('#layer-list').replaceChildren(...LAYERS.map(l => h('label', h('input', { type: 'checkbox', 'data-layer': l.id, checked: l.on }), l.label)));
  $('#layers').addEventListener('change', e => { if (e.target.dataset.layer) setLayer(e.target.dataset.layer, e.target.checked); });
  showReport(report);
  await loadSpecies(species);
  renderBanners(); renderSources();
  const spot = hash.get('spot') && placeById(hash.get('spot')) ? hash.get('spot') : null;
  if (spot) select(spot, { fly: false });
  document.body.dataset.ready = '1';
  mapLib.then(() => { initMap(); if (spot) map.once('load', () => select(spot)); })
    .catch(() => $('#banners').append(pill('info', 'The map itself could not be loaded. Top spots and the list below still work.')));
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}
start();
