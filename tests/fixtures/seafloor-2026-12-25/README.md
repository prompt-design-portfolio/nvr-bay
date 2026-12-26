# Seafloor test fixture (made by a script; do not edit)

A cut of the seafloor for the browser tests (`npm run test:seafloor`), served
at `/map/seafloor/`. It has the shape of `site/map/seafloor/`: `seafloor.json`
and the archives it lists. Relative depth only; not for navigation.

Made by `python -I tools/relief/pack.py fixture --from site/map/seafloor --out tests/fixtures/seafloor-2026-12-25`
from build `ccec4552e7b8470c`:
- the build's own tiles, byte for byte, where the build drew water:
- zooms 7 to 8 over the whole box (the map's first view of the whole Bay), and
  each test view's screen at its own map zoom: a phone screen, 390 x 844 CSS
  pixels, times 1.25 each way, in the zoom of tiles the map asks for there
  (round(map zoom + 1), at most 14) and the zoom below, which it shows while
  they load. A test that moves the map off a view's screen finds no tile there
  (the map then shows the depth);
- packed into the build's own band rows, so a tile is in the same band;
- **one water tile is left out on purpose**: `14/4715/6293`
  (`fixture.left_out` in `seafloor.json`). The map must answer it with the
  empty tile, show the depth there, and keep going.

Views:
- DEAL: -75.94, 38.17 at map zoom 14
- SAXIS: -75.72, 37.93 at map zoom 13
- KENT: -76.33, 38.97 at map zoom 14
- BRIDGE: -76.385, 38.99 at map zoom 12.5
- MID: -76.42, 38.62 at map zoom 9
- GAP: -76.38, 38.45 at map zoom 13; tile 14/4715/6293 is left out
- MOUTH: -76.02, 37.03 at map zoom 12

Files:
- `top-9117a682.pmtiles`: 899647 bytes, zooms 7 to 11
- `b1-72c53682.pmtiles`: 1442 bytes, zooms 12 to 14, z10 rows 388 to 389
- `b2-0cfee5f9.pmtiles`: 1442 bytes, zooms 12 to 14, z10 rows 390 to 390
- `b3-d1083076.pmtiles`: 514281 bytes, zooms 12 to 14, z10 rows 391 to 391
- `b4-df0aac3e.pmtiles`: 1446 bytes, zooms 12 to 14, z10 rows 392 to 392
- `b5-06a66d44.pmtiles`: 198379 bytes, zooms 12 to 14, z10 rows 393 to 393
- `b6-5e634275.pmtiles`: 226342 bytes, zooms 12 to 14, z10 rows 394 to 394
- `b7-29129689.pmtiles`: 415240 bytes, zooms 12 to 14, z10 rows 395 to 395
- `b8-d6544af2.pmtiles`: 1445 bytes, zooms 12 to 14, z10 rows 396 to 396
- `b9-e445bfe1.pmtiles`: 1446 bytes, zooms 12 to 14, z10 rows 397 to 397
- `b10-e6c2222d.pmtiles`: 672491 bytes, zooms 12 to 14, z10 rows 398 to 398
- `b11-26771fbb.pmtiles`: 1444 bytes, zooms 12 to 14, z10 rows 399 to 399
- `seafloor.json`: 6636 bytes
- in all: 2941681 bytes (the cap for a fixture is 3500000)

## Sources

The files it was cut from. The unit tests check that they are the files in
`site/map/seafloor/` (`tests/seafloor-files.test.mjs`), so after a rebuild
this fixture must be cut again.

Build: `ccec4552e7b8470c`

| Source file | SHA-256 |
|---|---|
| `site/map/seafloor/top-ed6429be.pmtiles` | `ed6429bec64bf94ade8aeaa795d3f8736d33309ad85cfe473844ce0ecc9a49d4` |
| `site/map/seafloor/b1-50fb6092.pmtiles` | `50fb6092af011a419e01f1ac64891afc32a47ff537c491229f9bb374e6c24fb3` |
| `site/map/seafloor/b2-998675e5.pmtiles` | `998675e519d275d30dbba8b1e68054a02ad06abcd0710eee8c25d69a0c3cf360` |
| `site/map/seafloor/b3-abbfe6dd.pmtiles` | `abbfe6dd89d68761851740e0521e6b88883db4c0d62b535d043a2026b89b9948` |
| `site/map/seafloor/b4-ef2b06e6.pmtiles` | `ef2b06e6c1011bf438fcd4c05fba922dee30957b1d5acfa33c47f7a2fc1e1c0d` |
| `site/map/seafloor/b5-ec334c0d.pmtiles` | `ec334c0d629e1199ddb85afe9b7e5b25ff4f922288f25a80c685e0b8047d230f` |
| `site/map/seafloor/b6-ab069c3d.pmtiles` | `ab069c3d82888081df9bae7f081cab3fadf0f31b49a5cb57b6044e267e8c561e` |
| `site/map/seafloor/b7-58f92a89.pmtiles` | `58f92a89ca5fe1e728c96ddefbfd2602ba414feac2a9771c4c53894716980838` |
| `site/map/seafloor/b8-4f565d56.pmtiles` | `4f565d569f0e2c612cdb1ea716cd43d5fabd1c4a71321df33d3142fbdefec83b` |
| `site/map/seafloor/b9-77096650.pmtiles` | `77096650af362182c41af80f573fdcdbe927df9c96d22c0cd6a06b6d9a9f74ad` |
| `site/map/seafloor/b10-0818dae4.pmtiles` | `0818dae49be42b7fc2c1e4cfc3864335470016899527d26b9883a05963255ff0` |
| `site/map/seafloor/b11-14718abc.pmtiles` | `14718abcae4ba7e84d50cb3414bb884c4d9a3e2d88ec95c5d116b9f4ad9988d2` |
