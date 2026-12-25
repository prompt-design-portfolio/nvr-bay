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


def format_tally(licences_list, blank_licence):   # P4's licence.format_tally
    return '\n'.join([f'Licences of the BlueTopo cells (blank_licence {blank_licence}):']
                     + [f'  {x["licence"]:<12} {x["share_of_cells"]:.6f}' for x in licences_list])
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
    L = C.level(level); box = ctx.box or ctx.lock_box()   # as water.py: a local pilot's area, else the lock's box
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
    return [read(ctx, C.water_path('fine', *t)) for t in C.water_tiles(ctx.box or ctx.lock_box(), 'fine')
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


if os.environ.get('RELIEF_TEST_NO_AGREE'): del windows_agree   # P6's prep.py has none yet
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
    if os.environ.get('RELIEF_TEST_COUNT_PREP') and os.path.realpath(ctx.work) == os.environ['RELIEF_TEST_COUNT_WORK']:
        n = sum(len(fs) for _, _, fs in os.walk(ctx.path('prep')))   # prep files on disk now, in the real work folder
        with open(ctx.path(os.path.join(C.TMP_DIR, 'prep-count')), 'a') as f: f.write(f'{n}\n')   # the worker writes only in the work folder
    wet = _wet(ctx, level)
    # As compose.py: in a pilot told its box, a neighbour with no light is left out (the pilot did not render it).
    lights = [read(ctx, C.light_path(level, z, bx, by)) for bx, by in [(x, y)] + C.neighbours(x, y) if (z, bx, by) in wet
              and not (ctx.box is not None and (bx, by) != (x, y) and not os.path.exists(ctx.path(C.light_path(level, z, bx, by))))]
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
        if ctx.box is not None and not C.tile_meets_box(L.zb, bx, by, ctx.box): continue   # as compose.py: a local pilot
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
    sums = []
    for w in C.load_grid(ctx.work, src)['windows']:   # as P8's: every wet window of the grid, a missing one stops it ...
        if ctx.box is not None:                        # ... but a pilot's pyramid reads only the windows that meet its box
            W, S, E, N = ctx.box; ww, s, e, n = C.tile_bounds_lonlat(*w)
            if not (ww < E and e > W and s < N and n > S): continue
        rel = C.sums_path(src, *w)
        if not os.path.exists(ctx.path(rel)): raise C.BuildStop(C.EXIT_MISSING, f'{rel} is missing (ctx.box {ctx.box})')
        sums.append(read(ctx, rel))
    t = (7, 36, 49)
    rel = C.tile_path(*t)
    hook(ctx, 'pyramid', 'mid', rel)
    h = C.write_bytes(ctx.path(rel), digest('pyramid', t, ctx.cfg['webp'], *sums).encode())
    hook(ctx, 'pyramid', 'end')
    return done(rel, h, {'windows': len(sums)})
'''

FAKES['pack.py'] = r'''
# Like P9's pack.py: a top file (zooms 7 to 11) and one band per pinned band (else per
# z10 row), each named after its bytes. A shard packs only its bands, with a shard.json;
# join puts the shards' bands, unchanged, beside a top file packed from this folder's
# tiles. build.json counts every record in done/ by host, as P9's _all_records and
# _hosts did (s2/P9 7fabaa2), so a pack made again must see the done/ it first saw.
from fakecommon import *


def _zxy(rel):
    z, x, y = rel[len('tiles/'):-len('.webp')].split('/')
    return int(z), int(x), int(y)


def _band_list(ctx):
    b = ctx.cfg['pack']['bands']
    if b != 'auto': return [list(r) for r in b]
    _, y0, _, y1 = C.box_tiles(ctx.lock_box(), C.BAND_ZOOM)
    return [[r, r] for r in range(y0, y1)]


def _archive(ctx, part, tiles):
    d = digest('archive', part, *(v for t, rel in tiles for v in (list(t), read(ctx, rel))))
    return f'{part}-{d[:8]}.pmtiles', d.encode()


def _put(ctx, out, name, data):
    rel = f'{C.OUT_SEAFLOOR}/{name}'
    out[rel] = C.write_bytes(ctx.path(rel), data)


def _keep_only(ctx, keep):
    d = ctx.path(C.OUT_SEAFLOOR)
    for f in sorted(os.listdir(d)):
        if f not in keep: os.remove(os.path.join(d, f))


def _records_on_disk(ctx):
    out = []
    for dirpath, dirs, files in os.walk(ctx.path('done')):
        dirs.sort()
        for f in sorted(files):
            with open(os.path.join(dirpath, f), encoding='utf-8') as fh: out.append(json.load(fh))
    return out


def _finish(ctx, out, names, extra=None):
    out[f'{C.OUT_SEAFLOOR}/seafloor.json'] = C.write_json(ctx.path(f'{C.OUT_SEAFLOOR}/seafloor.json'), {'files': names, **(extra or {})})
    _keep_only(ctx, set(names) | {'seafloor.json'})
    recs = _records_on_disk(ctx)
    hosts = {}
    for r in recs: hosts[r.get('host')] = hosts.get(r.get('host'), 0) + 1
    out[C.OUT_BUILD] = C.write_json(ctx.path(C.OUT_BUILD), {'files': names, 'records': len(recs), 'hosts': hosts, 'verify': None})
    return out


def pack(ctx, records):
    hook(ctx, 'pack', 'start')
    tiles = sorted((_zxy(p), p) for p in {p for r in records if r['step'] in ('compose', 'pyramid')
                                          for p in r['outputs'] if p.startswith('tiles/')})
    out, names, files = {}, [], []
    hook(ctx, 'pack', 'mid', f'{C.OUT_SEAFLOOR}/top.part-test')
    if ctx.rows is None:
        name, data = _archive(ctx, 'top', [t for t in tiles if t[0][0] <= 11])
        _put(ctx, out, name, data); names.append(name)
    for i, b in enumerate(_band_list(ctx), 1):
        if ctx.rows is not None and not (ctx.rows[0] <= b[0] and b[1] <= ctx.rows[1]): continue
        name, data = _archive(ctx, f'b{i}', [t for t in tiles if t[0][0] >= 12 and b[0] <= C.z10_row(t[0][0], t[0][2]) <= b[1]])
        _put(ctx, out, name, data); names.append(name); files.append({'name': name, 'rows': b, 'sha256': C.sha256_bytes(data)})
    if ctx.rows is not None:
        rel = f'{C.OUT_SEAFLOOR}/shard.json'
        out[rel] = C.write_json(ctx.path(rel), {'rows': list(ctx.rows), 'files': files, 'settings': C.manifest_settings(ctx.cfg)})
        _keep_only(ctx, set(names) | {'shard.json'})
        if os.path.exists(ctx.path(C.OUT_BUILD)): os.remove(ctx.path(C.OUT_BUILD))
    else:
        _finish(ctx, out, names, {'selection': {'box': list(ctx.box)}} if ctx.box else None)
    hook(ctx, 'pack', 'end')
    return {'outputs': out, 'info': {'tiles': len(tiles), 'files': names}}


def join(ctx, shard_dirs):
    out, names, bands = {}, [], {}
    for d in shard_dirs:
        with open(os.path.join(d, 'shard.json'), encoding='utf-8') as f: sh = json.load(f)
        if sh['settings'] != C.manifest_settings(ctx.cfg): raise C.BuildStop(C.EXIT_CHECK, f'{d} was made with other settings')
        for f in sh['files']:
            with open(os.path.join(d, f['name']), 'rb') as fh: bands[f['name']] = fh.read()
    tiles = []
    for dirpath, dirs, files in os.walk(ctx.path('tiles')):
        dirs.sort()
        for f in sorted(files):
            rel = os.path.relpath(os.path.join(dirpath, f), ctx.work)
            if _zxy(rel)[0] <= 11: tiles.append((_zxy(rel), rel))
    name, data = _archive(ctx, 'top', sorted(tiles))
    _put(ctx, out, name, data); names.append(name)
    for n in sorted(bands, key=lambda n: int(n.split('-')[0][1:])):
        _put(ctx, out, n, bands[n]); names.append(n)
    return {'outputs': _finish(ctx, out, names), 'info': {'shards': len(shard_dirs)}}


def record_verify(ctx, result):
    # As P9's: the result, with the build it checked, in run/verify.json; out/build.json stays as pack wrote it.
    with open(ctx.path(f'{C.OUT_SEAFLOOR}/seafloor.json'), encoding='utf-8') as f: m = json.load(f)
    return C.write_json(ctx.path(C.VERIFY_FILE), {**result, 'build': C.build_id(m['files'])})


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

FAKES['inputs.py'] = r'''
# P4's inputs.py (s2/P4 3fa3df1) as far as the runner sees it: the same signatures.
import json, os
import contract as C


def lock(cache: str, newest: bool = False, scheme: str = None, repo: str = C.REPO, out: str = C.LOCK_PATH,
         log=C.default_log) -> dict:
    lk = {'format': 1, 'box': json.loads(os.environ['RELIEF_TEST_LOCK_BOX']), 'scheme': {'name': 'scheme.gpkg', 'sha256': '0' * 64},
          'tiles': [{'tile': 'T1'}, {'tile': 'T2'}], 'charts': {}, 'newest': newest, 'repo': repo == C.REPO}
    C.write_json(out, lk)
    log(f'lock: {len(lk["tiles"])} tiles')
    return lk


def fetch(lk: dict, cache: str, sources=(), offline: bool = False, download=None, tries: int = 3,
          min_free_gb: float = None, sleep=None, log=C.default_log) -> dict:
    moved = 0
    for d in sources:
        for f in sorted(os.listdir(d)):
            os.replace(os.path.join(d, f), os.path.join(cache, f)); moved += 1
    have = sorted(os.listdir(cache))
    if offline and len(have) < len(lk['tiles']):
        raise C.BuildStop(C.EXIT_MISSING, f'{len(lk["tiles"]) - len(have)} files are not in {cache}. Run fetch without --offline')
    return {'kept': len(have) - moved, 'moved': moved, 'downloaded': 0, 'min_free_gb': min_free_gb}


def check(lk: dict, cache: str, blank_licence: str, repo: str = C.REPO) -> dict:
    return {'tiles': len(lk['tiles']), 'charts': 2, 'blank_licence': blank_licence,
            'licences': [{'licence': 'cc0-1.0', 'share_of_cells': 0.992775, 'providers': []}],
            'contributors': {'1': {'survey': 'T1'}, '2': {'survey': 'T2'}}}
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


def built(work):
    """The build the fake pack staged in out/ (its seafloor.json lists the file names)."""
    return C.build_id(load(work, C.OUT_SEAFLOOR, 'seafloor.json')['files'])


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
    def run_cmd(cls, *args, work=None, config=None, plan=None, patch=None, env=None, timeout=300, popen=False, cache=None):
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
               '--work', work or cls.new_work(), '--cache', cache or cls.cache]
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
        # Each guard alone: it stops before the first unit, so the disk projection (which needs
        # units done to measure) is not what stopped it.
        w = self.new_work()
        r = self.build(w, code=74, config=self.guard_config('disk', min_free_gb=1.0), patch={'free': 5 * 10 ** 8})
        self.assertIn('only 0.5 GB is free on the disk', r.stderr)
        self.assertIn('guards.min_free_gb', r.stderr)
        self.assertNotIn('needs about', r.stderr)
        for s in ('licence', 'water'): self.assertEqual(records(w, s), [], s)
        w = self.new_work()
        r = self.build(w, code=74, config=self.guard_config('mem', min_mem_available_gb=4.0), patch={'mem': 10 ** 9})
        self.assertIn('only 1.0 GB of memory is available', r.stderr)
        self.assertNotIn('needs about', r.stderr)
        for s in ('licence', 'water'): self.assertEqual(records(w, s), [], s)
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
        # It says first what it would render and prep again, and how long that takes, and runs nothing.
        r = self.build(w, code=2, config=config2)
        n_blocks = len(records(w, 'render')); n_windows = len(records(w, 'prep'))
        self.assertIn(f'render {n_blocks} finished blocks again and prep {n_windows} finished windows again', r.stderr)
        self.assertIn('est. (the mean seconds in their records', r.stderr)
        self.assertIn('--rerender', r.stderr)
        self.assertEqual(snapshot(w), self.ref[1], 'nothing was run')
        st = self.run_cmd('status', '--json', work=w, config=config2)
        self.assertEqual(json.loads(st.stdout)['again'], {'render': n_blocks, 'prep': n_windows})
        count = os.path.join(w, C.TMP_DIR, 'prep-count')
        r = self.build(w, '--rerender', config=config2,
                       env={'RELIEF_TEST_COUNT_PREP': '1', 'RELIEF_TEST_COUNT_WORK': os.path.realpath(w)})
        self.assertIn('made again', r.stderr)
        self.assertSameAsRef(w, ref2)
        self.assertEqual(files_under(w, 'light'), [])
        self.assertEqual(files_under(w, 'prep'), [])
        # The renders were not redone as units: their records are the old ones.
        for rel, rec in self.ref[1].items():
            if rel.startswith('done/render/'): self.assertEqual(snapshot(w)[rel], rec)
        # Each window was prepped again once, and about one window row of prep was on disk at a time.
        log = text(w, 'log', 'build.log')
        again = [l.split(': its files')[0].split('prep ', 1)[1] for l in log.splitlines() if 'prep ' in l and 'its files were deleted' in l]
        self.assertEqual(sorted(again), sorted(set(again)), 'a window prepped again twice')
        self.assertEqual(sorted(again), sorted(records(w, 'prep')))
        self.assertTrue(os.path.exists(count), 'the fake finalise counted the prep files')
        counts = [int(x) for x in text(count).split()]
        self.assertLessEqual(max(counts), 2, f'prep files on disk at each finalise: {counts}')

    def test_a_blank_licence_change_that_passes_runs_the_licence_step_and_pack_alone(self):
        # licences.json holds the setting; the contributor table, which prep reads, is the same.
        # So coarse and prep keep their keys (KEY_FILES): nothing is prepped or rendered again.
        cfg2 = copy.deepcopy(self.cfg); cfg2['blank_licence'] = 'never'   # the fake licence step passes it
        config2 = self.write_config('never', cfg2)
        w = self.new_work()
        shutil.copytree(self.ref[0], w)
        self.build(w, config=config2)   # no --rerender needed
        got, want = snapshot(w), self.ref[1]
        self.assertNotEqual(got[C.LICENCES_FILE], want[C.LICENCES_FILE])
        self.assertEqual(got[C.CONTRIBUTORS_FILE], want[C.CONTRIBUTORS_FILE])
        self.assertNotEqual(got['done/licence/all.json']['key'], want['done/licence/all.json']['key'])
        kept = [rel for rel in want if rel.startswith(('done/coarse/', 'done/prep/', 'done/render/', 'done/finalise/', 'done/compose/'))]
        self.assertTrue(any(rel.startswith('done/prep/') for rel in kept))
        for rel in kept: self.assertEqual(got[rel], want[rel], rel)
        self.assertNotEqual(got['done/pack/all.json']['key'], want['done/pack/all.json']['key'])
        self.assertEqual(files_under(w, 'prep'), [], 'nothing prepped again')

    def test_files_made_again_with_other_bytes_stop_the_build(self):
        cfg2 = copy.deepcopy(self.cfg); cfg2['bundle']['shade_gamma'] = 2.4
        config2 = self.write_config('gamma2', cfg2)
        w = self.new_work()
        shutil.copytree(self.ref[0], w)
        self.build(w, code=2, config=config2, env={'RELIEF_TEST_SALT': 'other machine'})
        r = self.build(w, '--rerender', code=1, config=config2, env={'RELIEF_TEST_SALT': 'other machine'})
        self.assertIn('does not match the bytes it was first made with', r.stderr)
        self.assertIn('--accept-host-change', r.stderr)
        snap = snapshot(w)
        for rel, rec in self.ref[1].items():   # no render or finalise record changed, no shade file either
            if rel.startswith(('done/render/', 'done/finalise/')) or rel.endswith('.shade.webp'): self.assertEqual(snap[rel], rec, rel)
        self.assertEqual(files_under(w, 'light'), [], 'the light made again is not moved in')
        r = self.build(w, '--accept-host-change', '--rerender', config=config2, env={'RELIEF_TEST_SALT': 'other machine'})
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
        r = self.build(w, code=2)
        self.assertIn('prep', r.stderr); self.assertIn('--rerender', r.stderr)
        r = self.build(w, '--rerender')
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
        # The same bytes, but for the machines that made them, which build.json counts (as P9's does).
        got, want = snapshot(w), self.ref[1]
        by_host = (C.OUT_BUILD, 'done/pack/all.json')
        self.assertEqual({k: v for k, v in got.items() if k not in by_host}, {k: v for k, v in want.items() if k not in by_host})
        self.assertEqual(len(load(w, C.OUT_BUILD)['hosts']), 2)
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
        # The whole build in the same folder uses the pilot's units, then publish works. The ring
        # past the pilot's windows was rendered for their edges and its lights deleted, so it asks.
        r = self.build(w, code=2)
        self.assertIn('finished blocks again', r.stderr)
        r = self.build(w, '--rerender')
        self.assertFalse(os.path.exists(os.path.join(w, 'run', 'pilot.json')))
        self.assertSameAsRef(w)
        r = self.run_cmd('publish', work=w, env={'RELIEF_TEST_PUBLISH': pub})
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertTrue(os.listdir(pub))

    def test_a_pilot_s_pyramid_and_pack_are_told_its_box(self):
        cfg = copy.deepcopy(self.cfg); cfg['low_zoom'] = 'halve'
        config = self.write_config('halve', cfg)
        w0, n0 = C.tile_to_lonlat(583, 776, 11)
        e0, s0 = C.tile_to_lonlat(584, 777, 11)
        box = [w0 + 1e-6, s0 + 1e-6, e0 - 1e-6, n0 - 1e-6]
        w = self.new_work('pilot')
        # The fake pyramid, like P8's, stops on a missing window of the grid unless the box leaves it out.
        r = self.build(w, '--box', ','.join(map(str, box)), config=config)
        self.assertIn('pilot done', r.stderr)
        self.assertEqual(records(w, 'compose'), ['fine/11-583-776'])
        self.assertEqual(load(w, 'done', 'pyramid', 'all.json')['info'], {'windows': 1})
        self.assertEqual(records(w, 'pack'), ['all'])
        # The box is in pyramid's key: another box makes the pyramid again.
        s1 = C.tile_to_lonlat(584, 778, 11)[1]
        key = load(w, 'done', 'pyramid', 'all.json')['key']
        self.build(w, '--box', f'{box[0]},{s1 + 1e-6},{box[2]},{box[3]}', '--rerender', config=config)
        self.assertNotEqual(load(w, 'done', 'pyramid', 'all.json')['key'], key)
        self.assertEqual(load(w, 'done', 'pyramid', 'all.json')['info'], {'windows': 2})

    def test_a_local_pilot_renders_only_its_blocks_from_its_own_area(self):
        """--box with --local: only the wet blocks that meet the box are rendered (no
        ring past them), from water, grid, coverage and coarse layer over the pilot's
        own area (its windows and one more each way, inside the lock's box). Twice
        from nothing gives the same bytes; the water tiles are the whole build's own."""
        g = load(self.ref[0], 'grid', 'fine.json')
        wet = {tuple(b) for b in g['blocks']}
        # Two wet blocks side by side in the first row of windows (z11 y 776).
        pair = next((b, (13, b[1] + 1, b[2])) for b in C.yx_sorted(wet)
                    if (13, b[1] + 1, b[2]) in wet and C.window_of_block(b[1], b[2]) == C.window_of_block(b[1] + 1, b[2])
                    and C.window_of_block(b[1], b[2])[1] == 776)
        w0, n0 = C.tile_to_lonlat(pair[0][1], pair[0][2], 13)
        e0, s0 = C.tile_to_lonlat(pair[1][1] + 1, pair[1][2] + 1, 13)
        box = f'{w0 + 1e-6},{s0 + 1e-6},{e0 - 1e-6},{n0 - 1e-6}'
        r = self.build(self.new_work(), '--local', code=2)
        self.assertIn('--local is for a pilot', r.stderr)
        w = self.new_work('local')
        r = self.build(w, '--box', box, '--local')
        self.assertIn('pilot done', r.stderr)
        self.assertEqual(load(w, 'run', 'pilot.json'), {'format': 1, 'box': [float(v) for v in box.split(',')], 'local': True})
        fine = lambda step: [u for u in records(w, step) if u.startswith('fine/')]
        want = sorted(C.unit_id('fine', *b) for b in pair)
        self.assertEqual(fine('render'), want, 'only the blocks that meet the box, no ring')
        self.assertEqual(fine('finalise'), want)
        self.assertEqual(fine('aux'), want)
        win = C.unit_id('fine', 11, *C.window_of_block(pair[0][1], pair[0][2]))
        self.assertEqual(fine('prep'), [win]); self.assertEqual(fine('compose'), [win])
        # Its own area: windows y 775 to 777 inside the lock's box, so z12 rows 1552 to 1555 only.
        area_rows = {C.parse_unit(u)[3] for u in records(w, 'water') if u.startswith('fine/')}
        self.assertEqual(area_rows, {1552, 1553, 1554, 1555})
        self.assertEqual({tuple(b[1:]) for b in load(w, 'grid', 'fine.json')['windows']} - {(583, 776), (583, 777)}, set())
        for u in records(w, 'water'):   # the fine water tiles are the whole build's own units
            if not u.startswith('fine/'): continue
            self.assertEqual(load(w, 'done', 'water', u + '.json')['key'], load(self.ref[0], 'done', 'water', u + '.json')['key'], u)
        self.assertNotEqual(load(w, 'done', 'grid', 'fine.json')['key'], load(self.ref[0], 'done', 'grid', 'fine.json')['key'])
        self.assertEqual(files_under(w, 'light'), []); self.assertEqual(files_under(w, 'prep'), [])
        self.assertTrue(os.path.exists(os.path.join(w, 'out', 'seafloor', 'seafloor.json')))
        # The same command from nothing gives the same bytes.
        w2 = self.new_work('local')
        self.build(w2, '--box', box, '--local')
        self.assertEqual(snapshot(w2), snapshot(w))
        # A whole build in the same folder makes what the local pilot's inputs changed.
        self.build(w, '--rerender')
        self.assertSameAsRef(w)

    def test_shards_and_the_top_file_join_into_the_whole_build(self):
        cfg = copy.deepcopy(self.cfg); cfg['pack']['bands'] = [[388, 388], [389, 389]]
        config = self.write_config('bands-join', cfg)
        cfg_g = copy.deepcopy(cfg); cfg_g['guards']['min_free_gb'] = 0.01   # a runtime key: changes no tile (C2)
        config_g = self.write_config('bands-guard', cfg_g)
        whole = self.new_work('whole')
        self.build(whole, config=config)
        wa, wb, top = self.new_work('shardA'), self.new_work('shardB'), self.new_work('top')
        self.build(wa, '--rows', '388:388', config=config)
        self.build(wb, '--rows', '389:389', config=config_g)
        r = self.run_cmd('shards', os.path.join(wa, 'run', 'shard.json'), os.path.join(wb, 'run', 'shard.json'))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn('the shards agree', r.stdout)
        # The top file: the low pass and the pyramid, nothing of the fine level, no pack.
        r = self.build(top, '--top', config=config)
        self.assertIn('top file done', r.stderr)
        self.assertIn('build-relief.py join', r.stderr)
        self.assertEqual(records(top, 'compose'), ['low/8-72-97'])
        self.assertEqual(records(top, 'pyramid'), ['all'])
        self.assertEqual(records(top, 'pack'), [])
        self.assertFalse([u for u in records(top, 'render') if u.startswith('fine/')])
        self.assertEqual(self.build(top, '--top', config=config).stderr.count('0 units run'), 1)
        self.assertEqual(self.run_cmd('publish', work=top, config=config).returncode, C.EXIT_MISSING, 'nothing joined yet')
        self.assertEqual(self.run_cmd('build', '--rows', '388:388', work=top, config=config).returncode, C.EXIT_USAGE)
        self.assertEqual(self.run_cmd('build', '--top', work=wa, config=config).returncode, C.EXIT_USAGE)
        self.assertEqual(self.run_cmd('join', top, work=wa, config=config).returncode, C.EXIT_USAGE, 'join in a shard folder')
        r = self.run_cmd('join', wb, os.path.join(wa, 'out', 'seafloor'), work=top, config=config)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn('joined 2 shards', r.stderr)
        # The same archives as the whole build made in one folder.
        seafloor = lambda w: {k: v for k, v in snapshot(w, tops=('out',)).items() if k.startswith(C.OUT_SEAFLOOR + '/')}
        self.assertEqual(seafloor(top), seafloor(whole))
        j = load(top, 'run', 'join.json')
        self.assertEqual([x['rows'] for x in j['shards']], [[388, 388], [389, 389]])
        # verify joins the same shards again in scratch and compares. Its result keeps the joined
        # build it checked, so publish records it in build.json (it was once written again without it).
        r = self.run_cmd('verify', work=top, config=config)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn(f'all in {os.path.join(top, C.VERIFY_FILE)}, for publish to copy into build.json)', r.stderr)
        v = load(top, C.VERIFY_FILE)
        self.assertEqual(v['pack'], {'unit': 'all', 'step': 'join', 'result': 'same'})
        self.assertEqual(v['build'], built(top))
        self.assertIsNone(load(top, C.OUT_BUILD)['verify'], 'out/build.json stays as the join wrote it')
        # So out/build.json is checked against the join's record like every other file: publish refuses a changed one.
        bp = os.path.join(top, C.OUT_BUILD)
        with open(bp, 'rb') as f: kept = f.read()
        with open(bp, 'ab') as f: f.write(b' ')
        refused = os.path.join(self.tmp.name, f'refused-join-{self.n}'); os.makedirs(refused)
        r = self.run_cmd('publish', work=top, config=config, env={'RELIEF_TEST_PUBLISH': refused})
        self.assertEqual(r.returncode, C.EXIT_MISSING, r.stderr)
        self.assertIn(f'{C.OUT_BUILD} changed since the join', r.stderr)
        self.assertEqual(os.listdir(refused), [])
        with open(bp, 'wb') as f: f.write(kept)
        # A shard's verify keeps its own result there: a shard has no build to name and is never published.
        r = self.run_cmd('verify', work=wa, config=config)
        self.assertEqual(r.returncode, 0, r.stderr)
        sv = load(wa, C.VERIFY_FILE)
        self.assertTrue(sv['passed']); self.assertNotIn('build', sv)
        pub = os.path.join(self.tmp.name, f'published-join-{self.n}'); os.makedirs(pub)
        r = self.run_cmd('publish', work=top, config=config, env={'RELIEF_TEST_PUBLISH': pub})
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(sorted(os.listdir(pub)), sorted(os.listdir(os.path.join(top, C.OUT_SEAFLOOR))))
        # A shard changed after the join: verify cannot join it again, and publish refuses a stale join.
        sh = os.path.join(wa, C.OUT_SEAFLOOR, 'shard.json')
        with open(sh, 'a', encoding='utf-8') as f: f.write(' ')
        r = self.run_cmd('verify', work=top, config=config)
        self.assertEqual(r.returncode, C.EXIT_CHECK, r.stderr)
        self.assertIn('did not run', r.stderr)
        os.remove(os.path.join(top, C.OUT_SEAFLOOR, sorted(os.listdir(os.path.join(top, C.OUT_SEAFLOOR)))[-1]))
        r = self.run_cmd('publish', work=top, config=config, env={'RELIEF_TEST_PUBLISH': pub})
        self.assertEqual(r.returncode, C.EXIT_MISSING, r.stderr)
        self.assertIn('run join again', r.stderr)
        # With low_zoom "halve" zooms 7 to 11 come from the fine sums: --top refuses.
        cfg_h = copy.deepcopy(cfg); cfg_h['low_zoom'] = 'halve'
        r = self.run_cmd('build', '--top', config=self.write_config('bands-halve', cfg_h))
        self.assertEqual(r.returncode, C.EXIT_USAGE)
        self.assertIn('low_zoom is "halve"', r.stderr)

    def test_lock_fetch_and_check_call_inputs_py_with_its_own_signatures(self):
        lock = os.path.join(self.tmp.name, f'lock-{self.n}.json')
        cache = os.path.join(self.tmp.name, f'cache-{self.n}'); os.makedirs(cache)
        env = {'RELIEF_TEST_LOCK_BOX': json.dumps(BOX)}
        r = self.run_cmd('fetch', '--offline', patch={'lock': lock}, cache=cache, env=env)
        self.assertEqual(r.returncode, C.EXIT_MISSING, r.stderr)
        self.assertIn('run build-relief.py lock first', r.stderr)
        r = self.run_cmd('lock', patch={'lock': lock}, cache=cache, env=env)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(load(lock)['box'], BOX)
        self.assertIn('2 BlueTopo tiles', r.stdout)
        r = self.run_cmd('fetch', '--offline', patch={'lock': lock}, cache=cache, env=env)
        self.assertEqual(r.returncode, C.EXIT_MISSING, r.stderr)
        self.assertIn('Run fetch without --offline', r.stderr)
        src = os.path.join(self.tmp.name, f'src-{self.n}'); os.makedirs(src)
        for f in ('T1.tiff', 'T2.tiff'): open(os.path.join(src, f), 'w').close()
        r = self.run_cmd('fetch', '--offline', '--from', src, patch={'lock': lock}, cache=cache, env=env)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn('0 kept, 2 moved in, 0 downloaded', r.stdout)
        self.assertEqual(sorted(os.listdir(cache)), ['T1.tiff', 'T2.tiff'])
        r = self.run_cmd('check', patch={'lock': lock}, cache=cache, env=env)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn('2 BlueTopo tiles: every GeoTIFF and attribute table matches its SHA-256 in the lock; 2 charts match.', r.stdout)
        self.assertIn('cc0-1.0', r.stdout)
        self.assertIn('The licence check passes. 2 contributors', r.stdout)
        self.assertNotIn('{', r.stdout, 'the tally, not the result as JSON')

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
            self.assertEqual(load(os.path.join(w, 'out', 'seafloor', 'shard.json'))['rows'], list(rows))
            self.assertFalse(os.path.exists(os.path.join(w, C.OUT_BUILD)), 'a shard has no build.json')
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
        self.assertGreater(v['compared'], 3)
        self.assertIn('verify passed', r.stderr)
        # Pack made again saw the done/ it first saw (P9's pack counts every record in it, by host).
        self.assertEqual(load(w, C.OUT_BUILD)['records'], sum(1 for k in self.ref[1] if k.startswith('done/')) - 1)
        # The result names the build it checked (pack.record_verify), so publish can record it in build.json.
        self.assertEqual(v['build'], built(w))
        tops = ('done', 'bundle', 'tiles', 'sums', 'out')
        got, want = snapshot(w, tops=tops), snapshot(self.ref[0], tops=tops)
        self.assertEqual(got, want, 'verify changes nothing in the build: out/build.json stays as pack wrote it')
        r = self.build(w)
        self.assertIn('0 units run', r.stderr, 'pack still counts as done')
        r = self.run_cmd('verify', work=w, env={'RELIEF_TEST_SALT': 'drift'})
        self.assertEqual(r.returncode, 1)
        self.assertIn('verify failed', r.stderr)
        self.assertNotIn('verify passed', r.stderr)
        self.assertFalse(load(os.path.join(w, C.VERIFY_FILE))['passed'])
        self.assertEqual(load(w, C.VERIFY_FILE)['build'], built(w), 'a failed result names its build too')

    def test_verify_does_not_pass_when_a_check_could_not_run(self):
        w = self.new_work()
        shutil.copytree(self.ref[0], w)
        made_on = load(w, 'done', 'pack', 'all.json')['host']
        # On another machine type nothing can be compared (C10: only like hosts).
        r = self.run_cmd('verify', work=w, patch={'host': 'b' * 16})
        self.assertEqual(r.returncode, C.EXIT_CHECK, r.stderr)
        self.assertIn('verify did not pass', r.stderr)
        self.assertNotIn('verify passed', r.stderr)
        self.assertIn(f'made on machine {made_on}', r.stderr)
        self.assertIn('b' * 16, r.stderr)
        v = load(w, C.VERIFY_FILE)
        self.assertFalse(v['passed']); self.assertEqual(v['compared'], 0); self.assertEqual(v['other_machines'], [made_on])
        self.assertEqual(v['build'], built(w))
        # Without prep.windows_agree the halo and shift check does not run, so verify does not pass.
        r = self.run_cmd('verify', work=w, env={'RELIEF_TEST_NO_AGREE': '1'})
        self.assertEqual(r.returncode, C.EXIT_CHECK, r.stderr)
        self.assertIn('the halo and shift check did not run on 2 windows', r.stderr)
        self.assertNotIn('verify passed', r.stderr)
        v = load(w, C.VERIFY_FILE)
        self.assertFalse(v['passed'])
        self.assertTrue(all(x['result'] == 'same' for x in v['render']), 'the rest still ran')
        self.assertEqual(self.run_cmd('verify', work=w).returncode, 0)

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

    def test_lock_fetch_and_check_bind_to_inputs_py_s_signatures(self):
        # P4's real inputs.py once the parts are merged, and the stand-in above: the runner's
        # arguments must bind to each function as written (names, order, required ones).
        import ast, inspect
        br = self.load()
        srcs = [('the stand-in', textwrap.dedent(FAKES['inputs.py']))]
        real = os.path.join(HERE, 'inputs.py')
        if os.path.exists(real):
            with open(real, encoding='utf-8') as f: srcs.append(('tools/relief/inputs.py', f.read()))
        cfg = C.load_config()

        def context(lock):
            return C.Context(work='/w', cache='/c', cfg=cfg, lock=lock, box=None, rows=None, offline=True, repo=C.REPO,
                             log=lambda *a: None)
        ctx = context({'tiles': []})
        for label, src in srcs:
            fns = {n.name: n for n in ast.parse(src).body if isinstance(n, ast.FunctionDef)}
            for name, kw in (('lock', {'newest': True, 'out': '/l.json'}), ('fetch', {'sources': ['/s']}), ('check', {})):
                a = fns[name].args
                for x in a.posonlyargs + a.args + a.kwonlyargs: x.annotation = None
                a.defaults = [ast.Constant(None) for _ in a.defaults]
                a.kw_defaults = [None if d is None else ast.Constant(None) for d in a.kw_defaults]
                stub = ast.Module(body=[ast.FunctionDef(name='f', args=a, body=[ast.Pass()], decorator_list=[], returns=None,
                                                        type_params=[])], type_ignores=[])
                ns = {}
                exec(compile(ast.fix_missing_locations(stub), label, 'exec'), ns)
                args, kwargs = br.inputs_args(name, ctx, kw)
                try:
                    inspect.signature(ns['f']).bind(*args, **kwargs)
                except TypeError as e:
                    self.fail(f'{label} {name}(): {e}')
            self.assertEqual(br.inputs_args('check', ctx, {})[0][2], cfg['blank_licence'])
        with self.assertRaises(C.BuildStop) as e:
            br.inputs_args('fetch', context(None), {})   # no lock yet
        self.assertEqual(e.exception.code, C.EXIT_MISSING)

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
