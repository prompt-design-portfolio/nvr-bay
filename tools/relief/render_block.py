"""The scene and render steps of the seafloor build (part P7).

tools/relief/README.md, Contracts C5.8 to C5.10 and C6:

    scene(ctx, level)                  -> scene/<level>.json
    render_block(ctx, level, z, x, y)  -> light/<level>/<z>-<x>-<y>.npz

`scene` renders a flat, unshadowed floor once per level (the light every
block's shade is measured against) and works out L_max, how far a shadow can
reach, from the coarse layer. `render_block` builds one block's meshes with
heights.py, renders them in its own Blender process and keeps the light.

The Blender side is in this file too (`python -I render_block.py blender ...`),
so the step's code hash (C.code_sha256) covers it. Blender settings, as in
Stage 1 (tools/relief/prototype/render_chunk.py): Cycles on the CPU, the
config's seed with no animated seed, no adaptive sampling, threads FIXED at
render.threads, a 1-pixel BOX filter, OpenImageDenoise with RGB, albedo and
normal at ACCURATE, the result written as a 32-bit EXR and read back with
OpenEXR. One process per block, so nothing carries over between blocks.

The film is transparent, so the EXR's alpha says how much of each pixel the
floor covers. In `even` mode land beyond the rim has no floor; there the light
is filled with the flat light (`light = rgb + (1 - alpha) x flat_rgb`), so a
pixel with no floor reads as flat, unshadowed ground (shade 1), as Stage 1's
no-land render had it, never as the sky.

    python -I tools/relief/render_block.py probe   # Blender's own details (info['blender'])

Stops (C10): no Blender (bpy) or no OpenEXR is exit 3 before any work; a
Blender run over BLENDER_TIMEOUT_S, or one the system kills, is exit 74 (run
the same command again); a Blender that starts and then fails is a bug.

Hand-over notes (P10, P11, P12):
- One host id per machine: each unit's info['host'] is C.host_fingerprint()
  with no extra, the same id the runner's worker puts in done/<step>/<unit>.json
  `host` and uses for the host-change probe. Blender's own details (version,
  build, Cycles' CPU kernel, OIDN, Embree's hash) are in info['blender'], for
  build.json `hosts` if P12 wants them; the id already holds the bpy and
  OpenEXR versions and the CPU flags, and OIDN and Embree come inside the
  pinned bpy wheel. If P12 wants Blender's details in the id itself, the
  worker should pass render_block.blender_extra() to C.host_fingerprint(),
  and host() here must change with it.
- BLENDER_TIMEOUT_S (20 minutes; a block takes about a minute) is a constant
  here for P12 to move into the settings if wanted. Its stop is exit 74; P11
  may add "time" to the C10 row for EXIT_GUARD.
- At the low level the fine mesh reaches 62 px south-east of the core, not
  mesh.fine_min_px (64): the prep reach there is 64 px and the rim's windows
  need 2 of them (heights.fine_reach_px; recorded as info['fine_reach_px']).
  P0 or P12 can make contract.reach_px add heights.pixel_margin so the full
  64 px fit. mesh.fine_* are measured from the block's core, as
  contract.reach_px measures them; P11 should say "past the core", not "past
  the camera", in the C2 rows mesh.fine_min_px, fine_nw_m and fine_se_m.
- heights.check_settings stops two settings the schema accepts (exit 2):
  relief.rim_px above relief.rim_mean_px // 2 in even mode, and
  sun.elevation - sun.angle / 2 at or below 0. P0 may add both to
  contract.validate_config.
"""
from __future__ import annotations

import glob
import hashlib
import importlib.util
import json
import math
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import contract as C  # noqa: E402
import heights  # noqa: E402

FLAT_CAMERA = 64        # the flat reference: a 64 x 64 camera ...
FLAT_PAD = 16           # ... over a flat floor 16 px wider on every side (as Stage 1)
BLENDER_TIMEOUT_S = 20 * 60   # one block takes about a minute; this catches a hung Blender well inside a 2 h slice
PROBE_TIMEOUT_S = 300         # the probe takes about a second
BLENDER_PYTHON = None         # the Python that runs Blender: None is this one (sys.executable); tests point it elsewhere
NEEDS_HERE = ('numpy', 'OpenEXR')  # what this process needs besides Blender (OpenEXR reads the render back)
INFO_TAG = 'NVRBLENDER '
COVERED = 1 - 1e-6      # alpha at or above this: the floor covers the pixel


# --- Settings handed to Blender ---------------------------------------------------------

def blender_settings(cfg: dict) -> dict:
    """Only what the Blender side reads, from the step's settings."""
    r, s, k = cfg['render'], cfg['sun'], cfg['sky']
    return {'samples': int(cfg['samples']), 'seed': int(r['seed']), 'threads': int(r['threads']),
            'denoise': bool(r['denoise']), 'bounces': int(r['bounces']), 'albedo': float(r['albedo']),
            'sun_azimuth': float(s['azimuth']), 'sun_elevation': float(s['elevation']),
            'sun_angle': float(s['angle']), 'sun_energy': float(s['energy']),
            'sky_colour': [float(v) for v in k['colour']], 'sky_strength': float(k['strength'])}


def child_env(ctx) -> dict:
    """The Blender process's environment: no PYTHON* variables, C.DETERMINISTIC_ENV,
    and its temporary files in the work folder's tmp/."""
    env = {k: v for k, v in os.environ.items() if not k.startswith('PYTHON')}
    env.update(C.DETERMINISTIC_ENV)
    tmp = ctx.path(C.TMP_DIR)
    os.makedirs(tmp, exist_ok=True)
    env['TMPDIR'] = tmp
    return env


# --- Running Blender ----------------------------------------------------------------------

def read_exr(path: str):
    """The Combined pass of a Blender EXR as float32 H x W x 4 (RGBA, row 0 at the top)."""
    import numpy as np
    import OpenEXR
    f = OpenEXR.File(path)
    for part in f.parts:
        for name, ch in sorted(part.channels.items()):
            if name.split('.')[-1] == 'Combined' or name.endswith('Combined.RGBA') or name == 'RGBA':
                px = np.asarray(ch.pixels)
                if px.ndim == 3 and px.shape[2] == 4: return px.astype(np.float32)
    raise C.BuildStop(C.EXIT_CHECK, f'no RGBA Combined pass in {path}')


def _python() -> str:
    return BLENDER_PYTHON or sys.executable


def run_blender(ctx, arrays: dict, settings: dict, tag: str):
    """Render one heights file (C5.9) in its own Blender process. Returns
    (rgba float32 H x W x 4, what Blender reported). Its files in tmp/ are
    removed whatever happens. A run over BLENDER_TIMEOUT_S, or one the system
    kills, stops the build (exit 74); a Blender that fails on its own is a bug."""
    import numpy as np  # noqa: F401
    base = ctx.path(f'{C.TMP_DIR}/render/{tag}')
    hpath = ctx.path(arrays.pop('_path')) if '_path' in arrays else base + '.npz'
    spath, exr = base + '.json', base + '.exr'
    os.makedirs(os.path.dirname(base), exist_ok=True)
    os.makedirs(os.path.dirname(hpath), exist_ok=True)
    try:
        C.save_arrays(hpath, **arrays)
        C.write_json(spath, settings)
        cmd = [_python(), '-I', os.path.abspath(__file__), 'blender', hpath, spath, exr]
        try:
            p = subprocess.Popen(cmd, env=child_env(ctx), stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        except OSError as e:
            raise C.BuildStop(C.EXIT_MISSING, f'Blender cannot be started ({e}): run with the build\'s own Python, which has '
                                              'the packages in tools/relief/requirements.txt') from None
        try:
            out, err = p.communicate(timeout=BLENDER_TIMEOUT_S)
        except subprocess.TimeoutExpired:
            p.kill(); p.communicate()
            raise C.BuildStop(C.EXIT_GUARD, f'Blender took over {BLENDER_TIMEOUT_S / 60:g} minutes on {tag} (a block takes about '
                                            'a minute), so it was stopped: check that nothing else is loading the machine, '
                                            'then run the same command again to render it again') from None
        except BaseException:
            p.kill(); p.communicate()
            raise
        if p.returncode < 0:
            raise C.BuildStop(C.EXIT_GUARD, f'Blender was killed by the system on {tag} (signal {-p.returncode}), most likely '
                                            'for want of memory: make room, then run the same command again')
        lines = [ln for ln in out.splitlines() if ln.startswith(INFO_TAG)]
        if p.returncode != 0 or not lines or not os.path.exists(exr):
            raise RuntimeError(f'Blender failed on {tag} (exit {p.returncode}):\n{out[-3000:]}\n{err[-3000:]}')
        info = json.loads(lines[-1][len(INFO_TAG):])
        rgba = read_exr(exr)
        return rgba, info
    finally:
        for f in (hpath, spath, exr, hpath + '.part', spath + '.part'):
            try: os.remove(f)
            except FileNotFoundError: pass


_EXTRA = {}


def blender_extra() -> dict:
    """Blender's own details: its version and build, Cycles' CPU kernel, the
    OpenImageDenoise version and Embree's library hash (each unit's
    info['blender']). Asked once per process from a short Blender run, which
    also proves Blender starts: if it does not, the build stops with exit 3."""
    if 'v' not in _EXTRA:
        env = {k: v for k, v in os.environ.items() if not k.startswith('PYTHON')}
        env.update(C.DETERMINISTIC_ENV)
        fix = 'run with the build\'s own Python, which has the packages in tools/relief/requirements.txt'
        try:
            p = subprocess.run([_python(), '-I', os.path.abspath(__file__), 'probe'], env=env,
                               capture_output=True, text=True, timeout=PROBE_TIMEOUT_S)
        except OSError as e:
            raise C.BuildStop(C.EXIT_MISSING, f'Blender (bpy) cannot be started ({e}): {fix}') from None
        except subprocess.TimeoutExpired:
            raise C.BuildStop(C.EXIT_GUARD, f'Blender (bpy) did not answer within {PROBE_TIMEOUT_S} s (it takes about a '
                                            'second): check that nothing else is loading the machine, then run the same '
                                            'command again') from None
        lines = [ln for ln in p.stdout.splitlines() if ln.startswith(INFO_TAG)]
        if p.returncode != 0 or not lines:
            raise C.BuildStop(C.EXIT_MISSING, f'Blender (bpy) does not start: {fix}.\n{p.stderr[-2000:]}')
        _EXTRA['v'] = json.loads(lines[-1][len(INFO_TAG):])
    return dict(_EXTRA['v'])


def need_tools() -> dict:
    """Stop with exit 3 before any work if this Python lacks a package the
    step needs (NEEDS_HERE) or Blender does not start. Returns blender_extra()."""
    for mod in NEEDS_HERE:
        if importlib.util.find_spec(mod) is None:
            raise C.BuildStop(C.EXIT_MISSING, f'the {mod} package is not installed in this Python: run with the build\'s own '
                                              'Python, which has the packages in tools/relief/requirements.txt')
    return blender_extra()


def host() -> dict:
    """This machine's fingerprint: C.host_fingerprint() with no extra, the id
    the runner records for the unit (done/ `host`) and probes on. Blender's
    own details go beside it in info['blender']."""
    return C.host_fingerprint()


# --- The scene step (C5.8) ---------------------------------------------------------------------

def flat_arrays(cell: float) -> dict:
    """A flat floor at 0 m, FLAT_PAD px wider than a FLAT_CAMERA camera on every side."""
    import numpy as np
    n = FLAT_CAMERA + 2 * FLAT_PAD
    empty = np.zeros((0, 0), np.float32)
    out = {'camera': np.array([FLAT_CAMERA, FLAT_CAMERA], np.int64), 'cell_m': np.array(cell, np.float64),
           'fine': np.zeros((n, n), np.float32), 'fine_drop': np.zeros((n - 1, n - 1), bool),
           'fine_at': np.array([0.5 - FLAT_PAD, 0.5 - FLAT_PAD], np.float64), 'fine_step': np.array(1.0, np.float64)}
    for m in ('ring2', 'ring3'):
        out[m] = empty; out[m + '_drop'] = np.zeros((0, 0), bool)
        out[m + '_at'] = np.zeros(2, np.float64); out[m + '_step'] = np.array(1.0, np.float64)
    return out


def flat_light(ctx, level: str, cell: float):
    """Mean light of a flat, unshadowed floor (per channel, exact sums), and Blender's report."""
    rgba, info = run_blender(ctx, flat_arrays(cell), blender_settings(ctx.cfg), f'{level}/flat')
    if rgba.shape != (FLAT_CAMERA, FLAT_CAMERA, 4) or not (rgba[..., 3] >= COVERED).all():
        raise C.BuildStop(C.EXIT_CHECK, 'the flat reference render does not cover its camera: a bug in the scene')
    flat = [math.fsum(float(v) for v in rgba[..., k].ravel()) / rgba[..., k].size for k in range(3)]
    if not all(math.isfinite(v) and v > 0 for v in flat):
        raise C.BuildStop(C.EXIT_CHECK, f'the flat reference light is not positive: {flat}')
    return flat, info


def scene(ctx, level: str) -> dict:
    """scene/<level>.json: the flat light, the deepest depth, L_max and ring 3's reach."""
    L = C.level(level)
    heights.check_settings(ctx.cfg)
    need_tools()
    coarse = C.load_arrays(ctx.path(C.COARSE_FILE))
    nums = heights.scene_numbers(ctx.cfg, L, coarse)
    del coarse
    reach = list(heights.fine_reach_px(ctx.cfg, L))
    t0 = time.time()
    flat, binfo = flat_light(ctx, L.name, nums['cell_m'])
    ctx.log(f'scene {L.name}: flat light {[round(v, 4) for v in flat]}, L_max {nums["l_max_m"]:.0f} m '
            f'({nums["ring3_px"]} px), {time.time() - t0:.1f} s')
    short = ctx.cfg['mesh']['fine_min_px']
    if min(reach) < short:
        ctx.log(f'scene {L.name}: the fine mesh reaches {reach[0]} px north-west and {reach[1]} px south-east of each core, '
                f'below mesh.fine_min_px ({short}): the prep reach leaves no more room (recorded as fine_reach_px)')
    rec = {'format': C.FORMAT, 'level': L.name, 'cell_m': nums['cell_m'], 'flat_rgb': flat,
           'deepest_m': nums['deepest_m'], 'l_max_m': nums['l_max_m'], 'ring3_px': nums['ring3_px']}
    rel = C.scene_path(L)
    sha = C.write_json(ctx.path(rel), rec)
    info = {'flat_rgb': flat, 'deepest_m': nums['deepest_m'], 'l_max_m': nums['l_max_m'], 'ring3_px': nums['ring3_px'],
            'cell_m': nums['cell_m'], 'fine_reach_px': reach, 'blender': binfo['extra'], 'host': host()}
    return {'outputs': {rel: sha}, 'info': info}


def load_scene(ctx, level: str) -> dict:
    with open(ctx.path(C.scene_path(level)), encoding='utf-8') as f: s = json.load(f)
    if s.get('format') != C.FORMAT or s.get('level') != C.level(level).name:
        raise C.BuildStop(C.EXIT_CHECK, f'{C.scene_path(level)} is not a scene record for {level}: run the scene step again')
    if s['cell_m'] != C.cell_m(ctx.cfg, level):
        raise C.BuildStop(C.EXIT_CHECK, f'{C.scene_path(level)} was made with another grid.ref_lat: run the scene step again')
    return s


# --- The render step (C5.9, C5.10) ------------------------------------------------------------------

def fill_light(rgba, flat):
    """Light from the transparent film: the floor's light, plus the flat light
    where the camera sees no floor. float16, H x W x 3."""
    import numpy as np
    a = np.clip(rgba[..., 3:4], 0.0, 1.0)
    light = rgba[..., :3] + (np.float32(1.0) - a) * np.asarray(flat, np.float32)
    return light.astype(np.float16)


def render_block(ctx, level: str, z: int, x: int, y: int) -> dict:
    """light/<level>/<z>-<x>-<y>.npz for one wet block."""
    import numpy as np
    L = C.level(level)
    if z != L.zb: raise C.BuildStop(C.EXIT_USAGE, f'a {L.name} block is a zoom {L.zb} tile, not zoom {z}')
    heights.check_settings(ctx.cfg)
    need_tools()
    sc = load_scene(ctx, L.name)
    wx, wy = C.window_of_block(x, y)
    prep = C.load_arrays(ctx.path(C.prep_path(L, L.zw, wx, wy)))
    coarse = C.load_arrays(ctx.path(C.COARSE_FILE))
    arrays, minfo = heights.block_meshes(ctx.cfg, L, x, y, prep, coarse, int(sc['ring3_px']))
    cam = C.block_camera(ctx.cfg, L, x, y)
    o = [int(v) for v in prep['origin']]
    shown = prep['count'][cam[0] - o[0]:cam[0] - o[0] + cam[2], cam[1] - o[1]:cam[1] - o[1] + cam[2]] > 0
    del prep, coarse
    arrays['_path'] = C.heights_path(L, z, x, y)
    t0 = time.time()
    rgba, binfo = run_blender(ctx, arrays, blender_settings(ctx.cfg), f'{L.name}/{z}-{x}-{y}')
    del arrays
    if rgba.shape != (cam[2], cam[2], 4):
        raise C.BuildStop(C.EXIT_CHECK, f'the render of {L.name} block {z}/{x}/{y} is {rgba.shape}, not {cam[2]} x {cam[2]}')
    if not np.isfinite(rgba).all():
        raise C.BuildStop(C.EXIT_CHECK, f'the render of {L.name} block {z}/{x}/{y} holds light that is not a number: render it again')
    light = fill_light(rgba, sc['flat_rgb'])
    bare = rgba[..., 3] < COVERED
    rel = C.light_path(L, z, x, y)
    sha = C.save_arrays(ctx.path(rel), light=light, origin=np.array(cam[:2], np.int64))
    ctx.log(f'render {L.name}/{z}-{x}-{y}: {binfo["seconds"]["build"]:.1f} s build, {binfo["seconds"]["render"]:.1f} s render, '
            f'{time.time() - t0:.1f} s in all')
    info = {'l_max_m': sc['l_max_m'], 'ring3_px': sc['ring3_px'], 'past_ring2': minfo['past_ring2'],
            'ring3_cells_past_ring2': minfo['ring3_cells_past_ring2'], 'mode': minfo['mode'],
            'meshes': {m: minfo[m] for m in heights.MESHES}, 'fine_reach_px': minfo['fine_reach_px'],
            'shown_px': int(shown.sum()), 'shown_bare_px': int((shown & bare).sum()), 'bare_px': int(bare.sum()),
            'blender': binfo['extra'], 'host': host()}
    return {'outputs': {rel: sha}, 'info': info}


# --- The Blender side (run as `python -I render_block.py blender ...`) -------------------------------------

def _extra(bpy) -> dict:
    """Blender's own details (info['blender'])."""
    import _cycles
    root = os.path.dirname(bpy.utils.resource_path('LOCAL'))
    lib = os.path.join(root, 'lib')
    oidn = sorted(glob.glob(os.path.join(lib, 'libOpenImageDenoise_core.so.*')))
    embree = sorted(glob.glob(os.path.join(lib, 'libembree*.so*')))
    eh = None
    if embree:
        h = hashlib.sha256()
        with open(embree[0], 'rb') as f:
            for chunk in iter(lambda: f.read(1 << 20), b''): h.update(chunk)
        eh = h.hexdigest()[:16]
    caps = None
    for ln in str(_cycles.system_info()).splitlines():
        if 'capabilities' in ln: caps = ln.split(':', 1)[1].strip()
    hb = bpy.app.build_hash
    return {'blender': bpy.app.version_string, 'blender_build': hb.decode() if isinstance(hb, bytes) else str(hb),
            'cycles_cpu': caps, 'cycles_embree': bool(_cycles.with_embree), 'cycles_oidn': bool(_cycles.with_openimagedenoise),
            'oidn': oidn[0].rsplit('.so.', 1)[1] if oidn else None, 'embree_sha16': eh}


def _grid_mesh(bpy, name, z, xs, ys, drop):
    """A height field: vertex (r, c) at (xs[c], ys[r], z[r, c]); quads where drop is False."""
    import numpy as np
    H, W = z.shape
    X, Y = np.meshgrid(xs, ys)
    co = np.stack([X, Y, z.astype(np.float64)], -1).reshape(-1, 3).astype(np.float32)
    idx = np.arange(H * W, dtype=np.int32).reshape(H, W)
    a = idx[:-1, :-1]; b = idx[:-1, 1:]; c = idx[1:, 1:]; d = idx[1:, :-1]
    keep = ~drop
    quads = np.stack([a[keep], d[keep], c[keep], b[keep]], -1).ravel()
    nq = int(keep.sum())
    me = bpy.data.meshes.new(name)
    me.vertices.add(H * W); me.vertices.foreach_set('co', co.ravel())
    me.loops.add(nq * 4); me.loops.foreach_set('vertex_index', quads)
    me.polygons.add(nq); me.polygons.foreach_set('loop_start', np.arange(0, nq * 4, 4, dtype=np.int32))
    me.update(calc_edges=True)
    me.polygons.foreach_set('use_smooth', np.ones(nq, bool))
    return bpy.data.objects.new(name, me), nq


def _blender_main(hpath: str, spath: str, exr: str) -> int:
    import numpy as np
    import bpy
    import mathutils
    t0 = time.time()
    with np.load(hpath, allow_pickle=False) as zf: h = {k: zf[k] for k in zf.files}
    with open(spath, encoding='utf-8') as f: s = json.load(f)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    cell = float(heights.scalar(h['cell_m'])); Hc, Wc = (int(v) for v in h['camera'])
    mat = bpy.data.materials.new('floor'); mat.use_nodes = True
    bsdf = mat.node_tree.nodes['Principled BSDF']
    bsdf.inputs['Base Color'].default_value = (s['albedo'],) * 3 + (1,)
    bsdf.inputs['Roughness'].default_value = 1.0
    if 'Specular IOR Level' in bsdf.inputs: bsdf.inputs['Specular IOR Level'].default_value = 0.0
    counts, ztop = {}, 0.0
    for name in heights.MESHES:
        z = h[name]
        if z.ndim != 2 or min(z.shape) < 2 or h[name + '_drop'].all(): continue
        at, step = h[name + '_at'], float(heights.scalar(h[name + '_step']))
        # Camera pixel u (rows down, columns right, from its top-left corner) is at
        # x = (u_col - Wc / 2) cell, y = -(u_row - Hc / 2) cell: north is +y.
        xs = (at[1] + step * np.arange(z.shape[1], dtype=np.float64) - Wc / 2) * cell
        ys = -(at[0] + step * np.arange(z.shape[0], dtype=np.float64) - Hc / 2) * cell
        ob, nq = _grid_mesh(bpy, name, z, xs, ys, h[name + '_drop'])
        ob.data.materials.append(mat); sc.collection.objects.link(ob)
        counts[name] = {'vertices': int(z.size), 'quads': nq}
        ztop = max(ztop, float(z.max()))
    sun = bpy.data.lights.new('sun', 'SUN'); sun.energy = s['sun_energy']; sun.angle = math.radians(s['sun_angle'])
    so = bpy.data.objects.new('sun', sun); sc.collection.objects.link(so)
    az, el = math.radians(s['sun_azimuth']), math.radians(s['sun_elevation'])
    to = mathutils.Vector((-math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), -math.sin(el)))
    so.rotation_euler = to.to_track_quat('-Z', 'Y').to_euler()
    w = bpy.data.worlds.new('sky'); sc.world = w; w.use_nodes = True
    bg = w.node_tree.nodes['Background']
    bg.inputs['Color'].default_value = tuple(s['sky_colour']) + (1,); bg.inputs['Strength'].default_value = s['sky_strength']
    cam = bpy.data.cameras.new('cam'); cam.type = 'ORTHO'
    cam.sensor_fit = 'AUTO'; cam.clip_start = 1; cam.clip_end = 1e6
    co = bpy.data.objects.new('cam', cam); sc.collection.objects.link(co)
    view = s.get('view')  # tests only: look at another square of camera pixels
    if view:
        (u0, u1), (v0, v1), npx = view['rows'], view['cols'], int(view['px'])
        cam.ortho_scale = (u1 - u0) * cell
        co.location = (((v0 + v1) / 2 - Wc / 2) * cell, -((u0 + u1) / 2 - Hc / 2) * cell, ztop + 500.0)
        rx = ry = npx
    else:
        cam.ortho_scale = max(Wc, Hc) * cell
        co.location = (0.0, 0.0, ztop + 500.0)
        rx, ry = Wc, Hc
    co.rotation_euler = (0, 0, 0)
    sc.camera = co
    r = sc.render; r.engine = 'CYCLES'; r.resolution_x = rx; r.resolution_y = ry; r.resolution_percentage = 100
    r.film_transparent = True
    cy = sc.cycles
    cy.device = 'CPU'; cy.samples = s['samples']; cy.seed = s['seed']; cy.use_animated_seed = False
    cy.use_adaptive_sampling = False
    cy.use_denoising = s['denoise']
    cy.denoiser = 'OPENIMAGEDENOISE'; cy.denoising_input_passes = 'RGB_ALBEDO_NORMAL'; cy.denoising_prefilter = 'ACCURATE'
    cy.denoising_quality = 'HIGH'; cy.denoising_use_gpu = False
    cy.max_bounces = s['bounces']; cy.diffuse_bounces = s['bounces']
    cy.glossy_bounces = 0; cy.transmission_bounces = 0; cy.volume_bounces = 0
    cy.pixel_filter_type = 'BOX'; cy.filter_width = 1.0
    cy.use_auto_tile = True; cy.tile_size = 1024
    r.threads_mode = 'FIXED'; r.threads = s['threads']
    sc.view_settings.view_transform = 'Standard'; sc.view_settings.look = 'None'
    im = r.image_settings
    if hasattr(im, 'media_type'): im.media_type = 'MULTI_LAYER_IMAGE'
    im.file_format = 'OPEN_EXR_MULTILAYER'; im.color_depth = '32'; im.exr_codec = 'ZIP'
    r.filepath = exr
    t1 = time.time()
    bpy.ops.render.render(write_still=True)
    info = {'meshes': counts, 'px': rx * ry, 'extra': _extra(bpy),
            'seconds': {'build': round(t1 - t0, 2), 'render': round(time.time() - t1, 2)}}
    print(INFO_TAG + json.dumps(info, sort_keys=True), flush=True)
    return 0


def _probe() -> int:
    import bpy
    print(INFO_TAG + json.dumps(_extra(bpy), sort_keys=True), flush=True)
    return 0


if __name__ == '__main__':
    if len(sys.argv) == 5 and sys.argv[1] == 'blender':
        sys.exit(_blender_main(*sys.argv[2:5]))
    if len(sys.argv) == 2 and sys.argv[1] == 'probe':
        sys.exit(_probe())
    print(__doc__.strip(), file=sys.stderr)
    sys.exit(C.EXIT_USAGE)
