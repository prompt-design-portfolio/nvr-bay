"""P9: pack (archives, manifest, records), read-back, caps, publish, shards and
the test fixtures. Synthetic tiles in a temporary folder; nothing is written
inside the repository. The committed stub fixture is checked when it is there."""
import copy
import gzip
import json
import os
import re
import tempfile
import unittest
from unittest import mock

import contract as C

try:
    import numpy as np
    import PIL  # noqa: F401
    import pmtiles  # noqa: F401
    HAVE = True
except ImportError:
    HAVE = False

if HAVE:
    import pack as P

need = unittest.skipUnless(HAVE, 'numpy, Pillow and pmtiles are not installed')
BOX = list(C.EXAMPLE_BOX)
FAST_WEBP = {'quality': 80, 'alpha_quality': 100, 'method': 0, 'exact': False}   # inputs only: fast to make


def read_bytes(p):
    with open(p, 'rb') as f: return f.read()


def read_json(p):
    with open(p, encoding='utf-8') as f: return json.load(f)


def tile_picture(seed, alpha='full'):
    """A 512 x 512 tile in the seafloor's blues (b >= g >= r), different for each seed."""
    rng = np.random.default_rng(seed)
    a = np.zeros((C.TILE, C.TILE, 4), np.uint8)
    base = rng.integers(10, 60)
    yy, xx = np.mgrid[0:C.TILE, 0:C.TILE]
    a[..., 0] = base
    a[..., 1] = base + 20 + (xx // 64)
    a[..., 2] = base + 60 + (yy // 32)
    a[..., 3] = 255
    if alpha == 'part': a[:, :C.TILE // 3, 3] = 0; a[:, C.TILE // 3:C.TILE // 2, 3] = 128
    return a


def encode(seed, alpha='full'):
    return C.encode_tile(tile_picture(seed, alpha), FAST_WEBP)


def some_tiles():
    """A few tiles at every zoom from 7 to 14 inside the box, over several z10
    rows; two of them the same picture (the Writer stores it once)."""
    out = {}
    seed = 0
    for z in range(7, 15):
        x0, y0, x1, y1 = C.box_tiles(BOX, z)
        xs = sorted({x0, x1 - 1})
        ys = sorted({y0, (y0 + y1) // 2, y1 - 1}) if z >= 10 else [y0, y1 - 1]
        for y in ys:
            for x in xs:
                seed += 1
                out[(z, x, y)] = encode(seed, 'part' if seed % 3 == 0 else 'full')
    same = sorted(t for t in out if t[0] == 14)[:2]
    out[same[1]] = out[same[0]]
    return out


def settings(**pack):
    cfg = C.load_config()
    s = C.manifest_settings(cfg)
    s['pack'].update(pack)
    return s


def store(tiles, reverse=False):
    t = P.Tiles()
    for k in (sorted(tiles, reverse=True) if reverse else sorted(tiles)): t.add(k, tiles[k])
    return t


def quiet(*a): pass


def write_work(work, tiles):
    for (z, x, y), b in tiles.items():
        C.write_bytes(os.path.join(work, C.tile_path(z, x, y)), b)


def make_ctx(work, repo=None, rows=None, cfg=None):
    cfg = cfg or C.load_config()
    lock = {'format': 1, 'box': BOX, 'tiles': [{'tile': f'T{i}'} for i in range(3)]}
    return C.Context(work=work, cache=os.path.join(work, 'cache'), cfg=cfg, lock=lock, rows=rows,
                     repo=repo or C.REPO, log=quiet)


def write_inputs(work):
    lic = read_json(os.path.join(C.REPO, 'tools', 'depth', 'sources.json'))['licences']
    C.write_json(os.path.join(work, C.LICENCES_FILE), {'format': 1, 'blank_licence': 'ocs_only', 'tiles': 3, 'licences': lic})


@need
class Archives(unittest.TestCase):
    def test_two_packs_give_the_same_bytes(self):
        tiles = some_tiles()
        with tempfile.TemporaryDirectory() as d:
            s = settings()
            r1 = P.pack_tiles(store(tiles), settings=s, under_forecast=0.35, box=BOX, out_dir=os.path.join(d, 'a'), log=quiet)
            r2 = P.pack_tiles(store(tiles, reverse=True), settings=s, under_forecast=0.35, box=BOX, out_dir=os.path.join(d, 'b'), log=quiet)
            self.assertEqual(sorted(os.listdir(os.path.join(d, 'a'))), sorted(os.listdir(os.path.join(d, 'b'))))
            for fn in os.listdir(os.path.join(d, 'a')):
                self.assertEqual(read_bytes(os.path.join(d, 'a', fn)), read_bytes(os.path.join(d, 'b', fn)), fn)
            self.assertEqual(r1['manifest'], r2['manifest'])
            m = read_json(os.path.join(d, 'a', C.MANIFEST_NAME))
            self.assertEqual(C.validate_manifest(m), [])
            self.assertEqual(m['files'][0]['kind'], 'top')
            self.assertEqual(m['settings'], s)
            self.assertEqual(m['under_forecast'], 0.35)
            # Every tile goes to the one file that holds it, by the router.
            summary = P.check_folder(os.path.join(d, 'a'), log=quiet)
            self.assertEqual(summary['tiles'], len(tiles))
            for f in m['files']:
                self.assertEqual(C.file_name(f['name'].split('-')[0], f['sha256']), f['name'])

    def test_header_and_metadata(self):
        from pmtiles.reader import MemorySource, Reader
        tiles = some_tiles()
        with tempfile.TemporaryDirectory() as d:
            s = settings()
            P.pack_tiles(store(tiles), settings=s, under_forecast=0.35, box=BOX, out_dir=d, log=quiet)
            m = read_json(os.path.join(d, C.MANIFEST_NAME))
            for f in m['files']:
                data = read_bytes(os.path.join(d, f['name']))
                self.assertEqual(data[96], 1, 'clustered')
                self.assertEqual(data[97], 2, 'directories gzip')
                self.assertEqual((data[98], data[99]), (1, 4), 'no tile compression, WebP')
                self.assertEqual([data[100], data[101]], f['zooms'])
                h = Reader(MemorySource(data)).header()
                self.assertEqual([h['min_lon_e7'] / 1e7, h['min_lat_e7'] / 1e7, h['max_lon_e7'] / 1e7, h['max_lat_e7'] / 1e7], f['bounds'])
                raw = gzip.decompress(data[h['metadata_offset']:h['metadata_offset'] + h['metadata_length']]).decode()
                md = json.loads(raw)
                # Sorted keys at every level, no times, no build id, no depth figure.
                self.assertEqual(raw, json.dumps(json.loads(C.canonical_json(md))))
                self.assertEqual(list(md), sorted(md))
                self.assertEqual(md['attribution'], C.ATTRIBUTION)
                self.assertEqual((md['kind'], md['zooms'], md['rows']), (f['kind'], f['zooms'], f['rows']))
                self.assertEqual(md['settings'], s)
                self.assertNotIn('build', md)
                self.assertIsNone(P.DEPTH_FIGURE.search(raw))
                self.assertIn('exaggerated 60 times', md['changes'])
                self.assertIn('not for navigation', md['description'])
                self.assertEqual(md['licence'], P.LICENCE)

    def test_the_licence_text_names_every_licence_the_credits_name(self):
        """The licence text inside every archive names each licence in the
        seafloor's credits (tools/relief/sources.json) in its own terms: the
        surveys with the licence "none given" too, with their provider."""
        names = {'cc0-1.0': 'CC0 1.0', 'cc-by-4.0': 'CC BY 4.0', 'none given': 'no licence given ("none given")'}
        lic = read_json(os.path.join(C.REPO, 'tools', 'relief', 'sources.json'))['licences']
        self.assertIn('none given', [x['licence'] for x in lic])
        for x in lic:
            self.assertIn(names[x['licence']], P.LICENCE, x['licence'])
            if x['licence'] == 'none given':   # CC BY providers are named in sources.json and on the About page
                for p in x['providers']: self.assertIn(p['provider'], P.LICENCE)
        self.assertEqual(P.metadata(settings(), 'top', C.TOP_ZOOMS, None)['licence'], P.LICENCE, 'and no depth figure in it')

    def test_a_depth_figure_in_the_metadata_stops_the_build(self):
        with self.assertRaises(C.BuildStop) as e:
            P.metadata(settings(), 'top', C.TOP_ZOOMS, None, changes='deepest 12 m')
        self.assertEqual(e.exception.code, C.EXIT_CHECK)
        for ok in ('heights exaggerated 60 times', 'CC BY 4.0', 'NAVD88 not chart datum'):
            self.assertIsNone(P.DEPTH_FIGURE.search(ok), ok)
        for bad in ('3 m', '12m', '40 ft', '7 metres', '2 Feet'):
            self.assertIsNotNone(P.DEPTH_FIGURE.search(bad), bad)

    def test_read_back_catches_a_corrupted_tile(self):
        from pmtiles.reader import MemorySource, Reader
        tiles = some_tiles()
        s = settings()
        ts = sorted(t for t in tiles if t[0] >= 12)
        st = store(tiles)
        meta = P.metadata(s, 'band', C.BAND_ZOOMS, [388, 399])
        bounds = P.band_bounds(BOX, [388, 399])
        data = P.write_archive(st, ts, zooms=C.BAND_ZOOMS, bounds=bounds, meta=meta)
        expect = {t: C.sha256_bytes(tiles[t]) for t in ts}
        P.read_back(data, expect, zooms=C.BAND_ZOOMS, bounds=bounds, meta=meta, label='test')
        h = Reader(MemorySource(data)).header()
        bad = bytearray(data); bad[h['tile_data_offset'] + 40] ^= 0xFF
        with self.assertRaises(C.BuildStop) as e:
            P.read_back(bytes(bad), expect, zooms=C.BAND_ZOOMS, bounds=bounds, meta=meta, label='test')
        self.assertEqual(e.exception.code, C.EXIT_CHECK)
        self.assertIn('differ', e.exception.message)
        # A tile missing, or one too many, is caught too.
        less = dict(expect); less.pop(ts[0])
        with self.assertRaises(C.BuildStop): P.read_back(data, less, zooms=C.BAND_ZOOMS, bounds=bounds, meta=meta, label='test')
        more = dict(expect); more[(14, 1, 1)] = '0' * 64
        with self.assertRaises(C.BuildStop): P.read_back(data, more, zooms=C.BAND_ZOOMS, bounds=bounds, meta=meta, label='test')
        # Wrong header or metadata.
        with self.assertRaises(C.BuildStop): P.read_back(data, expect, zooms=(12, 13), bounds=bounds, meta=meta, label='test')
        with self.assertRaises(C.BuildStop): P.read_back(data, expect, zooms=C.BAND_ZOOMS, bounds=bounds, meta={**meta, 'name': 'x'}, label='test')

    def test_a_hash_clash_in_the_writer_is_caught(self):
        """The pmtiles Writer finds repeated tiles with hash(): if two different
        tiles clashed, it would store one for both. The read-back stops it."""
        import pmtiles.writer
        tiles = some_tiles()
        with tempfile.TemporaryDirectory() as d, mock.patch.object(pmtiles.writer, 'hash', lambda b: 0, create=True):
            with self.assertRaises(C.BuildStop) as e:
                P.pack_tiles(store(tiles), settings=settings(), under_forecast=0.35, box=BOX, out_dir=d, log=quiet)
            self.assertEqual(e.exception.code, C.EXIT_CHECK)
            self.assertIn('read-back', e.exception.message)
            self.assertFalse(os.path.exists(os.path.join(d, C.MANIFEST_NAME)))

    def test_an_empty_band_is_a_valid_file(self):
        tiles = {t: b for t, b in some_tiles().items() if t[0] <= 11}
        with tempfile.TemporaryDirectory() as d:
            P.pack_tiles(store(tiles), settings=settings(bands=[[388, 393], [394, 399]]), under_forecast=0.35, box=BOX,
                         out_dir=d, log=quiet)
            m = read_json(os.path.join(d, C.MANIFEST_NAME))
            self.assertEqual([f['rows'] for f in m['files']], [None, [388, 393], [394, 399]])
            self.assertEqual(P.check_folder(d, log=quiet)['tiles'], len(tiles))


@need
class Bands(unittest.TestCase):
    def test_auto_bands_take_whole_rows_and_cover_the_box(self):
        rows = list(range(388, 400))
        b = P.auto_bands({389: 30, 390: 30, 391: 50, 395: 10}, rows, 60)
        self.assertEqual(b, [[388, 390], [391, 399]])
        self.assertEqual(P.auto_bands({}, rows, 60), [[388, 399]])
        self.assertEqual(P.auto_bands({r: 100 for r in rows}, rows, 60), [[r, r] for r in rows])
        self.assertEqual(P.split_band([388, 399], {388: 10, 389: 10, 390: 10, 391: 70}), [[388, 390], [391, 399]])
        self.assertEqual(P.box_rows(BOX), rows)

    def test_the_caps_stop_the_build(self):
        tiles = some_tiles()
        st = store(tiles)
        bands_only = store({t: b for t, b in tiles.items() if t[0] >= 12})
        with tempfile.TemporaryDirectory() as d:
            ok = P.pack_tiles(st, settings=settings(), under_forecast=0.35, box=BOX, out_dir=os.path.join(d, 'ok'), log=quiet)
            sizes = {f['kind'] + str(f['rows']): f['bytes'] for f in ok['files']}
            top = sizes['topNone']
            # A pinned band at the cap stops the build, with a split to try.
            one = P.pack_tiles(bands_only, settings=settings(bands=[[388, 399]]), under_forecast=0.35, box=BOX,
                               out_dir=os.path.join(d, 'one'), log=quiet)
            # (The metadata holds the settings, so other caps move a file by a few bytes: keep a margin.)
            cap = one['files'][1]['bytes'] - 50
            self.assertLess(one['files'][0]['bytes'], cap)
            with self.assertRaises(C.BuildStop) as e:
                P.pack_tiles(bands_only, settings=settings(bands=[[388, 399]], file_cap_bytes=cap, band_target_bytes=cap - 1,
                                                           total_cap_bytes=10 ** 9),
                             under_forecast=0.35, box=BOX, out_dir=os.path.join(d, 'pinned'), log=quiet)
            self.assertEqual(e.exception.code, C.EXIT_CHECK)
            self.assertIn('pack.bands', e.exception.message)
            # A little more and it passes.
            P.pack_tiles(bands_only, settings=settings(bands=[[388, 399]], file_cap_bytes=cap + 100, band_target_bytes=cap,
                                                       total_cap_bytes=10 ** 9),
                         under_forecast=0.35, box=BOX, out_dir=os.path.join(d, 'pinned-ok'), log=quiet)
            # The top file at the cap stops it: the top file cannot be split.
            with self.assertRaises(C.BuildStop) as e:
                P.pack_tiles(st, settings=settings(file_cap_bytes=top - 50, band_target_bytes=top - 51, total_cap_bytes=10 ** 9),
                             under_forecast=0.35, box=BOX, out_dir=os.path.join(d, 'top'), log=quiet)
            self.assertIn('top file', e.exception.message)
            # The total over its cap stops it.
            big = max(sizes.values()) + 1000
            self.assertGreater(sum(sizes.values()), big + 1000)
            with self.assertRaises(C.BuildStop) as e:
                P.pack_tiles(st, settings=settings(total_cap_bytes=big, file_cap_bytes=big, band_target_bytes=big - 1),
                             under_forecast=0.35, box=BOX, out_dir=os.path.join(d, 'total'), log=quiet)
            self.assertIn('add up to', e.exception.message)
            self.assertFalse(os.path.exists(os.path.join(d, 'total', C.MANIFEST_NAME)))

    def test_auto_splits_a_band_at_the_cap_on_a_row_boundary(self):
        tiles = {t: b for t, b in some_tiles().items() if t[0] >= 12}
        st = store(tiles)
        with tempfile.TemporaryDirectory() as d:
            one = P.pack_tiles(st, settings=settings(bands=[[388, 399]]), under_forecast=0.35, box=BOX,
                               out_dir=os.path.join(d, 'one'), log=quiet)
            band = one['files'][1]['bytes']
            top = one['files'][0]['bytes']
            self.assertLess(top, band - 1)
            cap = band - 1
            r = P.pack_tiles(st, settings=settings(file_cap_bytes=cap, band_target_bytes=cap - 1, total_cap_bytes=10 ** 9),
                             under_forecast=0.35, box=BOX, out_dir=os.path.join(d, 'split'), log=quiet)
            rows = [f['rows'] for f in r['files'][1:]]
            self.assertGreater(len(rows), 1)
            self.assertEqual(rows[0][0], 388); self.assertEqual(rows[-1][1], 399)
            for a, b in zip(rows, rows[1:]): self.assertEqual(b[0], a[1] + 1)
            self.assertTrue(all(f['bytes'] < cap for f in r['files']))
            self.assertEqual(P.check_folder(os.path.join(d, 'split'), log=quiet)['tiles'], len(tiles))

    def test_pinned_bands_must_cover_the_box(self):
        with tempfile.TemporaryDirectory() as d, self.assertRaises(C.BuildStop) as e:
            P.pack_tiles(store(some_tiles()), settings=settings(bands=[[389, 399]]), under_forecast=0.35, box=BOX, out_dir=d, log=quiet)
        self.assertEqual(e.exception.code, C.EXIT_USAGE)


@need
class Tiles(unittest.TestCase):
    def test_tiles_that_are_not_the_builds_are_refused(self):
        good = encode(1)
        x0, y0, _, _ = C.box_tiles(BOX, 12)
        for bad, why in (({(12, x0 - 1, y0): good}, 'outside the box'), ({(15, 0, 0): good}, 'zoom'),
                         ({(6, 0, 0): good}, 'zoom'), ({(12, x0, y0): b'not a picture'}, 'not a WebP')):
            with tempfile.TemporaryDirectory() as d, self.assertRaises(C.BuildStop) as e:
                P.pack_tiles(store(bad), settings=settings(), under_forecast=0.35, box=BOX, out_dir=d, log=quiet)
            self.assertIn(why, e.exception.message)

    def test_gold_stops_the_build(self):
        a = tile_picture(3); a[10:20, 10:20, :3] = (200, 160, 40)
        x0, y0, _, _ = C.box_tiles(BOX, 12)
        with tempfile.TemporaryDirectory() as d, self.assertRaises(C.BuildStop) as e:
            P.pack_tiles(store({(12, x0, y0): C.encode_tile(a, FAST_WEBP)}), settings=settings(), under_forecast=0.35,
                         box=BOX, out_dir=d, log=quiet)
        self.assertIn('gold', e.exception.message)

    def test_figures(self):
        fig = P.TileFigures('A')
        a = tile_picture(5, 'part')
        fig.add((12, 1, 1), b'xx', a)
        self.assertEqual(fig.zooms['12'], {'tiles': 1, 'bytes': 2, 'drawn_pixels': int((a[..., 3] > 0).sum())})
        self.assertEqual((fig.gold_px, fig.grey_px), (0, 0))
        dark, light = fig.palette()['extremes']
        full = a[a[..., 3] == 255][:, :3]
        self.assertIn(tuple(dark), {tuple(c) for c in full}); self.assertIn(tuple(light), {tuple(c) for c in full})
        self.assertLessEqual(sum(dark), sum(light))
        b = P.TileFigures('B')
        g = np.zeros((C.TILE, C.TILE, 4), np.uint8); g[..., 3] = 100; g[0, 0, :3] = (1, 2, 3)
        b.add((12, 1, 1), b'x', g)
        self.assertEqual(b.grey_px, 1)

    def test_tiles_from_work_skip_part_files(self):
        with tempfile.TemporaryDirectory() as d:
            write_work(d, {(12, 1, 2): b'a', (13, 3, 4): b'b'})
            with open(os.path.join(d, 'tiles', '12', '1', '5.webp.part'), 'wb') as f: f.write(b'x')
            t = P.tiles_from_work(d)
            self.assertEqual(sorted(t.keys()), [(12, 1, 2), (13, 3, 4)])
            self.assertEqual(t.read((13, 3, 4)), b'b')


@need
class Figures(unittest.TestCase):
    """build.json's figures are measured or null, never a guess or a bound shown as the figure."""

    def fin(self, *infos):
        return [{'step': 'finalise', 'unit': f'fine/13-{i}-1', 'info': inf} for i, inf in enumerate(infos)]

    def test_windows_agree(self):
        prep = lambda *a: [{'step': 'prep', 'unit': f'fine/11-{i}-1', 'info': {} if v is None else {'windows_agree': v}}
                           for i, v in enumerate(a)]
        self.assertEqual(P.windows_agree(prep('passed', 'failed')), 'failed')
        self.assertEqual(P.windows_agree(prep('passed', 'not run')), 'not run')
        self.assertEqual(P.windows_agree(prep('failed', 'passed')), 'failed')
        self.assertEqual(P.windows_agree(prep('passed', 'passed', None)), 'passed')
        self.assertEqual(P.windows_agree(prep(None)), 'not run')
        self.assertEqual(P.windows_agree([]), 'not run')

    def test_the_shade_clip_share(self):
        # From the pixel counts: exact.
        self.assertEqual(P.clip_share(self.fin({'clip_px': 3, 'core_px': 100}, {'clip_px': 0, 'core_px': 300})), 3 / 400)
        # Shares with the pixels each is of: their weighted mean.
        self.assertAlmostEqual(P.clip_share(self.fin({'shade_clip_share': 0.3, 'core_px': 100},
                                                     {'shade_clip_share': 0.0001, 'core_px': 900})), (30 + 0.09) / 1000)
        # Shares with no pixel counts: null, never the largest block's share.
        self.assertIsNone(P.clip_share(self.fin({'shade_clip_share': 0.3}, {'shade_clip_share': 0.0001})))
        self.assertIsNone(P.clip_share(self.fin({'clip_px': 3, 'core_px': 100}, {})))
        self.assertIsNone(P.clip_share([]))
        with tempfile.TemporaryDirectory() as d:
            ctx = make_ctx(d)
            b = P.provenance(ctx, self.fin({'shade_clip_share': 0.3}, {'shade_clip_share': 0.0001}), P.TileFigures('A'), [],
                             C.manifest_settings(ctx.cfg))
            self.assertIsNone(b['shade_clip_share'])

    def test_seams(self):
        gates = {'seam_p999_de': None, 'seam_max_de': None}
        f = lambda p, m: {'p999': p, 'max': m, 'px': 10}
        s = P.seam_summary(self.fin({'seams': {'east': f(1.0, 2.0), 'south': f(1.5, 1.8)}}, {'seams': {'east': None, 'south': None}}), gates)
        self.assertEqual((s['blocks'], s['pairs'], s['p999_de_max'], s['max_de']), (2, 2, 1.5, 2.0))
        self.assertIsNone(P.seam_summary(self.fin({'seams': {'east': f(1.0, 2.0)}}, {}), gates))   # one block has none recorded
        self.assertIsNone(P.seam_summary([], gates))

    def test_the_seam_gates_stop_the_build(self):
        f = lambda p, m: {'p999': p, 'max': m, 'px': 10}
        fin = self.fin({'seams': {'east': f(1.5, 2.0), 'south': f(0.4, 0.9)}}, {'seams': {'east': f(0.2, 0.5), 'south': None}})
        # Null gates only record.
        s = P.check_seams(fin, {'seam_p999_de': None, 'seam_max_de': None})
        self.assertEqual((s['p999_de_max'], s['max_de'], s['gate_p999_de']), (1.5, 2.0, None))
        # Over the p99.9 gate: exit 1, naming the setting and the worst pair.
        with self.assertRaises(C.BuildStop) as e: P.check_seams(fin, {'seam_p999_de': 1.0, 'seam_max_de': 3.0})
        self.assertEqual(e.exception.code, C.EXIT_CHECK)
        self.assertIn('gates.seam_p999_de', e.exception.message); self.assertNotIn('gates.seam_max_de 3', e.exception.message)
        self.assertIn('fine/13-0-1 and its east neighbour', e.exception.message)
        # Over the maximum gate alone.
        with self.assertRaises(C.BuildStop) as e: P.check_seams(fin, {'seam_p999_de': None, 'seam_max_de': 1.9})
        self.assertIn('gates.seam_max_de 1.9', e.exception.message)
        # At or under both gates: passes, with the gates recorded.
        s = P.check_seams(fin, {'seam_p999_de': 1.5, 'seam_max_de': 2.0})
        self.assertEqual((s['gate_p999_de'], s['gate_max_de']), (1.5, 2.0))
        # A gate set, but a block that records no seam figures (or none finalised): the check cannot be made, so it stops.
        for bad in (self.fin({'seams': {'east': f(0.1, 0.2)}}, {}), []):
            with self.assertRaises(C.BuildStop) as e: P.check_seams(bad, {'seam_p999_de': 5.0, 'seam_max_de': None})
            self.assertEqual(e.exception.code, C.EXIT_CHECK)
        # Blocks with no wet neighbour east or south: no pair, nothing over a gate.
        self.assertEqual(P.check_seams(self.fin({'seams': {'east': None, 'south': None}}), {'seam_p999_de': 0.1, 'seam_max_de': 0.1})['pairs'], 0)

    def test_alpha_mismatch(self):
        rec = lambda step, v: {'step': step, 'unit': 'x', 'info': {'checks': {'alpha_mismatch_px': v}}}
        self.assertEqual(P.alpha_mismatch([rec('compose', 0), rec('pyramid', 2), {'step': 'prep', 'unit': 'y', 'info': {}}]), 2)
        self.assertIsNone(P.alpha_mismatch([rec('compose', 0), {'step': 'pyramid', 'unit': 'all', 'info': {}}]))


@need
class Step(unittest.TestCase):
    def work_with_records(self, d, tiles, cfg):
        write_work(d, tiles)
        write_inputs(d)
        for lv in C.build_levels(cfg):
            C.write_json(os.path.join(d, C.grid_path(lv)), {'format': 1, 'level': lv, 'water': [[12, 1, 1]], 'windows': [[11, 1, 1]],
                                                            'blocks': [[13, 1, 1], [13, 2, 1]]})
            C.write_json(os.path.join(d, C.scene_path(lv)), {'format': 1, 'level': lv, 'cell_m': 3.7, 'flat_rgb': [0.5, 0.5, 0.5],
                                                             'deepest_m': 30.0, 'l_max_m': 3000.0, 'ring3_px': 900})
        recs = [{'format': 1, 'step': 'prep', 'unit': f'{lv}/11-1-1', 'host': 'a' * 16, 'info': {'halo_px': 256, 'vmhwm_mb': 2100},
                 'outputs': {}, 'key': '0' * 64, 'seconds': 80.0} for lv in C.build_levels(cfg)]
        # finalise and compose info as compose.py (P8) gives it.
        recs += [{'format': 1, 'step': 'finalise', 'unit': f'fine/13-{i}-1', 'host': 'b' * 16, 'outputs': {}, 'key': '0' * 64,
                  'info': {'clip_px': c, 'core_px': n, 'neighbours': [],
                           'seams': {'east': {'p999': 1.0 + i, 'max': 3.0 + i, 'px': 4096}, 'south': None}}, 'seconds': 2.0}
                 for i, (c, n) in enumerate(((1, 100), (9, 300)))]
        recs += [{'format': 1, 'step': 'compose', 'unit': 'fine/11-1-1', 'host': 'b' * 16, 'outputs': {}, 'key': '0' * 64,
                  'info': {'checks': {'gold_px': 0, 'grey_px': 0, 'alpha_mismatch_px': 0}}, 'seconds': 9.0}]
        for r in recs[:2]: C.write_json(os.path.join(d, C.done_path(r['step'], r['unit'])), r)
        C.write_json(os.path.join(d, C.HOSTS_FILE), {'a' * 16: {'id': 'a' * 16, 'cpu': 'test CPU', 'flags_sha256': 'f' * 64}})
        return recs[2:]

    def test_pack_step_writes_the_manifest_and_records(self):
        tiles = some_tiles()
        cfg = C.load_config()
        with tempfile.TemporaryDirectory() as d:
            passed = self.work_with_records(d, tiles, cfg)
            ctx = make_ctx(d)
            r = P.pack(C.step_context(ctx, 'pack'), passed)
            m = read_json(ctx.path(f'{C.OUT_SEAFLOOR}/{C.MANIFEST_NAME}'))
            self.assertEqual(C.validate_manifest(m), [])
            self.assertEqual(m['settings'], C.manifest_settings(cfg))
            self.assertEqual(m['under_forecast'], cfg['under_forecast'])
            self.assertEqual(r['info']['build'], m['build'])
            for p, h in r['outputs'].items():
                self.assertEqual(C.sha256_file(ctx.path(p)), h, p)
            src, bld = read_json(ctx.path(C.OUT_SOURCES)), read_json(ctx.path(C.OUT_BUILD))
            ex_src = read_json(os.path.join(C.EXAMPLES_DIR, 'sources.json'))
            ex_bld = read_json(os.path.join(C.EXAMPLES_DIR, 'build.json'))
            self.assertEqual(sorted(src), sorted(ex_src))
            self.assertEqual(sorted(bld), sorted(set(ex_bld) - {'note'}))
            self.assertEqual(src['files'], m['files']); self.assertEqual(bld['files'], m['files'])
            self.assertEqual(src['licences'], ex_src['licences'])
            self.assertEqual(src['built_from'], '3 BlueTopo tiles')
            self.assertEqual(sum(v['tiles'] for v in src['zooms'].values()), len(tiles))
            self.assertEqual(src['bytes'], sum(f['bytes'] for f in m['files']))
            self.assertEqual(bld['build'], m['build'])
            self.assertEqual(bld['settings'], m['settings'])
            self.assertEqual(bld['config_sha256'], C.config_sha256(cfg))
            self.assertEqual(bld['checks']['gold_px'], 0); self.assertEqual(bld['checks']['read_back'], 'passed')
            self.assertEqual(bld['checks']['alpha_mismatch_px'], 0)
            self.assertEqual(bld['checks']['seams']['p999_de_max'], 2.0); self.assertEqual(bld['checks']['seams']['max_de'], 4.0)
            self.assertEqual((bld['checks']['seams']['blocks'], bld['checks']['seams']['pairs']), (2, 2))
            self.assertEqual(bld['shade_clip_share'], (1 + 9) / (100 + 300))
            self.assertEqual(bld['checks']['windows_agree'], 'not run')
            # No measured peak memory: it differs from run to run, and the same inputs give the same build.json.
            self.assertEqual(bld['prep'], {'halo_px': {lv: 256 for lv in C.build_levels(cfg)}})
            self.assertEqual(bld['hosts'], [{'id': 'a' * 16, 'cpu': 'test CPU', 'flags_sha256': 'f' * 64, 'units': 2},
                                            {'id': 'b' * 16, 'cpu': None, 'flags_sha256': None, 'units': 3}])
            self.assertEqual(bld['scene']['fine']['l_max_m'], 3000.0)
            self.assertEqual(bld['counts']['blocks']['fine'], 2)
            self.assertIsNone(bld['verify'])
            self.assertEqual(bld['palette']['option'], 'A')
            dark, light = bld['palette']['extremes']
            self.assertTrue(dark[2] >= dark[1] >= dark[0] and light[2] >= light[1] >= light[0])
            self.assertIsNone(P.DEPTH_FIGURE.search(json.dumps(m['settings'])))
            # Pack again: the same bytes, also once the runner has recorded the pack unit
            # (verify makes it again with that record in done/).
            again = P.pack_again(C.step_context(ctx, 'pack'), passed)
            self.assertTrue(again['same'], again)
            self.assertIn(C.OUT_BUILD, again['files']); self.assertIn(C.OUT_SOURCES, again['files'])
            self.assertIn(f'{C.OUT_SEAFLOOR}/{C.MANIFEST_NAME}', again['files'])
            C.write_json(ctx.path(C.done_path('pack', 'all')), {'format': 1, 'step': 'pack', 'unit': 'all', 'key': '0' * 64,
                                                                 'outputs': r['outputs'], 'info': r['info'], 'host': 'c' * 16, 'seconds': 5.0})
            self.assertTrue(P.pack_again(C.step_context(ctx, 'pack'), passed)['same'])
            # verify's result goes to run/verify.json with the build it checked; out/build.json
            # stays as pack wrote it (its hash is in pack's record).
            P.record_verify(ctx, {'pack': {'result': 'same'}, 'passed': True})
            self.assertEqual(read_json(ctx.path(C.VERIFY_FILE))['build'], m['build'])
            self.assertEqual(C.sha256_file(ctx.path(C.OUT_BUILD)), r['outputs'][C.OUT_BUILD])
            self.assertEqual(P.verify_result(d, m['build']), {'pack': {'result': 'same'}, 'passed': True})
            self.assertIsNone(P.verify_result(d, '0' * 16))
            self.assertTrue(P.pack_again(C.step_context(ctx, 'pack'), passed)['same'])
            # A tile changed since the pack: not the same.
            t = sorted(tiles)[-1]
            C.write_bytes(os.path.join(d, C.tile_path(*t)), encode(997))
            again = P.pack_again(C.step_context(ctx, 'pack'), passed)
            self.assertFalse(again['same']); self.assertTrue(again['why'])

    def test_a_new_pack_removes_the_files_the_old_one_listed(self):
        tiles = some_tiles()
        with tempfile.TemporaryDirectory() as d:
            self.work_with_records(d, tiles, C.load_config())
            ctx = make_ctx(d)
            P.pack(ctx)
            first = read_json(ctx.path(f'{C.OUT_SEAFLOOR}/{C.MANIFEST_NAME}'))
            t = sorted(tiles)[-1]
            C.write_bytes(os.path.join(d, C.tile_path(*t)), encode(999))
            P.pack(ctx)
            second = read_json(ctx.path(f'{C.OUT_SEAFLOOR}/{C.MANIFEST_NAME}'))
            self.assertNotEqual(first['build'], second['build'])
            listed = {f['name'] for f in second['files']} | {C.MANIFEST_NAME}
            self.assertEqual(set(os.listdir(ctx.path(C.OUT_SEAFLOOR))), listed)
            # The top file did not change, so it kept its name.
            self.assertEqual(first['files'][0]['name'], second['files'][0]['name'])

    def test_publish(self):
        tiles = some_tiles()
        with tempfile.TemporaryDirectory() as d:
            work, repo = os.path.join(d, 'work'), os.path.join(d, 'repo')
            self.work_with_records(work, tiles, C.load_config())
            ctx = make_ctx(work, repo=repo)
            P.pack(ctx)
            P.publish(ctx)
            site = os.path.join(repo, 'site', 'map', 'seafloor')
            m = read_json(os.path.join(site, C.MANIFEST_NAME))
            self.assertEqual(m, read_json(ctx.path(f'{C.OUT_SEAFLOOR}/{C.MANIFEST_NAME}')))
            for f in m['files']: self.assertEqual(C.sha256_file(os.path.join(site, f['name'])), f['sha256'])
            bld = os.path.join(repo, 'tools', 'relief', 'build.json')
            self.assertEqual(read_json(bld)['build'], m['build'])
            self.assertEqual(read_json(os.path.join(repo, 'tools', 'relief', 'sources.json'))['files'], m['files'])
            # Not verified yet: verify is null, and the file is pack's own.
            self.assertIsNone(read_json(bld)['verify'])
            self.assertEqual(read_bytes(bld), read_bytes(ctx.path(C.OUT_BUILD)))
            # Verified: publish records verify's result for this build.
            P.record_verify(ctx, {'passed': True, 'pack': {'result': 'same'}})
            r = P.publish(ctx)
            self.assertEqual(read_json(bld)['verify'], {'passed': True, 'pack': {'result': 'same'}})
            self.assertTrue(r['info']['verify'])
            self.assertEqual({k: v for k, v in read_json(bld).items() if k != 'verify'},
                             {k: v for k, v in read_json(ctx.path(C.OUT_BUILD)).items() if k != 'verify'})
            # A rebuild: new files in, the old manifest's other files out; the old build's verify is not this one's.
            C.write_bytes(os.path.join(work, C.tile_path(*sorted(tiles)[-1])), encode(998))
            P.pack(ctx); P.publish(ctx)
            m2 = read_json(os.path.join(site, C.MANIFEST_NAME))
            self.assertEqual(set(os.listdir(site)), {f['name'] for f in m2['files']} | {C.MANIFEST_NAME})
            self.assertNotEqual(m2['build'], m['build'])
            self.assertIsNone(read_json(bld)['verify'])
            # A result that does not say which build it checked is no build's.
            C.write_json(ctx.path(C.VERIFY_FILE), {'format': 1, 'passed': True})
            P.publish(ctx)
            self.assertIsNone(read_json(bld)['verify'])
            # A pilot is never published.
            C.write_json(os.path.join(work, 'run', 'pilot.json'), {'box': BOX})
            with self.assertRaises(C.BuildStop) as e: P.publish(ctx)
            self.assertIn('pilot', e.exception.message)

    def test_shards_join_to_the_same_files_as_one_pack(self):
        tiles = some_tiles()
        cfg = C.load_config()
        cfg['pack']['bands'] = [[388, 393], [394, 396], [397, 399]]
        with tempfile.TemporaryDirectory() as d:
            whole = os.path.join(d, 'whole')
            self.work_with_records(whole, tiles, cfg)
            P.pack(make_ctx(whole, cfg=cfg))
            shards = []
            for i, rows in enumerate(((388, 396), (397, 399))):
                w = os.path.join(d, f's{i}')
                self.work_with_records(w, tiles, cfg)
                r = P.pack(make_ctx(w, cfg=cfg, rows=rows))
                self.assertIn('shard', r['info'])
                self.assertFalse(os.path.exists(os.path.join(w, C.OUT_SEAFLOOR, C.MANIFEST_NAME)))
                shards.append(os.path.join(w, C.OUT_SEAFLOOR))
                with self.assertRaises(C.BuildStop): P.publish(make_ctx(w, cfg=cfg))
            with self.assertRaises(C.BuildStop):   # a shard must hold whole bands
                P.pack(make_ctx(os.path.join(d, 's0'), cfg=cfg, rows=(388, 395)))
            j = os.path.join(d, 'join')
            self.work_with_records(j, {t: b for t, b in tiles.items() if t[0] <= 11}, cfg)
            P.join(make_ctx(j, cfg=cfg), shards)
            a, b = os.path.join(whole, C.OUT_SEAFLOOR), os.path.join(j, C.OUT_SEAFLOOR)
            self.assertEqual(sorted(os.listdir(a)), sorted(os.listdir(b)))
            for fn in os.listdir(a): self.assertEqual(read_bytes(os.path.join(a, fn)), read_bytes(os.path.join(b, fn)), fn)
            sa, sb = read_json(os.path.join(whole, C.OUT_SOURCES)), read_json(os.path.join(j, C.OUT_SOURCES))
            self.assertEqual(sa, sb)
            with self.assertRaises(C.BuildStop):   # a band missing
                P.join(make_ctx(j, cfg=cfg), shards[:1])

    def test_seams_over_the_gate_stop_pack_and_join_before_any_file(self):
        tiles = some_tiles()
        cfg = C.load_config()
        cfg['pack']['bands'] = [[388, 393], [394, 396], [397, 399]]
        over = copy.deepcopy(cfg); over['gates'].update(seam_p999_de=1.5, seam_max_de=10.0)   # the records' worst p99.9 is 2.0
        with tempfile.TemporaryDirectory() as d:
            w = os.path.join(d, 'whole')
            passed = self.work_with_records(w, tiles, over)
            with self.assertRaises(C.BuildStop) as e: P.pack(C.step_context(make_ctx(w, cfg=over), 'pack'), passed)
            self.assertEqual(e.exception.code, C.EXIT_CHECK)
            self.assertIn('fine/13-1-1 and its east neighbour', e.exception.message)
            self.assertFalse(os.path.exists(os.path.join(w, 'out')), 'nothing written')
            # The same gates, set where the figures pass: packed, the gates recorded.
            ok = copy.deepcopy(cfg); ok['gates'].update(seam_p999_de=2.0, seam_max_de=4.0)
            P.pack(C.step_context(make_ctx(w, cfg=ok), 'pack'), passed)
            self.assertEqual(read_json(os.path.join(w, C.OUT_BUILD))['checks']['seams']['gate_p999_de'], 2.0)
            # A shard is not stopped (its seams are checked at the join); the join is.
            shards = []
            for i, rows in enumerate(((388, 396), (397, 399))):
                s = os.path.join(d, f's{i}')
                P.pack(C.step_context(make_ctx(s, cfg=over, rows=rows), 'pack'), self.work_with_records(s, tiles, over))
                shards.append(os.path.join(s, C.OUT_SEAFLOOR))
            j = os.path.join(d, 'join')
            self.work_with_records(j, {t: b for t, b in tiles.items() if t[0] <= 11}, over)
            with self.assertRaises(C.BuildStop) as e: P.join(make_ctx(j, cfg=over), shards)
            self.assertEqual(e.exception.code, C.EXIT_CHECK)
            self.assertIn('seams', e.exception.message)
            self.assertEqual(os.listdir(os.path.join(j, C.OUT_SEAFLOOR)), [], 'no archive written')

    def test_a_shard_from_another_lock_code_or_licence_tally_is_not_joined(self):
        tiles = some_tiles()
        cfg = C.load_config()
        cfg['pack']['bands'] = [[388, 393], [394, 396], [397, 399]]
        with tempfile.TemporaryDirectory() as d:
            shards = []
            for i, rows in enumerate(((388, 396), (397, 399))):
                s = os.path.join(d, f's{i}')
                C.write_json(os.path.join(s, C.done_path('licence', 'all')), {'format': 1, 'step': 'licence', 'unit': 'all', 'key': '0' * 64,
                                                                             'outputs': {C.LICENCES_FILE: '1' * 64}, 'info': {}, 'host': 'a' * 16})
                P.pack(C.step_context(make_ctx(s, cfg=cfg, rows=rows), 'pack'), self.work_with_records(s, tiles, cfg))
                shards.append(os.path.join(s, C.OUT_SEAFLOOR))
                sh = read_json(os.path.join(shards[-1], 'shard.json'))
                self.assertEqual(sh['lock_sha256'], C.sha256_file(C.LOCK_PATH))
                self.assertEqual(sh['code'], P.code_sha256s(make_ctx(s)))
            j = os.path.join(d, 'join')
            self.work_with_records(j, {t: b for t, b in tiles.items() if t[0] <= 11}, cfg)
            C.write_json(os.path.join(j, C.done_path('licence', 'all')), {'format': 1, 'step': 'licence', 'unit': 'all', 'key': '0' * 64,
                                                                         'outputs': {C.LICENCES_FILE: '1' * 64}, 'info': {}, 'host': 'a' * 16})
            sj = os.path.join(shards[1], 'shard.json')
            good = read_json(sj)
            lic = next(r for r in good['records'] if r['step'] == 'licence')
            for what, change in (('inputs (lock)', lambda r: r.update(lock_sha256='2' * 64)),
                                 ('code', lambda r: r['code'].update({'tools/relief/render_block.py': '3' * 64})),
                                 ('licence tally', lambda r: next(x for x in r['records'] if x['step'] == 'licence')['outputs'].update({C.LICENCES_FILE: '4' * 64})),
                                 ('inputs (lock)', lambda r: r.pop('lock_sha256'))):
                bad = copy.deepcopy(good); change(bad); C.write_json(sj, bad)
                with self.assertRaises(C.BuildStop) as e: P.join(make_ctx(j, cfg=cfg), shards)
                self.assertEqual(e.exception.code, C.EXIT_CHECK, what)
                self.assertIn(f'other {what}', e.exception.message)
                self.assertFalse(os.path.exists(os.path.join(j, C.OUT_SEAFLOOR, C.MANIFEST_NAME)), what)
            self.assertEqual(lic['outputs'], {C.LICENCES_FILE: '1' * 64})
            C.write_json(sj, good)
            P.join(make_ctx(j, cfg=cfg), shards)   # the same lock, code and tally: joined
            self.assertTrue(os.path.exists(os.path.join(j, C.OUT_SEAFLOOR, C.MANIFEST_NAME)))

    def test_a_joined_build_json_names_every_machine_and_the_fine_scene(self):
        """The join folder renders the low level only, and its run/hosts.json knows
        only its own machine. Each shard.json carries its machines (shaped as
        build.json's hosts) and its level's scene summary, and the join puts them
        in build.json: every machine with its processor, and scene.fine not null.
        A machine that did units in a shard but never rendered there is not in
        that shard's run/hosts.json (the runner notes a machine before it renders):
        its processor comes from a shard that knows it, whichever shard is first."""
        tiles = some_tiles()
        cfg = C.load_config()
        cfg['pack']['bands'] = [[388, 393], [394, 396], [397, 399]]
        fp = lambda cpu, f: {'cpu': cpu, 'flags_sha256': f * 64, 'machine': 'x86_64', 'probe': 'not needed'}
        host = lambda h, cpu, f, n: {'id': h * 16, 'cpu': cpu, 'flags_sha256': f * 64, 'units': n}
        fine = {'cell_m': 3.7, 'deepest_m': 30.0, 'flat_rgb': [0.5, 0.5, 0.5], 'l_max_m': 3000.0, 'ring3_px': 900}
        with tempfile.TemporaryDirectory() as d:
            shards = []
            for i, rows in enumerate(((388, 396), (397, 399))):
                w = os.path.join(d, f's{i}')
                passed = self.work_with_records(w, tiles, cfg)
                os.remove(os.path.join(w, C.scene_path('low')))   # a shard renders the fine level only
                # Machine b did units in both shards but rendered in the second only: the first does not know its processor.
                known = {'a' * 16: fp('test CPU', 'f'), **({'b' * 16: fp('shard CPU', 'e')} if i else {})}
                C.write_json(os.path.join(w, C.HOSTS_FILE), {'format': 1, 'hosts': known, 'host_change': []})
                P.pack(C.step_context(make_ctx(w, cfg=cfg, rows=rows), 'pack'), passed)
                sh = read_json(os.path.join(w, C.OUT_SEAFLOOR, 'shard.json'))
                b = host('b', 'shard CPU', 'e', 3) if i else {'id': 'b' * 16, 'cpu': None, 'flags_sha256': None, 'units': 3}
                self.assertEqual(sh.get('hosts'), [host('a', 'test CPU', 'f', 2), b])
                self.assertEqual(sh.get('scene'), {'fine': fine})
                shards.append(os.path.join(w, C.OUT_SEAFLOOR))
            j = os.path.join(d, 'join')
            self.work_with_records(j, {t: b for t, b in tiles.items() if t[0] <= 11}, cfg)
            os.remove(os.path.join(j, C.scene_path('fine')))   # the join folder renders the low level only, ...
            C.write_json(os.path.join(j, C.HOSTS_FILE), {'format': 1, 'hosts': {'c' * 16: fp('join CPU', 'd')}, 'host_change': []})
            C.write_json(os.path.join(j, C.done_path('pyramid', 'all')), {   # ... on a machine of its own
                'format': 1, 'step': 'pyramid', 'unit': 'all', 'host': 'c' * 16, 'key': '0' * 64, 'outputs': {},
                'info': {'checks': {'alpha_mismatch_px': 0}}, 'seconds': 1.0})
            jctx = make_ctx(j, cfg=cfg)
            P.join(jctx, shards)
            bld = read_json(jctx.path(C.OUT_BUILD))
            self.assertEqual(bld['hosts'], [host('a', 'test CPU', 'f', 2), host('b', 'shard CPU', 'e', 3), host('c', 'join CPU', 'd', 1)])
            self.assertEqual(bld['scene']['fine'], {**fine, 'blocks_past_ring2': None})
            self.assertEqual(bld['scene']['low']['l_max_m'], 3000.0)
            self.assertEqual(sorted(bld), sorted(set(read_json(os.path.join(C.EXAMPLES_DIR, 'build.json'))) - {'note'}), 'the same keys')
            self.assertTrue(P.pack_again(jctx)['same'], 'joined again: the same build.json')
            # Publish writes them into tools/relief/build.json.
            repo = os.path.join(d, 'repo')
            P.publish(make_ctx(j, cfg=cfg, repo=repo))
            pub = read_json(os.path.join(repo, 'tools', 'relief', 'build.json'))
            self.assertEqual((pub['hosts'], pub['scene']), (bld['hosts'], bld['scene']))
            # The shards named in the other order: the same build.json.
            first = read_bytes(jctx.path(C.OUT_BUILD))
            P.join(jctx, shards[::-1])
            self.assertEqual(read_bytes(jctx.path(C.OUT_BUILD)), first)
            # Shards that give the fine scene differently: no figure is chosen between them.
            sj = os.path.join(shards[1], 'shard.json')
            rec = read_json(sj); rec['scene']['fine']['l_max_m'] = 2999.0; C.write_json(sj, rec)
            P.join(jctx, shards)
            self.assertIsNone(read_json(jctx.path(C.OUT_BUILD))['scene']['fine'])

    def test_a_scene_another_build_left_in_a_shard_folder_is_not_in_its_shard_json(self):
        """A shard builds the fine level only (C.SHARD_LEVELS): a scene/low.json an
        earlier pilot or whole build left in its folder is not carried. verify packs
        the shard again in a scratch folder that holds only what the shard's own
        units made, so the shard.json made there must be the same."""
        tiles = some_tiles()
        cfg = C.load_config()
        cfg['pack']['bands'] = [[388, 393], [394, 396], [397, 399]]
        with tempfile.TemporaryDirectory() as d:
            w = os.path.join(d, 'shard')
            passed = self.work_with_records(w, tiles, cfg)   # scene/fine.json, and scene/low.json as another build left it
            ctx = make_ctx(w, cfg=cfg, rows=(388, 396))
            P.pack(C.step_context(ctx, 'pack'), passed)
            sj = os.path.join(w, C.OUT_SEAFLOOR, 'shard.json')
            first = read_bytes(sj)
            self.assertEqual(sorted(read_json(sj)['scene']), ['fine'])
            os.remove(os.path.join(w, C.scene_path('low')))   # as the scratch folder of verify's pack has it
            P.pack(C.step_context(ctx, 'pack'), passed)
            self.assertEqual(read_bytes(sj), first, 'packed again without it: the same shard.json')

    def test_a_fine_scene_left_in_the_join_folder_is_not_the_joined_builds(self):
        """The join folder builds the low level only: build.json's fine scene is the
        shards', even when a scene/fine.json an earlier pilot left there says
        otherwise. verify joins again in a scratch folder that holds only what the
        top file's units made (no scene/fine.json): the same build.json."""
        tiles = some_tiles()
        cfg = C.load_config()
        cfg['pack']['bands'] = [[388, 393], [394, 396], [397, 399]]
        with tempfile.TemporaryDirectory() as d:
            shards = []
            for i, rows in enumerate(((388, 396), (397, 399))):
                w = os.path.join(d, f's{i}')
                P.pack(C.step_context(make_ctx(w, cfg=cfg, rows=rows), 'pack'), self.work_with_records(w, tiles, cfg))
                shards.append(os.path.join(w, C.OUT_SEAFLOOR))
            j = os.path.join(d, 'join')
            self.work_with_records(j, {t: b for t, b in tiles.items() if t[0] <= 11}, cfg)
            stale = read_json(os.path.join(j, C.scene_path('fine'))); stale['l_max_m'] = 1234.0
            C.write_json(os.path.join(j, C.scene_path('fine')), stale)
            jctx = make_ctx(j, cfg=cfg)
            P.join(jctx, shards)
            first = read_bytes(jctx.path(C.OUT_BUILD))
            self.assertEqual(json.loads(first)['scene']['fine']['l_max_m'], 3000.0, 'the shards\' fine scene')
            self.assertEqual(json.loads(first)['scene']['low']['l_max_m'], 3000.0, 'the join folder\'s own low scene')
            os.remove(os.path.join(j, C.scene_path('fine')))   # as verify's scratch folder has it
            P.join(jctx, shards)
            self.assertEqual(read_bytes(jctx.path(C.OUT_BUILD)), first, 'joined again without it: the same build.json')

    def test_a_host_change_accepted_in_a_shard_is_in_the_joined_build_json(self):
        """A machine accepted with --accept-host-change is recorded in the
        run/hosts.json of the folder it rendered in. A shard's shard.json carries
        that list (`host_change`), and the joined build.json holds the join
        folder's and every shard's, each once, in the same order whatever the
        order the shards are named in."""
        tiles = some_tiles()
        cfg = C.load_config()
        cfg['pack']['bands'] = [[388, 393], [394, 396], [397, 399]]
        fp = lambda cpu, f, probe: {'cpu': cpu, 'flags_sha256': f * 64, 'machine': 'x86_64', 'probe': probe}
        change = lambda h, unit: {'id': h * 16, 'cpu': f'{h} CPU', 'against': ['a' * 16], 'probe_units': [unit], 'differing': [unit]}
        in_shard, in_join = change('b', 'fine/13-1-1'), change('c', 'low/10-1-1')
        with tempfile.TemporaryDirectory() as d:
            shards, passed = [], []
            for i, rows in enumerate(((388, 396), (397, 399))):
                w = os.path.join(d, f's{i}')
                passed.append(self.work_with_records(w, tiles, cfg))
                C.write_json(os.path.join(w, C.HOSTS_FILE), {
                    'format': 1, 'hosts': {'a' * 16: fp('a CPU', 'f', 'first machine'), 'b' * 16: fp('b CPU', 'e', 'accepted')},
                    'host_change': [in_shard] if i == 0 else []})
                P.pack(C.step_context(make_ctx(w, cfg=cfg, rows=rows), 'pack'), passed[i])
                self.assertEqual(read_json(os.path.join(w, C.OUT_SEAFLOOR, 'shard.json')).get('host_change'), [in_shard] if i == 0 else [])
                shards.append(os.path.join(w, C.OUT_SEAFLOOR))
            j = os.path.join(d, 'join')
            self.work_with_records(j, {t: b for t, b in tiles.items() if t[0] <= 11}, cfg)
            C.write_json(os.path.join(j, C.HOSTS_FILE), {'format': 1, 'hosts': {'c' * 16: fp('c CPU', 'd', 'accepted')},
                                                         'host_change': [in_join]})
            jctx = make_ctx(j, cfg=cfg)
            P.join(jctx, shards)
            first = read_bytes(jctx.path(C.OUT_BUILD))
            self.assertEqual(json.loads(first).get('host_change'), sorted([in_shard, in_join], key=C.canonical_json))
            self.assertTrue(P.pack_again(jctx)['same'], 'joined again: the same build.json')
            P.join(jctx, shards[::-1])
            self.assertEqual(read_bytes(jctx.path(C.OUT_BUILD)), first, 'the shards named in the other order: the same build.json')
            # With no machine accepted anywhere, build.json has no host_change, as a whole build's.
            for w in [j, os.path.join(d, 's0'), os.path.join(d, 's1')]:
                rec = read_json(os.path.join(w, C.HOSTS_FILE)); rec['host_change'] = []; C.write_json(os.path.join(w, C.HOSTS_FILE), rec)
            for i, rows in enumerate(((388, 396), (397, 399))):
                P.pack(C.step_context(make_ctx(os.path.join(d, f's{i}'), cfg=cfg, rows=rows), 'pack'), passed[i])
            P.join(jctx, shards)
            self.assertNotIn('host_change', read_json(jctx.path(C.OUT_BUILD)))

    def test_pack_again_holds_for_a_shard_and_a_joined_build(self):
        """verify packs again: a shard (its shard.json carries the records) and a
        joined build (its bands came from the shards) must come out the same."""
        tiles = some_tiles()
        cfg = C.load_config()
        cfg['pack']['bands'] = [[388, 393], [394, 396], [397, 399]]
        with tempfile.TemporaryDirectory() as d:
            shards = []
            for i, rows in enumerate(((388, 396), (397, 399))):
                w = os.path.join(d, f's{i}')
                passed = self.work_with_records(w, tiles, cfg)
                ctx = make_ctx(w, cfg=cfg, rows=rows)
                r = P.pack(C.step_context(ctx, 'pack'), passed)
                self.assertTrue(read_json(os.path.join(w, C.OUT_SEAFLOOR, 'shard.json'))['records'])
                again = P.pack_again(C.step_context(ctx, 'pack'), passed)
                self.assertTrue(again['same'], again)
                self.assertIn(f'{C.OUT_SEAFLOOR}/shard.json', again['files'])
                # The runner records the pack unit; packing again after that still matches.
                C.write_json(os.path.join(w, C.done_path('pack', 'all')), {'format': 1, 'step': 'pack', 'unit': 'all', 'key': '0' * 64,
                                                                           'outputs': r['outputs'], 'info': r['info'], 'host': 'c' * 16, 'seconds': 1.0})
                self.assertTrue(P.pack_again(C.step_context(ctx, 'pack'), passed)['same'])
                shards.append(os.path.join(w, C.OUT_SEAFLOOR))
            # Joining into a shard's own work folder would delete its shard.json: refused, nothing changed.
            before = sorted(os.listdir(shards[0]))
            with self.assertRaises(C.BuildStop) as e: P.join(make_ctx(os.path.join(d, 's0'), cfg=cfg), shards)
            self.assertIn('folder of its own', e.exception.message)
            self.assertEqual(sorted(os.listdir(shards[0])), before)
            j = os.path.join(d, 'join')
            self.work_with_records(j, {t: b for t, b in tiles.items() if t[0] <= 11}, cfg)
            jctx = make_ctx(j, cfg=cfg)
            P.join(jctx, shards)
            jr = read_json(jctx.path(P.JOIN_FILE))
            self.assertEqual([s['dir'] for s in jr['shards']], [os.path.abspath(s) for s in shards])
            self.assertEqual(jr['build'], read_json(jctx.path(f'{C.OUT_SEAFLOOR}/{C.MANIFEST_NAME}'))['build'])
            again = P.pack_again(jctx)
            self.assertTrue(again['same'], again)
            self.assertEqual(len([k for k in again['files'] if k.endswith('.pmtiles')]), 4)
            # A pack here would replace the joined bands with this folder's empty ones: refused.
            with self.assertRaises(C.BuildStop) as e: P.pack(jctx)
            self.assertIn('join', e.exception.message)
            # The joined build publishes.
            repo = os.path.join(d, 'repo')
            P.publish(make_ctx(j, cfg=cfg, repo=repo))
            self.assertTrue(os.path.exists(os.path.join(repo, 'site', 'map', 'seafloor', C.MANIFEST_NAME)))
            # A shard that changed after the join: pack again says so.
            sj = os.path.join(shards[1], 'shard.json')
            rec = read_json(sj); rec['records'] = rec['records'][:1]; C.write_json(sj, rec)
            again = P.pack_again(jctx)
            self.assertFalse(again['same']); self.assertIn('not the one the build was joined from', again['why'][0])
            self.assertIn('rows [397, 399]', again['why'][0])
            self.assertNotIn(d, again['why'][0], 'no path of this computer in a result')
            os.remove(sj)
            self.assertIn('missing', P.pack_again(jctx)['why'][0])


@need
class Fixtures(unittest.TestCase):
    def test_view_tiles(self):
        t = P.view_tiles(-75.94, 38.17, 14.0)
        x, y = C.lonlat_to_tile(-75.94, 38.17, 14)
        self.assertIn((14, int(x), int(y)), t)
        self.assertEqual({z for z, _, _ in t}, {13, 14})
        # Map zoom 9 asks for z10 tiles (round(9 + 1)); z9 shows while they load.
        self.assertEqual({z for z, _, _ in P.view_tiles(-76.42, 38.62, 9.0)}, {9, 10})
        self.assertEqual({z for z, _, _ in P.view_tiles(-76.385, 38.99, 12.5)}, {13, 14})
        # The screen at margin 1: a 390 x 844 CSS px phone at map zoom 13 shows z14 tiles drawn
        # 256 px wide, so about 1.5 x 3.3 of them: 2 to 3 columns and 4 to 5 rows.
        s = {(x, y) for z, x, y in P.view_tiles(-76.38, 38.45, 13.0, margin=1.0) if z == 14}
        self.assertIn(len({x for x, _ in s}), (2, 3)); self.assertIn(len({y for _, y in s}), (4, 5))
        self.assertLess(len(t), 40)
        self.assertEqual(len(P.view_tiles(-75.94, 38.17, 14.0, steps=(-0.5, 0, 0.5))) > len(t), True)

    def test_the_stub_palette_is_blue_and_never_gold(self):
        pal = P.stub_palette(C.load_config()['colour'])
        self.assertEqual(pal[0, 3], 0); self.assertTrue((pal[241:, 3] == 0).all()); self.assertTrue((pal[1:241, 3] == 255).all())
        for q in range(1, 241):
            r, g, b, _ = (int(v) for v in pal[q])
            self.assertTrue(b >= g >= r, (q, r, g, b))
        # At each stop (code = metres x 4) the colour is the stop's own, within one level.
        colour = C.load_config()['colour']
        for m, hx in zip(colour['ramp_m'][1:] + [60], colour['ramp_hex'][1:] + colour['ramp_hex'][-1:]):
            want = [int(hx[i:i + 2], 16) for i in (1, 3, 5)]
            got = [int(v) for v in pal[int(m * 4)][:3]]
            self.assertTrue(all(abs(a - b) <= 1 for a, b in zip(got, want)), (m, got, want))

    def source_build(self, d):
        """A build's folder with tiles around every fixture view (flat colours, so it is quick)."""
        cfg = C.load_config()
        pics = [encode(1), encode(2), encode(3, 'part')]
        st = P.Tiles()
        for t in sorted(P.fixture_selection(BOX)):
            x0, y0, x1, y1 = C.box_tiles(BOX, t[0])
            if x0 <= t[1] < x1 and y0 <= t[2] < y1: st.add(t, pics[(t[1] + t[2]) % 3])
        src = os.path.join(d, 'src')
        P.pack_tiles(st, settings=C.manifest_settings(cfg), under_forecast=0.35, box=BOX, out_dir=src, log=quiet)
        return src, st

    def test_a_fixture_cut(self):
        with tempfile.TemporaryDirectory() as d:
            src, st = self.source_build(d)
            out = os.path.join(d, 'fx')
            P.cut_fixture(src, out, log=quiet)
            m = read_json(os.path.join(out, C.MANIFEST_NAME))
            self.assertEqual(C.validate_manifest(m), [])
            left = P.gap_tile()
            self.assertEqual(m['fixture']['kind'], 'cut'); self.assertEqual(m['fixture']['left_out'], list(left))
            self.assertIn(left, st)
            s = P.check_folder(out, log=quiet)   # also checks the tile left out is not there
            self.assertEqual(s['tiles'], len(st) - 1)
            total = sum(os.path.getsize(os.path.join(out, f)) for f in os.listdir(out) if f != 'README.md')
            self.assertLessEqual(total, P.FIXTURE_CAP_BYTES)
            srcm = read_json(os.path.join(src, C.MANIFEST_NAME))
            self.assertEqual([f['rows'] for f in m['files']], [f['rows'] for f in srcm['files']])
            readme = read_bytes(os.path.join(out, 'README.md')).decode()
            rows = re.findall(r'^\| `([^`]+)` \| `([0-9a-f]{64})` \|$', readme, re.M)
            self.assertEqual(sorted(h for _, h in rows), sorted(f['sha256'] for f in srcm['files']))
            self.assertIn('/'.join(map(str, left)), readme)
            self.assertIn(srcm['build'], readme)
            # No local path of this machine in what may be committed.
            for text in (readme, json.dumps(m)):
                self.assertNotIn(d, text); self.assertNotIn(os.path.expanduser('~'), text)
            self.assertTrue(all(p.startswith('<outside the repository>/') for p, _ in rows), rows)
            # A cut from a work folder's staged build names it as such.
            work_out = os.path.join(d, 'work', C.OUT_SEAFLOOR)
            os.makedirs(os.path.dirname(work_out)); os.rename(src, work_out)
            P.cut_fixture(work_out, os.path.join(d, 'fx5'), log=quiet)
            m5 = read_json(os.path.join(d, 'fx5', C.MANIFEST_NAME))
            readme5 = read_bytes(os.path.join(d, 'fx5', 'README.md')).decode()
            self.assertEqual(m5['fixture']['from'], f'build {srcm["build"]} (<work>/out/seafloor)')
            self.assertTrue(all(p.startswith('<work>/out/seafloor/') for p, _ in re.findall(r'^\| `([^`]+)` \| `([0-9a-f]{64})` \|$', readme5, re.M)))
            self.assertIn('cut it again from there', readme5)
            self.assertNotIn(d, readme5); self.assertNotIn(d, json.dumps(m5))
            os.rename(work_out, src)
            self.assertEqual(P._label(os.path.join(C.REPO, 'site', 'map', 'seafloor')), 'site/map/seafloor')
            # The tile left out must be one the build made.
            with self.assertRaises(C.BuildStop): P.cut_fixture(src, os.path.join(d, 'fx2'), left_out=(14, 1, 1), log=quiet)
            # The cap stops a fixture that grows too big.
            with mock.patch.object(P, 'FIXTURE_CAP_BYTES', 1000), self.assertRaises(C.BuildStop):
                P.cut_fixture(src, os.path.join(d, 'fx3'), log=quiet)
            # A fixture is never published, nor cut again from.
            with self.assertRaises(C.BuildStop): P.cut_fixture(out, os.path.join(d, 'fx4'), log=quiet)

    def test_the_cap_holds_the_cut_of_the_built_files(self):
        """The first 25 Dec 2026 build's cut (65d70d7183b579ea, never committed)
        measured 3,114,412 bytes, the published build's (ccec4552e7b8470c)
        2,941,681 (tools/relief/README.md, section 7): the cap is above both, and
        the browser suite's check of a fixture (tests/seafloor-files.test.mjs)
        states the same cap."""
        self.assertGreater(P.FIXTURE_CAP_BYTES, 3_114_412)
        js = read_bytes(os.path.join(C.REPO, 'tests', 'seafloor-files.test.mjs')).decode()
        self.assertEqual(float(re.search(r'\bFIXTURE_CAP = ([0-9.e]+)', js).group(1)), P.FIXTURE_CAP_BYTES)


def sized_tiles(positions, target):
    """Distinct WebP tiles (no two the same, so the Writer stores each) of about
    target[z] bytes each: blue noise whose strength is found for each zoom."""
    def pic(seed, amp):
        rng = np.random.default_rng(seed)
        n = np.repeat(np.repeat(rng.integers(-amp, amp + 1, size=(C.TILE // 2, C.TILE // 2)), 2, 0), 2, 1)
        a = np.empty((C.TILE, C.TILE, 4), np.uint8)
        a[..., 0] = 30 + n // 3; a[..., 1] = 90 + n // 2; a[..., 2] = 170 + n; a[..., 3] = 255
        return a
    amps = {}
    for z in sorted({t[0] for t in positions}):
        lo, hi = 1, 60
        while lo < hi:   # the smallest strength that reaches the target
            mid = (lo + hi) // 2
            if len(C.encode_tile(pic(0, mid), FAST_WEBP)) >= target[z]: hi = mid
            else: lo = mid + 1
        amps[z] = lo
    return {t: C.encode_tile(pic(i + 1, amps[t[0]]), FAST_WEBP) for i, t in enumerate(sorted(positions))}


@need
class FixtureSize(unittest.TestCase):
    def test_a_cut_of_tiles_the_size_of_real_ones_fits_the_cap(self):
        """The fixture's tiles (the stub's water tiles, and the one left out), each
        1.3 times the size of Stage 1's recommended-look tiles at that zoom, cut
        as a real fixture is: at most 3.5 MB (FIXTURE_CAP_BYTES)."""
        if not os.path.isdir(P.STUB_DIR): self.skipTest('no tests/fixtures/seafloor-stub/ yet')
        m = read_json(os.path.join(P.STUB_DIR, C.MANIFEST_NAME))
        positions = set(P.tiles_from_archives(P.STUB_DIR, m).keys()) | {tuple(m['fixture']['left_out'])}
        target = {z: int(1.3 * b) for z, b in P.STAGE1_TILE_BYTES.items()}
        tiles = sized_tiles(positions, target)
        want = sum(target[t[0]] for t in positions)
        got = sum(len(b) for b in tiles.values())
        self.assertGreaterEqual(got, want, 'the test tiles are smaller than asked')
        self.assertLess(got, 1.1 * want)
        with tempfile.TemporaryDirectory() as d:
            src = os.path.join(d, 'src')
            P.pack_tiles(store(tiles), settings=m['settings'], under_forecast=0.35, box=m['bounds'], out_dir=src, log=quiet)
            res = P.cut_fixture(src, os.path.join(d, 'fx'), log=quiet)
            total = res['bytes'] + os.path.getsize(os.path.join(d, 'fx', C.MANIFEST_NAME))
            self.assertLessEqual(total, P.FIXTURE_CAP_BYTES)
            fx = os.path.join(d, 'fx')
            self.assertEqual(len(P.tiles_from_archives(fx, read_json(os.path.join(fx, C.MANIFEST_NAME)))), len(positions) - 1)


@need
class CommittedStub(unittest.TestCase):
    def test_the_committed_stub(self):
        if not os.path.isdir(P.STUB_DIR): self.skipTest('no tests/fixtures/seafloor-stub/ yet')
        s = P.check_folder(P.STUB_DIR, log=quiet)
        m = read_json(os.path.join(P.STUB_DIR, C.MANIFEST_NAME))
        self.assertEqual(m['fixture']['kind'], 'stub')
        self.assertEqual(m['fixture']['left_out'], list(P.gap_tile()))
        self.assertGreater(s['tiles'], 100)
        total = sum(f['bytes'] for f in m['files']) + os.path.getsize(os.path.join(P.STUB_DIR, C.MANIFEST_NAME))
        self.assertLessEqual(total, P.FIXTURE_CAP_BYTES)
        readme = read_bytes(os.path.join(P.STUB_DIR, 'README.md')).decode()
        rows = dict(re.findall(r'^\| `([^`]+)` \| `([0-9a-f]{64})` \|$', readme, re.M))
        self.assertEqual(rows, {'site/map/depth.pmtiles': C.sha256_file(P.DEPTH_PMTILES)},
                         'site/map/depth.pmtiles changed: make the stub again (python -I tools/relief/pack.py stub)')
        # The settings that shape its pictures are today's (the stub has no light, so the others do not).
        cfg = C.load_config()
        for k in ('option', 'colour', 'webp'):
            self.assertEqual(m['settings'][k], cfg[k], f'config.json {k} changed: make the stub again (python -I tools/relief/pack.py stub)')
        self.assertEqual(m['settings']['pack']['bands'], P.STUB_BANDS)
        # It holds the tiles of today's selection (make it again after changing FIXTURE_*).
        tiles = set(P.tiles_from_archives(P.STUB_DIR, m).keys())
        self.assertLessEqual(tiles, P.fixture_selection(m['bounds']))
        left = tuple(m['fixture']['left_out'])
        self.assertIn(P._selection_text(), readme, 'the fixture selection changed: make the stub again (python -I tools/relief/pack.py stub)')
        self.assertIn(P._views_text(P.FIXTURE_VIEWS, left), readme, 'FIXTURE_VIEWS changed: make the stub again')
        for z in range(C.MIN_ZOOM, P.FIXTURE_WHOLE_MAX_Z + 1):
            self.assertTrue(any(t[0] == z for t in tiles), z)


if __name__ == '__main__':
    unittest.main()
