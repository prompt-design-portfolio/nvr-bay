"""Prepares a depth mosaic for the relief render.
In:  mosaic .npz (mosaic.py): elev (m, up), contrib, z, x0..y1 (512-px tiles), res.
Out: .npz with water (0..1, the charts' water outline, antialiased), depth (m, positive
down, filled, smoothed where the survey is coarse, destriped), and the steps' diagnostics.
Usage: prep.py <mosaic.npz> <out.npz>"""
import sys, os, json, math, time, numpy as np, importlib.util, concurrent.futures as cf
from scipy import ndimage as ndi
spec = importlib.util.spec_from_file_location('bd', '/home/user/nvr-bay/tools/depth/build-depth.py'); bd = importlib.util.module_from_spec(spec); spec.loader.exec_module(bd)
R = 6378137.0; WORLD = 2 * math.pi * R; SUPER = 4
STRIPE_SIGMA_M = 22.0; TAU_MIN = 0.15; TAU_MAX = 0.4
def log(*a): print(time.strftime('%H:%M:%S'), *a, flush=True)

# ---------- the charts' water outline (build-depth.py's rule) ----------
def water_block(args):
    z12x, z12y, r0, c0, n, res, x0m, y1m = args
    from rasterio import features
    from rasterio.transform import from_origin
    shapes = bd.chart_shapes(bd.chart_readers(bd.chart_files()), z12x, z12y)
    tx0, ty0, tx1, ty1 = bd.tile_bounds(12, z12x, z12y)
    fine = n * SUPER; tf = from_origin(tx0, ty1, res / SUPER, res / SUPER)
    def mask(k):
        if not shapes[k]: return np.zeros((fine, fine), bool)
        return features.rasterize(((g, 1) for g, _ in shapes[k]), out_shape=(fine, fine), transform=tf, fill=0, dtype='uint8').astype(bool)
    d4, d5, l4, l5 = mask('depth4'), mask('depth5'), mask('land4'), mask('land5')
    cov5 = d5 | l5
    w = (d5 | (d4 & ~cov5)) & ~(l5 | (l4 & ~cov5))
    return r0, c0, w.reshape(n, SUPER, n, SUPER).sum(axis=(1, 3)).astype(np.uint8)

def water_fraction(z, x0, y0, x1, y1, res):
    H, W = (y1 - y0) * 512, (x1 - x0) * 512
    # z12 tiles over the grid, and each one's place in it.
    f = 2 ** (12 - z)  # z12 tiles per grid tile (may be < 1)
    n = int(512 / f)   # grid pixels per z12 tile
    jobs = []
    for ty in range(int(y0 * f), int(math.ceil(y1 * f))):
        for tx in range(int(x0 * f), int(math.ceil(x1 * f))):
            r0 = int(round((ty / f - y0) * 512)); c0 = int(round((tx / f - x0) * 512))
            jobs.append((tx, ty, r0, c0, n, res, 0, 0))
    out = np.zeros((H, W), np.uint8)
    with cf.ProcessPoolExecutor(4) as ex:
        for i, (r0, c0, blk) in enumerate(ex.map(water_block, jobs, chunksize=4)):
            ra, rb, ca, cb = max(r0, 0), min(r0 + n, H), max(c0, 0), min(c0 + n, W)
            if rb > ra and cb > ca: out[ra:rb, ca:cb] = blk[ra - r0:rb - r0, ca - c0:cb - c0]
    return out.astype(np.float32) / (SUPER * SUPER)

# ---------- smoothing by survey quality ----------
def sigma_m(r):
    """How much to smooth a survey's depths (metres, Gaussian sigma)."""
    full = r['coverage'] == '1'; bathy = r['bathy_coverage'] == '1'
    interp = r['source_survey_id'].endswith('.interpolated')
    hu = float(r['horizontal_uncert_fixed'] or 0)
    if full and bathy: return 0.0
    if full and not interp: return 0.0
    if full and interp: return 0.0
    return float(np.clip(hu * 0.6, 25, 45))  # sparse or generalised: no detail to keep

def blur(x, s):
    """Gaussian blur; wide ones on a coarser copy (block mean, blur, bilinear back)."""
    if s < 6: return ndi.gaussian_filter(x, s, mode='nearest')
    k = int(s // 3); H, W = x.shape
    Hp, Wp = -(-H // k) * k, -(-W // k) * k
    xp = np.pad(x, ((0, Hp - H), (0, Wp - W)), mode='edge')
    c = xp.reshape(Hp // k, k, Wp // k, k).mean(axis=(1, 3))
    c = ndi.gaussian_filter(c, math.sqrt(max(s * s - k * k / 12.0, 1.0)) / k, mode='nearest')
    up = ndi.zoom(c, k, order=1, grid_mode=True, mode='nearest')
    return up[:H, :W].astype(np.float32)

def nconv(v, ok, s):
    """Gaussian blur of v over the pixels where ok, normalised (no bleed from the rest)."""
    if s <= 0: return v
    a = blur(np.where(ok, v, 0).astype(np.float32), s)
    b = blur(ok.astype(np.float32), s)
    with np.errstate(invalid='ignore', divide='ignore'):
        return np.where(b > 1e-4, a / b, np.nan).astype(np.float32)

# ---------- survey stripes: wedge notch in the spectrum, by window ----------
def destripe(d, ok, isi, known, cell, win=256, hp=8.0, kmin_px=2.5, kmax_px=40.0, factor=6.0, half=30, clamp=0.2):
    """Removes straight survey-line stripes, keeping real features.
    Only fine detail is touched: r = d minus its Gaussian blur (hp pixels). In each
    window (256 px, half overlap) the stripe directions are found as narrow spikes in
    the spectrum's power by direction (1-degree bins, several times the median of the
    directions around them): in r itself (multibeam swath artefacts), and in the map of
    which pixels NOAA interpolated between survey lines (set-line surveys). Along each
    such direction, the median of r over a line of 2*half+1 pixels is the stripe there:
    a median, so a scour hole, mound or wreck crossing the line does not move it. That
    is taken away, faded across windows, limited to +/- clamp metres."""
    from scipy.ndimage import map_coordinates
    H, W = d.shape; hop = win // 2
    r = (d - ndi.gaussian_filter(d, hp, mode='nearest')).astype(np.float32)
    w1 = np.sin(np.pi * (np.arange(win) + 0.5) / win) ** 2
    w2 = np.outer(w1, w1)  # Hann: sums to 1 at half overlap
    ky = np.fft.fftfreq(win)[:, None]; kx = np.fft.fftfreq(win)[None, :]
    k = np.hypot(kx, ky); ang = (np.degrees(np.arctan2(ky, kx)) + 180) % 180
    band = (k > 1 / kmax_px) & (k < 1 / kmin_px)
    bins = np.floor(ang).astype(int) % 180
    near = np.array([o for o in range(-15, 16) if abs(o) > 2])
    def spikes(x):
        P = np.abs(np.fft.fft2(x * w2)) ** 2
        pw = np.bincount(bins[band], P[band], minlength=180)
        loc = np.median(pw[(np.arange(180)[:, None] + near[None, :]) % 180], axis=1)
        lm = (pw >= np.roll(pw, 1)) & (pw >= np.roll(pw, -1))
        ratio = pw / np.maximum(loc, 1e-12)
        h = np.where(lm & (ratio > factor) & (pw > 2 * np.median(pw)))[0]
        return sorted(h, key=lambda i: -ratio[i])[:3]
    s = np.zeros((H, W), np.float32)
    t = np.arange(-half, half + 1, dtype=np.float32)
    stats = {'windows': 0, 'hot': 0}
    for r0 in range(-hop, H, hop):
        for c0 in range(-hop, W, hop):
            ra, rb, ca, cb = max(r0, 0), min(r0 + win, H), max(c0, 0), min(c0 + win, W)
            if rb - ra < 32 or cb - ca < 32: continue
            okw = ok[ra:rb, ca:cb]
            if okw.mean() < 0.2: continue
            stats['windows'] += 1
            def full(a):
                o = np.zeros((win, win), np.float32); o[ra - r0:rb - r0, ca - c0:cb - c0] = a; return o
            hot = set(spikes(full(r[ra:rb, ca:cb] * okw)))
            kn = known[ra:rb, ca:cb]; ii = isi[ra:rb, ca:cb]
            fr = ii[kn].mean() if kn.any() else 0
            if 0.1 < fr < 0.9:
                hot |= set(spikes(full((ii - fr) * kn)))
            if not hot: continue
            stats['hot'] += len(hot)
            yy, xx = np.mgrid[ra:rb, ca:cb].astype(np.float32)
            wgt = w2[ra - r0:rb - r0, ca - c0:cb - c0]
            for h in hot:
                th = np.radians(h + 0.5 + 90)  # lines run across the spectral direction
                ux, uy = np.cos(th), np.sin(th)
                samp = np.stack([map_coordinates(r, [yy + ti * uy, xx + ti * ux], order=1, mode='nearest') for ti in t])
                s[ra:rb, ca:cb] += wgt * np.median(samp, axis=0)
    s = np.clip(s, -clamp, clamp)
    return (d - s).astype(np.float32), s, stats['hot'] / max(stats['windows'], 1)

def main():
    src, outp = sys.argv[1], sys.argv[2]
    m = np.load(src); elev = m['elev']; contrib = m['contrib']; z = int(m['z'])
    x0, y0, x1, y1 = (int(m[k]) for k in ('x0', 'y0', 'x1', 'y1')); res = float(m['res'])
    H, W = elev.shape
    lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * ((y0 + y1) / 2) / 2 ** z))))
    cell = res * math.cos(math.radians(lat))
    log('grid', W, 'x', H, 'z', z, 'cell', round(cell, 2), 'm at lat', round(lat, 3))
    wf = water_fraction(z, x0, y0, x1, y1, res)
    water = wf > 0
    log('water share', round(float(water.mean()), 3))
    d = np.where(water, -elev, np.nan).astype(np.float32)
    d = np.where(np.isnan(d), np.nan, np.maximum(d, 0))
    has = ~np.isnan(d)
    gap = water & ~has
    log('water with no BlueTopo', round(float(gap.sum() / max(water.sum(), 1)), 4))
    # Fill gaps from the nearest surveys, wider and wider.
    f = d.copy()
    for s in (2, 4, 8, 16, 32, 64, 128):
        miss = water & np.isnan(f)
        if not miss.any(): break
        g = nconv(np.nan_to_num(f), ~np.isnan(f), s)
        f[miss] = g[miss]
    still = water & np.isnan(f)
    log('still empty after fill', int(still.sum()))
    f[still] = 0.0
    # Smoothing by survey quality.
    con = json.load(open('bt/contributors.json'))
    ids = np.unique(contrib)
    lut_s = {int(v): (sigma_m(con[str(int(v))]) if str(int(v)) in con else 0.0) for v in ids if v}
    smap = np.zeros(contrib.shape, np.float32)
    for v, s in lut_s.items(): smap[contrib == v] = s
    smap[gap] = 40.0  # filled from nearby: no detail of its own
    lut_i = {int(v): (str(int(v)) in con and con[str(int(v))]['source_survey_id'].endswith('.interpolated')) for v in ids if v}
    isi = np.zeros(contrib.shape, np.float32)
    for v, t in lut_i.items():
        if t: isi[contrib == v] = 1.0
    smap = blur(smap, 30.0 / cell)  # no seams where surveys meet
    levels = [0, 6, 15, 30, 60]
    okw = water
    L = [f if s == 0 else nconv(f, okw, s / cell) for s in levels]
    out = np.zeros_like(f)
    for i in range(len(levels) - 1):
        a, b = levels[i], levels[i + 1]
        t = np.clip((smap - a) / (b - a), 0, 1)
        sel = (smap >= a) & (smap <= b) if i < len(levels) - 2 else (smap >= a)
        out = np.where(sel, L[i] * (1 - t) + L[i + 1] * t, out)
    out = np.where(water, out, np.nan)
    log('smoothed: share of water smoothed > 10 m', round(float((smap[water] > 10).mean()), 3))
    # Survey stripes. They run where NOAA's interpolated strips sit between measured
    # swaths (set-line surveys, and gaps between multibeam swaths): the contributor band
    # shows exactly where. There, the depth is smoothed across the line spacing and every
    # detail taller than TAU is put back (soft threshold): scour holes, mounds, wrecks
    # and channel walls are metres tall and stay; stripes are centimetres and go.
    known = (contrib > 0).astype(np.float32)
    k = max(3, int(round(60.0 / cell)) | 1)
    num = ndi.uniform_filter(isi, k); den = ndi.uniform_filter(known, k)
    with np.errstate(invalid='ignore', divide='ignore'):
        frac = np.where(den > 0.3, num / np.maximum(den, 1e-6), 0)
    edges = (np.abs(np.diff(isi, axis=0, prepend=isi[:1])) + np.abs(np.diff(isi, axis=1, prepend=isi[:, :1]))) > 0
    dens = ndi.uniform_filter(edges.astype(np.float32), k)
    inter = np.clip((np.minimum(frac, 1 - frac) - 0.04) / 0.08, 0, 1) * np.clip((dens - 0.01) / 0.03, 0, 1)
    inter = blur(inter, 20.0 / cell) * water
    log('interleaved (striped) share of water', round(float((inter[water] > 0.5).mean()), 3))
    if z >= 13:
        sm = nconv(np.nan_to_num(out), water, STRIPE_SIGMA_M / cell)
        r = out - sm
        # The cut follows the stripes' own height nearby (2.5 x the mean absolute
        # detail over about 120 m), between TAU_MIN and TAU_MAX.
        ar = np.where(water, np.abs(np.nan_to_num(r)), 0).astype(np.float32)
        kk = max(3, int(round(120.0 / cell)) | 1)
        mad = ndi.uniform_filter(ar, kk) / np.maximum(ndi.uniform_filter(water.astype(np.float32), kk), 1e-3)
        tau = np.clip(2.5 * mad, TAU_MIN, TAU_MAX)
        # Garrote: detail under tau goes, detail well over it stays almost whole
        # (a 1 m mound with tau 0.3 m keeps 0.91 m).
        with np.errstate(divide='ignore', invalid='ignore'):
            cored = sm + np.where(np.abs(r) > tau, r - tau * tau / r, 0)
        ds = np.where(water, out + inter * (cored - out), np.nan)
        removed = np.where(water, out - ds, 0)
        log('stripes: removed rms (m) where striped', round(float(np.sqrt(np.mean(removed[inter > 0.5] ** 2))) if (inter > 0.5).any() else 0, 4))
    else:
        ds, removed = out, np.zeros_like(out)
    depth = np.where(water, np.maximum(ds, 0), np.nan).astype(np.float32)
    np.savez_compressed(outp, water=wf.astype(np.float16), depth=depth, raw=np.where(water, f, np.nan).astype(np.float32), smap=smap.astype(np.float16),
                        removed=removed.astype(np.float16), inter=inter.astype(np.float16), z=z, x0=x0, y0=y0, x1=x1, y1=y1, res=res, cell=cell, lat=lat)
    log('saved', outp)
main()
