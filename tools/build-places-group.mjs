// Builds one group's named places (config/groups/<id>.json) from official
// data, the way Maryland's are built (tools/build-places.mjs) but in a pass
// and file of its own, so Maryland's places, ids and stations cannot change.
// Run through tools/build-places.mjs <folder of extracts> --group <id>
// (tools/charts-group.sh does). Reads:
//   config/groups/<id>.json      box, regions and their marine zones, the
//                                river edges and the Bay mouth line
//   config/exclusions/<id>.json  where no spot may be, by regulation
//   config/zones/<id>-zones.json the group's marine zone shapes
//   tools/places/<id>.json       name patterns, bridges, reefs, sources
// Writes the group's places file (files.places), the excluded areas as
// found (config/exclusions/<id>-areas.json, for the tests) and the areas
// for the base map (<folder>/restricted.ndjson).
//
// Rules, beyond Maryland's:
// - Only water joined to the Bay counts. The Bay mouth line is a wall, so
//   the Atlantic side and the coastal bays are out.
// - Each place takes the marine zone it is in; outside every zone, the zone
//   nearest along the water. A place whose zone is another group's (the
//   tidal Potomac and the Maryland Bay) is that group's, not this one's.
//   The region is the one whose zones include the place's zone.
// - Up each river, nothing above the group's edge (where wind, waves and
//   the Bay model all reach).
// - No spot inside an excluded area or its buffer.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { disambiguate } from './near.mjs';
import { inBox, miles, offset, index, centroid, inGeom, polygons } from './geo.mjs';
import { resolve, areaIndex, simplifyRing } from './exclusions.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const FT = 3.28084;
const CELL = 0.0005; // the water grid, in degrees (about 45 by 55 m here)

export async function buildGroup(IN, id) {
  const { loadGroup, outPaths, listGroups } = await import('../src/groups.mjs');
  const { group, config } = loadGroup(ROOT, id);
  const out = outPaths(ROOT, group);
  const set = readJson(path.join(ROOT, 'tools', 'places', `${id}.json`));
  const excl = readJson(path.join(ROOT, 'config', 'exclusions', `${id}.json`));
  const [bw, bs, be, bn] = group.map.places_box;
  const BOX = { w: bw, s: bs, e: be, n: bn };
  const nd = f => { const p = path.join(IN, f); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []; };
  const layers = new Map();
  const layer = L => { if (!layers.has(L)) layers.set(L, [...nd(`${L}5.ndjson`), ...nd(`${L}4.ndjson`)]); return layers.get(L); };

  // Marine zones: this group's, and every other group's, so the line
  // between groups follows the Weather Service's own zone lines.
  const zones = readJson(path.join(ROOT, 'config', 'zones', `${id}-zones.json`)).zones.map(z => ({ ...z, group: id }));
  for (const g of listGroups(ROOT)) {
    if (g.id === id) continue;
    const f = g.legacy_config ? path.join(ROOT, 'config', 'nws-marine-zones.json') : path.join(ROOT, 'config', 'zones', `${g.id}-zones.json`);
    if (fs.existsSync(f)) zones.push(...readJson(f).zones.map(z => ({ ...z, group: g.id })));
  }
  const regionOfZone = Object.fromEntries(config.regions.flatMap(r => r.zones.map(z => [z, r.id])));

  // Excluded areas.
  const areas = resolve(excl, layer);
  const today = new Date().toISOString().slice(0, 10);
  for (const a of areas) {
    if (!a.parts.length) console.warn(`exclusions: no chart object or shape found for ${a.id} (${a.name})`);
    if (a.until && a.until < today) console.warn(`exclusions: ${a.id} ran until ${a.until}; check the regulation and update config/exclusions/${id}.json (still left out meanwhile)`);
  }
  const excludedAt = areaIndex(areas);
  const notExcl = resolve({ excluded: excl.not_excluded.map(e => ({ ...e, buffer_m: 0 })) }, layer);
  const notExclAt = areaIndex(notExcl);

  // The water grid: charted water (depth areas and dredged channels, both
  // chart scales), with the Bay mouth line as a wall.
  const W = Math.round((be - bw) / CELL) + 1, H = Math.round((bn - bs) / CELL) + 1;
  const water = new Uint8Array(W * H);
  const col = lon => Math.floor((lon - bw) / CELL), row = lat => Math.floor((bn - lat) / CELL);
  const cellAt = ([lon, lat]) => { const x = col(lon), y = row(lat); return x < 0 || y < 0 || x >= W || y >= H ? -1 : y * W + x; };
  function fill(geom, grid, v) {
    for (const poly of polygons(geom)) {
      const rows = new Map();
      for (const ring of poly) for (let i = 1; i < ring.length; i++) {
        const [x1, y1] = ring[i - 1], [x2, y2] = ring[i];
        if (y1 === y2) continue;
        const lo = Math.min(y1, y2), hi = Math.max(y1, y2);
        for (let y = Math.max(0, Math.ceil((bn - hi) / CELL - 0.5)); y < H; y++) {
          const lat = bn - (y + 0.5) * CELL; if (lat < lo) break; if (lat >= hi) continue;
          const x = x1 + ((lat - y1) / (y2 - y1)) * (x2 - x1);
          if (!rows.has(y)) rows.set(y, []); rows.get(y).push(x);
        }
      }
      for (const [y, xs] of rows) {
        xs.sort((a, b) => a - b);
        for (let k = 0; k + 1 < xs.length; k += 2) {
          const a = Math.max(0, Math.ceil((xs[k] - bw) / CELL - 0.5)), b = Math.min(W - 1, Math.floor((xs[k + 1] - bw) / CELL - 0.5));
          for (let x = a; x <= b; x++) grid[y * W + x] = v;
        }
      }
    }
  }
  for (const f of [...layer('DEPARE'), ...layer('DRGARE')]) fill(f.geometry, water, 1);
  const wall = (a, b) => {
    const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (CELL / 3));
    for (let i = 0; i <= n; i++) {
      const x = col(a[0] + ((b[0] - a[0]) * i) / n), y = row(a[1] + ((b[1] - a[1]) * i) / n);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < W && yy < H) water[yy * W + xx] = 0; }
    }
  };
  // The mouth line, carried about 3 km on at each end, onto the land, so
  // the water cannot slip round it: at the north end this closes the inlet
  // between Fishermans Island and the mainland, which joins the Bay to the
  // Atlantic-side Magothy Bay. The build stops if the Bay and the Atlantic
  // still meet.
  const ml = group.map.bay_mouth_line, len = Math.hypot(ml.to[0] - ml.from[0], ml.to[1] - ml.from[1]), ext = 0.03 / len;
  const A = [ml.from[0] - (ml.to[0] - ml.from[0]) * ext, ml.from[1] - (ml.to[1] - ml.from[1]) * ext];
  const B = [ml.to[0] + (ml.to[0] - ml.from[0]) * ext, ml.to[1] + (ml.to[1] - ml.from[1]) * ext];
  wall(A, B);
  const near = (pt, ok, r = 30) => {
    const x0 = col(pt[0]), y0 = row(pt[1]); let best = -1, bd = Infinity;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const x = x0 + dx, y = y0 + dy; if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const i = y * W + x, d = dx * dx + dy * dy; if (d < bd && ok(i)) { bd = d; best = i; }
    }
    return best;
  };
  const N8 = [-1, 1, -W, W, -W - 1, -W + 1, W - 1, W + 1];
  const flood = (seeds, blocked) => {
    const seen = new Uint8Array(W * H), q = new Int32Array(W * H); let h = 0, t = 0;
    for (const s of seeds) if (s >= 0 && water[s] && !(blocked && blocked[s])) { seen[s] = 1; q[t++] = s; }
    while (h < t) { const i = q[h++], x = i % W;
      for (const d of N8) { const j = i + d, xj = j % W; if (j < 0 || j >= W * H || Math.abs(xj - x) > 1 || seen[j] || !water[j] || (blocked && blocked[j])) continue; seen[j] = 1; q[t++] = j; } }
    return seen;
  };
  // The Atlantic: the water 15 km east of the mouth line's northern end.
  // The Bay: the largest body of water not joined to it.
  const ocean = flood([near(offset(ml.from, 15000, 100), i => water[i], 200)]);
  let bayMid = -1, bay = null;
  { const label = new Int32Array(W * H), q = new Int32Array(W * H); let next = 0, best = 0;
    for (let s = 0; s < water.length; s++) {
      if (!water[s] || label[s] || ocean[s]) continue;
      label[s] = ++next; let h = 0, t = 0; q[t++] = s;
      while (h < t) { const i = q[h++], x = i % W;
        for (const d of N8) { const j = i + d; if (j < 0 || j >= W * H || Math.abs((j % W) - x) > 1 || label[j] || !water[j]) continue; label[j] = next; q[t++] = j; } }
      if (t > best) { best = t; bayMid = s; }
    }
    bay = flood([bayMid]);
    // Floods that test what an edge cuts off start inside the mouth, 10 km
    // west of the mouth line's middle: open Bay.
    bayMid = near(offset([(ml.from[0] + ml.to[0]) / 2, (ml.from[1] + ml.to[1]) / 2], 10000, 270), i => bay[i], 200); }
  const leak = (() => { let n = 0; for (let i = 0; i < bay.length; i++) if (bay[i] && ocean[i]) n++; return n; })();
  if (leak) throw new Error(`The Bay and the Atlantic meet in ${leak} water cells: the mouth line does not close the Bay.`);

  // The zone along the water: every Bay cell inside a zone starts with
  // that zone; the rest take the zone that reaches them first.
  const zoneOf = new Int16Array(W * H).fill(-1);
  zones.forEach((z, k) => { const g = new Uint8Array(W * H); fill(z.geometry, g, 1); for (let i = 0; i < g.length; i++) if (g[i] && bay[i] && zoneOf[i] < 0) zoneOf[i] = k; });
  { const q = new Int32Array(W * H); let h = 0, t = 0;
    for (let i = 0; i < zoneOf.length; i++) if (zoneOf[i] >= 0) q[t++] = i;
    while (h < t) { const i = q[h++], x = i % W;
      for (const d of N8) { const j = i + d; if (j < 0 || j >= W * H || Math.abs((j % W) - x) > 1 || !bay[j] || zoneOf[j] >= 0) continue; zoneOf[j] = zoneOf[i]; q[t++] = j; } } }

  // The edge up each river: cut the river across at its edge point and
  // everything no longer joined to the Bay is above the edge. The cut is
  // the water as far along the water from inside the Bay mouth as the edge
  // point (give or take one cell), from bank to bank: a line across the
  // river there, however the river turns. Each cut is checked not to cut
  // off another river's edge point.
  const far = new Int32Array(W * H).fill(-1);
  { const q = new Int32Array(W * H); let h = 0, t = 0; far[bayMid] = 0; q[t++] = bayMid;
    while (h < t) { const i = q[h++], x = i % W;
      for (const d of N8) { const j = i + d; if (j < 0 || j >= W * H || Math.abs((j % W) - x) > 1 || !bay[j] || far[j] >= 0) continue; far[j] = far[i] + 1; q[t++] = j; } } }
  const above = new Map(); // cell -> river
  const edges = Object.entries(group.edge || {}).filter(([, v]) => Array.isArray(v));
  const edgeCells = edges.map(([river, pt]) => [river, near(pt, i => bay[i], 60)]);
  const cutCells = new Map();
  for (const [river, c] of edgeCells) {
    if (c < 0) throw new Error(`The ${river} edge point is not near Bay water.`);
    const d0 = far[c], cut = new Uint8Array(W * H), q = [c], cx = c % W, cy = Math.floor(c / W);
    cut[c] = 1;
    while (q.length) { const i = q.pop(), x = i % W;
      for (const d of N8) { const j = i + d; if (j < 0 || j >= W * H || Math.abs((j % W) - x) > 1 || cut[j] || !bay[j] || Math.abs(far[j] - d0) > 1) continue;
        if (Math.hypot((j % W) - cx, Math.floor(j / W) - cy) > 100) continue; cut[j] = 1; q.push(j); } }
    const still = flood([bayMid], cut);
    let n = 0;
    for (let i = 0; i < bay.length; i++) if (bay[i] && !still[i] && !cut[i]) { above.set(i, river); n++; }
    for (const [other, oc] of edgeCells) if (other !== river && !still[oc]) throw new Error(`Cutting the ${river} at its edge also cuts off the ${other} edge point.`);
    cutCells.set(river, cut);
    console.log(`edge: ${river} at ${far[c]} cells from the mouth; ${n} water cells above it`);
    if (!n) console.warn(`edge: the ${river} point cuts nothing off: it is not across that river (open water or another river's channel). Check config/groups/${id}.json "edge".`);
  }

  // DEBUG_GRID=<file>: the water grid as bytes (0 land, 1 other water, 2 the
  // Bay, 3 the Atlantic, 4 above an edge, 5 an edge's cut), W by H.
  if (process.env.DEBUG_GRID) {
    const o = new Uint8Array(W * H);
    for (let i = 0; i < o.length; i++) o[i] = water[i] ? (above.has(i) ? 4 : bay[i] ? 2 : ocean[i] ? 3 : 1) : 0;
    for (const cut of cutCells.values()) for (let i = 0; i < o.length; i++) if (cut[i]) o[i] = 5;
    fs.writeFileSync(process.env.DEBUG_GRID, Buffer.from(o)); console.log(`grid ${W} x ${H} written to ${process.env.DEBUG_GRID}`);
  }

  // Charted depth, as Maryland's.
  const depth5 = index(nd('DEPARE5.ndjson')), depth4 = index(nd('DEPARE4.ndjson'));
  const land5 = index(nd('LNDARE5.ndjson')), land4 = index(nd('LNDARE4.ndjson'));
  function depthAt(pt) {
    const hit = depth5(pt)[0] || depth4(pt)[0];
    if (hit) return { min: hit.properties.DRVAL1, max: hit.properties.DRVAL2 };
    if ((land5(pt)[0] || land4(pt)[0])) return { land: true };
    return null;
  }
  function wet(pt) {
    const samples = [{ pt, d: depthAt(pt) }];
    for (const m of [100, 200, 300]) for (let a = 0; a < 360; a += 30) { const p = offset(pt, m, a); samples.push({ pt: p, d: depthAt(p) }); }
    const w = samples.filter(s => s.d && !s.d.land && typeof s.d.min === 'number');
    if (!w.length) return null;
    const here = samples[0].d && !samples[0].d.land ? samples[0] : w.reduce((a, b) => (miles(pt, a.pt) <= miles(pt, b.pt) ? a : b));
    const mins = w.map(s => Math.max(0, s.d.min));
    return {
      at: here.pt.map(v => +v.toFixed(5)),
      depth_ft: [Math.round(Math.max(0, here.d.min) * FT), here.d.max == null ? null : Math.round(here.d.max * FT)],
      edge_ft: Math.round((Math.max(...mins) - Math.min(...mins)) * FT),
    };
  }

  // Prediction stations, as Maryland's.
  const pad = { w: bw - 0.2, s: bs - 0.2, e: be + 0.2, n: bn + 0.2 };
  const tideSt = readJson(path.join(IN, 'tide-stations.json')).stations.filter(s => inBox([s.lng, s.lat], pad));
  const curAll = readJson(path.join(IN, 'current-stations.json')).stations.filter(s => s.type !== 'W' && inBox([s.lng, s.lat], pad));
  const curSt = [...curAll.reduce((m, s) => { const o = m.get(s.id); if (!o || s.currbin < o.currbin) m.set(s.id, s); return m; }, new Map()).values()];
  const nearest = (pt, list, max) => {
    const b = list.reduce((b, s) => { const d = miles(pt, [s.lng, s.lat]); return d < b.d ? { d, s } : b; }, { d: Infinity });
    return b.s && b.d <= max ? { id: b.s.id, name: b.s.name, lat: b.s.lat, lon: b.s.lng, miles: +b.d.toFixed(1), ...(b.s.currbin ? { bin: b.s.currbin } : {}) } : null;
  };

  // Candidate places.
  const cands = [];
  const add = (name, type, pt, source, extra = {}) => { if (pt && inBox(pt, BOX)) cands.push({ name: name.trim(), type, pt, source, ...extra }); };
  // Reefs: the chart's named fish havens; then the reefs only VMRC names,
  // at the chart's position of the matching fish haven, hidden (D9).
  const havens = layer('OBSTRN').filter(f => String(f.properties.CATOBS) === '5' && f.geometry);
  const havenPt = f => (f.geometry.type === 'Point' ? f.geometry.coordinates : centroid(f.geometry));
  const named = new Map();
  for (const f of havens) if (f.properties.OBJNAM && !named.has(f.properties.OBJNAM)) named.set(f.properties.OBJNAM, havenPt(f));
  for (const [n, pt] of named) add(n, 'reef', pt, 'NOAA chart (fish haven)');
  const R = set.reefs;
  const unmatched = [];
  for (const v of R.vmrc_only) {
    const best = havens.filter(f => !f.properties.OBJNAM).map(f => ({ f, m: miles(v.vmrc_at, havenPt(f)) * 1609.344 })).sort((a, b) => a.m - b.m)[0];
    if (!best || best.m > R.match_within_m) { unmatched.push({ name: v.name, type: 'reef', reason: 'no-chart-position', detail: `no charted fish haven within ${R.match_within_m} m of VMRC's position` }); continue; }
    add(v.name, 'reef', havenPt(best.f), `NOAA chart (fish haven, ${best.f.properties.cell}); name from VMRC's reef layer`, { hidden: R.vmrc_hidden, vmrc_offset_m: Math.round(best.m) });
  }
  // Bridges: named on the chart; one spelling; some left out by name.
  const BR = set.bridges, bridges = new Map(), bridgeOut = [];
  const spell = n => BR.same_spelling.reduce((s, r) => s.replace(new RegExp(r.match, 'g'), r.to), n);
  for (const f of layer('BRIDGE')) {
    const n0 = f.properties.OBJNAM; if (!n0 || /channel$/i.test(n0)) continue;
    const key = spell(n0.replace(/\s*\(.*\)$/, '').replace(/Jr\.?|Junior/i, 'Jr').trim());
    if (!bridges.has(key)) bridges.set(key, []); bridges.get(key).push(centroid(f.geometry));
  }
  for (const [n, pts] of bridges) {
    const pt = [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
    const off = BR.leave_out.find(r => new RegExp(r.match).test(n));
    if (off) { if (inBox(pt, BOX)) bridgeOut.push({ name: n, type: 'bridge', reason: 'left-out-by-name', detail: off.why, lon: +pt[0].toFixed(5), lat: +pt[1].toFixed(5) }); continue; }
    add(n, 'bridge', pt, 'NOAA chart');
  }
  const islands = new Map();
  for (const f of layer('LNDARE')) { const n = f.properties.OBJNAM; if (n && new RegExp(BR.islands.match).test(n) && !islands.has(n)) islands.set(n, centroid(f.geometry)); }
  for (const [n, pt] of islands) add(n, 'bridge', pt, 'NOAA chart (Chesapeake Bay Bridge-Tunnel island)');
  // Shoals, creek mouths and points, as Maryland's, with the group's names.
  const SHOAL = new RegExp(set.shoal_names, 'i');
  const CREEK = /\b(creek|cove)$/i;
  for (const f of layer('SEAARE')) {
    const n = f.properties.OBJNAM; if (!n) continue;
    if (SHOAL.test(n)) add(n, 'shoal', f.geometry.type === 'Point' ? f.geometry.coordinates : centroid(f.geometry), 'NOAA chart');
    else if (CREEK.test(n) && polygons(f.geometry).length) {
      let best = null;
      for (const p of polygons(f.geometry)) for (const v of p[0]) { const d = depthAt(v); if (d && !d.land && (!best || d.min > best.d)) best = { v, d: d.min }; }
      if (best) add(n + ' mouth', 'creek', best.v, 'NOAA chart');
    }
  }
  for (const f of layer('LNDRGN')) {
    const n = f.properties.OBJNAM; if (!n || !/\b(point|pt)$/i.test(n)) continue;
    add(n, 'point', f.geometry.type === 'Point' ? f.geometry.coordinates : centroid(f.geometry), 'NOAA chart');
  }
  // Bars and spits named only in GNIS.
  const gnisDir = path.join(IN, 'gnis');
  for (const st of set.gnis.states) {
    const f = fs.existsSync(gnisDir) && fs.readdirSync(gnisDir, { recursive: true }).find(x => x.endsWith(`DomesticNames_${st}.txt`));
    if (!f) { console.warn(`GNIS ${st}: file not found in ${gnisDir}`); continue; }
    const lines = fs.readFileSync(path.join(gnisDir, f), 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
    const head = lines.shift().split('|');
    for (const l of lines) {
      const r = Object.fromEntries(l.split('|').map((v, i) => [head[i], v]));
      if (!set.gnis.classes.includes(r.feature_class) || /\(historical\)/i.test(r.feature_name)) continue;
      add(r.feature_name, 'shoal', [Number(r.prim_long_dec), Number(r.prim_lat_dec)], `USGS GNIS (feature ${r.feature_id})`, { gnis: true });
    }
  }

  // Keep one of each name and type within 2 miles (a GNIS name also counts
  // as the same when it is spelt within two letters of a kept one); drop
  // places off the Bay's water, in another group's water, above the edge or
  // in an excluded area.
  const lev = (a, b) => { const d = Array.from({ length: b.length + 1 }, (_, i) => i); for (let i = 1; i <= a.length; i++) { let p = d[0]; d[0] = i; for (let j = 1; j <= b.length; j++) { const t = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, p + (a[i - 1] === b[j - 1] ? 0 : 1)); p = t; } } return d[b.length]; };
  const spots = [], hidden = [], left = [...bridgeOut, ...unmatched], counts = { duplicate: 0 };
  const drop = (c, reason, detail, extra = {}) => { counts[reason] = (counts[reason] || 0) + 1; left.push({ name: c.name, type: c.type, reason, detail, lon: +c.pt[0].toFixed(5), lat: +c.pt[1].toFixed(5), ...extra }); };
  const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const kept = () => [...spots, ...hidden];
  // Places already on another group's map stay there (plan D7: Stage 1
  // leaves Maryland's places as they are).
  const others = listGroups(ROOT).filter(g => g.id !== id).flatMap(g => { const f = outPaths(ROOT, g).places; return fs.existsSync(f) ? readJson(f).spots.map(s => ({ ...s, group: g.id })) : []; });
  for (const c of cands) {
    const same = s => s.type === c.type && miles(s.pt, c.pt) < 2 && (s.name.toLowerCase() === c.name.toLowerCase() || (c.gnis && lev(s.name.toLowerCase(), c.name.toLowerCase()) <= 2));
    if (kept().some(same)) { counts.duplicate++; continue; }
    const w = wet(c.pt); if (!w) { drop(c, 'dry', 'no charted water within 300 m'); continue; }
    // The Bay's water within 1.5 km; Atlantic water there instead puts the
    // place on the Atlantic side. A creek too narrow for the grid can leave
    // its upper end apart from the Bay, so failing both, Bay water within
    // 3 km.
    let cell = near(w.at, i => bay[i]);
    if (cell < 0 && near(w.at, i => ocean[i]) >= 0) { drop(c, 'atlantic', 'Atlantic side of the Bay mouth line'); continue; }
    if (cell < 0) cell = near(w.at, i => bay[i], 60);
    if (cell < 0) { drop(c, 'off-bay', 'no water joined to the Bay within 3 km'); continue; }
    const inside = zones.find(z => inGeom(w.at, z.geometry));
    const zone = inside || zones[zoneOf[cell]];
    if (!zone) { drop(c, 'off-bay', 'no marine zone reaches this water'); continue; }
    if (zone.group !== id) { drop(c, 'other-group', `${zone.id} (${zone.name}) is ${zone.group}'s water`); continue; }
    if (above.has(cell)) { drop(c, 'above-edge', `above the ${above.get(cell)} edge (config/groups/${id}.json)`); continue; }
    const twin = others.find(o => o.type === c.type && o.name.replace(/ \(.*\)$/, '') === c.name && miles([o.lon, o.lat], w.at) < 1);
    if (twin) { drop(c, 'other-group-map', `already on ${twin.group}'s map as ${twin.id} (${twin.region}); left there in Stage 1 (plan D7)`, { other_group: twin.group, other_id: twin.id, other_region: twin.region }); continue; }
    const hits = [...new Set([...excludedAt(w.at), ...excludedAt(c.pt)])];
    if (hits.length) { drop(c, 'excluded', hits[0].name, { exclusion: hits[0].id, cfr: hits[0].cfr, all: hits.map(a => a.id) }); continue; }
    let sid = slug(c.name + '-' + c.type), n = 2; while (kept().some(s => s.id === sid)) sid = slug(c.name + '-' + c.type) + '-' + n++;
    const s = { id: sid, name: c.name, type: c.type, pt: c.pt, source: c.source, zone: zone.id, how: inside ? 'inside' : 'water', ...w,
      notes: [...new Set([...notExclAt(w.at), ...notExclAt(c.pt)])].map(a => a.id), hidden: c.hidden, vmrc_offset_m: c.vmrc_offset_m };
    (c.hidden ? hidden : spots).push(s);
  }
  const shape = s => {
    const o = { id: s.id, name: s.name, type: s.type, source: s.source, lon: s.at[0], lat: s.at[1], region: regionOfZone[s.zone],
      depth_ft: s.depth_ft, edge_ft: s.edge_ft, tide_station: nearest(s.at, tideSt, 15), current_station: nearest(s.at, curSt, 8) };
    if (s.notes.length) o.notes = s.notes;
    if (s.hidden) Object.assign(o, { hidden: s.hidden, vmrc_offset_m: s.vmrc_offset_m });
    return o;
  };
  const outSpots = disambiguate(spots.map(shape));
  const outHidden = hidden.map(shape);
  const warnings = Object.fromEntries(excl.not_excluded.filter(e => e.warning).map(e => [e.id, e.warning]));
  const types = ['reef', 'bridge', 'shoal', 'creek', 'point'];
  const places = {
    format: 'nvr-hot-map-places/1', group: id, built_at: new Date().toISOString(),
    sources: set.sources,
    rules: {
      region: 'The region whose marine zones include the place\'s zone: the zone it is in, or outside every zone the zone nearest along the water. A place in another group\'s zone is that group\'s.',
      edge: `Nothing above the edge up each river (config/groups/${id}.json "edge").`,
      bay: 'Only water joined to the Bay; the Bay mouth line is a wall.',
      excluded: `config/exclusions/${id}.json: no spot inside an excluded area or its buffer.`,
      hidden: 'Places in "hidden" are kept for the record and are not shown or rated.',
    },
    counts: Object.fromEntries(types.map(t => [t, outSpots.filter(s => s.type === t).length])),
    by_region: Object.fromEntries(config.regions.map(r => [r.id, Object.fromEntries(types.map(t => [t, outSpots.filter(s => s.region === r.id && s.type === t).length]))])),
    dropped: { ...counts, places: left },
    warnings, zones: [], spots: outSpots, hidden: outHidden,
  };
  fs.mkdirSync(path.dirname(out.places), { recursive: true });
  fs.writeFileSync(out.places, JSON.stringify(places));

  // The areas as found, for the tests and the base map. In the file kept
  // in git, shapes are kept to within about 10 m, a chart object is listed
  // once (under the first area that takes it), and areas with no warning
  // line are not listed among those that are not exclusions.
  const r5 = c => (typeof c[0] === 'number' ? [+c[0].toFixed(5), +c[1].toFixed(5)] : c.map(r5));
  const small = g => (g.type === 'Polygon' || g.type === 'MultiPolygon') ? { type: 'MultiPolygon', coordinates: polygons(g).map(p => p.map(r => simplifyRing(r5(r), 0.0001))) } : { type: g.type, coordinates: r5(g.coordinates) };
  const dedupe = (parts, seen = new Set()) => parts.filter(p => { const k = JSON.stringify(p.geometry.coordinates); if (seen.has(k)) return false; seen.add(k); return true; });
  const areasOut = list => { const seen = new Set(); return list.map(a => ({ id: a.id, name: a.name, cfr: a.cfr, until: a.until || undefined, found: a.parts.length, parts: dedupe(a.parts, seen).map(p => ({ cell: p.cell, buffer_m: p.buffer_m, geometry: small(p.geometry) })) })); };
  fs.writeFileSync(path.join(ROOT, 'config', 'exclusions', `${id}-areas.json`), JSON.stringify({
    format: 'nvr-exclusion-areas/1', group: id, built_at: places.built_at, by: `tools/build-places.mjs --group ${id}`,
    source: `NOAA ENC (${path.basename(group.charts.enc)}) objects matched by config/exclusions/${id}.json`,
    excluded: areasOut(areas), not_excluded: areasOut(notExcl.filter(a => warnings[a.id])),
  }));
  fs.writeFileSync(path.join(IN, 'restricted.ndjson'), areas.flatMap(a => dedupe(a.parts).filter(p => polygons(p.geometry).length).map(p => JSON.stringify({ type: 'Feature', geometry: p.geometry, properties: { OBJNAM: a.name, RESTRN: null, why: `${a.name} (${a.cfr})` } }))).join('\n') + '\n');

  const byWhy = {}; for (const l of left.filter(l => l.reason === 'excluded')) byWhy[l.exclusion] = (byWhy[l.exclusion] || 0) + 1;
  console.log(`candidates: ${cands.length}; places: ${outSpots.length} ${JSON.stringify(places.counts)}; hidden: ${outHidden.length}`);
  console.log('by region:', JSON.stringify(places.by_region));
  console.log('dropped:', JSON.stringify(counts), 'excluded by area:', JSON.stringify(byWhy));
  console.log('no tide station:', outSpots.filter(s => !s.tide_station).length, 'no current station:', outSpots.filter(s => !s.current_station).length);
  return places;
}
