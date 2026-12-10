// The game: owns the city, sky, vehicles, people, police and missions, and runs one frame.

import * as THREE from 'three';
import { clamp, rng } from './util.js';
import { City, ROADS, N, LANE, neighbours, nodePos, nearestNode, SEA_Y, EDGE } from './city.js';
import { Daylight } from './sky.js';
import { Car, Heli, TRAFFIC_TYPES } from './vehicles.js';
import { Boat, BOATS } from './boats.js';
import { PAINTS, repaint } from './vehicles.js';
import { Person, Pedestrians, randomLook } from './people.js';
import { Gadgets } from './gadgets.js';
import { Parkour, ParkourDemo } from './parkour.js';
import { TrafficDriver, lanePose } from './ai.js';
import { Police } from './police.js';
import { FX } from './fx.js';
import { Missions } from './missions.js';
import { ChaseCam } from './camera.js';
import { HUD } from './hud.js';
import { Phone } from './phone.js';
import { Wildlife } from './wildlife.js';
import { Beach } from './beach.js';
import { STATIONS } from './audio.js';
import { Trailer } from './trailer.js';
import { Tips } from './tips.js';

// ultra adds ambient occlusion, a wider 4K shadow map and denser streets on top of high's
// clouds, film grade and atmospheric haze
const QUALITY = {
  ultra: { shadow: 4096, span: 110, bloom: true, ao: true, grade: true, clouds: true, eye: 3840, traffic: 28, sharpen: 0.6 },
  high: { shadow: 2048, span: 80, bloom: true, ao: false, grade: true, clouds: true, eye: 3200, traffic: 24, sharpen: 0.5 },
  medium: { shadow: 1024, span: 70, bloom: true, ao: false, grade: true, clouds: true, eye: 2560, traffic: 18, sharpen: 0.4 },
  low: { shadow: 0, span: 70, bloom: false, ao: false, grade: false, clouds: false, eye: 1600, traffic: 12 },
};

// ── heroes ──────────────────────────────────────────────────────────────────────────────────
// Two original heroes; X switches between them. Kai starts on Shoreline Boulevard in a Vela GT,
// Rio down at the marina with the jet skis.
export const HEROES = [
  { name: 'Kai', color: '#36f1ff', look: { build: 'm', skin: 0xc68642, hair: 0x1a1110, eye: '#2a1a10', hairStyle: 'short', topType: 'jacket', top: 0x1f8a8a, inner: 0xffffff, bottomType: 'jeans', bottom: 0x22283a, shoes: 0xffffff, h: 1.02, stubble: true } },
  { name: 'Rio', color: '#ff4f8b', look: { build: 'f', skin: 0x8d5524, hair: 0x2b1a12, eye: '#3b2414', hairStyle: 'ponytail', topType: 'tank', top: 0xff4f8b, inner: 0xffffff, bottomType: 'shorts', bottom: 0xf2efe6, shoes: 0xffd166, h: 0.99, shades: true, lips: '#b5465a' } },
];

// ── player ──────────────────────────────────────────────────────────────────────────────────
class Player {
  constructor(game, hero = HEROES[0]) {
    this.game = game;
    this.hero = hero;
    this.name = hero.name;
    this.color = hero.color;
    this.person = new Person(hero.look);
    this.mode = 'foot';
    this.vehicle = null;
    this.heat = 0; // heat this hero carries while the other one is played
    this.parkour = new Parkour(game, this.person);
    game.scene.add(this.person.group);
  }

  get active() { return this.game.player === this; }

  /** Sit on a bench or stretch out on a lounger (props from city.propSlots). */
  sit(seat) {
    this.seat = seat;
    const p = this.person;
    this.game.hud.toast(seat.kind === 'lounge' ? '😎 Soaking up the sun · move to get up' : '🪑 Taking a breather · move to get up');
    p.vx = p.vz = 0;
    this.parkour.reset();
  }

  standUp() {
    const p = this.person, s = this.seat;
    this.seat = null;
    p.riding = null;
    // step off the front of it
    p.x = s.x + Math.sin(s.rot) * 0.9; p.z = s.z + Math.cos(s.rot) * 0.9;
    p.y = this.game.city.groundAt(p.x, p.z);
    p.grounded = true;
  }

  holdSeat(dt) {
    const p = this.person, s = this.seat;
    p.riding = s.kind;
    p.x = s.x - Math.sin(s.rot) * (s.kind === 'lounge' ? 0.3 : 0.12); p.z = s.z - Math.cos(s.rot) * (s.kind === 'lounge' ? 0.3 : 0.12);
    p.y = s.y + (s.kind === 'lounge' ? 0.02 : 0); p.yaw = s.rot; p.vx = p.vz = 0; p.vy = 0;
    p.animate(dt);
    p.sync();
  }

  /** The hero you're not playing: stands, falls and swims under gravity, or waits in a vehicle. */
  idle(dt) {
    const p = this.person;
    if (!this.vehicle) {
      if (p.down > 0) this.walk(dt, { x: 0, y: 0, sprint: false, jump: false });
      else this.parkour.step(dt, { x: 0, y: 0, sprint: false, jump: false }, 0);
      p.animate(dt);
    } else if (this.vehicle.kind === 'boat') p.animate(dt);
    p.sync();
  }

  target() {
    const v = this.vehicle;
    const o = this._t || (this._t = {});
    if (v) {
      o.x = v.x; o.y = v.y; o.z = v.z; o.vx = v.vx; o.vz = v.vz; o.speed = v.speed;
      o.onFoot = false; o.inAir = (v.kind === 'heli' || v.kind === 'boat') && !v.grounded;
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
      if (v.spec.police) g.police.report('Stole a police car', 2, v);
      else g.police.report('Carjacking', 1, v);
      if (v.driver === 'cop') g.police.cars = g.police.cars.filter((c) => c !== v);
    } else if (v.kind === 'car' && v.spec.police) g.police.report('Stole a police car', 2, v);
    else if (v.kind === 'heli' && v.police) g.police.report('Stole a police helicopter', 2, v);
    this.parkour.reset();
    v.driver = this.active ? 'player' : 'idle';
    v.driverAI = null;
    v.siren = false;
    v.parked = false;
    this.vehicle = v;
    this.mode = v.kind;
    const per = this.person;
    if (v.kind === 'boat') {
      // the hero rides in the open: parented to the seat, posed sitting or standing
      v.model.seat.add(per.group);
      per.x = per.y = per.z = 0; per.yaw = 0; per.vx = per.vz = per.vy = 0;
      per.riding = v.model.pose || v.spec.pose; per.rideBoat = v; per.swimming = false;
    } else per.group.visible = false;
    g.audio?.blip(660, 0.08);
    const L = (a) => g.input.label(a);
    if (g.auto) { /* quiet in demo mode */ } else if (v.kind === 'car') g.hud.toast(`${v.spec.name} · ${L('radio')}: radio (${STATIONS[g.audio?.station ?? 0].name})`);
    else if (v.kind === 'boat') g.hud.toast(`${v.spec.name} · ${L('drive')} throttle, ${L('steer')} steer, ${L('slide')} power-slide · hit the orange ramps!`);
    else g.hud.toast(`Helicopter · ${L('up')} up, ${L('down')} down, ${g.input.usingPad ? 'left stick' : 'W/S'} fly, ${L('strafe')} strafe`);
  }

  exit() {
    const v = this.vehicle;
    if (!v) return;
    if (v.kind === 'heli' && !v.grounded) { this.game.hud.toast('Land first', 'warn'); return; }
    const p = this.person;
    let lx = v.fwdZ, lz = -v.fwdX;
    const off = v.kind === 'heli' ? 2.6 : v.spec.W / 2 + 0.7;
    if (v.kind === 'boat') {
      // step off onto a dock if one side has one, else drop into the water
      this.game.scene.add(p.group);
      p.riding = null; p.rideBoat = null;
      const city = this.game.city;
      if (city.waterAt(v.x + lx * off, v.z + lz * off, 0.25) !== null && city.waterAt(v.x - lx * off, v.z - lz * off, 0.25) === null) { lx = -lx; lz = -lz; }
    }
    p.x = v.x + lx * off; p.z = v.z + lz * off;
    const res = this.game.city.collideCircle(p.x, p.z, 0.4, v.y, true);
    if (res) { p.x = res.x; p.z = res.z; }
    p.y = v.kind === 'boat' ? Math.max(v.y + 0.3, this.game.city.groundAt(p.x, p.z)) : v.y;
    p.yaw = v.yaw;
    p.vx = v.vx * 0.5; p.vz = v.vz * 0.5;
    if (v.speed > 9 && v.kind === 'car') { p.down = 1.4; p.vy = 2; } // bailed out at speed
    v.driver = null;
    v.ctl.throttle = 0; v.ctl.steer = 0;
    this.vehicle = null;
    this.mode = 'foot';
    p.group.visible = true;
    this.parkour.reset();
    this.autoRun = false;
    p.grounded = true; p.vy = p.down > 0 ? p.vy : 0;
    if (!this.game.auto && !this.footTips) { this.footTips = true; const L = (a) => this.game.input.label(a); this.game.hud.toast(`On foot · ${L('sprint')} sprint (watch your stamina) · ${L('autorun')} auto-run · ${L('walk')} walk · ${L('jump')} twice: flip · run at a wall: climb`); }
  }

  update(dt, input) {
    const g = this.game;
    const v = this.vehicle;
    if (g.trailer?.active) {
      // the attract-loop trailer scripts the hero (boats and the Vela are driven in trailer.js)
      const c = g.trailer.footControl();
      if (c && !this.vehicle) this.walk(dt, c);
      return;
    }
    if (g.auto) {
      // demo mode: the parkour routine drives the hero while out of the car
      const c = g.parkourDemo.control(dt);
      if (c && !this.vehicle) this.walk(dt, c);
      return;
    }
    if (input.use) {
      if (this.seat) this.standUp();
      else if (v) this.exit();
      else { const n = g.nearestVehicle(); if (n) this.enter(n); else { const s = g.nearestSeat(); if (s) this.sit(s); } }
    }
    if (this.seat) {
      const c = input.foot();
      if (Math.hypot(c.x, c.y) > 0.3 || c.jump || this.game.police.heat > 0) this.standUp();
      else { this.holdSeat(dt); return; }
    }
    // the first time you walk up to a bench or lounger, say you can use it
    if (!v && !this.seatHinted && (this.seatScan = (this.seatScan ?? 0) - dt) <= 0) {
      this.seatScan = 0.5;
      if (!g.nearestVehicle() && g.nearestSeat()) { this.seatHinted = true; g.hud.toast(`${g.input.label('use')}: sit down (benches and sun loungers)`); }
    }
    // radio: R, or the D-pad ◀▶ in a car (on foot and in other vehicles the D-pad picks gadgets)
    const rd = input.hit('KeyR') || input.padHit(15) ? 1 : input.padHit(14) ? -1 : 0;
    if (rd && v?.kind === 'car' && !input.uiCapture) {
      const name = g.audio.setStation((g.audio.station + rd + STATIONS.length) % STATIONS.length);
      g.hud.toast('📻 ' + name);
    }
    if (input.hit('KeyH') && v?.kind === 'car') g.audio?.horn();
    if (this.vehicle?.kind === 'car' || this.vehicle?.kind === 'boat') Object.assign(this.vehicle.ctl, input.car());
    else if (this.vehicle?.kind === 'heli') Object.assign(this.vehicle.ctl, input.heli());
    else {
      const c = input.foot();
      if (c.autorun) { this.autoRun = !this.autoRun; g.hud.toast(this.autoRun ? `🏃 Auto-run on · steer with ${g.input.label('move')} · ${g.input.label('autorun')} or back to stop` : '🏃 Auto-run off'); }
      if (c.walkToggle) { this.walking = !this.walking; g.hud.toast(this.walking ? '🚶 Walking' : '🏃 Jogging'); }
      if (this.autoRun) {
        if (c.y < -0.5) this.autoRun = false; // pulling back stops it
        else c.y = Math.max(c.y, 1 - Math.abs(c.x) * 0.3);
      }
      c.walk = (this.walking || c.light) && !c.sprint;
      this.walk(dt, c);
    }
  }

  walk(dt, c) {
    const g = this.game, p = this.person;
    if (p.down > 0) {
      p.down -= dt;
      p.vy -= 18 * dt; p.y += p.vy * dt;
      p.x += p.vx * dt; p.z += p.vz * dt;
      p.vx *= Math.exp(-dt * 2); p.vz *= Math.exp(-dt * 2);
      const gy = this.parkour.floorAt(p.x, p.z, p.y);
      if (p.y < gy) { p.y = gy; p.vy = 0; }
      this.parkour.reset();
      return;
    }
    if (g.aiming) c = { ...c, sprint: false }; // walk while aiming
    this.parkour.step(dt, c, g.camera.yaw + g.camera.orbit);
    // aiming: face where the camera looks (strafing), so gadgets fire from the hero at the crosshair
    if (g.aiming && !this.parkour.act) p.yaw = g.camera.yaw + g.camera.orbit;
    // a sprinting shoulder-barge knocks people over (cartoon: they get back up)
    const sp = Math.hypot(p.vx, p.vz);
    if (sp > 6 && !p.swimming) {
      for (const q of g.peds.list) {
        if (q.down > 0 || Math.abs(q.x - p.x) > 1 || Math.abs(q.z - p.z) > 1 || Math.hypot(q.x - p.x, q.z - p.z) > 0.85 || Math.abs(q.y - p.y) > 1) continue;
        g.peds.knock(q, { vx: p.vx * 0.7, vz: p.vz * 0.7, speed: 5 });
        g.audio?.thud();
      }
    }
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
    this.players = HEROES.map((h) => new Player(this, h));
    this.player = this.players[0];
    this.peds = new Pedestrians(this);
    this.police = new Police(this);
    this.tips = new Tips(this);
    this.onWinded = () => this.tips.onWinded();
    this.hud = new HUD(this);
    this.phone = new Phone(this);
    this.onEvent = (kind, info) => this.phone.event(kind, info);
    this.missions = new Missions(this);
    this.gadgets = new Gadgets(this);
    this.parkourDemo = new ParkourDemo(this);
    this.wildlife = new Wildlife(this);
    this.beach = new Beach(this);
    this.trailer = new Trailer(this);

    // parked cars, police cruisers at HQ, helicopters on their pads
    const S = this.city.spawns;
    for (const p of S.parked) { const c = new Car(this, this.r.pick(TRAFFIC_TYPES), p); c.parked = true; this.addVehicle(c); }
    for (const p of S.policeCars) { const c = new Car(this, 'patrol', p); c.parked = true; this.addVehicle(c); }
    for (const h of S.helis) this.addVehicle(new Heli(this, h));
    for (const b of S.boats) this.addVehicle(new Boat(this, b.type, b));

    // start: on Shoreline Boulevard at golden hour, in a Vela GT
    const start = new Car(this, 'vela', { x: ROADS[7] - LANE, z: -110, yaw: 0, color: 0xff3e7a });
    start.fuel = 1;
    this.addVehicle(start);
    this.player.person.x = start.x; this.player.person.z = start.z;
    this.player.enter(start);
    this.camera.yaw = start.yaw;
    this.camera.pos.set(start.x, 4, start.z - 9);
    this.spawnPoint = { x: ROADS[7] + 12, z: -100 };
    // Rio waits on the marina jetty
    const rio = this.players[1].person;
    rio.x = 336; rio.z = 38; rio.y = this.city.groundAt(336, 38); rio.yaw = Math.PI / 2;
    rio.sync();

    if (this.auto) this.startAuto();
    if (opts.heat) this.police.crime('Test heat', opts.heat);
  }

  addVehicle(v) { this.vehicles.push(v); this.scene.add(v.group); }

  removeVehicle(v) {
    if (this.players.some((p) => p.vehicle === v)) return;
    const i = this.vehicles.indexOf(v);
    if (i >= 0) this.vehicles.splice(i, 1);
    this.scene.remove(v.group);
  }

  copNear(r) {
    const t = this.player.target();
    return this.police.cars.some((c) => Math.hypot(c.x - t.x, c.z - t.z) < r) ||
      this.vehicles.some((v) => v.kind === 'car' && v.spec.police && v.driver && Math.hypot(v.x - t.x, v.z - t.z) < r);
  }

  /** A free bench or lounger within reach of the on-foot hero, or null. */
  nearestSeat() {
    const p = this.player.person, S = this.city.propSlots;
    let best = null, bd = 1.6;
    for (const [name, kind] of [['bench', 'bench'], ['lounger', 'lounge']]) {
      for (const t of S[name] || []) {
        const d = Math.hypot(t.x - p.x, t.z - p.z);
        if (d < bd && Math.abs(t.y - p.y) < 1) { bd = d; best = { x: t.x, y: t.y, z: t.z, rot: t.rot, kind }; }
      }
    }
    return best;
  }

  nearestVehicle() {
    const p = this.player.person;
    let best = null, bd = 1e9;
    for (const v of this.vehicles) {
      if (v.dead || v.health <= 0 || v.driver === 'idle') continue;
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

  /** Stunts (big air off a ramp, a dive into the sea): a cash bonus, a toast, and the feed. */
  onStunt(kind, info = {}) {
    let text, cash = 0;
    if (kind === 'air') { text = `Big air! ${info.air.toFixed(1)} s`; cash = Math.round(info.air * 120); }
    else if (kind === 'dive') { text = `${info.flip ? 'Flip dive' : 'Dive'}! ${Math.round(info.h)} m`; cash = Math.round(info.h * 15) * (info.flip ? 2 : 1); }
    else text = info.text || kind;
    if (!this.auto && cash) this.money += cash;
    this.hud.toast(`🌊 ${text}${cash && !this.auto ? `  +$${cash}` : ''}`, 'good');
    this.audio?.sweep(500, 1200, 0.3, 'triangle', 0.05);
    this.missions.active?.onStunt?.(kind, info);
    this.onEvent?.(kind, info);
  }

  onPedHit(p, v) {
    this.audio?.thud();
    if (v === this.player.vehicle) this.police.report('Hit a pedestrian', 1, p);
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
    for (const h of this.players) if (h !== this.player && h.vehicle === v) { h.exit(); h.person.down = 3; }
    if (v.driver === 'cop') { this.police.crime('Destroyed a police vehicle', Math.min(5, this.police.heat + 1)); this.onEvent?.('copwreck', {}); }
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
    p.parkour.reset();
    this.camera.yaw = p.person.yaw;
    this.camera.snap = true;
    this.police.reset();
    if (this.auto) this.startAuto();
  }

  // ── fuel ────────────────────────────────────────────────────────────────────────────────
  /** The fuel stop for the hero's current ride, if one is in reach. */
  fuelStop() {
    const v = this.player.vehicle;
    if (!v || v.dead) return null;
    for (const s of this.city.fuelStops) if (s.kind === v.kind && Math.hypot(v.x - s.x, v.z - s.z) < s.r) return s;
    return null;
  }

  /** Throttle burns fuel (a full tank is a few minutes of flat-out driving); E at a pump refills it. */
  updateFuel(dt) {
    const v = this.player.vehicle;
    this.fuelPrompt = null;
    if (!v || v.dead || this.auto) return;
    const before = v.fuel;
    const use = v.kind === 'heli' ? (v.spool > 0.5 ? 1 / 170 : 0) : Math.abs(v.ctl.throttle) / (v.kind === 'boat' ? 150 : 210);
    if (!this.refuel) v.fuel = Math.max(0, v.fuel - use * dt);
    if (before > 0.15 && v.fuel <= 0.15) this.hud.toast('⛽ Low fuel · Sunfuel stations are on the map (phone)', 'warn');
    if (before > 0 && v.fuel <= 0) this.hud.toast(v.kind === 'heli' ? '⛽ Out of fuel: set it down!' : '⛽ Out of fuel', 'heat');
    const R = this.refuel;
    if (R) {
      if (R.v !== v || v.speed > 3) { this.refuel = null; return; }
      R.t += dt;
      v.fuel = Math.min(1, R.f0 + (1 - R.f0) * Math.min(1, R.t / 2.2));
      if (R.t >= 2.2) { this.refuel = null; this.money = Math.max(0, this.money - R.cost); this.hud.toast(`⛽ Full tank  −$${R.cost}`, 'good'); this.audio?.cash?.(); }
      return;
    }
    const s = this.fuelStop();
    if (s && v.fuel < 0.97) this.fuelPrompt = `${this.input.label('action')} · Refuel ($${Math.ceil((1 - v.fuel) * 90)})`;
  }

  tryRefuel() {
    const v = this.player.vehicle;
    if (!v || this.refuel || !this.fuelStop() || v.fuel >= 0.97) return;
    if (v.speed > 2) { this.hud.toast('Stop at the pump first', 'warn'); return; }
    this.refuel = { v, t: 0, f0: v.fuel, cost: Math.ceil((1 - v.fuel) * 90) };
    this.hud.toast('⛽ Refuelling…');
    this.audio?.blip(330, 0.3, 0.05);
  }

  /**
   * The Spray Shack: roll up to its door slowly in a car for a $250 respray. A new colour
   * scrubs the description; if no cop can see you go in, the heat goes with it.
   */
  sprayShack(dt) {
    const S = this.city.spray, v = this.player.vehicle;
    this.sprayT = Math.max(0, (this.sprayT || 0) - dt);
    if (!S || !v || v.kind !== 'car' || v.dead || this.auto) return;
    const d = Math.hypot(v.x - S.x, v.z - S.z);
    if (d > S.r) { this.sprayHint = false; return; }
    if (!this.sprayHint) { this.sprayHint = true; this.hud.toast('Spray Shack · stop here for a $250 respray'); }
    if (v.speed > 2.5 || this.sprayT > 0) return;
    this.sprayT = 10;
    let hex = v.color;
    while (hex === v.color) hex = PAINTS[Math.floor(Math.random() * PAINTS.length)];
    repaint(v.model, hex);
    v.color = hex;
    this.money = Math.max(0, this.money - 250);
    for (let k = 0; k < 40; k++) {
      const c = new THREE.Color(hex);
      this.fx.smoke.emit(v.x + (Math.random() - 0.5) * 4, v.y + Math.random() * 2, v.z + (Math.random() - 0.5) * 4, (Math.random() - 0.5) * 3, 1 + Math.random() * 2, (Math.random() - 0.5) * 3,
        { life: 1.6, size: 0.6, size1: 3, color: [c.r, c.g, c.b], alpha: 0.5, drag: 1.5 });
    }
    this.audio?.splat?.();
    const P = this.police;
    P.desc = null;
    P.cancelCall();
    if (P.heat > 0 && !P.seen) { P.clear('Fresh paint: the police lost you'); this.onEvent?.('respray', { escaped: true }); }
    else if (P.heat > 0) { this.hud.toast('Fresh paint, but they saw you go in!', 'heat'); this.onEvent?.('respray', {}); }
    else { this.hud.toast('Fresh paint  −$250', 'good'); this.onEvent?.('respray', {}); }
  }

  // ── hero switch ─────────────────────────────────────────────────────────────────────────
  /**
   * Hand control to the other hero. The camera lifts straight up off the one you leave, pans
   * across the island high overhead and drops onto the other (camera.js `sw`). The hero you leave
   * keeps their own heat: the police lose track of you, but it's waiting when you switch back.
   */
  switchHero(force = false) {
    if (this.camera.sw || (this.busy && !force)) return false;
    if (this.missions.active && !this.missions.active.allowSwitch && !force) { this.hud.toast('Finish the mission first', 'warn'); return false; }
    const from = this.player, to = this.players.find((p) => p !== from);
    const fv = from.vehicle;
    if (fv) {
      fv.driver = 'idle';
      if (fv.kind === 'heli') Object.assign(fv.ctl, { fwd: 0, strafe: 0, turn: 0, lift: 0 });
      else Object.assign(fv.ctl, { throttle: 0, steer: 0, handbrake: fv.kind === 'car' });
      fv.driverAI = null;
    } else from.person.vx = from.person.vz = 0;
    if (!this.auto) {
      from.heat = this.police.heat;
      if (this.police.heat) this.police.clear();
    }
    const fromT = { ...from.target() };
    this.player = to;
    if (to.vehicle) to.vehicle.driver = 'player';
    this.camera.startSwitch(fromT, this);
    this.hud.banner(to.name, to.vehicle ? (to.vehicle.kind === 'heli' ? 'At the controls' : 'Behind the wheel') : 'On foot', 'hero');
    this.audio?.sweep(240, 1400, 1.1, 'sine', 0.06);
    if (to.heat && !this.auto) this.pendingHeat = { t: 1.8, level: to.heat, name: to.name };
    else this.pendingHeat = null;
    to.heat = 0;
    this.onEvent?.('switch', { to: to.name });
    return true;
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
      if ((A.kind !== 'car' && A.kind !== 'boat') || A.held) continue;
      for (let j = i + 1; j < V.length; j++) {
        const B = V[j];
        if (B.kind !== A.kind || B.held) continue;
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
    // the gadget wheel slows the world down while you pick
    if (this.gadgets.wheelOpen) dt *= 0.25;
    this.time += dt;
    const per = this.player.person;
    this.aiming = this.player.mode === 'foot' && !this.auto && !this.busy && !this.camera.sw && input.aimHeld &&
      !per.swimming && !(per.down > 0) && !this.player.parkour.act && !this.phone.open;
    const t0 = this.player.target();
    this.sky.update(dt, t0);
    this.night = this.sky.night;
    // bloom keys off scene-referred light, so its threshold follows exposure: by day only sun
    // glints and chrome flare, after dark the neon, lamps and lit windows do
    this.stage.post.threshold = 1.25 / this.stage.renderer.toneMappingExposure;

    if (input.hit('KeyX') || input.padHit(8)) this.switchHero();
    if (this.pendingHeat && (this.pendingHeat.t -= dt) <= 0) { this.police.crime(`${this.pendingHeat.name} is still wanted`, this.pendingHeat.level); this.pendingHeat = null; }
    if (!this.busy && !this.camera.sw) {
      this.player.update(dt, input);
      if (input.action && !this.auto && !this.missions.tryStart()) this.tryRefuel();
    }
    this.updateFuel(dt);
    if (this.trailer.active) this.trailer.update(dt);
    else if (this.auto) this.updateAuto(dt);

    for (const v of this.vehicles) {
      if (v.held) continue; // in a tractor beam or mid-air: the gadgets move it
      if (v.driverAI && v.driver !== 'cop' && v.driver !== 'racer' && !v.dead && !(v === this.player.vehicle && this.parkourDemo.braking)) v.driverAI.update(dt, this);
      if (!v.dead || v.kind === 'heli') v.update(dt, this.city);
      else if (v.kind === 'car') { v.vy = (v.vy || 0) - 18 * dt; v.y = Math.max(this.city.groundAt(v.x, v.z), v.y + v.vy * dt); }
      else if (v.kind === 'boat') { v.y = Math.max(v.water - 3, v.y - dt * 0.35); v.pitch += dt * 0.05; }
    }
    this.collideCars();
    this.manageTraffic(dt);
    this.sprayShack(dt);
    this.peds.update(dt, t0);
    this.wildlife.update(dt);
    this.beach.update(dt);
    this.police.update(dt);
    this.tips.update(dt);
    this.missions.update(dt);
    this.gadgets.update(dt, this.busy ? null : input);
    if (!this.player.vehicle || this.player.vehicle.kind === 'boat') this.player.person.animate(dt);
    this.player.person.sync();
    for (const h of this.players) if (h !== this.player) h.idle(dt);
    this.vehicleFX(dt);
    this.fx.update(dt);
    // controller rumble follows the camera shake (crashes, explosions, landings, gator chomps)
    const sh = this.fx.shake || 0;
    if (sh > (this.lastShake || 0) + 0.05 && !this.trailer.active) input.rumble(Math.min(1, sh * 1.6), Math.min(1, sh), 140 + sh * 300);
    this.lastShake = sh;
    this.fx.setScale(this.stage.canvas.height, this.stage.cam.fov);
    this.camera.update(dt, this, this.auto ? null : input);
    this.city.update(dt, this.time, this.night);
    this.city.seaWater.update(this.time, this.night, this.stage.cam.position, this.vehicles);
    for (const v of this.vehicles) v.sync(this.time);
    this.updateHeadlights();
    this.hud.update(dt);
    this.phone.update(dt, this.auto ? null : input);
    // audio mix
    const pv = this.player.vehicle;
    let sirenDist, copHeliDist;
    const t = this.player.target();
    for (const c of this.police.cars) { const d = Math.hypot(c.x - t.x, c.z - t.z); sirenDist = Math.min(sirenDist ?? 1e9, d); }
    if (this.police.heli) copHeliDist = Math.hypot(this.police.heli.x - t.x, this.police.heli.y - (t.y || 0), this.police.heli.z - t.z);
    this.audio?.update(dt, {
      car: pv?.kind === 'car' || pv?.kind === 'boat' ? pv : null, heli: pv?.kind === 'heli' ? pv : null,
      sirenDist, copHeliDist, inVehicle: !!pv, crowd: this.audio?.crowdLevel ?? 0, beach: Math.max(clamp(1 - Math.abs(t.x - 325) / 70, 0, 1), pv?.kind === 'boat' ? clamp(pv.speed / 20, 0.3, 1) : 0, this.player.person.swimming ? 0.8 : 0),
    });
    if (!pv) this.footAudio(dt, t);
    input.endFrame();
  }

  /** On foot: a footstep each time a foot lands (sand, boards, grass, pavement, shallows), gasps when winded, crowd murmur. */
  footAudio(dt, t) {
    const pp = this.player.person, A = this.audio;
    if (!A?.ctx) return;
    const sp = Math.hypot(pp.vx, pp.vz);
    const half = Math.floor(pp.phase / Math.PI);
    if (half !== this.stepHalf && sp > 0.6 && pp.grounded !== false && !pp.climbing) {
      const x = pp.x, z = pp.z, y = pp.y ?? 0;
      const deck = y > 0.35 && x > EDGE + 4; // pier, jetty, lifeguard decks
      const surface = pp.swimming || (x > EDGE + 4 && y < SEA_Y + 0.2) ? 'water' : deck ? 'wood' : x > EDGE + 6 ? 'sand' : this.city.isGrass?.(x, z) ? 'grass' : 'pave';
      A.step(surface, clamp((sp - 1.5) / 7, 0, 1));
    }
    this.stepHalf = half;
    const pk = this.player.parkour ?? this.parkour;
    this.breathT = (this.breathT ?? 0) - dt;
    if (pk?.winded && this.breathT <= 0) { A.breath(); this.breathT = 0.95; }
    let n = 0;
    for (const q of this.peds.list) if (Math.abs(q.x - t.x) < 16 && Math.abs(q.z - t.z) < 16) n++;
    A.crowdLevel = n / 6;
  }

  updateAuto(dt) {
    // keep a chase going in demo mode
    this.parkourDemo.update(dt);
    this.autoHeatT -= dt;
    if (this.autoHeatT <= 0 && this.police.heat < 2) { this.police.crime('Demo: police pursuit', 2 + Math.floor(Math.random() * 2)); }
    if (this.autoHeatT <= 0) this.autoHeatT = 20;
    const v = this.player.vehicle;
    if (v && v.driverAI?.autopilot) {
      v.health = Math.max(v.health, 70); // the demo car shrugs off the ramming
      if (this.parkourDemo.braking) {
        // pulling over for the parkour break
        v.ctl.throttle = 0; v.ctl.handbrake = false; v.ctl.steer *= 0.3;
        const k = Math.exp(-dt * 1.2); v.vx *= k; v.vz *= k;
        return;
      }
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
      } else if (v.kind === 'boat') {
        if (v.dead) continue;
        const sp = v.speed;
        if (v.air <= 0 && sp > 2.5 && !v.onRamp) {
          // a V of foam peeling off the stern, spray off the bow at speed
          const rx = -v.fwdZ, rz = v.fwdX, back = v.spec.L * 0.48;
          const k = Math.min(1, sp / 25);
          for (const s of [-1, 1]) {
            if (Math.random() < 0.55 + k * 0.4) this.fx.wake(v.x - v.fwdX * back + rx * s * v.spec.W * 0.45, v.y + 0.05, v.z - v.fwdZ * back + rz * s * v.spec.W * 0.45, rx * s * 1.2, rz * s * 1.2, k);
          }
          if (sp > 9 && Math.random() < k) this.fx.spray(v.x + v.fwdX * v.spec.L * 0.35, v.y + 0.3, v.z + v.fwdZ * v.spec.L * 0.35, v.vx, v.vz, k);
          if (v.type !== 'fanboat' && v.driver && Math.random() < 0.5) this.fx.wake(v.x - v.fwdX * back, v.y + 0.1, v.z - v.fwdZ * back, -v.fwdX * 2, -v.fwdZ * 2, k * 1.4);
        }
        if (v.health < 40 && Math.random() < 0.4) this.fx.damageSmoke(v.x, v.y + 1, v.z, v.health < 20);
        if (v.health <= 0) this.fx.fire(v.x, v.y + 0.8, v.z);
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
    if (v && (v.kind === 'car' || v.kind === 'boat') && !v.dead && this.night > 0.1) {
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
