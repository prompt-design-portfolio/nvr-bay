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
  `?quality=standard`, for the Satellite, Map and Dark backgrounds.

The page is opened with the frozen data in `../fixtures/visual-2026-12-19`,
the saved forecast in `../fixtures/forecast-2026-12-19` with the clock at
2026-12-19T02:40:00Z, white perch, no spots count, no service worker and a
stand-in for USGS's pictures (`tools/visual/tiles.mjs`).

Take them again only from code whose look is the reference, never to make
a failing test pass. A new interface element that is meant to be there goes
in `ALLOW_NEW` at the top of the test. (Stage 1 added none: the owners put
the source credits on the About page only, 19 Dec 2026.)

One edit by hand since: `camera.maxPitch` is 0, not 60, in all three
backgrounds. The owners locked the map flat and north up (19 Dec 2026,
commit "Map: keep the map flat and north up"); the map could be tilted
before with Shift and the arrow keys. Nothing else in the baseline changed.
