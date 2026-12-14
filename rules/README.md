# NVR Hot Map rules: how to read and change them

One file per species. Each file says how the Hot Map scores a place for that
species from today's conditions and the place's charted structure. A script
(`src/hotmap.mjs`, scoring in `site/map/score.js`) reads these files every
morning. No AI is involved.

**Status today: version 0.3, approved by NVR on 14 December 2026.** They
began as base rules on 13 December 2026. NVR may still check the ratings
against days on the water and change the numbers; each change raises the
version and the page shows it.

## Where each number comes from

- `basis: source` — the number or the idea comes from a published agency
  page that was opened and read. The quote, the link and the date read are
  in the file.
- `basis: judgement` — NVR's own base setting. No published source we could
  open gives the number. The file says so, and the page says the rules rest
  partly on NVR's judgement.

## The parts of a file

- `in_season.months`: the months the species is rated (1 = January).
- `regions`: the parts of the Bay it is rated in (`upper`, `middle`,
  `lower`, `potomac`).
- `season_calendar`: for striped bass only. The owners' calendar
  (`season/striped-bass.json`) decides where and when striped bass are
  rated. No entry for a day, or a no-targeting period, means no striped bass
  rating there that day.
- `factors`: each condition, its `weight` (how much it counts) and its
  numbers.
  - `temperature`: water temperature in °F from the nearest station that
    reported this morning, within `max_miles`. Best between `good_from` and
    `good_to`; falls to poor at `poor_below` / `poor_above`; beyond
    `off_below` / `off_above` the place rates Poor.
  - `seasonal_temp`: in the cool months, water warmer than most of the Bay
    counts for a place; in the warm months, cooler water does.
  - `salinity`: the same idea in PSU, where the species cares.
  - `tide`: NOAA's predicted tide. Places listed under `rising` do best on a
    rising tide, those under `falling` on a falling one (`edge` means a
    charted drop-off next to the place).
  - `current`: NOAA's predicted current. Moving water scores `moving`;
    within `slack_minutes` of slack, `slack`.
  - `light`: within `window_minutes` of sunrise or sunset scores
    `in_window`; daylight `day`; dark `night`.
- `structure`: how much each kind of place counts (`bridge`, `reef`,
  `ground`, `shoal`, `point`, `creek`), the charted depth in feet it is
  rated for (`depth_ft`), and the bonus for a charted drop-off of at least
  `edge_ft` within 300 metres.
- `words`: the score needed for Prime, Very good, Good and Fair. Below Fair
  is Poor.
- `not_rated_without`: a place with no tide prediction close enough is "not
  rated today". Nothing is guessed.

## Changing a rule

1. Change the number, and its `basis` and note.
2. Raise `version` (0.2 to 0.3) and set `updated`.
3. Both owners approve; record who in `reviewed_by`.
4. The next morning's run uses it. The page shows the version.
