// Missions: glowing markers around the city. Drive (or fly) into one and press E to start.
//
//  Boardwalk Sprint – street race against three rivals through checkpoints
//  Hot Parcel       – grab a package and deliver it with the police on your tail
//  Sky Tour         – fly a helicopter through rings over downtown and the pier
//  Clean Getaway    – start with heat 3 and lose the police before time runs out
//  Wave Runner      – a boat or jet ski through rings off the beach; ramp jumps add time
//  High Dive        – climb the pier's dive tower and dive into the sea (flip for a bonus)
//  Tide Run         – a duo job: one hero drives a hot crate to the marina, then you switch and
//                     the other runs it out to a yacht by boat

import * as THREE from 'three';
import { Car } from './vehicles.js';
import { buildBoatModel, swell } from './boats.js';
import { RacerDriver } from './ai.js';
import { Assets } from './assets.js';
import { nodePos, PIER, SEA_Y } from './city.js';

const BEAM_H = 60;

// The light column is a soft glow, not a tube: bright at the base, fading out toward the top and
// at the silhouette edges, and untouched by the haze. A flat-shaded, fogged cylinder read from a
// distance as a pale slab hanging in the sky, which looked like broken rendering.
const beamMat = (color) => new THREE.ShaderMaterial({
  uniforms: { uColor: { value: new THREE.Color(color) }, uOp: { value: 0.16 } },
  vertexShader: `varying float vY; varying vec3 vN; varying vec3 vV;
    void main() { vY = position.y; vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = -mv.xyz; gl_Position = projectionMatrix * mv; }`,
  fragmentShader: `uniform vec3 uColor; uniform float uOp; varying float vY; varying vec3 vN; varying vec3 vV;
    void main() {
      float edge = abs(dot(normalize(vN), normalize(vV)));
      float up = 1.0 - clamp(vY / ${BEAM_H.toFixed(1)}, 0.0, 1.0);
      float a = uOp * 2.2 * pow(edge, 1.6) * up * up;
      gl_FragColor = vec4(uColor * a, 1.0);
    }`,
  transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false, fog: false,
});

function beam(color, radius = 4) {
  const g = new THREE.Group();
  const col = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, BEAM_H, 32, 8, true).translate(0, BEAM_H / 2, 0), beamMat(color));
  const ring = new THREE.Mesh(new THREE.TorusGeometry(radius, 0.18, 8, 48).rotateX(Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(4), toneMapped: false }));
  ring.position.y = 0.35;
  g.add(col, ring);
  g.userData.ring = ring;
  return g;
}

function ringGate(color) {
  const m = new THREE.Mesh(new THREE.TorusGeometry(9, 0.6, 10, 48),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(3), toneMapped: false }));
  return m;
}

export const MISSIONS = [
  { id: 'race', name: 'Boardwalk Sprint', blurb: 'Race three rivals through 8 checkpoints. Needs a car.', color: 0xff3ea5, at: { x: 280 - 3.5, z: -150 }, needs: 'car', reward: 2500 },
  { id: 'parcel', name: 'Hot Parcel', blurb: 'Deliver a hot package across town in 90 s. The police will be on you.', color: 0xffb000, at: { x: -40 + 3.5, z: 160 }, needs: 'car', reward: 1800 },
  { id: 'sky', name: 'Sky Tour', blurb: 'Fly a helicopter through 10 rings in 120 s.', color: 0x36f1ff, at: { x: 160, z: 228 }, needs: 'heli', reward: 2000 },
  { id: 'wave', name: 'Wave Runner', blurb: 'Boat or jet ski through 8 rings off the beach in 100 s. Ramp jumps add 5 s.', color: 0x00e5a0, at: { x: 380, z: 38 }, needs: 'boat', reward: 2200 },
  { id: 'dive', name: 'High Dive', blurb: 'Climb the dive tower (run at it) and jump off the board into the sea. Double-jump for a flip bonus.', color: 0x4dd8ff, at: { x: 468, z: 18 }, needs: 'foot', reward: 800 },
  { id: 'tide', name: 'Tide Run', blurb: 'Drive the hot crate to the marina, switch heroes (X), then run it out to the yacht by boat.', color: 0xff4f8b, at: { x: 120 + 3.5, z: 70 }, needs: 'car', reward: 3500 },
  { id: 'getaway', name: 'Clean Getaway', blurb: 'You start with 3 heat. Lose the police within 120 s.', color: 0x7cff6b, at: { x: -120 - 3.5, z: -160 }, needs: 'car', reward: 2200 },
];

export class Missions {
  constructor(game) {
    this.game = game;
    this.markers = [];
    this.active = null;
    this.prompt = null;
    for (const m of MISSIONS) {
      const b = beam(m.color);
      b.position.set(m.at.x, game.city.groundAt(m.at.x, m.at.z), m.at.z);
      game.scene.add(b);
      this.markers.push({ m, b });
    }
    this.cpBeam = beam(0xffffff, 6);
    this.cpBeam.visible = false;
    game.scene.add(this.cpBeam);
    this.gate = ringGate(0x36f1ff);
    this.gate.visible = false;
    game.scene.add(this.gate);
    this.done = new Set();
  }

  get list() { return MISSIONS; }

  update(dt) {
    const g = this.game, t = g.player.target();
    const time = g.time;
    for (const { b } of this.markers) {
      b.visible = !this.active && !g.trailer?.active;
      // fade a beam as you reach it, so it never fills the screen
      b.children[0].material.uniforms.uOp.value = 0.16 * Math.min(1, Math.max(0.15, (Math.hypot(t.x - b.position.x, t.z - b.position.z) - 6) / 40));
      b.userData.ring.scale.setScalar(1 + Math.sin(time * 3) * 0.08);
    }
    this.prompt = null;
    if (!this.active) {
      for (const { m } of this.markers) {
        if (Math.hypot(t.x - m.at.x, t.z - m.at.z) < 6 && (t.y || 0) < 8) { this.prompt = m; break; }
      }
      return;
    }
    const A = this.active;
    A.time -= dt;
    A.update(dt);
    if (A.time <= 0 && !A.over) this.fail('Out of time');
  }

  /** E pressed while standing in a marker. */
  tryStart() {
    const m = this.prompt;
    if (!m || this.active) return false;
    const g = this.game;
    if (m.needs === 'car' && g.player.mode !== 'car') { g.hud.toast('You need a car for this one', 'warn'); return true; }
    if (m.needs === 'heli' && g.player.mode !== 'heli') { g.hud.toast('Grab a helicopter at the heliport first', 'warn'); return true; }
    if (m.needs === 'foot' && g.player.mode !== 'foot') { g.hud.toast('On foot for this one', 'warn'); return true; }
    if (m.needs === 'boat' && g.player.mode !== 'boat') { g.hud.toast('Grab a jet ski or a boat at the marina first', 'warn'); return true; }
    this[m.id](m);
    g.hud.banner(m.name, m.blurb);
    g.audio?.checkpoint();
    return true;
  }

  // ── checkpoint helpers ──────────────────────────────────────────────────────────────────
  showCP(p, air = false) {
    if (air) {
      this.gate.visible = true;
      this.gate.position.set(p.x, p.y, p.z);
      this.gate.rotation.y = p.yaw || 0;
      this.cpBeam.visible = false;
    } else {
      this.cpBeam.visible = true;
      this.cpBeam.position.set(p.x, this.game.city.groundAt(p.x, p.z), p.z);
      this.gate.visible = false;
    }
    this.game.hud.waypoint = p;
  }

  hideCP() { this.cpBeam.visible = false; this.gate.visible = false; this.game.hud.waypoint = null; }

  finish(text, reward) {
    const g = this.game;
    const A = this.active;
    if (!A) return;
    A.over = true;
    A.cleanup?.();
    this.hideCP();
    this.active = null;
    g.money += reward;
    this.done.add(A.def.id);
    g.onEvent?.('mission', { name: A.def.name });
    g.hud.banner('Mission passed', `${text}  +$${reward.toLocaleString('en-US')}`, 'good');
    g.audio?.cash();
  }

  fail(why) {
    const g = this.game;
    const A = this.active;
    if (!A) return;
    A.over = true;
    A.cleanup?.();
    this.hideCP();
    this.active = null;
    g.hud.banner('Mission failed', why, 'bad');
  }

  /** Called when the player is arrested or wrecked. */
  abort(why) { if (this.active) this.fail(why); }

  // ── missions ────────────────────────────────────────────────────────────────────────────
  race(def) {
    const g = this.game;
    const nodes = [[7, 2], [7, 5], [5, 6], [3, 6], [2, 4], [3, 2], [5, 1], [7, 1]];
    const cps = nodes.map(([i, j]) => nodePos(i, j));
    const me = g.player.vehicle;
    const rivals = [];
    const colors = [0xff3ea5, 0x36f1ff, 0xffb000];
    for (let k = 0; k < 3; k++) {
      const car = new Car(g, 'vela', { x: me.x + (k - 1) * 3.2 + 0.1, z: me.z - 8 - k * 4, yaw: me.yaw, color: colors[k] });
      car.driver = 'racer';
      car.driverAI = new RacerDriver(car, cps, 0.86 + k * 0.05);
      g.addVehicle(car);
      rivals.push(car);
    }
    const A = (this.active = { def, time: 240, cp: 0, count: 3.5, rivals });
    this.showCP(cps[0]);
    A.update = (dt) => {
      if (A.count > 0) {
        A.count -= dt;
        g.hud.center(A.count > 0.5 ? String(Math.ceil(A.count - 0.5)) : 'GO!');
        if (A.count > 0.5) { me.ctl.throttle = 0; me.vx *= 0.9; me.vz *= 0.9; }
        for (const r of rivals) { r.ctl.throttle = 0; r.ctl.handbrake = true; }
        A.time = 240;
        return;
      }
      for (const r of rivals) {
        // light rubber-banding keeps the race close
        const lead = r.driverAI.cp - A.cp;
        r.driverAI.update(dt, g, lead > 0 ? 0.92 : lead < 0 ? 1.12 : 1);
      }
      const t = g.player.target();
      if (g.player.vehicle !== me && g.player.mode !== 'car') { this.fail('You left your car'); return; }
      const p = cps[A.cp];
      if (Math.hypot(t.x - p.x, t.z - p.z) < 12) {
        A.cp++;
        g.audio?.checkpoint();
        if (A.cp >= cps.length) {
          const place = 1 + rivals.filter((r) => r.driverAI.cp >= cps.length).length;
          const reward = [0, def.reward, Math.round(def.reward * 0.5), Math.round(def.reward * 0.25), 0][place];
          if (place === 4) this.fail('You finished last');
          else this.finish(`Finished ${['', '1st', '2nd', '3rd'][place]}`, reward);
          return;
        }
        this.showCP(cps[A.cp]);
      }
      const ahead = rivals.filter((r) => r.driverAI.cp > A.cp || (r.driverAI.cp === A.cp && Math.hypot(r.x - p.x, r.z - p.z) < Math.hypot(t.x - p.x, t.z - p.z))).length;
      g.hud.objective(`Race: checkpoint ${A.cp + 1}/${cps.length} · position ${ahead + 1}/4`);
    };
    A.cleanup = () => {
      for (const r of rivals) { r.driverAI = null; r.driver = null; }
      setTimeout(() => rivals.forEach((r) => g.removeVehicle(r)), 8000);
      g.hud.objective('');
    };
  }

  parcel(def) {
    const g = this.game;
    const pick = { x: -40 + 3.5, z: 160 };
    const drop = nodePos(6, 0);
    drop.x += 20; // the docks gate
    const A = (this.active = { def, time: 90, stage: 1 });
    g.police.crime('Hot parcel: the police are on to you', 2);
    this.showCP(drop);
    A.update = () => {
      const t = g.player.target();
      g.hud.objective(`Deliver the parcel to the docks gate · ${Math.ceil(A.time)} s`);
      if (Math.hypot(t.x - drop.x, t.z - drop.z) < 10) this.finish('Parcel delivered', def.reward + Math.round(A.time) * 10);
    };
    A.cleanup = () => g.hud.objective('');
    void pick;
  }

  sky(def) {
    const g = this.game;
    const rings = [
      { x: 160, y: 30, z: 150 }, { x: 80, y: 55, z: 80 }, { x: 0, y: 90, z: 0 }, { x: -80, y: 70, z: -40 },
      { x: -40, y: 45, z: -120 }, { x: 80, y: 35, z: -100 }, { x: 200, y: 25, z: -40 }, { x: 330, y: 20, z: 0 },
      { x: 455, y: 34, z: 30 }, { x: 380, y: 50, z: 140 },
    ];
    for (let k = 0; k < rings.length; k++) {
      const a = rings[k], b = rings[k + 1] || rings[k - 1];
      rings[k].yaw = Math.atan2(b.x - a.x, b.z - a.z) + (k + 1 < rings.length ? 0 : Math.PI);
    }
    const A = (this.active = { def, time: 120, k: 0 });
    this.showCP(rings[0], true);
    A.update = () => {
      const t = g.player.target();
      const r = rings[A.k];
      g.hud.objective(`Sky Tour: ring ${A.k + 1}/${rings.length} · ${Math.ceil(A.time)} s`);
      if (g.player.mode !== 'heli') { this.fail('You left the helicopter'); return; }
      if (Math.hypot(t.x - r.x, t.y - r.y, t.z - r.z) < 9.5) {
        A.k++;
        g.audio?.checkpoint();
        if (A.k >= rings.length) { this.finish('Tour complete', def.reward + Math.round(A.time) * 15); return; }
        this.showCP(rings[A.k], true);
      }
      this.gate.rotation.z = g.time * 0.5;
    };
    A.cleanup = () => g.hud.objective('');
  }

  wave(def) {
    const g = this.game;
    const rings = [[410, 70], [470, 118], [540, 60], [548, -40], [482, -92], [400, -158], [368, -70], [372, -25]].map(([x, z]) => ({ x, y: SEA_Y + 3.2, z }));
    for (let k = 0; k < rings.length; k++) {
      const a = rings[k], b = rings[k + 1] || rings[k - 1];
      rings[k].yaw = Math.atan2(b.x - a.x, b.z - a.z) + (k + 1 < rings.length ? 0 : Math.PI);
    }
    const A = (this.active = { def, time: 100, k: 0 });
    this.gate.scale.setScalar(0.72);
    this.showCP(rings[0], true);
    A.onStunt = (kind) => { if (kind === 'air') { A.time += 5; g.hud.center('+5 s'); } };
    A.update = () => {
      const t = g.player.target();
      const r = rings[A.k];
      g.hud.objective(`Wave Runner: ring ${A.k + 1}/${rings.length} · ${Math.ceil(A.time)} s`);
      if (g.player.mode !== 'boat') { this.fail('You left the water'); return; }
      if (Math.hypot(t.x - r.x, t.z - r.z) < 7 && Math.abs(t.y - r.y) < 7) {
        A.k++;
        g.audio?.checkpoint();
        if (A.k >= rings.length) { this.finish('Wave Runner complete', def.reward + Math.round(A.time) * 15); return; }
        this.showCP(rings[A.k], true);
      }
    };
    A.cleanup = () => { g.hud.objective(''); this.gate.scale.setScalar(1); };
  }

  dive(def) {
    const g = this.game;
    const A = (this.active = { def, time: 75 });
    g.hud.waypoint = { x: 479, z: 18 };
    A.onStunt = (kind, info) => {
      if (kind !== 'dive') return;
      if (info.h < 8) { g.hud.toast('Too low! Climb the tower first', 'warn'); return; }
      this.finish(`${info.flip ? 'Flip dive' : 'Clean dive'} from ${Math.round(info.h)} m`, def.reward + Math.round(info.h) * 20 + (info.flip ? 1200 : 0));
    };
    A.update = () => g.hud.objective(`High Dive: climb the tower, dive off the board · ${Math.ceil(A.time)} s`);
    A.cleanup = () => g.hud.objective('');
  }

  tide(def) {
    const g = this.game;
    const first = g.player, second = g.players.find((p) => p !== first);
    const drop = { x: 316, z: 28 }, crateAt = { x: 326, z: 38 }, yachtAt = { x: 560, z: -150 };
    // the crate: a wooden box with a glowing band, and the yacht waiting offshore
    const crate = new THREE.Group();
    const wood = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.6, 0.6), new THREE.MeshStandardMaterial({ color: 0x9a6b3a, roughness: 0.8 }));
    const band = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.08, 0.62), new THREE.MeshBasicMaterial({ color: new THREE.Color(0xff4f8b).multiplyScalar(3), toneMapped: false }));
    wood.castShadow = true;
    crate.add(wood, band);
    crate.visible = false;
    // the yacht: the Tripo motor yacht (about 30 m) when it's loaded, else a scaled-up speedboat
    const ym = Assets.prop('boat_yacht');
    let yacht;
    if (ym) {
      yacht = new THREE.Group();
      const hull = new THREE.Group();
      hull.scale.setScalar(30 / ym.size.z);
      hull.position.y = -1.6;
      for (const part of ym.parts) { const o = new THREE.Mesh(part.geometry, part.material); o.castShadow = o.receiveShadow = true; hull.add(o); }
      yacht.add(hull);
    } else {
      yacht = buildBoatModel('speedboat', 0x1b1d22).group;
      yacht.scale.setScalar(2.6);
    }
    yacht.position.set(yachtAt.x, SEA_Y, yachtAt.z);
    yacht.rotation.y = 1.1;
    g.scene.add(crate, yacht);
    g.police.crime('Tide Run: they know about the crate', 2);
    const A = (this.active = { def, time: 220, stage: 1 });
    this.showCP(drop);
    A.update = () => {
      const t = g.player.target();
      yacht.position.y = SEA_Y + swell(yachtAt.x, yachtAt.z, g.time) * 0.5;
      if (A.stage === 1) {
        g.hud.objective(`${first.name}: get the crate to the marina · ${Math.ceil(A.time)} s`);
        if (Math.hypot(t.x - drop.x, t.z - drop.z) < 10) {
          A.stage = 2; A.allowSwitch = true;
          crate.visible = true;
          crate.position.set(crateAt.x, g.city.groundAt(crateAt.x, crateAt.z) + 0.3, crateAt.z);
          this.showCP(crateAt);
          g.hud.banner('Hand-off', `Switch to ${second.name} (X) to take it out by sea`);
          g.audio?.checkpoint();
          A.time = Math.max(A.time, 160);
        }
      } else if (A.stage === 2) {
        g.hud.objective(g.player === first ? `Switch to ${second.name} (X)` : `${second.name}: grab the crate on the jetty · ${Math.ceil(A.time)} s`);
        crate.rotation.y = g.time;
        const p = g.player.person;
        if (g.player === second && g.player.mode === 'foot' && Math.hypot(p.x - crateAt.x, p.z - crateAt.z) < 2.5) {
          A.stage = 3;
          this.showCP({ ...yachtAt, y: SEA_Y });
          g.hud.banner('Got it', 'Take a boat or a jet ski out to the yacht');
          g.audio?.checkpoint();
        }
      } else {
        g.hud.objective(`${second.name}: run the crate out to the yacht · ${Math.ceil(A.time)} s`);
        const h = second, v = h.vehicle;
        if (v) crate.position.set(v.x - v.fwdX * 0.9, v.y + 1.1, v.z - v.fwdZ * 0.9);
        else crate.position.set(h.person.x, h.person.y + 2.05, h.person.z);
        crate.rotation.y = (v || h.person).yaw;
        if (g.player === second && g.player.mode === 'boat' && Math.hypot(t.x - yachtAt.x, t.z - yachtAt.z) < 16) this.finish('The crate is aboard', def.reward + Math.round(A.time) * 10);
      }
    };
    A.cleanup = () => {
      g.hud.objective('');
      g.scene.remove(crate);
      setTimeout(() => g.scene.remove(yacht), 6000);
    };
  }

  getaway(def) {
    const g = this.game;
    const A = (this.active = { def, time: 120 });
    g.police.crime('Getaway: lose the police!', 3);
    A.update = () => {
      g.hud.objective(`Lose the police · ${Math.ceil(A.time)} s`);
      if (g.police.heat === 0) this.finish('Clean getaway', def.reward + Math.round(A.time) * 10);
    };
    A.cleanup = () => g.hud.objective('');
  }
}

export { PIER };
