"""Cut z14 option-A tiles (WebP q85) from the 4 m sample renders, aligned to the z14 grid,
and list bytes with each tile's water share. Writes out/s14_tiles.json."""
import json, sys, io, numpy as np
sys.path.insert(0, '/tmp/claude-0/s/032171818459/scratchpad/relief/scripts')
from compose import option_a
from PIL import Image
D = '/tmp/claude-0/s/032171818459/scratchpad/relief/'
def enc(t, q=85, aq=70):
    b = io.BytesIO(); Image.fromarray(t, 'RGBA').save(b, 'WEBP', quality=q, alpha_quality=aq, method=6); return b.getvalue()
rows = []
for name, prep in (('s14-tangier-a', 'tangier'), ('s14-tangier-b', 'tangier'), ('s14-potomac-a', 'lower-potomac'), ('s14-potomac-b', 'lower-potomac')):
    od = D + f'out/{name}/'
    try: m = json.load(open(od + 'meta.json'))
    except FileNotFoundError: continue
    L = np.load(od + 'light.npy'); r0, r1, c0, c1 = m['core']
    wf = np.load(od + 'water.npy')[r0:r1, c0:c1].astype(np.float32); dep = np.load(od + 'depth.npy')[r0:r1, c0:c1]
    rgba = option_a(L, m['flat'], dep, wf)
    for j in range(0, rgba.shape[0], 512):
        for i in range(0, rgba.shape[1], 512):
            t = rgba[j:j + 512, i:i + 512]
            if t[..., 3].max() == 0: continue
            rows.append({'src': name, 'bytes': len(enc(t)), 'water': float(t[..., 3].mean() / 255)})
# the earlier z14 tiles (Bay Bridge, Baltimore): bytes from sizes json, water share from the tile itself
for v in ('bay-bridge', 'baltimore'):
    s = json.load(open(D + f'out/tiles/{v}-sizes.json'))
    for k, b in s.items():
        o, z, x, y = k.split('/')
        if o != 'A' or z != '14': continue
        a = np.asarray(Image.open(D + f'out/tiles/A/14/{x}/{y}.webp').convert('RGBA'))[..., 3]
        rows.append({'src': v, 'bytes': b, 'water': float(a.mean() / 255)})
json.dump(rows, open(D + 'out/s14_tiles.json', 'w'))
for src in sorted({r['src'] for r in rows}):
    rr = [r for r in rows if r['src'] == src]
    print(src, 'tiles', len(rr), 'mean KB', round(np.mean([r['bytes'] for r in rr]) / 1000, 1), 'mean water', round(np.mean([r['water'] for r in rr]), 2))
