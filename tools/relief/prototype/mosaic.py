"""Mosaics BlueTopo into a web-mercator grid aligned to the 512-px tile grid at zoom Z.
Outputs <out>.npz: elev (m, NAVD88, up positive, NaN none), contrib (int32, 0 none),
tile origin (z, x0, y0 in tiles), and the grid transform.
Usage: mosaic.py <box lon0 lat0 lon1 lat1> <z> <out> [overview_level|-1] [remote]"""
import sys, os, json, math, numpy as np, rasterio, concurrent.futures as cf
from rasterio.warp import reproject, Resampling
from rasterio.transform import from_origin
os.environ.setdefault('CURL_CA_BUNDLE', '/root/.ccr/ca-bundle.crt')
R = 6378137.0; WORLD = 2 * math.pi * R; TILE = 512
def lonlat_to_tile(lon, lat, z):
    n = 2 ** z; r = math.radians(lat)
    return (lon + 180) / 360 * n, (1 - math.log(math.tan(r) + 1 / math.cos(r)) / math.pi) / 2 * n
def merc(lon, lat):
    return R * math.radians(lon), R * math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))
def grid(box, z):
    tx0, ty0 = lonlat_to_tile(box[0], box[3], z); tx1, ty1 = lonlat_to_tile(box[2], box[1], z)
    x0, y0, x1, y1 = math.floor(tx0), math.floor(ty0), math.ceil(tx1), math.ceil(ty1)
    res = WORLD / 2 ** z / TILE
    W, H = (x1 - x0) * TILE, (y1 - y0) * TILE
    tf = from_origin(-WORLD / 2 + x0 * WORLD / 2 ** z, WORLD / 2 - y0 * WORLD / 2 ** z, res, res)
    return (x0, y0, x1, y1), W, H, tf, res
def main():
    box = [float(v) for v in sys.argv[1:5]]; z = int(sys.argv[5]); out = sys.argv[6]
    ovr = int(sys.argv[7]) if len(sys.argv) > 7 else -1; remote = len(sys.argv) > 8 and sys.argv[8] == 'remote'
    (x0, y0, x1, y1), W, H, tf, res = grid(box, z)
    print('grid', W, 'x', H, 'res', round(res, 2), 'tiles', x0, y0, x1, y1, flush=True)
    bay = json.load(open('bt/bay_tiles.json'))
    lon0, lat0, lon1, lat1 = box
    ts = [t for t in bay if t['bbox'][2] > lon0 and t['bbox'][0] < lon1 and t['bbox'][3] > lat0 and t['bbox'][1] < lat1]
    print(len(ts), 'BlueTopo tiles', flush=True)
    elev = np.full((H, W), np.nan, np.float32); contrib = np.zeros((H, W), np.int32)
    def one(t):
        path = ('/vsicurl/' + t['GeoTIFF_Link']) if remote else os.path.join('bt/tiles', os.path.basename(t['GeoTIFF_Link']))
        kw = {'overview_level': ovr} if ovr >= 0 else {}
        with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN='EMPTY_DIR', CPL_VSIL_CURL_ALLOWED_EXTENSIONS='.tiff', GDAL_HTTP_MAX_RETRY='4', GDAL_HTTP_RETRY_DELAY='2'):
            with rasterio.open(path, **kw) as ds:
                # Only the window of the grid this tile can reach (its lon/lat box, plus a few pixels).
                bx0, by0, bx1, by1 = t['bbox']
                X0, Y1 = merc(bx0, by0); X1, Y0 = merc(bx1, by1)
                c0 = max(0, int((X0 - tf.c) / res) - 4); c1 = min(W, int((X1 - tf.c) / res) + 5)
                r0 = max(0, int((tf.f - Y0) / res) - 4); r1 = min(H, int((tf.f - Y1) / res) + 5)
                if c1 <= c0 or r1 <= r0: return None
                wtf = from_origin(tf.c + c0 * res, tf.f - r0 * res, res, res)
                e = np.full((r1 - r0, c1 - c0), np.nan, np.float32); c = np.zeros((r1 - r0, c1 - c0), np.int32)
                reproject(rasterio.band(ds, 1), e, src_nodata=np.nan, dst_transform=wtf, dst_crs='EPSG:3857', dst_nodata=np.nan,
                          resampling=Resampling.bilinear if ovr < 0 else Resampling.average)
                reproject(rasterio.band(ds, 3), c, src_nodata=0, dst_transform=wtf, dst_crs='EPSG:3857', dst_nodata=0, resampling=Resampling.nearest)
        return (r0, r1, c0, c1), e, c
    with cf.ThreadPoolExecutor(6 if remote else 3) as ex:
        for i, got in enumerate(ex.map(one, ts)):
            if got is None: continue
            (r0, r1, c0, c1), e, c = got
            E = elev[r0:r1, c0:c1]; C = contrib[r0:r1, c0:c1]
            take = np.isnan(E) & ~np.isnan(e); E[take] = e[take]
            takec = (C == 0) & (c > 0); C[takec] = c[takec]
            if i % 20 == 0: print('tile', i, flush=True)
    np.savez_compressed(out, elev=elev, contrib=contrib, z=z, x0=x0, y0=y0, x1=x1, y1=y1, res=res, tf=np.array(tf)[:6])
    print('saved', out, 'valid share', round(float(np.mean(~np.isnan(elev))), 3), flush=True)
main()
