#!/usr/bin/env python3
"""The Hot Map's forecast files.

Reads three official forecasts and packs them, for one group's part of the
Bay (config/groups/: Maryland and the tidal Potomac unless --group names
another), into small files a phone can animate and tables for each spot and
buoy. No AI anywhere: every value written is the value the source gave, in
the source's own square of water, converted to knots, feet or degrees F.

  NWS National Digital Forecast Database (NDFD): wind, gust, direction, air
    temperature. The Weather Service's own forecast grid, 2.5 km.
  NWS Nearshore Wave Prediction System (NWPS), Sterling VA office: wave
    height, period and direction, about 2 km.
  NOAA Chesapeake Bay Operational Forecast System (CBOFS): surface current,
    water temperature, salinity and water level, about 550 m.

Each square of our 0.01 degree grid takes the value of the source square
nearest its centre (no smoothing, no averaging), so a number shown is always
one the source gave. A source that fails is marked "not available" with the
reason; nothing is filled in.

  python3 forecast/build.py --out site/map/fc           (the job)
  python3 forecast/build.py --out DIR --now 2026-12-13T21:35:00Z
  python3 forecast/build.py --group va                 (Virginia, to its own files)

With no --group (or --group md) the grid, sources and files are exactly
Maryland's as before. Another group takes its grid and wave office from its
file, and its places, stations and output folder from its group; a group
with a Bay mouth line keeps only the Bay (forecast/baymask.py).
"""
import argparse
import datetime as dt
import json
import math
import os
import re
import sys
import tempfile
import time

import numpy as np
import requests
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from rangefile import RangeFile  # noqa: E402
import baymask  # noqa: E402
import groups  # noqa: E402
import pack  # noqa: E402

UA = 'NVR-Bay-Report (https://github.com/prompt-design-portfolio/nvr-bay)'
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KN, FT = 1.943844, 3.280840
UTC = dt.timezone.utc

# Our grid: cell centres every 0.01 degree, north row first. Maryland's,
# unless set_grid() is given another group's (--group).
MD_GRID = dict(lat1=39.64, lat0=37.84, lon0=-77.45, lon1=-75.70, step=0.01)
MD_COSLAT = 38.7  # Maryland's fixed latitude for east-west distances, as always


def set_grid(grid, coslat_deg):
    global GRID, NY, NX, LATS, LONS, TLAT, TLON, COSLAT
    GRID = dict(grid)
    NY, NX, LATS, LONS = baymask.grid_axes(GRID)
    TLAT, TLON = np.meshgrid(LATS, LONS, indexing='ij')
    COSLAT = math.cos(math.radians(coslat_deg))


set_grid(MD_GRID, MD_COSLAT)

# Wave offices whose NWPS runs we can read, by the id in a group's file.
NWPS_OFFICE = {'lwx': 'Sterling VA', 'akq': 'Wakefield VA'}

PAST = 2   # hours before this hour
FRAMES = 48                      # hourly frames for the map
TABLE = list(range(48)) + list(range(48, 72, 3)) + list(range(72, 169, 6))  # hours for the tables
TILE = 0.2                       # table files cover 0.2 x 0.2 degree

S = requests.Session()
S.headers['User-Agent'] = UA


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def get(url, **kw):
    for attempt in range(3):
        try:
            r = S.get(url, timeout=kw.pop('timeout', 120), **kw)
            if r.status_code == 404:
                return r
            r.raise_for_status()
            return r
        except requests.RequestException as e:
            if attempt == 2:
                raise
            log('retry', url, e)
            time.sleep(5 * (attempt + 1))


def iso(t):
    return t.astimezone(UTC).strftime('%Y-%m-%dT%H:%M:%SZ')


def miles(la1, lo1, la2, lo2):
    r = 3958.8
    p1, p2 = math.radians(la1), math.radians(la2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lo2 - lo1) / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


# ---------------------------------------------------------------- mapping
def nearest_map(src_lat, src_lon, valid=None):
    """For each of our cells, the index of the nearest source point (flat
    index into the source arrays), and that point's lat and lon. Source
    points far outside our box are ignored. `valid` (same shape as the
    source) limits the choice to points that carry values."""
    slat, slon = np.asarray(src_lat).ravel(), np.asarray(src_lon).ravel()
    slon = np.where(slon > 180, slon - 360, slon)
    keep = (slat > GRID['lat0'] - 0.3) & (slat < GRID['lat1'] + 0.3) & (slon > GRID['lon0'] - 0.3) & (slon < GRID['lon1'] + 0.3)
    if valid is not None:
        keep &= np.asarray(valid).ravel()
    idx = np.nonzero(keep)[0]
    pla, plo = slat[idx], slon[idx]
    coslat = COSLAT
    tla, tlo = TLAT.ravel(), TLON.ravel()
    best = np.empty(tla.size, dtype=np.int64)
    dist = np.empty(tla.size)
    for a in range(0, tla.size, 2000):
        dy = tla[a:a + 2000, None] - pla[None, :]
        dx = (tlo[a:a + 2000, None] - plo[None, :]) * coslat
        d = dx * dx + dy * dy
        k = d.argmin(1)
        best[a:a + 2000] = idx[k]
        dist[a:a + 2000] = np.sqrt(d[np.arange(k.size), k]) * 69.05  # miles
    return best.reshape(NY, NX), dist.reshape(NY, NX), slat, slon


# ---------------------------------------------------------------- NDFD
NDFD = {'wspd': ('YCUZ98', 'YCUZ97'), 'wdir': ('YBUZ98', 'YBUZ97'), 'wgust': ('YWUZ98', 'YWUZ97'), 'temp': ('YEUZ98', 'YEUZ97')}


def ndfd_key(elem, header, now):
    """The newest file for an element and header, today or yesterday (UTC)."""
    for back in (0, 1):
        d = (now - dt.timedelta(days=back)).strftime('%Y/%m/%d')
        r = get(f'https://noaa-ndfd-pds.s3.amazonaws.com/?list-type=2&prefix=wmo/{elem}/{d}/{header}&max-keys=1000')
        keys = re.findall(r'<Key>([^<]+)</Key>', r.text)
        keys = [k for k in keys if k.rsplit('_', 1)[-1] <= now.strftime('%Y%m%d%H%M')]
        if keys:
            return sorted(keys, key=lambda k: k.rsplit('_', 1)[-1])[-1]
    return None


def grib_messages(path):
    import eccodes
    with open(path, 'rb') as f:
        while True:
            h = eccodes.codes_grib_new_from_file(f)
            if h is None:
                return
            try:
                yield h
            finally:
                eccodes.codes_release(h)


def unscan_rows(v, ni, nj):
    """Values stored with every other row reversed, put back in map order."""
    g = np.asarray(v).reshape(nj, ni).copy()
    g[1::2] = g[1::2, ::-1]
    return g.ravel()


def grib_values(h):
    import eccodes
    v = eccodes.codes_get_values(h).astype(np.float64)
    # Some grids (the national forecast grid among them) store every other
    # row in reverse ("alternative row scanning"). The values come back in
    # that stored order, while the latitude and longitude arrays come back in
    # map order, so the reversed rows are turned round to match.
    if eccodes.codes_get(h, 'alternativeRowScanning') == 1:
        ni, nj = eccodes.codes_get(h, 'Ni'), eccodes.codes_get(h, 'Nj')
        if eccodes.codes_get(h, 'jPointsAreConsecutive') == 1:
            raise RuntimeError('column-ordered grid with alternative row scanning is not handled')
        v = unscan_rows(v, ni, nj)
    miss = eccodes.codes_get(h, 'missingValue')
    v[v == miss] = np.nan
    v[np.abs(v) > 1e19] = np.nan
    return v


def grib_time(h, key):
    import eccodes
    d, t = str(eccodes.codes_get(h, key + 'Date')), int(eccodes.codes_get(h, key + 'Time'))
    return dt.datetime(int(d[:4]), int(d[4:6]), int(d[6:]), t // 100, t % 100, tzinfo=UTC)


def read_ndfd(now, tmp):
    """{elem: [(valid time, values on our grid)]}, the issue time, the
    source square each of our cells uses."""
    import eccodes
    out, issued, mapping = {}, None, None
    for elem, headers in NDFD.items():
        msgs = []
        keys = []
        for header in headers:
            key = ndfd_key(elem, header, now)
            if not key:
                raise RuntimeError(f'no {elem} file ({header}) found')
            keys.append(key)
        # An earlier copy of the days 1-3 file covers the hours just before
        # the newest one starts, so a buoy's latest reading has a forecast
        # hour to stand beside. Each hour keeps the issue time it came from.
        early = ndfd_key(elem, headers[0], now - dt.timedelta(hours=3))
        if early and early not in keys:
            keys.append(early)
        for key in keys:
            part = []
            path = os.path.join(tmp, key.replace('/', '_'))
            with open(path, 'wb') as f:
                f.write(get('https://noaa-ndfd-pds.s3.amazonaws.com/' + key, timeout=300).content)
            for h in grib_messages(path):
                if mapping is None:
                    la = eccodes.codes_get_array(h, 'latitudes')
                    lo = eccodes.codes_get_array(h, 'longitudes')
                    mapping = nearest_map(la, lo)
                ref = grib_time(h, 'data')
                if key != early:
                    issued = ref if issued is None or ref > issued else issued
                valid = grib_time(h, 'validity')
                part.append((valid, grib_values(h)[mapping[0]], ref))
            os.remove(path)
            msgs += part
        # For each hour, the newest issue that gives it.
        best = {}
        for m in msgs:
            if m[0] not in best or m[2] > best[m[0]][2]:
                best[m[0]] = m
        out[elem] = sorted(best.values(), key=lambda m: m[0])
    return out, issued, mapping


def held(msgs, t):
    """The NDFD value for hour t, only if the file gives a value for exactly
    that time. The national grid holds values hourly for about the first day
    and a half, then every 3 hours, then every 6 hours from day 4; the hours
    in between stay empty here rather than being filled in."""
    for m in msgs:
        if m[0] == t:
            return m
    return None


# ---------------------------------------------------------------- NWPS
def nwps_url(now, office='lwx'):
    base = 'https://nomads.ncep.noaa.gov/pub/data/nccf/com/nwps/prod'
    for back in (0, 1):
        d = (now - dt.timedelta(days=back)).strftime('%Y%m%d')
        r = get(f'{base}/er.{d}/{office}/', headers={'Connection': 'close'})
        if r.status_code != 200:
            continue
        cycles = sorted(set(re.findall(r'href="(\d\d)/"', r.text)), reverse=True)
        for c in cycles:
            t = dt.datetime.strptime(d + c, '%Y%m%d%H').replace(tzinfo=UTC)
            if t > now:
                continue
            url = f'{base}/er.{d}/{office}/{c}/CG1/nwps.t{c}z.cg1.{office}.grib2'
            h = S.head(url, timeout=60)
            if h.status_code == 200 and int(h.headers.get('Content-Length', 0)) > 1_000_000:
                return url, t
    return None, None


def read_nwps(now, tmp, office='lwx'):
    import eccodes
    url, run = nwps_url(now, office)
    if not url:
        raise RuntimeError(f'no NWPS run found for the {NWPS_OFFICE[office].split()[0]} office')
    path = os.path.join(tmp, 'nwps.grib2')
    with open(path, 'wb') as f:
        f.write(get(url, timeout=300).content)
    fields, mapping = {'swh': {}, 'perpw': {}, 'dirpw': {}}, None
    for h in grib_messages(path):
        sn = eccodes.codes_get(h, 'shortName')
        if sn not in fields:
            continue
        v = grib_values(h)
        if mapping is None:
            la = eccodes.codes_get_array(h, 'latitudes')
            lo = eccodes.codes_get_array(h, 'longitudes')
            mapping = nearest_map(la, lo, valid=~np.isnan(v))
            mapping = mapping + (la, lo)
        fields[sn][grib_time(h, 'validity')] = v[mapping[0]]
    os.remove(path)
    # Cells whose nearest wave square is more than 1.5 miles away are land
    # or water the model does not cover: no value there.
    far = mapping[1] > 1.5
    for sn in fields:
        for t in fields[sn]:
            fields[sn][t][far] = np.nan
    return fields, run, url, mapping


# ---------------------------------------------------------------- CBOFS
def cbofs_run(now):
    base = 'https://noaa-nos-ofs-pds.s3.amazonaws.com/cbofs/netcdf'
    t = now.replace(minute=0, second=0, microsecond=0)
    t -= dt.timedelta(hours=t.hour % 6)
    for _ in range(6):
        d, c = t.strftime('%Y/%m/%d'), t.strftime('%H')
        last = f'{base}/{d}/cbofs.t{c}z.{t:%Y%m%d}.regulargrid.f048.nc'
        if S.head(last, timeout=60).status_code == 200:
            return t, lambda k, d=d, c=c, t=t: f'{base}/{d}/cbofs.t{c}z.{t:%Y%m%d}.regulargrid.f{k:03d}.nc'
        t -= dt.timedelta(hours=6)
    return None, None


def read_cbofs(now, hours):
    """{hour: dict of fields on our grid} for the hours the run covers."""
    import h5py
    run, name = cbofs_run(now)
    if not run:
        raise RuntimeError('no complete CBOFS run found in the last 36 hours')
    out, mapping, fetched = {}, None, 0
    for t in hours:
        k = round((t - run).total_seconds() / 3600)
        if not 1 <= k <= 48:
            continue
        rf = RangeFile(name(k), session=S, user_agent=UA)
        with h5py.File(rf, 'r', rdcc_nbytes=0) as f:
            if mapping is None:
                la, lo, mask = f['Latitude'][:], f['Longitude'][:], f['mask'][:]
                rows = np.nonzero((la[:, 0] > GRID['lat0'] - 0.1) & (la[:, 0] < GRID['lat1'] + 0.1))[0]
                cols = np.nonzero((lo[0] > GRID['lon0'] - 0.1) & (lo[0] < GRID['lon1'] + 0.1))[0]
                r0, r1, c0, c1 = rows.min(), rows.max() + 1, cols.min(), cols.max() + 1
                sla, slo, smask = la[r0:r1, c0:c1], lo[r0:r1, c0:c1], mask[r0:r1, c0:c1] > 0
                idx, dist, _, _ = nearest_map(sla, slo, valid=smask)
                far = dist > 0.6  # land, or water the model does not cover
                mapping = (idx, dist, sla.ravel(), slo.ravel(), (r0, r1, c0, c1), far)
            r0, r1, c0, c1 = mapping[4]
            g = {}
            for key, var in (('u', 'u_eastward'), ('v', 'v_northward'), ('temp', 'temp'), ('salt', 'salt')):
                g[key] = f[var][0, 0, r0:r1, c0:c1].astype(np.float64).ravel()
            g['level'] = f['zetatomllw'][0, r0:r1, c0:c1].astype(np.float64).ravel()
        fetched += rf.fetched
        cell = {}
        for key, arr in g.items():
            arr = np.where(np.abs(arr) > 1e10, np.nan, arr)
            v = arr[mapping[0]]
            v[mapping[5]] = np.nan
            cell[key] = v
        out[t] = cell
    log(f'CBOFS {iso(run)}: {len(out)} hours, {fetched / 1e6:.0f} MB read')
    return out, run, mapping


# ---------------------------------------------------------------- main
def direction_from_uv(u, v):
    """Direction the current flows toward, degrees from north."""
    return (np.degrees(np.arctan2(u, v)) + 360) % 360


MODEL_FIELDS = ('wave', 'cur', 'water')  # a value here means the wave or Bay model has water


def apply_keep(W, keep, atl):
    """A group's Bay-only mask (forecast/baymask.py): leave every layer empty
    on Atlantic water, and on the Atlantic side wherever the wave or Bay
    model gives a value this run. Every other value is untouched. Returns
    the cells left empty."""
    shape = keep.shape
    has = np.zeros(shape, dtype=bool)
    for row in W.values():
        for f in MODEL_FIELDS:
            v = row.get(f)
            if isinstance(v, np.ndarray) and v.shape == shape:
                has |= np.isfinite(v)
    empty = baymask.empty_cells(keep, atl, has)
    for row in W.values():
        for v in row.values():
            if isinstance(v, np.ndarray) and v.shape == shape:
                v[empty] = np.nan
    return empty


def setup_group(gid):
    """The grid, wave office, Bay-only mask and default files for a group.
    Maryland ("md") is exactly as before: its fixed grid and latitude, the
    Sterling wave run, no mask, site/map/places.json and config/stations.json."""
    if gid == 'md':
        set_grid(MD_GRID, MD_COSLAT)
        return dict(office='lwx', keep=None, out=os.path.join(ROOT, 'site', 'map', 'fc'),
                    places=os.path.join(ROOT, 'site', 'map', 'places.json'), stations=None)
    g = groups.load_group(ROOT, gid)
    group, fc = g['group'], g['group']['forecast']
    grid = fc['grid']
    set_grid(grid, (grid['lat0'] + grid['lat1']) / 2)
    office = fc.get('nwps_office', 'lwx')
    if office not in NWPS_OFFICE:
        raise ValueError(f'Group {gid} names wave office "{office}", which build.py cannot read.')
    line = group.get('map', {}).get('bay_mouth_line')
    keep = baymask.load(gid, GRID, line) if line else None
    paths = groups.out_paths(ROOT, group)
    return dict(office=office, keep=keep, out=paths['forecast'], places=paths['places'], stations=g['config'])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--group', default='md', help='a group in config/groups/ (default md, Maryland, exactly as before)')
    ap.add_argument('--out', help="default: the group's forecast folder (Maryland: site/map/fc)")
    ap.add_argument('--now')
    ap.add_argument('--run', help="the update's id, e.g. 2026-12-14T19:45, from src/run.mjs")
    ap.add_argument('--places', help="default: the group's places file (Maryland: site/map/places.json)")
    ap.add_argument('--stations', help="default: the group's stations (Maryland: config/stations.json)")
    a = ap.parse_args()
    G = setup_group(a.group)
    a.out = a.out or G['out']
    a.places = a.places or G['places']
    if a.stations:
        stations = json.load(open(a.stations))
    elif G['stations'] is not None:
        stations = G['stations']
    else:
        stations = json.load(open(os.path.join(ROOT, 'config', 'stations.json')))
    now = dt.datetime.fromisoformat(a.now.replace('Z', '+00:00')) if a.now else dt.datetime.now(UTC)
    # Frames run from PAST hours before this hour (so the buoys' latest
    # readings have a forecast hour beside them) to 48 hours ahead.
    hour = now.replace(minute=0, second=0, microsecond=0)
    base = hour - dt.timedelta(hours=PAST)
    frame_t = [base + dt.timedelta(hours=k) for k in range(PAST + FRAMES)]
    table_t = [base + dt.timedelta(hours=k) for k in range(PAST)] + [hour + dt.timedelta(hours=k) for k in TABLE]
    layers, notes = {}, []
    W = {}  # what each layer has, per hour, on our grid

    with tempfile.TemporaryDirectory() as tmp:
        # Wind, gust, direction, air temperature.
        try:
            nd, issued, nmap = read_ndfd(now, tmp)
            earlier = {}
            for t in table_t:
                row = {e: held(nd[e], t) for e in NDFD}
                W.setdefault(t, {})
                if row['wspd'] and row['wdir']:
                    W[t]['wspd'] = row['wspd'][1] * KN
                    W[t]['wdir'] = row['wdir'][1]
                    W[t]['wind_valid'] = row['wspd'][0]
                    if row['wspd'][2] != issued:
                        earlier[iso(t)] = iso(row['wspd'][2])
                if row['wgust']:
                    W[t]['gust'] = row['wgust'][1] * KN
                if row['temp']:
                    W[t]['air'] = (row['temp'][1] - 273.15) * 9 / 5 + 32
            layers['wind'] = dict(ok=True, product='NWS National Digital Forecast Database (NDFD)', short='NWS forecast grid',
                                  issued=iso(issued), earlier=earlier, detail='2.5 km', link='https://digital.weather.gov/', map=nmap)
        except Exception as e:  # a failed source is shown as such, never filled in
            log('NDFD failed:', repr(e))
            layers['wind'] = dict(ok=False, why=f'The Weather Service forecast grid could not be read this run ({type(e).__name__}).')
        # Waves.
        try:
            nw, nrun, nurl, wmap = read_nwps(now, tmp, G['office'])
            for t in table_t:
                W.setdefault(t, {})
                if t in nw['swh']:
                    W[t]['wave'] = nw['swh'][t] * FT
                    W[t]['per'] = nw['perpw'].get(t)
                    W[t]['wvdir'] = nw['dirpw'].get(t)
            layers['waves'] = dict(ok=True, product=f"NWS Nearshore Wave Prediction System (NWPS), {NWPS_OFFICE[G['office']]} office", short='NWS nearshore wave model',
                                   run=iso(nrun), detail='about 2 km', link='https://polar.ncep.noaa.gov/nwps/', map=wmap)
        except Exception as e:
            log('NWPS failed:', repr(e))
            layers['waves'] = dict(ok=False, why=f'The Weather Service wave forecast could not be read this run ({type(e).__name__}).')
    # Currents and water.
    try:
        cb, crun, cmap = read_cbofs(now, sorted(set(frame_t) | set(t for t in table_t if t < base + dt.timedelta(hours=49))))
        for t, g in cb.items():
            W.setdefault(t, {})
            W[t]['cur'] = np.hypot(g['u'], g['v']) * KN
            W[t]['curdir'] = direction_from_uv(g['u'], g['v'])
            W[t]['water'] = g['temp'] * 9 / 5 + 32
            W[t]['salt'] = g['salt']
            W[t]['level'] = g['level'] * FT
        model = dict(ok=True, product='NOAA Chesapeake Bay Operational Forecast System (CBOFS)', short='NOAA Chesapeake Bay model',
                     run=iso(crun), detail='about 550 m, surface', link='https://tidesandcurrents.noaa.gov/ofs/cbofs/cbofs.html', map=cmap)
        layers['current'] = dict(model)
        layers['water'] = dict(model)
    except Exception as e:
        log('CBOFS failed:', repr(e))
        why = f'The NOAA Chesapeake Bay model could not be read this run ({type(e).__name__}).'
        layers['current'] = dict(ok=False, why=why)
        layers['water'] = dict(ok=False, why=why)

    if G['keep'] is not None:
        empty = apply_keep(W, *G['keep'])
        log('Bay only:', int(empty.sum()), 'cells left empty')
        notes.append('Bay only: the Atlantic beyond the Bay mouth line (Fishermans Island to Cape Henry) and the water on its side of the Eastern Shore are left empty (forecast/masks/%s.json).' % a.group)
    os.makedirs(a.out, exist_ok=True)
    sizes = pack.write_frames(a.out, frame_t, W, layers)
    if a.group == 'md' or os.path.exists(a.places):
        places = json.load(open(a.places))
    else:  # a new group whose places are not built yet: buoys only
        log('no places file', a.places, '- tables for buoys only')
        notes.append('No places file yet: tables for buoys only.')
        places = {'spots': []}
    tsize = pack.write_tables(a.out, base, table_t, W, layers, places, stations, GRID, NY, NX, TILE)
    meta = pack.meta(now, base, frame_t, table_t, layers, GRID, NY, NX, TILE, sizes, tsize, notes, run=a.run)
    if a.group != 'md':
        meta['group'] = a.group
    with open(os.path.join(a.out, 'meta.json'), 'w') as f:
        json.dump(meta, f, separators=(',', ':'))
    log('frames KB', {k: round(v / 1024) for k, v in sizes.items()}, 'tables KB', round(tsize / 1024))
    bad = [k for k, l in layers.items() if not l['ok']]
    print(json.dumps({'ok': not bad, 'failed': bad}))


if __name__ == '__main__':
    main()
