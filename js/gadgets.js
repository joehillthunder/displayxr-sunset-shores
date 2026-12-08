// Gadgets: five over-the-top toys, picked with 1–5 (or Tab / D-pad) and used with G (or pad B),
// from on foot, a car or a helicopter, aimed where the camera looks. They're cartoon chaos, not
// guns: nobody bleeds, knocked-over people get back up, and everything is built to throw light
// and debris toward the viewer on a 3D display.
//
//  1 Firework Launcher – rockets that climb on a spark trail and burst into coloured shells
//  2 Paint Blaster     – neon paintballs; cars they hit change colour, walls and roads get splats
//  3 Gravity Gun       – grab a car in a blue tractor beam, carry it, then throw it
//  4 Shock Pulse       – a ring of force that knocks people over and stalls every car nearby
//  5 Meteor Flare      – toss a red flare; seconds later a meteor streaks down onto it
//
// In demo mode (?auto) the hero shows each one off in turn during the chase.

import * as THREE from 'three';
import { clamp } from './util.js';
import { paintMaterial } from './vehicles.js';

export const GADGETS = [
  { id: 'fireworks', name: 'Firework Launcher', color: '#ffb000', cool: 0.35, icon: '🎆', tip: 'Shells burst over the street' },
  { id: 'paint', name: 'Paint Blaster', color: '#ff3ea5', cool: 0.16, icon: '🎨', tip: 'Splat a car a new colour' },
  { id: 'gravity', name: 'Gravity Gun', color: '#36f1ff', cool: 0.4, icon: '🧲', tip: 'Grab a car, fire again to throw it' },
  { id: 'pulse', name: 'Shock Pulse', color: '#b46bff', cool: 2.5, icon: '⚡', tip: 'Stalls cars, knocks people over' },
  { id: 'meteor', name: 'Meteor Flare', color: '#ff5a36', cool: 4, icon: '☄️', tip: 'Mark a spot, a meteor lands there' },
];

const NEON = [0xff3ea5, 0x36f1ff, 0xffe14d, 0x7cff6b, 0xb46bff, 0xff7a2f];
export const SHELLS = [[5, 1.2, 2], [1.2, 4, 5], [5, 4, 0.8], [1, 5, 1.5], [4, 1, 5], [5, 2.2, 0.5], [4.5, 4.5, 4.5]];

function splatTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.beginPath(); g.arc(64, 64, 34, 0, Math.PI * 2); g.fill();
  for (let i = 0; i < 16; i++) {
    const a = Math.random() * Math.PI * 2, d = 30 + Math.random() * 26, r = 4 + Math.random() * 9;
    g.beginPath(); g.arc(64 + Math.cos(a) * d, 64 + Math.sin(a) * d, r, 0, Math.PI * 2); g.fill();
    g.lineWidth = r * 0.9; g.strokeStyle = '#fff';
    g.beginPath(); g.moveTo(64, 64); g.lineTo(64 + Math.cos(a) * d, 64 + Math.sin(a) * d); g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class Gadgets {
  constructor(game) {
    this.game = game;
    this.sel = 0;
    this.cool = 0;
    this.shots = [];
    this.pulses = [];
    this.meteors = [];
    this.held = null;
    this.flying = [];
    const scene = game.scene;

    // projectile heads (one shared glowing sphere, coloured per shot)
    this.ballGeo = new THREE.SphereGeometry(1, 12, 8);
    // paint splats: a ring buffer of coloured decals
    this.splatN = 160;
    this.splats = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1),
      new THREE.MeshStandardMaterial({ map: splatTexture(), transparent: true, alphaTest: 0.4, roughness: 0.25, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }), this.splatN);
    const hide = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < this.splatN; i++) { this.splats.setMatrixAt(i, hide); this.splats.setColorAt(i, new THREE.Color(1, 1, 1)); }
    this.splats.frustumCulled = false;
    this.splatNext = 0;
    scene.add(this.splats);
    // tractor beam
    this.beam = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.5, 1, 16, 1, true).translate(0, 0.5, 0).rotateX(Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(0x36f1ff).multiplyScalar(2.5), transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
    this.beam.visible = false;
    scene.add(this.beam);
    // shock rings
    this.ringGeo = new THREE.TorusGeometry(1, 0.08, 8, 64).rotateX(Math.PI / 2);
    // a coloured flash light shared by fireworks, pulses and meteors
    this.flash = new THREE.PointLight(0xffffff, 0, 70, 2);
    scene.add(this.flash);
    this.flashT = 0;
    // demo showcase
    this.demoT = 9;
    this.demoK = 0;
  }

  get current() { return GADGETS[this.sel]; }

  select(i, quiet = false) {
    this.sel = (i + GADGETS.length) % GADGETS.length;
    if (this.held && GADGETS[this.sel].id !== 'gravity') this.drop();
    if (!quiet) this.game.hud.toast(`${this.sel + 1} · ${this.current.name}`);
    this.game.audio?.blip(520 + this.sel * 90, 0.08);
  }

  /** Where the hero fires from, and the camera's aim. */
  muzzle() {
    const g = this.game, p = g.player, v = p.vehicle;
    const t = p.target();
    const dir = new THREE.Vector3();
    g.stage.cam.getWorldDirection(dir);
    const y = v ? (v.kind === 'heli' ? v.y - 0.4 : v.kind === 'boat' ? v.y + 1.7 : v.y + v.spec.roof + 0.3) : t.y + 1.45;
    const o = new THREE.Vector3(t.x, y, t.z).addScaledVector(dir, v ? 1.5 : 0.6);
    if (g.aiming) {
      // over the shoulder the lens sits right of the hero: aim from the hand at what the crosshair covers
      const cp = new THREE.Vector3(); g.stage.cam.getWorldPosition(cp);
      dir.copy(cp.addScaledVector(dir, 40)).sub(o).normalize();
    }
    if (!v) { const pp = p.person; pp.yaw = Math.atan2(dir.x, dir.z); }
    return { o, dir };
  }

  // ── input ───────────────────────────────────────────────────────────────────────────────
  input(dt, input) {
    const g = this.game;
    for (let k = 0; k < 5; k++) if (input.hit('Digit' + (k + 1))) this.select(k);
    // the D-pad flips phone tabs while it's out, and changes the radio in a car
    const dpad = !input.uiCapture && g.player.vehicle?.kind !== 'car';
    if (input.hit('Tab') || (dpad && input.padHit(15))) this.select(this.sel + 1);
    if (dpad && input.padHit(14)) this.select(this.sel - 1);
    this.updateWheel(input);
    if (this.wheelOpen) return;
    // fire: G, left click while aiming, Ⓑ anywhere, RT on foot (in vehicles RT is the gas)
    const press = input.hit('KeyG', 'MouseFire') || (!input.uiCapture && (input.padHit(1) || (g.player.mode === 'foot' && input.padHit(7))));
    if (press) this.use();
  }

  // ── gadget wheel ────────────────────────────────────────────────────────────────────────
  /** Hold LB: a radial wheel, the right stick points at a gadget, release to pick. The world slows. */
  updateWheel(input) {
    const want = input.padBtn(4) && !input.uiCapture;
    const el = this.wheelEl || (this.wheelEl = this.buildWheel());
    if (want && !this.wheelOpen) { this.wheelOpen = true; input.wheelOpen = true; this.wheelPick = this.sel; el.classList.add('open'); this.game.audio?.blip(330, 0.06, 0.05); }
    if (!this.wheelOpen) return;
    const x = input.padAxis(2) || input.padAxis(0), y = input.padAxis(3) || input.padAxis(1);
    if (Math.hypot(x, y) > 0.5) {
      // slot 0 at the top, clockwise
      const a = (Math.atan2(x, -y) + Math.PI * 2) % (Math.PI * 2);
      this.wheelPick = Math.round(a / (Math.PI * 2 / GADGETS.length)) % GADGETS.length;
    }
    [...el.querySelectorAll('.slot')].forEach((s, i) => s.classList.toggle('on', i === this.wheelPick));
    const G = GADGETS[this.wheelPick];
    el.querySelector('.mid').innerHTML = `<b style="color:${G.color}">${G.name}</b><span>${G.tip}</span>`;
    if (!want) {
      this.wheelOpen = false; input.wheelOpen = false; el.classList.remove('open');
      if (this.wheelPick !== this.sel) this.select(this.wheelPick, true);
      this.game.audio?.blip(520 + this.sel * 90, 0.08);
    }
  }

  buildWheel() {
    const el = document.createElement('div');
    el.id = 'wheel';
    GADGETS.forEach((G, i) => {
      const a = (i / GADGETS.length) * Math.PI * 2;
      const s = document.createElement('div');
      s.className = 'slot';
      s.style.setProperty('--c', G.color);
      s.style.left = 50 + Math.sin(a) * 36 + '%'; s.style.top = 50 - Math.cos(a) * 36 + '%';
      s.innerHTML = `<i>${G.icon}</i><small>${i + 1}</small>`;
      el.append(s);
    });
    const m = document.createElement('div'); m.className = 'mid'; el.append(m);
    document.getElementById('hud').append(el);
    return el;
  }

  /** Pad aim assist: bend a shot toward the nearest car within a narrow cone. */
  assist(o, dir) {
    const g = this.game;
    let best = null, bs = Math.cos(0.2);
    for (const v of g.vehicles) {
      if (v.kind !== 'car' || v === g.player.vehicle || v.dead || v.held) continue;
      const dx = v.x - o.x, dy = v.y + 0.7 - o.y, dz = v.z - o.z, d = Math.hypot(dx, dy, dz);
      if (d > 60 || d < 2) continue;
      const c = (dx * dir.x + dy * dir.y + dz * dir.z) / d;
      if (c > bs) { bs = c; best = new THREE.Vector3(dx, dy, dz).divideScalar(d); }
    }
    return best ? dir.clone().lerp(best, 0.75).normalize() : dir;
  }

  /** Fire the current gadget (aim overrides the camera; used by demo mode). */
  use(aim) {
    if (this.cool > 0) return false;
    const G = this.current;
    const m = aim || this.muzzle();
    const o = m.o;
    const dir = !aim && this.game.input?.usingPad && (G.id === 'paint' || G.id === 'meteor') ? this.assist(o, m.dir) : m.dir;
    this.cool = G.cool;
    const g = this.game, a = g.audio;
    g.onEvent?.('gadget', { id: G.id });
    if (G.id === 'fireworks') {
      const d = dir.clone(); d.y = Math.max(d.y, 0) + 0.75; d.normalize();
      this.shots.push({ kind: 'rocket', x: o.x, y: o.y, z: o.z, vx: d.x * 30, vy: d.y * 30, vz: d.z * 30, life: 1.1 + Math.random() * 0.4, col: SHELLS[Math.floor(Math.random() * SHELLS.length)] });
      a?.sweep(500, 1900, 0.9, 'triangle', 0.05);
    } else if (G.id === 'paint') {
      const hex = NEON[Math.floor(Math.random() * NEON.length)];
      const mesh = new THREE.Mesh(this.ballGeo, new THREE.MeshBasicMaterial({ color: new THREE.Color(hex).multiplyScalar(2), toneMapped: false }));
      mesh.scale.setScalar(0.13);
      g.scene.add(mesh);
      this.shots.push({ kind: 'paint', x: o.x, y: o.y, z: o.z, vx: dir.x * 55, vy: dir.y * 55 + 1.5, vz: dir.z * 55, life: 2.5, hex, mesh });
      a?.sweep(900, 300, 0.1, 'square', 0.04);
    } else if (G.id === 'gravity') {
      if (this.held) this.throwHeld(dir);
      else this.grab(o, dir);
    } else if (G.id === 'pulse') {
      const t = g.player.target();
      this.pulse(t.x, (t.y || 0) + 0.6, t.z);
    } else if (G.id === 'meteor') {
      const d = dir.clone(); d.y = Math.max(d.y, -0.1) + 0.35; d.normalize();
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.35, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(0xff2a1a).multiplyScalar(4), toneMapped: false }));
      g.scene.add(mesh);
      this.shots.push({ kind: 'flare', x: o.x, y: o.y, z: o.z, vx: d.x * 17, vy: d.y * 17, vz: d.z * 17, life: 9, mesh, landed: false });
      a?.sweep(300, 700, 0.25, 'sawtooth', 0.03);
    }
    return true;
  }

  // ── gravity gun ─────────────────────────────────────────────────────────────────────────
  grab(o, dir) {
    const g = this.game;
    let best = null, bs = 0.86;
    for (const v of g.vehicles) {
      if (v.kind !== 'car' || v === g.player.vehicle || v.dead || v.held) continue;
      const dx = v.x - o.x, dy = v.y + 0.6 - o.y, dz = v.z - o.z;
      const d = Math.hypot(dx, dy, dz);
      if (d > 45 || d < 2) continue;
      const c = (dx * dir.x + dy * dir.y + dz * dir.z) / d;
      const score = c - d / 400;
      if (score > bs) { bs = score; best = v; }
    }
    if (!best) { g.hud.toast('Gravity Gun: aim at a car', 'warn'); this.cool = 0.2; return; }
    this.held = best;
    best.held = true;
    if (best.driver && best.driver !== 'player') {
      // the driver leaps out before liftoff
      g.peds.addLoose(best.x + best.fwdZ * 2, best.z - best.fwdX * 2);
      if (best.driver === 'cop') { g.police.cars = g.police.cars.filter((c) => c !== best); if (!g.auto) g.police.crime('Abducted a police car', 2); }
      best.driver = null;
      best.driverAI = null;
      best.siren = false;
    }
    best.spinX = (Math.random() - 0.5) * 1.5; best.spinZ = (Math.random() - 0.5) * 1.5;
    g.audio?.sweep(110, 440, 0.5, 'sawtooth', 0.06);
  }

  drop() {
    const v = this.held;
    if (!v) return;
    this.held = null;
    this.flying.push(v);
    v.vy = 0;
  }

  throwHeld(dir) {
    const v = this.held;
    this.held = null;
    v.vx = dir.x * 38; v.vz = dir.z * 38; v.vy = Math.max(4, dir.y * 38 + 6);
    v.spinX = (Math.random() - 0.5) * 8; v.spinZ = (Math.random() - 0.5) * 8;
    this.flying.push(v);
    this.game.audio?.sweep(600, 90, 0.4, 'sawtooth', 0.08);
  }

  updateHeld(dt) {
    const v = this.held;
    if (!v) { this.beam.visible = false; return; }
    let o, tx, ty, tz;
    const hv = this.game.player.vehicle;
    if (this.game.auto && hv) {
      // demo: the captured car rides alongside and above the hero car, spinning in the beam
      o = new THREE.Vector3(hv.x, hv.y + hv.spec.roof + 0.4, hv.z);
      tx = hv.x + hv.fwdX * 4 - hv.fwdZ * 6; ty = hv.y + 7; tz = hv.z + hv.fwdZ * 4 + hv.fwdX * 6;
    } else {
      const m = this.muzzle(), dir = m.dir;
      o = m.o;
      tx = o.x + dir.x * 11; tz = o.z + dir.z * 11;
      ty = Math.max(o.y + dir.y * 11, this.game.city.groundAt(tx, tz) + 2.5) + 1.5;
    }
    const k = Math.min(1, dt * 5);
    v.vx = (tx - v.x) * 5; v.vz = (tz - v.z) * 5; v.vy = (ty - v.y) * 5;
    v.x += (tx - v.x) * k; v.y += (ty - v.y) * k; v.z += (tz - v.z) * k;
    v.pitch += v.spinX * dt * 0.4; v.roll += v.spinZ * dt * 0.4;
    v.yaw += dt * 0.6;
    // the beam, with sparkles riding up it
    const from = new THREE.Vector3(o.x, o.y, o.z), to = new THREE.Vector3(v.x, v.y + 0.7, v.z);
    const len = from.distanceTo(to);
    this.beam.visible = true;
    this.beam.position.copy(from);
    this.beam.lookAt(to);
    this.beam.scale.set(1 + Math.sin(this.game.time * 30) * 0.15, 1 + Math.cos(this.game.time * 27) * 0.15, len);
    for (let i = 0; i < 3; i++) {
      const s = Math.random();
      this.game.fx.glow.emit(from.x + (to.x - from.x) * s, from.y + (to.y - from.y) * s, from.z + (to.z - from.z) * s,
        (Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2, { life: 0.4, size: 0.25, size1: 0.02, color: [0.6, 3.5, 4.5] });
    }
  }

  updateFlying(dt) {
    const g = this.game, city = g.city;
    for (let i = this.flying.length - 1; i >= 0; i--) {
      const v = this.flying[i];
      v.vy -= 18 * dt;
      const px = v.x, pz = v.z;
      v.x += v.vx * dt; v.y += v.vy * dt; v.z += v.vz * dt;
      v.pitch += v.spinX * dt; v.roll += v.spinZ * dt;
      if (Math.random() < 0.5) g.fx.glow.emit(v.x, v.y + 0.6, v.z, 0, 0, 0, { life: 0.3, size: 0.4, size1: 0.05, color: [0.5, 2.5, 3.5] });
      // walls: bounce off
      const top = city.surfaceAt(v.x, v.z, 1);
      if (top > v.y + 0.5) {
        const imp = Math.hypot(v.vx, v.vz);
        v.x = px; v.z = pz; v.vx *= -0.3; v.vz *= -0.3;
        g.onCrash(v, null, imp, v.x, v.z, v.y + 0.5);
        v.damage(imp * 1.6);
      }
      // other cars: smash into them
      for (const o of g.vehicles) {
        if (o === v || o.kind !== 'car' || o.dead || o === g.player.vehicle) continue;
        if (Math.hypot(o.x - v.x, o.z - v.z) < 3 && v.y < o.y + 1.8) {
          const imp = Math.hypot(v.vx, v.vy, v.vz);
          g.onCrash(v, o, imp, (v.x + o.x) / 2, (v.z + o.z) / 2, v.y + 0.6);
          o.vx += v.vx * 0.5; o.vz += v.vz * 0.5;
          o.damage(imp * 3); v.damage(imp * 2);
          v.vx *= 0.4; v.vz *= 0.4;
        }
      }
      const gy = city.groundAt(v.x, v.z);
      if (v.y <= gy) {
        const imp = Math.abs(v.vy) + Math.hypot(v.vx, v.vz) * 0.3;
        v.y = gy;
        if (imp > 6) {
          g.onCrash(v, null, imp, v.x, v.z, gy + 0.3);
          g.fx.dust(v.x, gy, v.z, 1);
          v.damage(imp * 2.2);
          g.fx.shake = Math.max(g.fx.shake, 0.3);
        }
        if (imp > 7 && Math.abs(v.vy) > 3) { v.vy = -v.vy * 0.25; continue; }
        // landed: wheels down, sliding to a stop
        v.vy = 0; v.held = false;
        v.pitch = 0; v.roll = 0;
        this.flying.splice(i, 1);
      }
    }
  }

  // ── shock pulse ─────────────────────────────────────────────────────────────────────────
  pulse(x, y, z, R = 32) {
    const g = this.game;
    const mats = [0xb46bff, 0x36f1ff].map((c) => new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(4), transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
    const rings = mats.map((m) => { const r = new THREE.Mesh(this.ringGeo, m); r.position.set(x, y, z); g.scene.add(r); return r; });
    this.pulses.push({ x, y, z, R, t: 0, rings, hit: new Set() });
    this.flashAt(x, y + 2, z, 0xb46bff, 1);
    g.fx.shake = Math.max(g.fx.shake, 0.5);
    g.audio?.sweep(240, 38, 0.9, 'sine', 0.35);
    g.audio?.thud();
    for (let i = 0; i < 80; i++) {
      const a = (i / 80) * Math.PI * 2;
      g.fx.glow.emit(x, y, z, Math.cos(a) * 34, 0.5, Math.sin(a) * 34, { life: 0.9, size: 0.5, size1: 0.05, color: [3, 1.6, 5], drag: 1.5 });
    }
  }

  updatePulses(dt) {
    const g = this.game;
    for (let i = this.pulses.length - 1; i >= 0; i--) {
      const P = this.pulses[i];
      P.t += dt;
      const r = P.R * clamp(P.t / 0.7, 0, 1) ** 0.6;
      P.rings.forEach((ring, k) => {
        const rr = Math.max(0.1, r * (1 - k * 0.12));
        ring.scale.set(rr, 1 + k, rr);
        ring.material.opacity = clamp(1 - P.t / 0.9, 0, 1);
      });
      // the wave front hits whatever it reaches
      const pv = g.player.vehicle;
      for (const v of g.vehicles) {
        if (v === pv || P.hit.has(v) || v.held) continue;
        const d = Math.hypot(v.x - P.x, v.z - P.z);
        if (d > r) continue;
        P.hit.add(v);
        const push = (1 - d / P.R) * 16;
        const nx = (v.x - P.x) / (d || 1), nz = (v.z - P.z) / (d || 1);
        v.vx += nx * push; v.vz += nz * push;
        if (v.kind === 'car') {
          v.stall = 5;
          v.yaw += (Math.random() - 0.5) * 1.2;
          v.bounce = 0.3;
          g.fx.sparks(v.x, v.y + 1, v.z, 20, 1);
          if (v.driver === 'cop' && !g.auto) g.police.crime('Zapped a police car', 1);
        } else if (v.kind === 'heli') { v.vy -= 3; v.damage(10); } else if (v.kind === 'boat') { v.stall = 4; v.yaw += (Math.random() - 0.5) * 1.2; g.fx.sparks(v.x, v.y + 1, v.z, 20, 1); }
      }
      for (const p of g.peds.list) {
        if (P.hit.has(p) || p.down > 0) continue;
        const d = Math.hypot(p.x - P.x, p.z - P.z);
        if (d > r) continue;
        P.hit.add(p);
        const nx = (p.x - P.x) / (d || 1), nz = (p.z - P.z) / (d || 1);
        p.down = 3.5; p.vx = nx * 7; p.vz = nz * 7; p.vy = 4.5; p.yaw = Math.atan2(-nx, -nz);
      }
      if (P.t > 1) { for (const ring of P.rings) { g.scene.remove(ring); ring.material.dispose(); } this.pulses.splice(i, 1); }
    }
  }

  // ── meteor ──────────────────────────────────────────────────────────────────────────────
  callMeteor(x, y, z) {
    const g = this.game;
    const a = Math.random() * Math.PI * 2;
    const start = new THREE.Vector3(x + Math.cos(a) * 160, y + 230, z + Math.sin(a) * 160);
    const rock = new THREE.Mesh(new THREE.IcosahedronGeometry(1.6, 1), new THREE.MeshStandardMaterial({ color: 0x2a1d17, roughness: 1, emissive: 0xff5a1e, emissiveIntensity: 1.6 }));
    rock.position.copy(start);
    g.scene.add(rock);
    this.meteors.push({ rock, from: start, to: new THREE.Vector3(x, y, z), t: 0, dur: 2.2 });
    g.audio?.sweep(2600, 260, 2.2, 'sine', 0.06);
    g.hud.toast('☄ Incoming!', 'heat');
  }

  updateMeteors(dt) {
    const g = this.game;
    for (let i = this.meteors.length - 1; i >= 0; i--) {
      const M = this.meteors[i];
      M.t += dt;
      const k = Math.min(1, M.t / M.dur);
      M.rock.position.lerpVectors(M.from, M.to, k * k);
      M.rock.rotation.x += dt * 4; M.rock.rotation.y += dt * 3;
      const p = M.rock.position;
      for (let j = 0; j < 6; j++) {
        g.fx.glow.emit(p.x + (Math.random() - 0.5) * 1.5, p.y + (Math.random() - 0.5) * 1.5, p.z + (Math.random() - 0.5) * 1.5, (Math.random() - 0.5) * 3, (Math.random() - 0.5) * 3, (Math.random() - 0.5) * 3,
          { life: 0.7, size: 2.6, size1: 0.3, color: [5, 1.6 + Math.random(), 0.3], drag: 1 });
      }
      if (Math.random() < 0.7) g.fx.smoke.emit(p.x, p.y, p.z, 0, 0, 0, { life: 3, size: 2, size1: 6, color: [0.15, 0.13, 0.12], alpha: 0.4, drag: 1 });
      if (k >= 1) {
        g.scene.remove(M.rock);
        this.meteors.splice(i, 1);
        this.blast(M.to.x, M.to.y, M.to.z, 14);
      }
    }
  }

  /** An explosion at a point: fireball, scorch splat, a shove for everything nearby. */
  blast(x, y, z, R) {
    const g = this.game;
    g.fx.explosion(x, y, z);
    g.fx.explosion(x + 2, y, z - 1.5);
    this.flashAt(x, y + 4, z, 0xff8a3c, 2);
    g.audio?.explosion();
    this.splat(x, g.city.groundAt(x, z) + 0.04, z, 0, 1, 0, 0x120c08, 9);
    const pv = g.player.vehicle;
    for (const v of g.vehicles) {
      const d = Math.hypot(v.x - x, v.z - z);
      if (d > R || v === pv || v.held) continue;
      const f = 1 - d / R;
      v.vx += (v.x - x) / (d + 0.1) * f * 18; v.vz += (v.z - z) / (d + 0.1) * f * 18;
      if (v.kind === 'car') { v.vy = f * 9; if (!this.flying.includes(v)) { v.held = true; v.spinX = (Math.random() - 0.5) * 5; v.spinZ = (Math.random() - 0.5) * 5; this.flying.push(v); } }
      v.damage(f * 70);
      if (v.driver === 'cop' && !g.auto) g.police.crime('Meteor strike on police', Math.min(5, g.police.heat + 1));
    }
    for (const p of g.peds.list) {
      const d = Math.hypot(p.x - x, p.z - z);
      if (d < R) { p.down = 4; p.vx = (p.x - x) / (d + 0.1) * 9; p.vz = (p.z - z) / (d + 0.1) * 9; p.vy = 6; }
    }
    if (!g.auto && g.police.heat === 0) g.police.report('Called down a meteor', 1);
  }

  // ── projectiles ─────────────────────────────────────────────────────────────────────────
  updateShots(dt) {
    const g = this.game, city = g.city, fx = g.fx;
    for (let i = this.shots.length - 1; i >= 0; i--) {
      const s = this.shots[i];
      s.life -= dt;
      const px = s.x, py = s.y, pz = s.z;
      const grav = s.kind === 'rocket' ? 4 : s.kind === 'paint' ? 6 : 14;
      if (!s.landed) {
        s.vy -= grav * dt;
        s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt;
      }
      if (s.kind === 'rocket') {
        fx.glow.emit(s.x, s.y, s.z, (Math.random() - 0.5) * 2, -3, (Math.random() - 0.5) * 2, { life: 0.45, size: 0.35, size1: 0.05, color: [4, 2.6, 1], grav: 6 });
        if (s.life <= 0 || s.vy < 2) { this.burst(s.x, s.y, s.z, s.col); this.shots.splice(i, 1); }
        continue;
      }
      if (s.kind === 'flare') {
        s.mesh.position.set(s.x, s.y + 0.05, s.z);
        s.mesh.rotation.z += dt * 6;
        fx.glow.emit(s.x, s.y + 0.1, s.z, (Math.random() - 0.5) * 1.5, 2 + Math.random() * 2, (Math.random() - 0.5) * 1.5, { life: 0.5, size: 0.3, size1: 0.05, color: [5, 0.6, 0.3], grav: 8 });
        if (Math.random() < 0.3) fx.smoke.emit(s.x, s.y + 0.2, s.z, 0, 1.2, 0, { life: 2, size: 0.3, size1: 1.8, color: [0.9, 0.4, 0.4], alpha: 0.3, drag: 0.8 });
        const gy = Math.max(city.groundAt(s.x, s.z), city.surfaceAt(s.x, s.z, 0.1));
        if (!s.landed && s.y <= gy) {
          s.y = gy; s.landed = true;
          if (city.surfaceAt(s.x, s.z, 0.1) > py + 0.3) { s.x = px; s.z = pz; s.y = city.groundAt(px, pz); }
          s.boomT = 2.2;
          this.flashAt(s.x, s.y + 1, s.z, 0xff2a1a, 0.6);
        }
        if (s.landed) {
          s.boomT -= dt;
          if (s.boomT <= 0 && !s.called) { s.called = true; this.callMeteor(s.x, s.y, s.z); s.life = 2.4; }
        }
        if (s.life <= 0) { g.scene.remove(s.mesh); this.shots.splice(i, 1); }
        continue;
      }
      // paintball
      s.mesh.position.set(s.x, s.y, s.z);
      let hit = null;
      for (const v of g.vehicles) {
        if (v === g.player.vehicle || v.kind !== 'car') continue;
        const dx = s.x - v.x, dz = s.z - v.z;
        const al = dx * v.fwdX + dz * v.fwdZ, sd = dx * v.fwdZ - dz * v.fwdX;
        if (Math.abs(al) < v.spec.L / 2 + 0.2 && Math.abs(sd) < v.spec.W / 2 + 0.2 && s.y > v.y && s.y < v.y + v.spec.roof + 0.3) { hit = v; break; }
      }
      if (hit) {
        hit.model.paintMesh.material = paintMaterial(s.hex);
        hit.color = s.hex;
        this.splash(s.x, s.y, s.z, s.hex);
        if (hit.spec.police && !g.auto) g.police.crime('Paint-bombed a police car', 1);
        g.audio?.splat();
        this.kill(i); continue;
      }
      for (const p of g.peds.list) {
        if (Math.hypot(p.x - s.x, p.z - s.z) < 0.5 && s.y > p.y && s.y < p.y + 1.9) {
          p.flee = 4; p.fleeX = s.vx; p.fleeZ = s.vz;
          this.splash(s.x, s.y, s.z, s.hex);
          g.audio?.splat();
          hit = p; break;
        }
      }
      if (hit) { this.kill(i); continue; }
      const top = city.surfaceAt(s.x, s.z, 0.05);
      if (top > s.y && top > city.groundAt(s.x, s.z) + 0.5) {
        // a wall: find which face we crossed
        const nx = city.surfaceAt(px, s.z, 0.05) <= s.y ? -Math.sign(s.vx) : 0;
        const nz = nx ? 0 : -Math.sign(s.vz);
        this.splat(px, s.y, pz, nx, 0, nz, s.hex, 1.4 + Math.random() * 0.8);
        this.splash(px, s.y, pz, s.hex);
        g.audio?.splat();
        this.kill(i); continue;
      }
      const gy = city.groundAt(s.x, s.z);
      if (s.y <= gy || s.life <= 0) {
        if (s.y <= gy + 0.1) this.splat(s.x, gy + 0.03, s.z, 0, 1, 0, s.hex, 1.3 + Math.random() * 0.8);
        this.splash(s.x, Math.max(s.y, gy), s.z, s.hex);
        this.kill(i);
      }
    }
  }

  kill(i) {
    const s = this.shots[i];
    if (s.mesh) { this.game.scene.remove(s.mesh); s.mesh.material.dispose?.(); }
    this.shots.splice(i, 1);
  }

  splash(x, y, z, hex) {
    const c = new THREE.Color(hex);
    for (let i = 0; i < 16; i++) {
      this.game.fx.glow.emit(x, y, z, (Math.random() - 0.5) * 6, Math.random() * 4, (Math.random() - 0.5) * 6,
        { life: 0.5, size: 0.22, size1: 0.05, color: [c.r * 2.5, c.g * 2.5, c.b * 2.5], grav: 12 });
    }
  }

  splat(x, y, z, nx, ny, nz, hex, size) {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion();
    q.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(nx, ny, nz).normalize());
    q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.random() * Math.PI * 2));
    m.compose(new THREE.Vector3(x + nx * 0.03, y, z + nz * 0.03), q, new THREE.Vector3(size, size, size));
    const k = this.splatNext;
    this.splatNext = (k + 1) % this.splatN;
    this.splats.setMatrixAt(k, m);
    this.splats.setColorAt(k, new THREE.Color(hex));
    this.splats.instanceMatrix.needsUpdate = true;
    this.splats.instanceColor.needsUpdate = true;
  }

  /** A firework shell: a sphere of coloured stars, a second colour, glitter and a flash. */
  burst(x, y, z, col) {
    const g = this.game, fx = g.fx;
    const col2 = SHELLS[Math.floor(Math.random() * SHELLS.length)];
    const ring = Math.random() < 0.3;
    for (let i = 0; i < 150; i++) {
      let v = new THREE.Vector3().randomDirection();
      if (ring) { v.y *= 0.12; v.normalize(); }
      v.multiplyScalar(11 + Math.random() * 3);
      const c = i % 3 ? col : col2;
      fx.glow.emit(x, y, z, v.x, v.y, v.z, { life: 1.4 + Math.random() * 0.9, size: 0.55, size1: 0.08, color: c, grav: 3.5, drag: 1.4 });
    }
    for (let i = 0; i < 40; i++) {
      const v = new THREE.Vector3().randomDirection().multiplyScalar(4 + Math.random() * 5);
      fx.glow.emit(x, y, z, v.x, v.y, v.z, { life: 2.2, size: 0.18, size1: 0.02, color: [5, 4.5, 3.5], grav: 2.5, drag: 0.8 });
    }
    this.flashAt(x, y, z, new THREE.Color(col[0], col[1], col[2]).getHex(), 1.4);
    g.audio?.pop();
  }

  flashAt(x, y, z, hex, k = 1) {
    this.flash.position.set(x, y, z);
    this.flash.color.set(hex);
    this.flashK = k;
    this.flashT = 1;
  }

  // ── demo showcase ───────────────────────────────────────────────────────────────────────
  /** In attract mode, show one gadget every few seconds, aimed at something worth hitting. */
  demo(dt) {
    const g = this.game, v = g.player.vehicle;
    if (!v || v.kind !== 'car') return;
    this.demoT -= dt;
    const A = this.demoAct;
    if (A) { A.t -= dt; A.step(dt); if (A.t <= 0) { A.end?.(); this.demoAct = null; } return; }
    if (this.demoT > 0) return;
    this.demoT = 11;
    const id = GADGETS[this.demoK % GADGETS.length].id;
    this.demoK++;
    this.sel = GADGETS.findIndex((x) => x.id === id);
    g.hud.banner(GADGETS[this.sel].name, `Gadget ${this.sel + 1} of 5 · ${g.input.label('gadgetSel')} and ${g.input.label('gadget')} when you play`);
    const up = () => new THREE.Vector3(0, v.y + v.spec.roof + 0.4, 0);
    const from = () => { const p = up(); p.x = v.x; p.z = v.z; return p; };
    const aimAt = (o) => { const p = from(); const d = new THREE.Vector3(o.x - p.x, (o.y ?? 0) + 0.8 - p.y, o.z - p.z).normalize(); return { o: p, dir: d }; };
    const behind = () => g.police.cars.filter((c) => !c.dead).sort((a, b) => Math.hypot(a.x - v.x, a.z - v.z) - Math.hypot(b.x - v.x, b.z - v.z))[0];
    const anyCar = (maxD = 40) => g.vehicles.filter((c) => c.kind === 'car' && c !== v && !c.dead && !c.held && Math.hypot(c.x - v.x, c.z - v.z) < maxD)
      .sort((a, b) => Math.hypot(a.x - v.x, a.z - v.z) - Math.hypot(b.x - v.x, b.z - v.z))[0];
    if (id === 'fireworks') {
      let n = 0;
      this.demoAct = { t: 3.2, step: () => { this.cool = 0; if (Math.random() < 0.12 && n < 6) { n++; const p = from(); const sp = v.speed + 16, side = (Math.random() - 0.5) * 10;
        // low, fast shells that burst over the road ahead, right in the chase camera's view
        this.shots.push({ kind: 'rocket', x: p.x, y: p.y, z: p.z, vx: v.fwdX * sp - v.fwdZ * side, vy: 13 + Math.random() * 5, vz: v.fwdZ * sp + v.fwdX * side, life: 1 + Math.random() * 0.3, col: SHELLS[Math.floor(Math.random() * SHELLS.length)] });
        g.audio?.sweep(500, 1900, 0.9, 'triangle', 0.05); } } };
      g.camera.forceShot?.('chase', 6);
    } else if (id === 'paint') {
      let n = 0;
      this.demoAct = { t: 2.6, step: () => { const c = behind() || anyCar(50); if (!c) return; this.cool = Math.max(this.cool, 0); if (this.cool <= 0 && n < 10) { n++; this.use(aimAt({ x: c.x + c.vx * 0.15, y: c.y, z: c.z + c.vz * 0.15 })); } } };
      g.camera.forceShot?.('chase', 4);
    } else if (id === 'gravity') {
      const c = anyCar(45);
      if (!c) { this.demoT = 2; return; }
      this.cool = 0;
      this.use(aimAt(c));
      if (!this.held) { this.demoT = 2; return; }
      this.demoAct = {
        t: 3.2,
        step: () => {},
        end: () => {
          if (!this.held) return;
          const cop = behind();
          const dir = cop ? aimAt(cop).dir : new THREE.Vector3(-v.fwdZ, 0.3, v.fwdX).normalize();
          this.throwHeld(dir);
        },
      };
      g.camera.forceShot?.('aerial', 5);
    } else if (id === 'pulse') {
      this.cool = 0;
      this.sel = 3;
      const t = g.player.target();
      this.pulse(t.x, (t.y || 0) + 0.6, t.z);
      g.camera.forceShot?.('aerial', 3);
    } else if (id === 'meteor') {
      // call it straight down onto the lead pursuer (where it will be when the rock lands)
      const c = behind() || anyCar(60);
      const dur = 2.2;
      const x = c ? c.x + c.vx * dur : v.x - v.fwdX * 30, z = c ? c.z + c.vz * dur : v.z - v.fwdZ * 30;
      this.callMeteor(x, g.city.groundAt(x, z), z);
      g.camera.forceShot?.('front', 5); // looks back past the hero car at the pursuers
    }
  }

  // ── per frame ───────────────────────────────────────────────────────────────────────────
  update(dt, input) {
    const g = this.game;
    this.cool -= dt;
    if (!g.auto && !g.busy && input) this.input(dt, input);
    if (g.auto && !g.trailer?.active) this.demo(dt);
    this.updateHeld(dt);
    this.updateFlying(dt);
    this.updateShots(dt);
    this.updatePulses(dt);
    this.updateMeteors(dt);
    this.flashT = Math.max(0, this.flashT - dt * 2.2);
    this.flash.intensity = this.flashT * this.flashT * 900 * (this.flashK || 1);
  }
}
