"""Prep (part P6 of the seafloor Stage 2 build): one window's depth for the render.

For one window (a z11 tile at the fine level, a z8 tile at the low level) it
writes `prep/<level>/<zw>-<x>-<y>.npz` (tools/relief/README.md, Contracts,
C5.7): the depth the render uses and the water count, over the window's
region (its core plus the render's reach).

The steps, ported from the Stage 1 prototype (prototype/prep.py), in order:

1. **Mosaic.** BlueTopo's elevation (band 1) and contributor (band 3) on the
   level's grid, the lock's tiles in lock order, the first valid value
   winning. Our own sampler, not GDAL's warper: GDAL gives a pixel different
   values depending on the chunk it is warped in (measured: up to 0.08 m), so
   two windows would not agree. Each pixel centre goes to the tile's UTM
   coordinates exactly at every 64th pixel of the global grid and bilinearly
   between (well under a thousandth of a pixel off); elevation is bilinear,
   with the weights of missing neighbours left out (as GDAL does), and the
   contributor is the nearest cell. The low level samples the overview whose
   cells are about half its own, so a low pixel is an average, not a point.
2. **Depth** is minus the elevation in charted water (count above 0),
   clipped at 0 m. Gaps are filled, in order: Gaussian fills of
   `prep.fill_px` pixels from the depths around them; the coarse layer's
   `filled`; the chart's DRVAL1 at the pixel centre; DRVAL1 from at most a
   few pixels away (chart-edge pixels whose centre lies just outside the
   chart's depth area). Never 0 m in place of a missing depth: a water pixel
   still without one stops the build with its position.
3. **Smoothing by survey quality** (the banding filter). Surveys with full
   coverage keep every detail; sparse or generalised ones (old lead-line and
   set-line surveys, whose depths NOAA interpolated into stepped facets) are
   smoothed by 25 to 45 m, filled gaps by 40 m, blended through the levels
   `prep.quality_levels_m` by a smoothing map blurred `prep.smap_blur_m`.
   In those surveys bumps and pits under about 100 m across go too (most are
   single soundings between lines) and channel walls keep their height but
   lose steepness; a full-coverage survey is not changed at all, except within
   the smoothing map's blur of a sparse survey or a gap.
4. **Survey stripes** (fine level only, `prep.stripe.min_zoom`). Only where
   NOAA's interpolated strips (survey ids ending `.interpolated`, and the
   `.filled` fills of gaps between multibeam swaths) are interleaved with
   measured ones, which the contributor band shows. There, detail smaller
   than a cut of 2.5 times the mean absolute detail nearby (held between 0.15
   and 0.4 m) is taken out across the line spacing; taller detail (scour
   holes, channel walls, wrecks, sand waves taller than the cut) is kept
   almost whole (a soft "garrote" threshold). On the measured pixels between
   the strips the cut is `prep.stripe.measured_cut` times as high:
   - 1 (the default, the Stage 1 method the owners approved): the measured
     strips' own texture under the cut goes with the stripes, so inside an
     interleaved area real seabed texture is about halved (rms, measured on
     four real windows) and the area ends, over a few tens of metres, against
     untouched texture outside it: a seam along the survey's outline;
   - 0: every measured pixel keeps its value, bit for bit, and more of the
     stripes stay (the measured strips are textured, the interpolated ones
     smooth);
   - between: between the two (figures in tools/relief/README.md).
   **Stripes anywhere else are left as they are**, in particular the straight
   swath lines inside modern full-coverage multibeam surveys, which are most of
   the deep water: the prototype's directional destripe() was dropped (plan
   3.3; Stage 1 dropped frequency filters for the marks they left). The info's
   `striped_share` and `stripe_removed_rms_m` describe the interleaved areas
   only.

**Same inputs, same bytes, and windows agree** (C5.7, C11). Every value
depends on its global position alone: the work runs over the region plus a
halo at least as wide as the summed reach of every filter (worked out here
and refused if smaller), wide blurs run on block means of a power-of-two size
anchored at global pixel 0 and are brought back with fixed bilinear weights,
box sums are exact sums of integers, there are no running-sum filters on
floats and no loop that stops early.

    python -I tools/relief/prep.py --work DIR --cache DIR fine 11 589 782

prints the info of one window (the runner, build-relief.py, normally calls
prep_window; its `verify` calls windows_agree, which preps a window with its
halo and with twice the halo, and the next window, and compares the bytes).
"""
from __future__ import annotations

import json
import math
import numbers
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import contract as C  # noqa: E402

# --- Constants of this step (not settings; listed in the hand-over notes) ----

LATTICE_PX = 64            # source coordinates exact every 64th level pixel, bilinear between
SOURCE_PX_PER_CELL = 1.75  # sample the coarsest overview with at least this many cells per level pixel
BLUR_DIRECT_MAX = 6.0      # Gaussians below this sigma (px) run directly; wider ones on block means
BLUR_K_MAX = 64            # largest block size (a power of two that divides 64)
TRUNCATE = 4.0             # Gaussian kernels reach this many sigmas (scipy's default)
NCONV_MIN_WEIGHT = 1e-4    # a normalised blur is NaN where less than this share of weight had data
BILINEAR_MIN_WEIGHT = 1e-6  # a sample needs this much weight on cells with data (as GDAL)
DRVAL1_SPREAD_PX = (2, 4)  # DRVAL1 carried this far (Gaussian sigmas) to chart-edge pixels
STRIP_ROWS = 256           # rows sampled at a time (memory)
SMOOTHED_M = 10.0          # info: water counted as smoothed above this smoothing (m)
ALIGN = 64                 # regions, halos and work areas start and end on multiples of this


def _np():
    import numpy as np
    return np


def _ndi():
    from scipy import ndimage
    return ndimage


# --- Blurs that depend only on global position ----------------------------------

def _pow2_floor(v: float) -> int:
    k = 1
    while k * 2 <= v: k *= 2
    return k


def blur_plan(s: float) -> tuple:
    """(k, sigma on the k-grid, reach in pixels) of a Gaussian blur of sigma s px.
    k = 1: a direct Gaussian. k > 1: block means of k x k pixels anchored at
    global pixel 0, a Gaussian on them, bilinear back. reach: no output pixel
    depends on an input further away than this."""
    if s <= 0: return 1, 0.0, 0
    if s < BLUR_DIRECT_MAX: return 1, float(s), int(TRUNCATE * s + 0.5)
    k = min(BLUR_K_MAX, max(2, _pow2_floor(s / 3.0)))
    sc = math.sqrt(max(s * s - k * k / 12.0, 1.0)) / k
    rc = int(TRUNCATE * sc + 0.5)
    return k, sc, k * (rc + 2)


def blur_reach(s: float) -> int: return blur_plan(s)[2]


def block_mean(x, k: int):
    """Means of k x k blocks, as explicit sums of slices in a fixed order (float64)."""
    np = _np()
    H, W = x.shape
    t = np.zeros((H // k, W), np.float64)
    for i in range(k): t += x[i::k, :]
    c = np.zeros((H // k, W // k), np.float64)
    for j in range(k): c += t[:, j::k]
    c *= 1.0 / (k * k)
    return c


def _lin(n_out: int, k: int, n_in: int):
    """Bilinear weights from k-blocks back to pixels: pixel p takes cells i0, i1
    with weights 1 - t, t (exact: k is a power of two). Clamped at the edges."""
    np = _np()
    u = (np.arange(n_out, dtype=np.float64) + 0.5) / k - 0.5
    i0 = np.floor(u).astype(np.int64)
    t = u - i0
    i1 = np.minimum(i0 + 1, n_in - 1); i0 = np.clip(i0, 0, n_in - 1)
    return i0, i1, t


def upsample(c, k: int, shape):
    np = _np()
    H, W = shape
    r0, r1, tr = _lin(H, k, c.shape[0])
    c0, c1, tc = _lin(W, k, c.shape[1])
    R = c[r0, :] * (1.0 - tr)[:, None] + c[r1, :] * tr[:, None]
    out = np.empty((H, W), np.float32)
    for a in range(0, H, 512):
        b = min(H, a + 512)
        out[a:b] = R[a:b][:, c0] * (1.0 - tc) + R[a:b][:, c1] * tc
    return out


def blur(x, s: float):
    """Gaussian blur of sigma s px (float32 out). Each output pixel depends on
    the inputs within blur_reach(s) only, the same wherever the array starts,
    provided it starts and ends on multiples of the block size (ALIGN)."""
    np, ndi = _np(), _ndi()
    k, sc, _ = blur_plan(s)
    if s <= 0: return np.asarray(x, np.float32)
    if k == 1: return ndi.gaussian_filter(np.asarray(x, np.float32), sc, mode='nearest', truncate=TRUNCATE)
    H, W = x.shape
    if H % k or W % k: raise ValueError(f'blur: a {H} x {W} array is not made of {k} x {k} blocks')
    c = ndi.gaussian_filter(block_mean(x, k), sc, mode='nearest', truncate=TRUNCATE)
    return upsample(c, k, (H, W))


def nconv(v, ok, s: float):
    """Gaussian blur of v over the pixels where ok, normalised (no bleed from
    the rest); NaN where almost no weight had data."""
    np = _np()
    if s <= 0: return np.where(ok, v, np.nan).astype(np.float32)
    a = blur(np.where(ok, v, 0).astype(np.float32), s)
    b = blur(ok.astype(np.float32), s)
    out = np.full(a.shape, np.nan, np.float32)
    np.divide(a, b, out=out, where=b > NCONV_MIN_WEIGHT)
    return out


def boxsum(x, k: int, dtype=None):
    """Sum over the k x k box (k odd) round each pixel, zero outside. x holds
    whole numbers (counts, or depths in 1/1024 m steps), so every sum is exact
    in float64 whatever the order: no running sums on floats."""
    np, ndi = _np(), _ndi()
    r = k // 2
    ones = np.ones(k, np.float64)
    H = x.shape[0]
    out = np.empty(x.shape, dtype or np.float64)
    for a in range(0, H, 512):
        b = min(H, a + 512)
        lo, hi = max(0, a - r), min(H, b + r)
        part = ndi.correlate1d(np.asarray(x[lo:hi], np.float64), ones, axis=0, mode='constant', cval=0.0)
        part = ndi.correlate1d(part[a - lo:a - lo + (b - a)], ones, axis=1, mode='constant', cval=0.0)
        out[a:b] = part
    return out


# --- How far everything reaches, and the halo -------------------------------------

def _odd_box(metres: float, cell: float) -> int:
    return max(3, int(round(metres / cell)) | 1)


def reach(cfg: dict, lvl) -> dict:
    """The reach of every filter (level pixels) and the total: no output pixel
    depends on an input further away than `total`. Reads grid and prep."""
    L = C.level(lvl); p = cfg['prep']; cell = C.cell_m(cfg, L)
    fills = sum(blur_reach(s) for s in p['fill_px'])
    drval1 = sum(blur_reach(s) for s in DRVAL1_SPREAD_PX)
    levels = max(blur_reach(m / cell) for m in p['quality_levels_m'])
    smap = blur_reach(p['smap_blur_m'] / cell)
    stripe_on = L.pz >= p['stripe']['min_zoom']
    st = p['stripe']
    if stripe_on:
        sm = blur_reach(st['sigma_m'] / cell)
        # The partial-coverage garrote (4b) smooths the first one's output.
        sm2 = blur_reach(st['partial']['sigma_m'] / cell)
        stripe_depth = sm + _odd_box(st['mad_window_m'], cell) // 2 + sm2
        stripe_mask = _odd_box(st['interleave_window_m'], cell) // 2 + 1 + blur_reach(st['interleave_blur_m'] / cell) + sm2
    else:
        stripe_depth = stripe_mask = 0
    total = max(stripe_depth + levels + max(fills, drval1), stripe_depth + smap, stripe_mask)
    return {'fills': fills, 'drval1_spread': drval1, 'quality_levels': levels, 'quality_map': smap,
            'stripe_depth': stripe_depth, 'stripe_mask': stripe_mask, 'after_fill': stripe_depth + levels, 'total': total}


def halo_px(cfg: dict, lvl) -> int:
    """The halo prep reads past a window's region: the total reach rounded up
    to a multiple of 64, and never less than prep.halo_min_px."""
    up = lambda v: -(-int(v) // ALIGN) * ALIGN
    return max(up(cfg['prep']['halo_min_px']), up(reach(cfg, lvl)['total']))


def check_halo(cfg: dict, lvl, halo):
    """Stops the build unless halo is a whole number of pixels (a Python or
    numpy integer: the prep file stores it as int64), a multiple of ALIGN and
    at least the filters' total reach."""
    need = reach(cfg, lvl)['total']
    if not isinstance(halo, numbers.Integral) or isinstance(halo, (bool, _np().bool_)):
        raise C.BuildStop(C.EXIT_USAGE, f'prep: a halo of {halo!r} is refused: it must be a whole number of pixels')
    if halo % ALIGN or halo < need:
        raise C.BuildStop(C.EXIT_USAGE, f'prep: a halo of {halo} px is refused: the filters reach {need} px at the '
                                        f'{C.level(lvl).name} level, so the halo must be a multiple of {ALIGN} of at least that')


# --- Inputs ------------------------------------------------------------------------

def horizontal_epsg(crs) -> str:
    """'EPSG:<code>' of a source's horizontal coordinates (BlueTopo: NAD83 / UTM
    with NAVD88 heights, a compound CRS). Stops the build if it cannot tell."""
    code = crs.to_epsg()
    if code: return f'EPSG:{code}'
    m = re.search(r'PROJCS\[.*?AUTHORITY\["EPSG","(\d+)"\]\](?=,VERT_CS)', crs.to_wkt())
    if m: return f'EPSG:{m.group(1)}'
    raise C.BuildStop(C.EXIT_CHECK, 'prep: a BlueTopo file has a coordinate system with no EPSG code for its horizontal part')


def merc_of_px(lvl, g):
    """Web Mercator metres of global level pixel centres g (x for columns; for
    rows the same with the sign turned: y = -merc_of_px)."""
    np = _np()
    return -C.WORLD / 2 + (np.asarray(g, np.float64) + 0.5) * C.level(lvl).merc_px_m


class Lattice:
    """A source CRS's coordinates of the level's pixel centres: exact (PROJ)
    at every LATTICE_PX-th global pixel, bilinear between. A pixel's value
    depends on its global position alone."""

    def __init__(self, lvl, epsg: str, r0: int, c0: int, h: int, w: int):
        np = _np()
        from rasterio.warp import transform
        L = LATTICE_PX
        self.i0, self.j0 = r0 // L, c0 // L
        ni, nj = (r0 + h - 1) // L - self.i0 + 2, (c0 + w - 1) // L - self.j0 + 2
        gr = (self.i0 + np.arange(ni)) * L; gc = (self.j0 + np.arange(nj)) * L
        X = np.broadcast_to(merc_of_px(lvl, gc)[None, :], (ni, nj)); Y = np.broadcast_to(-merc_of_px(lvl, gr)[:, None], (ni, nj))
        ux, uy = transform('EPSG:3857', epsg, X.ravel().tolist(), Y.ravel().tolist())
        self.ux = np.asarray(ux, np.float64).reshape(ni, nj); self.uy = np.asarray(uy, np.float64).reshape(ni, nj)

    def at(self, rows, cols):
        """UTM x, y of the pixel centres rows x cols (1-D global indices, each ascending)."""
        np = _np(); L = LATTICE_PX
        ir = rows // L - self.i0; tr = ((rows % L) / L)[:, None]
        jc = cols // L - self.j0; tc = ((cols % L) / L)[None, :]
        out = []
        for A in (self.ux, self.uy):
            a00 = A[ir][:, jc]; a01 = A[ir][:, jc + 1]; a10 = A[ir + 1][:, jc]; a11 = A[ir + 1][:, jc + 1]
            out.append((a00 * (1.0 - tc) + a01 * tc) * (1.0 - tr) + (a10 * (1.0 - tc) + a11 * tc) * tr)
        return out


def _bilinear(src, xs, ys):
    """NaN-aware bilinear sample of src (padded with one NaN cell on every side)
    at source pixel-centre coordinates xs, ys (unpadded). The weights of
    missing cells are left out and the rest renormalised."""
    np = _np()
    x0 = np.floor(xs); y0 = np.floor(ys)
    tx = xs - x0; ty = ys - y0
    H, W = src.shape
    xi = np.clip(x0.astype(np.int64) + 1, 0, W - 2); yi = np.clip(y0.astype(np.int64) + 1, 0, H - 2)
    num = np.zeros(xs.shape, np.float64); den = np.zeros(xs.shape, np.float64)
    for dy, wy in ((0, 1.0 - ty), (1, ty)):
        for dx, wx in ((0, 1.0 - tx), (1, tx)):
            v = src[yi + dy, xi + dx].astype(np.float64)
            w = wy * wx
            ok = np.isfinite(v)
            num += np.where(ok, w * np.where(ok, v, 0.0), 0.0)
            den += np.where(ok, w, 0.0)
    out = np.full(xs.shape, np.nan, np.float32)
    m = den > BILINEAR_MIN_WEIGHT
    out[m] = (num[m] / den[m]).astype(np.float32)
    return out


class WorkInputs:
    """Prep's inputs from the work folder, the cache and the lock (C4, C5)."""

    def __init__(self, ctx):
        self.ctx = ctx
        self._coarse = None
        self._contributors = None
        self._sources = {}

    # BlueTopo -------------------------------------------------------------
    def lock_tiles(self):
        if not self.ctx.lock: raise C.BuildStop(C.EXIT_MISSING, 'prep: no inputs.lock.json: run `build-relief.py lock` first')
        return self.ctx.lock['tiles']   # lock order: sorted by tile

    def _open(self, path, lvl):
        """(dataset, its overview level or None) for sampling at this level."""
        import rasterio
        key = (path, C.level(lvl).name)
        if key in self._sources: return self._sources[key]
        if not os.path.exists(path):
            raise C.BuildStop(C.EXIT_MISSING, f'prep: {os.path.basename(path)} is not in the cache ({os.path.dirname(path)}): run `build-relief.py fetch`')
        with rasterio.open(path) as ds:
            res = abs(ds.transform.a); ovs = ds.overviews(1)
        cell = C.level(lvl).merc_px_m * 0.78  # ground size, lowest in the box (cos 39.7); only picks the overview
        ovl = None
        for i, f in enumerate(ovs):
            if res * f * SOURCE_PX_PER_CELL <= cell: ovl = i
        ds = rasterio.open(path, overview_level=ovl) if ovl is not None else rasterio.open(path)
        self._sources[key] = (ds, ovl)
        return self._sources[key]

    def close(self):
        for ds, _ in self._sources.values(): ds.close()
        self._sources = {}

    def mosaic(self, lvl, r0, c0, h, w):
        """(elev float32, NaN none; contrib int32, 0 none) over level pixels
        [r0, r0 + h) x [c0, c0 + w): lock order, first valid value wins."""
        np = _np()
        import rasterio
        from rasterio.warp import transform_bounds
        from rasterio.windows import Window
        L = C.level(lvl)
        elev = np.full((h, w), np.nan, np.float32)
        contrib = np.zeros((h, w), np.int32)
        px = L.merc_px_m
        # The area's lon/lat box, with a margin, picks the candidate tiles.
        lon0, lat1 = C.tile_to_lonlat(c0 / C.TILE, r0 / C.TILE, L.pz)
        lon1, lat0 = C.tile_to_lonlat((c0 + w) / C.TILE, (r0 + h) / C.TILE, L.pz)
        m = 0.02
        cands = [t for t in self.lock_tiles() if t['bbox'][2] > lon0 - m and t['bbox'][0] < lon1 + m and t['bbox'][3] > lat0 - m and t['bbox'][1] < lat1 + m]
        lattices = {}
        stats = {'tiles': 0}
        with rasterio.Env(GDAL_CACHEMAX=256):
            for t in cands:
                ds, _ = self._open(os.path.join(self.ctx.cache, t['file']), L)
                epsg = horizontal_epsg(ds.crs)
                X0, Y0, X1, Y1 = transform_bounds(epsg, 'EPSG:3857', *ds.bounds, densify_pts=21)
                # The tile's pixels in the level grid, 4 px wider (a function of the tile alone).
                ga = max(r0, int(math.floor((C.WORLD / 2 - Y1) / px)) - 4); gb = min(r0 + h, int(math.ceil((C.WORLD / 2 - Y0) / px)) + 4)
                ca = max(c0, int(math.floor((X0 + C.WORLD / 2) / px)) - 4); cb = min(c0 + w, int(math.ceil((X1 + C.WORLD / 2) / px)) + 4)
                if gb <= ga or cb <= ca: continue
                stats['tiles'] += 1
                if epsg not in lattices: lattices[epsg] = Lattice(L, epsg, r0, c0, h, w)
                lat = lattices[epsg]
                T = ds.transform
                if T.b != 0 or T.d != 0: raise C.BuildStop(C.EXIT_CHECK, f'prep: {t["file"]} is rotated; only north-up BlueTopo is handled')
                cols = np.arange(ca, cb, dtype=np.int64)
                for a in range(ga, gb, STRIP_ROWS):
                    b = min(gb, a + STRIP_ROWS)
                    need = np.isnan(elev[a - r0:b - r0, ca - c0:cb - c0]) | (contrib[a - r0:b - r0, ca - c0:cb - c0] == 0)
                    if not need.any(): continue
                    ux, uy = lat.at(np.arange(a, b, dtype=np.int64), cols)
                    xs = (ux - T.c) / T.a - 0.5; ys = (uy - T.f) / T.e - 0.5
                    inside = (xs >= -0.5) & (xs < ds.width - 0.5) & (ys >= -0.5) & (ys < ds.height - 0.5)
                    if not inside.any(): continue
                    yy, xx = ys[inside], xs[inside]
                    wr0 = max(0, int(math.floor(yy.min())) - 1); wr1 = min(ds.height, int(math.floor(yy.max())) + 3)
                    wc0 = max(0, int(math.floor(xx.min())) - 1); wc1 = min(ds.width, int(math.floor(xx.max())) + 3)
                    data = ds.read([1, 3], window=Window(wc0, wr0, wc1 - wc0, wr1 - wr0))
                    pad = np.full((2, wr1 - wr0 + 2, wc1 - wc0 + 2), np.nan, np.float32)
                    pad[:, 1:-1, 1:-1] = data
                    E = elev[a - r0:b - r0, ca - c0:cb - c0]; K = contrib[a - r0:b - r0, ca - c0:cb - c0]
                    ev = _bilinear(pad[0], xx - wc0, yy - wr0)
                    e_full = np.full(xs.shape, np.nan, np.float32); e_full[inside] = ev
                    take = np.isnan(E) & ~np.isnan(e_full)
                    E[take] = e_full[take]
                    ni = np.clip(np.floor(yy - wr0 + 0.5).astype(np.int64) + 1, 0, pad.shape[1] - 1)
                    nj = np.clip(np.floor(xx - wc0 + 0.5).astype(np.int64) + 1, 0, pad.shape[2] - 1)
                    cv = pad[1][ni, nj]
                    c_full = np.zeros(xs.shape, np.int32)
                    okc = np.isfinite(cv) & (cv > 0)
                    cvi = np.zeros(cv.shape, np.int32); cvi[okc] = cv[okc].astype(np.int32)
                    c_full[inside] = cvi
                    takec = (K == 0) & (c_full > 0)
                    K[takec] = c_full[takec]
        return elev, contrib, stats

    # Work folder ------------------------------------------------------------
    def water(self, lvl, r0, c0, h, w):
        """(count uint8, drval1 float32) over the area from water/<level>/ (C5.3):
        a missing tile is land (count 0, DRVAL1 NaN)."""
        np = _np()
        L = C.level(lvl); n = C.WATER_PX
        count = np.zeros((h, w), np.uint8); drval1 = np.full((h, w), np.nan, np.float32)
        for ty in range(r0 // n, (r0 + h - 1) // n + 1):
            for tx in range(c0 // n, (c0 + w - 1) // n + 1):
                p = self.ctx.path(C.water_path(L, L.zt, tx, ty))
                if not os.path.exists(p): continue
                a = C.load_arrays(p)
                if tuple(a['origin'].tolist()) != (ty * n, tx * n): raise C.BuildStop(C.EXIT_CHECK, f'prep: {p} has origin {a["origin"].tolist()}, not {[ty * n, tx * n]}')
                ra, rb = max(r0, ty * n), min(r0 + h, (ty + 1) * n); ca, cb = max(c0, tx * n), min(c0 + w, (tx + 1) * n)
                count[ra - r0:rb - r0, ca - c0:cb - c0] = a['count'][ra - ty * n:rb - ty * n, ca - tx * n:cb - tx * n]
                drval1[ra - r0:rb - r0, ca - c0:cb - c0] = a['drval1'][ra - ty * n:rb - ty * n, ca - tx * n:cb - tx * n]
        return count, drval1

    def coarse(self):
        """(filled float32 cells, origin [row, col] in global fine pixels, cell size in fine pixels)."""
        if self._coarse is None:
            np = _np()
            p = self.ctx.path(C.COARSE_FILE)
            if not os.path.exists(p): raise C.BuildStop(C.EXIT_MISSING, f'prep: no {C.COARSE_FILE} in the work folder: run the coarse step first')
            with np.load(p, allow_pickle=False) as z:   # as C.load_arrays, but only the arrays prep reads
                # C.save_arrays stores a 0-d array as shape (1,) (np.ascontiguousarray), so read either.
                self._coarse = (z['filled'], [int(v) for v in z['origin']], int(z['cell'].reshape(-1)[0]))
        return self._coarse

    def contributors(self) -> dict:
        if self._contributors is None:
            p = self.ctx.path(C.CONTRIBUTORS_FILE)
            if not os.path.exists(p): raise C.BuildStop(C.EXIT_MISSING, f'prep: no {C.CONTRIBUTORS_FILE} in the work folder: run the licence step first')
            with open(p, encoding='utf-8') as f: self._contributors = json.load(f)['contributors']
        return self._contributors


def coarse_at(coarse, lvl, rows, cols):
    """The coarse layer's `filled` at level pixels (rows[i], cols[i]): bilinear
    between cell centres, missing cells left out (NaN when all four are)."""
    np = _np()
    filled, origin, cell = coarse
    L = C.level(lvl)
    k = cell / L.scale                     # cells per level pixel edge (16 fine, 2 low)
    o_r, o_c = origin[0] / L.scale, origin[1] / L.scale
    u = (np.asarray(rows, np.float64) - o_r + 0.5) / k - 0.5
    v = (np.asarray(cols, np.float64) - o_c + 0.5) / k - 0.5
    i0 = np.floor(u).astype(np.int64); j0 = np.floor(v).astype(np.int64)
    tu = u - i0; tv = v - j0
    H, W = filled.shape
    num = np.zeros(u.shape, np.float64); den = np.zeros(u.shape, np.float64)
    for di, wi in ((0, 1.0 - tu), (1, tu)):
        for dj, wj in ((0, 1.0 - tv), (1, tv)):
            ii, jj = i0 + di, j0 + dj
            inb = (ii >= 0) & (ii < H) & (jj >= 0) & (jj < W)
            val = np.full(u.shape, np.nan, np.float64)
            val[inb] = filled[ii[inb], jj[inb]]
            ok = np.isfinite(val)
            w = wi * wj
            num += np.where(ok, w * np.where(ok, val, 0.0), 0.0)
            den += np.where(ok, w, 0.0)
    out = np.full(u.shape, np.nan, np.float32)
    m = den > BILINEAR_MIN_WEIGHT
    out[m] = (num[m] / den[m]).astype(np.float32)
    return out


# --- Survey quality ------------------------------------------------------------------

def _survey_id(row: dict) -> str:
    return row.get('source_survey_id') or ''


def sigma_m(row: dict, p: dict) -> float:
    """How much to smooth a survey (Gaussian sigma, metres): full coverage none;
    NOAA's `.filled` swath-gap fills none either (they lie between the swaths of
    a modern multibeam survey, so the stripe step handles them: smoothed here,
    they would leave the swath pattern in the blurred smoothing map); sparse or
    generalised quality_sigma_per_uncert x its horizontal uncertainty, held
    between quality_sigma_min_m and quality_sigma_max_m."""
    if row.get('coverage') == '1' or _survey_id(row).endswith('.filled'): return 0.0
    try: hu = float(row.get('horizontal_uncert_fixed') or 0)
    except ValueError: hu = 0.0
    return float(min(max(hu * p['quality_sigma_per_uncert'], p['quality_sigma_min_m']), p['quality_sigma_max_m']))


def interpolated(row: dict) -> bool:
    """NOAA filled this survey's cells in between measured ones: `.interpolated`
    strips between survey lines, `.filled` gaps between multibeam swaths."""
    return _survey_id(row).endswith(('.interpolated', '.filled'))


def partial(row: dict) -> bool:
    """A measured survey without full bathymetric coverage (`bathy_coverage`
    0): lines at a set spacing, which BlueTopo lays between another survey's
    swaths with straight ramps from one to the next. Interleaved with that
    survey, flats and ramps alternate, and raised 60 times they shade as
    stripes. NOAA's own fills (interpolated()) are not counted here."""
    return not interpolated(row) and str(row.get('bathy_coverage', '')).strip() == '0'


# --- The region ------------------------------------------------------------------------

def vmhwm_mb() -> int:
    """This process's peak memory (VmHWM) in MB, 0 if /proc is not there."""
    try:
        with open('/proc/self/status', encoding='utf-8') as f:
            for line in f:
                if line.startswith('VmHWM:'): return int(line.split()[1]) // 1024
    except OSError:
        pass
    return 0


def interleave(mask, known, water, st: dict, cell: float):
    """Where a kind of survey (mask) is interleaved with others, 0 to 1: its
    share of the surveyed pixels in a box of interleave_window_m, away from 0
    and 1, times the density of its edges there, both over a ramp
    ([start, width]), blurred by interleave_blur_m, 0 on land. A survey alone
    (share 0 or 1) gets 0."""
    np = _np()
    kb = _odd_box(st['interleave_window_m'], cell); n = kb * kb
    num = boxsum(mask, kb, np.float32); den = boxsum(known, kb, np.float32)
    frac = np.zeros(mask.shape, np.float32)
    okd = den > 0.3 * n
    frac[okd] = num[okd] / den[okd]
    del num, den, okd
    edges = (np.abs(np.diff(mask.astype(np.int8), axis=0, prepend=mask[:1].astype(np.int8)))
             + np.abs(np.diff(mask.astype(np.int8), axis=1, prepend=mask[:, :1].astype(np.int8)))) > 0
    dens = boxsum(edges, kb, np.float32) / np.float32(n)
    del edges
    s0, sw = st['interleave_share']; d0, dw = st['interleave_density']
    w = (np.clip((np.minimum(frac, 1 - frac) - s0) / sw, 0, 1) * np.clip((dens - d0) / dw, 0, 1)).astype(np.float32)
    del frac, dens
    return blur(w, st['interleave_blur_m'] / cell) * water


def prep_region(inp, cfg: dict, lvl, r0: int, c0: int, size: int, halo: int | None = None, diag: bool = False) -> dict:
    """Prep of the square region [r0, r0 + size)^2 of level pixels, from inputs
    `inp` (WorkInputs, or a test's stand-in with the same methods). Returns
    {'depth', 'count', 'halo', 'info'} and, with diag, the stages ('survey',
    'filled', 'smoothed', 'striped', 'smap', 'inter', 'interp'), each over the region."""
    np = _np()
    L = C.level(lvl); p = cfg['prep']; cell = C.cell_m(cfg, L)
    if r0 % ALIGN or c0 % ALIGN or size % ALIGN or size <= 0:
        raise C.BuildStop(C.EXIT_USAGE, f'prep: a region must start and end on multiples of {ALIGN} px (got {r0}, {c0}, {size})')
    rch = reach(cfg, L)
    if halo is None: halo = halo_px(cfg, L)
    check_halo(cfg, L, halo)
    halo = int(halo)   # a numpy integer (the file stores int64) works as a Python one from here
    A0, B0, N = r0 - halo, c0 - halo, size + 2 * halo     # the work area
    core = (slice(halo, halo + size), slice(halo, halo + size))

    def crop(a): return a[core].copy()

    info = {'level': L.name, 'halo': halo, 'reach_px': rch['total']}
    out = {}

    # 1. Mosaic and water.
    elev, contrib, ms = inp.mosaic(L, A0, B0, N, N)
    count, drval1 = inp.water(L, A0, B0, N, N)
    water = count > 0
    info['tiles'] = ms.get('tiles', 0)

    # 2. Depth and gap fills.
    f = np.where(water, -elev, np.nan).astype(np.float32)
    del elev
    np.maximum(f, 0, out=f, where=~np.isnan(f))
    has = ~np.isnan(f)
    gap = water & ~has
    wc = water[core]
    info['water_px'] = int(wc.sum())
    info['survey_share'] = round(float(has[core][wc].mean()) if wc.any() else 0.0, 6)
    del has
    if diag: out['survey'] = crop(f)
    filled_by = {}
    for s in p['fill_px']:
        miss = water & np.isnan(f)
        g = nconv(np.nan_to_num(f), ~np.isnan(f), s)
        f[miss] = g[miss]
        del g
    filled_by['fine'] = int((gap & ~np.isnan(f))[core].sum())
    miss = water & np.isnan(f)
    rr, cc = np.nonzero(miss)
    if rr.size:
        f[rr, cc] = coarse_at(inp.coarse(), L, rr + A0, cc + B0)
    filled_by['coarse'] = int((miss & ~np.isnan(f))[core].sum())
    dv = np.where(np.isnan(drval1), np.nan, np.maximum(drval1, 0)).astype(np.float32)
    del drval1
    miss = water & np.isnan(f)
    f[miss] = dv[miss]
    filled_by['drval1'] = int((miss & ~np.isnan(f))[core].sum())
    miss = water & np.isnan(f)
    if miss.any():
        for s in DRVAL1_SPREAD_PX:
            g = nconv(np.nan_to_num(dv), ~np.isnan(dv), s)
            nd = np.isnan(dv); dv[nd] = g[nd]
            del g
        f[miss] = dv[miss]
    filled_by['drval1_near'] = int((miss & ~np.isnan(f))[core].sum())
    del dv
    still = water & np.isnan(f)
    # Only pixels that can reach the region matter here; any other is checked by its own window.
    m = halo - rch['after_fill']
    zone = (slice(max(0, m), N - max(0, m)),) * 2
    if still[zone].any():
        i, j = (int(v[0]) for v in np.nonzero(still[zone]))
        g_r, g_c = A0 + zone[0].start + i, B0 + zone[1].start + j
        lon, lat = C.tile_to_lonlat((g_c + 0.5) / C.TILE, (g_r + 0.5) / C.TILE, L.pz)
        raise C.BuildStop(C.EXIT_CHECK, f'prep: {int(still[zone].sum())} charted water pixel(s) of the {L.name} level have no depth from '
                                        f'BlueTopo, the fills, the coarse layer or the chart (DRVAL1), the first at pixel ({g_r}, {g_c}), '
                                        f'{lon:.5f}, {lat:.5f}. Never 0 m in place of a depth: check the chart and the coarse layer there.')
    f[still] = 0.0   # outside the zone: cannot reach the region
    del still, miss
    info['fill_px'] = filled_by
    if diag: out['filled'] = crop(f)

    # 3. Smoothing by survey quality (the banding filter).
    con = inp.contributors()
    ids = np.unique(contrib); ids = ids[ids > 0]
    lacking = [int(v) for v in ids if str(int(v)) not in con]
    if lacking:
        raise C.BuildStop(C.EXIT_CHECK, f'prep: BlueTopo contributor id(s) {", ".join(map(str, lacking[:10]))} have no row in '
                                        f'{C.CONTRIBUTORS_FILE} (the tiles\' attribute tables): run `build-relief.py check`')
    sig = np.array([sigma_m(con[str(int(v))], p) for v in ids] + [0.0], np.float32)
    isi_lut = np.array([interpolated(con[str(int(v))]) for v in ids] + [False], bool)
    isp_lut = np.array([partial(con[str(int(v))]) for v in ids] + [False], bool)
    pos = np.searchsorted(ids, contrib)
    pos[contrib <= 0] = len(ids)
    smap = sig[pos]
    isi = isi_lut[pos]
    isp = isp_lut[pos]
    del pos
    smap[gap] = p['gap_sigma_m']
    del gap
    smap = blur(smap, p['smap_blur_m'] / cell)
    levels = p['quality_levels_m']
    sm_out = np.zeros(f.shape, np.float32)
    Lp = f
    for i in range(len(levels) - 1):
        a, b = levels[i], levels[i + 1]
        Ln = nconv(f, water, b / cell)
        t = np.clip((smap - a) / (b - a), 0, 1).astype(np.float32)
        sel = (smap >= a) & (smap <= b) if i < len(levels) - 2 else (smap >= a)
        sm_out = np.where(sel, Lp * (1 - t) + Ln * t, sm_out)
        Lp = Ln
        del t, sel
    del Lp, Ln
    sm_out = np.where(water, sm_out, np.nan).astype(np.float32)
    info['smoothed_share'] = round(float((smap[core][wc] > SMOOTHED_M).mean()) if wc.any() else 0.0, 6)
    if diag: out['smap'] = crop(smap); out['smoothed'] = crop(sm_out); out['interp'] = crop(isi)
    del smap, f

    # 4. Survey stripes (fine level only).
    st = p['stripe']
    if L.pz >= st['min_zoom']:
        known = contrib > 0
        inter = interleave(isi, known, water, st, cell)
        sm = nconv(np.nan_to_num(sm_out), water, st['sigma_m'] / cell)
        r = sm_out - sm
        # The cut follows the stripes' own height nearby: the mean absolute
        # detail over mad_window_m, summed exactly in 1/1024 m steps.
        ar = np.where(water, np.round(np.abs(np.nan_to_num(r)) * np.float32(1024)), np.float32(0)).astype(np.float32)
        kk = _odd_box(st['mad_window_m'], cell)
        mad = boxsum(ar, kk, np.float32)
        del ar
        wsum = boxsum(water, kk, np.float32)
        mad = (mad / np.float32(1024) / np.maximum(wsum, np.float32(1e-3 * kk * kk))).astype(np.float32)
        del wsum
        tau = np.clip(st['tau_per_mad'] * mad, st['tau_min_m'], st['tau_max_m']).astype(np.float32)
        del mad
        # On measured pixels the cut is measured_cut times as high (1: the same).
        q = float(st['measured_cut'])
        if q != 1.0: tau = np.where(isi, tau, tau * np.float32(q)).astype(np.float32)
        # The garrote: detail under tau goes, detail well over it stays almost
        # whole (a 1 m mound with tau 0.3 m keeps 0.91 m). As a change to the
        # depth: -r under the cut, -tau^2 / r over it, so a pixel whose cut is 0
        # keeps its value exactly.
        with np.errstate(divide='ignore', invalid='ignore'):
            change = np.where(np.abs(r) > tau, -(tau * tau) / r, -r).astype(np.float32)
        del sm, tau
        ds = np.where(water, sm_out + inter * change, np.nan).astype(np.float32)
        del change, r
        striped = inter[core][wc] > 0.5
        removed = (sm_out - ds)[core][wc][striped]
        info['striped_share'] = round(float(striped.mean()) if wc.any() else 0.0, 6)
        info['stripe_removed_rms_m'] = round(float(np.sqrt(np.mean(removed.astype(np.float64) ** 2))) if removed.size else 0.0, 6)
        if diag: out['inter'] = crop(inter)
        del inter
        # 4b. Partial-coverage lines interleaved with another survey: the same
        # detector over partial(), then a garrote of its own, wider (the lines'
        # spacing) and with a low fixed cut (their flats and ramps are a few
        # centimetres), so real relief, which stands well above a smoothing
        # that wide, keeps almost all its height. Where none are interleaved
        # the weight is 0 and every value stays exactly as above.
        pt = st['partial']
        inter_p = interleave(isp, known, water, st, cell)
        del known
        sm2 = nconv(np.nan_to_num(ds), water, pt['sigma_m'] / cell)
        r2 = ds - sm2
        del sm2
        tau2 = np.float32(pt['tau_m'])
        with np.errstate(divide='ignore', invalid='ignore'):
            change2 = np.where(np.abs(r2) > tau2, -(tau2 * tau2) / r2, -r2).astype(np.float32)
        del r2
        ds2 = np.where(water, ds + inter_p * change2, np.nan).astype(np.float32)
        del change2
        part = inter_p[core][wc] > 0.5
        removed = (ds - ds2)[core][wc][part]
        info['partial_share'] = round(float(part.mean()) if wc.any() else 0.0, 6)
        info['partial_removed_rms_m'] = round(float(np.sqrt(np.mean(removed.astype(np.float64) ** 2))) if removed.size else 0.0, 6)
        if diag: out['inter_partial'] = crop(inter_p)
        ds = ds2
        del inter_p, ds2, removed, part
    else:
        ds = sm_out
        info['striped_share'] = 0.0
        info['stripe_removed_rms_m'] = 0.0
        info['partial_share'] = 0.0
        info['partial_removed_rms_m'] = 0.0
    del isi, isp, contrib

    depth = np.where(water, np.maximum(ds, 0), np.nan).astype(np.float32)
    if diag: out['striped'] = crop(depth)
    out['depth'] = crop(depth)
    out['count'] = crop(count)
    info['vmhwm_mb'] = vmhwm_mb()
    out['halo'] = halo
    out['info'] = info
    return out


# --- The step ----------------------------------------------------------------------------

def prep_window(ctx, level, z, x, y) -> dict:
    """The runner's prep unit (C6): window (z, x, y) of the level, to
    prep/<level>/<z>-<x>-<y>.npz. Reads grid, mesh and prep from ctx.cfg."""
    np = _np()
    L = C.level(level)
    if z != L.zw: raise C.BuildStop(C.EXIT_USAGE, f'prep: a {L.name} window is a z{L.zw} tile, not z{z}')
    r0, c0, size = C.window_region(ctx.cfg, L, x, y)
    inp = WorkInputs(ctx)
    try:
        res = prep_region(inp, ctx.cfg, L, r0, c0, size)
    finally:
        inp.close()
    rel = C.prep_path(L, z, x, y)
    h = C.save_arrays(ctx.path(rel), depth=res['depth'], count=res['count'],
                      origin=np.array([r0, c0], np.int64), halo=np.array(res['halo'], np.int64))
    info = res['info']; info['vmhwm_mb'] = vmhwm_mb()
    return {'outputs': {rel: h}, 'info': info}


def regions_agree(inp, cfg: dict, lvl, r0: int, c0: int, size: int, others) -> dict:
    """Windows agree (C5.7, C11): the region [r0, r0 + size)^2 prepped with its
    halo and with twice the halo, and each region in `others` ((r0, c0, size),
    tried in order until one preps: one whose water has no depth stops only
    itself), must give the same bytes wherever they overlap."""
    a = prep_region(inp, cfg, lvl, r0, c0, size)
    h = int(a['halo'])
    b = prep_region(inp, cfg, lvl, r0, c0, size, halo=2 * h)
    res = {'level': C.level(lvl).name, 'region': [r0, c0, size], 'halo': h, 'core_sha256': C.array_sha256(a['depth']),
           'twice_the_halo': C.array_sha256(b['depth']) == C.array_sha256(a['depth']) and C.array_sha256(b['count']) == C.array_sha256(a['count'])}
    del b
    res['shifted'] = None
    tried = []
    for r1, c1, n1 in others:
        try:
            o = prep_region(inp, cfg, lvl, r1, c1, n1)
        except C.BuildStop as e:
            tried.append({'region': [r1, c1, n1], 'stopped': e.message}); continue
        ra, rb = max(r0, r1), min(r0 + size, r1 + n1); ca, cb = max(c0, c1), min(c0 + size, c1 + n1)
        if rb <= ra or cb <= ca: tried.append({'region': [r1, c1, n1], 'stopped': 'no overlap'}); continue
        one = a['depth'][ra - r0:rb - r0, ca - c0:cb - c0]; two = o['depth'][ra - r1:rb - r1, ca - c1:cb - c1]
        res['shifted'] = {'region': [r1, c1, n1], 'overlap_px': int(one.size), 'same': one.tobytes() == two.tobytes()}
        break
    if tried: res['not_used'] = tried
    res['agree'] = bool(res['twice_the_halo'] and res['shifted'] is not None and res['shifted']['same'])
    return res


def windows_agree(ctx, level, z, x, y) -> dict:
    """verify's check for one window (C5.7, C11; called by build-relief.py
    verify): its region with the halo and with twice the halo, and the
    overlap with the next window east (west if that one stops), the same
    bit for bit. {'agree': True or False, ...}; writes nothing."""
    L = C.level(level)
    if z != L.zw: raise C.BuildStop(C.EXIT_USAGE, f'prep: a {L.name} window is a z{L.zw} tile, not z{z}')
    r0, c0, size = C.window_region(ctx.cfg, L, x, y)
    others = [C.window_region(ctx.cfg, L, x + 1, y), C.window_region(ctx.cfg, L, x - 1, y)]
    inp = WorkInputs(ctx)
    try:
        res = regions_agree(inp, ctx.cfg, L, r0, c0, size, others)
    finally:
        inp.close()
    res['window'] = [z, x, y]
    return res


def _main(argv):
    import argparse
    ap = argparse.ArgumentParser(description='Prep one window of the seafloor build and print its info.')
    ap.add_argument('--config', default=C.CONFIG_PATH)
    ap.add_argument('--work', default=os.path.expanduser(C.DEFAULT_WORK))
    ap.add_argument('--cache', default=os.path.expanduser(C.DEFAULT_CACHE))
    ap.add_argument('--lock', default=C.LOCK_PATH)
    ap.add_argument('level', choices=sorted(C.LEVELS))
    ap.add_argument('z', type=int); ap.add_argument('x', type=int); ap.add_argument('y', type=int)
    a = ap.parse_args(argv)
    try:
        cfg = C.load_config(a.config)
        with open(a.lock, encoding='utf-8') as fh: lock = json.load(fh)
        ctx = C.step_context(C.Context(work=a.work, cache=a.cache, cfg=cfg, lock=lock), 'prep')
        r = prep_window(ctx, a.level, a.z, a.x, a.y)
    except C.BuildStop as e:
        print(e.message, file=sys.stderr); return e.code
    except OSError as e:
        print(f'prep: {e}', file=sys.stderr); return C.EXIT_MISSING
    sys.stdout.write(C.json_bytes(r).decode())
    return C.EXIT_OK


if __name__ == '__main__':
    sys.exit(_main(sys.argv[1:]))
