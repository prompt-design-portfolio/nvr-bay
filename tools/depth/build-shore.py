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
   coarse chart's water with the fine chart's area and the coarse chart's
   own land taken out (where the two coarse layers overlap, land wins, as
   the fill and the depth have it), as vector
   tiles (layer water4, with the chart's DRVAL1), at the chart tiles' zooms
   up to 13 (MAXZOOM; the map enlarges zoom 13 from there). This is the
   water the fill draws from the charts, drawn sharp.
   Where the fine chart has a gap, the coarse chart's water shows, as the
   fill does today.
2. water-fill-hd.png (water-fill-<group>-hd.png): the fill picture with its
   chart water taken back 2 pixels from the land, so its blur never reaches
   the shore; the vector water above draws the edge. A pixel that reaches
   into a gap the charts enclose, or lies within half a pixel of one (the
   map blends each pixel with its neighbours), keeps its water, as on the
   standard tier. The chart tiles carry depth areas and land but not dredged channels
   (Knapps Narrows, for one), so nothing sharp is drawn there and taking
   the pixel back would open a line in the water. Water no chart covers
   (USGS's, beyond the charts) and the land colour stay as they are. Same
   size, colours and corners as the fill.
3. Where two groups' fills overlap (Maryland's runs south to 37.36, Virginia's
   north to 38.9), only one of them may draw the water near a shore, or the
   other's blur comes back over the land. For each group and each other group
   whose fill overlaps it, two more copies of its fill, with its water left
   out where the other group's charts reach (rasterised from the other
   group's chart tiles, as above):
     water-fill-x<other>.png     (the full fill): used while the other group
                                 is taken back and this one is not.
     water-fill-hd-x<other>.png  (the taken-back fill): used while both are.
                                 Where both groups' charts reach, the group
                                 whose id comes first (md before va) keeps
                                 its water and the other leaves it out.
   A gap the other's charts enclose (a creek no chart covers, inside its
   marsh) counts as reached: the group whose charts have the gap draws it
   with its own fill, as when it is on the map alone. The left-out area
   stops 2 pixels short of the outer edge of the other's charts, so the two
   fills overlap there and no line opens between them. Only water is left
   out; the land colour stays. The map uses them on the high
   tier only (site/map/shore.js).

Nothing is invented: all of it comes only from the chart tiles and the fills.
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
GAP_SUPER = 4       # gaps in the charts found on a grid this many times finer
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
        # The map finds the shore tiles by this name (site/map/shore.js shoreUrl).
        if not re.search(r'(^|/)bay(-[a-z0-9]+)?\.pmtiles$', fl['tiles']): sys.exit(f"{g['id']}: chart tiles {fl['tiles']} are not named bay.pmtiles or bay-<group>.pmtiles; the map would not find its shore tiles")
        out.append({'id': g['id'], 'tiles': tiles, 'fill': fill, 'js': js,
                    'shore': re.sub(r'bay(-[a-z0-9]+)?\.pmtiles$', r'shore\1.pmtiles', tiles),
                    'fill_hd': re.sub(r'\.png$', '-hd.png', fill)})
    return out


def variant(fill, hd, other):
    """A fill's copy: taken back (-hd), and/or with another group's water left out (-x<id>)."""
    return re.sub(r'\.png$', f"{'-hd' if hd else ''}-x{other}.png", fill)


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
    # Not water here: the fine chart's area (its own water and land draw
    # there) and the coarse chart's land.
    cut = [g for g, _ in polys(t.get('depth5')) + polys(t.get('land5')) + polys(t.get('land4'))]
    cut = unary_union(cut) if cut else None
    feats = []
    for g, p in d4:
        w = only_polygons(g.difference(cut)) if cut is not None else g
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


def chart_shapes(tiles, box, workers):
    """A group's chart polygons by kind, from the zoom-12 tiles over box (a
    fill's corners in web mercator metres)."""
    from pmtiles.reader import Reader, MmapSource, all_tiles
    with open(tiles, 'rb') as f:
        rd = Reader(MmapSource(f))
        jobs = []
        for (z, x, y), _ in all_tiles(rd.get_bytes):
            if z != RASTER_Z: continue
            x0, y0, x1, y1 = tile_bounds(z, x, y)
            if x1 > box[0] and x0 < box[2] and y1 > box[1] and y0 < box[3]: jobs.append((tiles, x, y))
    shapes = {k: [] for k in ('depth4', 'depth5', 'land4', 'land5')}
    with ProcessPoolExecutor(workers) as ex:
        for part in ex.map(raster_tile, jobs, chunksize=8):
            for k, v in part.items(): shapes[k] += v
    return shapes


def rasterise(shapes, box, shape):
    from rasterio import features
    from rasterio.transform import from_bounds
    h, w = shape
    tf = from_bounds(*box, w, h)
    return features.rasterize(((s, 1) for s in shapes), out_shape=(h, w), transform=tf, fill=0, dtype='uint8').astype(bool) if shapes else np.zeros((h, w), bool)


def chart_masks(tiles, box, shape, workers, shapes=None):
    """A group's chart polygons by kind, rasterised on a fill's pixels:
    box is the fill's corners in web mercator metres, shape its (h, w)."""
    shapes = shapes or chart_shapes(tiles, box, workers)
    return {k: rasterise(v, box, shape) for k, v in shapes.items()}


def touches_gap(shapes, box, shape):
    """The fill pixels the map blends into a gap the charts enclose: water
    the chart tiles leave out, such as a dredged channel (the tiles carry
    depth areas and land, not dredged areas). The map blends each point of
    the fill from the four pixels nearest it, so a gap is wholly covered
    only if every pixel within half a pixel of it keeps its water. Worked
    out on a grid GAP_SUPER times finer, so a channel narrower than a pixel
    still counts."""
    from scipy.ndimage import binary_fill_holes, binary_dilation
    h, w = shape
    fine = rasterise([s for v in shapes.values() for s in v], box, (h * GAP_SUPER, w * GAP_SUPER))
    gap = binary_fill_holes(fine) & ~fine
    del fine
    gap = binary_dilation(gap, structure=np.ones((GAP_SUPER + 1, GAP_SUPER + 1), bool))
    return gap.reshape(h, GAP_SUPER, w, GAP_SUPER).any(axis=(1, 3))


def fill_box(g):
    lon0, lat0, lon1, lat1 = fill_corners(g['js'])
    return (*merc(lon0, lat0), *merc(lon1, lat1))


def save_like(im, px, path):
    from PIL import Image
    out = Image.fromarray(px, 'P'); out.putpalette(im.getpalette())
    out.save(path, 'PNG', bits=2, transparency=0, optimize=True)


def build_fill(g, workers):
    from PIL import Image
    from scipy.ndimage import maximum_filter
    im = Image.open(g['fill'])
    if im.mode != 'P': sys.exit(f'{g["fill"]} is not a palette picture')
    a = np.array(im)
    h, w = a.shape
    shapes = chart_shapes(g['tiles'], fill_box(g), workers)
    m = chart_masks(g['tiles'], fill_box(g), (h, w), workers, shapes)
    charted = m['depth4'] | m['depth5'] | m['land4'] | m['land5']
    # A pixel that reaches into a gap in the charts keeps its water: nothing
    # sharp is drawn in the gap, so taking it back would open a line there.
    gap = touches_gap(shapes, fill_box(g), (h, w))
    cov5 = m['depth5'] | m['land5']
    land = np.where(charted, m['land5'] | (m['land4'] & ~cov5), a != 1)
    near_land = maximum_filter(land.astype(np.uint8), size=2 * BACK + 1, mode='constant', cval=0).astype(bool)
    out = a.copy()
    out[(a == 1) & charted & near_land & ~gap] = 0
    save_like(im, out, g['fill_hd'])
    taken = int(((a == 1) & (out == 0)).sum())
    kept = int(((a == 1) & charted & near_land & gap).sum())
    log(g['id'], 'wrote', os.path.relpath(g['fill_hd'], REPO), f'{os.path.getsize(g["fill_hd"]) / 1e3:.0f} KB, {taken} of {int((a == 1).sum())} water pixels taken back, {kept} kept at gaps in the charts')
    return {'bytes': os.path.getsize(g['fill_hd']), 'taken_back': taken, 'kept_at_gaps': kept, 'water_pixels': int((a == 1).sum()), '_charted': charted}


def overlaps(g, o):
    a, b = fill_corners(g['js']), fill_corners(o['js'])
    return a[0] < b[2] and b[0] < a[2] and a[1] < b[3] and b[1] < a[3]


def build_pairs(g, o, charted, workers):
    """g's fills with o's water left out (section 3 of the notes above)."""
    from PIL import Image
    from scipy.ndimage import binary_erosion, binary_fill_holes
    im = Image.open(g['fill']); a = np.array(im); hd = np.array(Image.open(g['fill_hd']))
    m = chart_masks(o['tiles'], fill_box(g), a.shape, workers)
    # Gaps a group's charts enclose count as reached, so the shrink below
    # keeps nothing around them (it would put the blur back along every
    # uncharted creek); in its own gaps a group draws its own fill.
    cov = binary_fill_holes(m['depth4'] | m['depth5'] | m['land4'] | m['land5'])
    own = binary_fill_holes(charted)
    # Stop 2 pixels short of the edge of what is left out (the picture's own
    # edges count as inside, so nothing is kept along them).
    shrink = lambda x: binary_erosion(x, structure=np.ones((2 * BACK + 1, 2 * BACK + 1), bool), border_value=1)
    rec = {}
    for use_hd, px, out_cov in ((False, a, cov), (True, hd, cov & ~own if g['id'] < o['id'] else cov)):
        out = px.copy()
        out[(px == 1) & shrink(out_cov)] = 0
        path = variant(g['fill'], use_hd, o['id'])
        save_like(im, out, path)
        left = int(((px == 1) & (out == 0)).sum())
        log(g['id'], 'wrote', os.path.relpath(path, REPO), f'{os.path.getsize(path) / 1e3:.0f} KB, {left} water pixels left to {o["id"]}')
        rec[os.path.basename(path)] = {'bytes': os.path.getsize(path), 'left_out': left}
    return rec


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    ap.add_argument('--workers', type=int, default=os.cpu_count() or 2)
    ap.add_argument('--only', help='one group id')
    a = ap.parse_args()
    rec = {}
    gs = groups()
    for g in gs:
        if a.only and g['id'] != a.only: continue
        rec[g['id']] = {'shore': build_shore(g, a.workers), 'fill_hd': build_fill(g, a.workers)}
        charted = rec[g['id']]['fill_hd'].pop('_charted')
        rec[g['id']]['pairs'] = {}
        for o in gs:
            if o['id'] != g['id'] and overlaps(g, o): rec[g['id']]['pairs'].update(build_pairs(g, o, charted, a.workers))
    log(json.dumps(rec))


if __name__ == '__main__':
    main()
