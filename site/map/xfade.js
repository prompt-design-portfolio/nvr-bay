// Crossfades for the Hot Map on the High tier (Stage 3, 20 Dec 2026).
//
// A layer, the Hot Map switch or the background used to change in one frame:
// the old picture went, and the new one popped in when its data or tiles
// arrived. crossfade(change) copies the map's picture as it is into a canvas
// laid exactly over it (below the station labels and numbers), makes the
// change underneath, waits until the new picture is drawn, then fades the
// copy out. The copy stays `hold` ms at most from the change, even when the
// change itself waits on the network. Nothing about how a layer is drawn
// changes, and the picture at rest is exactly what it would be without the
// fade. A second change while a copy is still held runs under that same copy.
//
// No fade, only the change, when: the flag for that kind is off or the tier
// is Standard (enabled(kind)), the visitor asked for reduced motion, the tab
// is hidden, or the map draws no frame within FRAME_MS. If the map moves or
// changes size while the copy shows, the copy fades out at once (it would no
// longer line up), and if it is already fading out it goes there and then.

export const XFADE = Object.freeze({ ms: 400, off: 250, cut: 120, hold: 1000, frameMs: 150, ease: 'var(--ease-in-out, cubic-bezier(.4,0,.2,1))' });

export function createXfade({ getMap, enabled }) {
  let cur = null, gen = 0, done = 0, missed = 0, last = null;
  const reduced = () => !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const camKey = m => { const c = m.getCenter(), cv = m.getCanvas(); return `${c.lng},${c.lat},${m.getZoom()},${cv.width}x${cv.height}`; };

  // Removes the copy now, or fades it out over ms. While it fades out it
  // still listens for the map moving (f.onMove ends it at once then).
  function drop(f, ms = 0) {
    if (!f || f.gone) return;
    f.gone = true;
    if (cur === f) cur = null;
    let t = null;
    const end = f.end = () => {
      if (f.ended) return; f.ended = true;
      clearTimeout(t);
      const m = getMap(); if (m && f.onMove) { m.off('move', f.onMove); m.off('resize', f.onMove); }
      f.el.remove(); done++; last = { ...f.info, ended: true };
    };
    if (!ms) return end();
    f.el.style.transition = `opacity ${ms}ms ${XFADE.ease}`;
    // Read the style once so the transition starts from the copy at full.
    void f.el.offsetWidth;
    f.el.style.opacity = '0';
    t = setTimeout(end, ms + 50);
  }

  // The next frame the map draws, copied into a canvas over it; null if it
  // draws none within FRAME_MS.
  function capture(m) {
    return new Promise(res => {
      const gl = m.getCanvas();
      let t = null;
      const on = () => {
        clearTimeout(t);
        try {
          const el = document.createElement('canvas');
          el.width = gl.width; el.height = gl.height;
          el.className = 'nvr-xfade'; el.setAttribute('aria-hidden', 'true');
          el.style.cssText = `position:absolute;left:0;top:0;width:${gl.style.width || `${gl.clientWidth}px`};height:${gl.style.height || `${gl.clientHeight}px`};pointer-events:none;opacity:1`;
          // Same task as the draw: the drawing buffer still holds this frame.
          el.getContext('2d').drawImage(gl, 0, 0);
          gl.after(el);
          res(el);
        } catch { res(null); }
      };
      m.once('render', on);
      t = setTimeout(() => { m.off('render', on); res(null); }, XFADE.frameMs);
      m.triggerRepaint();
    });
  }

  // One rendered frame from now.
  const frame = m => new Promise(res => { const t = setTimeout(res, XFADE.frameMs); m.once('render', () => { clearTimeout(t); res(); }); m.triggerRepaint(); });

  // Runs change() under a fading copy of the map. `ready` (optional) returns
  // a promise for the moment the new picture is in (tiles loaded, say). The
  // copy waits for the change, one frame, `ready` and one more frame, but
  // `hold` ms at most from the change. Returns what change() returns.
  async function crossfade(change, { ready = null, hold = XFADE.hold, ms = XFADE.ms, kind = '' } = {}) {
    const m = getMap();
    const me = ++gen;
    if (!m || !m.style?._loaded || !enabled(kind) || reduced() || document.hidden) { if (cur) drop(cur); return change(); }
    // A copy still held from the last change: this change runs under it too,
    // so the half-drawn picture between the two is never shown or copied.
    let f = cur && !cur.gone ? cur : null;
    if (f) f.info = { ...f.info, kind, ms, joined: (f.info.joined || 0) + 1 };
    else {
      const el = await capture(m);
      if (me !== gen) { el?.remove(); return change(); }
      // The map drew no frame in time (a device too slow for a fade, or one
      // busy loading): the change happens at once, as on Standard.
      if (!el) { missed++; last = { kind, missed: 'no frame within frameMs' }; return change(); }
      f = cur = { el, gone: false, info: { kind, ms, started: performance.now() } };
      const key = camKey(m), g = f;
      f.onMove = () => { if (camKey(m) === key) return; if (g.gone) g.end?.(); else drop(g, XFADE.cut); };
      m.on('move', f.onMove); m.on('resize', f.onMove);
    }
    // The copy stays until every change under it is drawn (each at most its
    // own `hold`): a change that joins does not cut short the wait of the
    // one before it (the new background's tiles, say).
    f.n = (f.n || 0) + 1;
    const t0 = performance.now();
    let p;
    try { p = Promise.resolve(change()); } catch (e) { p = Promise.reject(e); }
    p.catch(() => drop(f));
    // The new picture: the change done, one frame drawn after it, then
    // `ready`; or `hold` ms, whichever is first.
    await Promise.race([
      p.then(async () => { if (f.gone) return; await frame(m); if (ready) await ready(); await frame(m); }, () => {}),
      new Promise(r => setTimeout(r, hold)),
    ]);
    if (--f.n === 0 && !f.gone) {
      f.info.held = Math.round(performance.now() - t0);
      drop(f, ms);
    }
    return p;
  }

  return {
    crossfade,
    // Ends any fade at once (a step down to Standard, say).
    finish() { gen++; if (cur) drop(cur); },
    state: () => ({ running: !!cur, done, missed, last, enabled: enabled('layer') && !reduced(), base: enabled('base') && !reduced() }),
  };
}

// Resolves once every tile the map wants is loaded, checked at each frame,
// or after max ms.
export function tilesLoaded(m, max = 3000) {
  return new Promise(res => {
    let t = null;
    const end = () => { clearTimeout(t); m.off('render', check); m.off('idle', check); res(); };
    const check = () => { if (m.areTilesLoaded?.() !== false) end(); };
    t = setTimeout(end, max);
    m.on('render', check); m.on('idle', check);
    m.triggerRepaint();
  });
}
