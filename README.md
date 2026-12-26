# NVR Chesapeake Bay report

A report of tides, water temperature, wind and advisories for the
Maryland Chesapeake Bay and the tidal Potomac, published by NVR Baits.

Ratings, report and forecast: 4:30 am, 12:30 pm and 7:45 pm. Measured
readings and Weather Service warnings: every hour from 5:30 am to 6:30 pm
(Maryland time).

**Not for navigation. Check the official marine forecast before you go.**

## How it works

- A small program (`src/`), with **no AI in it**, fetches the official data
  three times a day, at **4:30 am, 12:30 pm and 7:45 pm Maryland time**: NOAA
  tides and currents (the latest water level and the day's predictions),
  NOAA buoys (NDBC), the National Weather Service marine zone forecast and
  advisories, and USGS river flow.
- Each of these **updates** rebuilds everything from that one set of
  answers, in this order: the report (`site/data/latest.json`: readings,
  warnings, zone forecast, water level against the prediction) and the Hot
  Map's ratings; then the forecast grids (`forecast/build.py`) and the buoys'
  last 24 hours (`src/buoys.mjs`, from the same NDBC answers as the report);
  then one commit and one publish. Every file carries the update's id, for
  example `2026-12-14T19:45` (Maryland day and update time): `run` in
  `latest.json`, in every ratings file and `ratings/index.json`, in
  `fc/meta.json` and `fc/measured.json`, with the next update's time
  ("next update 4:30 am").
- The schedule (`.github/workflows/bay-report.yml`) is in UTC and GitHub can
  start runs late, so each update fires at its winter and summer UTC time and
  again 30 minutes later. `src/runs.mjs` decides from Maryland time which
  update is due (the latest that has started today, or last night's 7:45 pm
  before 4:30 am) and does nothing if it is already in the archive. 4:30 am is
  the earliest because the Weather Service's morning marine forecast comes out
  around 3:30 to 4 am.
- GitHub's timer starts those runs hours late (3 to 10.5 hours in the week to
  18 Dec 2026), so each update is started on time from outside: the owners'
  Claude scheduled tasks start the job at 4:31 am, 12:31 pm and 7:46 pm, and
  once more at 4:38, 12:38 and 7:53, meant for when that run failed (the 4:38
  start in fact came every day from 21 to 26 Dec 2026, also while the first
  run was still going). The timer stays as a backstop; its late firings find the update done and change nothing. The job
  reads main as it is when it starts, not as it was when it was started
  (`ref: main`, as the code publish does): a start that comes while an update
  is still running waits its turn in the queue, then finds that update saved
  and changes nothing. Before this, the 4:38 am start on 21, 23, 24, 25 and
  26 Dec 2026 rebuilt the 4:30 update from the older commit and failed when
  saving it. The light refresh reads main the same way, so one that waited
  behind an update sees it saved instead of skipping its hour.
- To be live within minutes, the update is kept short (owners, 18 Dec 2026):
  - The tests do not run inside it when main's code already passed them:
    they run on every push to main that changes the code
    (`.github/workflows/checks.yml`). If the code's checks are still running
    the update waits up to 5 minutes; if they failed or cannot be read, the
    update runs the tests itself first, as it always did (`src/code-check.mjs`).
  - Every other public group (Virginia) is built in the background while
    Maryland's forecast is built (`tools/other-groups.sh`); then the update is
    saved and published once, as before.
- **The light refresh** (owners, 18 Dec 2026, `.github/workflows/light.yml`,
  `src/light.mjs`): every hour at :30 from 5:30 am to 6:30 pm, except
  12:30 pm (the update's own), 13 a day. It reads only the measured readings
  (NOAA tides and currents' latest values, the buoys' `.txt` and `.ocean`
  files, USGS) and the active Weather Service warnings, for every public
  group, checks them with the update's own code (`judge`, `stationReadings`,
  the agreement pairs, `nwsAlerts`, `alertOver`) and writes one small file per
  group, `site/data/live.json` and `site/data/live-<group>.json`
  (`format: nvr-live/1`). That file names the update it sits on as
  `base_run`, never `run`, so the page's check that every part is from one
  update is untouched. **It never changes a rating, the report, the forecast
  or the update id**: it downloads the very site the last publish uploaded
  (each publish keeps its upload 3 days), takes it only from this
  repository's own runs on main (a schedule, a dispatch or a push, never a
  fork's pull request; the same for the light history) and only if its update files
  match the live page byte for byte (`src/light-site.mjs`), adds only the
  light files and publishes. If anything fails, nothing is published and the
  page stays as it was, and the next hour tries again. The one second try is
  the publish itself: GitHub sometimes refuses a publish that comes straight
  after its upload ("No artifacts named github-pages were found"; 8 of the 95
  publishing runs from 14 Dec to 10:31 am on 26 Dec 2026, each published by a
  second try 2 minutes later), so a failed first try is followed by one more
  with the same upload, up to 2 minutes later. Its fetches stop at 90 seconds;
  it uploads nothing once 150 of its 240 seconds are used and starts no
  publish after 175. Each try stops waiting for GitHub at a set time and
  cancels its publish: the first try about 110 seconds into the job (at least
  45 seconds), the second after 45 seconds, starting by 150 seconds and only
  with at least 20 seconds to wait. A publish normally takes 6 to 12 seconds
  (in the 121 publishing runs from 13 Dec to 10:31 am on 26 Dec 2026, no try
  took between 28 seconds and 5 minutes); until this change (26 Dec 2026) the
  one try could wait until the job's limit, so a publish GitHub takes longer
  than these waits to finish is now cancelled instead. With GitHub answering
  normally a publish is never cut off half way by the job's limit; if GitHub
  stalls, the limit stops the job and the publish is cancelled. It never
  commits: each run's
  trimmed answers (the buoys' newest day of rows) and light files are kept 3 days
  as a GitHub artifact, and the next update saves each finished day's in
  `archive/YYYY/MM/DD/light.json.gz` in its own commit (`src/light-day.mjs`;
  about 33 KB gzipped a run for Maryland and Virginia, measured on the 18 Dec
  2026 12:30 pm answers). It has no GitHub timer: the owners' Claude
  scheduled task starts it at :31, and it does nothing more than 20 minutes
  after its slot, within 15 minutes of an update, or while the due update is
  not yet archived. The update, the code publish and the light refresh share
  one queue (`queue: max`), so they never run at the same time and a waiting
  update is never dropped. A code publish carries the light files forward
  when they sit on the same update.
- It checks every value: fresh, in a believable range, not flagged by its
  source, and in agreement with a nearby source where one exists. A value that
  fails is shown as "not reporting", never estimated, averaged from other
  stations or carried forward from another day.
- Every sentence comes from fixed templates (`src/words.mjs`). No fishing
  predictions, nothing about where fish are, and never a word saying
  conditions are safe.
- Advisories go at the top, in the Weather Service's own words, each with the
  Weather Service's own area words (`area`), its zones, when the event ends
  (`ends`) and when the message expires (`expires`). One that has already
  ended (or expired, when it has no end) is not shown as in force; repeats
  of the same warning for the same area are shown once, also when the
  Weather Service reissues it with a new end time (the later end is kept).
  The Weather Service's message type and the messages it names are kept
  (`messageType`, `refs`): a cancellation ('Cancel', or words saying the
  warning "has been cancelled", as the 15 Dec 2026 records say) is never
  shown as in force and takes away the warning it cancels; an 'Update'
  replaces the earlier issue (`when.js` `alertsInForce`, 16 Dec 2026). The
  card and caption leave cancellations out too. The caption prints each
  headline once: the Weather Service sends one alert per area, often with
  the same headline, which does not name the area (one Gale Watch printed six
  times in the 26 Dec 2026 caption).
- The marine forecast is whatever api.weather.gov serves for each zone at the
  time of the update, labelled with its own issue time.
- The striped bass line comes only from `season/striped-bass.json` (read from
  Maryland DNR's page each update, plus the owners' entries), with DNR's
  link. With no entry for a day it says "check Maryland DNR's current rules".
  The update keeps the calendar it used in its report, and the Hot Map's
  ratings use the same one, so the Report and the spot cards always say the
  same thing for a region. Ratings rebuilt from a report kept before that
  (no calendar in it) take that report's own status for its own day
  (`calendarOf` in `src/run.mjs`), and the page shows the older "check
  Maryland DNR for current rules" in the one current wording.
- **The archive keeps every update and never overwrites anything**:
  `archive/YYYY/MM/DD/` holds the day's first update exactly as the
  once-a-day report always did (raw answers, report, caption, card), and
  `archive/YYYY/MM/DD/runs/HHMM/` holds every update (`run.json`; the later
  ones also their own raw answers and report). The day's card and caption,
  which the social agent posts, and `site/data/card.png` come only from the
  day's first update; later updates never change them, and their
  `latest.json` names the same card.
- Nothing on the card goes out of date during the day: it shows the day's
  predicted highs and lows, the Weather Service's wind forecast in its own
  words, and the water temperature with its station and time. The page works
  out "rising" or "falling" on the reader's own phone.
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
- Ratings: `src/hotmap.mjs`, run with each update of the report. The ratings files
  name the station a reading comes from and how far away it is; the page
  takes the value from the day's report, so the two cannot disagree (tested).
- The page is a draft preview at `/map/`, hidden from search, until both
  owners approve the rules.

**Always a Hot Map** (Corey, 15 Dec 2026: "there always needs to be a hot
map and areas showing"; rules version 0.6). A place missing some of the
data its species uses (most often a measured water temperature in winter,
or a current prediction) gets a partial rating from the factors it has;
nothing missing is filled in. Only full-data places set the day's spread,
so they are graded exactly as before; a partial rating is graded against
it and held at Good at most, and never above the best word any full-data
place of that fish has at that hour in the place's own part of the Bay
(Upper, Middle, Lower Bay or Tidal Potomac); with no full-data place there
that hour, the best full-data word on the whole Bay; with none at all, Good
(`score.js` `hourCaps` and `capFor`, used by the build and the page
alike; since 16 Dec 2026, rules 0.6). Per part of the Bay because the lists
can be filtered by part: with one cap for the whole Bay, at 10 am on 14 Dec
the Potomac's blue catfish list led with measured Poor places while 86
partial places there were Good and glowed brightest; now those 86 are Poor
like the Potomac's measured places, and the lists, dots and heat agree.
The ratings file keeps each place's part of the Bay (`rg`). Partial ratings are a
fallback so the map is never empty, not a way to beat measured places
(Corey: "always go for the highest probability areas if there is truly no
data to work with"): on the cold 14 Dec, at 10 am, 387 largemouth bass
places were partial Good while no full-data place was better than Fair;
now they are Fair at most. In every list all full-data places come first
(by word, then score, then distance), then the partial ones in the same
order. It reads "Partial" beside its word, and "(partial)" after the word
in "Best window ..., Good (partial)" and "Yesterday Good (partial), today
Fair"; its list line and card say what is missing and what it rests on,
its dot is fainter with a grey ring and its gold is fainter.

**The gold heat glows on cold days too.** The gold heat is scaled to the
best word any place has at the hour shown, for the fish shown: that word
glows as Prime would and the next one down as Very good would; every word
two or more below the best keeps its own weight (Good faint, Fair and Poor
none), so the map still picks out the best places (`hotgl.js`
`heatWeight`, 16 Dec 2026). The key says "Glow shows the best places this
hour, not a grade"; the dots keep their real word's colour. The archive's
daily peaks (`hot/peaks.json.gz`) now also keep each place's best word
(`words`), so "Yesterday X, today Y" uses the word the page showed;
for days kept before, a partial word is held at the best full-data word
of that day. Where nothing at all is
rated for the hour (out of NVR's months, the striped bass season closed),
the list and the time bar say why. Details in `rules/README.md`.

**Wind and waves beside a rating** (`rules/shared/conditions.yaml`, checked
against the National Weather Service's criteria on 15 Dec 2026). The
place's own hourly forecast is flagged "Strong wind: 19 kn" from 18 kn (the
bottom of the Small Craft Advisory range, NWS Baltimore/Washington, for the
Maryland Bay and tidal Potomac), "Waves 4 ft+" from 4 ft (NWS Wakefield's
small craft wave number for the Bay) and "Gusts 26 kn" from 25 kn (NVR's
own setting; no published gust criterion was found). Each one reached is a
line under "Working against it" naming whose number it is. None changes a
rating.

**Layout: the map is the screen** (Corey, 13 Dec 2026). On a phone the map
fills everything under a slim header; the rest floats over it or sits in a
bottom sheet (closed, half, full). Tablet and desktop: a side panel.
`npm run test:layout` checks it in a real browser (needs Playwright; not
part of the scheduled job) and fails if the map drops below 60% of the screen
at 390 x 844 or 412 x 915.

The panel at the bottom (beside the map on a tablet or computer) has four
tabs: Spots, Conditions, Report and About, with region chips that filter
every tab. The page itself never scrolls. The full explanation, sources and
licences are on `site/map/about.html`. The layout test also checks the tabs,
the chips, the Conditions cards, context and back, the plain list and the
sign-up button.

**One time bar** (red team 14 Dec 2026). The bar at the bottom of the map
runs hour by hour from the current hour to the end of the ratings or the
forecast, with − and + steps, a tick for every hour (taller every 6 hours,
labelled 6a, 12p and 6p where they fit) and day marks, and sets the hour for
everything: the heat and dots, the lists, the open spot, the forecast layer,
the strip, the station labels, the Conditions cards and the tap card. On the
current hour every measured value shows when it was measured and how long
ago ("10:12 pm, 18 min ago", `site/when.js`); on a phone the strip at the
bottom wraps between its parts and the closed sheet grows to fit, so a time
is never cut off. On later hours the page shows
the forecast grid's value for that hour and place, labelled Forecast, and
NOAA's tide predictions, never an earlier measurement. Where a part has
nothing for an hour (no rating at night, no forecast frame) it says so.
By the Maryland clock: after 7:45 pm, or at night (no rating for the
hour), the bar and the Spots list open on the next 6 am; in the day they
open on now, also when the 4:30 am or 12:30 pm update has not come in.
"Updated 7:45 pm, next update 4:30 am" is in the header on a wide screen
and on the time bar on a phone; an overdue update is said on that same line,
in gold and short enough for the bar, naming the first update that is
missing and its day when it is not today ("Updated Mon 7:45 pm. Tue 4:30 am
update not in yet"). With the hourly light refresh's file for the same
update (`data/live.json`, `site/live.js`), the line names both times instead:
"Ratings updated 12:30 pm. Readings 2:30 pm." (the overdue words still
follow it). The readings and the warnings are then the light file's, each
reading with its own measured time; a reading measured more than 2 hours ago
has the word "old" beside its time, and one the light check could not read
says "not reporting since" its last good time. A grade never changes between
updates: when a newer reading would score a factor lower, or a warning not in
the update now covers the place, a note beside the grade says so ("Since the
12:30 pm rating: ... Grade not changed."). If the light check could not read
the warnings, the update's are shown, labelled with its time. A report from before updates named the next one is
checked against the schedule itself (4:30 am, 12:30 pm, 7:45 pm): 90 minutes
after the first update due after it, the line reads "Updated 7:18 am. Newer
update not in yet". On the time bar the line breaks between its parts; when
even one part does not fit beside a long time label ("Wed 6 am Forecast"
with Play on a 360 px phone), it moves to a row of its own under the label,
and (i) keeps the top right corner. A forecast's issue time also names its day when it is
not today. When the report is not today's, its tide times and sunrise and
sunset name their day. Warnings that have ended drop off on load and every
five minutes, from the warnings bar and screen, the Report, the flags in the lists and an open
spot's "Working against it" together. An hour ahead, a Conditions card's
detail shows the forecast for that hour and no station measurements. If the report, ratings and forecast carry different update ids, the
page says which part is from which update. `npm run test:evening` checks
all of this on the 14 Dec evening update kept in
`tests/fixtures/evening-2026-12-14`, with the browser's clock held.

**The first 30 seconds** (Corey, 15 Dec 2026; red team P4, P6, P7, P12,
P16, P41). The map opens with the wave forecast and the Hot Map (gold heat,
zone glow and the top spots as dots) on together; the wave colour is drawn
under the gold, and the forecast's numbers keep off the dots and off the
landmark, city and town names (a name wins over a number). The heat is
warm gold from its faintest edge, so it reads over the blue wave colour as
well as over the dark water; the waves still show between the spots.
Two small keys
sit at the top: the Hot Map switch (Corey, 15 Dec 2026: "keep the button
there but make it a toggle on and off"), with the Poor to Prime key, and the
wave-height key. The switch reads "Hot Map" beside a small track and knob:
gold with the knob right when on, grey with the knob left when off. It keeps
its place, size, words and full contrast either way; off, only the key's
dots dim. It is a `role="switch"` with `aria-checked`, has a white focus
ring, and its tap area reaches 44 px tall. The tour's second card names it. Tap a dot for the spot, a buoy marker for its forecast table, the water
for the forecast at the bar's hour; a double tap only zooms.

**Weather warnings: one bar, one screen** (Corey, 16 Dec 2026: "I want one
warning at a time ... one bar at the top of the screen for weather
warnings"). One bar at the top of the map, never more than one line (28 px
tall) and never opening in place. It names one warning: the most serious in
force for the part of the Bay the page shows (a Warning before a Watch
before an Advisory, then the Weather Service's severity, then the earliest
end), with that part of the Bay and the end, and how many other lines the
warnings screen lists: "Gale Watch · Middle Bay · until Wed 6 pm +1 more"
opens a screen of two lines (the day only when it is not today; 16 Dec
2026: "+7 more" had opened a screen of two). Where that does not fit,
"+1", then the part of the Bay, then the end time step out; the fit is
strict, the text's own width within its box, so the words are never cut
off with "…" (checked at 360, 375, 390, 412, 390 x 580, 1440 and in the
store). When no warning covers the water in view but some are in force
elsewhere, the bar is dark and says "No warning here · 2 elsewhere on the
Bay" (the same count of lines), so it never hides that warnings exist; with
none in force there is no bar. The part of the Bay is the one the page
itself names (16 Dec 2026): the part of the place open on the page, else
the part the line under the map names (the chosen part, else the part
most places in view are in), with that part's Weather Service marine zones
from `config/stations.json` (as `marine-zones.json` `part` lists them;
`when.js` `regionView`). A place open on the page adds its own zone, so the
bar agrees with the flag beside its grade: Prison Point, a Lower Bay place
in zone ANZ542, reads "Lower Bay" on its card and on the bar. The
bar follows the map as it moves, the open place and the five-minute
check, when ended warnings drop off. A tap on it opens "Weather warnings
today": on a phone a full-height screen over the map, on a wide screen a
panel over the side list with the map still in view. On a wide screen a
press on the map or on the bar while it is open closes it, as Escape
does (it stays a dialog: focus stays inside while it is open). It lists every warning in force, one line
per kind and end time naming every part of the Bay it covers (`when.js`
`alertGroups`, `groupArea`), the ones for the water in view first and
marked, each with Details giving every Weather Service area, its headline
and its link; then "Not for navigation". Close (×), Escape and the phone's
Back close it, focus stays inside while it is open and goes back to the
bar, and the map under it never moves. The first-visit tour still opens on
top; after Skip only the bar shows. The
Report and the flag beside a spot's grade still name each warning for that
spot's own zone. The first-visit tour is
three cards with Skip on each, shown once per device; a visitor from a social
link (`?from=social`, or `#from=social` / `#species=...&from=social` through
nvrbaits.com) gets one landing card instead. The page remembers, on the
device (`nvr-hot-view`), the hour chosen while it is still ahead, the open
spot, the layers, the Hot Map switch and the map's position and zoom; a
shared `#spot=` link still opens as sent. `?waves=0` opens without the waves
(tests and links).

**Sign-up and words** (Corey, 15 Dec 2026; red team P3, P18, P20, P22, P23,
P27, P31, P33, P35, P36). One offer wording everywhere: "The First 1,000: one
week early + 15% off the first drop" (renamed, and the terms now the first
drop, Corey, 18 Dec 2026). The sign-up panel and the join button show how
many spots are still open (see "The First 1,000 counter" below). The sign-up panel says the map is
free either way, what a peanut bunker is (words only, never the bait's size,
colour or look) and that the design stays under wraps until launch. Inside
the store the footer opens the sign-up instead of reloading the page. A fish
outside the months NVR rates it in reads "Not rated yet" with the reason;
those months are NVR's setting, not a closed season. Spot cards and the
Report show the same striped bass line for the same day, from one source:
the ratings index (`season` in `ratings/index.json`, built from the same
calendar as the ratings), linked to Maryland DNR. A report kept before
reports held their own calendar (before 15 Dec 2026, like the committed
`site/data/latest.json`) is rated as the season calendar file says, its own
day included, and its Report shows that same calendar's line; where the
lines differ between days, the Report names each day. A day or part of the
Bay the calendar does not cover says "check Maryland DNR's current rules", and the Report links DNR's own fishing report near the top.
The lists are in order of score for the hour shown, then by distance (from
the visitor if they share their position, otherwise from the centre of the
map, and they say so); the name only breaks a tie at the same distance. A
place whose only water temperature close enough was set aside because it
disagrees with a neighbouring station's says so ("Tolchester Beach's 50.0°F
was set aside: it disagrees with Baltimore's reading"). The warning flag
beside a grade wraps under it rather than run off the edge. A current
listed without the tide beside it reads "current ebbing", never "still".
Drop-off, flood, ebb, slack, period and PSU open a short meaning on tap
(`site/glossary.js`). The Spots tab has a place search over the spots and
the USGS place names ("Pt" or "Pt." reads as Point and "St" as Saint, as
in every name on the map that has one; on a phone the sheet rises to full
while typing, and the list keeps room above an on-screen keyboard); the Bay Bridge, Sandy Point, Thomas Point and Love
Point are labelled at their NOAA chart places in `places.json`. The dot key
shows one dot per word. The plain background is called "Dark" (it is not a
nautical chart). The wave colours rise in lightness at every step and stay
at least 8 apart (CIEDE2000) between neighbouring steps with normal vision
and simulated deuteranopia, protanopia and tritanopia (Machado 2009), over
black and the charted-depth navies.

**Layout and the water's edge** (red team P15, P16, P21, P25, P26, P28, P29,
P32, P39, P40, P42). The Layers panel lists one entry per thing on the map,
in groups (Forecast (moving), Measured at stations, Predictions, On the map,
Background), and no two rows share a name ("Wind forecast", "Wind at
stations", "Waves at buoys", "Current predictions"). Its ticks always match
what is drawn. It stays above the time bar, scrolls inside itself with
"More" faded in at the bottom edge while rows are below, and closes on a
tap outside it. The tap that closes it does nothing else. The "zoom in"
hint sits just above the time bar, so nothing above the panel moves, and
stands aside while Layers or the fish menu is open. The forecast card for a
tapped point sits in the free map between the top controls (warnings,
Hot Map switch, Layers, and the keys row under them with the wave key and
"Not for navigation", which stays in sight at all times, also on a short
map) and the sign-up bar or time bar, above or below the
tapped ring, whichever side has more room, so it covers none of them nor
the ring; where it would reach the Forecast, locate and zoom buttons it
stops short of them, narrower, beside them; a longer one scrolls with the same "More" cue. On a short map
(sheet raised) the sheet drops to its one line while the card is open and
comes back when it is closed. The wave numbers keep off every place name
on the map, waters, rivers and islands included; a fixed point whose own
place is taken may show the grid's value for a water square a few miles
off, drawn at that square. Station labels near the edge of the map slide
in to stay whole on screen, and slide clear of the controls drawn over the
map (warnings, Hot Map switch, Layers, keys, sign-up bar, locate and zoom
buttons, time bar, tap card, sheet); one that cannot, while still standing
over its station, is not shown until there is room. The labels are sorted
out when the map stops moving, again once it has been still for a moment
and when it goes idle (a drag pan does not always end in a 'moveend'), and
after the sheet or a control finishes sliding. A wave number never
covers a station label shown, so every label's time and age reads whole. On a short phone the spot card's head is more
compact, so the first "Working for it" reason shows on first open.
A spot's card that grows just after the sheet opens (its wind flag comes a
moment later with its hourly forecast) has its half height worked out again
within a second and a half of opening, so the reasons stay in view; later
re-draws never move the sheet.
The gold heat and glow are drawn by `site/map/hotgl.js`, and the forecast streaks and arrows by `fcgl.js`. Both
are clipped to the same water outline (`water.png`, read through
`watermask.js`), so no gold, arrow or streak spills onto land. The navy water
fill (`water-fill.png`) now also fills creeks between the detailed charts,
so the tint no longer stops at a straight edge, as it did at Breedens Point.
Breedens Point's marker (red team P26) was checked on 15 Dec 2026 against
USGS GNIS (Domestic Names for Maryland, published 2 Nov 2026,
https://prd-tnm.s3.amazonaws.com/StagedProducts/GeographicNames/DomesticNames/DomesticNames_MD_Text.zip):
feature 583365, "Breedens Point", class Cape, Calvert County, 38.4067904,
-76.4832859 (382424N 0762900W, Cove Point quadrangle). The marker from the
NOAA chart was at 38.40743, -76.4845, 127 m west-north-west of the GNIS
point and on land on our water outline. Corey asked for "whichever would be
best for the fisherman" (15 Dec 2026), so the marker now sits on the water
just off the official point: **38.40655, -76.48264**. The method, the same
for every marker moved: on the water outline used for clipping
(`site/map/water.png`, about 120 m a pixel), take the water pixel nearest
the starting position whose centre is at least 50 m from every land pixel,
and put the marker at that pixel's centre. For Breedens Point the starting
position is the GNIS point; the new marker is 62 m from it and 60 m from the
outline's shore. NOAA's chart tiles (`bay.pmtiles`) were then asked what is
there: charted water (a depth area from 1.8 m) at the new marker, land at
the GNIS point, and the 0 m depth area at the old marker. Depth and
drop-off stay as charted at the old position. The old and new positions and
the GNIS source are in the place's `source` in `places.json`.
Every other point was checked against the same outline: 186 of the 639
points sit on land pixels of `water.png`. 185 of them are on charted water on
NOAA's chart itself (`tools/build-places.mjs` puts each place on the
nearest charted water within 300 m); the outline's 120 m pixels are coarser
than the chart, so those were not moved: the snap would only trade an exact
chart position for a coarser one. One, **Morris Point**, is on land on the
chart and the outline both, so it got the same snap from its own position:
38.25253, -76.73343 to **38.25186, -76.73403** (91 m), which NOAA's chart
shows as charted water. `tools/build-places.mjs` keeps both moves on a
rebuild (`MOVED`), with the nearest tide and current stations worked out
again from the new position.
A spot opened on a phone opens the sheet tall enough to show its word and the
first "Working for it" reasons; on a short screen the map keeps room for
the keys, the slim time bar and a 64 px strip for the spot, the card shows
the name and word and the first reasons that fit (the rest are one tap or
drag up), and the map moves so the spot sits between the keys and the time
bar. A spot sent as
a link (`#spot=...`) opens its card the same way, also when the map is
already open.

**The forecast table** (brief and owners, 19 Dec 2026; `site/map/fctable.js`
and `fctable.css`, wired in `forecast.js` and `map.js`). Time runs left to
right, one narrow column per forecast time (about 12 across a 390 px
phone), the row names fixed on the left with their units under them, a day
band on top and a line at each midnight. Rows: Hour; Wind (speed in a
block coloured from the map's own wind scale, an arrow the way the wind
blows, compass letters); Gust; Waves (height, period under it); Sky (an
icon drawn from cloud cover, a night icon after sunset); Rain chance; Air.
Detailed adds water temperature, current, salinity and the bearing in
degrees. Wind, gust and wave cells take their colours from the same scales
as the map's layers, with black or white text; gold marks only the chosen
hour (its header filled, its column outlined), the headings and the hours
inside the visitor's own limits (a gold line under the hour), never a
value. Rain chance is one cell over its own 12-hour period, labelled
"12 h", never repeated per hour; a column with no period shows "—". Where
the Weather Service grid turns 3-hourly, and from day 4 6-hourly, a note
says so; a slot the grid skips shows "·" and a missing value "—", and
nothing is filled in. Under the table a thin ribbon of the whole forecast,
coloured by wind, shows the day names and a frame round the hours on
screen; it follows the scroll, and a tap on a day (or the arrow keys)
jumps there. Under that each source is named with its issue time (NWS grid
for wind, gust, air, sky and rain, with how far its square's centre is;
the NWS nearshore wave model; the NOAA Bay model), and "Not for
navigation" is shown above and below the table. Hourly, Daily and 7 days,
the visitor's limits, forecast against measured at a buoy and the buoy's
last 24 hours stay. Basic or Detailed, kn or mph (for the whole table and
a buoy's measured wind) and "List view" (the old table down the page,
units under the headings, the time column fixed, a "swipe sideways" hint)
are remembered on the device.

**Getting to it.** One tap on a buoy marker (always on, white when
reporting and grey when not; Thomas Point Light is among them) opens the
buoy's table: in the bottom sheet raised full on a phone, in the side
panel from 768 px. The buoy's newest Measured wind, waves and period,
water temperature, and pressure where it reports it (on 18 Dec 2026 only
Thomas Point Light did), each with its time and age, sit above the
Forecast and are never mixed into it; a buoy not reporting says "<name> is
not reporting." and its forecast still shows. A buoy counts as tapped
within 22 px of its centre (a 44 px target); beside a spot dot (Gooses
Reef) the nearer one wins. A tap on the water still opens the tap card,
which is the table's folded first state: the bar's hour, each source's own
value for that square, and at its top a 44 px "Full table, hour by hour ›"
button that opens "A point on the water" for exactly the card's squares
(`fc/water/`). Its header names the nearest reporting buoy with its
distance and direction, its newest wind and waves with their time, and a
"<buoy>'s table ›" button; a nearer buoy that is not reporting is named
("<name> (<miles> mi <direction>) is not reporting; nearest reporting:
<name>."); with
no buoy within 15 miles it says "No buoy within 15 miles of this point.";
a point with no water square says "No forecast for this point". The
Forecast button (in the top row, left of Layers and above "Not for
navigation", as tall as its neighbours with a 44 px tap area; on a phone
an icon over a small "Forecast", the icon alone under 380 px; Corey, 19
Dec 2026) opens the visitor's position if they shared it on this
visit (Near me; it is never saved), else the last place they opened on
this device (`nvr-hot-fc-last`: a spot, a buoy or a point tapped), else
the reporting buoy nearest the middle of the map. Links: `#fc=buoy:<id>`
and `#fc=<lat>,<lon>` open that table on load or when the hash changes,
as sent (they are not kept as the last place); the table's Share button
gives `https://nvrbaits.com/#fc=...` and "Show on map" moves the map to the
place (on a phone the sheet drops to its one line). The first-visit tour has a fourth card, "Hour
by hour": "Tap the water for the hour-by-hour forecast." (`TOUR_EDITION`
6). The table opens scrolled to the time bar's hour; only a tap on a
column moves the bar (scrolling never does), and the bar moving moves the
gold without drawing the table again, so the scroll stays where it was.
Virginia runs the same code on `fc-va/`; until its forecast is built with
the water squares, sky and rain, its tap card has no "Full table" button
and a point link there says the hour-by-hour table for any point is not
in this forecast yet.

Known limits, accepted by Corey on 19 Dec 2026: the hour columns are 26 px wide (the whole
column, 44 px tall, is the target), as 12 columns of 44 px cannot fit
across 390 px; the ribbon's days are sized by their number of forecast
times, so a 6-hourly day is about 18 px of it (the whole ribbon is a 44 px
tall target, and the arrow keys step a day at a time); with a forecast
layer on, its number bubbles can sit over a buoy marker.

**No signal** (Corey, 19 Dec 2026). Forecast files are always fetched from
the network first, and the service worker never keeps them (`sw.js`:
everything under `fc/` and `fc-xx/` is network only). Each place opened
with a signal keeps one copy of its forecast, the three series with a
slimmed `meta` from the same run, in the browser's Cache API
(`nvr-hot-fc-saved`, the last 8 places; the Cache API works only over
HTTPS or on localhost, and elsewhere nothing is kept). A point on the
water is kept under its three forecast squares, not the exact spot tapped
(the grid to work them out offline is kept too, `nvr-hot-fc-grid`), so a
tap a few metres away finds it; a copy no longer on the list is removed,
and the service worker removes the forecast files earlier versions saved.
Without a signal the kept copy shows with "No signal. Forecast issued <time>." and the
hours already gone greyed; measured readings are never kept, and say "No
signal. Measured readings are shown only with a signal." (a point's buoy
line likewise). A place never opened on the device shows "No signal" and
no numbers; a forecast that failed to build shows "Forecast not
available" with nothing filled in. A table asks for the buoys' readings
afresh each time it opens, so a reading held from earlier in the visit is
never shown when nothing loads. "Not for navigation" is above the table
and again under its ribbon, in the page's flow so it never covers a row
(Corey, 19 Dec 2026).

`tests/fctable.browser.mjs` checks the table on its own with made-up
numbers (columns, notes, rain, the ribbon, colours and contrast, CIEDE2000
between neighbouring steps, offline greying); `npm run test:layout` and
`tests/fctable-map.browser.mjs` check it on the map with the real forecast
kept in `tests/fixtures/forecast-2026-12-19` at 360, 390, 430 px and
desktop: one tap from a buoy, the water and the Forecast button, 44 px
targets, nothing cut off, the fixed row names, links, no signal, a silent
buoy, a point over 15 miles from a buoy or on land, night hours, the 3- and
6-hourly stretch and a failed forecast.

When the map area is under 340 px tall, the sign-up bar, keys and
zoom buttons step aside, so the middle of the map stays clear.

**The sign-up bar folds** (Corey, 19 Dec 2026; customer panel C4 and T10):
on a phone, while a spot or the panel is open, The First 1,000 bar folds to
a small chip with the count, and opens again when they close. A tap on the
chip opens it; ▾ beside Claim spot folds it by hand for the rest of the day
on that phone (`nvr-hot-jbfold`; not shown under 380 px, where the email box
needs the room). It never folds while the email box is in use, and never by
itself on a tablet or computer.

**Load times measured 13 Dec 2026** (Playwright, 390 x 844, processor slowed
4x, files compressed as GitHub Pages serves them): on 4G, Top spots 1.6 s
and the map usable at 3.4 s; on slow 4G, 3.3 s and 7.2 s; a return visit
shows Top spots in 0.9 s from the phone's saved copy. First visit downloads
about 940 KB including map tiles and fonts.

### How the map is drawn: quality tiers (`quality.js`, `imagery.js`, `depth.js`, `shore.js`, `seafloor.js`)

The map has two quality tiers. **Standard** is the map exactly as it was
drawn before the visual upgrade of December 2026. **High** adds the upgraded
visuals, each behind a flag. The tier is chosen by measuring how fast the
phone draws the map, never by guessing from the device (`site/map/quality.js`):

- A phone with no saved tier starts on High. When the map is first still, the
  page draws 40 frames back to back (at most 1.5 s). It stays on High if the
  median frame takes 20 ms or less and nine frames in ten take 34 ms or less;
  otherwise it steps down to Standard. If the frames are uneven (the median
  is fast but more than one frame in ten is slow, as when data is still
  arriving), it measures once more after 2 s. If the visitor leaves the page
  while it measures (another app, a locked screen), that run is thrown away
  and run again a second after they come back, up to three times; a run that
  was cut short is never saved. If the moving watch (below) steps down while
  it measures, the watch's record stands and the probe saves nothing.
- The result is kept on the phone (`nvr-hot-quality`) and measured again after
  two weeks or when `QUALITY_VERSION` changes. Version 2 (Stage 4) added only
  to High's cost, so a phone saved as High under version 1 is measured again
  at once (and watched while it is), and one saved as Standard stays
  Standard until its two weeks are up.
- On High, while the map moves, the page keeps the last 60 frame times. If
  their median is over 35 ms, it steps down to Standard once, silently, and
  saves that. A steady 30 frames a second holds. On a 60 Hz screen frames come
  in whole refreshes, so the line falls between about 25 and 28 frames a
  second, depending on how even the frames are.
- The tier never steps up during a visit. A better measurement is saved for
  the next visit.
- The existing slow-phone step-down of the forecast streaks (fewer streaks,
  then still arrows) and the reduced-motion still arrows work as before on
  both tiers. On High the forecast layer also watches its own frames
  (`slowWindow` in `fcgl.js`, the last 90): where most of them were drawn
  the High way, a spell is slow if the median frame is over 43 ms
  (`HIGH_LINE`), as well as by the old rule (under 20 frames a second on
  average). On High the layer asks for a frame on the first screen refresh
  at least 28 ms after the last (`ASK_HIGH`; Standard 30 ms, as before), so
  a healthy frame lasts a whole number of refreshes: 33.3 ms at 60 Hz, 40 ms
  at 75 Hz, 41.7 ms at 72 Hz, and at most 42.4 ms on any screen from 48 to
  240 Hz, even with the clock's jitter (at 30 ms, screens of 66 to 70 Hz
  would take 45 ms). While the map moves it draws on every refresh. So no
  healthy screen of 48 Hz or more is over the line (tested every 0.01 Hz;
  from about 36 to 46 Hz two refreshes are, and such a screen steps down to
  Standard), and a frame one refresh late is, at 90 Hz and below (50 ms at
  60 Hz, 44.4 ms at 90 Hz), except from 69.8 to 71.4 Hz, where it lasts 42
  to 43 ms.
  Limit: from 100 Hz up a frame one refresh late (40 ms at 100 Hz, 41.7 ms
  at 120 and 144 Hz) cannot be told from a healthy screen, so there only a
  frame two refreshes late, the old rule and the page's own watch while the
  map moves (above) catch a slow phone. Frame times count only while the
  layer animates (before, on both tiers, the map's redraws while the layer
  was paused, as under a full sheet with the time bar playing, could count
  as a slow spell once it ran again). While the High streaks move, a slow
  spell halves them and a second steps the page down to Standard (reason
  `slow-streaks`); with only the High wash (the wave arrows), a slow spell
  steps the page down at once (reason `slow-layer`). Standard's streaks and
  arrows then carry on by the old rules. With `?quality=high` in the address
  the page cannot step down, so it gives up the High streaks and follows the
  old ladder (`pinnedSlow`): each High spell that was also under 20 frames a
  second counts, so after none or one it goes to Standard's streaks (fewer
  after one), and after two to still arrows at once, the High streaks
  fading into them, exactly as before Stage 4.

The new visuals and their flags (`FLAGS` in `quality.js`). Set a flag to
`false` and nobody gets that visual; no rollback is needed:

| Flag | What it does on High |
| --- | --- |
| `hd` | The satellite picture at the screen's own density on 2x and 3x screens: the same USGS tiles, asked for one level deeper (`tileSize` 128, layer `base-img-hd`), from map zoom 8 in (`HD_MINZOOM`). It is added once the first view has loaded and the tier is settled, and fades in over 0.4 s when its tiles for the view are in; after that `base-img` is drawn only below zoom 8, so no tile is loaded twice. Below zoom 8 the deeper tiles would be USGS's patchwork of county photos and about ten times the bytes, so `base-img` stays there. Not on 1x screens, and not when the browser says it is set to save data (Chrome on Android and computers; Safari and Firefox do not tell the page, so an iPhone in Low Data Mode still gets it). |
| `underlay` | A coarse copy of the picture (`tileSize` 2048, three levels shallower than `base-img`, layer `base-img-lo`) under both `base-img` and the sharp copy, so panning and zooming show a soft picture, not bare ground, while their tiles arrive. It shows only where neither has its tile yet. Without it, High showed more bare ground while panning than Standard. Only with `hd`, and likewise not when the browser says to save data. |
| `grade` | A colour grade instead of the old dulling (contrast 0.1, saturation 0.15, brightness 0.02 to 0.92; `GRADE` in `imagery.js`): saturation about 1.4 times today's, contrast about 1.13 times, brightness within 10%. White labels keep at least 1.6:1 against the brightest 5% of land before their dark halo, and no land pixel comes near the heat's gold. Found by `tools/visual/grade.py` (below). |
| `fade` | New satellite tiles fade in (0.25 s for the sharp copy, 0.15 s as before for `base-img`; none with reduced motion), and the ground under the satellite picture is the picture's typical land colour (`GROUND`, #6a715c) instead of dark grey, so a tile still loading does not flash dark. |
| `depth` | The Bay's water shaded by depth from NOAA's BlueTopo (`depth.js`, layer `depth`, our own `depth.pmtiles`), on Satellite and Dark (not on Map): the charts' own shallow, middle and deep blues, then two deeper navies in the channels, so channels, flats, shoals and drop-offs read at a glance. It goes over the charts' water and under the charts' depth contour lines, the forecast colour, the land, the names, the heat and the spots, so the contours read as on Standard, gold stays the heat's alone and the forecast colour still shows (a group whose charts come onto the map later is put in the same order). It stops a pixel or two short of the shore; the chart's water shows there. A gap in the depth beside deep water is stored at the deep end of the scale (beside shallow water, at the shallow end), so the map's blending into a gap never draws a light ring that would look like a shoal. Added once the first view has loaded and the tier is settled, it fades in over 0.4 s when its tiles for the view are in (at once with reduced motion). If its file fails to load it is taken away and the chart's water shows, as on Standard. Not loaded for a browser set to save data. Relative depth only, no numbers: BlueTopo is not on chart datum. With `seafloor` on, the sculpted seafloor is drawn over it (below), and the depth shows wherever the seafloor has not loaded or has failed. |
| `shore` | A crisp shoreline over the satellite picture (`shore.js`, layers `shorewater` and `shorewater-va`, our own `shore.pmtiles` and `shore-va.pmtiles`). Over open water USGS has no picture, so the map draws water there from a navy fill picture (`water-fill.png`) whose pixels are about 100 m across: close in, its edge was a blur that ran onto the land in steps. On High, the coarse chart's water outside the fine chart is drawn as vector water in the chart's own blues, sharp at every zoom, and the fill is swapped for a copy taken back 2 pixels from the land (`water-fill-hd.png`, `water-fill-va-hd.png`), so its blur never reaches the shore. The chart tiles carry depth areas and land but not dredged channels, so each channel is a gap in the charts' water: a fill pixel within half a pixel of such a gap keeps its water, as on Standard (the map blends each fill pixel into its neighbours), so a channel never shows the picture under the water as a strip across it; the cost is a little of the old soft edge where a channel meets the land. Maryland's and Virginia's fills overlap (37.36 to 38.9), so where a group is taken back every other fill leaves out the water that group's charts reach (`water-fill-va-xmd.png`, `water-fill-xva.png`), and where both are taken back and both groups chart the water, Maryland's draws it (`water-fill-hd-xva.png`, `water-fill-va-hd-xmd.png`): otherwise the other fill's blur came back over the land once a visitor zoomed out past the Bay's mouth or visited Virginia. The order never leaves water undrawn: the vector water loads on every background (seen only on Satellite, so it is ready when the visitor switches), a fill is taken back only once those tiles are in, a fill leaves out another group's water only while that group draws it, and on a step down every fill is whole again before the vector water goes. A picture that fails to load is tried again (three times) and the one before stays drawn, with the vector water kept over it. The vector water is only for a group whose charts are on the map; on Dark the chart's own land draws the edge, and Map has no fill. If a shore file or tile fails, that group goes back to its full fill. Not loaded for a browser set to save data. |
| `seafloor` | The sculpted seafloor (`seafloor.js`, layer and source `seafloor`, our own files in `site/map/seafloor/`): NOAA's BlueTopo depths with their gaps filled, the coarser surveys smoothed and the stripes some surveys leave reduced, the heights exaggerated 60 times and lit by one sun from the north-west in Blender, then coloured from light to dark blue by depth and cut into map tiles, all on a computer beforehand (`tools/relief/`, below), so the shape of the bottom shows. On Satellite and Dark; on Map it is hidden and asks for no tiles (a visit that starts on Map still loads its code, its list and the top file's header once, about 27 KB as sent, est.: the 22.5 KB module, about 8 KB compressed (est.), and the list and the first 16 KB of the top file, 2,253 and 16,683 bytes as sent (measured at the whole Bay on the published build), so switching back needs no new header). It goes just over the depth shading and the charts' water, and under the charts' depth contour lines, the forecast colour, the land, the shore lines, the names, the heat and the spots, so the contours read as before and gold stays the heat's alone (the build stops if any seafloor pixel is gold); a group whose charts come onto the map later is put in the same order. While a forecast colour (wind, waves or current) is on, it fades to the share the build set in `seafloor/seafloor.json` (`under_forecast`, 35%), so the forecast's colours still read, and back to full when the forecast goes off (0.4 s each way; at once with reduced motion). Under the gold heat, zoomed out, it is at that same share where the heat is full (zoom 9 and out) and comes back to full as the heat fades out by zoom 11, following the zoom, so the gold reads as gold; with the heat switched off it is full (mid-Bay at zoom 9, measured on 25 Dec 2026 on the published build `ccec4552e7b8470c`: the heat's colour changes by 1.82 (CIEDE2000) against 5.14 with the seafloor full, and 94.6% of its pixels stay gold against 83.7%, with 100% of its strong gold, the glow's middle, against 99.2%: the share lost is the glow's faint edge; `npm run test:seafloor`, under the heat in `tests/seafloor.browser.mjs`). Past zoom 11 the small gold glow round each Very good and Prime spot goes on over the seafloor at full and keeps its gold (Bay Bridge at zoom 12.5 on a 2x phone, measured 26 Dec 2026: 52.5% of the glow's pixels gold today and 51.0% with the seafloor, its strong gold all gold in both; the spots' glow in the same file). Its code is loaded only on High, after the first view has loaded and the tier is settled, and it fades in over 0.4 s once its tiles for the view are in (at once with reduced motion); new tiles fade in over 0.3 s as the map moves (none with reduced motion). Until then the depth shading shows. The tiles are in several files, each under the size GitHub allows: a top file for zooms 7 to 11 and bands of whole tile rows, north to south, for zooms 12 to 14, listed in `seafloor.json`. The page sends each tile to the one file that holds it, and answers a square no file holds (land, outside the box) with an empty picture, so the map always finishes loading. If the list or the top file's header fails to load at the start, a file answers that it is gone (404 or 410: a newer seafloor was published while the page was open), or the map reports an error for the seafloor that is not a single tile's, the seafloor fades out over 0.4 s (at once with reduced motion) and is taken away for the rest of the visit, and the depth shading shows, as without it. A file whose header fails any other way (a dropped request, a server error) leaves its squares to the depth and is opened afresh at its next tile; a single tile that fails leaves its square to the depth. On a step down to Standard it fades out over 0.4 s and is taken away. Switching from Map back to Satellite or Dark, the background's crossfade (`basefade`) waits for the seafloor's tiles as for the others', at most its 0.8 s. Not loaded for a browser set to save data. Relative depth only: no depth numbers on the map or the About page, and BlueTopo is not on chart datum. The build's colour stops, in metres, are kept as plain settings in `seafloor.json` and in each file's metadata and are never shown, as `depth.js` keeps the depth shading's (`DEPTH_RAMP`). Built on 25 Dec 2026 (build `ccec4552e7b8470c`, the second whole-Bay build that day and the one published): 112.6 MB in 12 files (sizes and data cost below). |
| `camera` | Camera moves timed by their length and eased in and out (`camera.js`). A move to a spot, a forecast table or a region whose target is in view (at least 24 px inside its edges) and within 1.5 zoom levels eases there without zooming out (from 0.4 s); any other move flies, taking 0.4 to 1.4 s by its path length (`MOVE`). Under the old speed (1.6) a hop of 1 km took about 0.1 s at the zoom used for spots (12.5), a jump, and the whole Bay to a reef 1.6 s. A move started while the sheet opens or closes waits for the map's new size (0.28 s), so it lands in the middle of the map the visitor sees. Small nudges that keep a spot in view take 0.3 to 0.45 s. A drag, pinch or wheel stops a move at once. Under reduced motion every move is instant, as on Standard (MapLibre's own rule). On Standard the moves are today's (`flyTo` speed 1.6, `fitBounds`, `panBy`). |
| `xfade` | Switching a forecast layer, a station layer or the Hot Map crossfades instead of cutting (`xfade.js`): a copy of the map's last frame is laid over the map and fades out over the new one, 0.4 s when a layer comes on and 0.25 s when it goes off (`XFADE`). The copy sits under the station labels and the forecast numbers; the satellite, water, spot dots, names, heat and forecast colour are all part of the faded picture. A forecast layer waits up to 1 s for its first hour's picture before the fade starts; on a slow connection, if the picture is not in by then, the fade goes ahead and the colour comes in when it arrives, as on Standard. The copy starts to fade at most 1 s after the change (0.8 s for the background) and is gone 0.25 to 0.45 s later; a forecast whose picture is slow can keep it up to about 2 s after the tick. A second change while a copy is held runs under the same copy, which then waits for both (each at most its own 1 s). Unticking a forecast that is still on its way leaves no forecast on, as on Standard, and a change of part of the Bay meanwhile keeps the latest choice. The layer's tick and the saved view show the choice at once. If the visitor moves the map, the copy drops away in 0.12 s rather than slide against the map, and at once if it is already fading out. None under reduced motion (the change is instant, with no wait), in a hidden tab, or before the map is ready; on a step down to Standard a fade in progress ends at once. |
| `basefade` | Switching the background (Satellite, Map, Dark) crossfades the same way, holding the old background's copy until the new background's tiles for the view are in, at most 0.8 s, then fading over 0.4 s. On a connection where the tiles take longer than that, the tiles still loading show as they do on Standard. Its own flag: `-basefade` turns it off with `xfade` still on, and the other way round. |
| `intro` | The first load (owners, 20 Dec 2026: the design with the outline). The page's canvas is set dark on every tier, and its first paint is black; measured in Chromium, the browser still shows its own blank page until the stylesheets arrive, as before. On High, while the map loads, a dim outline of the Bay's water shows at half strength exactly where the map will draw it (`water-outline.png` 9.0 KB for Maryland, `water-outline-va.png` 10.8 KB for Virginia, from `tools/build-outline.py`, asked for at low priority after the page's own files). The satellite and water then fade in over it (0.4 s) as soon as the first view's own tiles are in, without waiting for the rest of the map: place names still on their way come in with the map's own 0.3 s label fade, and the charts' shoreline and depth lines at once when their tiles arrive, as before Stage 3. The heat, spots, buoys and forecast layer fade in once the map has loaded (0.25 s). In any case the black lifts at most 6 s after it began, loaded or not, so a stalled tile never keeps the map and its buttons black. No gold and no spinner while loading. A spot or forecast link, a region link, or a saved view zoomed in past 9 opens on plain black with the same fades. A saved view's picture comes in as early as above, as the map stays on it; a spot, forecast or region link waits for the whole map, as the map moves to the place once loaded and an early picture would show the wrong place first: its picture fades in once that view's tiles are in, at most 3 s after the map has loaded. Under reduced motion there are no fades; the outline still shows. Not for a browser set to save data. |
| `sheet` | The bottom sheet (Spots, Conditions, a spot's card) opens, closes and changes height by sliding with `translate`, and the map's area changes size once at the end of the move instead of every frame. Before, the sheet's height was animated, so the map was resized at in-between sizes, once for each frame drawn (measured per move at full speed on the test computer, 1x: one resize per frame drawn, 8 to 12, and 21 to 25 page layouts before; now 2 resizes and 10 to 14 layouts: the page's one, and MapLibre's own size watcher's, at the same size a frame or two later, which the page cannot reach). On both tiers the page no longer resizes the map at a size it already has (`fitMap` in `map.js`; each resize makes the map's canvas anew), unless the screen's pixel density changed or the map is wider than the browser's largest drawing surface (a desktop on a 5K screen), where it resizes as before. The time bar, the sign-up, the map's buttons and the zoom hint glide with the edge of the map, and the map keeps the same place in the middle while the size changes. Each move ends exactly as on Standard: the same sheet height, the same map size and the same centre. If another move is under way when the sheet moves (a fly to a spot, the visitor's own drag), the map only takes its new size and that move carries on; with `camera` switched off alone, a spot chosen from the open list is flown to exactly as on Standard. A sheet move that starts before the last one has ended (a double tap) starts from the end of the last one, so the centre never drifts; a drag that starts mid-move starts from the height on screen. At the end of each move the room for the zoom buttons and the sign-up bar, and the tap card's place, are measured again. 0.25 s (`--dur-2`), eased in and out. Not on a wide screen, where the sheet is a side panel, nor under reduced motion (the sheet changes at once). |
| `motion` | The page's own parts come and go with opacity and `translate` only: a new banner or note drops in (0.25 s) and the rows below it glide to their new place instead of jumping; once they have stopped, the tap card and the room for the zoom buttons are measured again at rest; the forecast tap card fades in; the sign-up's chip and its open form fade in; a spot's card fades its contents in when the spot changes; and markers and forecast numbers that a layer change adds fade in with the crossfade (those already there do not blink). The tap card and a spot's card fade in their place, without moving, because the page measures them to lay itself out. Their look, size and place at rest are unchanged (`tests/visual/ui-boxes.json`). Off under reduced motion, also when it is turned on with the page open. Durations and easing come from the shared settings at the top of `map.css` (`--dur-2`, `--ease-out`, `--ease-in-out`). |
| `streaks` | The wind and current streaks drawn on the graphics chip (`fctrails.js`; WebGL 2 only). About five times as many particles as Standard (one for each 300 CSS px² of map, 400 to 2,400; Standard has one for each 1,500, 90 to 420), each fainter (`TRAILS.alpha`, 0.17 at the head against Standard's 0.9), so the field is about as bright but finer. They move by Standard's own rules (the same speed scale, water, spawning and life), so speeds read the same. Each particle's last 28 positions are kept on the chip, and its trail, about 1.9 s long (Standard's about 1.4 s), is drawn as one ribbon with smooth joins, a rounded head, an edge softened over one screen pixel and a taper that glides with time instead of stepping, at Standard's widths. A layer's first particles start with their trails traced back along the flow, so the field shows whole at once; a streak born later comes in as it moves (8 px), so none starts as a little square. Across a change of hour the particles follow the hours the forecast colour shows, each in proportion to its share, as the wave arrows do (see `marks`; with the High wash, else the blend of the two hours, as Standard), so dragging the time bar never turns them all at once; one that reaches a square with no value fades out over 0.3 s. The speed scale starts true when a layer starts (Standard's starts too fast for about a second). On a phone too slow for them, the first slow spell halves them and the second steps the page down to Standard (reason `slow-streaks`); with `?quality=high` in the address the page cannot step down, so today's rules carry on: fewer streaks, then still arrows. On WebGL 1, after any failure of their drawing, or after a step down: the Standard streaks, already under way. Graphics memory: about 0.6 MB while a streak layer shows (the kept positions and the particle list), given back when the layer goes off or the page steps down. |
| `wash` | The forecast colour (wind, waves, current) drawn its own way on WebGL 2 (`HI_WASH_FS` in `fcgl.js`). Between the forecast's squares the value follows a monotone cubic, so the colour turns smoothly at a square's edge instead of bending there in straight lines, and never goes outside the values of the four squares around it. Next to a square with no value it takes the Standard way's value, so no colour reaches into a gap, and colour shows where it does on Standard (less a fringe Standard draws at 1/255 strength, which cannot be seen). The water clip follows the water outline at full precision; on phones whose graphics chip works Standard's clip at half precision, Standard's own edge can sit up to about one outline square (about 120 m) off it, so there the two edges can differ by that much. Full precision, and a dither of half a level either way on the final colour, so slow ramps show no bands. The colours, their strength (0.65), the edge fade and the water clip are Standard's. A new hour blends in, eased, over 0.42 s; an hour chosen mid-blend carries on from the picture on screen (each hour left fades from its share at that moment and is gone 0.42 s after it was left), where Standard jumps. After an hour with no picture, the next fades in over 0.42 s; going into such an hour still clears the colour at once, as on Standard, so no other hour's colour shows under its label. Under reduced motion the picture is drawn this way, but the blend is Standard's (straight, and a jump when the hour changes mid-blend), with no fade-in. On WebGL 1, or if its shader or float picture fails: the Standard way. |
| `heathd` | The gold heat summed at the screen's full size (Standard: half size) at full precision, in half floats where the phone can draw into them (R16F, else RGBA16F), else in bytes with a fine dither; a dither of half a level on the final colour. On the test computer the gold rim showed 2.4 times as many levels (178 against 75), so no bands. Its edge at the shore is a smooth curve about one screen pixel wide instead of the water outline's 120 m steps, and it never reaches a pixel that Standard's edge keeps clear (the curve is multiplied by a factor that is zero wherever Standard's edge is). The sum is kept while nothing changes (the view, the size, the places, the water outline, a fade), so a still map with a forecast layer animating does not sum the heat again on every frame, as Standard does. RAMP, its colours, the radius, strength, opacity by zoom and the glow are Standard's. If the half-float target cannot be made or fails on its first sum: bytes with dither. Graphics memory for the sum on a 390 x 844 phone at 3x: about 5.9 MB in R16F (Standard's half-size bytes: about 3.0 MB), 11.8 MB in bytes, 23.7 MB where the phone can only draw into RGBA16F. A step down for good gives back the High programs and buffers. |
| `heatfade` | When the hour or the fish changes the gold heat and its glow fade from the old to the new over 0.42 s (the forecast colour's blend time), eased; a change that comes mid-fade starts from what is on screen. A tap that gives the same places (most taps) neither fades nor sums. The glows come in over 0.3 of a zoom level just above 8.5 and 10.5, where they used to pop: nothing shows at a zoom where Standard shows nothing, and the smaller places' glows reach full strength at 10.8 rather than 10.5. The dots and zones (MapLibre's own layers) still change at once, so for up to 0.42 s a dot can show its new word while its gold fades. Not under reduced motion. |
| `marks` | Marks fade instead of popping; nothing changes size, colour or place, and taps are unchanged. The spot dots fade across the zooms where they used to appear or go: named places in from 8.5 to 8.75, the day's top spots out from 10.25 to 10.5, and the other places in from 11 (MapLibre works out paint that reads the place at whole zooms only, so they have always appeared at 11; nearly full by 11.1). The forecast numbers fade in and out (0.25 s, `--dur-2`) and keep their element from hour to hour, so a number changes in place; on High they also fade out (about 0.27 s) when the layer goes off or an hour has no forecast. The station readings' labels fade when the map hides or shows them to keep them apart. The wave arrows (`fcgl.js`): across a change of hour the old hour's arrows give way to the new, following every hour the forecast colour shows, each in proportion to its share of the colour (hours the colour has joined into one, past 12 fading out, are followed as the hours in them; an hour fades out of the arrows as its share falls from 3% to 1.5%; 13 hours at most, the strongest), so while the time bar is dragged or tapped the arrows change hours as the colour does (in tests, drags and taps at 20 to 120 frames a second and the worst drags a wider search found: while no more than 12 hours going out are over 1.5% of the colour, mostly under 0.05 more in a frame than the colour's own change, but up to about 0.1 where several hours fade out of the arrows in one long frame; where more, in fast drags from about 15 hours a second when uneven, the weakest are let go, and as many are at much the same share, up to about 0.3 of the weight can move at once, between hours up to about 25 apart; these are the worst found, not proven bounds); after an hour with no forecast they fade in with the colour; when their spacing changes with the zoom, one spacing fades into the other over 0.25 s; a moving arrow is dark at the moment it jumps back to its start, with the same average and peak brightness as Standard's; and when the layer goes still, what was moving fades into the still arrows over 0.4 s. None of it under reduced motion; on a step down every dot's paint goes back to Standard's exactly. |

Switches in the address, for tests and support:
`?quality=high` or `?quality=standard` pins a tier (no measuring and no
step-down); `?quality=probe` measures as usual and shows a small readout in
the bottom-left corner; `?fx=-hd,-grade` (or `-depth`, `-seafloor`, `-shore`, `-camera`, `-xfade`, `-basefade`, `-intro`, `-sheet`, `-motion`, `-streaks`, `-wash`, `-heathd`, `-heatfade`, `-marks`) switches
single visuals off for that visit. `window.nvrQuality.info()` gives the tier, how it was chosen and every
step down; `window.nvrQuality.seafloor()` gives the seafloor's state (`off`, `adding`, `shown`,
`dropping` or `failed`).

The map is flat and north up on every tier: two-finger rotation and the
Shift+arrow keys that turn or tilt the map are switched off, and the map
cannot be tilted (owners, 19 Dec 2026).

**Sources and licences of the map's picture.** The satellite picture is USGS
The National Map `USGSImageryOnly` (USDA NAIP from USGS's level 9 in; NASA
Blue Marble and Landsat when zoomed out, as the service describes itself;
U.S. Government works, public domain), loaded from USGS as the map moves, on
both tiers. The About page credits all three. The High tier asks
for the same tiles at a finer level; it adds no source. The charts are NOAA's
electronic navigational charts, used under NOAA's ENC user agreement, which
the About page links (`site/map/about.html`, Licences). Land relief from USGS
3DEP was built and tested in Stage 1 and left out: no version showed a
visible gain at the five test views for a few MB. The sculpted seafloor
(flag `seafloor` above, its sources below) is something else: the relief of the bottom of the
water, from BlueTopo, drawn only over the charts' water.

**Sources and licences of the water (Stage 2).** The depth comes from NOAA
Office of Coast Survey **BlueTopo** (National Bathymetric Source), 4 m
resolution (630 tiles over the charts, 623 of them delivered in 2026 and 7
in 2025, by the dates in their names), downloaded from NOAA's
public bucket once at build time and hosted by us: the map never asks a
third-party server for it. Each BlueTopo tile lists the licence of every
survey in it; the build stops on any licence other than CC0 or CC BY 4.0.
By share of the BlueTopo cells used, 99.28% is CC0 (public domain), 0.63% is CC BY 4.0 from surveys by
Dominion Energy and by Waterway Surveys & Engineering, Ltd., and 0.09% is
NOAA Coast Survey's own surveys with no licence named (public domain as U.S.
Government work) (`tools/depth/sources.json`). The About page credits
BlueTopo and both CC BY providers, links the licence, and says the shading
is relative depth from NAVD88, not chart datum, and not for navigation
(`site/map/about.html`, Licences; `tests/depth.test.mjs` checks it). The
shoreline is built only from NOAA's charts already on the map and the
map's own fill; it adds no source. Where BlueTopo has no value over charted
water, the chart's depth band is used, never an invented depth.

**Sources and licences of the sculpted seafloor.** The same NOAA Office of
Coast Survey **BlueTopo** tiles, pinned in the seafloor build's own list,
`tools/relief/inputs.lock.json`: NOAA's tile scheme of 23 Dec 2026, 630 tiles
over the charts (627 at 4 m, 3 at 8 m), each with the SHA-256 of its GeoTIFF
and of its attribute table. By the dates in their names, 22 of them are of
21 Dec 2026, after the depth shading was built (20 Dec 2026); `depth.pmtiles`
is unchanged. As for the depth, they are downloaded from NOAA's public bucket once at build time and
the result is hosted by us: the map never asks a third-party server for it.
The build's first step checks every file against the list and applies the
depth build's licence rules and one more (`tools/relief/licence.py`): it stops on any
licence other than CC0 1.0 or CC BY 4.0, on a CC BY survey with no provider
named, on a survey with no licence named unless its provider is NOAA's
Office of Coast Survey (setting `blank_licence`, `ocs_only`, the owners'
choice of 24 Dec 2026), and, the one more, on a contributor that two tiles'
attribute tables describe differently.
Checked on 25 Dec 2026 (`licence.py check`): every file matches the list,
and the shares of the cells are the depth's: 99.28% CC0 (public domain),
0.63% CC BY 4.0 from surveys by Dominion Energy and by Waterway Surveys &
Engineering, Ltd., and 0.09% Coast Survey's own surveys with no licence
named (public domain as U.S. Government work). Blender, the free 3D program
that lights it, is the renderer, not a source: it runs only on the build's
computer and adds no data. The About page gives the seafloor its own
paragraph (`site/map/about.html`, Licences, `seafloor-credit`): BlueTopo and
NOAA Office of Coast Survey, what NVR changed (gaps filled, coarser surveys
smoothed, stripes reduced, heights exaggerated 60 times, lit with one sun in
Blender, coloured, cut into map tiles), both CC BY providers with the licence
linked, and that it shows relative depth from NAVD88, not chart datum, with
no depth numbers: not for navigation or measurement
(`tests/seafloor-about.test.mjs` checks it, against the build's
`tools/relief/sources.json`). Every seafloor file's own
metadata says "Seafloor: NOAA Office of Coast Survey BlueTopo, rendered by
NVR · Not for navigation"; the map itself shows no credit, as for the depth.
Where BlueTopo has no value over charted water, the gap is filled from the
surveys around it, then from a coarse average of them, then from the chart's
depth area (`tools/relief/prep.py`): never 0 m in place of a missing depth
(a water pixel still without one stops the build).

**Sizes.** Added to the site: `depth.pmtiles` 11.76 MB (zooms 5 to 12;
zoom 12 is 7.64 MB of it), `shore.pmtiles` 2.24 MB, `shore-va.pmtiles`
2.46 MB, the taken-back fills `water-fill-hd.png` 42 KB and
`water-fill-va-hd.png` 57 KB, and the four copies for where the two groups'
fills overlap, 38 to 52 KB each (177 KB together): about 16.7 MB in the
repository. A phone downloads only the tiles of the view it shows (below),
and nothing of them on Standard. The `.pmtiles` files go
round the service worker, as the charts do.

**Sizes of the seafloor** (built 25 Dec 2026, build `ccec4552e7b8470c`,
`tools/relief/build.json`). Option A over all the charts' water:
112,580,880 bytes (112.6 MB; MB here are 1,000,000 bytes) in 12 files,
with the 6,530-byte list `seafloor.json`: a top file of 4.8 MB (zooms 7 to 11) and eleven bands of
1.8 to 15.0 MB (zooms 12 to 14, one or two z10 tile rows each, north to
south), each under the 45 MB the build allows and GitHub's 100 MB. It is the
second whole-Bay build of that day, and the one published: the first (build
`65d70d7183b579ea`, 120,364,487 bytes in 12 files, with a 6,465-byte list)
showed dense north-south survey stripes in the lower Bay's deep water,
where a survey without full coverage is interleaved with another, so prep
gained a second stripe class for them; fainter lines elsewhere (the Lower
Potomac's, and survey H13516's at the Bay Bridge, BlueTopo contributor
105748) are not changed by it.
Four faults in the build's code were fixed too, and the Bay was built again
(`tools/relief/README.md`, State). Stage 1
estimated about 124 MB, and the build's own estimate before the render was
about 150 MB, up to about 245 MB at the high end; the owners accepted about
125 MB, up to about 195 MB (24 Dec 2026), and the build stops past 200 MB.
The tracked files under `site/` were 56.1 MB before it (25 Dec 2026), about
168.7 MB with it. A file is named after its own bytes, so a rebuild adds to
the git history every file whose bytes changed, through its tiles or through
its metadata (the licence text, the settings): up to about the build's whole
size, nothing when none does. The second build added all 12 files (about
112.6 MB): the top file only because its metadata changed (the licence text
and the new stripe setting), since its tiles are the same, byte for byte; in
the bands about half the tiles changed too. The `.pmtiles` files go
round the service worker and `seafloor.json` comes from the network first,
so new seafloor files need no `SHELL` bump (a change to `seafloor.js` itself
does). Every publish uploads the whole site, these files included: on 25 Dec
2026, before them, the full update's upload took 4 s and its publish 12 s,
and the light refresh's first publish (19 Dec 2026, run 50482058339)
took 40 s in all: 7 s to download the live site, 3 s to upload it and 6 s to
publish it, with 25 s used at its check before the upload (it uploads
nothing past 150 of its 240 s and starts no publish past 175, `light.yml`).
With these files, the four light refreshes on 26 Dec 2026 from 8:31 to 11:31
am (runs 51954787104, 51961597488, 51968610916 and 51975783179) took 46 to
57 s in all: 8 to 13 s to find and download the live site, 7 s to upload it
and 6 to 7 s to publish it, with 28 to 37 s used at that check.

**Data cost** of the depth and the crisp shoreline: depth tiles, shore
tiles and the taken-back fill for one screen at 390 x 844 (2x), from first
load until the map is still, measured on 20 Dec 2026 (Standard loads none
of it):

| View | High adds |
| --- | --- |
| Whole Bay (zoom 7.4) | 185 KB |
| Bay Bridge | 174 KB |
| Baltimore harbour | 152 KB |
| Lower Potomac | 230 KB |
| Tangier Sound | 333 KB |

A visitor whose map also holds the other group's fill (after zooming out
past the Bay's mouth, or after a visit to Virginia) loads one or two of the
overlap copies as well, 38 to 52 KB each. Both are added after the first
view has loaded, so they do not delay the first load.

The seafloor's own data cost, on top of the figures above (the depth stays
underneath), measured on 26 Dec 2026 on the published build
(`ccec4552e7b8470c`) at 390 x 844 with
`node tools/visual/view-bytes.mjs --out <dir> --query quality=high --dpr 2,3
--tiles <a cache of real USGS tiles> --seafloor site/map/seafloor`,
then the same with `quality=high&fx=-seafloor`. For each view a fresh phone
opens the map, waits until everything is in, then goes to the view, and
every byte that arrives until the map is still again is counted. The whole
Bay is the map's first view, so its row counts only what arrives once the
map is ready: the page, its code and the first tiles are not in it
(`measure.mjs --mode load` measures the first load). KB here are 1,024 bytes
as sent, response headers included. The seafloor's own bytes and requests
are the same at 2x and 3x (its 512-pixel pictures are drawn as 256-pixel
tiles at 1.5x and above); the totals are at 2x, and at 3x are the same but
for the whole Bay's, 233 KB without the seafloor and 444 KB with it. The
whole Bay's other parts (the page's own files that arrive in the window)
vary from run to run by up to 18 KB; the seafloor's bytes do not:

| View | High without the seafloor | With it | The seafloor's files |
| --- | --- | --- | --- |
| Whole Bay (first view) | 250 KB | 439 KB | 206 KB in 10 requests |
| Bay Bridge | 1,305 KB | 1,482 KB | 178 KB in 16 requests |
| Baltimore harbour | 1,206 KB | 1,379 KB | 173 KB in 13 requests |
| Lower Potomac | 1,669 KB | 1,985 KB | 316 KB in 21 requests |
| Tangier Sound | 1,299 KB | 1,815 KB | 515 KB in 17 requests |

They load after the first view, so they do not delay the first load; a
phone on Standard, on `?fx=-seafloor` or set to save data loads none of them,
and one on the Map background only the list and the top file's header (about
19 KB as sent) and no tiles.

**Building them** (on a computer; neither is part of the page). Both are
repeatable: run again on the same inputs, they write the same bytes.

    python3 -m venv .venv && .venv/bin/pip install -r tools/depth/requirements.txt
    .venv/bin/python tools/depth/build-depth.py --cache ~/nvr-depth-cache
                                   # depth.pmtiles and sources.json; downloads about 2.9 GB of
                                   # BlueTopo once into the cache (outside the repository); about
                                   # 4 minutes after that. --offline builds from the cache alone
    .venv/bin/python tools/depth/build-shore.py
                                   # shore*.pmtiles, water-fill*-hd.png and, for each two groups
                                   # whose fills overlap, water-fill*-x<id>.png and
                                   # water-fill*-hd-x<id>.png, from the charts and the fills; run it
                                   # after tools/build-water-mask.mjs; about 30 s

Rebuild both when the charts (`bay*.pmtiles`) or the fills change, and the
depth when NOAA re-delivers BlueTopo tiles.

**Building the seafloor** (on a computer; none of it runs in the page). The
full guide, the owners' settings and what a change costs are in
[`tools/relief/README.md`](tools/relief/README.md). It needs Python 3.11 with
the pinned packages, Blender's `bpy` among them, and the same BlueTopo cache
as the depth. One command, `build`, runs in slices and carries on after any
stop; on the same inputs, settings, code and machine type it writes the same
bytes, `build.json` included (it holds no measured time or memory).

    python3.11 -m venv .venv-relief && .venv-relief/bin/pip install -r tools/relief/requirements.txt
    .venv-relief/bin/python -I tools/relief/build-relief.py fetch    # the 630 BlueTopo files the lock names into
                                   # ~/nvr-depth-cache (2.94 GB), each checked; files already there are kept
    .venv-relief/bin/python -I tools/relief/build-relief.py check    # every file and the licences; writes nothing
    .venv-relief/bin/python -I tools/relief/build-relief.py build --max-hours 1.5
                                   # run it again until it says "build done"; exit 75 means stopped
                                   # cleanly: run the same command again
    .venv-relief/bin/python -I tools/relief/build-relief.py status   # blocks done and left, time left (est.)
    .venv-relief/bin/python -I tools/relief/build-relief.py verify   # parts made again: every byte the same
    .venv-relief/bin/python -I tools/relief/build-relief.py publish  # site/map/seafloor/, tools/relief/sources.json
                                   # and tools/relief/build.json

The whole Bay is about 30 to 37 hours on one 4-CPU machine at the owners'
32 samples (est.: the plan's 29 to 35 hours for Stage 1's 2,004 blocks, times
1.044 for today's 2,093), or roughly a fifth of that per machine across five, plus
about an hour of set-up each (est.; `build --rows`, then `join`). Measured
on 25 Dec 2026, the second build: 2.0 to 5.5 hours of build a shard in five
cloud sessions, and on the joining machine the top file (0.77 h) then row
398 (3.86 h); all started at 16:40 UTC and the build was published at 23:01
UTC (`tools/relief/README.md`, Time, size and memory). Rebuild it
when the owners want NOAA's newer BlueTopo (`lock --newest`, then `fetch`)
or the charts change (`lock`, which takes their new SHA-256).

**The first-load outline (Stage 3).** The dim outline of the water shown
while the map first loads (flag `intro`) is one small picture per group,
made from the water fill and the water mask already in the repository, on
the fill's own grid at a quarter of its size (so it has the fill's corners):
`water-outline.png` (650 x 725, 9.0 KB) and `water-outline-va.png`
(813 x 868, 10.8 KB). It reads nothing from the web.

    python3 tools/build-outline.py           # writes both, prints their sizes; needs numpy and Pillow
    python3 tools/build-outline.py --check   # fails if one is missing or out of date

Rebuild it after `tools/build-water-mask.mjs`, and bump the service worker's
`SHELL` so returning visitors get the new picture.

**Data cost** of the sharper picture: the satellite tiles for one screen at
390 x 844, from first load until the map is still, measured with USGS's real
tiles on 19 Dec 2026 (the same at 2x and 3x, since 3x phones get 2x density):

| View | Standard (as before) | High |
| --- | --- | --- |
| Whole Bay (zoom 7.4) | 169 KB | 180 KB |
| Bay Bridge | 209 KB | 1,195 KB |
| Baltimore harbour | 242 KB | 989 KB |
| Lower Potomac | 333 KB | 1,483 KB |
| Tangier Sound | 241 KB | 983 KB |

That is about 4 to 6 times the bytes at the close views. Standard, and a
browser that says it is set to save data, load exactly what they loaded before. The sharp
tiles are asked for only after the first view is in, so they do not delay
the first load.

**Tools** (`tools/visual/`, run on a computer; none is part of the page):

    node tools/visual/grade-capture.mjs --tiles DIR --out DIR2   # the five views, real and magenta tiles
    python3 tools/visual/grade.py DIR2 [--show '{"c":0.1,"s":0.15,"lo":0.02,"hi":0.92}']
                                   # every grade in a grid, scored; --show one grade against today's
    npm run test:quality           # the tiers, the High picture and its step down, a failed imagery
                                   # server, the flat map and the credits, in a browser
    npm run test:water             # the depth and crisp shoreline: their order among the layers, no
                                   # water over the charts' land and no gap at the shore (Deal Island,
                                   # Saxis in Virginia, Kent Island), where the two groups' fills overlap
                                   # (Smith Island, Tilghman: zoomed out past the Bay's mouth, and after
                                   # a visit to Virginia), Smith Island's dredged channels (no gap in the
                                   # water where the charts leave a channel out), a step down with no
                                   # frame missing water, and the files failing
    npm run test:motion            # the crossfades with no blank frame, the first load, the camera and
                                   # the sheet, and none of it on Standard or under reduced motion
    npm run test:streaks           # the High streaks: on the graphics chip, about five times Standard's,
                                   # as fast as Standard's, off the land, no little squares, the slow
                                   # step down (and today's rules when High is pinned), a failure falling
                                   # back, the loop stopping when hidden or off; the wave arrows' fades
    npm run test:wash              # the High forecast colour: never outside the four squares' values, no
                                   # grid squares, less banding, the eased blend with no jump, the fade-in
                                   # after an hour with no picture, no colour off the water at any view,
                                   # and the Standard way on Standard, WebGL 1, ?fx=-wash and a failure
    npm run test:heat              # the High gold heat: full size and half floats, more levels at the
                                   # rim, never past Standard's water edge, the fades and the glow ramps,
                                   # the kept sum, a step down mid-visit (about 12 minutes)
    npm run test:marks             # the fading dots, numbers and labels: the dots' ramps across their
                                   # zooms, never more than Standard draws, taps unchanged, numbers kept
                                   # from hour to hour, nothing moved, none on Standard or reduced motion
    npm run test:seafloor          # the sculpted seafloor on a test fixture: nothing asked for before the
                                   # map is ready and still, never holding it up, over the depth and under
                                   # the contours, forecast and land (both groups), dimmed under a forecast,
                                   # and under the gold heat zoomed out (full again by zoom 11, the heat
                                   # still gold), none of it on Standard, ?fx=-seafloor or save-data, hidden
                                   # on Map, the step down, files that fail, no gold, no blank frame from
                                   # file to file; on the committed real cut (the default) or the built
                                   # files (SEAFLOOR_FIXTURE=site) also the shore and forecast-colour
                                   # pictures and the spots' gold glow past zoom 11 over the seafloor at
                                   # full (on the stub they are printed and skipped): no land covered
                                   # past the coast ring (the first land pixel, where the relief's soft
                                   # edge is expected), and at most 15% of the water changing its forecast
                                   # step (WASH_CHANGE_CAP, from the Bay Bridge pilot's 12.65%)

`.github/workflows/map-browser.yml` runs `test:visual`, `test:quality`,
`test:water` and `test:motion` in one job, `test:streaks`, `test:wash` and
`test:marks` in a second, `test:heat` in a third, and `npm test` then
`test:seafloor` in a fourth, side by side, on any push, on any branch, that
changes the map's code, the seafloor's build or these tests, as a check of
its own; it publishes nothing. That job has no `.venv-relief`, so of the
build's Python unit tests (`tools/relief/tests/`) only the three that need
only the standard library (`test_build_relief.py`, `test_contract.py`,
`test_inputs.py`: `STDLIB_FILES` in `tests/relief-python.test.mjs`) run
there, with the runner's `python3 -I -S`, and their numpy, Pillow and
pmtiles tests skip themselves. The rest run only on a computer with
`.venv-relief` or `RELIEF_PYTHON`. The licence stop's own test runs with
the runner's `python3`. `test:seafloor` runs on
the newest real cut (`tests/fixtures/seafloor-<date>/`,
`tools/relief/pack.py fixture`), the shore and forecast-colour pictures
included: `tests/fixtures/seafloor-2026-12-25/`, cut from the published build
(`ccec4552e7b8470c`) with `pack.py fixture --from site/map/seafloor --out
tests/fixtures/seafloor-2026-12-25` (its own list carries its own id,
`eb9b13ab544648d1`, made from its file names, which the suite prints;
`fixture.from` names the build it was cut from), 12 archives and its
`seafloor.json`, 2,941,681 bytes together, under the fixture's cap of
3,500,000, which counts both (`FIXTURE_CAP_BYTES` in `tools/relief/pack.py`),
with tile 14/4715/6293 left out on purpose. With no cut it would run on the
stub (`tests/fixtures/seafloor-stub/`: the depth tiles through the
seafloor's colours, with no light), where the shore and forecast-colour
pictures are measured, printed and skipped. The first build of 25 Dec 2026
had no cut committed: its cut came to 3,114,412 bytes, over the 3,000,000
cap in that build's code. The cap is in the build's own code, which the
build records in `tools/relief/build.json` (shards built from other code do
not join), so it was raised for the second build.
`SEAFLOOR_FIXTURE=site npm run test:seafloor` runs the suite on the built
files themselves: every test but the one that checks a fixture's coverage,
which is skipped, and the built files leave no tile out, so the
left-out-tile case is not run.

### The forecast files (`site/map/fc/`, data contract)

Built by `forecast/build.py` and `forecast/pack.py` each update; a group's
are the same in its own folder (`fc-va/`). `meta.json` stays
`nvr-hot-forecast/1`: fields are only ever added, so an older page still
reads a newer forecast.

- **Frames** `<layer>/NN.png` (wind, waves, current, water), hourly, 2 past
  hours and 48 ahead, as before.
- **Spot and buoy tables** `tables/index.json` (place id to file) and
  `tables/<row>-<col>.json`: `{"series": {"<g>:j,i": {"src": [lat, lon],
  "v": {field: [75 slots]}}}, "places": {...}, "made": "<meta.made>"}`, one slot per
  `meta.table_hours`, `null` where the source gives no value for exactly
  that time. The slots are the 2 past hours, every hour for 48 hours, then
  every 3 hours on 00, 03, 06 ... UTC to 72 hours, then every 6 hours on
  00, 06, 12, 18 UTC to 7 days (`table_times()` in `forecast/build.py`):
  the national grid's own times past 48 hours, so a build at any hour has
  days 3 to 7. `made` is the run's `meta.made`; the page reads a file only
  with the meta of the same run, so a page left open across a new publish
  never shows one run's values under another run's hours. Group `n` (the Weather Service grid, every 3rd cell) holds
  `wspd`, `gust`, `wdir`, `air` and **`sky`** (cloud cover, %, 0 to 100),
  and beside `v` a **`pop12`** list: `[[h0, h1, pct], ...]`, one entry per
  12-hour chance-of-rain period, `h0` and `h1` its start and end in hours
  from `meta.base`. The chance of rain is only ever given for its own
  12-hour period (the national grid has no hourly chance of rain); it is
  never put into hourly slots or repeated per hour, and a period with no
  value there is left out. Groups `w` (waves) and `c` (Bay model) are as
  before. A whole number is written without ".0" (`13`, not `13.0`).
- **Water squares' tables** `water/index.json` (a list of file keys) and
  `water/<row>-<col>.json`: `{"n": {"j,i": series}, "w": {...}, "c":
  {...}, "made": "<meta.made>"}`, a full series (the same fields, steps and slots as the tables,
  `pop12` on `n`) for every water square at each group's own step (`n`
  every 3rd cell, `w` and `c` every 2nd). The key is exactly the square
  the tap card samples (`sample()` in `site/map/forecast.js`:
  `j = round((lat1 - lat) / (step * stride)) * stride`, likewise `i`), with
  no move to a nearer wet square, so a tap's table equals its tap card.
  The file is the square's own row and column divided by `meta.water.per`
  (20 cells of 0.01 degree = 0.2 degree), as whole numbers: `<j div 20>-<i
  div 20>` (worked from the square's row and column rather than from a
  latitude, so a square on a file's edge is never put in the next file by
  rounding). A square with no value in any slot is left out. The wind grid
  covers land, so an `n` square is kept only where the map's own water
  outline (`site/map/water.png`, a group's `files.water`, the picture the
  page clips the forecast colour to) has water inside the square's area;
  with no outline, where the wave or Bay model has water. `w` and `c`
  squares are the models' own water. The folder is shared with the water
  temperature frames (`water/NN.png`); the names never meet.
  `meta.water` = `{"ok", "tile": 0.2, "per": 20, "files", "kb",
  "squares": {"n", "w", "c"}, "wind_water"}`.
- **Wind squares on the water** (`water_side()` in `forecast/build.py`,
  19 Dec 2026): each square reads one national grid point, its value as
  given. A square the map's water outline calls water (as `fc/water/`
  does) whose nearest point is on land on that outline reads instead the
  nearest point on water, if that point is within 2.5 km of the square's
  centre (haversine); otherwise its nearest point, as before. Land squares
  are unchanged. One mapping for wind, gust, direction, air, sky cover, the
  rain chance and the earlier issues' hours, so frames, tap card, tables
  and `src` (which `check.py` asks api.weather.gov about) agree. Built 19
  Dec 2026, 1:23 pm: Maryland 289 of 1,516 water squares moved (737 were
  nearest a land point), Virginia 195 of 1,101 (432); water spots and buoys
  reading a land point fell from 473 to 191 (Maryland) and 173 to 66
  (Virginia); sizes unchanged within 2 KB. `meta.ndfd_water` =
  `{"rule", "cap_km", "water_squares", "land_point_squares",
  "moved_cells"}`; with no outline nothing moves, `cap_km` is null and a
  note says so.
- **Layers** `meta.layers` gains `sky` and `pop12` (`ok`, `issued`,
  `earlier`, `product`, `short`, `unit`, `link`; `pop12` adds
  `period_hours: 12`), each with its own issue time like `wind`; each is
  read on its own, so a missing sky or rain file never stops the wind, and
  a failed one is `ok: false` with `why`. `meta.steps` gains `sky` and
  `pop12` (step 1, offset 0). Sources: the national grid's `wmo/sky/`
  (YAUZ98 days 1 to 3, YAUZ97 days 4 to 7) and `wmo/pop12/` (YDUZ98,
  YDUZ97), checked against the bucket's listing on 19 Dec 2026.
- **Earlier hours** (`read_earlier()` in `forecast/build.py`, 19 Dec
  2026): the table hours before the newest days 1 to 3 file starts (the 2
  past hours and the hours up to that file's first, usually 3 or 4) come,
  each hour on its own, from the newest earlier file in the bucket that
  holds it, for wind, gust, direction, air temperature, sky cover and the
  rain chance's periods. The earlier files are walked back newest first
  (they come about twice an hour) and only the messages needed are read,
  each with a byte range (about 0.6 to 2 MB a message), so a run reads
  about 56 MB of earlier messages in all instead of six whole earlier files
  (about 217 MB, measured 19 Dec 2026, 6:56 am). The walk stops once every
  such hour is covered, or after 10 earlier files with a log line; an
  earlier file that cannot be read is skipped, and an hour no file holds is
  left empty. Each hour from an earlier issue is listed in its layer's
  `earlier` with that issue's time (the days 4 to 7 file's hours too, when
  that file is older than the main issue).
- **Sizes** `meta.sizes_kb` adds `water_tables` (not `water`, which is
  already the water temperature frames). Measured on the Maryland build of
  18 Dec 2026, 9:28 pm: spot and buoy tables 3,183 KB (3,311 KB before
  sky and rain; sky and rain add about 370 KB, and writing whole numbers
  without ".0" saves more than that); water squares 8,110 KB in 72 files
  (largest 353 KB, 39 KB compressed), about 0.9 MB compressed in all; the
  whole `fc/` folder 12.4 MB. A tap fetches one water file.
- **Whole**: `forecast/whole.py` (and `keep_live.py`) treat the water
  squares like the tables: when `meta.water.ok`, its index and every file it
  names must be there, or the forecast is not whole and is not published.
  A forecast built before the water squares has no `water` entry and is
  whole as before.
- **Checks** (`forecast/check.py`): the water squares against the frames
  and against the spot and buoy tables wherever both hold a square; sky
  cover at each buoy against api.weather.gov's `skyCover` (within 5 %).
  For the wind, gust, air temperature and sky cover only the hours from our
  main issue are graded (a buoy fails when more than a fifth differ); the
  hours a layer lists in `earlier` are counted on the same line apart as
  "updated since that issue", with up to 3 of them marked "(updated
  since)", and never fail the check (on 19 Dec 2026 the main issue agreed
  at 315 of 315 buoy-hours, the changes were all earlier-issue hours).
  When api.weather.gov's copy (its `updateTime`) is newer than our build
  (meta `made` and the layer's issue time), the Weather Service has updated
  its forecast since: main-issue hours that changed are counted as "updated
  by the Weather Service since this build", with its update time, and do
  not fail the check (Corey, 19 Dec 2026). When its copy is not newer, a
  change is a real difference: counted as "differ", the values printed,
  and graded as above. The
  12-hour chance of rain is not checked that way: the gridpoint's
  `probabilityOfPrecipitation` comes in periods of its own length (an hour
  to several days), not 12-hour ones.
- **Measured** `measured.json`: a buoy's `extra` gains `pressure` (`value`
  in mb, `unit`, its own `at`), judged by the report's air pressure
  freshness (`fresh_minutes.air_pressure`) and range; NDBC's "MM" is no
  reading, and a buoy whose rows hold none has no `pressure` at all (on 18
  Dec 2026 only Thomas Point Light reported it).

## Virginia (Stage 1: public from 17 Dec 2026)

The owners approved adding the Virginia part of the Chesapeake on
17 Dec 2026. It is built as a separate **group** and went **public** the same
day (`config/groups/va.json`, `public: true`), after both owners approved its
rules (version 0.7-va). Its map files (`site/map/*-va.*`) are kept in git as
Maryland's are; its report, ratings and forecast are built by the scheduled
job after Maryland's.

- **Groups.** A group is one state's water: its own regions, stations,
  places, rules, report and files (`config/groups/<id>.json`, read by
  `src/groups.mjs` and `forecast/groups.py`). Maryland (`md`) is the map as it
  was: its regions and stations stay in `config/stations.json`, read
  unchanged, and its files keep their names. Virginia's files carry `-va`
  (`data/latest-va.json`, `map/places-va.json`, `map/ratings/va/`, ...).
- **Off means off.** A group that is not public writes only under
  `preview/site/` (not kept in git, never published) and is never archived.
  The scheduled job runs Maryland first, exactly as before, then every other
  public group (Virginia). Setting `public: false` again takes a group off
  the page at the next update.
- **Graded on its own.** Each group has its own report and ratings run, so
  Virginia can never move Maryland's cut points, partial caps, Bay median
  temperature or nearest stations. `tests/golden-md.test.mjs` rebuilds seven
  archived Maryland updates and checks every part is unchanged, apart from
  the approved changes, which it checks on their own: D8 and D8b below, and
  each warning headline printed once in the caption (26 Dec 2026).
- **Season by agency.** Each region follows one agency
  (`config/agencies.json`): Maryland DNR for the Maryland Bay, PRFC for the
  Tidal Potomac main stem, VMRC for the Virginia Bay. A calendar period names
  its `agency` (none means Maryland DNR) and covers only that agency's
  regions; with no `regions` it covers every region of that agency, never
  everywhere. The owners enter VMRC and PRFC periods in NVR HQ; the
  automatic read (`src/dnr-season.mjs`) touches Maryland DNR's periods only.
  With nothing entered, Virginia says "Striped bass: check VMRC's current
  rules" with VMRC's link, and shows no striped bass heat. Each agency's
  "checked" stamp is `checked_by_agency: { vmrc: { at, by } }` in the
  calendar (Maryland DNR keeps `checked_at` and `checked_by`).
- **Maryland's one season change (D8).** The Tidal Potomac's striped bass line and
  link name PRFC ("check PRFC's current rules", prfc.us) instead of
  Maryland DNR, on the map, the report, the card and the caption.
- **Rules.** Virginia reads each species file with
  `rules/groups/va/overlay.yaml` laid over it (regions, months, agency and
  links only; every scoring number is Maryland's). It is version `0.7-va`,
  **proposed**: `rules/DRAFT-0.7-virginia.md` lists every change and question
  for Corey and James.
- **No card, caption or post** for Virginia (D13): the map only.
- **Regions list.** A public group's update writes `site/data/regions.json`
  (format `nvr-bay-regions/1`): each public group's name, files, map view
  and regions with their agency. The page builds its chips from it.
  Maryland opens without waiting for it (Maryland's list is built into
  `site/regions.js`); the file only adds the other groups' chips. A group's
  report, places, ratings, chart tiles, names and forecast are fetched only
  once that group is shown, and a link to another group's part of the Bay
  (`#region=york`) skips Maryland's files, preloads included.
- **Marine zones.** A Virginia place takes its Weather Service marine zone,
  and that zone's warnings, by Maryland's rule (in the zone, or the nearest
  within 5 miles). Only a place beyond that says "No Weather Service marine
  zone covers this water, so no marine warnings are issued here."

- **Closed seasons.** Another agency's period may also be `closed` (PRFC
  closes the Potomac main stem from 7 Jul to 20 Aug; VMRC is closed outside
  its seasons): "Striped bass: closed season under PRFC rules.", never rated,
  and no striped bass words in the post that day. Maryland DNR's statuses
  and wording are unchanged.
- **Maryland places in Virginia water (D8b).** Seventeen places on
  Maryland's map are in Virginia water: seven on the Rappahannock and ten
  south of Smith Point near Sunnybank. They stay on Maryland's map, in the
  Tidal Potomac, with everything as before (D7), but follow VMRC for the
  striped bass season only: `place_agency` in `config/groups/md.json` lists
  each with the reason. In the ratings their gate is kept under
  `potomac@vmrc` and the place carries `sa: "potomac@vmrc"`; the page
  should read a place's season from `gate[day].regions[sa || rg]`.
  `places.json` is unchanged.

Building Virginia's files (all into `preview/site/` while it is not public;
needs GDAL, tippecanoe, the Python forecast packages and the network):

    tools/charts-group.sh <work-folder> va           # tiles, places-va.json, marine-zones-va.json,
                                                     # config/exclusions/va-areas.json
    PLACES_ONLY=1 tools/charts-group.sh <work-folder> va   # places and zones only (an edge change)
    node tools/build-water-mask.mjs --group va       # water-va.png, water-fill-va.png, water-va.js
    node src/build-labels.mjs <gnis-folder> --group va     # labels-va.json (USGS GNIS)
    NODE_USE_ENV_PROXY=1 node src/run.mjs --group va --no-archive   # report, ratings, rules, measured.json
    python3 forecast/build.py --group va --out preview/site/map/fc-va --run <update id>
    node tools/preview.mjs                           # preview/site/ = site/ + Virginia, regions.json lists both
    # then serve preview/site/ with a static server that answers range requests

From recorded answers instead of live ones:

    NODE_USE_ENV_PROXY=1 node src/run.mjs --group va --record dir
    node src/run.mjs --group va --replay dir/raw.json --now <the time it printed> --no-archive

The tests run Virginia from copies kept in git, so they never skip on a
fresh checkout: the recorded answers and places of 17 Dec 2026
(`tests/fixtures/va-2026-12-17-raw.json.gz`, `va-places-2026-12-17.json.gz`,
`va-marine-zones-2026-12-17.json.gz`) and the water pictures
(`tests/fixtures/va-water/`). After rebuilding the places, copy them there
and record the answers again, so the predictions match the places.

When a group is made public, the scheduled job runs it after Maryland, each
group on its own: one group's failure is reported and never stops another's
update or Maryland's save and publish. Its forecast falls back to its live
one (`forecast/keep_live.py <folder> --group <id>`) and is checked
(`forecast/check.py <folder> --group <id>`); `pages.yml` rebuilds every
public group's ratings. Its generated forecast folder is in `.gitignore`.

**Known issues, found in Stage 1 and left as they are (Maryland must not
change in this stage):**

- `tools/geo.mjs` `simplify()` keeps only the first and last point of a
  closed ring (they are the same point, so every other point measures as
  on the line). All 52 of Maryland's fishing-ground zones in
  `site/map/places.json` are therefore two-point rings: each zone holds only
  the place it is named after, never the other places inside it (checked
  17 Dec 2026: 52 zones, one place each). Fixing it changes Maryland's
  places and ratings, so it waits for the owners.
- `src/card.mjs` lists each part of the Bay's striped bass line when they
  differ, and does not stop before the footer: with four different lines
  (every day the Tidal Potomac's PRFC line differs from the Maryland DNR
  line, D8) the lines run past 1232 px, over "Not for navigation" and below
  the card's edge. On the recorded 13 Dec answers the last line is drawn at
  1362 to 1400 px on a 1350 px card. The fix is a card layout change.

## The First 1,000 counter

**For now the online number is set by hand** (Corey, 18 Dec 2026, until
next month): `config/spots.json` has `"online_by_hand": 4` (the store's
waiting-list customers who get emails, read on 18 Dec). While that line is
there the store is never read and no key is needed: each Bay report update
writes `site/map/spots.json` as `total - manual - online_by_hand` with a fresh
time, so the number stays on the map. The hourly run is off (its schedule is
removed from `spots.yml`; it still runs when the config changes). To go
back to counting from the store: add the store's key (below), remove the
`online_by_hand` line and put the hourly schedule back. A change to
`online_by_hand` is the owners' own and is applied as it is, never held.

How many of The First 1,000 spots are still open (owners, 18 Dec 2026),
shown in the Hot Map's sign-up panel and beside its join button.

    open = total - manual - online - held, never below 0

- `total` (1,000) and `manual` (the people who signed up by hand, 200 to
  start) are the owners' numbers in `config/spots.json`. It is public: one
  number each, never a name or any detail about a person.
- `online`: customers in the store tagged `waiting list` who are subscribed
  to email, leaving out anyone also tagged `test` (the owners' own test
  sign-ups) or `manual` (a hand sign-up also entered in the store, already in
  `manual`, so nobody is counted twice). Only the customers' ids and tags are
  read, counted in memory and never kept.
- `held`: when an online sign-up unsubscribes or is deleted, the number
  stays where it was; the spot is not handed back (owner, 18 Dec 2026). The
  number goes up only when the owners change `config/spots.json`, or tag a
  sign-up `test` or `manual`. Each change is a line in `spots/log.md`.

Files: `site/map/spots.json` is the page's file and holds only
`{"open": n, "updated": "<Maryland time>"}` (written by the first good count,
never by hand). `spots/state.json` keeps the last counts to compare with;
`spots/log.md` has one line per change. `src/spots.mjs` does the work with
node's own modules only. If `spots/state.json` is lost, the next count
starts from the number the page's file shows and never above it (a log
line says so), so held spots are not handed back; a damaged state file
stops the count until it is fixed or removed by hand.

When it runs: a step in each Bay report update ("Count the open spots in The
First 1,000", `node src/spots.mjs --always`, before the save; a failed count
never stops the update), and `.github/workflows/spots.yml` at 7 minutes past
every hour, which rewrites the page's file only when the number changed or
the file is more than 12 hours old, saves, and starts "Publish page" when
the file changed. If a Bay report update is waiting to start, it leaves the
publish to that update, which publishes the saved file itself (the shared
queue keeps every waiting run, `queue: max`, so this only saves a second
publish); if one is running, "Publish page" waits behind it and then
publishes the saved file. "Publish page" started this way (`from=spots`)
publishes nothing if it cannot keep the live forecast whole: the run shows
as failed and the number waits for the next Bay report update, so a count
never goes out with a broken forecast. The hourly job also runs at once when
`config/spots.json` changes, and can be run by hand from Actions. If the
hourly job saved its files while a Bay report update was running, the
update keeps the hourly job's files in its save (they are the newer ones),
so the two never clash.

Secrets (repository settings, Secrets and variables, Actions), given only to
the counting step: `SHOPIFY_STORE` (the store's `xxx.myshopify.com`
address), `SHOPIFY_CLIENT_ID` and `SHOPIFY_CLIENT_SECRET` (the store's app
with read access to customers only). `SHOPIFY_ADMIN_TOKEN`, if set, is used
instead of the app's id and secret. No key, store address or customer detail
is ever printed, saved or published; the job's log shows counts only.

If the store cannot be read: nothing is written, the last good file stays,
and the step (or the hourly run) shows as failed. The page shows the sign-up
panel with no number when `spots.json` is missing, unreadable or more than
24 hours old.

To change the number of hand sign-ups: on GitHub open `config/spots.json`,
press the pencil, change the number after `"manual"` (whole number, no
commas) and commit. The hourly job runs at once and the map shows the new
number within a few minutes (up to about 45 minutes if a Bay report update
is running at the time).

    node src/spots.mjs            # count now (needs the secrets in the environment)
    node src/spots.mjs --always   # and rewrite the page's file whatever the number
    node src/spots.mjs --reset    # with no spots/state.json: start from the counts alone,
                                  # not from the published number (by hand only)

## Running it

    npm ci
    npm test                       # tests on real recorded answers (also run by checks.yml on every code push
                                   # to main, and by map-browser.yml's seafloor job); with RELIEF_PYTHON set,
                                   # or a .venv-relief, also the seafloor build's Python tests (else only the
                                   # three standard-library files, with the system python3)
    npm run test:forecast          # the forecast program's tests (likewise)
    npm run test:layout            # the page in a real browser (Playwright's Chromium; not run by the checks)
    npm run test:forecast-browser  # the forecast layers on the built site/map/fc (skipped without one; the
                                   # one-layer-at-a-time test uses the saved 19 Dec forecast, clock held)
    npm run test:evening           # the 14 Dec evening, clock held
    npm run test:visual            # nothing in the interface moved, and ?quality=standard draws today's map,
                                   # against tests/visual/ (frozen data, clock held, stand-in imagery)
    npm run test:quality           # the quality tiers and the High tier's picture
    npm run test:water             # the High tier's depth and crisp shoreline
    npm run test:motion            # the High tier's crossfades, first load, camera and sheet
    npm run test:streaks           # the High tier's streaks and wave-arrow fades
    npm run test:wash              # the High tier's forecast colour
    npm run test:heat              # the High tier's gold heat (about 12 minutes)
    npm run test:marks             # the High tier's fading dots, numbers and labels
    npm run test:seafloor          # the High tier's sculpted seafloor, on a test fixture (SEAFLOOR_FIXTURE=site:
                                   # on site/map/seafloor/ itself)
                                   # (map-browser.yml runs test:visual and these eight)
    node tools/visual/measure.mjs --out DIR [--query quality=high]
                                   # screenshots, frame rates and first load on a phone (top of the file)
    node tools/visual/sheet.mjs --out DIR SHOTS [SHOTS2]
                                   # contact sheets of those screenshots, before and after row by row
    node --test tests/fctable.browser.mjs tests/fctable-map.browser.mjs tests/va.browser.mjs
                                   # va's forecast checks need Virginia's forecast first:
                                   # python3 forecast/keep_live.py site/map/fc-va --group va
    node src/run.mjs               # the update that is due (does nothing if archived)
    node src/runs.mjs --due        # which update is due, and whether it is archived
    node src/run.mjs --rebuild-map # the page's ratings from the latest archived update
    node src/buoys.mjs             # fc/measured.json from the latest archived update
    node src/run.mjs --record dir  # only fetch and save the answers
    node src/run.mjs --group va --no-archive   # another group, into preview/site/ while it is not public
    node src/light.mjs --should-run [--now ISO]  # whether a light refresh is due now
    node src/light.mjs --build --site DIR --replay answers.json --now ISO --slot 14:30
                                   # a light refresh into a copy of the site, from recorded answers

A complete local snapshot from recorded answers, as of a given moment,
without touching the archive (writes `site/data/latest.json`,
`site/map/ratings/`, `site/map/rules/` and `site/map/fc/measured.json`):

    node src/run.mjs --replay dir/raw.json --now 2026-12-15T03:20:00Z --no-archive
    git checkout -- site/data      # afterwards: site/data is the job's to write

Without `--no-archive` a replay is archived as the update due at `--now`, so
only do that in a copy of the folder.

Behind a proxy, run Node with `NODE_USE_ENV_PROXY=1`.

The scheduled job is `.github/workflows/bay-report.yml`. `pages.yml`
publishes the page when an owner changes it; it never fetches data or builds
a fresh forecast (that would be newer than the report). It rebuilds the
ratings from the latest update with the current rules and keeps the live
forecast as it is (`forecast/keep_live.py`, which keeps the update id it
found). If an update's forecast build fails, the live forecast is kept the
same way, so its `run` names the earlier update it was built for.

## Sources and credit

Data from NOAA National Ocean Service (CO-OPS), NOAA National Data Buoy
Center, the National Weather Service and the U.S. Geological Survey (USGS
data are provisional and subject to revision). Sunrise, sunset and the moon
are worked out by formula. Links to Maryland DNR are for its own pages; none
of its text is copied here.

Water depth shading and the sculpted seafloor: NOAA Office of Coast Survey,
BlueTopo (National Bathymetric Source). Almost all of it is CC0 1.0 (public
domain); a small share (0.63% of its cells) comes from surveys by Dominion
Energy and by Waterway Surveys & Engineering, Ltd. under CC BY 4.0, and
0.09% from Coast Survey's own surveys with no licence named (U.S. Government
work). The seafloor is lit with Blender, which is the renderer and adds no
data. Relative depth only, from NAVD88, not chart datum, with no depth
numbers. Not for navigation.

Fonts: Unbounded and Inter, under the SIL Open Font License (`fonts/`).
