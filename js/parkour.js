// On-foot movement and parkour: jog and sprint, a double jump with a front flip, a roll across car
// hoods, climbing any building wall, mantling onto roofs, and a landing roll after a long drop.
//
// Everything is arcade physics on the city's `Solids` boxes: a roof is just a box top, so the hero
// can stand on any building. A wall is climbable when you run (or jump) into it while pushing
// toward it. Poses are not animated here: the move sets `spinX`, `spinZ`, `tuck`, `climbing`
// and `mantle` on the Person, and `Person.animate` (people.js) turns those into a pose.
//
// `ParkourDemo` drives the same code in attract mode (?auto): every so often the hero pulls over,
// rolls across the car, flips, climbs the nearest building, jumps off it and drives on.

import { clamp, smooth, angleDiff } from './util.js';
import { SEA_Y } from './city.js';

const TAU = Math.PI * 2;
const WALK = 1.8, JOG = 4.8, SPRINT = 8.4;
// stamina (0..1): a full bar is about 7 s of sprinting (or fast swimming); it refills in about
// 4 s once you ease off. Run it dry and you're winded: no sprint until it's back to WINDED_OK.
const DRAIN = 1 / 7, REFILL = 1 / 4, REFILL_DELAY = 0.8, WINDED_OK = 0.35;
const GRAV = 16;
const CLIMB = 2.8, CLIMB_FAST = 4.8; // m/s up a wall
const REACH = 1.4; // ledges this low are mantled straight away, no climb needed
const ROLL_FALL = -11; // landing faster than this rolls
const SWIM_D = 1.1; // water deeper than this is swum; a swimmer's feet sit this far under the surface
const SWIM = 2.4, SWIM_FAST = 3.6; // m/s
const CLIMB_OUT = 2.9; // a swimmer pulls out onto anything up to this far above their feet

export class Parkour {
  constructor(game, person) {
    this.game = game;
    this.p = person;
    this.act = null; // climb | mantle | vault | roll
    this.jumps = 0;
    this.press = 0; // seconds spent pushing into a wall
    this.flipT = -1;
    this.coyote = 0;
    this.stamina = 1;
    this.winded = false;
    this.rest = 0; // seconds since the last sprint
    this.sprinting = false;
    this.q = [];
  }

  /** Reset to standing (respawn, getting out of a car). */
  reset() {
    const p = this.p;
    this.act = null; this.jumps = 0; this.flipT = -1; this.press = 0;
    p.spinX = p.spinZ = p.tuck = p.mantle = 0; p.climbing = false;
  }

  get busy() { return !!this.act; }

  // ── world queries ─────────────────────────────────────────────────────────────────────
  /** Solid boxes a body can stand on or climb: buildings, sheds, the pier house; not props. */
  solids(x, z, r) {
    return this.game.city.solids.query(x, z, r, this.q).filter((b) => !b.prop && !b.bound && b.h < 900);
  }

  /** Highest floor under (x, z) that is no more than a step above y: street, slab or roof. */
  floorAt(x, z, y) {
    let f = this.game.city.groundAt(x, z);
    const wl = this.game.city.waterAt(x, z, 0.3);
    if (wl !== null && f < wl - SWIM_D) f = wl - SWIM_D; // deep water: you float
    for (const b of this.solids(x, z, 0.3)) {
      if (x > b.x0 - 0.2 && x < b.x1 + 0.2 && z > b.z0 - 0.2 && z < b.z1 + 0.2 && b.h <= y + 0.45 && b.h > f) f = b.h;
    }
    return f;
  }

  /** The nearest wall face within r of (x, z) that rises above y: { b, nx, nz, d }. */
  wallNear(x, z, y, r) {
    let best = null;
    for (const b of this.solids(x, z, r + 0.5)) {
      if (y >= b.h - 0.05) continue;
      if (b.y0 !== undefined && y + 1.5 < b.y0) continue;
      const cx = clamp(x, b.x0, b.x1), cz = clamp(z, b.z0, b.z1);
      const d = Math.hypot(x - cx, z - cz);
      if (d < 1e-4 || d > r) continue;
      if (!best || d < best.d) best = { b, nx: (x - cx) / d, nz: (z - cz) / d, d };
    }
    return best;
  }

  // ── per frame ─────────────────────────────────────────────────────────────────────────
  /**
   * Stamina: sprinting (or swimming fast) while moving drains it, easing off refills it. Returns
   * the control with sprint turned off when winded. The demo and trailer drivers never tire.
   */
  breathe(dt, c) {
    const g = this.game;
    if (g.auto || g.trailer?.active || c.wx !== undefined) { this.stamina = 1; this.winded = false; this.sprinting = !!c.sprint; return c; }
    const moving = Math.hypot(c.x || 0, c.y || 0) > 0.1 || this.act;
    let sprint = !!c.sprint && moving && !this.winded;
    if (sprint) {
      this.stamina = Math.max(0, this.stamina - DRAIN * dt);
      this.rest = 0;
      if (this.stamina <= 0) { this.winded = true; sprint = false; g.onWinded?.(); }
    } else {
      this.rest += dt;
      if (this.rest > REFILL_DELAY) this.stamina = Math.min(1, this.stamina + REFILL * dt * (moving ? 0.7 : 1));
      if (this.winded && this.stamina >= WINDED_OK) this.winded = false;
    }
    this.sprinting = sprint;
    return sprint === !!c.sprint ? c : { ...c, sprint };
  }

  /**
   * c: { x, y, sprint, jump } relative to the camera (camYaw), or { wx, wz } as a world-space
   * direction (the demo driver).
   */
  step(dt, c, camYaw) {
    const p = this.p;
    c = this.breathe(dt, c);
    if (this.act) { p.swimming = false; this[this.act.kind](dt, c); this.pose(dt); return; }
    const wl = this.game.city.waterAt(p.x, p.z, SWIM_D);
    if (wl !== null && p.y < wl - SWIM_D + 0.35) { this.swim(dt, c, camYaw, wl); return; }
    if (p.swimming) { p.swimming = false; this.game.fx?.paddle(p.x, p.y + 0.5, p.z); }

    let mx, mz;
    if (c.wx !== undefined) { mx = c.wx; mz = c.wz; } else {
      const fx = Math.sin(camYaw), fz = Math.cos(camYaw);
      mx = fx * c.y - fz * c.x; mz = fz * c.y + fx * c.x;
    }
    const l = Math.hypot(mx, mz);
    if (l > 1) { mx /= l; mz /= l; }
    const speed = c.sprint ? SPRINT : c.walk ? WALK : JOG;
    if (l > 0.1) {
      const d = angleDiff(p.yaw, Math.atan2(mx, mz));
      p.yaw += d * Math.min(1, dt * (p.grounded ? 12 : 4));
    }
    const acc = Math.min(1, dt * (p.grounded ? 10 : 2.5)); // a little air control
    p.vx += (mx * speed - p.vx) * acc;
    p.vz += (mz * speed - p.vz) * acc;

    // jump, and a second jump in the air with a front flip
    this.coyote -= dt;
    if (c.jump) {
      if (p.grounded || this.coyote > 0) {
        p.vy = 5.8; p.grounded = false; this.jumps = 1; this.coyote = 0;
        this.game.audio?.blip(520, 0.06, 0.06);
      } else if (this.jumps === 1) {
        p.vy = 6.6; this.jumps = 2; this.flipT = 0;
        this.game.audio?.sweep(420, 980, 0.35, 'triangle', 0.05);
      }
    }
    const wasGrounded = p.grounded, fallV = p.vy;
    const ox = p.x, oz = p.z;
    p.vy -= GRAV * dt;
    p.y += p.vy * dt;
    p.x += p.vx * dt; p.z += p.vz * dt;
    // the edge of a dock, pier or sea wall seen from the beach or the shallows is a wall, not a
    // step: pull up onto it (if it's low enough and you push into it) or stop
    const ledge = this.game.city.groundAt(p.x, p.z);
    if (ledge > p.y + 0.6 && ledge > this.game.city.groundAt(ox, oz) + 0.6) {
      const into = l > 0.3 ? Math.hypot(mx, mz) : 0;
      p.x = ox; p.z = oz;
      if (into && ledge - p.y <= CLIMB_OUT) { this.startMantle({ b: { h: ledge }, nx: -mx / l, nz: -mz / l }); this.act.x1 = ox + (mx / l) * 1.2; this.act.z1 = oz + (mz / l) * 1.2; this.pose(dt); return; }
      p.vx = p.vz = 0;
    }
    const res = this.game.city.collideCircle(p.x, p.z, 0.38, p.y + 0.1, true);
    if (res) { p.x = res.x; p.z = res.z; }

    const floor = this.floorAt(p.x, p.z, p.y);
    if (p.y <= floor) {
      p.y = floor;
      if (!wasGrounded) {
        this.jumps = 0; this.flipT = -1;
        const hs = Math.hypot(p.vx, p.vz);
        const splash = this.game.city.waterAt(p.x, p.z, SWIM_D);
        if (splash !== null) {
          // dropped into the water: a splash, and a dive score for the big ones
          this.game.fx?.splash(p.x, splash, p.z);
          this.game.audio?.splat?.();
          if (fallV < -9) this.game.onStunt?.('dive', { h: (fallV * fallV) / (2 * GRAV), flip: this.flipT >= 0 || this.jumps === 2 });
          p.vx *= 0.3; p.vz *= 0.3;
        } else if (fallV < ROLL_FALL) { this.startRoll(Math.max(hs, 3.5)); this.pose(dt); return; }
      }
      p.vy = 0; p.grounded = true;
    } else if (p.y > floor + 0.05 && wasGrounded) {
      // walked off an edge: a moment's grace to still jump
      p.grounded = false; this.coyote = 0.15; this.jumps = 0;
    }
    // a step up onto curbs, stairs and low ledges while walking
    if (p.grounded) p.y = floor;

    if (this.cars(dt)) { this.pose(dt); return; }
    this.walls(dt, mx, mz, l);
    this.pose(dt);
  }

  /**
   * In deep water: front crawl (Shift swims faster), bobbing at the surface. Swimming into a
   * beach wades out; into a dock, pier or sea wall up to CLIMB_OUT high pulls you out onto it.
   */
  swim(dt, c, camYaw, wl) {
    const p = this.p, city = this.game.city;
    if (!p.swimming) { p.swimming = true; this.flipT = -1; p.spinX = p.spinZ = p.tuck = 0; }
    this.jumps = 0;
    let mx, mz;
    if (c.wx !== undefined) { mx = c.wx; mz = c.wz; } else {
      const fx = Math.sin(camYaw), fz = Math.cos(camYaw);
      mx = fx * c.y - fz * c.x; mz = fz * c.y + fx * c.x;
    }
    const l = Math.hypot(mx, mz);
    if (l > 1) { mx /= l; mz /= l; }
    const speed = c.sprint ? SWIM_FAST : SWIM;
    if (l > 0.1) p.yaw += angleDiff(p.yaw, Math.atan2(mx, mz)) * Math.min(1, dt * 4);
    const acc = Math.min(1, dt * 2.5);
    p.vx += (mx * speed - p.vx) * acc;
    p.vz += (mz * speed - p.vz) * acc;
    // pull out onto whatever is ahead
    if (l > 0.3) {
      const ax = p.x + (mx / l) * 0.7, az = p.z + (mz / l) * 0.7;
      if (city.waterAt(ax, az, SWIM_D) === null) {
        const f = this.floorAt(ax, az, p.y + CLIMB_OUT + 0.5);
        if (f <= p.y + 0.9) { p.swimming = false; p.y = f; p.grounded = true; return; }
        if (f - p.y <= CLIMB_OUT) { p.swimming = false; this.startMantle({ b: { h: f }, nx: -mx / l, nz: -mz / l }); this.act.dur = 0.8; this.act.x1 = p.x + (mx / l) * 1.4; this.act.z1 = p.z + (mz / l) * 1.4; this.pose(dt); return; }
        // a wall too high: no way through
        const into = p.vx * mx / l + p.vz * mz / l;
        if (into > 0) { p.vx -= (mx / l) * into; p.vz -= (mz / l) * into; }
      }
    }
    p.x += p.vx * dt; p.z += p.vz * dt;
    const res = city.collideCircle(p.x, p.z, 0.38, p.y + 0.1, true);
    if (res) { p.x = res.x; p.z = res.z; }
    // surface after a plunge, then bob
    const target = wl - SWIM_D + Math.sin(this.game.time * 2.2) * 0.05;
    if (p.vy < 0 && p.y > target - 1.2) { p.vy += 14 * dt; p.y += p.vy * dt; }
    else { p.vy = 0; p.y += (target - p.y) * Math.min(1, dt * 3); }
    p.grounded = true;
    if (Math.hypot(p.vx, p.vz) > 0.8 && Math.random() < 0.3) this.game.fx?.paddle(p.x + Math.sin(p.yaw) * 0.6, wl, p.z + Math.cos(p.yaw) * 0.6);
    // a jump in the water is a little kick up (lets you grab a low ledge)
    if (c.jump) { p.vy = 0; p.y += 0.25; }
  }

  /** Bump into cars, or roll across one when running at it. */
  cars() {
    const g = this.game, p = this.p;
    const hs = Math.hypot(p.vx, p.vz);
    for (const v of g.vehicles) {
      if (v.kind !== 'car' || v.held) continue;
      const dx = p.x - v.x, dz = p.z - v.z;
      if (Math.abs(dx) > 5 || Math.abs(dz) > 5) continue;
      if (p.y > v.y + v.spec.roof + 0.1) continue; // jumping over it
      const fx = v.fwdX, fz = v.fwdZ;
      const along = dx * fx + dz * fz, side = dx * fz - dz * fx;
      const hl = v.spec.L / 2 + 0.3, hw = v.spec.W / 2 + 0.3;
      if (Math.abs(along) >= hl || Math.abs(side) >= hw) continue;
      // running at it: roll over the hood
      const ux = p.vx / (hs || 1), uz = p.vz / (hs || 1);
      if (p.grounded && hs > 3.2 && -(dx * ux + dz * uz) > 0) { this.startVault(v, ux, uz, hs); return true; }
      const pa = hl - Math.abs(along), ps = hw - Math.abs(side);
      if (pa < ps) { p.x += fx * Math.sign(along) * pa; p.z += fz * Math.sign(along) * pa; }
      else { p.x += fz * Math.sign(side) * ps; p.z += -fx * Math.sign(side) * ps; }
    }
    return false;
  }

  /** Pushing into a wall: mantle a low ledge, or start climbing. */
  walls(dt, mx, mz, l) {
    const p = this.p;
    const w = l > 0.3 ? this.wallNear(p.x, p.z, p.y, 0.48) : null;
    if (!w || (mx * -w.nx + mz * -w.nz) / l < 0.55) { this.press = 0; return; }
    if (w.b.h - p.y <= REACH) { this.startMantle(w); return; }
    this.press += dt;
    if (!p.grounded || this.press > 0.12) {
      this.act = { kind: 'climb', b: w.b };
      p.vx = p.vz = 0; p.vy = 0; p.grounded = false;
      this.flipT = -1; this.press = 0;
      this.game.audio?.blip(300, 0.05, 0.05);
    }
  }

  // ── moves ─────────────────────────────────────────────────────────────────────────────
  climb(dt, c) {
    const p = this.p, b = this.act.b;
    const up = c.wx !== undefined ? (c.up ?? 1) : c.y;
    const lat = c.wx !== undefined ? 0 : c.x;
    const rate = c.sprint ? CLIMB_FAST : CLIMB;
    // stick to the face: nearest point on the box, then out along its normal
    let cx = clamp(p.x, b.x0, b.x1), cz = clamp(p.z, b.z0, b.z1);
    let d = Math.hypot(p.x - cx, p.z - cz) || 1;
    let nx = (p.x - cx) / d, nz = (p.z - cz) / d;
    // shimmy sideways along the wall (wraps round corners)
    const rx = nz, rz = -nx;
    p.x += rx * lat * 1.7 * dt; p.z += rz * lat * 1.7 * dt;
    cx = clamp(p.x, b.x0, b.x1); cz = clamp(p.z, b.z0, b.z1);
    d = Math.hypot(p.x - cx, p.z - cz) || 1;
    nx = (p.x - cx) / d; nz = (p.z - cz) / d;
    p.x = cx + nx * 0.36; p.z = cz + nz * 0.36;
    p.yaw = Math.atan2(-nx, -nz);
    p.y += up * rate * dt;
    p.vx = p.vz = p.vy = 0;
    p.climbV = Math.hypot(up * rate, lat * 1.7);
    this.climbNormal = { nx, nz };
    if (c.jump) {
      // kick off the wall, turning away from it; the double jump stays available
      this.act = null;
      p.vx = nx * 5.5; p.vz = nz * 5.5; p.vy = 6.2;
      p.yaw = Math.atan2(nx, nz);
      this.jumps = 1;
      this.game.audio?.blip(520, 0.06, 0.06);
      return;
    }
    if (p.y >= b.h - 1.05) { this.startMantle({ b, nx, nz }); return; }
    const floor = this.floorAt(p.x, p.z, p.y);
    if (p.y <= floor) { p.y = floor; this.act = null; p.grounded = true; }
  }

  startMantle(w) {
    const p = this.p;
    this.act = { kind: 'mantle', t: 0, dur: 0.48, x0: p.x, y0: p.y, z0: p.z, x1: p.x - w.nx * 0.85, z1: p.z - w.nz * 0.85, y1: w.b.h };
    p.yaw = Math.atan2(-w.nx, -w.nz);
    p.vx = p.vz = p.vy = 0;
    this.game.audio?.blip(240, 0.07, 0.05);
  }

  mantle(dt) {
    const p = this.p, A = this.act;
    A.t += dt;
    const u = clamp(A.t / A.dur, 0, 1);
    // rise to the lip first, then roll over it
    const up = smooth(clamp(u / 0.6, 0, 1)), over = smooth(clamp((u - 0.35) / 0.65, 0, 1));
    p.y = A.y0 + (A.y1 - A.y0) * up + Math.sin(Math.PI * over) * 0.15;
    p.x = A.x0 + (A.x1 - A.x0) * over; p.z = A.z0 + (A.z1 - A.z0) * over;
    p.mantle = u;
    if (u >= 1) {
      this.act = null; p.mantle = 0; p.y = A.y1; p.grounded = true; this.jumps = 0;
      if (A.y1 > 18 && p === this.game.player.person) this.game.onEvent?.('rooftop', { h: A.y1 });
      p.vx = Math.sin(p.yaw) * 2; p.vz = Math.cos(p.yaw) * 2;
    }
  }

  startVault(v, ux, uz, hs) {
    const p = this.p;
    // how far to travel to come out the far side of the car, along the run direction
    const e = Math.abs(ux * v.fwdX + uz * v.fwdZ) * v.spec.L / 2 + Math.abs(ux * v.fwdZ - uz * v.fwdX) * v.spec.W / 2;
    const t0 = (v.x - p.x) * ux + (v.z - p.z) * uz;
    const total = t0 + e + 0.8;
    const sp = Math.max(hs, 5.5);
    this.act = {
      kind: 'vault', t: 0, dur: clamp(total / sp, 0.5, 0.85), x0: p.x, z0: p.z, y0: p.y, ux, uz, total, sp,
      top: v.y + v.spec.roof * 0.8 + 0.15, dir: Math.random() < 0.5 ? 1 : -1,
    };
    p.yaw = Math.atan2(ux, uz);
    p.grounded = false;
    this.game.audio?.sweep(260, 520, 0.4, 'triangle', 0.05);
  }

  vault(dt) {
    const p = this.p, A = this.act;
    A.t += dt;
    const u = clamp(A.t / A.dur, 0, 1);
    p.x = A.x0 + A.ux * A.total * u; p.z = A.z0 + A.uz * A.total * u;
    const end = this.game.city.groundAt(p.x, p.z);
    p.y = A.y0 + (end - A.y0) * u + Math.max(0, A.top - A.y0) * Math.sin(Math.PI * Math.min(1, u * 1.15));
    // a side roll across the hood
    p.spinZ = A.dir * TAU * smooth(u);
    p.tuck = Math.sin(Math.PI * u) * 0.7;
    if (u >= 1) {
      this.act = null; p.spinZ = 0; p.tuck = 0; p.grounded = true; p.y = end;
      p.vx = A.ux * A.sp * 0.9; p.vz = A.uz * A.sp * 0.9; p.vy = 0;
    }
  }

  startRoll(hs) {
    const p = this.p;
    const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw);
    this.act = { kind: 'roll', t: 0, dur: 0.62, fx, fz, sp: Math.min(hs, 7) };
    p.vy = 0; p.grounded = true;
    this.game.audio?.splat?.();
  }

  roll(dt) {
    const p = this.p, A = this.act;
    A.t += dt;
    const u = clamp(A.t / A.dur, 0, 1);
    const sp = A.sp * (1 - u * 0.4);
    p.x += A.fx * sp * dt; p.z += A.fz * sp * dt;
    const res = this.game.city.collideCircle(p.x, p.z, 0.38, p.y + 0.1, true);
    if (res) { p.x = res.x; p.z = res.z; }
    p.y = this.floorAt(p.x, p.z, p.y + 0.3);
    p.vx = A.fx * sp; p.vz = A.fz * sp;
    p.spinX = TAU * smooth(u);
    p.tuck = Math.sin(Math.PI * u);
    if (u >= 1) { this.act = null; p.spinX = 0; p.tuck = 0; }
  }

  /** Air flip and the pose flags Person.animate reads. */
  pose(dt) {
    const p = this.p;
    p.climbing = this.act?.kind === 'climb';
    if (p.climbing) p.climbPhase = (p.climbPhase || 0) + dt * p.climbV * 3.2;
    if (this.flipT >= 0) {
      this.flipT += dt;
      const u = clamp(this.flipT / 0.6, 0, 1);
      p.spinX = TAU * smooth(u);
      p.tuck = Math.sin(Math.PI * u);
      if (u >= 1) { this.flipT = -1; p.spinX = 0; p.tuck = 0; }
    } else if (!this.act) { p.spinX = 0; p.spinZ = 0; p.tuck *= Math.exp(-dt * 10); }
  }
}

// ── attract-mode routine ────────────────────────────────────────────────────────────────────
/**
 * A scripted parkour break for ?auto. Each phase steers the hero with a world-space direction,
 * and every phase has a timeout, so the demo can never get stuck: at worst the hero is put
 * back in the car.
 */
export class ParkourDemo {
  constructor(game) {
    this.game = game;
    this.wait = 38; // first break after the opening chase and a few gadgets
    this.s = null;
  }

  get active() { return !!this.s; }

  /** Called from the game's demo update: may stop the car and take over the hero. */
  update(dt) {
    const g = this.game, pl = g.player;
    if (!this.s) {
      this.wait -= dt;
      const v = pl.vehicle;
      if (this.wait > 0 || !v || v.kind !== 'car' || g.gadgets.demoAct) return;
      this.s = { phase: 'stop', t: 0, total: 0, car: v };
      g.hud.banner('Parkour', 'Shift sprint · Space twice to flip · run into walls to climb · sprint at cars to roll');
      return;
    }
    const S = this.s;
    S.t += dt; S.total += dt;
    if (S.total > 55) this.finish(true);
  }

  /** In 'stop' the car brakes (game.updateAuto asks); afterwards this returns the foot controls. */
  get braking() { return this.s?.phase === 'stop'; }

  control(dt) {
    const g = this.game, pl = g.player, S = this.s;
    if (!S) return null;
    const p = pl.person, pk = pl.parkour, car = S.car;
    const to = (x, z, sprint = true, extra = {}) => {
      const dx = x - p.x, dz = z - p.z, d = Math.hypot(dx, dz) || 1;
      return { wx: dx / d, wz: dz / d, sprint, jump: false, ...extra };
    };
    const next = (phase, extra = {}) => { Object.assign(S, { phase, t: 0 }, extra); };
    const idle = { wx: 0, wz: 0, sprint: false, jump: false };

    switch (S.phase) {
      case 'stop':
        if (car.speed < 1.2 || S.t > 7) {
          pl.exit(); pk.reset();
          // step back from the car, then run at it
          const sx = p.x - car.x, sz = p.z - car.z, sd = Math.hypot(sx, sz) || 1;
          next('backoff', { bx: car.x + (sx / sd) * 7, bz: car.z + (sz / sd) * 7 });
        }
        return null;
      case 'backoff':
        if (Math.hypot(S.bx - p.x, S.bz - p.z) < 0.8 || S.t > 2.5) next('turn');
        return to(S.bx, S.bz, false);
      case 'turn':
        if (S.t > 0.35) next('vault');
        return { ...to(car.x, car.z, false), wx: (car.x - p.x) * 0.01, wz: (car.z - p.z) * 0.01 };
      case 'vault':
        if (pk.act?.kind === 'vault') S.rolled = true;
        // then flip along the road (open space), not on toward the buildings
        if ((S.rolled && !pk.act) || S.t > 4) {
          const sgn = car.fwdX * Math.sin(p.yaw) + car.fwdZ * Math.cos(p.yaw) >= 0 ? 1 : -1;
          next('flip', { fx: car.fwdX * sgn, fz: car.fwdZ * sgn });
        }
        return to(car.x, car.z, true);
      case 'flip': {
        // ran into a wall anyway: climb that one
        if (pk.act?.kind === 'climb') { next('climb', { w: { b: pk.act.b } }); return { wx: 0.0001, wz: 0, up: 1, sprint: true }; }
        const c = { wx: S.fx, wz: S.fz, sprint: true, jump: false };
        if (S.t > 0.5 && !S.j1) { S.j1 = true; c.jump = true; }
        else if (S.t > 0.8 && !S.j2) { S.j2 = true; c.jump = true; }
        if (S.t > 1.7 && p.grounded && !pk.act) {
          const w = this.pickWall();
          if (!w) { next('return'); break; }
          next('toWall', { w });
        }
        return c;
      }
      case 'toWall': {
        const { b } = S.w;
        if (pk.act?.kind === 'climb' || pk.act?.kind === 'mantle') next('climb');
        if (S.t > 9) next('return');
        // aim at the middle of the nearest face, slightly into it
        const cx = clamp(p.x, b.x0 + 1, b.x1 - 1), cz = clamp(p.z, b.z0 + 1, b.z1 - 1);
        return to(cx, cz, true);
      }
      case 'climb':
        if (!pk.act && p.grounded && p.y > 3) next('roof', { cx: (S.w.b.x0 + S.w.b.x1) / 2, cz: (S.w.b.z0 + S.w.b.z1) / 2 });
        else if (!pk.act && S.t > 1) next('return');
        if (S.t > 30) next('return');
        return { wx: 0.0001, wz: 0, up: 1, sprint: true, jump: false };
      case 'roof': {
        const c = to(S.cx, S.cz, true);
        if (S.t > 0.9 && !S.j1) { S.j1 = true; c.jump = true; }
        else if (S.t > 1.2 && !S.j2) { S.j2 = true; c.jump = true; }
        if (S.t > 2.4 && p.grounded && !pk.act) next('leap');
        return c;
      }
      case 'leap':
        // run off the edge nearest the car: a long drop and a landing roll
        if (p.y < 1 && p.grounded && !pk.act) next('return');
        if (S.t > 8) next('return');
        return to(car.x, car.z, true);
      case 'return':
        if (Math.hypot(car.x - p.x, car.z - p.z) < 3.2 && !pk.act) { this.finish(false); return idle; }
        if (S.t > 12) { this.finish(true); return idle; }
        return to(car.x, car.z, true);
    }
    return idle;
  }

  /** The nearest building face 10–45 m tall within 40 m, preferring short runs. */
  pickWall() {
    const g = this.game, p = g.player.person;
    let best = null;
    for (const b of g.city.solids.query(p.x, p.z, 40, [])) {
      if (b.prop || b.bound || b.y0 !== undefined) continue;
      const hgt = b.h - p.y;
      if (hgt < 10 || hgt > 45) continue;
      if (b.x1 - b.x0 < 4 || b.z1 - b.z0 < 4) continue;
      const cx = clamp(p.x, b.x0, b.x1), cz = clamp(p.z, b.z0, b.z1);
      const d = Math.hypot(p.x - cx, p.z - cz);
      if (d < 2 || d > 40) continue;
      if (!g.city.lineOfSight(p.x, p.z, cx + (p.x - cx) / d * 0.6, cz + (p.z - cz) / d * 0.6, p.y + 1)) continue;
      const score = d + hgt * 0.3;
      if (!best || score < best.score) best = { b, score };
    }
    return best;
  }

  finish(teleport) {
    const g = this.game, pl = g.player, car = this.s?.car;
    this.s = null;
    this.wait = 75;
    pl.parkour.reset();
    if (!pl.vehicle) {
      if (!car || car.dead || !g.vehicles.includes(car)) { g.startAuto(); return; }
      if (teleport) { pl.person.x = car.x; pl.person.z = car.z; }
      pl.enter(car);
      g.startAuto();
      g.camera.snap = true;
    }
  }
}
