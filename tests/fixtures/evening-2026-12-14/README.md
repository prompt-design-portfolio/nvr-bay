The 14 Dec 2026 evening update, for `tests/evening.browser.mjs`.

Built from the real answers every source gave at 10:20 pm Maryland time on
Mon 14 Dec 2026 (`node src/run.mjs --replay raw.json --now
2026-12-15T03:20:00Z --no-archive`), with the forecast built at the same
moment (`python3 forecast/build.py --out site/map/fc --now
2026-12-15T03:20:00Z`).

- `latest.json.gz`: the report (`site/data/latest.json`): four Small Craft
  Advisories to Tue 6 pm, each with its own area; readings from about 10 pm.
- `index.json`, `stations.json` and the ratings (`site/map/ratings/`) of
  the five species in season that day: striped bass, white perch, blue
  catfish, channel catfish and largemouth bass, and cobia (out of its
  months that day) (`<species>.json.gz`). Rebuilt
  on 15 Dec 2026 from the same answers with rules version 0.5 (partial
  ratings), by the replay command above in a copy of the repository.
- `fc/`: the forecast's first 12 hours (Mon 8 pm to Tue 7 am) for wind,
  waves and the Bay model's water; `meta.json` is cut to those hours, so
  every later hour reads "no forecast for this hour". No current frames and
  no hourly tables are kept, to keep the fixture small.
- `fc/measured.json.gz`: the buoys' readings at that update.

The update's run id is 2026-12-14T19:45 (the 7:45 pm slot).
