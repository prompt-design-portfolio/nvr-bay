"""P6: prep (tools/relief/prep.py).

Synthetic tests run everywhere the build's Python is. Real-data tests need
RELIEF_CACHE (the BlueTopo cache: GeoTIFFs and their .aux.xml attribute
tables); the full-window ones also RELIEF_SLOW=1.

What is checked:
- windows agree: a region's depth is the same, bit for bit, with twice the
  halo and from a region shifted by any multiple of 64 px (synthetic, both
  levels; real data);
- a halo smaller than the filters' reach is refused;
- water with no survey takes the coarse layer, then DRVAL1, never 0 m, and
  water with no depth at all stops the build with its position;
- the stripe filter takes survey stripes out and keeps scour holes, mounds,
  sand waves and channel walls; the banding filter smooths the stepped facets
  of a sparse survey and leaves a full-coverage survey untouched, bit for bit;
- NOAA's `.filled` swath-gap fills go to the stripe step, not the banding
  filter; `prep.stripe.measured_cut` 0 keeps every measured pixel exactly;
- windows_agree (verify's check) finds windows that agree and ones that do not;
- the sampler matches an exact bilinear sample, agrees between areas and
  takes the first valid value in lock order;
- prep_window writes the file C5.7 describes;
- on real windows (RELIEF_CACHE and RELIEF_SLOW): the stripe filter leaves at
  most 0.3 of the stripe direction's power in interleaved areas, measured_cut
  0 keeps measured pixels, and a `.filled` swath lattice is not smoothed.
"""
import json
import math
import os
import tempfile
import unittest
from unittest import mock

import contract as C

try:
    import numpy as np
    import scipy  # noqa: F401
    import rasterio  # noqa: F401
    HAVE = True
except ImportError:  # pragma: no cover
    HAVE = False

if HAVE:
    import prep as P

need = unittest.skipUnless(HAVE, 'numpy, scipy and rasterio are not installed')
CACHE = os.environ.get('RELIEF_CACHE')
SLOW = os.environ.get('RELIEF_SLOW') == '1'


def cfg():
    return C.config_subset(C.load_config(), C.step('prep')['reads'])


# --- A synthetic world: every input a pure function of global position --------------

BASE_R, BASE_C = 3202176, 2411648   # a real fine window's region corner (Bay Bridge), any would do
IDS = {
    '1': {'coverage': '1', 'bathy_coverage': '1', 'source_survey_id': 'MODERN1', 'horizontal_uncert_fixed': '5'},
    '2': {'coverage': '0', 'bathy_coverage': '0', 'source_survey_id': 'H00002', 'horizontal_uncert_fixed': '50'},
    '3': {'coverage': '1', 'bathy_coverage': '1', 'source_survey_id': 'H00003.interpolated', 'horizontal_uncert_fixed': '5'},
    '4': {'coverage': '1', 'bathy_coverage': '1', 'source_survey_id': 'H00003', 'horizontal_uncert_fixed': '5'},
    '5': {'coverage': '0', 'bathy_coverage': '0', 'source_survey_id': 'H00001_4m_MLLW_1of3.filled', 'horizontal_uncert_fixed': '1'},
    '6': {'coverage': '1', 'bathy_coverage': '0', 'source_survey_id': 'H00006', 'horizontal_uncert_fixed': '5'},
}
PARTIAL_OFF = 0.05   # m: the offset of the partial-coverage lines between modern swaths (World kind 'partial')
PARTIAL_PERIOD, PARTIAL_FROM = 18, 10   # px: lines 8 px wide every 18 px
WAVES_TO = 400       # World kind 'partial': the modern survey's sand waves stop at this row
FILLED_OFF = 0.1   # m: the offset of the .filled strips between modern swaths (World kind 'filled')
STRIPE = 0.12      # m: the offset of the interpolated strips
HOLE = (200, 120, 2.5, 6.0)      # row, col, depth (m), radius (px): a scour hole in the modern survey
MOUND = (300, 380, 2.0, 4.0)     # a mound in the striped survey
WALL_ROW, WALL_M = 420, 6.0      # a channel wall in the striped survey
WAVE_M, WAVE_PX = 0.4, 12.0      # sand waves in the modern survey
TERRACE_M = 0.5                  # the steps of the sparse survey


def _hash01(r, c):
    """A fixed pseudo-random number in [0, 1) per pixel."""
    v = (r.astype(np.uint64) * np.uint64(73856093)) ^ (c.astype(np.uint64) * np.uint64(19349663))
    v = (v * np.uint64(2654435761)) & np.uint64(0xFFFFFF)
    return v.astype(np.float64) / float(0x1000000)


def smooth_depth(r, c):
    return 8.0 + 2.0 * np.sin(c / 150.0) + 1.5 * np.cos(r / 97.0)


def truth_striped(r, c):
    """The striped survey's true depth: no stripes, no noise."""
    return smooth_depth(r, c) + feature(r, c, MOUND) + np.where(r > WALL_ROW, WALL_M, 0.0)


def feature(r, c, f):
    fr, fc, h, rad = f
    return h * np.exp(-((r - fr) ** 2 + (c - fc) ** 2) / (2 * rad * rad))


class World:
    """Inputs (the WorkInputs methods) over a synthetic Bay. Positions are
    relative to (BASE_R, BASE_C) at the fine level. kind: 'mixed' (surveys of
    every kind), 'filled' (the same, with .filled strips between the modern
    survey's swaths), 'unsurveyed' (no BlueTopo at all), 'nodepth' (no
    BlueTopo, no coarse layer, no DRVAL1 in one patch)."""

    def __init__(self, kind='mixed', coarse_value=None):
        self.kind, self.coarse_value = kind, coarse_value

    def rel(self, lvl, r0, c0, h, w):
        s = C.level(lvl).scale
        r = (np.arange(r0, r0 + h, dtype=np.float64) + 0.5) * s - 0.5 - BASE_R
        c = (np.arange(c0, c0 + w, dtype=np.float64) + 0.5) * s - 0.5 - BASE_C
        return r[:, None], c[None, :]

    def land(self, r, c):
        return (r < 40 + 10 * np.sin(c / 50.0)) | ((r - 300) ** 2 + (c - 620) ** 2 < 30 ** 2)

    def mosaic(self, lvl, r0, c0, h, w):
        r, c = self.rel(lvl, r0, c0, h, w)
        r = np.broadcast_to(r, (h, w)); c = np.broadcast_to(c, (h, w))
        D = smooth_depth(r, c)
        contrib = np.zeros((h, w), np.int32)
        modern = c < 256
        striped = (c >= 256) & (c < 512)
        sparse = c >= 512
        D = np.where(modern, D + WAVE_M * np.sin((r + c) / WAVE_PX) + feature(r, c, HOLE), D)
        interp = striped & ((np.floor(c / 4.0) % 2) == 1)
        D = np.where(striped, D + feature(r, c, MOUND) + np.where(r > WALL_ROW, WALL_M, 0.0) + np.where(interp, STRIPE, 0.0), D)
        D = np.where(sparse, np.round(D / TERRACE_M) * TERRACE_M, D)
        D = D + 0.01 * (_hash01(np.floor(r).astype(np.int64), np.floor(c).astype(np.int64)) - 0.5)
        contrib[modern] = 1; contrib[sparse] = 2; contrib[striped & interp] = 3; contrib[striped & ~interp] = 4
        if self.kind == 'filled':   # NOAA's .filled strips between the modern survey's swaths
            fl = modern & ((np.floor(c / 6.0) % 2) == 1)
            D = np.where(fl, D + FILLED_OFF, D); contrib[fl] = 5
        if self.kind == 'partial':  # partial-coverage lines between the modern survey's swaths, over
            # sand waves north of WAVES_TO and a smooth bottom south of it
            D = np.where(modern & (r >= WAVES_TO), D - WAVE_M * np.sin((r + c) / WAVE_PX), D)
            pl = modern & ((np.floor(c) % PARTIAL_PERIOD) >= PARTIAL_FROM)
            D = np.where(pl, D + PARTIAL_OFF, D); contrib[pl] = 6
        gap = (r >= 500) & (r < 530) & (c >= 100) & (c < 140)
        none = gap | (self.kind not in ('mixed', 'filled', 'partial'))
        elev = np.where(none, np.nan, -D).astype(np.float32)
        contrib[none] = 0
        return elev, contrib, {'tiles': 1}

    def water(self, lvl, r0, c0, h, w):
        s = C.level(lvl).scale
        sub = (np.arange(4) + 0.5) / 4
        cnt = np.zeros((h, w), np.int64)
        R = np.arange(r0, r0 + h, dtype=np.float64)[:, None] * s - BASE_R
        Cc = np.arange(c0, c0 + w, dtype=np.float64)[None, :] * s - BASE_C
        for a in sub:
            for b in sub:
                cnt += ~self.land(R + a * s, Cc + b * s)
        rc, cc = self.rel(lvl, r0, c0, h, w)
        centre_water = ~self.land(rc, cc)
        dv = np.where(cc < 400, 3.0, 5.5) * np.ones((h, w))
        if self.kind == 'nodepth':
            dv = np.where((rc > 560) & (rc < 720) & (cc > 80) & (cc < 240), np.nan, dv)
        drval1 = np.where(centre_water, dv, np.nan).astype(np.float32)
        return cnt.astype(np.uint8), drval1

    def coarse(self):
        cell = 16
        n0r, n0c = (BASE_R - 8192) // cell, (BASE_C - 8192) // cell
        H = W = 2048
        if self.coarse_value is None:
            filled = np.full((H, W), np.nan, np.float32)
        else:
            rr = np.arange(H)[:, None] * cell + n0r * cell - BASE_R
            filled = np.where(rr > 650, np.float32(self.coarse_value), np.nan).astype(np.float32) * np.ones((1, W), np.float32)
        return filled, [n0r * cell, n0c * cell], cell

    def contributors(self):
        return IDS


def region(lvl, dr, dc, size):
    """A region of the level at (BASE + dr, BASE + dc) fine pixels, on the 64 grid."""
    s = C.level(lvl).scale
    return (BASE_R // s + dr) // 64 * 64, (BASE_C // s + dc) // 64 * 64, size


# --- Tests ----------------------------------------------------------------------------

@need
class Reach(unittest.TestCase):
    def test_reach_fits_the_default_halo(self):
        # The fine level's reach (289 px with the partial-coverage garrote's
        # 40 m smoothing) rounds up to a 320-px halo; the low level's to 256.
        c = cfg()
        for lv, h in (('fine', 320), ('low', 256)):
            r = P.reach(c, lv)
            self.assertLessEqual(r['total'], h, (lv, r))
            self.assertEqual(P.halo_px(c, lv), h)
        self.assertGreater(P.reach(c, 'fine')['stripe_depth'], 0)
        self.assertEqual(P.reach(c, 'low')['stripe_depth'], 0)

    def test_blur_reach_is_true(self):
        """An impulse moves no output pixel past blur_reach, and the wide blur is a Gaussian."""
        from scipy import ndimage as ndi
        for s in (2.0, 5.3, 8.0, 16.0, 30.0):
            n = 1024
            x = np.zeros((n, n), np.float32); x[512, 512] = 1.0
            y = P.blur(x, s)
            nz = np.nonzero(y)
            reach = max(np.abs(nz[0] - 512).max(), np.abs(nz[1] - 512).max())
            self.assertLessEqual(reach, P.blur_reach(s), s)
            ref = ndi.gaussian_filter(x.astype(np.float64), s, mode='constant')
            self.assertLess(np.abs(y - ref).max() / ref.max(), 0.12, s)
            self.assertAlmostEqual(float(y.sum()), 1.0, delta=0.01)

    def test_blur_depends_on_position_only(self):
        rng = np.random.default_rng(3)
        big = rng.standard_normal((1024, 1024)).astype(np.float32)
        for s in (3.0, 8.0, 16.0):
            a = P.blur(big, s)
            b = P.blur(big[128:896, 64:960], s)
            r = P.blur_reach(s)
            self.assertTrue(np.array_equal(a[128 + r:896 - r, 64 + r:960 - r], b[r:768 - r, r:896 - r]), s)

    def test_boxsum_is_exact(self):
        rng = np.random.default_rng(5)
        x = rng.integers(0, 4000, (700, 900)).astype(np.float32)
        k = 17
        got = P.boxsum(x, k)
        p = np.pad(x.astype(np.int64), k // 2)
        cs = p.cumsum(0).cumsum(1); cs = np.pad(cs, ((1, 0), (1, 0)))
        ref = cs[k:, k:] - cs[:-k, k:] - cs[k:, :-k] + cs[:-k, :-k]
        self.assertTrue(np.array_equal(got, ref.astype(np.float64)))


@need
class WindowsAgree(unittest.TestCase):
    """The core is the same with twice the halo and from shifted regions."""

    def run_level(self, lvl, size):
        c, w = cfg(), World()
        r0, c0, _ = region(lvl, 0, 0, size)
        a = P.prep_region(w, c, lvl, r0, c0, size)
        b = P.prep_region(w, c, lvl, r0, c0, size, halo=2 * a['halo'])
        self.assertEqual(C.array_sha256(a['depth']), C.array_sha256(b['depth']))
        self.assertEqual(C.array_sha256(a['count']), C.array_sha256(b['count']))
        for dr, dc in ((64, -128), (-128, 64), (size // 128 * 64, size // 128 * 64)):
            s = P.prep_region(w, c, lvl, r0 + dr, c0 + dc, size)
            ra, rb = max(0, dr), min(size, size + dr); ca, cb = max(0, dc), min(size, size + dc)
            one = a['depth'][ra:rb, ca:cb]; two = s['depth'][ra - dr:rb - dr, ca - dc:cb - dc]
            self.assertTrue(one.size > 0)
            self.assertEqual(one.tobytes(), two.tobytes(), (lvl, dr, dc))
        return a

    def test_fine(self):
        a = self.run_level('fine', 768)
        water = a['count'] > 0
        self.assertTrue(np.isfinite(a['depth'][water]).all())
        self.assertTrue(np.isnan(a['depth'][~water]).all())
        self.assertGreater(a['info']['striped_share'], 0.1)
        self.assertGreater(a['info']['smoothed_share'], 0.1)

    def test_low(self):
        a = self.run_level('low', 192)
        self.assertEqual(a['info']['striped_share'], 0.0)

    def test_same_bytes_twice(self):
        c, w = cfg(), World()
        r0, c0, _ = region('fine', 0, 0, 512)
        a = P.prep_region(w, c, 'fine', r0, c0, 512); b = P.prep_region(w, c, 'fine', r0, c0, 512)
        self.assertEqual(C.array_sha256(a['depth']), C.array_sha256(b['depth']))
        self.assertEqual(a['info'], b['info'])


@need
class Halo(unittest.TestCase):
    def test_small_halo_refused(self):
        c, w = cfg(), World()
        r0, c0, _ = region('fine', 0, 0, 256)
        for h in (0, 192, 250, 300, np.int64(192), 512.0, True, '512'):
            with self.assertRaises(C.BuildStop) as e:
                P.prep_region(w, c, 'fine', r0, c0, 256, halo=h)
            self.assertEqual(e.exception.code, C.EXIT_USAGE)
            self.assertIn('halo', e.exception.message)

    def test_numpy_halo_accepted(self):
        """The prep file stores the halo as int64: twice a stored halo must work."""
        c, w = cfg(), World()
        r0, c0, _ = region('fine', 0, 0, 256)
        a = P.prep_region(w, c, 'fine', r0, c0, 256, halo=512)
        b = P.prep_region(w, c, 'fine', r0, c0, 256, halo=np.int64(512))
        self.assertEqual(C.array_sha256(a['depth']), C.array_sha256(b['depth']))
        self.assertIs(type(b['halo']), int)
        self.assertEqual(b['halo'], 512)

    def test_misaligned_region_refused(self):
        with self.assertRaises(C.BuildStop):
            P.prep_region(World(), cfg(), 'fine', 3202177, 2411648, 256)

    def test_halo_min_setting_is_kept(self):
        c = cfg(); c['prep']['halo_min_px'] = 340
        self.assertEqual(P.halo_px(c, 'fine'), 384)
        c['prep']['halo_min_px'] = 0
        self.assertEqual(P.halo_px(c, 'fine'), 320)
        self.assertEqual(P.halo_px(c, 'low'), 192)


@need
class Gaps(unittest.TestCase):
    def test_unsurveyed_water_takes_drval1_never_0(self):
        c = cfg()
        r0, c0, _ = region('fine', 0, 0, 768)
        a = P.prep_region(World('unsurveyed'), c, 'fine', r0, c0, 768)
        water = a['count'] > 0
        d = a['depth']
        self.assertTrue(np.isfinite(d[water]).all())
        self.assertGreaterEqual(float(d[water].min()), 3.0 - 1e-4)
        self.assertLessEqual(float(d[water].max()), 5.5 + 1e-4)
        rr = np.arange(r0, r0 + 768)[:, None] - BASE_R; cc = np.arange(c0, c0 + 768)[None, :] - BASE_C
        far3 = water & (cc < 300) & (np.abs(rr - 100) < 1e9) & (cc > 50)
        far5 = water & (cc > 500)
        self.assertLess(float(np.abs(d[far3] - 3.0).max()), 1e-4)
        self.assertLess(float(np.abs(d[far5] - 5.5).max()), 1e-4)
        self.assertEqual(a['info']['fill_px']['fine'], 0)
        self.assertGreater(a['info']['fill_px']['drval1'], 0)
        self.assertGreater(a['info']['fill_px']['drval1_near'], 0, 'chart-edge pixels whose centre is on land')

    def test_coarse_layer_before_drval1(self):
        c = cfg()
        r0, c0, _ = region('fine', 0, 0, 768)
        a = P.prep_region(World('unsurveyed', coarse_value=12.0), c, 'fine', r0, c0, 768)
        rr = np.arange(r0, r0 + 768)[:, None] - BASE_R + 0 * np.arange(768)[None, :]
        water = a['count'] > 0
        deep = water & (rr > 720)
        self.assertLess(float(np.abs(a['depth'][deep] - 12.0).max()), 1e-4)
        self.assertGreater(a['info']['fill_px']['coarse'], 0)

    def test_no_depth_stops_with_position(self):
        c = cfg()
        r0, c0, _ = region('fine', 0, 0, 768)
        with self.assertRaises(C.BuildStop) as e:
            P.prep_region(World('nodepth'), c, 'fine', r0, c0, 768)
        self.assertEqual(e.exception.code, C.EXIT_CHECK)
        self.assertIn('no depth', e.exception.message)
        self.assertRegex(e.exception.message, r'pixel \(\d+, \d+\), -?\d+\.\d+, -?\d+\.\d+')

    def test_survey_gap_is_filled_from_around(self):
        c = cfg()
        r0, c0, _ = region('fine', 0, 0, 768)
        a = P.prep_region(World(), c, 'fine', r0, c0, 768, diag=True)
        rr = np.arange(r0, r0 + 768)[:, None] - BASE_R; cc = np.arange(c0, c0 + 768)[None, :] - BASE_C
        gap = (rr >= 500) & (rr < 530) & (cc >= 100) & (cc < 140)
        self.assertTrue(np.isnan(a['survey'][gap]).all())
        self.assertTrue(np.isfinite(a['filled'][gap]).all())
        ref = smooth_depth(rr, cc) * np.ones_like(a['filled'])
        self.assertLess(float(np.abs(a['filled'][gap] - ref[gap]).max()), 0.6)
        self.assertGreater(a['info']['fill_px']['fine'], 0)


@need
class Filters(unittest.TestCase):
    """Stripes out, real features kept; facets smoothed, modern surveys untouched."""

    @classmethod
    def setUpClass(cls):
        c = cfg()
        cls.r0, cls.c0, _ = region('fine', 0, 0, 768)
        cls.a = P.prep_region(World(), c, 'fine', cls.r0, cls.c0, 768, diag=True)
        cls.rr = (np.arange(cls.r0, cls.r0 + 768)[:, None] - BASE_R) * np.ones((1, 768))
        cls.cc = (np.arange(cls.c0, cls.c0 + 768)[None, :] - BASE_C) * np.ones((768, 1))

    def box(self, r0, r1, c0, c1):
        return (self.rr >= r0) & (self.rr < r1) & (self.cc >= c0) & (self.cc < c1)

    def stripe_amp(self, d, m):
        """Mean depth on the interpolated strips minus on the measured ones, less the true depth."""
        interp = (np.floor(self.cc / 4.0) % 2) == 1
        e = d - truth_striped(self.rr, self.cc)
        return float(e[m & interp].mean() - e[m & ~interp].mean())

    def test_stripes_removed(self):
        a = self.a
        m = self.box(150, 380, 290, 480) & ~self.box(270, 330, 350, 410)
        before, after = self.stripe_amp(a['survey'], m), self.stripe_amp(a['striped'], m)
        self.assertAlmostEqual(before, STRIPE, delta=0.01)
        self.assertLess(abs(after), 0.15 * STRIPE, (before, after))
        self.assertGreater(float(a['inter'][m].mean()), 0.9)

    def test_mound_and_wall_kept(self):
        a = self.a
        fr, fc, h, _ = MOUND
        for name in ('survey', 'striped'):
            d = a[name]
            ring = self.box(fr - 20, fr + 21, fc - 20, fc + 21) & ~self.box(fr - 12, fr + 13, fc - 12, fc + 13)
            top = self.box(fr - 1, fr + 2, fc - 1, fc + 2)
            setattr(self, 'mound_' + name, float(d[top].mean() - d[ring].mean()))
        self.assertGreater(self.mound_striped, 0.9 * self.mound_survey, (self.mound_survey, self.mound_striped))
        for name in ('survey', 'striped'):
            d = a[name]
            up = self.box(WALL_ROW - 14, WALL_ROW - 6, 300, 340); down = self.box(WALL_ROW + 7, WALL_ROW + 15, 300, 340)
            setattr(self, 'wall_' + name, float(d[down].mean() - d[up].mean()))
            col = d[:, int(320 + BASE_C - self.c0)]
            setattr(self, 'slope_' + name, float(np.nanmax(np.abs(np.diff(col)))))
        # The garrote rounds the wall's shoulders a little (detail under tau
        # next to it goes); its height and its face stay.
        self.assertGreater(self.wall_striped, 0.9 * self.wall_survey, (self.wall_survey, self.wall_striped))
        self.assertGreater(self.slope_striped, 0.85 * self.slope_survey, (self.slope_survey, self.slope_striped))

    def test_modern_survey_untouched(self):
        a = self.a
        m = self.box(60, 450, 20, 200) & (a['count'] == 16)
        self.assertTrue(np.array_equal(a['survey'][m], a['striped'][m]), 'a full-coverage survey must keep every value')
        fr, fc, h, _ = HOLE
        hole = self.box(fr - 1, fr + 2, fc - 1, fc + 2)
        self.assertTrue(np.array_equal(a['survey'][hole], a['striped'][hole]))

    def test_terraces_smoothed(self):
        a = self.a
        m = self.box(100, 560, 560, 740) & ~self.box(250, 350, 570, 680)
        m &= (a['count'] == 16)
        from scipy import ndimage as ndi

        def lap(d):
            x = np.where(np.isfinite(d), d, 0)
            return np.abs(ndi.laplace(x.astype(np.float64)))
        inner = ndi.binary_erosion(m, iterations=3)
        before, after = float(np.sqrt(np.mean(lap(a['survey'])[inner] ** 2))), float(np.sqrt(np.mean(lap(a['striped'])[inner] ** 2)))
        self.assertLess(after, 0.2 * before, (before, after))
        ref = smooth_depth(self.rr, self.cc)
        self.assertLess(float(np.abs(a['striped'][inner] - ref[inner]).mean()), 0.15)


@need
class SurveyRows(unittest.TestCase):
    def test_filled_is_interpolated_and_not_smoothed(self):
        p = cfg()['prep']
        filled, modern, interp, sparse = IDS['5'], IDS['1'], IDS['3'], IDS['2']
        self.assertTrue(P.interpolated(filled)); self.assertTrue(P.interpolated(interp))
        self.assertFalse(P.interpolated(modern)); self.assertFalse(P.interpolated(sparse))
        self.assertEqual(P.sigma_m(filled, p), 0.0)
        self.assertEqual(P.sigma_m(modern, p), 0.0)
        self.assertEqual(P.sigma_m(sparse, p), 30.0)
        # A generalised interpolated survey (coverage 0) is still smoothed by its uncertainty.
        self.assertEqual(P.sigma_m({'coverage': '0', 'source_survey_id': 'H1.interpolated', 'horizontal_uncert_fixed': '500'}, p), 45.0)
        self.assertFalse(P.interpolated({'source_survey_id': None}))


@need
class Filled(unittest.TestCase):
    """.filled strips between a modern survey's swaths: the stripe step, not the banding filter."""

    def test_filled_strips_go_to_the_stripe_step(self):
        c = cfg()
        r0, c0, _ = region('fine', 0, 0, 768)
        a = P.prep_region(World('filled'), c, 'fine', r0, c0, 768, diag=True)
        rr = (np.arange(r0, r0 + 768)[:, None] - BASE_R) * np.ones((1, 768)); cc = (np.arange(c0, c0 + 768)[None, :] - BASE_C) * np.ones((768, 1))
        m = (rr > 120) & (rr < 460) & (cc > 30) & (cc < 200) & (a['count'] == 16)
        m &= ~((np.abs(rr - HOLE[0]) < 20) & (np.abs(cc - HOLE[1]) < 20))
        self.assertEqual(float(a['smap'][m].max()), 0.0, 'the swath lattice must not reach the smoothing map')
        self.assertGreater(float(a['inter'][m].mean()), 0.9)
        fl = (np.floor(cc / 6.0) % 2) == 1

        def offset(d):
            e = d - smooth_depth(rr, cc) - WAVE_M * np.sin((rr + cc) / WAVE_PX)
            return float(e[m & fl].mean() - e[m & ~fl].mean())
        self.assertAlmostEqual(offset(a['survey']), FILLED_OFF, delta=0.01)
        self.assertLess(abs(offset(a['striped'])), 0.3 * FILLED_OFF)


class _NoPartial(World):
    """World('partial') with bathy_coverage 1 in every contributor row, so no
    survey is in the second stripe class; nothing else prep reads changes."""

    def __init__(self): super().__init__('partial')

    def contributors(self):
        return {k: {**v, 'bathy_coverage': '1'} for k, v in IDS.items()}


@need
class Partial(unittest.TestCase):
    """Partial-coverage lines (bathy_coverage 0) interleaved with a modern
    survey: the second garrote takes their stripes out where the bottom is
    smooth at the lines' scale (as in the lower Bay's deep water), and keeps
    the modern survey's scour hole and sand waves (where real relief stands
    above the cut, the lines riding on it stay too: by design, the garrote
    keeps such pixels almost whole); a partial survey alone is untouched;
    with tau_m 0 the class does nothing, so elsewhere the depth is the
    interpolated class's alone."""

    @classmethod
    def setUpClass(cls):
        cls.r0, cls.c0, _ = region('fine', 0, 0, 768)
        cls.a = P.prep_region(World('partial'), cfg(), 'fine', cls.r0, cls.c0, 768, diag=True)
        off = cfg(); off['prep']['stripe']['partial']['tau_m'] = 0.0
        cls.off = P.prep_region(World('partial'), off, 'fine', cls.r0, cls.c0, 768, diag=True)
        cls.none = P.prep_region(_NoPartial(), cfg(), 'fine', cls.r0, cls.c0, 768, diag=True)
        r, c = World().rel('fine', cls.r0, cls.c0, 768, 768)
        cls.rr, cls.cc = np.broadcast_to(r, (768, 768)), np.broadcast_to(c, (768, 768))

    def test_partial_rule(self):
        self.assertTrue(P.partial(IDS['6']))
        self.assertTrue(P.partial(IDS['2']), 'an old sparse survey lacks full coverage too')
        self.assertFalse(P.partial(IDS['1'])); self.assertFalse(P.partial(IDS['5']), 'NOAA fills are the other class')
        self.assertFalse(P.partial({'source_survey_id': 'X'}), 'no bathy_coverage: not counted')

    def lines(self, d):
        """Mean depth error on the partial lines less that on the modern swaths, on the smooth bottom away from the edges."""
        a = self.a
        zone = (a['count'] > 0) & (self.cc > 40) & (self.cc < 216) & (self.rr > WAVES_TO + 40) & (self.rr < 700)
        pl = (np.floor(self.cc) % PARTIAL_PERIOD) >= PARTIAL_FROM
        e = d - smooth_depth(self.rr, self.cc)
        return float(e[zone & pl].mean() - e[zone & ~pl].mean())

    def test_stripes_removed(self):
        before, after = self.lines(self.a['smoothed']), self.lines(self.a['striped'])
        self.assertGreater(before, 0.8 * PARTIAL_OFF, before)
        self.assertLess(abs(after), 0.3 * PARTIAL_OFF, (before, after))
        self.assertGreater(self.a['info']['partial_share'], 0.1)

    def test_hole_and_waves_kept(self):
        a = self.a
        hr, hc, hd, _ = HOLE
        base = smooth_depth(self.rr, self.cc) + WAVE_M * np.sin((self.rr + self.cc) / WAVE_PX)
        at = (np.abs(self.rr - hr) < 1) & (np.abs(self.cc - hc) < 1)
        for name in ('smoothed', 'striped'):
            setattr(self, 'hole_' + name, float((a[name] - base)[at].max()))
        self.assertGreater(self.hole_striped, 0.9 * hd, (self.hole_smoothed, self.hole_striped))
        zone = (a['count'] > 0) & (self.cc > 40) & (self.cc < 216) & (self.rr > 260) & (self.rr < WAVES_TO - 40)
        amp = lambda d: float(np.std((d - smooth_depth(self.rr, self.cc))[zone]))
        self.assertGreater(amp(a['striped']), 0.85 * amp(a['smoothed']), 'the sand waves keep their height')

    def test_partial_alone_untouched(self):
        """The sparse survey (bathy_coverage 0) far from any other is left as the first class left it."""
        a = self.a
        inner = (a['count'] > 0) & (self.cc > 600) & (a['inter_partial'] == 0) & (a['inter'] == 0)
        self.assertGreater(int(inner.sum()), 5000)
        self.assertTrue(np.array_equal(a['striped'][inner], self.off['striped'][inner]))

    def test_off_is_the_first_class_alone(self):
        """tau_m 0: every value is the first class's, as in a run with no partial
        survey at all; with it on, values change only where the weight is above 0."""
        a, o, n = self.a, self.off, self.none
        water = a['count'] > 0
        self.assertEqual(float(n['inter_partial'].max()), 0.0, 'no partial survey: no weight')
        self.assertFalse(np.array_equal(a['striped'][water], n['striped'][water]), 'with the class on, the lines change')
        self.assertTrue(np.array_equal(o['striped'][water], n['striped'][water]))
        same = water & (a['inter_partial'] == 0)
        self.assertTrue(np.array_equal(a['striped'][same], o['striped'][same]))
        self.assertTrue(np.array_equal(o['inter'], a['inter']), 'the first class\'s weight does not depend on the second')

    def test_same_bytes_twice(self):
        b = P.prep_region(World('partial'), cfg(), 'fine', self.r0, self.c0, 768)
        self.assertEqual(C.array_sha256(b['depth']), C.array_sha256(self.a['depth']))

    def test_setting_is_checked(self):
        for bad in (-0.1, '0.07', None):
            d = C.load_config(); d['prep']['stripe']['partial']['tau_m'] = bad
            self.assertTrue(C.validate_config(d), bad)
        d = C.load_config(); del d['prep']['stripe']['partial']
        self.assertTrue(C.validate_config(d), 'the partial block is required')


@need
class MeasuredCut(unittest.TestCase):
    """prep.stripe.measured_cut: 0 keeps every measured pixel exactly, 1 is the default."""

    @classmethod
    def setUpClass(cls):
        cls.r0, cls.c0, _ = region('fine', 0, 0, 768)
        cls.runs = {}
        for q in (0.0, 0.5, 1.0):
            c = cfg(); c['prep']['stripe']['measured_cut'] = q
            cls.runs[q] = P.prep_region(World(), c, 'fine', cls.r0, cls.c0, 768, diag=True)

    def test_default_is_one(self):
        self.assertEqual(C.load_config()['prep']['stripe']['measured_cut'], 1.0)
        a = P.prep_region(World(), cfg(), 'fine', self.r0, self.c0, 768)
        self.assertEqual(C.array_sha256(a['depth']), C.array_sha256(self.runs[1.0]['depth']))

    def test_zero_keeps_measured_pixels(self):
        a = self.runs[0.0]
        water = a['count'] > 0
        # measured_cut is the interpolated class's setting: pixels the
        # partial-coverage class also works on (along the sparse survey) are left out.
        meas = water & ~a['interp'] & np.isfinite(a['survey']) & (a['inter'] > 0) & (a['inter_partial'] == 0)
        self.assertGreater(int(meas.sum()), 10000)
        self.assertTrue(np.array_equal(a['striped'][meas], a['smoothed'][meas]))
        interp = water & a['interp'] & (a['inter'] > 0.5)
        self.assertGreater(float(np.abs(a['striped'][interp] - a['smoothed'][interp]).mean()), 0.03, 'the strips are still cut')

    def test_between(self):
        """The measured strips' own fine detail (the 1 cm noise) shrinks as the cut grows."""
        water = self.runs[1.0]['count'] > 0
        meas = water & ~self.runs[1.0]['interp'] & (self.runs[1.0]['inter'] > 0.9) & (self.runs[1.0]['inter_partial'] == 0)
        ch = {q: float(np.abs(r['striped'] - r['smoothed'])[meas].mean()) for q, r in self.runs.items()}
        self.assertEqual(ch[0.0], 0.0)
        self.assertLess(ch[0.0], ch[0.5]); self.assertLess(ch[0.5], ch[1.0])

    def test_setting_is_checked(self):
        for bad in (-0.1, 1.5, '1'):
            d = C.load_config(); d['prep']['stripe']['measured_cut'] = bad
            self.assertTrue(C.validate_config(d), bad)


class _Shifted(World):
    """A World whose mosaic depends on where the area starts: windows cannot agree."""

    def mosaic(self, lvl, r0, c0, h, w):
        e, k, st = super().mosaic(lvl, r0, c0, h, w)
        return e + np.float32(0.001 * ((c0 // 64) % 3)), k, st


class _StopsAt(World):
    """A World whose prep stops for areas starting at column c_stop."""

    def __init__(self, c_stop, **kw):
        super().__init__(**kw); self.c_stop = c_stop

    def mosaic(self, lvl, r0, c0, h, w):
        if c0 == self.c_stop: raise C.BuildStop(C.EXIT_CHECK, 'prep: stand-in stop')
        return super().mosaic(lvl, r0, c0, h, w)


class _NoRow(World):
    """A World whose contributor table lacks id 3 (the striped survey's interpolated strips)."""

    def contributors(self):
        return {k: v for k, v in IDS.items() if k != '3'}

    def close(self): pass


@need
class Contributors(unittest.TestCase):
    def test_a_contributor_with_no_row_stops_the_window_and_writes_nothing(self):
        """Plan 5, build-time checks: every contributor id has a row in the attribute
        tables (inputs/contributors.json). A window that meets one without a row stops
        the build (exit 1) with the id, and no prep file is written for it."""
        c = C.load_config()
        r0, c0, _ = region('fine', 0, 0, 768)
        x, y = 589, 782
        with tempfile.TemporaryDirectory() as work:
            ctx = C.step_context(C.Context(work=work, cache=work, cfg=c, lock={'tiles': []}), 'prep')
            # A small region in place of the whole window, read from the World.
            with mock.patch.object(C, 'window_region', return_value=(r0, c0, 768)), mock.patch.object(P, 'WorkInputs', lambda ctx: _NoRow()):
                with self.assertRaises(C.BuildStop) as e:
                    P.prep_window(ctx, 'fine', 11, x, y)
            self.assertEqual(e.exception.code, C.EXIT_CHECK)
            self.assertIn('have no row in', e.exception.message)
            self.assertRegex(e.exception.message, r'contributor id\(s\) 3 have')
            self.assertIn(C.CONTRIBUTORS_FILE, e.exception.message)
            self.assertFalse(os.path.exists(os.path.join(work, C.prep_path('fine', 11, x, y))))
            self.assertFalse(os.path.exists(os.path.join(work, 'prep')), 'no prep file written')

    def test_every_contributor_with_a_row_passes(self):
        a = P.prep_region(World(), cfg(), 'fine', *region('fine', 0, 0, 768))
        self.assertTrue(np.isfinite(a['depth'][a['count'] > 0]).all())


@need
class Agree(unittest.TestCase):
    """regions_agree, the core of windows_agree (verify)."""

    def test_agree(self):
        c = cfg(); r0, c0, n = region('fine', 0, 0, 512)
        res = P.regions_agree(World(), c, 'fine', r0, c0, n, [(r0 + 64, c0 + 256, n)])
        self.assertTrue(res['agree'], res)
        self.assertTrue(res['twice_the_halo'])
        self.assertEqual(res['shifted']['overlap_px'], 448 * 256)
        json.dumps(res)

    def test_disagree(self):
        c = cfg(); r0, c0, n = region('fine', 0, 0, 512)
        res = P.regions_agree(_Shifted(), c, 'fine', r0, c0, n, [(r0, c0 + 64, n)])
        self.assertFalse(res['agree'])
        self.assertFalse(res['shifted']['same'])

    def test_falls_back_when_the_first_neighbour_stops(self):
        c = cfg(); r0, c0, n = region('fine', 0, 0, 512)
        h = P.halo_px(c, 'fine')
        res = P.regions_agree(_StopsAt(c0 + 256 - h), c, 'fine', r0, c0, n, [(r0, c0 + 256, n), (r0, c0 - 256, n)])
        self.assertTrue(res['agree'], res)
        self.assertEqual(res['shifted']['region'], [r0, c0 - 256, n])
        self.assertEqual(len(res['not_used']), 1)
        none = P.regions_agree(_StopsAt(c0 + 256 - h), c, 'fine', r0, c0, n, [(r0, c0 + 256, n)])
        self.assertFalse(none['agree']); self.assertIsNone(none['shifted'])


# --- The sampler on synthetic GeoTIFFs -----------------------------------------------

def write_tif(path, transform, elev, contrib, crs='EPSG:26918'):
    import rasterio
    H, W = elev.shape
    with rasterio.open(path, 'w', driver='GTiff', width=W, height=H, count=3, dtype='float32', crs=crs,
                       transform=transform, nodata=float('nan'), tiled=True, blockxsize=256, blockysize=256, compress='deflate') as ds:
        ds.write(elev.astype(np.float32), 1)
        ds.write(np.zeros_like(elev, np.float32), 2)
        ds.write(contrib.astype(np.float32), 3)


def lonlat_bbox(path):
    import rasterio
    from rasterio.warp import transform_bounds
    with rasterio.open(path) as ds:
        return list(transform_bounds(P.horizontal_epsg(ds.crs), 'EPSG:4326', *ds.bounds, densify_pts=21))


@need
class Sampler(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from rasterio.transform import from_origin
        cls.tmp = tempfile.TemporaryDirectory()
        d = cls.tmp.name
        # Two 4 m tiles near the Bay Bridge, overlapping by 400 m; values from a smooth field.
        tiles = []
        for name, x0, y0, base in (('AAAA', 370000.0, 4320000.0, 0.0), ('BBBB', 373600.0, 4319000.0, 100.0)):
            H, W = 1000, 1000
            xs = x0 + (np.arange(W) + 0.5) * 4; ys = y0 - (np.arange(H) + 0.5) * 4
            e = -(5 + np.sin(xs[None, :] / 300.0) + np.cos(ys[:, None] / 170.0)) - base
            e[:40, :40] = np.nan
            cid = np.full((H, W), 7 if name == 'AAAA' else 9)
            f = f'BlueTopo_{name}_20260101.tiff'
            write_tif(os.path.join(d, f), from_origin(x0, y0, 4, 4), e, cid)
            tiles.append({'tile': name, 'file': f, 'bbox': lonlat_bbox(os.path.join(d, f))})
        cls.lock = {'tiles': tiles}
        cls.ctx = C.Context(work=d, cache=d, cfg=cfg(), lock=cls.lock)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def area(self, dr=0, dc=0, n=512):
        import rasterio
        from rasterio.warp import transform
        with rasterio.open(os.path.join(self.tmp.name, self.lock['tiles'][0]['file'])) as ds:
            b = ds.bounds
        (lon,), (lat,) = transform('EPSG:26918', 'EPSG:4326', [b.left + 3000], [b.top - 2000])
        tx, ty = C.lonlat_to_tile(lon, lat, 14)
        return int(ty * 512) // 64 * 64 + dr, int(tx * 512) // 64 * 64 + dc, n

    def test_lattice_is_exact(self):
        from rasterio.warp import transform
        r0, c0, n = self.area()
        lat = P.Lattice('fine', 'EPSG:26918', r0, c0, n, n)
        rows = np.arange(r0, r0 + n, 7, dtype=np.int64); cols = np.arange(c0, c0 + n, 5, dtype=np.int64)
        ux, uy = lat.at(rows, cols)
        X = np.broadcast_to(P.merc_of_px('fine', cols)[None, :], ux.shape); Y = np.broadcast_to(-P.merc_of_px('fine', rows)[:, None], ux.shape)
        ex, ey = transform('EPSG:3857', 'EPSG:26918', X.ravel().tolist(), Y.ravel().tolist())
        err = max(np.abs(ux.ravel() - ex).max(), np.abs(uy.ravel() - ey).max())
        self.assertLess(err, 0.004, 'metres: a thousandth of a 4 m cell')

    def test_bilinear_matches_exact_sample(self):
        import rasterio
        from rasterio.warp import transform
        inp = P.WorkInputs(self.ctx)
        r0, c0, n = self.area()
        elev, contrib, st = inp.mosaic('fine', r0, c0, n, n)
        inp.close()
        self.assertTrue(np.isfinite(elev).mean() > 0.9)
        with rasterio.open(os.path.join(self.tmp.name, self.lock['tiles'][0]['file'])) as ds:
            full = ds.read(1); T = ds.transform
        rng = np.random.default_rng(1)
        checked = 0
        for _ in range(80):
            i, j = int(rng.integers(0, n)), int(rng.integers(0, n))
            X = P.merc_of_px('fine', [c0 + j])[0]; Y = -P.merc_of_px('fine', [r0 + i])[0]
            (ux,), (uy,) = transform('EPSG:3857', 'EPSG:26918', [X], [Y])
            sx, sy = (ux - T.c) / T.a - 0.5, (uy - T.f) / T.e - 0.5
            x0, y0 = int(math.floor(sx)), int(math.floor(sy)); tx, ty = sx - x0, sy - y0
            if not (0 <= x0 < full.shape[1] - 1 and 0 <= y0 < full.shape[0] - 1) or contrib[i, j] != 7: continue
            v = (full[y0, x0] * (1 - tx) * (1 - ty) + full[y0, x0 + 1] * tx * (1 - ty) + full[y0 + 1, x0] * (1 - tx) * ty + full[y0 + 1, x0 + 1] * tx * ty)
            if np.isfinite(v): self.assertAlmostEqual(float(elev[i, j]), float(v), delta=2e-4); checked += 1
        self.assertGreater(checked, 10)
        self.assertTrue({7, 9} >= set(np.unique(contrib)) - {0})

    def test_areas_agree_and_lock_order(self):
        inp = P.WorkInputs(self.ctx)
        r0, c0, n = self.area(0, 0, 1024)
        e1, k1, _ = inp.mosaic('fine', r0, c0, n, n)
        e2, k2, _ = inp.mosaic('fine', r0 + 320, c0 + 448, n, n)
        inp.close()
        self.assertEqual(e1[320:, 448:].tobytes(), e2[:n - 320, :n - 448].tobytes())
        self.assertEqual(k1[320:, 448:].tobytes(), k2[:n - 320, :n - 448].tobytes())
        both = (k1 == 9).any() and (k1 == 7).any()
        self.assertTrue(both, 'the area should reach both tiles')
        # Where both tiles have data, AAAA (first in lock order) wins: its depths are 100 m shallower.
        self.assertTrue((e1[k1 == 7] > -50).all() and (e1[k1 == 9] < -50).all())
        self.assertFalse(((k1 == 9) & (e1 > -50)).any())

    def test_low_level_uses_an_overview_and_agrees(self):
        inp = P.WorkInputs(self.ctx)
        r0, c0, n = self.area()
        r0, c0 = r0 // 8 // 64 * 64, c0 // 8 // 64 * 64
        e1, _, _ = inp.mosaic('low', r0, c0, 256, 256)
        e2, _, _ = inp.mosaic('low', r0 + 64, c0 - 64, 256, 256)
        inp.close()
        self.assertEqual(e1[64:, :192].tobytes(), e2[:192, 64:].tobytes())
        self.assertTrue(np.isfinite(e1).any())


# --- prep_window on a work folder --------------------------------------------------------

def write_work(work, lvl, r0, c0, size, halo, world):
    """The water tiles, coarse layer and contributors a window reads, from a World."""
    L = C.level(lvl); n = C.WATER_PX
    A0, B0, N = r0 - halo, c0 - halo, size + 2 * halo
    for ty in range(A0 // n, (A0 + N - 1) // n + 1):
        for tx in range(B0 // n, (B0 + N - 1) // n + 1):
            cnt, dv = world.water(L, ty * n, tx * n, n, n)
            if cnt.any():
                C.save_arrays(os.path.join(work, C.water_path(L, L.zt, tx, ty)), count=cnt, drval1=dv, origin=np.array([ty * n, tx * n], np.int64))
    filled, origin, cell = world.coarse()
    C.save_arrays(os.path.join(work, C.COARSE_FILE), depth=filled, filled=filled, water=np.zeros(filled.shape, np.uint16),
                  origin=np.array(origin, np.int64), cell=np.array(cell, np.int64))
    C.write_json(os.path.join(work, C.CONTRIBUTORS_FILE), {'format': 1, 'contributors': world.contributors()})


class TifWorld(World):
    """The World's BlueTopo read back through the real sampler."""

    def __init__(self, ctx, **kw):
        super().__init__(**kw); self.inp = P.WorkInputs(ctx)

    def mosaic(self, lvl, r0, c0, h, w):
        return self.inp.mosaic(lvl, r0, c0, h, w)


@need
@unittest.skipUnless(SLOW, 'a whole window: set RELIEF_SLOW=1')
class PrepWindow(unittest.TestCase):
    def test_writes_the_contract_file(self):
        c = cfg()
        x, y = 589, 782
        r0, c0, size = C.window_region(c, 'fine', x, y)
        self.assertEqual(size, 5248)
        with tempfile.TemporaryDirectory() as work:
            write_work(work, 'fine', r0, c0, size, P.halo_px(c, 'fine'), World('unsurveyed', coarse_value=9.0))
            ctx = C.step_context(C.Context(work=work, cache=work, cfg=C.load_config(), lock={'tiles': []}), 'prep')
            res = P.prep_window(ctx, 'fine', 11, x, y)
            rel = C.prep_path('fine', 11, x, y)
            self.assertEqual(list(res['outputs']), [rel])
            a = C.load_arrays(os.path.join(work, rel))
            self.assertEqual(sorted(a), ['count', 'depth', 'halo', 'origin'])
            self.assertEqual((a['depth'].dtype, a['depth'].shape), (np.dtype('float32'), (5248, 5248)))
            self.assertEqual((a['count'].dtype, a['count'].shape), (np.dtype('uint8'), (5248, 5248)))
            # halo is written 0-d; C.save_arrays keeps it as shape (1,) (np.ascontiguousarray).
            self.assertEqual(a['origin'].tolist(), [r0, c0]); self.assertEqual(a['halo'].reshape(-1).tolist(), [256])
            self.assertEqual(a['halo'].dtype, np.dtype('int64'))
            self.assertEqual(res['outputs'][rel], C.arrays_sha256(a))
            water = a['count'] > 0
            self.assertTrue(np.isfinite(a['depth'][water]).all() and np.isnan(a['depth'][~water]).all())
            self.assertGreater(res['info']['vmhwm_mb'], 0)
            json.dumps(res)   # JSON-able
            with self.assertRaises(C.BuildStop):
                P.prep_window(ctx, 'fine', 12, x, y)


@need
@unittest.skipUnless(SLOW, 'three whole windows: set RELIEF_SLOW=1')
class WindowsAgreeWhole(unittest.TestCase):
    def test_windows_agree_on_a_work_folder(self):
        """verify's check on a whole window and its neighbours, from a work folder (about 4 minutes)."""
        c = cfg()
        x, y = 589, 782
        h = P.halo_px(c, 'fine')
        with tempfile.TemporaryDirectory() as work:
            for dx in (-1, 0, 1):
                r0, c0, size = C.window_region(c, 'fine', x + dx, y)
                write_work(work, 'fine', r0, c0, size, 2 * h, World('unsurveyed', coarse_value=9.0))
            ctx = C.step_context(C.Context(work=work, cache=work, cfg=C.load_config(), lock={'tiles': []}), 'prep')
            res = P.windows_agree(ctx, 'fine', 11, x, y)
            self.assertTrue(res['agree'], res)
            self.assertEqual(res['window'], [11, x, y])
            self.assertEqual(res['shifted']['region'], list(C.window_region(c, 'fine', x + 1, y)))
            json.dumps(res)
            with self.assertRaises(C.BuildStop):
                P.windows_agree(ctx, 'fine', 12, x, y)


# --- Real windows (BlueTopo cache) -----------------------------------------------------------

REAL_WINDOWS = [(589, 782), (592, 789), (588, 789)]   # Bay Bridge, Tangier Sound, lower Potomac


def real_lock(cache):
    """A stand-in for inputs.lock.json (P4): every GeoTIFF in the cache, sorted by tile."""
    import glob
    tiles = []
    for p in sorted(glob.glob(os.path.join(cache, 'BlueTopo_*.tiff'))):
        f = os.path.basename(p); tiles.append({'tile': f.split('_')[1], 'file': f, 'bbox': lonlat_bbox(p)})
    return {'tiles': sorted(tiles, key=lambda t: t['tile'])}


def real_contributors(cache, files):
    """A stand-in for inputs/contributors.json (P4), from the attribute tables."""
    import xml.etree.ElementTree as ET
    out = {}
    for f in files:
        rat = ET.parse(os.path.join(cache, f + '.aux.xml')).getroot().find('.//GDALRasterAttributeTable')
        names = [fd.find('Name').text for fd in rat.findall('FieldDefn')]
        for row in rat.findall('Row'):
            d = dict(zip(names, [c.text for c in row.findall('F')]))
            v = str(int(float(d['value'])))
            out[v] = {k: (d[k] or '') for k in names if k not in ('value', 'count')}
    return out


class RealWorld:
    """Real BlueTopo through the real sampler, with stand-ins for P5's water
    (the charts drawn by tools/depth/build-depth.py's rule, C5.3) and coarse
    layer (BlueTopo averaged into 16-px cells, filled by two wide passes)."""

    def __init__(self, cache, work):
        self.cache, self.work = cache, work
        self.lock = real_lock(cache)
        self.ctx = C.Context(work=work, cache=cache, cfg=C.load_config(), lock=self.lock)
        self.inp = P.WorkInputs(self.ctx)
        self._con = None
        self._coarse = None

    def mosaic(self, lvl, r0, c0, h, w):
        return self.inp.mosaic(lvl, r0, c0, h, w)

    def water(self, lvl, r0, c0, h, w):
        n = C.WATER_PX
        for ty in range(r0 // n, (r0 + h - 1) // n + 1):
            for tx in range(c0 // n, (c0 + w - 1) // n + 1):
                p = os.path.join(self.work, C.water_path('fine', 12, tx, ty))
                if not os.path.exists(p) and not os.path.exists(p + '.dry'): water_tile_standin(self.work, tx, ty)
        return self.inp.water(lvl, r0, c0, h, w)

    def coarse(self):
        if self._coarse is None: self._coarse = coarse_standin(self)
        return self._coarse

    def contributors(self):
        if self._con is None: self._con = real_contributors(self.cache, [t['file'] for t in self.lock['tiles']])
        return self._con


def water_tile_standin(work, x, y):
    """C5.3 for one fine z12 tile, as P5 makes it (stand-in for the tests)."""
    from rasterio import features
    from rasterio.transform import from_origin
    bd = C.load_build_depth()
    shapes = bd.chart_shapes(bd.chart_readers(bd.chart_files()), x, y)
    x0, y0, x1, y1 = C.tile_bounds_merc(12, x, y)
    n = C.WATER_PX; fine = n * C.SUPER; res = (x1 - x0) / n
    tf = from_origin(x0, y1, res / C.SUPER, res / C.SUPER)

    def mask(k):
        if not shapes[k]: return np.zeros((fine, fine), bool)
        return features.rasterize(((g, 1) for g, _ in shapes[k]), out_shape=(fine, fine), transform=tf, fill=0, dtype='uint8').astype(bool)

    def band(k):
        vals = [(g, float(v)) for g, v in shapes[k] if v is not None]
        if not vals: return np.full((n, n), np.nan, np.float32)
        return features.rasterize(vals, out_shape=(n, n), transform=from_origin(x0, y1, res, res), fill=np.nan, dtype='float32')

    d4, d5, l4, l5 = mask('depth4'), mask('depth5'), mask('land4'), mask('land5')
    cov5 = d5 | l5
    w = (d5 | (d4 & ~cov5)) & ~(l5 | (l4 & ~cov5))
    count = w.reshape(n, C.SUPER, n, C.SUPER).sum(axis=(1, 3)).astype(np.uint8)
    p = os.path.join(work, C.water_path('fine', 12, x, y))
    if not count.any():
        os.makedirs(os.path.dirname(p), exist_ok=True); open(p + '.dry', 'w').close(); return
    drval1 = np.where(cov5[2::4, 2::4], band('depth5'), band('depth4')).astype(np.float32)
    C.save_arrays(p, count=count, drval1=drval1, origin=np.array([y * n, x * n], np.int64))


def coarse_standin(world):
    """C5.6's `filled` over the test windows (stand-in): BlueTopo averaged on
    16-px cells (GDAL average), filled where wet by two wide normalised blurs."""
    import rasterio
    from rasterio.transform import from_origin
    from rasterio.warp import reproject, Resampling
    from scipy import ndimage as ndi
    p = os.path.join(world.work, 'coarse-standin.npz')
    if os.path.exists(p):
        a = C.load_arrays(p); return a['filled'], a['origin'].tolist(), int(a['cell'].reshape(-1)[0])
    cell = 16
    xs = [x for x, _ in REAL_WINDOWS]; ys = [y for _, y in REAL_WINDOWS]
    r0 = (min(ys) * 4096 - 2048) // cell * cell; r1 = ((max(ys) + 1) * 4096 + 2048) // cell * cell
    c0 = (min(xs) * 4096 - 2048) // cell * cell; c1 = ((max(xs) + 2) * 4096 + 2048) // cell * cell
    H, W = (r1 - r0) // cell, (c1 - c0) // cell
    px = C.LEVELS['fine'].merc_px_m * cell
    tf = from_origin(-C.WORLD / 2 + c0 / cell * px, C.WORLD / 2 - r0 / cell * px, px, px)
    depth = np.full((H, W), np.nan, np.float32)
    lon0, lat1 = C.tile_to_lonlat(c0 / 512, r0 / 512, 14); lon1, lat0 = C.tile_to_lonlat(c1 / 512, r1 / 512, 14)
    for t in world.lock['tiles']:
        b = t['bbox']
        if b[0] > lon1 or b[2] < lon0 or b[1] > lat1 or b[3] < lat0: continue
        with rasterio.open(os.path.join(world.cache, t['file'])) as ds:
            part = np.full((H, W), np.nan, np.float32)
            reproject(rasterio.band(ds, 1), part, src_nodata=np.nan, dst_transform=tf, dst_crs='EPSG:3857', dst_nodata=np.nan, resampling=Resampling.average)
        take = np.isnan(depth) & np.isfinite(part); depth[take] = np.maximum(-part[take], 0)
    filled = depth.copy()
    for s in (4.0, 8.0):
        ok = np.isfinite(filled)
        a = ndi.gaussian_filter(np.where(ok, filled, 0), s); b = ndi.gaussian_filter(ok.astype(np.float32), s)
        with np.errstate(all='ignore'): g = np.where(b > 1e-4, a / b, np.nan)
        filled = np.where(ok, filled, g).astype(np.float32)
    origin = [r0, c0]
    C.save_arrays(p, filled=filled, origin=np.array(origin, np.int64), cell=np.array(cell, np.int64))
    return filled, origin, cell


@need
@unittest.skipUnless(CACHE, 'needs RELIEF_CACHE (the BlueTopo cache)')
class RealData(unittest.TestCase):
    """Windows agree on real BlueTopo, the charts' water and the real tables."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.world = RealWorld(CACHE, os.environ.get('RELIEF_TEST_WORK') or cls.tmp.name)

    @classmethod
    def tearDownClass(cls):
        cls.world.inp.close(); cls.tmp.cleanup()

    def agree(self, lvl, r0, c0, size, shifts):
        c = cfg()
        a = P.prep_region(self.world, c, lvl, r0, c0, size)
        b = P.prep_region(self.world, c, lvl, r0, c0, size, halo=2 * a['halo'])
        self.assertEqual(C.array_sha256(a['depth']), C.array_sha256(b['depth']))
        for dr, dc in shifts:
            s = P.prep_region(self.world, c, lvl, r0 + dr, c0 + dc, size)
            ra, rb = max(0, dr), min(size, size + dr); ca, cb = max(0, dc), min(size, size + dc)
            self.assertEqual(a['depth'][ra:rb, ca:cb].tobytes(), s['depth'][ra - dr:rb - dr, ca - dc:cb - dc].tobytes(), (r0, c0, dr, dc))
        water = a['count'] > 0
        self.assertTrue(np.isfinite(a['depth'][water]).all())
        return a

    def test_part_of_a_window_agrees(self):
        """A 512-px part of the Bay Bridge window, with twice the halo and shifted (under a minute)."""
        r0, c0, _ = C.window_region(cfg(), 'fine', *REAL_WINDOWS[0])
        a = self.agree('fine', r0 + 1536, c0 + 1536, 512, [(192, -128)])
        self.assertGreater(a['info']['survey_share'], 0.9)
        self.assertGreater(a['info']['striped_share'], 0.1)

    @unittest.skipUnless(SLOW, 'three window parts: set RELIEF_SLOW=1')
    def test_parts_of_three_windows_agree(self):
        """A 1024-px part of each real window (the full windows: test_three_whole_windows_agree)."""
        for x, y in REAL_WINDOWS:
            r0, c0, _ = C.window_region(cfg(), 'fine', x, y)
            self.agree('fine', r0 + 1536, c0 + 1536, 1024, [(320, -448)])

    @unittest.skipUnless(SLOW, 'whole windows: set RELIEF_SLOW=1')
    def test_three_whole_windows_agree(self):
        """Each window with twice the halo, and the overlap with the next window east."""
        c = cfg()
        for x, y in REAL_WINDOWS:
            r0, c0, size = C.window_region(c, 'fine', x, y)
            r0b, c0b, _ = C.window_region(c, 'fine', x + 1, y)
            self.agree('fine', r0, c0, size, [(r0b - r0, c0b - c0)])


def stripe_power_left(before, after, water, inside, cell, win=256):
    """Median over 256-px blocks mostly inside `inside` of the power left
    along each block's stripe direction (the strongest 1-degree direction of
    the 2.5 to 40 px detail before; that bin and its two neighbours), or None."""
    from scipy import ndimage as ndi
    s = 22.0 / cell

    def detail(d):
        x = np.where(water, np.nan_to_num(d), 0).astype(np.float64)
        w = ndi.gaussian_filter(water.astype(np.float64), s)
        return x - ndi.gaussian_filter(x, s) / np.maximum(w, 1e-6)
    ky = np.fft.fftfreq(win)[:, None]; kx = np.fft.fftfreq(win)[None, :]
    k = np.hypot(kx, ky); ang = (np.degrees(np.arctan2(ky, kx)) + 180) % 180
    band = (k > 1 / 40) & (k < 1 / 2.5); bins = np.floor(ang).astype(int) % 180
    w1 = np.sin(np.pi * (np.arange(win) + 0.5) / win) ** 2; w2 = np.outer(w1, w1)
    q0, q1 = detail(before), detail(after)
    kept = []
    for i in range(0, water.shape[0] - win + 1, win):
        for j in range(0, water.shape[1] - win + 1, win):
            if inside[i:i + win, j:j + win].mean() < 0.6: continue
            p0 = np.bincount(bins[band], (np.abs(np.fft.fft2(q0[i:i + win, j:j + win] * w2)) ** 2)[band], minlength=180)
            p1 = np.bincount(bins[band], (np.abs(np.fft.fft2(q1[i:i + win, j:j + win] * w2)) ** 2)[band], minlength=180)
            h = int(np.argmax(p0)); sel = [(h - 1) % 180, h, (h + 1) % 180]
            kept.append(float(p1[sel].sum() / p0[sel].sum()))
    return (float(np.median(kept)), len(kept)) if kept else (None, 0)


@need
@unittest.skipUnless(CACHE and SLOW, 'needs RELIEF_CACHE and RELIEF_SLOW=1 (eight 2048-px preps, about 3 minutes)')
class RealFilters(unittest.TestCase):
    """The stripe step on real BlueTopo: 2048-px centres of four windows."""
    CENTRES = [(589, 782), (592, 789), (588, 789), (589, 783)]

    @classmethod
    def setUpClass(cls):
        from scipy import ndimage as ndi
        cls.tmp = tempfile.TemporaryDirectory()
        cls.world = RealWorld(CACHE, os.environ.get('RELIEF_TEST_WORK') or cls.tmp.name)
        cls.cell = C.cell_m(cfg(), C.level('fine'))
        cls.res = {}
        for x, y in cls.CENTRES:
            r0, c0, _ = C.window_region(cfg(), 'fine', x, y)
            runs = {}
            for q in (1.0, 0.0):
                c = cfg(); c['prep']['stripe']['measured_cut'] = q
                r = P.prep_region(cls.world, c, 'fine', r0 + 1920, c0 + 1920, 2048, diag=True)
                runs[q] = {k: r[k] for k in ('count', 'survey', 'smoothed', 'striped', 'smap', 'inter', 'interp')}
                del r
            a = runs[1.0]
            water = a['count'] > 0
            inside = ndi.binary_erosion(water & (a['inter'] > 0.5), iterations=8) & ndi.binary_erosion(water, iterations=20)
            cls.res[(x, y)] = (runs, water, inside)

    @classmethod
    def tearDownClass(cls):
        cls.world.inp.close(); cls.tmp.cleanup()

    def test_stripes_cut_in_interleaved_areas(self):
        measured = 0
        for xy, (runs, water, inside) in self.res.items():
            a = runs[1.0]
            left, n = stripe_power_left(a['smoothed'], a['striped'], water, inside, self.cell)
            if n < 3: continue
            measured += 1
            self.assertLessEqual(left, 0.3, (xy, left, n))
        self.assertGreaterEqual(measured, 2, 'Bay Bridge and Tangier have interleaved blocks')

    def test_measured_cut_zero_keeps_measured_pixels(self):
        for xy, (runs, water, inside) in self.res.items():
            a = runs[0.0]
            meas = water & ~a['interp'] & np.isfinite(a['survey']) & (a['inter'] > 0)
            self.assertTrue(np.array_equal(a['striped'][meas], a['smoothed'][meas]), xy)

    def test_filled_swaths_are_not_smoothed(self):
        """Lower Potomac: H13805's 1 m swaths with .filled strips between (38.094 N, -76.535 W)."""
        a = self.res[(588, 789)][0][1.0]
        blk = (slice(60, 316), slice(1300, 1556))
        w = a['count'][blk] > 0
        self.assertLess(float(a['smap'][blk][w].max()), 1.0)
        self.assertGreater(float(a['interp'][blk][w].mean()), 0.3)
        self.assertGreater(float(a['inter'][blk][w].mean()), 0.5)


if __name__ == '__main__':
    unittest.main()
