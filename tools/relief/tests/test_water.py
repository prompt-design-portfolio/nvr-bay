"""P5: tools/relief/water.py, the chart water, the grid, the Bay coverage and
the coarse layer (tools/relief/README.md, Contracts C3 to C6).

Synthetic data in a temporary folder, plus the real charts in site/map (they
are in the repository). RELIEF_CACHE (the BlueTopo cache) adds a coarse layer
from real BlueTopo. RELIEF_STAGE1 (the Stage 1 output folder, relief/out) adds
the check that Stage 1's tile counts are where site/map/depth.pmtiles draws.

The whole box (the wet counts over today's charts) takes about 14 minutes on 2
processes, longer than npm test gives a file (10 minutes), so it needs both
RELIEF_SLOW=1 and RELIEF_WHOLE_BOX=1 and is run on its own, from the
repository's top folder:
    RELIEF_SLOW=1 RELIEF_WHOLE_BOX=1 <python> -I -m unittest discover -s tools/relief/tests -t tools/relief -p test_water.py -k WholeBox
"""
import ast
import json
import math
import os
import tempfile
import unittest

import contract as C

try:
    import numpy as np
    import rasterio  # noqa: F401
    import scipy  # noqa: F401
    import mapbox_vector_tile  # noqa: F401
    import pmtiles  # noqa: F401
    HAVE = True
except ImportError:
    HAVE = False

if HAVE:
    import water as W

need = unittest.skipUnless(HAVE, 'numpy, scipy, rasterio, pmtiles or mapbox-vector-tile is not installed')
CACHE = os.environ.get('RELIEF_CACHE')
STAGE1 = os.environ.get('RELIEF_STAGE1')
WHOLE_BOX = os.environ.get('RELIEF_SLOW') == '1' and os.environ.get('RELIEF_WHOLE_BOX') == '1'
FINE, LOW = (C.LEVELS['fine'], C.LEVELS['low']) if HAVE else (None, None)
CFG = C.load_config()

# Stage 1's tile counts (out/tile_counts.json, which the plan quotes: 2,004
# wet zoom-13 blocks in 183 zoom-11 windows) are the tiles where
# site/map/depth.pmtiles draws a depth (Stage1Counts checks it). depth.pmtiles
# draws only pixels that are wholly water with wholly-water neighbours, so it
# leaves out the shore and creeks under about 60 m. The seafloor must reach the
# shore, so wet here is the contract's (C3): any pixel of the chart water with a
# count above 0. Over today's charts that is a few more tiles, and every tile
# where depth.pmtiles draws is among them (WholeBox checks both).
CHART_WATER_WET = {14: 7165, 13: 2093, 12: 640, 11: 192}


def done(r):
    """A step's result as the runner records it (C5.14): outputs and info, JSON with no NaN."""
    assert set(r) == {'outputs', 'info'}, sorted(r)
    json.loads(C.json_bytes(r))
    return r


def ctx_for(step, work, cfg=None, lock=None, box=None, repo=C.REPO, cache='/nonexistent'):
    """The context the runner would hand the step: only the settings it reads."""
    base = C.Context(work=work, cache=cache, cfg=cfg or CFG, lock=lock, box=box, repo=repo)
    return C.step_context(base, step)


def chart_lock(box=C.EXAMPLE_BOX, tiles=()):
    bd = C.load_build_depth(C.REPO)
    return {'format': 1, 'box': list(box), 'tiles': list(tiles),
            'charts': {os.path.relpath(p, C.REPO).replace(os.sep, '/'): C.sha256_file(p) for p in bd.chart_files()}}


def put_fine(work, x, y, count, drval1=None):
    """Write a fine water tile the way the water step does."""
    count = np.asarray(count, np.uint8)
    if drval1 is None: drval1 = np.where(count > 0, 3.0, np.nan).astype(np.float32)
    return C.save_arrays(os.path.join(work, C.water_path('fine', 12, x, y)), count=count,
                         drval1=np.asarray(drval1, np.float32), origin=np.array([y * 2048, x * 2048], np.int64))


def tile_box(z, x0, y0, x1, y1, inset=1e-6):
    """A lon/lat box over tiles x0..x1-1, y0..y1-1 at zoom z, just inside their edges."""
    w, _, _, n = C.tile_bounds_lonlat(z, x0, y0)
    _, s, e, _ = C.tile_bounds_lonlat(z, x1 - 1, y1 - 1)
    return (w + inset, s + inset, e - inset, n - inset)


def prototype_water_block(bd):
    """water_block() from the Stage 1 prep.py (tools/relief/prototype/prep.py,
    the same bytes as the scratch copy that made the owners' previews), with
    build-depth.py from this repository. prep.py runs its main() when imported,
    so only that function is taken from its source."""
    src = os.path.join(C.HERE, 'prototype', 'prep.py')
    with open(src, encoding='utf-8') as f: tree = ast.parse(f.read())
    fn = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == 'water_block'][0]
    ns = {'np': np, 'bd': bd, 'SUPER': 4}
    exec(compile(ast.Module(body=[fn], type_ignores=[]), src, 'exec'), ns)
    return ns['water_block']


@need
class Helpers(unittest.TestCase):
    def test_block_sum_is_the_exact_block_total(self):
        a = np.arange(64 * 48, dtype=np.int64).reshape(64, 48)
        s = W.block_sum(a, 16)
        self.assertEqual(s.shape, (4, 3)); self.assertEqual(s.dtype, np.int64)
        self.assertTrue((s == a.reshape(4, 16, 3, 16).sum(axis=(1, 3))).all())
        f = np.random.default_rng(3).random((32, 32)).astype(np.float32)
        self.assertEqual(C.array_sha256(W.block_sum(f, 8)), C.array_sha256(W.block_sum(f.copy(), 8)))
        self.assertTrue(np.allclose(W.block_sum(f, 8), f.astype(np.float64).reshape(4, 8, 4, 8).sum(axis=(1, 3))))
        with self.assertRaises(ValueError): W.block_sum(np.zeros((10, 16)), 4)

    def test_wet_children_in_y_then_x_order(self):
        c = np.zeros((2048, 2048), np.uint8)
        c[0, 1500] = 1; c[1100, 10] = 16; c[2047, 2047] = 3
        self.assertEqual(W.wet_children(c, 2), [(1, 0), (0, 1), (1, 1)])
        self.assertEqual(W.wet_children(c, 4), [(2, 0), (0, 2), (3, 3)])

    def test_read_water_checks_the_format(self):
        with tempfile.TemporaryDirectory() as d:
            put_fine(d, 1180, 1580, np.ones((2048, 2048)))
            a = W.read_water(os.path.join(d, C.water_path('fine', 12, 1180, 1580)), 'fine', 12, 1180, 1580)
            self.assertEqual(sorted(a), ['count', 'drval1', 'origin'])
            with self.assertRaises(ValueError):   # its origin is not tile (1181, 1580)'s
                W.read_water(os.path.join(d, C.water_path('fine', 12, 1180, 1580)), 'fine', 12, 1181, 1580)
            p = os.path.join(d, 'bad.npz')
            C.save_arrays(p, count=np.ones((2048, 2048), np.uint16), drval1=np.zeros((2048, 2048), np.float32), origin=np.zeros(2, np.int64))
            with self.assertRaises(ValueError): W.read_water(p, 'fine', 12, 0, 0)

    def test_the_steps_are_wired_to_this_module(self):
        for s in C.STEPS:
            if s['owner'] != 'P5': continue
            self.assertEqual(s['module'], 'water'); self.assertTrue(callable(getattr(W, s['func'])), s['func'])
        self.assertEqual([s['name'] for s in C.STEPS if s['owner'] == 'P5'], ['water', 'grid', 'coverage', 'coarse'])


@need
class ChartWater(unittest.TestCase):
    """The real charts in site/map."""

    @classmethod
    def setUpClass(cls):
        cls.bd = C.load_build_depth(C.REPO)
        cls.lock = chart_lock()

    def test_reader_gives_the_same_bytes_as_pmtiles(self):
        ours = [W.ChartReader(p) for p in self.bd.chart_files()]
        theirs = self.bd.chart_readers(self.bd.chart_files())
        n = 0
        for a, b in zip(ours, theirs):
            for x, y in ((4733, 6273), (4733, 6274), (4700, 6300), (4740, 6390), (4666, 6221), (4765, 6399), (0, 0)):
                ta, tb = a.get(14, x, y), b.get(14, x, y)
                self.assertEqual(ta, tb, (a.path, x, y)); n += ta is not None
            self.assertIsNone(a.get(3, 0, 0))
            a.close()
        self.assertGreater(n, 2)

    def test_water_of_three_tiles_equals_the_prototype_byte_for_byte(self):
        """The plan's check: water_tile's count is scratch prep.py water_block's, byte for byte."""
        ref = prototype_water_block(self.bd)
        res = C.WORLD / 2 ** 14 / 512        # prototype mosaic.py: res = WORLD / 2 ** z / TILE at z 14
        # Bay Bridge (Maryland's fine chart), Tangier Sound (both groups' charts), the Bay mouth (Virginia).
        places = [(-76.40, 38.99), (-75.98, 37.97), (-76.0, 37.0)]
        with tempfile.TemporaryDirectory() as d:
            ctx = ctx_for('water', d, lock=self.lock)
            for lon, lat in places:
                x, y = (int(v) for v in C.lonlat_to_tile(lon, lat, 12))
                r = done(W.water_tile(ctx, 'fine', 12, x, y))
                rel = C.water_path('fine', 12, x, y)
                a = C.load_arrays(os.path.join(d, rel))
                _, _, want = ref((x, y, 0, 0, 2048, res, 0, 0))
                self.assertEqual(want.dtype, np.uint8)
                self.assertEqual(a['count'].tobytes(), want.tobytes(), (x, y))
                self.assertTrue(0 < (a['count'] > 0).mean() < 1, 'each place has land and water')
                self.assertEqual(r['outputs'], {rel: C.arrays_sha256(a)})
                self.assertEqual(sorted(a), ['count', 'drval1', 'origin'])
                self.assertEqual((a['drval1'].dtype, a['origin'].dtype), (np.dtype(np.float32), np.dtype(np.int64)))
                self.assertEqual(a['origin'].tolist(), [y * 2048, x * 2048])
                wet = a['count'] > 0
                # DRVAL1 is there for nearly all water (none on land), and never negative far from the shore.
                self.assertGreater(np.isfinite(a['drval1'][wet]).mean(), 0.98)
                self.assertEqual(r['info']['wet_px'], int(wet.sum()))

    def test_drval1_is_the_chart_band_under_the_pixel(self):
        """DRVAL1 against the depth areas' own values: every value is one the chart has."""
        x, y = (int(v) for v in C.lonlat_to_tile(-76.40, 38.99, 12))
        readers = [W.ChartReader(p) for p in self.bd.chart_files()]
        count, drval1 = W.chart_water(self.bd, readers, x, y)
        shapes = self.bd.chart_shapes(readers, x, y)
        for rd in readers: rd.close()
        vals = {np.float32(float(v)) for k in ('depth4', 'depth5') for _, v in shapes[k] if v is not None}
        got = set(np.unique(drval1[np.isfinite(drval1)]).tolist())
        self.assertTrue(got and got <= {float(v) for v in vals}, sorted(got - {float(v) for v in vals})[:5])

    def test_a_dry_tile_writes_nothing_and_removes_an_old_file(self):
        x, y = (int(v) for v in C.lonlat_to_tile(-77.40, 39.60, 12))   # inland, north-west of Baltimore
        with tempfile.TemporaryDirectory() as d:
            put_fine(d, x, y, np.ones((2048, 2048)))                       # as if an earlier run had water here
            r = done(W.water_tile(ctx_for('water', d, lock=self.lock), 'fine', 12, x, y))
            self.assertEqual(r['outputs'], {})
            self.assertEqual(r['info']['wet_px'], 0)
            self.assertFalse(os.path.exists(os.path.join(d, C.water_path('fine', 12, x, y))))

    def test_charts_must_match_the_lock(self):
        x, y = (int(v) for v in C.lonlat_to_tile(-76.40, 38.99, 12))
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaises(C.BuildStop) as e:
                W.water_tile(ctx_for('water', d, lock=None), 'fine', 12, x, y)
            self.assertEqual(e.exception.code, C.EXIT_MISSING)
            bad = json.loads(json.dumps(self.lock)); k = sorted(bad['charts'])[0]; bad['charts'][k] = '0' * 64
            with self.assertRaises(C.BuildStop) as e:
                W.water_tile(ctx_for('water', d, lock=bad), 'fine', 12, x, y)
            self.assertEqual(e.exception.code, C.EXIT_CHECK); self.assertIn('lock', e.exception.message)
            bad = json.loads(json.dumps(self.lock)); bad['charts'].pop(k)
            with self.assertRaises(C.BuildStop) as e:
                W.water_tile(ctx_for('water', d, lock=bad), 'fine', 12, x, y)
            self.assertEqual(e.exception.code, C.EXIT_CHECK)

    def test_wrong_zoom_is_a_bug(self):
        with tempfile.TemporaryDirectory() as d, self.assertRaises(ValueError):
            W.water_tile(ctx_for('water', d, lock=self.lock), 'fine', 13, 2366, 3160)


@need
class LowWater(unittest.TestCase):
    def test_low_tile_from_the_fine_tiles_under_it(self):
        z, x, y = 9, 147, 197
        kids = C.children(z, x, y, 12)
        box = tile_box(12, kids[0][1], kids[0][2], kids[-1][1], kids[-1][2])   # leaves the last row and column out
        rng = np.random.default_rng(7)
        with tempfile.TemporaryDirectory() as d:
            fine = {}
            for zc, cx, cy in [kids[0], kids[9], kids[63]]:
                c = rng.integers(0, 17, (2048, 2048), dtype=np.uint8)
                c[:, :1024] = 0
                dv = rng.random((2048, 2048)).astype(np.float32) * 20
                put_fine(d, cx, cy, c, dv); fine[(cx, cy)] = (c, dv)
            r = done(W.water_tile(ctx_for('water', d, box=box), 'low', z, x, y))
            rel = C.water_path('low', z, x, y)
            self.assertEqual(list(r['outputs']), [rel])
            a = W.read_water(os.path.join(d, rel), 'low', z, x, y)
            self.assertEqual(a['origin'].tolist(), [y * 2048, x * 2048])
            for (cx, cy), (c, dv) in fine.items():
                i, j = cx - x * 8, cy - y * 8
                got = a['count'][j * 256:(j + 1) * 256, i * 256:(i + 1) * 256]
                gd = a['drval1'][j * 256:(j + 1) * 256, i * 256:(i + 1) * 256]
                if (cx, cy) == kids[63][1:]:   # outside the box: land, as C5.3 says
                    self.assertFalse(got.any()); self.assertTrue(np.isnan(gd).all()); continue
                want = (c.astype(np.int64).reshape(256, 8, 256, 8).sum(axis=(1, 3)) + 32) // 64
                self.assertTrue((got == want).all())
                self.assertTrue((gd == dv[4::8, 4::8]).all())
            # A tile with no fine file is land, DRVAL1 NaN.
            self.assertFalse(a['count'][256:512, :256].any()); self.assertTrue(np.isnan(a['drval1'][256:512, :256]).all())

    def test_rounding_halves_up_and_a_dry_low_tile_writes_nothing(self):
        z, x, y = 9, 147, 197
        cx, cy = C.children(z, x, y, 12)[0][1:]
        box = tile_box(9, x, y, x + 1, y + 1)
        with tempfile.TemporaryDirectory() as d:
            c = np.zeros((2048, 2048), np.uint8)
            c[0, 0:2] = 16          # 32 of 64 x 16: rounds up to 1
            c[0, 8:10] = [16, 15]   # 31: rounds down to 0
            put_fine(d, cx, cy, c)
            W.water_tile(ctx_for('water', d, box=box), 'low', z, x, y)
            a = C.load_arrays(os.path.join(d, C.water_path('low', z, x, y)))
            self.assertEqual(a['count'][0, :2].tolist(), [1, 0])
        with tempfile.TemporaryDirectory() as d:
            c = np.zeros((2048, 2048), np.uint8); c[5, 5] = 16   # 16 of 1024: rounds to 0 everywhere
            put_fine(d, cx, cy, c)
            r = W.water_tile(ctx_for('water', d, box=box), 'low', z, x, y)
            self.assertEqual(r['outputs'], {})
            self.assertFalse(os.path.exists(os.path.join(d, C.water_path('low', z, x, y))))


@need
class Grid(unittest.TestCase):
    def test_lists_and_counts(self):
        box = tile_box(12, 1180, 1580, 1184, 1583)
        with tempfile.TemporaryDirectory() as d:
            c = np.zeros((2048, 2048), np.uint8); c[100, 1600] = 1          # z14 (2, 0) of the tile, z13 (1, 0)
            put_fine(d, 1181, 1580, c)
            c = np.zeros((2048, 2048), np.uint8); c[1500, 0] = 16; c[2047, 2047] = 4
            put_fine(d, 1180, 1582, c)
            put_fine(d, 1179, 1582, np.ones((2048, 2048)))                    # outside the box: not read
            r = done(W.grid(ctx_for('grid', d, box=box), 'fine'))
            self.assertEqual(list(r['outputs']), ['grid/fine.json'])
            g = C.load_grid(d, 'fine')
            with open(os.path.join(d, 'grid/fine.json'), 'rb') as f: self.assertEqual(C.sha256_bytes(f.read()), r['outputs']['grid/fine.json'])
            self.assertEqual(g['format'], 1); self.assertEqual((g['level'], g['pz']), ('fine', 14))
            self.assertEqual(g['cell_m'], C.cell_m(CFG, 'fine')); self.assertAlmostEqual(g['cell_m'], 3.7575058, 6)
            self.assertEqual(g['box'], list(box))
            self.assertEqual(g['water'], [[12, 1181, 1580], [12, 1180, 1582]])
            self.assertEqual(g['windows'], [[11, 590, 790], [11, 590, 791]])
            self.assertEqual(g['blocks'], [[13, 2363, 3160], [13, 2360, 3165], [13, 2361, 3165]])
            self.assertEqual(g['tiles'], {'14': 3, '13': 3, '12': 2, '11': 2})
            self.assertEqual(r['info'], {'tiles': g['tiles']})
            self.assertEqual(C.units('prep', CFG, box, {'fine': g, 'low': g})[:2], ['fine/11-590-790', 'fine/11-590-791'])

    def test_low_level(self):
        box = tile_box(9, 147, 197, 148, 198)
        with tempfile.TemporaryDirectory() as d:
            c = np.zeros((2048, 2048), np.uint8); c[1800, 600] = 9
            C.save_arrays(os.path.join(d, C.water_path('low', 9, 147, 197)), count=c, drval1=np.zeros((2048, 2048), np.float32),
                          origin=np.array([197 * 2048, 147 * 2048], np.int64))
            W.grid(ctx_for('grid', d, box=box), 'low')
            g = C.load_grid(d, 'low')
            self.assertEqual((g['level'], g['pz']), ('low', 11)); self.assertEqual(g['cell_m'], C.cell_m(CFG, 'low'))
            self.assertEqual(g['water'], [[9, 147, 197]]); self.assertEqual(g['windows'], [[8, 73, 98]])
            self.assertEqual(g['blocks'], [[10, 294, 395]])
            self.assertEqual(g['tiles'], {'11': 1, '10': 1, '9': 1, '8': 1})

    def test_same_bytes_twice(self):
        box = tile_box(12, 1180, 1580, 1182, 1582)
        outs = []
        for _ in range(2):
            with tempfile.TemporaryDirectory() as d:
                for x, y in ((1181, 1581), (1180, 1580)):
                    c = np.zeros((2048, 2048), np.uint8); c[x - 1100, y - 1500] = 2; put_fine(d, x, y, c)
                outs.append(W.grid(ctx_for('grid', d, box=box), 'fine')['outputs'])
        self.assertEqual(outs[0], outs[1])


# --- Coverage: a made-up Bay mouth ---------------------------------------------------------

LINE = ((-76.0, 37.05), (-76.0, 37.0))     # a short north-south mouth: "from" north, "to" south
TEST_BOX = (-76.16, 36.95, -75.80, 37.10)


def make_repo(d, line=LINE):
    os.makedirs(os.path.join(d, 'config', 'groups'))
    with open(os.path.join(d, 'config', 'groups', 'md.json'), 'w') as f: json.dump({'id': 'md', 'map': {}}, f)
    if line:
        with open(os.path.join(d, 'config', 'groups', 'va.json'), 'w') as f:
            json.dump({'id': 'va', 'map': {'bay_mouth_line': {'from': list(line[0]), 'to': list(line[1])}}}, f)
    return d


def line_frame(line=LINE):
    """(along, across) of each coverage cell centre, in cells: along 0 at the
    line's first end and 1 at its second; across positive to the east."""
    (fx, fy), (tx, ty) = line
    a = np.array(W._low_px(fx, fy)); b = np.array(W._low_px(tx, ty))
    return a, b


def make_world(work, box=TEST_BOX, line=LINE, leak=False, barrier=15):
    """Fine water tiles over the box: open water everywhere except a land
    barrier `barrier` cells thick along the mouth line beyond both its ends
    (the capes), so the Bay (west) meets the Atlantic (east) only through the
    mouth. leak=True cuts a channel through the barrier north of the wall.
    Returns the cells' (along, across) arrays over the flood grid."""
    a, b = line_frame(line)
    d = b - a; L = math.hypot(*d); u = d / L; nrm = np.array([-u[1], u[0]])  # nrm points east for this line
    for z, x, y in C.water_tiles(box, 'fine'):
        r0, c0 = y * 256, x * 256
        rr, cc = np.mgrid[r0:r0 + 256, c0:c0 + 256] + 0.5
        t = ((rr - a[0]) * u[0] + (cc - a[1]) * u[1]) / L
        s = (rr - a[0]) * nrm[0] + (cc - a[1]) * nrm[1]
        land = (np.abs(s) < barrier) & ((t < 0) | (t > 1))
        if leak: land &= ~((t < -0.8) & (t > -0.8 - 4 / L))           # a 4-cell channel well north of the wall's end
        cells = np.where(land, 0, 16).astype(np.uint8)
        put_fine(work, x, y, np.repeat(np.repeat(cells, 8, axis=0), 8, axis=1))
    return a, u, nrm, L


def flood_frame(box):
    x0, y0, x1, y1 = C.box_tiles(box, C.COVERAGE_PZ)
    return np.array([y0 * 512, x0 * 512])


@need
class Coverage(unittest.TestCase):
    def run_cov(self, mode, leak=False, line=LINE, box=TEST_BOX, repo_line=LINE):
        cfg = json.loads(json.dumps(CFG)); cfg['coverage'] = mode
        d = tempfile.mkdtemp(); self.addCleanup(__import__('shutil').rmtree, d)
        repo = make_repo(os.path.join(d, 'repo'), repo_line)
        work = os.path.join(d, 'work')
        geo = make_world(work, box, line, leak)
        return work, geo, done(W.coverage(ctx_for('coverage', work, cfg=cfg, box=box, repo=repo)))

    def keep(self, work):
        k = C.load_arrays(os.path.join(work, C.COVERAGE_FILE))
        self.assertEqual(sorted(k), ['keep', 'origin'])
        self.assertEqual((k['keep'].dtype, k['origin'].dtype), (np.dtype(np.uint8), np.dtype(np.int64)))
        self.assertTrue(set(np.unique(k['keep']).tolist()) <= {0, 1})
        return k

    def test_bay_kept_atlantic_cut_at_the_line(self):
        work, (a, u, nrm, L), r = self.run_cov('bay')
        info = r['info']
        self.assertFalse(info['leak']); self.assertIsNotNone(info['atlantic_cell']); self.assertGreater(info['bay_cells'], 0)
        k = self.keep(work)
        self.assertEqual(r['outputs'], {C.COVERAGE_FILE: C.arrays_sha256(k)})
        keep, o = k['keep'], k['origin']
        # keep covers every window core of both levels: the zoom-8 tiles over the box.
        X0, Y0, X1, Y1 = C.box_tiles(TEST_BOX, 8)
        self.assertEqual(o.tolist(), [Y0 * 4096, X0 * 4096]); self.assertEqual(keep.shape, ((Y1 - Y0) * 4096, (X1 - X0) * 4096))
        at = lambda lon, lat: keep[tuple(int(math.floor(v)) - oo for v, oo in zip(W._low_px(lon, lat), o))]
        self.assertEqual(at(-76.10, 37.02), 1)       # the open Bay
        self.assertEqual(at(-75.85, 37.02), 0)       # the Atlantic
        # Across the mouth (between the line's ends): kept up to the line on the Bay side, cut just past it.
        mid = a + u * L * 0.5
        for s, want in ((-6, 1), (-2, 1), (-0.6, 1), (0.6, 0), (2, 0), (6, 0)):
            p = mid + nrm * s
            self.assertEqual(keep[int(math.floor(p[0])) - o[0], int(math.floor(p[1])) - o[1]], want, s)
        # Land (the barrier) and cells outside the box's water are never kept.
        p = a - u * L * 0.5
        self.assertEqual(keep[int(p[0]) - o[0], int(p[1]) - o[1]], 0)

    def test_all_writes_the_same_cells_and_never_stops(self):
        work_b, _, rb = self.run_cov('bay')
        work_a, _, ra = self.run_cov('all')
        self.assertEqual(ra['outputs'], rb['outputs'])

    def test_a_leak_to_the_atlantic_stops_the_bay_build(self):
        with self.assertRaises(C.BuildStop) as e: self.run_cov('bay', leak=True)
        self.assertEqual(e.exception.code, C.EXIT_CHECK)
        self.assertIn('Atlantic', e.exception.message)
        work, _, r = self.run_cov('all', leak=True)         # recorded only: keep is not used under 'all'
        self.assertTrue(r['info']['leak'])

    def test_no_mouth_line(self):
        with self.assertRaises(C.BuildStop) as e: self.run_cov('bay', repo_line=None)
        self.assertEqual(e.exception.code, C.EXIT_MISSING)
        work, _, r = self.run_cov('all', repo_line=None)
        self.assertIsNone(r['info']['mouth_line']); self.assertFalse(self.keep(work)['keep'].any())

    def test_a_box_without_the_bay_seed(self):
        box = (-75.95, 36.95, -75.80, 37.10)                 # east of the mouth: no Bay
        with self.assertRaises(C.BuildStop) as e: self.run_cov('bay', box=box)
        self.assertEqual(e.exception.code, C.EXIT_CHECK)
        work, _, r = self.run_cov('all', box=box)
        self.assertIsNone(r['info']['seed_cell'])

    def test_wall_cannot_be_crossed_by_a_diagonal_step(self):
        """Every orientation: no 8-connected path from the seed's side to the far side through the wall."""
        from scipy import ndimage as ndi
        lat0 = 37.0
        for ang in range(0, 180, 7):
            th = math.radians(ang)
            frm = (-76.0 + 0.02 * math.cos(th), lat0 + 0.02 * math.sin(th))
            to = (-76.0 - 0.02 * math.cos(th), lat0 - 0.02 * math.sin(th))
            wall, seed, _ = W.flood_points((frm, to))
            # The seed on one side, a test point on the other, both near the line's middle.
            pr, pc = W._low_px(-76.0, lat0)
            org = np.array([int(pr) - 60, int(pc) - 60])
            walls = W.wall_cells((120, 120), org, wall, seed)
            self.assertTrue(walls.any())
            lab, _ = ndi.label(~walls, structure=np.ones((3, 3), bool))
            # Cells one step either side of the wall band, along the normal through the middle.
            d = np.array(W._low_px(*to)) - np.array(W._low_px(*frm)); d = d / np.hypot(*d)
            nrm = np.array([-d[1], d[0]])
            p1 = np.array([pr, pc]) - org + nrm * 6; p2 = np.array([pr, pc]) - org - nrm * 6
            l1, l2 = lab[int(p1[0]), int(p1[1])], lab[int(p2[0]), int(p2[1])]
            self.assertNotEqual(l1, l2, ang)

    def test_near_finds_the_first_cell_in_the_smallest_square(self):
        p = np.zeros((50, 50), bool); p[10, 30] = p[12, 18] = p[40, 40] = True
        self.assertEqual(W.near(p, 12, 20), (12, 18))
        self.assertEqual(W.near(p, 11, 25), (10, 30))
        self.assertIsNone(W.near(p, 0, 0, radius=5))
        self.assertEqual(W.near(p, 40, 40, radius=0), (40, 40))


# --- The coarse layer ------------------------------------------------------------------------

def write_geotiff(path, merc_box, value, hole=None, res=16.0):
    """A made-up BlueTopo file in UTM 18N (as BlueTopo) over a Web Mercator box:
    band 1 elevation `value` (m, up), NaN where a pixel's centre falls in
    `hole` ((lon0, lat0, lon1, lat1)), tested point by point."""
    import rasterio
    from rasterio.transform import from_origin
    from rasterio.warp import transform_bounds, transform
    w, s, e, n = transform_bounds('EPSG:3857', 'EPSG:26918', *merc_box, densify_pts=21)
    w, s, e, n = w - 50, s - 50, e + 50, n + 50
    Wd, Hd = int(math.ceil((e - w) / res)), int(math.ceil((n - s) / res))
    z = np.full((Hd, Wd), value, np.float32)
    if hole:
        yy, xx = np.mgrid[0:Hd, 0:Wd]
        lon, lat = transform('EPSG:26918', 'EPSG:4326', (w + (xx.ravel() + 0.5) * res).tolist(), (n - (yy.ravel() + 0.5) * res).tolist())
        lon, lat = np.array(lon).reshape(Hd, Wd), np.array(lat).reshape(Hd, Wd)
        z[(lon >= hole[0]) & (lon < hole[2]) & (lat >= hole[1]) & (lat < hole[3])] = np.nan
    prof = dict(driver='GTiff', width=Wd, height=Hd, count=3, dtype='float32', crs='EPSG:26918',
                transform=from_origin(w, n, res, res), nodata=np.nan)
    with rasterio.open(path, 'w', **prof) as ds:
        ds.write(z, 1); ds.write(np.ones_like(z), 2); ds.write(np.ones_like(z), 3)


@need
class Coarse(unittest.TestCase):
    X, Y = 1183, 1580

    def world(self, d, files, fills=None):
        """One wet fine tile: water in its west half and a pond in its east half,
        and the given BlueTopo files ([(name, value, hole)]) in lock order."""
        cache = os.path.join(d, 'cache'); os.makedirs(cache)
        merc = C.tile_bounds_merc(12, self.X, self.Y)
        tiles = []
        for name, value, hole in files:
            write_geotiff(os.path.join(cache, name), merc, value, hole)
            tiles.append({'tile': name.split('_')[1], 'file': name})
        c = np.zeros((2048, 2048), np.uint8)
        c[:, :1024] = 16; c[:, 1024] = 7                  # half a fine tile of water, a partial column
        c[1500:1700, 1800:1900] = 16                      # a pond with no BlueTopo near it (see the holes)
        put_fine(os.path.join(d, 'work'), self.X, self.Y, c)
        cfg = json.loads(json.dumps(CFG))
        if fills: cfg['prep']['coarse_fill_px'] = fills
        box = tile_box(12, self.X, self.Y, self.X + 1, self.Y + 1)
        lock = {'format': 1, 'box': list(box), 'tiles': tiles}
        return ctx_for('coarse', os.path.join(d, 'work'), cfg=cfg, lock=lock, box=box, cache=cache), c

    def test_cells_sums_fills_and_order(self):
        w, _, e, n = C.tile_bounds_lonlat(12, self.X, self.Y)
        pond_hole = (w + (e - w) * 0.5, n - 1.0, e + 1.0, n + 1.0)                          # nothing east of the middle
        with tempfile.TemporaryDirectory() as d:
            ctx, count = self.world(d, [('BlueTopo_AAA_1.tiff', -5.0, pond_hole), ('BlueTopo_BBB_1.tiff', -7.0, None)])
            # BBB (lock order second) has a value everywhere, so it fills only where AAA has none.
            r = done(W.coarse(ctx))
            a = C.load_arrays(ctx.path(C.COARSE_FILE))
            self.assertEqual(r['outputs'], {C.COARSE_FILE: C.arrays_sha256(a)})
            self.assertEqual(sorted(a), ['cell', 'depth', 'filled', 'origin', 'water'])
            self.assertEqual([a[k].dtype.name for k in ('depth', 'filled', 'water', 'origin', 'cell')],
                             ['float32', 'float32', 'uint16', 'int64', 'int64'])
            # The cell is stored as shape (1,), as C5.6 says; read its one element.
            self.assertEqual(a['cell'].shape, (1,)); self.assertEqual(int(a['cell'][0]), 16)
            self.assertEqual(a['origin'].tolist(), [self.Y * 2048, self.X * 2048])
            self.assertEqual(a['depth'].shape, (128, 128))
            # Water: the sum of the fine counts in each 16 x 16 cell.
            self.assertTrue((a['water'] == count.astype(np.int64).reshape(128, 16, 128, 16).sum(axis=(1, 3))).all())
            dep, wet = a['depth'], a['water'] > 0
            self.assertTrue(np.isnan(dep[~wet]).all()); self.assertTrue(np.isnan(a['filled'][~wet]).all())
            # The west water: AAA wins (5 m) where it has values.
            self.assertTrue(np.allclose(dep[10:100, 20:60], 5.0))
            # The pond, east of AAA's hole: BBB's 7 m.
            self.assertTrue(np.allclose(dep[95:105, 115:118], 7.0))
            # Column 64 holds the partial water column: still a surveyed water cell.
            self.assertTrue(np.isfinite(dep[:, 64]).all())
            self.assertTrue(r['info']['deepest_filled_m'] <= 7.0 + 1e-6)

    def test_gaps_filled_from_around_and_far_ones_left_nan(self):
        w, s, e, n = C.tile_bounds_lonlat(12, self.X, self.Y)
        far = (w - 1, s - 1, e + 1, n + 1)                       # no BlueTopo anywhere ...
        with tempfile.TemporaryDirectory() as d:
            # ... except a strip at the west edge: the water further east is too far for small fills.
            strip = (w + (e - w) * 0.03, s - 1, e + 1, n + 1)
            ctx, _ = self.world(d, [('BlueTopo_AAA_1.tiff', -4.0, strip)], fills=[16, 32])
            r = done(W.coarse(ctx))
            a = C.load_arrays(ctx.path(C.COARSE_FILE))
            dep, fil, wet = a['depth'], a['filled'], a['water'] > 0
            surveyed = np.isfinite(dep)
            self.assertTrue(surveyed[:, :3].all() and not surveyed[:, 8:].any())
            self.assertTrue(np.allclose(fil[surveyed], dep[surveyed]))           # a surveyed cell keeps its mean
            self.assertTrue(np.allclose(fil[:, 4:8][wet[:, 4:8]], 4.0))          # near gaps take the depth around
            self.assertTrue(np.isnan(fil[:, 40:64]).all())                       # far ones stay NaN (prep: DRVAL1)
            self.assertEqual(r['info']['wet_cells_without_depth'], int((wet & np.isnan(fil)).sum()))
            self.assertGreater(r['info']['wet_cells_without_depth'], 0)
        with tempfile.TemporaryDirectory() as d:
            ctx, _ = self.world(d, [('BlueTopo_AAA_1.tiff', -4.0, far)])
            W.coarse(ctx)
            a = C.load_arrays(ctx.path(C.COARSE_FILE))
            self.assertTrue(np.isnan(a['depth']).all() and np.isnan(a['filled']).all())

    def test_positive_elevation_is_depth_zero(self):
        with tempfile.TemporaryDirectory() as d:
            ctx, _ = self.world(d, [('BlueTopo_AAA_1.tiff', 1.5, None)])
            W.coarse(ctx)
            dep = C.load_arrays(ctx.path(C.COARSE_FILE))['depth']
            self.assertEqual(float(np.nanmax(dep)), 0.0); self.assertEqual(float(np.nanmin(dep)), 0.0)

    def test_same_bytes_twice(self):
        hashes = []
        w, s, e, n = C.tile_bounds_lonlat(12, self.X, self.Y)
        for _ in range(2):
            with tempfile.TemporaryDirectory() as d:
                ctx, _ = self.world(d, [('BlueTopo_AAA_1.tiff', -6.25, (w + (e - w) * 0.2, s + (n - s) * 0.3, w + (e - w) * 0.3, s + (n - s) * 0.5))])
                hashes.append(W.coarse(ctx)['outputs'])
        self.assertEqual(hashes[0], hashes[1])

    def test_missing_file_and_bad_cell(self):
        with tempfile.TemporaryDirectory() as d:
            ctx, _ = self.world(d, [('BlueTopo_AAA_1.tiff', -5.0, None)])
            ctx.lock['tiles'].append({'tile': 'ZZZ', 'file': 'BlueTopo_ZZZ_1.tiff'})
            with self.assertRaises(C.BuildStop) as e: W.coarse(ctx)
            self.assertEqual(e.exception.code, C.EXIT_MISSING); self.assertIn('fetch', e.exception.message)
            ctx.lock['tiles'].pop(); ctx.cfg['prep']['coarse_cell_px'] = 64
            with self.assertRaises(C.BuildStop) as e: W.coarse(ctx)
            self.assertEqual(e.exception.code, C.EXIT_USAGE)


def real_lock(cache, box):
    tifs = sorted(f for f in os.listdir(cache) if f.startswith('BlueTopo_') and f.endswith('.tiff'))
    return dict(chart_lock(box), tiles=[{'tile': f.split('_')[1], 'file': f} for f in tifs])


@need
@unittest.skipUnless(CACHE and os.path.isdir(CACHE or ''), 'RELIEF_CACHE (the BlueTopo cache) is not set')
class RealCoarse(unittest.TestCase):
    def test_four_tiles_twice(self):
        """Real charts and BlueTopo, 2 x 2 zoom-12 tiles around Tangier Sound: the
        same coarse layer twice, with depths the Bay has."""
        x, y = (int(v) for v in C.lonlat_to_tile(-76.0, 37.97, 12))
        box = tile_box(12, x, y, x + 2, y + 2)
        lock = real_lock(CACHE, box)
        outs = []
        for _ in range(2):
            with tempfile.TemporaryDirectory() as d:
                for t in C.water_tiles(box, 'fine'): W.water_tile(ctx_for('water', d, lock=lock, box=box), 'fine', *t)
                r = W.coarse(ctx_for('coarse', d, lock=lock, box=box, cache=CACHE))
                a = C.load_arrays(os.path.join(d, C.COARSE_FILE))
                outs.append((r['outputs'], r['info']))
        self.assertEqual(outs[0], outs[1])
        f = a['filled'][a['water'] > 0]
        self.assertGreater(np.isfinite(f).mean(), 0.99)
        self.assertTrue(0 <= np.nanmin(f) and np.nanmax(f) < 70)


def depth_drawn_tiles():
    """The tiles at zooms 11 to 14 where site/map/depth.pmtiles draws a depth
    (decoded as the map decodes it: 0 and 255 are not drawn), from its zoom-12 tiles."""
    import io
    from PIL import Image
    from pmtiles.reader import MmapSource, Reader
    bd = C.load_build_depth(C.REPO)
    box = bd.chart_box(bd.chart_files())
    out = {z: set() for z in (11, 12, 13, 14)}
    with open(os.path.join(C.REPO, 'site', 'map', 'depth.pmtiles'), 'rb') as f:
        rd = Reader(MmapSource(f))
        for _, x, y in C.water_tiles(box, 'fine'):
            t = rd.get(12, x, y)
            if not t: continue
            a = np.asarray(Image.open(io.BytesIO(t)).convert('RGB')).astype(np.float64)
            v = a[..., 0] * 0.25 + a[..., 1] * 64 + a[..., 2] * 16384
            m = (v > 0) & (v < 63.75)
            if not m.any(): continue
            out[12].add((x, y)); out[11].add((x >> 1, y >> 1))
            for z, k in ((13, 2), (14, 4)):
                for i, j in W.wet_children(m, k): out[z].add((x * k + i, y * k + j))
    return out


@need
@unittest.skipUnless(STAGE1, 'RELIEF_STAGE1 is not set (the Stage 1 output folder, relief/out)')
class Stage1Counts(unittest.TestCase):
    def test_stage_1_counted_the_tiles_depth_pmtiles_draws(self):
        """Why the plan's 2,004 and 183 are not this step's counts (see CHART_WATER_WET):
        Stage 1's tile_counts.json at zooms 11 to 14 are the tiles where depth.pmtiles draws.
        (If depth.pmtiles is rebuilt this no longer holds, and the test has done its job.)"""
        with open(os.path.join(STAGE1, 'tile_counts.json'), encoding='utf-8') as f: stage1 = json.load(f)
        got = {z: len(v) for z, v in depth_drawn_tiles().items()}
        self.assertEqual(got, {z: stage1[str(z)] for z in got},
                         'depth.pmtiles no longer draws where Stage 1 counted: has it been rebuilt since Stage 1?')


def _wet_flags(t):
    """Worker: the zoom-13 blocks and zoom-14 tiles of one zoom-12 tile that hold chart water."""
    z, x, y = t
    bd, readers = W.charts(_WORKER_CTX)
    count, _ = W.chart_water(bd, readers, x, y)
    if not count.any(): return t, [], []
    return t, [(x * 2 + i, y * 2 + j) for i, j in W.wet_children(count, 2)], [(x * 4 + i, y * 4 + j) for i, j in W.wet_children(count, 4)]


_WORKER_CTX = None


@need
@unittest.skipUnless(WHOLE_BOX, 'RELIEF_SLOW=1 and RELIEF_WHOLE_BOX=1 are not both set (the whole box: about 14 minutes '
                                'on 2 processes, run on its own; see the notes at the top of this file)')
class WholeBox(unittest.TestCase):
    def test_wet_counts_over_todays_charts(self):
        """Every water tile of today's box (1,170 zoom-12 tiles): the wet tiles at
        zooms 14 to 11, and every tile where depth.pmtiles draws is among them.
        Measured: 805 s on 2 processes, too long for npm test's 10 minutes a file."""
        import multiprocessing as mp
        global _WORKER_CTX
        bd = C.load_build_depth(C.REPO)
        box = bd.chart_box(bd.chart_files())
        _WORKER_CTX = ctx_for('water', '/nonexistent', lock=chart_lock(box))
        got = {z: set() for z in (11, 12, 13, 14)}
        with mp.get_context('fork').Pool(2) as pool:
            for (z, x, y), b13, b14 in pool.imap(_wet_flags, C.water_tiles(box, 'fine'), chunksize=4):
                if b13: got[12].add((x, y)); got[11].add((x >> 1, y >> 1))
                got[13].update(b13); got[14].update(b14)
        print('\nwet tiles over the box:', {z: len(v) for z, v in got.items()})
        self.assertEqual({z: len(v) for z, v in got.items()}, CHART_WATER_WET)
        drawn = depth_drawn_tiles()
        for z in got: self.assertTrue(drawn[z] <= got[z], z)


if __name__ == '__main__':
    unittest.main()
