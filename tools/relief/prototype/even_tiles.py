"""Option A with an even shore shadow: the no-land render times the step's shadow on the
water surface. Measures the shadow floor from the step render, then cuts z14 tiles as
A-even (full darkness) and A-evensoft (keeps 55%). Usage: even_tiles.py <view>"""
import json, sys, os, io, numpy as np
sys.path.insert(0, '/tmp/claude-0/s/032171818459/scratchpad/relief/scripts')
from compose import shade, even_shore_shadow, option_a_even, LUM
from PIL import Image
D = '/tmp/claude-0/s/032171818459/scratchpad/relief/'
v = sys.argv[1]
ms = json.load(open(D + f'out/{v}/meta.json')); mn = json.load(open(D + f'out/{v}-noland/meta.json'))
assert ms['core'] == mn['core']
Ls = np.load(D + f'out/{v}/light.npy'); Ln = np.load(D + f'out/{v}-noland/light.npy')
r0, r1, c0, c1 = mn['core']
wfull = np.load(D + f'out/{v}-noland/water.npy')
wf = wfull[r0:r1, c0:c1].astype(np.float32); dep = np.load(D + f'out/{v}-noland/depth.npy')[r0:r1, c0:c1]
vis = even_shore_shadow(wfull, mn['cell'], mn['core'])
Ss = (shade(Ls, ms['flat']) * LUM).sum(-1); Sn = (shade(Ln, mn['flat']) * LUM).sum(-1)
full = (vis < 0.01) & (wf > 0.99)
ratio = Ss[full] / np.maximum(Sn[full], 1e-3)
floor = float(np.median(ratio)); print(v, 'shadow floor (step render / no-land render, in full step shadow):', round(floor, 3), 'px', int(full.sum()))
if os.environ.get('FLOOR'): floor = float(os.environ['FLOOR']); print(v, 'using fixed floor', floor)
# how far the step render's land shadow reaches beyond the even band
dark = (Ss < 0.5 * Sn) & (wf > 0.99)
print(v, 'water darker than half its no-land light: inside the even band', int((dark & (vis < 0.99)).sum()), 'outside it', int((dark & (vis >= 0.99)).sum()))
job = json.load(open(D + f'out/job-{v}.json')); ox, oy = job['origin_px']
sizes = {}
for name, keep in (('Aeven', 1.0), ('Aevensoft', 0.55)):
    rgba = option_a_even(Ln, mn['flat'], dep, wf, vis, floor, keep)
    # z14 tiles: the core is tile-aligned at down 1 (512 px per z14 tile)
    gx0, gy0 = int(ox + c0), int(oy + r0); assert gx0 % 512 == 0 and gy0 % 512 == 0
    for j in range(0, rgba.shape[0], 512):
        for i in range(0, rgba.shape[1], 512):
            t = rgba[j:j + 512, i:i + 512]
            if t[..., 3].max() == 0: continue
            x, y = (gx0 + i) // 512, (gy0 + j) // 512
            b = io.BytesIO(); Image.fromarray(t, 'RGBA').save(b, 'WEBP', quality=85, alpha_quality=70, method=6)
            p = D + f'out/tiles/{name}/14/{x}/{y}.webp'; os.makedirs(os.path.dirname(p), exist_ok=True); open(p, 'wb').write(b.getvalue())
            sizes[f'{name}/14/{x}/{y}'] = len(b.getvalue())
    print(v, name, 'tiles', sum(1 for k in sizes if k.startswith(name + '/')), 'bytes', sum(b for k, b in sizes.items() if k.startswith(name + '/')))
s = json.load(open(D + f'out/tiles/{v}-sizes.json')); s.update(sizes); json.dump(s, open(D + f'out/tiles/{v}-sizes.json', 'w'))
json.dump({'floor': floor}, open(D + f'out/{v}-noland/floor.json', 'w'))
