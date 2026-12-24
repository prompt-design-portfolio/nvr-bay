"""Turns rendered light into option A (full-colour water) and option B (shadow and
highlight overlay), RGBA uint8, land see-through apart from the shore shadow."""
import numpy as np
STOPS = [0, 1.5, 3.5, 7, 12, 20, 30, 45]
HEX = ['#5fa6c4', '#3f86ab', '#2c6890', '#1d4c72', '#143a5c', '#0e2a47', '#0a1f38', '#06152a']
def srgb_to_lin(c): return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
def lin_to_srgb(c): return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(np.maximum(c, 0), 1 / 2.4) - 0.055)
RGB = np.array([[int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)] for h in HEX])
def ramp(depth):
    d = np.clip(np.nan_to_num(depth), 0, STOPS[-1])
    return np.stack([np.interp(d, STOPS, RGB[:, k]) for k in range(3)], -1)  # sRGB
LUM = np.array([0.2126, 0.7152, 0.0722])
def shade(light, flat):
    """Light relative to open flat ground: 1 = flat and unshadowed."""
    return light.astype(np.float32) / np.asarray(flat, np.float32)
def option_a(light, flat, depth, water, gain=1.0):
    S = shade(light, flat)
    base = srgb_to_lin(ramp(depth))
    lin = base * S * gain
    # Soft shoulder so lit slopes never clip.
    lin = np.where(lin > 0.6, 0.6 + (1 - 0.6) * (1 - np.exp(-(lin - 0.6) / (1 - 0.6))), lin)
    rgb = lin_to_srgb(lin)
    a = np.clip(water, 0, 1)
    return np.concatenate([np.clip(rgb * 255 + 0.5, 0, 255), a[..., None] * 255 + 0.5], -1).astype(np.uint8)
def option_b(light, flat, water, ks=0.85, kh=0.55):
    S = (shade(light, flat) * LUM).sum(-1)
    sh = np.clip(1 - S, 0, 1) * ks
    hi = np.clip(S - 1, 0, 1) * kh
    a = np.where(S < 1, sh, hi) * np.clip(water, 0, 1)
    v = np.where(S < 1, 0, 255)
    return np.stack([v, v, v, np.clip(a * 255 + 0.5, 0, 255)], -1).astype(np.uint8)
def shore_shadow_mask(water_full, cell, core, plateau_m=2.0, exag=60.0, el=32.0, angle=7.0):
    """1 where land on the step shades the water (sun from the north-west), fading over the
    penumbra; worked out from the water outline alone, at the render's resolution."""
    import math
    h = plateau_m * exag
    full = h / math.tan(math.radians(el + angle / 2)); far = h / math.tan(math.radians(el - angle / 2))
    land = 1 - np.clip(water_full.astype(np.float32), 0, 1)
    r0, r1, c0, c1 = core
    K = int(far / (cell * math.sqrt(2))) + 1
    a0, b0 = max(r0 - K, 0), max(c0 - K, 0)
    L = land[a0:r1, b0:c1]
    m = np.zeros_like(L)
    for k in range(1, K + 1):
        d = k * cell * math.sqrt(2)
        w = 1.0 if d <= full else max(0.0, (far - d) / (far - full))
        if w <= 0: break
        np.maximum(m[k:, k:], L[:-k, :-k] * w, out=m[k:, k:])
    return m[r0 - a0:, c0 - b0:]
def option_a_soft(light, flat, depth, water, mask, keep=0.55):
    """Option A with the shore shadow lightened: inside the land's shadow only, keep this
    share of its darkness. Underwater relief outside the shadow is unchanged."""
    S = shade(light, flat)
    S = S + mask[..., None] * (1 - keep) * np.clip(1 - S, 0, None)
    base = srgb_to_lin(ramp(depth))
    lin = base * S
    lin = np.where(lin > 0.6, 0.6 + (1 - 0.6) * (1 - np.exp(-(lin - 0.6) / (1 - 0.6))), lin)
    rgb = lin_to_srgb(lin)
    a = np.clip(water, 0, 1)
    return np.concatenate([np.clip(rgb * 255 + 0.5, 0, 255), a[..., None] * 255 + 0.5], -1).astype(np.uint8)
def even_shore_shadow(water_full, cell, core, plateau_m=2.0, exag=60.0, el=32.0, angle=7.0, bank_m=12.0):
    """Share of the sun (0..1) a point on the water surface sees past the land step: the
    step is plateau_m*exag tall, rising over bank_m inland, the sun a disk `angle` wide at
    elevation `el` from the north-west. The same soft band at every shore, whatever the
    depth beside it."""
    import math
    from scipy import ndimage as ndi
    H = plateau_m * exag; r = angle / 2
    far = H / math.tan(math.radians(el - r))
    r0, r1, c0, c1 = core
    K = int(far / (cell * math.sqrt(2))) + 2
    a0, b0 = max(r0 - K, 0), max(c0 - K, 0)
    land = np.clip(water_full[a0:r1, b0:c1].astype(np.float32), 0, 1) < 0.5
    dist = ndi.distance_transform_edt(land) * cell
    t = np.clip((dist - 0.5 * cell) / bank_m, 0, 1)
    hl = np.where(land, t * t * (3 - 2 * t), 0).astype(np.float32) * H
    T = np.zeros_like(hl)
    for k in range(1, K + 1):
        d = k * cell * math.sqrt(2)
        np.maximum(T[k:, k:], hl[:-k, :-k] / d, out=T[k:, k:])
    a = np.degrees(np.arctan(T))
    x = np.clip((a - el) / r, -1, 1)
    vis = (np.arccos(x) - x * np.sqrt(1 - x * x)) / math.pi  # share of the disk above the occluder
    return vis[r0 - a0:, c0 - b0:].astype(np.float32)
def option_a_even(light_noland, flat, depth, water, vis, floor, keep=1.0):
    """Option A from a render with no land shadows, times an even shore shadow: in full
    shadow the light falls to `floor` (sky only, measured from the renders); `keep` < 1
    lightens it."""
    S = shade(light_noland, flat)
    f = 1 - keep * (1 - vis) * (1 - floor)
    S = S * f[..., None]
    base = srgb_to_lin(ramp(depth))
    lin = base * S
    lin = np.where(lin > 0.6, 0.6 + (1 - 0.6) * (1 - np.exp(-(lin - 0.6) / (1 - 0.6))), lin)
    rgb = lin_to_srgb(lin)
    a = np.clip(water, 0, 1)
    return np.concatenate([np.clip(rgb * 255 + 0.5, 0, 255), a[..., None] * 255 + 0.5], -1).astype(np.uint8)
