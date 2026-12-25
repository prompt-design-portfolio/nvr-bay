"""Finalise and compose: from rendered light to map tiles (seafloor Stage 2, part P8).

Four steps of the build (tools/relief/README.md, Contracts C5.11 to C5.13 and C6):

    aux       block_aux(ctx, level, z, x, y)       a block's depth index, water count and
                                                    even shore shadow, from its prep window
    finalise  finalise_block(ctx, level, z, x, y)  the block's light feathered with its
                                                    neighbours', as shade codes (S = light / flat)
    compose   compose_window(ctx, level, z, x, y)  a window's map tiles at pz, pz - 1 and pz - 2,
                                                    and its own tile at zw as integer sums
    pyramid   pyramid(ctx)                         the tiles from zw down to zoom 7, from the sums

The look is Stage 1's recommended one (prototype/compose.py option_a_even): option A,
the depth ramp times the shade, times the even shore shadow
f = 1 - keep (1 - vis)(1 - floor), then a soft shoulder above `colour.shoulder`.

Same inputs, same bytes (C11): every curve is a table built with Python's math module
and applied by indexing or by comparing against thresholds (np.searchsorted), so no
np.power, np.exp, np.arctan or np.arccos touches an array on the way to a tile or to
the seam figures (which build.json keeps). Sums are summed in a fixed order; the zoom
pyramid is exact integer sums.

Constants this module keeps for itself (hand-over: P12 may move them into config.json):
GREY_TOLERANCE, SEAM_BASE_SRGB, SEAM_PERCENTILE, SEAM_DIGITS, LUMA, GOLD_LIFT, GOLD_ROUNDS.

Hand-over (P12, at the pilot): webp.method 6 (config.json) encoded one 512 px tile 35
to 40 times slower than method 4, for 1 to 3% fewer bytes (two measurements on a
loaded, shared machine, so estimates). Measure bytes per area at methods 4 and 6;
unless the size caps need those bytes, set method 4 and update README C2's
webp.method row and plan 3.2's recompose cost.
"""
from __future__ import annotations

import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import contract as C  # noqa: E402

import numpy as np  # noqa: E402

# Option B's luminance weights (Rec. 709), as in the Stage 1 prototype.
LUMA = (0.2126, 0.7152, 0.0722)
# Lossy WebP decodes a perfect grey with green one level off now and then (libwebp's
# fixed-point YUV to RGB). Option B's read-back allows that much and no more; its
# tiles are exactly grey before they are encoded.
GREY_TOLERANCE = 1
# The seam figure (finalise): both renders of the 64-px band two neighbouring blocks
# share, each turned into an 8-bit colour on this blue (#1d4c72, Stage 1's 7 m colour,
# sRGB) and compared in CIEDE2000. Finalise reads no colour settings, so the blue is fixed.
SEAM_BASE_SRGB = (29, 76, 114)
SEAM_PERCENTILE = 99.9
SEAM_DIGITS = 4
# Lossy WebP keeps colour at half resolution (one chroma sample per 2 x 2 pixels), so
# at a hard edge between near-black shadow and a lit floor a decoded pixel can come
# back with min(r, g) > b (measured on the Bay Bridge piers: [1, 6, 15] read back as
# [6, 6, 4]). Before a tile is refused for gold, its 2 x 2 colour blocks that read
# back gold are lifted towards blue (b up by GOLD_LIFT, or r and g down by it where b
# is near the top) and the tile is encoded again, at most GOLD_ROUNDS times. Only
# gold the encoder made is mended this way: a tile that is gold before encoding, and
# alpha and grey faults, stop the build as before. The
# lifted pixels stay b >= g >= r, are counted in info['gold_lifted_px'], and the
# read-back check still has the last word.
GOLD_LIFT = 8
GOLD_ROUNDS = 12


# --- Curves, built with Python's math -------------------------------------------------

def srgb_to_lin(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def lin_to_srgb(c: float) -> float:
    c = max(c, 0.0)
    return c * 12.92 if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055


def hex_rgb(h: str) -> tuple:
    return tuple(int(h[i:i + 2], 16) for i in (1, 3, 5))


def ramp_srgb(d: float, colour: dict) -> tuple:
    """The ramp's sRGB colour (0 to 1) at depth d (m): linear between the stops,
    held at both ends, as the prototype's np.interp."""
    stops = colour['ramp_m']; rgb = [[v / 255 for v in hex_rgb(h)] for h in colour['ramp_hex']]
    d = 0.0 if d != d else min(max(d, stops[0]), stops[-1])
    for i in range(len(stops) - 1):
        if d <= stops[i + 1]:
            t = (d - stops[i]) / (stops[i + 1] - stops[i])
            return tuple(rgb[i][k] + t * (rgb[i + 1][k] - rgb[i][k]) for k in range(3))
    return tuple(rgb[-1])


def shoulder(v: float, s: float) -> float:
    """Option A's soft shoulder in linear light: v up to s as it is, then rising towards 1."""
    if v <= s or s >= 1: return v
    return s + (1 - s) * (1 - math.exp(-(v - s) / (1 - s)))


def _disc_seen(x: float) -> float:
    """Share of the sun's disc above an edge x radii from its centre (x in -1..1)."""
    return (math.acos(x) - x * math.sqrt(max(0.0, 1 - x * x))) / math.pi


def vis_t_thresholds(sun: dict) -> list:
    """The shore shadow's code as a function of T, the steepest tangent to the land
    step from a point: C.vis_encode(vis) = 255 - searchsorted(these, T, 'left').
    vis is the share of the sun's disc (elevation sun.elevation, sun.angle wide)
    above the step, which falls from 1 to 0 as T rises; each threshold is the T at
    which vis crosses (q - 0.5) / 255, found by halving with Python's math."""
    el, r = sun['elevation'], sun['angle'] / 2
    out = []
    for q in range(1, 256):
        th = (q - 0.5) / 255
        lo, hi = -1.0, 1.0           # _disc_seen(lo) = 1 >= th > 0 = _disc_seen(hi)
        for _ in range(200):
            mid = (lo + hi) / 2
            if mid in (lo, hi): break
            if _disc_seen(mid) >= th: lo = mid
            else: hi = mid
        out.append(math.tan(math.radians(el + lo * r)))
    return sorted(out)


def out_thresholds(s: float) -> list:
    """Option A's last step as thresholds on linear light: the soft shoulder above s,
    then sRGB, then round(255 x), half up. code = searchsorted(these, lin, 'right')."""
    out = []
    for k in range(1, 256):
        y = srgb_to_lin((k - 0.5) / 255)
        if y <= s or s >= 1: t = y
        elif y >= 1: t = math.inf
        else: t = s - (1 - s) * math.log(1 - (y - s) / (1 - s))
        out.append(t)
    return out


class Luts:
    """Every table compose uses, for one set of settings. `sha256` holds each
    table's C.array_sha256, for the unit's info."""

    def __init__(self, cfg: dict):
        col, bun, shore = cfg['colour'], cfg['bundle'], cfg['shore']
        self.option = cfg['option']
        dep = C.depth_curve(bun)[1]
        self.base = np.array([[srgb_to_lin(v) for v in ramp_srgb(d, col)] for d in dep], dtype=np.float64)   # (256, 3) linear
        self.shade = np.asarray(C.shade_curve(bun)[1], dtype=np.float64)                                     # (256,) S
        vis = C.vis_curve()[1]
        if shore['mode'] == 'even':
            k, fl = shore['keep'], shore['floor']
            self.f = np.array([1 - k * (1 - v) * (1 - fl) for v in vis], dtype=np.float64)                    # (256,) f
        else:
            self.f = np.ones(256, dtype=np.float64)
        self.out = np.array(out_thresholds(col['shoulder']), dtype=np.float64)                               # (255,)
        self.b_shadow, self.b_highlight = col['b_shadow'], col['b_highlight']
        self.sha256 = {n: C.array_sha256(getattr(self, n)) for n in ('base', 'shade', 'f', 'out')}


def lin_to_codes(lin, out):
    """Linear light to 8-bit sRGB codes through the shoulder (Luts.out)."""
    return np.searchsorted(out, lin, side='right').astype(np.uint8)


# --- The even shore shadow (aux) ---------------------------------------------------------

def shore_pads(cell: float, relief: dict, sun: dict) -> tuple:
    """(K, M): K is how far (pixels, along the diagonal) the land step's shadow can
    reach, M the margin the distance to water needs to be exact. vis over a core
    needs the water counts of the core plus K + M before it (north and west) and M
    after it (south and east)."""
    H = relief['plateau_m'] * relief['exag']
    far = H / math.tan(math.radians(sun['elevation'] - sun['angle'] / 2))
    K = int(far / (cell * math.sqrt(2))) + 2
    M = math.ceil(0.5 + relief['bank_m'] / cell) + 1
    return K, M


def shore_vis_codes(count, cell: float, relief: dict, sun: dict):
    """The even shore shadow's codes (C.vis_encode of vis) over a core, from the
    water counts of the core plus shore_pads() around it (count[K+M:-M, K+M:-M] is
    the core). The land step (relief.plateau_m x relief.exag high, rising over
    relief.bank_m inland) shades the water surface; the sun is from the north-west
    (azimuth 315, along exact diagonals). As prototype/compose.py even_shore_shadow,
    but every value depends on the pixel's global position alone."""
    from scipy import ndimage as ndi
    K, M = shore_pads(cell, relief, sun)
    count = np.asarray(count)
    land = count < C.WATER_HALF
    if (~land).any():
        dist = ndi.distance_transform_edt(land)          # pixels to the nearest water: sqrt of whole numbers
    else:
        dist = np.full(land.shape, np.inf)
    t = np.clip((dist * cell - 0.5 * cell) / relief['bank_m'], 0, 1) if relief['bank_m'] > 0 else (dist > 0).astype(np.float64)
    H = relief['plateau_m'] * relief['exag']
    hl = np.where(land, t * t * (3 - 2 * t), 0.0) * H
    hl = hl[M:hl.shape[0] - M, M:hl.shape[1] - M]       # the core plus K before it
    T = np.zeros_like(hl)
    for k in range(1, K + 1):
        np.maximum(T[k:, k:], hl[:-k, :-k] / (k * cell * math.sqrt(2)), out=T[k:, k:])
    U = np.asarray(vis_t_thresholds(sun), dtype=np.float64)
    return (255 - np.searchsorted(U, T[K:, K:], side='left')).astype(np.uint8)


# --- Feather (finalise) -----------------------------------------------------------------

def feather(lvl, x: int, y: int, lights: dict, feather_px: int):
    """A block's core light: sum(w_b x light_b) / sum(w_b) over the block and the
    neighbours in `lights` ({(bx, by): float16 camera, 1024 + 2 feather_px square}),
    with w = clip(1 - d / (feather_px + 1), 0, 1) and d how far the pixel lies
    outside block b's core (the larger of the row and column distances). Summed in
    float32 in block-id order (y, x), whatever order `lights` is in."""
    L = C.level(lvl)
    r0, c0, s = C.tile_px(L, L.zb, x, y)
    acc = np.zeros((s, s, 3), np.float32); ws = np.zeros((s, s), np.float32)
    for bx, by in sorted(lights, key=lambda t: (t[1], t[0])):
        light = lights[(bx, by)]
        br0, bc0, bs = C.tile_px(L, L.zb, bx, by)
        o0, o1 = br0 - feather_px, bc0 - feather_px                  # the camera's corner
        if light.shape != (bs + 2 * feather_px, bs + 2 * feather_px, 3):
            raise ValueError(f'light of block {bx},{by} is {light.shape}, not a {bs + 2 * feather_px} px camera')
        ra, rb = max(r0, o0), min(r0 + s, o0 + light.shape[0])
        ca, cb = max(c0, o1), min(c0 + s, o1 + light.shape[1])
        if ra >= rb or ca >= cb: continue
        rows = np.arange(ra, rb); cols = np.arange(ca, cb)
        dr = np.maximum(np.maximum(br0 - rows, rows - (br0 + bs - 1)), 0)
        dc = np.maximum(np.maximum(bc0 - cols, cols - (bc0 + bs - 1)), 0)
        d = np.maximum(dr[:, None], dc[None, :])
        w = np.clip(1 - d / (feather_px + 1), 0, 1).astype(np.float32)
        sub = light[ra - o0:rb - o0, ca - o1:cb - o1].astype(np.float32)
        acc[ra - r0:rb - r0, ca - c0:cb - c0] += sub * w[..., None]
        ws[ra - r0:rb - r0, ca - c0:cb - c0] += w
    if not (ws > 0).all(): raise ValueError(f'block {x},{y}: its own light is missing from the feather')
    return acc / ws[..., None]


# --- CIEDE2000 (the seam figure) --------------------------------------------------------

def code_lab(rgb) -> tuple:
    """An 8-bit sRGB colour (r, g, b) to CIE Lab (D65), with Python's math, as
    tests/fctable.browser.mjs lab()."""
    R, G, B = (srgb_to_lin(v / 255) for v in rgb)
    X = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047
    Y = 0.2126 * R + 0.7152 * G + 0.0722 * B
    Z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883
    k = lambda t: math.cbrt(t) if t > 216 / 24389 else (24389 / 27 * t + 16) / 116
    return (116 * k(Y) - 16, 500 * (k(X) - k(Y)), 200 * (k(Y) - k(Z)))


def ciede2000(lab1, lab2) -> float:
    """CIEDE2000 (Sharma, Wu and Dalal 2005) of two Lab colours, with Python's math,
    step by step as tests/fctable.browser.mjs ciede2000()."""
    (L1, a1, b1), (L2, a2, b2) = lab1, lab2
    rad = math.pi / 180
    C1, C2 = math.hypot(a1, b1), math.hypot(a2, b2); Cm = (C1 + C2) / 2
    G = 0.5 * (1 - math.sqrt(Cm ** 7 / (Cm ** 7 + 25.0 ** 7)))
    a1p, a2p = a1 * (1 + G), a2 * (1 + G)
    C1p, C2p = math.hypot(a1p, b1), math.hypot(a2p, b2)

    def hp(b, a):
        if a == 0 and b == 0: return 0.0
        h = math.atan2(b, a) / rad
        return h + 360 if h < 0 else h
    h1, h2 = hp(b1, a1p), hp(b2, a2p)
    dL, dC = L2 - L1, C2p - C1p
    both = C1p * C2p != 0
    dh = 0.0
    if both:
        dh = h2 - h1
        if dh > 180: dh -= 360
        elif dh < -180: dh += 360
    dH = 2 * math.sqrt(C1p * C2p) * math.sin(dh / 2 * rad)
    Lm, Cmp = (L1 + L2) / 2, (C1p + C2p) / 2
    hm = h1 + h2
    if both:
        if abs(h1 - h2) > 180: hm = (h1 + h2 + 360) / 2 if h1 + h2 < 360 else (h1 + h2 - 360) / 2
        else: hm = (h1 + h2) / 2
    T = 1 - 0.17 * math.cos((hm - 30) * rad) + 0.24 * math.cos(2 * hm * rad) + 0.32 * math.cos((3 * hm + 6) * rad) - 0.2 * math.cos((4 * hm - 63) * rad)
    dT = 30 * math.exp(-(((hm - 275) / 25) ** 2)); Rc = 2 * math.sqrt(Cmp ** 7 / (Cmp ** 7 + 25.0 ** 7))
    SL = 1 + 0.015 * (Lm - 50) ** 2 / math.sqrt(20 + (Lm - 50) ** 2); SC = 1 + 0.045 * Cmp; SH = 1 + 0.015 * Cmp * T
    RT = -math.sin(2 * dT * rad) * Rc
    return math.sqrt((dL / SL) ** 2 + (dC / SC) ** 2 + (dH / SH) ** 2 + RT * (dC / SC) * (dH / SH))


def seam_codes(light, flat):
    """A render's shade S = light / flat laid on SEAM_BASE_SRGB, as 8-bit sRGB codes
    packed into one int64 per pixel (r << 16 | g << 8 | b): arithmetic and a threshold
    table built with Python's math (no shoulder), as a tile's colours are made."""
    base = np.array([srgb_to_lin(v / 255) for v in SEAM_BASE_SRGB], dtype=np.float64)
    lin = np.clip(base * (np.asarray(light).astype(np.float64) / np.asarray(flat, dtype=np.float64)), 0, 1)
    c = lin_to_codes(lin, np.asarray(out_thresholds(1.0), dtype=np.float64)).astype(np.int64)
    return ((c[..., 0] << 16) | (c[..., 1] << 8) | c[..., 2]).reshape(-1)


def seam_figure(light_a, light_b, flat):
    """CIEDE2000 between two renders of the same pixels, each shade S = light / flat
    laid on SEAM_BASE_SRGB as an 8-bit colour: {p999, max, px}, rounded to SEAM_DIGITS.
    Same on every machine (C11): the arrays meet only arithmetic, a threshold table
    and integer sorting; CIEDE2000 runs with Python's math once for each distinct
    pair of colours, in sorted order."""
    pairs, inv = np.unique((seam_codes(light_a, flat) << 24) | seam_codes(light_b, flat), return_inverse=True)
    labs = {}

    def lab(k):
        if k not in labs: labs[k] = code_lab((k >> 16, (k >> 8) & 255, k & 255))
        return labs[k]
    de = np.array([ciede2000(lab(p >> 24), lab(p & 0xFFFFFF)) for p in pairs.tolist()], dtype=np.float64)[inv]
    return {'p999': round(float(np.percentile(de, SEAM_PERCENTILE)), SEAM_DIGITS),
            'max': round(float(de.max()), SEAM_DIGITS), 'px': int(de.size)}


# --- Compose a block's pixels -------------------------------------------------------------

def compose_pixels(shade, aux, luts: Luts, keep=None):
    """A block's RGBA (H x W x 4 uint8) from its bundle: shade codes (H x W x 3) and
    aux (depth index, water count, vis codes). keep: the 'bay' coverage (0/1) per
    pixel, or None. Returns (rgba, stats)."""
    shade = np.asarray(shade); aux = np.asarray(aux)
    dq, cnt, vq = aux[..., 0], aux[..., 1], aux[..., 2]
    if int(cnt.max(initial=0)) > C.COUNT_MAX: raise C.BuildStop(C.EXIT_CHECK, f'a water count above {C.COUNT_MAX} in a bundle: run aux again')
    alpha = C.alpha_from_count(cnt, keep)
    f = luts.f[vq]
    S = luts.shade[shade]                                            # (H, W, 3)
    stats = {}
    if luts.option == 'A':
        lin = luts.base[dq] * S * f[..., None]
        rgb = lin_to_codes(lin, luts.out)
        # b >= g >= r, so no average of these colours can turn gold (C5.13).
        g = np.minimum(rgb[..., 1], rgb[..., 2]); r = np.minimum(rgb[..., 0], g)
        stats['order_clamped_px'] = int((((g != rgb[..., 1]) | (r != rgb[..., 0])) & (alpha > 0)).sum())
        rgb[..., 1] = g; rgb[..., 0] = r
    else:
        Lf = (S[..., 0] * LUMA[0] + S[..., 1] * LUMA[1] + S[..., 2] * LUMA[2]) * f
        a = np.where(Lf < 1, np.clip(1 - Lf, 0, 1) * luts.b_shadow, np.clip(Lf - 1, 0, 1) * luts.b_highlight)
        w = cnt.astype(np.float64) * (1 if keep is None else np.asarray(keep, dtype=np.float64))
        alpha = np.floor(a * 255 * w / C.COUNT_MAX + 0.5).astype(np.uint8)
        v = np.where(Lf < 1, 0, 255).astype(np.uint8)
        rgb = np.stack([v, v, v], -1)
    water = alpha > 0
    rgb[~water] = 0                       # TileWriter fills these from the nearest drawn pixel
    stats['water_px'] = int((cnt > 0).sum())
    stats['clip_px'] = int(((shade == 255).any(-1) & (cnt > 0)).sum())
    return np.concatenate([rgb, alpha[..., None]], -1), stats


# --- Tiles -------------------------------------------------------------------------------

def fill_clear(rgba):
    """The tile with every pixel of alpha 0 given the colour of its nearest drawn
    pixel. Lossy WebP lets the colour under alpha 0 into the shore's half-covered
    pixels; black there let gold through at the Stage 1 Baltimore view, the
    nearest drawn colour did not (and needs no setting, so the pyramid uses it too)."""
    from scipy import ndimage as ndi
    clear = rgba[..., 3] == 0
    if not clear.any() or clear.all(): return rgba
    idx = ndi.distance_transform_edt(clear, return_distances=False, return_indices=True)
    out = rgba.copy()
    out[..., :3] = rgba[idx[0], idx[1], :3]
    return out


def read_back_faults(rgba, data: bytes, grey: bool) -> dict:
    """What the decoded WebP gets wrong (C5.13): alpha not exactly as meant, gold
    (min(r, g) > b) where alpha > 0, and for a grey tile any spread over
    GREY_TOLERANCE. Before encoding, gold and grey must hold exactly."""
    back = C.decode_webp(data)
    if back.shape[:2] != rgba.shape[:2]: return {'alpha_mismatch_px': int(rgba.shape[0] * rgba.shape[1]), 'gold_px': 0, 'grey_px': 0}
    a = back[..., 3] if back.shape[-1] == 4 else np.full(back.shape[:2], 255, np.uint8)
    out = {'alpha_mismatch_px': int((a != rgba[..., 3]).sum())}
    seen = a > 0
    b = back[..., :3].astype(np.int16); m = rgba[..., :3].astype(np.int16); drawn = rgba[..., 3] > 0
    out['gold_px'] = int(((np.minimum(b[..., 0], b[..., 1]) > b[..., 2]) & seen).sum()
                         + ((np.minimum(m[..., 0], m[..., 1]) > m[..., 2]) & drawn).sum())
    if grey:
        out['grey_px'] = int(((b.max(-1) - b.min(-1) > GREY_TOLERANCE) & seen).sum()
                             + ((m.max(-1) != m.min(-1)) & drawn).sum())
    else:
        out['grey_px'] = 0
    return out


def lift_gold(rgba, data: bytes):
    """The tile with every 2 x 2 colour block that reads back gold from `data`
    lifted towards blue by GOLD_LIFT (b up, or r and g down where b would pass 255),
    and how many pixels changed. Keeps b >= g >= r wherever it held."""
    back = C.decode_webp(data)
    H, W = rgba.shape[:2]
    a = back[..., 3] if back.shape[-1] == 4 else np.full((H, W), 255, np.uint8)
    d = back[..., :3].astype(np.int16)
    gold = (np.minimum(d[..., 0], d[..., 1]) > d[..., 2]) & (a > 0)
    blk = gold.reshape(H // 2, 2, W // 2, 2).any(axis=(1, 3))
    m = np.repeat(np.repeat(blk, 2, axis=0), 2, axis=1)
    out = rgba.astype(np.int16)
    up = m & (out[..., 2] <= 255 - GOLD_LIFT)
    down = m & ~up
    out[..., 2][up] += GOLD_LIFT
    out[..., 1][down] = np.maximum(out[..., 1][down] - GOLD_LIFT, 0)
    out[..., 0][down] = np.maximum(out[..., 0][down] - GOLD_LIFT, 0)
    return out.astype(np.uint8), int(m.sum())


class TileWriter:
    """Encodes, checks and writes one unit's tiles, and keeps its records."""

    def __init__(self, ctx, webp: dict):
        self.ctx, self.webp = ctx, webp
        self.outputs, self.written = {}, set()
        self.tiles, self.bytes, self.drawn = {}, {}, {}
        self.checks = {'gold_px': 0, 'grey_px': 0, 'alpha_mismatch_px': 0}
        self.lifted = 0

    def put(self, z: int, x: int, y: int, rgba, grey: bool):
        if not (rgba[..., 3] > 0).any(): return          # nothing drawn: no file (the map answers the empty tile)
        rgba = fill_clear(np.ascontiguousarray(rgba))
        data = C.encode_tile(rgba, self.webp)
        bad = read_back_faults(rgba, data, grey)
        rounds = 0
        m = rgba[..., :3].astype(np.int16)
        clean = not ((np.minimum(m[..., 0], m[..., 1]) > m[..., 2]) & (rgba[..., 3] > 0)).any()   # gold before encoding is a bug: never mended
        while clean and not grey and bad['gold_px'] and not bad['alpha_mismatch_px'] and rounds < GOLD_ROUNDS:
            rgba, n = lift_gold(rgba, data)
            self.lifted += n; rounds += 1
            data = C.encode_tile(rgba, self.webp)
            bad = read_back_faults(rgba, data, grey)
        if any(bad.values()):
            for k, v in bad.items(): self.checks[k] += v
            what = ', '.join(f'{v} {k[:-3].replace("_", " ")} pixels' for k, v in sorted(bad.items()) if v)
            raise C.BuildStop(C.EXIT_CHECK, f'tile {z}/{x}/{y} fails its read-back check ({what}): '
                                            'gold must stay the heat\'s alone and the shore exact; check colour and webp in config.json')
        rel = C.tile_path(z, x, y)
        self.outputs[rel] = C.write_bytes(self.ctx.path(rel), data)
        self.written.add(rel)
        k = str(z)
        self.tiles[k] = self.tiles.get(k, 0) + 1
        self.bytes[k] = self.bytes.get(k, 0) + len(data)
        self.drawn[k] = self.drawn.get(k, 0) + int((rgba[..., 3] > 0).sum())

    def clear(self, footprint):
        """Delete every tile of the footprint ((z, x, y), ...) this unit did not write."""
        gone = 0
        for z, x, y in footprint:
            rel = C.tile_path(z, x, y)
            if rel in self.written: continue
            p = self.ctx.path(rel)
            if os.path.exists(p): os.remove(p); gone += 1
        return gone

    def info(self) -> dict:
        out = {'tiles': self.tiles, 'bytes': self.bytes, 'drawn_px': self.drawn, 'checks': dict(self.checks)}
        if self.lifted: out['gold_lifted_px'] = self.lifted
        return out


def extremes(rgba) -> list | None:
    """The darkest and lightest colours at alpha 255 (by luminance), sRGB."""
    full = rgba[..., 3] == 255
    if not full.any(): return None
    px = rgba[..., :3][full].astype(np.int64)
    y = px @ np.array([2126, 7152, 722], dtype=np.int64)
    return [px[int(np.argmin(y))].tolist(), px[int(np.argmax(y))].tolist()]


def _merge_extremes(a, b):
    if a is None: return b
    if b is None: return a
    lum = lambda c: 2126 * c[0] + 7152 * c[1] + 722 * c[2]
    return [min(a[0], b[0], key=lum), max(a[1], b[1], key=lum)]


def _sums_tiles(writer, sp, sa, n, z, x0, y0, grey):
    """Cut a mosaic of sums into 512-px tiles at zoom z, the first at (x0, y0)."""
    T = C.TILE
    for j in range(sa.shape[0] // T):
        for i in range(sa.shape[1] // T):
            sl = (slice(j * T, (j + 1) * T), slice(i * T, (i + 1) * T))
            writer.put(z, x0 + i, y0 + j, C.sums_to_rgba(sp[sl], sa[sl], n), grey)


# --- The steps -------------------------------------------------------------------------------

def _expect_zoom(z, want, what):
    if z != want: raise ValueError(f'{what} units are at zoom {want}, not {z}')


def block_aux(ctx, level, z, x, y):
    """aux (C5.11): the block's depth index, water count and shore visibility, as a
    lossless RGB WebP of its core, from its window's prep file."""
    cfg, L = ctx.cfg, C.level(level)
    _expect_zoom(z, L.zb, 'aux')
    wx, wy = C.window_of_block(x, y)
    prep = C.load_arrays(ctx.path(C.prep_path(L, L.zw, wx, wy)))
    o0, o1 = (int(v) for v in prep['origin'])
    count, depth = prep['count'], prep['depth']
    r0, c0, s = C.tile_px(L, z, x, y)
    a, b = r0 - o0, c0 - o1
    if a < 0 or b < 0 or a + s > count.shape[0] or b + s > count.shape[1]:
        raise ValueError(f'block {x},{y} is not inside its prep window {wx},{wy}')
    cnt = count[a:a + s, b:b + s]
    water = cnt > 0
    dep = depth[a:a + s, b:b + s]
    if not np.isfinite(dep[water]).all():
        raise C.BuildStop(C.EXIT_CHECK, f'prep window {wx},{wy} has water with no depth in block {x},{y}: run prep again')
    dq = np.where(water, C.depth_encode(dep, cfg['bundle']), 0).astype(np.uint8)
    info = {'water_px': int(water.sum())}
    if cfg['shore']['mode'] == 'even':
        if cfg['sun']['azimuth'] != 315:
            raise C.BuildStop(C.EXIT_USAGE, 'the even shore shadow needs sun.azimuth 315 (its steps are exact diagonals)')
        cell = C.cell_m(cfg, L)
        K, M = shore_pads(cell, cfg['relief'], cfg['sun'])
        if a - K - M < 0 or b - K - M < 0 or a + s + M > count.shape[0] or b + s + M > count.shape[1]:
            raise C.BuildStop(C.EXIT_USAGE, f'the shore shadow reaches {K + M} px, past the prepped region: lower relief.plateau_m or relief.exag')
        vis = shore_vis_codes(count[a - K - M:a + s + M, b - K - M:b + s + M], cell, cfg['relief'], cfg['sun'])
        vq = np.where(water, vis, 0).astype(np.uint8)
        info['shadow_px'] = int((water & (vq < 255)).sum())
        info['reach_px'] = [K, M]
    else:
        vq = np.where(water, 255, 0).astype(np.uint8)
    rel = C.aux_path(L, z, x, y)
    h = C.write_bytes(ctx.path(rel), C.encode_lossless(np.stack([dq, cnt.astype(np.uint8), vq], -1)))
    return {'outputs': {rel: h}, 'info': info}


def _scene_flat(ctx, L):
    import json
    with open(ctx.path(C.scene_path(L)), encoding='utf-8') as f: sc = json.load(f)
    flat = [float(v) for v in sc['flat_rgb']]
    if len(flat) != 3 or not all(v > 0 and math.isfinite(v) for v in flat):
        raise C.BuildStop(C.EXIT_CHECK, f'{C.scene_path(L)} has no usable flat light: run scene again')
    return flat


def finalise_block(ctx, level, z, x, y):
    """finalise (C5.11): the block's light feathered with its rendered neighbours',
    as shade codes S = light / flat_rgb per channel, a lossless RGB WebP of its core.
    Info: the share of core pixels clipped at bundle.shade_max, and the seam figures
    with its east and south neighbours. (Shade is kept on land too: finalise does not
    read the water count, and compose leaves every pixel with alpha 0 clear.)"""
    cfg, L = ctx.cfg, C.level(level)
    _expect_zoom(z, L.zb, 'finalise')
    F = cfg['mesh']['feather_px']
    wet = {tuple(t) for t in C.load_grid(ctx.work, L)['blocks']}
    if (z, x, y) not in wet: raise ValueError(f'block {x},{y} is not wet')
    flat = _scene_flat(ctx, L)
    lights, missing = {}, []
    for bx, by in [(x, y)] + C.neighbours(x, y):
        if (z, bx, by) not in wet: continue
        p = ctx.path(C.light_path(L, z, bx, by))
        if not os.path.exists(p):
            if (bx, by) != (x, y) and ctx.box is not None:
                missing.append([bx, by]); continue          # a pilot's edge: that neighbour is outside the box
            raise C.BuildStop(C.EXIT_MISSING, f'the light of block {L.name}/{z}-{bx}-{by} is missing: run build again')
        arr = C.load_arrays(p)
        want = C.block_camera(cfg, L, bx, by)
        if [int(v) for v in arr['origin']] != list(want[:2]) or arr['light'].shape != (want[2], want[2], 3):
            raise ValueError(f'light of block {bx},{by}: origin {arr["origin"].tolist()} shape {arr["light"].shape}, want {want}')
        lights[(bx, by)] = arr['light']
    light = feather(L, x, y, lights, F)
    S = light.astype(np.float64) / np.asarray(flat, dtype=np.float64)
    codes = C.shade_encode(S, cfg['bundle'])
    rel = C.shade_path(L, z, x, y)
    h = C.write_bytes(ctx.path(rel), C.encode_lossless(codes))
    seams = {}
    for name, (nx, ny) in (('east', (x + 1, y)), ('south', (x, y + 1))):
        if (nx, ny) not in lights: seams[name] = None; continue
        ra, ca, _ = C.block_camera(cfg, L, x, y); rb, cb, n = C.block_camera(cfg, L, nx, ny)
        r_lo, r_hi = max(ra, rb), min(ra, rb) + n
        c_lo, c_hi = max(ca, cb), min(ca, cb) + n
        A = lights[(x, y)][r_lo - ra:r_hi - ra, c_lo - ca:c_hi - ca]
        B = lights[(nx, ny)][r_lo - rb:r_hi - rb, c_lo - cb:c_hi - cb]
        seams[name] = seam_figure(A, B, flat)
    info = {'clip_px': int((S >= cfg['bundle']['shade_max']).any(-1).sum()), 'core_px': int(S.shape[0] * S.shape[1]),
            'neighbours': [[bx, by] for bx, by in sorted(lights, key=lambda t: (t[1], t[0])) if (bx, by) != (x, y)],
            'seams': seams}
    if missing: info['missing_neighbours'] = missing
    return {'outputs': {rel: h}, 'info': info}


def coverage_keep(cov: dict, L, r0, c0, s):
    """The 'bay' coverage (0/1) over s x s level pixels from (r0, c0), from
    coverage/bay.npz (C5.5); 0 outside it."""
    keep, (k0, k1) = cov['keep'], (int(v) for v in cov['origin'])
    ri = np.array([C.coverage_index(L, g) for g in range(r0, r0 + s)]) - k0
    ci = np.array([C.coverage_index(L, g) for g in range(c0, c0 + s)]) - k1
    okr = (ri >= 0) & (ri < keep.shape[0]); okc = (ci >= 0) & (ci < keep.shape[1])
    out = keep[np.clip(ri, 0, keep.shape[0] - 1)][:, np.clip(ci, 0, keep.shape[1] - 1)].astype(np.uint8)
    out[~okr, :] = 0; out[:, ~okc] = 0
    return out


def compose_window(ctx, level, z, x, y):
    """compose (C5.12, C5.13): the window's tiles at pz, pz - 1 and pz - 2, and its
    own tile at zw as integer sums. pz comes from the bundles; every lower zoom from
    exact integer sums of the pz RGBA, never from a decoded WebP. In a local pilot
    (ctx.box set: the runner tells only a local pilot's compose its box) only the wet
    blocks that meet the box are drawn; the others count as dry and are listed in
    info as outside_box."""
    cfg, L = ctx.cfg, C.level(level)
    _expect_zoom(z, L.zw, 'compose')
    luts = Luts(cfg)
    wet = {tuple(t) for t in C.load_grid(ctx.work, L)['blocks']}
    grey = cfg['option'] == 'B'
    W, B, T = C.WINDOW_PX, C.BLOCK_PX, C.TILE
    wr0, wc0, _ = C.tile_px(L, z, x, y)
    rgba = np.zeros((W, W, 4), np.uint8)
    sp1 = np.zeros((W // 2, W // 2, 3), np.int64); sa1 = np.zeros((W // 2, W // 2), np.int64)
    stats = {'water_px': 0, 'clip_px': 0, 'order_clamped_px': 0}
    blocks, ext = [], None
    cov = C.load_arrays(ctx.path(C.COVERAGE_FILE)) if cfg['coverage'] == 'bay' else None
    outside = []
    for bx, by in C.blocks_of_window(x, y):
        if (L.zb, bx, by) not in wet: continue
        if ctx.box is not None and not C.tile_meets_box(L.zb, bx, by, ctx.box):
            outside.append([bx, by]); continue
        blocks.append([bx, by])
        shade = C.decode_webp(_read(ctx.path(C.shade_path(L, L.zb, bx, by))))
        aux = C.decode_webp(_read(ctx.path(C.aux_path(L, L.zb, bx, by))))
        if shade.shape != (B, B, 3) or aux.shape != (B, B, 3): raise ValueError(f'bundle of block {bx},{by} is not {B} px RGB')
        r0, c0, _ = C.tile_px(L, L.zb, bx, by)
        keep = coverage_keep(cov, L, r0, c0, B) if cov is not None else None
        px, st = compose_pixels(shade, aux, luts, keep)
        for k in stats: stats[k] += st.get(k, 0)
        ext = _merge_extremes(ext, extremes(px))
        i, j = (r0 - wr0), (c0 - wc0)
        rgba[i:i + B, j:j + B] = px
        h1 = C.halve_sums(*C.rgba_to_sums(px))
        sp1[i // 2:(i + B) // 2, j // 2:(j + B) // 2] = h1[0]; sa1[i // 2:(i + B) // 2, j // 2:(j + B) // 2] = h1[1]
    tw = TileWriter(ctx, cfg['webp'])
    k = W // T                                                                   # 8 tiles a side at pz
    for j in range(k):
        for i in range(k):
            tw.put(L.pz, x * k + i, y * k + j, rgba[j * T:(j + 1) * T, i * T:(i + 1) * T], grey)
    del rgba
    _sums_tiles(tw, sp1, sa1, 4, L.pz - 1, x * k // 2, y * k // 2, grey)
    sp2, sa2 = C.halve_sums(sp1, sa1); del sp1, sa1
    _sums_tiles(tw, sp2, sa2, 16, L.pz - 2, x * k // 4, y * k // 4, grey)
    sp3, sa3 = C.halve_sums(sp2, sa2); del sp2, sa2
    rel = C.sums_path(L, z, x, y)
    outputs = {rel: C.save_arrays(ctx.path(rel), sp=sp3, sa=sa3, n=np.array(64, np.int64))}
    footprint = [(zz, xx, yy) for d in (0, 1, 2) for zz in [L.pz - d]
                 for yy in range(y * (k >> d), (y + 1) * (k >> d)) for xx in range(x * (k >> d), (x + 1) * (k >> d))]
    cleared = tw.clear(footprint)
    outputs.update(tw.outputs)
    info = {'blocks': blocks, 'luts': luts.sha256, 'extremes': ext, 'option': cfg['option'],
            'cleared_tiles': cleared, **stats, **tw.info()}
    if outside: info['outside_box'] = outside
    return {'outputs': outputs, 'info': info}


def _read(p):
    try:
        with open(p, 'rb') as f: return f.read()
    except FileNotFoundError:
        raise C.BuildStop(C.EXIT_MISSING, f'{p} is missing: run build again (finalise and aux come before compose)')


def pyramid(ctx):
    """pyramid (C5.13): the tiles from the windows' zoom zw down to zoom 7, from the
    windows' integer sums (low_zoom 'render': the low windows, z8 and z7; 'halve':
    the fine windows, z11 to z7). A missing window counts as zeros: a dry one always,
    and in a pilot (ctx.box set) also a wet one the pilot did not compose, which the
    info lists as missing_windows. In a whole build a wet window's missing sums stop it."""
    cfg = ctx.cfg
    L = C.level('low' if cfg['low_zoom'] == 'render' else 'fine')
    zw = L.zw
    wins = sorted({(int(t[1]), int(t[2])) for t in C.load_grid(ctx.work, L)['windows']}, key=lambda t: (t[1], t[0]))
    have = {zz: {(wx >> (zw - zz), wy >> (zw - zz)) for wx, wy in wins} for zz in range(C.MIN_ZOOM, zw + 1)}
    tw = TileWriter(ctx, cfg['webp'])
    outputs = {}
    ext = [None]
    missing = []
    T = C.TILE

    def node(zz, X, Y):
        if (X, Y) not in have[zz]: return None
        if zz == zw:
            p = ctx.path(C.sums_path(L, zw, X, Y))
            if not os.path.exists(p):
                if ctx.box is not None:
                    missing.append([X, Y]); return None       # a pilot: a wet window outside the box counts as zeros
                raise C.BuildStop(C.EXIT_MISSING, f'{p} is missing: run build again (compose comes before pyramid)')
            s = C.load_arrays(p)
            # n is written as a 0-d array; C.save_arrays (np.ascontiguousarray) stores it as shape (1,).
            if s['n'].size != 1 or s['n'].item() != 64 or s['sa'].shape != (T, T): raise ValueError(f'sums of window {X},{Y} are not a 512 px tile of n 64')
            sp, sa = s['sp'], s['sa']
        else:
            sp = np.zeros((2 * T, 2 * T, 3), np.int64); sa = np.zeros((2 * T, 2 * T), np.int64)
            for _, cx, cy in C.children(zz, X, Y, zz + 1):
                got = node(zz + 1, cx, cy)
                if got is None: continue
                i, j = (cx - 2 * X) * T, (cy - 2 * Y) * T
                sp[j:j + T, i:i + T], sa[j:j + T, i:i + T] = got
            sp, sa = C.halve_sums(sp, sa)
        rgba = C.sums_to_rgba(sp, sa, 64 * 4 ** (zw - zz))
        grey = bool((rgba[..., 3] > 0).any()) and bool(((rgba[..., 0] == rgba[..., 1]) & (rgba[..., 1] == rgba[..., 2]) | (rgba[..., 3] == 0)).all())
        tw.put(zz, X, Y, rgba, grey)
        ext[0] = _merge_extremes(ext[0], extremes(rgba))
        return sp, sa

    for X, Y in sorted(have[C.MIN_ZOOM], key=lambda t: (t[1], t[0])):
        node(C.MIN_ZOOM, X, Y)
    stale = []
    for zz in range(C.MIN_ZOOM, zw + 1):
        top = ctx.path(f'tiles/{zz}')
        if not os.path.isdir(top): continue
        for xs in sorted(os.listdir(top)):
            if not os.path.isdir(os.path.join(top, xs)): continue
            for fn in sorted(os.listdir(os.path.join(top, xs))):
                if fn.endswith('.webp') and fn[:-5].isdigit() and xs.isdigit():
                    stale.append((zz, int(xs), int(fn[:-5])))
    cleared = tw.clear(stale)
    outputs.update(tw.outputs)
    info = {'level': L.name, 'zooms': [C.MIN_ZOOM, zw], 'windows': len(wins),
            'extremes': ext[0], 'cleared_tiles': cleared, **tw.info()}
    if missing: info['missing_windows'] = C.yx_sorted(missing)
    return {'outputs': outputs, 'info': info}
