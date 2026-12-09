"""Prep finished Tripo models (assets/_raw/NAME.glb) for the game and list them in the manifest.

  python tools/prep_assets.py NAME[:YAW] [NAME[:YAW] ...]

Runs tools/blender/prep_prop.py on each (triangle and texture budgets by kind, below), writes
assets/<dir>/NAME.glb and adds or updates assets/manifest.json → props.NAME with the Tripo
task id and prompt from assets/_raw/NAME.json. YAW (degrees) turns a model so its front faces +Z:
check with tools/blender/contact_sheet.py first. Gadget models (gd_*) are handled by js/gadgets.js
and listed under "gadgets" instead.
"""
import json, os, re, subprocess, sys

BLENDER = r'C:\Program Files\Blender Foundation\Blender 5.3\blender.exe'
# kind (name prefix) → (folder, max triangles, max texture px)
KINDS = [
    (r'^lm_', ('buildings', 14000, 1024)),
    (r'^bld_tower', ('buildings', 7000, 1024)),
    (r'^bld_', ('buildings', 5000, 1024)),
    (r'^boat_yacht', ('vehicles', 12000, 1024)),
    (r'^boat_', ('vehicles', 8000, 1024)),
    (r'^pier_section', ('props', 6000, 1024)),
    (r'^(banyan|palm2|seagrape)$', ('props', 4000, 512)),
    (r'^gd_', ('gadgets', 3000, 256)),
    (r'^(foodtruck|beachbar|busstop|newsstand|pier_shack)$', ('props', 4000, 512)),
    (r'.', ('props', 2000, 512)),
]


def kind(name):
    return next(v for k, v in KINDS if re.search(k, name))


def main():
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    man_p = os.path.join(root, 'assets', 'manifest.json')
    for arg in sys.argv[1:]:
        name, _, yaw = arg.partition(':')
        folder, tris, tex = kind(name)
        src = os.path.join(root, 'assets', '_raw', name + '.glb')
        dst = os.path.join(root, 'assets', folder, name + '.glb')
        cmd = [BLENDER, '-b', '--factory-startup', '-P', os.path.join(root, 'tools', 'blender', 'prep_prop.py'), '--',
               src, dst, '--tris', str(tris), '--tex', str(tex)] + (['--yaw', yaw] if yaw else [])
        out = subprocess.run(cmd, capture_output=True, text=True).stdout
        line = next((l for l in out.splitlines() if l.startswith('PREP ')), None)
        if not line:
            print('FAILED', name, out[-800:]); continue
        info = json.loads(line[5:])
        raw = {}
        rj = os.path.join(root, 'assets', '_raw', name + '.json')
        if os.path.exists(rj):
            raw = json.load(open(rj, encoding='utf-8'))
        entry = {
            'file': f'{folder}/{name}.glb',
            'source': f'Tripo v3.1 text-to-model, prepped with tools/blender/prep_prop.py --tris {tris} --tex {tex}' + (f' --yaw {yaw}' if yaw else ''),
            'tripo_tasks': [raw['generate_task']] if raw.get('generate_task') else [],
            'prompt': raw.get('prompt', ''),
            'size_m': info['size_m'],
        }
        man = json.load(open(man_p, encoding='utf-8'))  # re-read: another process may have written it
        section = 'gadgets' if name.startswith('gd_') else 'props'
        man.setdefault(section, {})[name] = {**man.get(section, {}).get(name, {}), **entry}
        with open(man_p, 'w', encoding='utf-8') as f:
            json.dump(man, f, indent=2, ensure_ascii=False)
            f.write('\n')
        print('OK', name, info['tris'], 'tris', info['kb'], 'KB', info['size_m'])


if __name__ == '__main__':
    main()
