"""P8: finalise and compose (tools/relief/compose.py).

Synthetic work folders in a temporary directory; one test compares with the Stage 1
renders when RELIEF_STAGE1 names the Stage 1 output folder (it skips otherwise).
The tiles here are encoded at webp.method 4 (method 6 takes seconds a tile); one test
checks a tile at the real settings.
"""
import copy
import importlib.util
import json
import math
import os
import random
import re
import tempfile
import unittest

import numpy as np

import contract as C
import compose as M

HERE = os.path.dirname(os.path.abspath(__file__))


def proto():
    """The Stage 1 prototype's compose.py (the look Stage 2 must match)."""
    spec = importlib.util.spec_from_file_location('proto_compose', os.path.join(C.HERE, 'prototype', 'compose.py'))
    mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
    return mod


def config(**changes):
    cfg = C.load_config()
    cfg['webp'] = dict(cfg['webp'], method=4)
    for k, v in changes.items():
        if isinstance(v, dict): cfg[k] = dict(cfg[k], **v)
        else: cfg[k] = v
    return cfg


def ctx_for(work, step, cfg, box=None):
    return C.step_context(C.Context(work=work, cache=work, cfg=cfg, box=box), step)


def float_option_a(depth, S, vis, cfg):
    """Option A in floats, as the prototype computes it (np.power, np.exp)."""
    P = proto()
    col, sh = cfg['colour'], cfg['shore']
    stops, rgb = np.array(col['ramp_m']), np.array([[int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)] for h in col['ramp_hex']])
    d = np.clip(np.nan_to_num(depth), 0, stops[-1])
    base = P.srgb_to_lin(np.stack([np.interp(d, stops, rgb[:, k]) for k in range(3)], -1))
    f = 1 - sh['keep'] * (1 - vis) * (1 - sh['floor']) if sh['mode'] == 'even' else np.ones_like(vis)
    lin = base * S * f[..., None]
    s = col['shoulder']
    lin = np.where(lin > s, s + (1 - s) * (1 - np.exp(-(lin - s) / (1 - s))), lin)
    return np.clip(P.lin_to_srgb(lin) * 255 + 0.5, 0, 255).astype(np.uint8)


# --- A small synthetic world ----------------------------------------------------------------

class World:
    """One fine window (or low window) with a round bay over the corner its first four
    blocks share, an island in it, a sloping bowl of depth, and lights that are a
    smooth shade pattern times a little noise of each block's own."""

    def __init__(self, work, cfg, level='fine', win=(585, 780), radius=700, noise=0.02, seed=0):
        self.work, self.cfg, self.L = work, cfg, C.level(level)
        self.wx, self.wy = win
        blocks = C.blocks_of_window(*win)
        self.wet = [blocks[0], blocks[1], blocks[4], blocks[5]]          # the top-left 2 x 2
        r0, c0, _ = C.tile_px(self.L, self.L.zw, *win)
        self.centre = (r0 + C.BLOCK_PX, c0 + C.BLOCK_PX); self.radius = radius
        self.flat = [0.4882848858833313, 0.5252583622932434, 0.5841753482818604]
        self.noise, self.seed = noise, seed

    def count(self, r0, c0, h, w):
        rr = np.arange(r0, r0 + h, dtype=np.float64)[:, None] - self.centre[0]
        cc = np.arange(c0, c0 + w, dtype=np.float64)[None, :] - self.centre[1]
        d = np.sqrt(rr * rr + cc * cc)
        water = np.clip(self.radius - d + 0.5, 0, 1)
        isl = np.sqrt((rr + 150) ** 2 + (cc + 180) ** 2)                 # an island north-west of the middle
        water = water * np.clip(isl - 60 + 0.5, 0, 1)
        return np.rint(water * C.COUNT_MAX).astype(np.uint8)

    def depth(self, r0, c0, h, w):
        rr = np.arange(r0, r0 + h, dtype=np.float64)[:, None] - self.centre[0]
        cc = np.arange(c0, c0 + w, dtype=np.float64)[None, :] - self.centre[1]
        d = np.sqrt(rr * rr + cc * cc) / self.radius
        return np.maximum(0.3, 40 * (1 - d * d) + 3 * np.sin(cc / 23)).astype(np.float32)

    def write_grid(self):
        g = {'format': 1, 'level': self.L.name, 'pz': self.L.pz, 'blocks': [[self.L.zb, bx, by] for bx, by in C.yx_sorted(self.wet)],
             'windows': [[self.L.zw, self.wx, self.wy]], 'water': [], 'tiles': {}}
        C.write_json(os.path.join(self.work, C.grid_path(self.L)), g)

    def write_prep(self):
        r0, c0, S = C.window_region(self.cfg, self.L, self.wx, self.wy)
        count = np.zeros((S, S), np.uint8); depth = np.full((S, S), np.nan, np.float32)
        a0, b0 = self.centre[0] - self.radius - 8 - r0, self.centre[1] - self.radius - 8 - c0
        n = 2 * self.radius + 16
        count[a0:a0 + n, b0:b0 + n] = self.count(r0 + a0, c0 + b0, n, n)
        d = self.depth(r0 + a0, c0 + b0, n, n)
        depth[a0:a0 + n, b0:b0 + n] = np.where(count[a0:a0 + n, b0:b0 + n] > 0, d, np.nan)
        C.save_arrays(os.path.join(self.work, C.prep_path(self.L, self.L.zw, self.wx, self.wy)), depth=depth, count=count,
                      origin=np.array([r0, c0], np.int64), halo=np.array(256, np.int64))

    def shade_at(self, rows, cols):
        return 1 + 0.45 * np.sin(rows[:, None] / 37.0) * np.cos(cols[None, :] / 53.0)

    def light(self, bx, by):
        r0, c0, n = C.block_camera(self.cfg, self.L, bx, by)
        S = self.shade_at(np.arange(r0, r0 + n, dtype=np.float64), np.arange(c0, c0 + n, dtype=np.float64))
        rng = np.random.default_rng([self.seed, bx, by])
        tint = np.array([1.0, 0.99, 1.02])
        L = S[..., None] * np.asarray(self.flat) * tint * (1 + self.noise * rng.standard_normal((n, n, 1)))
        return L.astype(np.float16), np.array([r0, c0], np.int64)

    def write_lights(self, order=None):
        for bx, by in (order or self.wet):
            light, origin = self.light(bx, by)
            C.save_arrays(os.path.join(self.work, C.light_path(self.L, self.L.zb, bx, by)), light=light, origin=origin)

    def write_scene(self):
        C.write_json(os.path.join(self.work, C.scene_path(self.L)), {'format': 1, 'level': self.L.name, 'flat_rgb': self.flat,
                                                                     'cell_m': C.cell_m(self.cfg, self.L), 'deepest_m': 40, 'l_max_m': 1, 'ring3_px': 1})

    def build(self, steps=('aux', 'finalise', 'compose')):
        """Write the inputs and run the steps; returns {step: [results]}."""
        self.write_grid(); self.write_prep(); self.write_lights(); self.write_scene()
        out = {}
        for b in self.wet:
            if 'aux' in steps: out.setdefault('aux', []).append(M.block_aux(ctx_for(self.work, 'aux', self.cfg), self.L.name, self.L.zb, *b))
        for b in self.wet:
            if 'finalise' in steps: out.setdefault('finalise', []).append(M.finalise_block(ctx_for(self.work, 'finalise', self.cfg), self.L.name, self.L.zb, *b))
        if 'compose' in steps:
            out['compose'] = [M.compose_window(ctx_for(self.work, 'compose', self.cfg), self.L.name, self.L.zw, self.wx, self.wy)]
        return out

    def window_rgba(self):
        """The window's pz RGBA, recomposed from its bundles (what compose encodes)."""
        luts = M.Luts(self.cfg); W = C.WINDOW_PX
        out = np.zeros((W, W, 4), np.uint8)
        wr0, wc0, _ = C.tile_px(self.L, self.L.zw, self.wx, self.wy)
        for bx, by in self.wet:
            sh = C.decode_webp(read(os.path.join(self.work, C.shade_path(self.L, self.L.zb, bx, by))))
            ax = C.decode_webp(read(os.path.join(self.work, C.aux_path(self.L, self.L.zb, bx, by))))
            r0, c0, B = C.tile_px(self.L, self.L.zb, bx, by)
            out[r0 - wr0:r0 - wr0 + B, c0 - wc0:c0 - wc0 + B] = M.compose_pixels(sh, ax, luts)[0]
        return out


def read(p):
    with open(p, 'rb') as f: return f.read()


def tiles_in(work):
    out = {}
    top = os.path.join(work, 'tiles')
    for dp, _, fs in os.walk(top):
        for f in fs:
            if f.endswith('.webp'):
                z, x = os.path.relpath(dp, top).split(os.sep)
                out[(int(z), int(x), int(f[:-5]))] = os.path.join(dp, f)
    return out


def exact_average(rgba, k):
    """The tile pixel of k x k pixels: colour sum(c a) / sum(a) and alpha sum(a) / k^2,
    rounded half up, worked out in Python integers."""
    H, W = rgba.shape[0] // k, rgba.shape[1] // k
    a = rgba[..., 3].astype(object); out = np.zeros((H, W, 4), np.uint8)
    for i in range(H):
        for j in range(W):
            blk = rgba[i * k:(i + 1) * k, j * k:(j + 1) * k].astype(np.int64)
            sa = int(blk[..., 3].sum())
            out[i, j, 3] = (2 * sa + k * k) // (2 * k * k)
            for ch in range(3):
                sp = int((blk[..., ch] * blk[..., 3]).sum())
                out[i, j, ch] = (2 * sp + sa) // (2 * sa) if sa else 0
    return out


# --- Curves and tables --------------------------------------------------------------------------

class Tables(unittest.TestCase):
    def setUp(self): self.cfg = config()

    def test_output_table_within_one_level_of_floats(self):
        luts = M.Luts(self.cfg); s = self.cfg['colour']['shoulder']
        lin = np.concatenate([np.linspace(0, 1.4, 400001), np.random.default_rng(4).random(100000) * 1.2, luts.out[np.isfinite(luts.out)]])
        P = proto()
        ref_lin = np.where(lin > s, s + (1 - s) * (1 - np.exp(-(lin - s) / (1 - s))), lin)
        ref = np.clip(P.lin_to_srgb(ref_lin) * 255 + 0.5, 0, 255).astype(np.uint8)
        got = M.lin_to_codes(lin, luts.out)
        diff = np.abs(got.astype(int) - ref.astype(int))
        self.assertLessEqual(int(diff.max()), 1)
        self.assertGreater(float((diff == 0).mean()), 0.9999)
        self.assertEqual(int(M.lin_to_codes(np.array([0.0]), luts.out)[0]), 0)
        self.assertEqual(len(luts.out), 255); self.assertTrue(np.all(np.diff(luts.out) >= 0))

    def test_option_a_within_one_level_of_the_prototype(self):
        """Every depth code, shade code and vis code (a grid through all three), the
        tables against the prototype's floats on the same decoded values."""
        luts = M.Luts(self.cfg); b = self.cfg['bundle']
        dq, sq, vq = np.meshgrid(np.arange(256), np.arange(0, 256, 3), np.arange(0, 256, 5), indexing='ij')
        dq, sq, vq = (a.reshape(-1).astype(np.uint8) for a in (dq, sq, vq))
        shade = np.stack([sq, sq, sq], -1)
        aux = np.stack([dq, np.full_like(dq, 16), vq], -1)
        got = M.compose_pixels(shade[None], aux[None], luts)[0][0]
        S = np.stack([C.shade_decode(sq, b)] * 3, -1)
        ref = float_option_a(C.depth_decode(dq, b), S, C.vis_decode(vq), self.cfg)
        diff = np.abs(got[..., :3].astype(int) - ref.astype(int))
        self.assertLessEqual(int(diff.max()), 1, 'a table is more than one level from the float reference')
        self.assertGreater(float((diff == 0).mean()), 0.999)

    def test_ramp_and_base_table(self):
        luts = M.Luts(self.cfg); col = self.cfg['colour']
        for d, hx in zip(col['ramp_m'], col['ramp_hex']):
            self.assertEqual(tuple(round(v * 255) for v in M.ramp_srgb(d, col)), M.hex_rgb(hx))
        self.assertEqual(M.ramp_srgb(float('nan'), col), M.ramp_srgb(0.0, col))
        self.assertEqual(M.ramp_srgb(99.0, col), M.ramp_srgb(col['ramp_m'][-1], col))
        self.assertEqual(luts.base.shape, (256, 3))
        self.assertTrue(np.all(luts.base[:, 2] > luts.base[:, 1]) and np.all(luts.base[:, 1] > luts.base[:, 0]), 'every ramp colour is blue: b > g > r')
        for k in ('base', 'shade', 'f', 'out'): self.assertRegex(luts.sha256[k], r'^[0-9a-f]{64}$')
        self.assertEqual(M.Luts(self.cfg).sha256, luts.sha256)

    def test_shore_factor_table(self):
        luts = M.Luts(self.cfg)
        self.assertEqual(float(luts.f[255]), 1.0)
        self.assertAlmostEqual(float(luts.f[0]), 1 - 0.55 * 0.75, places=12)
        self.assertTrue(np.all(np.diff(luts.f) > 0))
        self.assertTrue(np.all(M.Luts(config(shore={'mode': 'step'})).f == 1))
        self.assertAlmostEqual(float(M.Luts(config(shore={'keep': 1.0})).f[0]), 0.25, places=12)

    def test_vis_thresholds_against_the_prototype(self):
        """The shore-shadow code from T (the steepest tangent to the land step) equals
        C.vis_encode of the prototype's arccos formula, to within one level."""
        sun = self.cfg['sun']; U = np.asarray(M.vis_t_thresholds(sun))
        el, r = sun['elevation'], sun['angle'] / 2
        T = np.concatenate([np.tan(np.radians(np.linspace(el - r - 1, el + r + 1, 200001))), [0, 1e9], U])
        a = np.degrees(np.arctan(T)); x = np.clip((a - el) / r, -1, 1)
        vis = (np.arccos(x) - x * np.sqrt(1 - x * x)) / math.pi
        ref = C.vis_encode(vis)
        got = (255 - np.searchsorted(U, T, side='left')).astype(np.uint8)
        diff = np.abs(got.astype(int) - ref.astype(int))
        self.assertLessEqual(int(diff.max()), 1, 'within one level everywhere, the thresholds themselves too')
        self.assertGreater(float((diff[:200001] == 0).mean()), 0.9999, 'and equal off the thresholds')
        self.assertEqual(int(got[200001]), 255, 'no land: the whole sun'); self.assertEqual(int(got[200002]), 0, 'a wall: no sun')

    def test_shade_curve_round_trips(self):
        b = self.cfg['bundle']
        q = np.arange(256, dtype=np.uint8)
        self.assertTrue(np.array_equal(C.shade_encode(M.Luts(self.cfg).shade[q], b), q), 'decode then encode gives every code back')
        S = np.linspace(0, b['shade_max'], 200001)
        back = C.shade_decode(C.shade_encode(S, b), b)
        step = np.diff(C.shade_curve(b)[1])                       # the code's step at each level
        q2 = C.shade_encode(S, b).astype(int)
        near = np.maximum(step[np.clip(q2 - 1, 0, 254)], step[np.clip(q2, 0, 254)])
        self.assertTrue(np.all(np.abs(back - S) <= near + 1e-12), 'a shade comes back within one step of its code')
        self.assertLess(float(np.abs(back - S)[S <= 1.5].max()), 0.0115)

    def test_option_b_is_grey(self):
        cfg = config(option='B'); luts = M.Luts(cfg)
        rng = np.random.default_rng(5)
        shade = rng.integers(0, 256, (64, 64, 3), dtype=np.uint8)
        aux = np.stack([rng.integers(0, 256, (64, 64)), rng.integers(0, 17, (64, 64)), rng.integers(0, 256, (64, 64))], -1).astype(np.uint8)
        rgba = M.compose_pixels(shade, aux, luts)[0]
        drawn = rgba[..., 3] > 0
        self.assertTrue(drawn.any())
        self.assertTrue(np.all(rgba[..., 0] == rgba[..., 1]) and np.all(rgba[..., 1] == rgba[..., 2]))
        self.assertTrue(set(np.unique(rgba[drawn][:, 0]).tolist()) <= {0, 255})
        # The prototype's option_b on the same decoded shade, times the even shore shadow.
        S = C.shade_decode(shade, cfg['bundle']); f = luts.f[aux[..., 2]]
        Lf = (S * np.array(M.LUMA)).sum(-1) * f
        want = np.where(Lf < 1, np.clip(1 - Lf, 0, 1) * 0.85, np.clip(Lf - 1, 0, 1) * 0.55) * aux[..., 1] / 16
        self.assertTrue(np.array_equal(rgba[..., 3], np.clip(want * 255 + 0.5, 0, 255).astype(np.uint8)))


class Gold(unittest.TestCase):
    def test_no_option_a_colour_is_gold(self):
        """Over every depth code, every equal shade code and every vis code, option A
        gives b >= g >= r without the order clamp; with any three shade codes the clamp
        keeps it so, so no average of them can turn gold either."""
        cfg = config(); luts = M.Luts(cfg)
        S = luts.shade[:, None, None]; f = luts.f[None, :, None]
        for q in range(256):
            rgb = M.lin_to_codes(luts.base[q][None, None, :] * S * f, luts.out)
            self.assertTrue(np.all(rgb[..., 2] >= rgb[..., 1]) and np.all(rgb[..., 1] >= rgb[..., 0]), f'depth code {q}')
        rng = np.random.default_rng(6)
        shade = rng.integers(0, 256, (256, 256, 3), dtype=np.uint8)
        aux = np.stack([rng.integers(0, 256, (256, 256)), np.full((256, 256), 16), rng.integers(0, 256, (256, 256))], -1).astype(np.uint8)
        rgba, st = M.compose_pixels(shade, aux, luts)
        self.assertTrue(np.all(rgba[..., 2] >= rgba[..., 1]) and np.all(rgba[..., 1] >= rgba[..., 0]))
        self.assertGreater(st['order_clamped_px'], 0, 'random channels do need the clamp')
        avg = M.extremes(rgba)
        for c in avg: self.assertTrue(c[2] >= c[1] >= c[0])

    def test_read_back_stops_gold_and_a_wrong_alpha(self):
        cfg = config()
        rgba = np.zeros((512, 512, 4), np.uint8); rgba[..., :3] = (40, 80, 120); rgba[100:300, 100:300, 3] = 255
        with tempfile.TemporaryDirectory() as work:
            tw = M.TileWriter(ctx_for(work, 'compose', cfg), cfg['webp'])
            tw.put(14, 1, 2, rgba, False)
            self.assertTrue(os.path.exists(os.path.join(work, C.tile_path(14, 1, 2))))
            gold = rgba.copy(); gold[150:160, 150:160, :3] = (235, 185, 42)
            with self.assertRaises(C.BuildStop) as e: tw.put(14, 1, 3, gold, False)
            self.assertEqual(e.exception.code, C.EXIT_CHECK); self.assertIn('gold', e.exception.message)
            self.assertFalse(os.path.exists(os.path.join(work, C.tile_path(14, 1, 3))), 'a tile that fails is not written')
            tw.put(14, 1, 4, np.zeros((512, 512, 4), np.uint8), False)
            self.assertFalse(os.path.exists(os.path.join(work, C.tile_path(14, 1, 4))), 'a tile with nothing drawn is not written')
        data = C.encode_tile(M.fill_clear(rgba), cfg['webp'])
        wrong = rgba.copy(); wrong[0, 0, 3] = 1
        self.assertEqual(M.read_back_faults(wrong, data, False)['alpha_mismatch_px'], 1)
        grey = np.zeros((512, 512, 4), np.uint8); grey[..., :3] = 81; grey[..., 3] = 200
        bad = M.read_back_faults(grey, C.encode_tile(grey, cfg['webp']), True)
        self.assertEqual(bad, {'alpha_mismatch_px': 0, 'gold_px': 0, 'grey_px': 0}, 'a one-level green slip of the decoder is allowed')
        tint = grey.copy(); tint[..., 2] = 90
        self.assertGreater(M.read_back_faults(tint, C.encode_tile(tint, cfg['webp']), True)['grey_px'], 0)

    def test_fill_under_alpha_zero(self):
        rgba = np.zeros((8, 8, 4), np.uint8); rgba[2, 5] = (10, 20, 30, 255); rgba[6, 1] = (1, 2, 3, 9)
        out = M.fill_clear(rgba)
        self.assertTrue(np.array_equal(out[..., 3], rgba[..., 3]))
        self.assertEqual(out[0, 7, :3].tolist(), [10, 20, 30]); self.assertEqual(out[7, 0, :3].tolist(), [1, 2, 3])
        empty = np.zeros((4, 4, 4), np.uint8)
        self.assertIs(M.fill_clear(empty), empty)

    def test_real_webp_settings_keep_alpha_and_no_gold(self):
        """One tile at the settings in config.json (method 6: slow)."""
        cfg = C.load_config(); luts = M.Luts(cfg)
        yy, xx = np.mgrid[0:512, 0:512]
        cnt = np.clip(np.rint(16 * (300 - np.hypot(yy - 256, xx - 200) + 0.5)), 0, 16).astype(np.uint8)
        aux = np.stack([((yy + xx) // 4 % 256).astype(np.uint8), cnt, np.clip((xx - 100) * 3, 0, 255).astype(np.uint8)], -1)
        shade = np.clip(150 + 60 * np.sin(yy / 9)[..., None] * np.cos(xx / 13)[..., None] * np.ones(3), 0, 255).astype(np.uint8)
        rgba = M.fill_clear(M.compose_pixels(shade, aux, luts)[0])
        self.assertEqual(M.read_back_faults(rgba, C.encode_tile(rgba, cfg['webp']), False), {'alpha_mismatch_px': 0, 'gold_px': 0, 'grey_px': 0})


# --- The shore shadow ------------------------------------------------------------------------------

class GoldLift(unittest.TestCase):
    """Lossy WebP keeps one colour sample per 2 x 2 pixels, so near-black next to a
    lit floor can read back with min(r, g) > b (the Bay Bridge piers, pilot of
    24 Dec 2026). The tile writer lifts those blocks towards blue and encodes again;
    the read-back check still decides."""

    WEBP = {'quality': 85, 'alpha_quality': 100, 'method': 4, 'exact': False}

    @staticmethod
    def pattern():
        rng = np.random.default_rng(1)
        t = np.zeros((512, 512, 4), np.uint8); t[..., 3] = 255; t[..., :3] = (0, 0, 1)
        t[rng.random((512, 512)) < 0.3, :3] = (95, 166, 196)   # Stage 1's shallowest blue over near-black
        t[:8, :8, 3] = 0                                       # and a clear corner, so the tile keeps its alpha
        return t

    def test_a_tile_that_reads_back_gold_is_lifted_until_it_does_not(self):
        t = self.pattern()
        f = M.fill_clear(t)
        self.assertGreater(M.read_back_faults(f, C.encode_tile(f, self.WEBP), False)['gold_px'], 0,
                           'the pattern reads back gold before the lift')
        outs = []
        for _ in range(2):
            with tempfile.TemporaryDirectory() as w:
                tw = M.TileWriter(C.Context(work=w, cache=w, cfg={}), self.WEBP)
                tw.put(14, 1, 1, t, False)
                with open(os.path.join(w, C.tile_path(14, 1, 1)), 'rb') as fh: data = fh.read()
                back = C.decode_webp(data).astype(np.int16)
                self.assertEqual(int(((np.minimum(back[..., 0], back[..., 1]) > back[..., 2]) & (back[..., 3] > 0)).sum()), 0)
                self.assertTrue(np.array_equal(back[..., 3], t[..., 3]), 'the alpha is exact')
                info = tw.info()
                self.assertGreater(info['gold_lifted_px'], 0)
                self.assertEqual(info['checks'], {'gold_px': 0, 'grey_px': 0, 'alpha_mismatch_px': 0})
                outs.append(data)
        self.assertEqual(outs[0], outs[1], 'the same tile twice gives the same bytes')

    def test_the_lift_keeps_blue_first_and_moves_only_gold_blocks(self):
        t = M.fill_clear(self.pattern())
        data = C.encode_tile(t, self.WEBP)
        out, n = M.lift_gold(t, data)
        o = out.astype(np.int16)
        self.assertTrue(((o[..., 2] >= o[..., 1]) & (o[..., 1] >= o[..., 0])).all())
        changed = (out != t).any(-1)
        self.assertLessEqual(int(changed.sum()), n)
        self.assertTrue(np.array_equal(out[..., 3], t[..., 3]))
        top = t.copy(); top[..., :3] = (250, 252, 255)         # b at the top: r and g go down instead
        o2, _ = M.lift_gold(top, data)
        moved = (o2 != top).any(-1)
        if moved.any(): self.assertTrue((o2[moved][:, 2] == 255).all() and (o2[moved][:, 1] < 252).all())

    def test_a_tile_gold_before_encoding_is_never_mended(self):
        t = M.fill_clear(self.pattern()); t[200:204, 200:204, :3] = (40, 41, 39)   # one level of gold, made upstream
        with tempfile.TemporaryDirectory() as w:
            tw = M.TileWriter(C.Context(work=w, cache=w, cfg={}), self.WEBP)
            with self.assertRaises(C.BuildStop) as e: tw.put(14, 1, 1, t, False)
            self.assertIn('gold', e.exception.message)
            self.assertEqual(tw.lifted, 0)
            self.assertFalse(os.path.exists(os.path.join(w, C.tile_path(14, 1, 1))))

    def test_a_clean_tile_is_not_lifted(self):
        t = np.zeros((512, 512, 4), np.uint8); t[..., 3] = 255; t[..., :3] = (29, 76, 114); t[:4, :4, 3] = 0
        with tempfile.TemporaryDirectory() as w:
            tw = M.TileWriter(C.Context(work=w, cache=w, cfg={}), self.WEBP)
            tw.put(14, 1, 1, t, False)
            self.assertNotIn('gold_lifted_px', tw.info())


class Shore(unittest.TestCase):
    def setUp(self):
        self.cfg = config(); self.cell = C.cell_m(self.cfg, 'fine')
        self.K, self.M = M.shore_pads(self.cell, self.cfg['relief'], self.cfg['sun'])
        rng = np.random.default_rng(7)
        # A coast: land north-west, ragged; lakes and islands.
        H = 700
        yy, xx = np.mgrid[0:H, 0:H].astype(np.float64)
        v = (yy + xx - 500) / 9 + 3 * np.sin(yy / 17) + 2 * np.cos(xx / 11) + rng.normal(0, 0.4, (H, H))
        isl = 30 - np.hypot(yy - 450, xx - 420)
        self.count = np.clip(np.rint(16 * (v / 2 + 0.5)), 0, 16).astype(np.uint8)
        self.count[isl > 0] = 0
        self.count[isl > -1.5] = np.minimum(self.count[isl > -1.5], 7)

    def test_matches_the_prototype(self):
        P = proto(); K, Mg = self.K, self.M
        core = (K + Mg, 700 - Mg, K + Mg, 700 - Mg)
        ref = C.vis_encode(P.even_shore_shadow(self.count.astype(np.float32) / 16, self.cell, core))
        got = M.shore_vis_codes(self.count, self.cell, self.cfg['relief'], self.cfg['sun'])
        self.assertEqual(got.shape, ref.shape)
        water = self.count[core[0]:core[1], core[2]:core[3]] > 0
        diff = np.abs(got.astype(int) - ref.astype(int))[water]
        self.assertLessEqual(int(diff.max()), 1)
        self.assertGreater(float((diff == 0).mean()), 0.999)
        self.assertGreater(int((got[water] < 128).sum()), 100, 'the coast casts a shadow on the water')

    def test_depends_on_position_alone(self):
        """Cut into blocks, each with only its own pads, the codes equal one pass over
        the whole: neighbouring blocks agree at their seams."""
        K, Mg = self.K, self.M
        whole = M.shore_vis_codes(self.count, self.cell, self.cfg['relief'], self.cfg['sun'])
        core0, n = K + Mg, 700 - K - 2 * Mg
        for r in (0, 97, n - 150):
            for c in (0, 211, n - 150):
                sub = self.count[core0 + r - K - Mg:core0 + r + 150 + Mg, core0 + c - K - Mg:core0 + c + 150 + Mg]
                part = M.shore_vis_codes(sub, self.cell, self.cfg['relief'], self.cfg['sun'])
                self.assertTrue(np.array_equal(part, whole[r:r + 150, c:c + 150]), (r, c))

    def test_no_land_no_shadow_and_low_level(self):
        sea = np.full((200, 200), 16, np.uint8)
        self.assertTrue(np.all(M.shore_vis_codes(sea, self.cell, self.cfg['relief'], self.cfg['sun']) == 255))
        land = np.zeros((200, 200), np.uint8)
        self.assertTrue(np.all(M.shore_vis_codes(land, self.cell, self.cfg['relief'], self.cfg['sun']) == 0), 'all land: the step shades all of it')
        self.assertEqual(M.shore_pads(C.cell_m(self.cfg, 'low'), self.cfg['relief'], self.cfg['sun']), (7, 2))
        self.assertEqual((self.K, self.M), (43, 5))
        nw, se = C.reach_px(self.cfg, 'fine')
        self.assertLessEqual(self.K + self.M, nw); self.assertLessEqual(self.M, se)


# --- Feather -------------------------------------------------------------------------------

def feather_in_order(x, y, lights, order, F=32):
    """The feather of C5.11 written out again, summed in the order given."""
    r0, c0, s = C.tile_px('fine', 13, x, y)
    acc = np.zeros((s, s, 3), np.float32); ws = np.zeros((s, s), np.float32)
    for bx, by in order:
        br0, bc0, bs = C.tile_px('fine', 13, bx, by)
        rows = np.arange(r0, r0 + s); cols = np.arange(c0, c0 + s)
        dr = np.maximum(np.maximum(br0 - rows, rows - (br0 + bs - 1)), 0); dc = np.maximum(np.maximum(bc0 - cols, cols - (bc0 + bs - 1)), 0)
        w = np.clip(1 - np.maximum(dr[:, None], dc[None, :]) / (F + 1), 0, 1).astype(np.float32)
        full = np.zeros((s, s, 3), np.float32)
        ra, rb = max(r0, br0 - F), min(r0 + s, br0 + bs + F); ca, cb = max(c0, bc0 - F), min(c0 + s, bc0 + bs + F)
        if ra >= rb or ca >= cb: continue
        full[ra - r0:rb - r0, ca - c0:cb - c0] = lights[(bx, by)][ra - br0 + F:rb - br0 + F, ca - bc0 + F:cb - bc0 + F]
        m = w > 0
        acc[m] += full[m] * w[m][:, None]; ws[m] += w[m]
    return acc / ws[..., None]


class Feather(unittest.TestCase):
    def setUp(self):
        self.cfg = config()
        self.world = World(None, self.cfg)

    def lights(self, x, y):
        out = {}
        for bx, by in [(x, y)] + C.neighbours(x, y):
            out[(bx, by)] = self.world.light(bx, by)[0]
        return out

    def test_does_not_depend_on_the_order_blocks_finished(self):
        x, y = 2341, 3121
        L = self.lights(x, y)
        ref = M.feather('fine', x, y, L, 32)
        keys = list(L)
        for seed in range(4):
            random.Random(seed).shuffle(keys)
            got = M.feather('fine', x, y, {k: L[k] for k in keys}, 32)
            self.assertEqual(C.array_sha256(got), C.array_sha256(ref))
        # It is the (y, x) order; summed in another order the float32 sums differ, so
        # the fixed order is what keeps the bytes the same.
        self.assertEqual(ref.dtype, np.float32)
        self.assertEqual(C.array_sha256(feather_in_order(x, y, L, sorted(L, key=lambda t: (t[1], t[0])))), C.array_sha256(ref))
        self.assertNotEqual(C.array_sha256(feather_in_order(x, y, L, sorted(L, key=lambda t: (-t[1], -t[0])))), C.array_sha256(ref))

    def test_weights(self):
        x, y = 2341, 3121
        L = self.lights(x, y)
        got = M.feather('fine', x, y, L, 32)
        own = L[(x, y)][32:-32, 32:-32].astype(np.float32)
        self.assertTrue(np.array_equal(got[32:-32, 32:-32], own[32:-32, 32:-32]), 'deep inside the core: its own light only')
        # Last column: own weight 1, east neighbour 1 - 1/33, NE and SE corners where they reach.
        r0, c0, _ = C.tile_px('fine', 13, x, y)
        e = L[(x + 1, y)]; i = 500
        er0, ec0, _ = C.block_camera(self.cfg, 'fine', x + 1, y)
        a, b = float(own[i, 1023, 0]), float(e[r0 + i - er0, c0 + 1023 - ec0, 0])
        w = 1 - 1 / 33
        self.assertAlmostEqual(float(got[i, 1023, 0]), (a + w * b) / (1 + w), places=4)
        only = M.feather('fine', x, y, {(x, y): L[(x, y)]}, 32)
        self.assertTrue(np.array_equal(only, L[(x, y)][32:-32, 32:-32].astype(np.float32)))
        with self.assertRaises(ValueError): M.feather('fine', x, y, {(x + 1, y): L[(x + 1, y)]}, 32)
        with self.assertRaises(ValueError): M.feather('fine', x, y, {(x, y): L[(x, y)][:-1]}, 32)


# --- The seam figure ----------------------------------------------------------------------------

# Sharma, Wu and Dalal (2005), table 1: L1 a1 b1, L2 a2 b2, CIEDE2000.
SHARMA = [
    ((50.0000, 2.6772, -79.7751), (50.0000, 0.0000, -82.7485), 2.0425),
    ((50.0000, 3.1571, -77.2803), (50.0000, 0.0000, -82.7485), 2.8615),
    ((50.0000, 2.8361, -74.0200), (50.0000, 0.0000, -82.7485), 3.4412),
    ((50.0000, -1.3802, -84.2814), (50.0000, 0.0000, -82.7485), 1.0000),
    ((50.0000, -1.1848, -84.8006), (50.0000, 0.0000, -82.7485), 1.0000),
    ((50.0000, -0.9009, -85.5211), (50.0000, 0.0000, -82.7485), 1.0000),
    ((50.0000, 0.0000, 0.0000), (50.0000, -1.0000, 2.0000), 2.3669),
    ((50.0000, -1.0000, 2.0000), (50.0000, 0.0000, 0.0000), 2.3669),
    ((50.0000, 2.4900, -0.0010), (50.0000, -2.4900, 0.0009), 7.1792),
    ((50.0000, 2.4900, -0.0010), (50.0000, -2.4900, 0.0010), 7.1792),
    ((50.0000, 2.4900, -0.0010), (50.0000, -2.4900, 0.0011), 7.2195),
    ((50.0000, 2.4900, -0.0010), (50.0000, -2.4900, 0.0012), 7.2195),
    ((50.0000, -0.0010, 2.4900), (50.0000, 0.0009, -2.4900), 4.8045),
    ((50.0000, -0.0010, 2.4900), (50.0000, 0.0010, -2.4900), 4.8045),
    ((50.0000, -0.0010, 2.4900), (50.0000, 0.0011, -2.4900), 4.7461),
    ((50.0000, 2.5000, 0.0000), (50.0000, 0.0000, -2.5000), 4.3065),
    ((50.0000, 2.5000, 0.0000), (73.0000, 25.0000, -18.0000), 27.1492),
    ((50.0000, 2.5000, 0.0000), (61.0000, -5.0000, 29.0000), 22.8977),
    ((50.0000, 2.5000, 0.0000), (56.0000, -27.0000, -3.0000), 31.9030),
    ((50.0000, 2.5000, 0.0000), (58.0000, 24.0000, 15.0000), 19.4535),
    ((50.0000, 2.5000, 0.0000), (50.0000, 3.1736, 0.5854), 1.0000),
    ((50.0000, 2.5000, 0.0000), (50.0000, 3.2972, 0.0000), 1.0000),
    ((50.0000, 2.5000, 0.0000), (50.0000, 1.8634, 0.5757), 1.0000),
    ((50.0000, 2.5000, 0.0000), (50.0000, 3.2592, 0.3350), 1.0000),
    ((60.2574, -34.0099, 36.2677), (60.4626, -34.1751, 39.4387), 1.2644),
    ((63.0109, -31.0961, -5.8663), (62.8187, -29.7946, -4.0864), 1.2630),
    ((61.2901, 3.7196, -5.3901), (61.4292, 2.2480, -4.9620), 1.8731),
    ((35.0831, -44.1164, 3.7933), (35.0232, -40.0716, 1.5901), 1.8645),
    ((22.7233, 20.0904, -46.6940), (23.0331, 14.9730, -42.5619), 2.0373),
    ((36.4612, 47.8580, 18.3852), (36.2715, 50.5065, 21.2231), 1.4146),
    ((90.8027, -2.0831, 1.4410), (91.1528, -1.6435, 0.0447), 1.4441),
    ((90.9257, -0.5406, -0.9208), (88.6381, -0.8985, -0.7239), 1.5381),
    ((6.7747, -0.2908, -2.4247), (5.8714, -0.0985, -2.2286), 0.6377),
    ((2.0776, 0.0795, -1.1350), (0.9033, -0.0636, -0.5514), 0.9082),
]


class Seams(unittest.TestCase):
    def test_ciede2000_against_sharma(self):
        """Every pair of the published test data, both ways round, including the
        pairs whose hues lie 180 degrees apart (where an array version slipped)."""
        for a, b, want in SHARMA:
            self.assertAlmostEqual(M.ciede2000(a, b), want, places=4, msg=f'{a} {b}')
            self.assertAlmostEqual(M.ciede2000(b, a), want, places=4, msg=f'{b} {a}')

    def test_lab_of_codes(self):
        for v in M.code_lab((0, 0, 0)): self.assertAlmostEqual(v, 0, places=9)
        L, a, b = M.code_lab((255, 255, 255))
        self.assertAlmostEqual(L, 100, places=2); self.assertLess(abs(a) + abs(b), 0.05)
        L, a, b = M.code_lab((255, 0, 0))                      # sRGB red, D65: about (53.24, 80.09, 67.20)
        self.assertLess(abs(L - 53.24) + abs(a - 80.09) + abs(b - 67.20), 0.1)

    def test_seam_figure(self):
        rng = np.random.default_rng(3)
        flat = [0.4882848858833313, 0.5252583622932434, 0.5841753482818604]
        S = 1 + 0.45 * np.sin(np.arange(64)[:, None, None] / 9.0) * np.cos(np.arange(1088)[None, :, None] / 31.0)
        A = (S * np.asarray(flat) * (1 + 0.02 * rng.standard_normal((64, 1088, 1)))).astype(np.float16)
        self.assertEqual(M.seam_figure(A, A, flat), {'p999': 0.0, 'max': 0.0, 'px': 64 * 1088})
        # One pixel a third brighter: its CIEDE2000, worked out on the two 8-bit colours.
        B = A.copy(); B[20, 500] = (B[20, 500].astype(np.float32) * 1.33).astype(np.float16)
        ka, kb = int(M.seam_codes(A, flat)[20 * 1088 + 500]), int(M.seam_codes(B, flat)[20 * 1088 + 500])
        self.assertNotEqual(ka, kb)
        lab = lambda k: M.code_lab((k >> 16, (k >> 8) & 255, k & 255))
        self.assertEqual(M.seam_figure(A, B, flat), {'p999': 0.0, 'max': round(M.ciede2000(lab(ka), lab(kb)), M.SEAM_DIGITS), 'px': 64 * 1088})
        # Two renders: the figure is the same with the pixels in another order.
        B = (S * np.asarray(flat) * (1 + 0.02 * rng.standard_normal((64, 1088, 1)))).astype(np.float16)
        got = M.seam_figure(A, B, flat)
        self.assertGreater(got['max'], got['p999']); self.assertGreater(got['p999'], 0)
        perm = np.random.default_rng(5).permutation(64 * 1088)
        self.assertEqual(M.seam_figure(A.reshape(-1, 3)[perm], B.reshape(-1, 3)[perm], flat), got)
        # The 8-bit colours are the ones a tile would get: sRGB of the linear light, rounded.
        base = [M.srgb_to_lin(v / 255) for v in M.SEAM_BASE_SRGB]
        k = M.seam_codes(A, flat)[:2000]
        lin = A.reshape(-1, 3)[:2000].astype(np.float64) / np.asarray(flat) * np.asarray(base)
        want = [[min(255, max(0, math.floor(M.lin_to_srgb(min(v, 1.0)) * 255 + 0.5))) for v in px] for px in lin.tolist()]
        self.assertEqual([[int(v >> 16), int((v >> 8) & 255), int(v & 255)] for v in k], want)

    def test_no_array_maths_that_differs_between_machines(self):
        """C11: no transcendental numpy function in compose.py. Its curves are tables
        built with Python's math, and the seam figure runs CIEDE2000 with math."""
        with open(os.path.join(C.HERE, 'compose.py'), encoding='utf-8') as f: src = f.read()
        code = src[src.index('"""', 3) + 3:]                    # after the module docstring
        bad = r'np\.(power|float_power|exp|exp2|expm1|log|log2|log10|log1p|cbrt|sin|cos|tan|arcsin|arccos|arctan|arctan2|hypot|sinh|cosh|tanh|degrees|radians|deg2rad|rad2deg)\b'
        self.assertEqual(re.findall(bad, code), [])


# --- The steps, in a work folder ---------------------------------------------------------------

class Steps(unittest.TestCase):
    def test_aux_finalise_compose_and_the_pyramid(self):
        cfg = config(low_zoom='halve')
        with tempfile.TemporaryDirectory() as work:
            w = World(work, cfg)
            res = w.build()
            L = w.L
            # aux: depth index, count, vis over each block's core.
            for (bx, by), r in zip(w.wet, res['aux']):
                rel = C.aux_path(L, 13, bx, by)
                self.assertEqual(list(r['outputs']), [rel])
                self.assertEqual(r['outputs'][rel], C.sha256_file(os.path.join(work, rel)))
                ax = C.decode_webp(read(os.path.join(work, rel)))
                r0, c0, s = C.tile_px(L, 13, bx, by)
                cnt = w.count(r0, c0, s, s)
                self.assertTrue(np.array_equal(ax[..., 1], cnt))
                self.assertTrue(np.all(ax[..., 0][cnt == 0] == 0) and np.all(ax[..., 2][cnt == 0] == 0))
                self.assertTrue(np.array_equal(ax[..., 0][cnt > 0], C.depth_encode(w.depth(r0, c0, s, s), cfg['bundle'])[cnt > 0]))
            self.assertGreater(sum(r['info']['shadow_px'] for r in res['aux']), 1000)
            # finalise: shade codes of the feathered light.
            for (bx, by), r in zip(w.wet, res['finalise']):
                sh = C.decode_webp(read(os.path.join(work, C.shade_path(L, 13, bx, by))))
                lights = {b: w.light(*b)[0] for b in w.wet}
                S = M.feather(L, bx, by, lights, 32).astype(np.float64) / np.asarray(w.flat)
                self.assertTrue(np.array_equal(sh, C.shade_encode(S, cfg['bundle'])))
                self.assertEqual(sorted(r['info']['seams']), ['east', 'south'])
                self.assertEqual(r['info']['core_px'], 1024 * 1024)
            first = res['finalise'][0]['info']['seams']
            self.assertEqual(first['east']['px'], 1088 * 64); self.assertGreater(first['east']['max'], 0)
            self.assertIsNone(res['finalise'][3]['info']['seams']['east'], 'no wet block to the east')
            # compose: tiles at 14, 13 and 12 and the sums at 11.
            info = res['compose'][0]['info']
            self.assertEqual(info['checks'], {'gold_px': 0, 'grey_px': 0, 'alpha_mismatch_px': 0})
            self.assertEqual(sorted(info['tiles']), ['12', '13', '14'])
            self.assertEqual(info['luts'], M.Luts(cfg).sha256)
            dark, light = info['extremes']
            self.assertLess(sum(dark), sum(light)); self.assertTrue(dark[2] >= dark[1] >= dark[0] and light[2] >= light[1] >= light[0])
            rgba14 = w.window_rgba()
            found = tiles_in(work)
            self.assertEqual(sum(info['tiles'].values()), len(found))
            for rel, h in res['compose'][0]['outputs'].items():
                self.assertEqual(h, C.arrays_sha256(C.load_arrays(os.path.join(work, rel))) if rel.endswith('.npz') else C.sha256_file(os.path.join(work, rel)))
            levels = {14: (rgba14, 1)}
            sums = C.rgba_to_sums(rgba14)
            for z, k in ((13, 2), (12, 4)):
                sums = C.halve_sums(*sums)
                levels[z] = (C.sums_to_rgba(*sums, k * k), k)
            # The integer pyramid is the exact average: checked against Python integers on a sample.
            for z, k in ((13, 2), (12, 4)):
                sl = slice(1024 // k - 8, 1024 // k + 8)
                want = exact_average(rgba14[sl.start * k:sl.stop * k, sl.start * k:sl.stop * k], k)
                self.assertTrue(np.array_equal(levels[z][0][sl, sl], want), z)
            n_alpha = 0
            for (z, x, y), p in sorted(found.items()):
                back = C.decode_webp(read(p))
                src, _ = levels[z]
                tx, ty = (x - w.wx * 2 ** (z - 11)) * 512, (y - w.wy * 2 ** (z - 11)) * 512
                want = src[ty:ty + 512, tx:tx + 512]
                self.assertTrue(np.array_equal(back[..., 3], want[..., 3]), f'alpha of {z}/{x}/{y} survives the WebP round trip')
                drawn = back[..., 3] > 0
                self.assertFalse((np.minimum(back[..., 0], back[..., 1]) > back[..., 2])[drawn].any(), 'no gold')
                n_alpha += int(drawn.sum())
                self.assertLessEqual(int(np.abs(back[..., :3].astype(int) - want[..., :3])[drawn].mean() * 100), 300, 'lossy colour stays close')
            self.assertGreater(n_alpha, 0)
            s = C.load_arrays(os.path.join(work, C.sums_path(L, 11, w.wx, w.wy)))
            self.assertEqual(s['n'].item(), 64)
            sp3, sa3 = C.halve_sums(*sums)
            self.assertTrue(np.array_equal(s['sp'], sp3) and np.array_equal(s['sa'], sa3))
            self.assertEqual(int(s['sa'].sum()), int(rgba14[..., 3].astype(np.int64).sum()), 'no alpha is lost on the way down')
            # pyramid (halve): z11 to z7 from the fine window's sums.
            pr = M.pyramid(ctx_for(work, 'pyramid', cfg))
            self.assertEqual(pr['info']['zooms'], [7, 11]); self.assertEqual(pr['info']['checks']['gold_px'], 0)
            self.assertEqual(sorted(pr['info']['tiles']), ['10', '11', '7', '8', '9'])
            zsums = (s['sp'], s['sa'])
            for z in (11, 10, 9, 8, 7):
                if z < 11:
                    big_sp = np.zeros((1024, 1024, 3), np.int64); big_sa = np.zeros((1024, 1024), np.int64)
                    px, py = w.wx >> (11 - z), w.wy >> (11 - z)
                    cx, cy = (w.wx >> (11 - z - 1)) - 2 * px, (w.wy >> (11 - z - 1)) - 2 * py
                    big_sp[cy * 512:(cy + 1) * 512, cx * 512:(cx + 1) * 512] = zsums[0]; big_sa[cy * 512:(cy + 1) * 512, cx * 512:(cx + 1) * 512] = zsums[1]
                    zsums = C.halve_sums(big_sp, big_sa)
                rgba = C.sums_to_rgba(*zsums, 64 * 4 ** (11 - z))
                p = os.path.join(work, C.tile_path(z, w.wx >> (11 - z), w.wy >> (11 - z)))
                self.assertTrue(np.array_equal(C.decode_webp(read(p))[..., 3], rgba[..., 3]), z)
            # Run again: the same bytes; a stale tile in the footprint is removed.
            stale = os.path.join(work, C.tile_path(14, w.wx * 8 + 7, w.wy * 8 + 7)); C.write_bytes(stale, b'old')
            stale7 = os.path.join(work, C.tile_path(7, 0, 0)); C.write_bytes(stale7, b'old')
            again = M.compose_window(ctx_for(work, 'compose', cfg), 'fine', 11, w.wx, w.wy)
            self.assertEqual(again['outputs'], res['compose'][0]['outputs'])
            self.assertFalse(os.path.exists(stale)); self.assertEqual(again['info']['cleared_tiles'], 1)
            pr2 = M.pyramid(ctx_for(work, 'pyramid', cfg))
            self.assertEqual(pr2['outputs'], pr['outputs']); self.assertFalse(os.path.exists(stale7))
            self.assertEqual(pr2['info']['cleared_tiles'], 1)
            outputs = {**{k: v for r in res['aux'] + res['finalise'] for k, v in r['outputs'].items()}, **again['outputs'], **pr2['outputs']}
        # A second work folder, lights written in another order: every output the same.
        with tempfile.TemporaryDirectory() as work2:
            w2 = World(work2, cfg)
            w2.write_grid(); w2.write_prep(); w2.write_scene(); w2.write_lights(order=list(reversed(w2.wet)))
            outs = {}
            for b in reversed(w2.wet): outs.update(M.block_aux(ctx_for(work2, 'aux', cfg), 'fine', 13, *b)['outputs'])
            for b in reversed(w2.wet): outs.update(M.finalise_block(ctx_for(work2, 'finalise', cfg), 'fine', 13, *b)['outputs'])
            outs.update(M.compose_window(ctx_for(work2, 'compose', cfg), 'fine', 11, w2.wx, w2.wy)['outputs'])
            outs.update(M.pyramid(ctx_for(work2, 'pyramid', cfg))['outputs'])
            self.assertEqual(outs, outputs)

    def test_option_b_coverage_and_step_mode(self):
        cfg = config(option='B', coverage='bay', shore={'mode': 'step'})
        with tempfile.TemporaryDirectory() as work:
            w = World(work, cfg)
            # The Bay's cells: the west half of the window only.
            wr0, wc0, _ = C.tile_px('fine', 11, w.wx, w.wy)
            k0, k1 = (wr0 >> 3) - 10, (wc0 >> 3) - 10
            keep = np.zeros((600, 600), np.uint8); keep[:, :10 + 128] = 1          # up to fine column wc0 + 1024
            C.save_arrays(os.path.join(work, C.COVERAGE_FILE), keep=keep, origin=np.array([k0, k1], np.int64))
            res = w.build()
            for r in res['aux']: self.assertNotIn('shadow_px', r['info'])
            for (bx, by) in w.wet:
                ax = C.decode_webp(read(os.path.join(work, C.aux_path(w.L, 13, bx, by))))
                self.assertTrue(np.all(ax[..., 2][ax[..., 1] > 0] == 255), 'step mode: no even shore shadow')
            info = res['compose'][0]['info']
            self.assertEqual(info['checks'], {'gold_px': 0, 'grey_px': 0, 'alpha_mismatch_px': 0})
            for (z, x, y), p in tiles_in(work).items():
                back = C.decode_webp(read(p))
                drawn = back[..., 3] > 0
                self.assertLessEqual(int((back[..., :3].max(-1).astype(int) - back[..., :3].min(-1))[drawn].max(initial=0)), M.GREY_TOLERANCE)
                if z == 14: self.assertLess(x, w.wx * 8 + 2, 'nothing east of the Bay cells is drawn')

    def test_low_level_and_pyramid_from_the_low_render(self):
        cfg = config()
        with tempfile.TemporaryDirectory() as work:
            w = World(work, cfg, level='low', win=(73, 97), radius=600)
            res = w.build()
            info = res['compose'][0]['info']
            self.assertEqual(sorted(info['tiles']), ['10', '11', '9'])
            self.assertEqual(res['aux'][0]['info']['reach_px'], [7, 2])
            pr = M.pyramid(ctx_for(work, 'pyramid', cfg))
            self.assertEqual(sorted(pr['info']['tiles']), ['7', '8']); self.assertEqual(pr['info']['level'], 'low')
            self.assertTrue(os.path.exists(os.path.join(work, C.tile_path(8, 73, 97))))
            self.assertTrue(os.path.exists(os.path.join(work, C.tile_path(7, 36, 48))))

    def test_pyramid_in_a_pilot(self):
        """A pilot (ctx.box set) composes only the windows that meet its box, while the
        grid lists every wet window. The pyramid counts the others as zeros and lists
        them, as finalise does with its missing neighbours; a whole build stops."""
        cfg = config(low_zoom='halve')
        with tempfile.TemporaryDirectory() as work:
            w = World(work, cfg)
            w.build()
            ref = M.pyramid(ctx_for(work, 'pyramid', cfg))
            g = C.load_grid(work, 'fine')
            for other in ((w.wx - 1, w.wy), (w.wx + 2, w.wy + 1)):    # one under the same z10 tile, one not
                g['windows'].append([11, *other]); g['blocks'].append([13, other[0] * 4, other[1] * 4])
            g['windows'] = C.yx_sorted(g['windows']); g['blocks'] = C.yx_sorted(g['blocks'])
            C.write_json(os.path.join(work, C.grid_path('fine')), g)
            with self.assertRaises(C.BuildStop) as e: M.pyramid(ctx_for(work, 'pyramid', cfg))
            self.assertEqual(e.exception.code, C.EXIT_MISSING)
            pr = M.pyramid(ctx_for(work, 'pyramid', cfg, box=(-76.5, 38.9, -76.4, 39.0)))
            self.assertEqual(pr['info']['missing_windows'], [[w.wx - 1, w.wy], [w.wx + 2, w.wy + 1]])
            self.assertEqual(sorted(pr['info']['tiles']), ['10', '11', '7', '8', '9'])
            self.assertEqual(pr['info']['checks'], {'gold_px': 0, 'grey_px': 0, 'alpha_mismatch_px': 0})
            self.assertEqual(pr['outputs'], ref['outputs'], 'the composed window\'s tiles, unchanged by the zeros')
            self.assertEqual(pr['info']['cleared_tiles'], 0)
            self.assertNotIn('missing_windows', ref['info'])

    def test_missing_inputs_and_wrong_units(self):
        cfg = config()
        with tempfile.TemporaryDirectory() as work:
            w = World(work, cfg)
            w.write_grid(); w.write_prep(); w.write_scene(); w.write_lights(order=w.wet[:3])
            b = w.wet[0]
            with self.assertRaises(C.BuildStop) as e: M.finalise_block(ctx_for(work, 'finalise', cfg), 'fine', 13, *b)
            self.assertEqual(e.exception.code, C.EXIT_MISSING)
            r = M.finalise_block(ctx_for(work, 'finalise', cfg, box=(-76.5, 38.9, -76.4, 39.0)), 'fine', 13, *b)
            self.assertEqual(r['info']['missing_neighbours'], [list(w.wet[3])], 'a pilot\'s edge: recorded, not stopped')
            with self.assertRaises(ValueError): M.finalise_block(ctx_for(work, 'finalise', cfg), 'fine', 12, *b)
            with self.assertRaises(ValueError): M.compose_window(ctx_for(work, 'compose', cfg), 'fine', 13, *b)
            with self.assertRaises(C.BuildStop) as e: M.compose_window(ctx_for(work, 'compose', cfg), 'fine', 11, w.wx, w.wy)
            self.assertEqual(e.exception.code, C.EXIT_MISSING)
            with self.assertRaises(C.BuildStop) as e: M.pyramid(ctx_for(work, 'pyramid', config(low_zoom='halve')))
            self.assertEqual(e.exception.code, C.EXIT_MISSING)
            far = config(relief={'plateau_m': 60.0})
            with self.assertRaises(C.BuildStop) as e: M.block_aux(ctx_for(work, 'aux', far), 'fine', 13, *b)
            self.assertEqual(e.exception.code, C.EXIT_USAGE)

    def test_steps_read_only_their_settings(self):
        """Each step runs on the settings its C.STEPS entry lists, and no others."""
        for name, fn in (('aux', 'block_aux'), ('finalise', 'finalise_block'), ('compose', 'compose_window'), ('pyramid', 'pyramid')):
            s = C.step(name)
            self.assertEqual((s['module'], s['func'], s['owner']), ('compose', fn, 'P8'))
            self.assertTrue(callable(getattr(M, fn)))
        # The tests above ran every step through C.step_context, which hands a step only its keys.


@unittest.skipUnless(os.environ.get('RELIEF_STAGE1'), 'RELIEF_STAGE1 is not set (the Stage 1 output folder, relief/out)')
class Stage1Look(unittest.TestCase):
    """The recommended look: Stage 1's Baltimore view without the land step, through
    the bundle's 8-bit codes and the tables, against the prototype's option_a_even
    (even shore shadow, keep 0.55, floor 0.25) in floats."""

    def test_baltimore_even_soft(self):
        P = proto(); cfg = config()
        D = os.path.join(os.environ['RELIEF_STAGE1'], 'baltimore-noland')
        with open(os.path.join(D, 'meta.json')) as f: m = json.load(f)
        r0, r1, c0, c1 = m['core']; cell = m['cell']; flat = m['flat']
        w = np.load(os.path.join(D, 'water.npy')); d = np.load(os.path.join(D, 'depth.npy')); light = np.load(os.path.join(D, 'light.npy'))
        cnt_full = np.rint(w.astype(np.float64) * 16).astype(np.uint8)
        K, Mg = M.shore_pads(cell, cfg['relief'], cfg['sun'])
        padded = np.pad(cnt_full, ((K + Mg, Mg), (K + Mg, Mg)), mode='edge')
        vq = M.shore_vis_codes(padded[r0:r1 + K + 2 * Mg, c0:c1 + K + 2 * Mg], cell, cfg['relief'], cfg['sun'])
        cnt = cnt_full[r0:r1, c0:c1]; dep = d[r0:r1, c0:c1]; water = cnt > 0
        vis = P.even_shore_shadow(w, cell, m['core'])
        vdiff = np.abs(vq.astype(int) - C.vis_encode(vis).astype(int))[water]
        self.assertLessEqual(int(vdiff.max()), 1)
        aux = np.stack([np.where(water, C.depth_encode(dep, cfg['bundle']), 0), cnt, np.where(water, vq, 0)], -1).astype(np.uint8)
        shade = C.shade_encode(light.astype(np.float64) / np.asarray(flat), cfg['bundle'])
        rgba, st = M.compose_pixels(shade, aux, M.Luts(cfg))
        ref = P.option_a_even(light, flat, dep, cnt.astype(np.float32) / 16, vis, 0.25, 0.55)
        self.assertTrue(np.array_equal(rgba[..., 3], ref[..., 3]))
        diff = np.abs(rgba[..., :3].astype(int) - ref[..., :3].astype(int)).max(-1)[water]
        print(f'\nStage 1 Baltimore, option A even (keep 0.55, floor 0.25): {int(water.sum())} water px, colour levels from the '
              f'prototype: mean {diff.mean():.3f}, p99.9 {np.percentile(diff, 99.9):.0f}, max {diff.max()}, '
              f'within 1 level {100 * (diff <= 1).mean():.3f}%; order clamps {st["order_clamped_px"]}')
        self.assertLess(float(diff.mean()), 0.6)
        self.assertLessEqual(float(np.percentile(diff, 99.9)), 1)
        self.assertLessEqual(int(diff.max()), 4)
        gold = 0
        for j in range(0, rgba.shape[0] - 511, 512):
            for i in range(0, rgba.shape[1] - 511, 512):
                t = M.fill_clear(np.ascontiguousarray(rgba[j:j + 512, i:i + 512]))
                if (t[..., 3] > 0).any():
                    f = M.read_back_faults(t, C.encode_tile(t, cfg['webp']), False)
                    self.assertEqual(f['alpha_mismatch_px'], 0); gold += f['gold_px']
        self.assertEqual(gold, 0)


if __name__ == '__main__':
    unittest.main()
