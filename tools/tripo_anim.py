"""Retarget Tripo preset animations onto a rigged character (Tripo animation retarget, 10 credits each).

  python tools/tripo_anim.py OUTNAME RIG_TASK_ID preset:idle preset:walk ... [--move] [--out assets/_raw]

RIG_TASK_ID is the character's rig task (assets/manifest.json → characters.NAME.tripo_tasks[1]);
Tripo keeps its output for 7 days. Up to 5 presets per task. Clips are made in place (the game
moves the character) unless --move. Writes OUT/OUTNAME.glb and OUT/OUTNAME.json, and prints the
clip names found in the file. Presets for the v3.0 biped rig: idle walk run dive climb jump slash
shoot hurt fall turn.
"""
import argparse, json, os, struct, sys, time, urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from tripo import call, wait, balance  # noqa: E402


def clips(path):
    with open(path, 'rb') as f:
        data = f.read()
    n = struct.unpack_from('<I', data, 12)[0]
    j = json.loads(data[20:20 + n])
    return [(a.get('name'), len(a.get('channels', []))) for a in j.get('animations', [])]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('name'); ap.add_argument('rig'); ap.add_argument('presets', nargs='+')
    ap.add_argument('--move', action='store_true'); ap.add_argument('--out', default='assets/_raw')
    ap.add_argument('--resume')
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    b0 = balance()
    if a.resume:
        tid = a.resume
    else:
        body = {'input': a.rig, 'out_format': 'glb', 'animate_in_place': not a.move}
        body['animations' if len(a.presets) > 1 else 'animation'] = a.presets if len(a.presets) > 1 else a.presets[0]
        tid = call('POST', '/animations/retarget', body)['task_id']
    d = wait(tid, 'retarget')
    url = (d.get('output') or {}).get('model_url')
    if not url:
        sys.exit(f'no model url: {d.get("output")}')
    dst = os.path.join(a.out, a.name + '.glb')
    urllib.request.urlretrieve(url, dst)
    b1 = balance()
    log = {'name': a.name, 'rig': a.rig, 'presets': a.presets, 'task': tid, 'clips': clips(dst), 'credits_spent': b0 - b1}
    json.dump(log, open(os.path.join(a.out, a.name + '.json'), 'w'), indent=2)
    print(f'{a.name}: clips {log["clips"]}, spent {b0 - b1:.0f} credits, {b1:.0f} left', flush=True)


if __name__ == '__main__':
    main()
