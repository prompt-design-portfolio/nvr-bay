# Seafloor stub fixture (made by a script; do not edit)

A stand-in for the seafloor (`site/map/seafloor/`) so the browser tests
(`npm run test:seafloor`) and the unit tests run before the real seafloor is
built, with no Blender. It has the shape of `site/map/seafloor/`:
`seafloor.json` and the archives it lists. **It is not the seafloor**: it is
the Hot Map's depth tiles coloured through the seafloor's colour ramp (option
A with no light), so its pictures are flat colour, and its shoreline is the
depth tiles' (which stop a pixel or two short of the shore). Tests of the
shore and of the lit colours skip on it and run on a real cut
(`pack.py fixture`). Relative depth only; not for navigation.

Made by `python -I tools/relief/pack.py stub` from `site/map/depth.pmtiles`:
- zooms 7 to 8 over the whole box (the map's first view of the whole Bay), and
  each test view's screen at its own map zoom: a phone screen, 390 x 844 CSS
  pixels, times 1.25 each way, in the zoom of tiles the map asks for there
  (round(map zoom + 1), at most 14) and the zoom below, which it shows while
  they load. A test that moves the map off a view's screen finds no tile there
  (the map then shows the depth);
- zooms 7 to 12 are the depth tiles' own pictures; z13 and z14 are cut from
  the z12 picture and scaled up 2 and 4 times (nearest pixel);
- a pixel is drawn (alpha 255) where the depth tile draws it (red 1 to 240),
  in option A's colour for that depth with no light; elsewhere alpha 0;
- WebP as the build writes it (quality 85, lossless alpha), packed by
  the build's own `pack_tiles` into a top file and three bands
  ([[388, 391], [392, 395], [396, 399]]), so the router's choice of band is tested;
- **one water tile is left out on purpose**: `14/4715/6293`, the
  middle z14 tile of the GAP view (`fixture.left_out` in `seafloor.json`).
  The map must answer it with the empty tile, show the depth there, and keep
  going.

Views:
- DEAL: -75.94, 38.17 at map zoom 14
- SAXIS: -75.72, 37.93 at map zoom 13
- KENT: -76.33, 38.97 at map zoom 14
- BRIDGE: -76.385, 38.99 at map zoom 12.5
- MID: -76.42, 38.62 at map zoom 9
- GAP: -76.38, 38.45 at map zoom 13; tile 14/4715/6293 is left out
- MOUTH: -76.02, 37.03 at map zoom 12

Files:
- `top-3ee6fc13.pmtiles`: 305654 bytes, zooms 7 to 11
- `b1-c5b7cfc0.pmtiles`: 114606 bytes, zooms 12 to 14, z10 rows 388 to 391
- `b2-8815da51.pmtiles`: 147272 bytes, zooms 12 to 14, z10 rows 392 to 395
- `b3-42522375.pmtiles`: 73059 bytes, zooms 12 to 14, z10 rows 396 to 399
- `seafloor.json`: 4032 bytes
- in all: 644623 bytes (the cap for a fixture is 3000000)

## Sources

The unit tests check these still match (`tests/seafloor-files.test.mjs`): if
`site/map/depth.pmtiles` changes, run the command above again.

| Source file | SHA-256 |
|---|---|
| `site/map/depth.pmtiles` | `23ddc0518e8494061eff22d8f0a423129637e1b3572a50f83695f2b1e3dd7aa6` |
