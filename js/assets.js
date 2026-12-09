// Optional model assets: rigged characters (and later vehicles and props) made with Tripo and
// cleaned up in Blender (tools/blender/). Everything has a procedural fallback: when
// assets/manifest.json is missing, a file fails to load, or the URL has ?assets=0, the game
// keeps its built-in models. Loading never blocks the title or the trailer; models swap in
// when they arrive.
//
// Characters keep the game's own animation. buildPerson() still builds its jointed figure
// (hips, chest, neck, head, shoulders, elbows, hands, hips, knees, feet) and poses it every
// frame; RigAdapter copies those joint rotations onto the GLB's bones, so walking, running,
// swimming, parkour, riding, phone calls and knock-downs all work on any rigged model.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const BASE = new URL('../assets/', import.meta.url);
const ASSETS = new URLSearchParams(location.search).get('assets');
const off = ASSETS === '0';
// ?assets=dev reads assets/manifest.dev.json (git-ignored) for trying models before they ship
const MANIFEST = ASSETS === 'dev' ? 'manifest.dev.json' : 'manifest.json';

export const Assets = {
  enabled: !off,
  manifest: null,
  chars: new Map(), // name -> { scene, height }
  props: new Map(), // name -> { parts: [{ geometry, material }], height }
  vehicles: new Map(), // car type -> same shape as props; spec carries the wheel centres
  gadgets: new Map(), // gadget id -> same shape as props (the hero holds one)
  listeners: [],
  ready: null,

  /** Load the manifest and every asset in it. Resolves even when nothing loads. */
  load() {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      if (!this.enabled) return this;
      try {
        const r = await fetch(new URL(MANIFEST, BASE), { cache: 'no-cache' });
        if (!r.ok) return this;
        this.manifest = await r.json();
      } catch { return this; }
      // Blender exports Draco (tools/blender/prep_*.py); gltfpack output would be meshopt
      const draco = new DRACOLoader().setDecoderPath('https://cdn.jsdelivr.net/npm/three@0.161.0/examples/jsm/libs/draco/gltf/');
      const loader = new GLTFLoader().setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder);
      const jobs = Object.entries(this.manifest.characters || {}).map(async ([name, a]) => {
        try {
          const g = await loader.loadAsync(new URL(a.file, BASE).href);
          const scene = g.scene;
          scene.updateMatrixWorld(true);
          const box = new THREE.Box3().setFromObject(scene, true);
          // motion clips (tools/anim_clips.py): optional, the joints animate it without them
          let clips = null;
          if (a.anims) {
            try { const r = await fetch(new URL(a.anims, BASE)); if (r.ok) clips = await r.json(); } catch { /* procedural */ }
          }
          this.chars.set(name, { scene, height: box.max.y - box.min.y, minY: box.min.y, spec: a, clips });
        } catch (e) { console.warn('[shores] asset failed, keeping the built-in model:', name, e.message); }
      });
      // props: static models, flattened to (geometry, material) pairs in the model's own frame
      const pjobs = [...Object.entries(this.manifest.props || {}).map(([n, a]) => [this.props, n, a]),
        ...Object.entries(this.manifest.vehicles || {}).map(([n, a]) => [this.vehicles, n, a]),
        ...Object.entries(this.manifest.gadgets || {}).map(([n, a]) => [this.gadgets, n, a])].map(async ([into, name, a]) => {
        try {
          const g = await loader.loadAsync(new URL(a.file, BASE).href);
          g.scene.updateMatrixWorld(true);
          const parts = [];
          g.scene.traverse((o) => {
            if (!o.isMesh) return;
            const geometry = o.geometry.clone().applyMatrix4(o.matrixWorld);
            parts.push({ geometry, material: o.material });
          });
          const box = new THREE.Box3().setFromObject(g.scene);
          into.set(name, { parts, height: box.max.y - box.min.y, size: box.getSize(new THREE.Vector3()), spec: a });
        } catch (e) { console.warn('[shores] prop failed, keeping the built-in model:', name, e.message); }
      });
      await Promise.all([...jobs, ...pjobs]);
      if (this.props.size) console.info('[shores] props:', [...this.props.keys()].join(', '));
      if (this.vehicles.size) console.info('[shores] vehicles:', [...this.vehicles.keys()].join(', '));
      if (this.chars.size) console.info('[shores] assets:', [...this.chars.keys()].join(', '));
      for (const f of this.listeners) f(this);
      return this;
    })();
    return this.ready;
  },

  /** An asset-relative path ('portraits/kai.webp') as a URL, or null. */
  url(path) { return path ? new URL(path, BASE).href : null; },

  onReady(f) { this.listeners.push(f); if (this.manifest && (this.chars.size || this.props.size || this.vehicles.size)) f(this); },

  /** A prop's parts and height, or null (shared, not cloned: props are instanced). */
  prop(name) { return this.props.get(name) || null; },

  /** A gadget's hand-held model (shared geometry), or null. */
  gadget(id) { return this.gadgets.get(id) || null; },

  /** A car type's model body (shared geometry), or null. */
  vehicle(type) { return this.vehicles.get(type) || null; },

  /** A fresh, independently posable copy of a character, or null. */
  character(name) {
    const c = this.chars.get(name);
    if (!c) return null;
    const scene = cloneSkinned(c.scene);
    scene.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = true; o.receiveShadow = true;
        o.frustumCulled = false; // skinned bounds don't follow the pose
        if (o.material) o.material = o.material.clone();
      }
    });
    return { scene, height: c.height, minY: c.minY, spec: c.spec, clips: c.clips };
  },

  /** Pedestrian archetypes for a build ('m' / 'f'), from the manifest's ped list. */
  pedNames(build) {
    const P = this.manifest?.peds || [];
    return P.filter((p) => !p.build || p.build === build).map((p) => p.name).filter((n) => this.chars.has(n));
  },
};

// ── retargeting ─────────────────────────────────────────────────────────────────────────────
// Bone names differ between rigs (Mixamo "mixamorig:LeftForeArm", Tripo, Blender "forearm.L"),
// so roles are found from the name.
function roleOf(name) {
  const n = name.toLowerCase().replace(/^mixamorig\d*[:_]?/, '').replace(/[\s:.\-]/g, '_');
  if (/index|middle|ring|pinky|thumb|finger|toe|eye|jaw|_end$|end_?site|twist|_ik|pole|ctrl|helper/.test(n)) return null;
  const left = /(^|_)l(_|$)|left/.test(n), right = /(^|_)r(_|$)|right/.test(n);
  const s = left ? 'L' : right ? 'R' : '';
  // the part on its own: "leftforearm" → "forearm", "upperarm_l" → "upperarm"
  const p = n.replace(/left|right/, '').replace(/(^|_)[lr](_|$)/, '$1').replace(/^_+|_+$/g, '').replace(/_?\d+$/, '');
  if (!s) {
    if (/hips|pelvis/.test(p)) return 'hips';
    if (/spine|chest/.test(p)) return 'spine';
    if (/neck/.test(p)) return 'neck';
    if (/^head$/.test(p)) return 'head';
    return null;
  }
  if (/shoulder|clavicle/.test(p)) return null;
  if (/upleg|thigh|upper_?leg/.test(p)) return 'hip' + s;
  if (/forearm|lower_?arm|elbow/.test(p)) return 'elbow' + s;
  if (/^(upper_?)?arm$/.test(p)) return 'arm' + s;
  if (/^(hand|wrist)$/.test(p)) return 'hand' + s;
  if (/calf|shin|lower_?leg|knee|^leg$/.test(p)) return 'knee' + s;
  if (/^(foot|ankle)$/.test(p)) return 'foot' + s;
  return null;
}

const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _v = new THREE.Vector3(), _v2 = new THREE.Vector3();
const DOWN = new THREE.Vector3(0, -1, 0);

/**
 * Drives a skinned GLB from a buildPerson() model. At set-up the GLB is put into the same rest
 * pose as the procedural figure (arms and legs hanging straight down) and each bone's rotation
 * in that pose is stored relative to the matching joint's. Every frame:
 *   bone (root space) = joint (root space) × stored offset
 * written top-down so each bone's local rotation can be taken from its updated parent.
 */
export class RigAdapter {
  /** rest: { minY, maxY, hipsY } of the unposed procedural figure, in root space. */
  constructor(model, asset, rest) {
    this.model = model;
    this.scene = asset.scene;
    const root = model.root;
    root.updateMatrixWorld(true);
    // size: match the procedural figure's standing height, feet on its ground
    const s = (rest.maxY - rest.minY) / asset.height;
    this.scene.scale.setScalar(s);
    this.scene.position.y = rest.minY - asset.minY * s;
    root.add(this.scene);
    this.scene.updateMatrixWorld(true);

    const J = {
      hips: model.hips, chest: model.chest, neck: model.neck, head: model.head,
      armL: model.limbs.armL, elbowL: model.limbs.elbowL, handL: model.limbs.handL,
      armR: model.limbs.armR, elbowR: model.limbs.elbowR, handR: model.limbs.handR,
      hipL: model.limbs.hipL, kneeL: model.limbs.kneeL, footL: model.limbs.footL,
      hipR: model.limbs.hipR, kneeR: model.limbs.kneeR, footR: model.limbs.footR,
    };
    // bones in hierarchy order, each with a role (or null: it just follows its parent)
    const bones = [];
    this.scene.traverse((o) => { if (o.isBone) bones.push(o); });
    // the lowest spine bone carries the procedural chest; the ones above it just follow
    let spine = false;
    this.order = bones.map((b) => {
      let r = roleOf(b.name);
      if (r === 'spine') { r = spine ? null : 'chest'; spine = true; }
      return { bone: b, role: r, joint: r ? J[r] : null };
    });
    // one bone per role (some rigs repeat names, e.g. a head and a head-top)
    const seen = new Set();
    for (const o of this.order) { if (!o.role) continue; if (seen.has(o.role)) { o.role = null; o.joint = null; } else seen.add(o.role); }
    this.mapped = this.order.filter((o) => o.joint);
    // calibrate: swing the limbs straight down, like the procedural rest pose
    const rootQinv = root.getWorldQuaternion(new THREE.Quaternion()).invert();
    for (const o of this.order) {
      const b = o.bone;
      if (/^(arm|elbow|hand|hip|knee)[LR]$/.test(o.role || '')) {
        const child = b.children.find((c) => c.isBone);
        if (child) {
          b.getWorldPosition(_v); child.getWorldPosition(_v2);
          const dir = _v2.sub(_v).normalize().applyQuaternion(rootQinv);
          _q.setFromUnitVectors(dir, DOWN); // root-space swing
          const bw = rootQinv.clone().multiply(b.getWorldQuaternion(_q2));
          const target = _q.multiply(bw);
          const parentRoot = rootQinv.clone().multiply(b.parent.getWorldQuaternion(new THREE.Quaternion()));
          b.quaternion.copy(parentRoot.invert().multiply(target));
          b.updateMatrixWorld(true);
        }
      }
    }
    // offsets: our rest joints are identity in root space (ignoring pose scale), so the
    // offset is just the bone's root-space rotation in the calibrated pose
    for (const o of this.mapped) o.offset = rootQinv.clone().multiply(o.bone.getWorldQuaternion(new THREE.Quaternion()));
    for (const o of this.order) o.bind = o.bone.quaternion.clone();
    const hb = this.mapped.find((o) => o.role === 'hips');
    if (hb) {
      this.hipsBone = hb.bone;
      this.hipsRestQ = hb.bone.quaternion.clone(); // includes any facing turn baked in by tools/prep
      this.hipsRest = root.worldToLocal(hb.bone.getWorldPosition(new THREE.Vector3()));
      this.ourHipsRest = new THREE.Vector3(0, rest.hipsY, 0);
    }
    this.ok = this.mapped.length >= 10;
    for (const m of model.meshes) m.visible = false;
  }

  /** Put obj (a child of the model root) where a joint's bone is, in the joint's own frame. */
  frameOf(role, obj) {
    const o = this.mapped.find((m) => m.role === role);
    if (!o) return false;
    const root = this.model.root;
    obj.position.copy(root.worldToLocal(o.bone.getWorldPosition(new THREE.Vector3())));
    o.invOffset ??= o.offset.clone().invert();
    obj.quaternion.copy(root.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(o.bone.getWorldQuaternion(new THREE.Quaternion()))).multiply(o.invOffset);
    obj.scale.copy(o.joint.getWorldScale(new THREE.Vector3())).divide(root.getWorldScale(new THREE.Vector3()));
    return true;
  }

  /**
   * Pose the bones from the procedural joints. With motion clips playing (ClipDriver has already
   * posed the bones this frame), `w` is how much of the procedural pose to lay over the clip:
   * 1 for moves the clips don't have (flips, rolls, vaults, swimming, riding), 0 for plain
   * running and climbing, in between while one hands over to the other.
   */
  update(w = 1) {
    const root = this.model.root;
    root.updateMatrixWorld(true);
    if (w <= 0.001) { this.scene.updateMatrixWorld(true); return; }
    const rootQ = root.getWorldQuaternion(new THREE.Quaternion()), rootQinv = rootQ.clone().invert();
    // hips translation (bob, crouch, swim, lying down)
    if (this.hipsBone) {
      const d = root.worldToLocal(this.model.hips.getWorldPosition(_v)).sub(this.ourHipsRest);
      const wp = root.localToWorld(_v2.copy(this.hipsRest).add(d));
      const want = this.hipsBone.parent.worldToLocal(wp);
      if (w >= 0.999) this.hipsBone.position.copy(want); else this.hipsBone.position.lerp(want, w);
    }
    for (const o of this.order) {
      const b = o.bone;
      if (o.joint) {
        // joint in root space × offset → bone in root space → local to the parent bone
        const j = rootQinv.clone().multiply(o.joint.getWorldQuaternion(_q));
        const want = j.multiply(o.offset);
        const parentRoot = rootQinv.clone().multiply(b.parent.getWorldQuaternion(_q2));
        const local = parentRoot.invert().multiply(want);
        if (w >= 0.999) b.quaternion.copy(local); else b.quaternion.slerp(local, w);
      } else if (this.clipped && w < 0.999) {
        b.quaternion.slerp(o.bind, w); // spine and neck links follow the clip less as the joints take over
      } else if (this.clipped) b.quaternion.copy(o.bind);
      b.updateWorldMatrix(false, false);
    }
  }
}

/**
 * Motion clips on a rigged character (Tripo's retargeted presets, tools/anim_clips.py): idle,
 * walk and run blended by speed (played at the speed the feet need, so they don't slide), jump
 * and fall in the air, climb on walls, dive off the tower. Each frame update() poses the bones
 * from the clips and returns how much of the procedural pose RigAdapter should lay on top: all
 * of it for the moves the clips don't cover, cross-faded over a few frames either way.
 */
export class ClipDriver {
  constructor(rig, data) {
    this.rig = rig;
    rig.clipped = true;
    this.mixer = new THREE.AnimationMixer(rig.scene);
    const hipsLocal = rig.hipsBone ? rig.hipsBone.position.clone() : new THREE.Vector3();
    const hipsH = Math.abs(hipsLocal.y) || 1;
    const san = (n) => THREE.PropertyBinding.sanitizeNodeName(n);
    // the model's hips may carry a facing turn the clips don't know about (prep yaw): turn the
    // hips' rotation and travel by it, or the body runs sideways
    const turn = (rig.hipsRestQ ? rig.hipsRestQ.clone() : new THREE.Quaternion())
      .multiply(new THREE.Quaternion().fromArray(data.hipsRestQ || [0, 0, 0, 1]).invert());
    const hipsName = data.hips;
    const q = new THREE.Quaternion(), v3 = new THREE.Vector3();
    this.actions = {};
    for (const c of data.clips) {
      const tracks = c.tracks.map((t) => {
        if (t.path === 'quaternion') {
          let vals = t.values;
          if (t.bone === hipsName) {
            vals = t.values.slice();
            for (let i = 0; i < vals.length; i += 4) { q.fromArray(vals, i); q.premultiply(turn); q.toArray(vals, i); }
          }
          return new THREE.QuaternionKeyframeTrack(`${san(t.bone)}.quaternion`, t.times, vals);
        }
        const v = [];
        for (let i = 0; i < t.values.length; i += 3) {
          v3.fromArray(t.values, i).applyQuaternion(turn).multiplyScalar(hipsH).add(hipsLocal);
          v.push(v3.x, v3.y, v3.z);
        }
        return new THREE.VectorKeyframeTrack(`${san(t.bone)}.position`, t.times, v);
      });
      const clip = new THREE.AnimationClip(c.name, c.duration, tracks);
      const act = this.mixer.clipAction(clip);
      if (['jump', 'dive', 'hurt'].includes(c.name)) { act.setLoop(THREE.LoopOnce, 1); act.clampWhenFinished = true; }
      act.enabled = true; act.setEffectiveWeight(0); act.play();
      this.actions[c.name] = act;
    }
    this.w = {}; // smoothed weights
    this.proc = 1;
    this.air = 0;
    this.wasGrounded = true;
  }

  has(n) { return !!this.actions[n]; }

  /** p: the Person (speed, grounded, vy, climbing, swimming, spins...). Returns the procedural weight. */
  update(dt, p) {
    const A = this.actions;
    const sp = Math.hypot(p.vx, p.vz);
    const want = {};
    let proc = 0;
    const flipping = p.spinX || p.spinZ || p.tuck > 0.15 || p.mantle > 0;
    if (p.riding || p.swimming || p.down > 0 || flipping || p.phone?.visible) proc = 1;
    else if (p.climbing && A.climb) { want.climb = 1; A.climb.timeScale = clamp(Math.abs(p.climbV ?? 2.8) / 2.4, 0, 2); }
    else if (p.grounded === false && (A.jump || A.fall)) { // pedestrians have no grounded flag: always on their feet
      this.air += dt;
      if (this.wasGrounded && p.vy > 0.5 && A.jump) { A.jump.reset(); A.jump.time = 0.45; A.jump.play(); }
      if ((this.air > 0.75 && p.vy < -2.5 || !A.jump) && A.fall) want.fall = 1; else want.jump = 1;
    } else {
      this.air = 0;
      // locomotion: idle → walk (to 1.6 m/s) → run, each clip sped up to the ground speed
      const walk = clamp(sp / 1.4, 0, 1) * (1 - clamp((sp - 2.2) / 1.6, 0, 1));
      const run = clamp((sp - 2.2) / 1.6, 0, 1);
      want.idle = clamp(1 - sp / 0.5, 0, 1);
      want.walk = walk * (1 - want.idle * 0.5);
      want.run = run;
      if (A.walk) A.walk.timeScale = clamp(sp / 1.45, 0.5, 1.6);
      if (A.run) A.run.timeScale = clamp(sp / 4.6, 0.7, 1.85);
    }
    this.wasGrounded = p.grounded !== false;
    // ease weights (fast hand-overs: ~0.12 s)
    const k = Math.min(1, dt * 9);
    let total = 0;
    for (const n of Object.keys(A)) {
      const w = (this.w[n] ?? 0) + ((want[n] ?? 0) - (this.w[n] ?? 0)) * k;
      this.w[n] = w; total += w;
    }
    this.proc += (proc - this.proc) * Math.min(1, dt * 10);
    // normalise so the clips always add up to a full pose
    for (const n of Object.keys(A)) A[n].setEffectiveWeight(total > 1e-3 ? this.w[n] / total : 0);
    this.mixer.update(dt);
    // nothing playing (all faded): the joints do everything
    return total < 0.05 ? 1 : this.proc;
  }
}
