// How the page's own parts come and go on the High tier (Stage 3, flag
// `motion`): with opacity and `translate` only, in the shared durations and
// easing (map.css). Nothing here changes how anything looks once it has
// stopped, its size or its place.
//
// - body.fx-motion switches on the CSS entrances in map.css (the tap card,
//   the sign-up pill, a new banner, a spot's card as it opens). Off on
//   Standard and under reduced motion, also when reduced motion is turned on
//   with the page open. What the page measures to lay itself out (the spot
//   card, the tap card) only fades, in its place, so it is never measured
//   away from where it rests.
// - fresh(): markers and forecast numbers that a layer change adds fade in
//   with it; those already there do not blink.
// - pulse(el, cls) sets a class for one entrance only, so a part that is
//   drawn again (a spot's card on each hour) does not fade every time.
// - dock(): when a banner comes or goes at the top of the map, the rows
//   under it (the Hot Map switch, the keys) glide to their new place instead
//   of jumping, and only a banner that was not there before fades in. Once
//   they have stopped, onSettle lets the page measure them at rest.

export const MOTION = Object.freeze({ ms: 250, ease: 'var(--ease-out, cubic-bezier(.2,.8,.2,1))', pulse: 500 });

export function createMotion({ enabled }) {
  const reduced = () => !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const on = () => enabled() && !reduced();
  const sync = () => document.body?.classList.toggle('fx-motion', on());
  globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').addEventListener?.('change', sync);

  function pulse(el, cls, ms = MOTION.pulse) {
    if (!el || !on()) return;
    clearTimeout(el._nvrPulse?.[cls]);
    el.classList.add(cls);
    (el._nvrPulse ||= {})[cls] = setTimeout(() => el.classList.remove(cls), ms);
  }

  // The row slides from where it was (dy px away) to where it is now.
  function glide(el, dy) {
    el.style.transition = 'none'; el.style.translate = `0 ${dy}px`;
    void el.offsetWidth;
    el.style.transition = `translate ${MOTION.ms}ms ${MOTION.ease}`; el.style.translate = '0 0';
    clearTimeout(el._nvrGlide);
    el._nvrGlide = setTimeout(() => { el.style.transition = ''; el.style.translate = ''; }, MOTION.ms + 50);
  }

  // For ms after now, each marker or forecast number added under root fades in.
  function fresh(root, ms = MOTION.pulse) {
    if (!root || !on() || !('MutationObserver' in globalThis)) return;
    const sel = '.maplibregl-marker, .fcb';
    const mo = new MutationObserver(recs => {
      for (const r of recs) for (const n of r.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.matches(sel)) pulse(n, 'nvr-new');
        for (const k of n.querySelectorAll?.(sel) || []) pulse(k, 'nvr-new');
      }
    });
    mo.observe(root, { childList: true, subtree: true });
    setTimeout(() => mo.disconnect(), ms);
  }

  function dock({ box, watch, rows, onSettle }) {
    if (!box || !('MutationObserver' in globalThis)) return;
    const live = () => rows().filter(el => el.getClientRects().length);
    let tops = new Map();
    const read = () => { tops = new Map(live().map(el => [el, el.offsetTop])); };
    // A change of size that is not a banner (a banner's words wrapping
    // anew, a turned phone): the rows' places are read again, not glided.
    if ('ResizeObserver' in globalThis) new ResizeObserver(read).observe(box);
    let settleT = null;
    const mo = new MutationObserver(recs => {
      if (on()) {
        const gone = new Set();
        for (const r of recs) for (const n of r.removedNodes) if (n.nodeType === 1) gone.add(n.textContent);
        for (const r of recs) for (const n of r.addedNodes) if (n.nodeType === 1 && !gone.has(n.textContent)) pulse(n, 'nvr-new');
        let moved = false;
        for (const el of live()) { const was = tops.get(el); if (was != null) { const dy = was - el.offsetTop; if (Math.abs(dy) >= 1) { glide(el, dy); moved = true; } } }
        // After glide's own clean-up (ms + 50), so nothing is shifted.
        if (moved && onSettle) { clearTimeout(settleT); settleT = setTimeout(onSettle, MOTION.ms + 60); }
      }
      read();
    });
    for (const w of watch) if (w) mo.observe(w, { childList: true });
    read();
  }

  return { sync, pulse, dock, fresh, on };
}
