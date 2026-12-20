// Camera moves for the Hot Map on the High tier (Stage 3, 20 Dec 2026).
//
// MapLibre times a flight by its speed, so a hop of a kilometre or two
// snapped by in about a tenth of a second and a flight across the Bay took
// nearly three. moveTo() gives each move a time from its length, eased in and
// out: about 0.4 s for a short hop, at most 1.4 s for the longest. A move to
// where the map already is does nothing. A target in view and not far in or
// out glides straight there; anything further flies (out and back in).
//
// Reduced motion is MapLibre's own: it reads the setting live and makes every
// move instant, so nothing here passes `essential`, offset or padding (its
// instant jump drops both).

export const EASE_IN_OUT = [0.4, 0, 0.2, 1];  // map.css --ease-in-out
export const EASE_OUT = [0.2, 0.8, 0.2, 1];    // map.css --ease-out
// Times in ms. `per` is ms per screenful of travel (MapLibre's flight path
// length S, in screen widths); `near` is the furthest zoom change that still
// glides straight.
export const MOVE = Object.freeze({ min: 400, max: 1400, base: 340, per: 300, near: 1.5, inset: 24, curve: 1.42 });
export const NUDGE = Object.freeze({ min: 300, max: 450, base: 250, per: 0.5 });

// A CSS cubic-bezier(x1, y1, x2, y2) as a function of t in [0, 1].
export function bezier(x1, y1, x2, y2) {
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const X = t => ((ax * t + bx) * t + cx) * t, Y = t => ((ay * t + by) * t + cy) * t, dX = t => (3 * ax * t + 2 * bx) * t + cx;
  const solve = x => {
    let t = x;
    for (let i = 0; i < 8; i++) { const e = X(t) - x, d = dX(t); if (Math.abs(e) < 1e-6) return t; if (Math.abs(d) < 1e-6) break; t -= e / d; }
    let lo = 0, hi = 1; t = x;
    for (let i = 0; i < 30; i++) { const v = X(t); if (Math.abs(v - x) < 1e-6) break; if (v < x) lo = t; else hi = t; t = (lo + hi) / 2; }
    return t;
  };
  return t => (t <= 0 ? 0 : t >= 1 ? 1 : Y(solve(t)));
}
export const easeInOut = bezier(...EASE_IN_OUT);
export const easeOut = bezier(...EASE_OUT);

// The length of MapLibre's flight path in screen widths (flyTo's S), from a
// view w px across (the larger side) at zoom z0, over px pixels at zoom z0,
// to zoom z1.
export function flyPath({ w, z0, z1, px, rho = MOVE.curve }) {
  const w0 = Math.max(1, w), w1 = w0 / 2 ** (z1 - z0), u1 = Math.max(0, px), r2 = rho * rho;
  const r = i => { const b = (w1 * w1 - w0 * w0 + (i ? -1 : 1) * r2 * r2 * u1 * u1) / (2 * (i ? w1 : w0) * r2 * u1); return Math.log(Math.sqrt(b * b + 1) - b); };
  let S = u1 < 1e-6 ? NaN : (r(1) - r(0)) / rho;
  if (!Number.isFinite(S)) S = Math.abs(Math.log(w1 / w0)) / rho;
  return S;
}

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
// How long a move of path length S takes.
export const moveMs = S => Math.round(clamp(MOVE.base + MOVE.per * S, MOVE.min, MOVE.max));
// How long a corrective pan of d px takes.
export const nudgeMs = d => Math.round(clamp(NUDGE.base + NUDGE.per * d, NUDGE.min, NUDGE.max));

// What to do to show `center` at `zoom`, from a map at zoom z0 whose view is
// w by h px, with the target at screen point q (px). Pure, for the tests.
export function plan({ w, h, z0, zoom, q }) {
  const dx = q.x - w / 2, dy = q.y - h / 2, px = Math.hypot(dx, dy), dz = zoom - z0;
  if (px < 2 && Math.abs(dz) < 0.01) return { kind: 'none' };
  const S = flyPath({ w: Math.max(w, h), z0, z1: zoom, px });
  const inView = q.x >= MOVE.inset && q.x <= w - MOVE.inset && q.y >= MOVE.inset && q.y <= h - MOVE.inset;
  return { kind: inView && Math.abs(dz) <= MOVE.near ? 'ease' : 'fly', duration: moveMs(S), S };
}

// Moves the map. `zoom` may be a function of the zoom when the move starts.
// `wait` (optional) returns a promise to wait for first, or null: the bottom
// sheet changing the map's size; not waited for under reduced motion, where
// the sheet changes at once. A later move, or the visitor touching the
// map while it waits, cancels it. Returns a promise that settles when the
// move has started (or was cancelled or not needed).
let seq = 0;
export function moveTo(map, { center, zoom }, { wait } = {}) {
  const me = ++seq;
  let cancelled = false;
  const off = e => { if (e?.originalEvent) cancelled = true; };
  map.on('movestart', off);
  return new Promise(r => queueMicrotask(r))
    // Reduced motion: the sheet does not slide, so there is nothing to wait for.
    .then(() => (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? null : wait?.() || null))
    .then(() => {
      map.off('movestart', off);
      if (cancelled || me !== seq) return { kind: 'cancelled' };
      const c = map.getCanvas(), w = parseFloat(c.style.width) || c.clientWidth, h = parseFloat(c.style.height) || c.clientHeight;
      const z0 = map.getZoom(), z = typeof zoom === 'function' ? zoom(z0) : zoom;
      const p = plan({ w, h, z0, zoom: z, q: map.project(center) });
      if (p.kind === 'ease') map.easeTo({ center, zoom: z, duration: p.duration, easing: easeInOut });
      else if (p.kind === 'fly') map.flyTo({ center, zoom: z, duration: p.duration, curve: MOVE.curve, easing: easeInOut });
      return p;
    });
}

// A small corrective pan by (dx, dy) px.
export function nudge(map, dx, dy) {
  map.panBy([dx, dy], { duration: nudgeMs(Math.hypot(dx, dy)), easing: easeInOut });
}
