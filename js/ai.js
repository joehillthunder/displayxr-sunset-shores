// Drivers: the code that fills a car's controls (throttle, steer, handbrake) the same way the
// player's keyboard does. Traffic keeps to the right-hand lane of the grid and turns at random,
// police chase (straight at you when they can see you, along the street grid when they can't),
// racers run checkpoint routes, and the attract-mode autopilot drives the hero car.

import { clamp, angleDiff } from './util.js';
import { ROADS, N, HALF_ROAD, LANE, neighbours, nearestNode, route, nodePos } from './city.js';

/** Steer toward (tx, tz) and hold `want` m/s. */
export function steerTo(car, tx, tz, want, { aggressive = false } = {}) {
  const ang = Math.atan2(tx - car.x, tz - car.z);
  const d = angleDiff(car.yaw, ang);
  const c = car.ctl;
  c.steer = clamp(-d * 2.4, -1, 1);
  const vf = car.vf;
  const err = want - vf;
  c.throttle = clamp(err * 0.35, -1, 1);
  if (Math.abs(d) > 1.3 && vf > 9) c.throttle = -0.6;
  c.handbrake = aggressive && Math.abs(d) > 0.9 && vf > 14;
  return d;
}

/** Look ahead for something in the way: returns a safe speed (Infinity if clear). */
function clearance(car, game, range = 20) {
  const fx = car.fwdX, fz = car.fwdZ;
  let safe = Infinity;
  const check = (x, z, r) => {
    const dx = x - car.x, dz = z - car.z;
    const ahead = dx * fx + dz * fz;
    if (ahead < 0 || ahead > range) return;
    const lat = Math.abs(dx * fz - dz * fx);
    if (lat > 1.4 + r) return;
    safe = Math.min(safe, Math.max(0, (ahead - 5.5) * 0.9));
  };
  for (const v of game.vehicles) if (v !== car && v.kind === 'car') check(v.x, v.z, v.radius);
  const p = game.player;
  if (p.mode === 'foot') check(p.person.x, p.person.z, 0.4);
  return safe;
}

// ── traffic ─────────────────────────────────────────────────────────────────────────────────
export class TrafficDriver {
  constructor(car, from, to, { cruise = 12 + Math.random() * 4, yieldTo = true } = {}) {
    this.car = car;
    this.cruise = cruise;
    this.yieldTo = yieldTo;
    this.wp = [];
    this.from = from; this.to = to;
    this.wait = 0;
    this.ignore = 0;
    this.queueLeg(from, to, true);
  }

  static dirOf(a, b) { return { x: Math.sign(b.i - a.i), z: Math.sign(b.j - a.j) }; }
  static right(d) { return { x: -d.z, z: d.x }; }

  /** Waypoints for driving the lane from node a to node b (stop line before b). */
  queueLeg(a, b) {
    const d = TrafficDriver.dirOf(a, b), r = TrafficDriver.right(d);
    const B = nodePos(b.i, b.j);
    this.wp.push({ x: B.x - d.x * (HALF_ROAD + 2) + r.x * LANE, z: B.z - d.z * (HALF_ROAD + 2) + r.z * LANE, end: true });
    this.from = a; this.to = b; this.dir = d;
  }

  /** At the stop line: pick the next street (never a U-turn) and add the turn's waypoints. */
  planTurn() {
    const a = this.from, b = this.to;
    const opts = neighbours(b.i, b.j).filter(([i, j]) => !(i === a.i && j === a.j)).map(([i, j]) => ({ i, j }));
    let c = opts[Math.floor(Math.random() * opts.length)] || a;
    if (this.autopilot && Math.random() < 0.6) {
      // the demo car likes long straights
      const st = opts.find((o) => o.i - b.i === b.i - a.i && o.j - b.j === b.j - a.j);
      if (st) c = st;
    }
    const din = this.dir, dout = TrafficDriver.dirOf(b, c);
    const rin = TrafficDriver.right(din), rout = TrafficDriver.right(dout);
    const B = nodePos(b.i, b.j);
    const straight = din.x === dout.x && din.z === dout.z;
    this.turning = !straight;
    if (!straight) this.wp.push({ x: B.x + (rin.x + rout.x) * LANE, z: B.z + (rin.z + rout.z) * LANE, corner: true });
    this.wp.push({ x: B.x + dout.x * (HALF_ROAD + 2) + rout.x * LANE, z: B.z + dout.z * (HALF_ROAD + 2) + rout.z * LANE });
    this.queueLeg(b, c);
  }

  update(dt, game) {
    const car = this.car;
    if (!this.wp.length) this.planTurn();
    let w = this.wp[0];
    const d = Math.hypot(w.x - car.x, w.z - car.z);
    if (d < (w.corner ? 4.5 : 3.5) || (w.end && d < 6)) {
      if (w.end) this.planTurn();
      this.wp.shift();
      w = this.wp[0] || w;
    }
    let want = this.cruise;
    // slow for the turn ahead
    const next = this.wp.find((p) => p.corner);
    if (next && Math.hypot(next.x - car.x, next.z - car.z) < 22) want = Math.min(want, 7.5);
    if (this.yieldTo && this.ignore <= 0) {
      const safe = clearance(car, game);
      want = Math.min(want, safe);
      if (safe < 1 && car.speed < 1) {
        this.wait += dt;
        if (this.wait > 4) { this.ignore = 1.5; this.wait = 0; game.audio?.horn(car); }
      } else this.wait = 0;
    }
    this.ignore -= dt;
    steerTo(car, w.x, w.z, want);
    // never try to reverse in traffic
    if (car.ctl.throttle < 0 && car.vf < 0.5) car.ctl.throttle = 0;
    if (want < 0.5 && car.vf < 1) { car.ctl.throttle = 0; car.ctl.handbrake = true; }
  }
}

/** Place a car mid-lane on the street from node a to node b. Returns {x, z, yaw}. */
export function lanePose(a, b, t = 0.5) {
  const d = TrafficDriver.dirOf(a, b), r = TrafficDriver.right(d);
  const A = nodePos(a.i, a.j), B = nodePos(b.i, b.j);
  return {
    x: A.x + (B.x - A.x) * t + r.x * LANE,
    z: A.z + (B.z - A.z) * t + r.z * LANE,
    yaw: Math.atan2(d.x, d.z),
  };
}

// ── police ──────────────────────────────────────────────────────────────────────────────────
export class PoliceDriver {
  constructor(car) {
    this.car = car;
    this.path = [];
    this.repath = 0;
    this.stuck = 0;
    this.reverse = 0;
    this.offset = (Math.random() - 0.5) * 4;
  }

  update(dt, game, target) {
    const car = this.car;
    const c = car.ctl;
    car.siren = true;
    if (this.reverse > 0) {
      this.reverse -= dt;
      c.throttle = -1; c.steer = -this.revSteer; c.handbrake = false;
      return;
    }
    const tx = target.x, tz = target.z;
    const dist = Math.hypot(tx - car.x, tz - car.z);
    const sees = dist < 80 && game.city.lineOfSight(car.x, car.z, tx, tz);
    if (target.onFoot && dist < 9) {
      // pull up next to a suspect on foot
      steerTo(car, tx, tz, 0);
      c.throttle = car.vf > 1 ? -1 : 0; c.handbrake = true;
      return;
    }
    if (sees || dist < 25) {
      const lead = clamp(dist / 25, 0, 1.2);
      let px = tx + (target.vx || 0) * lead, pz = tz + (target.vz || 0) * lead;
      let want = dist < 14 ? (target.speed || 0) + 8 : car.spec.max;
      if (game.auto) {
        // demo mode: tail the hero car like a TV chase instead of boxing it in
        const sp = target.speed || 0;
        const bx = sp > 1 ? -(target.vx / sp) : 0, bz = sp > 1 ? -(target.vz / sp) : 0;
        px = tx + bx * (10 + this.offset * 3); pz = tz + bz * (10 + this.offset * 3);
        want = clamp(sp + (dist - 12) * 0.8, 0, car.spec.max);
      }
      steerTo(car, px, pz, want, { aggressive: true });
    } else {
      this.repath -= dt;
      if (this.repath <= 0 || !this.path.length) {
        this.repath = 1.5;
        const a = nearestNode(car.x, car.z), b = nearestNode(tx, tz);
        this.path = route(a, b).map((n) => nodePos(n.i, n.j));
        // skip a node already behind us
        if (this.path.length > 1) {
          const p = this.path[0];
          if ((p.x - car.x) * car.fwdX + (p.z - car.z) * car.fwdZ < 0) this.path.shift();
        }
        if (!this.path.length) this.path = [{ x: tx, z: tz }];
      }
      let p = this.path[0];
      if (Math.hypot(p.x - car.x, p.z - car.z) < 9 && this.path.length > 1) { this.path.shift(); p = this.path[0]; }
      const turnAhead = this.path.length > 1 && Math.hypot(p.x - car.x, p.z - car.z) < 26;
      steerTo(car, p.x + this.offset, p.z + this.offset, turnAhead ? 13 : car.spec.max * 0.85, { aggressive: true });
    }
    // unstick: reverse out of walls
    if (c.throttle > 0.4 && car.speed < 1.5) this.stuck += dt; else this.stuck = Math.max(0, this.stuck - dt);
    if (this.stuck > 1.2) { this.stuck = 0; this.reverse = 1.1; this.revSteer = c.steer || 1; }
  }
}

// ── racers ──────────────────────────────────────────────────────────────────────────────────
/** Runs a list of checkpoints (world points on the grid), routing along streets between them. */
export class RacerDriver {
  constructor(car, checkpoints, skill = 1) {
    this.car = car;
    this.cps = checkpoints;
    this.cp = 0;
    this.skill = skill;
    this.path = [];
    this.stuck = 0; this.reverse = 0;
    this.lane = (Math.random() - 0.5) * 5;
  }

  plan() {
    const car = this.car;
    const goal = this.cps[this.cp];
    const a = nearestNode(car.x, car.z), b = nearestNode(goal.x, goal.z);
    this.path = route(a, b).map((n) => nodePos(n.i, n.j));
    if (this.path.length > 1) {
      const p = this.path[0];
      if ((p.x - car.x) * car.fwdX + (p.z - car.z) * car.fwdZ < 0) this.path.shift();
    }
    this.path.push({ x: goal.x, z: goal.z });
  }

  update(dt, game, rubber = 1) {
    const car = this.car, c = car.ctl;
    if (this.cp >= this.cps.length) { c.throttle = 0; c.handbrake = true; return; }
    if (this.reverse > 0) { this.reverse -= dt; c.throttle = -1; c.steer = -this.revSteer; return; }
    if (!this.path.length) this.plan();
    let p = this.path[0];
    if (Math.hypot(p.x - car.x, p.z - car.z) < 10) {
      this.path.shift();
      if (!this.path.length) { this.cp++; if (this.cp < this.cps.length) this.plan(); return; }
      p = this.path[0];
    }
    const turnAhead = this.path.length > 1 && Math.hypot(p.x - car.x, p.z - car.z) < 30;
    car.boost = rubber;
    steerTo(car, p.x + this.lane, p.z + this.lane, (turnAhead ? 15 : car.spec.max) * this.skill, { aggressive: true });
    if (c.throttle > 0.4 && car.speed < 1.5) this.stuck += dt; else this.stuck = Math.max(0, this.stuck - dt);
    if (this.stuck > 1.2) { this.stuck = 0; this.reverse = 1; this.revSteer = c.steer || 1; }
  }
}

export { ROADS, N };
