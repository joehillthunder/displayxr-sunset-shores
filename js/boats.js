// Boats: a speedboat, a jet ski and a marsh fan-boat. Procedural models, arcade planing physics.
//
// A boat shares the Car/Heli interface (kind, x/y/z, vx/vz, yaw, speed, vf, health, driver, ctl,
// radius, circles(), update(), sync(), damage()), so entering, the HUD, the camera and the
// demo mode treat it like any other vehicle. Velocity lives in the world frame and the hull
// only bleeds off sideways speed slowly, so boats carve and slide. They ride a cheap swell (the
// same everywhere, so every boat bobs in step), launch off the floating ramps (city RAMPS) and
// small crests at speed, and stop dead when they run aground. The rider is the real Person,
// parented to the boat's seat while aboard.

import * as THREE from 'three';
import { clamp } from './util.js';
import { SEA_Y, RAMPS, MARSH } from './city.js';
import { paintMaterial } from './vehicles.js';
import { decalTexture } from './textures.js';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { Assets } from './assets.js';

// Original names only. max in m/s, accel m/s², turn rad/s at speed, grip = sideways decay /s.
export const BOATS = {
  speedboat: { name: 'Riptide 24 Speedboat', L: 4.6, W: 3.0, max: 33, accel: 8.5, turn: 1.05, grip: 1.5, mass: 1600, seat: [0, 0.55, -0.6], pose: 'sit' },
  jetski: { name: 'Wavecat Jet Ski', L: 3.0, W: 1.2, max: 30, accel: 13, turn: 1.9, grip: 2.4, mass: 420, seat: [0, 0.62, -0.35], pose: 'straddle' },
  fanboat: { name: 'Gladeskimmer Fan-boat', L: 4.8, W: 2.0, max: 21, accel: 8, turn: 1.35, grip: 1.1, mass: 900, seat: [0, 1.35, -0.4], pose: 'sit' },
};

/** Sea swell height at (x, z), time t: three crossing waves; a gentle ripple on the marsh. */
export function swell(x, z, t, marsh = false) {
  const h = 0.22 * Math.sin(0.045 * x + 1.1 * t) + 0.16 * Math.sin(0.06 * z - 0.8 * t) + 0.08 * Math.sin(0.1 * (x + z) + 1.9 * t);
  return marsh ? h * 0.12 : h;
}

const GRAV = 15;
let NEXT_ID = 5000;

// ── models ──────────────────────────────────────────────────────────────────────────────────
const MAT = {};
const mat = (k, f) => (MAT[k] ??= f());
const whiteHull = () => mat('hull', () => new THREE.MeshPhysicalMaterial({ color: 0xf4f3ef, roughness: 0.28, clearcoat: 1, clearcoatRoughness: 0.08 }));
const darkMat = () => mat('dark', () => new THREE.MeshStandardMaterial({ color: 0x17181b, roughness: 0.6, metalness: 0.2 }));
const seatMat = () => mat('seat', () => new THREE.MeshStandardMaterial({ color: 0xe9e1cf, roughness: 0.7 }));
const glassMat = () => mat('glass', () => new THREE.MeshPhysicalMaterial({ color: 0x10202a, roughness: 0.05, transparent: true, opacity: 0.45, metalness: 0.1 }));
const metalMat = () => mat('metal', () => new THREE.MeshStandardMaterial({ color: 0xc9ccd2, roughness: 0.25, metalness: 1 }));

/**
 * A hull from a plan outline (stern → bow, x across, z forward), extruded upward and then
 * pinched toward the keel, so the bottom is a V and the bow rises a little.
 */
function hullGeo(L, W, H, { bow = 0.42, vee = 0.38, sheer = 0.18, square = false } = {}) {
  const hl = L / 2, hw = W / 2;
  const pts = square
    ? [[-hw, -hl], [hw, -hl], [hw, hl * 0.6], [hw * 0.8, hl], [-hw * 0.8, hl], [-hw, hl * 0.6]]
    : [[-hw * 0.92, -hl], [hw * 0.92, -hl], [hw, -hl * 0.2], [hw * 0.9, hl * 0.35], [hw * 0.45, hl * 0.82], [0, hl], [-hw * 0.45, hl * 0.82], [-hw * 0.9, hl * 0.35], [-hw, -hl * 0.2]];
  const dense = [];
  for (let i = 0; i < pts.length; i++) {
    const [x0, z0] = pts[i], [x1, z1] = pts[(i + 1) % pts.length];
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 0.25));
    for (let k = 0; k < n; k++) dense.push(new THREE.Vector2(x0 + ((x1 - x0) * k) / n, -(z0 + ((z1 - z0) * k) / n)));
  }
  let g = new THREE.ExtrudeGeometry(new THREE.Shape(dense), { depth: H, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.05, bevelSegments: 2, steps: 4 });
  g.rotateX(-Math.PI / 2); // shape (x, -z) → (x, depth up, z)
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i), z = p.getZ(i);
    const u = clamp(y / H, 0, 1);
    // V bottom: the lower part narrows toward the keel
    p.setX(i, p.getX(i) * (1 - vee * (1 - u) ** 1.5));
    // sheer: the deck line and keel rise toward the bow
    const f = clamp((z / hl - 0.2) / 0.8, 0, 1);
    p.setY(i, y + f * f * sheer * (0.4 + u));
  }
  g = toCreasedNormals(g, 0.7);
  return g;
}

function addMesh(parent, geo, m, x = 0, y = 0, z = 0) {
  const o = new THREE.Mesh(geo, m);
  o.position.set(x, y, z);
  o.castShadow = true;
  parent.add(o);
  return o;
}

export function buildBoatModel(type, color) {
  const S = BOATS[type];
  const group = new THREE.Group();
  const body = new THREE.Group();
  group.add(body);
  const seat = new THREE.Group();
  seat.position.set(...S.seat);
  body.add(seat);
  const accent = paintMaterial(color);
  const out = { group, body, seat };
  if (type === 'speedboat') {
    addMesh(body, hullGeo(S.L, S.W, 0.95), whiteHull(), 0, -0.45, 0);
    // a colour stripe along the hull and the deck
    addMesh(body, hullGeo(S.L * 1.01, S.W * 1.02, 0.16, { vee: 0, sheer: 0.18 }), accent, 0, 0.18, 0);
    addMesh(body, new THREE.BoxGeometry(S.W * 0.78, 0.1, S.L * 0.55), seatMat(), 0, 0.48, -0.55);
    // console and windscreen
    addMesh(body, new THREE.BoxGeometry(0.9, 0.6, 0.7), whiteHull(), 0.25, 0.78, 0.55);
    const ws = addMesh(body, new THREE.BoxGeometry(S.W * 0.82, 0.5, 0.05), glassMat(), 0, 1.15, 0.95);
    ws.rotation.x = -0.45;
    addMesh(body, new THREE.TorusGeometry(0.16, 0.025, 6, 16), darkMat(), 0.25, 1.12, 0.3).rotation.x = -0.6;
    // bench seats
    addMesh(body, new THREE.BoxGeometry(S.W * 0.7, 0.35, 0.6), seatMat(), 0, 0.68, -1.7);
    addMesh(body, new THREE.BoxGeometry(S.W * 0.7, 0.6, 0.18), seatMat(), 0, 0.95, -2.0);
    // outboard motor
    addMesh(body, new THREE.BoxGeometry(0.55, 0.85, 0.6), darkMat(), 0, 0.55, -S.L / 2 - 0.25);
    addMesh(body, new THREE.BoxGeometry(0.18, 0.9, 0.3), darkMat(), 0, -0.2, -S.L / 2 - 0.3);
    // name on the bow
    const dt = decalTexture('RIPTIDE', '#f4f3ef', '#' + new THREE.Color(color).getHexString(), 256, 64);
    for (const s of [-1, 1]) {
      const d = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 0.35), new THREE.MeshStandardMaterial({ map: dt, roughness: 0.4, transparent: true }));
      d.position.set(s * (S.W * 0.47), -0.02, S.L * 0.25); d.rotation.y = s * Math.PI / 2 + s * 0.12;
      body.add(d);
    }
  } else if (type === 'jetski') {
    addMesh(body, hullGeo(S.L, S.W, 0.55, { vee: 0.3, sheer: 0.22 }), accent, 0, -0.3, 0);
    addMesh(body, hullGeo(S.L * 0.98, S.W * 1.02, 0.12, { vee: 0, sheer: 0.22 }), darkMat(), 0, -0.32, 0);
    addMesh(body, new THREE.SphereGeometry(0.5, 16, 10).scale(0.95, 0.55, 1.5), accent, 0, 0.32, 0.65);
    addMesh(body, new THREE.CapsuleGeometry(0.22, 1.0, 4, 10).rotateX(Math.PI / 2).scale(1.2, 0.8, 1), darkMat(), 0, 0.42, -0.3);
    addMesh(body, new THREE.CylinderGeometry(0.025, 0.025, 0.9, 6).rotateZ(Math.PI / 2), metalMat(), 0, 0.95, 0.55);
    addMesh(body, new THREE.CylinderGeometry(0.04, 0.04, 0.5, 6), darkMat(), 0, 0.72, 0.62).rotation.x = -0.4;
    // footwells
    for (const s of [-1, 1]) addMesh(body, new THREE.BoxGeometry(0.3, 0.06, 1.2), darkMat(), s * 0.45, 0.02, -0.45);
  } else {
    // fan-boat: a flat aluminium punt, a raised seat on a frame, and a caged airplane fan
    addMesh(body, hullGeo(S.L, S.W, 0.45, { vee: 0.05, sheer: 0.3, square: true }), metalMat(), 0, -0.25, 0);
    addMesh(body, hullGeo(S.L * 1.01, S.W * 1.02, 0.14, { vee: 0, sheer: 0.3, square: true }), accent, 0, 0.12, 0);
    addMesh(body, new THREE.BoxGeometry(S.W * 0.84, 0.06, S.L * 0.8), new THREE.MeshStandardMaterial({ color: 0x6b6f60, roughness: 0.8 }), 0, 0.22, 0.1);
    for (const s of [-1, 1]) for (const z of [-0.8, 0]) addMesh(body, new THREE.CylinderGeometry(0.04, 0.04, 1.0, 6), metalMat(), s * 0.4, 0.75, z);
    addMesh(body, new THREE.BoxGeometry(0.9, 0.12, 0.7), seatMat(), 0, 1.28, -0.4);
    addMesh(body, new THREE.BoxGeometry(0.9, 0.6, 0.1), seatMat(), 0, 1.6, -0.78);
    addMesh(body, new THREE.BoxGeometry(0.7, 0.6, 0.8), darkMat(), 0, 0.55, -1.55);
    const cage = new THREE.Group();
    cage.position.set(0, 1.55, -2.05);
    body.add(cage);
    addMesh(cage, new THREE.TorusGeometry(1.05, 0.04, 6, 32), metalMat());
    for (let k = 0; k < 4; k++) addMesh(cage, new THREE.CylinderGeometry(0.02, 0.02, 2.1, 4).rotateZ((k / 4) * Math.PI), metalMat());
    const fan = new THREE.Group();
    fan.position.set(0, 1.55, -1.9);
    body.add(fan);
    for (let k = 0; k < 2; k++) addMesh(fan, new THREE.BoxGeometry(0.16, 1.9, 0.04), new THREE.MeshStandardMaterial({ color: 0x3a2a1a, roughness: 0.5 })).rotation.z = k * Math.PI / 2 + 0.3;
    const blur = new THREE.Mesh(new THREE.CircleGeometry(0.98, 28), new THREE.MeshBasicMaterial({ color: 0x222222, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }));
    fan.add(blur);
    // rudders behind the fan
    const rudders = new THREE.Group();
    rudders.position.set(0, 1.3, -2.25);
    body.add(rudders);
    for (const x of [-0.35, 0.35]) addMesh(rudders, new THREE.BoxGeometry(0.03, 1.4, 0.45).translate(0, 0, -0.2), accent, x, 0, 0);
    Object.assign(out, { fan, blur, rudders });
  }
  // stern lights
  const nav = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
  addMesh(body, new THREE.SphereGeometry(0.06, 8, 6), nav, 0, type === 'fanboat' ? 2.75 : 0.85, -S.L / 2 + 0.2);
  out.nav = nav;
  group.traverse((o) => { if (o.isMesh) o.receiveShadow = true; });
  return out;
}

/**
 * Swap a boat's procedural hull for its Tripo model (assets: boat_<type>) once it loads. Each model
 * is scaled uniformly (its own proportions, not stretched to the old hull), sunk so the waterline
 * sits at a real draft, turned if it was modelled facing backwards, and the rider's seat moved
 * onto the model's own seat cushion. Seat and draft numbers were measured in Blender by casting
 * rays down onto each model, in model units (length 1, keel at 0):
 *   seat: [across, cushion height, along (+ = toward the stern in Blender's -Y/+Y sense)]
 * The rudders and the nav light stay procedural (the fan-boat model has its own fan).
 */
const FIT = {
  speedboat: { len: 4.6, draft: 0.5, seat: [-0.17, 0.28, 0.04], pose: 'sit' },
  jetski: { len: 3.0, draft: 0.3, flip: true, seat: [0, 0.272, -0.05], pose: 'straddle' },
  fanboat: { len: 4.8, draft: 0.17, seat: [0, 0.124, -0.06], pose: 'sit' },
};
/** How far the seat anchor (the rider's feet origin) sits below the cushion, per pose. */
const HIP_DROP = { sit: 0.38, straddle: 0.45, stand: 0 };
export function useBoatBody(M, type, color) {
  if (M.worn) return true;
  const a = Assets.prop('boat_' + type);
  if (!a) return false;
  const F = FIT[type] || { len: BOATS[type].L, draft: 0.5 };
  const r = M.rudders ?? M.rudder;
  const keep = new Set([M.seat, ...(Array.isArray(r) ? r : r ? [r] : [])]);
  for (const o of M.body.children) if (!keep.has(o) && !(o.material === M.nav)) o.visible = false;
  const k = F.len / a.size.z;
  const wash = new THREE.Color(1, 1, 1).lerp(new THREE.Color(color), 0.3);
  const g = new THREE.Group();
  g.scale.setScalar(k);
  g.position.y = -F.draft;
  if (F.flip) g.rotation.y = Math.PI;
  for (const part of a.parts) {
    const mat = part.material.clone();
    if (mat.color) mat.color.multiply(wash);
    const mesh = new THREE.Mesh(part.geometry, mat);
    mesh.castShadow = true; mesh.receiveShadow = true;
    g.add(mesh);
  }
  M.body.add(g);
  if (F.seat) {
    // model (Blender) → boat body: x across, height up, Blender +Y is the stern (glTF -Z)
    const [bx, bz, by] = F.seat, sgn = F.flip ? -1 : 1;
    M.pose = F.pose;
    M.seat.position.set(sgn * bx * k, bz * k - F.draft - (HIP_DROP[F.pose] ?? 0.38), -sgn * by * k);
  }
  M.worn = true;
  return true;
}

// ── physics ─────────────────────────────────────────────────────────────────────────────────
export class Boat {
  constructor(game, type, { x = 0, z = 0, yaw = 0, color } = {}) {
    this.id = NEXT_ID++;
    this.kind = 'boat';
    this.game = game;
    this.type = type;
    this.spec = BOATS[type];
    this.color = color ?? [0xff3e7a, 0x18b7c9, 0xffb000, 0x7c4dff, 0x2ecc71][Math.floor(Math.random() * 5)];
    this.model = buildBoatModel(type, this.color);
    this.group = this.model.group;
    this.group.userData.vehicle = this;
    this.x = x; this.z = z;
    this.marsh = Math.hypot(x - MARSH.x, z - MARSH.z) < 40;
    this.water = this.marsh ? MARSH.y : SEA_Y;
    this.y = this.water;
    this.vy = 0;
    this.yaw = yaw; this.yawRate = 0;
    this.vx = 0; this.vz = 0; this.vf = 0; this.slip = 0;
    this.pitch = 0; this.roll = 0; this.pitchV = 0; this.rollV = 0;
    this.acc = 0; this.lat = 0; // smoothed forward and sideways acceleration (the rider leans with them)
    this.health = 100;
    this.driver = null;
    this.siren = false;
    this.ctl = { throttle: 0, steer: 0, handbrake: false };
    this.radius = this.spec.W * 0.5;
    this.air = 0; // seconds airborne
    this.onRamp = null;
    this.fanA = 0;
    this.dead = false;
    this.burning = 0;
    this.parked = true;
    this.fuel = 0.6 + Math.random() * 0.4;
    this.sync(0);
  }

  get speed() { return Math.hypot(this.vx, this.vz); }
  get fwdX() { return Math.sin(this.yaw); }
  get fwdZ() { return Math.cos(this.yaw); }
  get grounded() { return this.air <= 0; }

  circles(out) {
    const o = this.spec.L * 0.27;
    out[0] = this.x + this.fwdX * o; out[1] = this.z + this.fwdZ * o;
    out[2] = this.x - this.fwdX * o; out[3] = this.z - this.fwdZ * o;
    return out;
  }

  surface(t) { return this.water + swell(this.x, this.z, t, this.marsh); }

  update(dt, city) {
    const S = this.spec, c = this.ctl, t = this.game.time;
    const fx = this.fwdX, fz = this.fwdZ, rx = -fz, rz = fx;
    let vf = this.vx * fx + this.vz * fz;
    let vr = this.vx * rx + this.vz * rz;
    if (this.stall > 0) this.stall -= dt;
    const alive = this.health > 0 && this.driver && !(this.stall > 0);
    const wet = this.air <= 0;
    let thr = alive && wet ? clamp(c.throttle, -1, 1) : 0;
    if (this.fuel <= 0 && thr > 0) thr = Math.sin(this.game.time * 11) > 0.85 ? 0.3 : 0;
    if (thr > 0) vf += S.accel * thr * dt * clamp(1.2 - vf / S.max, 0, 1.2) * (this.boost || 1);
    else if (thr < 0) vf = Math.max(-7, vf + (vf > 0.5 ? S.accel * 1.2 : S.accel * 0.5) * thr * dt);
    if (wet) {
      // hull drag: soaks up speed quickly without throttle
      const drag = (thr === 0 ? 1.4 : 0.35) + 0.0022 * vf * vf + (this.driver ? 0 : 1.5);
      vf -= Math.sign(vf) * Math.min(Math.abs(vf), drag * dt);
      // steering bites harder with speed, and a power slide (Space) lets the stern swing out
      const bite = clamp(0.3 + Math.abs(vf) / 10, 0, 1) * Math.sign(vf || 1);
      const want = (alive ? -c.steer : 0) * S.turn * bite * (c.handbrake ? 1.35 : 1);
      this.yawRate += (want - this.yawRate) * Math.min(1, dt * 4);
      this.slip = Math.abs(vr);
      vr *= Math.exp(-S.grip * (c.handbrake ? 0.25 : 1) * dt);
      this.vx = fx * vf + rx * vr;
      this.vz = fz * vf + rz * vr;
    } else this.yawRate *= Math.exp(-dt * 2);
    this.yaw += this.yawRate * dt;
    this.vf = vf;
    const px = this.x, pz = this.z;
    this.x += this.vx * dt;
    this.z += this.vz * dt;

    // aground: the bow or stern left the water (beach, bank, dock, pier)
    const circ = this.circles(this._c || (this._c = [0, 0, 0, 0]));
    const bowDry = city.waterAt(circ[0], circ[1], 0.25) === null, sternDry = city.waterAt(circ[2], circ[3], 0.25) === null;
    if ((bowDry || sternDry) && this.y < this.water + 1.2) {
      this.x = px; this.z = pz;
      const imp = Math.abs(vf);
      if (imp > 3) this.game.onCrash?.(this, null, imp, circ[bowDry ? 0 : 2], circ[bowDry ? 1 : 3], this.y + 0.5);
      if (imp > 9) this.damage((imp - 9) * 2);
      this.vx *= -0.25; this.vz *= -0.25;
    }
    // trees and posts standing in the water
    const res = city.collideCircle(this.x, this.z, this.radius, this.y + 0.3, true);
    if (res) {
      this.x = res.x; this.z = res.z;
      const vn = this.vx * res.nx + this.vz * res.nz;
      if (vn < 0) { this.vx -= res.nx * vn * 1.3; this.vz -= res.nz * vn * 1.3; if (-vn > 6) this.damage((-vn - 6) * 2); }
    }

    // vertical: ramps, crests and splashdowns
    const surf = this.surface(t);
    const ramp = this.rampUnder();
    if (ramp) {
      this.y = SEA_Y + ramp.h * ramp.u;
      this.vy = 0;
      this.air = 0;
      this.onRamp = ramp;
      this.pitch += (-Math.atan2(ramp.R.h, ramp.R.len) - this.pitch) * Math.min(1, dt * 10);
    } else if (this.onRamp) {
      // off the lip: launch along the ramp's slope
      const R = this.onRamp.R;
      this.vy = Math.max(3, vf * Math.sin(Math.atan2(R.h, R.len)) * 1.25 + 2.5);
      this.air = 0.001;
      this.onRamp = null;
      this.game.audio?.sweep(300, 900, 0.5, 'triangle', 0.05);
    } else if (this.air > 0) {
      this.air += dt;
      this.vy -= GRAV * dt;
      this.y += this.vy * dt;
      this.pitch += ((this.vy < 0 ? 0.25 : -0.2) - this.pitch) * Math.min(1, dt * 1.5);
      if (this.y <= surf) {
        // splashdown
        const imp = -this.vy;
        this.y = surf; this.vy = 0;
        const air = this.air;
        this.air = 0;
        this.game.fx?.splash(this.x, this.water, this.z);
        if (imp > 13) this.damage((imp - 13) * 3);
        vf *= 0.82; this.vx *= 0.82; this.vz *= 0.82;
        if (this.driver === 'player' && air > 0.6) this.game.onStunt?.('air', { air, boat: this });
      }
    } else {
      // floating: buoyancy pulls the hull toward the surface like a spring, the water damps it,
      // so it heaves and settles instead of being glued to the waves. A planing hull rides a
      // little higher; a fast hull meeting a rising crest leaves the water.
      const rise = (surf - (this.lastSurf ?? surf)) / dt;
      const plane = clamp(vf / S.max, 0, 1);
      const lift = 0.12 * plane * plane;
      this.vy += (38 * (surf + lift - this.y) - 7 * this.vy) * dt;
      this.y += this.vy * dt;
      if (rise > 1.6 && Math.abs(vf) > 16 && this.type !== 'fanboat') { this.vy = rise * 1.4; this.air = 0.001; }
      // pitch: the swell under bow and stern; the bow climbs while getting onto the plane
      // (the "hump", strongest around a quarter of top speed) then levels off; easing off at
      // speed drops the bow
      const L = S.L * 0.45, B = S.W * 0.45;
      const hb = swell(this.x + fx * L, this.z + fz * L, t, this.marsh), hs = swell(this.x - fx * L, this.z - fz * L, t, this.marsh);
      const hump = Math.max(0, thr) * Math.exp(-(((plane - 0.25) / 0.17) ** 2));
      const settle = thr <= 0 && plane > 0.3 ? 0.05 * plane : 0;
      const wantP = -Math.atan2(hb - hs, 2 * L) - 0.17 * hump - 0.035 * plane + settle;
      this.pitchV += (30 * (wantP - this.pitch) - 6 * this.pitchV) * dt;
      this.pitch += this.pitchV * dt;
      // roll: a planing hull banks INTO the turn (a jet ski hardest), plus the swell side to side
      const hl = swell(this.x - rx * B, this.z - rz * B, t, this.marsh), hr = swell(this.x + rx * B, this.z + rz * B, t, this.marsh);
      const bank = clamp(-this.yawRate * Math.abs(vf) * 0.022, -0.35, 0.35) * (this.type === 'jetski' ? 1.3 : this.type === 'fanboat' ? 0.4 : 1);
      const wantR = bank + Math.atan2(hl - hr, 2 * B) * 0.8; // water higher on the right lifts that side: tips left
      this.rollV += (26 * (wantR - this.roll) - 5 * this.rollV) * dt;
      this.roll += this.rollV * dt;
    }
    this.lastSurf = surf;
    // what the rider feels: surge (speeding up / slowing down) and the sideways pull in a turn
    const k = Math.min(1, dt * 6);
    this.acc += (((vf - (this.lastVf ?? vf)) / Math.max(dt, 1e-3)) - this.acc) * k;
    this.lat += (this.yawRate * vf - this.lat) * k;
    this.lastVf = vf;
    this.fanA += dt * (this.driver ? 10 + Math.abs(thr) * 40 : 0);

    if (this.health <= 0 && !this.dead) {
      this.burning += dt;
      if (this.burning > 4) this.game.explode?.(this);
    }
  }

  /** The ramp under the hull, if we are running up it: { R, u (0 at the water, 1 at the lip), h }. */
  rampUnder() {
    for (const R of RAMPS) {
      const dx = this.x - R.x, dz = this.z - R.z;
      if (dx * dx + dz * dz > (R.len + 4) ** 2) continue;
      const fx = Math.sin(R.yaw), fz = Math.cos(R.yaw);
      const along = dx * fx + dz * fz + R.len / 2, side = dx * fz - dz * fx;
      if (Math.abs(side) > R.w / 2 + 0.2 || along < 0 || along > R.len) continue;
      const vAlong = this.vx * fx + this.vz * fz;
      if (vAlong < 4 && !this.onRamp) continue; // drifting into it sideways: just bump
      const u = along / R.len;
      if (this.y > SEA_Y + R.h * u + 0.6) continue; // flying over it
      return { R, u, h: R.h };
    }
    return null;
  }

  damage(n) {
    if (this.dead) return;
    if (this.driver === 'player') n *= 0.6;
    this.health = Math.max(0, this.health - n);
  }

  sync(t) {
    const g = this.group;
    g.position.set(this.x, this.y, this.z);
    g.rotation.set(0, this.yaw, 0);
    this.model.body.rotation.set(this.pitch, 0, this.roll, 'YXZ');
    const M = this.model;
    if (M.fan) {
      M.fan.rotation.z = this.fanA;
      M.blur.material.opacity = clamp((this.driver ? 0.1 : 0) + Math.abs(this.ctl.throttle) * 0.2, 0, 0.3);
      M.rudders.rotation.y = -this.ctl.steer * 0.5;
    }
    const night = this.game?.night ?? 0;
    M.nav.color.setScalar(this.driver && this.health > 0 ? 0.6 + night * 4 : 0.3);
  }
}
