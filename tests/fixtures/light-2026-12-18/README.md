The 18 Dec 2026 12:30 pm update, for `tests/live-page.test.mjs` and
`tests/live.browser.mjs` (the hourly light refresh on the page).

- `latest.json.gz`: the Maryland report (`site/data/latest.json`) as the
  update committed it (commit "Bay report update 2026-12-18T12:30").
- `index.json`, `stations.json` and `striped-bass.json.gz`: the ratings
  (`site/map/ratings/`) of that update, rebuilt by
  `node src/run.mjs --rebuild-map` in a copy of the repository at that commit.

The update's run id is 2026-12-18T12:30. Kept here so that a later update
on main cannot change what these tests see.
