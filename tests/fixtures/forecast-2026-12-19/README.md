A real Maryland forecast with the sideways table's data (sky cover, the
12-hour chance of rain and the water squares' tables), for browser tests that
need no network. The 14 Dec evening fixture (`../evening-2026-12-14/`) is
left as it was: its forecast is from another moment and has no tables.

Built at 9:28 pm Maryland time on Fri 18 Dec 2026 (`made`
2026-12-19T02:28:35Z) by `python3 forecast/build.py --out site/map/fc`
(no `--run`, so `meta.json` `run` is null), with the buoys from the newest
archived update, 2026-12-18T19:45 (`node src/buoys.mjs --out site/map/fc`).
Sources: NDFD wind, gust, air temperature, sky cover and 12-hour chance of
rain issued 2026-12-19T02:30Z (each layer names its own issue time and the
earlier issue of the hours it does not cover); NWPS Sterling and CBOFS, both
the 2026-12-19T00Z run. `forecast/check.py` agreed with every source and
`forecast/whole.py` called the full build whole.

What is kept, trimmed from the full build (59 table files and 72 water files, each with its index):

- `fc/meta.json`: as built, except `frames` is 12 and each layer's `frames`
  lists only 0 to 11 (Fri 7 pm to Sat 6 am), the frames kept here.
  `table_hours` is whole (75 slots), as the tables are. `water.files` and
  `sizes_kb` describe the full build, not this fixture.
- `fc/wind`, `fc/waves`, `fc/current`, `fc/water`: frames `00.png` to `11.png`.
- `fc/tables/index.json`: only the 50 places in the two tiles kept;
  `fc/tables/5-5.json.gz` (Gooses Reef, `buoy:44062`, and the spots near it)
  and `fc/tables/6-5.json.gz`, whole, gzipped (serve them unzipped as
  `/map/fc/tables/<key>.json`).
- `fc/water/index.json` (`["5-5","6-5"]`) and `fc/water/5-5.json.gz` and
  `fc/water/6-5.json.gz`, whole, gzipped (serve as `/map/fc/water/<key>.json`).
  - 5-5 holds Gooses Reef 44062 (38.556, -76.415; `config/stations.json`):
    its tap card's wind square is `n` `108,102`, waves and Bay model
    `108,104`, the same squares as the buoy's table.
  - 6-5 is open water in the middle Bay: the wind square `135,117`
    (38.29, -76.28) has wind, waves and Bay model, and is 18.0 miles from
    the nearest buoy (44042) and 19.8 from 44062.
- `fc/measured.json.gz`: the buoys at update 2026-12-18T19:45. 44043, 44057
  and 44061 are not reporting; only Thomas Point Light (TPLM2) reports
  pressure (1018.4 mb); the Bay buoys send "MM".

Recorded by Claude (data builder) on 18 Dec 2026, 9:33 pm Maryland time.
