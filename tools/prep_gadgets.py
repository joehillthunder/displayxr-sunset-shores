"""Prep every hand-held gadget model that Tripo has delivered, and list it in the manifest.

  python tools/prep_gadgets.py [--force]

For each gadget id, takes assets/_raw/gd_<id>.glb (from tools/tripo.py --static), works out
which way the muzzle points (tools/blender/gadget_yaw.py), runs tools/blender/prep_prop.py
(3000 tris, 256 px textures, muzzle at +Z) into assets/gadgets/gd_<id>.glb, and adds
manifest.gadgets.<id>. js/gadgets.js puts the selected one in the hero's right hand.
Models not generated yet are skipped; run it again when they arrive.
"""
import json, os, re, subprocess, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BLENDER = r'C:\Program Files\Blender Foundation\Blender 5.3\blender.exe'
IDS = ['fireworks', 'paint', 'gravity', 'pulse', 'meteor', 'bubble', 'freeze', 'banana', 'disco', 'confetti']
force = '--force' in sys.argv


def blender(*args):
    r = subprocess.run([BLENDER, '-b', '--factory-startup', '-P', *args], cwd=ROOT, capture_output=True, text=True)
    if r.returncode:
        raise RuntimeError(r.stdout[-1500:] + r.stderr[-1500:])
    return r.stdout


mp = os.path.join(ROOT, 'assets', 'manifest.json')
done = []
for gid in IDS:
    raw = os.path.join('assets', '_raw', f'gd_{gid}.glb')
    out = os.path.join('assets', 'gadgets', f'gd_{gid}.glb')
    if not os.path.exists(os.path.join(ROOT, raw)):
        print(f'{gid}: not generated yet')
        continue
    if os.path.exists(os.path.join(ROOT, out)) and not force:
        print(f'{gid}: already prepped')
    else:
        os.makedirs(os.path.join(ROOT, 'assets', 'gadgets'), exist_ok=True)
        m = re.search(r'YAW (-?\d+)', blender('tools/blender/gadget_yaw.py', '--', raw))
        yaw = m.group(1) if m else '0'
        blender('tools/blender/prep_prop.py', '--', raw, out, '--tris', '3000', '--tex', '256', '--yaw', yaw)
        print(f'{gid}: prepped (yaw {yaw})')
    log = {}
    lp = os.path.join(ROOT, 'assets', '_raw', f'gd_{gid}.json')
    if os.path.exists(lp):
        log = json.load(open(lp, encoding='utf-8'))
    done.append((gid, {
        'file': f'gadgets/gd_{gid}.glb',
        'source': 'Tripo v3.1 text-to-model (standard texture), prepped with tools/prep_gadgets.py (prep_prop.py --tris 3000 --tex 256, muzzle at +Z)',
        'tripo_tasks': [t for t in [log.get('generate_task')] if t],
        'prompt': log.get('prompt', ''),
    }))

# re-read right before writing: other tools edit the manifest too
man = json.load(open(mp, encoding='utf-8'))
man.setdefault('gadgets', {})
for gid, entry in done:
    man['gadgets'][gid] = entry
with open(mp, 'w', encoding='utf-8') as f:
    json.dump(man, f, indent=2, ensure_ascii=False)
    f.write('\n')
print(f'manifest: {len(man["gadgets"])} gadgets listed')
