// Virginia's places (owners' Stage 1 plan, 17 Dec 2026): no spot in an
// excluded area (config/exclusions/va.json, plan Appendix A with D3 to D6),
// and the areas that are not exclusions (the Hampton Roads Regulated
// Navigation Area, anchorages, channel rules) leave places in. The area
// shapes are the ones the build found on NOAA's chart
// (config/exclusions/va-areas.json, kept in git). The built places file is
// not kept in git (preview/), so the checks on it run on the copy pinned
// in git (tests/fixtures/va-places-2026-12-17.json.gz and its marine zones,
// built 17 Dec 2026 with the Chickahominy edge at its mouth), and also on
// preview/site/map/places-va.json where it has been built
// (tools/charts-group.sh <work> va).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { areaIndex, metresFrom, matches } from '../tools/exclusions.mjs';
import { polygons } from '../tools/geo.mjs';
import { loadGroup, outPaths } from '../src/groups.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = p => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
const config = readJson('config/exclusions/va.json');
const areas = readJson('config/exclusions/va-areas.json');
const excludedAt = areaIndex(areas.excluded), notExcludedAt = areaIndex(areas.not_excluded);
const { group, config: va } = loadGroup(ROOT, 'va');
const gz = p => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, p))));
const out = outPaths(ROOT, group);
// [what, places, marine zones]: the pinned build always; the preview's where built.
const BUILDS = [['the pinned build', gz('tests/fixtures/va-places-2026-12-17.json.gz'), gz('tests/fixtures/va-marine-zones-2026-12-17.json.gz')]];
if (fs.existsSync(out.places) && fs.existsSync(out.zones)) BUILDS.push(['preview/', JSON.parse(fs.readFileSync(out.places, 'utf8')), JSON.parse(fs.readFileSync(out.zones, 'utf8'))]);
const ids = list => list.map(a => a.id);

// A point inside a shape: its vertices' mean if that is inside, else the
// first inside point of a fine grid over its box.
function inside(geom) {
  if (geom.type === 'Point') return geom.coordinates;
  if (geom.type === 'MultiPoint') return geom.coordinates[0];
  for (const poly of polygons(geom)) {
    const ring = poly[0], m = [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
    if (metresFrom(m, { type: 'Polygon', coordinates: poly }) === 0) return m;
    const xs = ring.map(p => p[0]), ys = ring.map(p => p[1]);
    for (let i = 1; i < 40; i++) for (let j = 1; j < 40; j++) {
      const p = [Math.min(...xs) + ((Math.max(...xs) - Math.min(...xs)) * i) / 40, Math.min(...ys) + ((Math.max(...ys) - Math.min(...ys)) * j) / 40];
      if (metresFrom(p, { type: 'Polygon', coordinates: poly }) === 0) return p;
    }
  }
  return null;
}

test('every excluded area names its regulation, its decision and a buffer, once', () => {
  const seen = new Set();
  for (const e of config.excluded) {
    assert.ok(e.id && !seen.has(e.id), `id ${e.id}`); seen.add(e.id);
    for (const k of ['name', 'cfr', 'rule', 'decision']) assert.ok(typeof e[k] === 'string' && e[k].length > 3, `${e.id}: ${k}`);
    assert.ok(Number.isFinite(e.buffer_m) && e.buffer_m >= 0, `${e.id}: buffer_m`);
    assert.ok(e.shape?.from && (e.shape.enc?.length || e.shape.circles?.length || e.shape.polygons?.length), `${e.id}: shape`);
  }
  // Appendix A of the plan, every row, and D4's two military areas.
  for (const id of ['334.220', '334.210', '334.260', '334.270', '334.285', '334.275', '334.280', '162.270', '334.290', '334.296', 'bae-yard',
    '334.293', 'craney-island', '334.300', '334.305', '334.370', '334.310', '334.320', '334.340', 'plum-tree-island-nwr', '334.350', '334.360',
    '165.504', '165.T05-0915', '165.T05-1069', 'usace-emergency']) assert.ok(seen.has(id), `Appendix A: ${id}`);
  // D6: the rule's own distances where it gives one.
  const by = Object.fromEntries(config.excluded.map(e => [e.id, e]));
  assert.equal(by['165.T05-0915'].buffer_m, 152, '500 ft around the CBBT islands');
  assert.equal(by['165.T05-0915'].until, '2027-01-31');
  assert.equal(by['162.270'].buffer_m, 500);
  assert.equal(by['334.220'].buffer_m, 200);
  assert.equal(by['334.350'].buffer_m, 0); assert.equal(by['334.310'].buffer_m, 0);
});

test('the Regulated Navigation Area, anchorages and channel rules are not exclusions, and say so', () => {
  const ne = Object.fromEntries(config.not_excluded.map(e => [e.id, e]));
  for (const id of ['165.501', 'anchorages', 'channel-draft']) {
    assert.ok(ne[id], id); assert.ok(ne[id].warning && ne[id].warning.length > 20, `${id}: warning line`);
    assert.ok(!config.excluded.some(e => e.id === id), `${id} is not excluded`);
  }
  // No excluded entry's chart match picks up the RNA's own areas.
  const rna = { properties: { INFORM: 'Regulated navigation area, 33 CFR 165.501: Navigation regulations are published in Chapter 2', RESTRN: '8' } };
  for (const e of config.excluded) for (const r of e.shape.enc || []) if (r.layer === 'RESARE') assert.ok(!matches(r, rna), `${e.id} would take the 165.501 areas`);
});

test('every excluded area was found on the chart, and a point inside each is excluded', () => {
  assert.deepEqual(ids(areas.excluded), ids(config.excluded), 'the areas file follows the exclusions file');
  for (const a of areas.excluded) {
    // Found on the chart (a chart object taken by an earlier area is listed there only).
    assert.ok(a.found > 0, `${a.id}: found on the chart`);
    assert.ok(a.parts.length || a.id === 'other-military', `${a.id}: its shapes are listed`);
    for (const p of a.parts) {
      const pt = inside(p.geometry);
      assert.ok(pt, `${a.id}: a point inside one of its shapes`);
      assert.ok(ids(excludedAt(pt)).includes(a.id), `${a.id}: ${pt} is excluded`);
    }
    // Within the buffer counts too: a point 0.9 of the buffer off a fleet point.
    if (a.id === '162.270') for (const p of a.parts) {
      const [lon, lat] = p.geometry.coordinates;
      assert.ok(ids(excludedAt([lon + (0.9 * 500) / (111320 * Math.cos((lat * Math.PI) / 180)), lat])).includes('162.270'));
      assert.ok(!ids(excludedAt([lon + (1.1 * 500) / (111320 * Math.cos((lat * Math.PI) / 180)), lat])).includes('162.270'));
    }
  }
});

test('a place only in the Regulated Navigation Area is kept (Thimble Shoal, the Bluefish Rock fish haven)', () => {
  // On Thimble Shoal east of the Fort Monroe range, south of the Thimble Shoal Channel.
  for (const pt of [[-76.16, 36.995], [-76.18925, 37.0525]]) {
    assert.ok(ids(notExcludedAt(pt)).includes('165.501'), `${pt} is in the RNA`);
    assert.deepEqual(ids(excludedAt(pt)), [], `${pt} is not excluded`);
  }
  // And a point in a 334.220-only spot (the Occohannock fish haven) is excluded.
  assert.ok(ids(excludedAt([-76.01268, 37.57466])).includes('334.220'));
});

for (const [what, built, mz] of BUILDS) {
test(`the built places (${what}): none in an excluded area, reefs per D9, bridges per the plan`, () => {
  const regions = va.regions.map(r => r.id);
  const all = [...built.spots, ...built.hidden];
  assert.equal(new Set(all.map(s => s.id)).size, all.length, 'ids are unique');
  for (const s of all) {
    assert.deepEqual(ids(excludedAt([s.lon, s.lat])), [], `${s.name} is in an excluded area`);
    assert.ok(regions.includes(s.region), `${s.name}: region ${s.region}`);
    assert.ok(s.tide_station, `${s.name}: a tide station`);
  }
  // Every place left out for an area names an area in the file.
  const known = new Set(ids(config.excluded));
  for (const d of built.dropped.places.filter(d => d.reason === 'excluded')) assert.ok(known.has(d.exclusion), d.name);
  // D3: the two reefs inside the firing range are left out for 334.220.
  for (const n of ['Nandua-Pungoteague Artificial Fishing Reef', 'Occohannock Artificial Fishing Reef']) {
    assert.ok(!all.some(s => s.name === n), n);
    assert.equal(built.dropped.places.find(d => d.name === n)?.exclusion, '334.220', n);
  }
  // D9: the chart's named reefs shown; the eleven VMRC-only names kept hidden, never in spots.
  const reefs = built.spots.filter(s => s.type === 'reef').map(s => s.name.replace(/ \(.*\)$/, '')).sort();
  assert.deepEqual(reefs, ['Anglers Artificial Fishing Reef', 'Cherrystone Reef', 'Gwynn Island Artificial Fishing Reef', 'Nassawadox Artificial Fishing Reef', 'Northern Neck Artificial Fishing Reef']);
  const vmrc = readJson('tools/places/va.json').reefs.vmrc_only.map(r => r.name);
  assert.equal(vmrc.length, 11);
  for (const n of vmrc) {
    assert.ok(!built.spots.some(s => s.name.startsWith(n)), `${n} is not shown`);
    const h = built.hidden.find(s => s.name === n) || built.dropped.places.find(d => d.name === n);
    assert.ok(h, `${n} is kept in the file`);
    if (built.hidden.includes(h)) assert.match(h.hidden, /D9/);
  }
  assert.ok(built.hidden.every(s => s.hidden), 'every hidden place says why');
  // Bridges: one per CBBT trestle or island, none for the whole bridge; no rail or city bridge on the Elizabeth; no unnamed one.
  const names = built.spots.map(s => s.name);
  assert.ok(!names.includes('Chesapeake Bay Bridge-Tunnel') && !names.some(n => /Bridge - Tunnel/.test(n)));
  for (const n of ['Norfolk Southern Bridge', 'North & PBL Railroad Bridge', 'Jordan Fixed Bridge', 'Campostella Fixed Bridge']) assert.ok(!names.includes(n), n);
  for (const s of built.spots.filter(s => s.type === 'bridge')) assert.ok(s.name && s.name.trim().length > 3);
  // Spots in the RNA keep a note pointing at its warning line.
  for (const s of all.filter(s => s.notes)) for (const n of s.notes) assert.ok(n in built.warnings || config.not_excluded.some(e => e.id === n && !e.warning), `${s.name}: ${n}`);
  assert.ok(built.hidden.find(s => s.name === 'Bluefish Rock Reef')?.notes?.includes('165.501'), 'Bluefish Rock is in the RNA and kept');
});

test(`the built places (${what}): on the Bay side, in Virginia water, below each river's edge`, () => {
  const [w, s, e, n] = group.map.places_box;
  for (const p of built.spots) assert.ok(p.lon >= w - 0.01 && p.lon <= e + 0.01 && p.lat >= s - 0.01 && p.lat <= n + 0.01, p.name);
  // Nothing east of the Bay mouth line's longitude south of Fishermans Island (the Atlantic side).
  const ml = group.map.bay_mouth_line;
  for (const p of built.spots) if (p.lat < ml.from[1]) assert.ok(p.lon < Math.max(ml.from[0], ml.to[0]), `${p.name} is east of the mouth`);
  // Nothing farther up the James than Claremont, the York than West Point, the Rappahannock than its edge.
  for (const p of built.spots) {
    assert.ok(!(p.lat > 37.2 && p.lat < 37.4 && p.lon < group.edge.james[0] - 0.01), `${p.name} is above the James edge`);
    // The Pamunkey and Mattaponi above West Point (the Rappahannock is well east of -76.79 below 37.75).
    assert.ok(!(p.lat > group.edge.york[1] + 0.015 && p.lat < 37.75 && p.lon < group.edge.york[0] - 0.01), `${p.name} is above the York edge`);
  }
  // A place in another group's zone (the tidal Potomac, the Maryland Bay) is that group's.
  const zones = readJson('config/zones/va-zones.json').zones.map(z => z.id);
  for (const [, z] of Object.entries(mz.place)) assert.ok(zones.includes(z), z);
  assert.deepEqual(Object.keys(mz.part).sort(), [...zones].sort());
  for (const [z, r] of Object.entries(mz.part)) assert.ok(va.regions.find(x => x.id === r).zones.includes(z));
});

test(`the built places (${what}): nothing up the Chickahominy, whose edge is its mouth`, () => {
  // The Chickahominy runs north from its mouth (about 37.25 N, 76.88 W)
  // between about 76.915 and 76.855 W, below 37.5 N (Providence Forge);
  // Tomahund Creek, on the James just west of it, stays.
  const all = [...built.spots, ...built.hidden];
  for (const p of all) assert.ok(!(p.lat > 37.258 && p.lat < 37.5 && p.lon > -76.915 && p.lon < -76.855), `${p.name} (${p.lon}, ${p.lat}) is up the Chickahominy`);
  assert.deepEqual(group.edge.chickahominy, [-76.875, 37.255]);
  // The river's named places, each left out as above that edge.
  for (const n of ['Judith Stewart Dresser Bridge', 'Gordon Creek mouth', 'Nettles Creek mouth', 'Yarmouth Creek mouth', 'Diascund Creek mouth', 'Old Neck Creek mouth', 'Shields Point', 'Watts Point', 'Belfast Bank']) {
    const d = built.dropped.places.filter(x => x.name === n);
    assert.ok(d.length && d.every(x => x.reason === 'above-edge' && /chickahominy/.test(x.detail)), n);
  }
  assert.ok(built.spots.some(s => s.name === 'Tomahund Creek mouth' && s.region === 'james'));
});
}
