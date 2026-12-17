#!/usr/bin/env node
// Which National Weather Service marine zone each Hot Map place is in, so a
// warning is flagged only at the places its own zones cover (a Small Craft
// Advisory for the Tidal Potomac from Indian Head to Cobb Island says nothing
// about the Potomac above Indian Head). Run once by hand, and again only if
// the Weather Service redraws its zones or places.json changes:
//
//   NODE_USE_ENV_PROXY=1 node tools/build-marine-zones.mjs
//
// It fetches the official zone shapes from api.weather.gov (the zones listed
// in config/stations.json), keeps them in config/nws-marine-zones.json with a
// source note, and writes site/map/marine-zones.json: each place's zone,
// which part of the Bay each zone belongs to (config/stations.json), and
// each zone's shape simplified to about 100 m (SIMPLIFY), so the map can tell
// which zone is under the centre of the view and name the warning for it
// (Corey, 16 Dec 2026: "give me the warning for that specific area").
//
// With --cached it reuses the shapes already kept in config/ (no fetch):
//
//   node tools/build-marine-zones.mjs --cached
//
// Another group's zones (its regions' "zones", config/groups/<id>.json) are
// kept in config/zones/<id>-zones.json and its places' zones written to its
// own file; --zones-only fetches and keeps the shapes and stops:
//
//   NODE_USE_ENV_PROXY=1 node tools/build-marine-zones.mjs --group va --zones-only
//   node tools/build-marine-zones.mjs --group va --cached
//
// A place inside a zone's shape gets that zone. NOAA's chart puts a named
// point on the land at its tip, and many creek mouths and points sit up
// tributaries the marine zones do not cover (St. Leonard Creek, the upper
// Choptank), so a place outside every shape gets the zone whose edge is
// nearest, if that edge is within NEAR_MILES, and the distance is kept so
// the page can say "the nearest marine zone, 1.7 mi away". Farther than
// that (the Anacostia, the Potomac above Key Bridge), it has no zone and the
// page says so.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { miles, inGeom, polygons } from './geo.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NEAR_MILES = 5;
const API = 'https://api.weather.gov/zones/marine/';
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));

// Distance in miles from a point to a segment, on a local flat projection
// (fine over a mile or two).
function segMiles(p, a, b) {
  const k = Math.cos((p[1] * Math.PI) / 180);
  const ax = (a[0] - p[0]) * k, ay = a[1] - p[1], bx = (b[0] - p[0]) * k, by = b[1] - p[1];
  const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
  const x = ax + t * dx, y = ay + t * dy;
  return Math.hypot(x, y) * 69.05;
}
export function edgeMiles(pt, geom) {
  let best = Infinity;
  for (const poly of polygons(geom)) for (const ring of poly) for (let i = 1; i < ring.length; i++) best = Math.min(best, segMiles(pt, ring[i - 1], ring[i]));
  return best;
}
export function zoneFor(pt, zones) {
  const inside = zones.find(z => inGeom(pt, z.geometry));
  if (inside) return { zone: inside.id, how: 'inside' };
  let best = null;
  for (const z of zones) { const d = edgeMiles(pt, z.geometry); if (!best || d < best.d) best = { z, d }; }
  return best && best.d <= NEAR_MILES ? { zone: best.z.id, how: 'near', miles: Math.round(best.d * 100) / 100 } : { zone: null, how: 'none', miles: best ? Math.round(best.d * 10) / 10 : null };
}

// Douglas-Peucker on one ring, in degrees: drops points that move the
// outline by less than `tol`. The first and last points are kept, so a
// closed ring stays closed. Used only for the page's "zone under the map
// centre"; each place's zone above is worked out on the full shapes.
const SIMPLIFY = 0.001;
export function simplifyRing(ring, tol = SIMPLIFY) {
  if (ring.length <= 4) return ring;
  const keep = new Uint8Array(ring.length); keep[0] = keep[ring.length - 1] = 1;
  const stack = [[0, ring.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); let best = -1, at = -1;
    const [ax, ay] = ring[a], [bx, by] = ring[b], dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy);
    for (let i = a + 1; i < b; i++) {
      const [px, py] = ring[i];
      const d = L ? Math.abs(dy * px - dx * py + bx * ay - by * ax) / L : Math.hypot(px - ax, py - ay);
      if (d > best) { best = d; at = i; }
    }
    if (best > tol) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  const out = ring.filter((_, i) => keep[i]);
  return out.length >= 4 ? out : ring;
}
const r4 = ring => ring.map(([x, y]) => [Math.round(x * 1e4) / 1e4, Math.round(y * 1e4) / 1e4]);
const simplify = geom => ({ type: geom.type, coordinates: geom.type === 'Polygon' ? geom.coordinates.map(r => r4(simplifyRing(r))) : geom.coordinates.map(p => p.map(r => r4(simplifyRing(r)))) });

const round = c => (typeof c[0] === 'number' ? [Math.round(c[0] * 1e5) / 1e5, Math.round(c[1] * 1e5) / 1e5] : c.map(round));

// Where a group's zones and files are. With no --group, Maryland's, as
// they have always been; another group (--group va) keeps its zone shapes
// in config/zones/<id>-zones.json and writes its own marine-zones file
// (config/groups/<id>.json, files.zones) from its own places.
async function where() {
  const i = process.argv.indexOf('--group'), id = i > 0 ? process.argv[i + 1] : null;
  if (!id || id === 'md') return {
    config: readJson(path.join(ROOT, 'config', 'stations.json')),
    store: path.join(ROOT, 'config', 'nws-marine-zones.json'), link: 'https://api.weather.gov/zones/marine/ANZ532',
    places: path.join(ROOT, 'site', 'map', 'places.json'), out: path.join(ROOT, 'site', 'map', 'marine-zones.json'),
  };
  const { loadGroup, outPaths } = await import('../src/groups.mjs');
  const { group, config } = loadGroup(ROOT, id), o = outPaths(ROOT, group);
  const first = config.regions.flatMap(r => r.zones)[0];
  return { config, store: path.join(ROOT, 'config', 'zones', `${id}-zones.json`), link: API + first, places: o.places, out: o.zones };
}

async function main() {
  const { config, store, link, places: placesFile, out } = await where();
  const ids = [...new Set(config.regions.flatMap(r => r.zones))].sort();
  const cached = process.argv.includes('--cached');
  let zones = [], fetched;
  if (cached) ({ zones, fetched } = readJson(store));
  else for (const id of ids) {
    const res = await fetch(API + id, { headers: { Accept: 'application/geo+json', 'User-Agent': 'nvr-bay-report (tools)' } });
    if (!res.ok) throw new Error(`${id}: ${res.status}`);
    const z = await res.json();
    zones.push({ id, name: z.properties.name, effective: z.properties.effectiveDate || null, geometry: { type: z.geometry.type, coordinates: round(z.geometry.coordinates) } });
  }
  if (!cached) fetched = new Date().toISOString();
  if (!cached) { fs.mkdirSync(path.dirname(store), { recursive: true }); fs.writeFileSync(store, JSON.stringify({
    format: 'nvr-nws-marine-zones/1',
    source: 'National Weather Service, marine zone shapes from api.weather.gov (/zones/marine/{id}). U.S. Government work.',
    link, fetched, by: 'tools/build-marine-zones.mjs',
    zones,
  })); }
  if (process.argv.includes('--zones-only')) return console.log(`${zones.length} zones kept in ${path.relative(ROOT, store)}`);
  const places = readJson(placesFile);
  const place = {}, near = {}, counts = { inside: 0, near: 0, none: 0 };
  for (const p of places.spots) { const r = zoneFor([p.lon, p.lat], zones); counts[r.how]++; if (r.zone) place[p.id] = r.zone; if (r.how === 'near') near[p.id] = Math.round(r.miles * 10) / 10; }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({
    format: 'nvr-hot-map-marine-zones/1',
    source: 'National Weather Service marine zones (api.weather.gov), fetched ' + fetched.slice(0, 10) + ' by tools/build-marine-zones.mjs',
    rule: `A place inside a zone's shape is in that zone; a place outside every shape (a point on the shore, a creek mouth up a tributary) takes the zone whose edge is nearest, if within ${NEAR_MILES} miles, with that distance in "near"; otherwise it has no zone.`,
    zones: Object.fromEntries(zones.map(z => [z.id, z.name])), counts, place, near,
    // The part of the Bay each zone is in, as the report names it (config/stations.json).
    part: Object.fromEntries(zones.map(z => [z.id, config.regions.find(r => r.zones.includes(z.id))?.id || null])),
    shapes_note: `Each zone's official shape, simplified to within ${Math.round(SIMPLIFY * 111000)} m, for finding the zone under the centre of the map view.`,
    shapes: Object.fromEntries(zones.map(z => [z.id, simplify(z.geometry)])),
  }));
  console.log(`${zones.length} zones; places inside ${counts.inside}, near an edge ${counts.near}, none ${counts.none}`);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch(e => { console.error(e.message); process.exit(1); });
