// Quality tiers for the Hot Map's visuals.
//
//   high      the upgraded visuals, each one behind a flag in FLAGS
//   standard  the map exactly as it was drawn before the upgrade
//
// The tier is chosen by measuring how fast this phone draws the map, never by
// guessing from the device. It is kept on the phone (nvr-hot-quality) and
// measured again after two weeks or when QUALITY_VERSION changes (except
// that a Standard saved under version 1 is kept until its two weeks are up:
// version 2 only added to High's cost; startState()). A phone with no
// saved tier starts on high and is measured once the map first goes still;
// if it draws slowly it steps down to standard. While the map moves on high,
// it steps down once, silently, if the frames come too slowly. It never steps
// up during a visit: a better measurement is saved for the next visit.
//
// Test and support switches in the address:
//   ?quality=high | standard   pin a tier (no measuring, no step-down)
//   ?quality=probe             measure as usual, and show the readout
//   ?fx=-hd,-grade             switch single visuals off on this visit
// Kill switch for everyone: set a flag in FLAGS to false.

// 2: Stage 4's layer animations cost more on High (20 Dec 2026).
export const QUALITY_VERSION = 2;
export const QUALITY_KEY = 'nvr-hot-quality';

// One flag per new visual. false = nobody gets it (no rollback needed).
export const FLAGS = Object.freeze({
  hd: true,        // imagery at the screen's own density (2x and 3x phones)
  underlay: true,  // a coarse copy of the imagery under the sharp one, so panning never shows bare ground
  grade: true,     // the imagery's colour grade
  fade: true,      // tile fade-in and the ground colour matched to the imagery
  depth: true,     // depth-shaded water from NOAA BlueTopo (depth.js)
  seafloor: true,  // the sculpted seafloor: BlueTopo lit in Blender, over the depth shading (seafloor.js, seafloor/)
  shore: true,     // a crisp shoreline over the satellite: the charts' water drawn sharp, the fill taken back (shore.js)
  camera: true,    // camera moves timed by distance and eased in and out, after the sheet settles (camera.js)
  xfade: true,     // a layer, the Hot Map switch and the station layers fade in and out (xfade.js)
  basefade: true,  // the background (Satellite, Map, Dark) crossfades once the new tiles are in (xfade.js)
  intro: true,     // first load: the dim outline of the water, then the picture and the layers fade in (intro.js)
  sheet: true,     // the bottom sheet slides with transforms and the map changes size once per move (sheetfx.js)
  motion: true,    // the page's parts come and go with opacity and translate: the tap card, the sign-up pill, banners, a spot's card (motion.js, map.css)
  // Stage 4: the layer animations.
  streaks: true,   // wind and current streaks: more of them, longer smooth tapered trails, drawn from a position history on the graphics chip (fcgl.js, WebGL 2 only)
  wash: true,      // the forecast colour wash: smooth between the forecast's squares, dithered, and an eased blend from hour to hour (fcgl.js)
  heathd: true,    // the gold heat summed at full size and high precision, dithered, with a soft edge at the shore (hotgl.js)
  heatfade: true,  // the heat and the glow fade when the hour or the fish changes, and the glow fades in by zoom (hotgl.js)
  marks: true,     // wave arrows, spot dots, forecast numbers and station labels fade in and out instead of popping (fcgl.js, map.js, forecast.js)
});

export const REMEASURE_MS = 14 * 864e5;
// Measuring: frames drawn back to back once the map is first still.
// A run cut short by the visitor leaving the page is thrown away and run
// again once they are back (at most `rerun` times); it is never saved.
export const PROBE = Object.freeze({ frames: 40, warmup: 5, maxMs: 1500, retries: 1, rerun: 3 });
// High if the median frame is 20 ms or less (50 a second or better) and nine
// frames in ten take 34 ms or less (two 60 Hz frames).
export const HIGH_IF = Object.freeze({ med: 20, p90: 34 });
// While moving on high: step down if the median of the last 60 frames drawn
// while moving is over 35 ms. A steady 30 a second (33.3 ms, as on a phone in
// low-power mode) holds 30 and is not slow. On a 60 Hz screen frames come in
// whole refreshes (33.3 or 50 ms), so this trips somewhere between about 25
// and 28 a second, depending on how even the frames are.
export const MOVING = Object.freeze({ frames: 60, med: 35 });

export const quantile = (xs, q) => {
  if (!xs.length) return null;
  const a = [...xs].sort((x, y) => x - y), i = Math.min(a.length - 1, Math.max(0, Math.ceil(q * a.length) - 1));
  return a[i];
};

// The tier a probe's frame times call for.
export function decideTier(ms, { frames = PROBE.frames, warmup = PROBE.warmup } = {}) {
  const xs = ms.slice(warmup).filter(x => x > 0 && x < 1000);
  const med = quantile(xs, 0.5), p90 = quantile(xs, 0.9);
  // Too few frames in the time allowed: this phone draws slowly.
  if (xs.length < Math.min(10, frames - warmup)) return { tier: 'standard', med, p90, n: xs.length, why: 'few-frames' };
  const ok = med <= HIGH_IF.med && p90 <= HIGH_IF.p90;
  return { tier: ok ? 'high' : 'standard', med, p90, n: xs.length, why: ok ? 'fast' : (med <= HIGH_IF.med ? 'uneven' : 'slow') };
}

// True when frames drawn while moving call for a step down.
export function movingTooSlow(ms) {
  if (ms.length < MOVING.frames) return false;
  return quantile(ms.slice(-MOVING.frames), 0.5) > MOVING.med;
}

const TIERS = new Set(['high', 'standard']);
// Where the visit starts: from the address, the saved tier, or high to be measured.
export function startState({ search = '', saved = null, now = 0 } = {}) {
  const q = new URLSearchParams(search);
  const want = q.get('quality');
  const fxOff = new Set((q.get('fx') || '').split(',').map(s => s.trim()).filter(s => s.startsWith('-')).map(s => s.slice(1)));
  const readout = want === 'probe';
  if (TIERS.has(want)) return { tier: want, source: 'address', measure: false, watch: false, fxOff, readout };
  const ok = saved && typeof saved === 'object' && saved.v === QUALITY_VERSION && TIERS.has(saved.tier) && Number.isFinite(saved.at);
  if (ok) return { tier: saved.tier, source: 'saved', measure: now - saved.at > REMEASURE_MS || now < saved.at, watch: saved.tier === 'high', fxOff, readout };
  // Saved before Stage 4 (version 1). Stage 4 only added to High's cost, so
  // a phone too slow for High then is too slow now: its Standard is kept
  // as it was. One saved as High starts on High, as saved, and is measured
  // again on Stage 4's costs.
  const v1 = saved && typeof saved === 'object' && saved.v === 1 && Number.isFinite(saved.at);
  if (v1 && saved.tier === 'standard') return { tier: 'standard', source: 'saved', measure: now - saved.at > REMEASURE_MS || now < saved.at, watch: false, fxOff, readout };
  if (v1 && saved.tier === 'high') return { tier: 'high', source: 'saved', measure: true, watch: true, fxOff, readout };
  return { tier: 'high', source: 'first-visit', measure: true, watch: true, fxOff, readout };
}

export function createQuality({ search = location.search, storage = globalThis.localStorage, now = () => Date.now(), saveData = !!globalThis.navigator?.connection?.saveData } = {}) {
  const read = () => { try { return JSON.parse(storage?.getItem(QUALITY_KEY) || 'null'); } catch { return null; } };
  const write = v => { try { storage?.setItem(QUALITY_KEY, JSON.stringify(v)); } catch { /* private mode */ } };
  const st = startState({ search, saved: read(), now: now() });
  let tier = st.tier, measured = null, steps = [], probing = false, cuts = 0;
  const fns = new Set();
  // Resolves once the tier for this visit is known (at once, unless it is being measured).
  let settle; const settled = new Promise(r => { settle = r; });
  if (!st.measure) settle();
  const set = (t, why) => {
    if (t === tier) return;
    tier = t; steps.push({ to: t, why, at: now() });
    if (globalThis.document?.body) document.body.dataset.quality = tier;
    for (const f of fns) { try { f(tier, why); } catch (e) { console.error(e); } }
    readout();
  };
  const save = (t, m, why) => write({ tier: t, v: QUALITY_VERSION, at: now(), med: m?.med ?? null, p90: m?.p90 ?? null, why });
  if (globalThis.document?.body) document.body.dataset.quality = tier;

  // Frame times of `n` frames drawn back to back (or as many as fit in
  // maxMs), and whether the page was hidden at any moment while they were
  // drawn (the browser stops drawing then, so the times say nothing).
  const frames = map => new Promise(res => {
    const t = []; let last = 0, cut = !!document.hidden; const t0 = performance.now();
    const hid = () => { if (document.hidden) { cut = true; done(); } };
    const done = () => { map.off('render', onRender); document.removeEventListener('visibilitychange', hid); res({ t, cut }); };
    const onRender = () => {
      const x = performance.now(); if (last) t.push(x - last); last = x;
      if (document.hidden) cut = true;
      if (cut || t.length >= PROBE.frames || x - t0 > PROBE.maxMs) done(); else map.triggerRepaint();
    };
    document.addEventListener('visibilitychange', hid);
    map.on('render', onRender); map.triggerRepaint();
  });
  const visible = () => (document.hidden ? new Promise(res => document.addEventListener('visibilitychange', function f() { if (!document.hidden) { document.removeEventListener('visibilitychange', f); res(); } })) : Promise.resolve());
  const wait = ms => new Promise(res => setTimeout(res, ms));

  async function probe(map) {
    if (probing) return; probing = true; readout();
    const from = tier;
    try {
      let r = null;
      for (let i = 0; ;) {
        // Only on a visible page, and a second after the visitor comes back.
        while (document.hidden) { await visible(); await wait(1000); }
        const f = await frames(map);
        // Left the page while measuring: throw the run away and measure again once back.
        if (f.cut) { r = null; if (++cuts > PROBE.rerun) break; readout(); continue; }
        r = decideTier(f.t);
        // A busy moment (data arriving) makes frames uneven: try once more.
        if (r.why !== 'uneven' || ++i > PROBE.retries) break;
        await wait(2000);
      }
      // The last run was cut short and the visitor kept leaving: nothing is
      // saved (not even an earlier uneven run, which only ever asks for a
      // retry), the visit stays on its tier with the moving watch, and the
      // next visit measures.
      if (!r) return;
      // The moving watch stepped down while this ran: these frames are not
      // High's, and the watch's record stands.
      if (tier !== from) return;
      measured = r;
      save(r.tier, r, `probe-${r.why}`);
      // Down now if needed; up only from the next visit.
      if (r.tier === 'standard') set('standard', `probe-${r.why}`);
    } finally { probing = false; settle(); readout(); }
  }

  // Frames drawn while the map moves, on high only.
  function watch(map) {
    let moving = false, last = 0; const ms = [];
    map.on('movestart', () => { moving = true; last = 0; });
    map.on('moveend', () => { moving = false; });
    map.on('render', () => {
      if (!moving || tier !== 'high' || st.source === 'address') return;
      const x = performance.now(); if (last && x - last < 1000) ms.push(x - last); last = x;
      if (ms.length > MOVING.frames) ms.shift();
      if (movingTooSlow(ms)) { const m = { med: quantile(ms, 0.5), p90: quantile(ms, 0.9) }; ms.length = 0; save('standard', m, 'moving'); set('standard', 'moving'); }
    });
  }

  let box = null;
  function readout() {
    if (!st.readout || !globalThis.document?.body) return;
    if (!box) {
      box = document.createElement('div'); box.id = 'quality-readout'; box.setAttribute('aria-hidden', 'true');
      box.style.cssText = 'position:fixed;left:4px;bottom:4px;z-index:9999;pointer-events:none;font:11px/1.3 ui-monospace,monospace;color:#fff;background:rgba(0,0,0,.75);padding:3px 6px;border-radius:4px;white-space:pre';
      document.body.append(box);
    }
    const m = measured, r = v => (v == null ? '-' : v.toFixed(1));
    box.textContent = `quality ${tier} (${st.source})\nprobe ${m ? `${m.why} med ${r(m.med)} p90 ${r(m.p90)} n ${m.n}` : probing ? 'running' : cuts ? 'not saved' : 'not run'}${cuts ? ` (cut ${cuts})` : ''}\nsteps ${steps.map(s => `${s.to}:${s.why}`).join(' ') || 'none'}\noff ${[...st.fxOff].join(',') || 'none'}${saveData ? ' saveData' : ''}`;
  }

  const api = {
    get tier() { return tier; },
    // Is this new visual on for this visit?
    on(name) {
      if (!(name in FLAGS)) throw new Error(`no quality flag ${name}`);
      if (tier !== 'high' || !FLAGS[name] || st.fxOff.has(name)) return false;
      // A visitor who asked their browser to save data gets none of the extra
      // downloads: no sharper imagery, no depth, no seafloor, no sharp
      // shoreline, no outline.
      if ((name === 'hd' || name === 'underlay' || name === 'depth' || name === 'seafloor' || name === 'shore' || name === 'intro') && saveData) return false;
      return true;
    },
    onChange(fn) { fns.add(fn); return () => fns.delete(fn); },
    settled: () => settled,
    // Called once the map exists: measure at the first still moment, then watch.
    start(map) {
      readout();
      if (st.watch) watch(map);
      if (st.measure) map.once('idle', () => setTimeout(() => probe(map), 300));
    },
    stepDown(why = 'asked') { if (tier !== 'standard') { save('standard', null, why); set('standard', why); } },
    info: () => ({ tier, source: st.source, measured, cuts, steps: steps.slice(), flags: { ...FLAGS }, off: [...st.fxOff], saveData, version: QUALITY_VERSION }),
  };
  return api;
}
