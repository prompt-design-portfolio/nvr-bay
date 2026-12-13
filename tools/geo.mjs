// Small geometry helpers for the Hot Map build. Plain maths, no libraries.
export const BOX = { w: -77.4, s: 37.88, e: -75.8, n: 39.65 };
const R = 3958.8; // earth radius, miles
export function miles(a, b) {
  const r = Math.PI / 180, dLat = (b[1] - a[1]) * r, dLon = (b[0] - a[0]) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
// A point a given number of metres away in a direction (degrees from north).
export function offset([lon, lat], metres, deg) {
  const r = Math.PI / 180, d = metres / 6371000;
  return [lon + (d * Math.sin(deg * r)) / Math.cos(lat * r) / r, lat + (d * Math.cos(deg * r)) / r];
}
export function inBox([lon, lat], b = BOX) { return lon >= b.w && lon <= b.e && lat >= b.s && lat <= b.n; }
function inRing(pt, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export function polygons(geom) {
  if (!geom) return [];
  if (geom.type === 'Polygon') return [geom.coordinates];
  if (geom.type === 'MultiPolygon') return geom.coordinates;
  return [];
}
export function inGeom(pt, geom) {
  return polygons(geom).some(p => inRing(pt, p[0]) && !p.slice(1).some(h => inRing(pt, h)));
}
export function bbox(geom) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  const walk = c => { if (typeof c[0] === 'number') { b[0] = Math.min(b[0], c[0]); b[1] = Math.min(b[1], c[1]); b[2] = Math.max(b[2], c[0]); b[3] = Math.max(b[3], c[1]); } else c.forEach(walk); };
  walk(geom.coordinates); return b;
}
export function centroid(geom) {
  const pts = []; const walk = c => { if (typeof c[0] === 'number') pts.push(c); else c.forEach(walk); };
  walk(geom.coordinates);
  return [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
}
// A grid index of features by bounding box, for quick point lookups.
export function index(features, cell = 0.02) {
  const grid = new Map();
  features.forEach((f, i) => {
    const b = f._bbox = bbox(f.geometry);
    for (let x = Math.floor(b[0] / cell); x <= Math.floor(b[2] / cell); x++)
      for (let y = Math.floor(b[1] / cell); y <= Math.floor(b[3] / cell); y++) {
        const k = x + ',' + y; if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i);
      }
  });
  return pt => (grid.get(Math.floor(pt[0] / cell) + ',' + Math.floor(pt[1] / cell)) || [])
    .map(i => features[i]).filter(f => pt[0] >= f._bbox[0] && pt[0] <= f._bbox[2] && pt[1] >= f._bbox[1] && pt[1] <= f._bbox[3] && inGeom(pt, f.geometry));
}
// Douglas-Peucker simplification of a ring, tolerance in degrees.
export function simplify(ring, tol) {
  if (ring.length < 5) return ring;
  const keep = new Uint8Array(ring.length); keep[0] = keep[ring.length - 1] = 1;
  const stack = [[0, ring.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); let max = 0, at = -1;
    const [x1, y1] = ring[a], [x2, y2] = ring[b], dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1e-12;
    for (let i = a + 1; i < b; i++) { const d = Math.abs(dy * ring[i][0] - dx * ring[i][1] + x2 * y1 - y2 * x1) / len; if (d > max) { max = d; at = i; } }
    if (max > tol) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return ring.filter((_, i) => keep[i]).map(([x, y]) => [+x.toFixed(5), +y.toFixed(5)]);
}
