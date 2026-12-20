// The Hot Map's first load on the High tier (Stage 3, 20 Dec 2026), as the
// owners chose it ("As shown, with outline"):
//
//   1. Black from the page's first paint (index.html). Before it the browser
//      shows its own blank page, as it always has (measured in Chromium).
//   2. A dim outline of the Bay's water at half strength, exactly where the
//      map will draw it, while the map loads: one small picture per group
//      (water-outline.png, tools/build-outline.py), asked for after the
//      page's own files.
//   3. The satellite and water fade in over it (0.4 s) as soon as the
//      background's own tiles for the view are in (map.js, earlyPicture),
//      without waiting for MapLibre's load event, which comes only once every
//      source is in: on slow 4G that was 2.7 s after the satellite, and the
//      picture came later than without the intro. Place names still on their
//      way come in with the map's own label fade (0.3 s); the charts' lines
//      (shoreline, depth lines) at once when their tiles arrive, as before
//      Stage 3. When the map moves once it has loaded (a spot or forecast
//      link, a part of the Bay without a saved view), once it has loaded and
//      its tiles are in, at most HOLD ms after that; and in any case at most
//      CAP ms after the page started it, loaded or not (a stalled tile never
//      keeps the map and its buttons black).
//   4. Then, once the map has loaded, the heat, spots, arrows and station
//      layers fade in (map.js, with the crossfade of xfade.js), so nothing
//      pops in.
//
// A link to a spot, a forecast or a part of the Bay, or a saved view zoomed
// in close, opens on plain black with the same fades: the outline would show
// the whole Bay, not what opens (or be blurry, zoomed in). Reduced motion: the outline shows, nothing
// fades. Standard, a visitor saving data, or the flag off: today's load.
//
// Before the map exists the outline is placed with MapLibre's own sums for
// the opening view (openingCamera); once it exists, with map.project.

export const INTRO = Object.freeze({ reveal: 400, hold: 3000, cap: 6000, tile: 512, strength: 0.5, ease: 'var(--ease-out, cubic-bezier(.2,.8,.2,1))' });

const X = lon => (lon + 180) / 360;
const Y = lat => (180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))) / 360;

// MapLibre 5's Mercator constrain: keep the view inside maxBounds, zooming in
// if the view is larger than them. Centre (cx, cy) in world units (0..1).
export function constrain(cx, cy, z, W, H, mb, minZ = 6.5, maxZ = 15.5) {
  z = Math.min(Math.max(z, minZ), maxZ);
  if (!mb) return { cx, cy, z };
  const ws = INTRO.tile * 2 ** z;
  const l = X(mb[0][0]) * ws, r = X(mb[1][0]) * ws, t = Y(mb[1][1]) * ws, b = Y(mb[0][1]) * ws;
  const sh = b - t < H ? H / (b - t) : 0, sw = r - l < W ? W / (r - l) : 0, s = Math.max(sw, sh);
  if (s) return { cx: sw ? (l + r) / 2 / ws : cx, cy: sh ? (t + b) / 2 / ws : cy, z: z + Math.log2(s) };
  return { cx: Math.min(Math.max(cx * ws, l + W / 2), r - W / 2) / ws, cy: Math.min(Math.max(cy * ws, t + H / 2), b - H / 2) / ws, z };
}

// The opening camera of a W x H map: fitted to `bounds` with `padding`, or
// at `center` and `zoom`; then constrained. null if MapLibre would not fit.
export function openingCamera({ W, H, bounds, padding = 10, center, zoom, maxBounds, minZoom = 6.5, maxZoom = 15.5 }) {
  let cx, cy, z;
  if (bounds) {
    const [[w, s], [e, n]] = bounds, dx = X(e) - X(w), dy = Y(s) - Y(n);
    if (W <= 2 * padding || H <= 2 * padding || !(dx > 0) || !(dy > 0)) return null;
    z = Math.min(Math.log2(Math.min((W - 2 * padding) / dx, (H - 2 * padding) / dy) / INTRO.tile), maxZoom);
    cx = (X(w) + X(e)) / 2; cy = (Y(n) + Y(s)) / 2;
  } else { cx = X(center[0]); cy = Y(center[1]); z = zoom; }
  return constrain(cx, cy, z, W, H, maxBounds, minZoom, maxZoom);
}

// Where a picture with these corners ([[w, n], [e, n], [e, s], [w, s]])
// falls on a W x H map with camera cam: { left, top, width, height } in px.
export function placeBox(cam, W, H, corners) {
  const ws = INTRO.tile * 2 ** cam.z, px = lon => (X(lon) - cam.cx) * ws + W / 2, py = lat => (Y(lat) - cam.cy) * ws + H / 2;
  const [[w, n], , [e, s]] = corners;
  return { left: px(w), top: py(n), width: px(e) - px(w), height: py(s) - py(n) };
}

export function createIntro({ reduced = () => !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches } = {}) {
  let veil = null, img = null, corners = null, mode = 'off', phase = 'off', map = null, after = [], holdT = null, capT = null, api = null, cut = false;
  const body = () => globalThis.document?.body;
  const mark = p => { phase = p; if (body()) { if (p === 'off') delete body().dataset.intro; else body().dataset.intro = p; } };

  function place(box) {
    if (!img || !box) return;
    Object.assign(img.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
  }
  // Placed by the map itself once it exists.
  function placeByMap() {
    if (!map || !img || !corners) return;
    const a = map.project(corners[0]), b = map.project(corners[2]);
    place({ left: a.x, top: a.y, width: b.x - a.x, height: b.y - a.y });
  }

  function end() {
    if (phase === 'done' || phase === 'off') return;
    clearTimeout(holdT); clearTimeout(capT);
    if (map) { map.off('move', placeByMap); map.off('resize', placeByMap); }
    veil?.remove(); veil = null; img = null;
    mark('done');
    const fns = after; after = [];
    for (const f of fns) { try { f(); } catch (e) { console.error(e); } }
  }

  return (api = {
    mode: () => mode,
    phase: () => phase,
    // Before the map exists: m is 'outline', 'black' or 'off'. For 'outline',
    // src is the picture, corners its corners, cam the opening camera
    // (openingCamera) of the W x H map.
    start({ m, wrap, src, corners: c, cam, W, H }) {
      mode = m; if (m === 'off' || !wrap) { mode = 'off'; return; }
      mark('wait');
      // The longest the black lasts, whatever the map is doing.
      capT = setTimeout(() => { if (phase === 'wait') api.reveal(null); }, INTRO.cap);
      veil = document.createElement('div');
      veil.id = 'map-intro'; veil.setAttribute('aria-hidden', 'true');
      // Over the map's canvas and its buttons (so they come in with the
      // picture), under everything else in #mapwrap. Styled here, so a page
      // without the intro has exactly today's markup and CSS.
      veil.style.cssText = `position:absolute;inset:0;z-index:0;background:#000;pointer-events:none;overflow:hidden;contain:strict;opacity:1`;
      wrap.querySelector('#map')?.after(veil);
      if (m !== 'outline' || !src || !cam) return;
      corners = c;
      img = new Image();
      img.alt = ''; img.decoding = 'async';
      try { img.fetchPriority = 'low'; } catch { /* older browsers */ }
      img.style.cssText = `position:absolute;opacity:0;max-width:none;image-rendering:auto;${reduced() ? '' : `transition:opacity ${INTRO.reveal}ms ${INTRO.ease};`}`;
      place(placeBox(cam, W, H, c));
      img.src = src;
      const shown = img;
      img.decode().then(() => {
        if (img !== shown || phase !== 'wait') return;
        veil.append(img);
        // Next frame, so the fade starts from nothing.
        requestAnimationFrame(() => { if (img === shown) img.style.opacity = String(INTRO.strength); });
      }).catch(() => {});
    },
    // Before the map exists, the map's area changed size (the sheet found
    // its height): the opening camera for the new size.
    place(cam, W, H) { if (!map && img && corners && cam) place(placeBox(cam, W, H, corners)); },
    // The map exists: the outline follows it from here on.
    mapCreated(m) {
      map = m;
      if (!veil) return;
      placeByMap();
      m.on('move', placeByMap); m.on('resize', placeByMap);
    },
    // Reveal once `ready` resolves (the background's tiles in) or after HOLD
    // ms, whichever is first; then run `next`. Called before the map has
    // loaded too (map.js earlyPicture, ready null: at once).
    reveal(ready, next) {
      if (next) after.push(next);
      // No intro, or already over: the next step now. Already revealing: at its end.
      if (phase === 'done' || phase === 'off') { const fns = after; after = []; for (const f of fns) f(); return; }
      if (phase !== 'wait') return;
      let go = false;
      const run = () => {
        if (go || phase !== 'wait') return; go = true;
        mark('reveal');
        if (reduced() || !veil) return end();
        veil.style.transition = `opacity ${INTRO.reveal}ms ${INTRO.ease}`;
        void veil.offsetWidth;
        veil.style.opacity = '0';
        holdT = setTimeout(end, INTRO.reveal + 50);
      };
      holdT = setTimeout(run, INTRO.hold);
      Promise.resolve(ready).then(run, run);
    },
    // At once: a step down, a failure, or anything else that ends it.
    finish() { cut = true; end(); },
    holding: () => phase === 'wait' || phase === 'reveal',
    // The map's own layers (heat, spots, forecast) come in after the picture
    // with a fade, also when the picture came in before the map had loaded.
    // Not after finish (a step down, a failure): then they show at once.
    layersWait: () => mode !== 'off' && !cut,
    state: () => ({ mode, phase, outline: !!img?.isConnected }),
  });
}
