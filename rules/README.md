# NVR Hot Map rules: how to read and change them

One file per species. Each file says how the Hot Map scores a place for that
species from today's conditions and the place's charted structure. A script
(`src/hotmap.mjs`, scoring in `site/map/score.js`) reads these files every
morning. No AI is involved.

**Status today: version 0.6, approved (`reviewed_by: [Corey]`).** Partial
ratings as a fallback below measured places are Corey's decision of 15
December 2026; 0.6 (16 December 2026) implements it with the hour cap by part
of the Bay and the list order below (`review_note`). James approved version
0.4 (with Corey) on 15 December 2026; Corey decided the partial rule that
made 0.5 the same day. Version 0.3 was approved by NVR on 13 December 2026.
0.4 changed two things after the 14 December red team found almost every
spot rated Prime: every factor a species uses is needed for a full rating
(`not_rated_without`), and the words are set by the day's spread
(`grade_spread`), never above the fixed scale in `words`. 0.5 adds
`partial` (Corey, 15 Dec 2026: "there always needs to be a hot map"): a
place missing some data is rated on what it has, held at Good at most. The
wind, wave and warning flag settings (`shared/conditions.yaml`, version 0.2)
were checked against the National Weather Service's published criteria on
15 December 2026.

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
  salinity where used, tide, current). A place with all of them, close
  enough and for that hour, gets a full rating. The code requires every such
  factor the file uses even if this list were shorter.
- `partial` (since 0.5; owner decision, Corey, 15 Dec 2026; hour cap by
  part of the Bay since 0.6, 16 Dec 2026): a place
  missing one or more of those factors is rated on the factors it has
  (structure, light, the predictions and any measured reading close
  enough): the weighted mean of those alone. Nothing missing is given a
  value. Only full-data place-hours set the day's cut points (`cuts`;
  `cuts_from` in the ratings file says `full`), so a place with full data
  is graded exactly as without partial ratings. A partial rating is graded
  against those cut points and then held at `cap` (Good) at most. On a day
  with no full-data place-hour at all, the partial place-hours set the cut
  points (`cuts_from: partial`), still held at the cap. A partial rating
  is also never better than the best word any full-data place of that
  species has at that hour in the place's own part of the Bay (Upper,
  Middle, Lower Bay or Tidal Potomac, as `places.json` and the ratings
  file's `rg` give it); when that part has no full-data place that hour,
  the best full-data word anywhere on the Bay that hour; with none at all,
  the cap alone (Good) holds (`score.js` `hourCaps`, `capFor` and
  `gradeAt`; the build and the page run the same code). Partial ratings
  are a fallback so the map is never empty, never a way to beat measured
  places (Corey's intent: "always go for the highest probability areas if
  there is truly no data to work with"). Per part of the Bay because the
  lists can be filtered by part: with one cap for the whole Bay, the
  Potomac's blue catfish list led with measured Poor places while 86
  partial places there were Good and glowed brightest on the map (10 am,
  14 Dec 2026). In every list every full-data place
  comes first, then the partial ones; within each, the better word, then
  the higher score (`score.js` `rankKey`), then the distance; for
  full-data places that is plain score order. The ratings file marks each
  partial hour in `pa` (1) and keeps the reason in `nr`; a zone takes its
  best full-data member and is partial only when none has full data. The
  page labels it "Partial" beside the word, says what is missing and what
  it rests on in the list line and the card ("Partial: no measured water
  temperature within 15 miles. Rated on structure, tide, current and
  light", or which reading was set aside and why), draws its dot a little
  fainter with a grey ring and its gold at 70%. The gold heat is scaled
  to the best word present at the hour shown (`hotgl.js` `heatWeight`):
  that word glows as Prime would and the next word down as Very good, so
  the map glows on a cold day too; every word two or more below the best
  keeps its own weight (Good faint, Fair and Poor none), so the map still
  picks out the best places. The key says "Glow shows the best places this
  hour, not a grade". A file without `partial`
  rates no place partially: a place missing data is "not rated today".
  Restricted areas are never rated (they are not in `places.json`); a fish
  outside its months stays "Not rated yet", and the striped bass calendar
  still decides where striped bass are rated at all.
- `shared/conditions.yaml` (not a species): the "Strong wind" (18 kn, the
  bottom of the Weather Service's Small Craft Advisory range for the
  Maryland Bay and tidal Potomac, Baltimore/Washington office), "Waves 4
  ft+" (the Wakefield office's small craft wave number for the Bay) and
  "Gusts" (25 kn, NVR's own setting: no published gust criterion found)
  settings, and how warnings are matched to places. They are compared with
  the place's own hourly forecast, only add a flag beside a rating and a
  line under "Working against it" naming which was reached and whose number
  it is, and never change a score.

## Changing a rule

1. Change the number, and its `basis` and note.
2. Raise `version` (0.2 to 0.3) and set `updated`.
3. Both owners approve; record who in `reviewed_by`.
4. The next update uses it. The page shows the version.
