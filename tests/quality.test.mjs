// Quality tiers (site/map/quality.js): how the tier is chosen and stepped down.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decideTier, movingTooSlow, startState, createQuality, quantile, QUALITY_VERSION, QUALITY_KEY, REMEASURE_MS, FLAGS, PROBE, MOVING } from '../site/map/quality.js';

const frames = (n, ms) => Array.from({ length: n }, (_, i) => (typeof ms === 'function' ? ms(i) : ms));
const memory = init => { const m = new Map(init ? [[QUALITY_KEY, JSON.stringify(init)]] : []); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), m }; };

test('quantile picks the nearest rank', () => {
  assert.equal(quantile([], 0.5), null);
  assert.equal(quantile([3, 1, 2], 0.5), 2);
  assert.equal(quantile(frames(10, i => i + 1), 0.9), 9);
});

test('a phone drawing at 60 a second is high; at 30 it is standard', () => {
  assert.equal(decideTier(frames(40, 16.7)).tier, 'high');
  assert.equal(decideTier(frames(40, 33.4)).tier, 'standard');
  assert.equal(decideTier(frames(40, 33.4)).why, 'slow');
});

test('the first frames (warming up) do not count', () => {
  const ms = frames(40, i => (i < PROBE.warmup ? 400 : 16.7));
  assert.equal(decideTier(ms).tier, 'high');
});

test('a steady median with many long frames is uneven, so standard', () => {
  const ms = frames(40, i => (i % 5 === 0 ? 60 : 16.7));
  const r = decideTier(ms);
  assert.equal(r.tier, 'standard'); assert.equal(r.why, 'uneven');
});

test('too few frames in the time allowed is standard', () => {
  assert.deepEqual([decideTier(frames(8, 200)).tier, decideTier(frames(8, 200)).why], ['standard', 'few-frames']);
});

test('moving: steps down only after a full window under about 29 a second; a steady 30 holds', () => {
  assert.equal(movingTooSlow(frames(MOVING.frames - 1, 80)), false);
  assert.equal(movingTooSlow(frames(MOVING.frames, 36)), true);
  assert.equal(movingTooSlow(frames(MOVING.frames, 30)), false);
  // A phone held at 30 a second (low-power mode), with a little timer jitter.
  assert.equal(movingTooSlow(frames(MOVING.frames, i => 1000 / 30 + (i % 3) - 1)), false);
  assert.equal(movingTooSlow(frames(MOVING.frames, i => 1000 / 30 + (i % 2 ? 1 : 0))), false);
  // A few slow frames in a fast run do not.
  assert.equal(movingTooSlow(frames(MOVING.frames, i => (i % 4 === 0 ? 90 : 16.7))), false);
});

test('start: first visit is high, measured and watched', () => {
  const s = startState({ search: '', saved: null, now: 1e12 });
  assert.deepEqual([s.tier, s.source, s.measure, s.watch], ['high', 'first-visit', true, true]);
});

test('start: a saved tier is used without measuring, until it is old or from another version', () => {
  const now = 2e12;
  const fresh = startState({ saved: { tier: 'standard', v: QUALITY_VERSION, at: now - 1000 }, now });
  assert.deepEqual([fresh.tier, fresh.source, fresh.measure, fresh.watch], ['standard', 'saved', false, false]);
  const high = startState({ saved: { tier: 'high', v: QUALITY_VERSION, at: now - 1000 }, now });
  assert.deepEqual([high.tier, high.measure, high.watch], ['high', false, true]);
  const old = startState({ saved: { tier: 'standard', v: QUALITY_VERSION, at: now - REMEASURE_MS - 1 }, now });
  assert.deepEqual([old.tier, old.measure], ['standard', true]);
  const other = startState({ saved: { tier: 'standard', v: QUALITY_VERSION + 1, at: now }, now });
  assert.deepEqual([other.tier, other.source], ['high', 'first-visit']);
  const none = startState({ saved: { tier: 'standard', at: now }, now });
  assert.deepEqual([none.tier, none.source], ['high', 'first-visit']);
  const junk = startState({ saved: { tier: 'ultra', v: QUALITY_VERSION, at: now }, now });
  assert.equal(junk.source, 'first-visit');
});

// Version 2 (Stage 4) added to High's cost only: a phone saved as High
// before it is measured again; one saved as Standard stays Standard.
test('start: the version is 2, and a version 2 save is used as it is', () => {
  const now = 2e12;
  assert.equal(QUALITY_VERSION, 2);
  const high = startState({ saved: { tier: 'high', v: 2, at: now - 1000 }, now });
  assert.deepEqual([high.tier, high.source, high.measure, high.watch], ['high', 'saved', false, true]);
  const std = startState({ saved: { tier: 'standard', v: 2, at: now - 1000 }, now });
  assert.deepEqual([std.tier, std.source, std.measure, std.watch], ['standard', 'saved', false, false]);
});

test('start: a High saved before Stage 4 (version 1) starts on High, as saved, and is measured again', () => {
  const now = 2e12;
  const fresh = startState({ saved: { tier: 'high', v: 1, at: now - 1000 }, now });
  assert.deepEqual([fresh.tier, fresh.source, fresh.measure, fresh.watch], ['high', 'saved', true, true]);
  const old = startState({ saved: { tier: 'high', v: 1, at: now - REMEASURE_MS - 1 }, now });
  assert.deepEqual([old.tier, old.source, old.measure, old.watch], ['high', 'saved', true, true]);
  // The address still wins over any save.
  assert.equal(startState({ search: '?quality=standard', saved: { tier: 'high', v: 1, at: now }, now }).tier, 'standard');
  // A broken version 1 save is a first visit.
  assert.equal(startState({ saved: { tier: 'high', v: 1, at: 'yesterday' }, now }).source, 'first-visit');
  assert.equal(startState({ saved: { tier: 'ultra', v: 1, at: now }, now }).source, 'first-visit');
});

test('start: a Standard saved before Stage 4 (version 1) is kept as it was, measured only once it is old', () => {
  const now = 2e12;
  const fresh = startState({ saved: { tier: 'standard', v: 1, at: now - 1000 }, now });
  assert.deepEqual([fresh.tier, fresh.source, fresh.measure, fresh.watch], ['standard', 'saved', false, false]);
  const old = startState({ saved: { tier: 'standard', v: 1, at: now - REMEASURE_MS - 1 }, now });
  assert.deepEqual([old.tier, old.source, old.measure, old.watch], ['standard', 'saved', true, false]);
  const ahead = startState({ saved: { tier: 'standard', v: 1, at: now + 1000 }, now });
  assert.equal(ahead.measure, true, 'a save from the future is measured again');
});

test('a version 1 High is measured on its visit and saved as version 2', async () => {
  const realNow = performance.now;
  globalThis.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  try {
    // A phone too slow for Stage 4's High: down at its first still moment.
    let map = fakeMap(() => 45); performance.now = () => map.now();
    let store = memory({ tier: 'high', v: 1, at: 4000 });
    const q = createQuality({ search: '', storage: store, now: () => 5000, saveData: false });
    assert.deepEqual([q.tier, q.info().source], ['high', 'saved']);
    q.start(map); map.emit('idle'); await new Promise(r => setTimeout(r, 400)); await q.settled();
    assert.equal(q.tier, 'standard');
    let kept = JSON.parse(store.getItem(QUALITY_KEY));
    assert.deepEqual([kept.tier, kept.v, kept.why], ['standard', 2, 'probe-slow']);
    // A phone fast enough: it stays on High, saved as version 2.
    map = fakeMap(() => 16.7); performance.now = () => map.now();
    store = memory({ tier: 'high', v: 1, at: 4000 });
    const q2 = createQuality({ search: '', storage: store, now: () => 5000, saveData: false });
    q2.start(map); map.emit('idle'); await new Promise(r => setTimeout(r, 400)); await q2.settled();
    assert.equal(q2.tier, 'high');
    kept = JSON.parse(store.getItem(QUALITY_KEY));
    assert.deepEqual([kept.tier, kept.v], ['high', 2]);
  } finally { performance.now = realNow; delete globalThis.document; }
});

test('start: the address pins a tier and switches visuals off', () => {
  const s = startState({ search: '?quality=standard&fx=-hd,-grade,other' });
  assert.deepEqual([s.tier, s.source, s.measure, s.watch], ['standard', 'address', false, false]);
  assert.deepEqual([...s.fxOff], ['hd', 'grade']);
  assert.equal(startState({ search: '?quality=probe' }).readout, true);
  assert.equal(startState({ search: '?quality=probe' }).source, 'first-visit');
});

test('on(): every flag is off on standard, on on high, and off when switched off', () => {
  const hi = createQuality({ search: '?quality=high', storage: memory(), saveData: false });
  const st = createQuality({ search: '?quality=standard', storage: memory(), saveData: false });
  for (const f of Object.keys(FLAGS)) { assert.equal(hi.on(f), FLAGS[f], f); assert.equal(st.on(f), false, f); }
  const off = createQuality({ search: '?quality=high&fx=-grade', storage: memory(), saveData: false });
  assert.equal(off.on('grade'), false); assert.equal(off.on('hd'), FLAGS.hd);
  assert.throws(() => hi.on('nope'));
});

test('on(): a visitor saving data gets no extra downloads: no sharper imagery, depth, seafloor or sharp shoreline', () => {
  const q = createQuality({ search: '?quality=high', storage: memory(), saveData: true });
  for (const f of ['hd', 'underlay', 'depth', 'seafloor', 'shore']) assert.equal(q.on(f), false, f);
  assert.equal(q.on('grade'), FLAGS.grade);
});

test('the seafloor is a High flag of its own, next to the depth: on for High, off on Standard, off with ?fx=-seafloor alone', () => {
  const keys = Object.keys(FLAGS);
  assert.equal(FLAGS.seafloor, true);
  assert.equal(keys.indexOf('seafloor'), keys.indexOf('depth') + 1, 'after depth in FLAGS');
  const hi = createQuality({ search: '?quality=high', storage: memory(), saveData: false });
  const st = createQuality({ search: '?quality=standard', storage: memory(), saveData: false });
  assert.equal(hi.on('seafloor'), true); assert.equal(st.on('seafloor'), false);
  const off = createQuality({ search: '?quality=high&fx=-seafloor', storage: memory(), saveData: false });
  assert.equal(off.on('seafloor'), false);
  for (const f of ['depth', 'shore', 'hd']) assert.equal(off.on(f), FLAGS[f], `${f} stays on`);
  assert.deepEqual(off.info().off, ['seafloor']);
});

test('stepDown: goes to standard once, saves it, tells listeners, never goes back up', () => {
  const store = memory({ tier: 'high', v: QUALITY_VERSION, at: 1000 });
  const q = createQuality({ search: '', storage: store, now: () => 2000, saveData: false });
  assert.equal(q.tier, 'high');
  const seen = []; q.onChange((t, why) => seen.push([t, why]));
  q.stepDown('moving'); q.stepDown('moving');
  assert.equal(q.tier, 'standard'); assert.deepEqual(seen, [['standard', 'moving']]);
  const kept = JSON.parse(store.getItem(QUALITY_KEY));
  assert.deepEqual([kept.tier, kept.v, kept.at, kept.why], ['standard', QUALITY_VERSION, 2000, 'moving']);
  for (const f of Object.keys(FLAGS)) assert.equal(q.on(f), false);
  assert.equal(q.info().steps.length, 1);
});

test('settled(): at once when not measuring', async () => {
  const q = createQuality({ search: '?quality=standard', storage: memory(), saveData: false });
  await q.settled();
});

// The probe and the moving check with a stand-in map that draws a frame each tick.
// realMs: real time a frame takes, for tests that act while the probe runs.
function fakeMap(frameMs, realMs = 0) {
  const on = new Map(); let t = 0, pending = false;
  const later = realMs ? f => setTimeout(f, realMs) : setImmediate;
  const emit = (ev, e) => [...(on.get(ev) || [])].forEach(f => f(e));
  const m = {
    on(ev, f) { if (!on.has(ev)) on.set(ev, new Set()); on.get(ev).add(f); },
    off(ev, f) { on.get(ev)?.delete(f); },
    once(ev, f) { const g = e => { m.off(ev, g); f(e); }; m.on(ev, g); },
    triggerRepaint() { if (pending) return; pending = true; later(() => { pending = false; t += frameMs(); emit('render'); }); },
    emit, now: () => t,
  };
  return m;
}

test('probe: a slow phone on its first visit steps down after the first still moment', async () => {
  const realNow = performance.now; const map = fakeMap(() => 45);
  globalThis.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  performance.now = () => map.now();
  try {
    const store = memory();
    const q = createQuality({ search: '', storage: store, now: () => 5000, saveData: false });
    assert.equal(q.tier, 'high');
    q.start(map); map.emit('idle');
    await new Promise(r => setTimeout(r, 400)); await q.settled();
    assert.equal(q.tier, 'standard');
    assert.equal(JSON.parse(store.getItem(QUALITY_KEY)).tier, 'standard');
    assert.equal(q.info().measured.why, 'slow'); // 45 ms frames: 33 fit in 1.5 s, median 45
  } finally { performance.now = realNow; delete globalThis.document; }
});

test('probe: a fast phone stays high; a fast result for a saved standard phone waits for the next visit', async () => {
  const realNow = performance.now;
  globalThis.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  try {
    let map = fakeMap(() => 16.7); performance.now = () => map.now();
    const q = createQuality({ search: '', storage: memory(), now: () => 5000, saveData: false });
    q.start(map); map.emit('idle'); await new Promise(r => setTimeout(r, 400)); await q.settled();
    assert.equal(q.tier, 'high');
    map = fakeMap(() => 16.7); performance.now = () => map.now();
    const store = memory({ tier: 'standard', v: QUALITY_VERSION, at: 0 });
    const q2 = createQuality({ search: '', storage: store, now: () => REMEASURE_MS + 10, saveData: false });
    q2.start(map); map.emit('idle'); await new Promise(r => setTimeout(r, 400)); await q2.settled();
    assert.equal(q2.tier, 'standard');
    assert.equal(JSON.parse(store.getItem(QUALITY_KEY)).tier, 'high');
  } finally { performance.now = realNow; delete globalThis.document; }
});

test('moving: a high phone that pans slowly steps down once, mid-visit', async () => {
  const realNow = performance.now;
  globalThis.document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  try {
    const map = fakeMap(() => 50); performance.now = () => map.now();
    const q = createQuality({ search: '', storage: memory({ tier: 'high', v: QUALITY_VERSION, at: 4000 }), now: () => 5000, saveData: false });
    q.start(map);
    map.emit('movestart');
    for (let i = 0; i < MOVING.frames + 2; i++) { map.triggerRepaint(); await new Promise(r => setImmediate(r)); }
    assert.equal(q.tier, 'standard'); assert.equal(q.info().steps[0].why, 'moving');
  } finally { performance.now = realNow; delete globalThis.document; }
});

// A document whose visibility the test controls, as the page's would be.
function fakeDocument() {
  const fns = new Set();
  return { hidden: false, addEventListener(ev, f) { if (ev === 'visibilitychange') fns.add(f); }, removeEventListener(ev, f) { fns.delete(f); }, set(h) { this.hidden = h; [...fns].forEach(f => f()); } };
}

test('probe: leaving the page mid-measure is thrown away and measured again on return, never saved as slow', async () => {
  const realNow = performance.now;
  const doc = globalThis.document = fakeDocument();
  try {
    const map = fakeMap(() => 16.7, 5); performance.now = () => map.now();
    const store = memory();
    const q = createQuality({ search: '', storage: store, now: () => 5000, saveData: false });
    q.start(map); map.emit('idle');
    await new Promise(r => setTimeout(r, 330));   // the probe has started (40 frames take 200 ms here)
    doc.set(true);                                 // the visitor switches app
    await new Promise(r => setTimeout(r, 200));
    assert.equal(store.getItem(QUALITY_KEY), null, 'nothing saved from the cut run');
    assert.equal(q.tier, 'high');
    doc.set(false);                                // back: measured again after a second
    await q.settled();
    assert.equal(q.tier, 'high');
    assert.equal(q.info().measured.why, 'fast');
    assert.equal(JSON.parse(store.getItem(QUALITY_KEY)).tier, 'high');
  } finally { performance.now = realNow; delete globalThis.document; }
});

test('probe: a visitor who keeps leaving gets no saved tier and stays on the watch', async () => {
  const realNow = performance.now;
  const doc = globalThis.document = fakeDocument();
  try {
    const map = fakeMap(() => 16.7, 5); performance.now = () => map.now();
    const store = memory();
    const q = createQuality({ search: '', storage: store, now: () => 5000, saveData: false });
    let done = false; q.settled().then(() => { done = true; });
    q.start(map); map.emit('idle');
    await new Promise(r => setTimeout(r, 330));
    for (let i = 0; i <= PROBE.rerun; i++) {
      doc.set(true); await new Promise(r => setTimeout(r, 20)); doc.set(false);
      await new Promise(r => setTimeout(r, 1050));
    }
    await new Promise(r => setTimeout(r, 50));
    assert.ok(done, 'the tier is settled');
    assert.equal(q.tier, 'high');
    assert.equal(q.info().measured, null);
    assert.equal(store.getItem(QUALITY_KEY), null, 'nothing saved: the next visit measures');
  } finally { performance.now = realNow; delete globalThis.document; }
});

test('probe: back, away again within the second, back: measured a second after the last return', async () => {
  const realNow = performance.now;
  const doc = globalThis.document = fakeDocument();
  try {
    const map = fakeMap(() => 16.7, 5); performance.now = () => map.now();
    const store = memory();
    const q = createQuality({ search: '', storage: store, now: () => 5000, saveData: false });
    q.start(map); map.emit('idle');
    await new Promise(r => setTimeout(r, 330));
    doc.set(true); await new Promise(r => setTimeout(r, 20)); doc.set(false);   // cut, back
    await new Promise(r => setTimeout(r, 300)); doc.set(true);                   // away again inside the second
    await new Promise(r => setTimeout(r, 20)); doc.set(false);                   // back for good
    await new Promise(r => setTimeout(r, 600));
    assert.equal(q.info().measured, null, 'no run yet: the page has only just come back');
    assert.equal(store.getItem(QUALITY_KEY), null);
    await q.settled();
    assert.equal(q.info().measured.why, 'fast');
    assert.equal(q.info().cuts, 1);
  } finally { performance.now = realNow; delete globalThis.document; }
});

test('probe: a step down by the moving watch while the probe waits is kept, not overwritten', async () => {
  const realNow = performance.now;
  const doc = globalThis.document = fakeDocument();
  try {
    let ms = 16.7; const map = fakeMap(() => ms, 5); performance.now = () => map.now();
    const store = memory();
    const q = createQuality({ search: '', storage: store, now: () => 5000, saveData: false });
    q.start(map); map.emit('idle');
    await new Promise(r => setTimeout(r, 330));
    doc.set(true); await new Promise(r => setTimeout(r, 20)); doc.set(false);   // cut: the rerun waits a second
    ms = 50; map.emit('movestart');                                              // a slow pan meanwhile
    for (let i = 0; i < MOVING.frames + 2; i++) { map.triggerRepaint(); await new Promise(r => setTimeout(r, 7)); }
    map.emit('moveend'); ms = 16.7;
    assert.equal(q.tier, 'standard');
    await q.settled();
    assert.equal(q.tier, 'standard');
    assert.equal(JSON.parse(store.getItem(QUALITY_KEY)).why, 'moving', 'the watch\u2019s record stands');
    assert.equal(q.info().measured, null);
  } finally { performance.now = realNow; delete globalThis.document; }
});
