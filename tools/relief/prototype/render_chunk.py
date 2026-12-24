"""Blender (bpy) side: renders one chunk of the seafloor, top-down orthographic.
Inputs (npz): fine (heights, m), coarse (heights, m, K-times coarser cells), and where
each sits relative to the camera's pixel grid. Output: EXR with the denoised light.
Usage: python render_chunk.py <chunk.npz> <cfg.json> <out.exr>"""
import sys, json, math, time, numpy as np
import bpy, mathutils

def grid_mesh(name, z, cell, ox, oy, drop=None):
    """A heightfield mesh: vertex (r, c) at x = ox + c*cell, y = oy - r*cell.
    drop: boolean (H-1, W-1) of quads to leave out."""
    H, W = z.shape
    xs = ox + np.arange(W, dtype=np.float64) * cell
    ys = oy - np.arange(H, dtype=np.float64) * cell
    X, Y = np.meshgrid(xs, ys)
    co = np.stack([X, Y, z.astype(np.float64)], -1).reshape(-1, 3).astype(np.float32)
    idx = np.arange(H * W, dtype=np.int32).reshape(H, W)
    a = idx[:-1, :-1]; b = idx[:-1, 1:]; c = idx[1:, 1:]; d = idx[1:, :-1]
    keep = np.ones(a.shape, bool) if drop is None else ~drop
    quads = np.stack([a[keep], d[keep], c[keep], b[keep]], -1).ravel()
    nq = int(keep.sum())
    me = bpy.data.meshes.new(name)
    me.vertices.add(H * W); me.vertices.foreach_set('co', co.ravel())
    me.loops.add(nq * 4); me.loops.foreach_set('vertex_index', quads)
    me.polygons.add(nq); me.polygons.foreach_set('loop_start', np.arange(0, nq * 4, 4, dtype=np.int32))
    me.update(calc_edges=True)
    me.polygons.foreach_set('use_smooth', np.ones(nq, bool))
    ob = bpy.data.objects.new(name, me)
    return ob

def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]
    ch = np.load(argv[0]); cfg = json.load(open(argv[1])); out = argv[2]
    t0 = time.time()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    cell = float(ch['cell']); K = int(ch['K'])
    Wc, Hc = int(ch['cam_w']), int(ch['cam_h'])
    # Camera pixel (i, j) centre at x = (j + 0.5 - Wc/2)*cell, y = -(i + 0.5 - Hc/2)*cell.
    def place(r_off, c_off, step):
        # a grid whose vertex (0,0) is at camera-pixel coordinates (r_off, c_off) (pixel centres)
        return (c_off + 0.5 - Wc / 2) * cell, -(r_off + 0.5 - Hc / 2) * cell
    mat = bpy.data.materials.new('floor'); mat.use_nodes = True
    bsdf = mat.node_tree.nodes['Principled BSDF']
    bsdf.inputs['Base Color'].default_value = (cfg['albedo'],) * 3 + (1,)
    bsdf.inputs['Roughness'].default_value = 1.0
    for k in ('Specular IOR Level',):
        if k in bsdf.inputs: bsdf.inputs[k].default_value = 0.0
    fx, fy = place(float(ch['fine_r']), float(ch['fine_c']), 1)
    fine = grid_mesh('fine', ch['fine'], cell, fx, fy)
    fine.data.materials.append(mat); sc.collection.objects.link(fine)
    if ch['coarse'].size:
        # Coarse cell centres sit at (K-1)/2 fine pixels past their block's first pixel.
        cx, cy = place(float(ch['coarse_r']) + (K - 1) / 2, float(ch['coarse_c']) + (K - 1) / 2, K)
        co = grid_mesh('coarse', ch['coarse'], cell * K, cx, cy, ch['coarse_drop'])
        co.data.materials.append(mat); sc.collection.objects.link(co)
    sun = bpy.data.lights.new('sun', 'SUN'); sun.energy = cfg['sun_energy']; sun.angle = math.radians(cfg['sun_angle'])
    so = bpy.data.objects.new('sun', sun); sc.collection.objects.link(so)
    az, el = math.radians(cfg['sun_az']), math.radians(cfg['sun_el'])
    to = mathutils.Vector((-math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), -math.sin(el)))
    so.rotation_euler = to.to_track_quat('-Z', 'Y').to_euler()
    w = bpy.data.worlds.new('sky'); sc.world = w; w.use_nodes = True
    bg = w.node_tree.nodes['Background']; bg.inputs['Color'].default_value = tuple(cfg['sky']) + (1,); bg.inputs['Strength'].default_value = cfg['sky_strength']
    cam = bpy.data.cameras.new('cam'); cam.type = 'ORTHO'; cam.ortho_scale = max(Wc, Hc) * cell
    cam.sensor_fit = 'AUTO'; cam.clip_start = 1; cam.clip_end = 1e6
    co_ = bpy.data.objects.new('cam', cam); sc.collection.objects.link(co_)
    co_.location = (0, 0, float(max(ch['fine'].max(), ch['coarse'].max() if ch['coarse'].size else 0)) + 500); co_.rotation_euler = (0, 0, 0)
    sc.camera = co_
    r = sc.render; r.engine = 'CYCLES'; r.resolution_x = Wc; r.resolution_y = Hc; r.resolution_percentage = 100
    sc.cycles.device = 'CPU'; sc.cycles.samples = cfg['samples']; sc.cycles.seed = cfg.get('seed', 1); sc.cycles.use_animated_seed = False
    sc.cycles.use_adaptive_sampling = False
    sc.cycles.use_denoising = cfg['denoise']
    if hasattr(sc.cycles, 'denoiser'): sc.cycles.denoiser = 'OPENIMAGEDENOISE'
    if hasattr(sc.cycles, 'denoising_input_passes'): sc.cycles.denoising_input_passes = 'RGB_ALBEDO_NORMAL'
    if hasattr(sc.cycles, 'denoising_prefilter'): sc.cycles.denoising_prefilter = 'ACCURATE'
    sc.cycles.max_bounces = cfg['bounces']; sc.cycles.diffuse_bounces = cfg['bounces']
    sc.cycles.glossy_bounces = 0; sc.cycles.transmission_bounces = 0; sc.cycles.volume_bounces = 0
    sc.cycles.pixel_filter_type = 'BOX'; sc.cycles.filter_width = 1.0
    sc.cycles.use_auto_tile = True; sc.cycles.tile_size = 1024
    r.threads_mode = 'FIXED'; r.threads = cfg.get('threads', 4)
    sc.view_settings.view_transform = 'Standard'; sc.view_settings.look = 'None'
    im = sc.render.image_settings
    if hasattr(im, 'media_type'): im.media_type = 'MULTI_LAYER_IMAGE'
    im.file_format = 'OPEN_EXR_MULTILAYER'; im.color_depth = '32'; im.exr_codec = 'ZIP'
    r.filepath = out
    t1 = time.time()
    bpy.ops.render.render(write_still=True)
    print('CHUNK', json.dumps({'build_s': round(t1 - t0, 1), 'render_s': round(time.time() - t1, 1), 'px': Wc * Hc}), flush=True)
main()
