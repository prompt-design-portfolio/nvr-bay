// Camera moves on the High tier (site/map/camera.js): timed by length, eased
// in and out, never a move to where the map already is.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bezier, easeInOut, flyPath, moveMs, nudgeMs, plan, moveTo, MOVE, NUDGE } from '../site/map/camera.js';

test('the easing is the CSS curve: starts and ends still, symmetric enough, monotonic', () => {
  assert.equal(easeInOut(0), 0); assert.equal(easeInOut(1), 1);
  // cubic-bezier(.4, 0, .2, 1) at x = 0.5 (browser value about 0.774).
  assert.ok(Math.abs(easeInOut(0.5) - 0.774) < 0.005, `mid value ${easeInOut(0.5)}`);
  let last = -1;
  for (let i = 0; i <= 100; i++) { const v = easeInOut(i / 100); assert.ok(v >= last - 1e-9, `monotonic at ${i}`); last = v; }
  // The linear curve is the identity.
  const lin = bezier(0, 0, 1, 1);
  for (const t of [0.1, 0.33, 0.8]) assert.ok(Math.abs(lin(t) - t) < 1e-4);
});

test('the flight length matches MapLibre for a pure zoom and grows with distance', () => {
  // A pure zoom of z levels is |ln(2^-z)| / rho screen widths.
  assert.ok(Math.abs(flyPath({ w: 700, z0: 8, z1: 10, px: 0 }) - Math.log(4) / MOVE.curve) < 1e-9);
  const a = flyPath({ w: 700, z0: 10, z1: 10, px: 200 }), b = flyPath({ w: 700, z0: 10, z1: 10, px: 2000 });
  assert.ok(a > 0 && b > a);
});

test('every move takes between 0.4 s and 1.4 s, longer for longer moves', () => {
  assert.equal(moveMs(0), MOVE.min);
  assert.equal(moveMs(100), MOVE.max);
  assert.ok(moveMs(1) < moveMs(2) && moveMs(2) < moveMs(3));
  assert.equal(nudgeMs(0), NUDGE.min); assert.equal(nudgeMs(1e4), NUDGE.max);
});

test('plan: nothing to do, a glide in view, a flight beyond it', () => {
  const v = { w: 390, h: 700, z0: 10 };
  assert.equal(plan({ ...v, zoom: 10, q: { x: 195.5, y: 350.5 } }).kind, 'none');
  const near = plan({ ...v, zoom: 11, q: { x: 250, y: 300 } });
  assert.equal(near.kind, 'ease'); assert.ok(near.duration >= MOVE.min && near.duration <= MOVE.max);
  assert.equal(plan({ ...v, zoom: 12.5, q: { x: 250, y: 300 } }).kind, 'fly', 'a big zoom flies');
  assert.equal(plan({ ...v, zoom: 10, q: { x: 1200, y: 300 } }).kind, 'fly', 'off screen flies');
  assert.equal(plan({ ...v, zoom: 10, q: { x: 10, y: 300 } }).kind, 'fly', 'under the edge inset flies');
});

// A stand-in map with the parts moveTo uses.
function fakeMap({ zoom = 10, w = 390, h = 700 } = {}) {
  const calls = [], on = new Map();
  return {
    calls,
    getCanvas: () => ({ style: { width: `${w}px`, height: `${h}px` }, clientWidth: w, clientHeight: h }),
    getZoom: () => zoom,
    project: ([x, y]) => ({ x, y }),
    easeTo: o => calls.push(['ease', o]), flyTo: o => calls.push(['fly', o]),
    on: (t, f) => on.set(f, t), off: (t, f) => on.delete(f),
    fire: (t, e) => { for (const [f, tt] of on) if (tt === t) f(e); },
  };
}

test('moveTo: waits for the sheet, works the zoom out when it starts, never passes essential', async () => {
  const m = fakeMap();
  let open; const sheet = new Promise(r => { open = r; });
  const p = moveTo(m, { center: [250, 300], zoom: z => Math.max(z, 11) }, { wait: () => sheet });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(m.calls.length, 0, 'no move while the sheet moves');
  open(); const r = await p;
  assert.equal(r.kind, 'ease');
  const [kind, o] = m.calls[0];
  assert.equal(kind, 'ease'); assert.equal(o.zoom, 11); assert.deepEqual(o.center, [250, 300]);
  assert.ok(!('essential' in o) && !('offset' in o) && !('padding' in o), 'reduced motion stays MapLibre\'s');
  assert.equal(typeof o.easing, 'function');
});

test('moveTo: a later move or a touch cancels a waiting one; no move to where the map is', async () => {
  const m = fakeMap();
  const a = moveTo(m, { center: [1000, 300], zoom: 10 }), b = moveTo(m, { center: [1200, 300], zoom: 10 });
  assert.equal((await a).kind, 'cancelled'); assert.equal((await b).kind, 'fly');
  assert.equal(m.calls.length, 1);
  let open; const sheet = new Promise(r => { open = r; });
  const c = moveTo(m, { center: [1000, 300], zoom: 10 }, { wait: () => sheet });
  await new Promise(r => setTimeout(r, 0));
  m.fire('movestart', { originalEvent: {} }); open();
  assert.equal((await c).kind, 'cancelled');
  assert.equal((await moveTo(m, { center: [195, 350], zoom: 10 })).kind, 'none');
  assert.equal(m.calls.length, 1);
});
