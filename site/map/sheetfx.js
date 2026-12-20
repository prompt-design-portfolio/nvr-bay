// The bottom sheet's moves on the High tier, with transforms only (Stage 3,
// flag `sheet`).
//
// On Standard the sheet grows and shrinks by animating its height, and the
// map's bottom edge follows by animating `bottom`: every frame of those
// 0.25 s lays the page out again, and the map is resized (its canvas made
// anew) at in-between sizes, once for each frame drawn: 8 to 12 times a move
// at full speed on the test computer, 5 with its CPU slowed four times.
//
// Here the slide lays the page out once at the start and once at the end,
// and the map takes its new size once (map.js's fitMap skips the repeats at
// the same size; MapLibre's own size watcher still resizes once more, at the
// same size a frame or two later, which the page cannot reach):
// - The sheet slides with `translate`. Growing, it takes its new height at
//   the start and slides up into place; shrinking, it keeps its height,
//   slides down, and takes its new height at the end.
// - The map grows at the start (under a sheet still covering that strip) or
//   shrinks at the end (once the sheet has covered it), so no bare strip
//   ever shows.
// - What sits on the map's bottom edge (the time bar, the sign-up bar, the
//   zoom buttons, the zoom hint) glides with `translate`, a property of its
//   own, so it never meets an element's `transform`.
// - The map's picture glides by camera, exactly as far as the per-frame
//   resizes moved it (half the change in the map's height), so it does not
//   jump when the map is resized. If another move is under way (a fly to a
//   spot, the visitor's own drag), the map only takes its new size and that
//   move carries on: the slide never stops or undoes it.
// Every position at the end is the one the old way gives. Standard and
// reduced motion keep the old way (the CSS transitions on height and bottom).
import { easeInOut } from './camera.js';

export const SHEETFX = Object.freeze({ ms: 250, ease: 'var(--ease-in-out, cubic-bezier(.4,0,.2,1))' });

export function createSheetFx({ getMap, stage, panel, wrap, enabled, onEnd }) {
  const reduced = () => !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const on = () => enabled() && !reduced() && 'translate' in document.documentElement.style;
  let cur = null, count = 0;
  const ms = () => { const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dur-2')); return Number.isFinite(v) && v > 0 ? v : SHEETFX.ms; };

  // The old transitions on height and bottom are switched off only while this is on.
  function sync() { stage.classList.toggle('sheetfx', on()); }

  // Ends a move now: everything at its end state.
  function finish() {
    const c = cur; if (!c) return;
    cur = null; clearTimeout(c.t);
    panel.style.removeProperty('--sheet-h'); wrap.style.removeProperty('--map-b');
    panel.style.transition = ''; panel.style.translate = '';
    wrap.classList.remove('sheet-glide', 'sheet-go'); wrap.style.removeProperty('--sheet-dy');
    // Laid out now, while the old transitions are still off: a step down to
    // Standard straight after must not replay the move with them.
    void panel.offsetHeight;
    const m = getMap();
    if (c.shrink && m) {
      // The map takes its smaller size now, under the sheet that covers the
      // strip, and its picture stays where it is on screen: at the centre it
      // had (as MapLibre keeps it when resized each frame), or, if the map
      // was moved meanwhile, the point now on the new centre line. A move
      // still under way that is not the slide's own goes on undisturbed.
      c.ours = true;
      const moved = c.user || c.other;
      if (moved && m.isMoving()) m.resize();
      else {
        // Another move (a fly) that took the map away from where the slide's
        // own glide puts it, and has ended: the map keeps that move's centre,
        // as the old per-frame resizes do. (A resize alone also reports a
        // move; the map is then still where the glide put it.)
        const g = c.G && m.project(c.G);
        const atG = !!g && Math.abs(g.x - c.W / 2) < 1 && Math.abs(g.y - c.H0 / 2) < 1;
        if (c.other && !c.user && !atG) m.resize();
        else {
          if (m.isMoving()) m.stop();   // the slide's own glide, its timer late
          const keep = moved ? m.unproject([c.W / 2, m.getContainer().clientHeight / 2]) : c.C0;
          m.resize();
          if (keep) m.jumpTo({ center: keep });
        }
      }
      c.ours = false;
    } else if (m && c.glide && !c.user && !c.other && m.isMoving()) {
      // A growing slide cut short (the next move of the sheet starts at
      // once): its own glide ends at its end place, so the next slide starts
      // from a still map at the centre it had.
      c.ours = true; m.stop(); m.jumpTo({ center: c.C0 }); c.ours = false;
    }
    count++;
    // What depends on the map's edge (the room for the zoom buttons and the
    // sign-up bar) is measured again, now that nothing is shifted.
    onEnd?.();
  }

  return {
    sync,
    finish,
    state: () => ({ running: !!cur, done: count, on: on() }),
    // Before the sheet's variables change: where everything is now.
    snapshot() {
      sync(); finish();
      if (!on()) return null;
      const m = getMap();
      // The map's own sizes are whole pixels (MapLibre reads clientHeight).
      return { h0: panel.getBoundingClientRect().height, M0: wrap.getBoundingClientRect().height, H0: m?.getContainer().clientHeight, C0: m?.getCenter() };
    },
    // After they changed: slides from the snapshot to the new places.
    play(s) {
      if (!s) return;
      const m = getMap();
      const h1 = panel.getBoundingClientRect().height, M1 = wrap.getBoundingClientRect().height;
      const dh = h1 - s.h0, dM = M1 - s.M0;
      if (Math.abs(dh) < 1 && Math.abs(dM) < 1) return;
      const D = ms(), W = wrap.clientWidth, H1 = m?.getContainer().clientHeight;
      // user: the visitor moved the map; other: something else did (a fly);
      // ours: the slide's own camera calls, which count as neither.
      const c = cur = { shrink: dM < -0.5, W, H0: s.H0, C0: s.C0, G: null, glide: false, user: false, other: false, ours: false, t: null };
      // The sheet. Shrinking, it keeps its height until the end.
      let p0 = 0;
      if (dh < 0) { panel.style.setProperty('--sheet-h', `${s.h0}px`); p0 = 0; } else p0 = dh;
      panel.style.transition = 'none'; panel.style.translate = `0 ${p0}px`;
      // The map's bottom edge: shrinking, it stays put until the end and
      // what sits on it glides up; growing, it is already in its new place
      // and what sits on it glides down from where it was.
      let e0 = 0;
      if (c.shrink) wrap.style.setProperty('--map-b', `${(wrap.parentElement.clientHeight || 0) - s.M0}px`);
      else if (dM > 0.5) e0 = -dM;
      wrap.style.setProperty('--sheet-dy', `${e0}px`); wrap.classList.add('sheet-glide');
      void panel.offsetWidth;   // the start, laid out once
      panel.style.transition = `translate ${D}ms ${SHEETFX.ease}`;
      panel.style.translate = dh < 0 ? `0 ${-dh}px` : '0 0';
      wrap.classList.add('sheet-go');
      wrap.style.setProperty('--sheet-dy', c.shrink ? `${dM}px` : '0px');
      // The picture: half the change in the map's height, as the per-frame
      // resizes moved it. A move of any other kind takes over.
      if (m && s.C0 && s.H0 && H1 && H1 !== s.H0) {
        const mark = e => { if (c.ours) return; if (e.originalEvent) c.user = true; else c.other = true; };
        m.on('movestart', mark);
        c.ours = true;
        if (m.isMoving()) {
          // A move under way (a fly, a fling): it carries on. Growing, the
          // map takes its new size now; shrinking, at the end.
          c.other = true;
          if (!c.shrink) m.resize();
        } else if (c.shrink) {
          c.G = m.unproject([W / 2, s.H0 - H1 / 2]);   // where the glide puts the centre
          m.panBy([0, (s.H0 - H1) / 2], { duration: D, easing: easeInOut });
        } else {
          // The map is larger already: resized now, placed so its picture
          // has not moved (the point on the new centre line), then eased to
          // the centre it had.
          const at = m.unproject([W / 2, H1 / 2]);
          m.resize(); m.jumpTo({ center: at });
          m.easeTo({ center: s.C0, duration: D, easing: easeInOut });
          c.glide = true;
        }
        c.ours = false;
        setTimeout(() => m.off('movestart', mark), D + 50);
      }
      c.t = setTimeout(() => { if (cur === c) finish(); }, D + 20);
    },
  };
}
