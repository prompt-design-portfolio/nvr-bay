# NVR Chesapeake Bay report

A daily report of tides, water temperature, wind and advisories for the
Maryland Chesapeake Bay and the tidal Potomac, published by NVR Baits.

**Not for navigation. Check the official marine forecast before you go.**

## How it works

- A small program (`src/`), with **no AI in it**, fetches the official data
  every morning: NOAA tides and currents, NOAA buoys (NDBC), the National
  Weather Service marine forecast and advisories, and USGS river flow.
- It checks every value: fresh, in a believable range, not flagged by its
  source, and in agreement with a nearby source where one exists. A value that
  fails is shown as "not reporting", never estimated, averaged from other
  stations or carried forward from another day.
- Every sentence comes from fixed templates (`src/words.mjs`). No fishing
  predictions, nothing about where fish are, and never a word saying
  conditions are safe.
- Advisories go at the top, in the Weather Service's own words.
- The striped bass line comes only from `season/striped-bass.json`, kept by
  the NVR owners from Maryland DNR's published rules, with DNR's link. With no
  entry for a day it says "check Maryland DNR for current rules".
- Every day's raw answers, report, card and caption are kept in `archive/`
  and are never overwritten.
- Nothing on the card goes out of date during the morning: it shows the
  day's predicted highs and lows, the Weather Service's wind forecast in its
  own words, and the water temperature with its station and time. The page
  works out "rising" or "falling" on the reader's own phone.
- It runs from 4:30 am Maryland time (the schedule fires at 4:35 and retries
  later; a day already in the archive is never redone).
- Maryland DNR's Eyes on the Bay is linked, not copied: its data-use policy
  does not allow passing its numbers on without DNR's written permission.
- `config/stations.json` `page_address` is the address printed on the card
  and caption. It is empty until the owners' page on nvrbaits.com is open.

## The NVR Hot Map (draft preview, `site/map/`)

The Hot Map rates named places on the Bay and tidal Potomac by how well
today's conditions and their charted structure line up, by species. This is
an owners' decision of 13 December 2026: the written report and the card stay
factual as above; the map rates places. A rating is NVR's model, never a
measurement and never a promise of fish, and the page says so.

- Places: named spots from NOAA's charts (bridges, shoals, points, creek
  mouths) and Maryland DNR's open data (fishing grounds, artificial reefs),
  built by `tools/charts.sh` and `tools/build-places.mjs`. Places inside
  restricted, security or military areas on NOAA's chart are left out.
- Rules: `rules/`, one file per species, with the source of every number or
  a note that it is NVR's judgement. See `rules/README.md`.
- Ratings: `src/hotmap.mjs`, run with the daily report. The ratings files
  name the station a reading comes from and how far away it is; the page
  takes the value from the day's report, so the two cannot disagree (tested).
- The page is a draft preview at `/map/`, hidden from search, until both
  owners approve the rules.

**Layout: the map is the screen** (Corey, 13 Dec 2026). On a phone the map
fills everything under a slim header; the rest floats over it or sits in a
bottom sheet (closed, half, full). Tablet and desktop: a side panel.
`npm run test:layout` checks it in a real browser (needs Playwright; not
part of the morning job) and fails if the map drops below 60% of the screen
at 390 x 844 or 412 x 915.

The panel at the bottom (beside the map on a tablet or computer) has four
tabs: Spots, Conditions, Report and About, with region chips that filter
every tab. The page itself never scrolls. The full explanation, sources and
licences are on `site/map/about.html`. The layout test also checks the tabs,
the chips, the Conditions cards, context and back, the plain list and the
sign-up button.

**Load times measured 13 Dec 2026** (Playwright, 390 x 844, processor slowed
4x, files compressed as GitHub Pages serves them): on 4G, Top spots 1.6 s
and the map usable at 3.4 s; on slow 4G, 3.3 s and 7.2 s; a return visit
shows Top spots in 0.9 s from the phone's saved copy. First visit downloads
about 940 KB including map tiles and fonts.

## Running it

    npm ci
    npm test                       # tests on real recorded answers
    node src/run.mjs               # today's report
    node src/run.mjs --record dir  # only fetch and save the answers

Behind a proxy, run Node with `NODE_USE_ENV_PROXY=1`.

The scheduled job is `.github/workflows/bay-report.yml`.

## Sources and credit

Data from NOAA National Ocean Service (CO-OPS), NOAA National Data Buoy
Center, the National Weather Service and the U.S. Geological Survey (USGS
data are provisional and subject to revision). Sunrise, sunset and the moon
are worked out by formula. Links to Maryland DNR are for its own pages; none
of its text is copied here.

Fonts: Unbounded and Inter, under the SIL Open Font License (`fonts/`).
