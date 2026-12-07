// Keyboard, mouse and gamepad, read once per frame into one control snapshot.

import { clamp } from './util.js';

export class Input {
  constructor(el) {
    this.keys = new Set();
    this.hits = new Set();
    this.drag = { dx: 0, dy: 0, active: false, last: 0 };
    this.wheel = 0;
    this.pad = null;
    this.padPrev = [];
    addEventListener('keydown', (e) => {
      if (e.target?.tagName === 'INPUT') return;
      if (!this.keys.has(e.code)) this.hits.add(e.code);
      this.keys.add(e.code);
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(e.code)) e.preventDefault();
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
    el.addEventListener('pointerdown', (e) => { this.drag.active = true; this.drag.px = e.clientX; this.drag.py = e.clientY; el.setPointerCapture?.(e.pointerId); });
    el.addEventListener('pointermove', (e) => {
      if (!this.drag.active) return;
      this.drag.dx += e.clientX - this.drag.px; this.drag.dy += e.clientY - this.drag.py;
      this.drag.px = e.clientX; this.drag.py = e.clientY;
      this.drag.last = performance.now();
    });
    el.addEventListener('pointerup', () => { this.drag.active = false; });
    el.addEventListener('wheel', (e) => { this.wheel += Math.sign(e.deltaY); e.preventDefault(); }, { passive: false });
  }

  down(...codes) { return codes.some((c) => this.keys.has(c)); }
  hit(...codes) { return codes.some((c) => this.hits.has(c)); }

  /** Gamepad: standard mapping. */
  poll() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    this.pad = [...pads].find((p) => p && p.connected) || null;
    const P = this.pad;
    this.padHits = new Set();
    if (P) {
      P.buttons.forEach((b, i) => { if (b.pressed && !this.padPrev[i]) this.padHits.add(i); });
      this.padPrev = P.buttons.map((b) => b.pressed);
    }
  }

  padBtn(i) { return !!this.pad?.buttons[i]?.pressed; }
  padHit(i) { return !!this.padHits?.has(i); }
  padAxis(i) { const v = this.pad?.axes[i] ?? 0; return Math.abs(v) < 0.15 ? 0 : v; }

  /** Drive controls. Steer +1 = right. */
  car() {
    let throttle = (this.down('KeyW', 'ArrowUp') ? 1 : 0) - (this.down('KeyS', 'ArrowDown') ? 1 : 0);
    let steer = (this.down('KeyD', 'ArrowRight') ? 1 : 0) - (this.down('KeyA', 'ArrowLeft') ? 1 : 0);
    let handbrake = this.down('Space');
    if (this.pad) {
      const rt = this.pad.buttons[7]?.value || 0, lt = this.pad.buttons[6]?.value || 0;
      if (rt || lt) throttle = rt - lt;
      steer = steer || this.padAxis(0);
      handbrake = handbrake || this.padBtn(0) || this.padBtn(5);
    }
    return { throttle: clamp(throttle, -1, 1), steer: clamp(steer, -1, 1), handbrake };
  }

  heli() {
    let fwd = (this.down('KeyW', 'ArrowUp') ? 1 : 0) - (this.down('KeyS', 'ArrowDown') ? 1 : 0);
    let turn = (this.down('KeyD', 'ArrowRight') ? 1 : 0) - (this.down('KeyA', 'ArrowLeft') ? 1 : 0);
    let lift = (this.down('Space') ? 1 : 0) - (this.down('ShiftLeft', 'ShiftRight', 'ControlLeft') ? 1 : 0);
    let strafe = (this.down('KeyE') ? 1 : 0) - (this.down('KeyQ') ? 1 : 0);
    if (this.pad) {
      fwd = fwd || -this.padAxis(1);
      turn = turn || this.padAxis(0);
      strafe = strafe || this.padAxis(2);
      const rt = this.pad.buttons[7]?.value || 0, lt = this.pad.buttons[6]?.value || 0;
      lift = lift || rt - lt;
    }
    return { fwd, turn, lift, strafe };
  }

  foot() {
    let x = (this.down('KeyD', 'ArrowRight') ? 1 : 0) - (this.down('KeyA', 'ArrowLeft') ? 1 : 0);
    let y = (this.down('KeyW', 'ArrowUp') ? 1 : 0) - (this.down('KeyS', 'ArrowDown') ? 1 : 0);
    let sprint = this.down('ShiftLeft', 'ShiftRight');
    let jump = this.hit('Space');
    if (this.pad) {
      x = x || this.padAxis(0); y = y || -this.padAxis(1);
      sprint = sprint || this.padBtn(5) || this.padBtn(10);
      jump = jump || this.padHit(0);
    }
    return { x, y, sprint, jump };
  }

  /** Enter/exit: F or pad Y. */
  get use() { return this.hit('KeyF', 'Enter') || this.padHit(3); }
  get action() { return this.hit('KeyE') || this.padHit(2); }

  /** Camera orbit from mouse drag or the right stick. */
  look() {
    const d = this.drag;
    let dx = d.dx, dy = d.dy;
    d.dx = 0; d.dy = 0;
    if (this.pad) { dx += this.padAxis(2) * 14; dy += this.padAxis(3) * 8; if (this.padAxis(2) || this.padAxis(3)) d.last = performance.now(); }
    const w = this.wheel; this.wheel = 0;
    return { dx, dy, wheel: w, recent: performance.now() - d.last < 1800 };
  }

  endFrame() { this.hits.clear(); }
}
