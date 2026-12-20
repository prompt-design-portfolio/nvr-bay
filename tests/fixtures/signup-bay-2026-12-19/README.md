Striped bass for the sign-up tests (`tests/signup.browser.mjs`), from the
same update as the visual tests' frozen copy (`../visual-2026-12-19`,
update 2026-12-19T12:30, Sat 12:30 pm, Maryland time). The tests read that
copy first and this folder second.

A first visit has no fish stored, and the map opens on striped bass, so its
ratings and rules are needed. The visual copy keeps only white perch.

- `map/ratings/striped-bass.json.gz`: built by `node src/run.mjs
  --rebuild-map` with the visual copy's files. Its `generated_at` is
  2026-12-19T17:31:59Z, as in the copy's `map/ratings/index.json`. That
  build's `index.json`, `stations.json` and `white-perch.json` were checked
  byte for byte against the copy's.
- `map/rules/striped-bass.json`: built from `rules/*.yaml` with those ratings.

Made on 20 Dec 2026 for the UI polish (Corey: "fix the test data").
