"""Contracts shared by every step of the seafloor relief build.

tools/relief/README.md (Contracts) says the same in words. This file pins the
parts that must agree to the byte between steps written by different people:
the settings and their checks, the grid, the work folder's paths, how arrays
and files are written, the bundle's channels, the integer pyramid, the WebP
settings, the manifest and its router, the exit codes and the step table the
runner schedules from.

Standard library only when imported: numpy and Pillow are imported inside the
functions that need them, so licence.py can import this file from a plain
python3 with no packages installed.

    python -I tools/relief/contract.py examples        # write tools/relief/examples/ again
    python -I tools/relief/contract.py check-examples  # exit 1 if they are out of date
"""
from __future__ import annotations

import base64
import copy
import dataclasses
import hashlib
import json
import math
import os
import re
import sys
import zipfile
import zlib
from dataclasses import dataclass, field
from typing import Callable

# Bump when a format or rule in this file changes: it is part of every unit's
# key, so the runner redoes the work the change touches.
CONTRACT_VERSION = 1
FORMAT = 1

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, '..', '..'))
CONFIG_PATH = os.path.join(HERE, 'config.json')
LOCK_PATH = os.path.join(HERE, 'inputs.lock.json')
SOURCES_PATH = os.path.join(HERE, 'sources.json')
BUILD_PATH = os.path.join(HERE, 'build.json')
EXAMPLES_DIR = os.path.join(HERE, 'examples')
SITE_DIR = os.path.join(REPO, 'site', 'map', 'seafloor')
MANIFEST_NAME = 'seafloor.json'
DEFAULT_CACHE = os.path.join('~', 'nvr-depth-cache')
DEFAULT_WORK = os.path.join('~', 'nvr-relief-work')


# --- Exit codes -------------------------------------------------------------

EXIT_OK = 0        # done
EXIT_CHECK = 1     # a check refused the build (licence, checksum, cap, gold, alpha, seams, host, verify)
EXIT_USAGE = 2     # a bad option or setting
EXIT_MISSING = 3   # an input or tool is missing (lock, cache file offline, package, Blender)
EXIT_BUG = 70      # a step raised an error that is not a BuildStop: a bug; the unit is not recorded
EXIT_GUARD = 74    # stopped by a guard (free disk, memory): make room, then run again
EXIT_STOPPED = 75  # stopped cleanly (STOP file, SIGTERM, --max-hours): run the same command again


class BuildStop(Exception):
    """Raised by any step to stop the build with a plain message and an exit code."""

    def __init__(self, code: int, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


# --- Settings ---------------------------------------------------------------

# Keys that do not change a single tile byte. They are left out of the
# manifest's `settings` (and so of the tiles' metadata): changing them needs no
# re-render and no new file names.
RUNTIME_KEYS = ('status', 'under_forecast', 'guards', 'gates', 'verify')

# The owners' recommendations (Stage 1 report), the defaults in config.json; the
# owners approved them on 24 Dec 2026 (config.json status).
RECOMMENDED = {
    'option': 'A',
    'shore': {'mode': 'even', 'keep': 0.55, 'floor': 0.25},
    'coverage': 'all',
    'blank_licence': 'ocs_only',
    'under_forecast': 0.35,
    'low_zoom': 'render',
    'samples': 32,
}


def _enum(*values): return ('enum', values)
def _num(lo=None, hi=None): return ('num', lo, hi)
def _int(lo=None, hi=None): return ('int', lo, hi)
def _nums(n=None, lo=None, hi=None, ascending=False): return ('nums', n, lo, hi, ascending)
def _maybe_num(lo=None, hi=None): return ('num?', lo, hi)


BOOL, STR, HEXES, BANDS = ('bool',), ('str',), ('hexes',), ('bands',)

# Every key config.json must hold, and what it may hold. No other key is
# allowed (keys starting with _ are notes and are ignored).
SCHEMA = {
    'format': ('const', FORMAT),
    'status': {'owners_confirmed': BOOL, 'note': STR},
    'option': _enum('A', 'B'),
    'shore': {'mode': _enum('even', 'step'), 'keep': _num(0, 1), 'floor': _num(0, 1)},
    'coverage': _enum('all', 'bay'),
    'blank_licence': _enum('ocs_only', 'never'),
    'under_forecast': _num(0, 1),
    'low_zoom': _enum('render', 'halve'),
    'samples': _int(1, 4096),
    'grid': {'ref_lat': _num(-85, 85)},
    'relief': {'exag': _num(1, 1000), 'plateau_m': _num(0, 100), 'bank_m': _num(0, 1000),
               'rim_px': _int(0, 64), 'rim_mean_px': _int(1, 63)},
    'sun': {'azimuth': _num(0, 360), 'elevation': _num(1, 89), 'angle': _num(0, 30), 'energy': _num(0, 1000)},
    'sky': {'colour': _nums(3, 0, 1), 'strength': _num(0, 100)},
    'render': {'albedo': _num(0, 1), 'bounces': _int(0, 64), 'denoise': BOOL, 'seed': _int(0, 2 ** 31 - 1),
               'threads': _int(1, 256)},
    'mesh': {'feather_px': _int(0, 256), 'fine_min_px': _int(0, 1024), 'fine_nw_m': _num(0), 'fine_se_m': _num(0),
             'ring2_k': _int(1, 64), 'ring2_nw_m': _num(0), 'ring2_se_m': _num(0)},
    'prep': {
        'fill_px': _nums(None, 0, None, True), 'coarse_cell_px': _int(1, 256), 'coarse_fill_px': _nums(None, 0, None, True),
        'quality_levels_m': _nums(None, 0, None, True), 'quality_sigma_min_m': _num(0), 'quality_sigma_max_m': _num(0),
        'quality_sigma_per_uncert': _num(0), 'gap_sigma_m': _num(0), 'smap_blur_m': _num(0), 'halo_min_px': _int(0, 8192),
        'stripe': {'min_zoom': _int(0, 30), 'sigma_m': _num(0), 'tau_min_m': _num(0), 'tau_max_m': _num(0),
                   'tau_per_mad': _num(0), 'mad_window_m': _num(0), 'interleave_window_m': _num(0),
                   'interleave_blur_m': _num(0), 'interleave_share': _nums(2, 0, 1),
                   'interleave_density': _nums(2, 0, 1), 'measured_cut': _num(0, 1),
                   'partial': {'sigma_m': _num(0), 'tau_m': _num(0)}},
    },
    'colour': {'ramp_m': _nums(None, 0, None, True), 'ramp_hex': HEXES, 'shoulder': _num(0, 1),
               'b_shadow': _num(0, 1), 'b_highlight': _num(0, 1)},
    'bundle': {'shade_max': _num(1, 16), 'shade_gamma': _num(1, 4), 'depth_max_m': _num(1, 1000)},
    'webp': {'quality': _int(0, 100), 'alpha_quality': _int(0, 100), 'method': _int(0, 6), 'exact': BOOL},
    'pack': {'bands': BANDS, 'band_target_bytes': _int(1), 'file_cap_bytes': _int(1), 'total_cap_bytes': _int(1)},
    'guards': {'min_free_gb': _num(0), 'min_mem_available_gb': _num(0), 'max_rss_gb': _num(0)},
    'gates': {'seam_p999_de': _maybe_num(0), 'seam_max_de': _maybe_num(0), 'legibility_min_de': _num(0)},
    'verify': {'prep_windows': _int(0), 'render_windows': _int(0), 'max_blocks': _int(0), 'probe_blocks': _int(0)},
}

_HEX = re.compile(r'^#[0-9a-f]{6}$')


def strip_notes(obj):
    """A deep copy with every key that starts with _ left out."""
    if isinstance(obj, dict):
        return {k: strip_notes(v) for k, v in obj.items() if not k.startswith('_')}
    if isinstance(obj, list):
        return [strip_notes(v) for v in obj]
    return copy.deepcopy(obj)


def _is_num(v): return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
def _is_int(v): return isinstance(v, int) and not isinstance(v, bool)


def _check_value(path, spec, v, out):
    kind = spec[0]
    if kind == 'const':
        if v != spec[1] or isinstance(v, bool): out.append(f'{path} must be {spec[1]!r}')
    elif kind == 'enum':
        if v not in spec[1] or isinstance(v, bool): out.append(f'{path} must be one of {", ".join(map(repr, spec[1]))}')
    elif kind in ('num', 'num?', 'int'):
        if kind == 'num?' and v is None: return
        ok = _is_int(v) if kind == 'int' else _is_num(v)
        lo, hi = spec[1], spec[2]
        if not ok: out.append(f'{path} must be {"a whole number" if kind == "int" else "a number"}')
        elif (lo is not None and v < lo) or (hi is not None and v > hi): out.append(f'{path} must be between {lo} and {hi}')
    elif kind == 'bool':
        if not isinstance(v, bool): out.append(f'{path} must be true or false')
    elif kind == 'str':
        if not isinstance(v, str) or not v: out.append(f'{path} must be text')
    elif kind == 'nums':
        n, lo, hi, asc = spec[1:]
        if not isinstance(v, list) or not v or not all(_is_num(x) for x in v):
            out.append(f'{path} must be a list of numbers'); return
        if n is not None and len(v) != n: out.append(f'{path} must hold {n} numbers')
        if any((lo is not None and x < lo) or (hi is not None and x > hi) for x in v): out.append(f'{path}: each between {lo} and {hi}')
        if asc and any(b <= a for a, b in zip(v, v[1:])): out.append(f'{path} must rise')
    elif kind == 'hexes':
        if not isinstance(v, list) or len(v) < 2 or not all(isinstance(x, str) and _HEX.match(x) for x in v):
            out.append(f'{path} must be a list of colours like "#5fa6c4" (lower case)')
    elif kind == 'bands':
        if v == 'auto': return
        if (not isinstance(v, list) or not v or not all(isinstance(b, list) and len(b) == 2 and all(_is_int(x) for x in b) and b[0] <= b[1] for b in v)):
            out.append(f'{path} must be "auto" or a list of [first, last] z10 rows'); return
        if any(b[0] != a[1] + 1 for a, b in zip(v, v[1:])): out.append(f'{path}: each band must start on the row after the last one ends')
    else:  # pragma: no cover
        raise ValueError(spec)


def _check_tree(path, schema, obj, out):
    if not isinstance(obj, dict):
        out.append(f'{path or "config"} must be an object'); return
    keys = {k for k in obj if not k.startswith('_')}
    for k in sorted(keys - set(schema)): out.append(f'{path}{k} is not a setting')
    for k in sorted(set(schema) - keys): out.append(f'{path}{k} is missing')
    for k in sorted(keys & set(schema)):
        if isinstance(schema[k], dict): _check_tree(f'{path}{k}.', schema[k], obj[k], out)
        else: _check_value(f'{path}{k}', schema[k], obj[k], out)


def _pow2(n): return _is_int(n) and n > 0 and n & (n - 1) == 0


def validate_config(cfg) -> list:
    """Every problem with a config (empty when it is good)."""
    out = []
    _check_tree('', SCHEMA, cfg, out)
    if out: return out
    c = strip_notes(cfg)
    if len(c['colour']['ramp_m']) != len(c['colour']['ramp_hex']): out.append('colour.ramp_m and colour.ramp_hex must be as long as each other')
    if c['colour']['ramp_m'][0] != 0: out.append('colour.ramp_m must start at 0')
    if c['prep']['quality_levels_m'][0] != 0: out.append('prep.quality_levels_m must start at 0')
    if c['relief']['rim_mean_px'] % 2 != 1: out.append('relief.rim_mean_px must be odd')
    if c['shore']['mode'] == 'even' and c['sun']['azimuth'] != 315:
        out.append('sun.azimuth must be 315 with the even shore shadow (its steps are exact diagonals)')
    if c['webp']['alpha_quality'] != 100: out.append('webp.alpha_quality must be 100: the shoreline (alpha) is kept lossless and checked')
    if not _pow2(c['mesh']['ring2_k']): out.append('mesh.ring2_k must be a power of two')
    if not _pow2(c['prep']['coarse_cell_px']): out.append('prep.coarse_cell_px must be a power of two')
    if c['bundle']['depth_max_m'] < c['colour']['ramp_m'][-1]: out.append('bundle.depth_max_m must reach the last colour.ramp_m stop')
    if any(v <= 0 for v in c['prep']['stripe']['interleave_share'][1:] + c['prep']['stripe']['interleave_density'][1:]):
        out.append('prep.stripe.interleave_share and interleave_density are [start, width]: the width must be above 0')
    p = c['pack']
    if p['file_cap_bytes'] >= 50_000_000: out.append('pack.file_cap_bytes must be under 50,000,000 (GitHub warns at 50 MB)')
    if p['band_target_bytes'] >= p['file_cap_bytes']: out.append('pack.band_target_bytes must be under pack.file_cap_bytes')
    if p['total_cap_bytes'] < p['file_cap_bytes']: out.append('pack.total_cap_bytes must be at least pack.file_cap_bytes')
    if c['prep']['stripe']['tau_min_m'] > c['prep']['stripe']['tau_max_m']: out.append('prep.stripe.tau_min_m must not exceed tau_max_m')
    return out


def load_config(path: str | None = None) -> dict:
    """The settings, checked, with the notes left out. A bad file stops with EXIT_USAGE."""
    path = path or CONFIG_PATH
    try:
        with open(path, encoding='utf-8') as f: raw = json.load(f)
    except (OSError, ValueError) as e:
        raise BuildStop(EXIT_USAGE, f'cannot read the settings in {path}: {e}')
    problems = validate_config(raw)
    if problems: raise BuildStop(EXIT_USAGE, f'the settings in {path} are not right: ' + '; '.join(problems))
    return strip_notes(raw)


def manifest_settings(cfg: dict) -> dict:
    """The settings the tiles were made with: the config without notes and RUNTIME_KEYS."""
    return {k: v for k, v in strip_notes(cfg).items() if k not in RUNTIME_KEYS}


def config_subset(cfg: dict, reads) -> dict:
    """Only the keys a step may read ('a', 'a.b'; '*' for all), as nested objects."""
    cfg = strip_notes(cfg)
    if '*' in reads: return cfg
    out = {}
    for path in reads:
        parts = path.split('.')
        src, dst = cfg, out
        for p in parts[:-1]:
            src = src[p]
            dst = dst.setdefault(p, {})
        dst[parts[-1]] = copy.deepcopy(src[parts[-1]])
    return out


def config_sha256(cfg: dict) -> str:
    return sha256_bytes(canonical_json(strip_notes(cfg)))


# --- Steps ------------------------------------------------------------------

_RENDER_READS = ('grid', 'relief', 'sun', 'sky', 'render', 'samples', 'mesh', 'shore.mode', 'prep.coarse_cell_px')

# The units the runner (build-relief.py) schedules, in order. `per` is how many
# units a step has: once (unit 'all'), level (unit 'fine' or 'low'), and per
# water tile, window or block (unit '<level>/<z>-<x>-<y>'). `func` is called as
#   once:   func(ctx)                 level: func(ctx, level)
#   tiles:  func(ctx, level, z, x, y) pack:  func(ctx, records)
# and returns {'outputs': {path in work: sha256}, 'info': {...}}. A step reads
# only the settings in `reads` (the runner hands it no others) and only the
# files of the steps in `needs`. `code` is hashed into its units' keys, and so
# is the lock's SHA-256 for a step with `lock` (it reads BlueTopo or the charts).
STEPS = (
    dict(name='licence', owner='P4', module='licence', func='gate', per='once', reads=('blank_licence',), needs=(), code=('licence.py',), lock=True),
    dict(name='water', owner='P5', module='water', func='water_tile', per='water', reads=(), needs=(), code=('water.py',), lock=True),
    dict(name='grid', owner='P5', module='water', func='grid', per='level', reads=('grid',), needs=('water',), code=('water.py',), lock=False),
    dict(name='coverage', owner='P5', module='water', func='coverage', per='once', reads=('coverage',), needs=('water',), code=('water.py',), lock=False),
    dict(name='coarse', owner='P5', module='water', func='coarse', per='once', reads=('prep.coarse_cell_px', 'prep.coarse_fill_px'), needs=('licence', 'water'), code=('water.py',), lock=True),
    dict(name='prep', owner='P6', module='prep', func='prep_window', per='window', reads=('grid', 'mesh', 'prep'), needs=('licence', 'water', 'coarse'), code=('prep.py',), lock=True),
    dict(name='scene', owner='P7', module='render_block', func='scene', per='level', reads=_RENDER_READS, needs=('coarse',), code=('render_block.py', 'heights.py'), lock=False),
    dict(name='render', owner='P7', module='render_block', func='render_block', per='block', reads=_RENDER_READS, needs=('prep', 'coarse', 'scene'), code=('render_block.py', 'heights.py'), lock=False),
    dict(name='aux', owner='P8', module='compose', func='block_aux', per='block', reads=('grid', 'relief', 'sun', 'shore.mode', 'bundle'), needs=('prep',), code=('compose.py',), lock=False),
    dict(name='finalise', owner='P8', module='compose', func='finalise_block', per='block', reads=('mesh.feather_px', 'bundle'), needs=('render', 'scene'), code=('compose.py',), lock=False),
    dict(name='compose', owner='P8', module='compose', func='compose_window', per='window', reads=('option', 'shore', 'coverage', 'colour', 'bundle', 'webp'), needs=('finalise', 'aux', 'coverage'), code=('compose.py',), lock=False),
    dict(name='pyramid', owner='P8', module='compose', func='pyramid', per='once', reads=('low_zoom', 'webp'), needs=('compose',), code=('compose.py',), lock=False),
    dict(name='pack', owner='P9', module='pack', func='pack', per='once', reads=('*',), needs=('licence', 'scene', 'prep', 'compose', 'pyramid'), code=('pack.py',), lock=False),
)
STEP_NAMES = tuple(s['name'] for s in STEPS)


def step(name: str) -> dict:
    for s in STEPS:
        if s['name'] == name: return s
    raise KeyError(name)


def code_sha256(name: str) -> str:
    """The key part for a step's code: its own files and CONTRACT_VERSION."""
    h = hashlib.sha256(f'contract {CONTRACT_VERSION}\n'.encode())
    for f in step(name)['code']:
        h.update(f'{f}\n'.encode())
        p = os.path.join(HERE, f)
        if os.path.exists(p):
            with open(p, 'rb') as fh: h.update(fh.read())
        else:
            h.update(b'(missing)')
    return h.hexdigest()


# --- Grid -------------------------------------------------------------------

R = 6378137.0
WORLD = 2 * math.pi * R
TILE = 512            # pixels per tile edge, every zoom and level
FINE_PZ = 14          # the fine level: 512-px z14 tiles, 4.777 m Mercator pixels
LOW_PZ = 11           # the low level: 512-px z11 tiles, 38.2 m Mercator pixels
SUPER = 4             # chart outline drawn 4 x 4 times finer than a fine pixel (as tools/depth)
COUNT_MAX = SUPER * SUPER  # water count of a pixel wholly in chart water
WATER_HALF = COUNT_MAX // 2  # count at which a pixel is water for the mesh and the shore shadow (Stage 1: share >= 0.5)
COVERAGE_PZ = LOW_PZ  # the 'bay' coverage grid: one cell per low-level pixel (8 x 8 fine pixels, about 30 m)
MIN_ZOOM = 7          # MapLibre asks for z8 at the map's minZoom 6.5 with tileSize 256; z7 is the margin
MAX_ZOOM = 14
TOP_ZOOMS = (7, 11)   # the top file
BAND_ZOOMS = (12, 14)  # the band files
BAND_ZOOM = 10        # bands are whole rows of z10 tiles
MAP_TILE_SIZE = 256   # the 512-px tiles are drawn at 256 (sharp on 2x screens)
WINDOW_PX = 4096      # a window: one tile at the level's zoom - 3
BLOCK_PX = 1024       # a block: one tile at the level's zoom - 1
WATER_PX = 2048       # a water tile: one tile at the level's zoom - 2


@dataclass(frozen=True)
class Level:
    name: str
    pz: int           # zoom whose 512-px tiles have this level's pixels

    @property
    def zt(self): return self.pz - 2   # water tile zoom (2048 px)

    @property
    def zb(self): return self.pz - 1   # block zoom (1024 px)

    @property
    def zw(self): return self.pz - 3   # window zoom (4096 px)

    @property
    def scale(self): return 2 ** (FINE_PZ - self.pz)  # fine pixels per pixel edge

    @property
    def merc_px_m(self): return WORLD / 2 ** self.pz / TILE


LEVELS = {'fine': Level('fine', FINE_PZ), 'low': Level('low', LOW_PZ)}


def level(name) -> Level:
    if isinstance(name, Level): return name
    try: return LEVELS[name]
    except KeyError: raise ValueError(f'no level {name!r} (fine or low)')


def cell_m(cfg: dict, lvl) -> float:
    """Ground size of a pixel: Mercator pixel x cos(grid.ref_lat), one value for the whole box."""
    return level(lvl).merc_px_m * math.cos(math.radians(cfg['grid']['ref_lat']))


def lonlat_to_tile(lon, lat, z):
    n = 2 ** z; r = math.radians(lat)
    return (lon + 180) / 360 * n, (1 - math.log(math.tan(r) + 1 / math.cos(r)) / math.pi) / 2 * n


def tile_to_lonlat(x, y, z):
    n = 2 ** z
    return x / n * 360 - 180, math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / n))))


def tile_bounds_lonlat(z, x, y):
    """West, south, east, north of a tile, in degrees."""
    w, n = tile_to_lonlat(x, y, z); e, s = tile_to_lonlat(x + 1, y + 1, z)
    return w, s, e, n


def tile_meets_box(z, x, y, box) -> bool:
    """True when the tile and the lon/lat box (w, s, e, n) share more than an edge:
    which windows and blocks a pilot (--box) takes."""
    w, s, e, n = tile_bounds_lonlat(z, x, y)
    W, S, E, N = box
    return w < E and e > W and s < N and n > S


def tile_bounds_merc(z, x, y):
    """x0, y0, x1, y1 of a tile in Web Mercator metres (as tools/depth tile_bounds)."""
    n = 2 ** z; s = WORLD / n
    x0 = -WORLD / 2 + x * s; y1 = WORLD / 2 - y * s
    return x0, y1 - s, x0 + s, y1


def box_tiles(box, z):
    """The tiles at zoom z over a lon/lat box: (x0, y0, x1, y1), ends excluded."""
    w, s, e, n = box
    tx0, ty0 = lonlat_to_tile(w, n, z); tx1, ty1 = lonlat_to_tile(e, s, z)
    return math.floor(tx0), math.floor(ty0), math.ceil(tx1), math.ceil(ty1)


def tile_px(lvl, z, x, y):
    """(row0, col0, size) of tile (z, x, y) in the level's global pixels."""
    L = level(lvl)
    if z > L.pz: raise ValueError(f'zoom {z} is finer than the {L.name} level ({L.pz})')
    s = TILE * 2 ** (L.pz - z)
    return y * s, x * s, s


def children(z, x, y, zc):
    """The tiles at zoom zc inside tile (z, x, y), in (y, x) order."""
    k = 2 ** (zc - z)
    return [(zc, x * k + i, y * k + j) for j in range(k) for i in range(k)]


def parent(z, x, y, zp):
    k = z - zp
    return zp, x >> k, y >> k


def z10_row(z, y):
    """The z10 tile row that tile row y at zoom z >= 10 lies in."""
    if z < BAND_ZOOM: raise ValueError('z10 rows exist only for zoom 10 and finer')
    return y >> (z - BAND_ZOOM)


def window_of_block(x, y): return x >> 2, y >> 2   # block zoom - window zoom = 2


def blocks_of_window(x, y): return [(x * 4 + i, y * 4 + j) for j in range(4) for i in range(4)]


def neighbours(x, y):
    """The 8 blocks around block (x, y), in (y, x) order."""
    return [(x + i, y + j) for j in (-1, 0, 1) for i in (-1, 0, 1) if i or j]


def yx_sorted(tiles): return sorted(tiles, key=lambda t: (t[-1], t[-2]))


def _half_up(v): return int(math.floor(v + 0.5))


def reach_px(cfg: dict, lvl) -> tuple:
    """(nw, se): how far past a window's core the render needs prepped depth, in
    pixels, rounded up to a multiple of 64. Reads grid.ref_lat and mesh."""
    m, c = cfg['mesh'], cell_m(cfg, lvl)
    fine_nw = max(m['fine_min_px'], _half_up(m['fine_nw_m'] / c))
    fine_se = max(m['fine_min_px'], _half_up(m['fine_se_m'] / c))
    ring_nw = _half_up(m['ring2_nw_m'] / c) + m['ring2_k']
    ring_se = _half_up(m['ring2_se_m'] / c) + m['ring2_k']
    up = lambda v: -(-v // 64) * 64
    return up(max(fine_nw, ring_nw, m['feather_px'])), up(max(fine_se, ring_se, m['feather_px']))


def window_region(cfg: dict, lvl, x, y) -> tuple:
    """(row0, col0, size) of a window's prep region: its core plus the reach."""
    L = level(lvl); nw, se = reach_px(cfg, L)
    r0, c0, s = tile_px(L, L.zw, x, y)
    return r0 - nw, c0 - nw, s + nw + se


def block_camera(cfg: dict, lvl, x, y) -> tuple:
    """(row0, col0, size) of a block's camera: its core plus the feather each side."""
    L = level(lvl); f = cfg['mesh']['feather_px']
    r0, c0, s = tile_px(L, L.zb, x, y)
    return r0 - f, c0 - f, s + 2 * f


def coverage_index(lvl, g: int) -> int:
    """The 'bay' coverage cell (a low-level pixel) that global level pixel g (a row
    or a column) lies in: g >> 3 at the fine level, g at the low level."""
    return g >> (level(lvl).pz - COVERAGE_PZ)


# --- Unit ids and work folder paths (relative to --work) ---------------------

def unit_id(lvl=None, z=None, x=None, y=None) -> str:
    if lvl is None: return 'all'
    name = level(lvl).name
    return name if z is None else f'{name}/{z}-{x}-{y}'


_UNIT = re.compile(r'^(?:all|(fine|low)(?:/(\d+)-(\d+)-(\d+))?)$')


def parse_unit(uid: str):
    """'all' -> (None,); 'fine' -> ('fine',); 'fine/13-1-2' -> ('fine', 13, 1, 2)."""
    m = _UNIT.match(uid)
    if not m: raise ValueError(f'not a unit id: {uid!r}')
    if uid == 'all': return (None,)
    if m.group(2) is None: return (m.group(1),)
    return (m.group(1), int(m.group(2)), int(m.group(3)), int(m.group(4)))


def _t(lvl, z, x, y): return f'{level(lvl).name}/{z}-{x}-{y}'


def water_path(lvl, z, x, y): return f'water/{_t(lvl, z, x, y)}.npz'
def grid_path(lvl): return f'grid/{level(lvl).name}.json'
COVERAGE_FILE = 'coverage/bay.npz'
COARSE_FILE = 'coarse/coarse.npz'
CONTRIBUTORS_FILE = 'inputs/contributors.json'
LICENCES_FILE = 'inputs/licences.json'
def prep_path(lvl, z, x, y): return f'prep/{_t(lvl, z, x, y)}.npz'
def scene_path(lvl): return f'scene/{level(lvl).name}.json'
def light_path(lvl, z, x, y): return f'light/{_t(lvl, z, x, y)}.npz'
def shade_path(lvl, z, x, y): return f'bundle/{_t(lvl, z, x, y)}.shade.webp'
def aux_path(lvl, z, x, y): return f'bundle/{_t(lvl, z, x, y)}.aux.webp'
def sums_path(lvl, z, x, y): return f'sums/{_t(lvl, z, x, y)}.npz'
def tile_path(z, x, y): return f'tiles/{z}/{x}/{y}.webp'
def done_path(step_name, uid): return f'done/{step_name}/{uid}.json'
def heights_path(lvl, z, x, y): return f'tmp/heights/{_t(lvl, z, x, y)}.npz'   # P7 only; gone after the render
OUT_SEAFLOOR = 'out/seafloor'     # the archives and seafloor.json as pack staged them
OUT_SOURCES = 'out/sources.json'
OUT_BUILD = 'out/build.json'
STOP_FILE = 'STOP'                # an operator's request to stop after the unit in hand
TMP_DIR = 'tmp'                   # emptied at every start (Blender files, .part files)
LOG_FILE = 'log/build.log'
HOSTS_FILE = 'run/hosts.json'
VERIFY_FILE = 'run/verify.json'



# --- Which units a step has, and what each one reads -----------------------------------

def build_levels(cfg: dict) -> tuple:
    """The levels a build renders: the low level only with low_zoom 'render'."""
    return ('fine', 'low') if cfg['low_zoom'] == 'render' else ('fine',)


# The levels a shard (--rows) builds; the top file's folder (--top) builds the others. A joined
# build's scene for these levels is the shards', whatever scene file the join folder holds.
SHARD_LEVELS = ('fine',)


def load_grid(work: str, lvl) -> dict:
    with open(os.path.join(work, grid_path(lvl)), encoding='utf-8') as f: return json.load(f)


def water_tiles(box, lvl) -> list:
    """Every water tile over the box at the level's water zoom, in (y, x) order:
    the water step's units (a dry one writes no file)."""
    L = level(lvl); x0, y0, x1, y1 = box_tiles(box, L.zt)
    return [(L.zt, x, y) for y in range(y0, y1) for x in range(x0, x1)]


def units(step_name: str, cfg: dict, box, grids: dict) -> list:
    """The unit ids of a step, in the order they run. grids maps a level name to
    its grid/<level>.json (needed from prep on)."""
    per = step(step_name)['per']
    if per == 'once': return ['all']
    lv = build_levels(cfg)
    if per == 'level': return list(lv)
    if per == 'water': return [unit_id(l, *t) for l in lv for t in water_tiles(box, l)]
    key = 'windows' if per == 'window' else 'blocks'
    return [unit_id(l, *t) for l in lv for t in grids[l][key]]


def unit_needs(step_name: str, uid: str, cfg: dict, box, grids: dict) -> list:
    """The (step, unit) pairs whose outputs this unit reads, sorted. The runner
    puts their recorded outputs in the unit's key and runs them first."""
    lv = build_levels(cfg)
    every = lambda s: [(s, u) for u in units(s, cfg, box, grids)]
    p = parse_unit(uid)
    out = []
    if step_name in ('licence', 'water') and (step_name == 'licence' or p[0] == 'fine'):
        pass
    elif step_name == 'water':                       # a low water tile is made from the fine ones under it
        fine = set(water_tiles(box, 'fine'))
        out = [('water', unit_id('fine', *t)) for t in children(*p[1:], LEVELS['fine'].zt) if t in fine]
    elif step_name == 'grid':
        out = [('water', unit_id(p[0], *t)) for t in water_tiles(box, p[0])]
    elif step_name in ('coverage', 'coarse'):
        out = [('water', unit_id('fine', *t)) for t in water_tiles(box, 'fine')]
        if step_name == 'coarse': out.append(('licence', 'all'))
    elif step_name == 'scene':
        out = [('coarse', 'all')]
    elif step_name == 'prep':
        lvl, z, x, y = p
        r0, c0, size = window_region(cfg, lvl, x, y)
        zt = level(lvl).zt
        have = set(water_tiles(box, lvl))
        t0, t1 = r0 // WATER_PX, (r0 + size - 1) // WATER_PX
        s0, s1 = c0 // WATER_PX, (c0 + size - 1) // WATER_PX
        out = [('licence', 'all'), ('coarse', 'all')]
        out += [('water', unit_id(lvl, zt, tx, ty)) for ty in range(t0, t1 + 1) for tx in range(s0, s1 + 1) if (zt, tx, ty) in have]
    elif step_name in ('render', 'aux'):
        lvl, z, x, y = p
        wx, wy = window_of_block(x, y)
        out = [('prep', unit_id(lvl, z - 2, wx, wy))]
        if step_name == 'render': out += [('coarse', 'all'), ('scene', lvl)]
    elif step_name == 'finalise':
        lvl, z, x, y = p
        wet = {tuple(t) for t in grids[lvl]['blocks']}
        out = [('render', unit_id(lvl, z, bx, by)) for bx, by in [(x, y)] + neighbours(x, y) if (z, bx, by) in wet]
        out.append(('scene', lvl))
    elif step_name == 'compose':
        lvl, z, x, y = p
        wet = {tuple(t) for t in grids[lvl]['blocks']}
        for bx, by in blocks_of_window(x, y):
            if (z + 2, bx, by) in wet: out += [('finalise', unit_id(lvl, z + 2, bx, by)), ('aux', unit_id(lvl, z + 2, bx, by))]
        out.append(('coverage', 'all'))
    elif step_name == 'pyramid':
        src = 'low' if 'low' in lv else 'fine'
        out = [('compose', u) for u in units('compose', cfg, box, grids) if u.startswith(src + '/')]
    elif step_name == 'pack':
        for s in step('pack')['needs']: out += every(s)
    else:
        raise KeyError(step_name)
    return sorted(set(out), key=lambda su: (STEP_NAMES.index(su[0]), su[1]))

# --- Writing files ------------------------------------------------------------

def sha256_bytes(b: bytes) -> str: return hashlib.sha256(b).hexdigest()


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''): h.update(chunk)
    return h.hexdigest()


def json_bytes(obj) -> bytes:
    """How every JSON file of the build is written: sorted keys, one-space
    indent, UTF-8, a final newline, and no NaN (JSON has none)."""
    return (json.dumps(obj, indent=1, sort_keys=True, ensure_ascii=False, allow_nan=False) + '\n').encode('utf-8')


def canonical_json(obj) -> bytes:
    """The compact form that is hashed (keys and unit keys)."""
    return json.dumps(obj, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False).encode('utf-8')


def _replace(tmp, path):
    os.replace(tmp, path)


def write_bytes(path: str, data: bytes) -> str:
    """Write a file atomically (path.part, fsync, rename). Returns its SHA-256."""
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    tmp = path + '.part'
    with open(tmp, 'wb') as f:
        f.write(data); f.flush(); os.fsync(f.fileno())
    _replace(tmp, path)
    return sha256_bytes(data)


def write_json(path: str, obj) -> str:
    return write_bytes(path, json_bytes(obj))


def array_sha256(a) -> str:
    """SHA-256 of an array's dtype, shape and bytes (C order)."""
    import numpy as np
    a = np.ascontiguousarray(a)
    h = hashlib.sha256(f'{a.dtype.str}{tuple(a.shape)}'.encode())
    h.update(a.reshape(-1).view(np.uint8) if a.size else b'')
    return h.hexdigest()


def arrays_sha256(arrays: dict) -> str:
    h = hashlib.sha256()
    for k in sorted(arrays): h.update(f'{k}\0{array_sha256(arrays[k])}\n'.encode())
    return h.hexdigest()


def save_arrays(path: str, **arrays) -> str:
    """Write arrays as an .npz that np.load reads, with the same bytes every
    time (sorted names, fixed dates, deflate level 6). Atomic. Returns
    arrays_sha256 (the arrays' hash, not the file's)."""
    import numpy as np
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    tmp = path + '.part'
    with open(tmp, 'wb') as f:
        with zipfile.ZipFile(f, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
            for name in sorted(arrays):
                a = np.ascontiguousarray(arrays[name])
                if a.dtype.hasobject: raise TypeError(f'{name}: object arrays are not allowed')
                zi = zipfile.ZipInfo(name + '.npy', date_time=(1980, 1, 1, 0, 0, 0))
                zi.compress_type = zipfile.ZIP_DEFLATED
                zi.external_attr = 0o644 << 16
                zi.create_system = 3
                with zf.open(zi, 'w', force_zip64=True) as out:
                    np.lib.format.write_array(out, a, version=(1, 0), allow_pickle=False)
        f.flush(); os.fsync(f.fileno())
    _replace(tmp, path)
    return arrays_sha256(arrays)


def load_arrays(path: str) -> dict:
    import numpy as np
    with np.load(path, allow_pickle=False) as z:
        return {k: z[k] for k in z.files}


# --- Bundle channels ------------------------------------------------------------
# A block's bundle is two lossless WebP pictures of its 1024 x 1024 core:
#   shade.webp  RGB: the shade S = light / flat, per channel, on a fixed curve
#   aux.webp    R: depth index   G: water count 0-16   B: shore visibility
# Each channel is an 8-bit code on a curve top * (q / 255) ** gamma, found by
# comparing against thresholds made with Python's math (no np.power on arrays),
# so every machine gives the same codes.

def _curve(top, gamma):
    thresholds = [top * ((q - 0.5) / 255) ** gamma for q in range(1, 256)]
    values = [top * (q / 255) ** gamma for q in range(256)]
    return thresholds, values


def _encode(v, thresholds):
    import numpy as np
    v = np.asarray(v, dtype=np.float64)
    q = np.asarray(np.searchsorted(np.asarray(thresholds, dtype=np.float64), v, side='right'))
    q[np.isnan(v)] = 0
    return q.astype(np.uint8)


def shade_curve(bundle): return _curve(bundle['shade_max'], bundle['shade_gamma'])
def depth_curve(bundle): return _curve(bundle['depth_max_m'], 2.0)
def vis_curve(): return _curve(1.0, 1.0)


def shade_encode(S, bundle):
    """Shade (1 = flat, unshadowed) to codes: NaN and <= 0 give 0, >= shade_max 255."""
    return _encode(S, shade_curve(bundle)[0])


def shade_decode(q, bundle):
    import numpy as np
    return np.asarray(shade_curve(bundle)[1], dtype=np.float64)[np.asarray(q)]


def depth_encode(d, bundle):
    """Depth in metres (positive down) to the depth index, on a square-root scale to depth_max_m."""
    return _encode(d, depth_curve(bundle)[0])


def depth_decode(q, bundle):
    import numpy as np
    return np.asarray(depth_curve(bundle)[1], dtype=np.float64)[np.asarray(q)]


def vis_encode(v): return _encode(v, vis_curve()[0])


def vis_decode(q):
    import numpy as np
    return np.asarray(vis_curve()[1], dtype=np.float64)[np.asarray(q)]


def alpha_from_count(count, keep=None):
    """Alpha 0-255 of a tile pixel: round(255 x count / 16), times the coverage keep (0/1)."""
    import numpy as np
    c = np.asarray(count, dtype=np.int64)
    if keep is not None: c = c * np.asarray(keep, dtype=np.int64)
    return ((255 * c + COUNT_MAX // 2) // COUNT_MAX).astype(np.uint8)


# --- The integer pyramid --------------------------------------------------------
# A tile pixel at zoom z holds n = 4 ** (pz - z) level pixels. sp is the sum of
# colour x alpha (int64, per channel) and sa the sum of alpha over them; a lower
# zoom adds them up exactly, so every zoom is the exact average of the level.

def rgba_to_sums(rgba):
    import numpy as np
    rgba = np.asarray(rgba)
    sa = rgba[..., 3].astype(np.int64)
    return rgba[..., :3].astype(np.int64) * sa[..., None], sa


def halve_sums(sp, sa):
    """2 x 2 sums: (2H, 2W) to (H, W). n grows four times."""
    H, W = sa.shape[0] // 2, sa.shape[1] // 2
    return sp.reshape(H, 2, W, 2, 3).sum(axis=(1, 3)), sa.reshape(H, 2, W, 2).sum(axis=(1, 3))


def sums_to_rgba(sp, sa, n: int):
    """colour = round(sp / sa), alpha = round(sa / n), halves rounded up; colour 0 where sa = 0."""
    import numpy as np
    sa = np.asarray(sa, dtype=np.int64); sp = np.asarray(sp, dtype=np.int64)
    a = (2 * sa + n) // (2 * n)
    d = np.maximum(sa, 1)[..., None]
    rgb = np.where(sa[..., None] > 0, (2 * sp + d) // (2 * d), 0)
    return np.concatenate([rgb, a[..., None]], axis=-1).astype(np.uint8)


# --- WebP ---------------------------------------------------------------------------

BUNDLE_WEBP = {'lossless': True, 'exact': True, 'quality': 50, 'method': 4}


def encode_tile(rgba, webp: dict) -> bytes:
    """A 512 x 512 RGBA map tile, with the config's webp settings."""
    import io
    from PIL import Image
    b = io.BytesIO()
    Image.fromarray(rgba, 'RGBA').save(b, 'WEBP', quality=webp['quality'], alpha_quality=webp['alpha_quality'],
                                       method=webp['method'], exact=webp['exact'])
    return b.getvalue()


def encode_lossless(rgb) -> bytes:
    """A bundle picture (H x W x 3, uint8), lossless."""
    import io
    from PIL import Image
    b = io.BytesIO()
    Image.fromarray(rgb, 'RGB').save(b, 'WEBP', **BUNDLE_WEBP)
    return b.getvalue()


def decode_webp(data: bytes):
    """A WebP as an array: H x W x 4 if it has alpha, else H x W x 3."""
    import io
    import numpy as np
    from PIL import Image
    im = Image.open(io.BytesIO(data)); im.load()
    if im.mode not in ('RGB', 'RGBA'): im = im.convert('RGBA' if 'A' in im.getbands() else 'RGB')
    return np.asarray(im)


# --- Manifest, file names and the router ------------------------------------------

ATTRIBUTION = 'Seafloor: NOAA Office of Coast Survey BlueTopo, rendered by NVR · Not for navigation'
PROTOCOL = 'nvrsea'
# A 1 x 1 picture with alpha 0: the map's answer for a tile no file holds.
EMPTY_PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNgAAIAAAUAAen63NgAAAAASUVORK5CYII=')
FILE_NAME = re.compile(r'^(top|b[1-9][0-9]*)-([0-9a-f]{8})\.pmtiles$')
_HEX64 = re.compile(r'^[0-9a-f]{64}$')
_HEX16 = re.compile(r'^[0-9a-f]{16}$')
MANIFEST_KEYS = {'format', 'build', 'tileSize', 'minzoom', 'maxzoom', 'bounds', 'under_forecast', 'option', 'settings', 'files', 'fixture'}
FILE_KEYS = {'name', 'kind', 'zooms', 'rows', 'bounds', 'bytes', 'sha256'}


def file_name(part: str, sha256: str) -> str:
    """'top' or 'b<k>' plus the first 8 hex of the file's own SHA-256."""
    return f'{part}-{sha256[:8]}.pmtiles'


def build_id(names) -> str:
    """16 hex that change whenever any file changes (the names carry their hashes)."""
    return sha256_bytes(('\n'.join(sorted(names)) + '\n').encode())[:16]


def tile_url(build: str) -> str:
    return f'{PROTOCOL}://{build}/{{z}}/{{x}}/{{y}}'


def route(manifest: dict, z: int, x: int, y: int):
    """The name of the one file that holds tile z/x/y, or None (the map then
    answers EMPTY_PNG). Zooms and z10 rows only; bounds are not consulted."""
    if z < manifest['minzoom'] or z > manifest['maxzoom']: return None
    n = 1 << z
    if not (0 <= x < n and 0 <= y < n): return None
    for f in manifest['files']:
        lo, hi = f['zooms']
        if z < lo or z > hi: continue
        if f['rows'] is None: return f['name']
        if z < BAND_ZOOM: continue
        r = y >> (z - BAND_ZOOM)
        if f['rows'][0] <= r <= f['rows'][1]: return f['name']
    return None


def _bounds_ok(b):
    return (isinstance(b, list) and len(b) == 4 and all(_is_num(v) for v in b)
            and -180 <= b[0] < b[2] <= 180 and -85.06 <= b[1] < b[3] <= 85.06)


def validate_manifest(m) -> list:
    """Every way a manifest breaks the contract (empty when it is good)."""
    out = []
    if not isinstance(m, dict): return ['the manifest must be an object']
    for k in sorted(set(m) - MANIFEST_KEYS): out.append(f'{k} is not a manifest key')
    for k in sorted(MANIFEST_KEYS - {'fixture'} - set(m)): out.append(f'{k} is missing')
    if out: return out
    if m['format'] != FORMAT or isinstance(m['format'], bool): out.append(f'format must be {FORMAT}')
    if m['tileSize'] != MAP_TILE_SIZE: out.append(f'tileSize must be {MAP_TILE_SIZE}')
    if m['minzoom'] != MIN_ZOOM or m['maxzoom'] != MAX_ZOOM: out.append(f'zooms must be {MIN_ZOOM} to {MAX_ZOOM}')
    if not _bounds_ok(m['bounds']): out.append('bounds must be [west, south, east, north]')
    if not _is_num(m['under_forecast']) or not 0 <= m['under_forecast'] <= 1: out.append('under_forecast must be a number from 0 to 1')
    s = m['settings']
    if not isinstance(s, dict) or not s: out.append('settings must be the settings the tiles were made with'); s = {}
    else:
        sp = validate_config({**s, 'status': {'owners_confirmed': False, 'note': 'x'}, 'under_forecast': m['under_forecast'],
                              'guards': {'min_free_gb': 0, 'min_mem_available_gb': 0, 'max_rss_gb': 0},
                              'gates': {'seam_p999_de': None, 'seam_max_de': None, 'legibility_min_de': 0},
                              'verify': {'prep_windows': 0, 'render_windows': 0, 'max_blocks': 0, 'probe_blocks': 0}})
        out += [f'settings: {p}' for p in sp]
        for k in RUNTIME_KEYS:
            if k in s: out.append(f'settings must not hold {k}')
    if m['option'] not in ('A', 'B') or (s and m['option'] != s.get('option')): out.append('option must be A or B, as in settings')
    fx = m.get('fixture')
    if fx is not None:
        if (not isinstance(fx, dict) or set(fx) != {'kind', 'from', 'left_out'} or fx['kind'] not in ('example', 'stub', 'cut')
                or not isinstance(fx['from'], str)
                or not (fx['left_out'] is None or (isinstance(fx['left_out'], list) and len(fx['left_out']) == 3 and all(_is_int(v) for v in fx['left_out'])))):
            out.append('fixture must be {"kind": "example"|"stub"|"cut", "from": text, "left_out": null or [z, x, y]}')
    files = m['files']
    if not isinstance(files, list) or not files: return out + ['files must list the archives']
    cap = (s.get('pack') or {}).get('file_cap_bytes', 45_000_000)
    total_cap = (s.get('pack') or {}).get('total_cap_bytes', 200_000_000)
    names, tops, bands = [], [], []
    for i, f in enumerate(files):
        where = f'files[{i}]'
        if not isinstance(f, dict): out.append(f'{where} must be an object'); continue
        if set(f) != FILE_KEYS: out.append(f'{where} must have exactly {", ".join(sorted(FILE_KEYS))}'); continue
        mm = FILE_NAME.match(f['name']) if isinstance(f['name'], str) else None
        if not mm: out.append(f'{where}.name must be top-<8 hex>.pmtiles or b<k>-<8 hex>.pmtiles'); continue
        names.append(f['name'])
        if not (isinstance(f['sha256'], str) and _HEX64.match(f['sha256'])): out.append(f'{where}.sha256 must be 64 hex')
        elif mm.group(2) != f['sha256'][:8]: out.append(f'{where}.name must carry the first 8 hex of its sha256')
        if not _is_int(f['bytes']) or f['bytes'] <= 0: out.append(f'{where}.bytes must be a whole number above 0')
        elif f['bytes'] >= cap: out.append(f'{where} is {f["bytes"]} bytes: the cap is {cap}')
        if not _bounds_ok(f['bounds']): out.append(f'{where}.bounds must be [west, south, east, north]')
        elif _bounds_ok(m['bounds']):
            b, B = f['bounds'], m['bounds']
            if b[0] < B[0] - 1e-9 or b[1] < B[1] - 1e-9 or b[2] > B[2] + 1e-9 or b[3] > B[3] + 1e-9: out.append(f'{where}.bounds must lie inside the manifest bounds')
        part = mm.group(1)
        if part == 'top':
            tops.append(f)
            if f['kind'] != 'top' or f['zooms'] != list(TOP_ZOOMS) or f['rows'] is not None:
                out.append(f'{where}: the top file has kind "top", zooms {list(TOP_ZOOMS)} and rows null')
        else:
            bands.append((int(part[1:]), f))
            if f['kind'] != 'band' or f['zooms'] != list(BAND_ZOOMS):
                out.append(f'{where}: a band has kind "band" and zooms {list(BAND_ZOOMS)}')
            r = f['rows']
            if not (isinstance(r, list) and len(r) == 2 and all(_is_int(v) for v in r) and r[0] <= r[1]):
                out.append(f'{where}.rows must be [first, last] z10 rows')
    if len(tops) != 1: out.append('there must be exactly one top file')
    if [k for k, _ in bands] != list(range(1, len(bands) + 1)): out.append('bands must be b1, b2, ... in order, after the top file')
    elif files[0] is not (tops[0] if tops else None): out.append('the top file comes first')
    for (_, a), (_, b) in zip(bands, bands[1:]):
        try:
            if b['rows'][0] != a['rows'][1] + 1: out.append(f'{b["name"]} must start on the z10 row after {a["name"]} ends')
        except (TypeError, IndexError, KeyError):
            pass
    # The bands cover the box: from the z10 row of its north edge to that of its south
    # edge (pack's box rows), so no z12 to z14 tile inside it falls to the empty tile.
    if _bounds_ok(m['bounds']):
        _, y0, _, y1 = box_tiles(m['bounds'], BAND_ZOOM)
        try:
            if not bands or bands[0][1]['rows'][0] > y0 or bands[-1][1]['rows'][1] < y1 - 1:
                out.append(f'the bands must cover the z10 rows of the bounds, {y0} to {y1 - 1}')
        except (TypeError, IndexError, KeyError):
            pass
    if len(set(names)) != len(names): out.append('file names must differ')
    if all(_is_int(f.get('bytes')) for f in files if isinstance(f, dict)):
        total = sum(f['bytes'] for f in files if isinstance(f, dict))
        if total > total_cap: out.append(f'the files add up to {total} bytes: the cap is {total_cap}')
    if not (isinstance(m['build'], str) and _HEX16.match(m['build'])): out.append('build must be 16 hex')
    elif names and m['build'] != build_id(names): out.append('build must be build_id() of the file names')
    return out


# --- The context a step runs in ------------------------------------------------------

def default_log(*parts):
    print(*parts, file=sys.stderr, flush=True)


@dataclass
class Context:
    """What the runner hands each step. A step reads its settings from cfg (only
    the keys its STEPS entry lists), its inputs and outputs under work."""
    work: str
    cache: str
    cfg: dict
    lock: dict | None = None            # inputs.lock.json
    box: tuple | None = None            # --box (w, s, e, n): a pilot over this box only
    rows: tuple | None = None           # --rows (first, last) z10 rows: a shard
    offline: bool = False
    repo: str = REPO
    log: Callable = field(default=default_log, repr=False)

    def path(self, rel: str) -> str:
        return os.path.join(self.work, rel)

    def lock_box(self) -> tuple:
        if not self.lock: raise BuildStop(EXIT_MISSING, 'no inputs.lock.json: run `build-relief.py lock` first')
        return tuple(self.lock['box'])

    def bd(self):
        return load_build_depth(self.repo)


def step_context(ctx: Context, name: str) -> Context:
    """The context for one step: the same, with only the settings it may read."""
    return dataclasses.replace(ctx, cfg=config_subset(ctx.cfg, step(name)['reads']))


_BD = {}


def load_build_depth(repo: str = REPO):
    """tools/depth/build-depth.py as a module (its chart outline, chart box and
    licence rules). Never changed in a way that changes its output, so
    depth.pmtiles stays the same. Needs numpy."""
    import importlib.util
    p = os.path.join(repo, 'tools', 'depth', 'build-depth.py')
    if p not in _BD:
        spec = importlib.util.spec_from_file_location('build_depth', p)
        mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
        _BD[p] = mod
    return _BD[p]


# --- Same inputs, same bytes ------------------------------------------------------------

# Set in the environment of every process the build starts (and of the Python
# tests). PYTHONHASHSEED reaches only a process started without -I or -E: the
# runner starts its workers as `python -s -P` with every other PYTHON* variable
# removed. Even so no output may depend on hash order: sort every set first.
# (The pmtiles Writer uses hash() only to find repeated tiles; the bytes do not
# depend on it.)
DETERMINISTIC_ENV = {
    'PYTHONHASHSEED': '0',
    'OMP_NUM_THREADS': '1',
    'OPENBLAS_NUM_THREADS': '1',
    'MKL_NUM_THREADS': '1',
    'GDAL_NUM_THREADS': '1',
    'GDAL_CACHEMAX': '512',
    'LC_ALL': 'C',
    'TZ': 'UTC',
}

FINGERPRINT_DISTS = ('numpy', 'scipy', 'rasterio', 'pillow', 'pmtiles', 'bpy', 'openexr', 'shapely', 'mapbox-vector-tile')


def host_fingerprint(extra: dict | None = None) -> dict:
    """What decides whether two machines give the same bytes: the CPU model and
    flags, and the versions of Python, the packages and their libraries. `extra`
    adds what only Blender knows (Cycles, Embree, OIDN). `id` is its short hash."""
    import platform
    from importlib import metadata
    cpu, flags = '', ''
    try:
        with open('/proc/cpuinfo', encoding='utf-8') as f:
            for line in f:
                k, _, v = line.partition(':'); k = k.strip()
                if k == 'model name' and not cpu: cpu = v.strip()
                elif k == 'flags' and not flags: flags = ' '.join(sorted(v.split()))
    except OSError:
        pass
    versions = {'python': platform.python_version()}
    for d in FINGERPRINT_DISTS:
        try: versions[d] = metadata.version(d)
        except metadata.PackageNotFoundError: versions[d] = None
    libs = {'zlib': zlib.ZLIB_RUNTIME_VERSION}
    try:
        from PIL import features
        libs['libwebp'] = features.version('webp')
    except Exception:
        libs['libwebp'] = None
    try:
        import rasterio
        libs['gdal'] = rasterio.__gdal_version__
    except Exception:
        libs['gdal'] = None
    if extra: libs.update(extra)
    fp = {'cpu': cpu, 'flags_sha256': sha256_bytes(flags.encode()), 'machine': platform.machine(),
          'versions': versions, 'libraries': libs}
    fp['id'] = sha256_bytes(canonical_json(fp))[:16]
    return fp


# --- Examples (tools/relief/examples) --------------------------------------------------

EXAMPLE_BOX = [-77.4749999, 36.6, -75.3, 39.675]   # today's chart box (bd.chart_box over config/groups)
EXAMPLE_BANDS = [[388, 391], [392, 395], [396, 399]]
EXAMPLE_NOTE = 'EXAMPLE ONLY, made up by tools/relief/contract.py to show the format: no real file, size or count.'


def _clip_lat(b, box):
    return [max(b[0], box[0]), max(b[1], box[1]), min(b[2], box[2]), min(b[3], box[3])]


def example_manifest(cfg: dict) -> dict:
    files = []
    sha = sha256_bytes(b'example top')
    files.append({'name': file_name('top', sha), 'kind': 'top', 'zooms': list(TOP_ZOOMS), 'rows': None,
                  'bounds': list(EXAMPLE_BOX), 'bytes': 1000000, 'sha256': sha})
    for k, rows in enumerate(EXAMPLE_BANDS, 1):
        sha = sha256_bytes(f'example b{k}'.encode())
        n = tile_bounds_lonlat(BAND_ZOOM, 0, rows[0])[3]; s = tile_bounds_lonlat(BAND_ZOOM, 0, rows[1])[1]
        files.append({'name': file_name(f'b{k}', sha), 'kind': 'band', 'zooms': list(BAND_ZOOMS), 'rows': list(rows),
                      'bounds': [round(v, 7) for v in _clip_lat([EXAMPLE_BOX[0], s, EXAMPLE_BOX[2], n], EXAMPLE_BOX)],
                      'bytes': 1000000 * (k + 1), 'sha256': sha})
    return {'format': FORMAT, 'build': build_id([f['name'] for f in files]), 'tileSize': MAP_TILE_SIZE,
            'minzoom': MIN_ZOOM, 'maxzoom': MAX_ZOOM, 'bounds': list(EXAMPLE_BOX), 'under_forecast': cfg['under_forecast'],
            'option': cfg['option'], 'settings': manifest_settings(cfg), 'files': files,
            'fixture': {'kind': 'example', 'from': EXAMPLE_NOTE, 'left_out': None}}


def example_route_cases(m: dict) -> dict:
    """Tiles at every zoom from 6 to 15: the box's corners and middle, both sides of
    every band edge, and tiles outside the world or the zooms."""
    pts = [(EXAMPLE_BOX[0] + 1e-6, EXAMPLE_BOX[3] - 1e-6), (EXAMPLE_BOX[2] - 1e-6, EXAMPLE_BOX[1] + 1e-6),
           ((EXAMPLE_BOX[0] + EXAMPLE_BOX[2]) / 2, (EXAMPLE_BOX[1] + EXAMPLE_BOX[3]) / 2), (-74.0, 38.0), (-80.0, 40.5)]
    cases = set()
    for z in range(6, 16):
        for lon, lat in pts:
            tx, ty = lonlat_to_tile(lon, lat, z); cases.add((z, int(tx), int(ty)))
        if z >= BAND_ZOOM:
            k = 2 ** (z - BAND_ZOOM)
            for f in m['files']:
                if f['rows'] is None: continue
                for r in (f['rows'][0], f['rows'][1]):
                    cases.add((z, 2333 * k // 2 ** (13 - BAND_ZOOM), r * k)); cases.add((z, 2333 * k // 2 ** (13 - BAND_ZOOM), r * k + k - 1))
                cases.add((z, 0, f['rows'][0] * k - 1)); cases.add((z, 0, f['rows'][1] * k + k))
        cases.add((z, -1, 0)); cases.add((z, 0, 2 ** z)); cases.add((z, 2 ** z, 0))
    out = [{'z': z, 'x': x, 'y': y, 'file': route(m, z, x, y)} for z, x, y in sorted(cases)]
    return {'_about': 'route(manifest, z, x, y) for the example manifest (seafloor.json here): the file each tile is read from, or null for the empty tile. seafloor.js route() must give the same.',
            'manifest': 'seafloor.json', 'cases': out}


def _depth_licences():
    p = os.path.join(REPO, 'tools', 'depth', 'sources.json')
    with open(p, encoding='utf-8') as f: return json.load(f)['licences']


def example_sources(m: dict) -> dict:
    zooms = {str(z): {'tiles': 1, 'bytes': 1000, 'drawn_pixels': 1000} for z in range(MIN_ZOOM, MAX_ZOOM + 1)}
    return {'built_from': EXAMPLE_NOTE, 'box': list(EXAMPLE_BOX), 'zooms': zooms, 'bytes': sum(f['bytes'] for f in m['files']),
            'licences': _depth_licences(), 'files': copy.deepcopy(m['files']), 'settings': copy.deepcopy(m['settings'])}


def example_build(m: dict) -> dict:
    z = '0' * 64
    return {
        'format': FORMAT, 'note': EXAMPLE_NOTE, 'build': m['build'], 'contract_version': CONTRACT_VERSION,
        'lock_sha256': z, 'config_sha256': z, 'settings': copy.deepcopy(m['settings']),
        'code': {f'tools/relief/{f}': z for f in sorted({c for s in STEPS for c in s['code']} | {'contract.py', 'build-relief.py'})},
        'versions': {'python': '3.11.18', 'numpy': '1.26.4', 'scipy': '1.17.1', 'rasterio': '1.4.4', 'pillow': '13.0.0',
                     'pmtiles': '3.8.2', 'bpy': '5.0.1', 'openexr': '3.5.5', 'shapely': '2.2.0', 'mapbox-vector-tile': '2.3.0'},
        'hosts': [{'id': '0' * 16, 'cpu': 'example CPU', 'flags_sha256': z, 'units': 1}],
        'scene': {lv: {'flat_rgb': [1.0, 1.0, 1.0], 'cell_m': 1.0, 'deepest_m': 1.0, 'l_max_m': 1.0, 'ring3_px': 1} for lv in ('fine', 'low')},
        'prep': {'halo_px': {'fine': 256, 'low': 256}},
        'counts': {'water_tiles': 1, 'windows': {'fine': 1, 'low': 1}, 'blocks': {'fine': 1, 'low': 1},
                   'tiles': {str(zz): 1 for zz in range(MIN_ZOOM, MAX_ZOOM + 1)}},
        'bytes': {'zooms': {str(zz): 1000 for zz in range(MIN_ZOOM, MAX_ZOOM + 1)}, 'files': {f['name']: f['bytes'] for f in m['files']}},
        'shade_clip_share': 0.0,
        'palette': {'option': m['option'], 'extremes': [[6, 21, 42], [95, 166, 196]]},
        'checks': {'gold_px': 0, 'grey_px': 0, 'alpha_mismatch_px': 0, 'read_back': 'passed', 'windows_agree': 'not run', 'seams': None},
        'verify': None,
        'files': copy.deepcopy(m['files']),
    }


def examples(cfg: dict) -> dict:
    """Every file of tools/relief/examples, by name, as bytes."""
    m = example_manifest(cfg)
    return {'seafloor.json': json_bytes(m), 'route-cases.json': json_bytes(example_route_cases(m)),
            'sources.json': json_bytes(example_sources(m)), 'build.json': json_bytes(example_build(m))}


def _main(argv):
    cmd = argv[1] if len(argv) > 1 else ''
    if cmd not in ('examples', 'check-examples'):
        print(__doc__.strip(), file=sys.stderr); return EXIT_USAGE
    try:
        cfg = load_config()
    except BuildStop as e:
        print(e.message, file=sys.stderr); return e.code
    stale = []
    for name, data in examples(cfg).items():
        p = os.path.join(EXAMPLES_DIR, name)
        old = None
        if os.path.exists(p):
            with open(p, 'rb') as fh: old = fh.read()
        if old == data: continue
        if cmd == 'examples': write_bytes(p, data); print('wrote', os.path.relpath(p, REPO))
        else: stale.append(name)
    if stale:
        print('out of date (run: python -I tools/relief/contract.py examples):', ', '.join(stale), file=sys.stderr)
        return EXIT_CHECK
    return EXIT_OK


if __name__ == '__main__':
    sys.exit(_main(sys.argv))
