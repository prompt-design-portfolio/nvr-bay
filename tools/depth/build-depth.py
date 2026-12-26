#!/usr/bin/env python3
"""Builds the Hot Map's depth tiles (site/map/depth.pmtiles) from NOAA's
BlueTopo depth model, trimmed to the water on NOAA's charts.

    python3 -m venv .venv && .venv/bin/pip install -r tools/depth/requirements.txt
    .venv/bin/python tools/depth/build-depth.py --cache ~/nvr-depth-cache

What it does, in order:
1. Asks NOAA's public BlueTopo bucket for the newest tile scheme and lists
   the BlueTopo tiles over every group's charts (chart_box: the extent of
   each group's chart tiles together). Each tile and its attribute table
   is downloaded once into the cache folder (about 2.9 GB, outside the
   repository); a tile NOAA has re-delivered has a new date in its name and
   is downloaded again.
2. Reads each tile's attribute table and tallies the licences of the
   surveys in it. A licence other than CC0 or CC BY 4.0 stops the build.
   A survey with no licence named passes only if it is NOAA Coast Survey's
   own (public domain by NOAA's policy). The tally, with every provider of a
   survey that is not CC0, is written to
   tools/depth/sources.json; the About page must credit each provider
   (tests/depth.test.mjs checks it).
3. Builds a grid of web map pixels at zoom 12 (512 px tiles, about 15 m a
   pixel). For each pixel it works out how much of it is charted water,
   from the same NOAA chart tiles the map draws (bay.pmtiles and each
   group's), drawn 4 x 4 times finer: water where the fine (band 5) chart
   has it, the coarse (band 4) chart's water where there is no fine chart,
   never where either chart has land.
4. Each pixel's depth is the average of BlueTopo's 4 m cells in it
   (metres below NAVD88; deeper is a larger number). A charted water pixel
   with no BlueTopo value takes the shallow edge of its chart depth band
   (DRVAL1), never an invented depth.
5. A pixel is drawn only if it and its eight neighbours are wholly charted
   water, so the depth colour, which the map blends between pixel centres,
   never reaches land. Pixels near the shore are left to the chart's own
   water colour underneath. Each zoom below 12 is made from the one above
   (coverage and depth averaged over 2 x 2 pixels) and trimmed the same way.
6. Depth is stored in the red channel in 0.25 m steps, up to 60 m (240;
   deeper is stored as 60 m, which the map colours the same as 28 m), green
   and blue 0, as lossless WebP. A pixel not drawn is stored as 0 or 255
   (63.75 m), both see-through on the map: the map blends the value between
   pixel centres, so beside deep water a 0 would draw a thin ring of the
   shallow blues around every gap in the depth, suggesting a shoal that is
   not there. So a pixel not drawn takes 255 where its drawn neighbours
   average 7 m (DEEP_EDGE) or deeper, and 0 where they are shallower (as at
   the shore). Nothing new is drawn either way. Past
   7 m it is rounded to 0.5 m, and past 14 m to 1 m (quantise): the colours
   change slowly there, so no colour moves by a whole level, and the file is
   about a fifth smaller. The
   map decodes it as a raster-dem source with the custom encoding
   redFactor 0.25, greenFactor 64, blueFactor 16384, baseShift 0.

Not for navigation: BlueTopo is on NAVD88, not chart datum, and NOAA says
products made from it are not for measurement or navigation. The map
shows relative depth as colour only, with no numbers.
"""
import argparse, json, math, os, sys, time, urllib.request, sqlite3, struct, io, gzip, re
import xml.etree.ElementTree as ET
from concurrent.futures import ProcessPoolExecutor
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, '..', '..'))
BUCKET = 'https://noaa-ocs-nationalbathymetry-pds.s3.amazonaws.com'
SCHEME_PREFIX = 'BlueTopo/_BlueTopo_Tile_Scheme/'
ZMAX, ZMIN, TILE = 12, 5, 512
SUPER = 4            # chart drawn 4 x 4 times finer than a depth pixel
STEP = 0.25          # metres per red step
FULL = 0.98          # share of a pixel that must be chart water to count as wholly water
MAX_R = 240          # deepest stored depth, 60 m (deeper is stored as 60 m)
DEEP_EDGE = 7.0      # a pixel not drawn beside water this deep or deeper is stored as 255
ALLOWED = {'cc0-1.0', 'cc-by-4.0'}
# The whole provider name, not a part of it: 'Acme (not NOAA/NOS/OCS)' is not Coast Survey.
OWN_SURVEYS = re.compile(r'(DOC/)?NOAA/NOS/OCS( -- Office of Coast Survey)?|(NOAA )?Office of Coast Survey')
R = 6378137.0
WORLD = 2 * math.pi * R


def log(*a):
    print(time.strftime('%H:%M:%S'), *a, flush=True)


def fetch(url, path, tries=4):
    for i in range(tries):
        try:
            tmp = path + '.part'
            with urllib.request.urlopen(url, timeout=300) as r, open(tmp, 'wb') as f:
                while True:
                    b = r.read(1 << 20)
                    if not b: break
                    f.write(b)
            os.replace(tmp, path)
            return path
        except Exception as e:  # network hiccup: try again, then give up loudly
            if i == tries - 1: raise
            log('retry', url, e)
            time.sleep(3 * (i + 1))


# 1. The tile scheme and the tiles ------------------------------------------

def newest_scheme(cache):
    xml = urllib.request.urlopen(f'{BUCKET}/?list-type=2&prefix={SCHEME_PREFIX}', timeout=60).read()
    ns = {'s': 'http://s3.amazonaws.com/doc/2006-03-01/'}
    keys = [k.text for k in ET.fromstring(xml).findall('.//s:Contents/s:Key', ns) if k.text.endswith('.gpkg')]
    if not keys: sys.exit('No BlueTopo tile scheme found in the bucket.')
    key = sorted(keys)[-1]
    path = os.path.join(cache, os.path.basename(key))
    if not os.path.exists(path): log('tile scheme', key); fetch(f'{BUCKET}/{key}', path)
    return path


def gpkg_envelope(b):
    # A GeoPackage geometry: header with an optional envelope, then WKB.
    flags = b[3]; env = (flags >> 1) & 7; bo = '<' if flags & 1 else '>'
    if env == 1: x0, x1, y0, y1 = struct.unpack(bo + '4d', b[8:40]); return x0, y0, x1, y1
    off = 8 + {0: 0, 1: 32, 2: 48, 3: 48, 4: 64}[env]
    w = b[off:]; wbo = '<' if w[0] == 1 else '>'
    typ = struct.unpack(wbo + 'I', w[1:5])[0]
    if typ != 3: raise ValueError(f'unexpected geometry type {typ}')
    n = struct.unpack(wbo + 'I', w[9:13])[0]
    pts = np.frombuffer(w[13:13 + 16 * n], dtype=wbo + 'f8').reshape(-1, 2)
    return pts[:, 0].min(), pts[:, 1].min(), pts[:, 0].max(), pts[:, 1].max()


def bay_tiles(scheme, box):
    c = sqlite3.connect(scheme)
    t = c.execute("select table_name from gpkg_contents where data_type='features'").fetchone()[0]
    out = []
    for tile, geom, link in c.execute(f'select tile, geom, GeoTIFF_Link from "{t}"'):
        if not link: continue
        x0, y0, x1, y1 = gpkg_envelope(geom)
        if x1 > box[0] and x0 < box[2] and y1 > box[1] and y0 < box[3]: out.append((tile, link))
    return sorted(out)


def download(tiles, cache):
    got = []
    for i, (tile, link) in enumerate(tiles):
        name = os.path.basename(link)
        tif = os.path.join(cache, name); rat = tif + '.aux.xml'
        if not os.path.exists(tif): log(f'download {i + 1}/{len(tiles)}', name); fetch(link, tif)
        if not os.path.exists(rat): fetch(link + '.aux.xml', rat)
        got.append(tif)
    return got


def chart_files():
    """Every group's chart tiles (config/groups/*.json, files.tiles)."""
    groups = [json.load(open(os.path.join(REPO, 'config/groups', f))) for f in sorted(os.listdir(os.path.join(REPO, 'config/groups'))) if f.endswith('.json')]
    charts = [os.path.join(REPO, 'site', g['files']['tiles']) for g in groups if g.get('files', {}).get('tiles')]
    return [c for c in charts if os.path.exists(c)]


def chart_box(charts):
    """West, south, east, north of all the chart tiles together: the depth
    covers every chart's water, so it never stops in a straight line inside
    the water the map draws."""
    from pmtiles.reader import Reader, MmapSource
    bs = []
    for c in charts:
        with open(c, 'rb') as f:
            h = Reader(MmapSource(f)).header()
        bs.append((h['min_lon_e7'] / 1e7, h['min_lat_e7'] / 1e7, h['max_lon_e7'] / 1e7, h['max_lat_e7'] / 1e7))
    return (min(b[0] for b in bs), min(b[1] for b in bs), max(b[2] for b in bs), max(b[3] for b in bs))


# 2. Licences ---------------------------------------------------------------

def licences(tifs):
    tally, who = {}, {}
    for tif in tifs:
        rat = ET.parse(tif + '.aux.xml').getroot().find('.//GDALRasterAttributeTable')
        names = [fd.find('Name').text for fd in rat.findall('FieldDefn')]
        for row in rat.findall('Row'):
            d = dict(zip(names, [c.text for c in row.findall('F')]))
            lic = (d.get('license_name') or '').strip().lower() or 'none given'
            n = int(float(d.get('count') or 0))
            tally[lic] = tally.get(lic, 0) + n
            if lic != 'cc0-1.0':
                who.setdefault(lic, {}).setdefault((d.get('source_institution') or '').strip(), set()).add((d.get('source_survey_id') or '').strip())
    total = sum(tally.values()) or 1
    out = {'licences': [{'licence': k, 'share_of_cells': round(v / total, 6),
                         'providers': sorted([{'provider': p, 'surveys': sorted(s)} for p, s in who.get(k, {}).items()], key=lambda x: x['provider'])}
                        for k, v in sorted(tally.items(), key=lambda kv: -kv[1])]}
    bad = [k for k in tally if k not in ALLOWED and k != 'none given']
    # A licence that asks for credit needs a name to credit.
    bad += [f'{k} (a survey with no provider named)' for k in who if k != 'none given' and '' in who[k]]
    # A survey with no licence named is accepted only if it is NOAA Coast
    # Survey's own: all data Coast Survey acquires is dedicated to the public
    # domain (CC0), https://nauticalcharts.noaa.gov/data/data-licensing.html
    bad += [f'none given ({p})' for p in who.get('none given', {}) if not OWN_SURVEYS.fullmatch(p)]
    return out, bad


# 3-4. One zoom-12 tile -----------------------------------------------------

def tile_bounds(z, x, y):
    n = 2 ** z; s = WORLD / n
    x0 = -WORLD / 2 + x * s; y1 = WORLD / 2 - y * s
    return x0, y1 - s, x0 + s, y1


def lonlat_to_tile(lon, lat, z):
    n = 2 ** z; r = math.radians(lat)
    return (lon + 180) / 360 * n, (1 - math.log(math.tan(r) + 1 / math.cos(r)) / math.pi) / 2 * n


_charts = {}


def chart_readers(paths):
    from pmtiles.reader import Reader, MmapSource
    for p in paths:
        if p not in _charts: _charts[p] = Reader(MmapSource(open(p, 'rb')))
    return [_charts[p] for p in paths]


def chart_shapes(readers, z12x, z12y):
    """The chart's polygons in the zoom-12 tile, in web mercator metres, from
    the zoom-14 chart tiles (4 x 4 of them), by layer."""
    import mapbox_vector_tile as mvt
    layers = {k: [] for k in ('depth4', 'depth5', 'land4', 'land5')}
    for rd in readers:
        for dx in range(4):
            for dy in range(4):
                x, y = z12x * 4 + dx, z12y * 4 + dy
                b = rd.get(14, x, y)
                if not b: continue
                if b[:2] == b'\x1f\x8b': b = gzip.decompress(b)
                t = mvt.decode(b, default_options={'y_coord_down': True})
                x0, y0, x1, y1 = tile_bounds(14, x, y)
                for k in layers:
                    if k not in t: continue
                    ext = t[k]['extent']; sx = (x1 - x0) / ext; sy = (y1 - y0) / ext
                    for ft in t[k]['features']:
                        g = ft['geometry']
                        if g['type'] not in ('Polygon', 'MultiPolygon'): continue
                        polys = [g['coordinates']] if g['type'] == 'Polygon' else g['coordinates']
                        out = [[[(x0 + c[0] * sx, y1 - c[1] * sy) for c in ring] for ring in p] for p in polys]
                        v = (ft.get('properties') or {}).get('DRVAL1')
                        layers[k].append(({'type': 'MultiPolygon', 'coordinates': out}, v))
    return layers


def one_tile(args):
    """Charted-water share and depth for the 512 x 512 pixels of zoom-12 tile
    (x, y). Returns (x, y, cover float32, depth float32 with nan for none)."""
    x, y, chart_paths, src = args
    import rasterio
    from rasterio import features
    from rasterio.transform import from_origin
    from rasterio.warp import reproject, Resampling
    x0, y0, x1, y1 = tile_bounds(ZMAX, x, y)
    res = (x1 - x0) / TILE
    fine = TILE * SUPER
    tf_fine = from_origin(x0, y1, res / SUPER, res / SUPER)
    shapes = chart_shapes(chart_readers(chart_paths), x, y)

    def mask(k):
        if not shapes[k]: return np.zeros((fine, fine), bool)
        return features.rasterize(((g, 1) for g, _ in shapes[k]), out_shape=(fine, fine), transform=tf_fine, fill=0, dtype='uint8').astype(bool)

    def band(k):
        out = np.full((TILE, TILE), np.nan, np.float32)
        if not shapes[k]: return out
        # The chart band at each pixel's centre (its middle fine cell).
        tf_mid = from_origin(x0, y1, res, res)
        vals = [(g, float(v)) for g, v in shapes[k] if v is not None]
        if not vals: return out
        return features.rasterize(vals, out_shape=(TILE, TILE), transform=tf_mid, fill=np.nan, dtype='float32', all_touched=False)

    d4, d5, l4, l5 = mask('depth4'), mask('depth5'), mask('land4'), mask('land5')
    cov5 = d5 | l5
    water = (d5 | (d4 & ~cov5)) & ~(l5 | (l4 & ~cov5))
    cover = water.reshape(TILE, SUPER, TILE, SUPER).mean(axis=(1, 3)).astype(np.float32)
    if not cover.any():
        return x, y, cover, None
    b5, b4 = band('depth5'), band('depth4')
    mid = SUPER // 2
    cov5_mid = cov5[mid::SUPER, mid::SUPER]
    chart_depth = np.where(cov5_mid, b5, b4)

    # BlueTopo: the average of its 4 m cells in each pixel (NaN where none).
    elev = np.full((TILE, TILE), np.nan, np.float32)
    tf = from_origin(x0, y1, res, res)
    for path, (bx0, by0, bx1, by1) in src:
        if bx1 <= x0 or bx0 >= x1 or by1 <= y0 or by0 >= y1: continue
        with rasterio.open(path) as ds:
            part = np.full((TILE, TILE), np.nan, np.float32)
            reproject(rasterio.band(ds, 1), part, src_nodata=np.nan, dst_transform=tf, dst_crs='EPSG:3857',
                      dst_nodata=np.nan, resampling=Resampling.average)
        take = np.isnan(elev) & ~np.isnan(part)
        elev[take] = part[take]
    depth = np.where(~np.isnan(elev), np.maximum(-elev, 0), np.maximum(chart_depth, 0)).astype(np.float32)
    depth[cover <= 0] = np.nan
    return x, y, cover, depth


# 5-6. Pyramid, trimming, encoding -----------------------------------------

def quantise(depth_m):
    """Depth rounded to what the map's colours can show: 0.25 m to 7 m, 0.5 m
    to 14 m, 1 m deeper. Past 7 m the colours change by under one level of
    256 per half metre, and past 14 m per metre (site/map/depth.js
    DEPTH_RAMP), so the picture is the same and the tiles are smaller."""
    d = np.asarray(depth_m, np.float32)
    return np.where(d > 14, np.rint(d), np.where(d > 7, np.rint(d * 2) / 2, d)).astype(np.float32)


def red(drawn):
    """A whole zoom's red values (section 6 of the notes above): depth where
    drawn; where not, 0 or 255 by the average depth of its drawn neighbours."""
    from scipy.ndimage import uniform_filter
    have = ~np.isnan(drawn)
    r = np.clip(np.rint(quantise(np.nan_to_num(drawn, nan=0.0)) / STEP), 0, MAX_R).astype(np.uint8)
    n = uniform_filter(have.astype(np.float32), size=3, mode='constant')
    s = uniform_filter(np.where(have, drawn, 0).astype(np.float32), size=3, mode='constant')
    deep = ~have & (n > 0) & (s >= DEEP_EDGE * n)
    r[deep] = 255
    return r


def encode(r):
    from PIL import Image
    rgb = np.zeros(r.shape + (3,), np.uint8); rgb[..., 0] = r
    buf = io.BytesIO()
    # Effort 4 makes the same file size as 6 here, about 30 times faster.
    Image.fromarray(rgb, 'RGB').save(buf, 'WEBP', lossless=True, quality=100, method=4, exact=True)
    return buf.getvalue()


def trim(cover, depth):
    from scipy.ndimage import minimum_filter
    whole = minimum_filter(cover, size=3, mode='constant', cval=0.0) >= FULL
    out = np.where(whole & ~np.isnan(depth), depth, np.nan)
    return out


def pad_even(cover, depth, ox, oy):
    """Add an empty tile on a side where needed, so the grid starts on an even
    tile and has an even number of tiles: halving then keeps whole tiles."""
    ny, nx = cover.shape[0] // TILE, cover.shape[1] // TILE
    left, top = ox % 2, oy % 2
    right, bottom = (nx + left) % 2, (ny + top) % 2
    if left or top or right or bottom:
        pw = ((top * TILE, bottom * TILE), (left * TILE, right * TILE))
        cover = np.pad(cover, pw, constant_values=0.0)
        depth = np.pad(depth, pw, constant_values=np.nan)
    return cover, depth, ox - left, oy - top


def halve(cover, depth):
    h, w = cover.shape
    c4 = cover.reshape(h // 2, 2, w // 2, 2)
    d4 = np.nan_to_num(depth, nan=0.0).reshape(h // 2, 2, w // 2, 2)
    wt = np.where(np.isnan(depth), 0.0, cover).reshape(h // 2, 2, w // 2, 2)
    sw = wt.sum(axis=(1, 3))
    d = np.where(sw > 0, (d4 * wt).sum(axis=(1, 3)) / np.where(sw > 0, sw, 1), np.nan).astype(np.float32)
    return c4.mean(axis=(1, 3)).astype(np.float32), d


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    ap.add_argument('--cache', required=True, help='folder for BlueTopo downloads, outside the repository')
    ap.add_argument('--out', default=os.path.join(REPO, 'site/map/depth.pmtiles'))
    ap.add_argument('--box', help='west,south,east,north: build a smaller area (for testing)')
    ap.add_argument('--workers', type=int, default=os.cpu_count() or 2)
    ap.add_argument('--offline', action='store_true', help='use the tiles already in the cache; do not ask NOAA')
    ap.add_argument('--preview', help='also write a coloured PNG of zoom 12 (for checking)')
    a = ap.parse_args()
    charts = chart_files()
    log('charts:', ', '.join(os.path.relpath(c, REPO) for c in charts))
    box = tuple(map(float, a.box.split(','))) if a.box else chart_box(charts)
    log('area', box)
    os.makedirs(a.cache, exist_ok=True)

    if a.offline:
        # Every tile NOAA's scheme lists for this area must be in the cache
        # (an earlier run may have fetched only part of it, with --box):
        # otherwise the missing squares would fall back to the charts' bands
        # and be written as if they were the depth model.
        schemes = sorted(f for f in os.listdir(a.cache) if f.endswith('.gpkg'))
        if not schemes: sys.exit(f'No BlueTopo tile scheme in {a.cache}: run without --offline first.')
        have = {}
        for f in os.listdir(a.cache):
            m = re.match(r'BlueTopo_(\w+?)_\d{8}\.tiff$', f)
            if m and os.path.exists(os.path.join(a.cache, f + '.aux.xml')): have[m.group(1)] = max(have.get(m.group(1), ''), os.path.join(a.cache, f))
        need = [t for t, _ in bay_tiles(os.path.join(a.cache, schemes[-1]), box)]
        missing = [t for t in need if t not in have]
        if missing: sys.exit(f'{len(missing)} of {len(need)} BlueTopo tiles for this area are not in {a.cache} (for example {", ".join(missing[:3])}): nothing written. Run without --offline to download them.')
        tifs = sorted(have[t] for t in need)
    else:
        tifs = download(bay_tiles(newest_scheme(a.cache), box), a.cache)
    # Only the newest delivery of each tile.
    newest = {}
    for t in tifs: newest[os.path.basename(t).split('_')[1]] = max(newest.get(os.path.basename(t).split('_')[1], ''), t)
    tifs = sorted(newest.values())
    log(len(tifs), 'BlueTopo tiles')
    # Without them every pixel would fall back to the charts' bands: never
    # write that as if it were the depth model.
    if not tifs: sys.exit(f'No BlueTopo tiles in {a.cache}: nothing written. Run without --offline to download them.')

    lic, bad = licences(tifs)
    if bad: sys.exit(f'Stopped: BlueTopo cells under a licence this build does not allow: {bad}. Check it can be used on a public commercial site, then add it to ALLOWED and to the credits.')
    import rasterio
    from rasterio.warp import transform_bounds
    src = []
    for t in tifs:
        with rasterio.open(t) as ds: src.append((t, transform_bounds(ds.crs, 'EPSG:3857', *ds.bounds, densify_pts=21)))

    fx0, fy0 = lonlat_to_tile(box[0], box[3], ZMAX)
    fx1, fy1 = lonlat_to_tile(box[2], box[1], ZMAX)
    tx0, ty0, tx1, ty1 = int(fx0), int(fy0), int(fx1), int(fy1)
    nx, ny = tx1 - tx0 + 1, ty1 - ty0 + 1
    log(f'zoom {ZMAX}: {nx} x {ny} tiles, {nx * TILE} x {ny * TILE} pixels')
    cover = np.zeros((ny * TILE, nx * TILE), np.float32)
    depth = np.full((ny * TILE, nx * TILE), np.nan, np.float32)
    jobs = [(x, y, charts, src) for y in range(ty0, ty1 + 1) for x in range(tx0, tx1 + 1)]
    done = 0
    with ProcessPoolExecutor(a.workers) as ex:
        for x, y, c, d in ex.map(one_tile, jobs, chunksize=1):
            j, i = (y - ty0) * TILE, (x - tx0) * TILE
            cover[j:j + TILE, i:i + TILE] = c
            if d is not None: depth[j:j + TILE, i:i + TILE] = d
            done += 1
            if done % 50 == 0 or done == len(jobs): log(f'zoom {ZMAX} tiles {done}/{len(jobs)}')

    from pmtiles.writer import Writer
    from pmtiles.tile import zxy_to_tileid, TileType, Compression
    tiles = []
    stats = {}
    previewed = False
    z, ox, oy = ZMAX, tx0, ty0
    while True:
        drawn = trim(cover, depth)
        if a.preview and drawn.shape[1] <= 6000 and not previewed: preview(drawn, a.preview); previewed = True
        h, w = drawn.shape
        n = 0; size = 0
        rv = red(drawn)
        for j in range(h // TILE):
            for i in range(w // TILE):
                blob = encode(rv[j * TILE:(j + 1) * TILE, i * TILE:(i + 1) * TILE])
                tiles.append((zxy_to_tileid(z, ox + i, oy + j), blob)); n += 1; size += len(blob)
        stats[z] = {'tiles': n, 'bytes': size, 'drawn_pixels': int((~np.isnan(drawn)).sum())}
        log(f'zoom {z}: {n} tiles, {size / 1e6:.2f} MB')
        if z == ZMIN: break
        cover, depth, ox, oy = pad_even(cover, depth, ox, oy)
        cover, depth = halve(cover, depth)
        z, ox, oy = z - 1, ox // 2, oy // 2

    tiles.sort()
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    with open(a.out, 'wb') as f:
        wr = Writer(f)
        for tid, blob in tiles: wr.write_tile(tid, blob)
        wr.finalize({
            'tile_type': TileType.WEBP, 'tile_compression': Compression.NONE,
            'min_zoom': ZMIN, 'max_zoom': ZMAX,
            'min_lon_e7': int(box[0] * 1e7), 'min_lat_e7': int(box[1] * 1e7),
            'max_lon_e7': int(box[2] * 1e7), 'max_lat_e7': int(box[3] * 1e7),
            'center_zoom': 8, 'center_lon_e7': int((box[0] + box[2]) / 2 * 1e7), 'center_lat_e7': int((box[1] + box[3]) / 2 * 1e7),
        }, {
            'name': 'NVR Hot Map depth', 'format': 'webp', 'tileSize': TILE,
            'encoding': {'redFactor': STEP, 'greenFactor': 64, 'blueFactor': 16384, 'baseShift': 0},
            'about': 'Depth in metres below NAVD88 (not chart datum), up to 60; 0 and 63.75 = not drawn. Relative depth for colour only: not for navigation or measurement.',
            'attribution': 'Depth: NOAA Office of Coast Survey BlueTopo',
        })
    total = os.path.getsize(a.out)
    log(f'wrote {os.path.relpath(a.out, REPO)}: {total / 1e6:.2f} MB')
    if not a.box:
        rec = {'built_from': f'{len(tifs)} BlueTopo tiles', 'box': box, 'zooms': stats, 'bytes': total, **lic}
        json.dump(rec, open(os.path.join(HERE, 'sources.json'), 'w'), indent=1)
        log('wrote tools/depth/sources.json')


def preview(drawn, path):
    from PIL import Image
    stops = [(0, (31, 74, 110)), (3, (23, 58, 89)), (8, (14, 39, 64)), (15, (11, 32, 54)), (30, (8, 26, 45))]
    d = np.nan_to_num(drawn, nan=-1)
    rgb = np.zeros(d.shape + (3,), np.uint8); rgb[...] = (60, 66, 58)
    xs = [s[0] for s in stops]
    for c in range(3):
        rgb[..., c] = np.where(d >= 0, np.interp(d, xs, [s[1][c] for s in stops]), rgb[..., c])
    Image.fromarray(rgb).save(path)


if __name__ == '__main__':
    main()
