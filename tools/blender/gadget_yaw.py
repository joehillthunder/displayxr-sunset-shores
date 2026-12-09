"""Guess the turn that points a hand-held gadget model's muzzle down +Z.

Run headless:
  blender -b --factory-startup -P tools/blender/gadget_yaw.py -- IN.glb

Prints `YAW <degrees>` for prep_prop.py --yaw. The long horizontal axis is the barrel; along it,
the grip (the low part of the model) sits behind the middle, so the muzzle is the other end.
Check the result with a render (or in game) when a model is odd.
"""
import bpy, sys, os
from mathutils import Vector

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=os.path.abspath(argv[0]))
pts = []
for o in bpy.context.scene.objects:
    if o.type == 'MESH':
        M = o.matrix_world
        pts += [M @ v.co for v in o.data.vertices]
# glTF +Y up is Blender +Z up; glTF +Z (game forward) is Blender -Y; glTF +X is Blender +X
xs = [p.x for p in pts]; ys = [-p.y for p in pts]; hs = [p.z for p in pts]  # ys: game z
x0, x1, z0, z1, h0, h1 = min(xs), max(xs), min(ys), max(ys), min(hs), max(hs)
along_x = (x1 - x0) > (z1 - z0)
lo = [p for p in pts if p.z < h0 + (h1 - h0) * 0.35]
a = (lambda p: p.x) if along_x else (lambda p: -p.y)
mid = ((x0 + x1) / 2) if along_x else ((z0 + z1) / 2)
grip = sum(a(p) for p in lo) / max(1, len(lo))
# muzzle direction in game axes: away from the grip
sign = 1 if grip < mid else -1
if along_x:
    yaw = -90 if sign > 0 else 90  # +X muzzle turned onto +Z: a -90° turn about the vertical
else:
    yaw = 0 if sign > 0 else 180
print(f'YAW {yaw}  (barrel along {"x" if along_x else "z"}, grip at {grip:.3f} vs middle {mid:.3f})')
