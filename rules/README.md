# NVR Hot Map rules: how to read and change them

One file per species. Each file says how the Hot Map scores a place for that
species from today's conditions and the place's charted structure. A script
(`src/hotmap.mjs`, scoring in `site/map/score.js`) reads these files every
morning. No AI is involved.

**Status today: version 0.4, approved by Corey and James on 15 December
2026.** Version 0.3 was approved by NVR on 13 December 2026.
0.4 changes two things after the 14 December red team found almost every
spot rated Prime: every factor a species uses is now required
(`not_rated_without`), and the words are set by the day's spread
(`grade_spread`), never above the fixed scale in `words`. The wind and warning flag
settings (`shared/conditions.yaml`) were approved the same day; the
strong-wind numbers stay an NVR setting for the owners to confirm.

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
    reported at the latest update, within `max_miles`. A reading the report
    marks as disagreeing sharply with a neighbouring station is left out
    (and a place left without one says which reading was set aside and why). Best between `good_from` and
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
- `words`: the score needed for Prime, Very good, Good and Fair on the fixed
  scale. Below Fair is Poor. A place never gets a better word than this.
- `grade_spread`: the share (percent) of the day's rated place-hours each
  word may take: with 5, 10, 20 and 30, Prime is at most the top 5% of the
  day, Very good the next 10%, Good the next 20%, Fair the next 30%, and the
  rest Poor. The shares are of the whole day's place-hours (4 am to 9 pm)
  together, not of each hour, so the best hours (often early morning) can
  hold more than 5% Prime. Scores tied at a cut take the lower word. A place's word is the
  lower of this and `words` (so a poor day has no Prime). The day's cut
  points are kept in the ratings file (`cuts`).
- `not_rated_without`: every factor above that needs data (temperature,
  salinity where used, tide, current). A place without any one of them, close
  enough and for that hour, is "not rated today". Nothing is guessed, and a
  missing factor is never left out of the sum. The code requires every such
  factor the file uses even if this list were shorter.
- `shared/conditions.yaml` (not a species): NVR's "Strong wind" setting and
  how warnings are matched to places. These only add a flag beside a rating
  and a line under "Working against it"; they never change a score.

## Changing a rule

1. Change the number, and its `basis` and note.
2. Raise `version` (0.2 to 0.3) and set `updated`.
3. Both owners approve; record who in `reviewed_by`.
4. The next morning's run uses it. The page shows the version.
