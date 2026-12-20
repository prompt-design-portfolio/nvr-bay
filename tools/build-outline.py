#!/usr/bin/env python3
"""The dim outline of the Bay's water shown while the Hot Map first loads.

One small picture per group, beside its water fill: water-outline.png for
Maryland, water-outline-<group>.png for another group (from
water-fill-<group>.png). It is all the water the map draws: the navy fill
(water outside the fine charts, value 1 of the fill) and the water mask
(water.png, the same water the heat and the forecast colour are clipped to).

It is drawn on the fill's own grid (the map's Web Mercator projection), a
quarter of the fill's size each way, so it has the fill's corners
(WATER_FILL.coordinates in water.js) and the page places it with no new
numbers. A pixel is water when at least half of the fill pixels it covers are.
Saved as a 1-bit palette picture: see-through, or navy #173a59.

Made only from files already in the repository; reads nothing from the web.
Rebuild it after tools/build-water-mask.mjs, and bump the service worker's
SHELL (site/map/sw.js) so returning visitors get the new picture.

  python3 tools/build-outline.py          writes the pictures, prints their sizes
  python3 tools/build-outline.py --check  fails if a picture is missing or out of date
"""
import json, math, os, re, sys, io
import numpy as np
from PIL import Image

REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
SCALE = 4
NAVY = (23, 58, 89)


def num_list(s):
    return [float(x) for x in re.findall(r'-?\d+(?:\.\d+)?', s)]


def read_js(path):
    s = open(path).read()
    w = re.search(r"WATER = \{ src: '([^']+)', lon0: (\S+), lon1: (\S+), lat0: (\S+), lat1: (\S+) \}", s)
    f = re.search(r"WATER_FILL = \{ src: '([^']+)', coordinates: (\[\[.*?\]\]) \}", s)
    if not w or not f: sys.exit(f'{path}: no WATER or WATER_FILL')
    c = num_list(f.group(2))
    return ({'src': w.group(1), 'lon0': float(w.group(2)), 'lon1': float(w.group(3)), 'lat0': float(w.group(4)), 'lat1': float(w.group(5).rstrip(','))},
            {'src': f.group(1), 'lon0': c[0], 'lat1': c[1], 'lon1': c[2], 'lat0': c[5]})


def groups():
    out = []
    for f in sorted(os.listdir(os.path.join(REPO, 'config/groups'))):
        if not f.endswith('.json'): continue
        g = json.load(open(os.path.join(REPO, 'config/groups', f)))
        fl = g.get('files', {})
        if not fl.get('water') or not fl.get('water_fill'): continue
        fill = os.path.join(REPO, 'site', fl['water_fill'])
        js = os.path.join(REPO, 'site', fl['water']).replace('.png', '.js')
        if not (os.path.exists(fill) and os.path.exists(js)): continue
        out.append({'id': g['id'], 'fill': fill, 'js': js, 'mask': os.path.join(REPO, 'site', fl['water']),
                    'out': os.path.join(os.path.dirname(fill), os.path.basename(fill).replace('water-fill', 'water-outline'))})
    return out


def merc_y(lat):
    return math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))


def outline(g):
    W, F = read_js(g['js'])
    fill = np.array(Image.open(g['fill']))
    h, w = fill.shape
    mask = np.array(Image.open(g['mask']).convert('L')) > 0
    mh, mw = mask.shape
    # Each fill pixel's centre in longitude and latitude (rows are linear in
    # Mercator y, as MapLibre draws an image between its corners).
    lon = F['lon0'] + (np.arange(w) + 0.5) / w * (F['lon1'] - F['lon0'])
    y0, y1 = merc_y(F['lat1']), merc_y(F['lat0'])
    lat = np.degrees(2 * np.arctan(np.exp(y0 + (np.arange(h) + 0.5) / h * (y1 - y0))) - math.pi / 2)
    mx = np.floor((lon - W['lon0']) / (W['lon1'] - W['lon0']) * mw).astype(int)
    my = np.floor((W['lat1'] - lat) / (W['lat1'] - W['lat0']) * mh).astype(int)
    okx, oky = (mx >= 0) & (mx < mw), (my >= 0) & (my < mh)
    wet = np.zeros((h, w), bool)
    sub = mask[np.clip(my, 0, mh - 1)][:, np.clip(mx, 0, mw - 1)]
    wet[np.ix_(oky, okx)] = sub[np.ix_(oky, okx)]
    water = (fill == 1) | wet
    # A quarter each way: water where at least half of the pixels are.
    oh, ow = math.ceil(h / SCALE), math.ceil(w / SCALE)
    pad = np.zeros((oh * SCALE, ow * SCALE), np.uint8); pad[:h, :w] = water
    share = pad.reshape(oh, SCALE, ow, SCALE).mean(axis=(1, 3))
    px = (share >= 0.5).astype(np.uint8)
    im = Image.fromarray(px, 'P'); im.putpalette([0, 0, 0, *NAVY])
    buf = io.BytesIO(); im.save(buf, 'PNG', bits=1, transparency=0, optimize=True)
    return buf.getvalue(), (ow, oh), float(px.mean())


def main():
    check = '--check' in sys.argv
    bad = []
    for g in groups():
        data, size, share = outline(g)
        rel = os.path.relpath(g['out'], REPO)
        if check:
            if not os.path.exists(g['out']) or open(g['out'], 'rb').read() != data: bad.append(rel)
            continue
        open(g['out'], 'wb').write(data)
        print(f"{g['id']}: wrote {rel}, {size[0]}x{size[1]}, {len(data) / 1e3:.1f} KB, {share * 100:.0f}% water")
    if check:
        if bad: sys.exit('out of date, run python3 tools/build-outline.py: ' + ', '.join(bad))
        print('outline pictures are up to date')
    else:
        print('Bump SHELL in site/map/sw.js so returning visitors get the new pictures.')


if __name__ == '__main__':
    main()
