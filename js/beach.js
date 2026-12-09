// Beach toys: a volleyball court on the sand with a ball you can head, kick or drive into.
//
// The ball is a tiny rigid sphere: gravity, a bouncy sand floor, drag, and the net as a thin wall
// below its top. Anyone in reach (the hero on foot, any car) knocks it with their own velocity
// plus a pop upward, so running into it is a header and driving into it is a punt. Keep the ball
// over the net and the rally counter goes up.

import * as THREE from 'three';
import { COURT } from './city.js';

const R = 0.23, NET_H = 2.43, NET_W = 9;

export class Beach {
  constructor(game) {
    this.game = game;
    const S = game.scene, city = game.city;
    const gy = city.groundAt(COURT.x, COURT.z);
    // net: two posts and a mesh panel with a white top tape
    const post = new THREE.MeshStandardMaterial({ color: 0xf2f0ea, roughness: 0.5 });
    for (const s of [-1, 1]) {
      const p = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, NET_H + 0.3, 8), post);
      p.position.set(COURT.x, gy + (NET_H + 0.3) / 2, COURT.z + s * (NET_W / 2 + 0.3));
      p.castShadow = true; S.add(p);
    }
    const c = document.createElement('canvas'); c.width = 256; c.height = 64;
    const g = c.getContext('2d');
    g.strokeStyle = 'rgba(20,20,20,0.9)'; g.lineWidth = 2;
    for (let x = 0; x <= 256; x += 8) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, 64); g.stroke(); }
    for (let y = 0; y <= 64; y += 8) { g.beginPath(); g.moveTo(0, y); g.lineTo(256, y); g.stroke(); }
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, 256, 6);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const net = new THREE.Mesh(new THREE.PlaneGeometry(NET_W, 1), new THREE.MeshStandardMaterial({ map: tex, transparent: true, side: THREE.DoubleSide, alphaTest: 0.2 }));
    net.position.set(COURT.x, gy + NET_H - 0.5, COURT.z); net.rotation.y = Math.PI / 2;
    S.add(net);
    // court lines: a rope rectangle on the sand
    const rope = new THREE.MeshBasicMaterial({ color: 0x2a7bd0 });
    for (const [w, d, x, z] of [[16, 0.08, 0, -4], [16, 0.08, 0, 4], [0.08, 8, -8, 0], [0.08, 8, 8, 0]]) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.03, d), rope);
      m.position.set(COURT.x + x, city.groundAt(COURT.x + x, COURT.z + z) + 0.02, COURT.z + z);
      S.add(m);
    }
    // the ball: white with coloured panels
    const bc = document.createElement('canvas'); bc.width = 256; bc.height = 128;
    const bg = bc.getContext('2d');
    ['#ffffff', '#ffd166', '#2a7bd0', '#ffffff', '#ffd166', '#2a7bd0'].forEach((col, k) => { bg.fillStyle = col; bg.fillRect(0, (k * 128) / 6, 256, 128 / 6 + 1); });
    const bt = new THREE.CanvasTexture(bc); bt.colorSpace = THREE.SRGBColorSpace;
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(R, 20, 14), new THREE.MeshStandardMaterial({ map: bt, roughness: 0.45 }));
    this.mesh.castShadow = true;
    S.add(this.mesh);
    this.reset();
    this.rally = 0;
  }

  reset() {
    const gy = this.game.city.groundAt(COURT.x + 2, COURT.z);
    Object.assign(this, { x: COURT.x + 2, y: gy + 1.2, z: COURT.z, vx: 0, vy: 0, vz: 0, away: 0, side: 1 });
  }

  update(dt) {
    const g = this.game, city = g.city;
    const d0 = Math.hypot(this.x - COURT.x, this.z - COURT.z);
    // far from the court, and nobody near it for a while: back to the net
    this.away = d0 > 40 ? this.away + dt : 0;
    if (this.away > 12) this.reset();
    const t = g.player.target();
    if (Math.hypot(t.x - this.x, t.z - this.z) > 120) return;
    // gravity, drag, motion
    this.vy -= 9.8 * dt;
    const k = Math.exp(-0.25 * dt);
    this.vx *= k; this.vz *= k;
    const px = this.x;
    this.x += this.vx * dt; this.y += this.vy * dt; this.z += this.vz * dt;
    // the net: a wall below the tape, across the court
    if (Math.abs(this.z - COURT.z) < NET_W / 2 && (px - COURT.x) * (this.x - COURT.x) < 0) {
      if (this.y < city.groundAt(COURT.x, COURT.z) + NET_H) { this.x = px; this.vx *= -0.4; }
      else {
        // over the net: a point for the rally
        this.rally++;
        if (this.rally >= 2) g.hud.center(`Rally ×${this.rally}`);
        if (this.rally === 5) g.onEvent?.('rally', {});
      }
    }
    // the sand: bounce, roll, and the rally ends
    const floor = Math.max(city.groundAt(this.x, this.z), city.waterAt(this.x, this.z, 0.1) ?? -99) + R;
    if (this.y < floor) {
      this.y = floor;
      if (this.vy < -1.5) { this.vy *= -0.55; if (this.rally > 0 && this.rally >= 3) { const cash = g.auto ? 0 : this.rally * 25; g.money += cash; g.hud.toast(`🏐 Rally of ${this.rally}!${cash ? `  +$${cash}` : ''}`, 'good'); } this.rally = 0; }
      else this.vy = 0;
      const f = Math.exp(-2.2 * dt); this.vx *= f; this.vz *= f;
    }
    // hits: the hero on foot (a header or a kick) and any car
    const p = g.player.person;
    if (g.player.mode === 'foot') this.hit(p.x, p.y + (this.y - p.y > 1.2 ? 1.75 : 0.5), p.z, p.vx, p.vz, 0.75, 1);
    for (const v of g.vehicles) if (v.kind === 'car' && Math.abs(v.x - this.x) < 4 && Math.abs(v.z - this.z) < 4) this.hit(v.x, v.y + 0.6, v.z, v.vx, v.vz, v.spec.W * 0.6, 1.2);
    this.mesh.position.set(this.x, this.y, this.z);
    this.mesh.rotation.x += this.vz * dt / R; this.mesh.rotation.z -= this.vx * dt / R;
  }

  hit(x, y, z, vx, vz, reach, power) {
    const dx = this.x - x, dy = this.y - y, dz = this.z - z;
    const d = Math.hypot(dx, dy * 0.6, dz);
    if (d > reach + R || this.cool > this.game.time) return;
    this.cool = this.game.time + 0.25;
    const n = Math.hypot(dx, dz) || 1;
    const sp = Math.hypot(vx, vz);
    this.vx = (dx / n) * 2 + vx * 1.1 * power;
    this.vz = (dz / n) * 2 + vz * 1.1 * power;
    this.vy = 5.5 + Math.min(4, sp * 0.3);
    this.game.audio?.blip(420, 0.06, 0.08);
  }
}
