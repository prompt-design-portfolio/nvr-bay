"""P0: the contracts in tools/relief/contract.py and the defaults in config.json."""
import copy
import json
import os
import subprocess
import sys
import tempfile
import unittest

import contract as c

try:
    import numpy as np
except ImportError:  # the stdlib parts still run
    np = None
try:
    import PIL  # noqa: F401
    HAVE_PIL = True
except ImportError:
    HAVE_PIL = False

need_numpy = unittest.skipUnless(np is not None, 'numpy is not installed')
need_pil = unittest.skipUnless(np is not None and HAVE_PIL, 'numpy and Pillow are not installed')


def read_json(path):
    with open(path, encoding='utf-8') as f: return json.load(f)


def read_bytes(path):
    with open(path, 'rb') as f: return f.read()


def raw_config(): return read_json(c.CONFIG_PATH)


class Defaults(unittest.TestCase):
    def test_defaults_are_the_owners_recommendations(self):
        cfg = c.load_config()
        self.assertEqual(cfg['option'], 'A')
        self.assertEqual(cfg['shore'], {'mode': 'even', 'keep': 0.55, 'floor': 0.25})
        self.assertEqual(cfg['coverage'], 'all')
        self.assertEqual(cfg['blank_licence'], 'ocs_only')
        self.assertEqual(cfg['under_forecast'], 0.35)
        self.assertEqual(cfg['low_zoom'], 'render')
        self.assertEqual(cfg['samples'], 32)
        for k, v in c.RECOMMENDED.items(): self.assertEqual(cfg[k], v, k)

    def test_confirmed_by_the_owners_on_24_dec_2026(self):
        cfg = c.load_config()
        self.assertIs(cfg['status']['owners_confirmed'], True)
        self.assertRegex(cfg['status']['note'], r'(?i)approved')
        self.assertIn('24 Dec 2026', cfg['status']['note'])

    def test_render_constants_match_stage_1(self):
        cfg = c.load_config()
        self.assertEqual((cfg['relief']['exag'], cfg['relief']['plateau_m'], cfg['relief']['bank_m']), (60, 2, 12))
        self.assertEqual((cfg['sun']['azimuth'], cfg['sun']['elevation'], cfg['sun']['angle'], cfg['sun']['energy']), (315, 32, 7, 3))
        self.assertEqual((cfg['render']['seed'], cfg['render']['threads'], cfg['mesh']['feather_px']), (1, 4, 32))
        self.assertEqual(cfg['webp'], {'quality': 85, 'alpha_quality': 100, 'method': 6, 'exact': False})
        self.assertEqual((cfg['pack']['file_cap_bytes'], cfg['pack']['total_cap_bytes']), (45_000_000, 200_000_000))
        proto = read_json(os.path.join(c.HERE, 'prototype', 'cfg.json'))
        self.assertEqual(cfg['samples'], proto['samples'])
        self.assertEqual(cfg['sky']['colour'], proto['sky'])
        self.assertEqual(cfg['sky']['strength'], proto['sky_strength'])
        self.assertEqual(cfg['render']['albedo'], proto['albedo'])
        self.assertEqual(cfg['render']['bounces'], proto['bounces'])

    def test_every_key_is_documented(self):
        with open(os.path.join(c.HERE, 'README.md'), encoding='utf-8') as f: readme = f.read()

        def paths(o, pre=''):
            for k, v in o.items():
                if k.startswith('_'): continue
                yield pre + k
                if isinstance(v, dict) and k != 'status': yield from paths(v, pre + k + '.')
        for p in paths(raw_config()):
            self.assertIn(f'`{p}`', readme, f'{p} has no entry in tools/relief/README.md')


class Settings(unittest.TestCase):
    def bad(self, change):
        cfg = raw_config(); change(cfg)
        return c.validate_config(cfg)

    def test_good(self):
        self.assertEqual(c.validate_config(raw_config()), [])

    def test_refused(self):
        cases = [
            lambda d: d.update(option='C'),
            lambda d: d['shore'].update(keep=1.5),
            lambda d: d['shore'].update(mode='soft'),
            lambda d: d.update(coverage='ocean'),
            lambda d: d.update(blank_licence='any'),
            lambda d: d.update(under_forecast=-0.1),
            lambda d: d.update(low_zoom='skip'),
            lambda d: d.update(samples=16.5),
            lambda d: d.update(samples=True),
            lambda d: d.update(extra=1),
            lambda d: d.pop('sky'),
            lambda d: d['webp'].update(alpha_quality=90),
            lambda d: d['mesh'].update(ring2_k=3),
            lambda d: d['pack'].update(file_cap_bytes=50_000_000),
            lambda d: d['pack'].update(bands=[[388, 391], [393, 399]]),
            lambda d: d['colour'].update(ramp_hex=d['colour']['ramp_hex'][:-1]),
            lambda d: d['colour'].update(ramp_hex=['#5FA6C4'] * 8),
            lambda d: d['bundle'].update(depth_max_m=40),
            lambda d: d['sun'].update(azimuth=300),
            lambda d: d['relief'].update(rim_mean_px=4),
            lambda d: d['prep']['stripe'].update(interleave_share=[0.04, 0]),
            lambda d: d.update(format=2),
        ]
        for i, f in enumerate(cases):
            self.assertTrue(self.bad(f), f'case {i} was accepted')

    def test_accepted_alternatives(self):
        for f in (lambda d: d.update(option='B'), lambda d: d['shore'].update(mode='step'), lambda d: d['shore'].update(keep=1.0),
                  lambda d: d.update(coverage='bay'), lambda d: d.update(blank_licence='never'), lambda d: d.update(low_zoom='halve'),
                  lambda d: d.update(samples=16), lambda d: d['pack'].update(bands=[[388, 391], [392, 399]]),
                  lambda d: d['gates'].update(seam_p999_de=2.5), lambda d: d.update(_note='a note')):
            self.assertEqual(self.bad(f), [])

    def test_bad_file_stops_with_usage(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, 'config.json')
            cfg = raw_config(); cfg['option'] = 'Z'
            with open(p, 'w') as f: f.write(json.dumps(cfg))
            with self.assertRaises(c.BuildStop) as e: c.load_config(p)
            self.assertEqual(e.exception.code, c.EXIT_USAGE)

    def test_manifest_settings_leave_out_runtime_keys(self):
        cfg = c.load_config(); s = c.manifest_settings(cfg)
        for k in c.RUNTIME_KEYS: self.assertNotIn(k, s)
        self.assertEqual(s['option'], 'A'); self.assertEqual(s['samples'], 32)
        self.assertNotIn('_about', json.dumps(s))

    def test_settings_carry_no_depth_figure(self):
        import re
        text = c.canonical_json(c.manifest_settings(c.load_config())).decode() + c.ATTRIBUTION
        self.assertIsNone(re.search(r'\d\s*(m|ft|metres|meters|feet)\b', text, re.I))

    def test_config_subset(self):
        cfg = c.load_config()
        sub = c.config_subset(cfg, ('shore.mode', 'grid', 'prep.coarse_cell_px'))
        self.assertEqual(sub, {'shore': {'mode': 'even'}, 'grid': cfg['grid'], 'prep': {'coarse_cell_px': 16}})
        self.assertEqual(c.config_subset(cfg, ('*',)), cfg)

    def test_every_step_reads_real_keys(self):
        cfg = c.load_config()
        for s in c.STEPS:
            c.config_subset(cfg, s['reads'])  # KeyError if a key is not in config.json
            for n in s['needs']: self.assertLess(c.STEP_NAMES.index(n), c.STEP_NAMES.index(s['name']), (s['name'], n))
            self.assertIn(s['per'], ('once', 'level', 'water', 'window', 'block'))
            self.assertIsInstance(s['lock'], bool)
            self.assertTrue(s['code'] and all(f.endswith('.py') for f in s['code']))
        self.assertEqual(len(set(c.STEP_NAMES)), len(c.STEPS))


class Grid(unittest.TestCase):
    def setUp(self): self.cfg = c.load_config()

    def test_cell_and_reach(self):
        self.assertAlmostEqual(c.cell_m(self.cfg, 'fine'), 3.7575058, places=6)
        self.assertAlmostEqual(c.cell_m(self.cfg, 'low'), 3.7575058 * 8, places=5)
        self.assertEqual(c.reach_px(self.cfg, 'fine'), (896, 256))
        self.assertEqual(c.reach_px(self.cfg, 'low'), (128, 64))
        self.assertEqual(c.window_region(self.cfg, 'fine', 583, 777), (777 * 4096 - 896, 583 * 4096 - 896, 5248))
        self.assertEqual(c.window_region(self.cfg, 'low', 72, 97)[2], 4288)
        self.assertEqual(c.block_camera(self.cfg, 'fine', 2333, 3110), (3110 * 1024 - 32, 2333 * 1024 - 32, 1088))
        for lv in ('fine', 'low'):
            nw, se = c.reach_px(self.cfg, lv)
            self.assertEqual((nw % 64, se % 64), (0, 0))

    def test_box_tiles(self):
        box = c.EXAMPLE_BOX
        want = {7: (36, 48, 38, 50), 10: (291, 388, 298, 400), 11: (583, 777, 596, 800), 12: (1166, 1555, 1192, 1600),
                13: (2333, 3110, 2383, 3200), 14: (4666, 6221, 4766, 6400)}
        for z, t in want.items(): self.assertEqual(c.box_tiles(box, z), t, z)
        self.assertEqual(len(c.water_tiles(box, 'fine')), 26 * 45)
        self.assertEqual(c.water_tiles(box, 'fine')[:2], [(12, 1166, 1555), (12, 1167, 1555)])

    def test_levels_and_tiles(self):
        f, l = c.LEVELS['fine'], c.LEVELS['low']
        self.assertEqual((f.zt, f.zb, f.zw, f.scale), (12, 13, 11, 1))
        self.assertEqual((l.zt, l.zb, l.zw, l.scale), (9, 10, 8, 8))
        self.assertEqual(c.tile_px('fine', 12, 3, 5), (5 * 2048, 3 * 2048, 2048))
        self.assertEqual(c.tile_px('fine', 14, 3, 5), (5 * 512, 3 * 512, 512))
        self.assertEqual(c.tile_px('low', 8, 1, 1), (4096, 4096, 4096))
        with self.assertRaises(ValueError): c.tile_px('low', 12, 0, 0)
        self.assertEqual(c.children(11, 1, 2, 12), [(12, 2, 4), (12, 3, 4), (12, 2, 5), (12, 3, 5)])
        self.assertEqual(c.parent(14, 4667, 6300, 10), (10, 291, 393))
        self.assertEqual(c.z10_row(14, 6300), 393)
        self.assertEqual(c.z10_row(10, 393), 393)
        with self.assertRaises(ValueError): c.z10_row(9, 1)
        self.assertEqual(c.window_of_block(2335, 3113), (583, 778))
        self.assertEqual(len(c.blocks_of_window(583, 778)), 16)
        self.assertEqual(c.neighbours(5, 5)[0], (4, 4)); self.assertEqual(len(c.neighbours(5, 5)), 8)
        self.assertEqual(c.coverage_index('fine', 17), 2); self.assertEqual(c.coverage_index('low', 17), 17)

    def test_unit_ids(self):
        self.assertEqual(c.unit_id(), 'all'); self.assertEqual(c.unit_id('low'), 'low')
        self.assertEqual(c.unit_id('fine', 13, 2333, 3110), 'fine/13-2333-3110')
        self.assertEqual(c.parse_unit('fine/13-2333-3110'), ('fine', 13, 2333, 3110))
        self.assertEqual(c.parse_unit('all'), (None,)); self.assertEqual(c.parse_unit('low'), ('low',))
        with self.assertRaises(ValueError): c.parse_unit('mid/1-2-3')
        self.assertEqual(c.prep_path('fine', 11, 583, 777), 'prep/fine/11-583-777.npz')
        self.assertEqual(c.tile_path(14, 4666, 6221), 'tiles/14/4666/6221.webp')
        self.assertEqual(c.done_path('render', 'fine/13-1-2'), 'done/render/fine/13-1-2.json')

    def test_units_and_needs(self):
        cfg = self.cfg; box = [-76.5, 38.9, -76.4, 39.0]
        fine_w = c.water_tiles(box, 'fine')
        blocks = sorted({(13, x, y) for _, tx, ty in fine_w for (_, x, y) in c.children(12, tx, ty, 13)}, key=lambda t: (t[2], t[1]))[:3]
        windows = sorted({(11, *c.window_of_block(x, y)) for _, x, y in blocks}, key=lambda t: (t[2], t[1]))
        grids = {'fine': {'windows': windows, 'blocks': blocks}, 'low': {'windows': [], 'blocks': []}}
        self.assertEqual(c.units('licence', cfg, box, grids), ['all'])
        self.assertEqual(c.units('scene', cfg, box, grids), ['fine', 'low'])
        self.assertEqual(c.units('render', cfg, box, grids), [c.unit_id('fine', *b) for b in blocks])
        halve = dict(cfg, low_zoom='halve')
        self.assertEqual(c.units('scene', halve, box, grids), ['fine'])
        b = blocks[0]
        f = c.unit_needs('finalise', c.unit_id('fine', *b), cfg, box, grids)
        self.assertIn(('render', c.unit_id('fine', *b)), f); self.assertIn(('scene', 'fine'), f)
        self.assertTrue(all(s in ('render', 'scene') for s, _ in f))
        r = c.unit_needs('render', c.unit_id('fine', *b), cfg, box, grids)
        self.assertEqual(r, [('coarse', 'all'), ('prep', c.unit_id('fine', 11, *c.window_of_block(b[1], b[2]))), ('scene', 'fine')])
        p = c.unit_needs('prep', c.unit_id('fine', *windows[0]), cfg, box, grids)
        self.assertEqual(p[:2], [('licence', 'all'), ('water', p[1][1])])
        self.assertIn(('coarse', 'all'), p)
        lw = c.unit_needs('water', 'low/9-145-194', cfg, c.EXAMPLE_BOX, grids)
        self.assertTrue(lw and all(s == 'water' and u.startswith('fine/12-') for s, u in lw))
        self.assertEqual(c.unit_needs('water', 'fine/12-1166-1555', cfg, box, grids), [])
        pk = c.unit_needs('pack', 'all', cfg, box, grids)
        self.assertIn(('pyramid', 'all'), pk); self.assertIn(('licence', 'all'), pk)
        self.assertEqual(c.unit_needs('pyramid', 'all', halve, box, grids), [('compose', c.unit_id('fine', *w)) for w in windows])


class Files(unittest.TestCase):
    def test_json_bytes(self):
        self.assertEqual(c.json_bytes({'b': 1, 'a': [1, 2]}), b'{\n "a": [\n  1,\n  2\n ],\n "b": 1\n}\n')
        self.assertEqual(c.canonical_json({'b': 1, 'a': 'é'}), '{"a":"é","b":1}'.encode())
        with self.assertRaises(ValueError): c.json_bytes({'a': float('nan')})

    def test_write_is_atomic_and_hashed(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, 'x', 'y.json')
            h = c.write_json(p, {'a': 1})
            self.assertEqual(h, c.sha256_file(p)); self.assertFalse(os.path.exists(p + '.part'))

    @need_numpy
    def test_arrays_same_bytes_every_time(self):
        rng = np.random.default_rng(1)
        a = {'depth': rng.random((64, 48), dtype=np.float32), 'count': rng.integers(0, 17, (64, 48), dtype=np.uint8),
             'origin': np.array([10, 20], np.int64)}
        with tempfile.TemporaryDirectory() as d:
            h1 = c.save_arrays(os.path.join(d, '1.npz'), **a)
            h2 = c.save_arrays(os.path.join(d, '2.npz'), **dict(reversed(list(a.items()))))
            self.assertEqual(h1, h2)
            self.assertEqual(read_bytes(os.path.join(d, '1.npz')), read_bytes(os.path.join(d, '2.npz')))
            back = c.load_arrays(os.path.join(d, '1.npz'))
            self.assertEqual(sorted(back), ['count', 'depth', 'origin'])
            for k in a: self.assertTrue(np.array_equal(back[k], a[k]) and back[k].dtype == a[k].dtype)
            self.assertEqual(c.arrays_sha256(back), h1)
        self.assertNotEqual(c.array_sha256(a['depth']), c.array_sha256(a['depth'].astype(np.float64)))
        self.assertNotEqual(c.array_sha256(a['count']), c.array_sha256(a['count'].reshape(48, 64)))


@need_numpy
class Codes(unittest.TestCase):
    def setUp(self): self.b = c.load_config()['bundle']

    def test_curves_round_trip(self):
        q = np.arange(256, dtype=np.uint8)
        self.assertTrue(np.array_equal(c.shade_encode(c.shade_decode(q, self.b), self.b), q))
        self.assertTrue(np.array_equal(c.depth_encode(c.depth_decode(q, self.b), self.b), q))
        self.assertTrue(np.array_equal(c.vis_encode(c.vis_decode(q)), q))

    def test_shade_curve_is_the_plans(self):
        S = np.linspace(0, 2.5, 20001)
        want = np.floor(255 * (np.minimum(S, 2) / 2) ** (1 / 2.2) + 0.5).astype(np.uint8)
        got = c.shade_encode(S, self.b)
        self.assertLessEqual(int(np.abs(got.astype(int) - want).max()), 1)
        self.assertGreater((got == want).mean(), 0.999)
        self.assertEqual(c.shade_encode(np.array([np.nan, -1, 0, 1, 2, 9]), self.b).tolist(), [0, 0, 0, round(255 * 0.5 ** (1 / 2.2)), 255, 255])

    def test_depth_and_vis(self):
        self.assertEqual(c.depth_encode(np.array([0, 60, 100, np.nan]), self.b).tolist(), [0, 255, 255, 0])
        d = np.linspace(0, 45, 9001)
        err = np.abs(c.depth_decode(c.depth_encode(d, self.b), self.b) - d)
        self.assertLess(float(err[d < 1].max()), 0.03)
        self.assertLess(float(err.max()), 0.25)
        self.assertEqual(c.vis_encode(np.array([0, 0.5, 1, 2])).tolist(), [0, 128, 255, 255])
        self.assertEqual(int(c.vis_encode(0.5)), 128)
        self.assertEqual(c.shade_encode(np.array([np.inf, -np.inf]), self.b).tolist(), [255, 0])

    def test_alpha(self):
        self.assertEqual(c.alpha_from_count(np.arange(17)).tolist()[:3], [0, 16, 32])
        self.assertEqual(int(c.alpha_from_count(np.array(16))), 255)
        self.assertEqual(c.alpha_from_count(np.array([16, 16]), np.array([1, 0])).tolist(), [255, 0])

    def test_integer_pyramid_is_the_exact_average(self):
        rng = np.random.default_rng(2)
        rgba = rng.integers(0, 256, (8, 8, 4), dtype=np.uint8); rgba[0, :, 3] = 0
        sp, sa = c.rgba_to_sums(rgba)
        sp2, sa2 = c.halve_sums(*c.halve_sums(sp, sa))
        self.assertEqual(sa2.shape, (2, 2))
        self.assertEqual(int(sa2.sum()), int(rgba[..., 3].astype(int).sum()))
        out = c.sums_to_rgba(sp2, sa2, 16)
        a = rgba[:4, :4].astype(np.float64)
        w = a[..., 3]
        self.assertEqual(int(out[0, 0, 3]), int(np.floor(w.mean() + 0.5)))
        self.assertEqual(out[0, 0, :3].tolist(), np.floor((a[..., :3] * w[..., None]).sum((0, 1)) / w.sum() + 0.5).astype(int).tolist())
        flat = np.zeros((4, 4, 4), np.uint8); flat[...] = (10, 20, 30, 200)
        self.assertTrue(np.array_equal(c.sums_to_rgba(*c.halve_sums(*c.rgba_to_sums(flat)), 4), flat[:2, :2]))
        self.assertTrue(np.array_equal(c.sums_to_rgba(*c.rgba_to_sums(np.zeros((2, 2, 4), np.uint8)), 1), np.zeros((2, 2, 4), np.uint8)))


@need_pil
class WebP(unittest.TestCase):
    def test_tile_alpha_is_lossless_and_bundles_exact(self):
        cfg = c.load_config()
        rng = np.random.default_rng(3)
        rgba = np.zeros((512, 512, 4), np.uint8)
        rgba[..., 0] = 20; rgba[..., 1] = 60; rgba[..., 2] = rng.integers(100, 200, (512, 512))
        rgba[..., 3] = c.alpha_from_count(rng.integers(0, 17, (512, 512)))
        data = c.encode_tile(rgba, cfg['webp'])
        self.assertEqual(data, c.encode_tile(rgba, cfg['webp']))
        back = c.decode_webp(data)
        self.assertEqual(back.shape, (512, 512, 4))
        self.assertTrue(np.array_equal(back[..., 3], rgba[..., 3]), 'alpha_quality 100 must keep alpha exactly')
        rgb = rng.integers(0, 256, (64, 80, 3), dtype=np.uint8)
        self.assertTrue(np.array_equal(c.decode_webp(c.encode_lossless(rgb)), rgb))


class Manifest(unittest.TestCase):
    def setUp(self):
        self.m = read_json(os.path.join(c.EXAMPLES_DIR, 'seafloor.json'))

    def test_example_is_valid_and_current(self):
        self.assertEqual(c.validate_manifest(self.m), [])
        self.assertEqual(self.m['settings'], c.manifest_settings(c.load_config()))
        self.assertEqual(self.m['under_forecast'], 0.35)
        for name, data in c.examples(c.load_config()).items():
            self.assertEqual(read_bytes(os.path.join(c.EXAMPLES_DIR, name)), data, f'examples/{name} is out of date: python -I tools/relief/contract.py examples')

    def test_route_cases(self):
        cases = read_json(os.path.join(c.EXAMPLES_DIR, 'route-cases.json'))['cases']
        for t in cases: self.assertEqual(c.route(self.m, t['z'], t['x'], t['y']), t['file'], t)
        self.assertEqual(c.route(self.m, 11, 590, 790), self.m['files'][0]['name'])
        self.assertEqual(c.route(self.m, 12, 1170, 4 * 391 + 3), 'b1-' + self.m['files'][1]['sha256'][:8] + '.pmtiles')
        self.assertEqual(c.route(self.m, 14, 4700, 16 * 392), self.m['files'][2]['name'])
        self.assertIsNone(c.route(self.m, 14, 4700, 16 * 400))
        self.assertIsNone(c.route(self.m, 6, 18, 24)); self.assertIsNone(c.route(self.m, 15, 0, 0))

    def test_every_tile_has_one_file(self):
        for z in range(c.MIN_ZOOM, c.MAX_ZOOM + 1):
            x0, y0, x1, y1 = c.box_tiles(self.m['bounds'], z)
            for y in range(y0, y1, max(1, (y1 - y0) // 37)):
                hits = [f['name'] for f in self.m['files'] if f['zooms'][0] <= z <= f['zooms'][1]
                        and (f['rows'] is None or f['rows'][0] <= y >> (z - 10) <= f['rows'][1])]
                self.assertEqual(len(hits), 1, (z, y))
                self.assertEqual(c.route(self.m, z, x0, y), hits[0])

    def test_refused(self):
        def broken(change):
            m = copy.deepcopy(self.m); change(m); return c.validate_manifest(m)
        cases = [
            lambda m: m.update(extra=1),
            lambda m: m.pop('build'),
            lambda m: m.update(tileSize=512),
            lambda m: m.update(minzoom=8),
            lambda m: m.update(under_forecast=1.2),
            lambda m: m.update(option='B'),
            lambda m: m['settings'].update(samples=0),
            lambda m: m['settings'].update(under_forecast=0.35),
            lambda m: m['files'][1].update(name='b1-00000000.pmtiles'),
            lambda m: m['files'][1].update(rows=[388, 392]),
            lambda m: m['files'][2].update(rows=[393, 395]),
            lambda m: m['files'][1].update(bytes=45_000_000),
            lambda m: m['files'][1].update(zooms=[11, 14]),
            lambda m: m['files'].reverse(),
            lambda m: m['files'][1].update(bounds=[-78, 38.8, -75.3, 39.7]),
            lambda m: m.update(build='0' * 16),
            lambda m: m.update(fixture={'kind': 'stub'}),
            lambda m: m['files'].pop(0),
        ]
        for i, f in enumerate(cases):
            self.assertTrue(broken(f), f'case {i} was accepted')
        # A list that lost its last band (or none at all, or a first band that starts late), with
        # the build id made again: the bands no longer cover the box. That alone is refused.
        cover = ['the bands must cover the z10 rows of the bounds, 388 to 399']
        def rebuilt(files): return lambda m: m.update(files=files(m['files']), build=c.build_id([f['name'] for f in files(m['files'])]))
        self.assertEqual(broken(rebuilt(lambda fs: fs[:-1])), cover)
        self.assertEqual(broken(rebuilt(lambda fs: fs[:1])), cover)
        self.assertEqual(broken(lambda m: m['files'][1].update(rows=[389, 391])), cover)
        for k in ('stub', 'cut'):
            m = copy.deepcopy(self.m); m['fixture'] = {'kind': k, 'from': 'x', 'left_out': [14, 4700, 6300]}
            self.assertEqual(c.validate_manifest(m), [])

    def test_names_and_build(self):
        self.assertEqual(c.file_name('b2', 'ab' * 32), 'b2-abababab.pmtiles')
        self.assertEqual(c.build_id(['b', 'a']), c.build_id(['a', 'b']))
        self.assertEqual(len(c.build_id(['a'])), 16)
        self.assertEqual(c.tile_url('0123456789abcdef'), 'nvrsea://0123456789abcdef/{z}/{x}/{y}')
        self.assertEqual(c.EMPTY_PNG[:8], b'\x89PNG\r\n\x1a\n')

    @need_pil
    def test_empty_png_is_one_clear_pixel(self):
        import io
        from PIL import Image
        im = Image.open(io.BytesIO(c.EMPTY_PNG))
        self.assertEqual(im.size, (1, 1)); self.assertEqual(im.convert('RGBA').getpixel((0, 0))[3], 0)


class Isolation(unittest.TestCase):
    def test_imports_with_the_standard_library_alone(self):
        code = 'import sys; sys.path.insert(0, sys.argv[1]); import contract; print("numpy" in sys.modules, "PIL" in sys.modules)'
        out = subprocess.run([sys.executable, '-I', '-c', code, c.HERE], capture_output=True, text=True, check=True).stdout.split()
        self.assertEqual(out, ['False', 'False'])

    def test_host_fingerprint(self):
        fp = c.host_fingerprint({'cycles': 'x'})
        self.assertEqual(len(fp['id']), 16)
        self.assertEqual(fp['libraries']['cycles'], 'x')
        self.assertEqual(fp, c.host_fingerprint({'cycles': 'x'}))
        self.assertIn('numpy', fp['versions'])

    def test_deterministic_env(self):
        self.assertEqual(c.DETERMINISTIC_ENV['PYTHONHASHSEED'], '0')
        for k in ('OMP_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'GDAL_NUM_THREADS'): self.assertEqual(c.DETERMINISTIC_ENV[k], '1')

    def test_build_depth_loads(self):
        if np is None: self.skipTest('numpy is not installed')
        bd = c.load_build_depth()
        self.assertEqual(bd.ALLOWED, {'cc0-1.0', 'cc-by-4.0'})
        self.assertEqual(bd.SUPER, c.SUPER)


if __name__ == '__main__':
    unittest.main()
