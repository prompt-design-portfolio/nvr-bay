// A group's excluded areas (config/exclusions/<id>.json): where no spot
// may be, one entry per regulation. Shared by the places build and its
// tests. Plain maths, no libraries.
import { polygons, bbox } from './geo.mjs';

const M_PER_DEG = 111320;
// Distance in metres from a point to a segment, on a local flat projection
// (fine over a few kilometres).
function segM(p, a, b) {
  const k = Math.cos((p[1] * Math.PI) / 180);
  const ax = (a[0] - p[0]) * k, ay = a[1] - p[1], bx = (b[0] - p[0]) * k, by = b[1] - p[1];
  const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
  return Math.hypot(ax + t * dx, ay + t * dy) * M_PER_DEG;
}
function inRing(pt, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
// How far a point is from a shape, in metres: 0 inside it.
export function metresFrom(pt, geom) {
  if (geom.type === 'Point') return segM(pt, geom.coordinates, geom.coordinates);
  if (geom.type === 'MultiPoint') return Math.min(...geom.coordinates.map(c => segM(pt, c, c)));
  let best = Infinity;
  for (const poly of polygons(geom)) {
    if (inRing(pt, poly[0]) && !poly.slice(1).some(h => inRing(pt, h))) return 0;
    for (const ring of poly) for (let i = 1; i < ring.length; i++) best = Math.min(best, segM(pt, ring[i - 1], ring[i]));
  }
  return best;
}

// Which chart objects an entry's shape takes: layer, and optionally the
// chart note (INFORM) or name (OBJNAM) as a pattern, a restriction code,
// or "no note at all".
export function matches(rule, f) {
  const p = f.properties || {};
  if (rule.inform && !new RegExp(rule.inform).test(p.INFORM || '')) return false;
  if (rule.objnam && !new RegExp(rule.objnam).test(p.OBJNAM || '')) return false;
  if (rule.restrn && !String(p.RESTRN || '').split(',').map(s => s.trim()).includes(rule.restrn)) return false;
  if (rule.no_inform && (p.INFORM || '').trim()) return false;
  return true;
}

// The areas, from the entries and the chart's layers: { id, name, cfr,
// buffer_m, parts: [{ geometry, buffer_m }] }. `layer(name)` gives the
// chart objects of one layer (both chart scales).
export function resolve(config, layer) {
  return config.excluded.map(e => {
    const parts = [];
    for (const rule of e.shape.enc || []) for (const f of layer(rule.layer)) {
      if (!matches(rule, f) || !f.geometry) continue;
      const t = f.geometry.type;
      if (t === 'Polygon' || t === 'MultiPolygon' || t === 'Point' || t === 'MultiPoint') parts.push({ geometry: f.geometry, buffer_m: rule.buffer_m ?? e.buffer_m ?? 0, cell: f.properties.cell });
    }
    for (const c of e.shape.circles || []) parts.push({ geometry: { type: 'Point', coordinates: c.centre }, buffer_m: c.radius_m });
    for (const g of e.shape.polygons || []) parts.push({ geometry: g, buffer_m: e.buffer_m ?? 0 });
    return { id: e.id, name: e.name, cfr: e.cfr, until: e.until || null, buffer_m: e.buffer_m ?? 0, parts };
  });
}

// A quick lookup: the ids of every area a point is in or within the
// buffer of, in the file's order.
export function areaIndex(areas) {
  const list = [];
  for (const a of areas) for (const p of a.parts) {
    const b = p.geometry.type.endsWith('Point') ? (() => { const c = p.geometry.type === 'Point' ? [p.geometry.coordinates] : p.geometry.coordinates; return [Math.min(...c.map(x => x[0])), Math.min(...c.map(x => x[1])), Math.max(...c.map(x => x[0])), Math.max(...c.map(x => x[1]))]; })() : bbox(p.geometry);
    const pad = p.buffer_m / M_PER_DEG, padLon = pad / Math.cos(((b[1] + b[3]) / 2) * Math.PI / 180);
    list.push({ a, p, box: [b[0] - padLon, b[1] - pad, b[2] + padLon, b[3] + pad] });
  }
  return pt => {
    const hit = [];
    for (const { a, p, box } of list) {
      if (hit.includes(a) || pt[0] < box[0] || pt[0] > box[2] || pt[1] < box[1] || pt[1] > box[3]) continue;
      if (metresFrom(pt, p.geometry) <= p.buffer_m) hit.push(a);
    }
    return hit;
  };
}

// Douglas-Peucker on one ring, in degrees, safe for closed rings (the
// first and last points the same). Keeps at least four points.
export function simplifyRing(ring, tol) {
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
  const out = ring.filter((_, i) => keep[i]).map(([x, y]) => [+x.toFixed(6), +y.toFixed(6)]);
  return out.length >= 4 ? out : ring;
}
