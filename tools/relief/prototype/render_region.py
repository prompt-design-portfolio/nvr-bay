"""Renders a prepared region of seafloor in chunks with Blender and joins the light.
Usage: render_region.py <prep.npz> <cfg.json> <outdir> [r0,r1,c0,c1 core rect | all]
Writes <outdir>/light.npy (float16, H x W x 3, the core rect) and meta.json."""
import sys, os, json, math, time, subprocess, numpy as np
from scipy import ndimage as ndi
HERE = os.path.dirname(os.path.abspath(__file__))
PY = os.path.join(HERE, '..', 'venv', 'bin', 'python')
import os
EXAG = 60.0; PLATEAU = 2.0; BANK_M = 12.0
# RELIEF_LAND=none: no step; land continues the nearest seafloor, so land casts no shadow
# (the shore shadow is then added in composition, as if cast on the water surface).
LAND = os.environ.get('RELIEF_LAND', 'step')
C = 1024; B = 32; K = 4
def log(*a): print(time.strftime('%H:%M:%S'), *a, flush=True)

def heights(wf, depth, cell):
    """Exaggerated heights (m): the seafloor under the water, the land a flat step
    PLATEAU m above the water rising over a soft bank BANK_M wide from the shore."""
    water = wf >= 0.5; land = ~water
    dist, (ir, ic) = ndi.distance_transform_edt(land, return_indices=True)
    dep = np.where(water, np.nan_to_num(depth), 0).astype(np.float32)
    ext = dep[ir, ic]  # land: the depth at the nearest water pixel
    t = np.clip((dist - 0.5) / max(BANK_M / cell, 1.0), 0, 1)
    g = np.where(land, t * t * (3 - 2 * t), 0)
    h = (1 - g) * (-ext) + g * PLATEAU
    if LAND == 'none': h = -ext
    h = np.where(water, -dep, h)
    return (h * EXAG).astype(np.float32)

def downsample(wf, depth, n):
    H, W = wf.shape[0] // n * n, wf.shape[1] // n * n
    w = wf[:H, :W].reshape(H // n, n, W // n, n)
    d = np.nan_to_num(depth[:H, :W]).reshape(H // n, n, W // n, n)
    ok = (~np.isnan(depth[:H, :W])).reshape(H // n, n, W // n, n).astype(np.float32)
    s = ok.sum(axis=(1, 3))
    dd = np.where(s > 0, (d * ok).sum(axis=(1, 3)) / np.maximum(s, 1), np.nan)
    return w.mean(axis=(1, 3)).astype(np.float32), dd.astype(np.float32)

def read_exr(path):
    import OpenEXR
    f = OpenEXR.File(path)
    for p in f.parts:
        for k, ch in p.channels.items():
            if k.endswith('Combined'): return np.asarray(ch.pixels)[..., :3].astype(np.float32)
    raise RuntimeError('no Combined pass in ' + path)

def render(chunk, cfg_path, work, name):
    np.savez(os.path.join(work, name + '.npz'), **chunk)
    exr = os.path.join(work, name + '.exr')
    p = subprocess.run([PY, '-I', os.path.join(HERE, 'render_chunk.py'), '--', os.path.join(work, name + '.npz'), cfg_path, exr],
                       capture_output=True, text=True)
    info = [l for l in p.stdout.splitlines() if l.startswith('CHUNK')]
    if p.returncode or not info:
        raise RuntimeError('render failed: ' + p.stdout[-2000:] + p.stderr[-2000:])
    img = read_exr(exr); os.remove(exr); os.remove(os.path.join(work, name + '.npz'))
    return img, json.loads(info[0][6:])

def flat_reference(cfg_path, work, cell):
    z = np.zeros((96, 96), np.float32)
    ch = dict(fine=z, fine_r=-16, fine_c=-16, coarse=np.zeros((0, 0), np.float32), coarse_r=0, coarse_c=0,
              coarse_drop=np.zeros((0, 0), bool), cell=cell, K=K, cam_w=64, cam_h=64)
    img, _ = render(ch, cfg_path, work, 'flat')
    return img.reshape(-1, 3).mean(0)

def main():
    prep, cfg_path, outdir = sys.argv[1], sys.argv[2], sys.argv[3]
    os.makedirs(outdir, exist_ok=True); work = os.path.join(outdir, 'work'); os.makedirs(work, exist_ok=True)
    p = np.load(prep); cell = float(p['cell'])
    wf = p['water'].astype(np.float32); depth = p['depth']
    down = int(sys.argv[5]) if len(sys.argv) > 5 else 1
    if down > 1:
        wf, depth = downsample(wf, depth, down); cell *= down
    H, W = wf.shape
    np.save(os.path.join(outdir, 'water.npy'), wf.astype(np.float16)); np.save(os.path.join(outdir, 'depth.npy'), depth.astype(np.float32))
    z = heights(wf, depth, cell)
    if len(sys.argv) > 4 and sys.argv[4] != 'all':
        R0, R1, C0, C1 = map(int, sys.argv[4].split(','))
    else:
        R0, R1, C0, C1 = 0, H, 0, W
    nwf, sef = max(64, round(600 / cell)), max(64, round(240 / cell))
    nwc, sec = round(3300 / cell), round(800 / cell)
    log('region', W, 'x', H, 'core', R0, R1, C0, C1, 'cell', round(cell, 2), 'margins fine', nwf, sef, 'coarse', nwc, sec)
    flat = flat_reference(cfg_path, work, cell)
    log('flat light', flat.round(4).tolist())
    acc = np.zeros((R1 - R0, C1 - C0, 3), np.float32); ws = np.zeros((R1 - R0, C1 - C0), np.float32)
    chunks = [(r, min(r + C, R1), c, min(c + C, C1)) for r in range(R0, R1, C) for c in range(C0, C1, C)]
    times = []
    for i, (cr0, cr1, cc0, cc1) in enumerate(chunks):
        a0, a1, b0, b1 = max(cr0 - B, 0), min(cr1 + B, H), max(cc0 - B, 0), min(cc1 + B, W)
        f0, f1, g0, g1 = max(cr0 - nwf, 0), min(cr1 + sef, H), max(cc0 - nwf, 0), min(cc1 + sef, W)
        # Coarse skirt on a K grid.
        q0 = max(cr0 - nwc, 0) // K * K; q1 = min(cr1 + sec, H) // K * K
        s0 = max(cc0 - nwc, 0) // K * K; s1 = min(cc1 + sec, W) // K * K
        zc = z[q0:q1, s0:s1].reshape((q1 - q0) // K, K, (s1 - s0) // K, K).mean(axis=(1, 3))
        # Leave out coarse quads lying inside the fine mesh (shrunk by one coarse cell).
        vr = q0 + K * np.arange(zc.shape[0]) + (K - 1) / 2; vc = s0 + K * np.arange(zc.shape[1]) + (K - 1) / 2
        inr = (vr >= f0 + K) & (vr <= f1 - 1 - K); inc = (vc >= g0 + K) & (vc <= g1 - 1 - K)
        qin_r = inr[:-1] & inr[1:]; qin_c = inc[:-1] & inc[1:]
        drop = qin_r[:, None] & qin_c[None, :]
        if drop.size == 0 or drop.all() or min(zc.shape) < 2:
            zc = np.zeros((0, 0), np.float32); drop = np.zeros((0, 0), bool)
        ch = dict(fine=z[f0:f1, g0:g1], fine_r=f0 - a0, fine_c=g0 - b0, coarse=zc.astype(np.float32), coarse_r=q0 - a0, coarse_c=s0 - b0,
                  coarse_drop=drop, cell=cell, K=K, cam_w=b1 - b0, cam_h=a1 - a0)
        img, info = render(ch, cfg_path, work, f'c{i}')
        # Weight: 1 inside the core, fading to 0 over B pixels outside it.
        rr = np.arange(a0, a1)[:, None]; cc = np.arange(b0, b1)[None, :]
        dout = np.maximum(np.maximum(np.maximum(cr0 - rr, rr - (cr1 - 1)), 0), np.maximum(np.maximum(cc0 - cc, cc - (cc1 - 1)), 0))
        w = np.clip(1 - dout / (B + 1), 0, 1).astype(np.float32)
        # Clip to the core rect.
        ra0, ra1, rb0, rb1 = max(a0, R0), min(a1, R1), max(b0, C0), min(b1, C1)
        sl = (slice(ra0 - a0, ra1 - a0), slice(rb0 - b0, rb1 - b0))
        acc[ra0 - R0:ra1 - R0, rb0 - C0:rb1 - C0] += img[sl] * w[sl][..., None]
        ws[ra0 - R0:ra1 - R0, rb0 - C0:rb1 - C0] += w[sl]
        times.append(info['render_s'] + info['build_s'])
        log(f'chunk {i + 1}/{len(chunks)}', info, 'verts', ch['fine'].size + zc.size)
    light = acc / np.maximum(ws, 1e-6)[..., None]
    np.save(os.path.join(outdir, 'light.npy'), light.astype(np.float16))
    json.dump({'prep': prep, 'down': down, 'core': [R0, R1, C0, C1], 'flat': flat.tolist(), 'cell': cell, 'chunks': len(chunks),
               'seconds': round(sum(times), 1), 'exag': EXAG, 'plateau_m': PLATEAU, 'land': LAND, 'bank_m': BANK_M, 'cfg': json.load(open(cfg_path))},
              open(os.path.join(outdir, 'meta.json'), 'w'), indent=1)
    log('done', round(sum(times)), 's')
main()
