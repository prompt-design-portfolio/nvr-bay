# Seafloor relief prototype (Stage 1)

These are the scripts that made the Stage 1 previews of the Blender-rendered
seafloor (options A and B at five views). **The map does not use them.** They
are kept here so the Stage 2 build script in `tools/relief/` can be written from
them. They were run by hand from a scratch folder with paths set inside them, so
they will not run as they are.

The order of the work:
1. `mosaic.py`: BlueTopo GeoTIFFs reprojected onto a Web Mercator grid of 512-px tiles.
2. `prep.py`: water fraction from the chart outline (as `tools/depth/build-depth.py`
   draws it), gap filling, smoothing of coarse surveys, the stripe filter.
3. `render_region.py` + `render_chunk.py`: Blender (bpy, Cycles on CPU) renders the
   depth in overlapping 1024-px blocks with one sun; `cfg.json` holds the settings.
4. `compose.py` + `tiles.py`: option A (full colour), option B (shadow and highlight
   overlay) and option A with the even shore shadow (`Aeven`, `Aevensoft`), cut into
   WebP tiles. The even shadow comes from a render with no land step
   (`RELIEF_LAND=none` in `render_region.py`, run by `noland2.sh`) times the step's
   shadow worked out on the water surface (`even_shore_shadow` in `compose.py`), with
   the sky's share set to 0.25 (`FLOOR`). `even_tiles.py` was the first version of it,
   for z14 only; `tiles.py` replaced it for every view.
5. `shots.mjs`, `jobs.py`, `depth_bytes.py`, `s14_tiles.py`, `panels.py`,
   `pagecheck.mjs`: screenshots, job set-up, byte counts, the z14 size model,
   report pictures and the report's page check.
6. `bt_fetch_all.py`: downloads all 630 BlueTopo files over the map's area and checks
   each against NOAA's SHA-256 checksum (Stage 2 groundwork).

Depth source: NOAA Office of Coast Survey BlueTopo (CC0 1.0, with a small share of
CC BY 4.0 surveys). Not for navigation.
