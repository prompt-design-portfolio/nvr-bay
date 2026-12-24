"""Cuts a rendered view into 512-px WebP tiles for options A and B, from the render
zoom down to the zoom a phone loads there. Writes out/tiles/<opt>/<z>/<x>/<y>.webp and
out/tiles/<view>-sizes.json. Usage: tiles.py <view> [qA] [qB] [alphaQ]"""
import sys, os, io, json, math, numpy as np
from PIL import Image
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from compose import option_a, option_b, option_a_soft, shore_shadow_mask, even_shore_shadow, option_a_even
D = '/tmp/claude-0/s/032171818459/scratchpad/relief/'
def encode(rgba, q, aq):
    b = io.BytesIO(); Image.fromarray(rgba, 'RGBA').save(b, 'WEBP', quality=q, alpha_quality=aq, method=6, exact=False); return b.getvalue()
def halve(pm):  # premultiplied float RGBA
    H, W = pm.shape[0] // 2 * 2, pm.shape[1] // 2 * 2
    return pm[:H, :W].reshape(H // 2, 2, W // 2, 2, 4).mean(axis=(1, 3))
def unpremul(pm):
    a = pm[..., 3:4]
    rgb = np.where(a > 1e-6, pm[..., :3] / np.maximum(a, 1e-6), 0)
    return np.concatenate([np.clip(rgb, 0, 255), np.clip(a * 255, 0, 255)], -1).round().astype(np.uint8)
def main():
    view = sys.argv[1]; qa = int(sys.argv[2]) if len(sys.argv) > 2 else 78; qb = int(sys.argv[3]) if len(sys.argv) > 3 else 78
    aq = int(sys.argv[4]) if len(sys.argv) > 4 else 85
    job = json.load(open(D + f'out/job-{view}.json')); od = D + f"out/{job.get('render', view)}/"
    meta = json.load(open(od + 'meta.json')); L = np.load(od + 'light.npy')
    r0, r1, c0, c1 = meta['core']
    wf = np.load(od + 'water.npy')[r0:r1, c0:c1].astype(np.float32); dep = np.load(od + 'depth.npy')[r0:r1, c0:c1]
    zr, zd = job['zr'], job['zd']; tx0, ty0, tx1, ty1 = job['tiles']; ox, oy = job['origin_px']
    f = 512 * 2 ** (zr - zd)
    FW, FH = (tx1 - tx0 + 1) * f, (ty1 - ty0 + 1) * f
    # Where the rendered rect sits in the footprint.
    fc0 = int(c0 + ox - tx0 * f); fr0 = int(r0 + oy - ty0 * f)
    sizes = {}
    opts = os.environ.get('OPTS', 'A,B').split(',')
    if os.path.exists(D + f'out/tiles/{view}-sizes.json'): sizes = json.load(open(D + f'out/tiles/{view}-sizes.json'))
    for opt in opts:
        if opt in ('Aeven', 'Aevensoft'):
            # Even shore shadow: the no-land render, times the step's shadow worked out on the water surface.
            on = D + f"out/{job.get('render', view)}-noland/"; mn = json.load(open(on + 'meta.json')); assert mn['core'] == meta['core']
            Ln = np.load(on + 'light.npy'); wn = np.load(on + 'water.npy')
            vis = even_shore_shadow(wn, mn['cell'], mn['core'])
            rgba = option_a_even(Ln, mn['flat'], dep, wf, vis, float(os.environ.get('FLOOR', '0.25')), 1.0 if opt == 'Aeven' else 0.55)
            del Ln, wn, vis
        elif opt == 'Asoft':
            mask = shore_shadow_mask(np.load(od + 'water.npy'), meta['cell'] * (meta.get('down', 1) if meta.get('cell_is_prep', False) else 1), meta['core'])
            rgba = option_a_soft(L, meta['flat'], dep, wf, mask)
        else:
            rgba = option_a(L, meta['flat'], dep, wf) if opt == 'A' else option_b(L, meta['flat'], wf)
        can = np.zeros((FH, FW, 4), np.float32)
        a = rgba[..., 3:4].astype(np.float32) / 255
        src = np.concatenate([rgba[..., :3] * a, a], -1)
        ya, xa = max(fr0, 0), max(fc0, 0); yb, xb = min(fr0 + src.shape[0], FH), min(fc0 + src.shape[1], FW)
        can[ya:yb, xa:xb] = src[ya - fr0:yb - fr0, xa - fc0:xb - fc0]
        z = zr; pm = can; total = 0; n = 0
        while True:
            img = unpremul(pm); s = 2 ** (z - zd)
            for j in range(img.shape[0] // 512):
                for i in range(img.shape[1] // 512):
                    t = img[j * 512:(j + 1) * 512, i * 512:(i + 1) * 512]
                    if t[..., 3].max() == 0: continue
                    x, y = tx0 * s + i, ty0 * s + j
                    data = encode(t, qb if opt == 'B' else qa, aq)
                    p = D + f'out/tiles/{opt}/{z}/{x}/{y}.webp'; os.makedirs(os.path.dirname(p), exist_ok=True)
                    open(p, 'wb').write(data); sizes[f'{opt}/{z}/{x}/{y}'] = len(data); total += len(data); n += 1
            print(view, opt, 'z', z, 'tiles', n, 'bytes', total, flush=True); total = 0; n = 0
            if z == zd: break
            pm = halve(pm); z -= 1
    json.dump(sizes, open(D + f'out/tiles/{view}-sizes.json', 'w'))
main()
