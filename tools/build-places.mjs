// Builds the Hot Map's named places (zones and spots) from official data:
// NOAA's charts (ENC) for names, depths, bridges and restricted areas;
// Maryland DNR's open data for fishing grounds and artificial reefs; NOAA
// CO-OPS station lists for the nearest tide and current predictions.
// Nothing here is invented: every place has a name from one of those
// sources, and a place inside a restricted, security or military area is
// left out. Usage: node tools/build-places.mjs <folder of extracts> <out folder>
// Another group's places (Virginia): node tools/build-places.mjs <folder> --group va
// (tools/build-places-group.mjs); with no --group, Maryland's, exactly as before.
import { disambiguate } from './near.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { BOX, inBox, miles, offset, index, centroid, inGeom, simplify, polygons } from './geo.mjs';

const GROUP = process.argv.includes('--group') ? process.argv[process.argv.indexOf('--group') + 1] : null;
if (GROUP === 'md') { console.error('Maryland is built with no --group: node tools/build-places.mjs <folder of extracts> <out folder>'); process.exit(2); }
if (GROUP) { const { buildGroup } = await import('./build-places-group.mjs'); await buildGroup(process.argv[2], GROUP); process.exit(0); }

const [IN, OUT] = process.argv.slice(2);
const nd = f => { const p = path.join(IN, f); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []; };
const gj = f => JSON.parse(fs.readFileSync(path.join(IN, f), 'utf8')).features;
const FT = 3.28084;

// Regions follow the Bay report's own regions and stations.
const report = JSON.parse(fs.readFileSync(new URL('../site/data/latest.json', import.meta.url)));
const regionPts = report.regions.flatMap(r => r.stations.filter(s => s.source === 'coops' && s.lat).map(s => ({ region: r.id, pt: [s.lon, s.lat] })));
const regionOf = pt => regionPts.reduce((b, s) => { const d = miles(pt, s.pt); return d < b.d ? { d, r: s.region } : b; }, { d: Infinity }).r;

// Restricted areas: no spot inside, and drawn on the map.
const RESTRICT_CODES = new Set(['3', '4', '7', '8']);
const BAD_NAME = /security|safety|danger|prohibited|restricted|proving ground|firing|target/i;
const why = f => f.properties.OBJNAM || (f.properties.RESTRN ? `restriction ${f.properties.RESTRN}` : 'military practice area');
const restricted = [...nd('RESARE4.ndjson'), ...nd('RESARE5.ndjson')].filter(f => {
  const codes = String(f.properties.RESTRN || '').split(',');
  return codes.some(c => RESTRICT_CODES.has(c.trim())) || BAD_NAME.test(f.properties.OBJNAM || '');
}).concat([...nd('MIPARE4.ndjson'), ...nd('MIPARE5.ndjson')]).filter(f => polygons(f.geometry).length);
fs.writeFileSync(path.join(IN, 'restricted.ndjson'), restricted.map(f => JSON.stringify({ type: 'Feature', geometry: f.geometry, properties: { OBJNAM: f.properties.OBJNAM || null, RESTRN: f.properties.RESTRN || null, why: why(f) } })).join('\n') + '\n');
const inRestricted = index(restricted);

// Depth lookups: the fine (US5) chart first, then the coarse (US4) one.
const depth5 = index(nd('DEPARE5.ndjson')), depth4 = index(nd('DEPARE4.ndjson'));
const land5 = index(nd('LNDARE5.ndjson')), land4 = index(nd('LNDARE4.ndjson'));
function depthAt(pt) {
  const hit = depth5(pt)[0] || depth4(pt)[0];
  if (hit) return { min: hit.properties.DRVAL1, max: hit.properties.DRVAL2 };
  if ((land5(pt)[0] || land4(pt)[0])) return { land: true };
  return null;
}
// The water near a place: depth there, and the biggest change in charted
// depth within 300 m (a drop-off or channel edge).
function water(pt) {
  const samples = [{ pt, d: depthAt(pt) }];
  for (const m of [100, 200, 300]) for (let a = 0; a < 360; a += 30) { const p = offset(pt, m, a); samples.push({ pt: p, d: depthAt(p) }); }
  const wet = samples.filter(s => s.d && !s.d.land && typeof s.d.min === 'number');
  if (!wet.length) return null;
  const here = samples[0].d && !samples[0].d.land ? samples[0] : wet.reduce((a, b) => (miles(pt, a.pt) <= miles(pt, b.pt) ? a : b));
  const mins = wet.map(s => Math.max(0, s.d.min));
  return {
    at: here.pt.map(v => +v.toFixed(5)),
    depth_ft: [Math.round(Math.max(0, here.d.min) * FT), here.d.max == null ? null : Math.round(here.d.max * FT)],
    edge_ft: Math.round((Math.max(...mins) - Math.min(...mins)) * FT),
  };
}

// Nearest prediction stations.
const tideSt = JSON.parse(fs.readFileSync(path.join(IN, 'tide-stations.json'))).stations.filter(s => inBox([s.lng, s.lat], { w: BOX.w - 0.2, s: BOX.s - 0.2, e: BOX.e + 0.2, n: BOX.n + 0.2 }));
const curAll = JSON.parse(fs.readFileSync(path.join(IN, 'current-stations.json'))).stations.filter(s => s.type !== 'W' && inBox([s.lng, s.lat], { w: BOX.w - 0.2, s: BOX.s - 0.2, e: BOX.e + 0.2, n: BOX.n + 0.2 }));
const curSt = [...curAll.reduce((m, s) => { const o = m.get(s.id); if (!o || s.currbin < o.currbin) m.set(s.id, s); return m; }, new Map()).values()];
const nearest = (pt, list, max) => {
  const b = list.reduce((b, s) => { const d = miles(pt, [s.lng, s.lat]); return d < b.d ? { d, s } : b; }, { d: Infinity });
  return b.s && b.d <= max ? { id: b.s.id, name: b.s.name, lat: b.s.lat, lon: b.s.lng, miles: +b.d.toFixed(1), ...(b.s.currbin ? { bin: b.s.currbin } : {}) } : null;
};

// Candidate places.
const cands = [];
const add = (name, type, pt, source) => { if (pt && inBox(pt)) cands.push({ name: name.trim(), type, pt, source }); };
// The reef layer's Latitude and Longitude fields are text in degrees and
// minutes; its point geometry holds the same position in decimal degrees.
for (const f of gj('md-8.geojson')) add(f.properties.Name + ' artificial reef', 'reef', f.geometry.coordinates, 'Maryland DNR, Artificial Reef Initiative');
const bridges = new Map();
for (const f of [...nd('BRIDGE5.ndjson'), ...nd('BRIDGE4.ndjson')]) {
  const n = f.properties.OBJNAM; if (!n || /channel$/i.test(n)) continue;
  const key = n.replace(/\s*\(.*\)$/, '').replace(/Jr\.?|Junior/i, 'Jr').trim();
  if (!bridges.has(key)) bridges.set(key, []); bridges.get(key).push(centroid(f.geometry));
}
for (const [n, pts] of bridges) add(n, 'bridge', [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length], 'NOAA chart');
const SHOAL = /\b(shoal|shoals|knoll|bar|lump|lumps|rock|rocks|reef|flats|rips|ledge|bank|middle ground|middle grounds)$/i;
const CREEK = /\b(creek|cove)$/i;
for (const f of [...nd('SEAARE5.ndjson'), ...nd('SEAARE4.ndjson')]) {
  const n = f.properties.OBJNAM; if (!n) continue;
  if (SHOAL.test(n)) add(n, 'shoal', f.geometry.type === 'Point' ? f.geometry.coordinates : centroid(f.geometry), 'NOAA chart');
  else if (CREEK.test(n) && polygons(f.geometry).length) {
    // The creek's mouth: the point on its outline with the deepest charted
    // water next to it.
    let best = null;
    for (const p of polygons(f.geometry)) for (const v of p[0]) { const d = depthAt(v); if (d && !d.land && (!best || d.min > best.d)) best = { v, d: d.min }; }
    if (best) add(n + ' mouth', 'creek', best.v, 'NOAA chart');
  }
}
for (const f of [...nd('LNDRGN5.ndjson'), ...nd('LNDRGN4.ndjson')]) {
  const n = f.properties.OBJNAM; if (!n || !/\b(point|pt)$/i.test(n)) continue;
  add(n, 'point', f.geometry.type === 'Point' ? f.geometry.coordinates : centroid(f.geometry), 'NOAA chart');
}
const grounds = gj('md-10.geojson').filter(f => polygons(f.geometry).length);
for (const f of grounds) add(f.properties.name, 'ground', centroid(f.geometry), 'Maryland DNR, Fishing Grounds');

// Keep one of each name and type within 2 miles; drop restricted ones and
// places with no charted water near them.
const spots = [], dropped = { restricted: 0, dry: 0, duplicate: 0 }, byRestriction = {};
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
for (const c of cands) {
  if (spots.some(s => s.type === c.type && s.name.toLowerCase() === c.name.toLowerCase() && miles(s.pt, c.pt) < 2)) { dropped.duplicate++; continue; }
  const w = water(c.pt); if (!w) { dropped.dry++; continue; }
  const r = [...inRestricted(w.at), ...inRestricted(c.pt)];
  if (r.length) { dropped.restricted++; const k = `${c.type}: ${why(r[0])}`; byRestriction[k] = (byRestriction[k] || 0) + 1; continue; }
  let id = slug(c.name + '-' + c.type), n = 2; while (spots.some(s => s.id === id)) id = slug(c.name + '-' + c.type) + '-' + n++;
  spots.push({ id, name: c.name, type: c.type, pt: c.pt, source: c.source, ...w });
}
const out = disambiguate(spots.map(s => ({
  id: s.id, name: s.name, type: s.type, source: s.source, lon: s.at[0], lat: s.at[1],
  region: regionOf(s.at), depth_ft: s.depth_ft, edge_ft: s.edge_ft,
  tide_station: nearest(s.at, tideSt, 15), current_station: nearest(s.at, curSt, 8),
})));
// Markers moved after the build, by hand, on 15 Dec 2026 (README, "Breedens
// Point"): kept here so a rebuild keeps them. Each is the centre of the
// nearest water pixel on site/map/water.png at least 50 m from its shore,
// checked against NOAA's chart (charted water there); Breedens Point's from
// the official USGS GNIS position (feature 583365), Morris Point's from its
// chart position, which is on land on the chart and the outline. Depth and
// drop-off stay as charted at the built position.
const MOVED = JSON.parse(fs.readFileSync(new URL('../site/map/places.json', import.meta.url), 'utf8')).spots.filter(s => /Marker moved 15 Dec 2026/.test(s.source || ''));
for (const m of MOVED) {
  const s = out.find(x => x.id === m.id); if (!s) continue;
  Object.assign(s, { lon: m.lon, lat: m.lat, source: m.source, tide_station: nearest([m.lon, m.lat], tideSt, 15), current_station: nearest([m.lon, m.lat], curSt, 8) });
}
const zones = grounds.map(f => {
  const name = f.properties.name, spot = out.find(s => s.type === 'ground' && s.name === name);
  return spot && { id: spot.id, name, region: spot.region, geometry: { type: 'MultiPolygon', coordinates: polygons(f.geometry).map(p => p.map(r => simplify(r, 0.0004))) } };
}).filter(Boolean);
const places = {
  format: 'nvr-hot-map-places/1', built_at: new Date().toISOString(),
  sources: [
    { name: 'NOAA Electronic Navigational Charts (Maryland set)', link: 'https://charts.noaa.gov/ENCs/ENCs.shtml', terms: 'https://charts.noaa.gov/ENCs/ENC_Agreement.shtml' },
    { name: 'Maryland DNR, MD iMAP: Fishing Grounds and Artificial Reef Initiative', link: 'https://data.imap.maryland.gov' },
    { name: 'NOAA CO-OPS tide and current prediction stations', link: 'https://tidesandcurrents.noaa.gov' },
  ],
  counts: Object.fromEntries(['reef', 'bridge', 'shoal', 'creek', 'point', 'ground'].map(t => [t, out.filter(s => s.type === t).length])),
  dropped, zones, spots: out,
};
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'places.json'), JSON.stringify(places));
fs.writeFileSync(path.join(IN, 'left-out.json'), JSON.stringify(byRestriction, null, 1));
console.log('places:', out.length, JSON.stringify(places.counts), 'zones:', zones.length, 'dropped:', JSON.stringify(dropped),
  'no tide station:', out.filter(s => !s.tide_station).length, 'no current station:', out.filter(s => !s.current_station).length);
