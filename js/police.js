// Heat: the police response. Crimes raise heat (0–5). While you have heat, patrol cars spawn out
// of sight and chase you, and from heat 3 a police helicopter follows overhead with a spotlight.
// Break line of sight long enough (the search timer, longer at higher heat) and the heat drops
// to zero. Stop next to a cruiser for a few seconds and you're arrested.

import * as THREE from 'three';
import { clamp, angleDiff } from './util.js';
import { Car, Heli } from './vehicles.js';
import { PoliceDriver, lanePose } from './ai.js';
import { N, neighbours, nodePos } from './city.js';

const CARS_FOR_HEAT = [0, 2, 3, 4, 6, 8];
const SEARCH_TIME = (h) => 6 + h * 3;

export class Police {
  constructor(game) {
    this.game = game;
    this.heat = 0;
    this.search = 0; // seconds out of sight
    this.seenFor = 0;
    this.seen = false;
    this.bust = 0; // 0..1 arrest meter
    this.cars = [];
    this.heli = null;
    this.spawnT = 0;
    this.cooldown = 0;
  }

  /** Raise heat to at least `level` (or by one if no level is given). */
  crime(reason, level) {
    const g = this.game;
    if (g.auto && !reason.startsWith('Demo')) return; // the demo keeps a steady chase
    const before = this.heat;
    this.heat = clamp(level !== undefined ? Math.max(this.heat, level) : this.heat + 1, 0, 5);
    this.search = 0;
    this.seenFor = 0;
    if (this.heat > before) {
      g.hud.toast(reason, 'heat');
      g.audio?.heatUp();
    }
  }

  clear(msg) {
    if (this.heat === 0) return;
    this.heat = 0;
    this.bust = 0;
    if (msg) this.game.hud.toast(msg, 'good');
    for (const c of this.cars) { c.driverAI = null; c.siren = false; c.driver = 'npc-leaving'; }
    this.leaving = [...this.cars];
    this.cars = [];
    if (this.heli) this.heli.leaving = true;
  }

  /** Despawn every police unit now (after an arrest or a respawn). */
  reset() {
    const g = this.game;
    for (const c of [...this.cars, ...(this.leaving || [])]) g.removeVehicle(c);
    this.cars = []; this.leaving = [];
    if (this.heli) { g.removeVehicle(this.heli); this.heli = null; }
    this.heat = 0; this.bust = 0; this.search = 0;
  }

  spawnCar(target) {
    const g = this.game;
    // a street node 90–170 m away, preferably behind the camera
    let best = null, bestScore = -1e9;
    const cam = g.camera.cam.position;
    const lx = target.x - cam.x, lz = target.z - cam.z;
    for (let k = 0; k < 24; k++) {
      const i = Math.floor(Math.random() * N), j = Math.floor(Math.random() * N);
      const p = nodePos(i, j);
      const d = Math.hypot(p.x - target.x, p.z - target.z);
      if (d < 80 || d > 190) continue;
      const behind = -((p.x - target.x) * lx + (p.z - target.z) * lz) / (Math.hypot(lx, lz) * d + 1e-6);
      const score = behind * 50 - Math.abs(d - 120);
      if (score > bestScore) { bestScore = score; best = { i, j }; }
    }
    if (!best) return;
    const nb = neighbours(best.i, best.j);
    const [ni, nj] = nb[Math.floor(Math.random() * nb.length)];
    const pose = lanePose({ i: ni, j: nj }, best, 0.7);
    const car = new Car(g, 'patrol', pose);
    car.driver = 'cop';
    car.driverAI = new PoliceDriver(car);
    car.siren = true;
    g.addVehicle(car);
    this.cars.push(car);
  }

  spawnHeli(target) {
    const g = this.game;
    const a = Math.random() * Math.PI * 2;
    const h = new Heli(g, { x: target.x + Math.cos(a) * 160, y: 60, z: target.z + Math.sin(a) * 160, police: true });
    h.driver = 'cop';
    h.spool = 1; h.grounded = false;
    h.siren = true;
    g.addVehicle(h);
    this.heli = h;
    g.hud.toast('Police helicopter inbound', 'heat');
    // its searchlight
    if (!this.spot) {
      this.spot = new THREE.SpotLight(0xdfe9ff, 0, 120, 0.22, 0.5, 1.2);
      g.scene.add(this.spot, this.spot.target);
      this.cone = new THREE.Mesh(
        new THREE.ConeGeometry(9, 50, 24, 1, true).translate(0, -25, 0),
        new THREE.MeshBasicMaterial({ color: 0xcfe0ff, transparent: true, opacity: 0.07, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
      );
      g.scene.add(this.cone);
    }
  }

  update(dt) {
    const g = this.game;
    const t = g.player.target();
    this.cooldown -= dt;

    // leaving units drive off and despawn when far
    if (this.leaving) {
      for (let k = this.leaving.length - 1; k >= 0; k--) {
        const c = this.leaving[k];
        c.ctl.throttle = 0.3; c.ctl.steer = 0; c.ctl.handbrake = false;
        if (Math.hypot(c.x - t.x, c.z - t.z) > 140 || c.dead) { g.removeVehicle(c); this.leaving.splice(k, 1); }
      }
    }

    if (this.heat === 0) {
      this.updateHeli(dt, t);
      this.updateSpot(t);
      this.bust = Math.max(0, this.bust - dt);
      return;
    }

    // spawn / despawn
    const want = CARS_FOR_HEAT[this.heat];
    this.spawnT -= dt;
    this.cars = this.cars.filter((c) => {
      if (c.dead || Math.hypot(c.x - t.x, c.z - t.z) > 260) { g.removeVehicle(c); return false; }
      return true;
    });
    if (this.cars.length < want && this.spawnT <= 0) { this.spawnCar(t); this.spawnT = 2.5; }
    if (this.heat >= 3 && !this.heli) this.spawnHeli(t);

    // can anyone see the player?
    let seen = false;
    for (const c of this.cars) {
      c.driverAI?.update(dt, g, t);
      const d = Math.hypot(c.x - t.x, c.z - t.z);
      if (d < 90 && g.city.lineOfSight(c.x, c.z, t.x, t.z)) seen = true;
    }
    if (this.heli && !this.heli.leaving && this.heli.health > 0) {
      const d = Math.hypot(this.heli.x - t.x, this.heli.z - t.z);
      if (d < 110) seen = true;
    }
    this.seen = seen;
    if (seen) {
      this.search = 0;
      this.seenFor += dt;
      if (this.seenFor > 45 && this.heat < 5 && !g.auto) { this.heat++; this.seenFor = 0; g.hud.toast('Heat rising', 'heat'); g.audio?.heatUp(); }
    } else {
      this.search += dt;
      if (this.search > SEARCH_TIME(this.heat)) { this.clear('You lost them'); g.onEvade?.(); }
    }

    // arrest: slow or on foot with a cruiser right there
    let close = false;
    for (const c of this.cars) {
      if (c.health > 0 && Math.hypot(c.x - t.x, c.z - t.z) < (t.onFoot ? 8 : 6.5)) close = true;
    }
    if (close && !g.auto && !g.busy && t.speed < (t.onFoot ? 9 : 2.5) && !t.inAir) this.bust += dt / 3.0;
    else this.bust = Math.max(0, this.bust - dt / 2);
    if (this.bust >= 1) { this.bust = 0; g.arrested(); }

    this.updateHeli(dt, t);
    this.updateSpot(t);
  }

  updateHeli(dt, t) {
    const h = this.heli;
    if (!h) return;
    const g = this.game;
    if (h.dead) { this.heli = null; return; }
    // fly toward a point that circles above the target
    const time = g.time;
    let gx, gz, gy;
    if (h.leaving) { gx = h.x + h.fwdX * 100; gz = h.z + h.fwdZ * 100; gy = 90; }
    else {
      gx = t.x + Math.cos(time * 0.3) * 28; gz = t.z + Math.sin(time * 0.3) * 28;
      gy = Math.max(g.city.surfaceAt(t.x, t.z, 20) + 32, (t.y || 0) + 26);
    }
    const dx = gx - h.x, dz = gz - h.z;
    const d = Math.hypot(dx, dz);
    const ang = Math.atan2(t.x - h.x, t.z - h.z);
    const face = h.leaving ? Math.atan2(dx, dz) : (d > 40 ? Math.atan2(dx, dz) : ang);
    const c = h.ctl;
    c.turn = clamp(-angleDiff(h.yaw, face) * 1.5, -1, 1);
    // forward speed toward the goal
    const fwd = dx * h.fwdX + dz * h.fwdZ, side = dx * -h.fwdZ + dz * h.fwdX;
    c.fwd = clamp(fwd * 0.05, -1, 1);
    c.strafe = clamp(side * 0.05, -1, 1);
    c.lift = clamp((gy - h.y) * 0.25, -1, 1);
    if (h.leaving && Math.hypot(h.x - t.x, h.z - t.z) > 300) { g.removeVehicle(h); this.heli = null; }
  }

  updateSpot(t) {
    if (!this.spot) return;
    const h = this.heli;
    const on = h && !h.leaving && h.health > 0;
    const night = this.game.night;
    this.spot.intensity = on ? 2500 * Math.max(0.15, night) : 0;
    this.cone.visible = !!on && night > 0.2;
    if (!on) return;
    this.spot.position.set(h.x, h.y + 0.6, h.z);
    this.spot.target.position.set(t.x, t.y || 0, t.z);
    this.spot.target.updateMatrixWorld();
    // the visible beam
    const dx = t.x - h.x, dy = (t.y || 0) - h.y, dz = t.z - h.z;
    const len = Math.hypot(dx, dy, dz);
    this.cone.position.set(h.x, h.y, h.z);
    this.cone.scale.set(1, len / 50, 1);
    this.cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), new THREE.Vector3(dx / len, dy / len, dz / len));
    this.cone.material.opacity = 0.06 * night;
  }
}
