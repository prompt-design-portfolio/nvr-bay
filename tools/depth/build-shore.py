#!/usr/bin/env python3
"""Builds the Hot Map's crisp shoreline for the high tier, for every group
(config/groups/*.json), from the group's own chart tiles and water fill:

    .venv/bin/python tools/depth/build-shore.py      (after build-water-mask.mjs)

Over the satellite picture, water outside the fine (band 5) charts is drawn
by the navy fill picture (water-fill.png, tools/build-water-mask.mjs), whose
pixels are about 100 m across: close in, its edge is a soft blur that runs
onto the land, in steps. The coarse (band 4) chart cannot be drawn there
instead, as it is: it runs over land that only the fine chart's land covers.
This makes, for each group:

1. shore.pmtiles (shore-<group>.pmtiles beside the group's chart tiles): the
   coarse chart's water with the fine chart's area taken out, as vector
   tiles (layer water4, with the chart's DRVAL1), at the chart tiles' zooms
   up to 13 (MAXZOOM; the map enlarges zoom 13 from there). This is the
   water the fill draws from the charts, drawn sharp.
   Where the fine chart has a gap, the coarse chart's water shows, as the
   fill does today.
2. water-fill-hd.png (water-fill-<group>-hd.png): the fill picture with its
   chart water taken back 2 pixels from the land, so its blur never reaches
   the shore; the vector water above draws the edge. Water no chart covers
   (USGS's, beyond the charts) and the land colour stay as they are. Same
   size, colours and corners as the fill.

Nothing is invented: both come only from the chart tiles and the fill.
"""
import argparse, gzip, json, math, os, re, sys, time
from concurrent.futures import ProcessPoolExecutor
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, '..', '..'))
R = 6378137.0
WORLD = 2 * math.pi * R
BACK = 2            # fill pixels taken back from the land
RASTER_Z = 12       # chart tiles read to place the fill's pixels
# Zoom 13 places a point to about 1 m, finer than the coarse (band 4) charts
# are drawn; zoom 14 would add over a third to the file for no visible gain.
MAXZOOM = 13


def log(*a):
    print(time.strftime('%H:%M:%S'), *a, flush=True)


def merc(lon, lat):
    return R * math.radians(lon), R * math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))


def tile_bounds(z, x, y):
    n = 2 ** z; s = WORLD / n
    x0 = -WORLD / 2 + x * s; y1 = WORLD / 2 - y * s
    return x0, y1 - s, x0 + s, y1


def groups():
    out = []
    for f in sorted(os.listdir(os.path.join(REPO, 'config/groups'))):
        if not f.endswith('.json'): continue
        g = json.load(open(os.path.join(REPO, 'config/groups', f)))
        fl = g.get('files', {})
        if not fl.get('tiles') or not fl.get('water_fill'): continue
        tiles = os.path.join(REPO, 'site', fl['tiles'])
        fill = os.path.join(REPO, 'site', fl['water_fill'])
        if not (os.path.exists(tiles) and os.path.exists(fill)): continue
        js = os.path.join(REPO, 'site', fl['water']).replace('.png', '.js')
        out.append({'id': g['id'], 'tiles': tiles, 'fill': fill, 'js': js,
                    'shore': re.sub(r'bay(-[a-z]+)?\.pmtiles$', r'shore\1.pmtiles', tiles),
                    'fill_hd': re.sub(r'\.png$', '-hd.png', fill)})
    return out


def decode(blob):
    import mapbox_vector_tile as mvt
    if blob[:2] == b'\x1f\x8b': blob = gzip.decompress(blob)
    return mvt.decode(blob, default_options={'y_coord_down': True})


def polys(layer):
    """A tile layer's polygon features as (shapely geometry, properties)."""
    from shapely.geometry import shape
    from shapely.validation import make_valid
    out = []
    for ft in (layer or {}).get('features', []):
        g = ft['geometry']
        if g['type'] not in ('Polygon', 'MultiPolygon'): continue
        s = make_valid(shape(g))
        if not s.is_empty: out.append((s, ft.get('properties') or {}))
    return out


def only_polygons(g):
    from shapely.geometry import MultiPolygon, Polygon
    if g.is_empty: return None
    if isinstance(g, (Polygon, MultiPolygon)): return g
    parts = [p for p in getattr(g, 'geoms', []) if isinstance(p, (Polygon, MultiPolygon))]
    if not parts: return None
    from shapely.ops import unary_union
    return unary_union(parts)


# 1. The vector water -------------------------------------------------------

def shore_tile(args):
    """One chart tile's coarse water outside the fine chart, as an MVT tile (or None)."""
    path, z, x, y = args
    import mapbox_vector_tile as mvt
    from shapely.ops import unary_union
    from pmtiles.reader import Reader, MmapSource
    with open(path, 'rb') as f:
        blob = Reader(MmapSource(f)).get(z, x, y)
    if not blob: return z, x, y, None
    t = decode(blob)
    d4 = polys(t.get('depth4'))
    if not d4: return z, x, y, None
    ext = t['depth4'].get('extent', 4096)
    fine = [g for g, _ in polys(t.get('depth5')) + polys(t.get('land5'))]
    cov5 = unary_union(fine) if fine else None
    feats = []
    for g, p in d4:
        w = only_polygons(g.difference(cov5)) if cov5 is not None else g
        # Slivers under a hundredth of a tile pixel square are left out.
        if w is None or w.area < 0.01: continue
        v = p.get('DRVAL1')
        feats.append({'geometry': w.wkb, 'properties': {'DRVAL1': v} if v is not None else {}})
    if not feats: return z, x, y, None
    out = mvt.encode([{'name': 'water4', 'features': feats}], default_options={'y_coord_down': True, 'extents': ext})
    return z, x, y, gzip.compress(out, 9, mtime=0)


def build_shore(g, workers):
    from pmtiles.reader import Reader, MmapSource, all_tiles
    from pmtiles.writer import Writer
    from pmtiles.tile import zxy_to_tileid, TileType, Compression
    with open(g['tiles'], 'rb') as f:
        rd = Reader(MmapSource(f)); h = rd.header()
        jobs = [(g['tiles'], z, x, y) for (z, x, y), _ in all_tiles(rd.get_bytes) if z <= MAXZOOM]
    log(g['id'], 'chart tiles', len(jobs))
    tiles, done = [], 0
    with ProcessPoolExecutor(workers) as ex:
        for z, x, y, blob in ex.map(shore_tile, jobs, chunksize=8):
            done += 1
            if blob: tiles.append((zxy_to_tileid(z, x, y), blob))
            if done % 2000 == 0 or done == len(jobs): log(g['id'], f'{done}/{len(jobs)}')
    tiles.sort()
    with open(g['shore'], 'wb') as f:
        wr = Writer(f)
        for tid, blob in tiles: wr.write_tile(tid, blob)
        wr.finalize({
            'tile_type': TileType.MVT, 'tile_compression': Compression.GZIP,
            'min_zoom': h['min_zoom'], 'max_zoom': min(h['max_zoom'], MAXZOOM),
            'min_lon_e7': h['min_lon_e7'], 'min_lat_e7': h['min_lat_e7'], 'max_lon_e7': h['max_lon_e7'], 'max_lat_e7': h['max_lat_e7'],
            'center_zoom': min(h['center_zoom'], MAXZOOM), 'center_lon_e7': h['center_lon_e7'], 'center_lat_e7': h['center_lat_e7'],
        }, {
            'name': f'NVR Hot Map shore ({g["id"]})',
            'vector_layers': [{'id': 'water4', 'minzoom': h['min_zoom'], 'maxzoom': min(h['max_zoom'], MAXZOOM), 'fields': {'DRVAL1': 'Number'}}],
            'about': "The coarse (band 4) chart's water outside the fine (band 5) chart, from " + os.path.basename(g['tiles']) + '. Not for navigation.',
            'attribution': 'Charts: NOAA ENC',
        })
    log(g['id'], 'wrote', os.path.relpath(g['shore'], REPO), f'{os.path.getsize(g["shore"]) / 1e6:.2f} MB, {len(tiles)} tiles')
    return {'tiles': len(tiles), 'bytes': os.path.getsize(g['shore'])}


# 2. The fill taken back from the land -----------------------------------------

def fill_corners(js):
    m = re.search(r'WATER_FILL\s*=\s*\{[^}]*coordinates:\s*(\[\[.*?\]\])\s*\}', open(js).read())
    if not m: sys.exit(f'No WATER_FILL coordinates in {js}')
    c = json.loads(m.group(1))
    return min(p[0] for p in c), min(p[1] for p in c), max(p[0] for p in c), max(p[1] for p in c)


def raster_tile(args):
    """A zoom-12 chart tile's polygons by kind, in web mercator metres."""
    path, x, y = args
    from pmtiles.reader import Reader, MmapSource
    with open(path, 'rb') as f:
        blob = Reader(MmapSource(f)).get(RASTER_Z, x, y)
    if not blob: return {}
    t = decode(blob)
    x0, y0, x1, y1 = tile_bounds(RASTER_Z, x, y)
    out = {}
    for k in ('depth4', 'depth5', 'land4', 'land5'):
        if k not in t: continue
        ext = t[k]['extent']; sx = (x1 - x0) / ext; sy = (y1 - y0) / ext
        for ft in t[k]['features']:
            g = ft['geometry']
            if g['type'] not in ('Polygon', 'MultiPolygon'): continue
            ps = [g['coordinates']] if g['type'] == 'Polygon' else g['coordinates']
            out.setdefault(k, []).append({'type': 'MultiPolygon', 'coordinates': [[[(x0 + c[0] * sx, y1 - c[1] * sy) for c in ring] for ring in p] for p in ps]})
    return out


def build_fill(g, workers):
    from PIL import Image
    from rasterio import features
    from rasterio.transform import from_bounds
    from scipy.ndimage import maximum_filter
    from pmtiles.reader import Reader, MmapSource, all_tiles
    im = Image.open(g['fill'])
    if im.mode != 'P': sys.exit(f'{g["fill"]} is not a palette picture')
    a = np.array(im)
    h, w = a.shape
    lon0, lat0, lon1, lat1 = fill_corners(g['js'])
    mx0, my0 = merc(lon0, lat0); mx1, my1 = merc(lon1, lat1)
    tf = from_bounds(mx0, my0, mx1, my1, w, h)
    with open(g['tiles'], 'rb') as f:
        rd = Reader(MmapSource(f))
        jobs = [(g['tiles'], x, y) for (z, x, y), _ in all_tiles(rd.get_bytes) if z == RASTER_Z]
    shapes = {k: [] for k in ('depth4', 'depth5', 'land4', 'land5')}
    with ProcessPoolExecutor(workers) as ex:
        for part in ex.map(raster_tile, jobs, chunksize=8):
            for k, v in part.items(): shapes[k] += v
    m = {k: features.rasterize(((s, 1) for s in v), out_shape=(h, w), transform=tf, fill=0, dtype='uint8').astype(bool) if v else np.zeros((h, w), bool)
         for k, v in shapes.items()}
    charted = m['depth4'] | m['depth5'] | m['land4'] | m['land5']
    cov5 = m['depth5'] | m['land5']
    land = np.where(charted, m['land5'] | (m['land4'] & ~cov5), a != 1)
    near_land = maximum_filter(land.astype(np.uint8), size=2 * BACK + 1, mode='constant', cval=0).astype(bool)
    out = a.copy()
    out[(a == 1) & charted & near_land] = 0
    hd = Image.fromarray(out, 'P'); hd.putpalette(im.getpalette())
    hd.save(g['fill_hd'], 'PNG', bits=2, transparency=0, optimize=True)
    taken = int(((a == 1) & (out == 0)).sum())
    log(g['id'], 'wrote', os.path.relpath(g['fill_hd'], REPO), f'{os.path.getsize(g["fill_hd"]) / 1e3:.0f} KB, {taken} of {int((a == 1).sum())} water pixels taken back')
    return {'bytes': os.path.getsize(g['fill_hd']), 'taken_back': taken, 'water_pixels': int((a == 1).sum())}


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    ap.add_argument('--workers', type=int, default=os.cpu_count() or 2)
    ap.add_argument('--only', help='one group id')
    a = ap.parse_args()
    rec = {}
    for g in groups():
        if a.only and g['id'] != a.only: continue
        rec[g['id']] = {'shore': build_shore(g, a.workers), 'fill_hd': build_fill(g, a.workers)}
    log(json.dumps(rec))


if __name__ == '__main__':
    main()
