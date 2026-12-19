The repository's own data for the Hot Map's visual tests
(`tests/visual.browser.mjs`, `tools/visual/`), kept frozen so a later
update cannot move a line of text on the page and fail a comparison that is
about the code.

Made on 19 Dec 2026 at commit ebd2652 by `node tools/visual/freeze.mjs
tests/fixtures/visual-2026-12-19`, after `node src/run.mjs --rebuild-map`:
the report and ratings are both from update 2026-12-19T12:30 (Sat 12:30 pm,
Maryland time), the latest archived update at that commit.

Laid out as the site serves it (`tools/visual/server.mjs --snap`), the large
files gzipped:

- `data/latest.json.gz`: `site/data/latest.json` as committed.
- `data/regions.json`: `site/data/regions.json` as committed.
- `map/ratings/index.json`, `map/ratings/stations.json`,
  `map/ratings/white-perch.json.gz`: built from the archive by
  `--rebuild-map`. Only white perch: the tests open on it, as the other
  browser tests do (striped bass is not rated while the owners' season
  calendar is empty).
- `map/rules/conditions.json`, `map/rules/white-perch.json`: built from
  `rules/*.yaml` with the ratings.

Not here, so the page finds none (404), as in the other browser tests:
`map/spots.json` (The First 1,000 count) and `data/live.json` (the light
refresh). The forecast is `../forecast-2026-12-19/fc`, served at `/map/fc/`.
