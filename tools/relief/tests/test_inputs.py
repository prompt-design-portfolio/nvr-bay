"""P4: the inputs (inputs.py: lock, fetch, check) and the licence stop (licence.py).

Made-up attribute tables, tile schemes and caches in temporary folders. With
RELIEF_CACHE (a folder holding the lock's 630 GeoTIFFs and their .aux.xml) the
real-data tests also run: every GeoTIFF and RAT SHA-256 matches, the tally equals the depth
tiles' tools/depth/sources.json, licence.py equals build-depth.py licences() on
every real table, and the gate's files are made. The lock is rebuilt from the
tile scheme and compared byte for byte when the scheme is found: RELIEF_SCHEME,
or the lock's scheme file in RELIEF_CACHE. Nothing is written outside the
temporary folders; the cache and the scheme are only read.
"""
import contextlib
import errno
import io
import json
import os
import shutil
import sqlite3
import struct
import tempfile
import unittest
import urllib.error
from unittest import mock

import contract as C
import inputs as I
import licence as L

try:
    import numpy  # noqa: F401  (build-depth.py needs it)
    HAVE_NUMPY = True
except ImportError:
    HAVE_NUMPY = False
try:
    import pmtiles  # noqa: F401  (build-depth.py chart_box needs it)
    HAVE_PMTILES = True
except ImportError:
    HAVE_PMTILES = False

need_bd = unittest.skipUnless(HAVE_NUMPY, 'numpy is not installed (tools/depth/build-depth.py needs it)')
need_charts = unittest.skipUnless(HAVE_NUMPY and HAVE_PMTILES, 'numpy and pmtiles are not installed')
CACHE = os.environ.get('RELIEF_CACHE')
FIX = os.path.join(C.REPO, 'tests', 'fixtures', 'relief-licence')
OCS = 'DOC/NOAA/NOS/OCS -- Office of Coast Survey'
CC0 = ('cc0-1.0', 'https://creativecommons.org/publicdomain/zero/1.0/legalcode')
BY = ('CC-BY-4.0', 'https://creativecommons.org/licenses/by/4.0/legalcode')
FIELDS = ['value', 'count', 'data_assessment', 'feature_least_depth', 'significant_features', 'feature_size', 'coverage',
          'bathy_coverage', 'horizontal_uncert_fixed', 'horizontal_uncert_var', 'vertical_uncert_fixed', 'vertical_uncert_var',
          'license_name', 'license_url', 'source_survey_id', 'source_institution', 'survey_date_start', 'survey_date_end']


def row(value, count, lic=CC0, survey='H10001', inst=OCS, **kw):
    d = dict(zip(FIELDS, [str(value), str(count), '1', '1000000', '0', '1000000', '1', '1', '500', '0', '2', '0.05',
                          lic[0], lic[1], survey, inst, '2001-01-01', '2001-01-01']))
    d.update(kw)
    return d


def esc(s): return s.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')


def rat_xml(rows, fields=FIELDS, band='3', tables=1) -> bytes:
    """A BlueTopo attribute table as GDAL writes it (.aux.xml)."""
    out = ['<PAMDataset>', '  <PAMRasterBand band="1"><Description>Elevation</Description></PAMRasterBand>']
    for k in range(tables):
        out += [f'  <PAMRasterBand band="{band if k == 0 else "2"}">', '    <Description>Contributor</Description>',
                '    <GDALRasterAttributeTable tableType="thematic">']
        out += [f'      <FieldDefn index="{i}"><Name>{n}</Name><Type>2</Type><Usage>0</Usage></FieldDefn>' for i, n in enumerate(fields)]
        for i, r in enumerate(rows):
            cells = ''.join(f'<F>{esc(r[f])}</F>' if r.get(f) else '<F />' for f in fields)
            out.append(f'      <Row index="{i}">{cells}</Row>')
        out += ['    </GDALRasterAttributeTable>', '  </PAMRasterBand>']
    out.append('</PAMDataset>\n')
    return '\n'.join(out).encode()


def table(name, rows): return (name, L.read_rat(rat_xml(rows), name))


def stops(test, code, fn, *a, **kw):
    """Runs fn and checks it stops the build with this exit code; returns the message."""
    with test.assertRaises(C.BuildStop) as cm:
        fn(*a, **kw)
    test.assertEqual(cm.exception.code, code, cm.exception.message)
    return cm.exception.message


def read_json(p):
    with open(p, encoding='utf-8') as f: return json.load(f)


def read_bytes(p):
    with open(p, 'rb') as f: return f.read()


def write(p, data):
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, 'wb') as f: f.write(data)


# --- A made-up input set: a lock, a cache and a repository with one chart ---------------------

class Inputs:
    """Three made-up tiles (CC0, CC BY, a Coast Survey blank licence) in a temporary
    cache, a chart in a temporary repository, and their lock."""

    RATS = {'TA000001': [row(101, 300), row(102, 100, ('CC0-1.0', CC0[1]), 'W00001', 'Example Port Authority')],
            'TA000002': [row(201, 50, BY, 'W00002', 'Example Survey Co.'), row(101, 20)],
            'TA000003': [row(501, 5, ('', ''), 'T00001'), row(502, 3, ('', ''), 'T00001.interpolated', coverage='0')]}

    def __init__(self, root, rats=None):
        self.root, self.cache, self.repo, self.work = (os.path.join(root, d) for d in ('', 'cache', 'repo', 'work'))
        self.files = {}
        tiles = []
        for tile, rows in sorted((rats or self.RATS).items()):
            file = f'BlueTopo_{tile}_20260101.tiff'
            tif, xml = f'not a real GeoTIFF {tile}'.encode(), rat_xml(rows)
            self.files[file], self.files[file + '.aux.xml'] = tif, xml
            url = f'https://example.invalid/BlueTopo/{tile}/{file}'
            tiles.append({'tile': tile, 'file': file, 'tiff_sha256': C.sha256_bytes(tif), 'rat_sha256': C.sha256_bytes(xml),
                          'delivered': '2026-01-01 00:00:00', 'resolution': '4m', 'utm': '18', 'bbox': [-76.5, 38.0, -76.425, 38.075],
                          'tiff_url': url, 'rat_url': url + '.aux.xml'})
        self.chart = b'a made-up chart'
        write(os.path.join(self.repo, 'site', 'map', 'bay.pmtiles'), self.chart)
        self.scheme = b'a made-up tile scheme'
        self.lock = {'format': 1, 'box': [-77.0, 37.0, -76.0, 39.0],
                     'scheme': {'name': 'BlueTopo_Tile_Scheme_20260101_000000.gpkg', 'sha256': C.sha256_bytes(self.scheme)},
                     'charts': {'site/map/bay.pmtiles': C.sha256_bytes(self.chart)}, 'tiles': tiles}

    def fill_cache(self):
        for name, data in self.files.items(): write(os.path.join(self.cache, name), data)
        return self

    def ctx(self, blank='ocs_only', lock=True):
        cfg = C.config_subset({**C.load_config(), 'blank_licence': blank}, C.step('licence')['reads'])
        return C.Context(work=self.work, cache=self.cache, cfg=cfg, lock=self.lock if lock else None, repo=self.repo, log=lambda *a: None)


# --- The licence rules -----------------------------------------------------------------------------

class Rules(unittest.TestCase):
    def test_cc0_and_cc_by_with_a_provider_pass(self):
        tally, bad = L.licences([table('a', [row(1, 300), row(2, 100, ('CC0-1.0', ''))]),
                                 table('b', [row(3, 50, BY, 'W1', 'Example Survey Co.')])])
        self.assertEqual(bad, [])
        self.assertEqual(tally, [{'licence': 'cc0-1.0', 'share_of_cells': 0.888889, 'providers': []},
                                 {'licence': 'cc-by-4.0', 'share_of_cells': 0.111111,
                                  'providers': [{'provider': 'Example Survey Co.', 'surveys': ['W1']}]}])

    def test_what_stops_the_build(self):
        cases = [
            ([row(1, 5, BY, 'W1', '')], 'cc-by-4.0 (a survey with no provider named)'),
            ([row(1, 5, BY, 'W1', '   ')], 'cc-by-4.0 (a survey with no provider named)'),
            ([row(1, 5, ('cc-by-sa-4.0', ''), 'W1', 'Example Survey Co.')], 'cc-by-sa-4.0'),
            ([row(1, 5, ('proprietary', ''), 'W1', 'Example Survey Co.')], 'proprietary'),
            ([row(1, 5, ('', ''), 'B1', 'Example Survey Co.')], 'none given (Example Survey Co.)'),
            ([row(1, 5, ('', ''), 'B1', '')], 'none given ()'),
            # The whole provider name must be Coast Survey's, not merely hold its name.
            ([row(1, 5, ('', ''), 'B1', 'Acme Port Authority (not NOAA/NOS/OCS)')], 'none given (Acme Port Authority (not NOAA/NOS/OCS))'),
            ([row(1, 5, ('', ''), 'B1', 'Friends of the Office of Coast Survey')], 'none given (Friends of the Office of Coast Survey)'),
        ]
        for rows, want in cases:
            _, bad = L.licences([table('a', rows)])
            self.assertIn(want, bad, rows)
            msg = stops(self, C.EXIT_CHECK, L.assess, [table('a', rows)], 'ocs_only')
            self.assertIn(want, msg)

    def test_blank_licence_setting(self):
        t = [table('a', [row(1, 5, ('', ''), 'T00001'), row(2, 5, ('  ', ''), 'T00002', 'Office of Coast Survey')])]
        tally, bad = L.licences(t, 'ocs_only')
        self.assertEqual(bad, [])
        # Coast Survey's own names pass whole (the lock's is the first, row()'s default).
        for name in (OCS, 'NOAA/NOS/OCS', 'DOC/NOAA/NOS/OCS', 'NOAA Office of Coast Survey', '  Office of Coast Survey '):
            self.assertEqual(L.licences([table('a', [row(1, 5, ('', ''), 'T1', name)])], 'ocs_only')[1], [], name)
        self.assertEqual(tally[0]['licence'], 'none given')
        _, bad = L.licences(t, 'never')
        self.assertEqual(sorted(bad), [f'none given ({OCS}; blank_licence is never)', 'none given (Office of Coast Survey; blank_licence is never)'])
        stops(self, C.EXIT_USAGE, L.licences, t, 'sometimes')

    def test_the_owners_setting_is_read(self):
        self.assertEqual(C.load_config()['blank_licence'], 'ocs_only')
        self.assertEqual(C.step('licence')['reads'], ('blank_licence',))
        self.assertEqual((C.step('licence')['module'], C.step('licence')['func']), ('licence', 'gate'))
        self.assertTrue(callable(getattr(L, C.step('licence')['func'])))

    def test_counts_are_summed_over_tiles_as_the_depth_build_does(self):
        tally, _ = L.licences([table('a', [row(1, '2.0'), row(2, '')]), table('b', [row(1, 2)])])
        self.assertEqual(tally, [{'licence': 'cc0-1.0', 'share_of_cells': 1.0, 'providers': []}])
        stops(self, C.EXIT_CHECK, L.licences, [table('a', [row(1, 'many')])])


class Tables(unittest.TestCase):
    def test_a_table_not_as_bluetopo_writes_it_stops(self):
        good = rat_xml([row(1, 5)])
        self.assertEqual(L.read_rat(good, 'x')[0]['value'], '1')
        bad = {'not xml': b'<PAMDataset>', 'two tables': rat_xml([row(1, 5)], tables=2),
               'band 2': rat_xml([row(1, 5)], band='2'),
               'no licence field': rat_xml([row(1, 5)], fields=[f for f in FIELDS if f != 'license_name']),
               'no provider field': rat_xml([row(1, 5)], fields=[f for f in FIELDS if f != 'source_institution']),
               'no table': b'<PAMDataset><PAMRasterBand band="3"/></PAMDataset>',
               'short row': rat_xml([row(1, 5)]).replace(b'<F>2001-01-01</F><F>2001-01-01</F>', b'')}
        for why, data in bad.items():
            msg = stops(self, C.EXIT_CHECK, L.read_rat, data, 'x.aux.xml')
            self.assertIn('x.aux.xml', msg, why)

    def test_contributors_keep_every_field_but_value_and_count(self):
        con = L.contributors([table('a', [row('076604', 115, ('', ''))]), table('b', [row(76604, 3, ('', ''))])])
        self.assertEqual(list(con), ['76604'])
        rec = con['76604']
        self.assertEqual(sorted(rec), sorted(f for f in FIELDS if f not in ('value', 'count')))
        self.assertEqual((rec['license_name'], rec['coverage'], rec['horizontal_uncert_fixed']), ('', '1', '500'))

    def test_an_id_that_differs_between_tiles_stops_the_build(self):
        for field, val in (('source_survey_id', 'H99999'), ('source_institution', 'Someone else'), ('license_name', 'cc-by-4.0'),
                           ('horizontal_uncert_fixed', '9')):
            a, b = table('a.aux.xml', [row(7, 5)]), table('b.aux.xml', [row(7, 5, **{field: val})])
            msg = stops(self, C.EXIT_CHECK, L.contributors, [a, b])
            self.assertIn('contributor 7 is not the same in a.aux.xml and b.aux.xml', msg)
            self.assertIn(field, msg)
            stops(self, C.EXIT_CHECK, L.assess, [a, b], 'ocs_only')
        # Twice in one table, differently: also a conflict.
        stops(self, C.EXIT_CHECK, L.contributors, [table('a', [row(7, 5), row(7, 5, source_survey_id='H2')])])
        stops(self, C.EXIT_CHECK, L.contributors, [table('a', [row('x7', 5)])])

    @need_bd
    def test_same_as_build_depth_on_made_up_tables(self):
        bd = C.load_build_depth()
        self.assertEqual(L.ALLOWED, bd.ALLOWED)
        self.assertEqual(L.OWN_SURVEYS.pattern, bd.OWN_SURVEYS.pattern)
        sets = [['cc0.aux.xml'], ['cc0.aux.xml', 'cc-by.aux.xml'], ['cc-by-no-provider.aux.xml'], ['other-licence.aux.xml'],
                ['blank-ocs.aux.xml'], ['blank-other.aux.xml'], ['cc0.aux.xml', 'cc-by.aux.xml', 'blank-ocs.aux.xml', 'other-licence.aux.xml']]
        with tempfile.TemporaryDirectory() as tmp:
            for files in sets:
                tifs = []
                for i, f in enumerate(files):       # build-depth.py reads <tif>.aux.xml
                    tif = os.path.join(tmp, f'BlueTopo_T{i:07d}_20260101.tiff')
                    shutil.copyfile(os.path.join(FIX, f), tif + '.aux.xml'); tifs.append(tif)
                want, want_bad = bd.licences(tifs)
                tables = [(f, L.read_rat(read_bytes(t + '.aux.xml'), f)) for f, t in zip(files, tifs)]
                got, bad = L.licences(tables, 'ocs_only')
                self.assertEqual(got, want['licences'], files)
                self.assertEqual(bad, want_bad, files)


# --- The gate (the licence step) and check ------------------------------------------------------------

class Gate(unittest.TestCase):
    def test_gate_writes_the_tally_and_the_contributors(self):
        with tempfile.TemporaryDirectory() as tmp:
            s = Inputs(tmp).fill_cache()
            res = L.gate(s.ctx())
            self.assertEqual(sorted(res['outputs']), sorted([C.LICENCES_FILE, C.CONTRIBUTORS_FILE]))
            for rel, h in res['outputs'].items(): self.assertEqual(C.sha256_file(os.path.join(s.work, rel)), h)
            lic = read_json(os.path.join(s.work, C.LICENCES_FILE))
            self.assertEqual(sorted(lic), ['blank_licence', 'format', 'licences', 'tiles'])
            self.assertEqual((lic['format'], lic['blank_licence'], lic['tiles']), (1, 'ocs_only', 3))
            self.assertEqual([x['licence'] for x in lic['licences']], ['cc0-1.0', 'cc-by-4.0', 'none given'])
            self.assertEqual(lic['licences'][1]['providers'], [{'provider': 'Example Survey Co.', 'surveys': ['W00002']}])
            con = read_json(os.path.join(s.work, C.CONTRIBUTORS_FILE))
            self.assertEqual(sorted(con), ['contributors', 'format'])
            self.assertEqual(sorted(con['contributors']), ['101', '102', '201', '501', '502'])
            self.assertNotIn('count', con['contributors']['101'])
            self.assertEqual(con['contributors']['502']['coverage'], '0')
            self.assertEqual(res['info']['licences'], lic['licences'])
            self.assertEqual((res['info']['tiles'], res['info']['charts'], res['info']['contributors']), (3, 1, 5))
            json.dumps(res)                                  # JSON-able, as the runner records it
            self.assertNotIn('.part', ''.join(os.listdir(os.path.join(s.work, 'inputs'))))
            first = {rel: read_bytes(os.path.join(s.work, rel)) for rel in res['outputs']}
            again = L.gate(s.ctx())                          # the same bytes every time
            self.assertEqual(again, res)
            self.assertEqual({rel: read_bytes(os.path.join(s.work, rel)) for rel in res['outputs']}, first)

    def test_gate_stops_and_writes_nothing(self):
        with tempfile.TemporaryDirectory() as tmp:
            s = Inputs(tmp).fill_cache()
            stops(self, C.EXIT_MISSING, L.gate, s.ctx(lock=False))
            stops(self, C.EXIT_CHECK, L.gate, s.ctx('never'))
            self.assertFalse(os.path.exists(s.work))
            rat = os.path.join(s.cache, s.lock['tiles'][1]['file'] + '.aux.xml')
            write(rat, rat_xml(Inputs.RATS['TA000002'] + [row(9, 1)]))                 # a table changed after the lock
            msg = stops(self, C.EXIT_CHECK, L.gate, s.ctx())
            self.assertIn('BlueTopo_TA000002_20260101.tiff.aux.xml', msg); self.assertIn('lock --newest', msg)
            write(rat, s.files[os.path.basename(rat)])
            os.remove(os.path.join(s.cache, s.lock['tiles'][0]['file']))                 # a GeoTIFF missing
            self.assertIn('fetch', stops(self, C.EXIT_MISSING, L.gate, s.ctx()))
            s.fill_cache()
            write(os.path.join(s.repo, 'site', 'map', 'bay.pmtiles'), b'new charts')          # the charts changed
            self.assertIn('`build-relief.py lock`', stops(self, C.EXIT_CHECK, L.gate, s.ctx()))
            self.assertFalse(os.path.exists(s.work))

    def test_a_bad_lock_is_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            s = Inputs(tmp).fill_cache()
            self.assertEqual(L.validate_lock(s.lock), [])
            breaks = [lambda k: k.pop('charts'), lambda k: k.update(extra=1), lambda k: k['tiles'].reverse(),
                      lambda k: k['tiles'].append(dict(k['tiles'][0])), lambda k: k['tiles'][0].update(file='../x.tiff'),
                      lambda k: k['tiles'][0].update(tiff_sha256='A' * 64), lambda k: k['tiles'][0].update(rat_url='https://x/y'),
                      lambda k: k['tiles'][0].update(tiff_url='http://example.invalid/' + k['tiles'][0]['file']),
                      lambda k: k['charts'].update({'/etc/passwd': '0' * 64}), lambda k: k.update(box=[1, 2, 0, 3]),
                      lambda k: k.update(tiles=[]), lambda k: k['scheme'].update(name='x.txt')]
            for i, f in enumerate(breaks):
                k = json.loads(json.dumps(s.lock)); f(k)
                self.assertNotEqual(L.validate_lock(k), [], i)
                stops(self, C.EXIT_USAGE, L.check, k, s.cache, 'ocs_only', s.repo)
            p = os.path.join(tmp, 'inputs.lock.json')
            stops(self, C.EXIT_MISSING, L.load_lock, p)
            write(p, b'{')
            stops(self, C.EXIT_USAGE, L.load_lock, p)
            C.write_json(p, s.lock)
            self.assertEqual(L.load_lock(p), s.lock)

    def test_command_lines(self):
        with tempfile.TemporaryDirectory() as tmp:
            s = Inputs(tmp).fill_cache()
            p = os.path.join(tmp, 'inputs.lock.json'); C.write_json(p, s.lock)
            out = io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(L.main(['check', '--lock', p, '--cache', s.cache, '--repo', s.repo, '--json']), 0)
            r = json.loads(out.getvalue())
            self.assertEqual((r['ok'], r['tiles'], r['contributors']), (True, 3, 5))
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                self.assertEqual(L.main(['tally', os.path.join(FIX, 'cc0.aux.xml'), os.path.join(FIX, 'cc-by.aux.xml')]), 0)
            self.assertIn('cc-by-4.0    0.106383  Example Survey Co.: W00002_VB_4m_MLLW_1of1', out.getvalue())
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(L.main(['tally', '--blank-licence', 'never', os.path.join(FIX, 'blank-ocs.aux.xml')]), 1)
                self.assertEqual(L.main(['tally', '--blank-licence', 'maybe', os.path.join(FIX, 'cc0.aux.xml')]), 2)
                self.assertEqual(L.main(['nothing']), 2)
            # inputs.py check: the same, from the settings file.
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                self.assertEqual(I.main(['--cache', s.cache, '--lock', p, '--repo', s.repo, 'check']), 0)
            self.assertIn('3 BlueTopo tiles: every GeoTIFF and attribute table matches', out.getvalue())


# --- lock ----------------------------------------------------------------------------------------

def gp(x0, y0, x1, y1, envelope=True) -> bytes:
    """A GeoPackage geometry: a polygon, with or without its envelope in the header."""
    pts = [(x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0)]
    poly = struct.pack('<BII', 1, 3, 1) + struct.pack('<I', 5) + b''.join(struct.pack('<2d', *p) for p in pts)
    if envelope:
        return b'GP' + bytes([0, 0b011]) + struct.pack('<i', 4326) + struct.pack('<4d', x0, x1, y0, y1) + struct.pack('<BII', 1, 6, 1) + poly
    return b'GP' + bytes([0, 0b001]) + struct.pack('<i', 4326) + poly


def make_scheme(path, features):
    """A tile scheme .gpkg with the columns NOAA's has. features: dicts of tile, bbox and optional overrides."""
    con = sqlite3.connect(path)
    t = os.path.basename(path)[:-5]
    con.execute('create table gpkg_contents (table_name text, data_type text)')
    con.execute("insert into gpkg_contents values (?, 'features')", (t,))
    con.execute(f'create table "{t}" (fid integer primary key, geom blob, tile text, GeoTIFF_Link text, RAT_Link text, '
                'Delivered_Date text, Resolution text, UTM text, GeoTIFF_SHA256_Checksum text, RAT_SHA256_Checksum text)')
    for i, f in enumerate(features):
        tile = f['tile']; link = f'https://noaa-ocs-nationalbathymetry-pds.s3.amazonaws.com/BlueTopo/{tile}/BlueTopo_{tile}_20260101.tiff'
        r = {'geom': gp(*f['bbox'], envelope=f.get('envelope', True)), 'tile': tile, 'GeoTIFF_Link': link, 'RAT_Link': link + '.aux.xml',
             'Delivered_Date': '2026-01-02 03:04:05', 'Resolution': '4m', 'UTM': '18',
             'GeoTIFF_SHA256_Checksum': C.sha256_bytes(f'tif {tile}'.encode()).upper(), 'RAT_SHA256_Checksum': C.sha256_bytes(f'rat {tile}'.encode())}
        r.update(f.get('set', {}))
        con.execute(f'insert into "{t}" (fid, {", ".join(r)}) values (?, {", ".join("?" * len(r))})', (i + 1, *r.values()))
    con.commit(); con.close()
    return path


BOX = [-77.0, 37.0, -76.0, 39.0]
FEATURES = [{'tile': 'TC000003', 'bbox': (-76.6, 38.0, -76.3, 38.3)},                   # inside
            {'tile': 'TA000001', 'bbox': (-77.2, 38.9, -76.9, 39.2)},                   # over the north-west corner
            {'tile': 'TB000002', 'bbox': (-76.2, 37.5, -75.9, 37.8), 'envelope': False},  # no envelope in the header
            {'tile': 'TD000004', 'bbox': (-76.0, 37.5, -75.7, 37.8)},                   # touches the east edge only: left out
            {'tile': 'TE000005', 'bbox': (-80.0, 30.0, -79.7, 30.3)},                   # far away
            {'tile': 'TF000006', 'bbox': (-76.6, 38.0, -76.3, 38.3), 'set': {'GeoTIFF_Link': None, 'RAT_Link': None}}]  # no data


@need_bd
class Lock(unittest.TestCase):
    def test_lock_picks_the_tiles_over_the_box_as_build_depth_does(self):
        with tempfile.TemporaryDirectory() as tmp:
            sch = make_scheme(os.path.join(tmp, 'BlueTopo_Tile_Scheme_20260101_000000.gpkg'), FEATURES)
            before = read_bytes(sch)
            charts = {'site/map/bay.pmtiles': '1' * 64}
            lk = I.make_lock(sch, BOX, charts)
            self.assertEqual(read_bytes(sch), before, 'the scheme is only read')
            self.assertEqual(L.validate_lock(lk), [])
            self.assertEqual([t['tile'] for t in lk['tiles']], ['TA000001', 'TB000002', 'TC000003'])
            self.assertEqual([t for t, _ in C.load_build_depth().bay_tiles(sch, BOX)], [t['tile'] for t in lk['tiles']])
            a = lk['tiles'][0]
            self.assertEqual(a['file'], 'BlueTopo_TA000001_20260101.tiff')
            self.assertEqual(a['tiff_sha256'], C.sha256_bytes(b'tif TA000001'), 'stored lower case')
            self.assertEqual(a['rat_url'], a['tiff_url'] + '.aux.xml')
            self.assertEqual((a['delivered'], a['resolution'], a['utm'], a['bbox']), ('2026-01-02 03:04:05', '4m', '18', [-77.2, 38.9, -76.9, 39.2]))
            self.assertEqual(lk['tiles'][1]['bbox'], [-76.2, 37.5, -75.9, 37.8])
            self.assertEqual(lk['scheme'], {'name': os.path.basename(sch), 'sha256': C.sha256_bytes(before)})
            self.assertEqual((lk['box'], lk['charts'], lk['format']), (BOX, charts, 1))
            self.assertEqual(C.json_bytes(I.make_lock(sch, BOX, charts)), C.json_bytes(lk), 'the same bytes every time')

    def test_a_scheme_that_cannot_be_locked_stops(self):
        with tempfile.TemporaryDirectory() as tmp:
            for i, (feats, want) in enumerate([
                    (FEATURES[:1] + [{'tile': 'TC000003', 'bbox': (-76.5, 38.1, -76.2, 38.4)}], 'more than once'),
                    ([{'tile': 'TA000001', 'bbox': (-76.6, 38.0, -76.3, 38.3), 'set': {'RAT_SHA256_Checksum': None}}], 'RAT_SHA256_Checksum'),
                    ([{'tile': 'TA000001', 'bbox': (-76.6, 38.0, -76.3, 38.3), 'set': {'GeoTIFF_SHA256_Checksum': 'abc'}}], 'GeoTIFF_SHA256_Checksum'),
                    (FEATURES[4:5], 'no BlueTopo tile')]):
                sch = make_scheme(os.path.join(tmp, f'BlueTopo_Tile_Scheme_2026010{i}_000000.gpkg'), feats)
                self.assertIn(want, stops(self, C.EXIT_CHECK, I.make_lock, sch, BOX, {}))
            stops(self, C.EXIT_MISSING, I.lock, os.path.join(tmp, 'empty-cache'), out=os.path.join(tmp, 'never.json'))
            self.assertFalse(os.path.exists(os.path.join(tmp, 'never.json')))

    @need_charts
    def test_lock_writes_the_file_with_the_charts_box_and_hashes(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache = os.path.join(tmp, 'cache'); os.makedirs(cache)
            bd = C.load_build_depth()
            box = bd.chart_box(bd.chart_files())
            make_scheme(os.path.join(cache, 'BlueTopo_Tile_Scheme_20250101_000000.gpkg'), FEATURES[4:5])   # older: not used
            feats = [{'tile': 'TZ000001', 'bbox': (box[0] + 0.1, box[1] + 0.1, box[0] + 0.4, box[1] + 0.4)}]
            make_scheme(os.path.join(cache, 'BlueTopo_Tile_Scheme_20260101_000000.gpkg'), feats)
            self.assertEqual(os.path.basename(I.scheme_in(cache)), 'BlueTopo_Tile_Scheme_20260101_000000.gpkg')
            out = os.path.join(tmp, 'inputs.lock.json')
            logs = []
            lk = I.lock(cache, out=out, log=logs.append)
            self.assertEqual(read_bytes(out), C.json_bytes(lk))
            self.assertEqual(lk['box'], list(box))
            self.assertEqual(lk['charts'], I.chart_hashes())
            self.assertEqual(sorted(lk['charts']), ['site/map/bay-va.pmtiles', 'site/map/bay.pmtiles'])
            self.assertEqual([t['tile'] for t in lk['tiles']], ['TZ000001'])
            feats.append({'tile': 'TZ000002', 'bbox': (box[0] + 0.4, box[1] + 0.1, box[0] + 0.7, box[1] + 0.4)})
            sch2 = make_scheme(os.path.join(tmp, 'BlueTopo_Tile_Scheme_20270101_000000.gpkg'), feats)
            I.lock(cache, scheme=sch2, out=out, log=logs.append)
            self.assertIn('0 tiles re-delivered, 1 new, 0 gone (TZ000002)', logs[-1])
            self.assertFalse(any('is not the file the old lock was made from' in m for m in logs))
            # The same scheme name with other bytes (a damaged or re-issued file) is said, not passed over.
            os.remove(sch2); make_scheme(sch2, feats[:1])
            logs.clear()
            lk3 = I.lock(cache, scheme=sch2, out=out, log=logs.append)
            self.assertEqual(lk3['scheme'], {'name': os.path.basename(sch2), 'sha256': L.sha256_file(sch2)})
            self.assertTrue(any(os.path.basename(sch2) + ' is not the file the old lock was made from' in m for m in logs), logs)
            self.assertIn('0 tiles re-delivered, 0 new, 1 gone (TZ000002)', logs[-1])


# --- fetch --------------------------------------------------------------------------------------------

class Server:
    """A stand-in for NOAA's bucket: answers the lock's links from a dict."""

    def __init__(self, s, replaced=(), gone=(), flaky=0, down=()):
        self.by_url = {}
        for t in s.lock['tiles']:
            self.by_url[t['tiff_url']] = s.files[t['file']]
            self.by_url[t['rat_url']] = s.files[t['file'] + '.aux.xml']
        for name in replaced:
            for u in self.by_url:
                if u.endswith('/' + name): self.by_url[u] = b'NOAA delivered this tile again'
        self.gone = {u for u in self.by_url for n in gone if u.endswith('/' + n)}
        self.down = {u for u in self.by_url for n in down if u.endswith('/' + n)}   # never reached: the network fails on these
        self.flaky, self.calls = flaky, []

    def __call__(self, url, part):
        self.calls.append(url)
        if url in self.down:
            with open(part, 'wb') as f: f.write(b'half')
            raise urllib.error.URLError(OSError('Tunnel connection failed: 403 Forbidden'))
        if self.flaky:
            self.flaky -= 1
            with open(part, 'wb') as f: f.write(b'half')
            raise ConnectionResetError('connection reset')
        if url in self.gone: raise I.Gone('HTTP 404')
        with open(part, 'wb') as f: f.write(self.by_url[url])


class Fetch(unittest.TestCase):
    def fetch(self, s, server=None, sleep=lambda _: None, **kw):
        return I.fetch(s.lock, s.cache, download=server or (lambda *a: self.fail('no download expected')), sleep=sleep,
                       log=lambda *a: None, **kw)

    def assert_cache_good(self, s):
        for name, data in s.files.items(): self.assertEqual(read_bytes(os.path.join(s.cache, name)), data, name)
        self.assertEqual([f for f in os.listdir(s.cache) if f.endswith('.part')], [])

    def test_downloads_what_is_missing_and_keeps_what_is_right(self):
        with tempfile.TemporaryDirectory() as tmp:
            s = Inputs(tmp); srv = Server(s)
            self.assertEqual(self.fetch(s, srv), {'kept': 0, 'moved': 0, 'downloaded': 6})
            self.assert_cache_good(s)
            self.assertEqual(self.fetch(s), {'kept': 6, 'moved': 0, 'downloaded': 0})
            L.check(s.lock, s.cache, 'ocs_only', s.repo)

    def test_moves_right_files_from_another_folder_and_leaves_wrong_ones(self):
        with tempfile.TemporaryDirectory() as tmp:
            s = Inputs(tmp); old = os.path.join(tmp, 'old'); srv = Server(s)
            for name, data in s.files.items(): write(os.path.join(old, name), data)
            wrong = s.lock['tiles'][0]['file']
            write(os.path.join(old, wrong), b'an older delivery')
            write(os.path.join(old, s.lock['scheme']['name']), s.scheme)
            self.assertEqual(self.fetch(s, srv, sources=[old]), {'kept': 0, 'moved': 5, 'downloaded': 1})
            self.assertEqual(srv.calls, [s.lock['tiles'][0]['tiff_url']])
            self.assert_cache_good(s)
            self.assertEqual(sorted(os.listdir(old)), [wrong], 'right files moved (renamed); the wrong one is left where it was')
            self.assertEqual(read_bytes(os.path.join(s.cache, s.lock['scheme']['name'])), s.scheme)

    def test_a_move_across_disks_is_a_checked_copy(self):
        with tempfile.TemporaryDirectory() as tmp:
            s = Inputs(tmp); old = os.path.join(tmp, 'old')
            for name, data in s.files.items(): write(os.path.join(old, name), data)
            real = os.replace

            def replace(a, b):
                if os.path.dirname(a) == old: raise OSError(errno.EXDEV, 'cross-device link')
                return real(a, b)
            with mock.patch.object(I.os, 'replace', replace):
                self.assertEqual(self.fetch(s, sources=[old])['moved'], 6)
            self.assert_cache_good(s)
            self.assertEqual(os.listdir(old), [])

    def test_a_wrong_file_in_the_cache_is_downloaded_again(self):
        with tempfile.TemporaryDirectory() as tmp:
            s = Inputs(tmp).fill_cache(); srv = Server(s)
            rat = s.lock['tiles'][2]['file'] + '.aux.xml'
            write(os.path.join(s.cache, rat), b'damaged')
            write(os.path.join(s.cache, s.lock['tiles'][1]['file'] + '.part'), b'left by a stopped fetch')
            self.assertEqual(self.fetch(s, srv), {'kept': 5, 'moved': 0, 'downloaded': 1})
            self.assert_cache_good(s)

    def test_a_file_noaa_has_replaced_stops_with_run_lock(self):
        with tempfile.TemporaryDirectory() as tmp:
            s = Inputs(tmp)
            name = s.lock['tiles'][1]['file']
            srv = Server(s, replaced=[name])
            msg = stops(self, C.EXIT_CHECK, self.fetch, s, srv)
            self.assertIn(name, msg); self.assertIn('lock --newest', msg); self.assertIn('different from the lock', msg)
            self.assertEqual(srv.calls.count(s.lock['tiles'][1]['tiff_url']), I.TRIES, 'tried again before stopping')
            self.assertFalse(os.path.exists(os.path.join(s.cache, name)))
            self.assertEqual([f for f in os.listdir(s.cache) if f.endswith('.part')], [])
            s2 = Inputs(os.path.join(tmp, 'two'))
            srv = Server(s2, gone=[name + '.aux.xml'])
            msg = stops(self, C.EXIT_CHECK, self.fetch, s2, srv)
            self.assertIn('no longer served', msg); self.assertIn('lock --newest', msg)
            self.assertEqual(srv.calls.count(s2.lock['tiles'][1]['rat_url']), 1, 'a file NOAA no longer serves is asked for once')

    def test_the_network_is_tried_again_then_given_up(self):
        with tempfile.TemporaryDirectory() as tmp:
            s = Inputs(tmp)
            self.assertEqual(self.fetch(s, Server(s, flaky=2))['downloaded'], 6)
            self.assert_cache_good(s)
            s2 = Inputs(os.path.join(tmp, 'two'))
            srv, slept = Server(s2, flaky=100), []
            msg = stops(self, C.EXIT_MISSING, self.fetch, s2, srv, sleep=slept.append)
            first = s2.lock['tiles'][0]['file']
            self.assertIn(f'{first} could not be downloaded after {I.TRIES} tries (connection reset)', msg)
            self.assertIn('nothing was downloaded before it', msg); self.assertIn('Check the network', msg)
            self.assertIn('fetch` again', msg); self.assertNotIn('lock --newest', msg)
            self.assertEqual(len(srv.calls), I.TRIES, 'the network is down: fetch stops at the first file, not after every file')
            self.assertEqual(slept, [3, 6])
            self.assertEqual(os.listdir(s2.cache), [])

    def test_a_network_that_goes_down_stops_fetch_and_keeps_what_came_first(self):
        with tempfile.TemporaryDirectory() as tmp:
            s = Inputs(tmp)
            t0, t1 = s.lock['tiles'][0], s.lock['tiles'][1]
            srv = Server(s, replaced=[t0['file']], down=[t1['file']])
            msg = stops(self, C.EXIT_MISSING, self.fetch, s, srv)
            self.assertEqual(srv.calls, [t0['tiff_url']] * I.TRIES + [t0['rat_url']] + [t1['tiff_url']] * I.TRIES,
                             'nothing after the file the network failed on is tried')
            self.assertIn(f'{t1["file"]} could not be downloaded after {I.TRIES} tries (<urlopen error Tunnel connection failed', msg)
            self.assertIn('the 1 file downloaded before it is kept', msg)
            self.assertIn(f'NOAA has also replaced 1 file since the lock was made ({t0["file"]} (different from the lock))', msg)
            self.assertIn('lock --newest', msg)
            self.assertNotIn('\n', msg, 'one plain line')
            self.assertEqual(sorted(os.listdir(s.cache)), [t0['file'] + '.aux.xml'])
            self.assertEqual(self.fetch(s, Server(s)), {'kept': 1, 'moved': 0, 'downloaded': 5}, 'run again, it carries on')
            self.assert_cache_good(s)

    def test_the_command_line_says_the_network_is_down_in_one_line(self):
        with tempfile.TemporaryDirectory() as tmp:
            s = Inputs(tmp)
            p = os.path.join(tmp, 'inputs.lock.json'); C.write_json(p, s.lock)
            srv, slept = Server(s, down=[t['file'] for t in s.lock['tiles']]), []
            err = io.StringIO()
            with mock.patch.object(I, 'urllib_download', srv), mock.patch.object(I.time, 'sleep', slept.append), \
                    mock.patch.object(I, '_free_gb', lambda _: 1e6), contextlib.redirect_stderr(err):   # not this disk's guard
                self.assertEqual(I.main(['--cache', s.cache, '--lock', p, 'fetch']), C.EXIT_MISSING)
            lines = err.getvalue().splitlines()
            self.assertEqual(len(lines), 1, lines)
            self.assertTrue(lines[0].startswith(f'Stopped: {s.lock["tiles"][0]["file"]} could not be downloaded'), lines[0])
            self.assertEqual((len(srv.calls), sum(slept)), (I.TRIES, 9))

    def test_offline_downloads_nothing(self):
        with tempfile.TemporaryDirectory() as tmp:
            s = Inputs(tmp)
            self.assertIn('without --offline', stops(self, C.EXIT_MISSING, self.fetch, s, offline=True))
            s.fill_cache()
            self.assertEqual(self.fetch(s, offline=True)['kept'], 6)
            write(os.path.join(s.cache, s.lock['tiles'][0]['file']), b'damaged')
            stops(self, C.EXIT_CHECK, self.fetch, s, offline=True)

    def test_a_full_disk_stops_before_a_download(self):
        with tempfile.TemporaryDirectory() as tmp:
            s = Inputs(tmp)
            self.assertIn('make room', stops(self, C.EXIT_GUARD, self.fetch, s, Server(s), min_free_gb=1e12))
            s.fill_cache()
            self.assertEqual(self.fetch(s, min_free_gb=1e12)['kept'], 6, 'nothing to download: no stop')

    def test_command_line(self):
        with tempfile.TemporaryDirectory() as tmp:
            s = Inputs(tmp)
            p = os.path.join(tmp, 'inputs.lock.json'); C.write_json(p, s.lock)
            err = io.StringIO()
            with contextlib.redirect_stderr(err):
                self.assertEqual(I.main(['--cache', s.cache, '--lock', p, 'fetch', '--offline']), C.EXIT_MISSING)
            self.assertIn('Stopped: 6 files are not in', err.getvalue())
            old = os.path.join(tmp, 'old')
            for name, data in s.files.items(): write(os.path.join(old, name), data)
            with contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(I.main(['--cache', s.cache, '--lock', p, 'fetch', '--offline', '--from', old]), 0)
                self.assertEqual(I.main(['--cache', s.cache, '--lock', os.path.join(tmp, 'none.json'), 'check']), C.EXIT_MISSING)
                self.assertEqual(I.main(['bogus']), C.EXIT_USAGE)
            self.assert_cache_good(s)


# --- Today's data (RELIEF_CACHE) -----------------------------------------------------------------------

@unittest.skipUnless(CACHE, 'RELIEF_CACHE is not set: the real BlueTopo cache is not checked')
class RealData(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.lock = L.load_lock()

    def test_every_sha256_matches_and_the_tally_is_the_depth_tiles(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg = C.config_subset(C.load_config(), C.step('licence')['reads'])
            ctx = C.Context(work=tmp, cache=CACHE, cfg=cfg, lock=self.lock, log=lambda *a: None)
            res = L.gate(ctx)
            depth = read_json(os.path.join(C.REPO, 'tools', 'depth', 'sources.json'))
            self.assertEqual((res['info']['tiles'], res['info']['charts']), (630, 2))
            self.assertEqual(res['info']['licences'], depth['licences'],
                             'the seafloor\'s licences differ from the depth tiles\': the About page must credit both')
            shares = {x['licence']: x['share_of_cells'] for x in res['info']['licences']}
            self.assertEqual(shares, {'cc0-1.0': 0.992775, 'cc-by-4.0': 0.006332, 'none given': 0.000893})
            con = read_json(os.path.join(tmp, C.CONTRIBUTORS_FILE))['contributors']
            self.assertEqual(len(con), res['info']['contributors'])
            for rec in con.values():
                for k in ('coverage', 'bathy_coverage', 'source_survey_id', 'horizontal_uncert_fixed'): self.assertIn(k, rec)
            stops(self, C.EXIT_CHECK, L.check, self.lock, CACHE, 'never', C.REPO)   # today's T00813-T00815

    @need_bd
    def test_licence_py_equals_build_depth_on_all_real_tables(self):
        bd = C.load_build_depth()
        tifs = [L.tiff_path(CACHE, t) for t in self.lock['tiles']]
        want, want_bad = bd.licences(tifs)
        tables = [(t['file'], L.read_rat(read_bytes(L.rat_path(CACHE, t)), t['file'])) for t in self.lock['tiles']]
        got, bad = L.licences(tables, 'ocs_only')
        self.assertEqual(got, want['licences'])
        self.assertEqual(bad, want_bad)

    @need_charts
    def test_the_lock_is_made_again_byte_for_byte_from_its_scheme(self):
        name = self.lock['scheme']['name']
        sch = os.environ.get('RELIEF_SCHEME') or os.path.join(CACHE, name)
        if not os.path.isfile(sch): self.skipTest(f'no {name}: set RELIEF_SCHEME to the tile scheme file')
        with tempfile.TemporaryDirectory() as tmp:
            copy = os.path.join(tmp, name); shutil.copyfile(sch, copy)   # the original is never opened by sqlite
            bd = C.load_build_depth()
            lk = I.make_lock(copy, bd.chart_box(bd.chart_files()), I.chart_hashes())
            self.assertEqual(C.json_bytes(lk), read_bytes(C.LOCK_PATH))


class CommittedLock(unittest.TestCase):
    def test_the_lock_is_good_and_pins_the_charts_in_the_repository(self):
        lk = L.load_lock()
        self.assertEqual(L.validate_lock(lk), [])
        self.assertEqual(len(lk['tiles']), 630)
        self.assertEqual(read_bytes(C.LOCK_PATH), C.json_bytes(lk), 'written with C.json_bytes')
        for rel, sha in lk['charts'].items():
            self.assertEqual(L.sha256_file(os.path.join(C.REPO, *rel.split('/'))), sha,
                             f'{rel} changed since the lock was made: run `build-relief.py lock` and rebuild the seafloor')


if __name__ == '__main__':
    unittest.main()
