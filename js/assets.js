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
          this.chars.set(name, { scene, height: box.max.y - box.min.y, minY: box.min.y, spec: a });
        } catch (e) { console.warn('[shores] asset failed, keeping the built-in model:', name, e.message); }
      });
      // props: static models, flattened to (geometry, material) pairs in the model's own frame
      const pjobs = [...Object.entries(this.manifest.props || {}).map(([n, a]) => [this.props, n, a]),
        ...Object.entries(this.manifest.vehicles || {}).map(([n, a]) => [this.vehicles, n, a])].map(async ([into, name, a]) => {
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
          into.set(name, { parts, height: box.max.y - box.min.y, spec: a });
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
    return { scene, height: c.height, minY: c.minY, spec: c.spec };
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
    const hb = this.mapped.find((o) => o.role === 'hips');
    if (hb) {
      this.hipsBone = hb.bone;
      this.hipsRest = root.worldToLocal(hb.bone.getWorldPosition(new THREE.Vector3()));
      this.ourHipsRest = new THREE.Vector3(0, rest.hipsY, 0);
    }
    this.ok = this.mapped.length >= 10;
    for (const m of model.meshes) m.visible = false;
  }

  update() {
    const root = this.model.root;
    root.updateMatrixWorld(true);
    const rootQ = root.getWorldQuaternion(new THREE.Quaternion()), rootQinv = rootQ.clone().invert();
    // hips translation (bob, crouch, swim, lying down)
    if (this.hipsBone) {
      const d = root.worldToLocal(this.model.hips.getWorldPosition(_v)).sub(this.ourHipsRest);
      const w = root.localToWorld(_v2.copy(this.hipsRest).add(d));
      this.hipsBone.position.copy(this.hipsBone.parent.worldToLocal(w));
    }
    for (const o of this.order) {
      const b = o.bone;
      if (o.joint) {
        // joint in root space × offset → bone in root space → local to the parent bone
        const j = rootQinv.clone().multiply(o.joint.getWorldQuaternion(_q));
        const want = j.multiply(o.offset);
        const parentRoot = rootQinv.clone().multiply(b.parent.getWorldQuaternion(_q2));
        b.quaternion.copy(parentRoot.invert().multiply(want));
      }
      b.updateWorldMatrix(false, false);
    }
  }
}
