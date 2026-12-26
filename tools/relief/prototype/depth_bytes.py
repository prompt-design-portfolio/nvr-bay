"""Bytes of today's depth tiles (depth.pmtiles, raster-dem, tileSize 512) a phone loads
in each view: MapLibre rounds the zoom for raster sources, capped at the file's maxzoom."""
import json, math
from pmtiles.reader import Reader, MmapSource
D = '/tmp/claude-0/s/032171818459/scratchpad/relief/'
views = json.load(open(D + 'views.json'))
f = open('/home/user/nvr-bay/site/map/depth.pmtiles', 'rb'); rd = Reader(MmapSource(f)); h = rd.header()
def tile(lon, lat, z):
    n = 2 ** z; r = math.radians(lat)
    return int((lon + 180) / 360 * n), int((1 - math.log(math.tan(r) + 1 / math.cos(r)) / math.pi) / 2 * n)
out = {}
for v in views:
    z = max(h['min_zoom'], min(h['max_zoom'], int(math.floor(v['zoom'] + 0.5))))
    w, s, e, n = v['bounds']; x0, y0 = tile(w, n, z); x1, y1 = tile(e, s, z)
    b = 0; k = 0
    for x in range(x0, x1 + 1):
        for y in range(y0, y1 + 1):
            t = rd.get(z, x, y)
            if t: b += len(t); k += 1
    out[v['id']] = {'z': z, 'tiles': k, 'bytes': b}
    print(v['id'], out[v['id']])
json.dump(out, open(D + 'out/depth_bytes.json', 'w'))
