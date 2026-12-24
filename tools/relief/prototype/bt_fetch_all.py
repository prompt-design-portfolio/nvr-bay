"""Stage 2 groundwork: download every BlueTopo GeoTIFF over the map's area into bt/tiles,
checking each file against the SHA-256 checksum NOAA's tile scheme lists. Resumable."""
import json, os, hashlib, urllib.request, concurrent.futures as cf, time
D = 'bt/tiles'; os.makedirs(D, exist_ok=True)
bay = json.load(open('bt/bay_tiles.json'))
def sha(p):
    h = hashlib.sha256()
    with open(p, 'rb') as f:
        for b in iter(lambda: f.read(1 << 20), b''): h.update(b)
    return h.hexdigest()
def get(t):
    p = os.path.join(D, os.path.basename(t['GeoTIFF_Link'])); want = (t.get('GeoTIFF_SHA256_Checksum') or '').lower()
    for attempt in range(4):
        if os.path.exists(p) and (not want or sha(p) == want): return (t['tile'], 'ok', os.path.getsize(p))
        tmp = p + '.part'
        try:
            with urllib.request.urlopen(t['GeoTIFF_Link'], timeout=120) as r, open(tmp, 'wb') as f:
                while True:
                    b = r.read(1 << 20)
                    if not b: break
                    f.write(b)
            os.replace(tmp, p)
        except Exception as e:
            time.sleep(2 ** attempt * 5); last = repr(e)
    return (t['tile'], 'FAILED', 0)
n = 0; tot = 0; bad = []
with cf.ThreadPoolExecutor(4) as ex:
    for tile, st, size in ex.map(get, bay):
        n += 1; tot += size
        if st != 'ok': bad.append(tile)
        if n % 50 == 0: print(time.strftime('%H:%M:%S'), n, 'of', len(bay), round(tot / 1e9, 2), 'GB', 'failed', len(bad), flush=True)
print('DONE', n, 'files', round(tot / 1e9, 2), 'GB; failed', bad, flush=True)
