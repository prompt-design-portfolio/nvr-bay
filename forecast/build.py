#!/usr/bin/env python3
"""The Hot Map's forecast files.

Reads three official forecasts and packs them, for one group's part of the
Bay (config/groups/: Maryland and the tidal Potomac unless --group names
another), into small files a phone can animate and tables for each spot and
buoy. No AI anywhere: every value written is the value the source gave, in
the source's own square of water, converted to knots, feet or degrees F.

  NWS National Digital Forecast Database (NDFD): wind, gust, direction, air
    temperature, sky cover, and the 12-hour chance of rain (kept as its own
    12-hour periods, never spread over hours). The Weather Service's own
    forecast grid, 2.5 km. Sky cover and rain chance are read on their own,
    each with its own issue time, so a missing sky or rain file never stops
    the wind.
  NWS Nearshore Wave Prediction System (NWPS), Sterling VA office: wave
    height, period and direction, about 2 km.
  NOAA Chesapeake Bay Operational Forecast System (CBOFS): surface current,
    water temperature, salinity and water level, about 550 m.

Each square of our 0.01 degree grid takes the value of the source square
nearest its centre (no smoothing, no averaging), so a number shown is always
one the source gave. One exception, for the wind grid only: a water square
whose nearest NDFD point is on land reads the nearest NDFD point on water
within 2.5 km instead (water_side). A source that fails is marked "not available" with the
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
def table_times(hour, base):
    """The tables' times: PAST hours before this hour, every hour for 48
    hours, then every 3 hours to 72 hours, then every 6 hours to 7 days.
    Past 48 hours the national grid gives values only at 00, 03, 06 ... UTC
    (3-hourly) and 00, 06, 12, 18 UTC (6-hourly), so those slots sit on
    those UTC times; slots offset from them would match nothing."""
    h = dt.timedelta(hours=1)
    out = [base + k * h for k in range(PAST)] + [hour + k * h for k in range(48)]

    def up(t, step):  # the first UTC time on the step at or after t
        return t + ((-t.hour) % step) * h

    t = up(hour + 48 * h, 3)
    while t < hour + 72 * h:
        out.append(t)
        t += 3 * h
    t = up(max(t, hour + 72 * h), 6)
    while t <= hour + 168 * h:
        out.append(t)
        t += 6 * h
    return out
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
# Read apart from the wind, each with its own issue time (headers checked
# against the bucket's listing, wmo/sky/ and wmo/pop12/, 19 Dec 2026): sky
# cover is hourly, then 3-hourly, then 6-hourly like the wind; the chance of
# rain is given only for 12-hour periods ending at 00Z and 12Z.
NDFD_SKY = {'sky': ('YAUZ98', 'YAUZ97')}
NDFD_POP = {'pop12': ('YDUZ98', 'YDUZ97')}


BUCKET = 'https://noaa-ndfd-pds.s3.amazonaws.com/'
# At most this many earlier days 1-3 files are looked at per element to
# cover the table hours before the newest file starts. Files come about
# twice an hour and only the messages needed are read from each (below).
# The usual 4 hours look at about 7 files; 10 leaves room for a missing or
# unreadable file without leaving the oldest hour empty.
EARLY_KEYS = 10


def ndfd_keys(elem, header, day):
    """Every file in the bucket for an element and header on a UTC day,
    oldest first."""
    r = get(f'{BUCKET}?list-type=2&prefix=wmo/{elem}/{day:%Y/%m/%d}/{header}&max-keys=1000')
    keys = re.findall(r'<Key>([^<]+)</Key>', r.text)
    return sorted(keys, key=lambda k: k.rsplit('_', 1)[-1])


def ndfd_key(elem, header, now):
    """The newest file for an element and header, today or yesterday (UTC)."""
    for back in (0, 1):
        keys = [k for k in ndfd_keys(elem, header, now - dt.timedelta(days=back)) if k.rsplit('_', 1)[-1] <= now.strftime('%Y%m%d%H%M')]
        if keys:
            return keys[-1]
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


def period_start(h, valid):
    """When the value's period starts: its own time for an hourly value, the
    start of the period for one given over a period (the 12-hour chance of
    rain, whose validity time is the period's end)."""
    import eccodes
    if not eccodes.codes_is_defined(h, 'lengthOfTimeRange'):
        return valid
    unit = eccodes.codes_get(h, 'indicatorOfUnitForTimeRange')
    hours = {0: 1 / 60, 1: 1, 2: 24, 10: 3, 11: 6, 12: 12}.get(unit)
    if hours is None:
        raise RuntimeError(f'time range unit {unit} is not handled')
    return valid - dt.timedelta(hours=eccodes.codes_get(h, 'lengthOfTimeRange') * hours)


def message_info(h, mapping):
    """One GRIB message as (valid time, values on our grid, issue time,
    period start), and the mapping, made afresh if the grid differs."""
    import eccodes
    if mapping is None or eccodes.codes_get(h, 'numberOfPoints') != mapping[2].size:
        la = eccodes.codes_get_array(h, 'latitudes')
        lo = eccodes.codes_get_array(h, 'longitudes')
        mapping = ndfd_map(la, lo)
    valid = grib_time(h, 'validity')
    return (valid, grib_values(h)[mapping[0]], grib_time(h, 'data'), period_start(h, valid)), mapping


def read_file(key, tmp, mapping):
    """Every message of one file, downloaded whole."""
    part = []
    path = os.path.join(tmp, key.replace('/', '_'))
    with open(path, 'wb') as f:
        f.write(get(BUCKET + key, timeout=300).content)
    try:
        for h in grib_messages(path):
            m, mapping = message_info(h, mapping)
            part.append(m)
    finally:
        os.remove(path)
    return part, mapping


HEAD = 256  # bytes read past a message: the next one's WMO heading and GRIB length


def head_messages(key):
    """The raw GRIB messages of a file from its start, one at a time, each
    read on its own with a byte range, so a caller that stops early
    downloads only what it used. In the bucket's files each message follows
    a short WMO heading (about 40 bytes, "****...****" and "YAUB12 KWBN
    191016"); the GRIB 2 length in a message's first 16 bytes says where it
    ends, and each read takes the next HEAD bytes too, to find the next."""
    url = BUCKET + key

    def fetch(a, b):
        r = get(url, headers={'Range': f'bytes={a}-{b}'})
        if r.status_code != 206:
            raise RuntimeError(f'{key}: byte range not served (HTTP {r.status_code})')
        return r.content
    off = 0
    buf = fetch(0, HEAD - 1)
    while True:
        i = buf.find(b'GRIB')
        if i < 0:
            if len(buf) < HEAD:
                return  # the end of the file
            raise RuntimeError(f'{key}: no GRIB message near byte {off}')
        if len(buf) < i + 16 or buf[i + 7] != 2:
            raise RuntimeError(f'{key}: no GRIB 2 message at byte {off + i}')
        n = int.from_bytes(buf[i + 8:i + 16], 'big')
        start = off + i
        got = fetch(start, start + n + HEAD - 1)
        if len(got) < n or got[n - 4:n] != b'7777':
            raise RuntimeError(f'{key}: message at byte {start} cut short')
        yield got[:n]
        off, buf = start + n, got[n:]


def decode_message(raw, mapping):
    import eccodes
    h = eccodes.codes_new_from_message(raw)
    try:
        return message_info(h, mapping)
    finally:
        eccodes.codes_release(h)


def read_head(key, stop, mapping):
    """The messages at the start of a file whose hour (or period) starts
    before `stop`, read message by message; reading stops at the first one
    that does not (the files hold their times in order). Returns the
    messages, the mapping and the bytes read."""
    part, nbytes = [], 0
    for raw in head_messages(key):
        nbytes += len(raw)
        m, mapping = decode_message(raw, mapping)
        if m[3] >= stop:
            break
        part.append(m)
    return part, mapping, nbytes


def read_earlier(elem, header, now, main_key, need, first, mapping):
    """The table hours in `need` (before the newest days 1-3 file starts),
    each from the newest earlier file that holds it. Walks back through the
    bucket's earlier files, newest first, reading from each only the
    messages that start before the hours already covered by newer files,
    and stops once every hour in `need` is covered, or after EARLY_KEYS
    files. A file that cannot be read is skipped; an hour no file covers is
    left empty."""
    got, used, looked, nbytes = [], [], 0, 0

    def covered(t):
        return any(m[3] <= t <= m[0] for m in got)

    def walk():
        for back in (0, 1):
            try:
                keys = ndfd_keys(elem, header, now - dt.timedelta(days=back))
            except Exception as e:
                log(f'NDFD {elem}: earlier files could not be listed:', repr(e))
                return
            yield from (k for k in reversed(keys) if k < main_key)

    stop = first  # the newest file starts here
    for key in walk():
        if all(covered(t) for t in need):
            break
        if looked == EARLY_KEYS:
            log(f'NDFD {elem}: stopped after {EARLY_KEYS} earlier files;', ', '.join(iso(t) for t in need if not covered(t)), 'left empty')
            break
        looked += 1
        try:
            part, mapping, n = read_head(key, stop, mapping)
        except Exception as e:  # an earlier file that cannot be read is skipped
            log(f'NDFD {elem}: earlier file {key} could not be read:', repr(e))
            continue
        nbytes += n
        if part:
            used.append(key.rsplit('_', 1)[-1])
            got += part
            stop = min(stop, min(m[3] for m in part))
    left = [iso(t) for t in need if not covered(t)]
    log(f'NDFD {elem}: {len(need)} hours before the newest file from', ', '.join(used) or 'no earlier file',
        f'({looked} looked at, {len(got)} messages, {nbytes / 1e6:.1f} MB)' + (f'; no earlier file holds {", ".join(left)}' if left else ''))
    return got, mapping


def read_ndfd(now, tmp, elems=None, mapping=None, need_from=None):
    """{elem: [(valid time, values on our grid, issue time, period start)]},
    the issue time, the source square each of our cells uses. `elems`
    defaults to the wind's four; `mapping` (from an earlier read of the same
    grid) is reused when the file is on the same grid. The table hours from
    `need_from` (default: the table's first hour) up to the newest days 1-3
    file's first hour come from the newest earlier file that holds each."""
    if need_from is None:
        need_from = now.replace(minute=0, second=0, microsecond=0) - dt.timedelta(hours=PAST)
    out, issued = {}, None
    for elem, headers in (elems or NDFD).items():
        msgs = []
        keys = []
        for header in headers:
            key = ndfd_key(elem, header, now)
            if not key:
                raise RuntimeError(f'no {elem} file ({header}) found')
            keys.append(key)
        first = None
        for i, key in enumerate(keys):
            part, mapping = read_file(key, tmp, mapping)
            for m in part:
                issued = m[2] if issued is None or m[2] > issued else issued
            if i == 0 and part:
                first = min(m[3] for m in part)
            msgs += part
        # The hours just before the newest days 1-3 file starts, so a buoy's
        # latest reading has a forecast hour to stand beside. Each hour
        # keeps the issue time it came from.
        need = []
        t = need_from
        while first is not None and t < first:
            need.append(t)
            t += dt.timedelta(hours=1)
        if need:
            early, mapping = read_earlier(elem, headers[0], now, keys[0], need, first, mapping)
            msgs += early
        # For each hour (or period), the newest issue that gives it.
        best = {}
        for m in msgs:
            k = (m[3], m[0])
            if k not in best or m[2] > best[k][2]:
                best[k] = m
        out[elem] = sorted(best.values(), key=lambda m: (m[0], m[3]))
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


def periods(msgs, base, last):
    """The 12-hour chance of rain as its own periods: [(start, end, values on
    our grid, issue time)] for every period that overlaps base..last. A
    period's chance is never given to the hours inside it."""
    return [(m[3], m[0], m[1], m[2]) for m in sorted(msgs, key=lambda m: (m[3], m[0])) if m[0] > base and m[3] <= last]


def outline_path(gid, root=None):
    """The map's water outline for a group (made by tools/build-water-mask.mjs,
    the picture the page clips the forecast colour to and asks "is this
    water?"): its file and its corners."""
    root = root or ROOT
    if gid == 'md':
        src = open(os.path.join(root, 'site', 'map', 'water.js')).read()
        m = re.search(r"WATER = \{ src: '([^']+)', lon0: ([-\d.]+), lon1: ([-\d.]+), lat0: ([-\d.]+), lat1: ([-\d.]+) \}", src)
        if not m:
            raise RuntimeError('site/map/water.js does not name the water outline')
        return os.path.join(root, 'site', 'map', m.group(1)), dict(lon0=float(m.group(2)), lon1=float(m.group(3)), lat0=float(m.group(4)), lat1=float(m.group(5)))
    g = groups.load_group(root, gid)['group']
    wm = g['map']['water_mask']
    return groups.out_paths(root, g)['water'], dict(lon0=wm['lon0'], lon1=wm['lon1'], lat0=wm['lat0'], lat1=wm['lat1'])


def read_outline(gid, root=None):
    """(water True / land False picture, its corners), or None without one."""
    path, box = outline_path(gid, root)
    if not os.path.isfile(path):
        return None
    img = np.asarray(Image.open(path).convert('L')) >= 128  # as watermask.js: red >= 128 is water
    return img, box


# ---------------------------------------------------------------- NDFD on the water
# The national forecast grid's points are about 2.5 km apart and cover land
# and water alike. Near the shore the point nearest a water square's centre
# can stand on land, and a land point reads warmer or colder and calmer than
# the water beside it. So a square the map's water outline calls water, whose
# nearest point is on land, reads instead the nearest point on water, but only
# if that point is within 2.5 km of the square's centre (about one grid
# point's spacing): further away it would be another stretch of water, and
# the nearest point is kept as before. Land squares, and squares whose nearest
# point is already on water, are unchanged. Still one point per square, its
# value as the Weather Service gave it: nothing is blended or filled in. The
# wind, gust, direction, air, sky cover, chance of rain and the earlier
# issues' hours all use this one mapping (message_info), so the map's frames,
# the tap card and the tables read the same point.
WATER_CAP_KM = 2.5
NDFD_OUTLINE = None  # the group's water outline (read_outline), set by main()


def km(la1, lo1, la2, lo2):
    """Distance in km along the earth's surface (haversine, radius 6371 km)."""
    p1, p2 = np.radians(la1), np.radians(la2)
    a = np.sin((p2 - p1) / 2) ** 2 + np.cos(p1) * np.cos(p2) * np.sin(np.radians(np.asarray(lo2) - lo1) / 2) ** 2
    return 2 * 6371.0 * np.arcsin(np.sqrt(a))


def on_water(outline, lat, lon):
    """True where a point is water on the outline picture (the pixel it falls
    in, red >= 128 as read_outline reads it); False on land and outside the
    picture."""
    img, box = outline
    h, w = img.shape
    lat, lon = np.asarray(lat, dtype=np.float64), np.asarray(lon, dtype=np.float64)
    y = np.floor((box['lat1'] - lat) / (box['lat1'] - box['lat0']) * h).astype(np.int64)
    x = np.floor((lon - box['lon0']) / (box['lon1'] - box['lon0']) * w).astype(np.int64)
    ok = (y >= 0) & (y < h) & (x >= 0) & (x < w)
    out = np.zeros(lat.shape, dtype=bool)
    out[ok] = img[y[ok], x[ok]]
    return out


def water_side(mapping, outline, cap_km=WATER_CAP_KM):
    """The NDFD mapping with water squares moved off land points (above).
    Returns the mapping with a fifth item saying what was done (meta.json's
    "ndfd_water"). The squares judged are the wind's sampled squares (every
    GROUP_STRIDE['n'] cells), the ones the frames, tables and tap card read,
    called water as fc/water/ calls them (pack.outline_cells). With no
    outline nothing changes."""
    best, dist, slat, slon = mapping[:4]
    if outline is None:
        return (best, dist, slat, slon, dict(rule='nearest point', cap_km=None, moved_cells=0,
                                             why='no water outline: every square reads its nearest point, on land or water'))
    best, dist = best.copy(), dist.copy()
    wet_pt = on_water(outline, slat, slon)
    wet_sq = pack.outline_cells(outline, GRID, NY, NX, pack.GROUP_STRIDE['n'])
    jj, ii = np.nonzero(wet_sq & ~wet_pt[best])
    # Water points near our box only (the same box nearest_map looks in).
    cand = np.nonzero(wet_pt & (slat > GRID['lat0'] - 0.3) & (slat < GRID['lat1'] + 0.3)
                      & (slon > GRID['lon0'] - 0.3) & (slon < GRID['lon1'] + 0.3))[0]
    moved = 0
    if cand.size:
        for j, i in zip(jj, ii):
            d = km(LATS[j], LONS[i], slat[cand], slon[cand])
            k = int(d.argmin())
            if d[k] <= cap_km:
                best[j, i] = cand[k]
                dist[j, i] = d[k] / 1.609344  # miles, as nearest_map gives
                moved += 1
    info = dict(rule='a water square whose nearest NDFD point is on land (map water outline) reads the nearest NDFD point on water, '
                     f'if within {cap_km} km of its centre; otherwise its nearest point',
                cap_km=cap_km, water_squares=int(wet_sq.sum()), land_point_squares=int(jj.size), moved_cells=moved)
    log(f'NDFD on the water: {wet_sq.sum()} water squares, {jj.size} nearest a land point, {moved} moved to a water point within {cap_km} km')
    return best, dist, slat, slon, info


def ndfd_map(la, lo):
    """The mapping every NDFD element uses: the nearest point, kept on water."""
    return water_side(nearest_map(la, lo), NDFD_OUTLINE)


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
    table_t = table_times(hour, base)
    layers, notes = {}, []
    W = {}  # what each layer has, per hour, on our grid
    P = []  # the 12-hour chance of rain: (start, end, values on our grid, issue time)
    nmap = None
    # The map's water outline: which wind squares are water (fc/water/), and
    # which grid points are on land (water_side), read before the wind.
    global NDFD_OUTLINE
    try:
        outline = read_outline(a.group)
    except Exception as e:
        log('no water outline:', repr(e))
        outline = None
    NDFD_OUTLINE = outline
    if outline is None:
        notes.append('No water outline: each wind square reads its nearest Weather Service grid point, on land or water.')

    with tempfile.TemporaryDirectory() as tmp:
        # Wind, gust, direction, air temperature.
        try:
            nd, issued, nmap = read_ndfd(now, tmp, need_from=base)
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
        # Sky cover: its own files and issue time, read apart from the wind.
        try:
            sk, sk_issued, smap = read_ndfd(now, tmp, NDFD_SKY, nmap, need_from=base)
            nmap = nmap or smap
            earlier = {}
            for t in table_t:
                m = held(sk['sky'], t)
                if m:
                    W.setdefault(t, {})['sky'] = m[1]
                    if m[2] != sk_issued:
                        earlier[iso(t)] = iso(m[2])
            layers['sky'] = dict(ok=True, product='NWS National Digital Forecast Database (NDFD), sky cover', short='NWS forecast grid',
                                 issued=iso(sk_issued), earlier=earlier, detail='2.5 km', unit='%', link='https://digital.weather.gov/', map=smap)
        except Exception as e:
            log('NDFD sky cover failed:', repr(e))
            layers['sky'] = dict(ok=False, why=f'The Weather Service sky cover forecast could not be read this run ({type(e).__name__}).')
        # The chance of rain: 12-hour periods only, kept as periods.
        try:
            pp, pp_issued, pmap = read_ndfd(now, tmp, NDFD_POP, nmap, need_from=base)
            P = periods(pp['pop12'], base, table_t[-1])
            earlier = {iso(e): iso(ref) for s0, e, _, ref in P if ref != pp_issued}
            layers['pop12'] = dict(ok=True, product='NWS National Digital Forecast Database (NDFD), 12-hour chance of precipitation', short='NWS forecast grid',
                                   issued=iso(pp_issued), earlier=earlier, detail='2.5 km', unit='%', period_hours=12,
                                   link='https://digital.weather.gov/', map=pmap)
        except Exception as e:
            log('NDFD rain chance failed:', repr(e))
            P = []
            layers['pop12'] = dict(ok=False, why=f'The Weather Service chance of rain could not be read this run ({type(e).__name__}).')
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
        for p in P:  # the rain chance's periods too
            p[2][empty] = np.nan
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
    tsize = pack.write_tables(a.out, base, table_t, W, layers, places, stations, GRID, NY, NX, TILE, pop=P, made=iso(now))
    # Every water square's whole table, for a tap on the water (fc/water/).
    # The wind grid covers land too: its squares are kept only where the
    # map's own water outline has water inside the square.
    if outline is None:
        notes.append('No water outline: wind squares for a tap on the water are kept only where the wave or Bay model has water.')
    water = pack.write_water(a.out, base, table_t, W, layers, GRID, NY, NX, TILE, pop=P, outline=outline, made=iso(now))
    meta = pack.meta(now, base, frame_t, table_t, layers, GRID, NY, NX, TILE, sizes, tsize, notes, run=a.run, water=water)
    # How the wind squares were matched to the national grid's points (water_side).
    meta['ndfd_water'] = next((m[4] for m in (layers[n].get('map') for n in ('wind', 'sky', 'pop12') if n in layers)
                               if m is not None and len(m) > 4), None)
    if a.group != 'md':
        meta['group'] = a.group
    with open(os.path.join(a.out, 'meta.json'), 'w') as f:
        json.dump(meta, f, separators=(',', ':'))
    log('frames KB', {k: round(v / 1024) for k, v in sizes.items()}, 'tables KB', round(tsize / 1024),
        'water tables KB', water['kb'], 'in', water['files'], 'files')
    bad = [k for k, l in layers.items() if not l['ok']]
    print(json.dumps({'ok': not bad, 'failed': bad}))


if __name__ == '__main__':
    main()
