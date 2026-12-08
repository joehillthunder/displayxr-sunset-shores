// Wildlife: alligators and flamingos in Saltgrass Marsh, pelicans cruising the beach (and diving
// for fish), gulls wheeling over the pier, and camera drones hovering over the beach crowd.
//
// Every species is a few InstancedMeshes (a body, plus wings, tails or rotors that move on their
// own), so the whole menagerie costs about a dozen draw calls. Bodies are merged primitives with
// vertex colours; no model files. Counts scale with the quality tier.
//
// Booth-safe: a gator that catches you gives a cartoon chomp, knocks you over and you get up;
// it bumps boats around but never hurts anyone.

import * as THREE from 'three';
import { clamp, angleDiff } from './util.js';
import { MARSH, inMarsh, marshR, SEA_Y, EDGE, PIER, SHORE_X } from './city.js';

// ── geometry helpers ────────────────────────────────────────────────────────────────────────
/** Merge [geometry, colour] pairs into one geometry with a vertex colour attribute. */
function painted(parts) {
  const geos = parts.map(([g, hex]) => {
    const n = g.index ? g.toNonIndexed() : g;
    const c = new THREE.Color(hex);
    const col = new Float32Array(n.attributes.position.count * 3);
    for (let i = 0; i < col.length; i += 3) { col[i] = c.r; col[i + 1] = c.g; col[i + 2] = c.b; }
    n.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return n;
  });
  let count = 0;
  for (const g of geos) count += g.attributes.position.count;
  const out = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'color']) {
    const arr = new Float32Array(count * 3);
    let o = 0;
    for (const g of geos) { arr.set(g.attributes[name].array, o); o += g.attributes[name].array.length; }
    out.setAttribute(name, new THREE.BufferAttribute(arr, 3));
  }
  return out;
}

const MAT = () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75 });

function im(scene, geo, n, mat = MAT(), shadow = true) {
  const m = new THREE.InstancedMesh(geo, mat, Math.max(1, n));
  m.count = n;
  m.castShadow = shadow;
  m.frustumCulled = false;
  scene.add(m);
  return m;
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1);
const _l = new THREE.Matrix4();
/** Set instance i to a world transform (x, y, z, yaw, pitch, roll), optionally times a local one. */
function place(mesh, i, x, y, z, yaw, pitch = 0, roll = 0, local = null, scale = 1) {
  _m.compose(_p.set(x, y, z), _q.setFromEuler(_e.set(pitch, yaw, roll, 'YXZ')), _s.setScalar(scale));
  if (local) _m.multiply(local);
  mesh.setMatrixAt(i, _m);
}

// ── models ──────────────────────────────────────────────────────────────────────────────────
function gatorBody() {
  const G = 0x3c4a2a, D = 0x2a3320, B = 0xc9c08a, W = 0xfaf6e8;
  const parts = [
    [new THREE.SphereGeometry(1, 16, 10).scale(0.32, 0.18, 0.85), G],
    [new THREE.SphereGeometry(1, 12, 8).scale(0.3, 0.1, 0.8).translate(0, -0.06, 0), B],
    [new THREE.BoxGeometry(0.34, 0.14, 0.75).translate(0, 0.0, 1.05), G], // snout
    [new THREE.SphereGeometry(0.07, 8, 6).translate(0.1, 0.11, 0.78), D], [new THREE.SphereGeometry(0.07, 8, 6).translate(-0.1, 0.11, 0.78), D], // eyes
    [new THREE.SphereGeometry(0.035, 6, 4).translate(0.11, 0.15, 0.82), 0xe8d24a], [new THREE.SphereGeometry(0.035, 6, 4).translate(-0.11, 0.15, 0.82), 0xe8d24a],
    [new THREE.BoxGeometry(0.36, 0.03, 0.7).translate(0, -0.06, 1.05), W], // a cartoon toothy grin
  ];
  // scutes along the back
  for (let k = 0; k < 6; k++) parts.push([new THREE.BoxGeometry(0.2, 0.06, 0.1).translate(0, 0.17, 0.5 - k * 0.2), D]);
  for (const [x, z] of [[0.3, 0.45], [-0.3, 0.45], [0.3, -0.45], [-0.3, -0.45]]) parts.push([new THREE.BoxGeometry(0.12, 0.16, 0.2).translate(x, -0.1, z), G]);
  return painted(parts);
}
function gatorTail() {
  return painted([[new THREE.ConeGeometry(0.22, 1.5, 8).rotateX(-Math.PI / 2).scale(1, 0.6, 1).translate(0, 0, -0.75), 0x3c4a2a]]);
}
function flamingo() {
  const P = 0xff8fb1, H = 0xff6f9c;
  const neck = new THREE.CatmullRomCurve3([new THREE.Vector3(0, 0.95, 0.22), new THREE.Vector3(0, 1.2, 0.3), new THREE.Vector3(0, 1.35, 0.12), new THREE.Vector3(0, 1.55, 0.2), new THREE.Vector3(0, 1.62, 0.32)]);
  return painted([
    [new THREE.SphereGeometry(1, 14, 10).scale(0.2, 0.17, 0.32).translate(0, 0.92, 0), P],
    [new THREE.ConeGeometry(0.1, 0.28, 8).rotateX(-Math.PI / 2 - 0.4).translate(0, 0.95, -0.34), H], // tail feathers
    [new THREE.TubeGeometry(neck, 12, 0.035, 6), P],
    [new THREE.SphereGeometry(0.07, 10, 8).translate(0, 1.63, 0.34), P],
    [new THREE.ConeGeometry(0.035, 0.15, 6).rotateX(Math.PI / 2 + 0.9).translate(0, 1.58, 0.44), 0x222222],
    [new THREE.CylinderGeometry(0.014, 0.014, 0.82, 5).translate(0.05, 0.41, 0), H],
    [new THREE.CylinderGeometry(0.014, 0.014, 0.42, 5).rotateX(1.3).translate(-0.05, 0.72, 0.12), H], // the tucked leg
  ]);
}
function birdBody(kind) {
  if (kind === 'pelican') {
    return painted([
      [new THREE.SphereGeometry(1, 14, 10).scale(0.26, 0.24, 0.6), 0xd9d6cc],
      [new THREE.SphereGeometry(0.15, 10, 8).translate(0, 0.12, 0.55), 0xf2efe6],
      [new THREE.ConeGeometry(0.07, 0.7, 8).rotateX(Math.PI / 2).scale(1, 1.6, 1).translate(0, 0.04, 0.95), 0xf4a63a],
      [new THREE.ConeGeometry(0.12, 0.3, 8).rotateX(-Math.PI / 2).translate(0, 0, -0.65), 0x8d8a83],
    ]);
  }
  return painted([
    [new THREE.SphereGeometry(1, 12, 8).scale(0.1, 0.09, 0.24), 0xf7f7f2],
    [new THREE.SphereGeometry(0.075, 8, 6).translate(0, 0.05, 0.22), 0xf7f7f2],
    [new THREE.ConeGeometry(0.02, 0.09, 6).rotateX(Math.PI / 2).translate(0, 0.04, 0.32), 0xffc845],
    [new THREE.ConeGeometry(0.06, 0.14, 6).rotateX(-Math.PI / 2).translate(0, 0, -0.28), 0x9aa0a6],
  ]);
}
function wing(span, chord, tip, side) {
  // root at the origin, out along +x (right) or -x (left); the tip is darker
  const g = painted([
    [new THREE.BoxGeometry(span * 0.7, 0.025, chord).translate(side * span * 0.35, 0, 0), 0xf2f0ea],
    [new THREE.BoxGeometry(span * 0.3, 0.022, chord * 0.75).translate(side * span * 0.85, 0, -chord * 0.1), tip],
  ]);
  return g;
}
function droneBody() {
  return painted([
    [new THREE.BoxGeometry(0.34, 0.1, 0.34), 0x1d2026],
    [new THREE.SphereGeometry(0.06, 8, 6).translate(0, -0.08, 0.12), 0x111111],
    ...[[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([a, b]) => [new THREE.BoxGeometry(0.36, 0.03, 0.04).rotateY(Math.atan2(a, b) + Math.PI / 2).translate(a * 0.13, 0.02, b * 0.13), 0x2a2d35]),
    [new THREE.SphereGeometry(0.025, 6, 4).translate(0.12, 0, 0.17), 0xff2020], [new THREE.SphereGeometry(0.025, 6, 4).translate(-0.12, 0, 0.17), 0x20ff40],
  ]);
}

// ── the menagerie ───────────────────────────────────────────────────────────────────────────
const COUNTS = {
  ultra: { gators: 5, flamingos: 12, pelicans: 5, gulls: 14, drones: 3 },
  high: { gators: 5, flamingos: 10, pelicans: 5, gulls: 12, drones: 3 },
  medium: { gators: 4, flamingos: 8, pelicans: 3, gulls: 8, drones: 2 },
  low: { gators: 3, flamingos: 5, pelicans: 2, gulls: 4, drones: 1 },
};

export class Wildlife {
  constructor(game) {
    this.game = game;
    const S = game.scene;
    const C = COUNTS[game.quality] || COUNTS.high;
    const r = () => Math.random();
    // gators: some bask on the banks, some cruise the lagoon with just eyes and snout showing
    this.gators = Array.from({ length: C.gators }, (_, i) => {
      const a = (i / C.gators) * Math.PI * 2 + 0.4, onBank = i % 2 === 0;
      const R = marshR(a) + (onBank ? 1.4 : -6);
      return { x: MARSH.x + Math.cos(a) * R, z: MARSH.z + Math.sin(a) * R, yaw: a + Math.PI / 2, state: onBank ? 'bask' : 'swim', t: r() * 5, tail: r() * 6, cool: 0, s: 0.9 + r() * 0.4, y: 0 };
    });
    this.gBody = im(S, gatorBody(), C.gators);
    this.gTail = im(S, gatorTail(), C.gators);
    // flamingos wade in the shallows on the south side, away from the dock
    this.flamingos = Array.from({ length: C.flamingos }, (_, i) => {
      const a = -Math.PI / 2 + (i / C.flamingos - 0.5) * 1.6, R = marshR(a) - 2.5 - r() * 2;
      return { x: MARSH.x + Math.cos(a) * R, z: MARSH.z + Math.sin(a) * R, yaw: r() * 6.28, t: r() * 10, hx: 0, hz: 0, fly: 0, vy: 0, y: MARSH.y - 0.25 };
    });
    for (const f of this.flamingos) { f.hx = f.x; f.hz = f.z; }
    this.fBody = im(S, flamingo(), C.flamingos);
    // pelicans patrol the beach in a loose line; gulls circle over the pier
    this.pelicans = Array.from({ length: C.pelicans }, (_, i) => ({ k: i, z: -200 + i * 6, dir: 1, x: SHORE_X + 30 + i * 3, y: 12 + i * 0.6, dive: 0, flap: r() * 6 }));
    this.gulls = Array.from({ length: C.gulls }, () => ({ cx: PIER.x0 + 40 + r() * 140, cz: (r() - 0.5) * 50, R: 8 + r() * 16, a: r() * 6.28, sp: 0.4 + r() * 0.4, y: 9 + r() * 12, flap: r() * 6 }));
    this.pBody = im(S, birdBody('pelican'), C.pelicans);
    this.pWingL = im(S, wing(1.4, 0.4, 0x2b2b2b, -1), C.pelicans);
    this.pWingR = im(S, wing(1.4, 0.4, 0x2b2b2b, 1), C.pelicans);
    this.gBodyM = im(S, birdBody('gull'), C.gulls, MAT(), false);
    this.gWingL = im(S, wing(0.55, 0.16, 0x333333, -1), C.gulls, MAT(), false);
    this.gWingR = im(S, wing(0.55, 0.16, 0x333333, 1), C.gulls, MAT(), false);
    // camera drones over the beach: they drift, and one tails you when you're nearby
    this.drones = Array.from({ length: C.drones }, (_, i) => ({ x: EDGE + 18, z: -120 + i * 110, y: 8, hx: EDGE + 16 + i * 4, hz: -120 + i * 110, t: r() * 10, follow: false }));
    this.dBody = im(S, droneBody(), C.drones, MAT(), true);
    this.dRotor = im(S, new THREE.CircleGeometry(0.11, 12).rotateX(-Math.PI / 2), C.drones * 4,
      new THREE.MeshBasicMaterial({ color: 0x222222, transparent: true, opacity: 0.45, depthWrite: false, side: THREE.DoubleSide }), false);
  }

  update(dt) {
    const g = this.game, t = g.time;
    const pl = g.player, pt = pl.target();
    const per = pl.person;
    this.updateGators(dt, t, pl, pt, per);
    this.updateFlamingos(dt, t, pt);
    this.updateBirds(dt, t, pt);
    this.updateDrones(dt, t, pt);
    for (const m of [this.gBody, this.gTail, this.fBody, this.pBody, this.pWingL, this.pWingR, this.gBodyM, this.gWingL, this.gWingR, this.dBody, this.dRotor]) m.instanceMatrix.needsUpdate = true;
  }

  updateGators(dt, t, pl, pt, per) {
    const g = this.game;
    const tailL = new THREE.Matrix4();
    this.gators.forEach((a, i) => {
      a.t += dt; a.cool -= dt;
      const d = Math.hypot(pt.x - a.x, pt.z - a.z);
      const footy = pl.mode === 'foot';
      if (a.state === 'bask') {
        // somebody close: slide into the water
        if (d < 12 && a.t > 2) { a.state = 'slide'; a.t = 0; a.yaw = Math.atan2(MARSH.x - a.x, MARSH.z - a.z); }
      } else if (a.state === 'slide') {
        a.x += Math.sin(a.yaw) * 2.6 * dt; a.z += Math.cos(a.yaw) * 2.6 * dt;
        if (inMarsh(a.x, a.z) && Math.hypot(a.x - MARSH.x, a.z - MARSH.z) < marshR(Math.atan2(a.z - MARSH.z, a.x - MARSH.x)) - 2.5) { a.state = 'swim'; a.t = 0; g.fx?.splash(a.x, MARSH.y, a.z); }
      } else if (a.state === 'swim') {
        // cruise: a lazy loop round the lagoon, turning toward anyone swimming or riding nearby
        const ang = Math.atan2(a.z - MARSH.z, a.x - MARSH.x) + 0.3;
        let want = Math.atan2(MARSH.x + Math.cos(ang) * 14 - a.x, MARSH.z + Math.sin(ang) * 14 - a.z);
        const curious = d < 14 && (per.swimming || pl.mode === 'boat');
        if (curious) want = Math.atan2(pt.x - a.x, pt.z - a.z);
        a.yaw += angleDiff(a.yaw, want) * Math.min(1, dt * 1.2);
        const sp = curious ? 2.2 : 0.9;
        const nx = a.x + Math.sin(a.yaw) * sp * dt, nz = a.z + Math.cos(a.yaw) * sp * dt;
        if (g.city.waterAt(nx, nz, 0.5) !== null) { a.x = nx; a.z = nz; } else a.yaw += 1.5 * dt;
        if (a.t > 40 && d > 30 && Math.random() < dt * 0.05) { a.state = 'haulout'; a.t = 0; }
      }
      if (a.state === 'haulout') {
        // swim back to a bank and bask again
        const ang = Math.atan2(a.z - MARSH.z, a.x - MARSH.x);
        const R = marshR(ang) + 1.4;
        const tx = MARSH.x + Math.cos(ang) * R, tz = MARSH.z + Math.sin(ang) * R;
        a.yaw += angleDiff(a.yaw, Math.atan2(tx - a.x, tz - a.z)) * Math.min(1, dt * 2);
        a.x += Math.sin(a.yaw) * 1.4 * dt; a.z += Math.cos(a.yaw) * 1.4 * dt;
        if (Math.hypot(tx - a.x, tz - a.z) < 0.8 || a.t > 25) { a.state = 'bask'; a.t = 0; }
      }
      // contact: a chomp for people, a shove for boats (cartoon, nobody gets hurt)
      if (a.cool <= 0 && a.state !== 'bask') {
        if ((footy && d < 1.7 && Math.abs((pt.y || 0) - a.y) < 2.2)) {
          a.cool = 6;
          per.down = 2.2; per.vx = Math.sin(a.yaw) * 5; per.vz = Math.cos(a.yaw) * 5; per.vy = 4;
          g.hud.toast('🐊 CHOMP! (just a love bite)', 'warn');
          g.audio?.crash(6); g.fx?.splash(pt.x, MARSH.y, pt.z);
          g.onEvent?.('gator', {});
        } else if (pl.mode === 'boat' && d < 2.8) {
          a.cool = 4;
          const v = pl.vehicle;
          v.vx += Math.sin(a.yaw) * 6; v.vz += Math.cos(a.yaw) * 6; v.yawRate += (Math.random() - 0.5) * 2.5;
          g.fx?.splash(a.x, MARSH.y, a.z); g.audio?.thud?.();
          g.hud.toast('🐊 Gator bump!', 'warn');
        }
      }
      // height: sunk to the eyes in the water, on the mud on the bank
      const wet = a.state === 'swim' || a.state === 'haulout' || (a.state === 'slide' && inMarsh(a.x, a.z));
      a.y += ((wet ? MARSH.y - 0.14 : g.city.groundAt(a.x, a.z) + 0.16) - a.y) * Math.min(1, dt * 4);
      a.tail += dt * (a.state === 'bask' ? 0.4 : a.state === 'slide' ? 6 : 3);
      const sway = Math.sin(a.tail) * (a.state === 'bask' ? 0.08 : 0.45);
      place(this.gBody, i, a.x, a.y, a.z, a.yaw, 0, Math.sin(a.tail * 0.5) * 0.04, null, a.s);
      tailL.makeRotationY(sway).setPosition(0, 0, -0.8);
      place(this.gTail, i, a.x, a.y, a.z, a.yaw, 0, 0, tailL, a.s);
    });
  }

  updateFlamingos(dt, t, pt) {
    const g = this.game;
    this.flamingos.forEach((f, i) => {
      f.t += dt;
      const d = Math.hypot(pt.x - f.x, pt.z - f.z);
      if (f.fly > 0) {
        // startled: flap up, circle, and land back at home a while later
        f.fly -= dt;
        f.y = Math.min(f.y + dt * 3, MARSH.y + 7 + Math.sin(i) * 2);
        const a = f.t * 0.5 + i;
        f.x += (MARSH.x + Math.cos(a) * 16 - f.x) * dt * 0.8; f.z += (MARSH.z + Math.sin(a) * 16 - f.z) * dt * 0.8;
        f.yaw = a + Math.PI / 2;
        if (f.fly <= 0) f.land = 1;
      } else if (f.land) {
        f.x += (f.hx - f.x) * dt * 0.8; f.z += (f.hz - f.z) * dt * 0.8;
        f.y += (MARSH.y - 0.25 - f.y) * dt * 1.2;
        if (Math.abs(f.y - (MARSH.y - 0.25)) < 0.05) f.land = 0;
      } else {
        if (d < 9 && f.t > 3) { f.fly = 10 + Math.random() * 6; f.t = 0; g.audio?.blip?.(1500 + Math.random() * 300, 0.06, 0.02); return; }
        // wade slowly, dip the head now and then
        f.yaw += Math.sin(f.t * 0.3 + i) * dt * 0.3;
        f.x = f.hx + Math.sin(f.t * 0.11 + i) * 1.4; f.z = f.hz + Math.cos(f.t * 0.09 + i) * 1.4;
      }
      const dip = f.fly > 0 || f.land ? 0 : Math.max(0, Math.sin(f.t * 0.4 + i * 2)) * 0.5;
      place(this.fBody, i, f.x, f.y, f.z, f.yaw, dip, 0);
    });
  }

  updateBirds(dt, t, pt) {
    const g = this.game;
    const wl = new THREE.Matrix4();
    // pelicans: a slow line up and down the coast; now and then one folds and plunges for a fish
    this.pelicans.forEach((b, i) => {
      b.z += b.dir * 7 * dt;
      if (b.z > 260) b.dir = -1; else if (b.z < -260) b.dir = 1;
      b.x = SHORE_X + 30 + Math.sin(t * 0.2 + i) * 8 + i * 3;
      let flapAmp = 0.25, pitch = 0;
      if (b.dive > 0) {
        b.dive -= dt;
        if (b.dive > 1.2) { b.y = Math.max(SEA_Y, b.y - dt * 16); pitch = 1.1; flapAmp = 0; if (b.y <= SEA_Y + 0.05 && !b.splashed) { b.splashed = true; g.fx?.splash(b.x, SEA_Y, b.z); } }
        else { b.y += dt * 9; pitch = -0.4; flapAmp = 0.7; }
      } else {
        b.y += (12 + Math.sin(t * 0.5 + i) * 1.5 - b.y) * dt;
        if (Math.random() < dt * 0.02) { b.dive = 2.4; b.splashed = false; }
      }
      b.flap += dt * (flapAmp > 0.3 ? 9 : 2.2);
      const f = Math.sin(b.flap) * flapAmp;
      const yaw = b.dir > 0 ? 0 : Math.PI;
      place(this.pBody, i, b.x, b.y, b.z, yaw, pitch);
      wl.makeRotationZ(-f).setPosition(0.18, 0.05, 0); place(this.pWingR, i, b.x, b.y, b.z, yaw, pitch, 0, wl);
      wl.makeRotationZ(f).setPosition(-0.18, 0.05, 0); place(this.pWingL, i, b.x, b.y, b.z, yaw, pitch, 0, wl);
    });
    // gulls: circles over the pier, banking into the turn
    this.gulls.forEach((b, i) => {
      b.a += b.sp * dt;
      const x = b.cx + Math.cos(b.a) * b.R, z = b.cz + Math.sin(b.a) * b.R, y = b.y + Math.sin(b.a * 2) * 1.2;
      const yaw = Math.atan2(-Math.sin(b.a), Math.cos(b.a));
      b.flap += dt * 7;
      const f = Math.sin(b.flap) * (Math.sin(b.a * 3) > 0.3 ? 0.55 : 0.08);
      place(this.gBodyM, i, x, y, z, yaw, 0, -0.35);
      wl.makeRotationZ(-f).setPosition(0.06, 0.02, 0); place(this.gWingR, i, x, y, z, yaw, 0, -0.35, wl);
      wl.makeRotationZ(f).setPosition(-0.06, 0.02, 0); place(this.gWingL, i, x, y, z, yaw, 0, -0.35, wl);
    });
    void pt;
  }

  updateDrones(dt, t, pt) {
    const rl = new THREE.Matrix4();
    // the nearest drone comes over to film you on the beach
    let near = -1, nd = 60;
    this.drones.forEach((d, i) => { const dd = Math.hypot(d.hx - pt.x, d.hz - pt.z); if (dd < nd && pt.x > EDGE - 10) { nd = dd; near = i; } });
    this.drones.forEach((d, i) => {
      d.t += dt;
      let tx = d.hx + Math.sin(d.t * 0.3 + i) * 6, tz = d.hz + Math.cos(d.t * 0.23 + i) * 6, ty = 7 + Math.sin(d.t * 0.7) * 0.8;
      if (i === near) { tx = pt.x + Math.sin(d.t * 0.4) * 5; tz = pt.z + 5; ty = (pt.y || 0) + 4.5; }
      d.x += (tx - d.x) * Math.min(1, dt * 0.9); d.z += (tz - d.z) * Math.min(1, dt * 0.9); d.y += (ty - d.y) * Math.min(1, dt * 1.2);
      const yaw = Math.atan2(pt.x - d.x, pt.z - d.z);
      const tilt = clamp((tx - d.x) * 0.03, -0.25, 0.25);
      place(this.dBody, i, d.x, d.y, d.z, yaw, tilt * 0.5, tilt);
      [[1, 1], [1, -1], [-1, 1], [-1, -1]].forEach(([a, b], k) => {
        rl.makeRotationY(t * 40).setPosition(a * 0.26, 0.06, b * 0.26);
        place(this.dRotor, i * 4 + k, d.x, d.y, d.z, yaw, tilt * 0.5, tilt, rl);
      });
    });
  }
}
