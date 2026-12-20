Virginia's data for the Hot Map's water and shoreline tests
(`tests/water.browser.mjs`), served after the visual tests' frozen copy
(`../visual-2026-12-19`), so the map can be moved into Virginia and show
Virginia's charts there. Nothing in it is checked: the tests are about how
the water is drawn.

Made on 20 Dec 2026 by `node tools/visual/freeze.mjs
tests/fixtures/water-va-2026-12-19 --group va --species white-perch`, after
`node src/run.mjs --group va --rebuild-map`: the report and ratings are both
from Virginia's update 2026-12-19T19:45.

- `data/latest-va.json.gz`: `site/data/latest-va.json` as committed.
- `map/ratings/va/index.json`, `stations.json`, `white-perch.json.gz`: built
  from the archive by `--rebuild-map` (white perch only: the tests open on it).
- `map/rules/va/conditions.json`, `white-perch.json`: built from
  the rules with the ratings.

Not here, so the page finds none (404): Virginia's forecast (`map/fc-va/`)
and its light refresh (`data/live-va.json`).
