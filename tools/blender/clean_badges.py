"""Scrub what prep_vehicle.py's texture de-badge leaves behind on a prepped car GLB: raised
emblem geometry on grilles and noses, and plates with pseudo-lettering.

  blender -b --factory-startup -P tools/blender/clean_badges.py -- IN.glb OUT.glb
      [--badge END,X,Z,R[,RZ] ...] [--plate END,X0,X1,Z0,Z1 ...] [--plate-rgb 0.86,0.87,0.85]

END is front or rear; X, Z, R (and RZ, for an oval: its half-height) in metres in the prepped car's frame (Blender x across, z up; the
front is at -y), read off an orthographic front/rear render. For a badge, every face inside the
disc at that end of the car (within 15 cm of its outermost point there) is:
  - pushed back to the depth of the surrounding surface (a ring from R to 1.6 R), so the bump goes;
  - painted, in the base-colour texture, the ring's median colour, so its outline goes too.
A plate box is painted plain plate colour with a dark rim (blank: no maker's or real-world lettering).

Run on the prepped bodies (2026-12-09), in place:
  vela     --badge front,0.025,0.57,0.045
  brisa    --badge front,0,0.645,0.08
  montaro  --badge front,0,0.925,0.095
  hauler   --badge front,0,0.57,0.09,0.05
  patrol   --badge front,0,0.59,0.08 --badge front,0,0.76,0.05 --plate rear,-0.245,0.225,0.69,0.79
"""
import bpy, sys, os, argparse
import numpy as np
from mathutils import Vector

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
ap = argparse.ArgumentParser()
ap.add_argument('src'); ap.add_argument('dst')
ap.add_argument('--badge', action='append', default=[])
ap.add_argument('--plate', action='append', default=[])
ap.add_argument('--plate-rgb', default='0.86,0.87,0.85')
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
me = ob.data
uv = me.uv_layers.active.data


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


images = {}  # image name -> [image, float array H×W×4, dirty]
def img_of(poly):
    im = base_image(me.materials[poly.material_index]) if me.materials else None
    if im is None:
        return None
    if im.name not in images:
        w, h = im.size
        images[im.name] = [im, np.array(im.pixels[:], dtype=np.float32).reshape(h, w, 4), False]
    return images[im.name]


def poly_uvs(p):
    return [Vector(uv[li].uv) for li in p.loop_indices]


def sample(p):
    e = img_of(p)
    if not e:
        return None
    arr = e[1]; h, w = arr.shape[:2]
    c = sum(poly_uvs(p), Vector((0, 0))) / p.loop_total
    x, y = int((c.x % 1) * w) % w, int((c.y % 1) * h) % h
    return arr[y, x, :3]


def paint(p, rgb, inside=None):
    """Fill the polygon's UV triangles (plus a texel of bleed) with rgb; with inside(x, z) (numpy
    arrays of each texel's point on the car), only the texels whose point passes."""
    e = img_of(p)
    if not e:
        return
    arr = e[1]; h, w = arr.shape[:2]
    us = poly_uvs(p)
    co = [me.vertices[vi].co for vi in p.vertices]
    for k in range(1, len(us) - 1):
        tri = [Vector(((t.x % 1) * w, (t.y % 1) * h)) for t in (us[0], us[k], us[k + 1])]
        P = (co[0], co[k], co[k + 1])
        x0, x1 = int(max(0, min(t.x for t in tri) - 1)), int(min(w - 1, max(t.x for t in tri) + 1))
        y0, y1 = int(max(0, min(t.y for t in tri) - 1)), int(min(h - 1, max(t.y for t in tri) + 1))
        if x1 - x0 > w * 0.5 or y1 - y0 > h * 0.5:
            continue  # wraps the atlas: skip rather than smear
        X, Y = np.meshgrid(np.arange(x0, x1 + 1) + 0.5, np.arange(y0, y1 + 1) + 0.5)
        (ax, ay), (bx, by), (cx, cy) = [(t.x, t.y) for t in tri]
        d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
        if abs(d) < 1e-9:
            continue
        l1 = ((by - cy) * (X - cx) + (cx - bx) * (Y - cy)) / d
        l2 = ((cy - ay) * (X - cx) + (ax - cx) * (Y - cy)) / d
        l3 = 1 - l1 - l2
        m = (l1 > -0.08) & (l2 > -0.08) & (l3 > -0.08)
        if inside is not None:
            px = l1 * P[0].x + l2 * P[1].x + l3 * P[2].x
            pz = l1 * P[0].z + l2 * P[1].z + l3 * P[2].z
            m &= inside(px, pz)
        sub = arr[y0:y1 + 1, x0:x1 + 1]
        sub[m, :3] = rgb
    e[2] = True


cent = [p.center.copy() for p in me.polygons]
ext_front = min(v.co.y for v in me.vertices)
ext_rear = max(v.co.y for v in me.vertices)


def at_end(end, x, z, r0, r1, window=0.15):
    """Faces whose centre is in the annulus r0..r1 around (x, z) and near that end's surface."""
    sgn = -1 if end == 'front' else 1
    cand = [i for i, c in enumerate(cent) if r0 <= ((c.x - x) ** 2 + (c.z - z) ** 2) ** 0.5 < r1 and sgn * c.y > sgn * (ext_front if sgn < 0 else ext_rear) - 0.9]
    if not cand:
        return []
    outer = min(cent[i].y for i in cand) if sgn < 0 else max(cent[i].y for i in cand)
    return [i for i in cand if abs(cent[i].y - outer) < window]


report = []
for spec in a.badge:
    nums = list(map(float, spec.split(',')[1:]))
    end, (x, z, r), rz = spec.split(',')[0], nums[:3], (nums[3] if len(nums) > 3 else nums[2])
    sgn = -1 if end == 'front' else 1
    inner = at_end(end, x, z, 0, r)
    ring = at_end(end, x, z, r, r * 1.6, 0.25)
    touch = at_end(end, x, z, 0, r * 2.5, 0.4)  # big faces reaching into the disc get painted too, inside it only
    if not inner or not ring:
        report.append((spec, 'nothing found')); continue
    ys = sorted(cent[i].y for i in ring)
    depth = ys[len(ys) // 2]
    verts = {vi for i in inner for vi in me.polygons[i].vertices}
    moved = 0
    for vi in verts:
        v = me.vertices[vi]
        if sgn * v.co.y > sgn * depth:
            continue
        v.co.y = depth + sgn * 0.004  # just behind the surrounding surface
        moved += 1
    cols = [c for c in (sample(me.polygons[i]) for i in ring) if c is not None]
    if cols:
        C = np.array(cols)
        lum = C @ np.array([0.3, 0.59, 0.11])
        rgb = np.median(C[lum <= np.percentile(lum, 30)], axis=0)  # the grille's own tone, not its chrome surround
        disc = lambda px, pz: ((px - x) / (r * 1.1)) ** 2 + ((pz - z) / (rz * 1.1)) ** 2 < 1
        for i in touch:
            paint(me.polygons[i], rgb, disc)
    report.append((spec, f'{len(inner)} faces, {moved} verts pushed back, colour {np.round(rgb, 2).tolist() if cols else None}'))

plate_rgb = np.array([float(v) for v in a.plate_rgb.split(',')], dtype=np.float32)
for spec in a.plate:
    end, x0, x1, z0, z1 = spec.split(',')[0], *map(float, spec.split(',')[1:])
    cx, cz, R = (x0 + x1) / 2, (z0 + z1) / 2, max(x1 - x0, z1 - z0)
    faces = at_end(end, cx, cz, 0, R * 1.5, 0.15)
    box = lambda px, pz: (px >= x0) & (px <= x1) & (pz >= z0) & (pz <= z1)
    edge = lambda px, pz: box(px, pz) & ~((px >= x0 + 0.012) & (px <= x1 - 0.012) & (pz >= z0 + 0.012) & (pz <= z1 - 0.012))
    for i in faces:
        paint(me.polygons[i], plate_rgb, box)
        paint(me.polygons[i], plate_rgb * 0.35, edge)  # a dark rim, so it still reads as a plate
    report.append((spec, f'{len(faces)} plate faces painted'))

for im, arr, dirty in images.values():
    if dirty:
        im.pixels[:] = arr.ravel()
        im.update()
me.update()
bpy.ops.export_scene.gltf(
    filepath=os.path.abspath(a.dst), export_format='GLB', export_animations=False,
    export_image_format='WEBP', export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=7,
)
for r in report:
    print('CLEAN', *r)
print('CLEAN out', a.dst, round(os.path.getsize(a.dst) / 1024), 'KB')
