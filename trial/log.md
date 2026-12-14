# Silent trial log

Seven mornings, 13 to 19 December 2026, before the first card is drafted
(20 December). Each morning `tools/compare.mjs` asks NOAA CO-OPS again, in
CSV instead of JSON, for the exact reading the report used, and every
mismatch is listed here with its cause and fix. Values are only ever fixed
at the cause, never hidden.

## Before the trial: recorded run of 12 Dec 2026, 11:51 pm

- From the recorded answers in `tests/fixtures/` (72 requests, none failed).
- 32 CO-OPS values compared: 32 identical to the source.
- Not reporting: Thomas Point Light (NDBC) water temperature; five water
  levels flagged "suspect" by NOAA under the Gale Watch (Annapolis,
  Cambridge, Solomons Island, Bishops Head, Dahlgren), shown as not
  reporting by design.
- Noted: Baltimore's water temperature reads 12.8 °F above Tolchester Beach
  and has for a month, with no NOAA flag. Tolchester leads the Upper Bay;
  the difference is shown on the page.

## 13 Dec 2026, 6 am: a mistake in reading NOAA's water level flags (fixed)

This morning six stations' water level showed as "not reporting, marked as
suspect by the source". They were not suspect. For water level NOAA's flags
are O, F, R, L, and the first (O) is a count of one-second samples outside its
3-sigma band, where a 1 is routine; the program had read it as a failure flag.
Now only F (flat), R (rate of change) or L (limits) makes a water level
suspect. Tested on the recorded answers. Today's archive was made before the
fix and is kept as it was (the archive is never rewritten); tomorrow's report
shows the water levels.

## 13 Dec 2026 (daily check, 7:17 am)

- **Scheduled runs:** GitHub started none this morning (the schedule was
  changed at about 12:51 am). The job was started by hand at 5:46 am Maryland
  time (10:46 UTC) and succeeded: report built 5:47 am.
- **Compared with NOAA:** 31 NOAA tides-and-currents values (water
  temperature, wind, pressure, salinity, water level at 9 stations), all the
  same as the source. No mismatches.
- **Not compared by the tool yet:** the NOAA buoy (NDBC) values; checked by
  eye from the station links instead.
- **Not reporting:** Patapsco, Susquehanna and Upper Potomac buoys (out for
  winter); Thomas Point Light water temperature. The six water levels shown
  as "suspect" this morning were the program's own mistake (entry above).

## 14 Dec 2026 (daily check, 7:17 am)

- **Scheduled runs:** GitHub started none of this morning's three (due
  3:35, 4:35 and 5:05 am Maryland time; 08:35, 09:35 and 10:05 UTC), nor the
  10:35 pm run last night (03:35 UTC). The job was started by hand at
  7:17 am Maryland time (12:17 UTC) and succeeded: report built 7:18 am.
- **Every Bay report run since midnight Maryland time (actual starts):** only
  the hand-started one, 7:17 am (12:17:38 UTC). Last night's scheduled
  runs started late: 7:02 pm, 8:16 pm and 8:42 pm on 13 Dec (00:02, 01:16 and
  01:42 UTC), plus one started by hand at 11:01 pm (04:01 UTC).
- **Compared with NOAA:** 35 NOAA tides-and-currents values (water
  temperature, wind, pressure, salinity, water level), all the same as the
  source. No mismatches.
- **Not compared by the tool:** the NOAA buoy (NDBC) values; links listed for
  a check by eye.
- **Not reporting:** Patapsco, Susquehanna and Upper Potomac buoys (all
  readings; out for winter); Thomas Point Light water temperature; Cambridge
  water level; Lewisetta salinity; dissolved oxygen and turbidity at the
  Annapolis, Gooses Reef and Potomac river-mouth buoys.
- **Pattern so far:** two mornings running, GitHub has not started the
  scheduled morning runs at all. The report needs a hand start, or a
  different trigger, until this is understood.
