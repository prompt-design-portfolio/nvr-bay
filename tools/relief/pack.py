"""P9: packs the seafloor's map tiles into PMTiles archives, writes the manifest
and the records, publishes them into the site and cuts the test fixtures.
tools/relief/README.md (Contracts, C7) is the contract this follows.

    python -I tools/relief/pack.py stub [--depth FILE] [--out DIR]
        The stub fixture (tests/fixtures/seafloor-stub/) from site/map/depth.pmtiles:
        its depths coloured through the seafloor's ramp, with no light, and z12
        scaled up to z13 and z14, so the browser tests need no Blender.
        `pack.py --stub` is the same.
    python -I tools/relief/pack.py fixture --from DIR --out DIR [--left-out Z/X/Y]
        A test fixture cut from a build's files (site/map/seafloor/, or a work
        folder's out/seafloor/): the tiles around the test views, with one water
        tile left out on purpose; 3.5 MB or less.
    python -I tools/relief/pack.py check DIR
        Reads a folder shaped like site/map/seafloor/ back: the manifest, every
        file's name, hash and header, and every tile in it.
    python -I tools/relief/pack.py join --work DIR --shard DIR [--shard DIR ...]
        Joins the bands that shards (--rows) packed with the top file packed
        here, into one manifest and its records in <work>/out/, and names the
        shards in <work>/out/join.json (pack_again joins them again from it).

The build runs pack(ctx) as its last step and publish(ctx) for the `publish`
command, through build-relief.py. For `verify`, pack_again(ctx) makes the
staged build again (packed, or joined) and compares it byte for byte, and
record_verify(ctx, result) writes the result to run/verify.json with the build
it checked; publish copies it into the build.json it publishes.

What the archives hold, and why:
- `top` holds zooms 7 to 11 for the whole box; bands `b1..bN` hold zooms 12 to
  14 of whole rows of z10 tiles, north to south. Every z12 to z14 tile lies in
  one z10 row, so the map's router (C.route) finds a tile's file from its
  zoom and row alone.
- Tiles go in tile-id order (clustered), as WebP with no tile compression,
  through the pinned pmtiles Writer. The metadata is built in sorted key
  order with no times, so the same tiles give the same bytes every time.
  The Writer finds repeated tiles with Python's hash(): a clash would store
  the wrong tile, so every tile is read back and compared by SHA-256.
- A file is named after its own bytes (`top-<8 hex>.pmtiles`), so a band
  whose tiles did not change keeps its bytes and its name.
- No file may reach pack.file_cap_bytes (45e6: GitHub warns at 50 MB and
  refuses 100 MB) and all of them together may not pass pack.total_cap_bytes.
"""
from __future__ import annotations

import argparse
import copy
import gzip
import io
import json
import math
import os
import re
import shutil
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import contract as C  # noqa: E402

# --- What every archive says about itself -------------------------------------

NAME = 'NVR seafloor'
DESCRIPTION = 'Relative depth only, NAVD88 not chart datum; not for navigation or measurement'
# Every licence the credits (sources.json) name, in their terms: Coast Survey's own surveys, with none given, too.
LICENCE = ('BlueTopo is CC0 1.0, with some surveys under CC BY 4.0 and some from DOC/NOAA/NOS/OCS -- Office of '
           'Coast Survey with no licence given ("none given"): every provider to credit is listed in '
           'tools/relief/sources.json and on the About page')
# No depth figure in any metadata: a number followed by a unit of length.
DEPTH_FIGURE = re.compile(r'\d\s*(m|ft|metres|meters|feet)\b', re.I)
WEBP_MAGIC = (b'RIFF', b'WEBP')

# --- Test fixtures ----------------------------------------------------------------

# A phone's screen in CSS pixels, as the browser tests open the map
# (tools/visual/page.mjs PHONE).
PHONE_CSS = (390, 844)
# The views the browser tests use (tests/water.browser.mjs, tests/heat.browser.mjs
# and the seafloor plan's test list), as (name, lon, lat, map zoom). GAP is
# open water in mid-Bay where the fixture leaves one tile out on purpose, away
# from the shore views; MOUTH puts tiles in the southern rows.
FIXTURE_VIEWS = (
    ('DEAL', -75.94, 38.17, 14.0),
    ('SAXIS', -75.72, 37.93, 13.0),
    ('KENT', -76.33, 38.97, 14.0),
    ('BRIDGE', -76.385, 38.99, 12.5),
    ('MID', -76.42, 38.62, 9.0),
    ('GAP', -76.38, 38.45, 13.0),
    ('MOUTH', -76.02, 37.03, 12.0),
)
FIXTURE_GAP = 'GAP'              # the view whose middle z14 tile is left out
# What a fixture keeps, sized for real tiles: at Stage 1's recommended look
# re-encoded at config.json webp, tiles average about 11 to 21 KB (z14 to z9),
# and this selection holds about 140 water tiles. Stage 1's tiles gave an
# estimate of about 2.0 MB, which was low: the cut from the 25 Dec 2026 build's
# files measured 3,114,412 bytes (the cap is 3.5 MB). tests/test_pack.py packs
# it with tiles 1.3 times Stage 1's sizes, which measured about 2.8 MB: under the
# real cut, so that model does not show a real cut fits (the cap is checked
# against the measured cut too). The browser tests open each view at its own
# map zoom, so the fixture holds that screen; a test that moves the map off it
# sees the empty tile (depth) there.
FIXTURE_MARGIN = 1.25            # tiles over the screen times this, each way
FIXTURE_STEPS = (0,)             # map zooms kept around each view's: its own only
FIXTURE_WHOLE_MAX_Z = 8          # zooms 7 and 8 are kept whole: the map's first view of the whole Bay
FIXTURE_CAP_BYTES = 3_500_000    # a fixture's archives and manifest together (the 25 Dec 2026 build's cut: 3,114,412)
# Stage 1's recommended-look tiles (Aevensoft) re-encoded at config.json webp:
# mean bytes per tile at each zoom, measured (z7 is z8's and z11 z10's). The
# fixture size test packs tiles of 1.3 times these (an allowance for tiles
# bigger than Stage 1's: an estimate, not a measurement of Stage 2's tiles).
STAGE1_TILE_BYTES = {7: 19559, 8: 19559, 9: 21229, 10: 18876, 11: 18876, 12: 17007, 13: 14852, 14: 11381}
STUB_BANDS = [[388, 391], [392, 395], [396, 399]]   # three bands, so the router's choice is tested
STUB_DIR = os.path.join(C.REPO, 'tests', 'fixtures', 'seafloor-stub')
DEPTH_PMTILES = os.path.join(C.REPO, 'site', 'map', 'depth.pmtiles')

# --- Info keys pack reads from other steps' done records (C5.14 `info`) -----------
# Each is optional: a missing value is written as null, never guessed or bounded.
# The finalise and compose keys are compose.py's (P8): finalise gives clip_px and
# core_px (core pixels clipped at bundle.shade_max, and all core pixels) and seams
# ({'east'|'south': {'p999', 'max', 'px'} or null}); compose and pyramid give
# checks.alpha_mismatch_px.
INFO_PREP_HALO = ('halo_px', 'halo')               # prep: the halo used, pixels
INFO_PREP_AGREE = ('windows_agree',)               # prep: 'passed' when checked
INFO_RENDER_PAST = ('past_ring2', 'reaches_past_ring2')   # render: true when a shadow reaches past ring 2
INFO_FINALISE_CLIP_PX = ('clip_px',)               # finalise: core pixels clipped at shade_max
INFO_FINALISE_CORE_PX = ('core_px',)               # finalise: the core pixels those are of
INFO_FINALISE_CLIP = ('shade_clip_share',)         # finalise, if it gives a share instead: the share ...
INFO_FINALISE_PX = ('core_px', 'water_px', 'shade_px')   # ... and the pixels it is of (its weight)
INFO_ALPHA = ('alpha_mismatch_px',)                # compose, pyramid: alpha pixels that differ after the WebP round trip
JOIN_FILE = 'out/join.json'                        # a joined build: the shard folders and their shard.json SHA-256


def _info(info, keys):
    for k in keys:
        if isinstance(info, dict) and k in info and info[k] is not None: return info[k]
    return None


# --- Tiles ------------------------------------------------------------------------

def tileid(t):
    from pmtiles.tile import zxy_to_tileid
    return zxy_to_tileid(*t)


class Tiles:
    """Map tiles by (z, x, y): bytes held in memory, or the path of a file."""

    def __init__(self):
        self.src = {}

    def add(self, t, data_or_path):
        self.src[tuple(int(v) for v in t)] = data_or_path

    def __contains__(self, t): return tuple(t) in self.src
    def __len__(self): return len(self.src)
    def keys(self): return list(self.src)

    def read(self, t) -> bytes:
        v = self.src[tuple(t)]
        if isinstance(v, (bytes, bytearray)): return bytes(v)
        with open(v, 'rb') as f: return f.read()

    def ordered(self, ts=None):
        return sorted(self.src if ts is None else ts, key=tileid)


_TILE_FILE = re.compile(r'^(\d+)\.webp$')


def tiles_from_work(work: str) -> Tiles:
    """Every map tile in <work>/tiles/<z>/<x>/<y>.webp. Other files there (a
    .part left by a kill) are not tiles and are passed over."""
    out = Tiles()
    root = os.path.join(work, 'tiles')
    if not os.path.isdir(root): return out
    for zn in sorted(os.listdir(root)):
        if not zn.isdigit(): continue
        for xn in sorted(os.listdir(os.path.join(root, zn))):
            if not xn.isdigit(): continue
            d = os.path.join(root, zn, xn)
            for fn in sorted(os.listdir(d)):
                m = _TILE_FILE.match(fn)
                if m: out.add((int(zn), int(xn), int(m.group(1))), os.path.join(d, fn))
    return out


def tiles_from_archives(folder: str, manifest: dict) -> Tiles:
    """Every tile of the archives a manifest lists, held in memory."""
    from pmtiles.reader import MemorySource, all_tiles
    out = Tiles()
    for f in manifest['files']:
        with open(os.path.join(folder, f['name']), 'rb') as fh: data = fh.read()
        for t, b in all_tiles(MemorySource(data)): out.add(t, bytes(b))
    return out


# --- Colour figures read from the tiles -----------------------------------------------

def _srgb_to_linear_lut():
    import numpy as np
    out = []
    for i in range(256):
        c = i / 255
        out.append(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4)
    return np.asarray(out, dtype=np.float64)


class TileFigures:
    """Per zoom: tiles, bytes and drawn pixels (alpha above 0); and over every
    tile: pixels that break the gold rule (option A: min(r, g) > b) or the grey
    rule (option B: r = g = b; under A no pixel is held to it, so 0), and the
    darkest and lightest colours drawn at alpha 255 (by relative luminance)."""

    def __init__(self, option):
        self.option = option
        self.zooms = {str(z): {'tiles': 0, 'bytes': 0, 'drawn_pixels': 0} for z in range(C.MIN_ZOOM, C.MAX_ZOOM + 1)}
        self.gold_px = 0
        self.grey_px = 0
        self.dark = None
        self.light = None
        self._lin = _srgb_to_linear_lut()

    def add(self, t, data, rgba):
        import numpy as np
        z = self.zooms[str(t[0])]
        z['tiles'] += 1; z['bytes'] += len(data)
        a = rgba[..., 3]
        drawn = a > 0
        z['drawn_pixels'] += int(np.count_nonzero(drawn))
        r, g, b = (rgba[..., k].astype(np.int16) for k in range(3))
        self.gold_px += int(np.count_nonzero(drawn & (np.minimum(r, g) > b)))
        if self.option == 'B': self.grey_px += int(np.count_nonzero(drawn & ~((r == g) & (g == b))))
        full = rgba[a == 255][:, :3]
        if len(full):
            packed = np.unique((full[:, 0].astype(np.int64) << 16) | (full[:, 1].astype(np.int64) << 8) | full[:, 2])
            cols = np.stack([(packed >> 16) & 255, (packed >> 8) & 255, packed & 255], -1)
            y = 0.2126 * self._lin[cols[:, 0]] + 0.7152 * self._lin[cols[:, 1]] + 0.0722 * self._lin[cols[:, 2]]
            lo, hi = int(np.argmin(y)), int(np.argmax(y))
            for i, side in ((lo, 'dark'), (hi, 'light')):
                cand = (float(y[i]), [int(v) for v in cols[i]])
                cur = getattr(self, side)
                if cur is None or (cand < cur if side == 'dark' else cand > cur): setattr(self, side, cand)

    def palette(self):
        return {'option': self.option,
                'extremes': None if self.dark is None else [self.dark[1], self.light[1]]}

    def merge(self, other: dict):
        """Adds a shard's figures (its shard.json `figures`)."""
        for z, v in other['zooms'].items():
            for k in ('tiles', 'bytes', 'drawn_pixels'): self.zooms[z][k] += v[k]
        self.gold_px += other['gold_px']; self.grey_px += other['grey_px']
        lin = self._lin
        for side, col in (('dark', (other.get('extremes') or [None, None])[0]), ('light', (other.get('extremes') or [None, None])[1])):
            if col is None: continue
            cand = (float(0.2126 * lin[col[0]] + 0.7152 * lin[col[1]] + 0.0722 * lin[col[2]]), list(col))
            cur = getattr(self, side)
            if cur is None or (cand < cur if side == 'dark' else cand > cur): setattr(self, side, cand)

    def as_json(self):
        return {'zooms': self.zooms, 'gold_px': self.gold_px, 'grey_px': self.grey_px,
                'extremes': self.palette()['extremes']}


def scan(tiles: Tiles, box, option, zooms=(C.MIN_ZOOM, C.MAX_ZOOM)):
    """Reads every tile once: checks it is a 512 x 512 WebP inside the box at a
    zoom the archives hold, and returns ({tile: (sha256, bytes)}, TileFigures)."""
    index, fig = {}, TileFigures(option)
    ranges = {z: C.box_tiles(box, z) for z in range(zooms[0], zooms[1] + 1)}
    for t in tiles.ordered():
        z, x, y = t
        if z not in ranges:
            raise C.BuildStop(C.EXIT_CHECK, f'tile {z}/{x}/{y} is at zoom {z}: the archives hold zooms {zooms[0]} to {zooms[1]}. '
                                            'Remove it from the tiles folder (compose or pyramid made it in error), then pack again.')
        x0, y0, x1, y1 = ranges[z]
        if not (x0 <= x < x1 and y0 <= y < y1):
            raise C.BuildStop(C.EXIT_CHECK, f'tile {z}/{x}/{y} lies outside the box {list(box)}: it is not one the build makes. '
                                            'Remove it from the tiles folder, then pack again.')
        data = tiles.read(t)
        if len(data) < 12 or data[:4] != WEBP_MAGIC[0] or data[8:12] != WEBP_MAGIC[1]:
            raise C.BuildStop(C.EXIT_CHECK, f'tile {z}/{x}/{y} is not a WebP picture: compose it again, then pack again.')
        rgba = C.decode_webp(data)
        if rgba.shape == (C.TILE, C.TILE, 3):
            # libwebp drops the alpha of a picture that is opaque everywhere.
            import numpy as np
            rgba = np.concatenate([rgba, np.full((C.TILE, C.TILE, 1), 255, np.uint8)], -1)
        if rgba.shape != (C.TILE, C.TILE, 4):
            raise C.BuildStop(C.EXIT_CHECK, f'tile {z}/{x}/{y} is {rgba.shape[1]} x {rgba.shape[0]}: every map tile is '
                                            f'{C.TILE} x {C.TILE}. Compose it again, then pack again.')
        index[t] = (C.sha256_bytes(data), len(data))
        fig.add(t, data, rgba)
    return index, fig


# --- Archives -------------------------------------------------------------------------

def _e7(v): return int(round(v * 1e7))


def metadata(settings: dict, kind: str, zooms, rows, *, name=NAME, changes=None) -> dict:
    """An archive's metadata in sorted key order at every level (the pmtiles
    Writer keeps the order it is given), with no times and no depth figure."""
    if changes is None:
        changes = (f'BlueTopo depths: gaps filled, coarse surveys smoothed, survey stripes reduced, heights exaggerated '
                   f'{settings["relief"]["exag"]:g} times, lit in Blender, coloured and cut into map tiles by NVR')
    m = {'attribution': C.ATTRIBUTION, 'changes': changes, 'description': DESCRIPTION, 'format': 'webp',
         'kind': kind, 'licence': LICENCE, 'name': name, 'rows': None if rows is None else list(rows),
         'settings': settings, 'zooms': list(zooms)}
    text = json.dumps(m, sort_keys=True)
    hit = DEPTH_FIGURE.search(text)
    if hit:
        raise C.BuildStop(C.EXIT_CHECK, f'the archive metadata would hold a depth figure ("{text[max(0, hit.start() - 20):hit.end() + 5]}"): '
                                        'the map shows relative depth only. Change the text in pack.py or the setting, then pack again.')
    return json.loads(C.canonical_json(m))


def write_archive(tiles: Tiles, ts, *, zooms, bounds, meta) -> bytes:
    """One PMTiles v3 archive of the tiles ts: WebP, no tile compression,
    clustered, the header's zooms and bounds set to the file's own."""
    from pmtiles.tile import Compression, TileType, serialize_header
    from pmtiles.writer import Writer, finalize_header
    w = Writer(io.BytesIO())
    for t in tiles.ordered(ts): w.write_tile(tileid(t), tiles.read(t))
    if not w.clustered:  # pragma: no cover - ordered() sorts by tile id
        raise C.BuildStop(C.EXIT_BUG, 'the tiles were not written in tile-id order')
    w_, s, e, n = bounds
    header = {'tile_type': TileType.WEBP, 'tile_compression': Compression.NONE,
              'min_lon_e7': _e7(w_), 'min_lat_e7': _e7(s), 'max_lon_e7': _e7(e), 'max_lat_e7': _e7(n)}
    _, root, meta_gz, leaves = finalize_header(header, w.addressed_tiles, w.tile_entries, len(w.hash_to_offset),
                                               meta, w.clustered, w.offset)
    # The Writer takes the zooms from the first and last tile; a file says
    # which zooms it is for, even where its edge zoom has no tile.
    header.update(min_zoom=zooms[0], max_zoom=zooms[1], center_zoom=zooms[0],
                  center_lon_e7=_e7((w_ + e) / 2), center_lat_e7=_e7((s + n) / 2))
    out = io.BytesIO()
    out.write(serialize_header(header)); out.write(root); out.write(meta_gz); out.write(leaves)
    w.tile_f.seek(0); shutil.copyfileobj(w.tile_f, out); w.tile_f.close()
    return out.getvalue()


def read_back(data: bytes, expect: dict, *, zooms, bounds, meta, label: str):
    """Checks an archive holds exactly the tiles it was given, byte for byte
    (by SHA-256), with the header and metadata it should have. Stops the build
    (exit 1) on any difference."""
    from pmtiles.reader import MemorySource, all_tiles
    from pmtiles.tile import Compression, TileType, deserialize_header

    def stop(what):
        raise C.BuildStop(C.EXIT_CHECK, f'read-back of {label}: {what}. The archive is not what was packed: pack again, '
                                        'and if it happens again, report it (a hash clash in the pmtiles Writer, or a disk fault).')
    if len(data) < 127 or data[:7] != b'PMTiles' or data[7] != 3: stop('it is not a PMTiles v3 file')
    h = deserialize_header(data[:127])
    if h['tile_type'] != TileType.WEBP: stop(f'tile type {h["tile_type"].name}, not WEBP')
    if h['tile_compression'] != Compression.NONE: stop(f'tile compression {h["tile_compression"].name}, not NONE')
    if not h['clustered']: stop('it is not clustered')
    if (h['min_zoom'], h['max_zoom']) != tuple(zooms): stop(f'zooms {h["min_zoom"]}-{h["max_zoom"]}, not {zooms[0]}-{zooms[1]}')
    if [h['min_lon_e7'], h['min_lat_e7'], h['max_lon_e7'], h['max_lat_e7']] != [_e7(v) for v in bounds]: stop('its bounds differ')
    if h['root_offset'] + h['root_length'] > 16384: stop('its root directory does not fit in the first 16384 bytes')
    try:
        md = json.loads(gzip.decompress(data[h['metadata_offset']:h['metadata_offset'] + h['metadata_length']]))
    except (OSError, ValueError):
        stop('its metadata cannot be read')
    if md != meta: stop('its metadata differs')
    got, dup = {}, None
    try:
        for t, b in all_tiles(MemorySource(data)):
            if t in got: dup = t
            got[t] = C.sha256_bytes(bytes(b))
    except Exception as e:  # a corrupt directory
        stop(f'its directory cannot be read ({type(e).__name__})')
    if dup: stop(f'tile {"/".join(map(str, dup))} is listed twice')
    missing = sorted(set(expect) - set(got), key=tileid)
    extra = sorted(set(got) - set(expect), key=tileid)
    wrong = sorted((t for t in expect if t in got and got[t] != expect[t]), key=tileid)
    if missing or extra or wrong:
        first = (wrong or missing or extra)[0]
        stop(f'{len(wrong)} tiles differ, {len(missing)} are missing and {len(extra)} should not be there '
             f'(first: {"/".join(map(str, first))})')
    if h['addressed_tiles_count'] != len(expect): stop('its tile count differs')


def box_rows(box):
    """The z10 rows of the box, north to south."""
    _, y0, _, y1 = C.box_tiles(box, C.BAND_ZOOM)
    return list(range(y0, y1))


def band_bounds(box, rows):
    """A band's bounds: the box, cut to its z10 rows."""
    n = C.tile_bounds_lonlat(C.BAND_ZOOM, 0, rows[0])[3]
    s = C.tile_bounds_lonlat(C.BAND_ZOOM, 0, rows[1])[1]
    return [box[0], max(box[1], round(s, 7)), box[2], min(box[3], round(n, 7))]


def auto_bands(row_bytes: dict, rows: list, target: int) -> list:
    """Whole z10 rows, north to south, gathered into bands of up to `target`
    bytes of tiles each. A row is never split; rows with no tiles join the band
    they are next to."""
    bands, cur, size = [], None, 0
    for r in rows:
        b = row_bytes.get(r, 0)
        if cur is not None and size > 0 and size + b > target:
            bands.append(cur); cur = None
        if cur is None: cur, size = [r, r], 0
        cur[1] = r; size += b
    if cur is not None: bands.append(cur)
    return bands


def split_band(rows, row_bytes):
    """Two bands from one, cut at the row boundary nearest half its bytes."""
    a, b = rows
    total = sum(row_bytes.get(r, 0) for r in range(a, b + 1))
    best, acc, cut = None, 0, a
    for r in range(a, b):
        acc += row_bytes.get(r, 0)
        d = abs(2 * acc - total)
        if best is None or d < best: best, cut = d, r
    return [[a, cut], [cut + 1, b]]


def _check_pinned(bands, rows_all):
    if bands[0][0] > rows_all[0] or bands[-1][1] < rows_all[-1]:
        raise C.BuildStop(C.EXIT_USAGE, f'pack.bands {bands} must cover every z10 row of the box, {rows_all[0]} to {rows_all[-1]}: '
                                        'change it in config.json (or set it to "auto"), then pack again.')


def pack_tiles(tiles: Tiles, *, settings: dict, under_forecast, box, out_dir: str, fixture=None, rows=None,
               shard_extra=None, name=NAME, changes=None, log=C.default_log) -> dict:
    """Packs tiles into the top file and the bands in out_dir, reads each one
    back, and writes seafloor.json there (or shard.json for a shard, which has
    no top file). Files a previous pack left there and the new manifest does
    not list are removed after it is written. Returns the manifest, the file
    entries, the bands and the tile figures."""
    pk = settings['pack']
    cap, total_cap, target = pk['file_cap_bytes'], pk['total_cap_bytes'], pk['band_target_bytes']
    box = [float(v) for v in box]
    rows_all = box_rows(box)
    pinned = pk['bands'] != 'auto'
    bands = copy.deepcopy(pk['bands']) if pinned else None
    if pinned: _check_pinned(bands, rows_all)
    shard = rows is not None
    if shard:
        if not pinned:
            raise C.BuildStop(C.EXIT_USAGE, 'a shard (--rows) needs pack.bands pinned in config.json, so every shard cuts the same '
                                            'bands: run the pilot, copy the band list it printed into pack.bands, then run again.')
        a, b = rows
        cross = [bd for bd in bands if bd[0] < a <= bd[1] or bd[0] <= b < bd[1]]
        if cross:
            raise C.BuildStop(C.EXIT_USAGE, f'--rows {a}:{b} cuts band {cross[0]}: a shard is a set of whole bands {bands}.')
        bands = [bd for bd in bands if a <= bd[0] and bd[1] <= b]
        if not bands: raise C.BuildStop(C.EXIT_USAGE, f'--rows {a}:{b} holds no whole band of {pk["bands"]}.')
        # A shard packs its own bands only: its top-zoom tiles, and the block
        # row it rendered past each edge, belong to the join and to its neighbours.
        mine = Tiles()
        for t in tiles.keys():
            if t[0] >= C.BAND_ZOOMS[0] and any(bd[0] <= C.z10_row(t[0], t[2]) <= bd[1] for bd in bands): mine.add(t, tiles.src[t])
        tiles = mine
    log(f'pack: reading {len(tiles)} tiles')
    index, fig = scan(tiles, box, settings['option'])
    if fig.gold_px or fig.grey_px:
        raise C.BuildStop(C.EXIT_CHECK, f'{fig.gold_px} tile pixels break the gold rule (min(r, g) > b) and {fig.grey_px} the grey '
                                        'rule (option B: r = g = b): compose should have stopped. Compose again, then pack again.')
    top = [t for t in index if t[0] <= C.TOP_ZOOMS[1]]
    row_bytes, row_tiles = {}, {}
    for t, (_, size) in index.items():
        if t[0] < C.BAND_ZOOMS[0]: continue
        r = C.z10_row(t[0], t[2])
        row_bytes[r] = row_bytes.get(r, 0) + size
        row_tiles.setdefault(r, []).append(t)
    if not pinned: bands = auto_bands(row_bytes, rows_all, target)
    os.makedirs(out_dir, exist_ok=True)
    expect = {t: v[0] for t, v in index.items()}
    files, total = [], 0

    def build(part, kind, ts, zooms, rws, bounds):
        meta = metadata(settings, kind, zooms, rws, name=name, changes=changes)
        data = write_archive(tiles, ts, zooms=zooms, bounds=bounds, meta=meta)
        read_back(data, {t: expect[t] for t in ts}, zooms=zooms, bounds=bounds, meta=meta, label=f'the {part} file')
        return data

    def put(part, kind, data, zooms, rws, bounds, n):
        nonlocal total
        sha = C.sha256_bytes(data)
        fname = C.file_name(part, sha)
        C.write_bytes(os.path.join(out_dir, fname), data)
        total += len(data)
        files.append({'name': fname, 'kind': kind, 'zooms': list(zooms), 'rows': None if rws is None else list(rws),
                      'bounds': list(bounds), 'bytes': len(data), 'sha256': sha})
        log(f'pack: {fname} {len(data)} bytes, {n} tiles')

    if not shard:
        data = build('top', 'top', top, C.TOP_ZOOMS, None, box)
        if len(data) >= cap:
            raise C.BuildStop(C.EXIT_CHECK, f'the top file (zooms 7 to 11) is {len(data)} bytes: the cap is {cap} and the top file '
                                            'cannot be split. Lower webp.quality, or raise pack.file_cap_bytes (under 50,000,000).')
        put('top', 'top', data, C.TOP_ZOOMS, None, box, len(top))
        del data
    # Pinned bands are kept as they are; under auto a band at the cap is split at a row boundary.
    queue, done_bands = list(bands), []
    k = 0
    while queue:
        rws = queue.pop(0)
        ts = [t for r in range(rws[0], rws[1] + 1) for t in row_tiles.get(r, [])]
        data = build(f'band {rws}', 'band', ts, C.BAND_ZOOMS, rws, band_bounds(box, rws))
        if len(data) >= cap:
            if pinned or rws[0] == rws[1]:
                hint = f'split it, for example into {split_band(rws, row_bytes)}' if rws[0] < rws[1] else 'one z10 row cannot be split'
                raise C.BuildStop(C.EXIT_CHECK, f'band rows {rws} is {len(data)} bytes: the cap is {cap}. In config.json pack.bands, '
                                                f'{hint}; or lower webp.quality. Then pack again.')
            queue[:0] = split_band(rws, row_bytes)
            log(f'pack: band rows {rws} is {len(data)} bytes, at the cap {cap}: split at a row boundary')
            continue
        k += 1
        part = f'b{k}' if not shard else f'b{_band_number(pk["bands"], rws)}'
        put(part, 'band', data, C.BAND_ZOOMS, rws, band_bounds(box, rws), len(ts))
        done_bands.append(rws)
        del data
    if total > total_cap:
        raise C.BuildStop(C.EXIT_CHECK, f'the files add up to {total} bytes: the cap is {total_cap} (pack.total_cap_bytes). '
                                        'Lower webp.quality or the maximum zoom, or ask the owners to raise the cap.')
    names = [f['name'] for f in files]
    if not pinned:
        log(f'pack: bands {json.dumps(done_bands)} (to keep them, copy this list into config.json pack.bands)')
    result = {'files': files, 'bands': done_bands, 'figures': fig, 'bytes': total, 'index': index, 'manifest': None}
    if shard:
        rec = {'format': C.FORMAT, 'rows': list(rows), 'bands': done_bands, 'files': files, 'figures': fig.as_json(),
               'settings': settings, **(shard_extra or {})}
        C.write_json(os.path.join(out_dir, 'shard.json'), rec)
        keep = set(names) | {'shard.json'}
    else:
        m = {'format': C.FORMAT, 'build': C.build_id(names), 'tileSize': C.MAP_TILE_SIZE, 'minzoom': C.MIN_ZOOM,
             'maxzoom': C.MAX_ZOOM, 'bounds': list(box), 'under_forecast': under_forecast, 'option': settings['option'],
             'settings': settings, 'files': files}
        if fixture is not None: m['fixture'] = fixture
        problems = C.validate_manifest(m)
        if problems:
            raise C.BuildStop(C.EXIT_CHECK, 'the manifest pack made breaks its contract: ' + '; '.join(problems))
        C.write_json(os.path.join(out_dir, C.MANIFEST_NAME), m)
        result['manifest'] = m
        keep = set(names) | {C.MANIFEST_NAME}
    _remove_stale(out_dir, keep)
    return result


def _band_number(bands, rws):
    for i, b in enumerate(bands, 1):
        if list(b) == list(rws): return i
    raise C.BuildStop(C.EXIT_BUG, f'band {rws} is not in {bands}')


def _remove_stale(folder, keep):
    """Removes archives (and a manifest or shard record) a previous pack left
    in folder that the new one does not list. Nothing else is touched."""
    for fn in sorted(os.listdir(folder)):
        if fn in keep: continue
        if C.FILE_NAME.match(fn) or fn in (C.MANIFEST_NAME, 'shard.json') or fn.endswith('.pmtiles.part'):
            os.remove(os.path.join(folder, fn))


# --- Reading a folder back -------------------------------------------------------------

def read_manifest(folder: str) -> dict:
    p = os.path.join(folder, C.MANIFEST_NAME)
    try:
        with open(p, encoding='utf-8') as f: m = json.load(f)
    except (OSError, ValueError) as e:
        raise C.BuildStop(C.EXIT_MISSING, f'cannot read {p}: {e}')
    problems = C.validate_manifest(m)
    if problems: raise C.BuildStop(C.EXIT_CHECK, f'{p} breaks the manifest contract: ' + '; '.join(problems))
    return m


def check_folder(folder: str, log=C.default_log) -> dict:
    """Reads a folder shaped like site/map/seafloor/ back: the manifest keeps its
    contract; every file it lists is there with its size, SHA-256 and name;
    every header is WebP, not compressed, clustered, with the file's zooms and
    bounds; the metadata holds no depth figure; every tile is a WebP in its
    file's zooms (and rows); and the router sends each tile to the file it is
    in. Returns a summary; stops (exit 1) on any fault."""
    from pmtiles.reader import MemorySource, all_tiles
    from pmtiles.tile import Compression, TileType, deserialize_header
    m = read_manifest(folder)
    out = {'build': m['build'], 'files': {}, 'tiles': 0}

    def stop(what): raise C.BuildStop(C.EXIT_CHECK, f'{folder}: {what}')
    for f in m['files']:
        p = os.path.join(folder, f['name'])
        if not os.path.exists(p): stop(f'{f["name"]} is missing')
        with open(p, 'rb') as fh: data = fh.read()
        if len(data) != f['bytes']: stop(f'{f["name"]} is {len(data)} bytes, the manifest says {f["bytes"]}')
        if C.sha256_bytes(data) != f['sha256']: stop(f'{f["name"]} does not match its SHA-256 in the manifest')
        h = deserialize_header(data[:127])
        if h['tile_type'] != TileType.WEBP or h['tile_compression'] != Compression.NONE or not h['clustered']:
            stop(f'{f["name"]}: the header must say WebP, no tile compression, clustered')
        if [h['min_zoom'], h['max_zoom']] != f['zooms']: stop(f'{f["name"]}: header zooms differ from the manifest')
        if [h['min_lon_e7'], h['min_lat_e7'], h['max_lon_e7'], h['max_lat_e7']] != [_e7(v) for v in f['bounds']]:
            stop(f'{f["name"]}: header bounds differ from the manifest')
        md_text = gzip.decompress(data[h['metadata_offset']:h['metadata_offset'] + h['metadata_length']]).decode('utf-8')
        if DEPTH_FIGURE.search(md_text): stop(f'{f["name"]}: its metadata holds a depth figure')
        md = json.loads(md_text)
        if md.get('zooms') != f['zooms'] or md.get('rows') != f['rows'] or md.get('kind') != f['kind'] or 'build' in md:
            stop(f'{f["name"]}: its metadata does not match the manifest')
        n = 0
        for (z, x, y), b in all_tiles(MemorySource(data)):
            if not (f['zooms'][0] <= z <= f['zooms'][1]): stop(f'{f["name"]} holds tile {z}/{x}/{y} outside its zooms')
            if C.route(m, z, x, y) != f['name']: stop(f'{f["name"]} holds tile {z}/{x}/{y}, which the router sends elsewhere')
            if bytes(b[:4]) != WEBP_MAGIC[0] or bytes(b[8:12]) != WEBP_MAGIC[1]: stop(f'{f["name"]}: tile {z}/{x}/{y} is not WebP')
            n += 1
        out['files'][f['name']] = {'bytes': len(data), 'tiles': n}
        out['tiles'] += n
    left = (m.get('fixture') or {}).get('left_out')
    if left:
        name = C.route(m, *left)
        if name:
            with open(os.path.join(folder, name), 'rb') as fh: data = fh.read()
            from pmtiles.reader import Reader
            if Reader(MemorySource(data)).get(*left) is not None: stop(f'tile {"/".join(map(str, left))} should be left out, but is there')
    log(f'{folder}: build {m["build"]}, {len(m["files"])} files, {out["tiles"]} tiles: all read back')
    return out


# --- The build's step: pack, and its records -----------------------------------------------

def _records_on_disk(work):
    out = []
    root = os.path.join(work, 'done')
    if not os.path.isdir(root): return out
    for dp, dns, fns in os.walk(root):
        dns.sort()
        for fn in sorted(fns):
            if not fn.endswith('.json'): continue
            try:
                with open(os.path.join(dp, fn), encoding='utf-8') as f: out.append(json.load(f))
            except (OSError, ValueError):
                continue
    return out


def _all_records(work, records):
    """The done records of the steps before pack: those the runner passed, then
    every one in <work>/done (the runner's take precedence), keyed by (step,
    unit). Pack's own record is left out: it is not there at the first pack but
    is when the pack is made again (verify), and the records must be the same
    both times for the bytes to be."""
    got = {}
    for r in _records_on_disk(work):
        if isinstance(r, dict) and 'step' in r and 'unit' in r: got[(r['step'], r['unit'])] = r
    if records:
        items = records.values() if isinstance(records, dict) else records
        for r in items:
            if isinstance(r, dict) and 'step' in r and 'unit' in r: got[(r['step'], r['unit'])] = r
    return [got[k] for k in sorted(got) if k[0] != 'pack']


def lock_sha256(ctx):
    """The SHA-256 of tools/relief/inputs.lock.json (build.json's lock_sha256), or None."""
    p = os.path.join(ctx.repo, 'tools', 'relief', 'inputs.lock.json')
    return C.sha256_file(p) if os.path.exists(p) else None


def code_sha256s(ctx):
    """build.json's code: the SHA-256 of every tools/relief file in C.STEPS, plus
    contract.py and build-relief.py."""
    rel = os.path.join(ctx.repo, 'tools', 'relief')
    code = {}
    for f in sorted({c for s in C.STEPS for c in s['code']} | {'contract.py', 'build-relief.py'}):
        p = os.path.join(rel, f)
        code[f'tools/relief/{f}'] = C.sha256_file(p) if os.path.exists(p) else None
    return code


def _shard_extra(ctx, records):
    """What a shard's shard.json carries for the join: the records of every unit
    before pack, with no seconds (no times in outputs), and the lock and code it
    was built from, which the join checks against its own (build.json and the
    credits are the join folder's). Also what only the shard's own folder holds
    for build.json: its machines (`hosts`, shaped as build.json's), the scene
    summary of the level it builds (`scene`: C.SHARD_LEVELS only, so a
    scene/low.json another build left in the folder, which verify's pack made
    again does not see, changes nothing), and the machines accepted there with
    --accept-host-change (`host_change`, as its run/hosts.json lists them)."""
    recs = _all_records(ctx.work, records)
    scene = {lv: _scene_summary(ctx.work, lv) for lv in C.SHARD_LEVELS}
    return {'records': [{k: v for k, v in r.items() if k != 'seconds'} for r in recs],
            'lock_sha256': lock_sha256(ctx), 'code': code_sha256s(ctx),
            'hosts': _hosts(ctx.work, recs), 'scene': {lv: s for lv, s in scene.items() if s is not None},
            'host_change': _host_changes(ctx.work)}


def _licence_outputs(recs):
    """The licence step's outputs (the tally and the contributors, by hash) among
    these records, or None when they hold no licence record."""
    for r in recs:
        if isinstance(r, dict) and r.get('step') == 'licence' and r.get('unit') == 'all': return r.get('outputs')
    return None


def _read_json(path, default=None):
    try:
        with open(path, encoding='utf-8') as f: return json.load(f)
    except (OSError, ValueError):
        return default


def _hosts(work, recs, shard_hosts=None):
    """Each machine that did a unit: its id, CPU and CPU-flag hash (from
    run/hosts.json, which the runner writes; for a joined build, a machine only
    a shard knows is taken from a shard that gives its processor) and how many
    units it did."""
    units = {}
    for r in recs:
        h = r.get('host')
        if isinstance(h, str) and h: units[h] = units.get(h, 0) + 1
    seen = _read_json(os.path.join(work, C.HOSTS_FILE), {}) or {}
    if isinstance(seen, dict) and isinstance(seen.get('hosts'), (dict, list)): seen = seen['hosts']
    if isinstance(seen, list): seen = {h.get('id'): h for h in seen if isinstance(h, dict)}
    seen = dict(seen) if isinstance(seen, dict) else {}
    # The id is a hash of the fingerprint, so two shards cannot give one id two CPUs. But a shard can give
    # none: a machine that did units there and never rendered there is not in its run/hosts.json (the
    # runner notes a machine before it renders). So a shard that gives the CPU wins, whatever the order.
    for h in shard_hosts or []:
        if not isinstance(h, dict) or h.get('cpu') is None: continue
        old = seen.get(h.get('id'))
        if not (isinstance(old, dict) and old.get('cpu') is not None): seen[h.get('id')] = h
    out = []
    for hid in sorted(units):
        fp = seen.get(hid) if isinstance(seen, dict) else None
        fp = fp if isinstance(fp, dict) else {}
        out.append({'id': hid, 'cpu': fp.get('cpu'), 'flags_sha256': fp.get('flags_sha256'), 'units': units[hid]})
    return out


def _host_changes(work):
    """run/hosts.json's host_change here: each machine accepted with
    --accept-host-change, in the order recorded; [] when there is none."""
    hc = _read_json(os.path.join(work, C.HOSTS_FILE), {})
    got = hc.get('host_change') if isinstance(hc, dict) else None
    return [c for c in got if isinstance(c, dict)] if isinstance(got, list) else []


SCENE_KEYS = ('flat_rgb', 'cell_m', 'deepest_m', 'l_max_m', 'ring3_px')   # build.json's scene, from scene/<level>.json


def _scene_summary(work, lv):
    """build.json's scene summary of a level from its scene/<level>.json here, or None."""
    sc = _read_json(os.path.join(work, C.scene_path(lv)))
    return {k: sc.get(k) for k in SCENE_KEYS} if isinstance(sc, dict) else None


def _shards_scene(summaries):
    """A level's scene summary from the shards that carry it: the one they all
    give, or None when none gives it or they differ (no figure is chosen between them)."""
    got = [{k: s.get(k) for k in SCENE_KEYS} for s in summaries or [] if isinstance(s, dict)]
    return got[0] if got and all(s == got[0] for s in got) else None


def _sum_or_none(values):
    return None if not values or any(v is None for v in values) else sum(values)


def _num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def clip_share(fin) -> float | None:
    """The share of finalised core pixels clipped at bundle.shade_max, over every
    finalise record: the sum of clip_px over the sum of core_px; or, if the
    records give a share each, their mean weighted by the pixels each is of.
    null when any record lacks what it needs: a missing count is never filled
    in, and the largest share of one block is never written as the share."""
    if not fin: return None
    infos = [r.get('info') for r in fin]
    clip = [_info(i, INFO_FINALISE_CLIP_PX) for i in infos]
    core = [_info(i, INFO_FINALISE_CORE_PX) for i in infos]
    if all(_num(c) for c in clip) and all(_num(n) for n in core) and sum(core) > 0:
        return sum(clip) / sum(core)
    share = [_info(i, INFO_FINALISE_CLIP) for i in infos]
    weight = [_info(i, INFO_FINALISE_PX) for i in infos]
    if all(_num(s) for s in share) and all(_num(w) for w in weight) and sum(weight) > 0:
        return sum(s * w for s, w in zip(share, weight)) / sum(weight)
    return None


def _seam_pairs(info):
    """A finalise record's seam figures as [(p999, max), ...] (one per wet east or
    south neighbour; none when it has neither), or None when it records none."""
    s = info.get('seams') if isinstance(info, dict) else None
    if not isinstance(s, dict): return None
    out = []
    for k in sorted(s):
        f = s[k]
        if f is None: continue
        if not isinstance(f, dict) or not _num(f.get('p999')) or not _num(f.get('max')): return None
        out.append((f['p999'], f['max']))
    return out


def seam_summary(fin, gates) -> dict | None:
    """The seam figures over every pair of neighbouring finalised blocks, with
    the gates; null when any finalise record lacks them."""
    if not fin: return None
    pairs = [_seam_pairs(r.get('info')) for r in fin]
    if any(p is None for p in pairs): return None
    flat = [f for p in pairs for f in p]
    return {'blocks': len(fin), 'pairs': len(flat),
            'p999_de_max': max(p for p, _ in flat) if flat else None, 'max_de': max(m for _, m in flat) if flat else None,
            'gate_p999_de': gates['seam_p999_de'], 'gate_max_de': gates['seam_max_de']}


def _worst_seam(fin, k):
    """(block, side, figure) of the pair with the highest figure k ('p999' or 'max')."""
    best = None
    for r in fin:
        seams = (r.get('info') or {}).get('seams') if isinstance(r.get('info'), dict) else None
        for side, f in sorted((seams or {}).items()):
            if isinstance(f, dict) and _num(f.get(k)) and (best is None or f[k] > best[2]): best = (r.get('unit'), side, f[k])
    return best


def check_seams(fin, gates) -> dict | None:
    """The seam figures (seam_summary), after the gates (C2 gates.seam_p999_de and
    gates.seam_max_de): over a gate, the build stops (exit 1) before any file is
    written. With a gate set, a finalise record that gives no seam figures stops
    it too: a check that cannot be made is not passed. Null gates only record."""
    s = seam_summary(fin, gates)
    gp, gm = gates['seam_p999_de'], gates['seam_max_de']
    if gp is None and gm is None: return s
    if s is None:
        raise C.BuildStop(C.EXIT_CHECK, 'the seam gates are set (gates.seam_p999_de, gates.seam_max_de in config.json), but '
                                        f'{"no block is finalised" if not fin else "a finalise record gives no seam figures"}: '
                                        'finalise every block (build-relief.py build), then pack again.')
    over = []
    if gp is not None and s['p999_de_max'] is not None and s['p999_de_max'] > gp:
        u, side, v = _worst_seam(fin, 'p999')
        over.append(f'p99.9 {s["p999_de_max"]:g} dE against gates.seam_p999_de {gp:g} (the worst pair: block {u} and its {side} neighbour, {v:g})')
    if gm is not None and s['max_de'] is not None and s['max_de'] > gm:
        u, side, v = _worst_seam(fin, 'max')
        over.append(f'maximum {s["max_de"]:g} dE against gates.seam_max_de {gm:g} (the worst pair: block {u} and its {side} neighbour, {v:g})')
    if over:
        raise C.BuildStop(C.EXIT_CHECK, f'seams between neighbouring blocks are over the gate, over {s["pairs"]} pairs: '
                                        f'{"; ".join(over)}. Look at those blocks; if the seams are right, raise the gate in '
                                        'config.json (an owners\' choice), then pack again.')
    return s


def windows_agree(prep) -> str:
    """'passed' when every prep record that checked its window says so; else the
    first answer that is not 'passed'; 'not run' when no record checked."""
    agree = [a for a in (_info(r.get('info'), INFO_PREP_AGREE) for r in prep) if a is not None]
    bad = [a for a in agree if a != 'passed']
    if bad: return bad[0]
    return 'passed' if agree else 'not run'


def alpha_mismatch(recs) -> int | None:
    """Alpha pixels that differ after the WebP round trip, summed over every unit
    that writes tiles (compose and pyramid); null when any of them lacks it."""
    units = [r for r in recs if r['step'] in ('compose', 'pyramid')]
    vals = []
    for r in units:
        i = r.get('info') if isinstance(r.get('info'), dict) else {}
        v = _info(i.get('checks'), INFO_ALPHA)
        vals.append(v if v is not None else _info(i, INFO_ALPHA))
    return _sum_or_none(vals)


def provenance(ctx, recs, figures: TileFigures, files, settings, shard_hosts=None, shard_scenes=None,
               shard_changes=None) -> dict:
    """build.json (C7): what the files were made from and with, and the
    build's checks. No times. For a joined build, shard_hosts, shard_scenes and
    shard_changes are what the shards' shard.json carry (their machines, the
    scene summaries by level, and their accepted host changes; shard_scenes is
    None for a build packed here). A joined build's scene for the levels the
    shards build (C.SHARD_LEVELS) is the shards', never a scene file left in
    the join folder (verify joins again where there is none); the other levels
    are the join folder's own."""
    work, cfg = ctx.work, ctx.cfg
    by_step = {}
    for r in recs: by_step.setdefault(r['step'], []).append(r)
    levels = C.build_levels(cfg)
    fp = C.host_fingerprint()
    joined = shard_scenes is not None
    scene, prep_halo = {}, {}
    for lv in levels:
        sc = _shards_scene(shard_scenes.get(lv)) if joined and lv in C.SHARD_LEVELS else _scene_summary(work, lv)
        if sc is not None:
            scene[lv] = sc
            past = [_info(r.get('info'), INFO_RENDER_PAST) for r in by_step.get('render', []) if r['unit'].startswith(lv + '/')]
            scene[lv]['blocks_past_ring2'] = None if not past or any(p is None for p in past) else sum(1 for p in past if p)
        else:
            scene[lv] = None
        halos = sorted({_info(r.get('info'), INFO_PREP_HALO) for r in by_step.get('prep', []) if r['unit'].startswith(lv + '/')} - {None})
        prep_halo[lv] = halos[0] if len(halos) == 1 else (halos or None)
    grids = {lv: _read_json(os.path.join(work, C.grid_path(lv))) for lv in levels}
    fin = by_step.get('finalise', [])
    rec = {
        'format': C.FORMAT, 'build': C.build_id([f['name'] for f in files]), 'contract_version': C.CONTRACT_VERSION,
        'lock_sha256': lock_sha256(ctx),
        'config_sha256': C.config_sha256(cfg), 'settings': settings, 'code': code_sha256s(ctx),
        'versions': {**fp['versions'], **fp['libraries']},
        'hosts': _hosts(work, recs, shard_hosts), 'scene': scene,
        # No measured figure (a worker's peak memory differs from run to run): the
        # same inputs give the same build.json. The peak memory stays in the prep
        # records' info and the log.
        'prep': {'halo_px': prep_halo},
        'counts': {
            'water_tiles': len(grids['fine']['water']) if isinstance(grids.get('fine'), dict) else None,
            'windows': {lv: (len(g['windows']) if isinstance(g, dict) else None) for lv, g in grids.items()},
            'blocks': {lv: (len(g['blocks']) if isinstance(g, dict) else None) for lv, g in grids.items()},
            'tiles': {z: v['tiles'] for z, v in figures.zooms.items()},
        },
        'bytes': {'zooms': {z: v['bytes'] for z, v in figures.zooms.items()}, 'files': {f['name']: f['bytes'] for f in files}},
        'shade_clip_share': clip_share(fin),
        'palette': figures.palette(),
        'checks': {'gold_px': figures.gold_px, 'grey_px': figures.grey_px,
                   'alpha_mismatch_px': alpha_mismatch(recs),
                   'read_back': 'passed',
                   'windows_agree': windows_agree(by_step.get('prep', [])),
                   'seams': check_seams(fin, cfg['gates'])},
        # Always null here, so the same tiles and records give the same build.json
        # (verify makes it again and compares): publish copies in run/verify.json's
        # result when it is for this build (verify_result).
        'verify': None,
        'files': files,
    }
    hc = _host_changes(work)
    if joined:   # the join folder's and every shard's, each once, in one order whatever the order of the shards
        every = {C.canonical_json(c): c for c in hc + [c for c in shard_changes or [] if isinstance(c, dict)]}
        hc = [every[k] for k in sorted(every)]
    if hc: rec['host_change'] = hc
    return rec


def sources(ctx, figures: TileFigures, files, settings, box) -> dict:
    """sources.json (C7): the shape of tools/depth/sources.json plus the files
    and the settings. The About page credits every CC BY provider in it."""
    lic = _read_json(os.path.join(ctx.work, C.LICENCES_FILE))
    if not isinstance(lic, dict) or not isinstance(lic.get('licences'), list):
        raise C.BuildStop(C.EXIT_MISSING, f'no licence tally in {ctx.path(C.LICENCES_FILE)}: run the licence step '
                                          '(build-relief.py build), then pack again.')
    n = len((ctx.lock or {}).get('tiles') or [])
    return {'built_from': f'{n} BlueTopo tiles', 'box': list(box), 'zooms': figures.zooms,
            'bytes': sum(f['bytes'] for f in files), 'licences': lic['licences'], 'files': files, 'settings': settings}


def _out_paths(ctx):
    return ctx.path(C.OUT_SEAFLOOR), ctx.path(C.OUT_SOURCES), ctx.path(C.OUT_BUILD)


def pack(ctx, records=None) -> dict:
    """The `pack` step (unit 'all'): every tile in <work>/tiles into the
    archives, seafloor.json, sources.json and build.json under <work>/out/.
    A shard (ctx.rows) packs only its whole bands and a shard record. A work
    folder that holds a joined build (out/join.json) is not packed over: its
    own tiles have only the top zooms, so a pack would replace the joined bands
    with empty ones."""
    cfg = ctx.cfg
    box = ctx.lock_box()
    out_dir, src_path, build_path = _out_paths(ctx)
    if ctx.rows is None and os.path.exists(ctx.path(JOIN_FILE)):
        raise C.BuildStop(C.EXIT_USAGE, f'{ctx.path(JOIN_FILE)} says out/ holds shards joined together: packing this folder\'s own '
                                        'tiles would replace their bands. Run pack.py join again to remake it, or remove '
                                        f'{JOIN_FILE} to pack this folder alone.')
    settings = C.manifest_settings(cfg)
    if ctx.rows is None:
        # The seam gates before any file is written (a shard's seams are checked at the join).
        check_seams([r for r in _all_records(ctx.work, records) if r['step'] == 'finalise'], cfg['gates'])
    # The join's build.json is made from every shard's records.
    extra = _shard_extra(ctx, records) if ctx.rows is not None else None
    res = pack_tiles(tiles_from_work(ctx.work), settings=settings, under_forecast=cfg['under_forecast'], box=box,
                     out_dir=out_dir, rows=ctx.rows, shard_extra=extra, log=ctx.log)
    outputs = {f'{C.OUT_SEAFLOOR}/{f["name"]}': f['sha256'] for f in res['files']}
    if ctx.rows is not None:
        outputs[f'{C.OUT_SEAFLOOR}/shard.json'] = C.sha256_file(os.path.join(out_dir, 'shard.json'))
        for p in (src_path, build_path):
            if os.path.exists(p): os.remove(p)
        return {'outputs': outputs, 'info': {'shard': list(ctx.rows), 'files': [f['name'] for f in res['files']],
                                             'bytes': res['bytes'], 'bands': res['bands']}}
    return _finish(ctx, res, settings, box, outputs, records)


def _records_bytes(ctx, res, settings, box, records):
    """sources.json and build.json for a packed (or joined) build, as bytes."""
    recs = _all_records(ctx.work, records)
    return (C.json_bytes(sources(ctx, res['figures'], res['files'], settings, box)),
            C.json_bytes(provenance(ctx, recs, res['figures'], res['files'], settings, shard_hosts=res.get('hosts'),
                                    shard_scenes=res.get('scene'), shard_changes=res.get('host_change'))))


def _finish(ctx, res, settings, box, outputs, records):
    out_dir, src_path, build_path = _out_paths(ctx)
    files = res['files']
    outputs[f'{C.OUT_SEAFLOOR}/{C.MANIFEST_NAME}'] = C.sha256_file(os.path.join(out_dir, C.MANIFEST_NAME))
    src, bld = _records_bytes(ctx, res, settings, box, records)
    outputs[C.OUT_SOURCES] = C.write_bytes(src_path, src)
    outputs[C.OUT_BUILD] = C.write_bytes(build_path, bld)
    return {'outputs': outputs, 'info': {'build': res['manifest']['build'], 'files': [f['name'] for f in files],
                                         'bytes': res['bytes'], 'bands': res['bands']}}


def _staged(folder):
    """The files a pack or join stages in out/seafloor/: archives, manifest, shard record."""
    if not os.path.isdir(folder): return set()
    return {fn for fn in os.listdir(folder) if C.FILE_NAME.match(fn) or fn in (C.MANIFEST_NAME, 'shard.json')}


def pack_again(ctx, records=None) -> dict:
    """verify's first check: make the staged build again in tmp/repack and compare
    it with out/ byte for byte: every archive, seafloor.json or shard.json, and
    (unless a shard) sources.json and build.json. A whole build or a shard is
    packed again from <work>/tiles with the same records; a joined build
    (out/join.json) is joined again from the same shard folders, after checking
    each shard.json is the one it was joined from. Returns {'same': bool,
    'files': {path in the work folder: bool}, 'build', 'why': [...]}; writes
    nothing outside tmp/."""
    cfg = ctx.cfg
    tmp = ctx.path(os.path.join(C.TMP_DIR, 'repack'))
    if os.path.isdir(tmp): shutil.rmtree(tmp)
    settings, box = C.manifest_settings(cfg), ctx.lock_box()
    out_dir = ctx.path(C.OUT_SEAFLOOR)
    why = []
    joined = ctx.rows is None and os.path.exists(ctx.path(JOIN_FILE))
    try:
        if joined:
            jr = _read_json(ctx.path(JOIN_FILE))
            if not isinstance(jr, dict) or not isinstance(jr.get('shards'), list) or not jr['shards']:
                raise C.BuildStop(C.EXIT_CHECK, f'{ctx.path(JOIN_FILE)} cannot be read: run pack.py join again.')
            for s in jr['shards']:
                p = os.path.join(s['dir'], 'shard.json')
                got = C.sha256_file(p) if os.path.exists(p) else None
                if got != s['shard_sha256']:   # named by its rows, not its folder: no path of this computer in a result
                    why.append(f'the shard.json of rows {s.get("rows")} is {"missing" if got is None else "not the one the build was joined from"}')
            if why:
                return {'same': False, 'files': {}, 'build': None, 'why': why}
            res, recs = _join_files(ctx, [s['dir'] for s in jr['shards']], tmp)
        else:
            extra = _shard_extra(ctx, records) if ctx.rows is not None else None
            res = pack_tiles(tiles_from_work(ctx.work), settings=settings, under_forecast=cfg['under_forecast'], box=box,
                             out_dir=tmp, rows=ctx.rows, shard_extra=extra, log=ctx.log)
            recs = records
        result = {}
        for fn in sorted(_staged(tmp) | _staged(out_dir)):
            a, b = os.path.join(tmp, fn), os.path.join(out_dir, fn)
            result[f'{C.OUT_SEAFLOOR}/{fn}'] = (os.path.exists(a) and os.path.exists(b) and C.sha256_file(a) == C.sha256_file(b))
        if ctx.rows is None:
            for rel, data in zip((C.OUT_SOURCES, C.OUT_BUILD), _records_bytes(ctx, res, settings, box, recs)):
                p = ctx.path(rel)
                result[rel] = os.path.exists(p) and C.sha256_file(p) == C.sha256_bytes(data)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    why += [f'{p} differs' for p, ok in result.items() if not ok]
    return {'same': bool(result) and all(result.values()), 'files': result,
            'build': (res['manifest'] or {}).get('build'), 'why': why}


def record_verify(ctx, result) -> str:
    """Writes verify's result (JSON) to <work>/run/verify.json with the build it
    checked (out/seafloor/seafloor.json's `build`), and returns its SHA-256.
    out/build.json is left as pack wrote it (its hash is in pack's record);
    publish copies the result into the build.json it publishes."""
    m = read_manifest(ctx.path(C.OUT_SEAFLOOR))
    return C.write_json(ctx.path(C.VERIFY_FILE), {**result, 'build': m['build']})


def verify_result(work, build):
    """run/verify.json's result if it names this build (without its format and
    build keys), else None: a result for another build, or one that does not say
    which build it checked, is not this build's."""
    v = _read_json(os.path.join(work, C.VERIFY_FILE))
    if not isinstance(v, dict) or v.get('build') != build: return None
    return {k: v[k] for k in sorted(v) if k not in ('format', 'build')}


# --- Publish ------------------------------------------------------------------------------

def publish(ctx) -> dict:
    """The `publish` command: the staged archives into site/map/seafloor/ first,
    then seafloor.json, then the files the old manifest listed and the new one
    does not are removed; then tools/relief/sources.json and build.json. A
    pilot (--box) and a shard are never published."""
    if ctx.box is not None or os.path.exists(ctx.path('run/pilot.json')):
        raise C.BuildStop(C.EXIT_USAGE, 'this work folder holds a pilot (--box): a pilot is never published. '
                                        'Run the full build in its own work folder, then publish.')
    out_dir, src_path, build_path = _out_paths(ctx)
    if ctx.rows is not None or os.path.exists(os.path.join(out_dir, 'shard.json')):
        raise C.BuildStop(C.EXIT_USAGE, 'this work folder holds a shard (--rows): join the shards first '
                                        '(pack.py join), then publish the joined build.')
    m = read_manifest(out_dir)
    if 'fixture' in m: raise C.BuildStop(C.EXIT_USAGE, 'a test fixture is never published.')
    src, rec = _read_json(src_path), _read_json(build_path)
    for label, r in (('sources.json', src), ('build.json', rec)):
        if not isinstance(r, dict) or r.get('files') != m['files']:
            raise C.BuildStop(C.EXIT_CHECK, f'out/{label} does not list the files seafloor.json lists: pack again, then publish.')
    if rec.get('build') != m['build']: raise C.BuildStop(C.EXIT_CHECK, 'out/build.json is for another build: pack again, then publish.')
    datas = {}
    for f in m['files']:
        with open(os.path.join(out_dir, f['name']), 'rb') as fh: data = fh.read()
        if C.sha256_bytes(data) != f['sha256'] or len(data) != f['bytes']:
            raise C.BuildStop(C.EXIT_CHECK, f'out/seafloor/{f["name"]} does not match the manifest: pack again, then publish.')
        datas[f['name']] = data
    dest = os.path.join(ctx.repo, 'site', 'map', 'seafloor')
    os.makedirs(dest, exist_ok=True)
    old = _read_json(os.path.join(dest, C.MANIFEST_NAME))
    outputs = {}
    for f in m['files']:   # the archives first: the live manifest never names a file that is not there
        p = os.path.join(dest, f['name'])
        if not (os.path.exists(p) and C.sha256_file(p) == f['sha256']):
            C.write_bytes(p, datas[f['name']])
            if C.sha256_file(p) != f['sha256']: raise C.BuildStop(C.EXIT_CHECK, f'{p} did not copy whole: publish again.')
        outputs[f'site/map/seafloor/{f["name"]}'] = f['sha256']
    with open(os.path.join(out_dir, C.MANIFEST_NAME), 'rb') as fh: mb = fh.read()
    outputs[f'site/map/seafloor/{C.MANIFEST_NAME}'] = C.write_bytes(os.path.join(dest, C.MANIFEST_NAME), mb)
    new = {f['name'] for f in m['files']}
    removed = []
    if isinstance(old, dict):
        for f in old.get('files') or []:
            n = f.get('name') if isinstance(f, dict) else None
            if isinstance(n, str) and C.FILE_NAME.match(n) and n not in new and os.path.exists(os.path.join(dest, n)):
                os.remove(os.path.join(dest, n)); removed.append(n)
    rel = os.path.join(ctx.repo, 'tools', 'relief')
    with open(src_path, 'rb') as fh: outputs['tools/relief/sources.json'] = C.write_bytes(os.path.join(rel, 'sources.json'), fh.read())
    # build.json as pack wrote it, with verify's result for this build (run/verify.json), or null.
    rec['verify'] = verify_result(ctx.work, m['build'])
    outputs['tools/relief/build.json'] = C.write_json(os.path.join(rel, 'build.json'), rec)
    if rec['verify'] is None:
        ctx.log(f'publish: build.json records verify as null: {ctx.path(C.VERIFY_FILE)} holds no result for build {m["build"]} '
                '(run build-relief.py verify first to record one)')
    ctx.log(f'publish: build {m["build"]}, {len(new)} files into site/map/seafloor/' + (f'; removed {", ".join(removed)}' if removed else ''))
    return {'outputs': outputs, 'info': {'build': m['build'], 'removed': removed,
                                         'verify': None if rec['verify'] is None else rec['verify'].get('passed')}}


# --- Joining shards -----------------------------------------------------------------------------

def join(ctx, shard_dirs) -> dict:
    """Joins shards: each shard folder (a shard's out/seafloor/, with its
    shard.json and band archives) gives its bands, unchanged; the top file is
    packed here from <work>/tiles (zooms 7 to 11). Writes <work>/out/ as pack
    does, and out/join.json: each shard folder and the SHA-256 of its
    shard.json, so verify (pack_again) can join the same shards again and a
    later pack here refuses to pack over the join. Every band is read back,
    and together they must be exactly the pinned pack.bands."""
    dirs = [os.path.abspath(d) for d in shard_dirs]
    out_dir = ctx.path(C.OUT_SEAFLOOR)
    if os.path.realpath(out_dir) in {os.path.realpath(d) for d in dirs}:
        raise C.BuildStop(C.EXIT_USAGE, f'{out_dir} is a shard given to join and the folder the join writes: the join would '
                                        'delete its shard.json. Join in a work folder of its own (--work), or copy that shard\'s '
                                        'out/seafloor/ somewhere else first.')
    shards = []
    for d in dirs:   # read before the join, which checks them all again
        rec = _read_json(os.path.join(d, 'shard.json'))
        if not isinstance(rec, dict): raise C.BuildStop(C.EXIT_MISSING, f'no shard.json in {d}')
        shards.append({'dir': d, 'rows': rec.get('rows'), 'shard_sha256': C.sha256_file(os.path.join(d, 'shard.json'))})
    res, recs = _join_files(ctx, dirs, out_dir)
    C.write_json(ctx.path(JOIN_FILE), {'format': C.FORMAT, 'build': res['manifest']['build'], 'shards': shards})
    settings = C.manifest_settings(ctx.cfg)
    outputs = {f'{C.OUT_SEAFLOOR}/{f["name"]}': f['sha256'] for f in res['files']}
    return _finish(ctx, res, settings, ctx.lock_box(), outputs, recs)


def _join_files(ctx, shard_dirs, out_dir):
    """The joined archives and seafloor.json in out_dir (stale ones there removed).
    Returns (the result as pack_tiles gives it, with the shards' machines in
    `hosts`, their scene summaries by level in `scene` and their accepted host
    changes in `host_change`; the shards' records)."""
    cfg = ctx.cfg
    settings = C.manifest_settings(cfg)
    box = ctx.lock_box()
    bands = settings['pack']['bands']
    if bands == 'auto': raise C.BuildStop(C.EXIT_USAGE, 'joining shards needs pack.bands pinned in config.json, as the shards had.')
    os.makedirs(out_dir, exist_ok=True)
    got, figs, recs, hosts, scenes, changes = {}, TileFigures(settings['option']), [], [], {}, []
    # build.json's lock and code, and sources.json's credits, are this folder's: every shard must be built from the same.
    own_lock, own_code = lock_sha256(ctx), code_sha256s(ctx)
    own_lic = _licence_outputs(_records_on_disk(ctx.work))
    for d in shard_dirs:
        rec = _read_json(os.path.join(d, 'shard.json'))
        if not isinstance(rec, dict): raise C.BuildStop(C.EXIT_MISSING, f'no shard.json in {d}')
        if rec.get('settings') != settings:
            raise C.BuildStop(C.EXIT_CHECK, f'{d} was made with other settings than config.json here: every shard must use the same.')
        what = [w for w, same in (('inputs (lock)', rec.get('lock_sha256') == own_lock), ('code', rec.get('code') == own_code),
                                  ('licence tally', _licence_outputs(rec.get('records') or []) == own_lic)) if not same]
        if what:
            raise C.BuildStop(C.EXIT_CHECK, f'{d} was built from other {" and ".join(what)} than the top file here: build every '
                                            'shard and the top file from the same tools/relief/inputs.lock.json and the same '
                                            'commit of tools/relief, then join again.')
        for f in rec['files']:
            with open(os.path.join(d, f['name']), 'rb') as fh: data = fh.read()
            if C.sha256_bytes(data) != f['sha256']: raise C.BuildStop(C.EXIT_CHECK, f'{d}/{f["name"]} does not match its shard record.')
            k = _band_number(bands, f['rows'])
            if k in got: raise C.BuildStop(C.EXIT_CHECK, f'band {f["rows"]} comes from two shards.')
            got[k] = (f, data)
        figs.merge(rec['figures'])
        recs += [r for r in rec.get('records') or [] if isinstance(r, dict)]
        # Its machines, its levels' scenes and its host changes are in its own folder only (a shard made before
        # they were carried has none).
        hosts += [h for h in rec.get('hosts') or [] if isinstance(h, dict)]
        changes += [c for c in rec.get('host_change') or [] if isinstance(c, dict)]
        sc = rec.get('scene') if isinstance(rec.get('scene'), dict) else {}
        for lv in sorted(sc): scenes.setdefault(lv, []).append(sc[lv])
    missing = [b for i, b in enumerate(bands, 1) if i not in got]
    if missing: raise C.BuildStop(C.EXIT_MISSING, f'no shard holds bands {missing}.')
    # The seam gates over every block, the shards' and this folder's, before any file is written.
    check_seams([r for r in _all_records(ctx.work, recs) if r['step'] == 'finalise'], cfg['gates'])
    tiles = tiles_from_work(ctx.work)
    top = Tiles()
    for t in tiles.keys():
        if t[0] <= C.TOP_ZOOMS[1]: top.add(t, tiles.src[t])
    index, topfig = scan(top, box, settings['option'])
    figs.merge(topfig.as_json())
    meta = metadata(settings, 'top', C.TOP_ZOOMS, None)
    data = write_archive(top, top.keys(), zooms=C.TOP_ZOOMS, bounds=box, meta=meta)
    read_back(data, {t: v[0] for t, v in index.items()}, zooms=C.TOP_ZOOMS, bounds=box, meta=meta, label='the top file')
    cap, total_cap = settings['pack']['file_cap_bytes'], settings['pack']['total_cap_bytes']
    if len(data) >= cap: raise C.BuildStop(C.EXIT_CHECK, f'the top file is {len(data)} bytes: the cap is {cap}.')
    sha = C.sha256_bytes(data)
    files = [{'name': C.file_name('top', sha), 'kind': 'top', 'zooms': list(C.TOP_ZOOMS), 'rows': None, 'bounds': list(box),
              'bytes': len(data), 'sha256': sha}]
    C.write_bytes(os.path.join(out_dir, files[0]['name']), data)
    from pmtiles.reader import MemorySource, all_tiles
    for k in sorted(got):
        f, bdata = got[k]
        meta = metadata(settings, 'band', C.BAND_ZOOMS, f['rows'])
        expect = {t: C.sha256_bytes(bytes(b)) for t, b in all_tiles(MemorySource(bdata))}
        read_back(bdata, expect, zooms=C.BAND_ZOOMS, bounds=band_bounds(box, f['rows']), meta=meta, label=f'band {f["rows"]}')
        C.write_bytes(os.path.join(out_dir, f['name']), bdata)
        files.append(dict(f))
    total = sum(f['bytes'] for f in files)
    if total > total_cap: raise C.BuildStop(C.EXIT_CHECK, f'the files add up to {total} bytes: the cap is {total_cap}.')
    names = [f['name'] for f in files]
    m = {'format': C.FORMAT, 'build': C.build_id(names), 'tileSize': C.MAP_TILE_SIZE, 'minzoom': C.MIN_ZOOM,
         'maxzoom': C.MAX_ZOOM, 'bounds': list(box), 'under_forecast': cfg['under_forecast'], 'option': settings['option'],
         'settings': settings, 'files': files}
    problems = C.validate_manifest(m)
    if problems: raise C.BuildStop(C.EXIT_CHECK, 'the joined manifest breaks its contract: ' + '; '.join(problems))
    C.write_json(os.path.join(out_dir, C.MANIFEST_NAME), m)
    _remove_stale(out_dir, set(names) | {C.MANIFEST_NAME})
    res = {'files': files, 'bands': [got[k][0]['rows'] for k in sorted(got)], 'figures': figs, 'bytes': total, 'manifest': m,
           'hosts': hosts, 'scene': scenes, 'host_change': changes}
    return res, recs


# --- Test fixtures ------------------------------------------------------------------------------

def _half_up(v): return int(math.floor(v + 0.5))


def view_tiles(lon, lat, zoom, zooms=(C.MIN_ZOOM, C.MAX_ZOOM), margin=FIXTURE_MARGIN, steps=FIXTURE_STEPS):
    """The tiles a phone-sized view asks for at map zoom zoom + each step (a
    256-px raster source asks for round(map zoom + 1), MapLibre's rule), with
    the zoom below as placeholders, over the screen times margin."""
    cx, cy = C.lonlat_to_tile(lon, lat, 0)
    out = set()
    for zm in (zoom + s for s in steps):
        tz = min(max(_half_up(zm + 1), zooms[0]), zooms[1])
        # Half the screen as a share of the world, which MapLibre draws 512 CSS px wide at map zoom 0.
        hx = PHONE_CSS[0] / 2 * margin / (512 * 2 ** zm)
        hy = PHONE_CSS[1] / 2 * margin / (512 * 2 ** zm)
        for z in (tz - 1, tz):
            if z < zooms[0]: continue
            n = 2 ** z
            x0, x1 = math.floor((cx - hx) * n), math.floor((cx + hx) * n)
            y0, y1 = math.floor((cy - hy) * n), math.floor((cy + hy) * n)
            out |= {(z, x, y) for y in range(max(y0, 0), min(y1, n - 1) + 1) for x in range(max(x0, 0), min(x1, n - 1) + 1)}
    return out


def fixture_selection(box, views=FIXTURE_VIEWS):
    """The tiles a fixture keeps: zooms 7 to FIXTURE_WHOLE_MAX_Z over the whole
    box, and each view's screen (view_tiles)."""
    keep = set()
    for z in range(C.MIN_ZOOM, FIXTURE_WHOLE_MAX_Z + 1):
        x0, y0, x1, y1 = C.box_tiles(box, z)
        keep |= {(z, x, y) for y in range(y0, y1) for x in range(x0, x1)}
    for _, lon, lat, zoom in views: keep |= view_tiles(lon, lat, zoom)
    return keep


def gap_tile(views=FIXTURE_VIEWS):
    """The z14 tile in the middle of the GAP view: left out of a fixture on purpose."""
    for name, lon, lat, _ in views:
        if name == FIXTURE_GAP:
            x, y = C.lonlat_to_tile(lon, lat, C.MAX_ZOOM)
            return (C.MAX_ZOOM, int(x), int(y))
    raise C.BuildStop(C.EXIT_USAGE, f'no {FIXTURE_GAP} view: name the tile to leave out with --left-out Z/X/Y')


def _fixture_settings(settings, bands):
    s = copy.deepcopy(settings)
    s['pack']['bands'] = [list(b) for b in bands]
    return s


def _readme_sources(rows):
    lines = ['| Source file | SHA-256 |', '|---|---|']
    lines += [f'| `{p}` | `{h}` |' for p, h in rows]
    return '\n'.join(lines)


def _views_text(views, left):
    out = []
    for name, lon, lat, zoom in views:
        extra = f'; tile {"/".join(map(str, left))} is left out' if name == FIXTURE_GAP else ''
        out.append(f'- {name}: {lon}, {lat} at map zoom {zoom:g}{extra}')
    return '\n'.join(out)


def _sizes_text(res, folder):
    mb = os.path.getsize(os.path.join(folder, C.MANIFEST_NAME))
    lines = [f'- `{f["name"]}`: {f["bytes"]} bytes, zooms {f["zooms"][0]} to {f["zooms"][1]}'
             + (f', z10 rows {f["rows"][0]} to {f["rows"][1]}' if f['rows'] else '') for f in res['files']]
    lines.append(f'- `seafloor.json`: {mb} bytes')
    lines.append(f'- in all: {res["bytes"] + mb} bytes (the cap for a fixture is {FIXTURE_CAP_BYTES})')
    return '\n'.join(lines)


def _selection_text():
    """fixture_selection() in words, for a fixture's README."""
    if tuple(FIXTURE_STEPS) == (0,): at = 'at its own map zoom'
    else: at = 'at map zooms ' + ', '.join(f'{s:+g}' for s in FIXTURE_STEPS) + " from the view's"
    return (f'- zooms 7 to {FIXTURE_WHOLE_MAX_Z} over the whole box (the map\'s first view of the whole Bay), and\n'
            f'  each test view\'s screen {at}: a phone screen, {PHONE_CSS[0]} x {PHONE_CSS[1]} CSS\n'
            f'  pixels, times {FIXTURE_MARGIN:g} each way, in the zoom of tiles the map asks for there\n'
            f'  (round(map zoom + 1), at most {C.MAX_ZOOM}) and the zoom below, which it shows while\n'
            f'  they load. A test that moves the map off a view\'s screen finds no tile there\n'
            f'  (the map then shows the depth)')


def _work_note(src_dir):
    if _label(src_dir).startswith('site/'): return ''
    return ('\nIt was cut from a work folder\'s staged build (a pilot\'s, or one not yet\npublished), not from '
            '`site/map/seafloor/`: once the seafloor is published,\ncut it again from there.')


def _check_fixture_size(res, folder):
    total = res['bytes'] + os.path.getsize(os.path.join(folder, C.MANIFEST_NAME))
    if total > FIXTURE_CAP_BYTES:
        raise C.BuildStop(C.EXIT_CHECK, f'the fixture is {total} bytes: the cap is {FIXTURE_CAP_BYTES}. Use fewer views '
                                        '(FIXTURE_VIEWS in pack.py) or a smaller margin.')
    return total


def _rel(p):
    """A folder's path for a log line: from the repository's top when it is inside it."""
    a = os.path.abspath(p)
    return os.path.relpath(a, C.REPO) if a.startswith(C.REPO + os.sep) else a


def _label(p):
    """A folder's name for a file that may be committed: its path from the
    repository's top when it is inside it, else `<work>/out/seafloor` for a work
    folder's staged build and `<outside the repository>` for anything else.
    Never a local absolute path (it would name the machine's folders)."""
    a = os.path.abspath(p)
    if a.startswith(C.REPO + os.sep): return os.path.relpath(a, C.REPO).replace(os.sep, '/')
    if a.replace(os.sep, '/').endswith('/' + C.OUT_SEAFLOOR): return '<work>/' + C.OUT_SEAFLOOR
    return '<outside the repository>'


def stub_palette(colour: dict):
    """RGBA for each depth code of depth.pmtiles (red x 0.25 m; 0 and above
    240 are not drawn): option A's colour with no light (S = 1, f = 1), made
    with Python's math as compose's tables are."""
    import numpy as np
    stops = colour['ramp_m']
    rgb = [[int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)] for h in colour['ramp_hex']]

    def interp(d, k):
        if d <= stops[0]: return rgb[0][k]
        for i in range(1, len(stops)):
            if d <= stops[i]:
                t = (d - stops[i - 1]) / (stops[i] - stops[i - 1])
                return rgb[i - 1][k] + (rgb[i][k] - rgb[i - 1][k]) * t
        return rgb[-1][k]

    def s2l(c): return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    def l2s(c): return c * 12.92 if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055
    s = colour['shoulder']

    def shoulder(v): return v if v <= s else s + (1 - s) * (1 - math.exp(-(v - s) / (1 - s)))
    pal = np.zeros((256, 4), np.uint8)
    for q in range(1, 241):
        d = q * 0.25
        pal[q, :3] = [min(255, max(0, _half_up(255 * l2s(shoulder(s2l(interp(d, k))))))) for k in range(3)]
        pal[q, 3] = 255
    return pal


def make_stub(depth_path=DEPTH_PMTILES, out_dir=STUB_DIR, views=FIXTURE_VIEWS, log=C.default_log) -> dict:
    """The stub fixture: site/map/depth.pmtiles coloured through the seafloor's
    ramp (option A with no light), zooms 7 to 12 from its own tiles and z13
    and z14 from its z12 tiles scaled up, cut like a fixture, with the GAP
    view's middle z14 tile left out."""
    import numpy as np
    from pmtiles.reader import MmapSource, Reader
    cfg = C.load_config()
    with open(depth_path, 'rb') as fh:
        depth_sha = C.sha256_file(depth_path)
        rd = Reader(MmapSource(fh))
        h = rd.header()
        box = [h['min_lon_e7'] / 1e7, h['min_lat_e7'] / 1e7, h['max_lon_e7'] / 1e7, h['max_lat_e7'] / 1e7]
        pal = stub_palette(cfg['colour'])
        cache = {}

        def codes(z, x, y):
            if (z, x, y) not in cache:
                b = rd.get(z, x, y)
                cache[(z, x, y)] = None if b is None else C.decode_webp(b)[..., 0]
            return cache[(z, x, y)]
        left = gap_tile(views)
        tiles = Tiles()
        for t in sorted(fixture_selection(box, views), key=tileid):
            z, x, y = t
            if t == left: continue
            if z <= 12:
                c = codes(z, x, y)
            else:
                k = 2 ** (z - 12)
                p = codes(12, x // k, y // k)
                if p is None: continue
                s = C.TILE // k
                c = np.repeat(np.repeat(p[(y % k) * s:(y % k + 1) * s, (x % k) * s:(x % k + 1) * s], k, 0), k, 1)
            if c is None: continue
            rgba = pal[c]
            if not rgba[..., 3].any(): continue
            tiles.add(t, C.encode_tile(np.ascontiguousarray(rgba), cfg['webp']))
        parent = (12, left[1] >> 2, left[2] >> 2)
        pc = codes(*parent)
        if pc is None or not pal[pc][..., 3].any():
            raise C.BuildStop(C.EXIT_CHECK, f'the tile to leave out, {"/".join(map(str, left))}, has no water in depth.pmtiles: '
                                            f'move the {FIXTURE_GAP} view onto open water.')
    settings = _fixture_settings(C.manifest_settings(cfg), STUB_BANDS)
    fixture = {'kind': 'stub', 'from': f'site/map/depth.pmtiles (SHA-256 {depth_sha[:16]}...): its depths through the seafloor ramp, '
                                       'no light; z13 and z14 are its z12 scaled up. A stand-in for the browser tests, not the seafloor.',
               'left_out': list(left)}
    os.makedirs(out_dir, exist_ok=True)
    res = pack_tiles(tiles, settings=settings, under_forecast=cfg['under_forecast'], box=box, out_dir=out_dir,
                     fixture=fixture, name=NAME + ' (test stub)',
                     changes='A test stand-in, not the seafloor: the depth tiles of the Hot Map coloured through the '
                             'seafloor colour ramp with no light, the finest zoom scaled up for the two zooms above it',
                     log=log)
    total = _check_fixture_size(res, out_dir)
    readme = f"""# Seafloor stub fixture (made by a script; do not edit)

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
{_selection_text()};
- zooms 7 to 12 are the depth tiles' own pictures; z13 and z14 are cut from
  the z12 picture and scaled up 2 and 4 times (nearest pixel);
- a pixel is drawn (alpha 255) where the depth tile draws it (red 1 to 240),
  in option A's colour for that depth with no light; elsewhere alpha 0;
- WebP as the build writes it (quality {cfg['webp']['quality']}, lossless alpha), packed by
  the build's own `pack_tiles` into a top file and three bands
  ({json.dumps(STUB_BANDS)}), so the router's choice of band is tested;
- **one water tile is left out on purpose**: `{'/'.join(map(str, left))}`, the
  middle z14 tile of the GAP view (`fixture.left_out` in `seafloor.json`).
  The map must answer it with the empty tile, show the depth there, and keep
  going.

Views:
{_views_text(views, left)}

Files:
{_sizes_text(res, out_dir)}

## Sources

The unit tests check these still match (`tests/seafloor-files.test.mjs`): if
`site/map/depth.pmtiles` changes, run the command above again.

{_readme_sources([('site/map/depth.pmtiles', depth_sha)])}
"""
    C.write_bytes(os.path.join(out_dir, 'README.md'), readme.encode('utf-8'))
    log(f'stub: {_rel(out_dir)}: {len(res["files"])} files, {total} bytes, tile {"/".join(map(str, left))} left out')
    return res


def cut_fixture(src_dir, out_dir, views=FIXTURE_VIEWS, left_out=None, log=C.default_log) -> dict:
    """A real fixture cut from a build's files (C7): the tiles around the test
    views, one named water tile left out on purpose, packed into the source's
    band rows; 3.5 MB or less; its README records the SHA-256 of every file it
    was cut from."""
    m = read_manifest(src_dir)
    if 'fixture' in m and m['fixture']['kind'] != 'example':
        raise C.BuildStop(C.EXIT_USAGE, f'{src_dir} is a fixture itself: cut from a build (site/map/seafloor/ or out/seafloor/).')
    src_rows = []
    for f in m['files']:
        p = os.path.join(src_dir, f['name'])
        if not os.path.exists(p) or C.sha256_file(p) != f['sha256']:
            raise C.BuildStop(C.EXIT_CHECK, f'{p} is missing or does not match the manifest.')
        src_rows.append((f'{_label(src_dir)}/{f["name"]}', f['sha256']))
    every = tiles_from_archives(src_dir, m)
    left = tuple(left_out) if left_out else gap_tile(views)
    if left not in every:
        raise C.BuildStop(C.EXIT_USAGE, f'tile {"/".join(map(str, left))} is not in {src_dir}: the tile left out must be a water '
                                        'tile the build made. Name another with --left-out Z/X/Y.')
    keep = fixture_selection(m['bounds'], views) - {left}
    tiles = Tiles()
    for t in sorted(keep, key=tileid):
        if t in every: tiles.add(t, every.src[t])
    bands = [f['rows'] for f in m['files'] if f['rows'] is not None]
    settings = _fixture_settings(m['settings'], bands)
    fixture = {'kind': 'cut', 'from': f'build {m["build"]} ({_label(src_dir)})', 'left_out': list(left)}
    os.makedirs(out_dir, exist_ok=True)
    res = pack_tiles(tiles, settings=settings, under_forecast=m['under_forecast'], box=m['bounds'], out_dir=out_dir,
                     fixture=fixture, name=NAME + ' (test fixture)', log=log)
    total = _check_fixture_size(res, out_dir)
    readme = f"""# Seafloor test fixture (made by a script; do not edit)

A cut of the seafloor for the browser tests (`npm run test:seafloor`), served
at `/map/seafloor/`. It has the shape of `site/map/seafloor/`: `seafloor.json`
and the archives it lists. Relative depth only; not for navigation.

Made by `python -I tools/relief/pack.py fixture --from {_label(src_dir)} --out {_label(out_dir)}`
from build `{m['build']}`:
- the build's own tiles, byte for byte, where the build drew water:
{_selection_text()};
- packed into the build's own band rows, so a tile is in the same band;
- **one water tile is left out on purpose**: `{'/'.join(map(str, left))}`
  (`fixture.left_out` in `seafloor.json`). The map must answer it with the
  empty tile, show the depth there, and keep going.

Views:
{_views_text(views, left)}

Files:
{_sizes_text(res, out_dir)}

## Sources

The files it was cut from. The unit tests check that they are the files in
`site/map/seafloor/` (`tests/seafloor-files.test.mjs`), so after a rebuild
this fixture must be cut again.{_work_note(src_dir)}

Build: `{m['build']}`

{_readme_sources(src_rows)}
"""
    C.write_bytes(os.path.join(out_dir, 'README.md'), readme.encode('utf-8'))
    log(f'fixture: {_rel(out_dir)}: {len(res["files"])} files, {total} bytes, tile {"/".join(map(str, left))} left out')
    return res


# --- Command line -----------------------------------------------------------------------------

def _zxy(text):
    m = re.match(r'^(\d+)/(\d+)/(\d+)$', text or '')
    if not m: raise argparse.ArgumentTypeError('give a tile as Z/X/Y')
    return tuple(int(v) for v in m.groups())


def main(argv=None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if argv and argv[0] == '--stub': argv[0] = 'stub'
    ap = argparse.ArgumentParser(prog='pack.py', description=__doc__.split('\n\n')[0])
    sub = ap.add_subparsers(dest='cmd', required=True)
    s = sub.add_parser('stub', help='make the stub fixture from site/map/depth.pmtiles')
    s.add_argument('--depth', default=DEPTH_PMTILES)
    s.add_argument('--out', default=STUB_DIR)
    f = sub.add_parser('fixture', help='cut a test fixture from a build')
    f.add_argument('--from', dest='src', required=True, help='a folder like site/map/seafloor/ (or <work>/out/seafloor/)')
    f.add_argument('--out', required=True, help='the fixture folder, such as tests/fixtures/seafloor-<date>/')
    f.add_argument('--left-out', type=_zxy, help='the water tile to leave out on purpose (default: the middle of the GAP view)')
    c = sub.add_parser('check', help='read a folder like site/map/seafloor/ back')
    c.add_argument('dir')
    j = sub.add_parser('join', help='join shards into one build in <work>/out/')
    j.add_argument('--work', default=os.path.expanduser(C.DEFAULT_WORK))
    j.add_argument('--cache', default=os.path.expanduser(C.DEFAULT_CACHE))
    j.add_argument('--config', default=C.CONFIG_PATH)
    j.add_argument('--shard', action='append', required=True, help="a shard's out/seafloor/ folder (give each)")
    a = ap.parse_args(argv)
    try:
        if a.cmd == 'stub': make_stub(a.depth, a.out)
        elif a.cmd == 'fixture': cut_fixture(a.src, a.out, left_out=a.left_out)
        elif a.cmd == 'check': check_folder(a.dir)
        elif a.cmd == 'join':
            lock = _read_json(C.LOCK_PATH)
            ctx = C.Context(work=os.path.abspath(a.work), cache=a.cache, cfg=C.load_config(a.config), lock=lock)
            join(ctx, a.shard)
    except C.BuildStop as e:
        print(e.message, file=sys.stderr)
        return e.code
    return C.EXIT_OK


if __name__ == '__main__':
    sys.exit(main())
