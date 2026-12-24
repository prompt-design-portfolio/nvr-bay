"""P7: heights.py and render_block.py (the meshes and the Blender render).

Done when (Stage 2 plan, P7): one block rendered twice gives identical light
bytes; a flat test scene shows no cracks between rings; L_max is computed and
recorded; even mode leaves no land quad beyond the 2 px rim; host
fingerprints are written. The render tests need bpy and skip without it.
"""
import importlib.util
import json
import math
import os
import stat
import sys
import tempfile
import time
import unittest

import contract as C

try:
    import numpy as np
    from scipy import ndimage as ndi
except ImportError:  # pragma: no cover
    np = None

HAVE_BPY = np is not None and importlib.util.find_spec('bpy') is not None and importlib.util.find_spec('OpenEXR') is not None
need_numpy = unittest.skipUnless(np is not None, 'numpy and scipy are not installed')
need_bpy = unittest.skipUnless(HAVE_BPY, 'bpy (Blender) or OpenEXR is not installed')

if np is not None:
    import heights as H
    import render_block as RB

# A block over the Bay Bridge (Stage 1's bay-bridge view), and its window.
FINE_BLOCK = (2357, 3130)
LOW_BLOCK = (294, 391)


def config(threads=2, samples=2, mode='even'):
    cfg = C.load_config()
    cfg['render']['threads'] = threads
    cfg['samples'] = samples
    cfg['shore']['mode'] = mode
    return C.config_subset(cfg, C.step('render')['reads'])


def grid_rc(cfg, lvl, wx, wy):
    r0, c0, S = C.window_region(cfg, lvl, wx, wy)
    return r0, c0, S, (r0 + np.arange(S, dtype=np.int64))[:, None], (c0 + np.arange(S, dtype=np.int64))[None, :]


def synth_prep(cfg, lvl, wx, wy, kind='blobs', depth_m=10.0, pit=None):
    """A prep window (C5.7) made from global positions only, so every window
    agrees with its neighbours. kind: 'flat' (all water at depth_m), 'blobs'
    (rolling seafloor with land squares, lone land pixels and partial counts),
    'shore' (water west of a straight north-south shore). pit: (row, col,
    radius) in global pixels, a smooth hollow 10 m deep with no land in it."""
    r0, c0, S, r, c = grid_rc(cfg, lvl, wx, wy)
    if kind == 'flat':
        count = np.full((S, S), C.COUNT_MAX, np.uint8)
        depth = np.full((S, S), depth_m, np.float32)
    else:
        k = C.level(lvl).scale
        d = (8.0 + 3.0 * np.sin(r * (0.013 * k)) * np.cos(c * (0.011 * k)) + 1.5 * np.sin((r + 2 * c) * (0.031 * k)))
        if kind == 'blobs':
            land = (((r // 40) * 7 + (c // 56) * 3) % 5 == 0) | ((r * 7919 + c * 104729) % 997 == 0)
            if pit is not None:
                pr, pc, rad = pit
                land &= (r - pr) ** 2 + (c - pc) ** 2 > (rad + 100) ** 2
            part = ((r * 5 + c * 3) % 8).astype(np.uint8)            # land with 0 to 7 sixteenths of water
            wet = np.where((r + c) % 7 == 0, 8 + (r % 8), 16).astype(np.uint8)
            count = np.where(land, part, wet).astype(np.uint8)
        elif kind == 'shore':
            count = np.where(c < c0 + S // 2, C.COUNT_MAX, 0).astype(np.uint8) + np.zeros((S, 1), np.uint8)
        else:
            raise ValueError(kind)
        if pit is not None:
            pr, pc, rad = pit
            dist = np.sqrt((r - pr) ** 2 + (c - pc) ** 2)
            t = np.clip((rad - dist) / 40.0, 0.0, 1.0)
            d = d + 10.0 * t * t * (3 - 2 * t)
        depth = np.where(count > 0, d, np.nan).astype(np.float32)
    return {'depth': depth, 'count': count, 'origin': np.array([r0, c0], np.int64), 'halo': np.array(256, np.int64)}


def synth_coarse(cfg, lvl, x, y, filled_m=10.0, n=None, wall=None, wet=True):
    """A coarse layer (C5.6) round block (x, y): every cell wet at filled_m.
    wall: (rows, cols) slices of cells set to 0 m (a shallow bank)."""
    L = C.level(lvl); cell = 16
    r0, c0, _ = C.tile_px(L, L.zb, x, y)
    fr, fc = r0 * L.scale, c0 * L.scale                     # the block's corner in fine pixels
    n = n or (2 * 12000 // cell)
    o = np.array([(fr // cell - n // 2) * cell, (fc // cell - n // 2) * cell], np.int64)
    filled = np.full((n, n), filled_m, np.float32)
    if wall is not None: filled[wall] = 0.0
    water = np.full((n, n), 4096 if wet else 0, np.uint16)
    return {'depth': filled.copy(), 'filled': filled, 'water': water, 'origin': o, 'cell': np.array(cell, np.int64)}


def chebyshev_near(water, r):
    return ndi.binary_dilation(water, structure=np.ones((2 * r + 1, 2 * r + 1), bool))


def half_px_union(meshes):
    """Which half-pixel squares the kept quads cover, over the union of the
    meshes' extents; and the extent of the outermost mesh in that raster."""
    ext = {}
    for name, m in meshes.items():
        Hm, Wm = m['h'].shape
        if min(Hm, Wm) < 2: continue
        a = [int(round(2 * v)) for v in m['at']]; s = int(round(2 * m['step']))
        ext[name] = (a[0], a[1], a[0] + s * (Hm - 1), a[1] + s * (Wm - 1), s)
    R0 = min(e[0] for e in ext.values()); C0 = min(e[1] for e in ext.values())
    R1 = max(e[2] for e in ext.values()); C1 = max(e[3] for e in ext.values())
    cov = np.zeros((R1 - R0, C1 - C0), bool)
    for name, (a0, b0, a1, b1, s) in ext.items():
        keep = ~meshes[name]['drop']
        big = np.repeat(np.repeat(keep, s, axis=0), s, axis=1)
        cov[a0 - R0:a1 - R0, b0 - C0:b1 - C0] |= big
    return cov, ext, (R0, C0)


@need_numpy
class Layout(unittest.TestCase):
    def check(self, lvl, xy, ring3_px):
        cfg = config()
        lay = H.layout(cfg, lvl, *xy, ring3_px)
        cam, fine, ring2, ring3, U, reg, m = (lay[k] for k in ('camera', 'fine', 'ring2', 'ring3', 'U', 'region', 'margin'))
        # The fine mesh's vertices reach past every edge of the camera.
        self.assertLess(fine[0] + 0.5, cam[0]); self.assertLess(fine[1] + 0.5, cam[1])
        self.assertGreater(fine[2] - 0.5, cam[2]); self.assertGreater(fine[3] - 0.5, cam[3])
        # Pixel heights over U need `margin` more, all inside the prep region.
        self.assertTrue(U[0] - m >= reg[0] and U[1] - m >= reg[1] and U[2] + m <= reg[2] and U[3] + m <= reg[3])
        # Ring 2 and ring 3 cells start on their own multiples (anchored at global pixel 0).
        for v in ring2: self.assertEqual(v % lay['k2'], 0)
        for v in ring3: self.assertEqual(v % lay['k3'], 0)
        # Ring 3 is the outermost, ring3_px north and west of the camera.
        self.assertLessEqual(ring3[0], cam[0] - ring3_px); self.assertLessEqual(ring3[1], cam[1] - ring3_px)
        self.assertTrue(ring3[0] < U[0] and ring3[1] < U[1] and ring3[2] > U[2] and ring3[3] > U[3])
        return lay

    def test_fine_level(self):
        lay = self.check('fine', FINE_BLOCK, 1536)
        core = lay['core']
        self.assertEqual((core[0] - lay['fine'][0], lay['fine'][2] - core[2]), (160, 64))   # 600 m and 240 m at 3.76 m
        self.assertEqual(lay['margin'], 3)

    def test_low_level_trims_the_fine_mesh_to_its_prep(self):
        lay = self.check('low', LOW_BLOCK, 192)
        core = lay['core']
        # The low prep reaches 64 px south-east; the 5 x 5 rim needs 2 of them.
        self.assertEqual((core[0] - lay['fine'][0], lay['fine'][2] - core[2]), (64, 62))
        # The trim is recorded: the layout, each block's info and the scene's info carry the reach.
        cfg = config()
        self.assertEqual(lay['fine_reach_px'], [64, 62])
        self.assertEqual(H.fine_reach_px(cfg, 'low'), (64, 62))
        self.assertEqual(H.fine_reach_px(cfg, 'fine'), (160, 64))
        for lvl, xy in (('fine', FINE_BLOCK), ('low', LOW_BLOCK)):
            prep = synth_prep(cfg, lvl, *C.window_of_block(*xy), kind='flat')
            _, info = H.block_meshes(cfg, lvl, *xy, prep, synth_coarse(cfg, lvl, *xy), 256)
            self.assertEqual(info['fine_reach_px'], list(H.fine_reach_px(cfg, lvl)))

    def test_too_small_a_reach_is_refused(self):
        cfg = config(); cfg['mesh']['fine_min_px'] = 64; cfg['mesh']['feather_px'] = 70
        with self.assertRaises(C.BuildStop) as e: H.layout(cfg, 'low', *LOW_BLOCK, 192)
        self.assertEqual(e.exception.code, C.EXIT_USAGE)


@need_numpy
class Settings(unittest.TestCase):
    """Settings the schema accepts but that would give wrong geometry stop the build (exit 2)."""

    def refused(self, cfg, *calls):
        self.assertEqual(C.validate_config(dict(C.load_config(), relief=cfg['relief'], sun=cfg['sun'])), [],
                         'the schema accepts it (else this test checks nothing)')
        msgs = []
        for call in calls:
            with self.assertRaises(C.BuildStop) as e: call()
            self.assertEqual(e.exception.code, C.EXIT_USAGE)
            msgs.append(e.exception.message)
        self.assertEqual(len(set(msgs)), 1)
        return msgs[0]

    def test_a_rim_wider_than_its_mean_window_is_refused(self):
        coarse = synth_coarse(config(), 'fine', *FINE_BLOCK)
        cfg = config(); cfg['relief']['rim_px'] = 3                # rim_mean_px 5 reaches 2 px
        msg = self.refused(cfg, lambda: H.layout(cfg, 'fine', *FINE_BLOCK, 256),
                           lambda: H.scene_numbers(cfg, 'fine', coarse), lambda: H.check_settings(cfg))
        self.assertIn('relief.rim_px', msg)
        # Why: a land pixel 3 px from water has no water in its 5 x 5 square, so it would be left out.
        depth = np.full((11, 16), np.nan, np.float32); count = np.zeros((11, 16), np.uint8)
        depth[:, :8] = 4.0; count[:, :8] = 16                       # water in columns 0 to 7
        h, kept, water = H.pixel_heights(cfg, depth, count, 3, 3.7575, 'even')
        self.assertEqual([int(c) + 3 - 7 for c in np.nonzero(kept[2] & ~water[2])[0]], [1, 2])   # not [1, 2, 3]
        # rim_px = rim_mean_px // 2 is fine, and so is any rim in step mode (it has none).
        cfg['relief']['rim_mean_px'] = 7; H.check_settings(cfg)
        h, kept, water = H.pixel_heights(cfg, depth, count, 3, 3.7575, 'even')
        self.assertEqual([int(c) + 3 - 7 for c in np.nonzero(kept[2] & ~water[2])[0]], [1, 2, 3])
        step = config(mode='step'); step['relief']['rim_px'] = 3; H.check_settings(step)

    def test_a_sun_at_the_horizon_is_refused(self):
        coarse = synth_coarse(config(), 'fine', *FINE_BLOCK)
        for elevation, angle in ((10.0, 30.0), (3.5, 7.0)):         # the disc's lowest edge at -5 and at 0 degrees
            cfg = config(); cfg['sun']['elevation'] = elevation; cfg['sun']['angle'] = angle
            msg = self.refused(cfg, lambda: H.scene_numbers(cfg, 'fine', coarse), lambda: H.sun_tan_low(cfg),
                               lambda: H.layout(cfg, 'fine', *FINE_BLOCK, 256))
            self.assertIn('sun.elevation', msg)
        cfg = config(); cfg['sun']['elevation'] = 4.0; cfg['sun']['angle'] = 7.0
        self.assertGreater(H.scene_numbers(cfg, 'fine', coarse)['l_max_m'], 0)


@need_numpy
class EvenMode(unittest.TestCase):
    """Even mode: no land quad beyond the 2 px rim; the rim at the mean water depth."""

    @classmethod
    def setUpClass(cls):
        cls.cfg = config()
        cls.cases = {}
        for lvl, xy in (('fine', FINE_BLOCK), ('low', LOW_BLOCK)):
            prep = synth_prep(cls.cfg, lvl, *C.window_of_block(*xy))
            coarse = synth_coarse(cls.cfg, lvl, *xy)
            lay, meshes, info = H.build(cls.cfg, lvl, *xy, prep, coarse, 256)
            cls.cases[lvl] = (prep, lay, meshes, info)

    def area(self, lvl, rect):
        prep, lay = self.cases[lvl][0], self.cases[lvl][1]
        o = prep['origin']
        sl = (slice(rect[0] - o[0], rect[2] - o[0]), slice(rect[1] - o[1], rect[3] - o[1]))
        return prep['depth'][sl], prep['count'][sl]

    def test_no_land_quad_beyond_the_rim(self):
        for lvl in ('fine', 'low'):
            prep, lay, meshes, info = self.cases[lvl]
            rim = self.cfg['relief']['rim_px']
            f = lay['fine']; g = rim                       # rim_px further, for an independent dilation
            _, cnt = self.area(lvl, (f[0] - g, f[1] - g, f[2] + g, f[3] + g))
            water = cnt >= C.WATER_HALF
            allowed = chebyshev_near(water, rim)[g:-g, g:-g]     # water, or land within rim_px of water
            fine = meshes['fine']
            kept_q = ~fine['drop']
            corners_ok = allowed[:-1, :-1] & allowed[:-1, 1:] & allowed[1:, :-1] & allowed[1:, 1:]
            self.assertEqual(int((kept_q & ~corners_ok).sum()), 0, f'{lvl}: a kept quad has a land corner beyond the rim')
            # ... and every quad whose corners are all water or rim is kept.
            self.assertEqual(int((corners_ok & ~kept_q).sum()), 0, f'{lvl}: a quad inside the rim was left out')
            # The test data has land beyond the rim, land in it and lone land pixels.
            land = ~water[g:-g, g:-g]
            self.assertGreater(int((land & ~allowed).sum()), 1000)
            self.assertGreater(int((land & allowed).sum()), 1000)
            # Ring 2 keeps only cells holding water; ring 3 only wet cells.
            K = lay['k2']; r2 = lay['ring2']
            _, c2 = self.area(lvl, r2)
            w2 = (c2 >= C.WATER_HALF).reshape(c2.shape[0] // K, K, c2.shape[1] // K, K).any(axis=(1, 3))
            np.testing.assert_array_equal(meshes['ring2']['kept'], w2)

    def test_water_and_rim_heights(self):
        exag = self.cfg['relief']['exag']
        for lvl in ('fine', 'low'):
            prep, lay, meshes, info = self.cases[lvl]
            f = lay['fine']
            dep, cnt = self.area(lvl, (f[0] - 2, f[1] - 2, f[2] + 2, f[3] + 2))
            water = cnt >= C.WATER_HALF
            h = meshes['fine']['h']; kept = meshes['fine']['kept']
            w = water[2:-2, 2:-2]
            np.testing.assert_array_equal(h[w], -dep[2:-2, 2:-2][w].astype(np.float64) * exag)
            rim = kept & ~w
            idx = np.argwhere(rim)[:: max(1, int(rim.sum()) // 400)]
            for i, j in idx:
                win_d = dep[i:i + 5, j:j + 5]; win_w = water[i:i + 5, j:j + 5]
                want = -float(np.mean(win_d[win_w].astype(np.float64))) * exag
                self.assertAlmostEqual(h[i, j], want, places=6)
            self.assertGreater(len(idx), 100)

    def test_same_input_same_arrays(self):
        prep, lay, meshes, info = self.cases['fine']
        coarse = synth_coarse(self.cfg, 'fine', *FINE_BLOCK)
        a1, i1 = H.block_meshes(self.cfg, 'fine', *FINE_BLOCK, prep, coarse, 256)
        a2, i2 = H.block_meshes(self.cfg, 'fine', *FINE_BLOCK, prep, coarse, 256)
        self.assertEqual(C.arrays_sha256(a1), C.arrays_sha256(a2))
        self.assertEqual(i1, i2)
        # The contract's arrays (C5.9), and nothing else.
        want = {'camera', 'cell_m'} | {f'{m}{s}' for m in H.MESHES for s in ('', '_drop', '_at', '_step')}
        self.assertEqual(set(a1), want)
        self.assertEqual(a1['camera'].tolist(), [1088, 1088])
        for m in H.MESHES:
            self.assertEqual(a1[m].dtype, np.float32)
            self.assertEqual(a1[m + '_drop'].shape, tuple(s - 1 for s in a1[m].shape))
        self.assertEqual(H.scalar(a1['fine_step']), 1.0); self.assertEqual(H.scalar(a1['ring2_step']), 4.0)
        self.assertEqual(H.scalar(a1['ring3_step']), 16.0)
        self.assertEqual(H.scalar(a2['cell_m']), C.cell_m(self.cfg, 'fine'))


@need_numpy
class Position(unittest.TestCase):
    """Two blocks in neighbouring windows give the pixels they share the same heights, bit for bit."""

    def test_neighbouring_blocks_agree(self):
        cfg = config()
        for lvl, (bx, by) in (('fine', FINE_BLOCK), ('low', LOW_BLOCK)):
            bx, by = (bx | 3), (by | 3)                      # the south-east block of its window ...
            nx, ny = bx + 1, by + 1                          # ... and the north-west block of the next one
            self.assertNotEqual(C.window_of_block(bx, by), C.window_of_block(nx, ny))
            coarse = synth_coarse(cfg, lvl, bx, by)
            la, ma, _ = H.build(cfg, lvl, bx, by, synth_prep(cfg, lvl, *C.window_of_block(bx, by)), coarse, 256)
            lb, mb, _ = H.build(cfg, lvl, nx, ny, synth_prep(cfg, lvl, *C.window_of_block(nx, ny)), coarse, 256)
            for name, key, step in (('fine', 'fine', 1), ('ring2', 'ring2', la['k2']), ('ring3', 'ring3', la['k3'])):
                A, B = la[key], lb[key]
                o = (max(A[0], B[0]), max(A[1], B[1]), min(A[2], B[2]), min(A[3], B[3]))
                self.assertTrue(o[2] > o[0] and o[3] > o[1], f'{lvl} {name}: no overlap')
                sa = (slice((o[0] - A[0]) // step, (o[2] - A[0]) // step), slice((o[1] - A[1]) // step, (o[3] - A[1]) // step))
                sb = (slice((o[0] - B[0]) // step, (o[2] - B[0]) // step), slice((o[1] - B[1]) // step, (o[3] - B[1]) // step))
                self.assertEqual(C.array_sha256(ma[name]['h'][sa]), C.array_sha256(mb[name]['h'][sb]), f'{lvl} {name} heights')
                self.assertEqual(C.array_sha256(ma[name]['kept'][sa]), C.array_sha256(mb[name]['kept'][sb]), f'{lvl} {name} kept')


@need_numpy
class Rings(unittest.TestCase):
    def test_flat_scene_has_no_cracks_between_rings(self):
        """Geometry: on a flat, all-water scene the kept quads of the three
        rings cover ring 3's whole extent, to the half pixel."""
        for lvl, xy, ring3_px in (('fine', FINE_BLOCK, 1536), ('fine', FINE_BLOCK, 0), ('low', LOW_BLOCK, 192)):
            cfg = config()
            prep = synth_prep(cfg, lvl, *C.window_of_block(*xy), kind='flat')
            lay, meshes, info = H.build(cfg, lvl, *xy, prep, synth_coarse(cfg, lvl, *xy), ring3_px)
            cov, ext, _ = half_px_union(meshes)
            self.assertEqual(set(ext), set(H.MESHES))
            R0 = min(e[0] for e in ext.values()); C0 = min(e[1] for e in ext.values())
            self.assertEqual((ext['ring3'][0], ext['ring3'][1]), (R0, C0), 'ring 3 is the outermost')
            self.assertTrue(cov.all(), f'{lvl}: {int((~cov).sum())} half-pixels between the rings are not covered')
            # Each ring really leaves its inside to the mesh within it.
            for name in ('ring2', 'ring3'): self.assertGreater(int(meshes[name]['drop'].sum()), 0)
            # The camera sees only the fine mesh.
            fe = ext['fine']; cam2 = 2 * 1088
            self.assertTrue(fe[0] < 0 and fe[1] < 0 and fe[2] > cam2 and fe[3] > cam2)
            self.assertFalse(meshes['fine']['drop'].any())

    def test_ring3_reaches_l_max_and_flags_far_shadows(self):
        cfg = config()
        lvl, xy = 'fine', FINE_BLOCK
        prep = synth_prep(cfg, lvl, *C.window_of_block(*xy), kind='flat', depth_m=40.0)
        # deepest 40 m: L_max = 42 x 60 / tan(28.5 deg) = 4640 m, past ring 2's 3300 m
        nums = H.scene_numbers(cfg, lvl, synth_coarse(cfg, lvl, *xy, filled_m=40.0))
        self.assertAlmostEqual(nums['l_max_m'], 42 * 60 / math.tan(math.radians(28.5)), places=6)
        ring3_px = nums['ring3_px']
        lay = H.layout(cfg, lvl, *xy, ring3_px)
        self.assertLessEqual(lay['ring3'][0], lay['camera'][0] - ring3_px)
        self.assertLess(lay['ring3'][0], lay['ring2'][0])
        o = synth_coarse(cfg, lvl, *xy)['origin'] // 16

        def cells(ra, rb, ca, cb):
            return (slice(ra // 16 - o[0], rb // 16 - o[0]), slice(ca // 16 - o[1], cb // 16 - o[1]))
        cam, r2 = lay['camera'], lay['ring2']
        # A shallow bank just north of ring 2 (about 3.3 to 4 km north of the
        # camera), over the camera's columns: 2,400 m above the floor (40 m x 60),
        # it could shade the block from there.
        north = cells(r2[0] - 16 * 12, r2[0] - 16 * 2, cam[1], cam[3])
        _, meshes, info = H.build(cfg, lvl, *xy, prep, synth_coarse(cfg, lvl, *xy, filled_m=40.0, wall=north), ring3_px)
        self.assertTrue(info['past_ring2']); self.assertGreater(info['ring3_cells_past_ring2'], 0)
        # The same bank east of ring 2 (the sun is in the north-west) casts nothing on the block.
        east = cells(cam[0], cam[2], r2[3] + 16, lay['ring3'][3])
        _, _, info2 = H.build(cfg, lvl, *xy, prep, synth_coarse(cfg, lvl, *xy, filled_m=40.0, wall=east), ring3_px)
        self.assertFalse(info2['past_ring2'])
        # A flat floor has nothing that can.
        _, _, info3 = H.build(cfg, lvl, *xy, prep, synth_coarse(cfg, lvl, *xy, filled_m=40.0), ring3_px)
        self.assertFalse(info3['past_ring2'])


@need_numpy
class Scene(unittest.TestCase):
    def test_scene_numbers(self):
        cfg = config()
        co = synth_coarse(cfg, 'fine', *FINE_BLOCK, filled_m=12.0)
        co['filled'][5, 5] = 33.25                 # the deepest wet cell
        co['filled'][6, 6] = np.nan                # a wet cell the fills did not reach
        co['filled'][7, 7] = 80.0; co['water'][7, 7] = 0   # deeper, but dry: not counted
        for lvl, step in (('fine', 16), ('low', 2)):
            n = H.scene_numbers(cfg, lvl, co)
            self.assertEqual(n['deepest_m'], 33.25)
            lm = (2 + 33.25) * 60 / math.tan(math.radians(32 - 3.5))
            self.assertAlmostEqual(n['l_max_m'], lm, places=9)
            cell = C.cell_m(cfg, lvl)
            self.assertEqual(n['ring3_px'] % step, 0)
            self.assertGreaterEqual(n['ring3_px'], lm / cell)
            self.assertLess(n['ring3_px'], lm / cell + step + 1)
            self.assertEqual(n['cell_m'], cell)

    def test_scene_record_is_written(self):
        """scene() writes C5.8 exactly and records L_max and the host (Blender stubbed)."""
        cfg = C.config_subset(C.load_config(), C.step('scene')['reads'])
        extra = {'blender': 'test', 'oidn': 'test'}
        saved = RB.flat_light, RB.need_tools
        RB.flat_light = lambda ctx, level, cell: ([0.5, 0.52, 0.58], {'extra': extra})
        RB.need_tools = lambda: dict(extra)
        try:
            with tempfile.TemporaryDirectory() as work:
                ctx = C.Context(work=work, cache=work, cfg=cfg, log=lambda *a: None)
                C.save_arrays(ctx.path(C.COARSE_FILE), **synth_coarse(cfg, 'fine', *FINE_BLOCK, filled_m=20.0))
                res = RB.scene(ctx, 'fine')
                rel = C.scene_path('fine')
                with open(ctx.path(rel), encoding='utf-8') as f: raw = f.read()
                rec = json.loads(raw)
                self.assertEqual(set(rec), {'format', 'level', 'cell_m', 'flat_rgb', 'deepest_m', 'l_max_m', 'ring3_px'})
                self.assertEqual(raw.encode(), C.json_bytes(rec))
                self.assertEqual(res['outputs'], {rel: C.sha256_bytes(raw.encode())})
                self.assertEqual(rec['l_max_m'], res['info']['l_max_m'])
                self.assertAlmostEqual(rec['l_max_m'], 22 * 60 / math.tan(math.radians(28.5)), places=6)
                # One id per machine: the runner's (C.host_fingerprint() with no extra); Blender's details beside it.
                self.assertEqual(res['info']['host'], C.host_fingerprint())
                self.assertRegex(res['info']['host']['id'], r'^[0-9a-f]{16}$')
                self.assertEqual(res['info']['blender'], extra)
                self.assertEqual(res['info']['fine_reach_px'], [160, 64])
                json.dumps(res['info'], allow_nan=False)
                self.assertEqual(RB.load_scene(ctx, 'fine'), rec)
        finally:
            RB.flat_light, RB.need_tools = saved


@need_numpy
class StepMode(unittest.TestCase):
    def test_plateau_and_bank(self):
        cfg = config(mode='step')
        lvl, xy = 'fine', FINE_BLOCK
        wx, wy = C.window_of_block(*xy)
        prep = synth_prep(cfg, lvl, wx, wy, kind='shore')
        lay, meshes, info = H.build(cfg, lvl, *xy, prep, synth_coarse(cfg, lvl, *xy), 256)
        fine = meshes['fine']
        self.assertFalse(fine['drop'].any())
        r0, c0, S = C.window_region(cfg, lvl, wx, wy)
        shore_c = c0 + S // 2                       # first land column (global)
        cell = lay['cell_m']; B = max(12.0 / cell, 1.0); exag = 60.0
        row = fine['h'][100]
        cols = lay['fine'][1] + np.arange(fine['h'].shape[1])
        o = prep['origin']
        dep = prep['depth'][lay['fine'][0] + 100 - o[0], :]
        for k in (0, 1, 2, 3, 4, 10):
            j = int(np.nonzero(cols == shore_c + k)[0][0])
            ext = float(dep[shore_c - 1 - o[1]])               # the nearest water pixel, due west
            t = min(max((k + 1 - 0.5) / B, 0.0), 1.0); g = t * t * (3 - 2 * t)
            self.assertAlmostEqual(row[j], ((1 - g) * -ext + g * 2.0) * exag, places=9, msg=f'{k + 1} px inland')
        self.assertEqual(row[-1], 2.0 * exag)
        self.assertFalse(meshes['ring2']['drop'][~H._drop_inside(meshes['ring2'], fine, 4)].any())

    def test_shore_depth_is_the_mean_of_the_nearest_water(self):
        cfg = config(mode='step')
        depth = np.full((9, 9), np.nan, np.float32); count = np.zeros((9, 9), np.uint8)
        for (i, j, d) in ((4, 2, 3.0), (2, 4, 5.0), (8, 8, 1.0)):     # two at distance 2 from (4, 4), one far
            depth[i, j] = d; count[i, j] = 16
        h, kept, water = H.pixel_heights(cfg, depth, count, 3, 3.7575, 'step')
        # (4, 4) is (1, 1) inside the 3 px margin: distance 2, ext = mean(3, 5) = 4
        B = 12.0 / 3.7575; t = (2 - 0.5) / B; g = t * t * (3 - 2 * t)
        self.assertAlmostEqual(h[1, 1], ((1 - g) * -4.0 + g * 2.0) * 60.0, places=9)


@need_numpy
class Refusals(unittest.TestCase):
    def test_water_without_a_depth_stops_the_build(self):
        cfg = config()
        prep = synth_prep(cfg, 'low', *C.window_of_block(*LOW_BLOCK), kind='flat')
        r0, c0, _ = C.tile_px('low', 10, *LOW_BLOCK)
        o = prep['origin']; prep['depth'][r0 + 5 - o[0], c0 + 5 - o[1]] = np.nan
        with self.assertRaises(C.BuildStop) as e:
            H.build(cfg, 'low', *LOW_BLOCK, prep, synth_coarse(cfg, 'low', *LOW_BLOCK), 192)
        self.assertEqual(e.exception.code, C.EXIT_CHECK)

    def test_a_prep_window_of_another_shape_stops_the_build(self):
        cfg = config()
        prep = synth_prep(cfg, 'low', *C.window_of_block(*LOW_BLOCK), kind='flat')
        prep['origin'] = prep['origin'] + 64
        with self.assertRaises(C.BuildStop) as e:
            H.build(cfg, 'low', *LOW_BLOCK, prep, synth_coarse(cfg, 'low', *LOW_BLOCK), 192)
        self.assertEqual(e.exception.code, C.EXIT_CHECK)

    def test_a_coarse_layer_with_other_cells_stops_the_build(self):
        cfg = config()
        prep = synth_prep(cfg, 'low', *C.window_of_block(*LOW_BLOCK), kind='flat')
        co = synth_coarse(cfg, 'low', *LOW_BLOCK); co['cell'] = np.array(32, np.int64)
        with self.assertRaises(C.BuildStop) as e: H.build(cfg, 'low', *LOW_BLOCK, prep, co, 192)
        self.assertEqual(e.exception.code, C.EXIT_CHECK)


@need_numpy
class Light(unittest.TestCase):
    def test_bare_pixels_take_the_flat_light(self):
        rgba = np.zeros((2, 2, 4), np.float32)
        rgba[0, 0] = [0.2, 0.3, 0.4, 1.0]; rgba[0, 1] = [0.1, 0.1, 0.1, 0.5]   # covered; half covered
        flat = [0.5, 0.52, 0.58]
        out = RB.fill_light(rgba, flat)
        self.assertEqual(out.dtype, np.float16); self.assertEqual(out.shape, (2, 2, 3))
        np.testing.assert_array_equal(out[0, 0], np.float16([0.2, 0.3, 0.4]))
        np.testing.assert_array_equal(out[1, 1], np.float32(flat).astype(np.float16))
        np.testing.assert_allclose(out[0, 1].astype(np.float32), [0.35, 0.36, 0.39], atol=1e-3)

    def test_host_is_the_runners_id(self):
        """The id the runner's worker records (C.host_fingerprint() with no extra), so
        a unit's info['host'] and its done/ record's `host` name one machine."""
        a = RB.host()
        self.assertEqual(a, C.host_fingerprint())
        self.assertRegex(a['id'], r'^[0-9a-f]{16}$')
        self.assertNotIn('blender', a['libraries'])
        self.assertIn('bpy', a['versions'])                 # Blender's version is in the id all the same

    def test_settings_are_the_render_keys_only(self):
        cfg = config(threads=3, samples=7)
        s = RB.blender_settings(cfg)
        self.assertEqual((s['threads'], s['samples'], s['seed']), (3, 7, 1))
        self.assertEqual((s['sun_azimuth'], s['sun_elevation'], s['sun_angle'], s['sun_energy']), (315.0, 32.0, 7.0, 3.0))
        self.assertEqual((s['albedo'], s['bounces'], s['denoise']), (0.8, 2, True))
        self.assertEqual((s['sky_colour'], s['sky_strength']), ([0.35, 0.5, 0.75], 0.3))
        for k in C.step('render')['reads']: self.assertIn(k.split('.')[0], cfg)
        self.assertEqual(C.step('scene')['reads'], C.step('render')['reads'])


@need_numpy
class Stops(unittest.TestCase):
    """No Blender or OpenEXR is exit 3 before any work; a hung or killed Blender is
    exit 74; a Blender that starts and then fails is a bug. A stand-in script
    plays Blender, so these need no bpy."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        self.ctx = C.Context(work=self.tmp.name, cache=self.tmp.name, cfg=config(), log=lambda *a: None)
        saved = (RB.BLENDER_PYTHON, RB.BLENDER_TIMEOUT_S, RB.NEEDS_HERE, dict(RB._EXTRA))

        def restore():
            RB.BLENDER_PYTHON, RB.BLENDER_TIMEOUT_S, RB.NEEDS_HERE = saved[:3]
            RB._EXTRA.clear(); RB._EXTRA.update(saved[3])
        self.addCleanup(restore)
        RB._EXTRA.clear()

    def stand_in(self, body):
        """A 'Python' that ignores its arguments and runs `body` (sh)."""
        path = os.path.join(self.tmp.name, f'python-{len(os.listdir(self.tmp.name))}')
        with open(path, 'w', encoding='utf-8') as f: f.write('#!/bin/sh\n' + body + '\n')
        os.chmod(path, stat.S_IRWXU)
        return path

    def stop(self, call):
        with self.assertRaises(C.BuildStop) as e: call()
        return e.exception

    def test_no_blender_stops_scene_and_render_with_exit_3(self):
        C.save_arrays(self.ctx.path(C.COARSE_FILE), **synth_coarse(self.ctx.cfg, 'fine', *FINE_BLOCK))
        for py in (self.stand_in('echo "No module named bpy" >&2; exit 1'), os.path.join(self.tmp.name, 'no-such-python')):
            RB.BLENDER_PYTHON = py; RB._EXTRA.clear()
            for call in (lambda: RB.scene(self.ctx, 'fine'), lambda: RB.render_block(self.ctx, 'fine', 13, *FINE_BLOCK)):
                e = self.stop(call)
                self.assertEqual(e.code, C.EXIT_MISSING, e.message)
                self.assertIn('Blender (bpy)', e.message)
            self.assertFalse(os.path.exists(self.ctx.path(C.scene_path('fine'))))

    def test_no_openexr_stops_with_exit_3_before_blender_runs(self):
        self.assertIn('OpenEXR', RB.NEEDS_HERE)               # it reads the render back
        RB.NEEDS_HERE = ('numpy', 'no_such_module_for_this_test')
        RB.BLENDER_PYTHON = self.stand_in('exit 99')          # never reached
        e = self.stop(RB.need_tools)
        self.assertEqual(e.code, C.EXIT_MISSING)
        self.assertIn('no_such_module_for_this_test', e.message)
        self.assertNotIn('v', RB._EXTRA)

    def test_a_hung_blender_is_stopped_with_exit_74(self):
        self.assertEqual(RB.BLENDER_TIMEOUT_S, 20 * 60)       # the build's limit: well inside a 2 h slice
        RB.BLENDER_PYTHON = self.stand_in('exec sleep 60'); RB.BLENDER_TIMEOUT_S = 1
        t0 = time.monotonic()
        e = self.stop(lambda: RB.run_blender(self.ctx, RB.flat_arrays(3.7575), RB.blender_settings(self.ctx.cfg), 'fine/hung'))
        self.assertLess(time.monotonic() - t0, 30)
        self.assertEqual(e.code, C.EXIT_GUARD)
        self.assertIn('fine/hung', e.message)
        self.assertEqual([f for _, _, fs in os.walk(self.ctx.path(C.TMP_DIR)) for f in fs], [])

    def test_a_killed_blender_stops_with_exit_74(self):
        RB.BLENDER_PYTHON = self.stand_in('kill -9 $$')
        e = self.stop(lambda: RB.run_blender(self.ctx, RB.flat_arrays(3.7575), RB.blender_settings(self.ctx.cfg), 'fine/killed'))
        self.assertEqual(e.code, C.EXIT_GUARD)
        self.assertIn('memory', e.message)

    def test_a_blender_that_starts_and_fails_is_a_bug(self):
        RB.BLENDER_PYTHON = self.stand_in('echo "Traceback: something broke" >&2; exit 1')
        with self.assertRaises(RuntimeError) as e:
            RB.run_blender(self.ctx, RB.flat_arrays(3.7575), RB.blender_settings(self.ctx.cfg), 'fine/broken')
        self.assertNotIsInstance(e.exception, C.BuildStop)
        self.assertIn('something broke', str(e.exception))
        self.assertEqual([f for _, _, fs in os.walk(self.ctx.path(C.TMP_DIR)) for f in fs], [])


@need_bpy
class Render(unittest.TestCase):
    """The real Blender render, at 1 sample and 2 threads, denoised as in the
    build (the build's samples and threads are part of each block's key)."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.cfg = config(threads=2, samples=1)
        cls.ctx = C.Context(work=cls.tmp.name, cache=cls.tmp.name, cfg=cls.cfg, log=lambda *a: None)
        lvl, (bx, by) = 'fine', FINE_BLOCK
        r0, c0, n = C.tile_px(lvl, 13, bx, by)
        cls.pit = (r0 + 700, c0 + 400, 150)               # a hollow in the south-west of the block
        prep = synth_prep(cls.cfg, lvl, *C.window_of_block(bx, by), pit=cls.pit)
        C.save_arrays(cls.ctx.path(C.prep_path(lvl, 11, *C.window_of_block(bx, by))), **prep)
        C.save_arrays(cls.ctx.path(C.COARSE_FILE), **synth_coarse(cls.cfg, lvl, bx, by))
        cls.scene = RB.scene(cls.ctx, lvl)
        cls.runs = [RB.render_block(cls.ctx, lvl, 13, bx, by) for _ in range(2)]
        rel = C.light_path(lvl, 13, bx, by)
        cls.light = C.load_arrays(cls.ctx.path(rel))
        lay, meshes, _ = H.build(cls.cfg, lvl, bx, by, prep, synth_coarse(cls.cfg, lvl, bx, by), cls.scene['info']['ring3_px'])
        cls.meshes, cls.lay = meshes, lay

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_same_block_twice_gives_identical_light(self):
        a, b = self.runs
        self.assertEqual(a['outputs'], b['outputs'])
        rel = C.light_path('fine', 13, *FINE_BLOCK)
        self.assertEqual(list(a['outputs']), [rel])
        self.assertEqual(a['outputs'][rel], C.arrays_sha256(self.light))
        self.assertEqual(a['info'], b['info'])
        # C5.10: light float16 1088 x 1088 x 3 and its origin, nothing else; no heights left behind.
        self.assertEqual(set(self.light), {'light', 'origin'})
        self.assertEqual((self.light['light'].dtype, self.light['light'].shape), (np.float16, (1088, 1088, 3)))
        self.assertEqual(self.light['origin'].tolist(), list(C.block_camera(self.cfg, 'fine', *FINE_BLOCK)[:2]))
        self.assertTrue(np.isfinite(self.light['light'].astype(np.float32)).all())
        self.assertFalse(os.path.exists(self.ctx.path(C.heights_path('fine', 13, *FINE_BLOCK))))
        left = [f for _, _, fs in os.walk(self.ctx.path(C.TMP_DIR)) for f in fs]
        self.assertEqual(left, [])

    def test_host_fingerprint_and_l_max_are_recorded(self):
        for res in (self.scene, self.runs[0]):
            info = res['info']
            json.dumps(info, allow_nan=False)
            host = info['host']
            self.assertRegex(host['id'], r'^[0-9a-f]{16}$')
            # The runner's id for this machine (its worker calls C.host_fingerprint() with no extra) ...
            self.assertEqual(host, C.host_fingerprint())
            self.assertTrue(host['cpu']); self.assertEqual(host['versions']['bpy'], '5.0.1')
            # ... and Blender's own details beside it, the same as the probe's.
            for k in ('blender', 'blender_build', 'cycles_cpu', 'oidn', 'embree_sha16'):
                self.assertTrue(info['blender'][k], k)
            self.assertEqual(info['blender'], RB.blender_extra())
        self.assertEqual(self.runs[0]['info']['fine_reach_px'], [160, 64])
        self.assertEqual(self.runs[0]['info']['l_max_m'], self.scene['info']['l_max_m'])
        with open(self.ctx.path(C.scene_path('fine')), encoding='utf-8') as f: rec = json.load(f)
        self.assertEqual(rec['l_max_m'], self.scene['info']['l_max_m'])
        self.assertTrue(all(v > 0 for v in rec['flat_rgb']))

    def test_north_up_and_lit_from_the_north_west(self):
        light = self.light['light'].astype(np.float32)
        flat = np.array(self.scene['info']['flat_rgb'], np.float32)
        Y = (light / flat * [0.2126, 0.7152, 0.0722]).sum(-1)
        # Land beyond the rim has no floor: the pixels no quad touches read the flat light.
        fine = self.meshes['fine']; kept = ~fine['drop']
        off = [int(round(0.5 - v)) for v in fine['at']]
        n = light.shape[0]
        touch = np.zeros((n, n), bool); full = np.ones((n, n), bool)
        for di in (-1, 0):
            for dj in (-1, 0):
                k = kept[off[0] + di:off[0] + di + n, off[1] + dj:off[1] + dj + n]
                touch |= k; full &= k
        is_flat = (self.light['light'] == flat.astype(np.float16)).all(-1)
        self.assertGreater(int((~touch).sum()), 10000)
        self.assertGreater(float(is_flat[~touch].mean()), 0.9)        # where the land is, in the right place
        self.assertLess(float(is_flat[full].mean()), 0.01)
        # The hollow: its north-west wall faces south-east (in shadow), its south-east wall faces the sun.
        cam = C.block_camera(self.cfg, 'fine', *FINE_BLOCK)
        pr, pc, rad = self.pit
        rr = np.arange(n)[:, None] + cam[0] - pr; cc = np.arange(n)[None, :] + cam[1] - pc
        dist = np.sqrt(rr * rr + cc * cc)
        wall = (dist > rad - 35) & (dist < rad - 5)
        nw = wall & (rr < 0) & (cc < 0) & (np.abs(rr - cc) < rad / 3)
        se = wall & (rr > 0) & (cc > 0) & (np.abs(rr - cc) < rad / 3)
        self.assertLess(float(Y[nw].mean()), 0.6)
        self.assertGreater(float(Y[se].mean()), 1.2)

    def test_flat_scene_renders_with_no_cracks_between_rings(self):
        """Blender: a flat, all-water scene seen from above over all three rings
        is floor everywhere (alpha 1) and evenly lit."""
        lvl, xy = 'fine', FINE_BLOCK
        prep = synth_prep(self.cfg, lvl, *C.window_of_block(*xy), kind='flat')
        arrays, _ = H.block_meshes(self.cfg, lvl, *xy, prep, synth_coarse(self.cfg, lvl, *xy), 768)
        del prep
        at3, s3, n3 = arrays['ring3_at'], H.scalar(arrays['ring3_step']), arrays['ring3'].shape
        span = s3 * (min(n3) - 1)
        # About 4 level pixels per picture pixel, set 0.3 px in so that no pixel
        # centre lies exactly on a mesh's outer edge (a ray exactly on an open
        # edge may pass it; the block's own camera never sees a ring's edge).
        px = int((span - 0.3) // 4)
        u0, v0 = float(at3[0]) + 0.3, float(at3[1]) + 0.3
        settings = dict(RB.blender_settings(self.cfg), samples=4, denoise=False,
                        view={'rows': [u0, u0 + 4 * px], 'cols': [v0, v0 + 4 * px], 'px': px})
        rgba, info = RB.run_blender(self.ctx, arrays, settings, 'fine/cracks')
        self.assertEqual(rgba.shape, (px, px, 4))
        self.assertEqual(float(rgba[..., 3].min()), 1.0, 'the camera sees through a crack between the rings')
        flat = np.array(self.scene['info']['flat_rgb'], np.float32)
        Y = (rgba[..., :3] / flat * [0.2126, 0.7152, 0.0722]).sum(-1)
        self.assertAlmostEqual(float(Y.mean()), 1.0, delta=0.02)
        # Evenly lit: no row or column darker or lighter, as a line of shadow
        # where two rings overlap would make it.
        for axis in (0, 1):
            m = Y.mean(axis=axis)
            self.assertLess(float(np.abs(m - 1.0).max()), 0.04, f'axis {axis}: {m.min():.3f} to {m.max():.3f}')
        self.assertEqual(set(info['meshes']), set(H.MESHES))


if __name__ == '__main__':
    unittest.main()
