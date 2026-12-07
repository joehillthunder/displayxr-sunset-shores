// The game: owns the city, sky, vehicles, people, police and missions, and runs one frame.

import * as THREE from 'three';
import { clamp, rng } from './util.js';
import { City, ROADS, N, LANE, neighbours, nodePos, nearestNode, SEA_Y, EDGE } from './city.js';
import { Daylight } from './sky.js';
import { Car, Heli, TRAFFIC_TYPES } from './vehicles.js';
import { Person, Pedestrians, randomLook } from './people.js';
import { Gadgets } from './gadgets.js';
import { TrafficDriver, lanePose } from './ai.js';
import { Police } from './police.js';
import { FX } from './fx.js';
import { Missions } from './missions.js';
import { ChaseCam } from './camera.js';
import { HUD } from './hud.js';
import { STATIONS } from './audio.js';

// ultra adds ambient occlusion, a wider 4K shadow map and denser streets on top of high's
// clouds, film grade and atmospheric haze
const QUALITY = {
  ultra: { shadow: 4096, span: 110, bloom: true, ao: true, grade: true, clouds: true, eye: 3840, traffic: 28, sharpen: 0.6 },
  high: { shadow: 2048, span: 80, bloom: true, ao: false, grade: true, clouds: true, eye: 3200, traffic: 24, sharpen: 0.5 },
  medium: { shadow: 1024, span: 70, bloom: true, ao: false, grade: true, clouds: true, eye: 2560, traffic: 18, sharpen: 0.4 },
  low: { shadow: 0, span: 70, bloom: false, ao: false, grade: false, clouds: false, eye: 1600, traffic: 12 },
};

// ── player ──────────────────────────────────────────────────────────────────────────────────
class Player {
  constructor(game) {
    this.game = game;
    // our hero: an original look (teal bomber, white tee, dark jeans)
    this.person = new Person({ build: 'm', skin: 0xc68642, hair: 0x1a1110, eye: '#2a1a10', hairStyle: 'short', topType: 'jacket', top: 0x1f8a8a, inner: 0xffffff, bottomType: 'jeans', bottom: 0x22283a, shoes: 0xffffff, h: 1.02, stubble: true });
    this.mode = 'foot';
    this.vehicle = null;
    this.jumpV = 0;
    game.scene.add(this.person.group);
  }

  target() {
    const v = this.vehicle;
    const o = this._t || (this._t = {});
    if (v) {
      o.x = v.x; o.y = v.y; o.z = v.z; o.vx = v.vx; o.vz = v.vz; o.speed = v.speed;
      o.onFoot = false; o.inAir = v.kind === 'heli' && !v.grounded;
    } else {
      const p = this.person;
      o.x = p.x; o.y = p.y; o.z = p.z; o.vx = p.vx; o.vz = p.vz; o.speed = Math.hypot(p.vx, p.vz);
      o.onFoot = true; o.inAir = false;
    }
    return o;
  }

  enter(v) {
    const g = this.game;
    if (v.kind === 'car' && v.driver && v.driver !== 'player') {
      // carjack: the driver gets out and runs
      const lx = v.fwdZ, lz = -v.fwdX;
      g.peds.addLoose(v.x + lx * 1.8, v.z + lz * 1.8);
      if (v.spec.police) g.police.crime('Stole a police car', 2);
      else if (g.copNear(60)) g.police.crime('Carjacking witnessed', 1);
      else if (Math.random() < 0.25) g.police.crime('Someone called it in', 1);
      if (v.driver === 'cop') g.police.cars = g.police.cars.filter((c) => c !== v);
    } else if (v.kind === 'car' && v.spec.police) g.police.crime('Stole a police car', 2);
    else if (v.kind === 'heli' && v.police) g.police.crime('Stole a police helicopter', 2);
    v.driver = 'player';
    v.driverAI = null;
    v.siren = false;
    v.parked = false;
    this.vehicle = v;
    this.mode = v.kind;
    this.person.group.visible = false;
    g.audio?.blip(660, 0.08);
    if (g.auto) { /* quiet in demo mode */ } else if (v.kind === 'car') g.hud.toast(`${v.spec.name} · R: radio (${STATIONS[g.audio?.station ?? 0].name})`);
    else g.hud.toast('Helicopter · Space up, Shift down, W/S fly, A/D turn, Q/E strafe');
  }

  exit() {
    const v = this.vehicle;
    if (!v) return;
    if (v.kind === 'heli' && !v.grounded) { this.game.hud.toast('Land first', 'warn'); return; }
    const p = this.person;
    const lx = v.fwdZ, lz = -v.fwdX;
    const off = v.kind === 'heli' ? 2.6 : v.spec.W / 2 + 0.7;
    p.x = v.x + lx * off; p.z = v.z + lz * off;
    const res = this.game.city.collideCircle(p.x, p.z, 0.4, v.y);
    if (res) { p.x = res.x; p.z = res.z; }
    p.y = v.y;
    p.yaw = v.yaw;
    p.vx = v.vx * 0.5; p.vz = v.vz * 0.5;
    if (v.speed > 9 && v.kind === 'car') { p.down = 1.4; p.vy = 2; } // bailed out at speed
    v.driver = null;
    v.ctl.throttle = 0; v.ctl.steer = 0;
    this.vehicle = null;
    this.mode = 'foot';
    p.group.visible = true;
  }

  update(dt, input) {
    const g = this.game;
    const v = this.vehicle;
    if (g.auto) return;
    if (input.use) {
      if (v) this.exit();
      else { const n = g.nearestVehicle(); if (n) this.enter(n); }
    }
    if (input.hit('KeyR') && v?.kind === 'car') {
      const name = g.audio.setStation(g.audio.station + 1);
      g.hud.toast('📻 ' + name);
    }
    if (input.hit('KeyH') && v?.kind === 'car') g.audio?.horn();
    if (this.vehicle?.kind === 'car') Object.assign(this.vehicle.ctl, input.car());
    else if (this.vehicle?.kind === 'heli') Object.assign(this.vehicle.ctl, input.heli());
    else this.walk(dt, input.foot());
  }

  walk(dt, c) {
    const g = this.game, p = this.person;
    if (p.down > 0) {
      p.down -= dt;
      p.vy -= 18 * dt; p.y += p.vy * dt;
      p.x += p.vx * dt; p.z += p.vz * dt;
      p.vx *= Math.exp(-dt * 2); p.vz *= Math.exp(-dt * 2);
      const gy = g.city.groundAt(p.x, p.z);
      if (p.y < gy) { p.y = gy; p.vy = 0; }
      return;
    }
    const cy = g.camera.yaw + g.camera.orbit;
    const fx = Math.sin(cy), fz = Math.cos(cy);
    const rx = -fz, rz = fx;
    let mx = fx * c.y + rx * c.x, mz = fz * c.y + rz * c.x;
    const l = Math.hypot(mx, mz);
    const speed = c.sprint ? 7.4 : 4.6;
    if (l > 0.1) {
      mx /= Math.max(1, l); mz /= Math.max(1, l);
      const want = Math.atan2(mx, mz);
      let d = want - p.yaw; d = Math.atan2(Math.sin(d), Math.cos(d));
      p.yaw += d * Math.min(1, dt * 12);
    }
    const acc = Math.min(1, dt * 10);
    p.vx += (mx * speed - p.vx) * acc;
    p.vz += (mz * speed - p.vz) * acc;
    const gy = g.city.groundAt(p.x, p.z);
    if (c.jump && p.grounded) { p.vy = 5.2; p.grounded = false; }
    p.vy -= 16 * dt;
    p.y += p.vy * dt;
    if (p.y <= gy) { p.y = gy; p.vy = 0; p.grounded = true; }
    p.x += p.vx * dt; p.z += p.vz * dt;
    const res = g.city.collideCircle(p.x, p.z, 0.38, p.y + 0.1);
    if (res) { p.x = res.x; p.z = res.z; }
    // don't walk through cars
    for (const v of g.vehicles) {
      if (v.kind !== 'car') continue;
      const dx = p.x - v.x, dz = p.z - v.z;
      const fx2 = v.fwdX, fz2 = v.fwdZ;
      const along = dx * fx2 + dz * fz2, side = dx * fz2 - dz * fx2;
      const hl = v.spec.L / 2 + 0.3, hw = v.spec.W / 2 + 0.3;
      if (Math.abs(along) < hl && Math.abs(side) < hw) {
        const pa = hl - Math.abs(along), ps = hw - Math.abs(side);
        if (pa < ps) { p.x += fx2 * Math.sign(along) * pa; p.z += fz2 * Math.sign(along) * pa; }
        else { p.x += fz2 * Math.sign(side) * ps; p.z += -fx2 * Math.sign(side) * ps; }
      }
    }
    if (p.y < SEA_Y - 0.3) { p.y = SEA_Y - 0.3; }
  }
}

// ── game ────────────────────────────────────────────────────────────────────────────────────
export class Game {
  constructor(stage, audio, input, opts = {}) {
    this.stage = stage;
    this.scene = stage.scene;
    this.audio = audio;
    audio.game = this;
    this.input = input;
    this.quality = QUALITY[opts.quality] ? opts.quality : 'ultra';
    this.Q = QUALITY[this.quality];
    this.Q = { ...this.Q };
    if (opts.eye > 0) this.Q.eye = opts.eye;
    if (opts.noao) this.Q.ao = false;
    if (opts.msaa >= 0) this.Q.msaa = opts.msaa;
    this.auto = !!opts.auto;
    this.time = 0;
    this.money = 500;
    this.paused = false;
    this.vehicles = [];
    this.night = 0;
    this.r = rng(opts.seed || 7);

    stage.maxEyeW = this.Q.eye;
    stage.resScale = 1; // a new tier starts at its full size; dynamic resolution takes it from there
    stage.sizeToCanvas();
    stage.post = { enabled: this.Q.bloom, ao: this.Q.ao, grade: this.Q.grade, strength: 0.45, radius: 0.5, threshold: 1.1, samples: this.Q.msaa ?? 4, sharpen: this.Q.sharpen ?? 0 };
    stage.renderer.shadowMap.enabled = this.Q.shadow > 0;

    this.city = new City(this.scene, { seed: opts.seed || 7, quality: this.quality });
    this.sky = new Daylight(this.scene, stage.renderer, { shadowSize: this.Q.shadow, span: this.Q.span, clouds: this.Q.clouds });
    if (opts.hour !== undefined) this.sky.setHour(opts.hour);
    if (opts.freezeTime) this.sky.speed = 0;
    this.fx = new FX(this.scene, { quality: this.quality });
    this.camera = new ChaseCam(stage.cam);
    this.player = new Player(this);
    this.peds = new Pedestrians(this);
    this.police = new Police(this);
    this.hud = new HUD(this);
    this.missions = new Missions(this);
    this.gadgets = new Gadgets(this);

    // parked cars, police cruisers at HQ, helicopters on their pads
    const S = this.city.spawns;
    for (const p of S.parked) { const c = new Car(this, this.r.pick(TRAFFIC_TYPES), p); c.parked = true; this.addVehicle(c); }
    for (const p of S.policeCars) { const c = new Car(this, 'patrol', p); c.parked = true; this.addVehicle(c); }
    for (const h of S.helis) this.addVehicle(new Heli(this, h));

    // start: on Shoreline Boulevard at golden hour, in a Vela GT
    const start = new Car(this, 'vela', { x: ROADS[7] - LANE, z: -110, yaw: 0, color: 0xff3e7a });
    this.addVehicle(start);
    this.player.person.x = start.x; this.player.person.z = start.z;
    this.player.enter(start);
    this.camera.yaw = start.yaw;
    this.camera.pos.set(start.x, 4, start.z - 9);
    this.spawnPoint = { x: ROADS[7] + 12, z: -100 };

    if (this.auto) this.startAuto();
    if (opts.heat) this.police.crime('Test heat', opts.heat);
  }

  addVehicle(v) { this.vehicles.push(v); this.scene.add(v.group); }

  removeVehicle(v) {
    if (v === this.player.vehicle) return;
    const i = this.vehicles.indexOf(v);
    if (i >= 0) this.vehicles.splice(i, 1);
    this.scene.remove(v.group);
  }

  copNear(r) {
    const t = this.player.target();
    return this.police.cars.some((c) => Math.hypot(c.x - t.x, c.z - t.z) < r) ||
      this.vehicles.some((v) => v.kind === 'car' && v.spec.police && v.driver && Math.hypot(v.x - t.x, v.z - t.z) < r);
  }

  nearestVehicle() {
    const p = this.player.person;
    let best = null, bd = 1e9;
    for (const v of this.vehicles) {
      if (v.dead || v.health <= 0) continue;
      const d = Math.hypot(v.x - p.x, v.z - p.z) - (v.kind === 'heli' ? 3.5 : v.spec.L / 2);
      if (Math.abs(v.y - p.y) > 2.5) continue;
      if (d < 1.8 && d < bd) { bd = d; best = v; }
    }
    return best;
  }

  // ── events ──────────────────────────────────────────────────────────────────────────────
  onCrash(v, other, imp, x, z, y) {
    const t = this.player.target();
    const near = Math.hypot(x - t.x, z - t.z);
    if (imp > 4) this.fx.sparks(x, y ?? 0.6, z, Math.min(30, imp * 1.5), clamp(imp / 15, 0.5, 2));
    if (near < 50) this.audio?.crash(imp * clamp(1 - near / 50, 0.2, 1));
    if (near < 15 && imp > 8 && (v === this.player.vehicle || other === this.player.vehicle)) this.fx.shake = Math.max(this.fx.shake, clamp(imp / 30, 0.1, 0.6));
    const pv = this.player.vehicle;
    if (other && pv && (v === pv || other === pv)) {
      const o = v === pv ? other : v;
      if (o.kind === 'car' && o.spec.police && imp > 4 && this.police.cooldown <= 0) { this.police.crime('Rammed a police car', 1); this.police.cooldown = 4; }
      else if (o.kind === 'car' && imp > 12 && this.copNear(45) && this.police.cooldown <= 0) { this.police.crime('Reckless driving', 1); this.police.cooldown = 4; }
    }
  }

  onPedHit(p, v) {
    this.audio?.thud();
    if (v === this.player.vehicle) this.police.crime('Hit a pedestrian', 1);
  }

  explode(v) {
    if (v.dead) return;
    v.dead = true;
    v.health = 0;
    const y = v.kind === 'heli' ? v.y + 1 : v.y;
    this.fx.explosion(v.x, y, v.z);
    const t = this.player.target();
    const d = Math.hypot(v.x - t.x, v.z - t.z);
    if (d < 200) this.audio?.explosion();
    // char the wreck
    const burnt = this._burnt || (this._burnt = new THREE.MeshStandardMaterial({ color: 0x151312, roughness: 1 }));
    v.group.traverse((o) => { if (o.isMesh && o.material && !o.material.map && o.material.type !== 'MeshBasicMaterial') o.material = burnt; });
    v.vx *= 0.3; v.vz *= 0.3;
    if (v.kind === 'car') v.vy = 6;
    // blast pushes nearby vehicles and people
    for (const o of this.vehicles) {
      if (o === v) continue;
      const dd = Math.hypot(o.x - v.x, o.z - v.z);
      if (dd < 9) {
        o.vx += (o.x - v.x) / (dd + 0.1) * (9 - dd) * 1.2; o.vz += (o.z - v.z) / (dd + 0.1) * (9 - dd) * 1.2;
        o.damage?.((9 - dd) * 6);
      }
    }
    for (const p of [...this.peds.list, this.player.mode === 'foot' ? this.player.person : null]) {
      if (!p) continue;
      const dd = Math.hypot(p.x - v.x, p.z - v.z);
      if (dd < 8) { p.down = 3; p.vx = (p.x - v.x) / (dd + 0.1) * 8; p.vz = (p.z - v.z) / (dd + 0.1) * 8; p.vy = 5; }
    }
    if (v === this.player.vehicle) {
      this.player.exit();
      this.player.person.down = 3;
      this.wrecked();
    }
    if (v.driver === 'cop') this.police.crime('Destroyed a police vehicle', Math.min(5, this.police.heat + 1));
    v.driver = null;
    setTimeout(() => this.removeVehicle(v), 25000);
  }

  arrested() {
    if (this.busy) return;
    this.overlay('ARRESTED', 'The officers take you downtown. −$500', '#5aa2ff');
    this.missions.abort('Arrested');
    setTimeout(() => {
      this.money = Math.max(0, this.money - 500);
      this.respawn(this.city.spawns.policeStation);
    }, 2600);
  }

  wrecked() {
    if (this.busy) return;
    this.overlay('TOTALED', 'Patched up at Shoreline Medical. −$250', '#ff6b4a');
    this.missions.abort('Wrecked');
    setTimeout(() => {
      this.money = Math.max(0, this.money - 250);
      this.respawn({ x: ROADS[7] + 12, z: 60, yaw: 0 });
    }, 2600);
  }

  overlay(title, sub, color) {
    const o = document.getElementById('overlay');
    o.innerHTML = `<div class="t" style="color:${color}"></div><div class="s"></div>`;
    o.querySelector('.t').textContent = title;
    o.querySelector('.s').textContent = sub;
    o.className = 'show';
    this.busy = true;
    setTimeout(() => { o.className = ''; this.busy = false; }, 3600);
  }

  respawn(at) {
    const p = this.player;
    if (p.vehicle) { const v = p.vehicle; p.exit(); v.driver = null; }
    p.person.x = at.x; p.person.z = at.z; p.person.y = this.city.groundAt(at.x, at.z);
    p.person.down = 0; p.person.vx = p.person.vz = 0;
    p.person.yaw = at.yaw || 0;
    this.camera.yaw = p.person.yaw;
    this.camera.snapNext = true;
    this.police.reset();
    if (this.auto) this.startAuto();
  }

  // ── demo mode ───────────────────────────────────────────────────────────────────────────
  startAuto() {
    const a = { i: 7, j: 2 }, b = { i: 7, j: 3 };
    const pose = lanePose(a, b, 0.3);
    let car = this.player.vehicle;
    if (!car || car.kind !== 'car' || car.dead) {
      car = new Car(this, 'vela', { ...pose, color: [0xff3e7a, 0x36f1ff, 0xffb000][Math.floor(Math.random() * 3)] });
      this.addVehicle(car);
      this.player.enter(car);
    }
    car.driverAI = new TrafficDriver(car, a, b, { cruise: 26, yieldTo: false });
    car.driverAI.autopilot = true;
    this.autoHeatT = 4;
  }

  // ── traffic ─────────────────────────────────────────────────────────────────────────────
  manageTraffic(dt) {
    const t = this.player.target();
    this.trafficT = (this.trafficT || 0) - dt;
    let count = 0;
    for (let k = this.vehicles.length - 1; k >= 0; k--) {
      const v = this.vehicles[k];
      if (v.driver !== 'npc') continue;
      count++;
      if (Math.hypot(v.x - t.x, v.z - t.z) > 240) { this.removeVehicle(v); count--; }
    }
    if (count < this.Q.traffic && this.trafficT <= 0) {
      this.trafficT = 0.25;
      const i = Math.floor(Math.random() * N), j = Math.floor(Math.random() * N);
      const nb = neighbours(i, j);
      const [ni, nj] = nb[Math.floor(Math.random() * nb.length)];
      const pose = lanePose({ i, j }, { i: ni, j: nj }, 0.2 + Math.random() * 0.5);
      const d = Math.hypot(pose.x - t.x, pose.z - t.z);
      if (d < 70 || d > 220) return;
      if (this.vehicles.some((v) => Math.hypot(v.x - pose.x, v.z - pose.z) < 9)) return;
      const car = new Car(this, TRAFFIC_TYPES[Math.floor(Math.random() * TRAFFIC_TYPES.length)], pose);
      car.driver = 'npc';
      car.driverAI = new TrafficDriver(car, { i, j }, { i: ni, j: nj });
      const sp = car.driverAI.cruise * 0.8;
      car.vx = Math.sin(pose.yaw) * sp; car.vz = Math.cos(pose.yaw) * sp;
      this.addVehicle(car);
    }
  }

  /** Car-to-car contact: two circles per car, momentum exchange along the contact normal. */
  collideCars() {
    const V = this.vehicles;
    const a = [0, 0, 0, 0], b = [0, 0, 0, 0];
    for (let i = 0; i < V.length; i++) {
      const A = V[i];
      if (A.kind !== 'car' || A.held) continue;
      for (let j = i + 1; j < V.length; j++) {
        const B = V[j];
        if (B.kind !== 'car' || B.held) continue;
        if (Math.abs(A.x - B.x) > 7 || Math.abs(A.z - B.z) > 7) continue;
        A.circles(a); B.circles(b);
        for (let p = 0; p < 2; p++) for (let q = 0; q < 2; q++) {
          const dx = b[q * 2] - a[p * 2], dz = b[q * 2 + 1] - a[p * 2 + 1];
          const d = Math.hypot(dx, dz), r = A.radius + B.radius;
          if (d >= r || d < 1e-4) continue;
          const nx = dx / d, nz = dz / d, pen = r - d;
          const ma = A.spec.mass, mb = B.spec.mass, tot = ma + mb;
          A.x -= nx * pen * (mb / tot); A.z -= nz * pen * (mb / tot);
          B.x += nx * pen * (ma / tot); B.z += nz * pen * (ma / tot);
          const rel = (B.vx - A.vx) * nx + (B.vz - A.vz) * nz;
          if (rel < 0) {
            const j2 = (-(1 + 0.3) * rel) / (1 / ma + 1 / mb);
            A.vx -= (j2 / ma) * nx; A.vz -= (j2 / ma) * nz;
            B.vx += (j2 / mb) * nx; B.vz += (j2 / mb) * nz;
            const imp = -rel;
            if (imp > 3) this.onCrash(A, B, imp, (a[p * 2] + b[q * 2]) / 2, (a[p * 2 + 1] + b[q * 2 + 1]) / 2, 0.7);
            if (imp > 9) { A.damage((imp - 9) * 1.6 * (mb / tot) * 2); B.damage((imp - 9) * 1.6 * (ma / tot) * 2); }
          }
        }
      }
    }
  }

  /** Tests: advance the simulation n seconds without waiting for frames. */
  simulate(sec, dt = 1 / 30) { for (let t = 0; t < sec; t += dt) this.update(dt); }

  // ── frame ───────────────────────────────────────────────────────────────────────────────
  update(dt) {
    const input = this.input;
    input.poll();
    if (input.hit('Escape')) this.onPause?.();
    if (input.hit('KeyC')) this.camera.cycle();
    if (input.hit('KeyT')) this.cycleTime?.();
    if (this.paused) { input.endFrame(); return; }
    dt = Math.min(dt, 1 / 30);
    this.time += dt;
    const t0 = this.player.target();
    this.sky.update(dt, t0);
    this.night = this.sky.night;
    // bloom keys off scene-referred light, so its threshold follows exposure: by day only sun
    // glints and chrome flare, after dark the neon, lamps and lit windows do
    this.stage.post.threshold = 1.25 / this.stage.renderer.toneMappingExposure;

    if (!this.busy) {
      this.player.update(dt, input);
      if (input.action && !this.auto) this.missions.tryStart();
    }
    if (this.auto) this.updateAuto(dt);

    for (const v of this.vehicles) {
      if (v.held) continue; // in a tractor beam or mid-air: the gadgets move it
      if (v.driverAI && v.driver !== 'cop' && v.driver !== 'racer' && !v.dead) v.driverAI.update(dt, this);
      if (!v.dead || v.kind === 'heli') v.update(dt, this.city);
      else if (v.kind === 'car') { v.vy = (v.vy || 0) - 18 * dt; v.y = Math.max(this.city.groundAt(v.x, v.z), v.y + v.vy * dt); }
    }
    this.collideCars();
    this.manageTraffic(dt);
    this.peds.update(dt, t0);
    this.police.update(dt);
    this.missions.update(dt);
    this.gadgets.update(dt, this.busy ? null : input);
    if (!this.player.vehicle) this.player.person.animate(dt);
    this.player.person.sync();
    this.vehicleFX(dt);
    this.fx.update(dt);
    this.fx.setScale(this.stage.canvas.height, this.stage.cam.fov);
    this.camera.update(dt, this, this.auto ? null : input);
    this.city.update(dt, this.time, this.night);
    for (const v of this.vehicles) v.sync(this.time);
    this.updateHeadlights();
    this.hud.update(dt);
    // audio mix
    const pv = this.player.vehicle;
    let sirenDist, copHeliDist;
    const t = this.player.target();
    for (const c of this.police.cars) { const d = Math.hypot(c.x - t.x, c.z - t.z); sirenDist = Math.min(sirenDist ?? 1e9, d); }
    if (this.police.heli) copHeliDist = Math.hypot(this.police.heli.x - t.x, this.police.heli.y - (t.y || 0), this.police.heli.z - t.z);
    this.audio?.update(dt, {
      car: pv?.kind === 'car' ? pv : null, heli: pv?.kind === 'heli' ? pv : null,
      sirenDist, copHeliDist, inVehicle: !!pv, beach: clamp(1 - Math.abs(t.x - 325) / 70, 0, 1),
    });
    input.endFrame();
  }

  updateAuto(dt) {
    // keep a chase going in demo mode
    this.autoHeatT -= dt;
    if (this.autoHeatT <= 0 && this.police.heat < 2) { this.police.crime('Demo: police pursuit', 2 + Math.floor(Math.random() * 2)); }
    if (this.autoHeatT <= 0) this.autoHeatT = 20;
    const v = this.player.vehicle;
    if (v && v.driverAI?.autopilot) {
      v.health = Math.max(v.health, 70); // the demo car shrugs off the ramming
      v.driverAI.update(dt, this);
      // never stop for long in demo mode
      v.ctl.handbrake = false;
      if (v.speed < 2) { this.autoStuck = (this.autoStuck || 0) + dt; } else this.autoStuck = 0;
      if (this.autoStuck > 2.5) { v.ctl.throttle = -1; v.ctl.steer = -v.ctl.steer; }
      if (this.autoStuck > 4) {
        // re-join the street grid from wherever we ended up
        this.autoStuck = 0;
        const a = nearestNode(v.x, v.z);
        const nb = neighbours(a.i, a.j);
        let best = nb[0], bd = -2;
        for (const n of nb) { const p = nodePos(n[0], n[1]); const d = ((p.x - v.x) * v.fwdX + (p.z - v.z) * v.fwdZ) / (Math.hypot(p.x - v.x, p.z - v.z) || 1); if (d > bd) { bd = d; best = n; } }
        v.driverAI = new TrafficDriver(v, a, { i: best[0], j: best[1] }, { cruise: 26, yieldTo: false });
        v.driverAI.autopilot = true;
      }
    }
  }

  /** Skid marks, tyre smoke, exhaust, damage smoke and fire, rotor dust. */
  vehicleFX(dt) {
    const t = this.player.target();
    for (const v of this.vehicles) {
      const d = Math.hypot(v.x - t.x, v.z - t.z);
      if (d > 120) continue;
      if (v.kind === 'car') {
        const rx = -v.fwdZ, rz = v.fwdX;
        const back = v.spec.L * 0.31;
        if (v.slip > 4.5 && v.y < 0.4 && !v.dead) {
          for (const s of [-1, 1]) {
            const wx = v.x - v.fwdX * back + rx * s * (v.spec.W / 2 - 0.15), wz = v.z - v.fwdZ * back + rz * s * (v.spec.W / 2 - 0.15);
            this.fx.skid(v.id * 2 + (s > 0 ? 1 : 0), wx, wz, v.y);
            this.fx.tyreSmoke(wx, wz, clamp((v.slip - 4.5) / 8, 0, 0.8));
          }
        } else { this.fx.endSkid(v.id * 2); this.fx.endSkid(v.id * 2 + 1); }
        if (v.driver && !v.dead && Math.random() < 0.15 && d < 40) this.fx.exhaust(v.x - v.fwdX * (v.spec.L / 2 + 0.1) + rx * 0.5, v.y + 0.35, v.z - v.fwdZ * (v.spec.L / 2 + 0.1) + rz * 0.5);
        const hx = v.x + v.fwdX * v.spec.L * 0.35, hz = v.z + v.fwdZ * v.spec.L * 0.35;
        if (v.health < 45 && Math.random() < (v.dead ? 0.5 : 0.3)) this.fx.damageSmoke(hx, v.y + 1.1, hz, v.health < 20 || v.dead);
        if ((v.health <= 0 && !v.dead) || (v.dead && this.time % 1 < 0.6)) for (let k = 0; k < 2; k++) this.fx.fire(hx, v.y + 1, hz);
        if (v.y < SEA_Y + 0.2 && v.speed > 3 && Math.random() < 0.3) this.fx.splash(v.x, SEA_Y, v.z);
      } else if (v.kind === 'heli') {
        const h = v.y - this.city.surfaceAt(v.x, v.z, 1);
        if (v.spool > 0.5 && h < 14 && Math.random() < 0.5) this.fx.dust(v.x, v.y - h, v.z, clamp(1 - h / 14, 0, 1) * v.spool);
        if (v.health < 40 && Math.random() < 0.4) this.fx.damageSmoke(v.x, v.y + 2, v.z, v.health < 20);
        if (v.health <= 0) this.fx.fire(v.x, v.y + 1.8, v.z);
      }
    }
  }

  /** One real spotlight pair for the player's car at night (others use emissive lamps only). */
  updateHeadlights() {
    if (!this.headlight) {
      this.headlight = new THREE.SpotLight(0xfff1d8, 0, 70, 0.55, 0.5, 1.4);
      this.headlight.castShadow = false;
      this.scene.add(this.headlight, this.headlight.target);
    }
    const v = this.player.vehicle;
    const L = this.headlight;
    if (v && v.kind === 'car' && !v.dead && this.night > 0.1) {
      L.intensity = 260 * this.night;
      L.position.set(v.x + v.fwdX * 2.2, v.y + 0.8, v.z + v.fwdZ * 2.2);
      L.target.position.set(v.x + v.fwdX * 22, v.y - 1.5, v.z + v.fwdZ * 22);
      L.target.updateMatrixWorld();
    } else if (v && v.kind === 'heli' && this.night > 0.1) {
      L.intensity = 900 * this.night;
      L.position.set(v.x + v.fwdX * 2, v.y, v.z + v.fwdZ * 2);
      L.target.position.set(v.x + v.fwdX * 30, this.city.surfaceAt(v.x, v.z), v.z + v.fwdZ * 30);
      L.target.updateMatrixWorld();
    } else L.intensity = 0;
  }
}

export { EDGE, nodePos };
