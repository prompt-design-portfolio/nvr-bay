"""P10: the runner, tools/relief/build-relief.py.

The real runner runs as a subprocess, so kills, signals and exit codes are real.
Its workers load small fake steps (written below into a temporary folder): each
reads exactly the files its needs wrote and writes bytes made from them, so a
unit that runs on missing or stale inputs changes the outputs, and the tests
see it. A test asks a fake step to kill the runner, stall, make a STOP file or
fail at a given unit through RELIEF_TEST_PLAN.

Run: <venv python> -I -m unittest discover -s tools/relief/tests -t tools/relief -p test_build_relief.py
"""
import copy
import fcntl
import hashlib
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import textwrap
import time
import unittest

import contract as C

HERE = os.path.dirname(os.path.abspath(C.__file__))
RUNNER = os.path.join(HERE, 'build-relief.py')

try:
    import numpy  # noqa: F401
    HAVE_NUMPY = True
except ImportError:
    HAVE_NUMPY = False

WRAPPER = r'''
import importlib.util, json, os, sys
HERE = sys.argv.pop(1)
FAKES = sys.argv.pop(1)
sys.path.insert(0, HERE)
import contract as C
spec = importlib.util.spec_from_file_location('build_relief', os.path.join(HERE, 'build-relief.py'))
br = importlib.util.module_from_spec(spec); spec.loader.exec_module(br)
patch = json.loads(os.environ.get('RELIEF_TEST_PATCH') or '{}')
if patch.get('nofsync'): os.fsync = lambda fd: None   # a test kills processes, never the machine: no flush needed
br.WORKER_CMD = [sys.executable, '-s', '-P', os.path.abspath(__file__), HERE, FAKES, '_worker']
if sys.argv[1:2] == ['_worker']:
    sys.path.insert(0, FAKES)
    if patch.get('host'):
        real = C.host_fingerprint
        C.host_fingerprint = lambda extra=None: {**real(extra), 'id': patch['host'], 'cpu': 'test CPU ' + patch['host']}
    sys.exit(br.worker_main())
C.LOCK_PATH = patch['lock']
if 'free' in patch: br.disk_free = lambda path: patch['free']
if 'mem' in patch: br.mem_available = lambda: patch['mem']
if patch.get('recycle') is not None: br.RECYCLE_AFTER = tuple(patch['recycle'])   # fresh workers cost a second each
sys.exit(br.main(sys.argv[1:]))
'''

FAKES = {}
FAKES['fakecommon.py'] = r'''
"""What every fake step shares: the test's actions and a digest of inputs."""
import hashlib, json, os, signal, time
import numpy as np
import contract as C

_N = {}


def _plan():
    p = os.environ.get('RELIEF_TEST_PLAN')
    if not p: return {}
    with open(p, encoding='utf-8') as f: return json.load(f)


def _count(step):
    f = os.path.join(os.environ['TMPDIR'], f'count-{step}')
    n = int(open(f).read()) + 1 if os.path.exists(f) else 1
    with open(f, 'w') as fh: fh.write(str(n))
    return n


def hook(ctx, step, at, rel=None):
    acts = [a for a in _plan().get('actions', []) if a['step'] == step]
    if not acts: return
    if at == 'start': _N[step] = _count(step)
    n = _N.get(step, 0)
    for a in acts:
        if a.get('at', 'end') != at or a.get('n', 1) not in (0, n): continue
        d = a['do']
        if d == 'kill':
            os.kill(os.getppid(), signal.SIGKILL); os._exit(9)
        if d == 'kill_mid':
            p = ctx.path(rel) + '.part'
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, 'wb') as f: f.write(b'half a file')
            os.kill(os.getppid(), signal.SIGKILL); os._exit(9)
        if d == 'stop_file':
            open(os.path.join(ctx.work, 'STOP'), 'w').close()
        if d == 'sleep':
            with open(os.path.join(os.environ['TMPDIR'], f'started-{step}'), 'w') as f: f.write(str(os.getpid()))
            time.sleep(a['s'])
        if d == 'alloc':
            x = np.ones(int(a['mb'] * 1e6 / 8)); x += 1
            time.sleep(a.get('s', 0))
        if d == 'raise':
            raise RuntimeError('a fake step failed for the test')
        if d == 'buildstop':
            raise C.BuildStop(a['code'], a['message'])
        if d == 'write_outside':
            with open(a['path'], 'w') as f: f.write('should never be written')


def digest(*parts):
    h = hashlib.sha256()
    for p in parts:
        h.update(p if isinstance(p, bytes) else json.dumps(p, sort_keys=True).encode()); h.update(b'|')
    return h.hexdigest()


def read(ctx, rel):
    with open(ctx.path(rel), 'rb') as f: return f.read()


def arr(hexdigest, dtype='uint8', shape=(4, 8)):
    a = np.frombuffer(bytes.fromhex(hexdigest), np.uint8).reshape(shape)
    return a.astype(dtype)


def done(rel, h, info=None):
    return {'outputs': {rel: h}, 'info': info or {}}
'''

FAKES['licence.py'] = r'''
from fakecommon import *


def gate(ctx):
    hook(ctx, 'licence', 'start')
    n = len(ctx.lock['tiles'])
    lic = {'format': 1, 'blank_licence': ctx.cfg['blank_licence'], 'tiles': n, 'licences': []}
    hook(ctx, 'licence', 'mid', C.LICENCES_FILE)
    out = {C.LICENCES_FILE: C.write_json(ctx.path(C.LICENCES_FILE), lic),
           C.CONTRIBUTORS_FILE: C.write_json(ctx.path(C.CONTRIBUTORS_FILE), {'format': 1, 'contributors': {'1': {'survey': 'T1'}}})}
    hook(ctx, 'licence', 'end')
    return {'outputs': out, 'info': {'tiles': n}}
'''

FAKES['water.py'] = r'''
from fakecommon import *


def water_tile(ctx, level, z, x, y):
    hook(ctx, 'water', 'start')
    rel = C.water_path(level, z, x, y)
    if level == 'fine':
        wet = (x + y) % 7 != 3
        d = digest('water', z, x, y)
    else:
        parts = [read(ctx, C.water_path('fine', *t)) for t in C.children(z, x, y, C.LEVELS['fine'].zt)
                 if os.path.exists(ctx.path(C.water_path('fine', *t)))]
        wet, d = bool(parts), digest('low water', z, x, y, *parts)
    if not wet:
        hook(ctx, 'water', 'end')
        return {'outputs': {}, 'info': {'dry': True}}
    hook(ctx, 'water', 'mid', rel)
    h = C.save_arrays(ctx.path(rel), count=arr(d) % 17, origin=np.array([y, x], np.int64))
    hook(ctx, 'water', 'end')
    return done(rel, h, {'dry': False})


def grid(ctx, level):
    hook(ctx, 'grid', 'start')
    L = C.level(level); box = ctx.lock_box()
    wet = [t for t in C.water_tiles(box, level) if os.path.exists(ctx.path(C.water_path(level, *t)))]
    bx0, by0, bx1, by1 = C.box_tiles(box, L.zb)
    blocks = C.yx_sorted({b for t in wet for b in C.children(*t, L.zb)
                          if bx0 <= b[1] < bx1 and by0 <= b[2] < by1 and (b[1] * 3 + b[2]) % 5 != 0})
    windows = C.yx_sorted({(L.zw, *C.window_of_block(b[1], b[2])) for b in blocks})
    g = {'format': 1, 'level': level, 'pz': L.pz, 'cell_m': 1.0, 'box': list(box), 'water': [list(t) for t in wet],
         'windows': [list(w) for w in windows], 'blocks': [list(b) for b in blocks], 'tiles': {}}
    rel = C.grid_path(level)
    hook(ctx, 'grid', 'mid', rel)
    h = C.write_json(ctx.path(rel), g)
    hook(ctx, 'grid', 'end')
    return done(rel, h, {'blocks': len(blocks), 'windows': len(windows)})


def _fine_water(ctx):
    return [read(ctx, C.water_path('fine', *t)) for t in C.water_tiles(ctx.lock_box(), 'fine')
            if os.path.exists(ctx.path(C.water_path('fine', *t)))]


def coverage(ctx):
    hook(ctx, 'coverage', 'start')
    d = digest('coverage', ctx.cfg['coverage'], *_fine_water(ctx))
    hook(ctx, 'coverage', 'mid', C.COVERAGE_FILE)
    h = C.save_arrays(ctx.path(C.COVERAGE_FILE), keep=arr(d) % 2, origin=np.zeros(2, np.int64))
    hook(ctx, 'coverage', 'end')
    return done(C.COVERAGE_FILE, h)


def coarse(ctx):
    hook(ctx, 'coarse', 'start')
    d = digest('coarse', ctx.cfg['prep'], read(ctx, C.LICENCES_FILE), *_fine_water(ctx))
    hook(ctx, 'coarse', 'mid', C.COARSE_FILE)
    h = C.save_arrays(ctx.path(C.COARSE_FILE), depth=arr(d, 'float32'), origin=np.zeros(2, np.int64))
    hook(ctx, 'coarse', 'end')
    return done(C.COARSE_FILE, h)
'''

FAKES['prep.py'] = r'''
from fakecommon import *


def prep_window(ctx, level, z, x, y):
    hook(ctx, 'prep', 'start')
    L = C.level(level)
    r0, c0, size = C.window_region(ctx.cfg, level, x, y)
    tiles = [(L.zt, tx, ty) for ty in range(r0 // C.WATER_PX, (r0 + size - 1) // C.WATER_PX + 1)
             for tx in range(c0 // C.WATER_PX, (c0 + size - 1) // C.WATER_PX + 1)]
    water = [read(ctx, C.water_path(level, *t)) for t in tiles if os.path.exists(ctx.path(C.water_path(level, *t)))]
    d = digest('prep', level, z, x, y, read(ctx, C.COARSE_FILE), read(ctx, C.CONTRIBUTORS_FILE), *water)
    rel = C.prep_path(level, z, x, y)
    hook(ctx, 'prep', 'mid', rel)
    h = C.save_arrays(ctx.path(rel), depth=arr(d, 'float32'), count=arr(d), origin=np.array([r0, c0], np.int64),
                      halo=np.array(256, np.int64))
    hook(ctx, 'prep', 'end')
    return done(rel, h, {'halo_px': 256})


def windows_agree(ctx, level, z, x, y):
    return {'agree': True, 'level': level, 'window': [z, x, y]}
'''

FAKES['render_block.py'] = r'''
from fakecommon import *


def scene(ctx, level):
    hook(ctx, 'scene', 'start')
    rel = C.scene_path(level)
    d = digest('scene', level, ctx.cfg['samples'], read(ctx, C.COARSE_FILE))
    hook(ctx, 'scene', 'mid', rel)
    h = C.write_json(ctx.path(rel), {'format': 1, 'level': level, 'flat_rgb': [1.0, 1.0, 1.0], 'digest': d})
    hook(ctx, 'scene', 'end')
    return done(rel, h, {'l_max_m': 1.0})


def render_block(ctx, level, z, x, y):
    hook(ctx, 'render', 'start')
    wx, wy = C.window_of_block(x, y)
    d = digest('render', level, z, x, y, ctx.cfg['samples'], os.environ.get('RELIEF_TEST_SALT', ''),
               read(ctx, C.prep_path(level, z - 2, wx, wy)), read(ctx, C.scene_path(level)), read(ctx, C.COARSE_FILE))
    rel = C.light_path(level, z, x, y)
    hook(ctx, 'render', 'mid', rel)
    h = C.save_arrays(ctx.path(rel), light=arr(d, 'float16'), origin=np.array([y, x], np.int64))
    hook(ctx, 'render', 'end')
    return done(rel, h, {'past_ring2': 0})
'''

FAKES['compose.py'] = r'''
from fakecommon import *


def _wet(ctx, level):
    return {tuple(b) for b in C.load_grid(ctx.work, level)['blocks']}


def block_aux(ctx, level, z, x, y):
    hook(ctx, 'aux', 'start')
    wx, wy = C.window_of_block(x, y)
    d = digest('aux', level, z, x, y, ctx.cfg['bundle'], read(ctx, C.prep_path(level, z - 2, wx, wy)))
    size = int(os.environ.get('RELIEF_TEST_AUX_BYTES', '0'))
    rel = C.aux_path(level, z, x, y)
    hook(ctx, 'aux', 'mid', rel)
    h = C.write_bytes(ctx.path(rel), d.encode() + bytes(size))
    hook(ctx, 'aux', 'end')
    return done(rel, h)


def finalise_block(ctx, level, z, x, y):
    hook(ctx, 'finalise', 'start')
    wet = _wet(ctx, level)
    lights = [read(ctx, C.light_path(level, z, bx, by)) for bx, by in [(x, y)] + C.neighbours(x, y) if (z, bx, by) in wet]
    d = digest('finalise', level, z, x, y, ctx.cfg['bundle'], ctx.cfg['mesh'], read(ctx, C.scene_path(level)), *lights)
    rel = C.shade_path(level, z, x, y)
    hook(ctx, 'finalise', 'mid', rel)
    h = C.write_bytes(ctx.path(rel), d.encode())
    hook(ctx, 'finalise', 'end')
    return done(rel, h, {'shade_clip_share': 0.0})


def compose_window(ctx, level, z, x, y):
    hook(ctx, 'compose', 'start')
    L = C.level(level); wet = _wet(ctx, level)
    cov = read(ctx, C.COVERAGE_FILE)
    out = {}
    parts = []
    for bx, by in C.blocks_of_window(x, y):
        if (L.zb, bx, by) not in wet: continue
        b = digest(read(ctx, C.shade_path(level, L.zb, bx, by)), read(ctx, C.aux_path(level, L.zb, bx, by)))
        parts.append(b)
        t = (L.pz, bx * 2, by * 2)
        rel = C.tile_path(*t)
        hook(ctx, 'compose', 'mid', rel)
        out[rel] = C.write_bytes(ctx.path(rel), digest('tile', t, b, cov, ctx.cfg['option'], ctx.cfg['webp']).encode())
    rel = C.sums_path(level, z, x, y)
    out[rel] = C.save_arrays(ctx.path(rel), sa=arr(digest('sums', *parts), 'int64'), n=np.array(64, np.int64))
    hook(ctx, 'compose', 'end')
    return {'outputs': out, 'info': {'tiles': len(out) - 1}}


def pyramid(ctx):
    hook(ctx, 'pyramid', 'start')
    src = 'low' if ctx.cfg['low_zoom'] == 'render' else 'fine'
    L = C.level(src)
    sums = [read(ctx, C.sums_path(src, *w)) for w in C.load_grid(ctx.work, src)['windows']
            if os.path.exists(ctx.path(C.sums_path(src, *w)))]
    t = (7, 36, 49)
    rel = C.tile_path(*t)
    hook(ctx, 'pyramid', 'mid', rel)
    h = C.write_bytes(ctx.path(rel), digest('pyramid', t, ctx.cfg['webp'], *sums).encode())
    hook(ctx, 'pyramid', 'end')
    return done(rel, h, {'windows': len(sums)})
'''

FAKES['pack.py'] = r'''
from fakecommon import *


def pack(ctx, records):
    hook(ctx, 'pack', 'start')
    tiles = sorted(p for r in records if r['step'] in ('compose', 'pyramid') for p in r['outputs'] if p.startswith('tiles/'))
    d = digest('pack', [r['unit'] for r in records], [r['step'] for r in records], *(read(ctx, p) for p in tiles))
    sel = {'box': list(ctx.box) if ctx.box else None, 'rows': list(ctx.rows) if ctx.rows else None}
    name = ('b-rows' if ctx.rows else 'top') + f'-{d[:8]}.pmtiles'
    out = {}
    hook(ctx, 'pack', 'mid', f'out/seafloor/{name}')
    out[f'out/seafloor/{name}'] = C.write_bytes(ctx.path(f'out/seafloor/{name}'), d.encode())
    out['out/seafloor/seafloor.json'] = C.write_json(ctx.path('out/seafloor/seafloor.json'), {'files': [name], 'selection': sel})
    out[C.OUT_BUILD] = C.write_json(ctx.path(C.OUT_BUILD), {'tiles': len(tiles), 'units': len(records)})
    hook(ctx, 'pack', 'end')
    return {'outputs': out, 'info': {'tiles': len(tiles)}}


def publish(ctx):
    dst = os.environ['RELIEF_TEST_PUBLISH']
    src = ctx.path('out/seafloor')
    for f in sorted(os.listdir(src)):
        with open(os.path.join(src, f), 'rb') as a, open(os.path.join(dst, f), 'wb') as b: b.write(a.read())
    return 'published ' + ', '.join(sorted(os.listdir(dst)))


if os.environ.get('RELIEF_TEST_PACK_READS_DONE'):   # README C6's pack(ctx), reading the records itself
    _pack = pack

    def pack(ctx):
        recs = []
        for step in ('licence', 'scene', 'prep', 'compose', 'pyramid'):
            d = ctx.path(os.path.join('done', step))
            for dirpath, _, files in sorted(os.walk(d)):
                for f in sorted(files):
                    with open(os.path.join(dirpath, f), encoding='utf-8') as fh: recs.append(json.load(fh))
        recs.sort(key=lambda r: (C.STEP_NAMES.index(r['step']), r['unit']))
        return _pack(ctx, recs)

if os.environ.get('RELIEF_TEST_NO_PACK'): del pack
'''

# The test box: z12 tiles x 1166-1167, y 1552-1559 (z10 rows 388 and 389).
_W, _N = C.tile_to_lonlat(1166, 1552, 12)
_E, _S = C.tile_to_lonlat(1168, 1560, 12)
BOX = [_W + 1e-7, _S + 1e-7, _E - 1e-7, _N - 1e-7]


def snapshot(work, tops=None):
    """Every file the build made, by path: bytes hashed; done records without their seconds and host."""
    out = {}
    for dirpath, dirs, files in os.walk(work):
        dirs.sort()
        rel_dir = os.path.relpath(dirpath, work)
        top = rel_dir.split(os.sep)[0]
        if top in ('log', 'run', 'tmp') or (tops and rel_dir != '.' and top not in tops): continue
        for f in sorted(files):
            p = os.path.join(dirpath, f); rel = os.path.relpath(p, work)
            if rel == 'STOP' or (tops and '/' not in rel): continue
            if top == 'done':
                with open(p, encoding='utf-8') as fh: r = json.load(fh)
                r.pop('seconds'); r.pop('host')
                out[rel] = r
            else:
                with open(p, 'rb') as fh: out[rel] = hashlib.sha256(fh.read()).hexdigest()
    return out


def load(*parts):
    with open(os.path.join(*parts), encoding='utf-8') as f: return json.load(f)


def text(*parts):
    with open(os.path.join(*parts), encoding='utf-8') as f: return f.read()


def alive(pid):
    try: return text(f'/proc/{pid}/stat').rsplit(')', 1)[1].split()[0] != 'Z'
    except OSError: return False


def records(work, step):
    d = os.path.join(work, 'done', step)
    out = []
    for dirpath, _, files in os.walk(d):
        out += [os.path.relpath(os.path.join(dirpath, f), d)[:-5] for f in files]
    return sorted(out)


def files_under(work, top):
    d = os.path.join(work, top)
    return sorted(os.path.relpath(os.path.join(p, f), d) for p, _, fs in os.walk(d) for f in fs)


@unittest.skipUnless(HAVE_NUMPY, 'numpy is not installed (run with the relief venv)')
class Runner(unittest.TestCase):
    ref = None

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(prefix='relief-runner-')
        t = cls.tmp.name
        cls.fakes = os.path.join(t, 'fakes'); os.makedirs(cls.fakes)
        for name, src in FAKES.items():
            with open(os.path.join(cls.fakes, name), 'w', encoding='utf-8') as f: f.write(textwrap.dedent(src))
        cls.wrapper = os.path.join(t, 'wrapper.py')
        with open(cls.wrapper, 'w', encoding='utf-8') as f: f.write(WRAPPER)
        cls.lock = os.path.join(t, 'inputs.lock.json')
        C.write_json(cls.lock, {'format': 1, 'box': BOX, 'tiles': [{'tile': 'T1'}, {'tile': 'T2'}]})
        cls.cache = os.path.join(t, 'cache'); os.makedirs(cls.cache)
        cfg = C.load_config()
        cfg['guards'] = {'min_free_gb': 0.0, 'min_mem_available_gb': 0.0, 'max_rss_gb': 2.0}
        cfg['verify'] = {'prep_windows': 2, 'render_windows': 1, 'max_blocks': 40, 'probe_blocks': 2}
        cls.cfg = cfg
        cls.config = cls.write_config('config', cfg)
        cls.n = 0
        cls.ref = cls.make_ref(cls.config)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    @classmethod
    def write_config(cls, name, cfg):
        p = os.path.join(cls.tmp.name, name + '.json')
        C.write_json(p, cfg)
        return p

    @classmethod
    def new_work(cls, name='w'):
        cls.n += 1
        return os.path.join(cls.tmp.name, f'{name}{cls.n}')

    @classmethod
    def run_cmd(cls, *args, work=None, config=None, plan=None, patch=None, env=None, timeout=300, popen=False):
        e = {k: v for k, v in os.environ.items() if not k.startswith('RELIEF_TEST')}
        e.update(C.DETERMINISTIC_ENV)
        e['RELIEF_TEST_PATCH'] = json.dumps({'lock': cls.lock, 'recycle': [], 'nofsync': True, **(patch or {})})
        if plan is not None:
            cls.n += 1
            p = os.path.join(cls.tmp.name, f'plan{cls.n}.json')
            C.write_json(p, plan)
            e['RELIEF_TEST_PLAN'] = p
        e.update(env or {})
        cmd = [sys.executable, '-I', cls.wrapper, HERE, cls.fakes, *args, '--config', config or cls.config,
               '--work', work or cls.new_work(), '--cache', cls.cache]
        if popen:
            return subprocess.Popen(cmd, env=e, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        return subprocess.run(cmd, env=e, capture_output=True, text=True, timeout=timeout)

    @classmethod
    def make_ref(cls, config):
        w = cls.new_work('ref')
        r = cls.run_cmd('build', work=w, config=config, patch={'recycle': None, 'nofsync': False})   # as a real build
        assert r.returncode == 0, r.stderr
        return w, snapshot(w)

    def build(self, work, *extra, code=0, **kw):
        r = self.run_cmd('build', *extra, work=work, **kw)
        self.assertEqual(r.returncode, code, f'build {extra} gave {r.returncode}, not {code}:\n{r.stderr[-4000:]}')
        return r

    def assertSameAsRef(self, work, ref=None):
        want = (ref or self.ref)[1]
        got = snapshot(work)
        self.assertEqual(sorted(got), sorted(want), 'a different set of files')
        for k in want: self.assertEqual(got[k], want[k], k)

    def no_leftover_processes(self, work):
        mark = f'NVR_RELIEF_WORK={os.path.realpath(work)}'.encode() + b'\0'
        deadline = time.time() + 10
        while True:
            left = []
            for d in os.listdir('/proc'):
                if not d.isdigit(): continue
                try:
                    with open(f'/proc/{d}/environ', 'rb') as f: env = f.read()
                except OSError:
                    continue
                if (b'\0' + env).find(b'\0' + mark) >= 0:
                    try:
                        with open(f'/proc/{d}/stat') as f: state = f.read().rsplit(')', 1)[1].split()[0]
                    except OSError:
                        continue
                    if state != 'Z': left.append(d)
            if not left or time.time() > deadline: break
            time.sleep(0.2)
        self.assertEqual(left, [], 'worker processes were left running')

    # --- a whole build -------------------------------------------------------------------

    def test_a_whole_build_runs_every_unit_once_and_leaves_no_prep_or_light(self):
        w, snap = self.ref
        units = {s: records(w, s) for s in C.STEP_NAMES}
        self.assertEqual(units['licence'], ['all'])
        self.assertEqual(units['pack'], ['all'])
        self.assertEqual(units['scene'], ['fine', 'low'])
        grid = C.load_grid(w, 'fine')
        self.assertEqual(units['render'], sorted([C.unit_id('fine', *b) for b in grid['blocks']]
                                                 + [C.unit_id('low', *b) for b in C.load_grid(w, 'low')['blocks']]))
        self.assertEqual(len(grid['windows']), 4)
        self.assertGreater(len(grid['blocks']), 30)
        self.assertEqual(files_under(w, 'prep'), [], 'prep files are deleted once their blocks are rendered and aux\'d')
        self.assertEqual(files_under(w, 'light'), [], 'lights are deleted once they and their neighbours are finalised')
        self.assertTrue(os.path.isfile(os.path.join(w, 'out', 'seafloor', 'seafloor.json')))
        for rel, rec in snap.items():
            if rel.startswith('done/'):
                self.assertEqual(set(rec), {'format', 'step', 'unit', 'key', 'outputs', 'info'})
        r = self.build(w)
        self.assertIn('0 units run', r.stderr)
        self.assertSameAsRef(w)

    def test_jobs_give_the_same_bytes(self):
        w = self.new_work()
        self.build(w, '--jobs', '3')
        self.assertSameAsRef(w)

    def test_pack_may_take_the_records_or_read_them(self):
        w = self.new_work()
        shutil.copytree(self.ref[0], w)
        os.remove(os.path.join(w, C.OUT_BUILD))   # pack is a leaf: a missing file runs it again
        r = self.build(w, env={'RELIEF_TEST_PACK_READS_DONE': '1'})
        self.assertIn('1 unit run', r.stderr)
        self.assertSameAsRef(w)
        r = self.run_cmd('verify', work=w, env={'RELIEF_TEST_PACK_READS_DONE': '1'})
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(load(w, C.VERIFY_FILE)['pack']['result'], 'same')

    def test_until_stops_after_that_step(self):
        w = self.new_work()
        r = self.build(w, '--until', 'grid')
        self.assertIn('--until', r.stderr)
        self.assertEqual(records(w, 'prep'), [])
        self.assertEqual(records(w, 'grid'), ['fine', 'low'])
        self.assertEqual(records(w, 'coverage'), [])
        r = self.build(w, '--until', 'render')
        self.assertTrue(records(w, 'render'))
        self.assertEqual(records(w, 'aux'), [])
        self.build(w)
        self.assertSameAsRef(w)

    # --- kills and clean stops ---------------------------------------------------------------

    def kill_and_resume(self, steps):
        for step in steps:
            with self.subTest(step=step):
                w = self.new_work('kill')
                n = 2 if step in ('water', 'render', 'aux', 'finalise', 'compose', 'prep') else 1
                r = self.run_cmd('build', work=w, plan={'actions': [{'step': step, 'n': n, 'at': 'end', 'do': 'kill'}]})
                self.assertEqual(r.returncode, -signal.SIGKILL, r.stderr[-2000:])
                self.no_leftover_processes(w)
                self.build(w)
                self.assertSameAsRef(w)
                self.no_leftover_processes(w)

    # A kill after each of the 13 unit types (C.STEPS), in three tests to keep each under a minute.
    def test_a_kill_after_a_licence_water_grid_coverage_or_coarse_unit_resumes_to_the_same_outputs(self):
        self.kill_and_resume(('licence', 'water', 'grid', 'coverage', 'coarse'))

    def test_a_kill_after_a_prep_scene_render_or_aux_unit_resumes_to_the_same_outputs(self):
        self.kill_and_resume(('prep', 'scene', 'render', 'aux'))

    def test_a_kill_after_a_finalise_compose_pyramid_or_pack_unit_resumes_to_the_same_outputs(self):
        self.kill_and_resume(('finalise', 'compose', 'pyramid', 'pack'))
        covered = {'licence', 'water', 'grid', 'coverage', 'coarse', 'prep', 'scene', 'render', 'aux', 'finalise', 'compose',
                   'pyramid', 'pack'}
        self.assertEqual(covered, set(C.STEP_NAMES), 'every unit type is killed in one of the three tests')

    def test_a_kill_mid_write_or_just_after_a_record_resumes_to_the_same_outputs(self):
        for step, at, do in (('water', 'mid', 'kill_mid'), ('prep', 'mid', 'kill_mid'), ('render', 'mid', 'kill_mid'),
                             ('compose', 'mid', 'kill_mid'), ('pack', 'mid', 'kill_mid'), ('finalise', 'start', 'kill')):
            with self.subTest(step=step, at=at):
                w = self.new_work('kmid')
                n = 1 if step in ('water', 'pack') else 2   # the second water tile is dry: it writes nothing
                r = self.run_cmd('build', work=w, plan={'actions': [{'step': step, 'n': n, 'at': at, 'do': do}]})
                self.assertEqual(r.returncode, -signal.SIGKILL, r.stderr[-2000:])
                if do == 'kill_mid':
                    parts = [f for f in (os.path.join(p, f) for p, _, fs in os.walk(w) for f in fs) if f.endswith('.part')]
                    self.assertTrue(parts, 'the fake left half a file')
                self.build(w)
                parts = [f for p, _, fs in os.walk(w) for f in fs if f.endswith('.part')]
                self.assertEqual(parts, [], 'half-written files are removed at the start')
                self.assertSameAsRef(w)

    def test_a_stop_file_stops_after_the_unit_in_hand_with_exit_75(self):
        w = self.new_work()
        r = self.build(w, code=75, plan={'actions': [{'step': 'render', 'n': 3, 'at': 'end', 'do': 'stop_file'}]})
        self.assertIn('STOP file', r.stderr)
        self.assertEqual(len(r.stderr.strip().splitlines()[-1].split('\n')), 1)
        self.assertEqual(len(records(w, 'render')), 3, 'the unit in hand is finished and recorded')
        self.assertTrue(os.path.exists(os.path.join(w, 'STOP')))
        st = self.run_cmd('status', '--json', work=w)
        self.assertEqual(st.returncode, 0, st.stderr)
        s = json.loads(st.stdout)
        self.assertEqual(s['last']['code'], 75)
        self.assertIn('STOP', s['last']['message'])
        self.assertEqual(s['blocks']['done'], 3)
        self.assertEqual(s['blocks']['done'] + s['blocks']['left'], s['blocks']['total'])
        self.assertEqual(s['blocks']['total'], len(records(self.ref[0], 'render')))
        self.assertGreater(s['time_left_s'], 0)
        self.assertIsNotNone(s['steps']['render']['mean_seconds'])
        txt = self.run_cmd('status', work=w).stdout
        self.assertIn('Blocks: 3 done', txt)
        self.assertIn('Time left: about', txt)
        self.assertIn('STOP', txt)
        self.build(w)
        self.assertFalse(os.path.exists(os.path.join(w, 'STOP')), 'the STOP file is removed at the start')
        self.assertSameAsRef(w)
        s = json.loads(self.run_cmd('status', '--json', work=w).stdout)
        self.assertEqual(s['blocks']['left'], 0)
        self.assertEqual(s['last']['code'], 0)

    def test_max_hours_stops_with_exit_75(self):
        w = self.new_work()
        r = self.build(w, '--max-hours', '0', code=75)
        self.assertIn('--max-hours', r.stderr)
        self.assertEqual(records(w, 'licence'), [], 'no unit starts after the time is up')
        r = self.build(w, '--max-hours', '0.0004', code=75, plan={'actions': [{'step': 'water', 'n': 0, 'at': 'start', 'do': 'sleep', 's': 0.3}]})
        self.assertIn('--max-hours', r.stderr)
        self.assertTrue(records(w, 'water'))
        self.assertLess(len(records(w, 'water')), len(records(self.ref[0], 'water')))
        self.build(w)
        self.assertSameAsRef(w)

    def test_sigterm_stops_the_worker_drops_the_unit_and_exits_75(self):
        w = self.new_work()
        p = self.run_cmd('build', work=w, popen=True, plan={'actions': [{'step': 'render', 'n': 2, 'at': 'start', 'do': 'sleep', 's': 120}]})
        marker = os.path.join(w, 'tmp', 'started-render')
        deadline = time.time() + 120
        while not os.path.exists(marker) and time.time() < deadline and p.poll() is None: time.sleep(0.1)
        self.assertTrue(os.path.exists(marker), 'the fake render did not start')
        time.sleep(0.3)
        with open(marker) as f: pid = int(f.read())
        t0 = time.time()
        p.send_signal(signal.SIGTERM)
        out, err = p.communicate(timeout=30)
        self.assertEqual(p.returncode, 75, err[-3000:])
        self.assertLess(time.time() - t0, 10)
        self.assertIn('SIGTERM', err)
        self.assertFalse(alive(pid), 'the worker (and so its Blender) was stopped')
        self.assertEqual(len(records(w, 'render')), 1, 'the unit in hand is dropped')
        self.no_leftover_processes(w)
        self.build(w)
        self.assertSameAsRef(w)

    # --- guards -------------------------------------------------------------------------------

    def guard_config(self, name, **guards):
        cfg = copy.deepcopy(self.cfg)
        cfg['guards'].update(guards)
        return self.write_config(name, cfg)

    def test_the_disk_and_memory_guards_stop_with_plain_messages(self):
        r = self.build(self.new_work(), code=74, config=self.guard_config('disk', min_free_gb=1.0), patch={'free': 5 * 10 ** 8})
        self.assertIn('only 0.5 GB is free on the disk', r.stderr)
        self.assertIn('guards.min_free_gb', r.stderr)
        r = self.build(self.new_work(), code=74, config=self.guard_config('mem', min_mem_available_gb=4.0), patch={'mem': 10 ** 9})
        self.assertIn('only 1.0 GB of memory is available', r.stderr)
        w = self.new_work()
        r = self.build(w, code=74, config=self.guard_config('rss', max_rss_gb=0.25),
                       plan={'actions': [{'step': 'prep', 'n': 1, 'at': 'start', 'do': 'alloc', 'mb': 400, 's': 3}]})
        self.assertIn('guards.max_rss_gb', r.stderr)
        self.assertEqual(records(w, 'prep'), [], 'a unit stopped for its memory is not recorded')
        self.no_leftover_processes(w)
        w = self.new_work()
        r = self.build(w, code=74, config=self.guard_config('proj', min_free_gb=0.001), patch={'free': 3 * 10 ** 6},
                       env={'RELIEF_TEST_AUX_BYTES': '200000'})
        self.assertIn('needs about', r.stderr)
        self.assertIn('an estimate', r.stderr)
        self.assertGreaterEqual(len(records(w, 'aux')), 20)
        r = self.build(w)   # with room again it carries on
        self.assertEqual(len(records(w, 'aux')), len(records(self.ref[0], 'aux')))

    def test_a_second_build_in_the_same_folder_is_refused(self):
        w = self.new_work()
        os.makedirs(os.path.join(w, 'run'))
        fd = os.open(os.path.join(w, 'run', 'runner.lock'), os.O_RDWR | os.O_CREAT)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            r = self.build(w, code=74)
            self.assertIn('another build-relief.py', r.stderr)
        finally:
            os.close(fd)

    # --- making deleted files again ---------------------------------------------------------------

    def test_a_look_change_makes_deleted_lights_again_and_matches_a_clean_build(self):
        cfg2 = copy.deepcopy(self.cfg); cfg2['bundle']['shade_gamma'] = 2.4
        config2 = self.write_config('gamma', cfg2)
        ref2 = self.make_ref(config2)
        w = self.new_work()
        shutil.copytree(self.ref[0], w)
        r = self.build(w, config=config2)
        self.assertIn('made again', r.stderr)
        self.assertSameAsRef(w, ref2)
        self.assertEqual(files_under(w, 'light'), [])
        # The renders were not redone as units: their records are the old ones.
        for rel, rec in self.ref[1].items():
            if rel.startswith('done/render/'): self.assertEqual(snapshot(w)[rel], rec)

    def test_files_made_again_with_other_bytes_stop_the_build(self):
        cfg2 = copy.deepcopy(self.cfg); cfg2['bundle']['shade_gamma'] = 2.4
        config2 = self.write_config('gamma2', cfg2)
        w = self.new_work()
        shutil.copytree(self.ref[0], w)
        r = self.build(w, code=1, config=config2, env={'RELIEF_TEST_SALT': 'other machine'})
        self.assertIn('does not match the bytes it was first made with', r.stderr)
        self.assertIn('--accept-host-change', r.stderr)
        snap = snapshot(w)
        for rel, rec in self.ref[1].items():   # no render or finalise record changed, no shade file either
            if rel.startswith(('done/render/', 'done/finalise/')) or rel.endswith('.shade.webp'): self.assertEqual(snap[rel], rec, rel)
        self.assertEqual(files_under(w, 'light'), [], 'the light made again is not moved in')
        r = self.build(w, '--accept-host-change', config=config2, env={'RELIEF_TEST_SALT': 'other machine'})
        hosts = load(w, C.HOSTS_FILE)
        self.assertTrue(hosts['host_change'])
        snap = snapshot(w)
        renders = [k for k in snap if k.startswith('done/render/')]
        self.assertTrue(renders)
        self.assertTrue(all(snap[k] != self.ref[1][k] for k in renders), 'each light was made again and re-recorded')
        self.assertEqual(files_under(w, 'light'), [])
        r = self.build(w, config=config2, env={'RELIEF_TEST_SALT': 'other machine'})
        self.assertIn('0 units run', r.stderr)
        # The same, built from nothing on the 'other machine', gives the same bytes.
        w2 = self.new_work()
        self.build(w2, config=config2, env={'RELIEF_TEST_SALT': 'other machine'})
        tops = ('done', 'bundle', 'tiles', 'sums', 'out')
        self.assertEqual(snapshot(w, tops=tops), snapshot(w2, tops=tops))

    def test_clean_removes_what_no_unit_needs_and_the_build_makes_it_again(self):
        w = self.new_work()
        self.build(w, code=75, plan={'actions': [{'step': 'render', 'n': 5, 'at': 'end', 'do': 'stop_file'}]})
        self.assertTrue(files_under(w, 'prep'))
        os.makedirs(os.path.join(w, 'tmp', 'junk')); open(os.path.join(w, 'tmp', 'junk', 'x'), 'w').close()
        r = self.run_cmd('clean', work=w)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(os.listdir(os.path.join(w, 'tmp')), [])
        self.assertTrue(files_under(w, 'prep'), 'prep still needed by renders not yet done stays')
        r = self.run_cmd('clean', '--all', work=w)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(sorted(set(os.listdir(w)) - {'done', 'bundle', 'out', 'run', 'log', 'grid', 'tmp'}), [])
        self.assertTrue(records(w, 'render'))
        r = self.build(w)
        self.assertIn('made again', r.stderr)
        tops = ('done', 'bundle', 'tiles', 'sums', 'out')
        self.assertEqual(snapshot(w, tops=tops), snapshot(self.ref[0], tops=tops))
        # After a finished build, clean --all leaves the archives and a build has nothing to do.
        self.assertEqual(self.run_cmd('clean', '--all', work=w).returncode, 0)
        self.assertEqual(sorted(os.listdir(w)), ['bundle', 'done', 'grid', 'log', 'out', 'run', 'tmp'])
        r = self.build(w)
        self.assertIn('0 units run', r.stderr)
        self.assertEqual(snapshot(w, tops=('out',)), snapshot(self.ref[0], tops=('out',)))

    # --- the host probe ---------------------------------------------------------------------------------

    def test_a_new_machine_renders_probe_blocks_first(self):
        w = self.new_work()
        self.build(w, code=75, plan={'actions': [{'step': 'render', 'n': 3, 'at': 'end', 'do': 'stop_file'}]})
        r = self.build(w, patch={'host': 'b' * 16})
        self.assertIn('probe passed', r.stderr)
        hosts = load(os.path.join(w, C.HOSTS_FILE))
        self.assertEqual(hosts['hosts']['b' * 16]['probe'], 'passed')
        self.assertEqual(hosts['host_change'], [])
        self.assertSameAsRef(w)
        w = self.new_work()
        self.build(w, code=75, plan={'actions': [{'step': 'render', 'n': 3, 'at': 'end', 'do': 'stop_file'}]})
        r = self.build(w, code=1, patch={'host': 'c' * 16}, env={'RELIEF_TEST_SALT': 'other cpu'})
        self.assertIn('renders different bytes', r.stderr)
        self.assertIn('--accept-host-change', r.stderr)
        self.assertEqual(len(records(w, 'render')), 3, 'nothing is rendered on a machine that failed the probe')
        r = self.build(w, '--accept-host-change', patch={'host': 'c' * 16}, env={'RELIEF_TEST_SALT': 'other cpu'})
        hosts = load(os.path.join(w, C.HOSTS_FILE))
        self.assertEqual(hosts['hosts']['c' * 16]['probe'], 'accepted')
        self.assertEqual([h['id'] for h in hosts['host_change']], ['c' * 16])

    # --- pilots and shards ------------------------------------------------------------------------------

    def test_a_pilot_writes_only_in_its_work_folder_and_publish_refuses_it(self):
        def tree(*parts):
            root = os.path.join(C.REPO, *parts)
            out = {}
            for p, dirs, fs in os.walk(root):
                dirs[:] = [d for d in dirs if d != '__pycache__']
                for f in fs:
                    st = os.stat(os.path.join(p, f))
                    out[os.path.relpath(os.path.join(p, f), C.REPO)] = (st.st_size, st.st_mtime_ns)
            return out
        before = (tree('site'), tree('tools', 'relief'))
        pub = os.path.join(self.tmp.name, 'published'); os.makedirs(pub, exist_ok=True)
        # The first fine window (z11 583, 776) only.
        w0, n0 = C.tile_to_lonlat(583, 776, 11)[0], C.tile_to_lonlat(583, 776, 11)[1]
        e0, s0 = C.tile_to_lonlat(584, 777, 11)
        box = f'{w0 + 1e-6},{s0 + 1e-6},{e0 - 1e-6},{n0 - 1e-6}'
        w = self.new_work('pilot')
        r = self.build(w, '--box', box)
        self.assertIn('pilot done', r.stderr)
        self.assertEqual(load(os.path.join(w, 'run', 'pilot.json'))['box'], [float(v) for v in box.split(',')])
        self.assertEqual(records(w, 'compose'), ['fine/11-583-776', 'low/8-72-97'])
        fine_blocks = [b for b in records(w, 'finalise') if b.startswith('fine/')]
        self.assertTrue(fine_blocks and all(C.window_of_block(*C.parse_unit(b)[2:]) == (583, 776) for b in fine_blocks))
        rendered = [C.parse_unit(b) for b in records(w, 'render') if b.startswith('fine/')]
        self.assertTrue(any(C.window_of_block(x, y) != (583, 776) for _, _, x, y in rendered), 'the ring past the window is rendered')
        self.assertEqual(load(os.path.join(w, 'out', 'seafloor', 'seafloor.json'))['selection']['box'],
                         [float(v) for v in box.split(',')])
        for rel in snapshot(w):   # what the pilot made is what the whole build makes
            if rel in self.ref[1] and not rel.startswith(('done/pack', 'done/pyramid', 'out/', 'tiles/7/')):
                self.assertEqual(snapshot(w)[rel], self.ref[1][rel], rel)
        r = self.run_cmd('publish', work=w, env={'RELIEF_TEST_PUBLISH': pub})
        self.assertEqual(r.returncode, 1, r.stderr)
        self.assertIn('pilot', r.stderr)
        self.assertEqual(os.listdir(pub), [])
        self.assertEqual((tree('site'), tree('tools', 'relief')), before, 'a pilot never writes site/ or tools/relief')
        # A step that tries to write outside the work folder is stopped and the file is never made.
        outside = os.path.join(self.tmp.name, 'outside', 'x.txt'); os.makedirs(os.path.dirname(outside), exist_ok=True)
        r = self.build(self.new_work(), '--box', box, code=70,
                       plan={'actions': [{'step': 'coverage', 'n': 1, 'at': 'start', 'do': 'write_outside', 'path': outside}]})
        self.assertIn('only inside the work folder', r.stderr)
        self.assertFalse(os.path.exists(outside))
        # The whole build in the same folder uses the pilot's units, then publish works.
        r = self.build(w)
        self.assertFalse(os.path.exists(os.path.join(w, 'run', 'pilot.json')))
        self.assertSameAsRef(w)
        r = self.run_cmd('publish', work=w, env={'RELIEF_TEST_PUBLISH': pub})
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertTrue(os.listdir(pub))

    def test_shards_build_their_rows_and_agree_on_the_rows_they_share(self):
        cfg = copy.deepcopy(self.cfg); cfg['pack']['bands'] = [[388, 388], [389, 389]]
        config = self.write_config('bands', cfg)
        wa, wb = self.new_work('shardA'), self.new_work('shardB')
        r = self.build(wa, '--rows', '388:388', config=config)
        self.assertIn('shard of z10 rows 388 to 388 done', r.stderr)
        self.build(wb, '--rows', '389:389', config=config)
        for w, rows in ((wa, (388, 388)), (wb, (389, 389))):
            comp = records(w, 'compose')
            self.assertTrue(comp)
            self.assertTrue(all(c.startswith('fine/') and rows[0] <= C.z10_row(11, C.parse_unit(c)[3]) <= rows[1] for c in comp), comp)
            self.assertEqual(records(w, 'pyramid'), [], 'a shard leaves the top file')
            self.assertFalse([u for u in records(w, 'render') if u.startswith('low/')])
            block_rows = {C.parse_unit(u)[3] for u in records(w, 'render')}
            inside = {y for y in block_rows if rows[0] <= y >> 3 <= rows[1]}
            self.assertEqual(len(block_rows - inside), 1, 'one block row past the shard\'s edge is rendered')
            self.assertEqual(load(os.path.join(w, 'out', 'seafloor', 'seafloor.json'))['selection']['rows'], list(rows))
            for rel, h in snapshot(w, tops=('bundle',)).items():   # the shards' bundles are the whole build's
                self.assertEqual(h, self.ref[1][rel], rel)
        r = self.run_cmd('shards', wa, wb)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn('the shards agree', r.stdout)
        p = os.path.join(wb, 'run', 'shard.json')
        sh = load(p)
        uid = sorted(set(sh['edges']) & set(load(os.path.join(wa, 'run', 'shard.json'))['edges']))[0]
        sh['edges'][uid]['outputs'] = {k: '0' * 64 for k in sh['edges'][uid]['outputs']}
        C.write_json(p, sh)
        r = self.run_cmd('shards', wa, wb)
        self.assertEqual(r.returncode, 1)
        self.assertIn('different bytes', r.stderr)
        r = self.run_cmd('publish', work=wa, env={'RELIEF_TEST_PUBLISH': self.tmp.name})
        self.assertEqual(r.returncode, 1)
        self.assertIn('shard', r.stderr)
        # Rows must be whole pinned bands inside the box.
        self.assertEqual(self.run_cmd('build', '--rows', '388:388').returncode, 2, 'bands not pinned')
        cfg['pack']['bands'] = [[388, 389]]
        one = self.write_config('oneband', cfg)
        self.assertEqual(self.run_cmd('build', '--rows', '388:388', config=one).returncode, 2, 'half a band')
        self.assertEqual(self.run_cmd('build', '--rows', '380:388', config=config).returncode, 2, 'outside the box')

    # --- verify ------------------------------------------------------------------------------------------

    def test_verify_makes_parts_again_and_compares_every_byte(self):
        w = self.new_work()
        shutil.copytree(self.ref[0], w)
        r = self.run_cmd('verify', work=w)
        self.assertEqual(r.returncode, 0, r.stderr)
        v = load(os.path.join(w, C.VERIFY_FILE))
        self.assertTrue(v['passed'])
        self.assertEqual(v['pack']['result'], 'same')
        self.assertEqual(len(v['prep']), 2)
        self.assertTrue(all(x['result'] == 'agree' for x in v['windows_agree']))
        self.assertTrue(any(x['step'] == 'render' for x in v['render']))
        self.assertTrue(any(x['step'] == 'compose' for x in v['render']))
        self.assertTrue(all(x['result'] == 'same' for x in v['render']))
        tops = ('done', 'bundle', 'tiles', 'sums', 'out')
        self.assertEqual(snapshot(w, tops=tops), snapshot(self.ref[0], tops=tops), 'verify changes nothing')
        r = self.run_cmd('verify', work=w, env={'RELIEF_TEST_SALT': 'drift'})
        self.assertEqual(r.returncode, 1)
        self.assertIn('verify failed', r.stderr)
        self.assertFalse(load(os.path.join(w, C.VERIFY_FILE))['passed'])

    # --- exit codes -----------------------------------------------------------------------------------------

    def test_exit_codes(self):
        cfg = copy.deepcopy(self.cfg); del cfg['option']
        r = self.run_cmd('build', config=self.write_config('bad', cfg))
        self.assertEqual(r.returncode, C.EXIT_USAGE); self.assertIn('option is missing', r.stderr)
        r = self.run_cmd('build', patch={'lock': os.path.join(self.tmp.name, 'no-lock.json')})
        self.assertEqual(r.returncode, C.EXIT_MISSING); self.assertIn('run build-relief.py lock first', r.stderr)
        for extra in (['--box', '1,2,3'], ['--box', '-76.5,38,-76.4,39', '--rows', '388:388'], ['--box', '10,10,11,11'],
                      ['--rows', 'a:b'], ['--jobs', '0'], ['--until', 'nothing']):
            self.assertEqual(self.run_cmd('build', *extra).returncode, C.EXIT_USAGE, extra)
        w = self.new_work()
        r = self.build(w, code=1, plan={'actions': [{'step': 'coarse', 'at': 'start', 'do': 'buildstop', 'code': 1,
                                                     'message': 'refused for the test'}]})
        self.assertIn('coarse all: refused for the test', r.stderr)
        self.assertEqual(records(w, 'coarse'), [])
        r = self.build(w, code=70, plan={'actions': [{'step': 'coarse', 'at': 'start', 'do': 'raise'}]})
        self.assertIn('failed with an error in its code', r.stderr)
        self.assertEqual(records(w, 'coarse'), [])
        self.assertIn('a fake step failed for the test', text(w, 'log', 'build.log'))
        r = self.build(w, code=3, env={'RELIEF_TEST_NO_PACK': '1'})
        self.assertIn('pack', r.stderr)
        self.build(w)
        self.assertSameAsRef(w)
        self.assertEqual(self.run_cmd('status', work=self.new_work()).returncode, 0)


class Plain(unittest.TestCase):
    """Parts that need no numpy."""

    def load(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location('build_relief_plain', RUNNER)
        br = importlib.util.module_from_spec(spec); spec.loader.exec_module(br)
        return br

    def test_the_order_keeps_each_unit_after_what_it_needs_and_few_lights_alive(self):
        br = self.load()
        cfg = C.load_config()
        L = C.level('fine')
        tiles = [t for t in C.water_tiles(BOX, 'fine')]
        blocks = C.yx_sorted({b for t in tiles for b in C.children(*t, L.zb)})
        windows = C.yx_sorted({(L.zw, *C.window_of_block(b[1], b[2])) for b in blocks})
        lb = C.yx_sorted({(10, x >> 3, y >> 3) for _, x, y in blocks})
        grids = {'fine': {'windows': [list(w) for w in windows], 'blocks': [list(b) for b in blocks]},
                 'low': {'windows': [[8, 72, 97]], 'blocks': [list(b) for b in lb]}}
        plan = br.Plan(cfg, tuple(BOX), grids, br.Selection())
        pos = plan.position
        for u in plan.units:
            for n in plan.needs[u]: self.assertLess(pos[n], pos[u], (u, n))
        self.assertEqual(plan.units[-1], ('pack', 'all'))
        # Walk the order: lights alive at once stay within about one window row of blocks.
        alive, peak = set(), 0
        for u in plan.units:
            if u[0] == 'render': alive.add(u)
            if u[0] == 'finalise':
                for t in list(alive):
                    if all(pos[c] <= pos[u] for c in plan.consumers[t]): alive.discard(t)
            peak = max(peak, len(alive))
        self.assertLessEqual(peak, 2 * 4 * 4 + 8, 'lights alive at once')
        self.assertEqual([u[0] for u in plan.units[:1]], ['licence'])

    def test_spread_picks_first_last_and_between(self):
        br = self.load()
        self.assertEqual(br._spread(list(range(10)), 3), [0, 4, 9])   # round(4.5) is 4 in Python
        self.assertEqual(br._spread(list(range(3)), 5), [0, 1, 2])
        self.assertEqual(br._spread([], 2), [])
        self.assertEqual(br._spread(list(range(5)), 1), [2])

    def test_output_paths_must_stay_in_the_step_folders(self):
        br = self.load()
        for ok in ('light/fine/13-1-2.npz', 'tiles/14/1/2.webp', 'out/seafloor/top-00000000.pmtiles'):
            self.assertTrue(br._out_path_ok(ok), ok)
        for bad in ('/etc/x', '../x', 'done/render/x.json', 'run/hosts.json', 'tmp/x', 'log/build.log', 'a/../b', 'STOP', ''):
            self.assertFalse(br._out_path_ok(bad), bad)


if __name__ == '__main__':
    unittest.main()
