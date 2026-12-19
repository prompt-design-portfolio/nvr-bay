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

## 15 Dec 2026 (daily check, 7:17 am)

- **Report:** built by a scheduled run at 7:11 am Maryland time (12:11 UTC),
  so no hand start was needed today. That is about two to three and a half
  hours after the morning times it was due (3:35, 4:35 and 5:05 am; 08:35,
  09:35 and 10:05 UTC). GitHub started no run at all between 2:31 am and
  7:11 am.
- **Every Bay report run since midnight Maryland time (actual starts, all
  scheduled, all succeeded):** 12:32 am, 1:57 am, 2:31 am (05:32, 06:57 and
  07:31 UTC) and 7:11 am (12:11 UTC). The three night runs came before
  4:30 am, so they updated only the forecast, as designed. GitHub does not
  say which schedule line each run belongs to, so they cannot be matched to
  the cron times with certainty.
- **Compared with NOAA:** 36 NOAA tides-and-currents values (water
  temperature, wind, pressure, salinity, water level), all the same as the
  source. No mismatches.
- **Not compared by the tool:** the NOAA buoy (NDBC) values; links listed for
  a check by eye.
- **Not reporting:** Patapsco, Susquehanna and Upper Potomac buoys (all
  readings; out for winter); Thomas Point Light water temperature; Lewisetta
  salinity; dissolved oxygen and turbidity at the Annapolis, Gooses Reef and
  Potomac river-mouth buoys. Cambridge water level is back.
- **Pattern so far:** three mornings running, no run started in the 3:35 to
  5:05 am window. Today a late scheduled run caught it at 7:11 am; on 14 Dec
  none came and a hand start was needed.

## 16 Dec 2026 (daily check, 7:17 am)

- **Scheduled runs:** GitHub started none of this morning's three (due
  3:35, 4:35 and 5:05 am Maryland time; 08:35, 09:35 and 10:05 UTC), and
  none by 7:17 am. The job was started by hand at 7:17 am Maryland time
  (12:17 UTC) and succeeded: report built 7:18 am.
- **Every Bay report run since midnight Maryland time (actual starts):**
  12:58 am (05:58 UTC), started by hand from outside this check, before
  4:30 am so forecast only; and 7:17 am (12:17 UTC), started by hand by this
  check. Last night's 10:35 pm run came as three late scheduled starts:
  10:52, 11:29 and 11:43 pm on 15 Dec (03:52, 04:29 and 04:43 UTC).
- **Compared with NOAA:** 36 NOAA tides-and-currents values (water
  temperature, wind, pressure, salinity, water level), all the same as the
  source. No mismatches.
- **Not compared by the tool:** the NOAA buoy (NDBC) values; links listed for
  a check by eye.
- **Not reporting:** Patapsco, Susquehanna and Upper Potomac buoys (all
  readings; out for winter); Thomas Point Light water temperature; Lewisetta
  salinity; dissolved oxygen and turbidity at the Annapolis, Gooses Reef and
  Potomac river-mouth buoys.
- **Pattern so far:** four mornings running, no run started in the 3:35 to
  5:05 am window. Twice a hand start was needed (14 and 16 Dec); once a late
  run came at 7:11 am (15 Dec).

## 17 Dec 2026 (daily check, 7:19 am)

- **Scheduled runs:** GitHub started neither of this morning's two (due
  4:30 and 5:00 am Maryland time; 09:30 and 10:00 UTC) by 7:19 am. Today's
  report was built at 6:54 am by a run started by hand at 6:53 am (11:53
  UTC) from the owners' GitHub account, not by this check, so this check
  did not start one.
- **Every Bay report run since midnight Maryland time (actual starts):**
  12:43 am, 1:38 am and 2:18 am (05:43, 06:38 and 07:18 UTC), all scheduled,
  about five hours late for last night's 7:45 and 8:15 pm slots, all
  succeeded; and 6:53 am (11:53 UTC), started by hand, succeeded. Last
  night's 10:33 pm run (03:33 UTC, 16 Dec) failed in the forecast tests
  ("KeyError: 'places'" in test_frames_and_tables_hold_the_same_values).
  The same tests pass now on main and in the four runs since; the cause was
  not found from the log.
- **Compared with NOAA:** 36 NOAA tides-and-currents values (water
  temperature, wind, pressure, water level), all the same as the source.
  No mismatches.
- **Not compared by the tool:** the NOAA buoy (NDBC) values; links listed for
  a check by eye.
- **Not reporting:** Patapsco, Susquehanna and Upper Potomac buoys (all
  readings; out for winter); Thomas Point Light water temperature; Lewisetta
  salinity; Annapolis buoy waves (new today); dissolved oxygen and turbidity
  at the Annapolis, Gooses Reef and Potomac river-mouth buoys.
- **Pattern so far:** five mornings running, no scheduled run started in the
  early-morning window. Each day the report was built only by a hand start
  or a late run.

## 18 Dec 2026 (daily check, 7:19 am)

- **Scheduled runs:** GitHub started neither of this morning's two (due
  4:30 and 5:00 am Maryland time; 09:30 and 10:00 UTC). A run started by
  hand at 4:31 am (09:31 UTC) from the owners' account failed in the
  forecast tests, so at 7:19 am there was no report for today. This check
  started the job by hand at 7:20 am (12:20 UTC); it succeeded and built the
  report at 7:22 am.
- **Every Bay report run since midnight Maryland time (actual starts):**
  12:10, 12:54 and 1:35 am (05:10, 05:54 and 06:35 UTC), scheduled, about
  four to five hours late for last night's 7:45 and 8:15 pm slots, all
  succeeded; 4:31 am (09:31 UTC), by hand, failed; 7:20 am (12:20 UTC), by
  hand from this check, succeeded. Last night's runs at 7:46 pm and 9:45 pm
  (00:46 and 02:45 UTC) also failed.
- **Why the runs failed, and the fix:** two causes.
  - "KeyError: 'places'" (16 Dec 10:33 pm, 17 Dec 9:45 pm, 18 Dec 4:31 am):
    a fault in the forecast test, not in the program. The forecast writer
    also writes tables/index.json, which holds no places; the test read
    every file in the order the disk listed them and crashed whenever the
    index came first, so it failed only on some runs. Fixed: the test reads
    only the place tables, in a fixed order, and checks the index is there.
    Proven by reading the files with the index first: the old way raises
    the same KeyError; the new test passes.
  - Two Virginia test failures (17 Dec 7:46 pm and 9:45 pm) came while the
    Virginia change was half done; finished at 9:24 pm (02:24 UTC); every
    later run passes them.
- **Compared with NOAA:** 36 NOAA tides-and-currents values (water
  temperature, wind, pressure, water level), all the same as the source.
  No mismatches.
- **Not compared by the tool:** the NOAA buoy (NDBC) values; links listed for
  a check by eye.
- **Not reporting:** Patapsco, Susquehanna and Upper Potomac buoys (all
  readings; out for winter); Thomas Point Light water temperature; Lewisetta
  salinity; dissolved oxygen and turbidity at the Annapolis, Gooses Reef and
  Potomac river-mouth buoys. Annapolis buoy waves are back.
- **Pattern so far:** six mornings running, no scheduled run started in the
  early-morning window.

## 19 Dec 2026 (daily check, 7:19 am)

- **Scheduled runs:** GitHub started neither of this morning's two (due
  4:30 and 5:00 am Maryland time; 09:30 and 10:00 UTC). The report was built
  by a run started by hand from the owners' account at 4:31 am (09:31 UTC),
  which succeeded at 4:31 am. The Claude morning task started the job again
  at 4:38 am (09:38 UTC); it succeeded and changed nothing. This check did
  not need to start it.
- **Every Bay report run since midnight Maryland time (actual starts):**
  12:44 and 1:12 am (05:44 and 06:12 UTC), scheduled, about five hours late
  for last night's 7:45 and 8:15 pm slots, both succeeded; 4:31 am (09:31
  UTC), by hand, succeeded; 4:38 am (09:38 UTC), by hand, succeeded.
- **Compared with NOAA:** 36 NOAA tides-and-currents values (water
  temperature, wind, pressure, water level), all the same as the source.
  No mismatches.
- **Not compared by the tool:** the NOAA buoy (NDBC) values; links listed for
  a check by eye.
- **Not reporting:** Patapsco, Susquehanna and Upper Potomac buoys (all
  readings; out for winter); Thomas Point Light water temperature; Lewisetta
  salinity; dissolved oxygen and turbidity at the Annapolis, Gooses Reef and
  Potomac river-mouth buoys.
- **Internal draft check:** recorded the day and drafted nothing (internal
  only).
- **Pattern so far:** seven mornings running, no scheduled run started in the
  early-morning window.
