"""Prepare a car body (e.g. from Tripo) for Sunset Shores.

Run headless:
  blender -b --factory-startup -P tools/blender/prep_vehicle.py -- IN.glb OUT.glb --L 4.75 --W 1.86 --H 1.45
      [--tris 30000] [--tex 1024] [--flip] [--rcut 0.4]

The game keeps its own wheels (they spin, steer and carry brake calipers), so this script:
  1. joins the model, turns its long axis to run front-back and fits it to the car's
     length, width and roof height from CARS in js/vehicles.js (the collision box);
     the front ends up at glTF +Z (Blender -Y); pass --flip if it comes out backwards;
  2. finds the four wheels from the tyre contact patches and cuts the model's own wheels
     out (every face inside a cylinder around each axle, in the outer band of the body);
  3. de-badges: generated cars often carry emblems, scripts and plate lettering that read as
     real makers' marks. Across the middle of the nose and tail, small high-contrast details
     (under 30% of a 20 cm cell) are painted over with the cell's median colour;
  4. decimates, shrinks textures and exports a Draco GLB with WebP textures.
Prints PREP {...} with the wheel centres in game (glTF) coordinates: the manifest carries
them so js/vehicles.js can put its wheels in the arches.
"""
import bpy, bmesh, sys, os, json, math, argparse
from mathutils import Vector

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
ap = argparse.ArgumentParser()
ap.add_argument('src'); ap.add_argument('dst')
ap.add_argument('--L', type=float, required=True); ap.add_argument('--W', type=float, required=True); ap.add_argument('--H', type=float, required=True)
ap.add_argument('--tris', type=int, default=30000)
ap.add_argument('--tex', type=int, default=1024)
ap.add_argument('--flip', action='store_true', help='turn 180 degrees (front was at the back)')
ap.add_argument('--rcut', type=float, default=0.0, help='wheel cut radius in metres (default: found from the tyres)')
ap.add_argument('--keep-wheels', action='store_true')
ap.add_argument('--keep-badges', action='store_true')
ap.add_argument('--badge-x', type=float, default=0.42, help='half-width of the central band to clean, metres')
ap.add_argument('--badge-depth', type=float, default=0.65, help='how far in from each end to clean, metres')
a = ap.parse_args(argv)

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=os.path.abspath(a.src))
sc = bpy.context.scene
meshes = [o for o in sc.objects if o.type == 'MESH']
for o in sc.objects:
    o.select_set(o.type == 'MESH')
bpy.context.view_layer.objects.active = meshes[0]
bpy.ops.object.parent_clear(type='CLEAR_KEEP_TRANSFORM')
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
if len(meshes) > 1:
    bpy.ops.object.join()
ob = bpy.context.view_layer.objects.active
for o in list(sc.objects):
    if o is not ob:
        bpy.data.objects.remove(o, do_unlink=True)
me = ob.data

def bounds():
    vs = [v.co for v in me.vertices]
    return (Vector((min(v.x for v in vs), min(v.y for v in vs), min(v.z for v in vs))),
            Vector((max(v.x for v in vs), max(v.y for v in vs), max(v.z for v in vs))))

# 1. long axis along Y, front at -Y, then fit to L × W × H with the tyres on z = 0
lo, hi = bounds()
if (hi.x - lo.x) > (hi.y - lo.y):
    for v in me.vertices:
        v.co = Vector((-v.co.y, v.co.x, v.co.z))  # 90° about z: old +x becomes -y (Tripo faces +x)
if a.flip:
    for v in me.vertices:
        v.co = Vector((-v.co.x, -v.co.y, v.co.z))
lo, hi = bounds()
sx, sy, sz = a.W / (hi.x - lo.x), a.L / (hi.y - lo.y), a.H / (hi.z - lo.z)
c = (lo + hi) / 2
for v in me.vertices:
    v.co = Vector(((v.co.x - c.x) * sx, (v.co.y - c.y) * sy, (v.co.z - lo.z) * sz))
me.update()

# 2. wheels: the tyre contact patches are the vertices nearest the ground in the outer band
low = [v.co.copy() for v in me.vertices if v.co.z < 0.045 * a.H and abs(v.co.x) > 0.18 * a.W]
wheels = []
for fy in (-1, 1):  # -1 = front (Blender -Y)
    for fx in (-1, 1):
        q = [p for p in low if (p.y < 0) == (fy < 0) and (p.x < 0) == (fx < 0)]
        if not q:
            continue
        cy = sum(p.y for p in q) / len(q)
        cx = sum(p.x for p in q) / len(q)
        wheels.append({'fy': fy, 'fx': fx, 'cy': cy, 'cx': cx, 'n': len(q)})
if len(wheels) < 4:
    print('WARN only', len(wheels), 'contact patches; falling back to 0.31 L')
    wheels = [{'fy': fy, 'fx': fx, 'cy': fy * 0.31 * a.L, 'cx': fx * (a.W / 2 - 0.14), 'n': 0} for fy in (-1, 1) for fx in (-1, 1)]
# one axle position per end (mean of left and right), one track width
front = sum(w['cy'] for w in wheels if w['fy'] < 0) / 2
rear = sum(w['cy'] for w in wheels if w['fy'] > 0) / 2
track = sum(abs(w['cx']) for w in wheels) / 4
# tyre radius: the tallest vertex in the outer band directly above each contact patch that
# still belongs to the wheel is hard to tell from the arch, so use the classic proportion
# (wheel diameter ≈ 0.44 × body height, clamped to road-car sizes) unless given
r = a.rcut or max(0.31, min(0.42, 0.22 * a.H + 0.04))

if not a.keep_wheels:
    bm = bmesh.new(); bm.from_mesh(me)
    band = a.W / 2 - 0.42
    kill = []
    for f in bm.faces:
        p = f.calc_center_median()
        if abs(p.x) < band:
            continue
        for ay in (front, rear):
            if (p.y - ay) ** 2 + (p.z - r) ** 2 < (r * 1.06) ** 2:
                kill.append(f); break
    bmesh.ops.delete(bm, geom=kill, context='FACES')
    bm.to_mesh(me); bm.free(); me.update()
    print('cut', len(kill), 'faces')

# 3. de-badge in texture space (before the textures shrink, so small marks are still resolved)
def base_image(mat):
    if not mat or not mat.use_nodes:
        return None
    bsdf = next((n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
    def up(sock, depth=0):
        for l in sock.links:
            n = l.from_node
            if n.type == 'TEX_IMAGE':
                return n.image
            if depth < 4:
                for i in n.inputs:
                    r = up(i, depth + 1)
                    if r:
                        return r
        return None
    return up(bsdf.inputs[0]) if bsdf else None


def components(mask):
    """4-connected components of a 2D bool array: list of (rows, cols) index arrays."""
    import numpy as np
    seen = np.zeros_like(mask); out = []
    H, W = mask.shape
    for r0, c0 in zip(*np.nonzero(mask)):
        if seen[r0, c0]:
            continue
        stack = [(r0, c0)]; seen[r0, c0] = True; rr = []; cc = []
        while stack:
            r, c = stack.pop(); rr.append(r); cc.append(c)
            for dr, dc in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                y, x = r + dr, c + dc
                if 0 <= y < H and 0 <= x < W and mask[y, x] and not seen[y, x]:
                    seen[y, x] = True; stack.append((y, x))
        out.append((np.array(rr), np.array(cc)))
    return out


def debadge():
    """Project the middle of each end (and the hood / trunk lid seen from above) onto a 1.5 cm
    grid of texels, compare every cell with a local median (45 cm, then 15 cm), and paint over the small, isolated
    blobs that stand out (emblems, letters, plate characters). Long or large features (grille
    edges, intakes, lamps) are left alone."""
    import numpy as np
    from numpy.lib.stride_tricks import sliding_window_view
    me.calc_loop_triangles()
    uvl = me.uv_layers.active.data
    ymin = min(v.co.y for v in me.vertices); ymax = max(v.co.y for v in me.vertices)
    imgs = {}
    for mi, mat in enumerate(me.materials):
        im = base_image(mat)
        if im and im.size[0] and mi not in imgs:
            w, h = im.size
            px = np.empty(w * h * 4, dtype=np.float32); im.pixels.foreach_get(px)
            imgs[mi] = [im, w, h, px.reshape(-1, 4)]
    if not imgs:
        print('debadge: no base colour texture'); return
    G = 0.015
    # (view, median window in cells, contrast, largest blob h × w in m): a coarse pass for
    # emblems and scripts, a fine one for characters inside plates, and the nose / tail deck
    PASSES = [('end', 30, 0.13, (0.22, 0.3)), ('end', 10, 0.13, (0.09, 0.09)), ('top', 30, 0.2, (0.14, 0.14))]
    total = 0
    for end in (-1, 1):  # -1 front (Blender -Y), +1 rear
        for view, WIN, thr, (hmax, wmax) in PASSES:
            xs_all, vs_all, tex_all, mi_all = [], [], [], []
            for t in me.loop_triangles:
                if t.material_index not in imgs:
                    continue
                cen = sum((me.vertices[i].co for i in t.vertices), Vector()) / 3
                if abs(cen.x) > (a.badge_x if view == 'end' else 0.16):
                    continue
                dist = (cen.y - ymin) if end < 0 else (ymax - cen.y)
                if dist > a.badge_depth:
                    continue
                n = t.normal
                if view == 'end' and not (n.y * end > 0.6):
                    continue
                if view == 'top' and not (n.z > 0.35 and n.y * end <= 0.6):
                    continue
                im, w, h, P = imgs[t.material_index]
                uv = np.array([uvl[l].uv[:] for l in t.loops]) * [w, h]
                x0, y0 = np.floor(uv.min(0)).astype(int); x1, y1 = np.ceil(uv.max(0)).astype(int)
                if (x1 - x0) * (y1 - y0) > 400000:
                    continue
                gx, gy = np.meshgrid(np.arange(x0, x1 + 1), np.arange(y0, y1 + 1))
                (ax, ay), (bx, by), (cx, cy) = uv
                d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
                if abs(d) < 1e-9:
                    continue
                l1 = ((by - cy) * (gx + .5 - cx) + (cx - bx) * (gy + .5 - cy)) / d
                l2 = ((cy - ay) * (gx + .5 - cx) + (ax - cx) * (gy + .5 - cy)) / d
                l3 = 1 - l1 - l2
                ins = (l1 >= 0) & (l2 >= 0) & (l3 >= 0)
                if not ins.any():
                    continue
                V = [me.vertices[i].co for i in t.vertices]
                l1, l2, l3 = l1[ins], l2[ins], l3[ins]
                px3 = l1 * V[0].x + l2 * V[1].x + l3 * V[2].x
                pv = (l1 * V[0].z + l2 * V[1].z + l3 * V[2].z) if view == 'end' else (l1 * V[0].y + l2 * V[1].y + l3 * V[2].y)
                xs_all.append(px3); vs_all.append(pv)
                tex_all.append((gy[ins] % h) * w + (gx[ins] % w)); mi_all.append(np.full(ins.sum(), t.material_index))
            if not xs_all:
                continue
            X = np.concatenate(xs_all); Vv = np.concatenate(vs_all); T = np.concatenate(tex_all); M = np.concatenate(mi_all)
            ci = np.floor((X + a.badge_x) / G).astype(int); ri = np.floor((Vv - Vv.min()) / G).astype(int)
            Wc, Hc = ci.max() + 1, ri.max() + 1
            cell = ri * Wc + ci
            col = np.zeros((len(T), 3), np.float32)
            for mi, (im, w, h, P) in imgs.items():
                sel = M == mi
                col[sel] = P[T[sel], :3]
            # mean colour per grid cell
            sums = np.zeros((Hc * Wc, 3)); cnt = np.zeros(Hc * Wc)
            np.add.at(sums, cell, col); np.add.at(cnt, cell, 1)
            grid = np.full((Hc * Wc, 3), np.nan); ok = cnt > 0
            grid[ok] = sums[ok] / cnt[ok, None]
            grid = grid.reshape(Hc, Wc, 3)
            pad = np.pad(grid, ((WIN // 2, WIN // 2), (WIN // 2, WIN // 2), (0, 0)), constant_values=np.nan)
            win = sliding_window_view(pad, (WIN + 1, WIN + 1), axis=(0, 1))
            with np.errstate(all='ignore'):
                import warnings
                warnings.simplefilter('ignore')
                med = np.nanmedian(win.reshape(Hc, Wc, 3, -1), axis=-1)
            diff = np.linalg.norm(np.nan_to_num(grid - med), axis=-1)
            mask = (diff > thr) & ~np.isnan(grid[..., 0])
            fix = np.zeros_like(mask)
            # coloured marks on a neutral body (e.g. a yellow shield on white paint) are found on
            # their own, so they don't merge with plain light / dark edges nearby
            sat = np.nan_to_num(grid.max(-1) - grid.min(-1)); msat = np.nan_to_num(med.max(-1) - med.min(-1))
            cmask = (sat - msat > 0.2) & (msat < 0.12) & ~np.isnan(grid[..., 0])
            for rr, cc in components(mask) + components(cmask):
                hgt = (rr.max() - rr.min() + 1) * G; wid = (cc.max() - cc.min() + 1) * G
                if hgt < hmax and wid < wmax and rr.size * G * G < 0.04:
                    # grow by 1 cell to catch anti-aliased edges
                    for dr in (-1, 0, 1):
                        for dc in (-1, 0, 1):
                            fix[np.clip(rr + dr, 0, Hc - 1), np.clip(cc + dc, 0, Wc - 1)] = True
            if not fix.any():
                continue
            hit = fix.reshape(-1)[cell]
            newc = med.reshape(-1, 3)[cell[hit]]
            good = ~np.isnan(newc[:, 0])
            for mi, (im, w, h, P) in imgs.items():
                sel = (M[hit] == mi) & good
                P[T[hit][sel], :3] = newc[sel]
            total += int(hit.sum())
    # the centre of the nose carries no coloured parts on any car (lamps and indicators sit
    # further out), so any strongly coloured texel there is a badge: paint it the region's median
    for mi, (im, w, h, P) in imgs.items():
        idx = []
        for t in me.loop_triangles:
            if t.material_index != mi:
                continue
            cen = sum((me.vertices[i].co for i in t.vertices), Vector()) / 3
            if abs(cen.x) > 0.25 or cen.y - ymin > 0.5:
                continue
            uv = np.array([uvl[l].uv[:] for l in t.loops]) * [w, h]
            x0, y0 = np.floor(uv.min(0)).astype(int); x1, y1 = np.ceil(uv.max(0)).astype(int)
            gx, gy = np.meshgrid(np.arange(x0 - 1, x1 + 2), np.arange(y0 - 1, y1 + 2))  # a texel of margin
            idx.append(((gy % h) * w + (gx % w)).ravel())
        if not idx:
            continue
        idx = np.unique(np.concatenate(idx))
        c = P[idx, :3]
        sat = c.max(1) - c.min(1)
        hot = sat > 0.2
        # on the hood itself (facing up) a dark or bright mark is a badge outline too
        hood = []
        for t in me.loop_triangles:
            if t.material_index != mi or t.normal.z < 0.35:
                continue
            cen = sum((me.vertices[i].co for i in t.vertices), Vector()) / 3
            if abs(cen.x) > 0.25 or cen.y - ymin > 0.5:
                continue
            uv = np.array([uvl[l].uv[:] for l in t.loops]) * [w, h]
            x0, y0 = np.floor(uv.min(0)).astype(int); x1, y1 = np.ceil(uv.max(0)).astype(int)
            gx, gy = np.meshgrid(np.arange(x0 - 1, x1 + 2), np.arange(y0 - 1, y1 + 2))
            hood.append(((gy % h) * w + (gx % w)).ravel())
        if hood:
            hood = np.unique(np.concatenate(hood))
            hc = P[hood, :3]; hm = np.median(hc, axis=0)
            odd = np.linalg.norm(hc - hm, axis=1) > 0.2
            if 0 < odd.mean() < 0.15:
                P[hood[odd], :3] = hm
                total += int(odd.sum())
        if hot.any() and (~hot).sum() > 50:
            P[idx[hot], :3] = np.median(c[~hot], axis=0)
            total += int(hot.sum())
    for mi, (im, w, h, P) in imgs.items():
        im.pixels.foreach_set(P.ravel()); im.update(); im.pack()
    print('debadge', total, 'texels')


if not a.keep_badges:
    debadge()

me.calc_loop_triangles()
n = len(me.loop_triangles)
if n > a.tris:
    m = ob.modifiers.new('decimate', 'DECIMATE'); m.ratio = a.tris / n; m.use_collapse_triangulate = True
    bpy.context.view_layer.objects.active = ob
    bpy.ops.object.modifier_apply(modifier='decimate')
for img in bpy.data.images:
    w, h = img.size
    if max(w, h) > a.tex:
        k = a.tex / max(w, h)
        img.scale(max(1, int(w * k)), max(1, int(h * k)))

os.makedirs(os.path.dirname(os.path.abspath(a.dst)), exist_ok=True)
bpy.ops.export_scene.gltf(
    filepath=os.path.abspath(a.dst), export_format='GLB', export_animations=False,
    export_image_format='WEBP', export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=7,
)
me.calc_loop_triangles()
# game coordinates: glTF z = -Blender y, so the front axle has positive z
print('PREP ' + json.dumps({'out': a.dst, 'tris': len(me.loop_triangles), 'kb': round(os.path.getsize(a.dst) / 1024),
                            'wheels': {'front': round(-front, 3), 'rear': round(-rear, 3), 'track': round(track, 3), 'r': round(r, 3)},
                            'patches': [w['n'] for w in wheels]}))
