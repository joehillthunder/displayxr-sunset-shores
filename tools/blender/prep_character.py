"""Prepare a rigged character (e.g. from Tripo) for Sunset Shores.

Run headless:
  blender -b --factory-startup -P tools/blender/prep_character.py -- IN.glb OUT.glb [--tris 25000] [--tex 1024] [--yaw 0]

Steps: import, optional turn about the vertical axis so the character faces glTF +Z (Blender -Y),
apply transforms, decimate every skinned mesh to the triangle budget, shrink textures, drop
animations (the game animates the skeleton itself, see js/assets.js), and export a Draco GLB
with WebP textures. Prints a one-line JSON report (triangles, bones, size) at the end.
"""
import bpy, sys, os, json, math, argparse

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
ap = argparse.ArgumentParser()
ap.add_argument('src'); ap.add_argument('dst')
ap.add_argument('--tris', type=int, default=25000)
ap.add_argument('--tex', type=int, default=1024)
ap.add_argument('--yaw', type=float, default=0.0, help='degrees to turn so the character faces +Z in glTF (Tripo exports face +X: use -90)')
a = ap.parse_args(argv)

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=os.path.abspath(a.src))

# drop stray helpers (Tripo's rig output includes an unparented icosphere): keep only meshes
# that are skinned to the armature
for o in list(bpy.context.scene.objects):
    if o.type == 'MESH' and not any(m.type == 'ARMATURE' for m in o.modifiers):
        bpy.data.objects.remove(o, do_unlink=True)
objs = list(bpy.context.scene.objects)
arms = [o for o in objs if o.type == 'ARMATURE']
meshes = [o for o in objs if o.type == 'MESH']
if not arms:
    raise SystemExit('no armature: rig the model first (Tripo rig task)')

# turn and apply transforms on the top-level objects (children follow)
for o in objs:
    if o.parent is None:
        o.rotation_mode = 'XYZ'
        o.rotation_euler.z += math.radians(a.yaw)
bpy.ops.object.select_all(action='SELECT')
bpy.context.view_layer.objects.active = arms[0]
bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)

def tris(o):
    o.data.calc_loop_triangles()
    return len(o.data.loop_triangles)

total = sum(tris(o) for o in meshes)
if total > a.tris:
    ratio = a.tris / total
    for o in meshes:
        bpy.context.view_layer.objects.active = o
        m = o.modifiers.new('decimate', 'DECIMATE')
        m.ratio = ratio
        m.use_collapse_triangulate = True
        # the decimate must run before the armature so it works on the rest shape
        while o.modifiers.find('decimate') > 0:
            bpy.ops.object.modifier_move_up(modifier='decimate')
        bpy.ops.object.modifier_apply(modifier='decimate')

for img in bpy.data.images:
    w, h = img.size
    if max(w, h) > a.tex:
        k = a.tex / max(w, h)
        img.scale(max(1, int(w * k)), max(1, int(h * k)))

for act in list(bpy.data.actions):
    bpy.data.actions.remove(act)

os.makedirs(os.path.dirname(os.path.abspath(a.dst)), exist_ok=True)
bpy.ops.export_scene.gltf(
    filepath=os.path.abspath(a.dst), export_format='GLB',
    export_skins=True, export_animations=False, export_morph=False,
    export_image_format='WEBP', export_draco_mesh_compression_enable=True,
    export_draco_mesh_compression_level=7, export_apply=False,
)
report = {
    'out': a.dst, 'tris': sum(tris(o) for o in meshes), 'bones': sum(len(r.data.bones) for r in arms),
    'meshes': len(meshes), 'kb': round(os.path.getsize(a.dst) / 1024),
}
print('PREP ' + json.dumps(report))
