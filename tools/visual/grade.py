"""The High tier's colour grade (GRADE in site/map/imagery.js), searched for.

Reads <view>-real.png and <view>-magenta.png from tools/visual/grade-capture.mjs
(High with the grade off, so the Standard paint), keeps the pixels where the
magenta copy shows magenta (the picture's own land, nothing drawn over it, the
top bar and bottom panel left out), undoes the Standard paint to get USGS's
picture back, and scores every grade in a grid with MapLibre's own raster maths
(raster.fragment.glsl, MapLibre 5):

    average = (r + g + b) / 3;  rgb += (average - rgb) * satFactor
    rgb = (rgb - 0.5) * conFactor + 0.5;  rgb = mix(brightness-min, brightness-max, rgb)

For each grade and view: mean luminance and its spread, mean and 90th percentile
saturation, the contrast of white label text against the brightest 5% of the
picture (before the labels' dark halo), the share of gold-like pixels (the hue
band of the spot and heat golds, strong and bright), and how far the top
grade's gold (#ebb92a) stays ahead of the most saturated warm pixels.

    python3 tools/visual/grade.py <dir>            # writes <dir>/grade-search.json
    python3 tools/visual/grade.py <dir> --show '{"c":0.1,"s":0.15,"lo":0.02,"hi":0.92}'

The grade in imagery.js (19 Dec 2026) is the one printed by --show above: of
the grades whose gold-like share stays 0 and whose white-label contrast stays at
least 1.6 in every view, it raises saturation most (x1.42 or more) with
contrast up about 13% and brightness within 10% of today's; three finalists
were compared by eye on the five views before choosing.
"""
import itertools
import json
import os
import sys

import numpy as np
from PIL import Image

VIEWS = ['whole', 'bay-bridge', 'baltimore', 'lower-potomac', 'tangier']
GOLD = np.array([0xEB, 0xB9, 0x2A]) / 255   # #ebb92a, the top grade
STANDARD = dict(c=0.0, s=-0.15, lo=0.0, hi=0.92)


def sat_factor(s): return 1 - 1 / (1.001 - s) if s > 0 else -s
def con_factor(c): return 1 / (1 - c) if c > 0 else 1 + c


def paint(raw, c=0.0, s=0.0, lo=0.0, hi=1.0):
    avg = raw.mean(axis=-1, keepdims=True)
    rgb = raw + (avg - raw) * sat_factor(s)
    rgb = (rgb - 0.5) * con_factor(c) + 0.5
    return np.clip(lo + (hi - lo) * rgb, 0, 1)


MAGENTA = paint(np.array([[1.0, 0.0, 1.0]]), **STANDARD)[0]


def load(d, v):
    real = np.asarray(Image.open(os.path.join(d, f'{v}-real.png')).convert('RGB')).astype(np.float64) / 255
    mag = np.asarray(Image.open(os.path.join(d, f'{v}-magenta.png')).convert('RGB')).astype(np.float64) / 255
    mask = np.abs(mag - MAGENTA).max(axis=-1) < 4 / 255
    h = mask.shape[0]
    mask[: int(h * 0.12)] = False      # the top bar
    mask[int(h * 0.74):] = False       # the sign-up, time bar and bottom panel
    # Undo the Standard paint (contrast 0, saturation -0.15, brightness 0 to 0.92);
    # the saturation step keeps the average, so it can be undone pixel by pixel.
    x = real[mask] / 0.92
    avg = x.mean(axis=-1, keepdims=True)
    return np.clip((x - 0.15 * avg) / 0.85, 0, 1), float(mask.mean())


def hsv(rgb):
    mx, mn = rgb.max(-1), rgb.min(-1)
    s = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1e-9), 0)
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    d = np.maximum(mx - mn, 1e-9)
    h = np.where(mx == r, ((g - b) / d) % 6, np.where(mx == g, (b - r) / d + 2, (r - g) / d + 4)) * 60
    return h, s, mx


def lum(rgb):
    lin = np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)
    return lin @ np.array([0.2126, 0.7152, 0.0722])


def metrics(px):
    h, s, v = hsv(px)
    L = lum(px)
    warm = (h >= 30) & (h <= 60)
    return dict(
        mean_l=float(L.mean()), std_l=float(L.std()), mean_s=float(s.mean()), p90_s=float(np.percentile(s, 90)),
        goldlike=float(((h >= 35) & (h <= 55) & (s >= 0.55) & (v >= 0.55)).mean()),
        white_p5=float(np.percentile(1.05 / (L + 0.05), 5)),
        gold_sat_margin=float(hsv(GOLD[None])[1][0] - np.percentile(s[warm], 99)) if warm.any() else 1.0)


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    d = sys.argv[1]
    raws, cover = {}, {}
    for v in VIEWS:
        try:
            raws[v], cover[v] = load(d, v)
        except FileNotFoundError:
            print(f'{v}: no pictures, left out', file=sys.stderr)
    if not raws:
        sys.exit('no pictures found')
    score = lambda g: {v: metrics(paint(r, **g)) for v, r in raws.items()}
    today = score(STANDARD)
    if '--show' in sys.argv:
        g = json.loads(sys.argv[sys.argv.index('--show') + 1])
        m = score(g)
        for v in m:
            t = today[v]
            print(f"{v:14s} saturation x{m[v]['mean_s'] / t['mean_s']:.2f}  contrast x{m[v]['std_l'] / t['std_l']:.2f}  "
                  f"luminance x{m[v]['mean_l'] / t['mean_l']:.2f}  white labels {m[v]['white_p5']:.2f}  "
                  f"gold-like {m[v]['goldlike']:.4f}  gold margin {m[v]['gold_sat_margin']:.2f}")
        return
    rows = []
    for c, s, lo, hi in itertools.product([0, 0.05, 0.1, 0.15, 0.2], [-0.15, -0.05, 0, 0.05, 0.1, 0.15, 0.2], [0, 0.02, 0.04], [0.9, 0.92, 0.95, 1.0]):
        g = dict(c=c, s=s, lo=lo, hi=hi)
        rows.append(dict(g=g, m=score(g)))
    out = os.path.join(d, 'grade-search.json')
    with open(out, 'w') as f:
        json.dump(dict(today=today, rows=rows, cover=cover), f)
    print(f'{len(rows)} grades over {len(raws)} views: {out}')


if __name__ == '__main__':
    main()
