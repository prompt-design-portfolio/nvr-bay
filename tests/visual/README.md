Baselines for `tests/visual.browser.mjs` (`npm run test:visual`), taken
from the code before the visual work on the map (commit ebd2652, 19 Dec
2026) by `node tools/visual/baseline.mjs`: three runs, each in a new
browser, written only because the three were identical.

- `ui-boxes.json`: where every visible piece of the interface is,
  `[x, y, width, height]` in CSS px, on a 390 x 844 phone (3x), in five
  views (the whole Bay as the page opens, Bay Bridge, Baltimore harbour,
  lower Potomac, Tangier Sound) and four layer states (the Hot Map alone,
  then with the wind, wave or current forecast). What is drawn at a place on
  the map and moves with it is left out; `excluded` lists each with why.
- `style-standard.json`: the map's style as MapLibre reports it, normalised
  (`tools/visual/page.mjs` mapStyle), at the whole-Bay view with
  `?quality=standard`, for the Satellite, Map and Dark backgrounds. With it:
  the map's options (zoom limits, bounds, turning and tilting), the CSS on
  the map's canvas and containers, the images the style can draw, a SHA-256
  of the inline data, and a SHA-256 of each of the site's files the style
  loads (the water's fill picture, the chart tiles). Taken again on 19 Dec
  2026 from the same commit, ebd2652 (`baseline.mjs --root <worktree of
  ebd2652> --only styles`), when these were added after a check of the
  harness found that a filter on the canvas, a new zoom limit or a changed
  fill picture went unnoticed.

The boxes depend on how the browser draws text. The tools and tests start
Chromium as the machine that took them starts its Chrome
(`tools/visual/page.mjs` TEXT_ARGS: fonts not hinted, no LCD text, sRGB);
with Chrome's defaults, glyph widths round to whole pixels and 48 of the
whole-Bay view's 157 boxes move. With the switches, Chrome 153 and 158 both
match exactly. `fonts.conf` gives a GitHub runner the same fallback font.

The test checks the boxes on both tiers (`?quality=standard` at 1x,
`?quality=high` at 2x, where the sharper picture is drawn) and allows no
movement at all: the boxes repeat to the hundredth of a pixel here.
`VISUAL_TOLERANCE` (CSS px) is for a machine whose text measures
differently. `VISUAL_SETTLE_MS` raises the 45 s the map has to be still at
each view; the GitHub check sets 150 s, as its runner draws in software on
two cores.

The page is opened with the frozen data in `../fixtures/visual-2026-12-19`,
the saved forecast in `../fixtures/forecast-2026-12-19` with the clock at
2026-12-19T02:40:00Z, white perch, no spots count, no service worker and a
stand-in for USGS's pictures (`tools/visual/tiles.mjs`).

Take them again only from code whose look is the reference, never to make
a failing test pass. A new interface element that is meant to be there goes
in `ALLOW_NEW` at the top of the test. (Stage 1 added none: the owners put
the source credits on the About page only, 19 Dec 2026.)

One edit by hand since, in both takes: `camera.maxPitch` is 0, not 60, in
all three backgrounds. The owners locked the map flat and north up (19 Dec 2026,
commit "Map: keep the map flat and north up"); the map could be tilted
before with Shift and the arrow keys. Nothing else in the baseline changed.

`ui-boxes.json` taken again on 20 Dec 2026 (`baseline.mjs --only boxes`,
three identical runs) from the UI polish, stages 1 and 2, merged on the
visual upgrade's stage 2: the owners approved the new sizes of the sign-up,
the buttons, the type and the touch areas (Corey, 20 Dec 2026; size list in
the stage 2 report). `style-standard.json` is unchanged: the polish does not
touch the map's style.

`ui-boxes.json` taken again later on 20 Dec 2026 for the UI polish, stage 3:
the closed panel's ▲ is drawn now, 10 px wide where the phone's own font
made it about 15, so the peek's last span is narrower. Nothing else moved.
