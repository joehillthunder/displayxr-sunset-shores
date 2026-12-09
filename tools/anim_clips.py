"""Turn Tripo retarget GLBs into a compact clip file for the game (no geometry, no Blender needed).

  python tools/anim_clips.py OUT.json CHARACTER.glb ANIM.glb [ANIM.glb ...]

Keyframes are thinned to every STEP-th (env ANIM_STEP, default 2: Tripo bakes 30 fps, 15 is plenty
once the mixer slerps between keys); the last key is always kept so loops close.

Keeps each clip's bone rotations, plus the hips' translation as an offset from the rig's rest
pose relative to its rest height (so it fits any scale of the character: the game multiplies by
its hips height). Drops scale tracks, other bones' translations (the rig's own bone lengths stay)
and the fingers, and rounds to 4 decimals. Clip names are Tripo's preset names (idle, walk, run,
jump, fall, climb, dive, hurt, turn). Bone names are written as in the file; js/assets.js
sanitizes them the way GLTFLoader names nodes.
"""
import json, os, struct, sys

STEP = int(os.environ.get('ANIM_STEP', 2))

COMP = {5126: ('f', 4), 5123: ('H', 2), 5121: ('B', 1), 5125: ('I', 4)}
NCOMP = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}


def load(path):
    d = open(path, 'rb').read()
    n = struct.unpack_from('<I', d, 12)[0]
    j = json.loads(d[20:20 + n])
    off = 20 + n
    bn = struct.unpack_from('<I', d, off)[0]
    return j, d[off + 8: off + 8 + bn]


def read(j, b, i):
    a = j['accessors'][i]
    v = j['bufferViews'][a['bufferView']]
    fmt, size = COMP[a['componentType']]
    k = NCOMP[a['type']]
    start = v.get('byteOffset', 0) + a.get('byteOffset', 0)
    stride = v.get('byteStride') or size * k
    out = []
    for e in range(a['count']):
        out.extend(struct.unpack_from('<' + fmt * k, b, start + e * stride))
    return out, k


def main():
    out, char, anims = sys.argv[1], sys.argv[2], sys.argv[3:]
    cj, _ = load(char)
    hips_name = next(n['name'] for n in cj['nodes'] if n.get('name', '').endswith('Hips'))
    finger = ('Thumb', 'Index', 'Middle', 'Ring', 'Pinky', 'Toe_End', 'HeadTop_End')
    clips, hips_rest_q = [], None
    for path in anims:
        j, b = load(path)
        hips = next(n for n in j['nodes'] if n.get('name') == hips_name)
        rest = hips.get('translation', [0, 1, 0])
        hips_rest_q = hips.get('rotation', [0, 0, 0, 1])
        ry = rest[1] or 1
        for anim in j['animations']:
            tracks, dur = [], 0
            for ch in anim['channels']:
                node = j['nodes'][ch['target']['node']]
                name, path_ = node.get('name', ''), ch['target']['path']
                if any(f in name for f in finger):
                    continue
                if path_ == 'scale' or (path_ == 'translation' and name != hips_name):
                    continue
                s = anim['samplers'][ch['sampler']]
                times, _ = read(j, b, s['input'])
                vals, k = read(j, b, s['output'])
                keep = [i for i in range(len(times)) if i % STEP == 0 or i == len(times) - 1]
                times = [times[i] for i in keep]
                vals = [v for i in keep for v in vals[i * k:(i + 1) * k]]
                if path_ == 'translation':  # offset from rest, in units of the rest hips height
                    vals = [(v - rest[i % 3]) / ry for i, v in enumerate(vals)]
                dur = max(dur, times[-1])
                tracks.append({'bone': name, 'path': 'quaternion' if path_ == 'rotation' else 'position',
                               'times': [round(t, 4) for t in times], 'values': [round(v, 4) for v in vals]})
            clips.append({'name': anim['name'], 'duration': round(dur, 4), 'tracks': tracks})
    # the clips' hips rotation at rest: the game turns the hips tracks by (model rest) × this⁻¹
    json.dump({'hips': hips_name, 'hipsRestQ': [round(v, 6) for v in hips_rest_q], 'clips': clips}, open(out, 'w'), separators=(',', ':'))
    print(out, [(c['name'], c['duration'], len(c['tracks'])) for c in clips])


if __name__ == '__main__':
    main()
