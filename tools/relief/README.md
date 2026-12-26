# tools/relief: the sculpted seafloor build

This folder builds the **seafloor**: NOAA's BlueTopo depths, filled, smoothed,
exaggerated 60 times, lit by one sun in Blender, coloured and cut into map
tiles. The map shows it on the High tier only, under the contour lines and the
forecast colours, with relative depth only and never a depth number. It is not
for navigation.

`prototype/` holds the Stage 1 scripts that made the owners' previews; the map
does not use them. Stage 2 (this build) must match their recommended look,
which the owners approved on 24 Dec 2026: option A with the even shore shadow,
keep 0.55 and floor 0.25.

**State (25 Dec 2026):** the whole Bay is built (build `ccec4552e7b8470c`,
`tools/relief/build.json`) and published in `site/map/seafloor/`:
112,580,880 bytes (112.6 MB) in 12 files, with the 6,530-byte list
`seafloor.json`. A quick pilot of four blocks at the Bay Bridge, run four
times from nothing, first made the same seafloor files each time. The whole
Bay was built twice that day, and the second build is the one published.
The first (build `65d70d7183b579ea`, 120,364,487 bytes in 12 files) showed
dense north-south survey stripes in the lower Bay's deep water, where a
survey without full coverage is interleaved with another (fainter lines
elsewhere are not changed by the new class: the Lower Potomac's, and survey
H13516's at the Bay Bridge, BlueTopo contributor 105748), and its code had
four faults: `verify`'s result lost its build (section 7), the
join did not carry each shard's machines, scene and host changes into
`build.json` (C7, Join), the licence text in each archive left out Coast
Survey's surveys with no licence given (C7, Metadata), and the fixture cap
of 3,000,000 was under the real cut of 3,114,412 bytes (section 7). Each is
in the code the build records, so none could be fixed in that build's
files. Prep gained a second stripe class, for the lines of surveys without
full bathymetric coverage (`prep.stripe.partial`, C2), the four faults were
fixed along with a review's findings on the fix, and the whole Bay was
built again with that code. The second build was rendered in five cloud
sessions and on the joining machine, on two kinds of Intel Xeon processor
(2.10 GHz: z10 rows 388 to 392, 395 to 396, 397 and 399; 2.60 GHz: rows 393
to 394, row 398 and the top file), with no host change, in six shards (z10
rows 388 to 392, 393 to 394, 395 to 396, 397, 398 and 399, section 6
below). Each shard's `run/hosts.json` and `run/verify.json` are kept on the
branches `claude/seafloor-render-1` to `-5`, in
`seafloor-shards-2/rows-A-B/` (the first build's stay in `seafloor-shards/`
on `-1` to `-4`), and row 398's in the joining machine's work folder, not
committed. Each shard's `verify` passed on its own machine (25, 53, 84, 78,
89 and 75 units made again, the same bytes), the 269 blocks two shards both
rendered were the same byte for byte (`shards`), and the joined build's
`verify` passed (47 units, with the three windows agreeing), which
`publish` copied into `build.json`'s `verify` itself. `build.json` names
both machines' processors (`hosts`) and holds the fine level's scene. The
test fixture cut from it, `tests/fixtures/seafloor-2026-12-25/` (12 archives
and its `seafloor.json`, 2,941,681 bytes together, under the cap of
3,500,000, which counts both), is committed, so the browser
tests, in CI too, run on the real cut, not the stub (section 7).

This file holds the **contracts** every part of Stage 2 is written against
(part P0 of the Stage 2 plan), then the **[run guide](#run-guide)** and the
**[owners' settings](#the-owners-settings)** (part P11).

---

## Contracts

Nine parts are built at the same time by people who do not talk to each other.
Everything one part hands another is fixed here, and in code in
[`contract.py`](contract.py), which every Python part imports. Where this file
and `contract.py` disagree, `contract.py` is right and this file is fixed.

### C1. Rules for every part

- **The owners' rules.** High tier only: the Standard tier does not change at
  all (`npm run test:visual` stays green, `tests/visual/` is untouched). No
  change to the layout, controls, colours, fonts, sign-up bar, ratings, rules,
  wording or update schedule. Flat, north-up, no tilt. Gold is the fishing
  heat's alone: no seafloor pixel may have `min(r, g) > b`. The forecast colours
  must still read over the seafloor. "Not for navigation" stays. Relative depth
  only: no depth figure on the map or in the About page's seafloor paragraph,
  and no depth label (a number followed by a unit) in a tile's metadata text
  (C7). The settings in the metadata hold the build's depth stops
  (`colour.ramp_m`, `bundle.depth_max_m`, `prep.quality_levels_m`) as plain
  numbers, never shown. Free sources only: the build stops on a BlueTopo licence
  other than CC0 1.0 or CC BY 4.0 (blank licences: `blank_licence`).
- **No private data**: no contact details, business figures, tokens, keys or
  passwords in any file or commit message.
- **Python** 3.11 from the pinned [`requirements.txt`](requirements.txt), run
  as `python -I`. `-I` leaves the script's folder off `sys.path`, so every
  script starts with
  `sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))` and then
  `import contract as C`. Only the standard library and the pinned packages.
- **Where a part may write.** A step writes only inside the work folder, and
  only its own unit's files (C4). The exceptions: `inputs.py` writes
  `inputs.lock.json` (`lock`) and the cache (`fetch`); `pack.py publish`
  writes `site/map/seafloor/`, `tools/relief/sources.json` and
  `tools/relief/build.json`. A pilot (`--box`) never writes outside the work
  folder.
- **Files are written whole or not at all**: `C.write_bytes`, `C.write_json`
  and `C.save_arrays` write `<path>.part`, flush it to disk and rename it.
- **JSON** is written with `C.json_bytes`: keys sorted, one-space indent, UTF-8,
  a final newline, no NaN. No times in any output (the `done/` records and the
  log may hold seconds).
- **Settings**: a step reads only the keys its `STEPS` entry lists (C6), from
  `ctx.cfg`, which holds only those keys. A part that needs a constant not
  listed here keeps it as a named constant at the top of its own module and
  lists it in its hand-over notes. It does not edit `config.json` or
  `contract.py`: P12 moves such constants into the settings when it wires the
  parts together.
- **Stopping**: raise `C.BuildStop(code, message)` with a code from C10 and a
  plain message that says what to do. Any other exception is a bug.

### C2. Settings (`config.json`)

Every key, its default and what it may be. `C.load_config()` checks the file
against `C.SCHEMA` and `C.validate_config()` (unknown or missing keys stop the
build with exit 2) and drops keys that start with `_` (notes).

**The owners' choices.** Each default is the Stage 1 report's recommendation,
and the owners approved them on 24 Dec 2026 ([the owners' settings](#the-owners-settings),
below). `config.json` records it: `status.owners_confirmed` is true and its
note names the choices (`tests/relief-contract.test.mjs` and
`tests/test_contract.py` hold both). `status` is a runtime key, so the record
changes no tile, manifest or file name, only `build.json`'s `config_sha256`:
commit it before the shards start, so that every shard uses the same
`config.json` (C11). `samples` is 32, not the plan's 16, because the Stage 1
previews the owners judged were rendered at 32.

| Key | Default | Other values | Read by | Cost of a change after a full run |
|---|---|---|---|---|
| `format` | 1 | | all | |
| `status` | `owners_confirmed` true (24 Dec 2026), `note` | | nobody (record) | none |
| `option` | `A`: full colour | `B`: grey shadow and highlight over the chart's water | compose | recompose (B: about 537 MB est., stops at the size cap) |
| `shore` | | | | |
| `shore.mode` | `even`: no land in the render; an even shore shadow is laid on in compose | `step`: the land step is rendered (the plan's "as specified") | render, aux, compose | full re-render |
| `shore.keep` | 0.55 | 0 to 1 (1 = the full even shadow) | compose | recompose |
| `shore.floor` | 0.25: the light left in full shore shadow (sky only) | 0 to 1 | compose | recompose |
| `coverage` | `all`: all charted water | `bay`: the Bay only, cut at the mouth line | compose | recompose (alpha only) |
| `blank_licence` | `ocs_only`: a survey with no licence is accepted only from NOAA's Office of Coast Survey (the whole provider name: `OWN_SURVEYS` in `licence.py`) | `never` (stops today's build: T00813 to T00815) | licence | to `never`: the licence step stops at once. A change that passes runs the licence step and pack again, minutes: coarse and prep keep their keys, which hold only the licence files they read (none for coarse, the contributor table for prep: `KEY_FILES` in `build-relief.py`), and the setting changes only `licences.json` |
| `under_forecast` | 0.35: the seafloor's opacity from the first forecast colour drawn until the forecast goes off or a layer that cannot be drawn this run comes on (C8, `forecastOn`). With no forecast colour, the same number is its opacity under the gold heat at zoom 9 and out, back to 1 by zoom 11 (C8, `heatOn`, `heatZooms`) | 0 to 1 | the map (manifest) | rewrite the manifest, and cut the fixture again |
| `low_zoom` | `render`: z7 to z11 from their own coarse render, as in Stage 1 | `halve`: from the fine render's sums | runner, pyramid | about 1 h |
| `samples` | 32 | any whole number from 1 | render | full re-render (16 saves about 9 h) |
| `grid` | | | | |
| `grid.ref_lat` | 38.1375: one ground cell for the whole box, `4.777314 m x cos(ref_lat)` | | every step that converts metres | everything |
| `relief` | | | | |
| `relief.exag` | 60: heights times 60 | | render, aux, pack (metadata), About | full re-render |
| `relief.plateau_m` | 2: land step height above the water (before `exag`) | | render, aux | full re-render |
| `relief.bank_m` | 12: the land step rises over this width from the shore | | render, aux | full re-render |
| `relief.rim_px` | 2: `even` mode keeps land quads within this many pixels of water | | render | full re-render |
| `relief.rim_mean_px` | 5: the rim sits at the mean depth of the water in this odd window | | render | full re-render |
| `sun` | | | | |
| `sun.azimuth` | 315 (from the north-west; `even` needs exactly 315) | | render, aux | full re-render |
| `sun.elevation` | 32 degrees | | render, aux | full re-render |
| `sun.angle` | 7 degrees (soft shadows) | | render, aux | full re-render |
| `sun.energy` | 3.0 | | render | full re-render |
| `sky` | | | | |
| `sky.colour` | [0.35, 0.5, 0.75] (linear) | | render | full re-render |
| `sky.strength` | 0.3 | | render | full re-render |
| `render` | | | | |
| `render.albedo` | 0.8 | | render | full re-render |
| `render.bounces` | 2 | | render | full re-render |
| `render.denoise` | true (OIDN, RGB + albedo + normal, ACCURATE) | | render | full re-render |
| `render.seed` | 1 | | render | full re-render |
| `render.threads` | 4 (Cycles threads, FIXED). Part of the key: tests on 2 threads never mix with build blocks | | render | full re-render |
| `mesh` | | | | |
| `mesh.feather_px` | 32: each block is rendered 32 px past its core on every side and feathered | | prep (reach), render, finalise | full re-render |
| `mesh.fine_min_px` | 64: the fine mesh reaches at least this far past the block's core (at the low level the prep reach holds it to 62 px south-east: render info `fine_reach_px`) | | prep, render | full re-render |
| `mesh.fine_nw_m` | 600: fine mesh past the block's core to the north and west | | prep, render | full re-render |
| `mesh.fine_se_m` | 240: fine mesh past the block's core to the south and east | | prep, render | full re-render |
| `mesh.ring2_k` | 4: ring 2 is means of 4 x 4 pixels, anchored at global pixel 0 (a power of two) | | prep, render | full re-render |
| `mesh.ring2_nw_m` | 3300: ring 2 out to the north-west | | prep, render | full re-render |
| `mesh.ring2_se_m` | 800: ring 2 out to the south-east | | prep, render | full re-render |
| `prep` | | | | |
| `prep.fill_px` | [2, 4, 8, 16]: gap fills, Gaussian sigma in pixels of the level | | prep | re-prep and re-render |
| `prep.coarse_cell_px` | 16: coarse layer cell, in fine pixels (about 60 m; ring 3's cell) | | coarse, prep, render | everything from coarse on |
| `prep.coarse_fill_px` | [64, 128]: wide fills on the coarse layer, sigma in fine pixels | | coarse | everything from coarse on |
| `prep.quality_levels_m` | [0, 6, 15, 30, 60]: smoothing levels by survey quality | | prep | re-prep and re-render |
| `prep.quality_sigma_min_m` | 25: least smoothing of a sparse survey | | prep | re-prep and re-render |
| `prep.quality_sigma_max_m` | 45: most smoothing of a sparse survey | | prep | re-prep and re-render |
| `prep.quality_sigma_per_uncert` | 0.6: sigma = this x horizontal uncertainty, between the two | | prep | re-prep and re-render |
| `prep.gap_sigma_m` | 40: smoothing where depth was filled | | prep | re-prep and re-render |
| `prep.smap_blur_m` | 30: the smoothing map is blurred this much (no seams between surveys) | | prep | re-prep and re-render |
| `prep.halo_min_px` | 256: least halo read past a window's region; prep refuses less | | prep | none if the output is the same |
| `prep.stripe` | the survey-stripe filter | | | |
| `prep.stripe.min_zoom` | 13: only on levels at least this fine (the low level, 11, has none) | | prep | re-prep and re-render |
| `prep.stripe.sigma_m` | 22: smoothing across the line spacing | | prep | re-prep and re-render |
| `prep.stripe.tau_min_m` | 0.15: least cut | | prep | re-prep and re-render |
| `prep.stripe.tau_max_m` | 0.4: most cut | | prep | re-prep and re-render |
| `prep.stripe.tau_per_mad` | 2.5: cut = this x mean absolute detail, between the two | | prep | re-prep and re-render |
| `prep.stripe.mad_window_m` | 120: window of that mean | | prep | re-prep and re-render |
| `prep.stripe.interleave_window_m` | 60: window that finds interleaved strips | | prep | re-prep and re-render |
| `prep.stripe.interleave_blur_m` | 20: blur of the strip weight | | prep | re-prep and re-render |
| `prep.stripe.interleave_share` | [0.04, 0.08]: [start, width]: weight `clip((min(f, 1 - f) - start) / width, 0, 1)` | | prep | re-prep and re-render |
| `prep.stripe.interleave_density` | [0.01, 0.03]: [start, width] of the edge-density weight | | prep | re-prep and re-render |
| `prep.stripe.measured_cut` | 1: inside interleaved areas, the cut on measured pixels as a share of the cut on interpolated ones. 1 is Stage 1's method (approved): the measured strips' own texture under the cut goes with the stripes, so the area loses about half its fine texture and meets untouched texture at its outline. 0 keeps every measured pixel exactly and leaves more stripe. Figures under the table | 0 to 1 (owners' choice) | prep | re-prep and re-render |
| `prep.stripe.partial` | the second class: surveys without full bathymetric coverage (`bathy_coverage` 0, not the fills `prep.interpolated()` matches: NOAA's ids ending `.interpolated` or `.filled`) interleaved with another survey, found by the same detector (`interleave_*` above). Today it also holds 32 fills by other providers named with an underscore (ids ending `_interp_1of1`, `_interp_1of2`, `_interp_2of2`, `_interp_2of3`, `_interp_3of3`, `_1of1_interp` or `_1of1_interpolated`), which `prep.interpolated()` does not match (section 7, For the next rebuild). Their flats and ramps between the other survey's swaths are a few centimetres; raised 60 times they shade as stripes (the lower Bay's deep water). It runs after the first class, on its output; where none are interleaved every value stays exactly as the first class left it | | | |
| `prep.stripe.partial.sigma_m` | 40: smoothing across those lines' spacing (about 70 m in the lower Bay) | | prep | re-prep and re-render |
| `prep.stripe.partial.tau_m` | 0.07: a fixed cut, just above the stripes' height: detail under it goes, real relief over it keeps almost all its height (a 0.3 m edge keeps 0.28 m). 0 turns the class off. Chosen on the lower Bay and checked on the Bay Bridge (25 Dec 2026): a cut that follows the relief, as the first class's does, rose to 0.4 m on the Bay mouth's ridges and rounded their edges | 0 (off) or more | prep | re-prep and re-render |
| `colour` | | | | |
| `colour.ramp_m` | [0, 1.5, 3.5, 7, 12, 20, 30, 45]: depth stops, metres | | compose | recompose |
| `colour.ramp_hex` | Stage 1's blues, `#5fa6c4` to `#06152a` (sRGB, lower case) | | compose | recompose |
| `colour.shoulder` | 0.6: option A's soft shoulder in linear light, so lit slopes never clip | | compose | recompose |
| `colour.b_shadow` | 0.85: option B's shadow strength | | compose | recompose |
| `colour.b_highlight` | 0.55: option B's highlight strength | | compose | recompose |
| `bundle` | the kept 8-bit pictures of each block (C5.11) | | | |
| `bundle.shade_max` | 2.0: shade above this is clipped (the clipped share is recorded) | | finalise, compose | re-render (bundles are made from lights, which are deleted) |
| `bundle.shade_gamma` | 2.2: code `q = round(255 (S / shade_max)^(1/gamma))` | | finalise, compose | re-render |
| `bundle.depth_max_m` | 60: the depth index runs to here on a square-root scale; at least the last ramp stop | | aux, compose | re-aux and recompose |
| `webp` | map tiles | | | |
| `webp.quality` | 85 | 0 to 100 | compose, pyramid | recompose |
| `webp.alpha_quality` | 100: the shoreline (alpha) is lossless and checked | must be 100 | compose, pyramid | |
| `webp.method` | 6 | 0 to 6 | compose, pyramid | recompose |
| `webp.exact` | false: colour under alpha 0 may change | | compose, pyramid | recompose |
| `pack` | | | | |
| `pack.bands` | `auto`: pack z10 rows up to `band_target_bytes`, print the list to pin here | a list of [first, last] z10 rows, touching, north to south | pack | repack |
| `pack.band_target_bytes` | 40000000 | | pack | repack |
| `pack.file_cap_bytes` | 45000000: no file this big or bigger (GitHub warns at 50 MB) | under 50000000 | pack | |
| `pack.total_cap_bytes` | 200000000: all files together | | pack | |
| `guards` | stop cleanly before the machine runs out (exit 74) | | | |
| `guards.min_free_gb` | 1.5: free disk on the work folder's disk | | runner | none |
| `guards.min_mem_available_gb` | 4.0: MemAvailable before a unit starts | | runner | none |
| `guards.max_rss_gb` | 10.0: a worker's peak memory (VmHWM) | | runner | none |
| `gates` | checks that stop the build (exit 1) | | | |
| `gates.seam_p999_de` | null: record only. A number: pack (and the join) stops before writing any file when the highest p99.9 over the pairs of neighbouring blocks passes it, naming the worst pair (`pack.check_seams`); a block with no seam figures stops it too | a number (CIEDE2000) | pack, join | pack again |
| `gates.seam_max_de` | null: record only. A number: the same, for the highest maximum | a number | pack, join | pack again |
| `gates.legibility_min_de` | 8.4: forecast steps stay this far apart over the seafloor | | the colour test | none |
| `verify` | what `verify` recomputes | | | |
| `verify.prep_windows` | 3 | | verify | none |
| `verify.render_windows` | 2 | | verify | none |
| `verify.max_blocks` | 72 | | verify | none |
| `verify.probe_blocks` | 3: blocks re-rendered first on a new machine | | runner | none |

**`prep.stripe.measured_cut`, measured on 2048-px centres of two real
windows** (detail under 22 m; "stripe left" is the power left along each
256-px block's stripe direction; texture is the rms 40 to 160 px inside the
interleaved area's edge, against 120 and 53 mm outside it and 94 and 51 mm
there before the step; each cell is Bay Bridge / Tangier):

| `measured_cut` | Stripe left | Texture inside, mm | Detail over 0.5 m kept |
|---|---|---|---|
| 1 (default, Stage 1) | 0.14 / 0.05 | 46 / 26 | 0.74 / 0.71 |
| 0.5 | 0.34 / 0.08 | 65 / 34 | 0.94 / 0.94 |
| 0 | 0.75 / 0.62 | 86 / 47 | 1.00 / 1.02 |

Whatever the value, the step works only where interpolated strips are
interleaved with measured ones (about 30% and 40% of the water in these two
centres, 5 to 12% in three others). Straight swath lines inside modern
full-coverage surveys, most of the deep water, are left as they are.

`status`, `under_forecast`, `guards`, `gates` and `verify` (`C.RUNTIME_KEYS`)
do not change a tile: they are left out of the manifest's `settings` and of
the files' metadata, so changing them makes no new file names.

**The seam gates are not set yet.** The Bay Bridge pilot finalised 5 blocks
with 4 pairs of neighbours (p99.9 at most 6.76, maximum 8.21 CIEDE2000):
too few pairs to set a limit for 2,093 blocks, whose highest figures can
only be higher. Both whole builds of 25 Dec 2026 were joined with them unset
(record only). The published build's `build.json` (`checks.seams`) gives
3,807 pairs over 2,151 blocks, p99.9 at most 6.7599 and maximum 9.7207
CIEDE2000, the same as the first build's. The owners chose (26 Dec 2026)
7 for `gates.seam_p999_de` and 10 for `gates.seam_max_de`, to be set at the
next build: set now, they would change `config.json` and so its
`config_sha256` in the published `build.json` (For the next rebuild,
section 7). A gate set too low stops only pack or the join, never the
render: raise it and pack again.

### C3. The grid

One global Web Mercator grid of 512-pixel tiles. All positions are **global
pixels of a level**: pixel (row, col) of zoom `pz` covers Mercator
`x = -W/2 + col * W / 2^pz / 512` and down from `y = W/2 - row * ...`,
`W = 2 pi 6378137`. Row 0 is north. Arrays are indexed `[row, col]`.

| Level | `pz` | Mercator pixel | Ground cell (`C.cell_m`) | Water tile (`zt`, 2048 px) | Block (`zb`, 1024 px) | Window (`zw`, 4096 px) | Reach NW, SE | Region |
|---|---|---|---|---|---|---|---|---|
| `fine` | 14 | 4.777 m | 3.7575058 m | z12 | z13 | z11 | 896, 256 | 5248 |
| `low` | 11 | 38.22 m | 30.060046 m | z9 | z10 | z8 | 128, 64 | 4288 |

- The **box** is the lock's `box` (today `[-77.4749999, 36.6, -75.3, 39.675]`,
  the charts' box from `tools/depth/build-depth.py chart_box`). Tiles over it:
  `C.box_tiles(box, z)` = `(x0, y0, x1, y1)`, ends excluded (z14: x from 4666
  up to 4766, y from 6221 up to 6400; z10 rows 388 to 399 inclusive).
- A **block** is a tile at `zb`; its **camera** is its core plus
  `mesh.feather_px` (32) on every side: 1088 x 1088 (`C.block_camera`).
- A **window** is a tile at `zw`: 4 x 4 blocks. Its **region** is the core
  plus the reach (`C.reach_px`: the furthest any block of the window's mesh
  reaches past the core, rounded up to a multiple of 64): `C.window_region`.
  Every window has the same shape, and every region starts on a multiple of 64.
- The **halo** is what prep reads past the region (its own filter reaches,
  rounded up to 64, at least `prep.halo_min_px`). It is prep's alone.
- A pixel is **water for the mesh and the shore shadow** when its count is
  at least 8 (`C.WATER_HALF`: half or more, as in Stage 1); its alpha comes
  from the count itself.
- **Wet** means at least one pixel with water count above 0 in the core.
  Only wet blocks are rendered and only wet windows are prepped and composed.
  Over today's charts that is 2,093 wet z13 blocks in 192 wet z11 windows.
  (Stage 1's 2,004 and 183 counted only where depth.pmtiles draws, which
  leaves out the shore and narrow creeks; every one of those is wet here.)
- `C.z10_row(z, y)` = `y >> (z - 10)`: every tile from z12 to z14 lies in one
  z10 row, which is how bands are cut.
- The low level is the fine level 8 x 8 times coarser; every low quantity is
  made from fine ones on fixed pixel offsets (C5.3).
- Coverage cells are low-level pixels (8 x 8 fine pixels, about 30 m):
  `C.coverage_index(level, g)`.

### C4. The work folder

`--work` (default `~/nvr-relief-work`), outside the repository. Paths below
are relative to it; `C.<name>_path(...)` gives each. `<level>` is `fine` or
`low`; `<z>-<x>-<y>` is the unit's tile.

| Path | What | Written by (part) | Kept |
|---|---|---|---|
| `inputs/licences.json`, `inputs/contributors.json` | the licence tally and the contributor table (C5.2) | licence (P4) | yes |
| `water/<level>/<zt>-<x>-<y>.npz` | water count and DRVAL1 (C5.3) | water (P5) | yes |
| `grid/<level>.json` | wet water tiles, windows and blocks (C5.4) | grid (P5) | yes |
| `coverage/bay.npz` | the Bay's cells (C5.5) | coverage (P5) | yes |
| `coarse/coarse.npz` | the coarse layer (C5.6) | coarse (P5) | yes |
| `prep/<level>/<zw>-<x>-<y>.npz` | a window's depth and water over its region (C5.7) | prep (P6) | until its blocks are rendered and aux'd |
| `scene/<level>.json` | flat light, L_max, ring 3 (C5.8) | scene (P7) | yes |
| `tmp/heights/<level>/<zb>-<x>-<y>.npz` | a block's meshes (C5.9) | render (P7) | no |
| `light/<level>/<zb>-<x>-<y>.npz` | a block's light (C5.10) | render (P7) | until it and its neighbours are finalised |
| `bundle/<level>/<zb>-<x>-<y>.shade.webp` | the block's shade (C5.11) | finalise (P8) | yes: a look change is a recompose |
| `bundle/<level>/<zb>-<x>-<y>.aux.webp` | the block's depth index, water, shore visibility (C5.11) | aux (P8) | yes |
| `sums/<level>/<zw>-<x>-<y>.npz` | the window's tile at `zw` as integer sums (C5.12) | compose (P8) | yes |
| `tiles/<z>/<x>/<y>.webp` | map tiles (C5.13) | compose, pyramid (P8) | yes |
| `out/seafloor/`, `out/sources.json`, `out/build.json` | the staged archives, manifest and records (C7) | pack (P9) | yes |
| `done/<step>/<unit>.json` | one record per finished unit (C5.14) | runner (P10) | yes |
| `run/hosts.json`, `run/verify.json`, `run/pilot.json`, `run/shard.json`, `run/last.json`, `run/runner.lock` | machines seen (and `host_change`), verify results, pilot box, a shard's rows and edge renders, how the last build ended, one runner at a time | runner (P10) | yes |
| `log/build.log` | the log | runner (P10) | yes |
| `tmp/` | scratch (Blender files, `.part` files); emptied at every start | anyone | no |
| `STOP` | an operator's request to stop after the unit in hand | the operator | removed at start |

The BlueTopo cache (`--cache`, default `~/nvr-depth-cache`, shared with
`tools/depth`) is flat: `<cache>/<GeoTIFF file name>` and
`<cache>/<GeoTIFF file name>.aux.xml`, plus the tile scheme `.gpkg`.

### C5. Files between steps

Units: metres positive down for depth; linear light; sRGB 0 to 255 for
colours. `origin` is always `int64 [row, col]`: the global level pixel of the
array's `[0, 0]`. Every `.npz` is written with `C.save_arrays` and read with
`C.load_arrays`; it holds exactly the arrays listed, no others, no pickles.

#### C5.1 `tools/relief/inputs.lock.json` (P4 writes with `lock`; everyone reads)

```json
{
 "format": 1,
 "box": [-77.4749999, 36.6, -75.3, 39.675],
 "scheme": {"name": "BlueTopo_Tile_Scheme_<date>.gpkg", "sha256": "<64 hex>"},
 "charts": {"site/map/bay.pmtiles": "<64 hex>", "site/map/bay-va.pmtiles": "<64 hex>"},
 "tiles": [
  {"tile": "BF2HW2LN", "file": "BlueTopo_BF2HW2LN_20261029.tiff", "tiff_sha256": "<64 hex>",
   "rat_sha256": "<64 hex>", "delivered": "<scheme's Delivered_Date>", "resolution": "8m",
   "utm": "18", "bbox": [w, s, e, n], "tiff_url": "<GeoTIFF_Link>", "rat_url": "<RAT_Link>"}
 ]
}
```

`tiles` is sorted by `tile`; that is the **lock order** (the mosaic's first
valid value wins in it). Only `lock` asks NOAA for the newest scheme.

#### C5.2 `inputs/licences.json` and `inputs/contributors.json` (P4)

`licences.json`: `{"format": 1, "blank_licence": "<setting>", "tiles": <n>,
"licences": [...]}` where `licences` is exactly what
`tools/depth/build-depth.py licences(tifs)` returns for the lock's files (the
shape of `tools/depth/sources.json`: `licence`, `share_of_cells`, `providers`
of `{provider, surveys}`).

`contributors.json`: `{"format": 1, "contributors": {"<id>": {<RAT field>:
"<text>", ...}}}`: every contributor id of every tile's RAT, with every RAT
field except `value` and `count`, as the text the RAT holds. Prep reads
`coverage`, `bathy_coverage`, `source_survey_id` and
`horizontal_uncert_fixed` from it. Licence stops the build if one id differs
between two tiles; prep stops it if band 3 holds an id with no row.

#### C5.3 `water/<level>/<zt>-<x>-<y>.npz` (P5)

| Array | dtype | Shape | Meaning |
|---|---|---|---|
| `count` | uint8 | 2048 x 2048 | chart water per pixel, 0 to 16 (`C.COUNT_MAX`): sub-pixels of a 4 x 4 grid inside the water rule `(d5 \| (d4 & ~cov5)) & ~(l5 \| (l4 & ~cov5))` of `bd.chart_shapes`, as `shore.pmtiles` draws it |
| `drval1` | float32 | 2048 x 2048 | the chart's DRVAL1 (m) at the pixel centre, `where(cov5, band5, band4)`; NaN where no depth area |
| `origin` | int64 | (2,) | `[y * 2048, x * 2048]` |

- Fine (z12): computed from the charts. A dry tile (all 0) writes **no file**.
- Low (z9): made from the 8 x 8 fine pixels under each low pixel:
  `count = (sum of the 64 fine counts + 32) // 64`,
  `drval1 = fine_drval1[4::8, 4::8]`. A missing fine tile counts as count 0,
  DRVAL1 NaN.
- Outside the box's water tiles everything is count 0 (land).

#### C5.4 `grid/<level>.json` (P5)

```json
{"format": 1, "level": "fine", "pz": 14, "cell_m": 3.7575057894309207,
 "box": [w, s, e, n],
 "water": [[12, x, y], ...], "windows": [[11, x, y], ...], "blocks": [[13, x, y], ...],
 "tiles": {"14": n, "13": n, "12": n, "11": n}}
```

Lists hold the wet ones only, sorted north to south then west to east
(`(y, x)`). `tiles` counts wet tiles at `pz`, `pz - 1`, `pz - 2`, `pz - 3`.

#### C5.5 `coverage/bay.npz` (P5)

`keep` uint8 0 or 1 over the z8 tiles that cover the box (so every window
core of both levels is inside it), at low-level pixels (one cell = 8 x 8 fine
pixels), `origin` int64 (2,) in low-level pixels. 1 = Bay water: the
mouth-line wall, the seed flood and the Atlantic-leak stop of
`tools/build-water-mask.mjs`; under `coverage: bay` the step stops the build
if the Bay reaches the Atlantic (or there is no mouth line or no water at the
seed); under `all` it records that in its info. Always made (it is cheap);
only `coverage: bay` uses it. A fine
pixel `(r, c)` takes `keep[(r >> 3) - origin[0], (c >> 3) - origin[1]]`.

#### C5.6 `coarse/coarse.npz` (P5)

BlueTopo averaged into cells of `prep.coarse_cell_px` (16) fine pixels,
anchored at global fine pixel 0, over the box.

| Array | dtype | Shape (today's box) | Meaning |
|---|---|---|---|
| `depth` | float32 | 5728 x 3200 | mean BlueTopo depth (m, down, clipped at 0) of the cell's surveyed water pixels; NaN if none |
| `filled` | float32 | same | `depth`, its wet NaN cells filled by the wide fills (`prep.coarse_fill_px`, in fine pixels); NaN where still nothing |
| `water` | uint16 | same | sum of the fine `count` in the cell (0 to 4096) |
| `origin` | int64 | (2,) | first cell's global **fine** pixel (multiples of 16) |
| `cell` | int64 | (1,) | 16 (`C.save_arrays` stores a single number as shape (1,); read it with `int(a['cell'][0])`, not `int(a['cell'])`, which numpy deprecates) |

A cell is wet when `water > 0`. Sums are explicit, in a fixed order, so the
layer is bit-identical every run.

#### C5.7 `prep/<level>/<zw>-<x>-<y>.npz` (P6)

| Array | dtype | Shape | Meaning |
|---|---|---|---|
| `depth` | float32 | S x S | the depth the render uses (m, down, at least 0): survey, filled, smoothed by survey quality, stripes cut; finite wherever `count > 0`, NaN where `count == 0` |
| `count` | uint8 | S x S | the water count (C5.3) over the region |
| `origin` | int64 | (2,) | `C.window_region(...)[:2]` |
| `halo` | int64 | () | the halo used (pixels) |

`S` = 5248 (fine) or 4288 (low). Fills, in order: `prep.fill_px` sigmas,
then the coarse layer's `filled`, then DRVAL1. Never 0 m in place of a missing
depth: a water pixel still without one stops the build (exit 1) with its
position. No stripe filter below `prep.stripe.min_zoom`, and above it only
where NOAA's interpolated strips (`.interpolated`, `.filled`) are interleaved
with measured ones and, the second class (`prep.stripe.partial`), where
surveys without full bathymetric coverage are interleaved with another
survey.

`prep.windows_agree(ctx, level, z, x, y)` (for `verify`) preps the window
with its halo and with twice the halo, and the next window east (west if that
one stops), and returns `{"agree": true or false, ...}` with what it
compared; it writes nothing.

**Every pixel of the region, not only the core, depends on its global position
alone**: two windows that both cover a pixel give it the same value, bit for
bit. That is what makes neighbouring blocks agree.

#### C5.8 `scene/<level>.json` (P7)

```json
{"format": 1, "level": "fine", "cell_m": 3.7575057894309207,
 "flat_rgb": [r, g, b], "deepest_m": d, "l_max_m": l, "ring3_px": n}
```

- `flat_rgb`: mean light of a flat, unshadowed floor rendered with the same
  settings (one render per level).
- `deepest_m`: deepest `filled` value of the coarse layer over wet cells.
- `l_max_m` = `(relief.plateau_m + deepest_m) x relief.exag /
  tan(sun.elevation - sun.angle / 2)`: how far a shadow can reach.
- `ring3_px`: ring 3's reach past the camera to the north-west, level pixels,
  `ceil(l_max_m / cell_m)` rounded up to a coarse cell in level pixels.

#### C5.9 `tmp/heights/<level>/<zb>-<x>-<y>.npz` (P7 only)

What `heights.py` hands the Blender process, deleted after the render. Three
meshes, each a height field: `fine`, `ring2`, `ring3`. For each `<m>`:
`<m>` float32 heights (m, up, already times `relief.exag`), `<m>_drop` bool
(H-1, W-1) quads left out, `<m>_at` float64 (2,) where vertex [0, 0] sits in
camera pixel units from the camera's top-left corner (camera pixel (i, j) has
its centre at (i + 0.5, j + 0.5)), `<m>_step` float64 () pixels between
vertices (1, `mesh.ring2_k`, `prep.coarse_cell_px / scale`). Plus `camera`
int64 (2,) = [1088, 1088] and `cell_m` float64 (). Water is `-depth x exag`; in
`even` mode land quads further than `relief.rim_px` from water are dropped and
the rim sits at the mean water depth in `relief.rim_mean_px`; in `step` mode
land is the plateau rising over `relief.bank_m` (the prototype's `heights`).
Ring 2 means are anchored at global pixel 0; ring 3 uses the coarse layer.

#### C5.10 `light/<level>/<zb>-<x>-<y>.npz` (P7)

| Array | dtype | Shape | Meaning |
|---|---|---|---|
| `light` | float16 | 1088 x 1088 x 3 | Cycles' denoised Combined pass, linear RGB, row 0 north |
| `origin` | int64 | (2,) | `C.block_camera(...)[:2]`: the core's corner minus 32 |

Blender: one process per block, CPU, `render.seed`, no animated seed, no
adaptive sampling, threads FIXED at `render.threads`, BOX filter 1.0, OIDN at
ACCURATE with RGB, albedo and normal, 32-bit EXR read back with OpenEXR.

#### C5.11 The bundle (P8): `shade.webp` and `aux.webp`

Two lossless RGB WebP pictures of a block's 1024 x 1024 **core**
(`C.encode_lossless`, `exact` on), row 0 north. Each channel is an 8-bit code
on a fixed curve: encode with `C.shade_encode`, `C.depth_encode`,
`C.vis_encode`; decode with the `_decode` twins. They compare against
thresholds made with Python's `math`, so every machine gives the same codes.

| File | Channel | Holds | Code |
|---|---|---|---|
| `shade.webp` | R, G, B | shade `S = feathered light / flat_rgb`, per channel (1 = flat and unshadowed) | `round(255 (min(S, shade_max) / shade_max)^(1/shade_gamma))`; 0 where `count == 0` |
| `aux.webp` | R | depth index of the prep depth | `round(255 sqrt(min(d, depth_max_m) / depth_max_m))`; 0 on land |
| | G | water count | 0 to 16, as is |
| | B | shore visibility `vis` (0 to 1): share of the sun's disc a point on the water surface sees past the land step (the prototype's `even_shore_shadow`, sun from 315 along exact diagonals) | `round(255 vis)`; 255 in `step` mode; 0 on land |

**Feather** (finalise): `light = sum(w_b x light_b) / sum(w_b)` over the
block and its rendered neighbours, summed in float32 in block-id order (`(y,
x)`), with `w = clip(1 - d / (feather_px + 1), 0, 1)` and `d` the distance in
pixels outside block b's core (`max` of the row and column distances).
The result must not depend on the order blocks finished.

#### C5.12 `sums/<level>/<zw>-<x>-<y>.npz` (P8)

The window's own tile at `zw` (one 512 x 512 tile) as exact integer sums:
`sp` int64 512 x 512 x 3 = sum of `colour x alpha` per channel, `sa` int64
512 x 512 = sum of `alpha`, `n` int64 () = 64 (level pixels per tile pixel).
Lower zooms add 2 x 2 sums (`C.halve_sums`); a tile is `C.sums_to_rgba(sp,
sa, n)`: colour `round(sp / sa)`, alpha `round(sa / n)`, halves up. A missing
window counts as zeros.

#### C5.13 Map tiles `tiles/<z>/<x>/<y>.webp` (P8)

512 x 512 RGBA WebP (`C.encode_tile(rgba, cfg['webp'])`). **A tile with no
pixel above alpha 0 is not written**; the map answers it with the empty tile.
A compose or pyramid unit deletes any tile in its footprint it no longer
writes.

- Window compose at the fine level writes z14, z13, z12; at the low level
  z11, z10, z9. Its `pz` tiles come from the bundle; every lower zoom from the
  integer pyramid of the `pz` RGBA (never from decoded WebP).
- Pyramid writes from the sums: `low_zoom: render`: z8 and z7 from the low
  windows; `halve`: z11 to z7 from the fine windows.
- Alpha at `pz` = `C.alpha_from_count(count, keep)` (`round(255 count / 16)`,
  times the coverage cell under `coverage: bay`).
- **Option A**: `base = srgb_to_lin(ramp(depth))` from `colour.ramp_m` and
  `colour.ramp_hex`; `f = 1 - keep (1 - vis)(1 - floor)` (`f = 1` in `step`
  mode); `lin = base x S x f`, then the soft shoulder above
  `colour.shoulder`: `s + (1 - s)(1 - exp(-(lin - s) / (1 - s)))`; then
  `lin_to_srgb`, rounded.
- **Option B**: `L = sum(S x [0.2126, 0.7152, 0.0722])`; shadow alpha
  `clip(1 - L f, 0, 1) x b_shadow`, black, or highlight alpha
  `clip(L f - 1, 0, 1) x b_highlight`, white, each times the water alpha.
- Every curve (sRGB, ramp, shoulder, exp) is a lookup table built with
  Python's `math` and applied by indexing or `np.interp`; their SHA-256 goes in
  the unit's `info`.
- **Hard checks on every tile, read back from its WebP**: option A no pixel
  with alpha above 0 has `min(r, g) > b` (no gold); option B `r = g = b`; the
  alpha equals the expected bytes exactly. Any failure stops the build (exit 1).
  One mend comes first, for gold the encoder made (a tile gold before encoding
  always stops): lossy WebP keeps one colour sample per 2 x 2 pixels, so
  near-black beside a lit floor can read back gold (the Bay Bridge piers'
  shadows: `[1, 6, 15]` read back as `[6, 6, 4]`). The 2 x 2 blocks that read
  back gold are lifted towards blue (`b` up by `compose.GOLD_LIFT`, 8, or `r`
  and `g` down by it where `b` is near 255) and the tile is encoded again, at
  most `compose.GOLD_ROUNDS` (12) times; the count is the unit's
  `info.gold_lifted_px`. Alpha and grey faults are never mended.

#### C5.14 `done/<step>/<unit>.json` (P10 writes)

```json
{"format": 1, "step": "render", "unit": "fine/13-2333-3110", "key": "<64 hex>",
 "outputs": {"light/fine/13-2333-3110.npz": "<64 hex>"}, "info": {...},
 "host": "<16 hex>", "seconds": 26.4}
```

`outputs` maps each file the unit wrote to its hash: `C.arrays_sha256` for an
`.npz` (the arrays, never the file), `sha256` of the bytes for anything else.
`key` is the SHA-256 of `C.canonical_json` of: the step, the unit, the
settings it reads (`C.config_subset`), `C.code_sha256(step)` (the step's own
files and `C.CONTRACT_VERSION`, which is raised whenever a rule in
`contract.py` changes output bytes), the lock's
SHA-256 (steps marked `lock` in `C.STEPS`: they read BlueTopo or the charts),
and the `outputs` of every unit in `C.unit_needs(...)`. So a redone unit that gives the same bytes does
not make its dependants run again. Two needs count only the files the step
reads (`KEY_FILES` in `build-relief.py`): coarse reads none of the licence
step's files, and prep only its contributor table (`contributors.json`), so a
`blank_licence` change that passes, which rewrites only `licences.json`,
runs the licence step and pack again and nothing else.

### C6. Steps, units and their functions

`C.STEPS` is the table the runner schedules from; `C.units(...)` lists a
step's units and `C.unit_needs(...)` what each reads. A step function gets a
`C.Context` made by `C.step_context(ctx, step)` (`work`, `cache`, `cfg`
holding only the keys it reads, `lock`, `box`, `rows`, `offline`, `repo`,
`log`; `ctx.path(rel)` is a path in the work folder; the wet lists come from
`C.load_grid(ctx.work, level)`) and returns
`{"outputs": {path: hash}, "info": {...}}` (JSON-able, no times). It writes
only the paths it returns, inside its own unit's footprint, and finishes in
one process under 2.5 GB except prep (about 2.7 GB est., watched by
`guards.max_rss_gb`).

| Step | Part | Function | Units | Reads | Writes |
|---|---|---|---|---|---|
| `licence` | P4 | `licence.gate(ctx)` | `all` | the lock's RATs in the cache | `inputs/licences.json`, `inputs/contributors.json` |
| `water` | P5 | `water.water_tile(ctx, level, z, x, y)` | every water tile over the box, fine then low | charts (fine), fine water (low) | `water/...` (nothing if dry) |
| `grid` | P5 | `water.grid(ctx, level)` | `fine`, `low` | water | `grid/<level>.json` |
| `coverage` | P5 | `water.coverage(ctx)` | `all` | fine water | `coverage/bay.npz` |
| `coarse` | P5 | `water.coarse(ctx)` | `all` | BlueTopo, fine water | `coarse/coarse.npz` |
| `prep` | P6 | `prep.prep_window(ctx, level, z, x, y)` | wet windows | BlueTopo, contributors, water, coarse | `prep/...` |
| `scene` | P7 | `render_block.scene(ctx, level)` | levels | coarse | `scene/<level>.json` |
| `render` | P7 | `render_block.render_block(ctx, level, z, x, y)` | wet blocks | prep, coarse, scene | `light/...` |
| `aux` | P8 | `compose.block_aux(ctx, level, z, x, y)` | wet blocks | prep | `bundle/....aux.webp` |
| `finalise` | P8 | `compose.finalise_block(ctx, level, z, x, y)` | wet blocks | lights of the block and its wet neighbours, scene | `bundle/....shade.webp` |
| `compose` | P8 | `compose.compose_window(ctx, level, z, x, y)` | wet windows | the 16 blocks' bundles, coverage (a local pilot: only the blocks that meet `ctx.box`) | tiles at `pz` to `pz - 2`, `sums/...` |
| `pyramid` | P8 | `compose.pyramid(ctx)` | `all` | sums | tiles from `zw` down to 7 |
| `pack` | P9 | `pack.pack(ctx)` | `all` | tiles, done records | `out/...` |

Levels are `fine`, plus `low` when `low_zoom` is `render`
(`C.build_levels`). `level` is passed as its name. `info` carries what
`build.json` needs: the licence tally, `l_max_m` and how many blocks reach past
ring 2 (render), the shade clip share and seam figures (finalise: CIEDE2000
p99.9 and maximum over the band each block shares with its east and south
neighbours), the darkest and lightest colours at alpha 255 and the LUT hashes
(compose), the halo and VmHWM (prep). `pack.publish(ctx)` is not a unit: the
runner calls it for `publish`.

Running in parallel is allowed only for units of one step that do not need
each other; results are taken in the order the units are listed, never in the
order they finish.

### C7. Pack, the manifest and the records (P9)

**Archives.** PMTiles v3: tile type WebP (4), tile compression none (1),
clustered, tiles in tileid order, written with the pinned `pmtiles` Writer.
`top` holds z7 to z11. Bands `b1..bN` hold z12 to z14 of fixed, touching
ranges of z10 rows, north to south (`pack.bands`). A band of
`pack.file_cap_bytes` or more is split at a row boundary under `auto` and
stops the build when the rows are pinned; a total over `pack.total_cap_bytes`
stops it. Every tile is read back and compared by SHA-256. The name is
`<part>-<first 8 hex of the file's SHA-256>.pmtiles` (`C.file_name`), so an
unchanged band keeps its bytes and its name.

**Metadata** of every archive, built in sorted key order (the Writer keeps
the order it is given) and with no times:
`attribution` (`C.ATTRIBUTION`, "Seafloor: NOAA Office of Coast Survey BlueTopo,
rendered by NVR · Not for navigation"), `changes` (gaps filled, coarse surveys
smoothed, stripes reduced, heights exaggerated `relief.exag` times, lit in
Blender, coloured, tiled), `description` ("Relative depth only, NAVD88 not
chart datum; not for navigation or measurement"), `format`, `kind`,
`licence` (`LICENCE` in `pack.py`: BlueTopo CC0 1.0, with some surveys
under CC BY 4.0 and some from DOC/NOAA/NOS/OCS -- Office of Coast Survey
with no licence given, "none given" as `sources.json` has it; the providers
are in `sources.json`. The published build's archives carry this text; the
first build of 25 Dec 2026 (`65d70d7183b579ea`) named CC0 1.0 and CC BY 4.0
only), `name` ("NVR seafloor"), `rows`, `settings`
(`C.manifest_settings`), `zooms`. **No build id**: the build id is made from
the file names, which are made from the files' bytes, so no file can hold it.
No depth figure: `/\d\s*(m|ft|metres|meters|feet)\b/i` must not match the
metadata text.

**The manifest** `site/map/seafloor/seafloor.json` (`C.validate_manifest`,
`tests/seafloor-manifest.mjs validateManifest`; example:
[`examples/seafloor.json`](examples/seafloor.json)):

| Key | Value |
|---|---|
| `format` | 1 |
| `build` | `C.build_id(names)`: 16 hex of the SHA-256 of the sorted file names joined by newlines, with a final newline |
| `tileSize` | 256 (512-pixel tiles drawn at 256: sharp on 2x screens) |
| `minzoom`, `maxzoom` | 7, 14 (the map's minZoom 6.5 asks for z8; z7 is the margin) |
| `bounds` | the box, `[west, south, east, north]` |
| `under_forecast` | from `config.json` |
| `option` | `A` or `B`, as in `settings` |
| `settings` | `C.manifest_settings(config)` |
| `files` | the top file first, then `b1`, `b2`, ... Each: `name`, `kind` (`top` or `band`), `zooms` ([7, 11] or [12, 14]), `rows` (null, or [first, last] z10 rows), `bounds` (inside the manifest's), `bytes`, `sha256` |
| `fixture` | only in a test fixture: `{"kind": "example" \| "stub" \| "cut", "from": text, "left_out": null or [z, x, y]}` |

**The router** (`C.route`; `route` in `site/map/seafloor.js` must give the same
answers, [`examples/route-cases.json`](examples/route-cases.json)): `null` if
z is outside `minzoom..maxzoom` or x, y are outside the world; else the first
file whose `zooms` hold z and whose `rows` are null or hold `y >> (z - 10)`;
else `null`. Bounds are not consulted. `null` means the map answers the empty
tile.

**`sources.json`** (`tools/relief/sources.json`, example
[`examples/sources.json`](examples/sources.json)): the shape of
`tools/depth/sources.json` (`built_from`, `box`, `zooms` of `{tiles, bytes,
drawn_pixels}`, `bytes`, `licences` as in C5.2) plus `files` (as the manifest)
and `settings`. The About page names every CC BY provider in it.

**`build.json`** (provenance, no times; example
[`examples/build.json`](examples/build.json)): `format`, `build`,
`contract_version`, `lock_sha256`, `config_sha256` (`C.config_sha256`),
`settings`, `code` (SHA-256 of every `tools/relief` file in `C.STEPS`, plus
`contract.py` and `build-relief.py`), `versions`, `hosts` (`id`, `cpu`,
`flags_sha256`, `units`, sorted by id; in a joined build, the machines only
a shard knows come from a `shard.json` that gives their processor), `scene`
(per level; in a joined build, the fine level's comes from the shards), `prep`
(`halo_px` per level; no measured figure such as peak memory, which differs
from run to run: it stays in the prep records' `info` and the log), `counts`,
`bytes` (per zoom, per file),
`shade_clip_share`, `palette` (`option`, `extremes`: the darkest and lightest
colours at alpha 255, sRGB), `checks` (`gold_px`, `grey_px`,
`alpha_mismatch_px`: all 0; `read_back`; `windows_agree`; `seams`), `verify`
(null until `verify` runs), `files`. `checks.windows_agree` is
`pack.windows_agree`, which reads a `windows_agree` key in the prep records'
`info`; prep.py writes none, so it always reads "not run". The real result
is verify's, in `verify.windows_agree` (the published build: three windows,
all `agree`). When a new machine was accepted with
`--accept-host-change`, a `host_change` list records it (in a joined build,
the join folder's and every shard's, each once, sorted).

**Publish** (`pack.publish(ctx)`, the `publish` command): copy the archives
into `site/map/seafloor/` first, then `seafloor.json`, then remove the files
the old manifest listed and the new one does not; then write
`tools/relief/sources.json` and `tools/relief/build.json`. It refuses a pilot
(`run/pilot.json`) and a shard.

**Join** (`pack.join`, `build-relief.py join`): every shard's `shard.json`
carries the lock's SHA-256 and the code map (`build.json`'s `code`) it was
built from, and its records hold its licence record. The join refuses a
shard (exit 1) whose settings, lock, code or licence tally (the licence
record's outputs) differ from the join folder's own: `build.json`'s lock and
code and `sources.json`'s credits are the join folder's, so they must hold
for every band. A result recorded in `build.json` names a shard by its rows
and the hash of its `shard.json`, never by its folder. A shard's
`shard.json` also carries what only its own folder holds: `hosts`, its
machines from its `run/hosts.json` (shaped as `build.json`'s `hosts`);
`scene`, the summary of the level a shard builds (`C.SHARD_LEVELS`, the fine
level) from its `scene/fine.json` (a `scene/low.json` another build left in
the folder is not carried: verify packs the shard again where there is
none); and `host_change`, the machines accepted there with
`--accept-host-change` (its `run/hosts.json`'s list, `[]` if none). The join
puts them in `build.json`. Each machine's `cpu` and `flags_sha256` come from
the join folder's own `run/hosts.json`, else from any shard that gives them
(a machine that did units in a shard but never rendered there is not in that
shard's `run/hosts.json`, so that `shard.json` gives it `cpu` null); the units
are counted over every record, as before. The fine level's scene is the
shards' (null where they differ), never a `scene/fine.json` left in the join
folder, by a pilot there say, since verify joins again where there is none;
the low level's is the join folder's. The host changes are the join folder's
and every shard's, each once and sorted, so the order the shards are named in
changes nothing. The published build's `build.json` has them: both
machines' processors and the fine level's scene (no shard had a host change).
The first build's shards (25 Dec 2026, `65d70d7183b579ea`) carried none
of these, so its `build.json` gave the processor only for the joining
machine and `scene.fine` null.

**Stub and fixture** (`pack.py --stub`, `pack.py fixture`): the stub is made
from `site/map/depth.pmtiles` (depth through the ramp, no light, z12 scaled up
to z13 and z14) into `tests/fixtures/seafloor-stub/`, with `fixture.kind`
`stub`; the real cut (`kind` `cut`) is 3.5 MB or less (`FIXTURE_CAP_BYTES`,
3,500,000; the first build's code, 25 Dec 2026, had 3,000,000), leaves one named water
tile out on purpose (`left_out`), and its `README.md` records the SHA-256 of
the files it was cut from. A fixture folder has the shape of
`site/map/seafloor/`: `seafloor.json`, the archives it lists and a
`README.md`; the browser suite serves it at `/map/seafloor/`.

### C8. The map side

**`site/map/seafloor.js`** (P1), loaded only by dynamic import. Exports:

```js
export const SEAFLOOR_SOURCE = 'seafloor';
export const SEAFLOOR_LAYER = 'seafloor';
export const SEAFLOOR_FADE_MS = 400;
export const SEAFLOOR_PROTOCOL = 'nvrsea';
export const SEAFLOOR_HEADER_MS = 8000;  // a tile's wait for its file's header, before it fails
export const SEAFLOOR_READ_MS = 45000;   // a tile's read, the same
export const SEAFLOOR_STALE_MS = 30000;  // a header still on its way after this: the file opened afresh
export function route(manifest, z, x, y) { /* C7: a file name or null */ }
export function createSeafloor({ getMap, quality, manifestUrl, forecastOn,
  heatOn,      // default () => false
  heatZooms,   // default [9, 11]
  reduced,     // default () => matchMedia('(prefers-reduced-motion: reduce)').matches
  fetchJson,   // default (url, init) => fetch(url, init), refused unless r.ok, then r.json()
  PMTiles,     // default globalThis.pmtiles.PMTiles (vendor/pmtiles.js)
  FetchSource, // default globalThis.pmtiles.FetchSource; with none, PMTiles gets the URL
  addProtocol, // default (name, fn) => maplibregl.addProtocol(name, fn)
  dpr,         // default () => devicePixelRatio || 1
  timeouts,    // default { header: SEAFLOOR_HEADER_MS, read: SEAFLOOR_READ_MS, stale: SEAFLOOR_STALE_MS }
}) {
  return { applyBase(b) {}, start() {}, forecast() {}, state() {} };
}
```

The defaults are the real functions, looked up when first used, so a test
that injects all of them needs no globals.

| Argument | Is |
|---|---|
| `getMap` | `() => map` (MapLibre `Map`, or null before it exists) |
| `quality` | `{ on(flag), onChange(fn), settled() }` from `quality.js`; the flag is `'seafloor'` |
| `manifestUrl` | absolute URL of `seafloor.json`; each archive is `new URL(name, manifestUrl)` |
| `forecastOn` | `() => boolean`: true from the first forecast colour drawn until the forecast goes off or a layer that cannot be drawn this run comes on (forecast.js `drawn()`, told through `colourChanged` and `barChanged`); not frame by frame, so an hour with no frame does not flash it bright |
| `heatOn` | `() => boolean`: the gold heat is drawn at some zoom: switched on, drawable, with a spot that gives heat (hotgl.js `heatDrawn()`) |
| `heatZooms` | `[from, to]`: the zooms over which the heat fades out (hotgl.js `HEAT_FADE_ZOOMS`, from its `OPACITY`: 9 and 11) |
| `reduced` | `() => boolean`: reduced motion |
| `fetchJson` | `(url, { cache: 'no-cache' }) => Promise<object>` |
| `PMTiles` | constructor: `new PMTiles(source)` with `getHeader()` and `getZxy(z, x, y, signal)` resolving `{ data }` or undefined |
| `FetchSource` | constructor: `new FetchSource(url)`; each file gets its own, with `chromeWindowsNoCache = true`, so pmtiles.js reads with `cache: 'no-store'` (below) |
| `dpr` | `() => number`: the screen's device pixel ratio |
| `timeouts` | `{ header, read, stale }` in ms, any of them (tests shorten them) |
| `addProtocol` | `(name, handler)`; `handler(params, abortController)` resolves `{ data: ArrayBuffer }` |

- **Protocol** `nvrsea`, URL `nvrsea://<build>/{z}/{x}/{y}` (`C.tile_url`),
  registered once per instance at its first add. It routes with `route`, reads
  with `getZxy(z, x, y, signal)`, where `signal` is its own and follows
  `abortController.signal`, and answers the tile's bytes,
  or a **fresh copy** of the 1 x 1 transparent PNG (`C.EMPTY_PNG`, base64
  `iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNgAAIAAAUAAen63NgAAAAASUVORK5CYII=`)
  when the route is null or the file has no such tile. **It never answers
  null or no data** (a raster tile with no data never finishes loading). A
  rejected read throws: a tile error, and that square shows the depth.
- **Letting go**: a tile the map aborts settles at once with an AbortError,
  also while its file's header is still on its way, and its range read is
  called off. MapLibre frees a tile's place in its queue of pictures only
  when the handler settles, so a wait that ignored the abort would hold the
  satellite, the chart and the depth tiles back. A tile that waits for its
  file's header over `SEAFLOOR_HEADER_MS`, or for its read over
  `SEAFLOOR_READ_MS`, is that tile's error (the read is called off), so a
  slow file holds the map's other pictures up no longer than that. The
  header itself keeps coming (pmtiles.js cannot call it off) and serves the
  tiles after; a header still on its way after `SEAFLOOR_STALE_MS` is given
  up on and the file opened afresh at its next tile, and used after all if it
  arrives while the fresh one is still on its way. The read limit is long
  on purpose: a read that is slow but moving is using its place, not holding
  one, and cutting it off would only ask for its parent.
- **Quiet**: an aborted tile leaves no unhandled rejection; nor does
  pmtiles.js's own re-read of a header after an ETag change. pmtiles.js leaves
  both promises of that re-read unwatched (the one it stores and the one
  `invalidate()` returns, which later tiles of the file get while it is
  pending), and keeps a failed re-read for good, so every later read of the
  file would fail at once. open() watches both, and a failed re-read lets the
  file go, so the next tile opens it afresh.
- **No HTTP cache**: GitHub Pages gives every file a new ETag at each publish,
  and Chromium asks for more of a file it holds part of with `If-Range`; after
  a publish the answer is then the whole file (up to `file_cap_bytes`). So
  each file is read with `cache: 'no-store'` (pmtiles.js's
  `chromeWindowsNoCache` switch), or `'reload'` after an ETag change
  (pmtiles.js's `mustReload`); neither ever sends `If-Range`. The map keeps
  the tiles it has drawn, and pmtiles.js its directories.
- **Source** `{ type: 'raster', tiles: ['nvrsea://<build>/{z}/{x}/{y}'],
  tileSize: 256, minzoom: 7, maxzoom: 14, bounds, attribution }` from the
  manifest; the credit is on the About page, not on the map. On a screen
  under 1.5x, `tileSize` is 512 (a quarter as many tiles): the map asks for
  tile zoom round(zoom), so each picture pixel covers 0.7 to 1.4 device
  pixels, as on a 2x phone at 256 and as the satellite under it is drawn at
  1x (at 256 a 1x screen drew the seafloor reduced, 0.35 to 0.7). imagery.js
  leaves its sharper copy off below 1.5x for the same reason.
- **Layer** `{ id: 'seafloor', type: 'raster', source: 'seafloor', layout: {
  visibility }, paint: { 'raster-opacity': 0, 'raster-fade-duration':
  reduced() ? 0 : 300 } }`, added before the first `fc-gl` or `/^land4(-|$)/`
  layer of `getLayersOrder()`, then placed: above the last `/^deep[45](-|$)/`
  layer or `depth`, whichever is higher, with every `/^contour(-|$)/` layer
  below it moved to just above it. Bottom to top: deep4, deep5, depth,
  seafloor, contours, fc-gl, land4/5, shore4/5, names, zones, heat, spots.
- **Fade in** to `level()` over `SEAFLOOR_FADE_MS` (0 under reduced motion);
  `forecast()` sets it again with the same transition. `level()` is
  `manifest.under_forecast` while `forecastOn()`; else, while `heatOn()`, the
  ramp on the zoom `['interpolate', ['linear'], ['zoom'], heatZooms[0],
  under_forecast, heatZooms[1], 1]`, which MapLibre evaluates as the map
  zooms, so the seafloor is at the share where the heat is full and full
  again where the heat is gone (gold stays gold: added 25 Dec 2026, after the
  lit relief turned the heat's gold khaki and green at the whole Bay); else 1.
  `state().level` and `state().opacity` are their values at the zoom shown.
- **Background**: `applyBase('topo')` gives visibility `none`; `'sat'` and
  `'chart'` give `visible`.
- **Step-down**: `quality.onChange(() => { if (!want()) drop(); })`.
- **Failure**: a manifest failure or the top file's first header (read before
  the source is added), a file that answers 404 or 410 (pmtiles.js: `Bad response code: 404`; a newer seafloor was published
  while the page was open), or a source error with no `e.tile` gives `failed`
  at once and lets go of the opened files: the layer fades to 0 over
  `SEAFLOOR_FADE_MS` (0 under reduced motion, on Map, or when it had not
  faded in yet), a square asked for meanwhile gets the empty tile, then layer
  and source are removed, never tried again on this visit. Once shown, a
  header that fails any other way (a dropped request, a 5xx, pmtiles.js's
  re-read after a publish), the top file's included, is the error of each tile
  waiting on it, and the file is let go, whoever was waiting, so it is opened
  afresh at its next tile. A tile's header time limit is that tile's error
  only; the file keeps its header coming (Letting go).
  A failure while a step-down fades it out lets the fade finish; it ends
  `off`.
- **The coast ring**: the seafloor's alpha at the coast is the exact share of
  chart water in each partly wet texel, and the map filters it linearly, so
  it reaches under one CSS pixel onto the chart's hard-edged land (measured
  at 2x; at 1x, with 512-pixel tiles, up to about 1.4 CSS px at half zooms). The
  browser shore check (`tests/seafloor.browser.mjs`, test 10) counts land
  covered only past the outermost land pixel (land within 1 px of what is
  not land) and prints the ring's figure. On the Bay Bridge pilot (25 Dec
  2026) no land past the ring was covered; in the ring, 0.39% to 0.66% of
  the view's land at z12.5 to z14, all within 1 px of water. Measured with
  `SEAFLOOR_FIXTURE=<work>/out/seafloor` at views inside the pilot box.

**`state()`** returns:

| Field | Values |
|---|---|
| `state` | `'off'` (nothing on the map), `'adding'` (manifest, header or tiles on their way; opacity 0 or fading in), `'shown'` (fade done: `SEAFLOOR_FADE_MS` + 50 ms after it started), `'dropping'` (fading out before removal), `'failed'` (fading out, then removed; no retry) |
| `want` | `quality.on('seafloor')` |
| `base` | the last `applyBase` value: `'sat'` (default), `'topo'` or `'chart'` |
| `opacity` | the `raster-opacity` last set (0 when there is no layer) |
| `level` | `level()` now (1 before the manifest is in) |
| `build` | the manifest's `build`, or null |
| `files` | names of the archives whose header was opened, in the order opened, no repeats |
| `pending` | tiles the protocol is answering now (each holds one of MapLibre's places for pictures until it settles) |

Before the module loads, map.js's `highOnly` answers
`{ want, base, state: 'off' }`.

**Wiring** (P2): map.js
`const seafloor = highOnly('seafloor', () => import('./seafloor.js').then(({ createSeafloor }) => createSeafloor({ getMap: () => map, quality: QUALITY, manifestUrl: new URL('seafloor/seafloor.json', location.href).href, forecastOn, heatOn: () => hot.heatDrawn(), heatZooms: HEAT_FADE_ZOOMS })), () => ({ state: 'off' }))`
after `shore`; `highOnly` gains `forecast() { mod?.forecast?.(); }`;
`seafloor.start()` beside the others' starts, `seafloor.applyBase(b)` beside
theirs, `seafloor.forecast()` in `barChanged` and `colourChanged: () =>
seafloor.forecast()` beside it in createForecast's deps, and after every
`hot.setVisible(...)` and `hot.setPoints(...)` on the same line, `forecastOn = () =>
!!fc.drawn?.()`, and `seafloor` in `window.nvrQuality`. forecast.js:
`drawn()` is true from the first frame drawn (show(), which then calls
`colourChanged`) until the forecast goes off (setLayer's off-branch, before
`barChanged`), or a layer that cannot be drawn this run comes on (`undrawn()`
on a layer that is not ok; a list that fails leaves it, since no colour of
that folder was drawn, and a stale call must not brighten a newer one). quality.js: `seafloor: true` after `depth` in `FLAGS`
and `'seafloor'` in the save-data list. sw.js: `SHELL` `nvr-hot-shell-v61`,
`FILES` unchanged (`.pmtiles` bypass the worker; `.json` is network-first).
`?fx=-seafloor` turns it off like any flag.

### C9. Python tests

- One file per part in `tools/relief/tests/`: `test_contract.py` (P0),
  `test_inputs.py` (P4: inputs and licence), `test_water.py` (P5),
  `test_prep.py` (P6), `test_render_block.py` (P7: heights and render),
  `test_compose.py` (P8), `test_pack.py` (P9), `test_build_relief.py` (P10).
  (The plan's single `tools/relief/test_relief.py` is split this way so the
  parts merge without clashes.)
- `unittest` only, run from the repository's top folder:
  `<python> -I -m unittest discover -s tools/relief/tests -t tools/relief -p test_<module>.py`.
  `tools/relief` is then on `sys.path`, so tests `import contract`,
  `import water` and so on.
- `npm test` runs each file through
  [`tests/relief-python.test.mjs`](../../tests/relief-python.test.mjs) with
  `C.DETERMINISTIC_ENV`, when the Python is there: `RELIEF_PYTHON`, else
  `.venv-relief/bin/python`. Otherwise the three files that need only the
  standard library (`STDLIB_FILES`) run with the PATH's `python3 -I -S`, and
  the others are skipped with a note (CI has no venv).
- Synthetic data in a `tempfile.TemporaryDirectory()`; never write inside the
  repository. A test that needs real BlueTopo reads the cache from
  `RELIEF_CACHE`, Stage 1 outputs from `RELIEF_STAGE1`, and skips itself
  (`self.skipTest` with the reason) when the variable or `bpy` is missing.
  Tests over a minute need `RELIEF_SLOW=1`. A file finishes in 10 minutes
  without it and stays under 2.5 GB; Blender at most 2 threads in tests.
- Compare arrays with `C.array_sha256`, never `.npz` bytes.

### C10. The command line (`build-relief.py`, P10)

`python -I tools/relief/build-relief.py <command> [options]`. Every command
takes `--config PATH` (default `tools/relief/config.json`), `--work DIR`
(default `~/nvr-relief-work`) and `--cache DIR` (default `~/nvr-depth-cache`).

| Command | Options | Does |
|---|---|---|
| `lock` | `--newest` | write `inputs.lock.json` from the scheme in the cache, or from NOAA's newest (`--newest`, the only network read of the scheme) |
| `fetch` | `--from DIR`, `--offline` | move files from `DIR` (same disk) into the cache with `mv`, check each GeoTIFF and RAT against the lock, download what is missing or wrong to `.part`, check, move into place; a file NOAA has replaced stops with "run lock" |
| `check` | | check the cache against the lock and run the licence gate; print the tally; write nothing |
| `build` | `--offline`, `--max-hours H`, `--until STEP`, `--rows A:B`, `--box W,S,E,N` (with `--local`), `--top`, `--jobs N`, `--accept-host-change`, `--rerender` | run every unit not yet done, in `C.STEPS` order, through `pack` (staged in `out/`); `--top`: only the low level and the pyramid (zooms 7 to 11), in a folder of its own, for `join`; `--rerender`: accept rendering or prepping finished blocks and windows again whose files were deleted (without it the build says how many and about how long, and stops with exit 2) |
| `verify` | | pack again, prep `verify.prep_windows` windows with twice the halo and shifted by one, re-render `verify.render_windows` windows and their ring (at most `verify.max_blocks` blocks) and recompose; every byte must match; result in `run/verify.json`. The halo and shift check is `prep.windows_agree(ctx, level, z, x, y)`, returning `{"agree": true or false, ...}` (P6); each window's answer, `agree` or `differ` with the detail, is in the result's `windows_agree`, and so in `build.json`'s `verify.windows_agree` (not in `checks.windows_agree`: C7) |
| `status` | `--json` | blocks done, blocks left, time left, why it last stopped |
| `publish` | | `pack.publish` (C7) |
| `clean` | `--all` | remove `tmp/` and the lights and prep files no unit still needs; `--all` also removes everything but `done/`, `bundle/`, `out/`, `run/`, `log/` and `grid/` |
| `shards` | `SHARD...` | compare the edge block rows of shards (each a work folder or its `run/shard.json`): exit 0 if every block two shards rendered is the same, 1 if not |
| `join` | `SHARD...` | in the folder where `build --top` ran: join the bands of the shards (each a shard's work folder or its `out/seafloor/`) to the top file, with `pack.join`, into `out/` for `verify` and `publish`; `run/join.json` records the shards |

- `--until STEP`: stop when every unit of STEP is done. `--rows A:B`: a shard
  of whole bands (z10 rows A to B); it renders one block row past each edge,
  which must match the next shard byte for byte; it packs only its bands, not
  the top file. `--box`: a pilot over the windows that meet the box, marked in
  `run/pilot.json`; publish refuses it. Its units are the whole build's own
  (inputs over the whole box, the ring of blocks past its windows rendered for
  their edges), so a whole build in the same folder carries on from it.
  `--box ... --local`: a quick pilot (a test fixture, a smoke test on real data)
  of only the wet blocks that meet the box and the windows that hold them. Its
  water, grid, coverage and coarse layer cover its own area only (the fine
  windows that meet the box and one more on every side: `ctx.box` is that area
  for those steps), no block past its own is rendered, its finalise and compose
  are told its box (`ctx.box`, in their keys) and leave the others out. Only its
  fine water tiles are the whole build's own; a whole build makes the rest
  again. `run/pilot.json` then holds `"local": true`. Measured on 25 Dec 2026:
  four z13 blocks over the Bay Bridge piers (box
  `-76.4208974,38.9594098,-76.3330088,39.0277178`), `--jobs 2`, Blender at 2
  threads, a shared 4-CPU machine: 65 units in 8 min, the largest worker
  (render) 2.2 GB. Runs from nothing gave the same tiles, manifest and
  `sources.json`; `build.json` once differed in its prep workers' measured
  peak memory alone (1604 against 1605 MB), so `build.json` no longer holds
  that figure.
  `--jobs N` (default 1): parallel workers for water, aux, finalise and
  compose; Blender runs one block at a time.
- `--max-hours H`: no unit starts after H hours. A `STOP` file in the work
  folder stops after the unit in hand. SIGTERM (and Ctrl-C or a hang-up:
  SIGINT, SIGHUP) stops the child (Blender) and drops the unit in hand. Each of
  these exits 75; running the same command again carries on.
- Before each unit the runner checks the guards (C2 `guards`). On a machine
  whose `C.host_fingerprint()` id has not rendered here before, it first
  re-renders `verify.probe_blocks` finished blocks and stops (exit 1) if any
  light differs, unless `--accept-host-change` (recorded in `build.json`).
- Workers are started as `python -s -P` with every `PYTHON*` variable removed
  and `C.DETERMINISTIC_ENV` set.

| Exit | Name | Means |
|---|---|---|
| 0 | `EXIT_OK` | done |
| 1 | `EXIT_CHECK` | a check refused the build: licence, checksum, contributor, size cap, gold, grey, alpha, seams, read-back, host probe, verify |
| 2 | `EXIT_USAGE` | a bad option or setting, or a build that would render or prep finished units again without `--rerender` |
| 3 | `EXIT_MISSING` | an input or tool is missing: no lock, a file not in the cache with `--offline`, a package, Blender |
| 70 | `EXIT_BUG` | a step raised an error that is not a `BuildStop`; the unit is not recorded |
| 74 | `EXIT_GUARD` | stopped by a guard (disk, memory, a Blender run over 20 minutes or killed by the system), or another build is working in the same folder: make room or wait, then run again |
| 75 | `EXIT_STOPPED` | stopped cleanly (`STOP`, SIGTERM, `--max-hours`): run the same command again |

Every stop prints one plain line: what happened and what to do.

### C11. Same inputs, same bytes

"Same inputs" means the same lock, `config.json`, code, pinned wheels
(`requirements.txt`) and CPU family. Then every output is the same, byte for
byte. The rules:

- one global grid and one ground cell for the whole box (`grid.ref_lat`);
- power-of-two coarse factors anchored at global pixel 0; windows and regions
  on multiples of 64; every window the same shape;
- no running-sum filters on floats (`uniform_filter`, cumulative sums);
  block means as explicit sums of slices in a fixed order;
- curves as lookup tables built with `math`, never `np.power`, `np.exp` or
  `np.arccos` on arrays in an output path;
- every list sorted; no output depends on set or hash order (the build runs
  under `-I`, which ignores `PYTHONHASHSEED`);
- `C.DETERMINISTIC_ENV` in every process (one thread for OpenMP, BLAS and GDAL,
  a fixed `GDAL_CACHEMAX`, `LC_ALL=C`);
- array bytes hashed (`C.array_sha256`), never `.npz` files.

How it is checked:

| Check | Where |
|---|---|
| a step's output twice from the same input | each part's `test_<module>.py` |
| windows agree: a core is the same with twice the halo and from a window shifted by one | `test_prep.py`; `verify`, recorded in `build.json`'s `verify.windows_agree` (`checks.windows_agree` always reads "not run": C7) |
| the feather does not depend on the order blocks finished | `test_compose.py` |
| one block rendered twice gives the same light | `test_render_block.py` (needs `bpy`) |
| two packs give the same bytes; read-back catches a corrupted tile | `test_pack.py` |
| a kill after any unit type resumes to the same outputs | `test_build_relief.py` |
| a new machine renders the same bytes | the host probe (C10) |
| shards agree on the block row they share | the runner, from `done/` records |
| a finished build reproduces | `verify` (C10), recorded in `build.json` |

### C12. Who owns which file

| Part | Files |
|---|---|
| P0 contracts | this Contracts section, `config.json`, `contract.py`, `requirements.txt`, `examples/` (made by `python -I tools/relief/contract.py examples`), `tests/__init__.py`, `tests/test_contract.py`; `tests/relief-contract.test.mjs`, `tests/relief-python.test.mjs`, `tests/seafloor-manifest.mjs` |
| P1 map module | `site/map/seafloor.js`, `site/map/depth.js` (one line), `tests/seafloor.test.mjs`, `tests/fake-style.mjs`, `tests/depth.test.mjs` |
| P2 wiring | `site/map/map.js`, `site/map/quality.js`, `site/map/sw.js`, `site/map/about.html`, `tests/quality.test.mjs`, `tests/sw-files.test.mjs`, `tests/seafloor-about.test.mjs` (the credit tests) |
| P3 browser suite | `tests/seafloor.browser.mjs`, `tools/visual/page.mjs`, `tools/visual/measure.mjs`, `tests/water.browser.mjs`, `tests/quality.browser.mjs`, `tests/motion.browser.mjs`, the heat suite's `ONLY_HEAT`, `package.json`, `.github/workflows/map-browser.yml` |
| P4 inputs and licence | `inputs.py`, `licence.py` (standard library only), `inputs.lock.json`, `tests/test_inputs.py`, `tests/relief-licence.test.mjs`, `tests/fixtures/relief-licence/` |
| P5 water | `water.py`, `tests/test_water.py` |
| P6 prep | `prep.py`, `tests/test_prep.py` |
| P7 render | `heights.py`, `render_block.py`, `tests/test_render_block.py` |
| P8 compose | `compose.py`, `tests/test_compose.py`, `tests/seafloor-colour.test.mjs` (gold and forecast legibility) |
| P9 pack | `pack.py`, `tests/test_pack.py`, `tests/fixtures/seafloor-stub/`, `tests/seafloor-files.test.mjs` (the files, fixture and settings tests), `tests/pm-header.mjs` (bytes 96 and 97) |
| P10 runner | `build-relief.py`, `tests/test_build_relief.py` |
| P11 docs | the top `README.md`, the run guide and owners' settings table below the contracts here, `.gitignore` (`.venv*/`) |
| P12 integration | generated: `sources.json`, `build.json`, `site/map/seafloor/`, `tests/fixtures/seafloor-<date>/`; `config.json`'s `pack.bands` (pinned) and the seam gates (`gates.seam_p999_de` and `gates.seam_max_de`, still null: set from the whole build's `checks.seams`, an owners' choice); `WASH_CHANGE_CAP` in `tests/seafloor.browser.mjs` from the pilot's printed figure (set: 0.15, from the Bay Bridge pilot's 12.65%) |

Paths without a folder are in `tools/relief/`; `tests/test_*.py` are in
`tools/relief/tests/`, `tests/*.mjs` in the top `tests/`. A part that needs a
change in a file it does not own says so in its hand-over notes.

## Run guide

For whoever builds the seafloor. Everything here runs on a computer, never
in the page, from the repository's top folder. `RUN` stands for
`.venv-relief/bin/python -I tools/relief/build-relief.py`. A figure marked
**measured** gives its date; every other figure is an estimate (est.) and
says what it rests on. Times and sizes are gathered in
[the table at the end](#time-size-and-memory).

### 1. Set up a machine

    python3.11 -m venv .venv-relief
    .venv-relief/bin/pip install -r tools/relief/requirements.txt
    RUN fetch
    RUN check

- Python 3.11 exactly, with the wheels pinned in `requirements.txt`. `bpy`
  5.0.1 is Blender as a Python package: the build starts Blender with the
  same Python, so no separate Blender program is needed. About 1.2 GB (a
  venv from the same pins measured 1.22 GB, 25 Dec 2026). `.gitignore` keeps
  `.venv*/` out of git.
- `fetch` fills the BlueTopo cache (`--cache`, default `~/nvr-depth-cache`,
  shared with `tools/depth`) with the 630 GeoTIFFs and attribute tables that
  `inputs.lock.json` lists, 2.94 GB (measured, 25 Dec 2026), checking each
  against its SHA-256. Files already there and right are kept; `--from DIR`
  moves files from another folder on the same disk first. It stops (exit 74)
  rather than fill the disk past `guards.min_free_gb`, and with "run lock"
  if NOAA has replaced a file.
- `check` checks every file and the licences and prints the shares; it
  writes nothing. On 25 Dec 2026 it passed: every file matched, 99.28% CC0,
  0.63% CC BY 4.0, 0.09% Coast Survey's own surveys with no licence named.
- `lock --newest` reads NOAA's newest tile scheme and writes a new lock; run
  it only when the owners want newer BlueTopo, then `fetch`. `lock` alone
  takes the charts' new SHA-256 after a chart change. A new lock is in
  practice a full rebuild: the coarse layer covers the whole box, and every
  block reads it.
- `npm test` also runs the build's Python tests (`tests/relief-python.test.mjs`)
  with `.venv-relief/bin/python`, or the Python that `RELIEF_PYTHON` names;
  with neither, only the three standard-library files run, with the system
  `python3`.

### 2. The settings for a run

`tools/relief/config.json` as committed is the real build's settings. Every
machine of one build must use the same file, lock and code (C11; `shards`
compares them). Keep `render.threads` at 4 for the real build: it is one of
the render's settings, so a change part way through renders every block
again. On a shared machine, a pilot can run on a copy with 2 threads
(`--config copy.json`) in a work folder of its own.

### 3. A pilot first

    RUN build --box W,S,E,N --local --work ~/nvr-relief-pilot --jobs 2

- `--box ... --local` is the quick pilot: only the wet blocks that meet the
  box, from inputs over its own area (C10). Measured on 25 Dec 2026 over the
  Bay Bridge piers (four blocks, Blender at 2 threads, a shared 4-CPU
  machine): 65 units in about 8 minutes; four runs from nothing gave the same
  files, a top file of 184,937 bytes and one band of 315,580 bytes.
- `--box` without `--local` is a pilot of the whole build's own units over
  the box; a whole build in the same folder carries on from it.
- A pilot is never published. To look at it, serve its staged files in the
  map: `node tools/visual/measure.mjs --out DIR --query quality=high
  --seafloor ~/nvr-relief-pilot/out/seafloor` (top README, Data cost).
- With `pack.bands` `auto`, `log/build.log` lists the bands pack chose
  ("pack: bands ..."). A pilot's list is sized on the pilot's tiles only: it
  is not the list to pin for the whole build.
- Before the whole build, run the browser's shore and wash checks on the
  pilot's own files: `SEAFLOOR_FIXTURE=<work>/out/seafloor node --test
  --test-name-pattern 'shore on Satellite|wash spot check'
  tests/seafloor.browser.mjs`. Only the views inside the pilot's box mean
  anything (BRIDGE for the Bay Bridge pilot); the others have no seafloor
  and fail. On 25 Dec 2026 BRIDGE gave no land covered past the coast ring
  (65 px in it) and 0.59% of the shore water uncovered, and 12.65% of the
  water changing its forecast step (cap 15%).

### 4. The whole build on one machine

    RUN build --max-hours 1.5

- Run it again and again until it prints "build done". Each run starts no
  unit after 1.5 hours, so a slice ends within minutes of that (a block takes
  0.5 to 1.5 minutes and a prep window about 1, measured on the pilot).
- To stop early: put a file named `STOP` in the work folder (it stops after
  the unit in hand), or send SIGTERM, SIGINT or SIGHUP (it stops Blender and
  drops the unit in hand). Each exits 75; the same command carries on. A
  killed machine loses at most the units in hand: every finished unit has its
  record in `done/`.
- `--jobs N` runs N workers for water, aux, finalise and compose; Blender
  runs one block at a time. Each worker has its own memory (C10). The pilot
  used 2.
- It stops cleanly (exit 74) before the disk or memory runs out
  (`guards`), if Blender runs over 20 minutes on a block or is killed by the
  system, or if another build is working in the same folder: make room or
  wait, then run again.
- If a run would render or prep finished blocks or windows again because
  their files were deleted, it says how many and about how long, and stops
  (exit 2) without running anything; `--rerender` accepts.
- If the work folder moves to a machine that has not rendered in it, the
  first run renders `verify.probe_blocks` (3) finished blocks again; if any
  differs it stops (exit 1). Carry on only on the same machine type, or with
  `--accept-host-change`, which is recorded in `run/hosts.json` and
  `build.json` (a shard's reaches the joined `build.json` through its
  `shard.json`).
- Every stop prints one plain line: what happened and what to do. The exit
  codes are in C10.

### 5. How far it has got

    RUN status            # or: RUN status --json

Blocks done and left, the time left (an estimate from the units' own
times) and why the last run stopped.

### 6. Across machines (shards)

The owners chose to render across five cloud sessions (24 Dec 2026). Each
shard is whole bands of z10 rows; the box (the lock's) covers rows 388 to
399.

1. Pin the bands first: `--rows` refuses `pack.bands` `auto`. Set
   `pack.bands` to touching [first, last] rows, north to south, covering 388
   to 399, at least one band per shard, and commit it. Each band file must
   stay under `pack.file_cap_bytes` (45 MB); pack stops if one does not, and
   since pack is the only step that reads `pack.bands`, a band can then be
   split and packed again without rendering.
   Pinned on 25 Dec 2026: one band per z10 row, with row 388 (no wet block)
   joined to 389, eleven bands in all. Wet z13 blocks per row over today's
   charts (counted with `water.py`'s own water, as `WholeBox` does): 389: 72,
   390: 110, 391: 122, 392: 166, 393: 200, 394: 234, 395: 214, 396: 259,
   397: 309, 398: 246, 399: 161 (2,093). The five shards, balanced by block
   count: `388:392` (470 blocks), `393:394` (434), `395:396` (473), `397:397`
   (309), `398:399` (407), each plus the block row it renders past each edge.
   In the first build of 25 Dec 2026 the `398:399` session was moved to a
   machine with another processor and its probe no longer matched, so it
   pushed nothing: row 399 was rendered by the `397` session and row 398 on
   the joining machine, six shards in all. The second (published) build kept
   those six shards: `388:392`, `393:394`, `395:396`, `397:397` and
   `399:399` in five sessions, pushed to `claude/seafloor-render-1` to `-5`
   in that order, and `398:398` and the top file on the joining machine.
2. On each machine, after section 1: `RUN build --rows A:B --max-hours 1.5`,
   again and again until it prints "shard of z10 rows A to B done". A starts
   a band and B ends one. A shard also renders one block row past each of its
   edges, for the check in step 5. Then run `RUN verify` there, on the
   machine that made the shard; its result stays in that shard's
   `run/verify.json` (the published `build.json` holds the join folder's).
3. In a work folder of its own (any machine with the cache): `RUN build
   --top --work ~/nvr-relief-top --max-hours 1.5` until "top file done": the
   low level and zooms 7 to 11 only. It needs `low_zoom` `render`.
4. Bring each shard's `run/shard.json` and `out/seafloor/` (its band files
   and its own `shard.json`) to the machine of step 3, each in a folder
   shaped like its work folder (`<folder>/run/shard.json`,
   `<folder>/out/seafloor/`), outside the top folder. The build itself pushes
   nothing: in the owners' plan each session pushes its share to its own
   branch, `claude/seafloor-render-1` to `claude/seafloor-render-5`.
5. `RUN shards <folder>...`: exit 0 when every block two shards both
   rendered is the same, byte for byte; exit 1 when not (most likely
   machines of different CPU types, C11) or when they were built from a
   different lock or settings.
6. `RUN join --work ~/nvr-relief-top <folder>...` joins the bands to the top
   file into that folder's `out/`. Then `verify` and `publish` there, as
   below.

### 7. Verify and publish

    RUN verify
    RUN publish

- `verify` makes parts of the finished build again and compares every byte:
  it packs (or joins) again, preps `verify.prep_windows` (3) windows again
  with twice the halo and shifted by one, and renders `verify.render_windows`
  (2) windows and their ring again (at most `verify.max_blocks`, 72 blocks)
  and composes them. It passes (exit 0) only when every planned comparison
  ran and none differed: parts made on another machine cannot be compared,
  and then it does not pass (exit 1), so verify on the machine that made
  them. The result goes into `run/verify.json` with the build it checked
  (`pack.record_verify`), for `publish` to copy into `build.json`; publish
  writes `verify: null` for a result that names another build or none. A
  shard's result names no build (a shard has no build of its own and is
  never published) and stays in that shard's folder. For the published
  build publish copied the joined build's result itself. In the first
  build's code (25 Dec 2026), `verify` wrote the file a second time without
  the build, so publish could not tell it was this build's: its first write
  was put back by hand (the same result with `build` added, as
  `record_verify` writes it), and publish was run again. Fixed for the
  second build.
- `publish` copies the staged archives into `site/map/seafloor/` (the
  archives first, `seafloor.json` last, then the files only the old list
  named are removed), then writes `tools/relief/sources.json` and
  `tools/relief/build.json` with verify's result (null, and a line in the
  log, if verify was not run). It refuses a pilot, a shard, a test fixture
  and staged files that do not match their list; for a joined build, any
  file in `out/` that changed since the join, `out/build.json` too (nothing
  writes it after the join: run join again).

Then, before anything is committed:

- Cut the test fixture from the built files: `.venv-relief/bin/python -I
  tools/relief/pack.py fixture --from site/map/seafloor --out
  tests/fixtures/seafloor-<date>/`. It keeps zooms 7 and 8 whole and the seven
  test views (`FIXTURE_VIEWS` in `pack.py`), leaves the middle z14 tile of
  the GAP view out on purpose, and must be 3.5 MB or less, its archives and
  its `seafloor.json` together (`FIXTURE_CAP_BYTES`, 3,500,000). The cut
  from the published build, `tests/fixtures/seafloor-2026-12-25/`, is 12
  archives and its `seafloor.json`, 2,941,681 bytes together, with tile
  14/4715/6293 left out, and is committed; the browser tests use the newest
  cut instead of the stub. Remove the previous cut in the same commit (`git
  rm -r tests/fixtures/seafloor-2026-12-25/`, or whichever is there): `npm
  test` checks every `tests/fixtures/seafloor-*` cut against
  `site/map/seafloor/` and fails on one cut from files, or a manifest, no
  longer there. The
  cut from the first build of 25 Dec 2026 measured 3,114,412 bytes (Stage
  1's estimate in `pack.py`, about 2.0 MB, was low), over the 3,000,000 cap
  that build's code had, so none was committed for it; the cap is part of
  the code the build records, so it was raised for the second build.
- `npm test`: the files themselves (`tests/seafloor-files.test.mjs`), the
  new cut against them, and the About page's credit, now against the new
  `tools/relief/sources.json`. A CC BY provider that is new in BlueTopo
  makes the credit test fail until `site/map/about.html` names it.
- `SEAFLOOR_FIXTURE=site npm run test:seafloor`: the browser tests on the
  built files themselves. The wash spot check is capped by
  `WASH_CHANGE_CAP` in `tests/seafloor.browser.mjs`, set from the Bay Bridge
  pilot's printed figure (0.15 against its 12.65%); if the whole build
  prints a higher share, look at the forecast colours over it before
  raising the cap. The heat check is barred by `HEAT_GOLD_MIN` (0.93) and
  `HEAT_STRONG_MIN` (0.995, between the 100% at 0.35 and the 99.2% at
  full) in the same file, set from the built files of
  build `ccec4552e7b8470c`; if a new build prints less, look at the heat
  over it before lowering them. The shore check counts land covered past the
  coast ring (C8).
- In the top `README.md`: give the new build's id and sizes in the
  `seafloor` row (with the heat figures the suite prints) and in Sizes of
  the seafloor (with the tracked size of `site/`), and measure the data cost
  at the five views again.
- Commit the files by name: `site/map/seafloor/seafloor.json`, each archive
  it lists, `tools/relief/sources.json`, `tools/relief/build.json`, the new
  fixture, and the removal of the old one. New seafloor files need no
  `SHELL` bump in `site/map/sw.js`; a change to `site/map/seafloor.js` does.

**For the next rebuild.** Each of these is in code the build records
(`build.json` `code`), so it waits for a build that is made again anyway:

- **Join order.** `_join_files` (`pack.py` line 1193) adds the shards'
  records in the order the shards are given, and `_all_records` (lines 638
  to 651) keeps the last record for a (step, unit) two shards share. So
  `build.json`'s `hosts[].units` depends on the shard order when `pack.py
  join` is run directly. `build-relief.py join` sorts the shards first (line
  1833), so the documented path gives the same file each time; sort them
  inside `pack.join` too.
- **Fills with an underscore.** `prep.interpolated()` (`prep.py` lines 518
  to 521) matches only ids ending `.interpolated` or `.filled`. It misses 32
  fills by other providers with ids ending `_interp_1of1`, `_interp_1of2`,
  `_interp_2of2`, `_interp_2of3`, `_interp_3of3`, `_1of1_interp` or
  `_1of1_interpolated`; with `bathy_coverage` 0,
  `partial()` (lines 524 to 530) puts them in the second stripe class, with
  its fixed 0.07 m cut, instead of the first. Widen the pattern and add rows
  for those names to `test_filled_is_interpolated_and_not_smoothed` in
  `tests/test_prep.py`.
- **The fixture's figure.** `pack.py`'s comments (lines 93 to 94, and 103 on
  `FIXTURE_CAP_BYTES`) give 3,114,412 bytes as "the 25 Dec 2026 build's"
  cut. That was the first build's (`65d70d7183b579ea`), never committed;
  the published build's cut is 2,941,681 bytes.
- **`checks.windows_agree`.** `pack.windows_agree` (`pack.py` lines 845 to
  851) reads a key prep never writes, so it always reads "not run" (C7).
  Fill it from verify's result (`verify.windows_agree`) when publish copies
  that in.
- **The seam gates.** Set `gates.seam_p999_de` to 7 and `gates.seam_max_de`
  to 10 in `config.json` (the owners' choice, 26 Dec 2026). The published
  build's highest figures are 6.7599 and 9.7207, so a build like it passes.
- **Faint survey lines in the lower Bay's deep water.** The second stripe
  class removed the dense lines, but faint straight lines are left in parts
  of the lower Bay's deep water, with a faint grid of lines and dotted
  cross-lines near 37.72 N, 76.10 W (seen at zoom 11.5 and closer). Test a
  stronger filter there first, on the worst windows and on the Bay mouth's
  ridges, so that it does not flatten real features. The owners chose not to
  rebuild for these alone (26 Dec 2026): do it with the next build.

### 8. Cleaning up

    RUN clean             # tmp/, and the lights and prep files no unit still needs
    RUN clean --all       # also all but done/, bundle/, out/, run/, log/ and grid/

The bundles stay, so a later look change is still a recompose, not a
re-render.

### Time, size and memory

| What | Figure | Measured or est. | Rests on |
|---|---|---|---|
| Python venv | 1.22 GB | measured, 25 Dec 2026 | a venv from the same pins |
| BlueTopo cache | 2.94 GB (630 GeoTIFFs and their tables) | measured, 25 Dec 2026 | the files the lock lists; every shard machine needs all of it |
| Quick pilot, 4 blocks | 65 units in about 8 min; 500,517 bytes of files | measured, 25 Dec 2026 | the Bay Bridge pilot (section 3) |
| One fine block | 42 to 76 s of Blender at 32 samples | measured, 25 Dec 2026 (16 renders) | the pilot, 2 threads, a shared machine |
| One low block | 32 to 41 s | measured, 25 Dec 2026 | the same |
| One fine prep window | 53 to 59 s, 1.7 GB | measured, 25 Dec 2026 | the same |
| Compose, one window | 37 to 43 s, 284 MB | measured, 25 Dec 2026 | a window holding 4 wet blocks of its 16 |
| Largest worker | 2.2 GB (render, with Blender) | measured, 25 Dec 2026 | the pilot |
| Bundles | about 0.8 MB a block; about 1.7 GB for the 2,093 blocks | measured on the pilot; the total est. | the pilot's 4 blocks times the block count (C3) |
| Map tiles, z14 | 13,059 bytes a tile on average | measured, 25 Dec 2026 | 16 tiles of the pilot |
| Whole Bay, one machine | about 30 to 37 h | est. | plan: 20 to 26 h at 16 samples, plus about 9 h for 32 (29 to 35 h), for Stage 1's 2,004 blocks; times 1.044 for today's 2,093 (C3). At the pilot's block times (2 threads, shared machine) the fine render alone would be 24 to 44 h; 4 threads on a machine of its own is not measured |
| Whole Bay, five machines | about 7 to 8.5 h each, then the top file (about 1 h) and the join | est. | the one-machine figure over five, plus about 1 h of set-up each; at the pilot's block times the fine render alone would be 5 to 9 h a shard |
| `verify` | about 1 to 2 h | est. | up to 72 blocks at the pilot's 42 to 76 s, and 3 prep windows made several times |
| Whole Bay, the second build | build hours a shard: 4.6 (z10 rows 388 to 392), 5.5 (393 to 394), 5.15 (395 to 396), 3.5 (397), 2.0 (399); on the joining machine the top file 0.77 h, then row 398 3.86 h. All started at 16:40 UTC; join 22:43:22 to 22:43:30, publish 23:01:30 | measured, 25 Dec 2026 | the runs' logs; five sessions and the joining machine, on 2.10 and 2.60 GHz Xeons |
| `verify`, the second build | 0.3 to 0.9 h a shard; the joined build's 22:43:30 to 23:01:18 UTC (47 units) | measured, 25 Dec 2026 | the runs' logs |
| Peak memory | about 5 GB | est. | plan: prep about 2.7 GB, Blender about 1.3 GB and the runner; a unit starts only with 4 GB available (`guards`) |
| New disk use | about 3.2 to 4.5 GB, besides the cache | est. | plan: venv 1.2 GB, bundles 1 to 2, lights 0.3 to 0.5, prep files 0.3 to 0.4, tiles 0.15, output 0.25 |
| Seafloor files | about 150 MB, about 245 MB at the high end: over the 200 MB cap | est. | Stage 1's 124 and 200 MB, times 1.055 for today's 7,165 z14 tiles against Stage 1's 6,792, and times 1.155 for quality 85 with a lossless edge (the pilot's 13,059 bytes a z14 tile against Stage 1's 11,304 at the same Bay Bridge view, 16 tiles); top `README.md`, Sizes of the seafloor |
| Seafloor files, built | 120,364,487 bytes (the first build), 112,580,880 (the second, published), 12 files each | measured, 25 Dec 2026 | `build.json` `bytes.files` |

## The owners' settings

The choices that are the owners' to make, as `config.json` holds them. The
owners approved every recommendation of the Stage 1 report on 24 Dec 2026
("Approved."), and `config.json` records it (`status.owners_confirmed` true,
C2). "Recompose" means compose, pyramid and
pack again from the kept bundles, with no Blender: about 1.5 to 2.5 h est.
(the plan's estimate; not measured on whole windows). "Full re-render"
means the whole build again, as long as the first.

| Setting | The owners' choice (24 Dec 2026) | Other values | What a change costs after the full build |
|---|---|---|---|
| `option` | `A`: full colour | `B`: a grey shadow and highlight over the chart's water (about 537 MB est.: it stops at the 200 MB cap) | recompose |
| `shore.mode` | `even`: no land in the render; an even shore shadow laid on in compose | `step`: the land step rendered | full re-render |
| `shore.keep` | 0.55 | 0 to 1 (1: the full even shadow) | recompose |
| `shore.floor` | 0.25: the light left in full shore shadow | 0 to 1 | recompose |
| `coverage` | `all`: all the water the map shades, the Atlantic coast and the Bay mouth too | `bay`: the Bay only, cut at the mouth line | recompose (alpha only) |
| `blank_licence` | `ocs_only`: a survey with no licence named only from NOAA's Office of Coast Survey (0.09% of the cells) | `never`: stops today's build at the licence step (T00813 to T00815) | to `never`: the build stops at once. A change that passes: the licence step and pack again, minutes; nothing is prepped or rendered again (C2) |
| `under_forecast` | 0.35: the seafloor's strength under a forecast colour, and under the gold heat at zoom 9 and out (back to full by zoom 11) | 0 to 1 | pack again: the archives keep their bytes and names; only `seafloor.json` changes; cut the test fixture again too (`pack.py fixture`, section 7): `npm test` compares its `seafloor.json` with the site's. Phones take it on their next load. Run the heat check again after a change ("under the heat" in `tests/seafloor.browser.mjs`): its bars were set at 0.35 |
| `low_zoom` | `render`: zooms 7 to 11 from their own coarse render, as in Stage 1 | `halve`: from the fine render's sums | about 1 h est. (C2). `halve` cannot be built across machines: `build --top` refuses it |
| `samples` | 32: what the owners judged in the previews | any whole number from 1 (the plan's 16) | full re-render; 16 would save about 9 h of a one-machine build est. |
| `webp.quality` | 85 | 0 to 100 | recompose |
| `pack.file_cap_bytes` | 45000000: every file under 45 MB | under 50000000 (GitHub warns at 50 MB) | pack again; a lower cap can stop the build |
| `pack.total_cap_bytes` | 200000000: about 125 MB accepted, up to about 195 MB | | pack again; a lower cap can stop the build |

**The owners' Stage 2 decisions (26 Dec 2026),** each the Stage 2 report's
recommendation, accepted with the merge of the seafloor into the live map:

- `under_forecast` stays 0.35, under a forecast colour and under the gold
  heat from zoom 9 out.
- "No depth numbers" is met as built: none is shown on the map or the About
  page. The colour stops in metres (`colour.ramp_m`) stay in `seafloor.json`
  and each file's metadata as settings that are never shown, as the depth
  shading's own do.
- The seam gates: 7 and 10, set at the next build (section C2, the gates).
- No third build for now. The faint lower-Bay lines and the four code faults
  under "For the next rebuild" (section 7) wait for a build made for another
  reason, such as new NOAA surveys.
