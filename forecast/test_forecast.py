"""Tests for the forecast packing, on made-up fields with known answers.
The real sources are checked by check.py after each build."""
import datetime as dt
import json
import math
import os
import shutil
import sys
import tempfile
import unittest

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import baymask  # noqa: E402
import build  # noqa: E402
import check  # noqa: E402
import groups  # noqa: E402
import pack  # noqa: E402

UTC = dt.timezone.utc


class Packing(unittest.TestCase):
    def test_round_trip_within_half_a_step(self):
        for field, vals in {'wspd': [0, 7.3, 12.0, 45.9], 'wave': [0.0, 1.31, 3.28], 'water': [33.4, 47.13], 'cur': [0.0, 0.47, 1.91], 'level': [-1.2, 0.0, 2.33]}.items():
            st, _ = pack.STEP[field]
            back = pack.from_byte(field, pack.to_byte(field, np.array(vals)))
            self.assertTrue(np.all(np.abs(back - vals) <= st / 2 + 1e-9), field)

    def test_missing_and_out_of_range_are_no_value(self):
        b = pack.to_byte('wspd', np.array([np.nan, -3, 500]))
        self.assertTrue(np.all(b == pack.MISSING))
        self.assertTrue(np.all(np.isnan(pack.from_byte('wspd', b))))

    def test_directions_wrap(self):
        b = pack.to_byte('wdir', np.array([0, 359, 360, 181.2]))
        self.assertEqual(list(pack.from_byte('wdir', b)), [0, 0, 0, 182])

    def test_meta_names_the_update_it_was_built_for(self):
        now = dt.datetime(2026, 12, 15, 0, 50, tzinfo=UTC)
        m = pack.meta(now, now, [now], [now], {}, {}, 1, 1, 1, {}, 0, [], run='2026-12-14T19:45')
        self.assertEqual(m['run'], '2026-12-14T19:45')
        self.assertIsNone(pack.meta(now, now, [now], [now], {}, {}, 1, 1, 1, {}, 0, [])['run'])

    def test_the_page_shows_what_the_table_holds(self):
        v = 12.26
        self.assertEqual(pack.same_steps('wspd', v), 12.5)


class Times(unittest.TestCase):
    def test_a_value_is_used_only_at_its_own_time(self):
        t0 = dt.datetime(2026, 12, 14, 0, tzinfo=UTC)
        msgs = [(t0, 'a'), (t0 + dt.timedelta(hours=6), 'b')]
        self.assertEqual(build.held(msgs, t0)[1], 'a')
        self.assertIsNone(build.held(msgs, t0 + dt.timedelta(hours=3)))
        self.assertEqual(build.held(msgs, t0 + dt.timedelta(hours=6))[1], 'b')

    def test_table_times_past_48_hours_sit_on_the_grids_utc_times(self):
        # The national grid gives values at 00, 03, 06 ... UTC (3-hourly) and
        # 00, 06, 12, 18 UTC (6-hourly) after 48 hours: a build at any hour
        # has its later slots on those times, so days 3 to 7 are not empty.
        for hr in range(24):
            hour = dt.datetime(2026, 12, 19, hr, tzinfo=UTC)
            base = hour - dt.timedelta(hours=build.PAST)
            t = build.table_times(hour, base)
            self.assertEqual(t[:build.PAST + 48], [base + dt.timedelta(hours=k) for k in range(build.PAST + 48)])
            later = t[build.PAST + 48:]
            self.assertEqual(later, sorted(set(later)))
            three = [x for x in later if x < hour + dt.timedelta(hours=72)]
            six = [x for x in later if x >= hour + dt.timedelta(hours=72)]
            self.assertTrue(three and six)
            self.assertTrue(all(x.hour % 3 == 0 for x in three), hr)
            self.assertTrue(all(x.hour % 6 == 0 for x in six), hr)
            self.assertTrue(all(b - a == dt.timedelta(hours=3) for a, b in zip(three, three[1:])))
            self.assertTrue(all(b - a == dt.timedelta(hours=6) for a, b in zip(six, six[1:])))
            self.assertLessEqual(six[-1], hour + dt.timedelta(hours=168))
            self.assertGreater(six[-1], hour + dt.timedelta(hours=162))
        # A build on a 6-hour time keeps exactly the times it had before.
        hour = dt.datetime(2026, 12, 19, 0, tzinfo=UTC)
        old = list(range(48)) + list(range(48, 72, 3)) + list(range(72, 169, 6))
        self.assertEqual(build.table_times(hour, hour - dt.timedelta(hours=2))[2:], [hour + dt.timedelta(hours=k) for k in old])


class Cells(unittest.TestCase):
    def test_cell_of_and_strides(self):
        g, ny, nx = build.GRID, build.NY, build.NX
        self.assertEqual(pack.cell_of(g['lat1'], g['lon0'], g, ny, nx), (0, 0))
        j, i = pack.cell_of(38.556, -76.415, g, ny, nx, 3)
        self.assertEqual((j % 3, i % 3), (0, 0))
        self.assertIsNone(pack.cell_of(40.5, -76.4, g, ny, nx))

    def test_nearest_source_point(self):
        # A made-up source grid every 0.05 degree: each of our cells takes
        # the nearest source point, never a blend.
        la, lo = np.meshgrid(np.arange(37.8, 39.7, 0.05), np.arange(-77.5, -75.6, 0.05), indexing='ij')
        idx, dist, slat, slon = build.nearest_map(la, lo)
        j, i = 50, 70
        k = idx[j, i]
        self.assertLessEqual(abs(slat[k] - build.LATS[j]), 0.025 + 1e-9)
        self.assertLessEqual(abs(slon[k] - build.LONS[i]), 0.025 + 1e-9)
        self.assertLess(dist.max(), 2.5)

    def test_a_shore_spot_uses_the_nearest_water_square(self):
        anyv = np.zeros((10, 10), dtype=bool)
        anyv[4, 8] = True
        self.assertEqual(pack.nearest_with(anyv, 4, 6, 10, 10, 2), (4, 8))
        self.assertIsNone(pack.nearest_with(np.zeros((10, 10), dtype=bool), 4, 6, 10, 10, 2))


class Files(unittest.TestCase):
    def test_frames_and_tables_hold_the_same_values(self):
        g, ny, nx = build.GRID, build.NY, build.NX
        base = dt.datetime(2026, 12, 14, 0, tzinfo=UTC)
        frame_t = [base + dt.timedelta(hours=k) for k in range(3)]
        rng = np.random.default_rng(1)
        W = {t: {'wspd': rng.uniform(0, 30, (ny, nx)), 'wdir': rng.uniform(0, 360, (ny, nx)), 'gust': rng.uniform(0, 40, (ny, nx)), 'air': rng.uniform(30, 60, (ny, nx))} for t in frame_t}
        la, lo = np.meshgrid(build.LATS, build.LONS, indexing='ij')
        layers = {'wind': {'ok': True, 'map': (np.arange(ny * nx).reshape(ny, nx), np.zeros((ny, nx)), la.ravel(), lo.ravel())},
                  'waves': {'ok': False}, 'current': {'ok': False}, 'water': {'ok': False}}
        places = {'spots': [{'id': 'x', 'name': 'X', 'lat': 38.556, 'lon': -76.415}]}
        stations = {'regions': []}
        with tempfile.TemporaryDirectory() as d:
            pack.write_frames(d, frame_t, W, layers)
            pack.write_tables(d, base, frame_t, W, layers, places, stations, g, ny, nx, 0.2)
            # tables/index.json (where each place's tile is) holds no places:
            # read only the tiles, in a fixed order. Reading every file in
            # disk order crashed on runs where the index came first.
            names = sorted(f for f in os.listdir(os.path.join(d, 'tables')) if f != 'index.json')
            self.assertIn('index.json', os.listdir(os.path.join(d, 'tables')))
            tiles = [json.load(open(os.path.join(d, 'tables', f))) for f in names]
            t = next(t for t in tiles if 'x' in t['places'])
            key = t['places']['x']['n'][0]
            j, i = map(int, key[2:].split(','))
            for k in range(3):
                px = np.array(Image.open(os.path.join(d, 'wind', f'{k:02d}.png')))[j // 3, i // 3]
                self.assertAlmostEqual(float(pack.from_byte('wspd', px[0])), t['series'][key]['v']['wspd'][k])
                self.assertAlmostEqual(float(pack.from_byte('gust', px[2])), t['series'][key]['v']['gust'][k])
            # A layer that failed writes no frames and no table rows.
            self.assertFalse(os.path.exists(os.path.join(d, 'waves')))
            self.assertNotIn('w', t['places']['x'])


class Groups(unittest.TestCase):
    """Maryland's grid is exactly as before; another group's comes from its
    file (config/groups/)."""

    def test_maryland_grid_unchanged(self):
        self.assertEqual(build.MD_GRID, dict(lat1=39.64, lat0=37.84, lon0=-77.45, lon1=-75.70, step=0.01))
        self.assertEqual(build.GRID, build.MD_GRID)
        self.assertEqual((build.NY, build.NX), (181, 176))
        self.assertEqual(build.COSLAT, math.cos(math.radians(38.7)))
        self.assertEqual(build.LATS[0], 39.64)
        self.assertEqual(build.LATS[-1], 37.84)
        self.assertEqual(build.LONS[0], -77.45)
        self.assertEqual(build.LONS[-1], -75.7)

    def test_maryland_group_sets_the_same_grid_and_files(self):
        try:
            g = build.setup_group('md')
            self.assertEqual(build.GRID, build.MD_GRID)
            self.assertEqual(build.COSLAT, math.cos(math.radians(38.7)))
            self.assertEqual(g['office'], 'lwx')
            self.assertIsNone(g['keep'])
            self.assertEqual(g['out'], os.path.join(build.ROOT, 'site', 'map', 'fc'))
            self.assertEqual(g['places'], os.path.join(build.ROOT, 'site', 'map', 'places.json'))
            self.assertIsNone(g['stations'])  # config/stations.json, read as before
        finally:
            build.set_grid(build.MD_GRID, build.MD_COSLAT)

    def test_virginia_grid_from_its_file(self):
        g = groups.load_group(build.ROOT, 'va')['group']
        grid = g['forecast']['grid']
        self.assertEqual(grid, dict(lat1=38.10, lat0=36.80, lon0=-77.45, lon1=-75.55, step=0.01))
        ny, nx, lats, lons = baymask.grid_axes(grid)
        self.assertEqual((ny, nx), (131, 191))
        self.assertEqual((lats[0], lats[-1], lons[0], lons[-1]), (38.1, 36.8, -77.45, -75.55))
        try:
            s = build.setup_group('va')
            self.assertEqual((build.NY, build.NX), (131, 191))
            self.assertAlmostEqual(build.COSLAT, math.cos(math.radians(37.45)))
            self.assertEqual(s['office'], 'lwx')
            # Public since 17 Dec 2026 (both owners): its files are under site/, beside Maryland's.
            self.assertTrue(s['out'].endswith(os.path.join('site', 'map', 'fc-va')))
            self.assertFalse(os.path.join('preview', 'site') in s['out'])
            self.assertTrue(s['places'].endswith(os.path.join('site', 'map', 'places-va.json')))
            self.assertFalse(os.path.join('preview', 'site') in s['places'])
            self.assertEqual([r['id'] for r in s['stations']['regions']], ['va-north', 'bay-mouth', 'york', 'james'])
        finally:
            build.set_grid(build.MD_GRID, build.MD_COSLAT)
        self.assertEqual((build.NY, build.NX), (181, 176))


def cell(grid, lat, lon):
    return round((grid['lat1'] - lat) / grid['step']), round((lon - grid['lon0']) / grid['step'])


class BayOnly(unittest.TestCase):
    """The Bay mouth line (Fishermans Island to Cape Henry) closes the Bay."""

    def setUp(self):
        g = groups.load_group(build.ROOT, 'va')['group']
        self.grid, self.line = g['forecast']['grid'], g['map']['bay_mouth_line']

    def test_the_kept_mask_for_virginia(self):
        keep, atl = baymask.load('va', self.grid, self.line)
        # Atlantic, just outside the mouth: empty in every layer.
        j, i = cell(self.grid, 36.95, -75.90)
        self.assertFalse(keep[j, i])
        self.assertTrue(atl[j, i])
        # The Bay, inside the mouth: kept.
        j, i = cell(self.grid, 37.0, -76.1)
        self.assertTrue(keep[j, i])
        self.assertFalse(atl[j, i])
        # The open Atlantic off Virginia Beach and off the Eastern Shore.
        for la, lo in ((36.85, -75.80), (37.30, -75.60)):
            self.assertFalse(keep[cell(self.grid, la, lo)], (la, lo))
        # The main Bay, the James at Newport News, the York, the Rappahannock.
        for la, lo in ((37.60, -76.10), (36.97, -76.40), (37.24, -76.50), (37.60, -76.40)):
            self.assertTrue(keep[cell(self.grid, la, lo)], (la, lo))

    def test_a_made_up_bay_and_ocean(self):
        # Land everywhere but a Bay (west) and an ocean (east), joined only
        # through a gap the line crosses.
        grid = dict(lat1=37.2, lat0=36.8, lon0=-76.3, lon1=-75.7, step=0.01)
        ny, nx, lats, lons = baymask.grid_axes(grid)
        tla, tlo = np.meshgrid(lats, lons, indexing='ij')
        water = (tlo < -76.05) | (tlo > -75.92)
        water |= (tla > 36.93) & (tla < 37.09)  # the mouth
        line = {'from': [-75.97, 37.10], 'to': [-76.005, 36.925]}
        coslat = baymask.mid_coslat(grid)
        keep, atl = baymask.keep_mask(water, lats, lons, line, coslat, 0.01)
        self.assertTrue(keep[cell(grid, 37.0, -76.1)])
        self.assertTrue(atl[cell(grid, 36.95, -75.90)])
        self.assertFalse(keep[cell(grid, 37.15, -75.80)])
        self.assertTrue(keep[cell(grid, 37.15, -76.20)])
        # Land between them goes with the nearer water.
        self.assertTrue(keep[cell(grid, 36.85, -76.03)])
        self.assertFalse(keep[cell(grid, 36.85, -75.94)])
        self.assertFalse((keep & atl).any())

    def test_a_leaking_line_makes_no_mask(self):
        grid = dict(lat1=37.2, lat0=36.8, lon0=-76.3, lon1=-75.7, step=0.01)
        ny, nx, lats, lons = baymask.grid_axes(grid)
        water = np.ones((ny, nx), dtype=bool)  # open water all round the line
        line = {'from': [-75.97, 37.10], 'to': [-76.005, 36.925]}
        with self.assertRaises(ValueError):
            baymask.keep_mask(water, lats, lons, line, baymask.mid_coslat(grid), 0.01)

    def test_what_is_left_empty(self):
        keep = np.array([[True, False, False]])
        atl = np.array([[False, True, False]])
        has = np.array([[True, False, False]])
        # Atlantic water always; the Atlantic side only where a model has water.
        self.assertEqual(baymask.empty_cells(keep, atl, has).tolist(), [[False, True, False]])
        has = np.array([[True, False, True]])
        self.assertEqual(baymask.empty_cells(keep, atl, has).tolist(), [[False, True, True]])

    def test_apply_keep_empties_every_layer(self):
        keep = np.array([[True, False, False]])
        atl = np.array([[False, True, False]])
        t = dt.datetime(2026, 12, 17, tzinfo=UTC)
        W = {t: {'wspd': np.array([[5.0, 6.0, 7.0]]), 'wave': np.array([[1.0, 1.0, 1.0]]), 'per': None, 'wind_valid': t}}
        build.apply_keep(W, keep, atl)
        self.assertEqual(W[t]['wspd'][0, 0], 5.0)
        self.assertTrue(np.isnan(W[t]['wspd'][0, 1]) and np.isnan(W[t]['wspd'][0, 2]))
        self.assertTrue(np.isnan(W[t]['wave'][0, 2]))
        self.assertEqual(W[t]['wave'][0, 0], 1.0)
        self.assertEqual(W[t]['wind_valid'], t)

    def test_a_mask_for_another_grid_is_refused(self):
        grid = dict(self.grid, lat0=36.9)
        with self.assertRaises(ValueError):
            baymask.load('va', grid, self.line)


class Checks(unittest.TestCase):
    """check.py takes its buoys from the group's stations."""

    def test_maryland_buoys(self):
        wind, model, office = check.buoys_for(build.ROOT, 'md')
        # The same buoys as the lists check.py held before groups.
        self.assertEqual(sorted(wind), sorted(['TPLM2', '44043', '44057', '44061', '44062', '44063', '44042']))
        self.assertEqual(office, 'lwx')
        md = groups.load_group(build.ROOT, 'md')['group']
        if 'check_buoys' in md.get('forecast', {}):
            self.assertEqual(model, ['44062', '44063', '44042'])
        if 'check_wind_buoys' in md.get('forecast', {}):
            self.assertEqual(wind, ['TPLM2', '44043', '44057', '44061', '44062', '44063', '44042'])

    def test_the_group_file_names_them(self):
        # With forecast.check_wind_buoys and check_buoys in md.json, check.py
        # checks exactly the buoys, in the order, it always has.
        import shutil
        with tempfile.TemporaryDirectory() as root:
            shutil.copytree(os.path.join(build.ROOT, 'config'), os.path.join(root, 'config'))
            p = os.path.join(root, 'config', 'groups', 'md.json')
            md = json.load(open(p))
            md['forecast']['check_wind_buoys'] = ['TPLM2', '44043', '44057', '44061', '44062', '44063', '44042']
            md['forecast']['check_buoys'] = ['44062', '44063', '44042']
            with open(p, 'w') as f:
                json.dump(md, f)
            wind, model, _ = check.buoys_for(root, 'md')
            self.assertEqual(wind, ['TPLM2', '44043', '44057', '44061', '44062', '44063', '44042'])
            self.assertEqual(model, ['44062', '44063', '44042'])
            md['forecast']['check_buoys'] = ['44999']
            with open(p, 'w') as f:
                json.dump(md, f)
            with self.assertRaises(ValueError):
                check.buoys_for(root, 'md')

    def test_virginia_buoys(self):
        wind, model, office = check.buoys_for(build.ROOT, 'va')
        # Every positioned NDBC station of Virginia's, with 44042 at the
        # Potomac mouth (Va. North, plan section 5 rule 2); the wave and Bay
        # model check names its three Bay buoys (forecast.check_buoys).
        self.assertEqual(sorted(wind), sorted(['44058', '44072', '44087', '44064', 'TCSV2', '44041', '44042']))
        self.assertEqual(model, ['44058', '44072', '44087'])
        self.assertTrue(set(model) <= set(wind))
        self.assertEqual(office, 'lwx')


class KeepLive(unittest.TestCase):
    """keep_live.py copies a group's own live forecast, never another's."""

    def test_each_group_its_own_folder(self):
        import keep_live
        import shutil
        self.assertEqual(keep_live.base_for(None), 'https://prompt-design-portfolio.github.io/nvr-bay/map/fc/')
        self.assertEqual(keep_live.base_for('md'), keep_live.BASE)
        # Virginia is public since 17 Dec 2026 (both owners): its live forecast is kept from its own folder.
        self.assertEqual(keep_live.base_for('va'), 'https://prompt-design-portfolio.github.io/nvr-bay/map/fc-va/')
        with tempfile.TemporaryDirectory() as root:
            shutil.copytree(os.path.join(build.ROOT, 'config'), os.path.join(root, 'config'))
            p = os.path.join(root, 'config', 'groups', 'va.json')
            with open(p) as f:
                va = json.load(f)
            va['public'] = False
            with open(p, 'w') as f:
                json.dump(va, f)
            with self.assertRaises(SystemExit):
                keep_live.base_for('va', root)  # not public: nothing live to keep


class KeepLiveRetries(unittest.TestCase):
    """One file failing once (GitHub Pages' 503) is tried again; a 404 is not."""

    def _run(self, answers):
        import keep_live
        from unittest import mock
        calls = []

        class R:
            def __init__(self, code, body=b'{}'):
                self.status_code, self.content = code, body

            def raise_for_status(self):
                if self.status_code >= 400:
                    raise keep_live.requests.HTTPError(str(self.status_code))

        meta = json.dumps({'made': 'x', 'layers': {'wind': {'frames': [1]}}, 'water': {'ok': True}}).encode()
        def get(url, timeout):
            calls.append(url)
            rel = url.split('/fc/', 1)[1]
            if rel == 'meta.json':
                return R(200, meta)
            if rel == 'tables/index.json':
                return R(200, b'{"a": "0-1"}')
            if rel == 'water/index.json':
                return R(200, b'["3-4"]')
            return R(answers.pop(0) if answers and rel == 'wind/01.png' else 200, b'x')
        with tempfile.TemporaryDirectory() as out, mock.patch.object(keep_live.requests.Session, 'get', side_effect=get), mock.patch.object(keep_live.time, 'sleep'):
            keep_live.main(out)
            return calls, os.path.isfile(os.path.join(out, 'tables', '0-1.json')) and os.path.isfile(os.path.join(out, 'water', '3-4.json'))

    def test_a_503_is_tried_again(self):
        calls, whole = self._run([503, 503])
        self.assertEqual(sum(c.endswith('wind/01.png') for c in calls), 3)
        self.assertTrue(whole)

    def test_a_404_fails_at_once(self):
        import keep_live
        with self.assertRaises(keep_live.requests.HTTPError):
            self._run([404])


class Whole(unittest.TestCase):
    """whole.py: a forecast folder with a frame or a table missing is not whole."""

    def _folder(self, root, frames=(1, 2), tiles=('0-1', '0-2'), index=True):
        os.makedirs(os.path.join(root, 'wind'))
        os.makedirs(os.path.join(root, 'tables'))
        with open(os.path.join(root, 'meta.json'), 'w') as f:
            json.dump({'layers': {'wind': {'frames': [1, 2]}}}, f)
        for k in frames:
            open(os.path.join(root, 'wind', f'{k:02d}.png'), 'wb').close()
        if index:
            with open(os.path.join(root, 'tables', 'index.json'), 'w') as f:
                json.dump({'a': '0-1', 'b': '0-2', 'c': '0-1'}, f)
        for t in tiles:
            open(os.path.join(root, 'tables', f'{t}.json'), 'w').close()

    def test_whole_and_not(self):
        import whole
        with tempfile.TemporaryDirectory() as d:
            self._folder(d)
            self.assertEqual(whole.missing(d), [])
        with tempfile.TemporaryDirectory() as d:
            self._folder(d, frames=(1,))
            self.assertEqual(whole.missing(d), ['wind/02.png'])
        with tempfile.TemporaryDirectory() as d:
            self._folder(d, tiles=('0-1',))
            self.assertEqual(whole.missing(d), ['tables/0-2.json'])
        with tempfile.TemporaryDirectory() as d:
            self._folder(d, index=False)
            self.assertEqual(whole.missing(d), ['tables/index.json'])
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(whole.missing(d), ['meta.json'])


def _rj(p):
    with open(p) as f:
        return json.load(f)


def _wind_grid():
    """A made-up wind grid on Maryland's cells: each cell its own source point."""
    ny, nx = build.NY, build.NX
    la, lo = np.meshgrid(build.LATS, build.LONS, indexing='ij')
    return (np.arange(ny * nx).reshape(ny, nx), np.zeros((ny, nx)), la.ravel(), lo.ravel())


class SkyAndRain(unittest.TestCase):
    """Sky cover and the 12-hour chance of rain (NDFD sky and pop12)."""

    NOW = '2026-12-19T02:20:00Z'

    def _fake_ndfd(self, fail=()):
        ny, nx = build.NY, build.NX
        now = dt.datetime(2026, 12, 19, 2, 20, tzinfo=UTC)
        hour = now.replace(minute=0)
        issued = dt.datetime(2026, 12, 19, 1, tzinfo=UTC)
        grid = _wind_grid()

        def fake(now_, tmp, elems=None, mapping=None, need_from=None):
            elems = elems or build.NDFD
            if set(elems) & set(fail):
                raise RuntimeError('no sky file (YAUZ98) found')
            out = {}
            for e in elems:
                if e == 'pop12':
                    # 12-hour periods ending at 00Z and 12Z; validity is the end.
                    ends = [dt.datetime(2026, 12, 19, 12, tzinfo=UTC) + dt.timedelta(hours=12 * k) for k in range(6)]
                    out[e] = [(t, np.full((ny, nx), 10.0 * (k + 1)), issued, t - dt.timedelta(hours=12)) for k, t in enumerate(ends)]
                else:
                    val = {'wspd': 5.0, 'wdir': 180.0, 'wgust': 8.0, 'temp': 280.0, 'sky': 42.0}[e]
                    ts = [hour + dt.timedelta(hours=k) for k in range(-2, 36)] + [hour + dt.timedelta(hours=k) for k in range(36, 72, 3)]
                    out[e] = [(t, np.full((ny, nx), val), issued, t) for t in ts]
            # The mapping as read_ndfd makes it: kept on water (water_side).
            return out, issued, build.water_side(grid, build.NDFD_OUTLINE) if self.real_map else grid
        return fake

    real_map = False

    def _build(self, fail=()):
        from unittest import mock
        import contextlib
        import io
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        places = os.path.join(d, 'places.json')
        with open(places, 'w') as f:
            json.dump({'spots': [{'id': 'x', 'name': 'X', 'lat': 38.556, 'lon': -76.415}]}, f)
        out, err = io.StringIO(), io.StringIO()
        argv = ['build.py', '--out', os.path.join(d, 'fc'), '--now', self.NOW, '--places', places]
        with mock.patch.object(build, 'read_ndfd', side_effect=self._fake_ndfd(fail)), \
                mock.patch.object(build, 'read_nwps', side_effect=RuntimeError('no NWPS run')), \
                mock.patch.object(build, 'read_cbofs', side_effect=RuntimeError('no CBOFS run')), \
                mock.patch.object(sys, 'argv', argv), contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            build.main()
        fc = os.path.join(d, 'fc')
        meta = _rj(os.path.join(fc, 'meta.json'))
        idx = _rj(os.path.join(fc, 'tables', 'index.json'))
        tile = _rj(os.path.join(fc, 'tables', idx['x'] + '.json'))
        s = tile['series'][tile['places']['x']['n'][0]]
        return d, fc, meta, s, err.getvalue()

    def test_a_missing_sky_file_still_gives_wind(self):
        d, fc, meta, s, _ = self._build(fail=('sky',))
        self.assertTrue(meta['layers']['wind']['ok'])
        self.assertFalse(meta['layers']['sky']['ok'])
        self.assertIn('sky cover', meta['layers']['sky']['why'])
        self.assertTrue(meta['layers']['pop12']['ok'])
        self.assertEqual(s['v']['wspd'][2], pack.same_steps('wspd', 5.0 * build.KN))
        self.assertTrue(all(v is None for v in s['v']['sky']))  # nothing filled in
        self.assertTrue(os.path.isfile(os.path.join(fc, 'wind', '02.png')))

    def test_a_missing_rain_file_still_gives_wind_and_sky(self):
        d, fc, meta, s, _ = self._build(fail=('pop12',))
        self.assertTrue(meta['layers']['wind']['ok'] and meta['layers']['sky']['ok'])
        self.assertFalse(meta['layers']['pop12']['ok'])
        self.assertEqual(s['pop12'], [])
        self.assertEqual(s['v']['sky'][2], 42)

    def test_each_has_its_own_issue_time_and_steps(self):
        d, fc, meta, s, _ = self._build()
        for name in ('sky', 'pop12'):
            self.assertTrue(meta['layers'][name]['ok'])
            self.assertEqual(meta['layers'][name]['issued'], '2026-12-19T01:00:00Z')
            self.assertNotIn('map', meta['layers'][name])
            self.assertEqual(meta['steps'][name], {'step': 1, 'offset': 0})
        self.assertEqual(meta['format'], 'nvr-hot-forecast/1')

    def test_rain_chance_only_in_its_own_periods(self):
        d, fc, meta, s, _ = self._build()
        # base is 00Z (2 hours before 02Z): periods 00-12Z, 12-24Z, ... in hours from base.
        self.assertEqual(s['pop12'][:3], [[0, 12, 10], [12, 24, 20], [24, 36, 30]])
        self.assertNotIn('pop12', s['v'])  # never in the hourly slots
        self.assertEqual(sorted(s['v']), ['air', 'gust', 'sky', 'wdir', 'wspd'])
        self.assertTrue(all(len(col) == len(meta['table_hours']) for col in s['v'].values()))
        # Sky cover only at the hours the file gives: 3-hourly from 36 hours on.
        hrs = meta['table_hours']
        for h, v in zip(hrs, s['v']['sky']):
            self.assertEqual(v is not None, h - 2 < 36 or (h - 2 < 72 and (h - 2) % 3 == 0), h)

    def test_meta_says_how_wind_squares_meet_the_grid(self):
        from unittest import mock
        self.real_map = True
        d, fc, meta, s, err = self._build()
        w = meta['ndfd_water']
        self.assertEqual(w['cap_km'], 2.5)
        self.assertGreater(w['moved_cells'], 0)
        self.assertLessEqual(w['moved_cells'], w['land_point_squares'])
        self.assertIn('NDFD on the water', err)
        self.assertFalse(any(n.startswith('No water outline') for n in meta['notes']))
        # No outline: every square reads its nearest point, as before, and a note says so.
        with mock.patch.object(build, 'read_outline', return_value=None):
            d, fc, meta, s, err = self._build()
        self.assertEqual(meta['ndfd_water']['moved_cells'], 0)
        self.assertIsNone(meta['ndfd_water']['cap_km'])
        self.assertIn('No water outline: each wind square reads its nearest Weather Service grid point, on land or water.', meta['notes'])

    def test_periods_keep_their_ends(self):
        base = dt.datetime(2026, 12, 19, 0, tzinfo=UTC)
        mk = lambda s0, e: (e, np.zeros((1, 1)), base, s0)  # noqa: E731
        a = mk(base - dt.timedelta(hours=12), base)            # ends at base: before the table
        b = mk(base, base + dt.timedelta(hours=12))
        c = mk(base + dt.timedelta(hours=200), base + dt.timedelta(hours=212))  # after the last slot
        got = build.periods([b, a, c], base, base + dt.timedelta(hours=170))
        self.assertEqual([(p[0], p[1]) for p in got], [(b[3], b[0])])

    def test_sizes_are_logged(self):
        d, fc, meta, s, err = self._build()
        self.assertIn('tables', meta['sizes_kb'])
        self.assertIn('water_tables', meta['sizes_kb'])
        self.assertEqual(meta['sizes_kb']['water_tables'], meta['water']['kb'])
        self.assertTrue(meta['water']['ok'])
        self.assertEqual(meta['water']['tile'], 0.2)
        self.assertEqual(meta['water']['files'], len(_rj(os.path.join(fc, 'water', 'index.json'))))
        self.assertIn('water tables KB', err)
        import whole
        self.assertEqual(whole.missing(fc), [])


class WaterSquares(unittest.TestCase):
    """fc/water/: every water square's table, keyed by the tap card's own square."""

    def _write(self, W, layers, outline=None, pop=None, t=None):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        g, ny, nx = build.GRID, build.NY, build.NX
        info = pack.write_water(d, t[0], t, W, layers, g, ny, nx, 0.2, pop=pop, outline=outline)
        tiles = {k: _rj(os.path.join(d, 'water', k + '.json')) for k in _rj(os.path.join(d, 'water', 'index.json'))}
        return d, info, tiles

    @staticmethod
    def tap_cell(lat, lon, stride):
        # site/map/forecast.js sample(): r = round((lat1 - lat) / d), c = round((lon - lon0) / d), d = step * stride.
        g = build.GRID
        d = g['step'] * stride
        return round((g['lat1'] - lat) / d) * stride, round((lon - g['lon0']) / d) * stride

    def test_the_tap_cards_exact_square_not_a_nearer_wet_one(self):
        g, ny, nx = build.GRID, build.NY, build.NX
        base = dt.datetime(2026, 12, 14, 0, tzinfo=UTC)
        t = [base + dt.timedelta(hours=k) for k in range(3)]
        lat, lon = 38.556, -76.415
        j, i = self.tap_cell(lat, lon, 2)
        wave = np.full((ny, nx), np.nan)
        wave[j, i + 2] = 1.3    # the nearest wet square, one sample east
        wave[j + 4, i] = 2.0
        W = {tt: {'wave': wave, 'per': wave * 3, 'wvdir': wave * 90} for tt in t}
        layers = {'wind': {'ok': False}, 'waves': {'ok': True, 'map': _wind_grid()}, 'current': {'ok': False}, 'water': {'ok': False}}
        d, info, tiles = self._write(W, layers, t=t)
        allw = {c: s for T in tiles.values() for c, s in T['w'].items()}
        self.assertNotIn(f'{j},{i}', allw)          # the tap's own square has no wave value: none shown
        self.assertIn(f'{j},{i + 2}', allw)         # never moved there
        self.assertEqual(allw[f'{j},{i + 2}']['v']['wave'], [1.3, 1.3, 1.3])
        self.assertEqual(len(allw), 2)              # squares with no value in any slot are left out
        # The spot table moves a shore spot to the nearest wet square; the water squares do not.
        tdir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tdir, True)
        pack.write_tables(tdir, base, t, W, layers, {'spots': [{'id': 'x', 'name': 'X', 'lat': lat, 'lon': lon}]}, {'regions': []}, g, ny, nx, 0.2)
        idx = _rj(os.path.join(tdir, 'tables', 'index.json'))
        T = _rj(os.path.join(tdir, 'tables', idx['x'] + '.json'))
        self.assertEqual(T['places']['x']['w'][0], f'w:{j},{i + 2}')
        # ...and where both hold a square, they hold the same values.
        self.assertEqual(T['series'][f'w:{j},{i + 2}']['v'], allw[f'{j},{i + 2}']['v'])
        self.assertEqual(info['squares'], {'w': 2})

    def test_each_file_carries_its_runs_made_time(self):
        g, ny, nx = build.GRID, build.NY, build.NX
        base = dt.datetime(2026, 12, 14, 0, tzinfo=UTC)
        t = [base + dt.timedelta(hours=k) for k in range(2)]
        lat, lon = 38.556, -76.415
        j, i = self.tap_cell(lat, lon, 2)
        wave = np.full((ny, nx), np.nan)
        wave[j, i] = 1.0
        W = {tt: {'wave': wave, 'per': wave, 'wvdir': wave} for tt in t}
        layers = {'wind': {'ok': False}, 'waves': {'ok': True, 'map': _wind_grid()}, 'current': {'ok': False}, 'water': {'ok': False}}
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        pack.write_water(d, base, t, W, layers, g, ny, nx, 0.2, made='2026-12-14T02:10:00Z')
        pack.write_tables(d, base, t, W, layers, {'spots': [{'id': 'x', 'name': 'X', 'lat': lat, 'lon': lon}]}, {'regions': []}, g, ny, nx, 0.2, made='2026-12-14T02:10:00Z')
        for k in _rj(os.path.join(d, 'water', 'index.json')):
            self.assertEqual(_rj(os.path.join(d, 'water', k + '.json'))['made'], '2026-12-14T02:10:00Z')
        idx = _rj(os.path.join(d, 'tables', 'index.json'))
        self.assertEqual(_rj(os.path.join(d, 'tables', idx['x'] + '.json'))['made'], '2026-12-14T02:10:00Z')

    def test_the_file_comes_from_the_squares_own_row_and_column(self):
        g = build.GRID
        self.assertEqual(pack.tile_key(0, 0, g, 0.2), '0-0')
        self.assertEqual(pack.tile_key(19, 20, g, 0.2), '0-1')
        self.assertEqual(pack.tile_key(180, 175, g, 0.2), '9-8')

    def test_wind_squares_only_on_water_and_same_as_the_frames(self):
        g, ny, nx = build.GRID, build.NY, build.NX
        base = dt.datetime(2026, 12, 14, 0, tzinfo=UTC)
        t = [base + dt.timedelta(hours=k) for k in range(3)]
        rng = np.random.default_rng(2)
        W = {tt: {'wspd': rng.uniform(0, 30, (ny, nx)), 'wdir': rng.uniform(0, 360, (ny, nx)), 'gust': rng.uniform(0, 40, (ny, nx)),
                  'air': rng.uniform(30, 60, (ny, nx)), 'sky': rng.uniform(0, 100, (ny, nx))} for tt in t}
        layers = {'wind': {'ok': True, 'map': _wind_grid()}, 'sky': {'ok': True}, 'pop12': {'ok': True},
                  'waves': {'ok': False}, 'current': {'ok': False}, 'water': {'ok': False}}
        # A made-up outline: water only in one small box around Gooses Reef.
        box = dict(lon0=-78.2, lon1=-75.0, lat0=37.4, lat1=40.1)
        img = np.zeros((270, 320), dtype=bool)
        y, x = int((box['lat1'] - 38.556) * 100), int((-76.415 - box['lon0']) * 100)
        img[y, x] = True
        pop = [(base, base + dt.timedelta(hours=12), np.full((ny, nx), 30.0), base)]
        d, info, tiles = self._write(W, layers, outline=(img, box), pop=pop, t=t)
        alln = {c: s for T in tiles.values() for c, s in T['n'].items()}
        j, i = self.tap_cell(38.556, -76.415, 3)
        self.assertIn(f'{j},{i}', alln)
        self.assertLessEqual(len(alln), 4)  # only squares whose area touches the outline's water
        s = alln[f'{j},{i}']
        self.assertEqual(s['pop12'], [[0, 12, 30]])
        self.assertEqual(sorted(s['v']), ['air', 'gust', 'sky', 'wdir', 'wspd'])
        pack.write_frames(d, t, W, layers)
        for k in range(3):
            px = np.array(Image.open(os.path.join(d, 'wind', f'{k:02d}.png')))[j // 3, i // 3]
            self.assertAlmostEqual(float(pack.from_byte('wspd', px[0])), s['v']['wspd'][k])
            self.assertAlmostEqual(float(pack.from_byte('gust', px[2])), s['v']['gust'][k])
        self.assertEqual(s['v']['sky'][0], float(pack.same_steps('sky', W[t[0]]['sky'][j, i])))

    def test_the_real_outline_keeps_open_water_and_drops_land(self):
        outline = build.read_outline('md')
        self.assertIsNotNone(outline)
        g, ny, nx = build.GRID, build.NY, build.NX
        wet = pack.outline_cells(outline, g, ny, nx, 3)
        on = lambda la, lo: wet[self.tap_cell(la, lo, 3)]  # noqa: E731
        self.assertTrue(on(38.556, -76.415))     # Gooses Reef
        self.assertTrue(on(38.30, -76.20))       # open water, mid Bay
        self.assertFalse(on(39.40, -77.30))      # inland Maryland (Frederick County)
        self.assertGreater(int(wet.sum()), 500)
        self.assertLess(int(wet.sum()), int(((ny + 2) // 3) * ((nx + 2) // 3)))


class WholeWater(unittest.TestCase):
    def test_water_files_are_part_of_a_whole_forecast(self):
        import whole
        with tempfile.TemporaryDirectory() as d:
            os.makedirs(os.path.join(d, 'tables'))
            os.makedirs(os.path.join(d, 'water'))
            with open(os.path.join(d, 'tables', 'index.json'), 'w') as f:
                json.dump({}, f)
            with open(os.path.join(d, 'meta.json'), 'w') as f:
                json.dump({'layers': {}}, f)
            self.assertEqual(whole.missing(d), [])  # built before water squares: whole as before
            with open(os.path.join(d, 'meta.json'), 'w') as f:
                json.dump({'layers': {}, 'water': {'ok': True}}, f)
            self.assertEqual(whole.missing(d), ['water/index.json'])
            with open(os.path.join(d, 'water', 'index.json'), 'w') as f:
                json.dump(['1-2', '1-3'], f)
            open(os.path.join(d, 'water', '1-2.json'), 'w').close()
            self.assertEqual(whole.missing(d), ['water/1-3.json'])
            open(os.path.join(d, 'water', '1-3.json'), 'w').close()
            self.assertEqual(whole.missing(d), [])


class EarlierHours(unittest.TestCase):
    """The table hours before the newest days 1-3 file starts: each from the
    newest earlier file that holds it (forecast/build.py read_earlier)."""

    NOW = dt.datetime(2026, 12, 19, 9, 33, tzinfo=UTC)
    DAY = 'wmo/sky/2026/12/19/YAUZ98_KWBN_20261219'
    # Today's files as the bucket lists them: a file ending :16 is the
    # HH:30 issue, from the next hour; one ending :46 or :47 (and :06) the
    # issue on the next hour or half hour, as seen on 19 Dec 2026.
    FILES = {'0546': (6, 0, 7), '0606': (6, 30, 7), '0647': (7, 0, 8), '0716': (7, 30, 8), '0746': (8, 0, 9),
             '0816': (8, 30, 9), '0846': (9, 0, 10), '0916': (9, 30, 10), '0946': (10, 0, 11)}

    def _world(self, broken=(), listing_fails=False):
        from unittest import mock
        T = lambda h, mi=0: dt.datetime(2026, 12, 19, h, mi, tzinfo=UTC)  # noqa: E731
        files = {}
        for k, (ih, im, first) in self.FILES.items():
            issue = T(ih, im)
            files[self.DAY + k] = [(T(first) + dt.timedelta(hours=j), np.full((1, 1), ih * 100.0 + im), issue, T(first) + dt.timedelta(hours=j)) for j in range(30)]
        late = T(3)  # the days 4-7 file
        files['wmo/sky/2026/12/19/YAUZ97_KWBN_202612190534'] = [(T(0) + dt.timedelta(hours=h), np.full((1, 1), 1.0), late, T(0) + dt.timedelta(hours=h)) for h in range(78, 170, 6)]
        self.looked, self.decoded, self.whole = [], [], []

        def keys(elem, header, day):
            if listing_fails and day.day == 18:
                raise RuntimeError('listing failed')
            if day.day != 19:
                return []
            return sorted(k for k in files if header in k)

        def read_file(key, tmp, mapping):
            self.whole.append(key[-4:])
            return list(files[key]), 'map'

        def head(key):
            self.looked.append(key[-4:])
            if key[-4:] in broken:
                raise RuntimeError('byte range not served (HTTP 404)')
            yield from files[key]

        def decode(raw, mapping):
            self.decoded.append(raw)
            return raw, mapping

        return mock.patch.multiple(build, ndfd_keys=keys, read_file=read_file, head_messages=head, decode_message=decode)

    def _read(self, need_from, **kw):
        import contextlib
        import io
        err = io.StringIO()
        with self._world(**kw), contextlib.redirect_stderr(err):
            out, issued, _ = build.read_ndfd(self.NOW, '/nonexistent', build.NDFD_SKY, None, need_from=need_from)
        by_hour = {m[0].hour: m[2].strftime('%H%M') for m in out['sky'] if m[0].day == 19}
        return by_hour, issued, err.getvalue()

    def test_each_early_hour_from_the_newest_issue_that_holds_it(self):
        got, issued, log = self._read(dt.datetime(2026, 12, 19, 7, tzinfo=UTC))
        self.assertEqual(issued, dt.datetime(2026, 12, 19, 9, 30, tzinfo=UTC))  # the main file only
        self.assertEqual((got[7], got[8], got[9]), ('0630', '0730', '0830'))
        self.assertEqual(got[10], '0930')  # the newest file's own hours are untouched
        self.assertEqual(sorted(self.whole), ['0534', '0916'])  # only the main files are downloaded whole
        # Walking back stopped once 07Z was covered: 0546 was never looked at.
        self.assertEqual(self.looked, ['0846', '0816', '0746', '0716', '0647', '0606'])
        # Only the messages needed, plus the first one not needed, are read.
        self.assertEqual(len(self.decoded), 9)
        self.assertIn('3 hours before the newest file from 202612190816, 202612190716, 202612190606 (6 looked at, 3 messages', log)

    def test_walking_back_stops_once_covered(self):
        got, _, _ = self._read(dt.datetime(2026, 12, 19, 9, tzinfo=UTC))
        self.assertEqual(got[9], '0830')
        self.assertNotIn(8, got)
        self.assertEqual(self.looked, ['0846', '0816'])
        # Nothing before the newest file: no earlier file at all.
        got, _, _ = self._read(dt.datetime(2026, 12, 19, 10, tzinfo=UTC))
        self.assertEqual(self.looked, [])

    def test_the_cap(self):
        from unittest import mock
        with mock.patch.object(build, 'EARLY_KEYS', 3):
            got, _, log = self._read(dt.datetime(2026, 12, 19, 7, tzinfo=UTC))
        self.assertEqual(self.looked, ['0846', '0816', '0746'])
        self.assertEqual(got[9], '0830')
        self.assertNotIn(8, got)  # left empty, never filled in
        self.assertNotIn(7, got)
        self.assertIn('stopped after 3 earlier files; 2026-12-19T07:00:00Z, 2026-12-19T08:00:00Z left empty', log)

    def test_a_missing_earlier_file_does_not_stop_the_element(self):
        got, issued, log = self._read(dt.datetime(2026, 12, 19, 7, tzinfo=UTC), broken=('0816', '0716'))
        # 09Z and 08Z from the next newest files that hold them.
        self.assertEqual((got[7], got[8], got[9], got[10]), ('0630', '0700', '0800', '0930'))
        self.assertIn('earlier file ' + self.DAY + '0816 could not be read', log)

    def test_a_failed_listing_of_yesterday_keeps_what_today_gave(self):
        got, _, log = self._read(dt.datetime(2026, 12, 19, 5, tzinfo=UTC), listing_fails=True)
        self.assertEqual(got[7], '0630')
        self.assertNotIn(5, got)
        self.assertIn('could not be listed', log)
        self.assertIn('no earlier file holds 2026-12-19T05:00:00Z, 2026-12-19T06:00:00Z', log)

    def test_rain_chance_periods(self):
        from unittest import mock
        T = lambda d, h, mi=0: dt.datetime(2026, 12, d, h, mi, tzinfo=UTC)  # noqa: E731
        P = lambda s0, iss, v: (s0 + dt.timedelta(hours=12), np.full((1, 1), v), iss, s0)  # noqa: E731
        files = {'p/YDUZ98_KWBN_202612190916': [P(T(19, 12), T(19, 9, 30), 30), P(T(20, 0), T(19, 9, 30), 40)],
                 'p/YDUZ98_KWBN_202612190816': [P(T(19, 12), T(19, 8, 30), 20)],
                 'p/YDUZ98_KWBN_202612190616': [P(T(19, 0), T(19, 6, 30), 10), P(T(19, 12), T(19, 6, 30), 15)],
                 'p/YDUZ97_KWBN_202612190534': [P(T(22, 0), T(19, 6), 50)]}
        looked = []

        def head(key):
            looked.append(key[-4:])
            yield from files[key]
        import contextlib
        import io
        with mock.patch.multiple(build, ndfd_keys=lambda e, h, d: sorted(k for k in files if h in k) if d.day == 19 else [],
                                 read_file=lambda k, t, m: (list(files[k]), 'map'), head_messages=head,
                                 decode_message=lambda raw, m: (raw, m)), contextlib.redirect_stderr(io.StringIO()):
            out, issued, _ = build.read_ndfd(self.NOW, '/x', build.NDFD_POP, None, need_from=T(19, 7))
        got = [(m[3].hour, m[0].hour, int(m[1][0, 0])) for m in out['pop12']]
        # The period running 00-12Z comes from the newest earlier file that
        # has it; 12Z-00Z stays the main file's own.
        self.assertEqual(got[:3], [(0, 12, 10), (12, 0, 30), (0, 12, 40)])
        self.assertEqual(looked, ['0816', '0616'])
        periods = build.periods(out['pop12'], T(19, 7), T(26, 0))
        self.assertEqual([(p[0].hour, p[1].hour) for p in periods][:2], [(0, 12), (12, 0)])

    def test_messages_are_read_by_byte_range_and_only_as_needed(self):
        from unittest import mock

        def msg(body):
            body += b'7777'
            return b'GRIB\0\0\0\x02' + (16 + len(body)).to_bytes(8, 'big') + body

        def wmo(n):  # the WMO heading before each message, as in the bucket
            return b'****0000629344****\nYAUB1%d KWBN 191016\r\r\n' % n
        m = [msg(b'a' * 400), msg(b'b' * 20), msg(b'c' * 300)]
        blob = wmo(2) + m[0] + wmo(3) + m[1] + wmo(4) + m[2]
        asked = []

        class R:
            def __init__(self, content, code=206):
                self.content, self.status_code = content, code

        def get(url, headers=None, **kw):
            a, b = map(int, headers['Range'][6:].split('-'))
            asked.append((a, b))
            return R(blob[a:b + 1])
        with mock.patch.object(build, 'get', side_effect=get):
            self.assertEqual(list(build.head_messages('k')), m)
            asked.clear()
            g = build.head_messages('k')
            self.assertEqual(next(g), m[0])
            # The start of the file, then the first message and the next heading only.
            self.assertEqual(asked, [(0, build.HEAD - 1), (40, 40 + len(m[0]) + build.HEAD - 1)])
        with mock.patch.object(build, 'get', return_value=R(blob, 200)):
            with self.assertRaises(RuntimeError):
                next(build.head_messages('k'))  # a whole file instead of a range is refused, not read


class GridpointCheck(unittest.TestCase):
    """check.py: only the hours from our main issue are graded, and an hour
    the Weather Service updated after our build is an update, not a fault."""

    def _run(self, ours_sky, ours_wind, update='2026-12-19T10:32:09+00:00', made='2026-12-19T09:41:00Z'):
        from unittest import mock
        base = dt.datetime(2026, 12, 19, 7, tzinfo=UTC)
        hrs = list(range(10))
        earlier = {build.iso(base + dt.timedelta(hours=h)): '2026-12-19T06:30:00Z' for h in (0, 1, 2, 8, 9)}
        meta = {'base': build.iso(base), 'table_hours': hrs, 'made': made,
                'layers': {'wind': {'ok': True, 'issued': '2026-12-19T09:30:00Z', 'earlier': earlier},
                           'sky': {'ok': True, 'issued': '2026-12-19T09:30:00Z', 'earlier': earlier}}}
        n = len(hrs)
        tiles = {'t': {'places': {'buoy:B': {'n': ['n:0,0']}},
                       'series': {'n:0,0': {'src': [38.5, -76.4], 'v': {'wspd': ours_wind, 'gust': [None] * n, 'air': [None] * n, 'sky': ours_sky}}}}}

        def vals(v):
            return {'values': [{'validTime': (base + dt.timedelta(hours=h)).isoformat() + '/PT1H', 'value': v} for h in hrs]}
        grid = {'updateTime': update, 'windSpeed': vals(18.52), 'windGust': {'values': []},
                'temperature': {'values': []}, 'skyCover': vals(80)}
        pts = {'gridId': 'LWX', 'gridX': 1, 'gridY': 2, 'forecastGridData': 'grid'}

        class R:
            def __init__(self, j):
                self.j = j

            def json(self):
                return {'properties': self.j}
        with mock.patch.object(check.requests.Session, 'get', side_effect=lambda url, **kw: R(grid if url == 'grid' else pts)):
            out = []
            bad = check.check_gridpoint(meta, tiles, out, ['B'])
        return bad, out

    OLDER = '2026-12-19T09:00:00+00:00'  # the API copy before our issue and build

    def test_earlier_hours_never_fail_and_read_as_updated(self):
        # Every earlier-issue hour differs (5 of 10, more than a fifth); the main issue's agree.
        sky = [10, 10, 10, 80, 80, 80, 80, 80, 10, 10]
        wind = [1, 1, 1, 10, 10, 10, 10, 10, 1, 1]
        for update in (None, self.OLDER):
            bad, out = self._run(sky, wind, **({'update': update} if update else {}))
            self.assertEqual(bad, 0, out)
            self.assertIn('5 values agree', out[0])
            self.assertIn('; earlier issue hours (not graded): 0 agree, 5 updated since that issue', out[0])
            sky_line = next(i for i, l in enumerate(out) if 'sky cover' in l)
            self.assertIn('5 hours agree within 5%', out[sky_line])
            self.assertIn('earlier issue hours (not graded): 0 agree, 5 updated since that issue', out[sky_line])
            self.assertTrue(all(l.startswith('  (updated since)') for l in out[1:sky_line] + out[sky_line + 1:]), out)
            self.assertEqual(out[sky_line + 1], '  (updated since) skyCover 19 07Z (ours issued 2026-12-19T06:30Z)')
            self.assertFalse(any('differ;' in l and ' 0 differ' not in l for l in out), out)
            self.assertFalse(any('not graded, the website' in l or 'theirs' in l for l in out), out)

    def test_api_newer_than_build_changed_hours_are_updates_not_failures(self):
        # Every main-issue hour changed after our build: updated, not wrong.
        bad, out = self._run([10] * 10, [1] * 10)
        self.assertEqual(bad, 0, out)
        self.assertTrue(all('differ' not in l and 'conflict' not in l and 'theirs' not in l for l in out), out)
        self.assertEqual(out[0], 'NWS grid at buoy B (LWX 1,2, ours issued 2026-12-19T09:30Z): 0 values agree, '
                                 '5 updated by the Weather Service since this build (its update 2026-12-19T10:32Z); '
                                 'earlier issue hours (not graded): 0 agree, 5 updated since that issue')
        sky_line = next(i for i, l in enumerate(out) if 'sky cover' in l)
        self.assertIn('0 hours agree within 5%, 5 updated by the Weather Service since this build (its update 2026-12-19T10:32Z)', out[sky_line])
        self.assertIn('  (updated since) windSpeed 19 10Z', out)

    def test_api_newer_than_issue_but_not_build_still_differs(self):
        # Our build was made after the API's update: a difference is real.
        bad, out = self._run([80] * 10, [10, 10, 10, 1, 1, 10, 10, 10, 10, 10], made='2026-12-19T10:40:00Z')
        self.assertEqual(bad, 1, out)
        self.assertIn('3 values agree, 2 differ', out[0])

    def test_api_older_main_issue_differences_still_fail_and_print_in_their_own_section(self):
        sky = [80, 80, 80, 10, 10, 80, 80, 80, 80, 80]  # 2 of 5 main hours differ
        wind = [10] * 10
        bad, out = self._run(sky, wind, update=self.OLDER)
        self.assertEqual(bad, 1, out)
        sky_line = next(i for i, l in enumerate(out) if 'sky cover' in l)
        self.assertIn('3 hours agree within 5%, 2 differ;', out[sky_line])
        self.assertIn('their copy 2026-12-19T09:00Z', out[sky_line])
        self.assertEqual(out[sky_line + 1:], ['  skyCover 19 10Z ours 10 theirs 80.0', '  skyCover 19 11Z ours 10 theirs 80.0'])
        self.assertTrue(all('skyCover' not in l for l in out[:sky_line]))
        bad, out = self._run([80] * 10, [10, 10, 10, 1, 1, 10, 10, 10, 10, 10], update=self.OLDER)
        self.assertEqual(bad, 1, out)
        self.assertIn('3 values agree, 2 differ;', out[0])
        self.assertEqual(out[1], '  windSpeed 19 10Z ours 1 theirs 10.0')


class WaterSide(unittest.TestCase):
    """A water square whose nearest NDFD point is on land reads the nearest
    NDFD point on water within 2.5 km instead (forecast/build.py water_side)."""

    # A made-up outline over Maryland's grid: land west of -76.50, water east.
    @staticmethod
    def outline():
        g = build.GRID
        box = dict(lon0=g['lon0'] - 0.1, lon1=g['lon1'] + 0.1, lat0=g['lat0'] - 0.1, lat1=g['lat1'] + 0.1)
        w, h = 2000, 2000
        img = np.zeros((h, w), dtype=bool)
        x = int((-76.50 - box['lon0']) / (box['lon1'] - box['lon0']) * w)
        img[:, x:] = True
        return img, box

    @staticmethod
    def square(lat, lon):
        return pack.cell_of(lat, lon, build.GRID, build.NY, build.NX, pack.GROUP_STRIDE['n'])

    def _map(self, la, lo, outline):
        import contextlib
        import io
        with contextlib.redirect_stderr(io.StringIO()):
            return build.water_side(build.nearest_map(np.array(la), np.array(lo)), outline)

    def test_a_land_point_is_swapped_for_a_water_point_within_the_cap(self):
        j, i = self.square(38.50, -76.49)  # a water square, 0.02 degree east of the shore
        la, lo = build.LATS[j], build.LONS[i]
        # Nearest: a land point 0.015 degree west (about 1.3 km); a water
        # point 0.02 degree east (about 1.7 km).
        m = self._map([la, la], [lo - 0.015, lo + 0.02], self.outline())
        self.assertEqual(m[0][j, i], 1)
        self.assertEqual(m[4]['cap_km'], 2.5)
        self.assertGreaterEqual(m[4]['moved_cells'], 1)
        # The same point, unblended: the tables' source is the water point.
        self.assertEqual(pack.source_point({'wind': {'map': m}}, 'n', j, i), (float(la), float(lo + 0.02)))

    def test_not_swapped_beyond_the_cap(self):
        j, i = self.square(38.50, -76.49)
        la, lo = build.LATS[j], build.LONS[i]
        # The water point 0.032 degree east is about 2.8 km away: too far.
        self.assertGreater(float(build.km(la, lo, la, lo + 0.032)), 2.5)
        m = self._map([la, la], [lo - 0.015, lo + 0.032], self.outline())
        self.assertEqual(m[0][j, i], 0)

    def test_land_squares_and_water_points_unchanged(self):
        # Points every 0.025 degree, one column just on land at -76.501.
        la_, lo_ = np.meshgrid(np.arange(37.8, 39.7, 0.025), np.arange(-77.501, -75.6, 0.025), indexing='ij')
        base = build.nearest_map(la_, lo_)
        m = self._map(la_, lo_, self.outline())
        changed = m[0] != base[0]
        self.assertTrue(changed.any())
        # Only water squares whose nearest point is on land change, and each
        # to a water point within 2.5 km of its centre.
        wet_sq = pack.outline_cells(self.outline(), build.GRID, build.NY, build.NX, 3)
        wet_pt = build.on_water(self.outline(), base[2], base[3])
        self.assertFalse((changed & ~(wet_sq & ~wet_pt[base[0]])).any())
        jj, ii = np.nonzero(changed)
        self.assertTrue(wet_pt[m[0][jj, ii]].all())
        self.assertLessEqual(float(build.km(build.LATS[jj], build.LONS[ii], base[2][m[0][jj, ii]], base[3][m[0][jj, ii]]).max()), 2.5)
        j, i = self.square(38.50, -77.20)  # inland: unchanged
        self.assertEqual(m[0][j, i], base[0][j, i])

    def test_no_outline_is_as_before(self):
        la_, lo_ = np.meshgrid(np.arange(37.8, 39.7, 0.0225), np.arange(-77.5, -75.6, 0.0225), indexing='ij')
        base = build.nearest_map(la_, lo_)
        m = build.water_side(base, None)
        self.assertTrue((m[0] == base[0]).all())
        self.assertEqual(m[4]['moved_cells'], 0)

    def test_every_element_shares_the_mapping(self):
        # Two real GRIB messages on one made-up grid (a land point and a
        # water point beside a water square): the first makes the mapping,
        # the second (another element or an earlier issue) reuses it.
        import eccodes
        j, i = self.square(38.50, -76.49)
        la, lo = float(build.LATS[j]), float(build.LONS[i])
        h = eccodes.codes_grib_new_from_samples('regular_ll_sfc_grib2')
        eccodes.codes_set_long(h, 'Ni', 2)
        eccodes.codes_set_long(h, 'Nj', 1)
        eccodes.codes_set(h, 'latitudeOfFirstGridPointInDegrees', la)
        eccodes.codes_set(h, 'latitudeOfLastGridPointInDegrees', la)
        eccodes.codes_set(h, 'longitudeOfFirstGridPointInDegrees', lo - 0.015 + 360)
        eccodes.codes_set(h, 'longitudeOfLastGridPointInDegrees', lo + 0.02 + 360)
        eccodes.codes_set(h, 'iDirectionIncrementInDegrees', 0.035)
        eccodes.codes_set_values(h, [1.0, 2.0])
        raw1 = eccodes.codes_get_message(h)
        eccodes.codes_set_values(h, [3.0, 4.0])
        raw2 = eccodes.codes_get_message(h)
        eccodes.codes_release(h)
        import contextlib
        import io
        from unittest import mock
        with mock.patch.object(build, 'NDFD_OUTLINE', self.outline()), contextlib.redirect_stderr(io.StringIO()):
            m1, mapping = build.decode_message(raw1, None)
            m2, mapping2 = build.decode_message(raw2, mapping)
        self.assertIs(mapping2, mapping)
        self.assertEqual(mapping[4]['cap_km'], 2.5)
        self.assertEqual((m1[1][j, i], m2[1][j, i]), (2.0, 4.0))  # the water point's own values
        with mock.patch.object(build, 'NDFD_OUTLINE', None):
            m0, _ = build.decode_message(raw1, None)
        self.assertEqual(m0[1][j, i], 1.0)  # no outline: the nearest point, as before

    def test_the_real_outline_moves_squares_off_land(self):
        outline = build.read_outline('md')
        self.assertIsNotNone(outline)
        self.assertTrue(build.on_water(outline, 38.556, -76.415))   # Gooses Reef
        self.assertFalse(build.on_water(outline, 39.40, -77.30))   # Frederick County


class RowScan(unittest.TestCase):
    def test_reversed_rows_are_put_back(self):
        # Map order 0..11 in 3 rows of 4; stored with rows 1 reversed.
        stored = [0, 1, 2, 3, 7, 6, 5, 4, 8, 9, 10, 11]
        self.assertEqual(list(build.unscan_rows(stored, 4, 3)), list(range(12)))


if __name__ == '__main__':
    unittest.main()
