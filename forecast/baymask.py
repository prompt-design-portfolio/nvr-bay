#!/usr/bin/env python3
"""The Bay-only mask for a group whose grid takes in Atlantic water.

Virginia's forecast grid reaches past the Bay mouth, so it holds Atlantic
shelf and the lagoons behind the Eastern Shore, which are out of the map's
scope. This keeps only the Bay side of the mouth line (config/groups/<id>.json,
map.bay_mouth_line). Each cell is one of:

  "1"  Bay side: kept as the sources give it.
  "A"  Atlantic water (the Bay model's water joined to the ocean without
       crossing the line): left empty in every layer.
  "0"  Atlantic side, not the Bay model's water (the Eastern Shore's
       seaside and its lagoons, the Virginia Beach shore): left empty in
       every layer wherever the wave model or the Bay model gives a value
       there in that run, that is wherever the models have water. Dry land
       keeps its wind, as land does everywhere on the map.

Nothing is filled in or moved: a cell is either as the source gave it or
empty.

Water is the Bay model's own land and water mask (CBOFS "regulargrid",
0.005 degree, a fixed grid), read at the source square nearest each of our
cells. From a Bay cell next to the line, water is followed square by square
(north, south, east, west) without crossing the line; the same is done from
an Atlantic cell on the other side. If the two ever meet, the line leaks
and no mask is made. Every other cell (land, a pocket of water the model's
squares do not join up, and the wave model's extra water, such as the
lagoons behind the Eastern Shore, which the Bay model does not have) goes
with the nearer of the two, so the seaside of the Eastern Shore goes with
the Atlantic. The wave model is not used here: its 2 km squares join the
Bay to the seaside across the tip of the Eastern Shore.

The mask is made once and kept in forecast/masks/<id>.json, so a build
never depends on it being worked out the same way twice:

  python3 forecast/baymask.py --group va
"""
import argparse
import datetime as dt
import json
import math
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
MASKS = os.path.join(HERE, 'masks')
sys.path.insert(0, HERE)
import groups  # noqa: E402


def grid_axes(grid):
    """Rows (north first) and columns of a grid's cell centres."""
    ny = round((grid['lat1'] - grid['lat0']) / grid['step']) + 1
    nx = round((grid['lon1'] - grid['lon0']) / grid['step']) + 1
    lats = np.round(grid['lat1'] - grid['step'] * np.arange(ny), 4)
    lons = np.round(grid['lon0'] + grid['step'] * np.arange(nx), 4)
    return ny, nx, lats, lons


def mid_coslat(grid):
    return math.cos(math.radians((grid['lat0'] + grid['lat1']) / 2))


def line_cells(lats, lons, line, coslat, step):
    """Cells whose centre lies within 0.75 of a cell of the mouth line: a
    wall that water cannot be followed across, even north-south-east-west."""
    (ax, ay), (bx, by) = line['from'], line['to']
    tla, tlo = np.meshgrid(lats, lons, indexing='ij')
    px, py = (tlo - ax) * coslat, tla - ay
    vx, vy = (bx - ax) * coslat, by - ay
    t = np.clip((px * vx + py * vy) / (vx * vx + vy * vy), 0, 1)
    return np.hypot(px - t * vx, py - t * vy) <= 0.75 * step


def west_of(lats, lons, line, coslat):
    """True for cells on the west (Bay) side of the mouth line's direction."""
    (ax, ay), (bx, by) = line['from'], line['to']
    tla, tlo = np.meshgrid(lats, lons, indexing='ij')
    cross = (bx - ax) * coslat * (tla - ay) - (by - ay) * (tlo - ax) * coslat
    # Sign of a point well to the west of the line's middle.
    ref = (bx - ax) * coslat * ((ay + by) / 2 - ay) - (by - ay) * (min(ax, bx) - 1 - ax) * coslat
    return np.sign(cross) == np.sign(ref)


def seed(lats, lons, line, coslat, water, side):
    """The water cell nearest a point 0.1 degree from the middle of the
    mouth line, on its west (Bay) or east (Atlantic) side."""
    (ax, ay), (bx, by) = line['from'], line['to']
    mx, my = (ax + bx) / 2, (ay + by) / 2
    nx_, ny_ = (by - ay), -(bx - ax) * coslat  # a normal to the line
    if (nx_ > 0) == (side == 'west'):          # point it to that side
        nx_, ny_ = -nx_, -ny_
    n = math.hypot(nx_, ny_)
    sx, sy = mx + 0.1 * nx_ / n / coslat, my + 0.1 * ny_ / n
    tla, tlo = np.meshgrid(lats, lons, indexing='ij')
    d = ((tlo - sx) * coslat) ** 2 + (tla - sy) ** 2
    d[~water] = np.inf
    j, i = np.unravel_index(np.argmin(d), d.shape)
    return int(j), int(i)


def flood(passable, seed):
    """Every passable cell joined to the seed north, south, east or west."""
    r = np.zeros_like(passable, dtype=bool)
    r[seed] = passable[seed]
    while True:
        n = r.copy()
        n[1:] |= r[:-1]
        n[:-1] |= r[1:]
        n[:, 1:] |= r[:, :-1]
        n[:, :-1] |= r[:, 1:]
        n &= passable
        if (n == r).all():
            return r
        r = n


def nearest_class(lats, lons, coslat, cls_j, cls_i, cls_v):
    """For every cell, the value of the nearest of the given cells."""
    wla, wlo = lats[cls_j], lons[cls_i]
    tla, tlo = np.meshgrid(lats, lons, indexing='ij')
    tla, tlo = tla.ravel(), tlo.ravel()
    out = np.empty(tla.size, dtype=bool)
    for a in range(0, tla.size, 1000):
        dy = tla[a:a + 1000, None] - wla[None, :]
        dx = (tlo[a:a + 1000, None] - wlo[None, :]) * coslat
        out[a:a + 1000] = cls_v[(dx * dx + dy * dy).argmin(1)]
    return out.reshape(lats.size, lons.size)


def keep_mask(water, lats, lons, line, coslat, step):
    """(keep, atlantic water). keep is True for water joined to the Bay
    without crossing the mouth line, and every other cell whose nearest such
    water is Bay rather than Atlantic; water on the line itself goes with
    its side. atlantic water is the water joined to the ocean."""
    wall = line_cells(lats, lons, line, coslat, step)
    open_water = water & ~wall
    bay = flood(open_water, seed(lats, lons, line, coslat, open_water, 'west'))
    atl = flood(open_water, seed(lats, lons, line, coslat, open_water, 'east'))
    if (bay & atl).any():
        raise ValueError('the Bay mouth line does not close the Bay on this grid: Bay and Atlantic water join')
    if not bay.any() or not atl.any():
        raise ValueError('no Bay or no Atlantic water found beside the mouth line')
    # Bay and Atlantic water, then every other cell by the nearer of them.
    j, i = np.nonzero(bay | atl)
    keep = nearest_class(lats, lons, coslat, j, i, bay[j, i])
    keep[bay] = True
    keep[atl] = False
    on_line = water & wall
    keep[on_line] = west_of(lats, lons, line, coslat)[on_line]
    return keep, water & ~keep


def cbofs_water(lats, lons, la, lo, mask):
    """Our cells that fall on Bay model water: the model's own mask at the
    regular-grid square nearest each cell centre. Off the model's grid is
    land."""
    la, lo = np.asarray(la)[:, 0], np.asarray(lo)[0]
    sla, slo = la[1] - la[0], lo[1] - lo[0]
    r = np.round((lats - la[0]) / sla).astype(int)
    c = np.round((lons - lo[0]) / slo).astype(int)
    rin = (r >= 0) & (r < la.size)
    cin = (c >= 0) & (c < lo.size)
    w = np.asarray(mask)[np.ix_(np.clip(r, 0, la.size - 1), np.clip(c, 0, lo.size - 1))] > 0
    return w & rin[:, None] & cin[None, :]


def path_for(gid):
    return os.path.join(MASKS, gid + '.json')


def encode(keep, atl):
    return [''.join('A' if a else '1' if k else '0' for k, a in zip(kr, ar)) for kr, ar in zip(keep, atl)]


def decode(rows):
    keep = np.array([[ch == '1' for ch in row] for row in rows], dtype=bool)
    atl = np.array([[ch == 'A' for ch in row] for row in rows], dtype=bool)
    return keep, atl


def empty_cells(keep, atl, has_model_value):
    """The cells to leave empty in every layer this run."""
    return atl | (~keep & has_model_value)


def load(gid, grid, line):
    """(keep, atlantic water) for a group, or an error saying how to make it."""
    p = path_for(gid)
    if not os.path.exists(p):
        raise FileNotFoundError(f'No Bay-only mask for "{gid}": run python3 forecast/baymask.py --group {gid}')
    with open(p) as f:
        m = json.load(f)
    if m['grid'] != grid or m['line'] != {'from': line['from'], 'to': line['to']}:
        raise ValueError(f'forecast/masks/{gid}.json was made for another grid or mouth line: run python3 forecast/baymask.py --group {gid}')
    keep, atl = decode(m['rows'])
    ny, nx, _, _ = grid_axes(grid)
    if keep.shape != (ny, nx):
        raise ValueError(f'forecast/masks/{gid}.json has {keep.shape}, the grid {ny} x {nx}')
    return keep, atl


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--group', required=True)
    ap.add_argument('--now')
    a = ap.parse_args()
    import h5py
    import build
    from rangefile import RangeFile
    g = groups.load_group(ROOT, a.group)['group']
    grid, line = g['forecast']['grid'], g['map']['bay_mouth_line']
    now = dt.datetime.fromisoformat(a.now.replace('Z', '+00:00')) if a.now else dt.datetime.now(dt.timezone.utc)
    run, name = build.cbofs_run(now)
    if not run:
        sys.exit('no complete CBOFS run found in the last 36 hours')
    url = name(1)
    with h5py.File(RangeFile(url, session=build.S, user_agent=build.UA), 'r', rdcc_nbytes=0) as f:
        la, lo, mask = f['Latitude'][:], f['Longitude'][:], f['mask'][:]
    ny, nx, lats, lons = grid_axes(grid)
    coslat = mid_coslat(grid)
    water = cbofs_water(lats, lons, la, lo, mask)
    keep, atl = keep_mask(water, lats, lons, line, coslat, grid['step'])
    out = {
        '_about': ('Bay-only mask for this group\'s forecast grid (forecast/baymask.py). '
                   'Rows north first, one character per 0.01 degree cell: 1 Bay side, kept; A Atlantic water, left empty in every layer; '
                   '0 Atlantic side, left empty wherever the wave or Bay model has a value in a run (dry land keeps its wind). '
                   'Water is the NOAA Chesapeake Bay model\'s own mask (CBOFS regulargrid); water joined to the Bay without crossing the '
                   'mouth line is kept, water joined to the Atlantic is not, and every other cell goes with the nearer of the two.'),
        'group': a.group,
        'source': url,
        'grid': grid,
        'line': {'from': line['from'], 'to': line['to']},
        'counts': {'cells': int(keep.size), 'bay_side': int(keep.sum()), 'atlantic_water': int(atl.sum()),
                   'atlantic_side_other': int((~keep & ~atl).sum()), 'model_water': int(water.sum()), 'bay_water': int((water & keep).sum())},
        'rows': encode(keep, atl),
    }
    os.makedirs(MASKS, exist_ok=True)
    with open(path_for(a.group), 'w') as f:
        json.dump(out, f, indent=1)
        f.write('\n')
    print(json.dumps(out['counts']))


if __name__ == '__main__':
    main()
