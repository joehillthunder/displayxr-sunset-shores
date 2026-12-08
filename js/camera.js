// The chase camera, plus the cinematic shots used by the attract (demo) mode.
//
// Stereo note: convergence follows the player (stage.focusDist = camera → player distance), so
// whatever you control sits on the glass. The camera never clips inside a building: it slides in
// toward the player when a wall is in the way.

import * as THREE from 'three';
import { clamp, lerp, angleDiff } from './util.js';

const SHOTS = ['chase', 'front', 'roadside', 'aerial', 'chase', 'wheel', 'copter'];

export class ChaseCam {
  constructor(cam) {
    this.cam = cam;
    this.yaw = 0; // where the camera sits (behind the target)
    this.pitch = 0.18;
    this.orbit = 0; // user orbit offset
    this.zoom = 1;
    this.pos = new THREE.Vector3(0, 10, -10);
    this.look = new THREE.Vector3();
    this.shot = 0; this.shotT = 0;
    this.fixed = new THREE.Vector3();
    this.mode = 0; // 0 normal, 1 far, 2 near (C cycles)
    this.shake = 0;
  }

  cycle() { this.mode = (this.mode + 1) % 3; }

  /**
   * The hero switch: straight up off the hero you leave, a sweep across the island 70 m up,
   * then a dive onto the other hero. High overhead, the whole city sits behind the glass.
   */
  startSwitch(from, game) {
    this.sw = { t: 0, dur: 2.6, from: new THREE.Vector3(from.x, (from.y || 0) + 1, from.z), p0: this.pos.clone(), l0: this.look.clone() };
    void game;
  }

  switchShot(dt, game) {
    const S = this.sw;
    S.t += dt;
    const u = clamp(S.t / S.dur, 0, 1);
    const ease = (k) => k * k * (3 - 2 * k);
    const t = game.player.target();
    const ent = game.player.vehicle || game.player.person;
    const to = new THREE.Vector3(t.x, (t.y || 0) + 1, t.z);
    const H = 70 + Math.min(60, S.from.distanceTo(to) * 0.12);
    const A = new THREE.Vector3(S.from.x, S.from.y + H, S.from.z - 14);
    const B = new THREE.Vector3(to.x, to.y + H, to.z - 14);
    const fx = Math.sin(ent.yaw), fz = Math.cos(ent.yaw);
    const back = game.player.vehicle ? 8 : 5;
    const C = new THREE.Vector3(to.x - fx * back, to.y + 2.4, to.z - fz * back);
    const pos = new THREE.Vector3(), look = new THREE.Vector3();
    if (u < 0.3) { const k = ease(u / 0.3); pos.copy(S.p0).lerp(A, k); look.copy(S.l0).lerp(S.from, k); }
    else if (u < 0.62) { const k = ease((u - 0.3) / 0.32); pos.copy(A).lerp(B, k); look.copy(S.from).lerp(to, k); }
    else { const k = ease((u - 0.62) / 0.38); pos.copy(B).lerp(C, k); look.copy(to); }
    this.pos.copy(pos); this.look.copy(look);
    if (u >= 1) { this.sw = null; this.yaw = ent.yaw; this.orbit = 0; this.footYawSet = false; }
    this.apply(game, dt);
  }

  update(dt, game, input) {
    const p = game.player;
    const t = p.target();
    const ent = p.vehicle || p.person;
    const look = input ? input.look() : { dx: 0, dy: 0, wheel: 0, recent: false };
    this.orbit -= look.dx * 0.006;
    const aiming = !!game.aiming;
    this.pitch = clamp(this.pitch + look.dy * 0.004, aiming ? -0.55 : -0.1, 1.2);
    if (look.wheel) this.zoom = clamp(this.zoom * (look.wheel > 0 ? 1.12 : 0.89), 0.5, 2.6);
    if (!look.recent) {
      this.orbit *= Math.exp(-dt * (p.mode === 'foot' ? 0.4 : 2));
      if (p.mode !== 'foot') this.pitch += ((p.mode === 'heli' ? 0.32 : 0.16) - this.pitch) * Math.min(1, dt * 1.5);
    }

    if (this.sw) return this.switchShot(dt, game);
    if (game.trailer?.active) return game.trailer.camera(dt, this);
    if (game.auto) return this.cinematic(dt, game, t, ent);

    // where to sit
    let dist, height, lookUp;
    const modeK = [1, 1.6, 0.65][this.mode];
    if (p.mode === 'boat') {
      const v = p.vehicle;
      this.yaw += angleDiff(this.yaw, v.yaw) * Math.min(1, dt * 2.4);
      dist = (7.2 + v.speed * 0.08 + (v.air > 0 ? 3 : 0)) * this.zoom * modeK * (v.spec.L > 5 ? 1.15 : 1);
      height = 1.8; lookUp = 1.3;
    } else if (p.mode === 'car') {
      const v = p.vehicle;
      // look along the velocity when sliding or reversing slowly, otherwise behind the car
      let head = v.yaw;
      if (v.speed > 4 && v.vf < -2) head = Math.atan2(-v.vx, -v.vz) + Math.PI;
      this.yaw += angleDiff(this.yaw, head) * Math.min(1, dt * 3.2);
      dist = (6.6 + v.speed * 0.06) * this.zoom * modeK * (v.spec.van ? 1.2 : 1);
      height = 1.4; lookUp = 1.1;
    } else if (p.mode === 'heli') {
      const h = p.vehicle;
      this.yaw += angleDiff(this.yaw, h.yaw) * Math.min(1, dt * 2);
      dist = (15 + h.speed * 0.12) * this.zoom * modeK;
      height = 2.5; lookUp = 2.2;
    } else if (aiming) {
      // aiming over the shoulder: the stick turns the hero, the camera sits close behind and to the right
      this.yaw += this.orbit; this.orbit = 0;
      dist = 2.5 * Math.min(1.3, this.zoom); height = 0.35; lookUp = 1.55;
    } else {
      const per = p.person;
      const sp = Math.hypot(per.vx, per.vz);
      const climbing = p.parkour.act?.kind === 'climb';
      // climbing, swing round behind the hero so the wall is straight ahead
      if (sp > 0.5 || climbing) this.yaw += angleDiff(this.yaw, per.yaw) * Math.min(1, dt * (climbing ? 2.5 : 1.2));
      dist = (climbing ? 6.5 : 4.6) * this.zoom * modeK; height = 1.1; lookUp = climbing ? 2.2 : 1.5;
    }
    const yaw = this.yaw + this.orbit;
    const pitch = this.pitch;
    // aiming: shift the whole view right of the hero, so the crosshair at screen centre is clear
    const sh = aiming ? 0.75 : 0;
    const tx = t.x - Math.cos(this.yaw) * sh, ty = (t.y || 0) + lookUp, tz = t.z + Math.sin(this.yaw) * sh;
    let cx = tx - Math.sin(yaw) * Math.cos(pitch) * dist;
    let cz = tz - Math.cos(yaw) * Math.cos(pitch) * dist;
    let cy = ty + Math.sin(pitch) * dist + height * 0.3;
    // keep out of buildings: walk from the target outward
    const steps = 12;
    for (let s = 1; s <= steps; s++) {
      const k = s / steps;
      const x = lerp(tx, cx, k), z = lerp(tz, cz, k), y = lerp(ty, cy, k);
      if (game.city.surfaceAt(x, z, 0.4) > y - 0.3) {
        const kk = Math.max(0.15, (s - 1) / steps);
        cx = lerp(tx, cx, kk); cz = lerp(tz, cz, kk); cy = lerp(ty, cy, kk) + (1 - kk) * 1.5;
        break;
      }
    }
    cy = Math.max(cy, game.city.groundAt(cx, cz) + 0.5, -0.4);
    const k = Math.min(1, dt * (p.mode === 'heli' ? 5 : aiming ? 18 : 9));
    if (this.snap) { this.pos.set(cx, cy, cz); this.snap = false; }
    else this.pos.lerp(new THREE.Vector3(cx, cy, cz), k);
    this.look.set(tx, ty, tz);
    this.apply(game, dt);
  }

  apply(game, dt) {
    const sh = (game.fx?.shake || 0) * 0.35;
    this.cam.position.copy(this.pos).add(new THREE.Vector3((Math.random() - 0.5) * sh, (Math.random() - 0.5) * sh, (Math.random() - 0.5) * sh));
    this.cam.lookAt(this.look);
    // speed widens the lens a touch
    const v = game.player.vehicle;
    const fov = (game.aiming ? 44 : 55) + (v && (v.kind === 'car' || v.kind === 'boat') ? clamp((v.speed - 15) / (v.kind === 'boat' ? 25 : 45), 0, 1) * 9 : 0);
    if (Math.abs(this.cam.fov - fov) > 0.05) { this.cam.fov += (fov - this.cam.fov) * Math.min(1, dt * 3); this.cam.updateProjectionMatrix(); }
    game.stage.focusDist = clamp(this.cam.position.distanceTo(this.look), 2, 60);
  }

  /**
   * Demo mode on foot (the parkour break): a close follow camera that trails the hero's heading
   * smoothly, so flips, rolls and wall climbs (where the hero turns to face the wall) don't
   * whip the view around. Climbing, it pulls back and looks up the wall.
   */
  footCinematic(dt, game, t, ent) {
    const per = game.player.person;
    if (!this.footYawSet) { this.yaw = ent.yaw; this.footYawSet = true; this.pos.set(t.x - Math.sin(ent.yaw) * 6, t.y + 2.5, t.z - Math.cos(ent.yaw) * 6); }
    const pk = game.player.parkour;
    const climbing = pk.act?.kind === 'climb' || pk.act?.kind === 'mantle';
    let head = ent.yaw;
    const sp = Math.hypot(per.vx, per.vz);
    if (!climbing && sp > 1) head = Math.atan2(per.vx, per.vz);
    this.yaw += angleDiff(this.yaw, head) * Math.min(1, dt * (climbing ? 2.5 : 1.4));
    const dist = climbing ? 8.5 : 6.2, up = climbing ? -0.6 : 2.2;
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
    const ty = (t.y || 0) + 1.1;
    const target = new THREE.Vector3(t.x - fx * dist + fz * 1.2, ty + up, t.z - fz * dist - fx * 1.2);
    // never inside a building: slide in toward the hero, then rise
    for (let k = 1; k >= 0.2; k -= 0.1) {
      const x = t.x + (target.x - t.x) * k, z = t.z + (target.z - t.z) * k;
      if (game.city.surfaceAt(x, z, 0.4) < target.y - 0.3) { target.x = x; target.z = z; break; }
      if (k < 0.25) target.y = game.city.surfaceAt(t.x, t.z, 0.4) + 3;
    }
    target.y = Math.max(target.y, game.city.groundAt(target.x, target.z) + 0.6);
    if (this.snap) { this.pos.copy(target); this.snap = false; }
    else this.pos.lerp(target, Math.min(1, dt * 5));
    this.look.set(t.x, ty + (climbing ? 1.2 : 0), t.z);
    this.shotT = 0.01; // cut to a fresh shot when back in the car
    this.apply(game, dt);
  }

  /** Demo mode: cut to a given shot now and hold it (used to frame the gadget showcase). */
  forceShot(name, sec) {
    const i = SHOTS.indexOf(name);
    if (i < 0) return;
    this.shot = (i - 1 + SHOTS.length) % SHOTS.length;
    this.shotT = 0;
    this.forceT = sec;
  }

  /** Demo mode: cut between shots every few seconds. */
  cinematic(dt, game, t, ent) {
    if (game.player.mode === 'foot') return this.footCinematic(dt, game, t, ent);
    this.footYawSet = false;
    this.shotT -= dt;
    if (this.shotT <= 0) {
      this.shot = (this.shot + 1) % SHOTS.length;
      this.shotT = 6 + Math.random() * 3;
      if (this.forceT) { this.shotT = this.forceT; this.forceT = 0; }
      if (SHOTS[this.shot] === 'copter' && !game.police.heli) this.shot = 0;
      if (SHOTS[this.shot] === 'roadside') {
        // a fixed camera ahead of the car on the curb
        // on whichever curb is clear, with a clear view back to the car
        const fx = Math.sin(ent.yaw), fz = Math.cos(ent.yaw);
        let ok = false;
        for (const side of [7, -7, 4.5, -4.5]) {
          const x = t.x + fx * 45 + fz * side, z = t.z + fz * 45 - fx * side;
          if (game.city.surfaceAt(x, z, 0.6) < 0.5 && game.city.lineOfSight(x, z, t.x, t.z, 1.2)) { this.fixed.set(x, 1.3, z); ok = true; break; }
        }
        if (!ok) this.shot = 0;
      }
      this.snap = true;
    }
    const shot = SHOTS[this.shot];
    const yaw = ent.yaw;
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    const ty = (t.y || 0) + 1;
    let target = new THREE.Vector3(), look = new THREE.Vector3(t.x, ty, t.z);
    const time = game.time;
    if (shot === 'chase') target.set(t.x - fx * 8, ty + 2.4, t.z - fz * 8);
    else if (shot === 'front') { target.set(t.x + fx * 7 - fz * 1.5, ty - 0.2, t.z + fz * 7 + fx * 1.5); }
    else if (shot === 'roadside') target.copy(this.fixed);
    else if (shot === 'aerial') { const a = time * 0.25; target.set(t.x + Math.cos(a) * 30, ty + 26, t.z + Math.sin(a) * 30); }
    else if (shot === 'wheel') target.set(t.x - fz * 3.2 - fx * 1.5, ty - 0.45, t.z + fx * 3.2 - fz * 1.5);
    else if (shot === 'copter') { const h = game.police.heli; target.set(h.x, h.y - 1, h.z); }
    if (shot !== 'roadside' && shot !== 'copter') {
      // a shot that would put the lens in a wall or behind one falls back to the chase view
      const g = game.city.surfaceAt(target.x, target.z, 0.5);
      if (g > target.y - 0.5 || (shot !== 'aerial' && !game.city.lineOfSight(target.x, target.z, t.x, t.z, Math.min(target.y, ty + 1)))) {
        target.set(t.x - fx * 8, ty + 2.4, t.z - fz * 8);
      }
    }
    if (this.snap) { this.pos.copy(target); this.snap = false; }
    else this.pos.lerp(target, Math.min(1, dt * (shot === 'roadside' || shot === 'copter' ? 20 : 4)));
    this.look.copy(look);
    this.apply(game, dt);
  }
}
