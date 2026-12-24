"""Heights for one block's render (part P7): three height-field meshes.

tools/relief/README.md, Contracts C5.8 and C5.9. `block_meshes` turns a prep
window (C5.7) and the coarse layer (C5.6) into the meshes `render_block.py`
hands Blender for one block; `scene_numbers` works out L_max and ring 3's
reach for `scene/<level>.json`.

The three meshes, all height fields with one vertex at the centre of each of
their cells (heights in metres, up, already times `relief.exag`):

- `fine`: one vertex per level pixel over the block's core, its 32-px feather
  and `mesh.fine_nw_m` / `mesh.fine_se_m` past the core (at least
  `mesh.fine_min_px`). It covers the camera with room to spare, so the camera
  sees only this mesh.
- `ring2`: means of `mesh.ring2_k` x `mesh.ring2_k` pixels anchored at global
  pixel 0, out to `mesh.ring2_nw_m` north-west and `mesh.ring2_se_m`
  south-east.
- `ring3`: the coarse layer's cells (`prep.coarse_cell_px` fine pixels) out
  to ring 3's reach (`ring3_px`, from L_max) north-west of the camera, and at
  least one cell past the inner meshes on every side.

Each ring leaves out the quads that lie wholly inside an inner mesh shrunk by
one of its own cells, so neighbouring rings overlap by at least one cell and
nothing shows between them ("no cracks"). Where they overlap, an outer ring
sits UNDERLAP_M lower per ring (5 cm after exaggeration, far below a pixel's
worth of relief), so two surfaces at the same height never shade each other.

Shore modes (`shore.mode`):
- `even`: water (count >= C.WATER_HALF) is `-depth x exag`. Land within
  `relief.rim_px` pixels of water (Chebyshev) is a rim at the mean depth of
  the water in the `relief.rim_mean_px` square around it (so `rim_px` may be
  at most `rim_mean_px // 2`: every rim pixel then has water in its square;
  a larger one stops the build). Every other land vertex is out: a quad is
  kept only when its four corners are water or rim.
  Ring 2 keeps a cell with any water pixel (its mean over them); ring 3 keeps
  a coarse cell with water and a filled depth. So no land casts a shadow;
  compose lays the even shore shadow on instead (C5.11).
- `step`: land is the plateau, `relief.plateau_m` above the water, rising
  over `relief.bank_m` from the shore (the prototype's `heights`). The
  distance to the water is found exactly by a bounded search (no distance
  transform, so no tie broken by scan order); the shore depth is the mean
  of the nearest water pixels. Every quad is kept.

Same inputs, same bytes (C11): every value at a global position depends on
that position's neighbourhood alone (bounded windows, sums of shifted slices
in a fixed order, cell means anchored at global pixel 0), so two blocks that
both hold a pixel give it the same height, bit for bit.
"""
from __future__ import annotations

import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import contract as C  # noqa: E402

MESHES = ('fine', 'ring2', 'ring3')
# Each ring outside the fine mesh is lowered by this much more (metres, after
# exaggeration): ring 2 by 0.05 m, ring 3 by 0.10 m. Coplanar overlapping
# quads would otherwise shadow each other in a band along every ring's edge.
UNDERLAP_M = 0.05


def _np():
    import numpy as np
    return np


def scalar(a):
    """A one-value array as a Python number, whether it is stored with shape ()
    or (1,) (C.save_arrays writes 0-d arrays as (1,))."""
    return _np().asarray(a).reshape(-1)[0].item()


def _floor_to(v: int, k: int) -> int: return (v // k) * k
def _ceil_to(v: int, k: int) -> int: return -((-v) // k) * k


def _half_up(v: float) -> int: return int(math.floor(v + 0.5))


# --- Layout -----------------------------------------------------------------------

def bank_reach_px(cfg: dict, cell: float) -> int:
    """How far (pixels, Chebyshev) step mode looks for water: a land pixel at
    distance 0.5 + max(bank_m / cell, 1) or more is all plateau."""
    rho = 0.5 + max(cfg['relief']['bank_m'] / cell, 1.0)
    return int(math.ceil(rho)) - 1


def check_settings(cfg: dict) -> None:
    """Settings the schema accepts but that would give wrong geometry stop the
    build (exit 2) instead: a rim wider than its mean window reaches (land
    with no water in its square would be left out, so the rim would be
    narrower than relief.rim_px), and a sun whose disc touches the horizon
    (no end to a shadow: L_max would come out negative or infinite)."""
    rel = cfg['relief']
    if cfg['shore']['mode'] == 'even' and rel['rim_px'] > rel['rim_mean_px'] // 2:
        raise C.BuildStop(C.EXIT_USAGE, f'relief.rim_px ({rel["rim_px"]}) must be at most relief.rim_mean_px // 2 '
                          f'({rel["rim_mean_px"] // 2}): land further from water than that has no water in its '
                          f'{rel["rim_mean_px"]} x {rel["rim_mean_px"]} square, so the rim would be narrower than rim_px. '
                          'Lower relief.rim_px or raise relief.rim_mean_px')
    sun_tan_low(cfg)


def fine_reach_px(cfg: dict, lvl) -> tuple:
    """(nw, se): how far the fine mesh reaches past the block's core, in level
    pixels. mesh.fine_nw_m / fine_se_m, at least mesh.fine_min_px, measured
    from the core as contract.reach_px measures them, then kept `margin` px
    inside the prep reach so that every height on the mesh is exact. Where the
    prep reach is that tight (the low level's 64 px south-east) the mesh falls
    short of fine_min_px; render info records the reach (`fine_reach_px`)."""
    L = C.level(lvl); cell = C.cell_m(cfg, L); m = cfg['mesh']
    reach_nw, reach_se = C.reach_px(cfg, L)
    margin = pixel_margin(cfg, cell)
    fnw = min(max(m['fine_min_px'], _half_up(m['fine_nw_m'] / cell)), reach_nw - margin)
    fse = min(max(m['fine_min_px'], _half_up(m['fine_se_m'] / cell)), reach_se - margin)
    return fnw, fse


def pixel_margin(cfg: dict, cell: float) -> int:
    """Pixels a height needs around it: the rim's windows and the bank search."""
    rel = cfg['relief']
    return max(rel['rim_px'], rel['rim_mean_px'] // 2, bank_reach_px(cfg, cell))


def coarse_step(cfg: dict, lvl) -> int:
    """Ring 3's cell in level pixels: prep.coarse_cell_px fine pixels."""
    L = C.level(lvl); cc = cfg['prep']['coarse_cell_px']
    if cc % L.scale or cc < L.scale:
        raise C.BuildStop(C.EXIT_USAGE, f'prep.coarse_cell_px ({cc}) must be a whole number of {L.name} pixels '
                          f'({L.scale} fine pixels each): ring 3 is made of its cells')
    return cc // L.scale


def layout(cfg: dict, lvl, x: int, y: int, ring3_px: int) -> dict:
    """Where everything sits for block (zb, x, y), in global level pixels:
    rectangles are (row0, col0, row1, col1), ends excluded."""
    check_settings(cfg)
    L = C.level(lvl)
    cell = C.cell_m(cfg, L)
    m = cfg['mesh']
    r0, c0, n = C.tile_px(L, L.zb, x, y)
    cam = C.block_camera(cfg, L, x, y)
    region = C.window_region(cfg, L, *C.window_of_block(x, y))
    margin = pixel_margin(cfg, cell)
    f = m['feather_px']
    # The fine mesh: as reach_px measures it (from the core), kept inside the
    # prep region with room for the pixel windows, so its heights are exact.
    fnw, fse = fine_reach_px(cfg, L)
    if min(fnw, fse) <= f:
        raise C.BuildStop(C.EXIT_USAGE, f'the {L.name} fine mesh would not cover the camera (it reaches {fnw} and {fse} px past '
                          f'the core, the feather is {f} px): raise mesh.fine_min_px or the mesh reach')
    fine = (r0 - fnw, c0 - fnw, r0 + n + fse, c0 + n + fse)
    K = m['ring2_k']
    r2nw, r2se = _half_up(m['ring2_nw_m'] / cell), _half_up(m['ring2_se_m'] / cell)
    ring2 = (_floor_to(r0 - r2nw, K), _floor_to(c0 - r2nw, K), _ceil_to(r0 + n + r2se, K), _ceil_to(c0 + n + r2se, K))
    # Pixel heights are worked out over U (the fine mesh and ring 2) and need
    # `margin` more pixels round it, all inside the prep region.
    U = (min(fine[0], ring2[0]), min(fine[1], ring2[1]), max(fine[2], ring2[2]), max(fine[3], ring2[3]))
    need = (U[0] - margin, U[1] - margin, U[2] + margin, U[3] + margin)
    reg = (region[0], region[1], region[0] + region[2], region[1] + region[2])
    if need[0] < reg[0] or need[1] < reg[1] or need[2] > reg[2] or need[3] > reg[3]:
        raise C.BuildStop(C.EXIT_USAGE, f'the {L.name} prep region does not hold the render\'s mesh plus {margin} px: '
                          'check mesh.* against contract.reach_px')
    # Ring 3 is the outermost: ring3_px north and west of the camera, and at
    # least one of its cells past the inner meshes on every side.
    s3 = coarse_step(cfg, L)
    ring3 = (_floor_to(min(cam[0] - ring3_px, U[0] - s3), s3), _floor_to(min(cam[1] - ring3_px, U[1] - s3), s3),
             _ceil_to(U[2] + s3, s3), _ceil_to(U[3] + s3, s3))
    return {'level': L.name, 'cell_m': cell, 'core': (r0, c0, r0 + n, c0 + n),
            'camera': (cam[0], cam[1], cam[0] + cam[2], cam[1] + cam[2]), 'region': reg, 'margin': margin,
            'U': U, 'fine': fine, 'ring2': ring2, 'ring3': ring3, 'k2': K, 'k3': s3, 'fine_reach_px': [fnw, fse]}


# --- Pixel heights ------------------------------------------------------------------

def _window_sum(a, r: int, H: int, W: int):
    """Sum of `a` over the (2r+1) x (2r+1) square round each of H x W pixels;
    `a` has r more pixels on every side. Adds of shifted slices in a fixed
    order, so a pixel's sum depends on its neighbourhood alone."""
    np = _np()
    acc = np.zeros((H, W), dtype=a.dtype)
    for dr in range(-r, r + 1):
        for dc in range(-r, r + 1):
            acc += a[r + dr:r + dr + H, r + dc:r + dc + W]
    return acc


def _offset_groups(rho: float):
    """Integer offsets (dr, dc) with 0 < dr^2 + dc^2 < rho^2, grouped by their
    squared distance, nearest first; each group in (dr, dc) order."""
    R = int(math.ceil(rho))
    groups = {}
    for dr in range(-R, R + 1):
        for dc in range(-R, R + 1):
            d2 = dr * dr + dc * dc
            if 0 < d2 and d2 < rho * rho: groups.setdefault(d2, []).append((dr, dc))
    return [(d2, groups[d2]) for d2 in sorted(groups)]


def pixel_heights(cfg: dict, depth, count, margin: int, cell: float, mode: str):
    """Heights (float64, m up, times exag) and the kept mask over the inner
    (H - 2 margin) x (W - 2 margin) pixels of `depth` and `count` (the prep
    arrays with `margin` more pixels on every side)."""
    np = _np()
    rel = cfg['relief']; exag = float(rel['exag'])
    Hm, Wm = count.shape
    H, W = Hm - 2 * margin, Wm - 2 * margin
    water_m = count >= C.WATER_HALF
    dep_m = np.where(water_m, depth.astype(np.float64), 0.0)
    if np.isnan(dep_m).any():
        r, c = np.argwhere(np.isnan(dep_m))[0]
        raise C.BuildStop(C.EXIT_CHECK, f'the prep window has water with no depth at pixel ({r}, {c}) of the mesh area: '
                          'prep must give every water pixel a depth (C5.7)')
    inner = (slice(margin, margin + H), slice(margin, margin + W))
    water = water_m[inner]
    h = np.zeros((H, W), np.float64)
    if mode == 'even':
        rr, rm = rel['rim_px'], rel['rim_mean_px'] // 2
        wi = water_m.astype(np.int32)
        near = _window_sum(wi[margin - rr:margin + H + rr, margin - rr:margin + W + rr], rr, H, W) > 0
        sl = (slice(margin - rm, margin + H + rm), slice(margin - rm, margin + W + rm))
        n = _window_sum(wi[sl], rm, H, W)
        s = _window_sum(dep_m[sl], rm, H, W)
        rim = ~water & near & (n > 0)
        h[water] = -dep_m[inner][water] * exag
        h[rim] = -(s[rim] / n[rim]) * exag
        kept = water | rim
    elif mode == 'step':
        plateau = float(rel['plateau_m'])
        B = max(rel['bank_m'] / cell, 1.0)
        rho = 0.5 + B
        found = water.copy()
        dist = np.zeros((H, W), np.float64)
        ext = np.where(water, dep_m[inner], 0.0)
        for d2, offs in _offset_groups(rho):
            s = np.zeros((H, W), np.float64); k = np.zeros((H, W), np.int32)
            for dr, dc in offs:
                w = water_m[margin + dr:margin + dr + H, margin + dc:margin + dc + W]
                s += dep_m[margin + dr:margin + dr + H, margin + dc:margin + dc + W]
                k += w
            new = (k > 0) & ~found
            ext[new] = s[new] / k[new]
            dist[new] = math.sqrt(d2)
            found |= new
        t = np.clip((dist - 0.5) / B, 0.0, 1.0)
        g = np.where(found, t * t * (3.0 - 2.0 * t), 1.0)
        land = (1.0 - g) * (-ext) + g * plateau
        h = np.where(water, -dep_m[inner], land) * exag
        kept = np.ones((H, W), bool)
    else:
        raise C.BuildStop(C.EXIT_USAGE, f'shore.mode {mode!r} is not even or step')
    return h, kept, water


def quads_kept(kept):
    """A quad is kept when its four corners are."""
    return kept[:-1, :-1] & kept[:-1, 1:] & kept[1:, :-1] & kept[1:, 1:]


def cell_means(h, kept, k: int):
    """Means of k x k cells of h over its kept pixels (explicit sums of strided
    slices in a fixed order) and how many pixels each mean holds."""
    np = _np()
    H, W = h.shape[0] // k, h.shape[1] // k
    s = np.zeros((H, W), np.float64); n = np.zeros((H, W), np.int32)
    hk = np.where(kept, h, 0.0)
    for i in range(k):
        for j in range(k):
            s += hk[i::k, j::k]
            n += kept[i::k, j::k]
    mean = np.where(n > 0, s / np.maximum(n, 1), 0.0)
    return mean, n


# --- Meshes -------------------------------------------------------------------------

def _coverage(at: float, step: float, n: int):
    """First and last vertex of a mesh along one axis, in camera pixels."""
    return at, at + step * (n - 1)


def _inside(at: float, step: float, n: int, lo: float, hi: float):
    """Quads (n - 1 along the axis) lying wholly in [lo, hi]."""
    np = _np()
    v = at + step * np.arange(n, dtype=np.float64)
    return (v[:-1] >= lo) & (v[1:] <= hi)


def _drop_inside(mesh: dict, inner: dict, s: float):
    """Quads of `mesh` wholly inside `inner`'s vertices shrunk by s camera pixels."""
    H, W = mesh['h'].shape; Hi, Wi = inner['h'].shape
    if min(H, W, Hi, Wi) < 2: return None
    lo_r, hi_r = _coverage(inner['at'][0], inner['step'], Hi)
    lo_c, hi_c = _coverage(inner['at'][1], inner['step'], Wi)
    qr = _inside(mesh['at'][0], mesh['step'], H, lo_r + s, hi_r - s)
    qc = _inside(mesh['at'][1], mesh['step'], W, lo_c + s, hi_c - s)
    return qr[:, None] & qc[None, :]


def _slice(rect_outer, rect_inner):
    """The slice of an array over rect_outer that holds rect_inner."""
    return (slice(rect_inner[0] - rect_outer[0], rect_inner[2] - rect_outer[0]),
            slice(rect_inner[1] - rect_outer[1], rect_inner[3] - rect_outer[1]))


def ring3_cells(cfg: dict, lay: dict, coarse: dict):
    """Ring 3's heights and kept mask over lay['ring3'], from the coarse layer.
    Cells outside the layer have no data: left out (even), plateau (step)."""
    np = _np()
    exag = float(cfg['relief']['exag']); mode = cfg['shore']['mode']
    cc = int(scalar(coarse['cell']))
    if cc != cfg['prep']['coarse_cell_px']:
        raise C.BuildStop(C.EXIT_CHECK, f'the coarse layer has cells of {cc} px, the settings say {cfg["prep"]["coarse_cell_px"]}: '
                          'run the coarse step again')
    s3 = lay['k3']; r = lay['ring3']
    nr, nc = (r[2] - r[0]) // s3, (r[3] - r[1]) // s3
    o_r, o_c = int(coarse['origin'][0]) // cc, int(coarse['origin'][1]) // cc
    gi = r[0] // s3 - o_r + np.arange(nr)
    gj = r[1] // s3 - o_c + np.arange(nc)
    CH, CW = coarse['filled'].shape
    okr = (gi >= 0) & (gi < CH); okc = (gj >= 0) & (gj < CW)
    filled = np.full((nr, nc), np.nan, np.float64)
    water = np.zeros((nr, nc), np.int64)
    if okr.any() and okc.any():
        sub = np.ix_(gi[okr], gj[okc]); dst = np.ix_(np.nonzero(okr)[0], np.nonzero(okc)[0])
        filled[dst] = coarse['filled'][sub].astype(np.float64)
        water[dst] = coarse['water'][sub].astype(np.int64)
    good = np.isfinite(filled)
    if mode == 'even':
        kept = (water > 0) & good
        h = np.where(kept, -np.where(good, filled, 0.0) * exag, 0.0)
    else:
        full = cc * cc * C.COUNT_MAX
        wet = good & (2 * water >= full)
        h = np.where(wet, -np.where(good, filled, 0.0), float(cfg['relief']['plateau_m'])) * exag
        kept = np.ones((nr, nc), bool)
    return h, kept


def block_meshes(cfg: dict, lvl, x: int, y: int, prep: dict, coarse: dict, ring3_px: int):
    """The arrays of tmp/heights/<level>/<zb>-<x>-<y>.npz (C5.9) for block
    (zb, x, y), and an info dict (counts, and whether ring 3 holds anything
    that could shade the camera)."""
    np = _np()
    lay, meshes, info = build(cfg, lvl, x, y, prep, coarse, ring3_px)
    cam = lay['camera']
    out = {'camera': np.array([cam[2] - cam[0], cam[3] - cam[1]], np.int64), 'cell_m': np.array(lay['cell_m'], np.float64)}
    for name in MESHES:
        mm = meshes[name]
        out[name] = mm['h'].astype(np.float32)
        out[name + '_drop'] = np.ascontiguousarray(mm['drop'])
        out[name + '_at'] = np.array(mm['at'], np.float64)
        out[name + '_step'] = np.array(mm['step'], np.float64)
    return out, info


def build(cfg: dict, lvl, x: int, y: int, prep: dict, coarse: dict, ring3_px: int):
    """(layout, meshes, info) for block (zb, x, y). Each mesh is a dict:
    `h` heights (float64, m up, times exag), `kept` vertices, `drop` quads,
    `at` vertex [0, 0] in camera pixels (row, col), `step` pixels between
    vertices."""
    np = _np()
    L = C.level(lvl)
    lay = layout(cfg, L, x, y, ring3_px)
    cell = lay['cell_m']; margin = lay['margin']; mode = cfg['shore']['mode']
    depth, count, origin = prep['depth'], prep['count'], [int(v) for v in prep['origin']]
    reg = lay['region']
    if origin != [reg[0], reg[1]] or depth.shape != (reg[2] - reg[0], reg[3] - reg[1]) or count.shape != depth.shape:
        raise C.BuildStop(C.EXIT_CHECK, f'the prep window for block {L.zb}/{x}/{y} is not the region the contract gives '
                          f'(origin {origin}, shape {tuple(depth.shape)}): run prep again')
    U = lay['U']
    sl = (slice(U[0] - margin - reg[0], U[2] + margin - reg[0]), slice(U[1] - margin - reg[1], U[3] + margin - reg[1]))
    h, kept, water = pixel_heights(cfg, depth[sl], count[sl], margin, cell, mode)
    cam = lay['camera']
    cr, cc_ = cam[0], cam[1]
    meshes = {}
    # fine
    fs = _slice(U, lay['fine'])
    fine = {'h': h[fs], 'kept': kept[fs], 'at': (lay['fine'][0] - cr + 0.5, lay['fine'][1] - cc_ + 0.5), 'step': 1.0}
    fine['drop'] = ~quads_kept(fine['kept'])
    meshes['fine'] = fine
    # ring 2
    K = lay['k2']
    rs = _slice(U, lay['ring2'])
    if mode == 'even':
        mean, n = cell_means(h[rs], water[rs], K)
        r2kept = n > 0
    else:
        mean, n = cell_means(h[rs], np.ones_like(kept[rs]), K)
        r2kept = np.ones(mean.shape, bool)
    mean = np.where(r2kept, mean - UNDERLAP_M, 0.0)
    ring2 = {'h': mean, 'kept': r2kept, 'at': (lay['ring2'][0] + K / 2 - cr, lay['ring2'][1] + K / 2 - cc_), 'step': float(K)}
    d = ~quads_kept(r2kept)
    inner = _drop_inside(ring2, fine, K)
    if inner is not None: d |= inner
    ring2['drop'] = d
    meshes['ring2'] = ring2
    # ring 3
    s3 = lay['k3']
    h3, k3 = ring3_cells(cfg, lay, coarse)
    h3 = np.where(k3, h3 - 2 * UNDERLAP_M, 0.0)
    ring3 = {'h': h3, 'kept': k3, 'at': (lay['ring3'][0] + s3 / 2 - cr, lay['ring3'][1] + s3 / 2 - cc_), 'step': float(s3)}
    d = ~quads_kept(k3)
    for inner_mesh in (fine, ring2):
        dd = _drop_inside(ring3, inner_mesh, s3)
        if dd is not None: d |= dd
    ring3['drop'] = d
    meshes['ring3'] = ring3

    info = {'mode': mode, 'margin_px': margin, 'fine_reach_px': list(lay['fine_reach_px'])}
    for name in MESHES:
        mm = meshes[name]
        info[name] = {'vertices': int(mm['h'].size), 'quads': int((~mm['drop']).sum()), 'shape': list(mm['h'].shape)}
    # Could anything in ring 3, past the inner meshes, shade the camera? A kept
    # cell north-west of the camera's far corner whose height above the lowest
    # point in the camera exceeds its distance x tan(lowest sun).
    camH, camW = cam[2] - cam[0], cam[3] - cam[1]
    vr = fine['at'][0] + np.arange(fine['h'].shape[0]); vc = fine['at'][1] + np.arange(fine['h'].shape[1])
    incam = ((vr >= 0) & (vr <= camH))[:, None] & ((vc >= 0) & (vc <= camW))[None, :] & fine['kept']
    past = 0
    if incam.any() and min(h3.shape) > 0:
        hmin = float(fine['h'][incam].min())
        tan_low = sun_tan_low(cfg)
        ur = ring3['at'][0] + s3 * np.arange(h3.shape[0]); uc = ring3['at'][1] + s3 * np.arange(h3.shape[1])
        outside = np.ones(h3.shape, bool)
        for inner_mesh in (fine, ring2):
            Hi, Wi = inner_mesh['h'].shape
            if min(Hi, Wi) < 1: continue
            lo_r, hi_r = _coverage(inner_mesh['at'][0], inner_mesh['step'], Hi)
            lo_c, hi_c = _coverage(inner_mesh['at'][1], inner_mesh['step'], Wi)
            outside &= ~(((ur >= lo_r) & (ur <= hi_r))[:, None] & ((uc >= lo_c) & (uc <= hi_c))[None, :])
        dr = np.maximum(np.maximum(-ur, ur - camH), 0.0)[:, None]
        dc = np.maximum(np.maximum(-uc, uc - camW), 0.0)[None, :]
        dist_m = np.sqrt(dr * dr + dc * dc) * cell
        nw = (ur < camH)[:, None] & (uc < camW)[None, :]
        casts = k3 & outside & nw & (h3 - hmin > dist_m * tan_low)
        past = int(casts.sum())
    info['ring3_cells_past_ring2'] = past
    info['past_ring2'] = past > 0
    info['camera_kept_px'] = int(incam.sum())
    return lay, meshes, info


# --- Scene numbers (C5.8) ---------------------------------------------------------------

def sun_tan_low(cfg: dict) -> float:
    """tan of the lowest edge of the sun's disc. A disc at or below the
    horizon stops the build (exit 2): a shadow would have no end."""
    s = cfg['sun']
    low = s['elevation'] - s['angle'] / 2
    if not low > 0:
        raise C.BuildStop(C.EXIT_USAGE, f'sun.elevation ({s["elevation"]:g}) minus half of sun.angle ({s["angle"] / 2:g}) '
                          f'is {low:g} degrees: the lowest edge of the sun must be above the horizon, or a shadow has no '
                          'end (L_max). Raise sun.elevation or lower sun.angle')
    return math.tan(math.radians(low))


def scene_numbers(cfg: dict, lvl, coarse: dict) -> dict:
    """deepest_m, l_max_m and ring3_px for scene/<level>.json (C5.8)."""
    np = _np()
    check_settings(cfg)
    L = C.level(lvl)
    cell = C.cell_m(cfg, L)
    wet = coarse['water'] > 0
    f = coarse['filled'][wet]
    f = f[np.isfinite(f)]
    deepest = float(f.max()) if f.size else 0.0
    deepest = max(deepest, 0.0)
    rel = cfg['relief']
    l_max = (rel['plateau_m'] + deepest) * rel['exag'] / sun_tan_low(cfg)
    s3 = coarse_step(cfg, L)
    ring3 = _ceil_to(int(math.ceil(l_max / cell)), s3)
    return {'cell_m': cell, 'deepest_m': deepest, 'l_max_m': l_max, 'ring3_px': ring3}
