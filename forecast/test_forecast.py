"""Tests for the forecast packing, on made-up fields with known answers.
The real sources are checked by check.py after each build."""
import datetime as dt
import json
import math
import os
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

        meta = json.dumps({'made': 'x', 'layers': {'wind': {'frames': [1]}}}).encode()
        def get(url, timeout):
            calls.append(url)
            rel = url.split('/fc/', 1)[1]
            if rel == 'meta.json':
                return R(200, meta)
            if rel == 'tables/index.json':
                return R(200, b'{"a": "0-1"}')
            return R(answers.pop(0) if answers and rel == 'wind/01.png' else 200, b'x')
        with tempfile.TemporaryDirectory() as out, mock.patch.object(keep_live.requests.Session, 'get', side_effect=get), mock.patch.object(keep_live.time, 'sleep'):
            keep_live.main(out)
            return calls, os.path.isfile(os.path.join(out, 'tables', '0-1.json'))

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


class RowScan(unittest.TestCase):
    def test_reversed_rows_are_put_back(self):
        # Map order 0..11 in 3 rows of 4; stored with rows 1 reversed.
        stored = [0, 1, 2, 3, 7, 6, 5, 4, 8, 9, 10, 11]
        self.assertEqual(list(build.unscan_rows(stored, 4, 3)), list(range(12)))


if __name__ == '__main__':
    unittest.main()
