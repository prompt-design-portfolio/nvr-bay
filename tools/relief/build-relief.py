"""The seafloor relief build: one command, run in slices, that carries on after any stop.

    python -I tools/relief/build-relief.py build [--max-hours H] [--until STEP] [--jobs N]
                                                 [--box W,S,E,N [--local] | --rows A:B | --top] [--offline]
                                                 [--accept-host-change] [--rerender]
    python -I tools/relief/build-relief.py status [--json]
    python -I tools/relief/build-relief.py lock [--newest] | fetch [--from DIR]... [--offline] | check
    python -I tools/relief/build-relief.py verify | publish | clean [--all] | shards SHARD [SHARD ...]
    python -I tools/relief/build-relief.py join SHARD [SHARD ...]

Every command takes --config, --work and --cache (tools/relief/README.md, Contracts C10).

A build across machines (plan 3.3 step 9): each session builds whole bands with
`build --rows A:B` in its own work folder; one more folder runs `build --top`
(the low pass and the pyramid: zooms 7 to 11, low_zoom "render" only), then
`join` with every shard's out/seafloor/ (P9's pack.join), then verify and publish.

The work is cut into small units (tools/relief/contract.py STEPS): a water tile, a
prep window, a render block and so on. Each unit runs in a worker process, writes
its files whole or not at all, and then gets a record in done/<step>/<unit>.json
holding a key: the hash of its settings, its code, the lock and the outputs of the
units it reads. A unit whose record holds the key it would have now is done. So
a kill loses at most the units in hand, and running the same command again
carries on. `--max-hours`, a STOP file in the work folder and SIGTERM stop cleanly
with exit 75.

Windows are worked one at a time, north to south: prep, then its blocks' renders
and aux, then every finalise and compose that has all it needs. A prep file is
deleted once its blocks are rendered and aux'd, a light once it and its
neighbours are finalised, so the disk holds only about one window row of them.
A record whose files were deleted is still done; when a later unit needs those
files again (a look change, `verify`, `clean --all`) they are made again in a
scratch folder, checked against the record byte for byte and moved into place.
A build that would render or prep finished blocks again this way says how many
and about how long first, and stops (exit 2) unless --rerender is given; a prep
made again is kept until every render that reads it has its light, so it is
made once.

`verify` passes only when every check it plans ran on units this machine made
(C10: only like hosts compare) and none differed; its result goes into
run/verify.json, through pack.record_verify with the build it checked, and
publish copies it into build.json. A shard's (never published) names no build.
"""
from __future__ import annotations

import argparse
import errno
import fcntl
import heapq
import importlib
import json
import os
import select
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import traceback

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import contract as C  # noqa: E402

THIS = os.path.abspath(__file__)
STEP_NAMES = C.STEP_NAMES
STEP_INDEX = {s: i for i, s in enumerate(STEP_NAMES)}
PHASE_A = ('licence', 'water', 'grid', 'coverage', 'coarse')   # their units do not depend on the wet lists
PARALLEL_STEPS = ('water', 'aux', 'finalise', 'compose')        # --jobs runs these side by side (C10)
# Steps whose files are deleted once every unit of the listed steps that reads them is done (C4 "Kept").
TRANSIENT = {'prep': ('render', 'aux'), 'render': ('finalise',)}
# Made again only with --rerender: a block is 25-55 s of Blender, a window 80-105 s of prep (plan 3.3, est.).
COSTLY_AGAIN = ('render', 'prep')
AGGREGATE = ('pyramid', 'pack')          # in a pilot or a shard they read only the units the build selected
# Steps no other step reads: their files must be there for the unit to count as done.
LEAF_STEPS = tuple(s['name'] for s in C.STEPS if not any(s['name'] in t['needs'] for t in C.STEPS))
# Needs whose record is read but not their files (pack reads prep's info, not the prep files).
RECORD_ONLY = {'pack': ('prep',)}
# Needs of which a unit's key holds only the files the step reads (C5.14), as (step, need): coarse
# reads nothing of the licence step (it only runs after the licence check) and prep reads only the
# contributor table. So a blank_licence change that passes, which rewrites licences.json alone,
# runs the licence step again and nothing else but pack (plan 3.2).
KEY_FILES = {('coarse', 'licence'): (), ('prep', 'licence'): (C.CONTRIBUTORS_FILE,)}
LOCAL_EDGE = ('finalise', 'compose')        # in a local pilot these read only the blocks it picked ...
LOCAL_PICKED = ('render', 'aux', 'finalise')  # ... of these steps
LOCAL_BOXED = ('finalise', 'compose')       # ... and are told its box (ctx.box), so it goes in their keys
LOCAL_AREA = ('water', 'grid', 'coverage', 'coarse')  # told its area (ctx.box): what their units cover
RECYCLE_AFTER = ('licence', 'coverage', 'coarse', 'prep', 'scene', 'pyramid', 'pack')  # heavy: a fresh worker next
RECYCLE_EVERY = 200        # units per worker before it is replaced
POLL_S = 0.5               # how often a running unit's memory and the signals are looked at
GB = 1e9
PROJECT_AFTER = 20         # units of a step measured before its disk use is projected (plan 5c: after 20 blocks)
KEEP_ON_CLEAN_ALL = ('done', 'bundle', 'out', 'run', 'log', 'grid')
WORK_ENV = 'NVR_RELIEF_WORK'   # set in every worker: a later start finds and stops any left behind
PILOT_FILE = 'run/pilot.json'
SHARD_FILE = 'run/shard.json'
TOP_FILE = 'run/top.json'      # this folder builds the top file for joining shards (build --top)
JOIN_FILE = 'run/join.json'    # what `join` made here, and from what
LAST_FILE = 'run/last.json'
RUNNER_LOCK = 'run/runner.lock'
OWN_DIRS = ('done', 'run', 'log', 'tmp')   # a step never writes these

# The command that starts a worker; tests point it at a wrapper. None: this file.
WORKER_CMD = None


def disk_free(path: str) -> int:
    return shutil.disk_usage(path).free


def mem_available():
    """MemAvailable in bytes, or None where /proc/meminfo has none."""
    try:
        with open('/proc/meminfo', encoding='ascii') as f:
            for line in f:
                if line.startswith('MemAvailable:'): return int(line.split()[1]) * 1024
    except OSError:
        pass
    return None


def monotonic() -> float:
    return time.monotonic()


def _gb(b) -> str: return f'{b / GB:.1f} GB'


def _hours(s) -> str:
    return f'{s / 3600:.1f} h' if s >= 3600 else f'{max(1, round(s / 60))} min'


def _read_json(path, default=None):
    try:
        with open(path, encoding='utf-8') as f: return json.load(f)
    except (OSError, ValueError):
        return default


def _file_hash(path) -> str:
    """A unit's output hash (C5.14): the arrays of an .npz, the bytes of anything else."""
    return C.arrays_sha256(C.load_arrays(path)) if path.endswith('.npz') else C.sha256_file(path)


def settings_sha256(cfg) -> str:
    """The settings that make the tiles (C.manifest_settings: no runtime keys)."""
    return C.sha256_bytes(C.canonical_json(C.manifest_settings(cfg)))


def _unit_label(u) -> str: return f'{u[0]} {u[1]}'


def _n(k, word) -> str: return f'{k} {word}' + ('' if k == 1 else 's')


def _safe(uid: str) -> str: return uid.replace('/', '_')


def _out_path_ok(rel) -> bool:
    """A step's output path: relative, normal, inside the work folder, not the runner's own folders."""
    if not isinstance(rel, str) or not rel or os.path.isabs(rel) or '\\' in rel: return False
    if os.path.normpath(rel) != rel or rel.startswith('..'): return False
    return rel.split('/')[0] not in OWN_DIRS + (C.STOP_FILE,)


# --- Which units a build runs, and in which order ------------------------------------

class Selection:
    """The whole box, a pilot (--box), a shard (--rows) or the top file (--top: the
    low pass and the pyramid, for joining shards).

    A pilot is made exactly as the whole build makes those units (its units are
    the whole build's own, so a whole build in the same folder carries on from
    them): the windows that meet the box, the ring of blocks past them that their
    edges are feathered with, and the inputs over the whole box. A **local**
    pilot (--box with --local) is a quick look instead: only the wet blocks that
    meet the box, feathered with no neighbour the pilot did not render, from
    inputs (water, grid, coverage, coarse layer) over its own area only: the fine
    windows that meet the box and one window more on every side. A whole build
    makes its units again (only the water tiles are the same)."""

    def __init__(self, box=None, rows=None, top=False, local=False):
        self.box = tuple(box) if box else None
        self.rows = tuple(rows) if rows else None
        self.top = bool(top) and not self.box and not self.rows
        self.local = bool(local) and self.box is not None
        self.kind = 'pilot' if self.box else 'shard' if self.rows else 'top' if self.top else 'full'

    def args(self):
        """What pyramid and pack are told (ctx.box, ctx.rows), so what goes in their keys."""
        a = {'box': list(self.box) if self.box else None, 'rows': list(self.rows) if self.rows else None}
        if self.local: a['local'] = True
        return a

    def record(self):
        """The selection as run/last.json keeps it."""
        return {**self.args(), **({'top': True} if self.top else {})}

    def describe(self):
        if self.kind == 'pilot':
            return ('a local pilot over the box ' if self.local else 'a pilot over the box ') + ','.join(f'{v:g}' for v in self.box)
        if self.kind == 'shard': return f'a shard of z10 rows {self.rows[0]} to {self.rows[1]}'
        if self.kind == 'top': return 'the top file (the low pass and the pyramid, zooms 7 to 11)'
        return 'the whole box'

    def meets(self, level, w) -> bool:
        z, x, y = w
        if self.kind == 'pilot': return C.tile_meets_box(z, x, y, self.box)
        if self.kind == 'shard':
            return self.rows[0] <= C.z10_row(z, y) <= self.rows[1]
        if self.kind == 'top':
            return level == 'low'
        return True

    def area(self, box):
        """A local pilot's own area inside the lock's box: the fine windows that meet
        its box and one more on every side, as a lon/lat box just inside their edges
        (so C.box_tiles gives exactly their tiles). Wide enough for every read of its
        windows: the render's reach and prep's halo, and ring 3 for shadows up to
        bundle.depth_max_m deep (about 1,850 fine pixels; a window is 4,096)."""
        if not self.local: return tuple(box)
        zw = C.LEVELS['fine'].zw
        x0, y0, x1, y1 = C.box_tiles(self.box, zw)
        w, n = C.tile_to_lonlat(x0 - 1, y0 - 1, zw)
        e, s = C.tile_to_lonlat(x1 + 1, y1 + 1, zw)
        eps = 1e-7
        W, S, E, N = box
        return (max(w + eps, W), max(s + eps, S), min(e - eps, E), min(n - eps, N))


class Plan:
    """The units a build runs (`units`, in order), what each needs, and who reads what.

    `grids` None plans only the steps before the wet lists exist (PHASE_A)."""

    def __init__(self, cfg, box, grids, sel: Selection, until=None):
        box = sel.area(box)   # a local pilot works over its own area only
        self.cfg, self.box, self.grids, self.sel = cfg, box, grids, sel
        levels = C.build_levels(cfg)
        self.levels = C.SHARD_LEVELS if sel.kind == 'shard' else ('low',) if sel.kind == 'top' else levels
        need = {}
        picked = set()

        def needs_of(u):
            if u not in need:
                ns = [tuple(n) for n in C.unit_needs(u[0], u[1], cfg, box, grids or {})]
                if sel.local and u[0] in LOCAL_EDGE:   # a local pilot: no ring past its own blocks
                    ns = [n for n in ns if n[0] not in LOCAL_PICKED or n in picked]
                need[u] = ns
            return need[u]

        targets = [(s, u) for s in PHASE_A for u in C.units(s, cfg, box, {})]
        if grids is not None: targets += self._phase_b_targets(levels)
        picked.update(targets)
        closure, stack = set(), [t for t in targets if t[0] not in AGGREGATE]
        while stack:
            u = stack.pop()
            if u in closure: continue
            closure.add(u)
            stack.extend(n for n in needs_of(u) if n not in closure)
        for a in sorted((t for t in targets if t[0] in AGGREGATE), key=lambda t: STEP_INDEX[t[0]]):
            needs_of(a)
            if sel.kind != 'full': need[a] = [n for n in need[a] if n in closure]
            else:
                missing = [n for n in need[a] if n not in closure]
                if missing: raise C.BuildStop(C.EXIT_BUG, f'{a[0]} needs units no step lists, such as {_unit_label(missing[0])}')
            closure.add(a)
        self.all = closure
        self.needs = {u: need[u] for u in closure}
        self.dependants = {u: [] for u in closure}
        for u in sorted(closure, key=self._sort_key):
            for n in self.needs[u]: self.dependants[n].append(u)
        self.consumers = {t: [d for d in self.dependants[t] if d[0] in TRANSIENT[t[0]]]
                          for t in closure if t[0] in TRANSIENT}
        order = self._order()
        if until is not None:
            cut = STEP_INDEX[until]
            order = [u for u in order if STEP_INDEX[u[0]] <= cut]
        self.units = order
        self.position = {u: i for i, u in enumerate(order)}

    def _phase_b_targets(self, levels):
        cfg, box, grids, sel = self.cfg, self.box, self.grids, self.sel
        if sel.kind == 'full':
            return [(s, u) for s in STEP_NAMES if s not in PHASE_A for u in C.units(s, cfg, box, grids)]
        out = [('scene', lv) for lv in self.levels]
        for lv in self.levels:
            L = C.level(lv)
            wet = {tuple(b) for b in grids[lv]['blocks']}
            if sel.local:
                blocks = [tuple(b) for b in C.yx_sorted([tuple(b) for b in grids[lv]['blocks']]) if sel.meets(lv, tuple(b))]
                for w in C.yx_sorted({(L.zw, *C.window_of_block(b[1], b[2])) for b in blocks}):
                    out += [('prep', C.unit_id(lv, *w)), ('compose', C.unit_id(lv, *w))]
                out += [(s, C.unit_id(lv, *b)) for b in blocks for s in ('render', 'aux', 'finalise')]
                continue
            for w in (tuple(w) for w in grids[lv]['windows']):
                if not sel.meets(lv, w): continue
                out += [('prep', C.unit_id(lv, *w)), ('compose', C.unit_id(lv, *w))]
                for bx, by in C.blocks_of_window(w[1], w[2]):
                    if (L.zb, bx, by) in wet:
                        out += [(s, C.unit_id(lv, L.zb, bx, by)) for s in ('render', 'aux', 'finalise')]
        if sel.kind in ('pilot', 'top'): out.append(('pyramid', 'all'))
        if sel.kind != 'top': out.append(('pack', 'all'))   # the top build's files are packed by `join`
        return out

    @staticmethod
    def _sort_key(u): return (STEP_INDEX[u[0]], u[1])

    def _order(self):
        """Dependency order. Windows one at a time, north to south: prep, its blocks'
        renders, then their aux; each finalise right after the window that holds its
        last render, each compose right after its last block. Ties broken by step and
        unit id, so the order is the same every run."""
        grids = self.grids or {}
        widx, bidx = {}, {}
        for lv, g in grids.items():
            widx[lv] = {tuple(w): i for i, w in enumerate(C.yx_sorted([tuple(w) for w in g['windows']]))}
            bidx[lv] = {tuple(b): i for i, b in enumerate(C.yx_sorted([tuple(b) for b in g['blocks']]))}
        a_index = {}
        for s in PHASE_A:
            for i, uid in enumerate(C.units(s, self.cfg, self.box, {})): a_index[(s, uid)] = i
        prio = {}

        def window_of(lv, z, x, y, step):
            if step in ('prep', 'compose'): return widx[lv].get((z, x, y), -1)
            return widx[lv].get((z - 2, *C.window_of_block(x, y)), -1)

        def p(u):
            if u in prio: return prio[u]
            s, uid = u
            if s in PHASE_A: r = (0, STEP_INDEX[s], 0, 0, a_index.get(u, 0))
            elif s in AGGREGATE: r = (3, STEP_INDEX[s], 0, 0, 0)
            else:
                pu = C.parse_unit(uid); lv = pu[0]; li = self.levels.index(lv) if lv in self.levels else len(self.levels)
                if s == 'scene': r = (1, li, -1, 0, 0)
                else:
                    z, x, y = pu[1:]
                    wi = window_of(lv, z, x, y, s)
                    if s == 'prep': r = (1, li, wi, 0, 0)
                    elif s in ('render', 'aux'): r = (1, li, wi, 1 if s == 'render' else 2, bidx[lv].get((z, x, y), -1))
                    elif s == 'finalise':
                        last = max([p(n)[2] for n in self.needs[u] if n[0] == 'render'] or [wi])
                        r = (1, li, last, 3, bidx[lv].get((z, x, y), -1))
                    elif s == 'compose':
                        last = max([p(n)[2] for n in self.needs[u] if n[0] in ('finalise', 'aux')] or [wi])
                        r = (1, li, last, 4, wi)
                    else:
                        r = (2, STEP_INDEX[s], 0, 0, 0)
            prio[u] = r
            return r

        indeg = {u: len(set(self.needs[u])) for u in self.all}
        heap = [(p(u), STEP_INDEX[u[0]], u[1], u) for u in self.all if indeg[u] == 0]
        heapq.heapify(heap)
        out, seen = [], set()
        while heap:
            *_, u = heapq.heappop(heap)
            out.append(u); seen.add(u)
            for d in self.dependants[u]:
                indeg[d] -= 1
                if indeg[d] == 0 and d not in seen: heapq.heappush(heap, (p(d), STEP_INDEX[d[0]], d[1], d))
        if len(out) != len(self.all): raise C.BuildStop(C.EXIT_BUG, 'the units need each other in a circle: contract.py unit_needs is wrong')
        return out

    def batches(self):
        """The units in order, cut into runs that may go side by side: units of one
        parallel step in a row, none of which needs another of the run."""
        out, cur, members = [], [], set()
        for u in self.units:
            ok = (cur and u[0] == cur[0][0] and u[0] in PARALLEL_STEPS and not any(n in members for n in self.needs[u]))
            if not ok:
                if cur: out.append(cur)
                cur, members = [], set()
            cur.append(u); members.add(u)
        if cur: out.append(cur)
        return out


# --- The done records --------------------------------------------------------------

class Records:
    def __init__(self, work, readonly=False):
        self.work = work
        self.data = {}
        root = os.path.join(work, 'done')
        for dirpath, dirs, files in os.walk(root):
            dirs.sort()
            for f in sorted(files):
                if not f.endswith('.json'): continue
                p = os.path.join(dirpath, f)
                r = _read_json(p)
                ok = (isinstance(r, dict) and r.get('step') in STEP_INDEX and isinstance(r.get('unit'), str)
                      and isinstance(r.get('key'), str) and isinstance(r.get('outputs'), dict))
                if ok:
                    try: ok = os.path.join(self.work, C.done_path(r['step'], r['unit'])) == p
                    except ValueError: ok = False
                if ok: self.data[(r['step'], r['unit'])] = r
                elif not readonly: os.remove(p)   # not a record this runner wrote: never trust it

    def get(self, u, default=None): return self.data.get(u, default)

    def put(self, rec):
        C.write_json(os.path.join(self.work, C.done_path(rec['step'], rec['unit'])), rec)
        self.data[(rec['step'], rec['unit'])] = rec

    def remove(self, u):
        if u in self.data:
            try: os.remove(os.path.join(self.work, C.done_path(*u)))
            except FileNotFoundError: pass
            del self.data[u]

    def of_step(self, step): return [r for (s, _), r in sorted(self.data.items()) if s == step]


# --- Workers -------------------------------------------------------------------------

def worker_env(work_real: str, tmpdir: str) -> dict:
    env = {k: v for k, v in os.environ.items() if not k.startswith('PYTHON')}
    env.update(C.DETERMINISTIC_ENV)
    env[WORK_ENV] = work_real
    env['TMPDIR'] = tmpdir
    return env


class WorkerDied(Exception):
    pass


class Worker:
    """A `python -s -P` process with the deterministic environment that runs one unit
    at a time: one JSON line in on stdin, one JSON line out on stdout."""

    def __init__(self, run, cwd, tmpdir):
        self.run = run
        cmd = list(WORKER_CMD) if WORKER_CMD else [sys.executable, '-s', '-P', THIS, '_worker']
        self.p = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                  env=worker_env(run.work_real, tmpdir), cwd=cwd, start_new_session=True)
        self.fd = self.p.stdout.fileno()
        self.buf = b''
        self.busy = None
        self.peak = 0
        self.units = 0
        self.fingerprint = None
        self.dead = False
        threading.Thread(target=self._pump, daemon=True).start()

    def _pump(self):
        for line in iter(self.p.stderr.readline, b''):
            self.run.log_worker(line.decode('utf-8', 'replace').rstrip('\n'))

    def send(self, obj):
        data = (json.dumps(obj, allow_nan=False, separators=(',', ':')) + '\n').encode('utf-8')
        try:
            self.p.stdin.write(data); self.p.stdin.flush()
        except (BrokenPipeError, OSError):
            pass   # it died: the read side sees the end and says how

    def feed(self):
        """Read what is there. None at the end (the worker died), else the complete messages."""
        try: chunk = os.read(self.fd, 1 << 20)
        except OSError: chunk = b''
        if not chunk:
            self.dead = True
            return None
        self.buf += chunk
        out = []
        while b'\n' in self.buf:
            line, self.buf = self.buf.split(b'\n', 1)
            if line.strip(): out.append(json.loads(line))
        return out

    def vmhwm(self) -> int:
        """Peak memory of the worker and of what it started (a Blender, say): the sum of
        VmHWM over its process group, which is its own (start_new_session)."""
        total = 0
        for d in os.listdir('/proc'):
            if not d.isdigit(): continue
            try:
                with open(f'/proc/{d}/stat', encoding='ascii', errors='replace') as f: stat = f.read()
                if int(stat.rsplit(')', 1)[1].split()[2]) != self.p.pid: continue   # the pgrp field
                with open(f'/proc/{d}/status', encoding='ascii', errors='replace') as f:
                    for line in f:
                        if line.startswith('VmHWM:'): total += int(line.split()[1]) * 1024; break
            except (OSError, ValueError, IndexError):
                continue
        self.peak = max(self.peak, total)
        return total

    def kill(self):
        try: os.killpg(self.p.pid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError): pass

    def close(self):
        try: self.p.stdin.close()
        except OSError: pass
        try: self.p.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.kill(); self.p.wait()
        self.kill()   # anything it left in its group (a Blender it started)


# --- The runner ------------------------------------------------------------------------

class Runner:
    def __init__(self, args, cfg):
        self.args = args
        self.cfg = cfg
        self.work = os.path.abspath(os.path.expanduser(args.work))
        self.work_real = os.path.realpath(self.work) if os.path.exists(self.work) else self.work
        self.cache = os.path.abspath(os.path.expanduser(args.cache))
        self.tmpdir = os.path.join(self.work, C.TMP_DIR)
        self.lock_path = C.LOCK_PATH
        self.lock = None
        self.lock_sha = None
        self.box = None
        self.sel = Selection()
        self.until = None
        self.offline = bool(getattr(args, 'offline', False))
        self.jobs = 1
        self.max_hours = None
        self.accept_host_change = bool(getattr(args, 'accept_host_change', False))
        self.rerender = bool(getattr(args, 'rerender', False))
        self.t0 = monotonic()
        self.signalled = None
        self.workers = []
        self.records = None
        self.keys = {}
        self.host = None          # this machine's fingerprint (from the first worker)
        self.host_checked = False
        self.ran = 0
        self.restored = 0
        self.log_lock = threading.Lock()
        self.echo_workers = False
        self.old_signals = {}
        self.log_file = None
        self.lock_fd = None
        self.code_sha = {s: C.code_sha256(s) for s in STEP_NAMES}
        self.subsets = {s['name']: C.config_subset(cfg, s['reads']) for s in C.STEPS}
        self.disk = {}            # step -> [units measured, bytes]
        self.todo = {}            # step -> units left in this build
        self.since_projection = 0
        self.scratch_n = 0
        self.rewalk = False

    # -- logging --

    def open_log(self):
        os.makedirs(os.path.join(self.work, 'log'), exist_ok=True)
        self.log_file = open(os.path.join(self.work, C.LOG_FILE), 'a', encoding='utf-8')

    def log(self, msg, echo=False):
        line = f'{time.strftime("%Y-%m-%dT%H:%M:%S")} {msg}'
        with self.log_lock:
            if self.log_file:
                self.log_file.write(line + '\n'); self.log_file.flush()
        if echo: print(msg, file=sys.stderr, flush=True)

    def log_worker(self, line):
        self.log('  | ' + line, echo=self.echo_workers)

    # -- set-up shared by the commands that work in the work folder --

    def take_folder(self):
        """Lock the work folder for this process, stop what an earlier run left behind,
        empty tmp/ and remove half-written .part files."""
        for d in ('run', 'log', C.TMP_DIR): os.makedirs(os.path.join(self.work, d), exist_ok=True)
        self.work_real = os.path.realpath(self.work)
        self.lock_fd = os.open(os.path.join(self.work, RUNNER_LOCK), os.O_RDWR | os.O_CREAT, 0o644)
        try:
            fcntl.flock(self.lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise C.BuildStop(C.EXIT_GUARD, f'another build-relief.py is working in {self.work} now: wait for it to end '
                                            f'(or put a STOP file there), then run this again')
        self.open_log()
        self.kill_leftovers()
        shutil.rmtree(self.tmpdir, ignore_errors=True)
        os.makedirs(self.tmpdir, exist_ok=True)
        for dirpath, dirs, files in os.walk(self.work):
            dirs[:] = sorted(d for d in dirs if os.path.join(dirpath, d) != self.tmpdir)
            for f in files:
                if f.endswith('.part'):
                    try: os.remove(os.path.join(dirpath, f))
                    except OSError: pass

    def kill_leftovers(self):
        """Workers (and what they started) of an earlier run in this folder that a kill left behind."""
        mark = f'{WORK_ENV}={self.work_real}'.encode() + b'\0'
        me = os.getpid()
        for d in os.listdir('/proc'):
            if not d.isdigit() or int(d) == me: continue
            try:
                with open(f'/proc/{d}/environ', 'rb') as f: env = f.read()
            except OSError:
                continue
            if (b'\0' + env).find(b'\0' + mark) >= 0:
                try:
                    os.kill(int(d), signal.SIGKILL)
                    self.log(f'stopped process {d}, left running by an earlier run')
                except OSError:
                    pass

    def release_folder(self):
        if self.lock_fd is not None:
            try: os.close(self.lock_fd)
            except OSError: pass
            self.lock_fd = None

    def load_lock(self):
        if not os.path.exists(self.lock_path):
            raise C.BuildStop(C.EXIT_MISSING, f'there is no {os.path.relpath(self.lock_path, C.REPO)}: run build-relief.py lock first')
        self.lock = _read_json(self.lock_path)
        if not isinstance(self.lock, dict) or not isinstance(self.lock.get('box'), list) or len(self.lock['box']) != 4:
            raise C.BuildStop(C.EXIT_MISSING, f'{self.lock_path} is not a lock file (C5.1): run build-relief.py lock again')
        self.lock_sha = C.sha256_file(self.lock_path)
        self.box = tuple(self.lock['box'])

    def on_signal(self, signum, frame):
        self.signalled = signum
        for w in list(self.workers): w.kill()

    def install_signals(self):
        for s in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
            self.old_signals[s] = signal.signal(s, self.on_signal)

    def restore_signals(self):
        for s, h in self.old_signals.items(): signal.signal(s, h)
        self.old_signals = {}

    def signal_stop(self):
        name = signal.Signals(self.signalled).name
        return C.BuildStop(C.EXIT_STOPPED, f'stopped by {name}: the unit in hand was dropped. Run the same command again to carry on.')

    # -- workers --

    def new_worker(self, cwd=None, tmpdir=None):
        w = Worker(self, cwd or self.work, tmpdir or self.tmpdir)
        self.workers.append(w)
        msgs = self.wait([w])
        _, msg = msgs[0]
        if not msg.get('hello'):
            self.drop_worker(w)
            raise C.BuildStop(C.EXIT_MISSING, 'the build\'s worker process did not start (details in log/build.log): run this '
                                              'with the build\'s own Python, which has the packages in tools/relief/requirements.txt')
        w.fingerprint = msg['host']
        if self.host is None: self.host = msg['host']
        return w

    def drop_worker(self, w):
        if w in self.workers: self.workers.remove(w)
        w.close()

    def idle_worker(self):
        for w in self.workers:
            if w.busy is None and not w.dead: return w
        return self.new_worker()

    def close_workers(self):
        for w in list(self.workers): self.drop_worker(w)

    def wait(self, workers):
        """Block until at least one of `workers` answers: [(worker, message)]. Watches the
        signals and each running unit's memory while it waits."""
        while True:
            if self.signalled:
                for w in list(self.workers): w.kill()
                raise self.signal_stop()
            fds = {w.fd: w for w in workers}
            try:
                ready, _, _ = select.select(list(fds), [], [], POLL_S)
            except InterruptedError:
                continue
            out = []
            for fd in ready:
                w = fds[fd]
                msgs = w.feed()
                if msgs is None:
                    out.append((w, {'ok': False, 'died': w.p.wait()}))
                elif msgs:
                    out.append((w, msgs[0]))
            if out:
                if self.signalled:
                    for w in list(self.workers): w.kill()
                    raise self.signal_stop()
                return out
            self.watch_memory(workers)

    def watch_memory(self, workers):
        cap = self.cfg['guards']['max_rss_gb'] * GB
        for w in workers:
            hwm = w.vmhwm()
            if w.busy and hwm > cap:
                w.kill()
                raise C.BuildStop(C.EXIT_GUARD, f'{_unit_label(w.busy)} used {_gb(hwm)} of memory, more than guards.max_rss_gb '
                                                f'({self.cfg["guards"]["max_rss_gb"]:g} GB), so it was stopped and is not recorded. '
                                                f'Free memory or raise the limit in the settings, then run the same command again.')

    def call(self, req, unit_for_messages):
        """Run one request on an idle worker and wait for its answer."""
        w = self.idle_worker()
        w.busy = unit_for_messages
        w.send(req)
        try:
            _, msg = self.wait([w])[0]
        finally:
            w.busy = None
        return w, msg

    # -- keys and the done test --

    def key(self, u, plan):
        if u in self.keys: return self.keys[u]
        step = C.step(u[0])
        needs = []
        for n in plan.needs[u]:
            r = self.records.get(n)
            if r is None: return None
            out, only = r['outputs'], KEY_FILES.get((u[0], n[0]))
            if only is not None: out = {p: h for p, h in out.items() if p in only}
            needs.append([n[0], n[1], out])
        obj = {'step': u[0], 'unit': u[1], 'settings': self.subsets[u[0]], 'code': self.code_sha[u[0]],
               'lock': self.lock_sha if step['lock'] else None, 'needs': needs}
        if u[0] in AGGREGATE or (self.sel.local and u[0] in LOCAL_BOXED):
            obj['selection'] = self.sel.args()   # they are told the box or rows (request)
        k = C.sha256_bytes(C.canonical_json(obj))
        self.keys[u] = k
        return k

    def recorded(self, u, plan) -> bool:
        """It has a record that holds the key it would have now (its files may be gone)."""
        r = self.records.get(u)
        return r is not None and r['key'] == self.key(u, plan)

    def missing(self, rec, work=None) -> list:
        w = work or self.work
        return [p for p in sorted(rec['outputs']) if not os.path.isfile(os.path.join(w, p))]

    def satisfied(self, u, plan) -> bool:
        if not self.recorded(u, plan): return False
        if u[0] in LEAF_STEPS and self.missing(self.records.get(u)): return False
        return True

    def file_needs(self, u, plan):
        skip = RECORD_ONLY.get(u[0], ())
        return [n for n in plan.needs[u] if n[0] not in skip]

    # -- the request a unit runs from --

    def request(self, u, plan, work=None):
        w = work or self.work
        req = {'op': 'run', 'step': u[0], 'unit': u[1], 'work': w, 'cache': self.cache, 'cfg': self.cfg,
               'lock_path': self.lock_path, 'box': None, 'rows': None, 'offline': self.offline,
               'roots': [w, self.tmpdir]}
        if u[0] in AGGREGATE:
            # pyramid and pack read every window or tile of the build, so they are told the
            # selection: a pilot's pyramid uses only the windows that meet ctx.box.
            req.update(self.sel.args())
        elif self.sel.local and u[0] in LOCAL_BOXED:
            req['box'] = list(self.sel.box)   # a local pilot's finalise and compose leave out blocks it did not render
        elif self.sel.local and u[0] in LOCAL_AREA:
            req['box'] = list(plan.box)       # water, grid, coverage and coarse cover the pilot's own area (water.py)
        if u[0] == 'pack':
            req['records'] = [self.records.get(n) for n in plan.needs[u]]
        return req

    def call_request(self, module, func, kwargs, work=None, roots=None, check_outputs=False):
        """A request that calls module.func(ctx, **kwargs) in a worker (not a unit)."""
        return {'op': 'call', 'module': module, 'func': func, 'kwargs': kwargs, 'work': work or self.work,
                'cache': self.cache, 'cfg': self.cfg, 'lock_path': self.lock_path, 'box': None, 'rows': None,
                'offline': self.offline, 'roots': roots, 'check_outputs': check_outputs}

    def result(self, u, msg):
        """The step's {'outputs', 'info'}, or the stop it asked for."""
        if msg.get('ok'): return msg
        if 'stop' in msg:
            raise C.BuildStop(int(msg['stop']['code']), f'{_unit_label(u)}: {msg["stop"]["message"]}')
        if 'bug' in msg:
            self.log(f'{_unit_label(u)} failed:\n{msg["bug"]}')
            last = msg['bug'].strip().splitlines()[-1] if msg['bug'].strip() else 'an error'
            raise C.BuildStop(C.EXIT_BUG, f'{_unit_label(u)} failed with an error in its code ({last}); it is not recorded. '
                                          f'The details are in {os.path.join(self.work, C.LOG_FILE)}.')
        if self.signalled: raise self.signal_stop()
        code = msg.get('died')
        if code == -signal.SIGKILL:
            raise C.BuildStop(C.EXIT_GUARD, f'{_unit_label(u)} was killed by the system, most likely for want of memory; it is '
                                            f'not recorded. Free memory, then run the same command again.')
        raise C.BuildStop(C.EXIT_BUG, f'the worker running {_unit_label(u)} ended without an answer (exit {code}); the unit is '
                                      f'not recorded. The details are in {os.path.join(self.work, C.LOG_FILE)}.')

    # -- stopping cleanly and the guards --

    def stop_reason(self, plan):
        """None, or the BuildStop that should end the build before the next unit starts."""
        if self.signalled: return self.signal_stop()
        if os.path.exists(os.path.join(self.work, C.STOP_FILE)):
            return C.BuildStop(C.EXIT_STOPPED, f'stopped because there is a STOP file in {self.work}. Run the same command '
                                               f'again to carry on (it removes the STOP file).' + self.progress_note(plan))
        if self.max_hours is not None and monotonic() - self.t0 >= self.max_hours * 3600:
            return C.BuildStop(C.EXIT_STOPPED, f'stopped after {self.max_hours:g} h, as --max-hours asks. Run the same command '
                                               f'again to carry on.' + self.progress_note(plan))
        return self.guard_reason(plan)

    def guard_reason(self, plan):
        g = self.cfg['guards']
        free = disk_free(self.work)
        if free < g['min_free_gb'] * GB:
            return C.BuildStop(C.EXIT_GUARD, f'only {_gb(free)} is free on the disk that holds {self.work}; the build keeps at '
                                             f'least {g["min_free_gb"]:g} GB free (guards.min_free_gb). Make room (build-relief.py '
                                             f'clean removes what no unit still needs), then run the same command again.')
        mem = mem_available()
        if mem is not None and mem < g['min_mem_available_gb'] * GB:
            return C.BuildStop(C.EXIT_GUARD, f'only {_gb(mem)} of memory is available; a unit starts only with at least '
                                             f'{g["min_mem_available_gb"]:g} GB (guards.min_mem_available_gb). Close other '
                                             f'programs, then run the same command again.')
        need, basis = self.projected_bytes()
        if need and free - need < g['min_free_gb'] * GB:
            return C.BuildStop(C.EXIT_GUARD, f'the rest of the build needs about {_gb(need)} more disk (an estimate: {basis}), '
                                             f'but only {_gb(free)} is free on the disk that holds {self.work} and '
                                             f'{g["min_free_gb"]:g} GB must stay free (guards.min_free_gb). Make room, then run '
                                             f'the same command again.')
        return None

    def measure_disk(self, plan):
        """Bytes of the kept files of the units already done, per step."""
        self.disk = {}
        for u in plan.units:
            if u[0] in TRANSIENT: continue
            r = self.records.get(u)
            if r is None: continue
            self.add_disk(u[0], r['outputs'])
        self.todo = {}
        for u in plan.units:
            if not self.satisfied(u, plan): self.todo[u[0]] = self.todo.get(u[0], 0) + 1

    def add_disk(self, step, outputs):
        n = 0
        for p in outputs:
            try: n += os.path.getsize(os.path.join(self.work, p))
            except OSError: pass
        d = self.disk.setdefault(step, [0, 0])
        d[0] += 1; d[1] += n

    def projected_bytes(self):
        need, basis = 0, []
        for step, left in sorted(self.todo.items(), key=lambda kv: STEP_INDEX[kv[0]]):
            d = self.disk.get(step)
            if not left or not d or d[0] < PROJECT_AFTER: continue
            mean = d[1] / d[0]
            need += mean * left
            basis.append(f'{left} {step} units left at the mean of {d[0]} done, {mean / 1e6:.2f} MB')
        return need, '; '.join(basis)

    # -- the host probe (C10) --

    def hosts_file(self):
        return _read_json(os.path.join(self.work, C.HOSTS_FILE), {'format': 1, 'hosts': {}, 'host_change': []})

    def note_host(self, probe=None, change=None):
        h = self.hosts_file()
        fp = dict(self.host); hid = fp.pop('id')
        entry = h['hosts'].get(hid, {})
        entry.update(fp)
        if probe: entry['probe'] = probe
        entry.setdefault('probe', 'not needed')
        h['hosts'][hid] = entry
        if change: h['host_change'].append(change)
        C.write_json(os.path.join(self.work, C.HOSTS_FILE), h)

    def host_check(self, plan):
        """Before this machine renders: if other machines rendered here and this one has
        not, render a few finished blocks again and compare (C10)."""
        if self.host_checked: return
        self.host_checked = True
        if self.host is None: self.idle_worker()
        hid = self.host['id']
        rendered = {r.get('host') for r in self.records.of_step('render')}
        known = self.hosts_file()['hosts'].get(hid, {})
        if not rendered or hid in rendered or known.get('probe') in ('passed', 'accepted'):
            self.note_host('first machine' if not rendered else None)
            return
        k = self.cfg['verify']['probe_blocks']
        cands = [u for u in plan.units if u[0] == 'render' and self.recorded(u, plan)]
        cands += [u for u in sorted(plan.all, key=Plan._sort_key)
                  if u[0] == 'render' and u not in plan.position and self.recorded(u, plan)]
        probes = _spread(cands, k)
        if not probes:
            self.note_host('nothing to compare')
            return
        self.log(f'this machine ({hid}, {self.host["cpu"]}) has not rendered here before: rendering {len(probes)} finished '
                 f'blocks again to compare', echo=True)
        differ = []
        scratch = self.scratch('probe')
        for u in probes:
            try:
                self.replay(u, plan, scratch)
            except Mismatch as e:
                differ.append(e.unit[1])
        shutil.rmtree(scratch, ignore_errors=True)
        if not differ:
            self.note_host('passed')
            self.log(f'probe passed: {len(probes)} blocks gave the same bytes', echo=True)
            return
        change = {'id': hid, 'cpu': self.host['cpu'], 'against': sorted(h for h in rendered if h), 'probe_units': [u[1] for u in probes],
                  'differing': sorted(differ)}
        if self.accept_host_change:
            self.note_host('accepted', change)
            self.log(f'probe: {len(differ)} of {len(probes)} blocks differ on this machine; carrying on as '
                     f'--accept-host-change asks (recorded in {C.HOSTS_FILE})', echo=True)
            return
        raise C.BuildStop(C.EXIT_CHECK, f'this machine renders different bytes from the machine that rendered the finished blocks '
                                        f'({len(differ)} of {len(probes)} probe blocks differ, such as {differ[0]}). Run on the '
                                        f'same machine type, or run again with --accept-host-change to mix machines (it is '
                                        f'recorded in {C.HOSTS_FILE}).')

    # -- making files again: replay in a scratch folder --

    def scratch(self, what):
        self.scratch_n += 1
        d = os.path.join(self.tmpdir, f'{what}-{self.scratch_n}')
        shutil.rmtree(d, ignore_errors=True)
        os.makedirs(d)
        return d

    def link_into(self, scratch, rel):
        dst = os.path.join(scratch, rel)
        if os.path.lexists(dst): return
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        os.symlink(os.path.join(self.work, rel), dst)

    def stage(self, needs, plan, scratch, own=()):
        """Every file of the units `needs` is in scratch: linked from the work folder, or
        made again there first (and checked) when it was deleted. `own` are the paths the
        caller writes there itself, never through a link into the work folder."""
        for n in needs:
            outs = sorted(self.records.get(n)['outputs'])
            if all(os.path.lexists(os.path.join(scratch, rel)) for rel in outs): continue
            if not self.missing(self.records.get(n)):
                for rel in outs: self.link_into(scratch, rel)
            else:
                self.replay(n, plan, scratch)
        for rel in sorted(own):
            p = os.path.join(scratch, rel)
            if os.path.islink(p): os.remove(p)
        for lv in ('fine', 'low'):
            if os.path.isfile(os.path.join(self.work, C.grid_path(lv))): self.link_into(scratch, C.grid_path(lv))
        for rel in (C.HOSTS_FILE, C.VERIFY_FILE, PILOT_FILE, SHARD_FILE, TOP_FILE):
            if os.path.isfile(os.path.join(self.work, rel)): self.link_into(scratch, rel)

    def link_records(self, scratch):
        """scratch/done as pack saw done/ when it ran: a link to every record but pack's
        own, which the runner removes before pack runs. (A link to the whole done/ would
        show pack its own record when it is made again, and P9's pack counts the records.)"""
        for s, uid in sorted(self.records.data):
            if s != 'pack': self.link_into(scratch, C.done_path(s, uid))

    def replay(self, u, plan, scratch, check=True):
        """Run u again in `scratch`: what it reads is linked from the work folder, or made
        again there first (and checked) when it was deleted. Raises Mismatch if u's bytes
        differ from its record (check). Returns the new outputs."""
        self.stage(self.file_needs(u, plan), plan, scratch, own=(self.records.get(u) or {}).get('outputs', {}))
        if u[0] == 'pack': self.link_records(scratch)   # pack may read the records itself
        if u[0] == 'render': self.host_check(plan)
        _, msg = self.call(self.request(u, plan, work=scratch), u)
        msg = self.result(u, msg)
        outputs = msg['result']['outputs']
        rec = self.records.get(u)
        if check and rec is not None and outputs != rec['outputs']:
            raise Mismatch(u, rec['outputs'], outputs, msg)
        return outputs, msg

    def restore(self, u, plan):
        """Make u's deleted files again, check them against its record, move them in."""
        rec = self.records.get(u)
        if u[0] in COSTLY_AGAIN and not self.rerender:
            # The up-front count (check_rework) took the unit that made these files as one
            # that would run again; it did not (what it reads gave the same bytes), so its
            # deleted files must be made again after all: stop here and say how many.
            raise self.rework_stop(plan, f'at {_unit_label(u)}')
        self.provide(u, plan)   # what it reads, made again here first, so units that share it make it once
        scratch = self.scratch('restore')
        self.log(f'{_unit_label(u)}: its files were deleted and are needed again: making them again')
        try:
            outputs, msg = self.replay(u, plan, scratch, check=False)
            if outputs != rec['outputs']:
                diff = sorted(p for p in set(outputs) | set(rec['outputs']) if outputs.get(p) != rec['outputs'].get(p))
                if not self.accept_host_change:
                    raise C.BuildStop(C.EXIT_CHECK, f'{_unit_label(u)} made again does not match the bytes it was first made '
                                                    f'with ({len(diff)} files differ, such as {diff[0]}): the machine or its '
                                                    f'software changed. Use the machine that made it, or run again with '
                                                    f'--accept-host-change to redo the work that depends on it.')
                self.log(f'{_unit_label(u)}: made again with different bytes; redoing what depends on it, as '
                         f'--accept-host-change asks', echo=True)
                self.move_in(scratch, outputs)
                new = self.new_record(u, plan, msg)
                self.records.put(new)
                self.drop_stale(rec, new)
                for d in plan.dependants.get(u, ()): self.keys.pop(d, None)
                self.note_host('accepted', {'id': self.host['id'], 'cpu': self.host['cpu'], 'against': [rec.get('host')],
                                            'probe_units': [u[1]], 'differing': [u[1]]})
                self.rewalk = True   # units before this one in the order may read it: walk the plan again after
                self.restored += 1
                return
            self.move_in(scratch, outputs)
            self.restored += 1
        finally:
            shutil.rmtree(scratch, ignore_errors=True)

    def move_in(self, scratch, outputs):
        for rel in sorted(outputs):
            dst = os.path.join(self.work, rel)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            os.replace(os.path.join(scratch, rel), dst)

    def provide(self, u, plan):
        """Every file u reads is there: deleted ones are made again."""
        for n in self.file_needs(u, plan):
            rec = self.records.get(n)
            if rec is not None and self.missing(rec): self.restore(n, plan)

    # -- recording --

    def new_record(self, u, plan, msg):
        res = msg['result']
        return {'format': C.FORMAT, 'step': u[0], 'unit': u[1], 'key': self.key(u, plan), 'outputs': res['outputs'],
                'info': res['info'], 'host': msg['host'], 'seconds': round(float(msg['seconds']), 3)}

    def finish(self, u, msg, plan, before):
        msg = self.result(u, msg)
        rec = self.new_record(u, plan, msg)
        self.records.put(rec)
        if before is not None and before.get('outputs') != rec['outputs']:
            for d in plan.dependants.get(u, ()): self.keys.pop(d, None)
            self.drop_stale(before, rec)
        self.ran += 1
        if u[0] not in TRANSIENT: self.add_disk(u[0], rec['outputs'])
        if self.todo.get(u[0]): self.todo[u[0]] -= 1
        self.log(f'{_unit_label(u)} done in {rec["seconds"]:.1f} s (peak memory {msg.get("vmhwm", 0) / 1e6:.0f} MB)')
        self.sweep(self.file_needs(u, plan) + [u], plan)
        cap = self.cfg['guards']['max_rss_gb'] * GB
        if msg.get('vmhwm', 0) > cap:
            raise C.BuildStop(C.EXIT_GUARD, f'{_unit_label(u)} used {_gb(msg["vmhwm"])} of memory, more than '
                                            f'guards.max_rss_gb ({self.cfg["guards"]["max_rss_gb"]:g} GB). It is recorded, but '
                                            f'the build stops so the machine is not overrun. Free memory or raise the limit, '
                                            f'then run the same command again.')

    def drop_stale(self, before, rec):
        """Files the unit made last time and not this time (an archive under a new name)."""
        for rel in sorted(set(before['outputs']) - set(rec['outputs'])):
            if _out_path_ok(rel):
                try: os.remove(os.path.join(self.work, rel))
                except FileNotFoundError: pass

    def still_needed(self, t, plan) -> bool:
        """Will a unit of this plan still read t's files? A consumer that has not run will.
        So will a consumer whose own files are gone while one of its consumers has not
        run: it would be made again from t (a prep is kept until every render that reads
        it has its light again, so it is made again once, not once per light)."""
        for c in plan.consumers.get(t, ()):
            if not self.recorded(c, plan): return True
            rc = self.records.get(c)
            if c in plan.consumers and self.missing(rc) and self.still_needed(c, plan): return True
        return False

    def sweep(self, units, plan):
        """Delete the prep files and lights that every unit reading them has finished with,
        and then look at what those units read in turn (the prep behind a light)."""
        stack, seen = list(units), set()
        while stack:
            t = stack.pop()
            if t in seen: continue
            seen.add(t)
            if t[0] not in TRANSIENT or t not in plan.consumers: continue
            rec = self.records.get(t)
            if rec is None or not self.recorded(t, plan): continue
            if not self.still_needed(t, plan):
                for rel in rec['outputs']:
                    try: os.remove(os.path.join(self.work, rel))
                    except FileNotFoundError: pass
            stack.extend(n for n in self.file_needs(t, plan) if n[0] in TRANSIENT)

    def sweep_all(self, plan):
        self.sweep(sorted((u for u in plan.all if u[0] in TRANSIENT), key=Plan._sort_key), plan)

    # -- what a plan would make again (C2's "re-render" rows, clean --all, a pilot's ring) --

    def rework(self, plan):
        """The finished units whose deleted files this plan would make again, as
        {step: [units]}. An upper bound: a unit counts as running if it is not done, or
        if any unit it reads would run (it may then give the same bytes)."""
        will = set()
        for u in plan.units:
            if not self.satisfied(u, plan) or any(n in will for n in plan.needs[u]): will.add(u)
        again = set()

        def reads(u):
            for n in self.file_needs(u, plan):
                if n in will or n in again: continue
                rec = self.records.get(n)
                if rec is not None and self.missing(rec):
                    again.add(n); reads(n)

        for u in plan.units:
            if u in will: reads(u)
        out = {}
        for u in sorted(again, key=Plan._sort_key): out.setdefault(u[0], []).append(u)
        return out

    def rework_stop(self, plan, why=None):
        again = self.rework(plan)
        n = {s: len(again.get(s, ())) for s in COSTLY_AGAIN}
        secs, unknown = 0.0, []
        for s in COSTLY_AGAIN:
            if not n[s]: continue
            t = [r['seconds'] for r in self.records.of_step(s) if isinstance(r.get('seconds'), (int, float))]
            if t: secs += n[s] * sum(t) / len(t)
            else: unknown.append(s)
        what = ' and '.join(p for p in (f'render {_n(n["render"], "finished block")} again' if n['render'] else '',
                                        f'prep {_n(n["prep"], "finished window")} again' if n['prep'] else '') if p)
        if not what: what = 'make finished units again'
        est = (f'about {_hours(secs)} est. (the mean seconds in their records, one at a time)' if secs else 'time unknown')
        if unknown: est += f'; {", ".join(unknown)} not timed'
        return C.BuildStop(C.EXIT_USAGE, f'this build would {what}, {est}: their lights or prep files were deleted and '
                           f'a unit that reads them must run (a change C2 lists as a re-render, an edit of a step\'s code, '
                           f'clean --all, or the edge of a pilot). '
                           + (f'It stopped there ({why}). ' if why else 'Nothing was run. ')
                           + 'Run the same command with --rerender to accept.')

    def check_rework(self, plan):
        if self.rerender: return
        again = self.rework(plan)
        if any(again.get(s) for s in COSTLY_AGAIN): raise self.rework_stop(plan)

    # -- running a plan --

    def run_plan(self, plan):
        self.measure_disk(plan)
        self.check_rework(plan)
        self.sweep_all(plan)
        for batch in plan.batches():
            todo = [u for u in batch if not self.satisfied(u, plan)]
            if todo: self.run_units(todo, plan)
        self.sweep_all(plan)

    def run_units(self, todo, plan):
        """Run units of one step, up to --jobs at once for the parallel steps. Records are
        written in the order the units are listed, never the order they finish."""
        slots = self.jobs if todo[0][0] in PARALLEL_STEPS else 1
        queue = list(enumerate(todo))
        running, done, before = {}, {}, {}
        nxt, halt = 0, None
        try:
            while True:
                while queue and halt is None and len(running) < slots:
                    halt = self.stop_reason(plan)
                    if halt: break
                    i, u = queue.pop(0)
                    if u[0] == 'render': self.host_check(plan)
                    self.provide(u, plan)
                    before[u] = self.records.get(u)
                    self.records.remove(u)
                    w = self.idle_worker()
                    w.busy, w.peak = u, 0
                    w.send(self.request(u, plan))
                    running[w] = (i, u)
                if not running: break
                for w, msg in self.wait(list(running)):
                    i, u = running.pop(w)
                    w.busy = None
                    w.units += 1
                    if msg.get('ok'): msg['vmhwm'] = max(msg.get('vmhwm', 0), w.peak)
                    done[i] = (u, msg)
                    if msg.get('ok') and (u[0] in RECYCLE_AFTER or w.units >= RECYCLE_EVERY): self.drop_worker(w)
                    elif not msg.get('ok'): self.drop_worker(w)
                while nxt in done:
                    u, msg = done.pop(nxt)
                    self.finish(u, msg, plan, before.get(u))
                    nxt += 1
        except BaseException:
            for w in list(running):
                w.kill(); self.drop_worker(w)
            raise
        if halt: raise halt

    # -- progress and time left --

    def progress(self, plan):
        steps = {}
        for u in plan.units:
            s = steps.setdefault(u[0], {'total': 0, 'done': 0})
            s['total'] += 1
            if self.satisfied(u, plan): s['done'] += 1
        left_s, unknown = 0.0, []
        for name, s in steps.items():
            secs = [r['seconds'] for r in self.records.of_step(name) if isinstance(r.get('seconds'), (int, float))]
            s['left'] = s['total'] - s['done']
            mean = sum(secs) / len(secs) if secs else None
            s['mean_seconds'] = None if mean is None else round(mean, 3)
            if s['left']:
                if mean is None: unknown.append(name)
                else: left_s += s['left'] * mean
        return {'steps': steps, 'time_left_s': round(left_s, 1), 'unknown': unknown}

    def progress_note(self, plan):
        if plan is None or self.records is None: return ''
        try:
            pr = self.progress(plan)
        except Exception:
            return ''
        return ' ' + progress_line(pr)

    # -- markers --

    def write_last(self, code=None, message=None):
        C.write_json(os.path.join(self.work, LAST_FILE), {
            'format': 1, 'command': 'build', 'args': {**self.sel.record(), 'until': self.until},
            'code': code, 'message': message if message is not None else 'running, or killed before it could say why'})

    def write_shard_edges(self, plan):
        """The renders this shard shares with the shards next to it (C11), for `shards`."""
        a, b = self.sel.rows
        edges = {}
        for u in sorted(plan.all, key=Plan._sort_key):
            if u[0] != 'render': continue
            pu = C.parse_unit(u[1])
            k = pu[1] - C.BAND_ZOOM   # block rows per z10 row: 2 ** k
            if pu[3] not in {(a << k) - 1, a << k, ((b + 1) << k) - 1, (b + 1) << k}: continue
            r = self.records.get(u)
            if r is not None and self.recorded(u, plan):
                edges[u[1]] = {'key': r['key'], 'outputs': r['outputs'], 'host': r.get('host')}
        # The settings the tiles are made with (C2: the runtime keys, such as a guard lowered
        # on a smaller machine, change no tile), as P9's join compares them.
        C.write_json(os.path.join(self.work, SHARD_FILE), {
            'format': 1, 'rows': [a, b], 'lock_sha256': self.lock_sha, 'settings_sha256': settings_sha256(self.cfg),
            'edges': edges})

    # -- a joined build (build --top, then join) --

    def join_needs(self, plan):
        """What `join` reads of this folder's units: what pack would (the top file's tiles,
        the licence tally, the scenes, the prep records)."""
        return [u for u in sorted(plan.all, key=Plan._sort_key) if u[0] in C.step('pack')['needs']]

    def join_key(self, plan):
        needs = []
        for n in self.join_needs(plan):
            r = self.records.get(n)
            if r is None: return None
            needs.append([n[0], n[1], r['outputs']])
        return C.sha256_bytes(C.canonical_json({'step': 'join', 'settings': self.subsets['pack'], 'code': self.code_sha['pack'],
                                                'needs': needs}))

    def join_record(self, plan):
        """(run/join.json, None) when it is the join of this folder's top file as it is
        now, else (None, why not)."""
        rec = _read_json(os.path.join(self.work, JOIN_FILE))
        if not isinstance(rec, dict) or not isinstance(rec.get('outputs'), dict):
            return None, 'there is no join here: run build-relief.py join with the shards\' folders'
        left = [u for u in plan.units if not self.satisfied(u, plan)]
        if left: return None, f'the top file is not finished ({len(left)} units left, such as {_unit_label(left[0])}): run build --top'
        if rec.get('key') != self.join_key(plan):
            return None, 'the top file\'s units, the settings or pack.py changed since the join: run join again'
        for rel, h in sorted(rec['outputs'].items()):
            p = os.path.join(self.work, rel)
            if not os.path.isfile(p): return None, f'{rel} is gone since the join: run join again'
            if _file_hash(p) != h:   # out/build.json too: verify writes its result in run/verify.json, not there
                return None, f'{rel} changed since the join: run join again'
        return rec, None

    def rejoin(self, plan, joined, scratch, hid, others):
        """verify's pack check for a joined build: join the same shards again in scratch
        and compare every output with run/join.json."""
        r = {'unit': 'all', 'step': 'join'}
        if joined.get('host') != hid:
            others.add(joined.get('host'))
            return {**r, 'result': f'not compared: joined on machine {joined.get("host")}'}
        changed = []
        for s in joined.get('shards') or []:
            p = os.path.join(s['dir'], 'shard.json')
            if not os.path.isfile(p) or C.sha256_file(p) != s['shard_sha256']: changed.append(s)
        if changed:
            # Named by its rows and its shard.json's hash, never its folder: the result goes into the
            # published build.json, which holds no path of this computer (the log names the folder).
            self.log(f'verify: the shard folder {changed[0]["dir"]} is gone or changed since the join')
            s = changed[0]
            return {**r, 'result': f'not run: the shard of rows {s.get("rows")} (shard.json {str(s.get("shard_sha256"))[:16]}) is gone or '
                                   f'changed since the join (join again, or bring it back)'}
        skip = RECORD_ONLY.get('pack', ())
        self.stage([n for n in self.join_needs(plan) if n[0] not in skip], plan, scratch, own=joined['outputs'])
        self.link_records(scratch)
        dirs = [s['dir'] for s in joined['shards']]
        _, msg = self.call(self.call_request('pack', 'join', {'shard_dirs': dirs}, work=scratch, roots=[scratch, self.tmpdir],
                                             check_outputs=True), ('join', 'all'))
        got = self.result(('join', 'all'), msg)['result']['outputs']
        if got == joined['outputs']: return {**r, 'result': 'same'}
        want = joined['outputs']
        return {**r, 'result': 'different', 'files': sorted(p for p in set(want) | set(got) if want.get(p) != got.get(p))}


class Mismatch(Exception):
    def __init__(self, unit, want, got, msg):
        super().__init__(f'{_unit_label(unit)} differs from its record')
        self.unit, self.want, self.got, self.msg = unit, want, got, msg


def _spread(items, k):
    """k items spread evenly over the list (first, last and between), in list order."""
    n = len(items)
    if k <= 0 or not n: return []
    if k >= n: return list(items)
    if k == 1: return [items[n // 2]]
    idx = sorted({round(i * (n - 1) / (k - 1)) for i in range(k)})
    return [items[i] for i in idx]


def progress_line(pr):
    st = pr['steps']
    parts = []
    if 'render' in st:
        r = st['render']
        parts.append(f'{r["done"]} of {r["total"]} blocks rendered, {r["left"]} left')
    left = sum(s['left'] for s in st.values())
    if not left: return 'Every unit is done.'
    t = f'about {_hours(pr["time_left_s"])} of work left' if pr['time_left_s'] else ''
    if pr['unknown']:
        t = (t + ' plus' if t else 'time left unknown:') + f' {", ".join(pr["unknown"])} (no unit of it done yet to time)'
    if t: parts.append(t + ' (an estimate: each step\'s mean time per unit so far, times its units left, one at a time)')
    return '; '.join(parts) + '.'


# --- Commands ----------------------------------------------------------------------------------

def parse_box(text):
    try:
        v = [float(p) for p in text.split(',')]
    except ValueError:
        v = []
    if len(v) != 4 or not (-180 <= v[0] < v[2] <= 180 and -85 <= v[1] < v[3] <= 85):
        raise C.BuildStop(C.EXIT_USAGE, f'--box {text!r} must be four numbers west,south,east,north (degrees), west below east and south below north')
    return tuple(v)


def parse_rows(text):
    try:
        a, b = (int(p) for p in text.split(':'))
    except ValueError:
        raise C.BuildStop(C.EXIT_USAGE, f'--rows {text!r} must be two z10 rows, first:last, such as 388:391')
    if a > b: raise C.BuildStop(C.EXIT_USAGE, f'--rows {text!r}: the first row must not be after the last')
    return a, b


def check_rows(rows, cfg, box):
    _, y0, _, y1 = C.box_tiles(box, C.BAND_ZOOM)
    if rows[0] < y0 or rows[1] > y1 - 1:
        raise C.BuildStop(C.EXIT_USAGE, f'--rows {rows[0]}:{rows[1]} must lie inside the box\'s z10 rows {y0} to {y1 - 1}')
    bands = cfg['pack']['bands']
    if bands == 'auto':
        raise C.BuildStop(C.EXIT_USAGE, '--rows needs the bands pinned: set pack.bands in the settings to the list of [first, last] '
                                        'z10 rows (a pilot prints it), so every shard packs whole bands')
    firsts, lasts = {b[0] for b in bands}, {b[1] for b in bands}
    if rows[0] not in firsts or rows[1] not in lasts:
        raise C.BuildStop(C.EXIT_USAGE, f'--rows {rows[0]}:{rows[1]} must be whole bands: each band of pack.bands is a '
                                        f'[first, last] pair, and a shard starts on a first and ends on a last')
    if not (bands[0][0] <= y0 and bands[-1][1] >= y1 - 1):
        raise C.BuildStop(C.EXIT_USAGE, f'pack.bands must cover the box\'s z10 rows {y0} to {y1 - 1}')


def cmd_build(args, cfg):
    run = Runner(args, cfg)
    if sum(bool(a) for a in (args.box, args.rows, args.top)) > 1:
        raise C.BuildStop(C.EXIT_USAGE, 'use one of --box (a pilot), --rows (a shard) and --top (the top file), not two')
    if args.jobs < 1: raise C.BuildStop(C.EXIT_USAGE, '--jobs must be 1 or more')
    if args.max_hours is not None and args.max_hours < 0: raise C.BuildStop(C.EXIT_USAGE, '--max-hours must not be below 0')
    if args.top and cfg['low_zoom'] != 'render':
        raise C.BuildStop(C.EXIT_USAGE, '--top makes zooms 7 to 11 from the low pass, but low_zoom is "halve": then they are '
                                        'made from the fine windows\' sums, which only a whole build in one work folder has. '
                                        'Build the whole box in one folder, or set low_zoom to "render".')
    run.jobs, run.max_hours, run.until = args.jobs, args.max_hours, args.until
    box = parse_box(args.box) if args.box else None
    rows = parse_rows(args.rows) if args.rows else None
    run.take_folder()
    if args.local and not box: raise C.BuildStop(C.EXIT_USAGE, '--local is for a pilot: give --box too')
    run.sel = Selection(box, rows, args.top, args.local)
    plan, started = None, False
    try:
        run.install_signals()
        stop = os.path.join(run.work, C.STOP_FILE)
        if os.path.exists(stop):
            os.remove(stop)
            run.log('removed the STOP file left from the last run')
        run.load_lock()
        if box:
            W, S, E, N = box; w, s, e, n = run.box
            if not (W < e and E > w and S < n and N > s): raise C.BuildStop(C.EXIT_USAGE, '--box does not meet the lock\'s box')
        if rows: check_rows(rows, cfg, run.box)
        # The shards' bands are joined to the top file in a folder of its own: a shard's
        # out/seafloor/ is what its session hands on, and join rewrites out/seafloor/.
        if run.sel.kind == 'top' and os.path.exists(os.path.join(run.work, SHARD_FILE)):
            raise C.BuildStop(C.EXIT_USAGE, f'{run.work} holds a shard ({SHARD_FILE}): build --top, and join the shards, in a '
                                            f'work folder of its own')
        if run.sel.kind == 'shard' and os.path.exists(os.path.join(run.work, TOP_FILE)):
            raise C.BuildStop(C.EXIT_USAGE, f'{run.work} holds the top file for joining shards ({TOP_FILE}): build each shard '
                                            f'in a work folder of its own')
        run.write_last()
        started = True   # from here run/last.json names this build; a build refused before here leaves the last one's
        if run.sel.kind == 'pilot':
            C.write_json(os.path.join(run.work, PILOT_FILE), {'format': 1, 'box': list(box), **({'local': True} if run.sel.local else {})})
        if run.sel.kind == 'shard' and not os.path.exists(os.path.join(run.work, SHARD_FILE)):
            C.write_json(os.path.join(run.work, SHARD_FILE), {'format': 1, 'rows': list(rows), 'edges': {}})
        if run.sel.kind == 'top': C.write_json(os.path.join(run.work, TOP_FILE), {'format': 1})
        run.log(f'build of {run.sel.describe()} in {run.work}'
                + (f', until {run.until}' if run.until else '') + (f', {run.jobs} jobs' if run.jobs > 1 else '')
                + (f', at most {run.max_hours:g} h' if run.max_hours is not None else ''), echo=True)
        run.records = Records(run.work)
        while True:
            run.keys, run.rewalk = {}, False
            plan = Plan(cfg, run.box, None, run.sel, run.until if run.until in PHASE_A else None)
            run.run_plan(plan)
            if run.until not in PHASE_A:
                grids = {lv: C.load_grid(run.work, lv) for lv in C.build_levels(cfg)}
                plan = Plan(cfg, run.box, grids, run.sel, run.until)
                if run.sel.kind != 'full' and not any(u[0] == 'compose' for u in plan.all):
                    raise C.BuildStop(C.EXIT_USAGE, f'{run.sel.describe()} meets no wet window: nothing to build')
                run.run_plan(plan)
            if not run.rewalk: break
            run.log('files made again on this machine differ from the first ones: going over the plan again for what reads them')
        if run.sel.kind == 'shard': run.write_shard_edges(plan)
        pack_done = ('pack', 'all') in plan.position and run.satisfied(('pack', 'all'), plan)
        if pack_done and run.sel.kind == 'full':
            for f in (PILOT_FILE, SHARD_FILE, TOP_FILE, JOIN_FILE):   # out/ now holds the whole build's own pack
                try: os.remove(os.path.join(run.work, f))
                except FileNotFoundError: pass
        top_done = run.sel.kind == 'top' and all(run.satisfied(u, plan) for u in plan.units)
        counts = (f'{_n(run.ran, "unit")} run, {max(0, len(plan.units) - run.ran)} already done'
                  + (f', {run.restored} made again' if run.restored else ''))
        if run.until and not (pack_done or top_done):
            msg = f'done up to {run.until}, as --until asks ({counts}). Run without --until to carry on.'
        elif run.sel.kind == 'pilot':
            msg = f'pilot done ({counts}): staged in {os.path.join(run.work, "out")}. publish refuses a pilot.'
        elif run.sel.kind == 'shard':
            msg = (f'shard of z10 rows {rows[0]} to {rows[1]} done ({counts}): its bands are staged in '
                   f'{os.path.join(run.work, C.OUT_SEAFLOOR)}. Compare its edge rows with the next shard\'s: build-relief.py '
                   f'shards {os.path.join(run.work, SHARD_FILE)} <the other shard\'s shard.json>.')
        elif run.sel.kind == 'top':
            msg = (f'top file done ({counts}): zooms 7 to 11 are in {os.path.join(run.work, "tiles")}. Join the shards\' '
                   f'bands to it here: build-relief.py join <each shard\'s work folder or its out/seafloor folder>.')
        else:
            msg = (f'build done ({counts}): the archives are staged in {os.path.join(run.work, "out")}. '
                   f'Check them with build-relief.py verify, then publish them with build-relief.py publish.')
        run.write_last(C.EXIT_OK, msg)
        run.log(msg, echo=True)
        return C.EXIT_OK
    except C.BuildStop as e:
        try:
            if run.sel.kind == 'shard' and run.records is not None and plan is not None and plan.grids is not None:
                run.write_shard_edges(plan)
            if started: run.write_last(e.code, e.message)
        except Exception:
            pass
        run.log(e.message)
        raise
    finally:
        run.close_workers()
        run.restore_signals()
        run.release_folder()


def last_selection(work):
    last = _read_json(os.path.join(work, LAST_FILE), {}) or {}
    a = last.get('args') or {}
    return last, Selection(a.get('box'), a.get('rows'), a.get('top'), a.get('local')), a.get('until')


def build_plans(run, cfg):
    """The plan of the last build, as far as the wet lists exist."""
    plan = Plan(cfg, run.box, None, run.sel)
    grids = {}
    for lv in C.build_levels(cfg):
        p = os.path.join(run.work, C.grid_path(lv))
        if not os.path.isfile(p): return plan, None
        grids[lv] = C.load_grid(run.work, lv)
    return plan, Plan(cfg, run.box, grids, run.sel)


def cmd_status(args, cfg):
    run = Runner(args, cfg)
    out = {'work': run.work, 'running': False, 'last': None, 'build': None, 'blocks': None, 'steps': {},
           'time_left_s': None, 'time_left_unknown': [], 'note': None}
    if not os.path.isdir(run.work):
        out['note'] = f'no work folder at {run.work} yet: build-relief.py build makes it'
        return _print_status(args, out)
    lp = os.path.join(run.work, RUNNER_LOCK)
    if os.path.exists(lp):
        fd = os.open(lp, os.O_RDONLY)
        try:
            fcntl.flock(fd, fcntl.LOCK_SH | fcntl.LOCK_NB)
            fcntl.flock(fd, fcntl.LOCK_UN)
        except OSError:
            out['running'] = True
        finally:
            os.close(fd)
    last, run.sel, until = last_selection(run.work)
    out['last'] = {k: last.get(k) for k in ('code', 'message')} if last else None
    out['build'] = run.sel.describe()
    try:
        run.load_lock()
    except C.BuildStop as e:
        out['note'] = e.message
        return _print_status(args, out)
    run.records = Records(run.work, readonly=True)
    pa, pb = build_plans(run, cfg)
    plan = pb or pa
    pr = run.progress(plan)
    out['steps'] = pr['steps']
    out['time_left_s'] = pr['time_left_s'] if pb is not None else None
    out['time_left_unknown'] = pr['unknown']
    if pb is not None and 'render' in pr['steps']:
        r = pr['steps']['render']
        out['blocks'] = {'done': r['done'], 'left': r['left'], 'total': r['total']}
    else:
        out['note'] = 'the blocks are not known until the grid step has run'
    if pb is not None:
        again = run.rework(pb)
        out['again'] = {s: len(again.get(s, ())) for s in COSTLY_AGAIN}
    out['line'] = progress_line(pr)
    return _print_status(args, out)


def _print_status(args, out):
    if args.json:
        print(json.dumps(out, indent=1, sort_keys=True))
        return C.EXIT_OK
    p = print
    p(f'Seafloor build in {out["work"]}' + (' (a build is running now)' if out['running'] else ''))
    if out['last']:
        code = out['last']['code']
        p(f'Last build: {out["last"]["message"]}' + (f' (exit {code})' if code is not None else ''))
    if out['build']: p(f'Building: {out["build"]}')
    if out['blocks']:
        b = out['blocks']
        p(f'Blocks: {b["done"]} done, {b["left"]} left, of {b["total"]}')
    if out['steps']:
        if out['time_left_s'] is not None:
            t = f'about {_hours(out["time_left_s"])}' if out['time_left_s'] else 'none'
            if out['time_left_unknown']: t += f', plus {", ".join(out["time_left_unknown"])} (not timed yet)'
            p(f'Time left: {t} (an estimate: each step\'s mean time per unit so far, times its units left, one at a time)')
        p(f'{"step":<10}{"done":>7}{"left":>7}{"mean s":>9}')
        for name in STEP_NAMES:
            s = out['steps'].get(name)
            if s is None: continue
            m = '' if s['mean_seconds'] is None else f'{s["mean_seconds"]:.1f}'
            p(f'{name:<10}{s["done"]:>7}{s["left"]:>7}{m:>9}')
    again = out.get('again') or {}
    if any(again.values()):
        p(f'Made again first: {again.get("render", 0)} finished blocks rendered and {again.get("prep", 0)} windows prepped '
          f'again, for files that were deleted (the next build needs --rerender)')
    if out['note']: p(out['note'])
    return C.EXIT_OK


def cmd_clean(args, cfg):
    run = Runner(args, cfg)
    if not os.path.isdir(run.work):
        print(f'nothing to clean: there is no {run.work}')
        return C.EXIT_OK
    run.take_folder()
    try:
        freed = []
        _, run.sel, _ = last_selection(run.work)
        try:
            run.load_lock()
            run.records = Records(run.work)
            pa, pb = build_plans(run, cfg)
            for plan in (pa, pb):
                if plan is None: continue
                for u in sorted(plan.all, key=Plan._sort_key):
                    if u[0] in TRANSIENT and run.records.get(u):
                        before = run.missing(run.records.get(u))
                        run.sweep([u], plan)
                        if len(run.missing(run.records.get(u))) > len(before): freed.append(u)
        except C.BuildStop as e:
            print(f'{e.message} (so only tmp/ was emptied)')
        if args.all:
            for entry in sorted(os.listdir(run.work)):
                if entry in KEEP_ON_CLEAN_ALL: continue
                p = os.path.join(run.work, entry)
                if os.path.isdir(p) and not os.path.islink(p): shutil.rmtree(p)
                else: os.remove(p)
            os.makedirs(run.tmpdir, exist_ok=True)
        print(f'cleaned {run.work}: tmp/ emptied, the files of {len(freed)} finished prep and render units removed'
              + ('; everything but ' + ', '.join(f'{k}/' for k in KEEP_ON_CLEAN_ALL) + ' removed' if args.all else '')
              + '. The next build makes again what it needs.')
        return C.EXIT_OK
    finally:
        run.release_folder()


def cmd_publish(args, cfg):
    run = Runner(args, cfg)
    if not os.path.isdir(run.work): raise C.BuildStop(C.EXIT_MISSING, f'there is no work folder at {run.work}: build first')
    run.take_folder()
    try:
        for f, what in ((PILOT_FILE, 'a pilot (--box)'), (SHARD_FILE, 'a shard (--rows)')):
            if os.path.exists(os.path.join(run.work, f)):
                raise C.BuildStop(C.EXIT_CHECK, f'{run.work} holds {what} ({f}): publish refuses it. Run build without '
                                                f'--box or --rows to the end, then publish.')
        run.load_lock()
        run.records = Records(run.work)
        if os.path.exists(os.path.join(run.work, JOIN_FILE)):
            # The shards' bands joined to this folder's top file (build --top, then join).
            run.sel = Selection(top=True)
            _, pt = build_plans(run, cfg)
            joined, why = run.join_record(pt) if pt is not None else (None, 'the top file is not built: run build --top')
            if joined is None: raise C.BuildStop(C.EXIT_MISSING, f'publish refuses the joined build: {why}, then publish')
        else:
            _, pb = build_plans(run, cfg)
            if pb is None or not run.satisfied(('pack', 'all'), pb):
                raise C.BuildStop(C.EXIT_MISSING, 'the build is not finished (pack is not done for these settings): run build first')
        run.install_signals()
        _, msg = run.call(run.call_request('pack', 'publish', {}), ('publish', 'all'))
        msg = run.result(('publish', 'all'), msg)
        _print_result(msg['result'])
        return C.EXIT_OK
    finally:
        run.close_workers()
        run.release_folder()


def _print_result(res):
    if res is None: return
    print(res if isinstance(res, str) else json.dumps(res, indent=1, sort_keys=True))


def cmd_inputs(args, cfg, func):
    """lock, fetch and check: inputs.py (P4) does the work, called with its own
    signatures by _inputs_call in the worker; no work folder needed."""
    run = Runner(args, cfg)
    run.echo_workers = True
    tmp = tempfile.mkdtemp(prefix='nvr-relief-')
    run.tmpdir, run.work_real = tmp, tmp
    kwargs = {}
    if func == 'lock': kwargs = {'newest': bool(args.newest), 'out': run.lock_path}
    if func == 'fetch': kwargs = {'sources': [os.path.abspath(os.path.expanduser(d)) for d in args.src or []]}
    try:
        run.install_signals()
        w = run.new_worker(cwd=tmp, tmpdir=tmp)
        req = run.call_request('inputs', func, kwargs, roots=[tmp] if func == 'check' else None)   # check writes nothing
        w.busy = (func, 'all'); w.send(req)
        _, msg = run.wait([w])[0]
        msg = run.result((func, 'all'), msg)
        res = msg['result']
        _print_result(res.get('text') if isinstance(res, dict) and 'text' in res else res)
        return C.EXIT_OK
    finally:
        run.close_workers()
        run.restore_signals()
        shutil.rmtree(tmp, ignore_errors=True)


def cmd_verify(args, cfg):
    """Make parts of a finished build again on the machine that made them and compare
    every byte (C10). It passes only when every planned check ran and none differed;
    the result goes into run/verify.json, with the build it checked, for publish to
    copy into build.json (out/build.json stays as pack or the join wrote it)."""
    run = Runner(args, cfg)
    if not os.path.isdir(run.work): raise C.BuildStop(C.EXIT_MISSING, f'there is no work folder at {run.work}: build first')
    run.take_folder()
    try:
        run.install_signals()
        run.load_lock()
        run.records = Records(run.work)
        _, run.sel, _ = last_selection(run.work)
        _, plan = build_plans(run, cfg)
        if plan is None: raise C.BuildStop(C.EXIT_MISSING, 'the build has not made its wet lists yet: run build first')
        left = [u for u in plan.units if not run.satisfied(u, plan)]
        if left: raise C.BuildStop(C.EXIT_MISSING, f'the build is not finished ({len(left)} units left, such as '
                                                   f'{_unit_label(left[0])}): run build first')
        joined = None
        if run.sel.kind == 'top':
            joined, why = run.join_record(plan)
            if joined is None: raise C.BuildStop(C.EXIT_MISSING, f'verify checks the joined build in this folder: {why}')
        run.new_worker()
        hid = run.host['id']
        v = run.cfg['verify']
        res = {'format': 1, 'host': hid, 'selection': run.sel.record(), 'pack': None, 'prep': [], 'windows_agree': [],
               'render': [], 'not_run': [], 'other_machines': [], 'compared': 0, 'passed': False}
        others = set()   # machines that made units this one cannot compare (C10: only like hosts)

        def made_on(u): return (run.records.get(u) or {}).get('host')

        def compare(u, scratch):
            h = made_on(u)
            if h != hid:
                others.add(h)
                return {'unit': u[1], 'step': u[0], 'result': f'not compared: made on machine {h}'}
            try:
                run.replay(u, plan, scratch)
                return {'unit': u[1], 'step': u[0], 'result': 'same'}
            except Mismatch as e:
                h = made_on(e.unit)
                if h != hid:
                    others.add(h)
                    return {'unit': u[1], 'step': u[0], 'result': f'not compared: {_unit_label(e.unit)} it reads was made on machine {h}'}
                diff = sorted(p for p in set(e.want) | set(e.got) if e.want.get(p) != e.got.get(p))
                return {'unit': e.unit[1], 'step': e.unit[0], 'result': 'different', 'files': diff}

        # 1. Pack again (a joined build: join the same shards again).
        if ('pack', 'all') in plan.position:
            s = run.scratch('verify-pack')
            res['pack'] = compare(('pack', 'all'), s)
            shutil.rmtree(s, ignore_errors=True)
        elif joined is not None:
            s = run.scratch('verify-join')
            res['pack'] = run.rejoin(plan, joined, s, hid, others)
            shutil.rmtree(s, ignore_errors=True)
        # 2. Prep windows made again, and the halo and shift check on each (only windows this machine prepped).
        windows = [u for u in plan.units if u[0] == 'prep']
        want = min(v['prep_windows'], len(windows))
        mine = [u for u in windows if made_on(u) == hid]
        chosen = _spread(mine, want)
        if len(chosen) < want:
            others.update(made_on(u) for u in windows if made_on(u) != hid)
            res['not_run'].append(f'{want - len(chosen)} of the {want} prep windows to make again: this machine prepped '
                                  f'{len(mine)} of the {len(windows)} windows')
        for u in chosen:
            s = run.scratch('verify-prep')
            res['prep'].append(compare(u, s))
            lv, z, x, y = C.parse_unit(u[1])
            agree = run.call({**run.call_request('prep', 'windows_agree', {'level': lv, 'z': z, 'x': x, 'y': y},
                                                 roots=[run.tmpdir]), 'optional': True}, u)[1]
            if agree.get('absent'):
                res['windows_agree'].append({'unit': u[1], 'result': 'not run: prep.py has no windows_agree(ctx, level, z, x, y)'})
            else:
                agree = run.result(u, agree)['result']
                ok = bool(isinstance(agree, dict) and agree.get('agree') is True)
                res['windows_agree'].append({'unit': u[1], 'result': 'agree' if ok else 'differ', 'detail': agree})
            shutil.rmtree(s, ignore_errors=True)
        # 3. Whole windows rendered again with their ring and recomposed (only windows wholly made here).
        composes = [u for u in plan.units if u[0] == 'compose']
        want = min(v['render_windows'], len(composes))
        groups = []
        for cu in composes:
            fins = [n for n in plan.needs[cu] if n[0] == 'finalise']
            blocks = sorted({r for f in fins for r in plan.needs[f] if r[0] == 'render'}, key=Plan._sort_key)
            units = [cu] + fins + [('aux', f[1]) for f in fins] + blocks + [p for b in blocks for p in plan.needs[b] if p[0] == 'prep']
            if blocks and len(blocks) <= v['max_blocks'] and all(made_on(x) == hid for x in units): groups.append((cu, fins, blocks))
        picked, budget = [], v['max_blocks']
        for g in _spread(groups, want) + groups:
            if len(picked) >= want: break
            if g not in picked and len(g[2]) <= budget: picked.append(g); budget -= len(g[2])
        if len(picked) < want:
            others.update(h for cu in composes for h in [made_on(cu)] if h != hid)
            res['not_run'].append(f'{want - len(picked)} of the {want} windows to render again and recompose: {len(groups)} '
                                  f'windows were made wholly on this machine within verify.max_blocks ({v["max_blocks"]})')
        for cu, fins, blocks in picked:
            s = run.scratch('verify-render')
            for u in blocks: res['render'].append(compare(u, s))
            for f in fins:
                res['render'].append(compare(f, s))
                res['render'].append(compare(('aux', f[1]), s))
            res['render'].append(compare(cu, s))
            shutil.rmtree(s, ignore_errors=True)
        # The verdict: every planned check ran, on units this machine made, and nothing differed.
        units = [r for r in [res['pack']] + res['prep'] + res['render'] if r]
        bad = [r for r in units + res['windows_agree'] if r['result'] in ('different', 'differ')]
        skipped = [r for r in units + res['windows_agree'] if r['result'].startswith(('not compared', 'not run'))]
        res['compared'] = sum(1 for r in units if r['result'] in ('same', 'different'))
        res['other_machines'] = sorted(h for h in others if h)
        res['passed'] = bool(res['compared']) and not bad and not skipped and not res['not_run']
        recorded = run.sel.kind != 'shard'   # a shard has no build to name: a joined build's verify is the join folder's
        if recorded:   # pack.record_verify writes run/verify.json with the build it checked, which publish looks for
            msg = run.call(run.call_request('pack', 'record_verify', {'result': res}, roots=[run.work, run.tmpdir]),
                           ('verify', 'all'))[1]
            run.result(('verify', 'all'), msg)
        else:          # a shard's own record: it names no build, and a shard is never published
            C.write_json(os.path.join(run.work, C.VERIFY_FILE), res)
        where = f'all in {os.path.join(run.work, C.VERIFY_FILE)}' + (', for publish to copy into build.json' if recorded else '')
        same = sum(1 for r in units if r['result'] == 'same')
        if bad:
            raise C.BuildStop(C.EXIT_CHECK, f'verify failed: {len(bad)} units gave different bytes when made again, such as '
                                            f'{bad[0].get("step", "prep")} {bad[0]["unit"]} ({where})')
        if not res['passed']:
            why = []
            if not res['compared']: why.append('it compared no unit')
            if res['other_machines']:
                why.append(f'units made on machine {", ".join(res["other_machines"])} can be compared only on that machine '
                           f'type (this one is {hid})')
            na = [r for r in res['windows_agree'] if r['result'].startswith('not run')]
            if na: why.append(f'the halo and shift check did not run on {_n(len(na), "window")} ({na[0]["result"][9:]})')
            if res['pack'] and res['pack']['result'].startswith('not run'):
                why.append(f'{res["pack"]["step"]} again did not run ({res["pack"]["result"][9:]})')
            why += [t for t in res['not_run'] if not res['other_machines']]
            if not why: why = [f'{len(skipped)} planned comparisons did not run']
            raise C.BuildStop(C.EXIT_CHECK, f'verify did not pass: {"; ".join(why)}. Of what it did compare, {same} units gave '
                                            f'the same bytes ({where}).')
        msg = f'verify passed: {same} units made again gave the same bytes ({where})'
        run.log(msg, echo=True)
        return C.EXIT_OK
    finally:
        run.close_workers()
        run.restore_signals()
        run.release_folder()


def shard_folder(path):
    """A shard's out/seafloor/ (its shard.json and bands), from its work folder or that folder itself."""
    p = os.path.abspath(os.path.expanduser(path))
    for d in (os.path.join(p, C.OUT_SEAFLOOR), p):
        if os.path.isfile(os.path.join(d, 'shard.json')): return os.path.realpath(d)
    raise C.BuildStop(C.EXIT_USAGE, f'{p} holds no shard.json: give each shard\'s work folder or its out/seafloor folder')


def cmd_join(args, cfg):
    """Join the shards' bands to this folder's top file (build --top), with pack.join
    (P9), into out/ for verify and publish."""
    run = Runner(args, cfg)
    if not os.path.isdir(run.work): raise C.BuildStop(C.EXIT_MISSING, f'there is no work folder at {run.work}: run build --top first')
    run.take_folder()
    try:
        run.install_signals()
        if os.path.exists(os.path.join(run.work, SHARD_FILE)):
            raise C.BuildStop(C.EXIT_USAGE, f'{run.work} holds a shard ({SHARD_FILE}): join in the work folder where build --top ran')
        if not os.path.exists(os.path.join(run.work, TOP_FILE)):
            raise C.BuildStop(C.EXIT_MISSING, f'{run.work} has no top file to join the bands to: run build --top here first')
        dirs, rows = [], {}
        for p in args.shard:
            d = shard_folder(p)
            if d in dirs: raise C.BuildStop(C.EXIT_USAGE, f'{d} is given twice')
            if (d + os.sep).startswith(os.path.realpath(run.work) + os.sep):
                raise C.BuildStop(C.EXIT_USAGE, f'{d} is inside this work folder, whose out/ the join rewrites: give the shards\' own folders')
            sh = _read_json(os.path.join(d, 'shard.json'))
            if not isinstance(sh, dict): raise C.BuildStop(C.EXIT_USAGE, f'{d}/shard.json is not a shard record')
            dirs.append(d); rows[d] = sh.get('rows') if isinstance(sh.get('rows'), list) else []
        dirs.sort(key=lambda d: (rows[d], d))   # north to south, so the same shards always join the same way
        run.load_lock()
        run.records = Records(run.work)
        run.sel = Selection(top=True)
        _, plan = build_plans(run, cfg)
        left = [u for u in plan.units if not run.satisfied(u, plan)] if plan is not None else ['grid']
        if left: raise C.BuildStop(C.EXIT_MISSING, 'the top file is not finished here: run build --top first, to the end')
        w, msg = run.call(run.call_request('pack', 'join', {'shard_dirs': dirs}, roots=[run.work, run.tmpdir],
                                           check_outputs=True), ('join', 'all'))
        res = run.result(('join', 'all'), msg)['result']
        C.write_json(os.path.join(run.work, JOIN_FILE), {
            'format': 1, 'key': run.join_key(plan), 'host': msg['host'], 'outputs': res['outputs'], 'info': res['info'],
            'shards': [{'dir': d, 'rows': rows[d], 'shard_sha256': C.sha256_file(os.path.join(d, 'shard.json'))} for d in dirs]})
        try: os.remove(os.path.join(run.work, PILOT_FILE))   # out/ is the joined build now, not a pilot's
        except FileNotFoundError: pass
        line = (f'joined {_n(len(dirs), "shard")} to the top file: the archives are staged in '
                f'{os.path.join(run.work, C.OUT_SEAFLOOR)}. Check them with build-relief.py verify, then publish them with '
                f'build-relief.py publish.')
        run.log(line, echo=True)
        return C.EXIT_OK
    finally:
        run.close_workers()
        run.restore_signals()
        run.release_folder()


def cmd_shards(args, cfg):
    """Compare the block rows neighbouring shards both rendered (C11)."""
    shards = []
    for p in args.shard:
        p = os.path.abspath(os.path.expanduser(p))
        f = os.path.join(p, SHARD_FILE) if os.path.isdir(p) else p
        d = _read_json(f)
        if not isinstance(d, dict) or not isinstance(d.get('edges'), dict) or not isinstance(d.get('rows'), list):
            raise C.BuildStop(C.EXIT_USAGE, f'{f} is not a shard record (run/shard.json of a build with --rows)')
        shards.append((f, d))
    if len(shards) < 2: raise C.BuildStop(C.EXIT_USAGE, 'give two or more shards to compare')
    problems, compared = [], 0
    for f, d in shards:
        if not d.get('lock_sha256') or not d.get('settings_sha256'):
            problems.append(f'{f} does not say which lock and settings its blocks were rendered with: build that shard again')
    for (fa, a), (fb, b) in ((x, y) for i, x in enumerate(shards) for y in shards[i + 1:]):
        # The settings that make tiles only (C2): a guard or a verify count may differ between machines.
        for k in ('lock_sha256', 'settings_sha256'):
            if a.get(k) != b.get(k):
                problems.append(f'{fa} and {fb} were built from different {"inputs (lock)" if k[0] == "l" else "settings"}')
        for uid in sorted(set(a['edges']) & set(b['edges'])):
            ea, eb = a['edges'][uid], b['edges'][uid]
            compared += 1
            if ea['key'] != eb['key']: problems.append(f'render {uid}: different inputs in {fa} and {fb}')
            elif ea['outputs'] != eb['outputs']:
                problems.append(f'render {uid}: different bytes in {fa} (machine {ea.get("host")}) and {fb} (machine {eb.get("host")})')
    if problems:
        raise C.BuildStop(C.EXIT_CHECK, f'the shards disagree on {len(problems)} counts, such as: {problems[0]}')
    if not compared:
        raise C.BuildStop(C.EXIT_USAGE, 'these shards share no block row: compare shards whose rows touch')
    print(f'the shards agree: {compared} blocks they both rendered are the same, byte for byte')
    return C.EXIT_OK


# --- The worker side -------------------------------------------------------------------------------

_GUARD = {'roots': None, 'blocked': []}
_LOCKS = {}


def _real(path, dir_fd=None):
    p = os.fsdecode(path)
    if not os.path.isabs(p):
        base = os.getcwd()
        if isinstance(dir_fd, int) and dir_fd >= 0:
            try: base = os.readlink(f'/proc/self/fd/{dir_fd}')
            except OSError: pass
        p = os.path.join(base, p)
    return os.path.realpath(p)


def _check_write(path, dir_fd=None):
    roots = _GUARD['roots']
    if roots is None or isinstance(path, int): return
    real = _real(path, dir_fd)
    if real.startswith(('/dev/', '/proc/')): return
    for r in roots:
        if real == r or real.startswith(r + os.sep): return
    _GUARD['blocked'].append(real)
    raise PermissionError(errno.EACCES, f'a build step may write only inside the work folder, not {real}')


def _audit(event, args):
    if _GUARD['roots'] is None: return
    if event == 'open':
        path, mode, flags = args
        if not isinstance(path, (str, bytes, os.PathLike)): return
        if isinstance(mode, str): w = any(c in mode for c in 'wax+')
        else: w = bool((flags or 0) & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND))
        if w: _check_write(path)
    elif event == 'os.rename':
        _check_write(args[0], args[2]); _check_write(args[1], args[3])
    elif event in ('os.remove', 'os.rmdir'):
        _check_write(args[0], args[1])
    elif event == 'os.mkdir':
        _check_write(args[0], args[2])
    elif event == 'os.symlink':
        _check_write(args[1], args[2])
    elif event == 'os.link':
        _check_write(args[1], args[3])
    elif event == 'os.truncate' and isinstance(args[0], (str, bytes, os.PathLike)):
        _check_write(args[0])


def _load_lock(path):
    if not path or not os.path.isfile(path): return None
    st = os.stat(path)
    k = (path, st.st_mtime_ns, st.st_size)
    if k not in _LOCKS:
        with open(path, encoding='utf-8') as f: _LOCKS.clear(); _LOCKS[k] = json.load(f)
    return _LOCKS[k]


def _context(req, tag):
    def log(*parts): print(f'[{tag}]', *parts, file=sys.stderr, flush=True)
    return C.Context(work=req['work'], cache=req['cache'], cfg=req['cfg'], lock=_load_lock(req.get('lock_path')),
                     box=tuple(req['box']) if req.get('box') else None, rows=tuple(req['rows']) if req.get('rows') else None,
                     offline=bool(req.get('offline')), repo=C.REPO, log=log)


def _vmhwm():
    try:
        with open('/proc/self/status', encoding='ascii') as f:
            for line in f:
                if line.startswith('VmHWM:'): return int(line.split()[1]) * 1024
    except OSError:
        pass
    return 0


def _reset_vmhwm():
    try:
        with open('/proc/self/clear_refs', 'w', encoding='ascii') as f: f.write('5')
    except OSError:
        pass


def _positional(func) -> int:
    import inspect
    try:
        ps = inspect.signature(func).parameters.values()
    except (TypeError, ValueError):
        return 2
    if any(p.kind == p.VAR_POSITIONAL for p in ps): return 2
    return sum(1 for p in ps if p.kind in (p.POSITIONAL_ONLY, p.POSITIONAL_OR_KEYWORD))


def _check_outputs(work, res):
    if not isinstance(res, dict) or set(res) != {'outputs', 'info'} or not isinstance(res['outputs'], dict) or not isinstance(res['info'], dict):
        raise TypeError('a step must return {"outputs": {path: sha256}, "info": {...}}')
    json.dumps(res, allow_nan=False)
    for rel, h in sorted(res['outputs'].items()):
        if not _out_path_ok(rel): raise ValueError(f'output path {rel!r} is not a path inside the work folder the step may write')
        p = os.path.join(work, rel)
        if not os.path.isfile(p): raise FileNotFoundError(f'the step returned {rel} but did not write it')
        if _file_hash(p) != h: raise ValueError(f'the step returned the wrong hash for {rel}')


def inputs_args(name, ctx, kw):
    """The arguments of inputs.py's lock, fetch and check (P4's own signatures), as (args, kwargs)."""
    if name == 'lock':
        return (ctx.cache,), {'newest': bool(kw.get('newest')), 'repo': ctx.repo, 'out': kw.get('out') or C.LOCK_PATH,
                              'log': ctx.log}
    if ctx.lock is None:
        raise C.BuildStop(C.EXIT_MISSING, 'there is no tools/relief/inputs.lock.json: run build-relief.py lock first')
    if name == 'fetch':
        return (ctx.lock, ctx.cache, list(kw.get('sources') or [])), {
            'offline': ctx.offline, 'min_free_gb': ctx.cfg['guards']['min_free_gb'], 'log': ctx.log}
    if name == 'check':
        return (ctx.lock, ctx.cache, ctx.cfg['blank_licence'], ctx.repo), {}
    raise KeyError(name)


def _inputs_call(mod, name, ctx, kw):
    """lock, fetch or check, and the plain lines to print (P4's own wording for check)."""
    a, k = inputs_args(name, ctx, kw)
    res = getattr(mod, name)(*a, **k)
    if name == 'lock':
        return {'text': f'wrote {k["out"]}: {len(res["tiles"])} BlueTopo tiles from {res["scheme"]["name"]}, box {res["box"]}'}
    if name == 'fetch':
        return {'counts': res, 'text': f'the cache {ctx.cache} holds every file the lock names, each checked: '
                                       f'{res.get("kept", 0)} kept, {res.get("moved", 0)} moved in, {res.get("downloaded", 0)} downloaded'}
    import licence
    lines = [f'{res["tiles"]} BlueTopo tiles: every GeoTIFF and attribute table matches its SHA-256 in the lock; '
             f'{res["charts"]} charts match.',
             licence.format_tally(res['licences'], res['blank_licence']),
             f'The licence check passes. {len(res["contributors"])} contributors, each the same in every tile.']
    return {'text': '\n'.join(lines), 'tiles': res['tiles'], 'charts': res['charts'], 'licences': res['licences']}


def _run_request(req, host):
    t0 = time.monotonic()
    _reset_vmhwm()
    _GUARD['blocked'] = []
    roots = req.get('roots')
    _GUARD['roots'] = [os.path.realpath(r) for r in roots] if roots is not None else None
    try:
        if req['op'] == 'run':
            st = C.step(req['step'])
            try:
                mod = importlib.import_module(st['module'])
                func = getattr(mod, st['func'])
            except (ImportError, AttributeError) as e:
                return {'ok': False, 'stop': {'code': C.EXIT_MISSING, 'message': f'tools/relief/{st["module"]}.py or its '
                                                                                  f'{st["func"]}() cannot be loaded ({e})'}}
            ctx = C.step_context(_context(req, f'{req["step"]} {req["unit"]}'), req['step'])
            pu = C.parse_unit(req['unit'])
            if st['name'] == 'pack':
                # contract.py says pack(ctx, records); README C6 says pack(ctx) reading done/ itself: take either.
                res = func(ctx, req.get('records') or []) if _positional(func) >= 2 else func(ctx)
            elif st['per'] == 'once': res = func(ctx)
            elif st['per'] == 'level': res = func(ctx, pu[0])
            else: res = func(ctx, pu[0], *pu[1:])
            _check_outputs(req['work'], res)
        else:
            try:
                mod = importlib.import_module(req['module'])
                func = getattr(mod, req['func'])
            except (ImportError, AttributeError) as e:
                if req.get('optional'): return {'ok': False, 'absent': True}
                return {'ok': False, 'stop': {'code': C.EXIT_MISSING, 'message': f'tools/relief/{req["module"]}.py or its '
                                                                                  f'{req["func"]}() cannot be loaded ({e})'}}
            ctx = _context(req, req['func'])
            if req['module'] == 'inputs': res = _inputs_call(mod, req['func'], ctx, req.get('kwargs') or {})
            else: res = func(ctx, **(req.get('kwargs') or {}))
            if req.get('check_outputs'): _check_outputs(req['work'], res)
            json.dumps(res, allow_nan=False)
        if _GUARD['blocked']:
            raise PermissionError(errno.EACCES, f'the step tried to write outside the work folder: {", ".join(_GUARD["blocked"][:3])}')
        return {'ok': True, 'result': res, 'seconds': time.monotonic() - t0, 'vmhwm': _vmhwm(), 'host': host}
    except C.BuildStop as e:
        return {'ok': False, 'stop': {'code': e.code, 'message': e.message}}
    except ModuleNotFoundError as e:
        return {'ok': False, 'stop': {'code': C.EXIT_MISSING, 'message': f'a package is missing: {e.name} (install '
                                                                         f'tools/relief/requirements.txt in the build\'s Python)'}}
    except BaseException:
        return {'ok': False, 'bug': traceback.format_exc()}
    finally:
        _GUARD['roots'] = None


def worker_main():
    """One worker: reads requests from stdin, answers on stdout, logs on stderr."""
    sys.dont_write_bytecode = True
    try:
        import ctypes
        ctypes.CDLL(None, use_errno=True).prctl(1, signal.SIGKILL, 0, 0, 0)   # die with the runner (PR_SET_PDEATHSIG)
    except Exception:
        pass
    if os.getppid() == 1: return 0
    proto = os.fdopen(os.dup(1), 'w', encoding='utf-8')
    os.dup2(2, 1)   # anything a step prints goes to the log, never into the answers
    sys.addaudithook(_audit)

    def send(obj):
        proto.write(json.dumps(obj, allow_nan=False, separators=(',', ':')) + '\n'); proto.flush()

    fp = C.host_fingerprint()
    send({'hello': True, 'host': fp})
    stdin = sys.stdin.buffer
    while True:
        line = stdin.readline()
        if not line: return 0
        req = json.loads(line)
        resp = _run_request(req, fp['id'])
        try:
            send(resp)
        except ValueError:
            send({'ok': False, 'bug': 'the step returned something that is not JSON (NaN or an object)'})


# --- Command line ---------------------------------------------------------------------------------

def parse_args(argv):
    # `--box -77.5,38,-76,39`: argparse takes a value starting with '-' for an option, so join it on.
    argv = list(argv)
    for i in range(len(argv) - 1):
        if argv[i] == '--box': argv[i:i + 2] = [f'--box={argv[i + 1]}']; break
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument('--config', default=C.CONFIG_PATH, help='settings (default tools/relief/config.json)')
    common.add_argument('--work', default=C.DEFAULT_WORK, help='work folder (default ~/nvr-relief-work)')
    common.add_argument('--cache', default=C.DEFAULT_CACHE, help='BlueTopo cache (default ~/nvr-depth-cache)')
    p = argparse.ArgumentParser(prog='build-relief.py', description='The seafloor relief build (tools/relief/README.md).')
    sub = p.add_subparsers(dest='command', required=True, metavar='command')
    s = sub.add_parser('lock', parents=[common], help='write inputs.lock.json')
    s.add_argument('--newest', action='store_true', help='from NOAA\'s newest tile scheme (the only network read of it)')
    s = sub.add_parser('fetch', parents=[common], help='fill the cache from the lock')
    s.add_argument('--from', dest='src', action='append', default=[], help='move files from this folder (same disk) first; repeatable')
    s.add_argument('--offline', action='store_true')
    sub.add_parser('check', parents=[common], help='check the cache against the lock and the licences; writes nothing')
    s = sub.add_parser('build', parents=[common], help='run every unit not yet done, through pack')
    s.add_argument('--offline', action='store_true')
    s.add_argument('--max-hours', type=float, help='start no unit after this many hours (exit 75)')
    s.add_argument('--until', choices=STEP_NAMES, help='stop when every unit of this step is done')
    s.add_argument('--rows', help='a shard: whole bands of z10 rows, first:last')
    s.add_argument('--box', help='a pilot over the windows that meet west,south,east,north')
    s.add_argument('--local', action='store_true',
                   help='with --box: a quick pilot of only the blocks that meet the box, from inputs over its own area')
    s.add_argument('--top', action='store_true', help='the top file for joining shards: the low pass and the pyramid only')
    s.add_argument('--jobs', type=int, default=1, help='workers for water, aux, finalise and compose (default 1)')
    s.add_argument('--accept-host-change', action='store_true', help='carry on when this machine renders different bytes')
    s.add_argument('--rerender', action='store_true',
                   help='accept rendering or prepping finished blocks and windows again, for files that were deleted')
    sub.add_parser('verify', parents=[common], help='make parts again and compare every byte')
    s = sub.add_parser('join', parents=[common], help='join the shards\' bands to the top file built here with --top')
    s.add_argument('shard', nargs='+', help='a shard\'s work folder or its out/seafloor folder')
    s = sub.add_parser('status', parents=[common], help='blocks done and left, time left, why it last stopped')
    s.add_argument('--json', action='store_true')
    sub.add_parser('publish', parents=[common], help='copy the staged archives into site/map/seafloor')
    s = sub.add_parser('clean', parents=[common], help='remove tmp/ and the files no unit still needs')
    s.add_argument('--all', action='store_true', help='also everything but done/, bundle/, out/, run/, log/ and grid/')
    s = sub.add_parser('shards', parents=[common], help='compare the edge rows of shards (their run/shard.json)')
    s.add_argument('shard', nargs='+', help='a shard\'s work folder or its run/shard.json')
    return p.parse_args(argv)


COMMANDS = {'build': cmd_build, 'status': cmd_status, 'clean': cmd_clean, 'publish': cmd_publish, 'verify': cmd_verify,
            'shards': cmd_shards, 'join': cmd_join,
            'lock': lambda a, c: cmd_inputs(a, c, 'lock'), 'fetch': lambda a, c: cmd_inputs(a, c, 'fetch'),
            'check': lambda a, c: cmd_inputs(a, c, 'check')}


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    if argv[:1] == ['_worker']: return worker_main()
    args = parse_args(argv)
    try:
        cfg = C.load_config(os.path.abspath(os.path.expanduser(args.config)))
        return COMMANDS[args.command](args, cfg)
    except C.BuildStop as e:
        print(e.message, file=sys.stderr, flush=True)
        return e.code
    except Exception:
        traceback.print_exc()
        print('build-relief.py stopped on an error in its own code (above); nothing more was recorded', file=sys.stderr)
        return C.EXIT_BUG


if __name__ == '__main__':
    sys.exit(main())
