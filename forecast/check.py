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
   hour, and so do the water squares' tables (fc/water/), which also agree
   with the spot and buoy tables wherever both hold the same square.
5. Sky cover: the table at each buoy against the gridpoint's skyCover for the
   same hour, like the wind. For wind and sky alike only the hours from our
   main issue are graded; the hours a layer lists in `earlier` are reported
   apart as information ("updated since that issue"). When api.weather.gov's
   copy (its updateTime) is newer than our build (meta "made" and the
   layer's issue time), the Weather Service has updated its forecast since:
   hours that changed are counted as "updated by the Weather Service since
   this build", with its update time, and do not fail the check; when it is
   not newer, a change is a real difference ("differ") and is graded. The 12-hour chance of rain is not checked this
   way: the gridpoint's probabilityOfPrecipitation comes in periods of its
   own length (an hour to several days, checked 19 Dec 2026), not the
   national grid's 12-hour periods, so the two cannot be set side by side.

Prints what agreed and what did not. Exit code 1 if anything disagrees by
more than one packing step (or 1 knot for the gridpoint, which rounds).

  python3 forecast/check.py DIR [--group va]

The buoys come from the group's stations (config/groups/, Maryland's from
config/stations.json). The group file's forecast.check_wind_buoys and
forecast.check_buoys name them for the wind check and for the wave and Bay
model checks; without them, every NDBC buoy with a position for the wind
check and every one of those that measures waves for the others.
"""
import argparse
import datetime as dt
import glob
import json
import os
import sys
import tempfile

import numpy as np
import requests
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build  # noqa: E402
import groups  # noqa: E402
import pack  # noqa: E402
from rangefile import RangeFile  # noqa: E402

KN = build.KN
UTC = dt.timezone.utc


def buoys_for(root, gid):
    """(wind check buoys, wave and Bay model check buoys, wave office) for a
    group, from its stations and its group file."""
    g = groups.load_group(root, gid)
    seen, wind, waves = set(), [], []
    for r in g['config']['regions']:
        for s in r['stations']:
            if s.get('source') == 'ndbc' and s.get('lat') is not None and s['id'] not in seen:
                seen.add(s['id'])
                wind.append(s['id'])
                if 'waves' in s.get('products', []):
                    waves.append(s['id'])
    fc = g['group'].get('forecast', {})
    wind = fc.get('check_wind_buoys', wind)
    model = fc.get('check_buoys', waves)
    unknown = [b for b in wind + model if b not in seen]
    if unknown:
        raise ValueError(f'forecast.check_wind_buoys or check_buoys names {unknown}, which are not positioned NDBC buoys of group {gid}')
    return wind, model, fc.get('nwps_office', 'lwx')


def load(d):
    meta = json.load(open(os.path.join(d, 'meta.json')))
    tiles = {}
    for p in glob.glob(os.path.join(d, 'tables', '*.json')):
        if os.path.basename(p) == 'index.json':
            continue
        tiles[os.path.basename(p)[:-5]] = json.load(open(p))
    return meta, tiles


def load_water(d):
    water = {}
    for p in glob.glob(os.path.join(d, 'water', '*.json')):
        if os.path.basename(p) != 'index.json':
            water[os.path.basename(p)[:-5]] = json.load(open(p))
    return water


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


def compare(meta, s, g, fields, earlier):
    """Our hours at one square against the gridpoint's for the same hours.
    Hours that came from our main issue are graded; hours in `earlier`
    (the layer's own list of hours from an earlier issue, the days 4-7 file
    among them) are counted apart, as information only: the Weather Service
    has updated those hours since that issue. Returns (agree, other, hours)
    for the main issue and for the earlier hours, where `other` counts the
    hours outside the tolerance and `hours` lists them as (field, time,
    ours, theirs, earlier issue time or None)."""
    main, early = [0, 0, []], [0, 0, []]
    for name, ours, conv, tol in fields:
        if name not in g:
            continue
        blocks = [(parse_dur(v['validTime']), v['value']) for v in g[name]['values']]
        for t, mine in zip(hours(meta), s['v'][ours]):
            if mine is None:
                continue
            theirs = next((v for (a, b2), v in blocks if a <= t < b2), None)
            if theirs is None:
                continue
            e = earlier.get(build.iso(t))
            r = early if e else main
            if abs(conv(theirs) - mine) <= tol:
                r[0] += 1
            else:
                r[1] += 1
                r[2].append((name, t, mine, conv(theirs), e))
    return main, early


def when(s):
    """A time from the files or the API ('...Z' or '...+00:00') as UTC."""
    return dt.datetime.fromisoformat(s.replace('Z', '+00:00')).astimezone(UTC)


def short(s):
    """A time as 'YYYY-MM-DDTHH:MMZ' for the check's lines."""
    return when(s).strftime('%Y-%m-%dT%H:%MZ')


def api_is_newer(meta, layer, g):
    """True when the API copy (its updateTime) is newer than our build: later
    than both the build's "made" time and the layer's issue time. The
    Weather Service then updated the forecast after we built it, so an hour
    that changed is an update, not a disagreement."""
    ours = [when(x) for x in (meta.get('made'), layer.get('issued')) if x]
    return bool(g.get('updateTime')) and bool(ours) and when(g['updateTime']) > max(ours)


def grid_lines(label, where, layer, newer, g, main, early, agreed):
    """The line for one buoy and its detail lines: (line, graded lines that
    fail, information lines, fails). Main-issue hours that changed fail (more
    than a fifth) only when the API copy is not newer than our build."""
    agree, other, worst = main
    ea, eo, eworst = early
    if newer:
        head = (f"{label} ({where}ours issued {short(layer['issued'])}): {agree} {agreed}, "
                f"{other} updated by the Weather Service since this build (its update {short(g['updateTime'])})")
    else:
        head = (f"{label} ({where}their copy {short(g['updateTime'])}, ours issued {short(layer['issued'])}): "
                f'{agree} {agreed}, {other} differ')
    head += f'; earlier issue hours (not graded): {ea} agree, {eo} updated since that issue'
    fails = not newer and other / max(1, agree + other) > 0.2
    graded = [f'  {n} {t:%d %H}Z ours {m} theirs {v:.1f}' for n, t, m, v, _ in worst[:6]] if fails else []
    info = [f'  (updated since) {n} {t:%d %H}Z' for n, t, m, v, _ in worst[:3]] if newer else []
    info += [f'  (updated since) {n} {t:%d %H}Z (ours issued {short(e)})' for n, t, m, v, e in eworst[:3]]
    return head, graded, info, fails


def check_gridpoint(meta, tiles, out, wind_buoys):
    """Wind, gust, air temperature and sky cover at every buoy against the
    Weather Service's own forecast for that square (api.weather.gov). Only
    the hours from our main issue are graded: a place where more than a
    fifth of them differ fails, because a wrong square or a decoding error
    makes most hours differ. When the API copy (its updateTime) is newer
    than our build (meta "made" and the layer's issue time), the Weather
    Service has updated the forecast since: hours that changed are counted
    as "updated by the Weather Service since this build", with its update
    time, and do not fail the check. Hours a layer lists in `earlier` came
    from an earlier issue (the hours before the newest file starts, and
    days 4-7 from their own file); they are counted apart as updated since
    that issue and never fail the check."""
    S = requests.Session()
    S.headers['User-Agent'] = build.UA
    bad = 0
    sky_ok = meta['layers'].get('sky', {}).get('ok')
    for b in wind_buoys:
        t0, ref = place(tiles, 'buoy:' + b)
        if ref is None or 'n' not in ref:
            out.append(f'NWS grid {b}: no square')
            bad += 1
            continue
        s = t0['series'][ref['n'][0]]
        la, lo = s['src']
        pt = S.get(f'https://api.weather.gov/points/{la:.4f},{lo:.4f}', timeout=60).json()['properties']
        g = S.get(pt['forecastGridData'], timeout=60).json()['properties']
        wind = meta['layers']['wind']
        main, early = compare(
            meta, s, g, (('windSpeed', 'wspd', lambda v: v / 1.852, 1.0), ('windGust', 'gust', lambda v: v / 1.852, 1.0),
                         ('temperature', 'air', lambda v: v * 9 / 5 + 32, 2.0)), wind.get('earlier') or {})
        head, graded, info, fails = grid_lines(f'NWS grid at buoy {b}', f"{pt['gridId']} {pt['gridX']},{pt['gridY']}, ",
                                               wind, api_is_newer(meta, wind, g), g, main, early, 'values agree')
        out += [head] + graded + info
        bad += fails
        if sky_ok and 'sky' in s['v'] and 'skyCover' in g:
            # Sky cover, on its own lines: its own issue time.
            sky = meta['layers']['sky']
            main, early = compare(meta, s, g, (('skyCover', 'sky', lambda v: v, 5),), sky.get('earlier') or {})
            head, graded, info, fails = grid_lines(f'NWS grid sky cover at buoy {b}', '', sky, api_is_newer(meta, sky, g),
                                                   g, main, early, 'hours agree within 5%')
            out += [head] + graded + info
            bad += fails
    return bad


def check_nwps(meta, tiles, out, buoys, office='lwx'):
    import eccodes
    url = None
    run = meta['layers']['waves']['run']
    t = dt.datetime.fromisoformat(run.replace('Z', '+00:00'))
    url = f'https://nomads.ncep.noaa.gov/pub/data/nccf/com/nwps/prod/er.{t:%Y%m%d}/{office}/{t:%H}/CG1/nwps.t{t:%H}z.cg1.{office}.grib2'
    # Its own file: Maryland's and Virginia's checks run at the same time.
    path = os.path.join(tempfile.gettempdir(), f'check-nwps-{office}-{os.getpid()}.grib2')
    with open(path, 'wb') as f:
        f.write(requests.get(url, timeout=300, headers={'User-Agent': build.UA}).content)
    bad = good = 0
    for b in buoys:
        t0, ref = place(tiles, 'buoy:' + b)
        if ref is None or 'w' not in ref:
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
    out.append(f'wave height at {len(buoys)} buoys: {good} hours agree with the wave file, {bad} differ')
    os.remove(path)
    return bad


def check_cbofs(meta, tiles, out, buoys):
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
            for b in buoys:
                t0, ref = place(tiles, 'buoy:' + b)
                if ref is None or 'c' not in ref:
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
    out.append(f'Bay model water temperature and current at {len(buoys)} buoys, 3 hours: {good} agree with the model file, {bad} differ')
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
    # The water squares' tables: against the frames, and against the spot and
    # buoy tables wherever both hold the same square.
    water = load_water(d)
    if (meta.get('water') or {}).get('ok') and not water:
        out.append('water squares: meta.json names them but none were found')
        return bad + 1
    wg = wb = sg = sb = 0
    for layer, group, fields in (('wind', 'n', ['wspd', 'wdir', 'gust']), ('waves', 'w', ['wave', 'per', 'wvdir']), ('current', 'c', ['cur', 'curdir']), ('water', 'c', ['water', 'salt', 'level'])):
        lay = meta['layers'][layer]
        if not lay.get('ok'):
            continue
        st = lay['stride']
        for key in sorted(water)[::5]:
            for cell, s in list(water[key][group].items())[:20]:
                j, i = map(int, cell.split(','))
                for k in lay['frames'][::7]:
                    px = np.array(Image.open(os.path.join(d, layer, f'{k:02d}.png')))[j // st, i // st]
                    for c, f in enumerate(fields):
                        fv = pack.from_byte(f, px[c])
                        tv = s['v'][f][k]
                        same = (tv is None and np.isnan(fv)) or (tv is not None and abs(fv - tv) < 1e-6)
                        wg += same
                        wb += not same
    by_cell = {(g, c): s for t in water.values() for g in ('n', 'w', 'c') for c, s in t[g].items()}
    for t in tiles.values():
        for key, s in t['series'].items():
            w = by_cell.get((key[0], key[2:]))
            if w is None:
                continue
            same = w['v'] == s['v'] and w.get('pop12') == s.get('pop12')
            sg += same
            sb += not same
    out.append(f'frames against water squares: {wg} values the same, {wb} differ; '
               f'water squares against spot and buoy tables: {sg} squares the same, {sb} differ')
    return bad + wb + sb


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('dir')
    ap.add_argument('--group', default='md')
    a = ap.parse_args()
    d = a.dir
    wind_buoys, model_buoys, office = buoys_for(build.ROOT, a.group)
    meta, tiles = load(d)
    out = []
    bad = 0
    if meta['layers']['wind'].get('ok'):
        bad += check_gridpoint(meta, tiles, out, wind_buoys)
    if meta['layers']['waves'].get('ok'):
        bad += check_nwps(meta, tiles, out, model_buoys, office)
    if meta['layers']['water'].get('ok'):
        bad += check_cbofs(meta, tiles, out, model_buoys)
    bad += check_frames(d, meta, tiles, out)
    print('\n'.join(out))
    sys.exit(1 if bad else 0)


if __name__ == '__main__':
    main()
