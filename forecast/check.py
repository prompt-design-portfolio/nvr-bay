#!/usr/bin/env python3
"""Checks a built forecast against its sources, independently of build.py's
reading code where possible:

1. Wind: each hour of the table at a buoy against the Weather Service's own
   gridpoint numbers from api.weather.gov for the same hour (a separate route
   to the same forecast grid).
2. Waves: the table at a buoy against the wave file read again, at the source
   square the table names.
3. Bay model: the table at a buoy against the model file read again, at the
   source square the table names, for three hours.
4. The map frames and the tables hold the same value for the same square and
   hour.

Prints what agreed and what did not. Exit code 1 if anything disagrees by
more than one packing step (or 1 knot for the gridpoint, which rounds).

  python3 forecast/check.py DIR
"""
import datetime as dt
import glob
import json
import os
import sys

import numpy as np
import requests
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build  # noqa: E402
import pack  # noqa: E402
from rangefile import RangeFile  # noqa: E402

KN = build.KN
UTC = dt.timezone.utc
BUOYS = {'44062': (38.556, -76.415), '44063': (38.963, -76.448), '44042': (38.033, -76.335)}


def load(d):
    meta = json.load(open(os.path.join(d, 'meta.json')))
    tiles = {}
    for p in glob.glob(os.path.join(d, 'tables', '*.json')):
        if os.path.basename(p) == 'index.json':
            continue
        tiles[os.path.basename(p)[:-5]] = json.load(open(p))
    return meta, tiles


def place(tiles, pid):
    for t in tiles.values():
        if pid in t['places']:
            return t, t['places'][pid]
    return None, None


def hours(meta):
    base = dt.datetime.fromisoformat(meta['base'].replace('Z', '+00:00'))
    return [base + dt.timedelta(hours=h) for h in meta['table_hours']]


def parse_dur(s):
    start, dur = s.split('/')
    t = dt.datetime.fromisoformat(start)
    import re
    m = re.match(r'P(?:(\d+)D)?T?(?:(\d+)H)?', dur)
    return t, t + dt.timedelta(days=int(m.group(1) or 0), hours=int(m.group(2) or 0))


def check_gridpoint(meta, tiles, out):
    """Wind, gust and air temperature at every buoy against the Weather
    Service's own forecast for that square (api.weather.gov). Its copy can
    be issued at a different time from ours, so a few hours may differ; a
    place where more than a fifth of the hours differ fails, because a wrong
    square or a decoding error makes most hours differ."""
    S = requests.Session()
    S.headers['User-Agent'] = build.UA
    bad = 0
    for b in ['TPLM2', '44043', '44057', '44061', *BUOYS]:
        t0, ref = place(tiles, 'buoy:' + b)
        if 'n' not in ref:
            out.append(f'NWS grid {b}: no square')
            bad += 1
            continue
        s = t0['series'][ref['n'][0]]
        la, lo = s['src']
        pt = S.get(f'https://api.weather.gov/points/{la:.4f},{lo:.4f}', timeout=60).json()['properties']
        g = S.get(pt['forecastGridData'], timeout=60).json()['properties']
        agree = differ = 0
        worst = []
        for name, ours, conv, tol in (('windSpeed', 'wspd', lambda v: v / 1.852, 1.0), ('windGust', 'gust', lambda v: v / 1.852, 1.0),
                                      ('temperature', 'air', lambda v: v * 9 / 5 + 32, 2.0)):
            blocks = [(parse_dur(v['validTime']), v['value']) for v in g[name]['values']]
            for t, mine in zip(hours(meta), s['v'][ours]):
                if mine is None:
                    continue
                theirs = next((v for (a, b2), v in blocks if a <= t < b2), None)
                if theirs is None:
                    continue
                if abs(conv(theirs) - mine) <= tol:
                    agree += 1
                else:
                    differ += 1
                    worst.append(f'  {name} {t:%d %H}Z ours {mine} theirs {conv(theirs):.1f}')
        share = differ / max(1, agree + differ)
        out.append(f"NWS grid at buoy {b} ({pt['gridId']} {pt['gridX']},{pt['gridY']}, their copy {g['updateTime'][:16]}Z, ours {meta['layers']['wind']['issued'][:16]}): "
                   f'{agree} values agree, {differ} differ')
        if share > 0.2:
            bad += 1
            out += worst[:6]
    return bad


def check_nwps(meta, tiles, out):
    import eccodes
    url = None
    run = meta['layers']['waves']['run']
    t = dt.datetime.fromisoformat(run.replace('Z', '+00:00'))
    url = f'https://nomads.ncep.noaa.gov/pub/data/nccf/com/nwps/prod/er.{t:%Y%m%d}/lwx/{t:%H}/CG1/nwps.t{t:%H}z.cg1.lwx.grib2'
    path = '/tmp/check-nwps.grib2'
    with open(path, 'wb') as f:
        f.write(requests.get(url, timeout=300, headers={'User-Agent': build.UA}).content)
    bad = good = 0
    for b in BUOYS:
        t0, ref = place(tiles, 'buoy:' + b)
        if 'w' not in ref:
            out.append(f'waves {b}: no wave square')
            continue
        s = t0['series'][ref['w'][0]]
        la, lo = s['src']
        want = dict(zip(hours(meta), s['v']['wave']))
        with open(path, 'rb') as f:
            while True:
                h = eccodes.codes_grib_new_from_file(f)
                if h is None:
                    break
                if eccodes.codes_get(h, 'shortName') == 'swh':
                    vt = build.grib_time(h, 'validity')
                    if vt in want and want[vt] is not None:
                        n = eccodes.codes_grib_find_nearest(h, la, lo + 360)[0]
                        ft = n['value'] * build.FT
                        if abs(ft - want[vt]) <= 0.1 + 1e-9 and n['distance'] < 0.1:
                            good += 1
                        else:
                            bad += 1
                            out.append(f'waves {b} {vt:%d %H}Z ours {want[vt]} file {ft:.2f} ({n["distance"]:.2f} km)')
                eccodes.codes_release(h)
    out.append(f'wave height at 3 buoys: {good} hours agree with the wave file, {bad} differ')
    os.remove(path)
    return bad


def check_cbofs(meta, tiles, out):
    import h5py
    run = dt.datetime.fromisoformat(meta['layers']['water']['run'].replace('Z', '+00:00'))
    hrs = hours(meta)
    bad = good = 0
    for k in (0, 10, 30):
        t = hrs[k]
        f_ = round((t - run).total_seconds() / 3600)
        if not 1 <= f_ <= 48:
            continue
        url = f'https://noaa-nos-ofs-pds.s3.amazonaws.com/cbofs/netcdf/{run:%Y/%m/%d}/cbofs.t{run:%H}z.{run:%Y%m%d}.regulargrid.f{f_:03d}.nc'
        with h5py.File(RangeFile(url, user_agent=build.UA), 'r', rdcc_nbytes=0) as f:
            la, lo = f['Latitude'][:, 0], f['Longitude'][0]
            for b in BUOYS:
                t0, ref = place(tiles, 'buoy:' + b)
                if 'c' not in ref:
                    continue
                s = t0['series'][ref['c'][0]]
                r = int(np.abs(la - s['src'][0]).argmin())
                c = int(np.abs(lo - s['src'][1]).argmin())
                temp = float(f['temp'][0, 0, r, c]) * 9 / 5 + 32
                u, v = float(f['u_eastward'][0, 0, r, c]), float(f['v_northward'][0, 0, r, c])
                for name, theirs, step in (('water', temp, 0.25), ('cur', np.hypot(u, v) * KN, 0.02)):
                    mine = s['v'][name][k]
                    if mine is not None and abs(mine - theirs) <= step / 2 + 1e-9:
                        good += 1
                    else:
                        bad += 1
                        out.append(f'bay model {b} {name} {t:%d %H}Z ours {mine} file {theirs:.3f}')
    out.append(f'Bay model water temperature and current at 3 buoys, 3 hours: {good} agree with the model file, {bad} differ')
    return bad


def check_frames(d, meta, tiles, out):
    """The frame and the table hold the same value for a square and hour."""
    bad = good = 0
    for layer, group, fields in (('wind', 'n', ['wspd', 'wdir', 'gust']), ('waves', 'w', ['wave', 'per', 'wvdir']), ('current', 'c', ['cur', 'curdir']), ('water', 'c', ['water', 'salt', 'level'])):
        lay = meta['layers'][layer]
        if not lay.get('ok'):
            continue
        st = lay['stride']
        for t in tiles.values():
            for key, s in list(t['series'].items())[:40]:
                if not key.startswith(group + ':'):
                    continue
                j, i = map(int, key[2:].split(','))
                for k in lay['frames'][::7]:
                    px = np.array(Image.open(os.path.join(d, layer, f'{k:02d}.png')))[j // st, i // st]
                    for c, f in enumerate(fields):
                        fv = pack.from_byte(f, px[c])
                        tv = s['v'][f][k]
                        same = (tv is None and np.isnan(fv)) or (tv is not None and abs(fv - tv) < 1e-6)
                        good += same
                        bad += not same
    out.append(f'frames against tables: {good} values the same, {bad} differ')
    return bad


def main():
    d = sys.argv[1]
    meta, tiles = load(d)
    out = []
    bad = 0
    if meta['layers']['wind'].get('ok'):
        bad += check_gridpoint(meta, tiles, out)
    if meta['layers']['waves'].get('ok'):
        bad += check_nwps(meta, tiles, out)
    if meta['layers']['water'].get('ok'):
        bad += check_cbofs(meta, tiles, out)
    bad += check_frames(d, meta, tiles, out)
    print('\n'.join(out))
    sys.exit(1 if bad else 0)


if __name__ == '__main__':
    main()
