"""Renders one real seafloor block twice with Blender Cycles (CPU, fixed seed) and compares the light
with the reference rendered on the first build machine.
Usage: probe_render.py <render_chunk.py> <chunk.npz> <cfg.json> <out.json> <setup_seconds>"""
import sys, os, json, time, hashlib, subprocess, platform, numpy as np
rc, chunk, cfg, out, setup_s = sys.argv[1:6]
K = os.path.dirname(os.path.abspath(__file__))
def read_exr(path):
    import OpenEXR
    f = OpenEXR.File(path)
    for p in f.parts:
        for k, ch in p.channels.items():
            if k.endswith('Combined'): return np.asarray(ch.pixels)[..., :3].astype(np.float32)
    raise RuntimeError('no Combined pass')
def cpu():
    info = {}
    try:
        txt = open('/proc/cpuinfo').read()
        for key in ('model name', 'cpu family', 'model', 'flags'):
            for l in txt.splitlines():
                if l.split(':')[0].strip() == key: info[key] = l.split(':', 1)[1].strip(); break
        fl = info.pop('flags', '').split()
        info['avx'] = sorted(f for f in fl if f.startswith('avx'))
    except Exception as e: info['error'] = str(e)
    info['nproc'] = os.cpu_count(); info['machine'] = platform.machine()
    try: info['mem_gb'] = round(os.sysconf('SC_PAGE_SIZE') * os.sysconf('SC_PHYS_PAGES') / 2**30, 1)
    except Exception: pass
    return info
runs = []
for i in range(2):
    exr = os.path.join(K, f'probe{i}.exr')
    t = time.time()
    p = subprocess.run([sys.executable, '-I', rc, '--', chunk, cfg, exr], capture_output=True, text=True)
    line = [l for l in p.stdout.splitlines() if l.startswith('CHUNK')]
    if p.returncode or not line:
        runs.append({'error': (p.stdout[-1500:] + p.stderr[-1500:])}); continue
    L = read_exr(exr); os.remove(exr)
    np.save(os.path.join(K, f'light{i}.npy'), L)
    q = np.clip(np.round(np.sqrt(np.clip(L, 0, None)) * 255), 0, 255).astype(np.uint8)
    runs.append({'wall_s': round(time.time() - t, 1), **json.loads(line[0][6:]), 'sha256_float': hashlib.sha256(L.tobytes()).hexdigest(),
                 'sha256_8bit': hashlib.sha256(q.tobytes()).hexdigest(), 'shape': list(L.shape)})
res = {'cpu': cpu(), 'setup_s': int(setup_s), 'runs': runs}
ref = os.path.join(K, 'ref-light.npy')
if os.path.exists(ref) and os.path.exists(os.path.join(K, 'light0.npy')):
    A = np.load(ref); Bv = np.load(os.path.join(K, 'light0.npy'))
    d = np.abs(A - Bv); qa = np.round(np.sqrt(np.clip(A, 0, None)) * 255); qb = np.round(np.sqrt(np.clip(Bv, 0, None)) * 255)
    dq = np.abs(qa - qb)
    res['vs_reference'] = {'identical': bool((A == Bv).all()), 'max_abs': float(d.max()), 'mean_abs': float(d.mean()),
                           'p99_abs': float(np.percentile(d, 99)), 'levels_8bit_max': int(dq.max()), 'levels_8bit_mean': float(dq.mean()),
                           'share_8bit_differ': float((dq > 0).mean())}
json.dump(res, open(out, 'w'), indent=1)
print(json.dumps(res, indent=1)[:3000])
