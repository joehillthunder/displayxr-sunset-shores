// The attract loop: a ~64 s in-engine "trailer" that plays on the title screen until someone
// presses a key or touches the screen. It's the live game, not a video, so on a DisplayXR panel
// every beat is woven 3D: the jet ski jumps out of the glass, a car flies over your head.
//
// Each shot is { dur, cap, setup(), tick(dt, t), cam(dt, t) }. Shots move the heroes and props
// around freely (every shot is a cut). The game runs as usual underneath with game.auto set, so
// money, fuel and toasts stay quiet; game.trailer.active routes the hero controls (Player.update),
// the camera (ChaseCam.update) and skips the regular demo director (game.updateAuto).
//
// ?record also saves one loop as a 2D .webm (canvas + captions), for social posts and thumbnails.

import * as THREE from 'three';
import { Car } from './vehicles.js';
import { TrafficDriver, lanePose } from './ai.js';
import { MARSH, COURT, RAMPS, SEA_Y } from './city.js';
import { GADGETS, SHELLS } from './gadgets.js';
import { clamp, lerp } from './util.js';

const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
const ease = (k) => k * k * (3 - 2 * k);

export class Trailer {
  constructor(game) {
    this.game = game;
    this.active = false;
    this.el = document.getElementById('trailer');
    this.capEl = this.el?.querySelector('.tr-cap');
    this.cardEl = this.el?.querySelector('.tr-card');
    this.shots = this.buildShots();
    this.loopLen = this.shots.reduce((s, x) => s + x.dur, 0);
    this.pos = V3(0, 0, 0); this.look = V3(0, 0, 0);
    this.snaps = {};
  }

  // ── start / stop ────────────────────────────────────────────────────────────────────────
  start() {
    const g = this.game;
    if (this.active) return;
    this.active = true;
    this.saved = { onEvent: g.onEvent, skySpeed: g.sky.speed, hour: g.sky.hour, auto: g.auto };
    g.auto = true;
    g.onEvent = () => {}; // the trailer writes its own feed posts
    g.missions.abort?.('');
    g.phone.toggle?.(false);
    g.sky.speed = 0;
    this.el?.classList.remove('hidden');
    document.body.classList.add('trailer');
    this.i = -1; this.t = 0; this.loops = 0;
    this.next();
  }

  /** Hand the island back for play: Kai in his Vela on Shoreline Boulevard, Rio on the jetty. */
  stop() {
    const g = this.game;
    if (!this.active) return;
    this.active = false;
    this.el?.classList.add('hidden');
    document.body.classList.remove('trailer');
    this.caption(null); this.card(null);
    g.onEvent = this.saved.onEvent;
    g.sky.speed = this.saved.skySpeed;
    g.sky.setHour(this.saved.hour);
    g.auto = false;
    g.camera.sw = null;
    g.gadgets.held && g.gadgets.drop();
    g.police.reset();
    g.phone.posts.length = 0; g.phone.queue.length = 0;
    g.phone.card?.classList.remove('show');
    const [kai, rio] = g.players;
    this.setActive(kai);
    this.board(rio, null);
    rio.person.x = 336; rio.person.z = 38; rio.person.y = g.city.groundAt(336, 38); rio.person.yaw = Math.PI / 2;
    rio.person.vx = rio.person.vz = 0; rio.person.down = 0;
    this.restoreBoats();
    const car = this.kaiCar(ROADS_START);
    car.driverAI = null; car.vx = car.vz = 0; car.health = 100; car.fuel = 1;
    car.ctl.throttle = 0; car.ctl.steer = 0;
    this.board(kai, car);
    g.camera.yaw = car.yaw; g.camera.orbit = 0; g.camera.snap = true;
    g.camera.pos.set(car.x - Math.sin(car.yaw) * 9, 4, car.z - Math.cos(car.yaw) * 9);
    if (this.taxi) { g.gadgets.flying = g.gadgets.flying.filter((v) => v !== this.taxi); g.removeVehicle(this.taxi); this.taxi = null; }
    this.recorder?.state === 'recording' && this.recorder.stop();
  }

  // ── helpers ─────────────────────────────────────────────────────────────────────────────
  setActive(pl) {
    const g = this.game, old = g.player;
    if (old !== pl && old.vehicle) old.vehicle.driver = 'idle';
    g.player = pl;
    if (pl.vehicle) pl.vehicle.driver = 'player';
  }

  /** Put a hero in a vehicle (or on foot with v = null), whatever they were doing. */
  board(pl, v) {
    if (pl.vehicle === v) return;
    if (pl.vehicle) {
      const pv = pl.vehicle;
      pv.vx = pv.vz = 0; pv.driverAI = null;
      if (pv.kind === 'heli') pv.grounded = true;
      pl.exit();
      if (pl.vehicle) { pl.vehicle = null; pl.mode = 'foot'; pv.driver = null; } // a heli in the air: force it
    }
    pl.person.down = 0;
    if (v) { if (v.driver === 'npc') v.driver = null; pl.enter(v); }
  }

  boat(type) {
    const g = this.game;
    const b = g.vehicles.find((v) => v.kind === 'boat' && v.type === type && !v.dead);
    if (b && !b.home) b.home = { x: b.x, z: b.z, yaw: b.yaw };
    return b;
  }

  restoreBoats() {
    for (const v of this.game.vehicles) if (v.kind === 'boat' && v.home && !this.game.players.some((p) => p.vehicle === v)) this.place(v, v.home.x, v.home.z, v.home.yaw, 0);
  }

  place(v, x, z, yaw, speed) {
    v.x = x; v.z = z; v.yaw = yaw;
    v.vx = Math.sin(yaw) * speed; v.vz = Math.cos(yaw) * speed;
    v.yawRate = 0; v.vy = 0; v.air = 0; v.onRamp = null;
    if (v.kind === 'boat') v.y = SEA_Y; else v.y = this.game.city.groundAt(x, z);
    v.fuel = 1;
  }

  /** Kai's Vela, rebuilt if it was wrecked, placed on a lane pose. */
  kaiCar(pose, speed = 0) {
    const g = this.game, kai = g.players[0];
    let car = this.car;
    if (!car || car.dead || !g.vehicles.includes(car)) {
      car = kai.vehicle?.kind === 'car' && !kai.vehicle.dead ? kai.vehicle : null;
      if (!car) { car = new Car(g, 'vela', { ...pose, color: 0xff3e7a }); g.addVehicle(car); }
      this.car = car;
    }
    if (car.held) { g.gadgets.held = null; car.held = false; }
    this.place(car, pose.x, pose.z, pose.yaw, speed);
    car.health = 100; car.burning = 0;
    return car;
  }

  autopilot(car, a, b, cruise) {
    car.driverAI = new TrafficDriver(car, a, b, { cruise, yieldTo: false });
    car.driverAI.autopilot = true;
  }

  caption(text, sub = '') {
    this.capText = text;
    if (!this.capEl) return;
    if (!text) { this.capEl.classList.remove('show'); return; }
    this.capEl.innerHTML = '<b></b><span></span>';
    this.capEl.querySelector('b').textContent = text;
    this.capEl.querySelector('span').textContent = sub;
    this.capEl.classList.remove('show');
    void this.capEl.offsetWidth; // restart the slide-in
    this.capEl.classList.add('show');
  }

  card(kind) {
    this.cardKind = kind;
    if (!this.cardEl) return;
    this.cardEl.className = 'tr-card' + (kind ? ' show ' + kind : '');
  }

  /** A feed post with a frame grab from earlier in the loop. */
  post(handle, col, text, img, likes) {
    const ph = this.game.phone;
    const p = { handle, col, text, likes: Math.round(likes * 0.15), target: likes, at: this.game.time, img: img || ph.snapshot(), kind: 'trailer' };
    ph.posts.unshift(p);
    ph.posts.length = Math.min(ph.posts.length, 24);
    ph.showCard(p);
    this.game.audio?.blip(1320, 0.05, 0.04);
  }

  snap(key) { this.snaps[key] = this.game.phone.snapshot(); }

  firework(x, z, h = 26) {
    const g = this.game;
    g.gadgets.shots.push({ kind: 'rocket', x, y: 2, z, vx: (Math.random() - 0.5) * 4, vy: h + Math.random() * 6, vz: (Math.random() - 0.5) * 4, life: 1.1 + Math.random() * 0.4, col: SHELLS[Math.floor(Math.random() * SHELLS.length)] });
    g.audio?.sweep(500, 1900, 0.9, 'triangle', 0.04);
  }

  // ── the shot list ───────────────────────────────────────────────────────────────────────
  buildShots() {
    const T = this, g = () => this.game;
    const kai = () => g().players[0], rio = () => g().players[1];
    const R = RAMPS[2]; // the one off the north beach, facing north
    const lookAt = (v, dy = 1) => V3(v.x, (v.y || 0) + dy, v.z);
    return [
      {
        // golden-hour drone sweep in from the sea onto the skyline, title card
        name: 'open', dur: 9,
        setup() {
          const G = g();
          G.police.reset();
          G.sky.speed = 0; G.sky.setHour(18.35);
          T.restoreBoats();
          // Rio astride a jet ski out past the north ramp; Kai cruising Shoreline Boulevard
          const ski = T.boat('jetski');
          T.setActive(rio());
          T.board(rio(), ski);
          T.place(ski, R.x, R.z - 75, 0, 0);
          T.setActive(kai());
          const pose = lanePose({ i: 7, j: 2 }, { i: 7, j: 3 }, 0.2);
          T.board(kai(), T.kaiCar(pose, 18));
          T.autopilot(T.car, { i: 7, j: 2 }, { i: 7, j: 3 }, 18);
          T.card('logo');
        },
        cam(dt, t) {
          const u = ease(clamp(t / 9, 0, 1));
          T.pos.set(lerp(640, 372, u), lerp(78, 18, u), lerp(-250, -40, u));
          T.look.set(lerp(300, 250, u), lerp(8, 16, u), lerp(10, 30, u));
          return { fov: 50, focus: 60 };
        },
        tick(dt, t) { if (t > 7.6 && T.cardKind === 'logo') T.card(null); },
      },
      {
        // the jet ski hits the ramp and jumps straight at the lens
        name: 'ski', dur: 6.5, cap: ['CATCH SOME AIR', 'Speedboats · jet skis · fan-boats'],
        setup() {
          const G = g(), ski = rio().vehicle;
          T.setActive(rio());
          T.place(ski, R.x, R.z - 80, 0, 16);
          // Kai gets a fresh start on Shoreline Boulevard for the switch
          const pose = lanePose({ i: 7, j: 3 }, { i: 7, j: 4 }, 0.15);
          T.kaiCar(pose, 18);
          T.autopilot(T.car, { i: 7, j: 3 }, { i: 7, j: 4 }, 18);
          T.camAt = V3(R.x + 6.5, SEA_Y + 2.2, R.z + 30);
          void G;
        },
        tick(dt, t) {
          const ski = rio().vehicle;
          if (ski) { Object.assign(ski.ctl, { throttle: 1, steer: clamp((R.x - ski.x) * 0.15, -1, 1), handbrake: false }); ski.fuel = 1; }
          if (ski?.air > 0.4 && !T.snaps.ski) T.snap('ski');
        },
        cam(dt, t) {
          const ski = rio().vehicle;
          T.pos.copy(T.camAt);
          T.look.copy(lookAt(ski, 0.8));
          return { fov: 46 };
        },
      },
      {
        // the switch: straight up off Rio, across the island, down onto Kai
        name: 'switch', dur: 3.6, cap: ['TWO HEROES', 'Switch between Kai and Rio any time'],
        setup() {
          const G = g();
          const ski = rio().vehicle;
          if (ski) Object.assign(ski.ctl, { throttle: 0.4, steer: 0.3 });
          G.switchHero(true);
          G.police.crime('Demo: trailer chase', 3);
        },
        tick() {},
        cam: null, // camera.js runs its own switch shot
      },
      {
        // a chase down Shoreline Boulevard with the cruisers piling in
        name: 'chase', dur: 7, cap: ['OUTRUN THE HEAT', 'Witnesses call it in · ditch the description'],
        setup() { g().camera.forceShot('front', 3.6); g().camera.shotT = 0; },
        tick() { if (T.car) T.car.health = Math.max(T.car.health, 70); },
        cam: 'cinematic',
      },
      {
        // Gravity Gun: lift a taxi off the road and lob it into the sea, right over the lens
        name: 'gravity', dur: 8, cap: ['GADGETS, NOT GUNS', 'Gravity Gun · Shock Pulse · Meteor · Fireworks · Paint'],
        setup() {
          const G = g();
          G.police.reset();
          const pose = lanePose({ i: 7, j: 2 }, { i: 7, j: 3 }, 0.1);
          const car = T.kaiCar(pose, 12);
          T.autopilot(car, { i: 7, j: 2 }, { i: 7, j: 3 }, 12);
          // the victim: a parked taxi a little way up the other lane
          const vp = lanePose({ i: 7, j: 3 }, { i: 7, j: 2 }, 0.62);
          if (T.taxi) G.removeVehicle(T.taxi);
          const taxi = new Car(G, 'cab', vp);
          taxi.parked = true;
          G.addVehicle(taxi);
          T.taxi = taxi;
          G.gadgets.sel = GADGETS.findIndex((x) => x.id === 'gravity');
          T.grabbed = T.thrown = T.splashed = false;
          T.camAt = V3(pose.x + 40, 4.5, pose.z + 34);
        },
        tick(dt, t) {
          const G = g(), car = T.car, gd = G.gadgets;
          if (car) car.health = 100;
          if (!T.grabbed && t > 0.5) {
            T.grabbed = true;
            gd.cool = 0;
            const o = V3(car.x, car.y + car.spec.roof + 0.4, car.z);
            gd.use({ o, dir: V3(T.taxi.x - o.x, T.taxi.y + 0.8 - o.y, T.taxi.z - o.z).normalize() });
          }
          if (T.grabbed && !T.thrown && t > 3.4 && gd.held) { T.thrown = true; gd.throwHeld(V3(1, 0.42, 0.12).normalize()); }
          if (T.thrown && !T.snaps.yeet && T.taxi.y > 10) T.snap('yeet');
          // splashdown: a big splash, then it bobs and sinks (held keeps the game's physics off it)
          const tx = T.taxi;
          if (T.thrown && !T.splashed && tx.y < SEA_Y + 0.6 && G.city.waterAt(tx.x, tx.z, 0.3) !== null) {
            T.splashed = true;
            gd.flying = gd.flying.filter((v) => v !== tx);
            tx.held = true; tx.vx = tx.vz = tx.vy = 0;
            for (let k = 0; k < 6; k++) G.fx.splash(tx.x + (Math.random() - 0.5) * 3, SEA_Y, tx.z + (Math.random() - 0.5) * 3);
            G.fx.shake = Math.max(G.fx.shake, 0.4);
            G.audio?.crash(10);
          }
          if (T.splashed) { tx.y = Math.max(SEA_Y - 2.4, tx.y - dt * 0.5); tx.pitch += dt * 0.12; tx.roll += dt * 0.05; }
        },
        cam(dt, t) {
          const car = T.car, tx = T.taxi;
          if (!T.thrown) { T.pos.lerp(V3(car.x + 54, 3.2, car.z + 16), T.camInit ? Math.min(1, dt * 3) : 1); T.camInit = true; T.look.copy(lookAt(tx.held ? tx : car, 0.8)); }
          else T.look.lerp(lookAt(tx, 0.5), Math.min(1, dt * 12));
          return { fov: 52 };
        },
      },
      {
        // a fan-boat across Saltgrass Marsh meets the locals
        name: 'gator', dur: 7, cap: ['MIND THE LOCALS', 'Saltgrass Marsh · gators · flamingos'],
        setup() {
          const G = g(), fb = T.boat('fanboat');
          T.camInit = false;
          G.police.reset();
          if (T.car) { T.car.driverAI = null; }
          T.board(kai(), fb);
          T.place(fb, MARSH.x - 14, MARSH.z - 7, Math.PI / 2, 6);
          fb.y = MARSH.y;
          const gt = G.wildlife.gators.find((a) => a.state !== 'bask') || G.wildlife.gators[1];
          Object.assign(gt, { state: 'swim', x: MARSH.x + 7, z: MARSH.z - 7, yaw: -Math.PI / 2, cool: 0, t: 0 });
          T.gator = gt;
        },
        tick(dt, t) {
          const fb = kai().vehicle;
          if (fb) { Object.assign(fb.ctl, { throttle: 0.7, steer: t > 4 ? 0.35 : 0, handbrake: false }); fb.fuel = 1; }
          if (t > 2 && !T.snaps.gator && Math.hypot(T.gator.x - fb.x, T.gator.z - fb.z) < 4) T.snap('gator');
        },
        cam(dt, t) {
          const fb = kai().vehicle;
          T.pos.set(MARSH.x - 4, MARSH.y + 1.4, MARSH.z - 17);
          T.look.lerp(lookAt(fb, 0.6), T.camInit ? Math.min(1, dt * 4) : 1); T.camInit = true;
          return { fov: 48 };
        },
      },
      {
        // on the beach: a header at the volleyball net while the feed blows up
        name: 'feed', dur: 7, cap: ['GO VIRAL', 'Every stunt hits the Shoreline feed'],
        setup() {
          const G = g(), K = kai(), p = K.person;
          T.board(K, null);
          p.x = COURT.x - 6; p.z = COURT.z + 2; p.y = G.city.groundAt(p.x, p.z); p.yaw = Math.PI / 2; p.vx = p.vz = 0;
          G.beach.reset();
          G.beach.x = COURT.x - 2; G.beach.vx = 0; G.beach.vy = 3;
          T.posted = 0; T.served = false;
        },
        tick(dt, t) {
          const p = kai().person, b = g().beach;
          // a serve back over the net from the far side, so the header becomes a rally
          if (!T.served && t > 3.1) { T.served = true; Object.assign(b, { x: COURT.x + 5, y: 2.2, z: COURT.z + 0.5, vx: -6.2, vy: 6.5, vz: 0 }); }
          const P = [
            [0.4, '@wavecat_wes', '#36f1ff', 'Rio just launched a jet ski off the north ramp 🤯🌊', 'ski', 4180],
            [2.6, '@gullwatch', '#ffb000', 'did a TAXI just fly over Shoreline Blvd into the ocean??', 'yeet', 9320],
            [4.8, '@marshmallow', '#7cff6b', 'gator 1 · fan-boat 0 🐊', 'gator', 2650],
          ];
          while (T.posted < P.length && t > P[T.posted][0]) { const [, h, c, tx, k, l] = P[T.posted++]; T.post(h, c, tx, T.snaps[k], l); }
          // chase the ball on our side of the net; otherwise wait at the baseline, facing it
          const mine = b.x < COURT.x - 0.6 && b.x > COURT.x - 10 && Math.abs(b.z - COURT.z) < 6;
          const hx = mine ? b.x : COURT.x - 5, hz = mine ? b.z : COURT.z + (b.z - COURT.z) * 0.5;
          const d = Math.hypot(hx - p.x, hz - p.z);
          T.foot = d > 0.6 ? { wx: hx - p.x, wz: hz - p.z, sprint: mine, jump: false } : { wx: (b.x - p.x) * 0.01, wz: (b.z - p.z) * 0.01, sprint: false, jump: false };
        },
        cam(dt, t) {
          // from behind Kai's baseline, across the net and out to sea (the sun at our back)
          T.pos.set(COURT.x - 15 + t * 0.3, 2.8, COURT.z - 8 + t * 0.2);
          T.look.set(COURT.x - 1, 1.8, COURT.z + 0.5);
          return { fov: 50 };
        },
      },
      {
        // a time-lapse into the night: the wheel lights up, fireworks over the pier
        name: 'night', dur: 7, cap: ['THE NIGHT IS YOURS', 'Golden hour to neon · T changes the time'],
        setup() { const G = g(); T.foot = null; G.sky.speed = 3.3 / 7; },
        tick(dt, t) { if (t > 3 && Math.random() < dt * 2.2) T.firework(440 + Math.random() * 40, (Math.random() - 0.5) * 40); },
        cam(dt, t) {
          const u = t / 7;
          T.pos.set(lerp(560, 535, u), lerp(10, 16, u), lerp(-120, -96, u));
          T.look.set(452, 22, 0);
          return { fov: 48, focus: 40 };
        },
      },
      {
        // the logo slam: fireworks, the wheel, press any key
        name: 'slam', dur: 7,
        setup() {
          const G = g();
          G.sky.speed = 0;
          T.card('logo slam');
          G.audio?.sweep(80, 1600, 0.5, 'sawtooth', 0.06);
          setTimeout(() => G.audio?.cash?.(), 450);
          G.fx.shake = 0.5;
          for (let k = 0; k < 4; k++) T.firework(430 + k * 16, (k - 1.5) * 12, 30);
        },
        tick(dt, t) { if (Math.random() < dt * 2.6) T.firework(425 + Math.random() * 60, (Math.random() - 0.5) * 50); if (t > 6.5) T.card(null); },
        cam(dt, t) {
          const a = -1.2 + t * 0.05;
          T.pos.set(455 + Math.cos(a) * 92, 14, Math.sin(a) * 92);
          T.look.set(455, 24, 0);
          return { fov: 50, focus: 40 };
        },
      },
    ];
  }

  // ── per frame ───────────────────────────────────────────────────────────────────────────
  next() {
    this.i = (this.i + 1) % this.shots.length;
    if (this.i === 0) { this.loops++; this.snaps = {}; }
    this.t = 0;
    const S = this.shots[this.i];
    this.foot = null; this.camInit = false;
    if (this.cardKind) this.card(null);
    S.setup();
    if (S.cap) this.caption(S.cap[0], S.cap[1]); else this.caption(null);
    this.game.camera.snap = true;
  }

  update(dt) {
    const S = this.shots[this.i];
    this.t += dt;
    try {
      S.tick(dt, this.t);
      if (this.t >= S.dur) this.next();
    } catch (e) {
      // a broken beat must never take the booth down: log it and cut to the next shot
      console.error('[trailer]', S.name, e);
      this.t = 0; this.i = (this.i + 1) % this.shots.length;
    }
  }

  /** Foot controls for the active hero (Player.update asks while the trailer runs). */
  footControl() { return this.foot; }

  /** Camera for the current shot (ChaseCam.update hands over while the trailer runs). */
  camera(dt, cam) {
    const g = this.game, S = this.shots[this.i];
    if (S.cam === 'cinematic' || !S.cam) {
      const t = g.player.target(), ent = g.player.vehicle || g.player.person;
      return cam.cinematic(dt, g, t, ent);
    }
    const o = S.cam(dt, this.t) || {};
    cam.pos.copy(this.pos); cam.look.copy(this.look); cam.snap = false;
    cam.apply(g, dt);
    if (o.fov && Math.abs(cam.cam.fov - o.fov) > 0.01) { cam.cam.fov = o.fov; cam.cam.updateProjectionMatrix(); }
    if (o.focus) g.stage.focusDist = o.focus;
  }

  // ── ?record: one loop as a 2D webm with the captions burned in ───────────────────────────
  record() {
    const src = this.game.stage.canvas;
    if (!window.MediaRecorder || !src.captureStream) { console.warn('[trailer] recording not supported'); return; }
    const out = document.createElement('canvas');
    const W = 1920, H = 1080;
    out.width = W; out.height = H;
    const c = out.getContext('2d');
    const stream = out.captureStream(30);
    const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m));
    const rec = (this.recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 12e6 }));
    const chunks = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob(chunks, { type: 'video/webm' }));
      a.download = 'sunset-shores-trailer.webm';
      a.click();
      console.info('[trailer] saved', chunks.length, 'chunks');
    };
    const t0 = performance.now();
    const draw = () => {
      if (rec.state !== 'recording') return;
      // woven/side-by-side canvases: take the left eye
      const sw = this.game.stage.woven ? src.width / 2 : src.width;
      c.drawImage(src, 0, 0, sw, src.height, 0, 0, W, H);
      c.fillStyle = '#000'; c.fillRect(0, 0, W, H * 0.07); c.fillRect(0, H * 0.93, W, H * 0.07);
      c.textAlign = 'center';
      if (this.cardKind) {
        c.save();
        c.font = 'italic 900 170px "Segoe Script", "Brush Script MT", cursive';
        c.shadowColor = '#ff2d7a'; c.shadowBlur = 40; c.fillStyle = '#fff';
        c.fillText('Sunset Shores', W / 2, H * 0.46);
        c.font = '800 70px "Segoe UI", sans-serif'; c.shadowColor = '#ffb000'; c.fillStyle = '#ffd23f';
        c.fillText('3  D', W / 2, H * 0.58);
        c.restore();
      }
      if (this.capText) {
        c.save();
        c.textAlign = 'left';
        c.font = 'italic 900 96px "Segoe UI", sans-serif';
        c.shadowColor = 'rgba(0,0,0,.8)'; c.shadowBlur = 18; c.fillStyle = '#fff';
        c.fillText(this.capText, 110, H * 0.82);
        c.restore();
      }
      if (performance.now() - t0 > this.loopLen * 1000 + 500) { rec.stop(); return; }
      requestAnimationFrame(draw);
    };
    rec.start(1000);
    draw();
  }
}

// where play starts: Shoreline Boulevard heading north, as in game.js
const ROADS_START = { x: 280 - 3.5, z: -110, yaw: 0 };
