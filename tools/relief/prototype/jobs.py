"""For each view: the prepared grid, how much to downsample it, the zoom a phone loads
there (tileSize 256 for 512-px tiles: round(zoom + 1)), and the render rect: those
tiles' footprint, cut to the grid. Prints JSON lines."""
import json, math, numpy as np
D = '/tmp/claude-0/s/032171818459/scratchpad/relief/'
views = {v['id']: v for v in json.load(open(D + 'views.json'))}
PLAN = {'bay-bridge': ('bay-bridge', 1), 'baltimore': ('baltimore', 1), 'lower-potomac': ('lower-potomac', 2), 'tangier': ('tangier', 2), 'whole': ('whole', 2)}
def tile(lon, lat, z):
    n = 2 ** z; r = math.radians(lat)
    return (lon + 180) / 360 * n, (1 - math.log(math.tan(r) + 1 / math.cos(r)) / math.pi) / 2 * n
out = []
for vid, (name, down) in PLAN.items():
    v = views[vid]; zd = min(14, int(math.floor(v['zoom'] + 1 + 0.5)))
    prep = D + f'dem/{name}_prep.npz'
    import os
    if not os.path.exists(prep): continue
    p = np.load(prep); zp = int(p['z']); zr = zp - int(math.log2(down))
    H, W = (s // down for s in p['water'].shape)
    w, s, e, n = v['bounds']
    tx0, ty0 = (int(math.floor(t)) for t in tile(w, n, zd)); tx1, ty1 = (int(math.floor(t)) for t in tile(e, s, zd))
    f = 2 ** (zr - zd) * 512
    ox, oy = int(p['x0']) * 512 / down, int(p['y0']) * 512 / down
    c0, c1 = int(tx0 * f - ox), int((tx1 + 1) * f - ox); r0, r1 = int(ty0 * f - oy), int((ty1 + 1) * f - oy)
    rect = [max(r0, 0), min(r1, H), max(c0, 0), min(c1, W)]
    out.append({'view': vid, 'prep': prep, 'down': down, 'zp': zp, 'zr': zr, 'zd': zd, 'tiles': [tx0, ty0, tx1, ty1],
                'rect': rect, 'origin_px': [ox, oy], 'px': (rect[1] - rect[0]) * (rect[3] - rect[2])})
for o in out: print(json.dumps(o))
