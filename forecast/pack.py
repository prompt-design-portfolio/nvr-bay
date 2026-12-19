"""Packing the forecast for the page: hourly image frames for the map,
per-area tables for spots and buoys, and per-area tables for every water
square (fc/water/), so a tap on the water has the whole table of the square
its tap card reads.

Each frame is a small PNG whose colour channels carry numbers in fixed steps
(written in meta.json, so the page decodes them the same way). A channel
byte of 255 means "no value". The tables hold exactly the values the frames
hold (the same steps), so the map, the table and the tap card never
disagree."""
import json
import math
import os

import numpy as np
from PIL import Image

MISSING = 255

# name: [(channel field, step, offset, unit)] for R, G, B
LAYERS = {
    'wind': [('wspd', 0.5, 0, 'kn'), ('wdir', 2, 0, 'deg from'), ('gust', 0.5, 0, 'kn')],
    'waves': [('wave', 0.1, 0, 'ft'), ('per', 0.1, 0, 's'), ('wvdir', 2, 0, 'deg from')],
    'current': [('cur', 0.02, 0, 'kn'), ('curdir', 2, 0, 'deg toward')],
    'water': [('water', 0.25, 28, '°F'), ('salt', 0.2, 0, 'PSU'), ('level', 0.05, -3, 'ft MLLW')],
}
# Fields kept in the tables, with the layer whose steps they use.
TABLE_FIELDS = {
    'n': [('wspd', 'wind'), ('gust', 'wind'), ('wdir', 'wind'), ('air', None), ('sky', None)],
    'w': [('wave', 'waves'), ('per', 'waves'), ('wvdir', 'waves')],
    'c': [('cur', 'current'), ('curdir', 'current'), ('water', 'water'), ('salt', 'water'), ('level', 'water')],
}
GROUP_LAYER = {'n': 'wind', 'w': 'waves', 'c': 'water'}
# The layers whose values a group's series hold: the wind grid's squares also
# carry sky cover and the 12-hour chance of rain, each read on its own.
GROUP_LAYERS = {'n': ('wind', 'sky', 'pop12'), 'w': ('waves',), 'c': ('water',)}
TILE_FILES = 'water'  # folder of the per-square tables
# Each layer's frames sample our 0.01 degree grid every `stride` cells, close
# to the source's own detail (NDFD 2.5 km, NWPS about 2 km), which keeps a
# frame to about 5 KB. Tables use the same cells, so a spot's table and a tap
# on the map at that spot read the same square.
STRIDE = {'wind': 3, 'waves': 2, 'current': 2, 'water': 2}
GROUP_STRIDE = {'n': 3, 'w': 2, 'c': 2}
STEP = {f: (st, off) for chans in LAYERS.values() for (f, st, off, _) in chans}
STEP['air'] = (0.5, -40)
STEP['sky'] = (1, 0)     # cloud cover, %
STEP['pop12'] = (1, 0)   # chance of rain over a 12-hour period, %


def to_byte(field, arr):
    """Value -> byte in the field's steps; missing or out of range -> 255."""
    st, off = STEP[field]
    a = np.asarray(arr, dtype=np.float64)
    if field in ('wdir', 'wvdir', 'curdir'):
        a = np.mod(a, 360)
    q = np.round((a - off) / st)
    if field in ('wdir', 'wvdir', 'curdir'):
        q = np.mod(q, 180)
    bad = ~np.isfinite(q) | (q < 0) | (q > 254)
    return np.where(bad, MISSING, np.clip(q, 0, 254)).astype(np.uint8)


def from_byte(field, b):
    st, off = STEP[field]
    b = np.asarray(b, dtype=np.float64)
    return np.where(b == MISSING, np.nan, b * st + off)


def same_steps(field, arr):
    """The value as the page will show it: in the field's steps."""
    return from_byte(field, to_byte(field, arr))


def write_frames(out, frame_t, W, layers):
    sizes = {}
    for name, chans in LAYERS.items():
        lay = layers.get(name, {})
        lay['frames'] = []
        if not lay.get('ok'):
            continue
        d = os.path.join(out, name)
        os.makedirs(d, exist_ok=True)
        total = 0
        for k, t in enumerate(frame_t):
            w = W.get(t, {})
            if chans[0][0] not in w:
                continue
            st = STRIDE[name]
            first = np.asarray(w[chans[0][0]])[::st, ::st]
            ny, nx = first.shape
            img = np.full((ny, nx, 3), MISSING, dtype=np.uint8)
            for c, (field, _, _, _) in enumerate(chans):
                if field in w and w[field] is not None:
                    img[:, :, c] = to_byte(field, np.asarray(w[field])[::st, ::st])
            p = os.path.join(d, f'{k:02d}.png')
            Image.fromarray(img, 'RGB').save(p, optimize=True)
            total += os.path.getsize(p)
            lay['frames'].append(k)
        sizes[name] = total
    return sizes


def cell_of(lat, lon, grid, ny, nx, stride=1):
    """The (row, column) on our grid of the nearest sampled cell."""
    j = int(round((grid['lat1'] - lat) / grid['step'] / stride)) * stride
    i = int(round((lon - grid['lon0']) / grid['step'] / stride)) * stride
    return (j, i) if 0 <= j < ny and 0 <= i < nx else None


def any_values(W, table_t, field, ny, nx):
    """Which cells have a value for the field at any hour."""
    a = np.zeros((ny, nx), dtype=bool)
    for t in table_t:
        v = W.get(t, {}).get(field)
        if v is not None:
            a |= np.isfinite(v)
    return a


def nearest_with(anyv, j, i, ny, nx, stride, reach=2):
    """This cell, or the nearest cell within `reach` cells that has values
    for the field (a spot on the shore, where the model's water starts a
    little way out)."""
    best = None
    for dj in range(-reach, reach + 1):
        for di in range(-reach, reach + 1):
            jj, ii = j + dj * stride, i + di * stride
            if 0 <= jj < ny and 0 <= ii < nx and anyv[jj, ii]:
                d = dj * dj + di * di
                if best is None or d < best[0]:
                    best = (d, jj, ii)
    return None if best is None else (best[1], best[2])


def miles(la1, lo1, la2, lo2):
    p1, p2 = math.radians(la1), math.radians(la2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lo2 - lo1) / 2) ** 2
    return 2 * 3958.8 * math.asin(math.sqrt(a))


def group_ok(layers, group):
    return any(layers.get(name, {}).get('ok') for name in GROUP_LAYERS[group])


def source_point(layers, group, j, i):
    m = next((layers[n]['map'] for n in GROUP_LAYERS[group] if layers.get(n, {}).get('map')), None)
    if not m:
        return None
    idx = m[0][j, i]
    la, lo = m[2][idx], m[3][idx]
    lo = lo - 360 if lo > 180 else lo
    return float(la), float(lo)


def num(y):
    """A value as written: two decimals at most, and a whole number without
    its ".0" (the same number to the page, two bytes fewer)."""
    y = round(float(y), 2)
    return int(y) if y.is_integer() else y


def series(W, table_t, field, j, i):
    out = []
    for t in table_t:
        v = W.get(t, {}).get(field)
        x = None if v is None else v[j, i]
        y = None if x is None or not np.isfinite(x) else float(same_steps(field, x))
        out.append(None if y is None or not np.isfinite(y) else num(y))
    return out


def pop_series(pop, base, j, i):
    """The 12-hour chance of rain at a square, as its own periods:
    [[start, end, %]] with start and end in hours from base. A period with no
    value at the square is left out; nothing is spread over hours."""
    out = []
    for start, end, v, _ in pop or []:
        x = v[j, i]
        if not np.isfinite(x):
            continue
        y = float(same_steps('pop12', x))
        if np.isfinite(y):
            out.append([round((start - base).total_seconds() / 3600), round((end - base).total_seconds() / 3600), int(round(y))])
    return out


def write_tables(out, base, table_t, W, layers, places, stations, grid, ny, nx, tile, pop=None, made=None):
    """made: the run's time (meta.json's "made"), written into every file so
    the page can tell a file of a newer run from one of the run it holds."""
    d = os.path.join(out, 'tables')
    os.makedirs(d, exist_ok=True)
    # Tables left from an earlier build into the same folder (a local
    # rebuild after the places changed) would be read as this one's.
    for old in os.listdir(d):
        if old.endswith('.json'):
            os.remove(os.path.join(d, old))
    pts = [(s['id'], s['name'], s['lat'], s['lon']) for s in places['spots'] if s.get('lat') is not None]
    seen = set()
    for r in stations['regions']:
        for s in r['stations']:
            if s.get('source') == 'ndbc' and s.get('lat') is not None and s['id'] not in seen:
                seen.add(s['id'])
                pts.append(('buoy:' + s['id'], s['name'], s['lat'], s['lon']))
    tiles = {}
    first_field = {'n': 'wspd', 'w': 'wave', 'c': 'water'}
    anyv = {g: any_values(W, table_t, f, ny, nx) for g, f in first_field.items()}
    for pid, name, lat, lon in pts:
        if cell_of(lat, lon, grid, ny, nx) is None:
            continue
        key = f"{int((grid['lat1'] - lat) // tile)}-{int((lon - grid['lon0']) // tile)}"
        T = tiles.setdefault(key, {'series': {}, 'places': {}, **({'made': made} if made else {})})
        ref = {}
        for g in ('n', 'w', 'c'):
            if not group_ok(layers, g):
                continue
            c = cell_of(lat, lon, grid, ny, nx, GROUP_STRIDE[g])
            if c is None:
                continue
            cell = c if g == 'n' else nearest_with(anyv[g], c[0], c[1], ny, nx, GROUP_STRIDE[g])
            if cell is None:
                continue
            sk = f'{g}:{cell[0]},{cell[1]}'
            if sk not in T['series']:
                sp = source_point(layers, g, *cell)
                T['series'][sk] = {'src': [round(sp[0], 4), round(sp[1], 4)] if sp else None,
                                   'v': {f: series(W, table_t, f, *cell) for f, _ in TABLE_FIELDS[g]}}
                if g == 'n':
                    T['series'][sk]['pop12'] = pop_series(pop, base, *cell)
            sp = T['series'][sk]['src']
            ref[g] = [sk, round(miles(lat, lon, sp[0], sp[1]), 1) if sp else None]
        T['places'][pid] = ref
    total = 0
    # Which file holds each place's table, so the page never has to work out
    # a tile from a position (rounding at a tile's edge could differ).
    where = {pid: key for key, T in tiles.items() for pid in T['places']}
    with open(os.path.join(d, 'index.json'), 'w') as f:
        json.dump(where, f, separators=(',', ':'))
    total += os.path.getsize(os.path.join(d, 'index.json'))
    for key, T in tiles.items():
        p = os.path.join(d, f'{key}.json')
        with open(p, 'w') as f:
            json.dump(T, f, separators=(',', ':'))
        total += os.path.getsize(p)
    return total


def outline_cells(outline, grid, ny, nx, stride):
    """True for each sampled square (every `stride` cells) whose area on the
    map (the area the page's sample() gives that square) holds water on the
    map's water outline; False elsewhere and for cells between samples."""
    out = np.zeros((ny, nx), dtype=bool)
    if outline is None:
        return out
    img, box = outline
    h, w = img.shape
    # A running sum, so each square's water pixels are counted at once.
    S = np.zeros((h + 1, w + 1), dtype=np.int64)
    S[1:, 1:] = img.astype(np.int64).cumsum(0).cumsum(1)
    d = grid['step'] * stride
    for j in range(0, ny, stride):
        lat = grid['lat1'] - j * grid['step']
        y0 = int(math.floor((box['lat1'] - (lat + d / 2)) / (box['lat1'] - box['lat0']) * h))
        y1 = int(math.ceil((box['lat1'] - (lat - d / 2)) / (box['lat1'] - box['lat0']) * h))
        y0, y1 = max(0, y0), min(h, y1)
        if y1 <= y0:
            continue
        for i in range(0, nx, stride):
            lon = grid['lon0'] + i * grid['step']
            x0 = int(math.floor((lon - d / 2 - box['lon0']) / (box['lon1'] - box['lon0']) * w))
            x1 = int(math.ceil((lon + d / 2 - box['lon0']) / (box['lon1'] - box['lon0']) * w))
            x0, x1 = max(0, x0), min(w, x1)
            if x1 > x0 and S[y1, x1] - S[y0, x1] - S[y1, x0] + S[y0, x0] > 0:
                out[j, i] = True
    return out


def tile_key(j, i, grid, tile):
    """The water file of a square, from its own row and column: rows and
    columns of `per` cells (0.2 degree of 0.01 degree cells is 20), counted
    from the grid's north-west corner. Whole numbers, so a square on a
    file's edge is never put in the neighbouring file by rounding."""
    per = round(tile / grid['step'])
    return f'{j // per}-{i // per}'


def write_water(out, base, table_t, W, layers, grid, ny, nx, tile, pop=None, outline=None, made=None):
    """Every water square's whole table (the same fields, steps and slots as
    the spot tables), in files of 0.2 degree: water/<row>-<col>.json holds
    {"n": {"j,i": series}, "w": {...}, "c": {...}}, keyed by exactly the
    square the page's tap card samples (no move to a nearer wet square), so
    a tap's table and its card never disagree. A square with no value in any
    slot is left out. The wind grid covers land as well, so its squares are
    kept only where the map's water outline has water inside the square, or
    (with no outline) where the wave or Bay model has water. Each file also
    carries the run's "made" time, as the spot tables do."""
    d = os.path.join(out, TILE_FILES)
    os.makedirs(d, exist_ok=True)
    for old in os.listdir(d):
        if old.endswith('.json'):
            os.remove(os.path.join(d, old))
    tiles = {}
    wet = {}
    for g in ('w', 'c'):
        a = np.zeros((ny, nx), dtype=bool)
        for f, _ in TABLE_FIELDS[g]:
            a |= any_values(W, table_t, f, ny, nx)
        wet[g] = a
    if outline is not None:
        wet['n'] = outline_cells(outline, grid, ny, nx, GROUP_STRIDE['n'])
    else:
        model = wet['w'] | wet['c']
        st = GROUP_STRIDE['n']
        wet['n'] = np.zeros((ny, nx), dtype=bool)
        for j in range(0, ny, st):
            for i in range(0, nx, st):
                wet['n'][j, i] = model[max(0, j - 1):j + 2, max(0, i - 1):i + 2].any()
    counts = {}
    for g in ('n', 'w', 'c'):
        if not group_ok(layers, g):
            continue
        st = GROUP_STRIDE[g]
        js, iis = np.arange(0, ny, st), np.arange(0, nx, st)
        # Each field's values in the page's steps, all hours at once.
        V = {}
        for f, _ in TABLE_FIELDS[g]:
            arr = np.full((len(table_t), len(js), len(iis)), np.nan)
            for k, t in enumerate(table_t):
                v = W.get(t, {}).get(f)
                if v is not None:
                    arr[k] = same_steps(f, np.asarray(v, dtype=np.float64)[::st, ::st])
            V[f] = arr
        n = 0
        for a, j in enumerate(js):
            for b, i in enumerate(iis):
                if not wet[g][j, i]:
                    continue
                v = {f: [None if not np.isfinite(x) else num(x) for x in V[f][:, a, b]] for f in V}
                s = {'v': v}
                if g == 'n':
                    s['pop12'] = pop_series(pop, base, j, i)
                if not any(x is not None for col in v.values() for x in col) and not s.get('pop12'):
                    continue
                sp = source_point(layers, g, j, i)
                s = {'src': [round(sp[0], 4), round(sp[1], 4)] if sp else None, **s}
                tiles.setdefault(tile_key(j, i, grid, tile), {'n': {}, 'w': {}, 'c': {}, **({'made': made} if made else {})})[g][f'{j},{i}'] = s
                n += 1
        counts[g] = n
    total = 0
    keys = sorted(tiles)
    with open(os.path.join(d, 'index.json'), 'w') as f:
        json.dump(keys, f, separators=(',', ':'))
    total += os.path.getsize(os.path.join(d, 'index.json'))
    for key in keys:
        p = os.path.join(d, f'{key}.json')
        with open(p, 'w') as f:
            json.dump(tiles[key], f, separators=(',', ':'))
        total += os.path.getsize(p)
    return {'ok': bool(keys), 'tile': tile, 'per': round(tile / grid['step']), 'files': len(keys), 'kb': round(total / 1024),
            'squares': counts, 'wind_water': 'map water outline' if outline is not None else 'wave or Bay model water'}


def meta(now, base, frame_t, table_t, layers, grid, ny, nx, tile, sizes, tsize, notes, run=None, water=None):
    clean = {}
    for name, lay in layers.items():
        l = {k: v for k, v in lay.items() if k != 'map'}
        if name in LAYERS:
            l['stride'] = STRIDE[name]
            l['channels'] = [{'field': f, 'step': st, 'offset': off, 'unit': u} for f, st, off, u in LAYERS[name]]
        clean[name] = l
    return {
        'format': 'nvr-hot-forecast/1',
        'made': now.strftime('%Y-%m-%dT%H:%M:%SZ'),
        # The update this forecast was built for (src/runs.mjs), so the page
        # can tell when it is not from the same update as the report.
        'run': run,
        'base': base.strftime('%Y-%m-%dT%H:%M:%SZ'),
        'frames': len(frame_t),
        'table_hours': [round((t - base).total_seconds() / 3600) for t in table_t],
        'grid': {**grid, 'ny': ny, 'nx': nx, 'tile': tile},
        'missing': MISSING,
        'steps': {f: {'step': st, 'offset': off} for f, (st, off) in STEP.items()},
        'layers': clean,
        'sizes_kb': {k: round(v / 1024) for k, v in sizes.items()} | {'tables': round(tsize / 1024)}
        | ({'water_tables': water['kb']} if water else {}),
        **({'water': water} if water is not None else {}),
        'notes': notes,
    }
