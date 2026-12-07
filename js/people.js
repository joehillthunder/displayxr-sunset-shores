// People: one procedural, jointed figure used for the player and for pedestrians.
//
// Pedestrians walk the sidewalk loop around their block, scatter when a car comes at them fast,
// and get knocked over (then back up, unhurt, and run) if one hits them: no blood, no weapons.
// The pool is kept around the player and recycled, so the city always feels busy.

import * as THREE from 'three';
import { clamp, rng, angleDiff } from './util.js';
import { ROADS, HALF_ROAD, N, SLAB_H, blockKind } from './city.js';

const SKIN = [0xf1c27d, 0xe0ac69, 0xc68642, 0x8d5524, 0xffdbac, 0x6b4226];
const HAIR = [0x1a1110, 0x3b2314, 0x6a4e2e, 0xc9a96b, 0x8c3b1f, 0xe8e2d6];
const TOPS = [0xffffff, 0xff6b6b, 0x4ecdc4, 0xffe66d, 0x1a535c, 0xf7a072, 0x9b5de5, 0x00bbf9, 0xf15bb5, 0x2b2d42, 0x06d6a0, 0xef476f];
const BOTTOMS = [0x2b2d42, 0x3d5a80, 0xe0e0e0, 0x8d99ae, 0x5c4033, 0x1d3557, 0xf4f1de];

const MATS = new Map();
function mat(hex, rough = 0.75) {
  const k = hex + ':' + rough;
  if (!MATS.has(k)) MATS.set(k, new THREE.MeshStandardMaterial({ color: hex, roughness: rough }));
  return MATS.get(k);
}

const G = {};
function geos() {
  if (G.torso) return G;
  G.torso = new THREE.CapsuleGeometry(0.19, 0.38, 4, 10).scale(1.1, 1, 0.7);
  G.hips = new THREE.CapsuleGeometry(0.17, 0.12, 4, 10).scale(1.1, 1, 0.75);
  G.head = new THREE.SphereGeometry(0.115, 14, 12).scale(1, 1.12, 1.05);
  G.hair = new THREE.SphereGeometry(0.122, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.55).scale(1.02, 1.1, 1.08);
  G.limb = new THREE.CapsuleGeometry(0.055, 0.32, 4, 8).translate(0, -0.21, 0);
  G.leg = new THREE.CapsuleGeometry(0.075, 0.4, 4, 8).translate(0, -0.25, 0);
  G.shin = new THREE.CapsuleGeometry(0.065, 0.38, 4, 8).translate(0, -0.23, 0);
  G.shoe = new THREE.BoxGeometry(0.11, 0.07, 0.24).translate(0, -0.03, 0.05);
  G.eye = new THREE.SphereGeometry(0.014, 6, 4);
  return G;
}

export function randomLook(r = Math.random) {
  const pick = (a) => a[Math.floor(r() * a.length)];
  return { skin: pick(SKIN), hair: pick(HAIR), top: pick(TOPS), bottom: pick(BOTTOMS), shoes: pick([0xffffff, 0x222222, 0x8b5a2b, 0xff6b6b]), h: 0.92 + r() * 0.16, longHair: r() < 0.4 };
}

/** A jointed figure: root at the feet, hips → torso → head, arms and two-part legs. */
export function buildPerson(look) {
  const g = geos();
  const root = new THREE.Group();
  const pose = new THREE.Group(); // tilted as a whole when knocked down
  root.add(pose);
  pose.scale.setScalar(look.h);
  const hips = new THREE.Group(); hips.position.y = 0.95; pose.add(hips);
  const add = (geo, m, parent, x = 0, y = 0, z = 0) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = true; parent.add(o); return o; };
  add(g.hips, mat(look.bottom), hips, 0, 0.02, 0);
  const chest = new THREE.Group(); chest.position.y = 0.12; hips.add(chest);
  add(g.torso, mat(look.top), chest, 0, 0.26, 0);
  const head = new THREE.Group(); head.position.y = 0.62; chest.add(head);
  add(g.head, mat(look.skin, 0.6), head, 0, 0.1, 0);
  add(g.hair, mat(look.hair, 0.9), head, 0, 0.13, -0.01);
  if (look.longHair) add(new THREE.BoxGeometry(0.2, 0.24, 0.07), mat(look.hair, 0.9), head, 0, 0.0, -0.1);
  for (const s of [-1, 1]) add(g.eye, mat(0x111111, 0.3), head, s * 0.04, 0.12, 0.105);
  const limbs = {};
  for (const [s, name] of [[1, 'L'], [-1, 'R']]) {
    const sh = new THREE.Group(); sh.position.set(s * 0.25, 0.5, 0); chest.add(sh);
    add(g.limb, mat(look.top), sh);
    const el = new THREE.Group(); el.position.y = -0.4; sh.add(el);
    add(g.limb, mat(look.skin, 0.6), el, 0, 0.02, 0);
    const hp = new THREE.Group(); hp.position.set(s * 0.1, 0, 0); hips.add(hp);
    add(g.leg, mat(look.bottom), hp);
    const kn = new THREE.Group(); kn.position.y = -0.48; hp.add(kn);
    add(g.shin, mat(look.bottom), kn);
    add(g.shoe, mat(look.shoes, 0.5), kn, 0, -0.46, 0);
    limbs['arm' + name] = sh; limbs['elbow' + name] = el; limbs['hip' + name] = hp; limbs['knee' + name] = kn;
  }
  return { root, pose, hips, chest, head, limbs };
}

export class Person {
  constructor(look, { x = 0, z = 0, yaw = 0 } = {}) {
    this.look = look;
    this.model = buildPerson(look);
    this.group = this.model.root;
    this.x = x; this.z = z; this.y = SLAB_H; this.yaw = yaw;
    this.vx = 0; this.vz = 0; this.vy = 0;
    this.phase = Math.random() * 6;
    this.down = 0; // seconds left lying down
    this.spin = 0;
    this.grounded = true;
    this.radius = 0.35;
  }

  /** Walk/run cycle from horizontal speed; a tumble when knocked down. */
  animate(dt) {
    const sp = Math.hypot(this.vx, this.vz);
    const L = this.model.limbs;
    const P = this.model.pose;
    if (this.down > 0) {
      P.rotation.x += (-Math.PI / 2 - P.rotation.x) * Math.min(1, dt * 6);
      P.position.y = 0.15;
      for (const k of ['armL', 'armR']) L[k].rotation.x = -2.6;
      return;
    }
    P.rotation.x *= Math.exp(-dt * 6);
    P.position.y = 0;
    this.phase += dt * (sp < 0.2 ? 0 : 3.2 + sp * 1.25);
    const a = clamp(sp / 3, 0, 1) * (sp > 4 ? 0.95 : 0.6);
    const s = Math.sin(this.phase);
    L.hipL.rotation.x = s * a; L.hipR.rotation.x = -s * a;
    L.kneeL.rotation.x = Math.max(0, -Math.cos(this.phase)) * a * 1.4;
    L.kneeR.rotation.x = Math.max(0, Math.cos(this.phase)) * a * 1.4;
    L.armL.rotation.x = -s * a * 0.9; L.armR.rotation.x = s * a * 0.9;
    L.elbowL.rotation.x = L.elbowR.rotation.x = -0.3 - a * 0.6;
    if (!this.grounded) { L.hipL.rotation.x = -0.6; L.kneeL.rotation.x = 1.1; L.armL.rotation.x = L.armR.rotation.x = -2.4; }
    this.model.hips.position.y = 0.95 + Math.abs(Math.cos(this.phase)) * 0.04 * a;
    this.model.chest.rotation.x = sp > 4 ? 0.2 : 0.03;
  }

  sync() {
    this.group.position.set(this.x, this.y, this.z);
    this.group.rotation.y = this.yaw;
  }
}

// ── pedestrians ─────────────────────────────────────────────────────────────────────────────
const MAX_PEDS = 34;

export class Pedestrians {
  constructor(game) {
    this.game = game;
    this.list = [];
    this.r = rng(1234);
  }

  /** A sidewalk loop for block (i, j): the rectangle 2 m in from the curb. */
  static loop(i, j) {
    const x0 = ROADS[i] + HALF_ROAD + 1.6, x1 = ROADS[i + 1] - HALF_ROAD - 1.6;
    const z0 = ROADS[j] + HALF_ROAD + 1.6, z1 = ROADS[j + 1] - HALF_ROAD - 1.6;
    return { x0, x1, z0, z1, len: 2 * (x1 - x0) + 2 * (z1 - z0) };
  }

  static along(L, s) {
    const w = L.x1 - L.x0, d = L.z1 - L.z0;
    s = ((s % L.len) + L.len) % L.len;
    if (s < w) return [L.x0 + s, L.z0];
    s -= w; if (s < d) return [L.x1, L.z0 + s];
    s -= d; if (s < w) return [L.x1 - s, L.z1];
    s -= w; return [L.x0, L.z1 - s];
  }

  spawn(px, pz) {
    const r = this.r;
    for (let tries = 0; tries < 8; tries++) {
      const i = Math.floor(r() * (N - 1)), j = Math.floor(r() * (N - 1));
      const k = blockKind(i, j);
      if (k === 'docks') continue;
      const L = Pedestrians.loop(i, j);
      const s = r() * L.len;
      const [x, z] = Pedestrians.along(L, s);
      const d = Math.hypot(x - px, z - pz);
      if (d < 35 || d > 120) continue;
      const p = new Person(randomLook(r), { x, z });
      p.loop = L; p.s = s; p.dir = r() < 0.5 ? 1 : -1; p.walk = 1.1 + r() * 0.6;
      p.flee = 0;
      p.pause = 0;
      this.game.scene.add(p.group);
      this.list.push(p);
      return p;
    }
    return null;
  }

  /** A driver pulled out of a car: stands by the door and runs off. */
  addLoose(x, z, look) {
    const p = new Person(look || randomLook(), { x, z });
    p.loop = null; p.flee = 6; p.walk = 1.3; p.dir = 1;
    this.game.scene.add(p.group);
    this.list.push(p);
    return p;
  }

  update(dt, focus) {
    const g = this.game;
    while (this.list.length < MAX_PEDS && g.quality !== 'low') { if (!this.spawn(focus.x, focus.z)) break; }
    for (let k = this.list.length - 1; k >= 0; k--) {
      const p = this.list[k];
      const d = Math.hypot(p.x - focus.x, p.z - focus.z);
      if (d > 150) { g.scene.remove(p.group); this.list.splice(k, 1); continue; }
      this.step(p, dt);
      p.animate(dt);
      p.sync();
    }
  }

  step(p, dt) {
    const g = this.game, city = g.city;
    if (p.down > 0) {
      p.down -= dt;
      // tumbling flight
      p.vy -= 18 * dt;
      p.x += p.vx * dt; p.z += p.vz * dt; p.y += p.vy * dt;
      const gy = city.groundAt(p.x, p.z);
      if (p.y < gy) { p.y = gy; p.vy = 0; p.vx *= 0.8; p.vz *= 0.8; }
      if (p.down <= 0) { p.flee = 5; p.vx = p.vz = 0; }
      return;
    }
    // danger check: a fast car heading at me
    for (const v of g.vehicles) {
      if (v.kind !== 'car') continue;
      const dx = p.x - v.x, dz = p.z - v.z;
      const d = Math.hypot(dx, dz);
      if (d < 3.0 + v.radius && v.speed > 3 && v.y < 1.5) { this.knock(p, v); return; }
      if (d < 12 && v.speed > 7 && (dx * v.vx + dz * v.vz) / (d * v.speed) > 0.75) {
        p.flee = 3;
        p.fleeX = dx / d - v.vz / v.speed; p.fleeZ = dz / d + v.vx / v.speed;
      }
    }
    let tx, tz, speed;
    if (p.flee > 0) {
      p.flee -= dt;
      if (p.fleeX === undefined) { p.fleeX = Math.random() - 0.5; p.fleeZ = Math.random() - 0.5; }
      const l = Math.hypot(p.fleeX, p.fleeZ) || 1;
      tx = p.x + (p.fleeX / l) * 5; tz = p.z + (p.fleeZ / l) * 5;
      speed = 5.5;
      if (p.flee <= 0 && p.loop) p.s = this.nearestS(p.loop, p.x, p.z);
    } else if (p.loop) {
      p.s += p.dir * p.walk * dt;
      [tx, tz] = Pedestrians.along(p.loop, p.s + p.dir * 1.5);
      speed = p.walk;
    } else { tx = p.x; tz = p.z; speed = 0; }
    const dx = tx - p.x, dz = tz - p.z;
    const l = Math.hypot(dx, dz);
    if (l > 0.05) {
      const k = Math.min(speed, l / dt);
      p.vx = (dx / l) * k; p.vz = (dz / l) * k;
      const want = Math.atan2(dx, dz);
      p.yaw += angleDiff(p.yaw, want) * Math.min(1, dt * 8);
    } else { p.vx = p.vz = 0; }
    p.x += p.vx * dt; p.z += p.vz * dt;
    const res = city.collideCircle(p.x, p.z, 0.35, p.y + 0.2);
    if (res) { p.x = res.x; p.z = res.z; }
    p.y += (city.groundAt(p.x, p.z) - p.y) * Math.min(1, dt * 15);
  }

  nearestS(L, x, z) {
    let best = 0, bd = 1e9;
    for (let s = 0; s < L.len; s += 2) {
      const [ax, az] = Pedestrians.along(L, s);
      const d = (ax - x) ** 2 + (az - z) ** 2;
      if (d < bd) { bd = d; best = s; }
    }
    return best;
  }

  knock(p, v) {
    p.down = 4.5;
    p.vx = v.vx * 0.7 + (Math.random() - 0.5) * 2;
    p.vz = v.vz * 0.7 + (Math.random() - 0.5) * 2;
    p.vy = 3 + v.speed * 0.18;
    p.yaw = Math.atan2(-v.vx, -v.vz);
    this.game.onPedHit?.(p, v);
  }
}
