"""Tests for the forecast packing, on made-up fields with known answers.
The real sources are checked by check.py after each build."""
import datetime as dt
import json
import os
import sys
import tempfile
import unittest

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build  # noqa: E402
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
            tiles = [json.load(open(os.path.join(d, 'tables', f))) for f in os.listdir(os.path.join(d, 'tables'))]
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


class RowScan(unittest.TestCase):
    def test_reversed_rows_are_put_back(self):
        # Map order 0..11 in 3 rows of 4; stored with rows 1 reversed.
        stored = [0, 1, 2, 3, 7, 6, 5, 4, 8, 9, 10, 11]
        self.assertEqual(list(build.unscan_rows(stored, 4, 3)), list(range(12)))


if __name__ == '__main__':
    unittest.main()
