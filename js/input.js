// Keyboard, mouse and gamepad, read once per frame into one control snapshot.
//
// Controllers: any pad the browser exposes with the standard mapping (Xbox, PlayStation, Switch Pro,
// 8BitDo, Steam Deck / handheld PCs). Face buttons are by position, so Xbox A = PlayStation ✕ =
// Switch B. A few pad buttons also stand in for keys (PAD_KEYS), so the menus, phone and camera
// work on a pad without their own code. On-screen prompts ask `label(action)` for the glyph of
// whatever was used last. On Xbox's Edge browser the pad drives a mouse cursor unless the page asks
// for raw gamepad input, which we do.

import { clamp } from './util.js';

// pad button → the key it stands in for (standard mapping indices)
// (LB is the gadget wheel; the radio is on the D-pad ◀▶ in a car)
const PAD_KEYS = { 9: 'Escape', 12: 'KeyP', 13: 'KeyC', 11: 'KeyH' };

// prompt labels per action: keyboard, then pad button index (or a stick/trigger name)
const ACTIONS = {
  use: ['F', 3], action: ['E', 2], jump: ['Space', 0], sprint: ['Shift', 5], gadget: ['G', 1],
  gadgetSel: ['1–0', 'dpadLR'], switch: ['X', 8], phone: ['P', 12], phoneTabs: ['[ ]', 'dpadLR'], radio: ['R', 'dpadLR'],
  aim: ['right mouse', 6], fire: ['G / left click', 7], wheel: ['Tab', 'holdLB'], select: ['click', 0], back: ['P', 1], phoneMove: ['', 'dpadUD'],
  horn: ['H', 11], pause: ['Esc', 9], camera: ['C', 13], drive: ['W/S', 'triggers'], steer: ['A/D', 'lstick'],
  move: ['WASD', 'lstick'], look: ['drag', 'rstick'], handbrake: ['Space', 0], up: ['Space', 7], down: ['Shift', 6],
  strafe: ['Q/E', 'bumpers'], slide: ['Space', 0], autorun: ['Q', 10], walk: ['V', 'lstickLight'],
};
const GLYPHS = {
  xbox: ['Ⓐ', 'Ⓑ', 'Ⓧ', 'Ⓨ', 'LB', 'RB', 'LT', 'RT', 'View', 'Menu', 'LS', 'RS', 'D-pad ▲', 'D-pad ▼', 'D-pad ◀', 'D-pad ▶'],
  playstation: ['✕', '○', '□', '△', 'L1', 'R1', 'L2', 'R2', 'Create', 'Options', 'L3', 'R3', 'D-pad ▲', 'D-pad ▼', 'D-pad ◀', 'D-pad ▶'],
  // Switch Pro by position: bottom B, right A, left Y, top X
  nintendo: ['B', 'A', 'Y', 'X', 'L', 'R', 'ZL', 'ZR', '−', '+', 'L-stick press', 'R-stick press', 'D-pad ▲', 'D-pad ▼', 'D-pad ◀', 'D-pad ▶'],
};
const PAD_EXTRA = {
  xbox: { holdLB: 'hold LB', dpadUD: 'D-pad ▲▼', dpadLR: 'D-pad ◀▶', triggers: 'RT/LT', lstick: 'left stick', rstick: 'right stick', bumpers: 'LB/RB', lstickLight: 'tilt the stick a little' },
  playstation: { holdLB: 'hold L1', dpadUD: 'D-pad ▲▼', dpadLR: 'D-pad ◀▶', triggers: 'R2/L2', lstick: 'left stick', rstick: 'right stick', bumpers: 'L1/R1', lstickLight: 'tilt the stick a little' },
  nintendo: { holdLB: 'hold L', dpadUD: 'D-pad ▲▼', dpadLR: 'D-pad ◀▶', triggers: 'ZR/ZL', lstick: 'left stick', rstick: 'right stick', bumpers: 'L/R', lstickLight: 'tilt the stick a little' },
};

/** Which family a pad belongs to, from its id string (vendor ids: Sony 054c, Nintendo 057e). */
export function padFamily(id = '') {
  const s = id.toLowerCase();
  if (/xbox|045e|xinput/.test(s)) return 'xbox'; // before Sony: Xbox pads are also "Wireless Controller"
  if (/054c|dualsense|dualshock|playstation|wireless controller/.test(s)) return 'playstation';
  if (/057e|nintendo|pro controller|joy-con/.test(s)) return 'nintendo';
  return 'xbox';
}

export class Input {
  constructor(el) {
    this.keys = new Set();
    this.hits = new Set();
    this.drag = { dx: 0, dy: 0, active: false, last: 0 };
    this.wheel = 0;
    this.pad = null;
    this.padPrev = [];
    this.usingPad = false; // the last thing touched was a controller (prompts show pad glyphs)
    this.padKind = 'xbox';
    // Xbox Edge: deliver the controller as a gamepad, not as a mouse cursor
    try { if ('gamepadInputEmulation' in navigator) navigator.gamepadInputEmulation = 'gamepad'; } catch { /* read-only elsewhere */ }
    addEventListener('gamepadconnected', (e) => { this.padKind = padFamily(e.gamepad.id); this.usingPad = true; this.onDevice?.(); });
    addEventListener('pointerdown', () => { if (this.usingPad) { this.usingPad = false; this.onDevice?.(); } }, true);
    addEventListener('keydown', (e) => {
      if (this.usingPad && !e.repeat) { this.usingPad = false; this.onDevice?.(); }
      if (e.target?.tagName === 'INPUT') return;
      if (!this.keys.has(e.code)) this.hits.add(e.code);
      this.keys.add(e.code);
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(e.code)) e.preventDefault();
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
    this.mouseAim = false;
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('pointerdown', (e) => {
      if (e.button === 2) this.mouseAim = true;
      else if (e.button === 0 && this.mouseAim) this.hits.add('MouseFire');
    });
    addEventListener('pointerup', (e) => { if (e.button === 2) this.mouseAim = false; });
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
    const pads = navigator.getGamepads ? [...navigator.getGamepads()].filter((p) => p && p.connected) : [];
    // prefer a pad with the standard layout; the most recently active one wins
    this.pad = pads.filter((p) => p.mapping === 'standard').sort((a, b) => b.timestamp - a.timestamp)[0] || pads[0] || null;
    const P = this.pad;
    this.padHits = new Set();
    if (!!P !== !!this.hadPad) { this.hadPad = !!P; if (P) this.padKind = padFamily(P.id); this.onDevice?.(); }
    if (P) {
      P.buttons.forEach((b, i) => { if (b.pressed && !this.padPrev[i]) this.padHits.add(i); });
      this.padPrev = P.buttons.map((b) => b.pressed);
      for (const i of this.padHits) if (PAD_KEYS[i] && !(this.uiCapture && (i === 12 || i === 13))) this.hits.add(PAD_KEYS[i]);
      const kind = padFamily(P.id);
      const active = this.padHits.size > 0 || P.axes.some((a) => Math.abs(a) > 0.5);
      if ((active && !this.usingPad) || kind !== this.padKind) { this.usingPad = this.usingPad || active; this.padKind = kind; this.onDevice?.(); }
    } else this.padPrev = [];
  }

  padBtn(i) { return !!this.pad?.buttons[i]?.pressed; }
  padValue(i) { return this.pad?.buttons[i]?.value || 0; }
  /** On foot: aim with LT or the right mouse button. */
  get aimHeld() { return this.mouseAim || this.padValue(6) > 0.3; }
  padHit(i) { return !!this.padHits?.has(i); }
  padAxis(i) { const v = this.pad?.axes[i] ?? 0; return Math.abs(v) < 0.15 ? 0 : (v - Math.sign(v) * 0.15) / 0.85; }

  /** Prompt text for an action: the key, or the pad glyph when a controller was used last. */
  label(action) {
    const a = ACTIONS[action];
    if (!a) return action;
    if (!this.usingPad) return a[0];
    return typeof a[1] === 'number' ? GLYPHS[this.padKind][a[1]] : PAD_EXTRA[this.padKind][a[1]];
  }

  /** Controller rumble (where the browser supports it): strong/weak 0..1. */
  rumble(strong, weak = strong, ms = 180) {
    const act = this.pad?.vibrationActuator;
    if (!act || !this.usingPad) return;
    const now = performance.now();
    if (now < (this.rumbleUntil || 0) && strong <= (this.rumbleK || 0)) return; // don't stack small buzzes on a big one
    this.rumbleUntil = now + ms; this.rumbleK = strong;
    act.playEffect?.('dual-rumble', { duration: ms, strongMagnitude: clamp(strong, 0, 1), weakMagnitude: clamp(weak, 0, 1) }).catch?.(() => {});
  }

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
      strafe = strafe || (this.padBtn(5) ? 1 : 0) - (this.padBtn(4) ? 1 : 0);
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
    // Q / L3 toggles auto-run, V toggles walking; a light push of the stick walks too
    let autorun = this.hit('KeyQ'), walkToggle = this.hit('KeyV'), light = false;
    if (this.pad) {
      const kx = x, ky = y;
      x = x || this.padAxis(0); y = y || -this.padAxis(1);
      if (!kx && !ky) { const m = Math.hypot(x, y); light = m > 0.12 && m < 0.55; }
      sprint = sprint || this.padBtn(5);
      jump = jump || (!this.uiCapture && this.padHit(0));
      autorun = autorun || this.padHit(10);
    }
    return { x, y, sprint, jump, autorun, walkToggle, light };
  }

  /** Enter/exit: F or pad Y. */
  get use() { return this.hit('KeyF', 'Enter') || this.padHit(3); }
  get action() { return this.hit('KeyE') || this.padHit(2); }

  /** Camera orbit from mouse drag or the right stick. */
  look() {
    const d = this.drag;
    let dx = d.dx, dy = d.dy;
    d.dx = 0; d.dy = 0;
    if (this.pad && !this.wheelOpen) { const k = this.aimHeld ? 0.55 : 1; dx += this.padAxis(2) * 14 * k; dy += this.padAxis(3) * 8 * k; if (this.padAxis(2) || this.padAxis(3)) d.last = performance.now(); }
    const w = this.wheel; this.wheel = 0;
    return { dx, dy, wheel: w, recent: performance.now() - d.last < 1800 };
  }

  endFrame() { this.hits.clear(); }
}
