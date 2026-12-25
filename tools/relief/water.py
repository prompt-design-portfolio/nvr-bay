"""Part P5 of the seafloor build: the chart water, the grid, the Bay coverage
and the coarse depth layer (tools/relief/README.md, Contracts C3 to C6).

    step      function                           writes
    water     water_tile(ctx, level, z, x, y)    water/<level>/<zt>-<x>-<y>.npz (nothing if dry)
    grid      grid(ctx, level)                   grid/<level>.json
    coverage  coverage(ctx)                      coverage/bay.npz
    coarse    coarse(ctx)                        coarse/coarse.npz

The runner (build-relief.py) calls these, one unit at a time; nothing here is
run by hand. Each returns {'outputs': {path in the work folder: hash},
'info': {...}} and writes only the paths it returns.

The water is the map's own outline: NOAA's chart tiles (every group's
bay*.pmtiles), decoded by tools/depth/build-depth.py chart_shapes() and drawn
4 x 4 times finer than a fine pixel with the rule that depth.pmtiles and
shore.pmtiles use, so the seafloor stops where the map's water stops.
build-depth.py is loaded as it is and never edited.

The box is ctx.box when the runner gives one (a pilot), else the lock's box:
the same box the runner hands C.units() for the water step.
"""
from __future__ import annotations

import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import contract as C  # noqa: E402

# --- Constants of this part (not settings; tools/relief/README.md C1) ----------------

# The chart's depth band is read at the pixel's sub-sample 2 of 4 in each
# direction, as build-depth.py one_tile() does (cov5[mid::SUPER, mid::SUPER]), so
# DRVAL1 here is the value depth.pmtiles used for the same place.
DRVAL_SUB = C.SUPER // 2

# The Bay coverage, after tools/build-water-mask.mjs (its --group run):
MOUTH_EXTEND_DEG = 0.03   # the mouth line is carried 0.03 degrees (about 3 km) on at each end
SEED_WEST_KM = 10.0       # the flood starts 10 km west of the mouth line's middle (open Bay)
OCEAN_EAST_KM = 15.0      # the Atlantic test point: 15 km east of the line's first end
KM_PER_DEG = 111.32
WALL_HALF_PX = 3.0        # the wall reaches 3 coverage cells (about 90 m) to the Atlantic side of the line
NEAR_PX = 200             # how far (cells, about 6 km) to look for water around the seed and the Atlantic point

# A coarse fill takes a value only where the Gaussian has at least this much
# weight on cells with a depth (as the prototype's nconv: 1e-4).
FILL_MIN_WEIGHT = 1e-4

WATER_ARRAYS = {'count': 'uint8', 'drval1': 'float32', 'origin': 'int64'}


def _np():
    import numpy as np
    return np


# --- The box, files and small helpers ----------------------------------------------

def _box(ctx) -> tuple:
    """The box the water, grid, coverage and coarse layer cover (see the module notes)."""
    return tuple(float(v) for v in (ctx.box if ctx.box else ctx.lock_box()))


def block_sum(a, k: int):
    """Sums of k x k blocks of a 2-D array, as explicit sums of slices in a
    fixed order (C11: the same bytes on every run). Shape (H // k, W // k)."""
    np = _np()
    H, W = a.shape
    if H % k or W % k: raise ValueError(f'{a.shape} is not a multiple of {k}')
    acc = np.zeros((H // k, W // k), dtype=np.float64 if a.dtype.kind == 'f' else np.int64)
    for i in range(k):
        for j in range(k):
            acc += a[i::k, j::k]
    return acc


def read_water(path: str, lvl, z, x, y) -> dict:
    """A water tile as C5.3 has it: count, drval1 and origin, checked."""
    np = _np()
    a = C.load_arrays(path)
    if set(a) != set(WATER_ARRAYS): raise ValueError(f'{path}: arrays {sorted(a)}, not {sorted(WATER_ARRAYS)}')
    for k, dt in WATER_ARRAYS.items():
        if a[k].dtype != np.dtype(dt): raise ValueError(f'{path}: {k} is {a[k].dtype}, not {dt}')
    if a['count'].shape != (C.WATER_PX, C.WATER_PX) or a['drval1'].shape != a['count'].shape:
        raise ValueError(f'{path}: not {C.WATER_PX} x {C.WATER_PX}')
    r0, c0, _ = C.tile_px(lvl, z, x, y)
    if a['origin'].tolist() != [r0, c0]: raise ValueError(f'{path}: origin {a["origin"].tolist()}, not {[r0, c0]}')
    return a


def _wet_tiles(ctx, box, lvl):
    """(z, x, y, path) of every water tile over the box that has a file (is wet), in (y, x) order."""
    out = []
    for z, x, y in C.water_tiles(box, lvl):
        p = ctx.path(C.water_path(lvl, z, x, y))
        if os.path.exists(p): out.append((z, x, y, p))
    return out


def _remove(path):
    try: os.remove(path)
    except FileNotFoundError: pass


# --- Charts ------------------------------------------------------------------------

class ChartReader:
    """One chart file's tiles. get(z, x, y) gives the same bytes as pmtiles'
    Reader.get, which build-depth.py chart_readers() uses, but keeps the header
    and the directories it has read: Reader.get reads and decodes them again for
    every tile, which was most of the time of a water tile."""

    def __init__(self, path: str):
        from pmtiles.reader import MmapSource
        from pmtiles.tile import deserialize_header
        self.path = path
        self._file = open(path, 'rb')
        self._get = MmapSource(self._file)
        self._header = deserialize_header(self._get(0, 127))
        self._dirs = {}

    def get(self, z, x, y):
        from pmtiles.tile import deserialize_directory, find_tile, zxy_to_tileid
        tile_id = zxy_to_tileid(z, x, y)
        h = self._header
        offset, length = h['root_offset'], h['root_length']
        for _ in range(4):  # the most directory levels a PMTiles v3 file has
            d = self._dirs.get((offset, length))
            if d is None: d = self._dirs[(offset, length)] = deserialize_directory(self._get(offset, length))
            e = find_tile(d, tile_id)
            if not e: return None
            if e.run_length == 0:
                offset, length = h['leaf_directory_offset'] + e.offset, e.length
            else:
                return self._get(h['tile_data_offset'] + e.offset, e.length)
        return None

    def close(self):
        self._file.close()


_READERS = {}
_CHART_SHA = {}


def charts(ctx):
    """build-depth.py as a module and a reader for each chart file, in its
    order, after checking the files against the lock (C5.1 `charts`)."""
    bd = C.load_build_depth(ctx.repo)
    if not ctx.lock: raise C.BuildStop(C.EXIT_MISSING, 'no inputs.lock.json: run `build-relief.py lock` first')
    want = ctx.lock.get('charts') or {}
    paths = bd.chart_files()
    rels = [os.path.relpath(p, ctx.repo).replace(os.sep, '/') for p in paths]
    if sorted(rels) != sorted(want):
        raise C.BuildStop(C.EXIT_CHECK, f'the chart files ({", ".join(rels) or "none"}) are not the ones inputs.lock.json '
                                        f'names ({", ".join(sorted(want)) or "none"}): run `build-relief.py lock` again')
    for p, r in zip(paths, rels):
        st = os.stat(p); k = (p, st.st_size, st.st_mtime_ns)
        if k not in _CHART_SHA: _CHART_SHA[k] = C.sha256_file(p)
        if _CHART_SHA[k] != want[r]:
            raise C.BuildStop(C.EXIT_CHECK, f'{r} has changed since inputs.lock.json was made: run `build-relief.py lock` again')
    readers = []
    for p in paths:
        if p not in _READERS: _READERS[p] = ChartReader(p)
        readers.append(_READERS[p])
    return bd, readers


def chart_water(bd, readers, x: int, y: int):
    """The chart water of zoom-12 tile (x, y) at the fine level:
    count uint8 (2048, 2048), 0 to 16: how many of the pixel's 4 x 4 sub-samples
      lie in the water rule (d5 | (d4 & ~cov5)) & ~(l5 | (l4 & ~cov5)), exactly
      as the prototype's prep.py water_block() and build-depth.py one_tile();
    drval1 float32 (2048, 2048): the chart's DRVAL1 under the pixel, the fine
      chart's where the fine chart covers the place, else the coarse chart's;
      NaN where there is no depth area (and everywhere in a dry tile)."""
    np = _np()
    from rasterio import features
    from rasterio.transform import from_origin
    n, S = C.WATER_PX, C.SUPER
    fine = n * S
    count = np.zeros((n, n), np.uint8)
    drval1 = np.full((n, n), np.nan, np.float32)
    shapes = bd.chart_shapes(readers, x, y)
    if not shapes['depth4'] and not shapes['depth5']: return count, drval1  # the rule gives no water
    tx0, ty0, tx1, ty1 = bd.tile_bounds(12, x, y)
    res = C.LEVELS['fine'].merc_px_m
    tf = from_origin(tx0, ty1, res / S, res / S)

    def mask(k):
        if not shapes[k]: return np.zeros((fine, fine), bool)
        return features.rasterize(((g, 1) for g, _ in shapes[k]), out_shape=(fine, fine), transform=tf, fill=0,
                                  dtype='uint8').astype(bool)

    d4, d5, l4, l5 = mask('depth4'), mask('depth5'), mask('land4'), mask('land5')
    cov5 = d5 | l5
    w = (d5 | (d4 & ~cov5)) & ~(l5 | (l4 & ~cov5))
    del d4, d5, l4, l5
    # The 4 x 4 sub-samples of each pixel added up: the same numbers as
    # w.reshape(n, S, n, S).sum(axis=(1, 3)), about 20 times faster.
    u = w.view(np.uint8)
    r = u[0::S] + u[1::S]
    for i in range(2, S): r += u[i::S]
    count = r[:, 0::S] + r[:, 1::S]
    for j in range(2, S): count += r[:, j::S]
    del w, u, r
    if not count.any(): return count, drval1

    def band(k):  # as build-depth.py one_tile() band(): the value under each pixel's centre
        out = np.full((n, n), np.nan, np.float32)
        vals = [(g, float(v)) for g, v in shapes[k] if v is not None]
        if not vals: return out
        return features.rasterize(vals, out_shape=(n, n), transform=from_origin(tx0, ty1, res, res), fill=np.nan,
                                  dtype='float32', all_touched=False)

    drval1 = np.where(cov5[DRVAL_SUB::S, DRVAL_SUB::S], band('depth5'), band('depth4')).astype(np.float32)
    return count, drval1


def _low_water(ctx, z, x, y):
    """A low water tile (zoom 9) from the 8 x 8 fine pixels under each low pixel (C5.3)."""
    np = _np()
    fine, low = C.LEVELS['fine'], C.LEVELS['low']
    f = 2 ** (fine.pz - low.pz)          # fine pixels per low pixel edge: 8
    per = C.WATER_PX // f                # low pixels per fine water tile: 256
    have = set(C.water_tiles(_box(ctx), fine))
    count = np.zeros((C.WATER_PX, C.WATER_PX), np.uint8)
    drval1 = np.full((C.WATER_PX, C.WATER_PX), np.nan, np.float32)
    k = 2 ** (fine.zt - z)
    for zc, cx, cy in C.children(z, x, y, fine.zt):
        p = ctx.path(C.water_path(fine, zc, cx, cy))
        if (zc, cx, cy) not in have or not os.path.exists(p): continue
        a = read_water(p, fine, zc, cx, cy)
        r, c = (cy - y * k) * per, (cx - x * k) * per
        s = block_sum(a['count'].astype(np.int64), f)
        count[r:r + per, c:c + per] = ((s + f * f // 2) // (f * f)).astype(np.uint8)
        drval1[r:r + per, c:c + per] = a['drval1'][f // 2::f, f // 2::f]
    return count, drval1


def water_tile(ctx, level, z, x, y) -> dict:
    """Step `water`: the water of one water tile (C5.3). A dry tile writes no
    file (and removes one an earlier run wrote)."""
    np = _np()
    L = C.level(level)
    if z != L.zt: raise ValueError(f'a {L.name} water tile is at zoom {L.zt}, not {z}')
    rel = C.water_path(L, z, x, y)
    if L.name == 'fine':
        bd, readers = charts(ctx)
        count, drval1 = chart_water(bd, readers, x, y)
    else:
        count, drval1 = _low_water(ctx, z, x, y)
    wet = count > 0
    info = {'wet_px': int(wet.sum()), 'water_sum': int(count.sum(dtype=np.int64)),
            'wet_px_without_drval1': int((wet & np.isnan(drval1)).sum())}
    if not wet.any():
        _remove(ctx.path(rel))
        return {'outputs': {}, 'info': info}
    r0, c0, _ = C.tile_px(L, z, x, y)
    h = C.save_arrays(ctx.path(rel), count=count, drval1=drval1, origin=np.array([r0, c0], np.int64))
    return {'outputs': {rel: h}, 'info': info}


# --- Grid ----------------------------------------------------------------------------

def wet_children(count, k: int):
    """(i, j) of the k x k equal parts of a count array that hold water, in (j, i) order."""
    np = _np()
    n = count.shape[0] // k
    wet = count.reshape(k, n, k, n).max(axis=(1, 3)) > 0
    return [(int(i), int(j)) for j, i in zip(*np.nonzero(wet))]


def grid(ctx, level) -> dict:
    """Step `grid`: the wet water tiles, windows and blocks of a level (C5.4).
    Wet means at least one pixel with a count above 0."""
    L = C.level(level)
    box = _box(ctx)
    tiles = {z: set() for z in (L.pz, L.zb, L.zt, L.zw)}
    for z, x, y, p in _wet_tiles(ctx, box, L):
        count = read_water(p, L, z, x, y)['count']
        if not count.any(): continue
        tiles[L.zt].add((x, y))
        tiles[L.zw].add((x >> 1, y >> 1))
        for zz in (L.zb, L.pz):
            k = 2 ** (zz - L.zt)
            for i, j in wet_children(count, k): tiles[zz].add((x * k + i, y * k + j))
    lst = lambda z: [[z, x, y] for x, y in sorted(tiles[z], key=lambda t: (t[1], t[0]))]
    out = {'format': C.FORMAT, 'level': L.name, 'pz': L.pz, 'cell_m': C.cell_m(ctx.cfg, L), 'box': list(box),
           'water': lst(L.zt), 'windows': lst(L.zw), 'blocks': lst(L.zb),
           'tiles': {str(z): len(tiles[z]) for z in (L.pz, L.zb, L.zt, L.zw)}}
    rel = C.grid_path(L)
    return {'outputs': {rel: C.write_json(ctx.path(rel), out)}, 'info': {'tiles': out['tiles']}}


# --- Coverage: the Bay only -------------------------------------------------------------

def mouth_line(repo: str):
    """The Bay mouth line (config/groups/<id>.json map.bay_mouth_line), as
    ((lon, lat) from, (lon, lat) to), or None when no group has one."""
    d = os.path.join(repo, 'config', 'groups')
    lines = []
    for f in sorted(os.listdir(d)) if os.path.isdir(d) else []:
        if not f.endswith('.json'): continue
        with open(os.path.join(d, f), encoding='utf-8') as fh: g = json.load(fh)
        ml = (g.get('map') or {}).get('bay_mouth_line')
        if ml: lines.append((f, (tuple(ml['from']), tuple(ml['to']))))
    if len(lines) > 1:
        raise C.BuildStop(C.EXIT_USAGE, 'more than one group has a bay_mouth_line (' + ', '.join(f for f, _ in lines) +
                          '): the Bay coverage knows one mouth only')
    return lines[0][1] if lines else None


def _low_px(lon, lat):
    """Global low-level pixel (row, col) of a place, as floats (pixel (r, c) spans [r, r + 1))."""
    tx, ty = C.lonlat_to_tile(lon, lat, C.COVERAGE_PZ)
    return ty * C.TILE, tx * C.TILE


def flood_points(line):
    """build-water-mask.mjs's geometry: the wall line carried on at each end, the
    seed 10 km west of the line's middle and the Atlantic point 15 km east of
    its first end, all (lon, lat)."""
    (fx, fy), (tx, ty) = line
    mid = ((fx + tx) / 2, (fy + ty) / 2)
    d = (tx - fx, ty - fy)
    k = MOUTH_EXTEND_DEG / math.hypot(*d)
    wall = ((fx - d[0] * k, fy - d[1] * k), (tx + d[0] * k, ty + d[1] * k))
    seed = (mid[0] - SEED_WEST_KM / (KM_PER_DEG * math.cos(math.radians(mid[1]))), mid[1])
    ocean = (fx + OCEAN_EAST_KM / (KM_PER_DEG * math.cos(math.radians(fy))), fy)
    return wall, seed, ocean


def near(passable, r: int, c: int, radius: int = NEAR_PX):
    """The first passable cell (row-major) in the smallest square around (r, c)
    that holds one, out to radius; None if there is none (build-water-mask.mjs nearWet)."""
    np = _np()
    H, W = passable.shape
    for k in range(radius + 1):
        r0, r1, c0, c1 = max(r - k, 0), min(r + k + 1, H), max(c - k, 0), min(c + k + 1, W)
        if r0 >= r1 or c0 >= c1: continue
        hit = np.flatnonzero(passable[r0:r1, c0:c1])
        if hit.size:
            i = int(hit[0]); w = int(c1 - c0)
            return int(r0) + i // w, int(c0) + i % w
    return None


def wall_cells(shape, origin, wall, seed):
    """The Atlantic half of the mouth-line wall over a grid of coverage cells:
    cells whose centre is within WALL_HALF_PX of the wall line and not on the
    seed's side of it. A step between 8-neighbours moves at most sqrt(2) cells
    across the line, so this half wall (3 cells) cannot be stepped over, and the
    cells on the Bay's side of the line stay Bay water."""
    np = _np()
    (ar, ac), (br, bc) = (_low_px(*wall[0]), _low_px(*wall[1]))
    sr, sc = _low_px(*seed)
    ar, br, sr = ar - origin[0], br - origin[0], sr - origin[0]
    ac, bc, sc = ac - origin[1], bc - origin[1], sc - origin[1]
    pad = int(math.ceil(WALL_HALF_PX)) + 1
    r0, r1 = max(int(math.floor(min(ar, br))) - pad, 0), min(int(math.ceil(max(ar, br))) + pad, shape[0])
    c0, c1 = max(int(math.floor(min(ac, bc))) - pad, 0), min(int(math.ceil(max(ac, bc))) + pad, shape[1])
    out = np.zeros(shape, bool)
    if r0 >= r1 or c0 >= c1: return out
    rr, cc = np.mgrid[r0:r1, c0:c1]
    pr, pc = rr + 0.5, cc + 0.5
    dr, dc = br - ar, bc - ac
    L2 = dr * dr + dc * dc
    t = np.clip(((pr - ar) * dr + (pc - ac) * dc) / L2, 0.0, 1.0)
    dist = np.hypot(pr - (ar + t * dr), pc - (ac + t * dc))
    side = np.sign((pc - ac) * dr - (pr - ar) * dc)
    seed_side = np.sign((sc - ac) * dr - (sr - ar) * dc)
    out[r0:r1, c0:c1] = (dist <= WALL_HALF_PX) & (side != seed_side)
    return out


def bay_flood(wet, origin, line):
    """The Bay: the cells joined to the seed (8-neighbours, as build-water-mask.mjs)
    through wet cells, with the mouth line as a wall. Returns (keep bool, info)."""
    np = _np()
    from scipy import ndimage as ndi
    wall, seed, ocean = flood_points(line)
    walls = wall_cells(wet.shape, origin, wall, seed)
    passable = wet & ~walls
    pos = lambda p: tuple(int(math.floor(v)) - int(o) for v, o in zip(_low_px(*p), origin))
    s, o = near(passable, *pos(seed)), near(passable, *pos(ocean))
    info = {'seed_cell': None if s is None else [s[0] + int(origin[0]), s[1] + int(origin[1])],
            'atlantic_cell': None if o is None else [o[0] + int(origin[0]), o[1] + int(origin[1])],
            'wall_cells': int(walls.sum()), 'wet_cells': int(wet.sum())}
    if s is None:
        info.update(bay_cells=0, leak=False)
        return np.zeros(wet.shape, bool), info
    labels, _ = ndi.label(passable, structure=np.ones((3, 3), bool))
    keep = labels == labels[s]
    del labels
    info.update(bay_cells=int(keep.sum()), leak=bool(o is not None and keep[o]))
    return keep, info


def coverage(ctx) -> dict:
    """Step `coverage`: the Bay's cells (C5.5), over the low level's window tiles
    (zoom 8) of the box, so every window core of either level lies inside.
    Under coverage 'bay' the build stops if the Bay reaches the Atlantic or the
    flood finds no Bay; under 'all' (keep unused) that is only recorded."""
    np = _np()
    box = _box(ctx)
    low, fine = C.LEVELS['low'], C.LEVELS['fine']
    f = 2 ** (fine.pz - low.pz)
    per = C.WATER_PX // f
    X0, Y0, X1, Y1 = C.box_tiles(box, low.zw)
    origin = np.array([Y0 * C.WINDOW_PX, X0 * C.WINDOW_PX], np.int64)
    keep = np.zeros(((Y1 - Y0) * C.WINDOW_PX, (X1 - X0) * C.WINDOW_PX), np.uint8)
    # The flood runs over the zoom-11 tiles of the box, which hold every water tile.
    x0, y0, x1, y1 = C.box_tiles(box, C.COVERAGE_PZ)
    fo = np.array([y0 * C.TILE, x0 * C.TILE], np.int64)
    wet = np.zeros(((y1 - y0) * C.TILE, (x1 - x0) * C.TILE), bool)
    for z, x, y, p in _wet_tiles(ctx, box, fine):
        count = read_water(p, fine, z, x, y)['count']
        r, c = y * per - fo[0], x * per - fo[1]
        wet[r:r + per, c:c + per] = count.reshape(per, f, per, f).max(axis=(1, 3)) > 0
    bay = ctx.cfg['coverage'] == 'bay'
    line = mouth_line(ctx.repo)
    if line is None:
        if bay: raise C.BuildStop(C.EXIT_MISSING, 'coverage "bay" needs the Bay mouth line (map.bay_mouth_line in config/groups/va.json), and no group has one')
        info = {'mouth_line': None, 'bay_cells': 0, 'leak': False, 'wet_cells': int(wet.sum())}
    else:
        kw, info = bay_flood(wet, fo, line)
        info['mouth_line'] = [list(line[0]), list(line[1])]
        if bay and info['seed_cell'] is None:
            raise C.BuildStop(C.EXIT_CHECK, 'coverage "bay": there is no water within 6 km of the flood seed 10 km west of the '
                                            'Bay mouth, so the box does not hold the Bay: use coverage "all" or a box over the Bay mouth')
        if bay and info['leak']:
            raise C.BuildStop(C.EXIT_CHECK, 'coverage "bay": the Bay and the Atlantic meet in the chart water, so the Bay mouth line '
                                            '(map.bay_mouth_line in config/groups/va.json) does not close the Bay: use coverage "all" or fix the line')
        r, c = fo - origin
        keep[r:r + kw.shape[0], c:c + kw.shape[1]] = kw
    rel = C.COVERAGE_FILE
    h = C.save_arrays(ctx.path(rel), keep=keep, origin=origin)
    return {'outputs': {rel: h}, 'info': info}


# --- The coarse layer --------------------------------------------------------------------

def bluetopo_footprints(ctx):
    """(path, Web Mercator bounds) of every BlueTopo file in the lock, in lock
    order. A file missing from the cache stops the build."""
    import rasterio
    from rasterio.warp import transform_bounds
    if not ctx.lock: raise C.BuildStop(C.EXIT_MISSING, 'no inputs.lock.json: run `build-relief.py lock` first')
    out = []
    for t in ctx.lock['tiles']:
        p = os.path.join(ctx.cache, t['file'])
        if not os.path.exists(p):
            raise C.BuildStop(C.EXIT_MISSING, f'{t["file"]} is not in the BlueTopo cache ({ctx.cache}): run `build-relief.py fetch`')
        with rasterio.open(p) as ds:
            out.append((p, transform_bounds(ds.crs, 'EPSG:3857', *ds.bounds, densify_pts=21)))
    return out


def bluetopo_elevation(footprints, z, x, y):
    """BlueTopo elevation (m, up, NAVD88) at the fine pixels of zoom-12 tile
    (x, y): bilinear, the exact transformer (tolerance 0), the first value in
    lock order wins; NaN where no file has one."""
    np = _np()
    import rasterio
    from rasterio.transform import from_origin
    from rasterio.warp import Resampling, reproject
    n = C.WATER_PX
    mx0, my0, mx1, my1 = C.tile_bounds_merc(z, x, y)
    res = C.LEVELS['fine'].merc_px_m
    tf = from_origin(mx0, my1, res, res)
    elev = np.full((n, n), np.nan, np.float32)
    for p, (bx0, by0, bx1, by1) in footprints:
        if bx1 <= mx0 or bx0 >= mx1 or by1 <= my0 or by0 >= my1: continue
        part = np.full((n, n), np.nan, np.float32)
        with rasterio.open(p) as ds:
            nod = ds.nodatavals[0]
            reproject(rasterio.band(ds, 1), part, src_nodata=np.nan if nod is None else nod, dst_transform=tf,
                      dst_crs='EPSG:3857', dst_nodata=np.nan, resampling=Resampling.bilinear, tolerance=0)
        take = np.isnan(elev) & np.isfinite(part)
        elev[take] = part[take]
        if not np.isnan(elev).any(): break
    return elev


def coarse_fill(depth, wet, sigmas_cells):
    """depth with its wet NaN cells filled by normalised Gaussian blurs of the
    cells that have one, widest last (each pass sees the ones before);
    NaN where still nothing. Gaussians are direct sums, not running sums."""
    np = _np()
    from scipy import ndimage as ndi
    f = depth.astype(np.float64)
    passes = []
    for s in sigmas_cells:
        miss = wet & np.isnan(f)
        if not miss.any(): passes.append(0); continue
        ok = ~np.isnan(f)
        a = ndi.gaussian_filter(np.where(ok, f, 0.0), s, mode='constant', cval=0.0)
        b = ndi.gaussian_filter(ok.astype(np.float64), s, mode='constant', cval=0.0)
        take = miss & (b > FILL_MIN_WEIGHT)
        f[take] = a[take] / b[take]
        passes.append(int(take.sum()))
        del a, b, ok, miss, take
    return f.astype(np.float32), passes


def coarse(ctx) -> dict:
    """Step `coarse`: BlueTopo averaged into cells of prep.coarse_cell_px fine
    pixels over the box, then the wide fills (C5.6)."""
    np = _np()
    cell = int(ctx.cfg['prep']['coarse_cell_px'])
    if cell * cell * C.COUNT_MAX > 65535 or C.TILE % cell:
        raise C.BuildStop(C.EXIT_USAGE, f'prep.coarse_cell_px {cell} is too big: a cell\'s water sum must fit 16 bits (32 at most)')
    sigmas = [s / cell for s in ctx.cfg['prep']['coarse_fill_px']]
    fine = C.LEVELS['fine']
    box = _box(ctx)
    x0, y0, x1, y1 = C.box_tiles(box, fine.pz)
    origin = np.array([y0 * C.TILE, x0 * C.TILE], np.int64)       # multiples of 512, so of the cell
    H, W = (y1 - y0) * C.TILE // cell, (x1 - x0) * C.TILE // cell
    dsum = np.zeros((H, W), np.float64)
    nsum = np.zeros((H, W), np.int64)
    water = np.zeros((H, W), np.int64)
    footprints = None
    m = C.WATER_PX // cell
    tiles = 0
    for z, x, y, p in _wet_tiles(ctx, box, fine):
        count = read_water(p, fine, z, x, y)['count']
        if not count.any(): continue
        if footprints is None: footprints = bluetopo_footprints(ctx)
        elev = bluetopo_elevation(footprints, z, x, y)
        ok = (count > 0) & np.isfinite(elev)
        d = np.where(ok, np.maximum(-elev.astype(np.float64), 0.0), 0.0)
        s, k, w = block_sum(d, cell), block_sum(ok.astype(np.int64), cell), block_sum(count.astype(np.int64), cell)
        # The tile's cells, cut to the grid (water tiles may reach past the box's zoom-14 tiles).
        r, c = (y * C.WATER_PX - origin[0]) // cell, (x * C.WATER_PX - origin[1]) // cell
        ra, rb, ca, cb = max(r, 0), min(r + m, H), max(c, 0), min(c + m, W)
        if ra >= rb or ca >= cb: continue
        sl = (slice(ra - r, rb - r), slice(ca - c, cb - c))
        dsum[ra:rb, ca:cb] += s[sl]; nsum[ra:rb, ca:cb] += k[sl]; water[ra:rb, ca:cb] += w[sl]
        tiles += 1
    with np.errstate(invalid='ignore', divide='ignore'):
        depth = np.where(nsum > 0, dsum / np.maximum(nsum, 1), np.nan).astype(np.float32)
    del dsum
    wet = water > 0
    filled, passes = coarse_fill(depth, wet, sigmas)
    # cell is shape (1,), as C5.6 has it (C.save_arrays would store a single number that way anyway).
    arrays = dict(depth=depth, filled=filled, water=water.astype(np.uint16), origin=origin, cell=np.array([cell], np.int64))
    rel = C.COARSE_FILE
    h = C.save_arrays(ctx.path(rel), **arrays)
    fin = filled[wet & np.isfinite(filled)]
    info = {'water_tiles': tiles, 'shape': [H, W], 'wet_cells': int(wet.sum()), 'surveyed_cells': int((nsum > 0).sum()),
            'filled_cells_by_pass': passes, 'wet_cells_without_depth': int((wet & np.isnan(filled)).sum()),
            'deepest_filled_m': float(fin.max()) if fin.size else None}
    return {'outputs': {rel: h}, 'info': info}
