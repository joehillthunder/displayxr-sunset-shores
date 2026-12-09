"""Render a HUD portrait (head and shoulders, transparent background) from a prepped character.

Run headless:
  blender -b --factory-startup -P tools/blender/portrait.py -- IN.glb OUT.webp [--size 256] [--zoom 1.0]

The character must face glTF +Z (Blender -Y), as prep_character.py leaves it. The camera frames
the head bone from the front, slightly above eye line, with a warm key, cool rim and soft fill
so the chip reads at 48-96 px. The HUD clips the image to a circle and puts the hero's colour behind it.
"""
import bpy, sys, os, math, argparse
from mathutils import Vector

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
ap = argparse.ArgumentParser()
ap.add_argument('src'); ap.add_argument('dst')
ap.add_argument('--size', type=int, default=256)
ap.add_argument('--zoom', type=float, default=0.82, help='>1 frames tighter')
a = ap.parse_args(argv)

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=os.path.abspath(a.src))
sc = bpy.context.scene
for o in list(sc.objects):
    if o.type == 'MESH' and not any(m.type == 'ARMATURE' for m in o.modifiers) and o.parent is None:
        bpy.data.objects.remove(o, do_unlink=True)
arm = next(o for o in sc.objects if o.type == 'ARMATURE')
meshes = [o for o in sc.objects if o.type == 'MESH']
bpy.context.view_layer.update()

# character height from the evaluated meshes
dg = bpy.context.evaluated_depsgraph_get()
zs = []
for m in meshes:
    e = m.evaluated_get(dg)
    zs += [(e.matrix_world @ v.co).z for v in e.data.vertices]
zmin, zmax = min(zs), max(zs)
H = zmax - zmin

# head: the bone named like "Head" (not HeadTop_End); fall back to 93% of height
head = None
for b in arm.pose.bones:
    n = b.name.lower().split(':')[-1]
    if n == 'head' or n.endswith('_head') or n == 'head.x':
        head = b; break
if head:
    hp = arm.matrix_world @ head.head
    eye = Vector((hp.x, hp.y, hp.z + 0.055 * H))
else:
    eye = Vector((0, 0, zmin + 0.93 * H))

# camera: 85 mm, in front (-Y), slightly above, aimed a touch below the eyes (chin + shoulders)
cam_d = bpy.data.cameras.new('cam'); cam_d.lens = 85
cam = bpy.data.objects.new('cam', cam_d); sc.collection.objects.link(cam)
dist = 0.5 * H / a.zoom
cam.location = eye + Vector((0, -dist, 0.02 * H))
look = eye - Vector((0, 0, 0.035 * H))
cam.rotation_euler = (look - cam.location).to_track_quat('-Z', 'Y').to_euler()
sc.camera = cam

def light(name, kind, energy, color, loc, size=1.0):
    d = bpy.data.lights.new(name, kind); d.energy = energy; d.color = color
    if kind == 'AREA': d.size = size
    o = bpy.data.objects.new(name, d); sc.collection.objects.link(o)
    o.location = eye + Vector(loc)
    o.rotation_euler = (eye - o.location).to_track_quat('-Z', 'Y').to_euler()
key = light('key', 'AREA', 60, (1.0, 0.9, 0.78), (-0.9, -1.1, 0.5), 0.8)
fill = light('fill', 'AREA', 18, (0.8, 0.88, 1.0), (1.0, -0.9, 0.0), 1.2)
rim = light('rim', 'AREA', 70, (0.55, 0.8, 1.0), (0.6, 0.9, 0.4), 0.5)

w = bpy.data.worlds.new('w'); sc.world = w
w.use_nodes = True
bg = next(n for n in w.node_tree.nodes if n.type == 'BACKGROUND')
bg.inputs[0].default_value = (0.35, 0.38, 0.42, 1); bg.inputs[1].default_value = 0.6

r = sc.render
for eng in ('BLENDER_EEVEE_NEXT', 'BLENDER_EEVEE', 'CYCLES'):
    try:
        r.engine = eng; break
    except TypeError:
        pass
if r.engine == 'CYCLES':
    sc.cycles.samples = 64
r.film_transparent = True
r.resolution_x = r.resolution_y = a.size
r.resolution_percentage = 100
r.image_settings.file_format = 'WEBP' if a.dst.lower().endswith('.webp') else 'PNG'
if r.image_settings.file_format == 'WEBP':
    r.image_settings.quality = 88
r.image_settings.color_mode = 'RGBA'
try:
    sc.view_settings.view_transform = 'AgX'
except TypeError:
    pass
r.filepath = os.path.abspath(a.dst)
bpy.ops.render.render(write_still=True)
print('portrait', a.dst, 'engine', r.engine, 'height', round(H, 3), 'head', head.name if head else None)
