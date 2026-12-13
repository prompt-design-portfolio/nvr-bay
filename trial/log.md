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
