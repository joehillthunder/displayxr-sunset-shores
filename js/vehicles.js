// Cars and helicopters: procedural models and arcade physics.
//
// Cars are built from extruded side profiles (body with cut wheel arches, glass cabin, roof),
// resampled densely and then sculpted: the body tucks in at the sill, rounds off in plan at the
// nose and tail and leans in above the beltline, and the glasshouse tapers toward the roof. Creased
// normals keep that shape smooth while hard edges stay crisp. Clear-coated paint reflects the sky,
// and the wheels have profiled tyres, spoked rims, brake discs and calipers. An optional model
// body (assets/manifest.json "vehicles", see useCarBody) can stand in for the extruded one: the
// wheels, lights, light bar and signs stay procedural, and the paint becomes a tint on the body.
// Physics is a simple "bicycle" model with velocity kept in the world frame: the tyres only
// remove sideways speed at a grip rate, so a handbrake turn (low grip) slides into a drift on its
// own. Helicopters keep a spool-up rotor, auto-hover, and can land on any roof.

import * as THREE from 'three';
import { clamp, lerp } from './util.js';
import { mergeGeos } from './city.js';
import { decalTexture, glowTexture } from './textures.js';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { Assets } from './assets.js';

// ── specs ───────────────────────────────────────────────────────────────────────────────────
// Original names only. max = top speed in m/s, accel in m/s², grip = lateral decay per second.
export const CARS = {
  vela:    { name: 'Vela GT',        L: 4.45, W: 1.96, belt: 0.8, roof: 1.16, ws: [0.95, 0.3, -0.85], max: 64, accel: 15.5, brake: 30, grip: 8.5, steer: 0.55, mass: 1350 },
  brisa:   { name: 'Brisa Sedan',    L: 4.75, W: 1.86, belt: 0.95, roof: 1.45, ws: [1.0, 0.45, -0.95], max: 48, accel: 10.5, brake: 26, grip: 7.0, steer: 0.6, mass: 1450 },
  montaro: { name: 'Montaro SUV',    L: 4.9,  W: 2.0,  belt: 1.18, roof: 1.82, ws: [1.0, 0.65, -1.95], max: 44, accel: 9.5, brake: 24, grip: 6.2, steer: 0.55, mass: 2100 },
  cab:     { name: 'Shores Cab',     L: 4.75, W: 1.86, belt: 0.95, roof: 1.45, ws: [1.0, 0.45, -0.95], max: 46, accel: 10, brake: 26, grip: 7.0, steer: 0.6, mass: 1450, taxi: true },
  hauler:  { name: 'Hauler Van',     L: 5.3,  W: 2.05, belt: 1.15, roof: 2.25, ws: [1.65, 1.35, -2.5], max: 38, accel: 8, brake: 22, grip: 6, steer: 0.55, mass: 2600, van: true },
  patrol:  { name: 'Patrol Cruiser', L: 4.9,  W: 1.92, belt: 0.95, roof: 1.46, ws: [1.0, 0.45, -1.0], max: 58, accel: 14, brake: 30, grip: 8.2, steer: 0.6, mass: 1700, police: true },
};
export const TRAFFIC_TYPES = ['brisa', 'brisa', 'brisa', 'montaro', 'montaro', 'cab', 'vela', 'hauler'];
export const PAINTS = [0xf2f2f0, 0x1b1d22, 0x9aa1a8, 0xc1121f, 0x0b4f9c, 0x2a9d8f, 0xf4a261, 0xe9c46a, 0x6a4c93, 0xff6b9a, 0x3a5a40, 0x7a1f2b];

// ── shared materials ────────────────────────────────────────────────────────────────────────
const MAT = {};
function paint(hex) {
  const k = 'p' + hex;
  return (MAT[k] ??= new THREE.MeshPhysicalMaterial({ color: hex, metalness: 0.45, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.06 }));
}
export const paintMaterial = (hex) => paint(hex);
const glassMat = () => (MAT.glass ??= new THREE.MeshPhysicalMaterial({ color: 0x0c1218, metalness: 0.2, roughness: 0.04, clearcoat: 1 }));
const trimMat = () => (MAT.trim ??= new THREE.MeshStandardMaterial({ color: 0x141518, roughness: 0.55, metalness: 0.2 }));
const chromeMat = () => (MAT.chrome ??= new THREE.MeshStandardMaterial({ color: 0xd8dade, roughness: 0.18, metalness: 1 }));
const tyreMat = () => (MAT.tyre ??= new THREE.MeshStandardMaterial({ color: 0x18181a, roughness: 0.9 }));

// ── car model ───────────────────────────────────────────────────────────────────────────────
const GEO = {};

/** Insert points along each edge so a sculpting pass has vertices to move. */
function resample(points, step = 0.14) {
  const out = [];
  for (let i = 0; i < points.length; i++) {
    const [x0, y0] = points[i], [x1, y1] = points[(i + 1) % points.length];
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / step));
    for (let k = 0; k < n; k++) out.push([x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n]);
  }
  return out;
}

function extrude(points, depth, bevel = 0.06, sculpt = null) {
  const s = new THREE.Shape(resample(points).map(([x, y]) => new THREE.Vector2(x, y)));
  let g = new THREE.ExtrudeGeometry(s, { depth: depth - bevel * 2, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel * 0.8, bevelSegments: 4, curveSegments: 6 });
  g.translate(0, 0, -(depth - bevel * 2) / 2);
  g.rotateY(-Math.PI / 2); // profile x (length) → +z forward, extrusion → x (across the car)
  if (sculpt) {
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) p.setX(i, p.getX(i) * sculpt(p.getY(i), p.getZ(i)));
  }
  g = toCreasedNormals(g, 0.6);
  return g;
}

function box(w, h, d, x, y, z) { return new THREE.BoxGeometry(w, h, d).translate(x, y, z); }

/** Half-circle wheel arches cut into the bottom edge of a profile running rear → front. */
function withArches(points, wb, R, wheelY, sill) {
  const [first, second, ...rest] = points; // [-hl, sill], [hl, sill], ...
  const arch = (c) => {
    const pts = [[c - R, sill]];
    for (let k = 0; k <= 12; k++) { const a = Math.PI - (k / 12) * Math.PI; pts.push([c + R * Math.cos(a), wheelY + R * Math.sin(a)]); }
    pts.push([c + R, sill]);
    return pts;
  };
  return [first, ...arch(-wb), ...arch(wb), second, ...rest];
}

const smooth01 = (v) => { const t = Math.min(1, Math.max(0, v)); return t * t * (3 - 2 * t); };

/** The body, glass and trim geometry for a car type, built once and shared. */
function carGeometry(type) {
  if (GEO[type]) return GEO[type];
  const S = CARS[type];
  const L = S.L, hl = L / 2, b = S.belt, r = S.roof;
  const [wsF, rF, rR] = S.ws; // windscreen base x, roof front x, roof rear x (profile x is forward)
  const sill = 0.3;
  const rad = S.van ? 0.4 : 0.36, wb = L * 0.31, R = rad + 0.075;
  let body, cabin, roofP;
  if (S.van) {
    body = [[-hl, sill], [hl, sill], [hl + 0.03, 0.62], [hl - 0.1, b], [wsF, b + 0.05], [-hl + 0.05, b + 0.05], [-hl, b - 0.1]];
    cabin = [[wsF, b], [rF, r], [-hl + 0.06, r], [-hl + 0.06, b]];
    roofP = [[rF - 0.05, r - 0.02], [-hl + 0.05, r - 0.02], [-hl + 0.05, r + 0.06], [rF - 0.1, r + 0.06]];
  } else {
    body = [[-hl, sill], [hl, sill], [hl + 0.03, 0.55], [hl - 0.12, b - 0.07], [hl - 0.55, b], [wsF, b + 0.06], [rR - 0.75, b + 0.06], [-hl + 0.25, b + 0.04], [-hl + 0.02, b - 0.06], [-hl - 0.02, b - 0.3]];
    cabin = [[wsF, b], [rF, r], [rR, r], [rR - 0.85, b]];
    roofP = [[rF - 0.04, r - 0.03], [rR + 0.04, r - 0.03], [rR + 0.04, r + 0.03], [rF - 0.08, r + 0.03]];
  }
  body = withArches(body, wb, R, rad, sill);
  // sculpting: plan-view rounding at the ends, tuck at the sill, tumblehome above the belt
  const ends = S.van ? 0.08 : 0.15;
  const bodyShape = (y, z) => (1 - ends * smooth01((Math.abs(z) - (hl - 0.8)) / 0.8) ** 1.5)
    * (1 - 0.06 * smooth01((y - (b - 0.32)) / 0.38)) * (1 - 0.05 * smooth01((0.46 - y) / 0.16));
  const top = S.van ? 0.08 : 0.17;
  const cabinShape = (y, z) => (1 - top * smooth01((y - b) / (r - b))) * (1 - 0.06 * smooth01((Math.abs(z - (rF + rR) / 2) - 0.8) / 1.2));
  const roofShape = (y, z) => (1 - top) * (1 - 0.06 * smooth01((Math.abs(z - (rF + rR) / 2) - 0.8) / 1.2));
  const paintG = [extrude(body, S.W, 0.1, bodyShape), extrude(roofP, S.W - 0.16, 0.035, roofShape)];
  const glassG = [extrude(cabin, S.W - 0.16, 0.05, cabinShape)];
  const halfAt = (y, z, w = S.W) => (w / 2) * bodyShape(y, z);
  const skirt = 2 * (wb - R) - 0.1;
  const trimG = [
    box(S.W * 0.8, 0.14, 0.1, 0, 0.4, hl + 0.02), // front lower intake
    box(S.W * 0.82, 0.14, 0.1, 0, 0.4, -hl - 0.02), // rear diffuser
    box(halfAt(0.34, 0) * 2 + 0.03, 0.08, skirt, 0, sill + 0.03, 0), // side skirts between the arches
  ];
  // body-colour mirror caps on short black stalks
  for (const sx of [-1, 1]) {
    paintG.push(new THREE.SphereGeometry(0.1, 12, 8).scale(0.6, 0.55, 1).translate(sx * (halfAt(b, wsF) + 0.1), b + 0.12, wsF - 0.2));
    trimG.push(box(0.1, 0.03, 0.05, sx * (halfAt(b, wsF) + 0.03), b + 0.07, wsF - 0.17));
  }
  if (!S.van) {
    // B-pillars dividing the side glass
    const bz = (rF + rR) / 2 + 0.1, half = (S.W - 0.16) / 2;
    for (const sx of [-1, 1]) trimG.push(box(0.03, r - b - 0.04, 0.1, sx * (half * (1 - top * 0.5) + 0.004), (b + r) / 2, bz).rotateX(0));
  }
  // grille mesh between the headlights
  const grille = [box(S.W * 0.48, 0.16, 0.04, 0, 0.6, hl + 0.025)];
  const head = [box(0.4, 0.1, 0.06, halfAt(0.7, hl) - 0.3, 0.7, hl - 0.02), box(0.4, 0.1, 0.06, -halfAt(0.7, hl) + 0.3, 0.7, hl - 0.02)];
  // a full-width light bar across the tail, plus the two lamp clusters
  const tw = halfAt(b - 0.15, -hl) * 2;
  const tail = [box(tw - 0.3, 0.045, 0.05, 0, b - 0.12, -hl - 0.02), box(0.4, 0.13, 0.06, tw / 2 - 0.26, b - 0.2, -hl - 0.01), box(0.4, 0.13, 0.06, -tw / 2 + 0.26, b - 0.2, -hl - 0.01)];
  const chrome = [
    box(S.W * 0.5, 0.025, 0.04, 0, 0.7, hl + 0.04),
    // door handles
    box(0.02, 0.035, 0.18, halfAt(b - 0.12, 0.3) + 0.01, b - 0.12, 0.35), box(0.02, 0.035, 0.18, -halfAt(b - 0.12, 0.3) - 0.01, b - 0.12, 0.35),
    // exhaust tips
    new THREE.CylinderGeometry(0.045, 0.045, 0.12, 10).rotateX(Math.PI / 2).translate(0.45, 0.36, -hl - 0.02),
    new THREE.CylinderGeometry(0.045, 0.045, 0.12, 10).rotateX(Math.PI / 2).translate(-0.45, 0.36, -hl - 0.02),
  ];
  const plate = [new THREE.PlaneGeometry(0.52, 0.12).translate(0, 0.52, hl + 0.075), new THREE.PlaneGeometry(0.52, 0.12).rotateY(Math.PI).translate(0, b - 0.36, -hl - 0.065)];
  GEO[type] = {
    paint: mergeGeos(paintG), glass: mergeGeos(glassG), trim: mergeGeos(trimG), grille: mergeGeos(grille),
    head: mergeGeos(head), tail: mergeGeos(tail), chrome: mergeGeos(chrome), plate: mergeGeos(plate),
  };
  return GEO[type];
}

const WHEEL = {};
function wheelGeo(rad, w) {
  const k = rad + ':' + w;
  if (WHEEL[k]) return WHEEL[k];
  const h = w / 2;
  // tyre: a lathed cross-section with rounded shoulders, axle along x
  const prof = [[rad * 0.7, -h + 0.02], [rad * 0.9, -h], [rad - 0.02, -h + 0.02], [rad, -h + 0.06], [rad, h - 0.06], [rad - 0.02, h - 0.02], [rad * 0.9, h], [rad * 0.7, h - 0.02]];
  const tyre = new THREE.LatheGeometry(prof.map(([x, y]) => new THREE.Vector2(x, y)), 32).rotateZ(Math.PI / 2);
  // rim: a dish set back from the tyre face, a hub and five spokes on each side
  const parts = [];
  const barrel = new THREE.CylinderGeometry(rad * 0.7, rad * 0.7, w - 0.06, 24, 1, true).rotateZ(Math.PI / 2);
  parts.push(barrel);
  for (const sx of [-1, 1]) {
    const face = sx * (h - 0.04);
    parts.push(new THREE.CylinderGeometry(rad * 0.16, rad * 0.18, 0.05, 12).rotateZ(Math.PI / 2).translate(face, 0, 0));
    parts.push(new THREE.TorusGeometry(rad * 0.66, 0.018, 6, 28).rotateY(Math.PI / 2).translate(face, 0, 0));
    for (let s = 0; s < 5; s++) parts.push(new THREE.BoxGeometry(0.03, rad * 0.56, 0.065).translate(face, rad * 0.38, 0).rotateX((s / 5) * Math.PI * 2));
  }
  const disc = new THREE.CylinderGeometry(rad * 0.55, rad * 0.55, 0.03, 24).rotateZ(Math.PI / 2);
  const caliper = new THREE.BoxGeometry(0.07, rad * 0.32, rad * 0.4).translate(0, rad * 0.4, -rad * 0.05);
  return (WHEEL[k] = { tyre, rim: mergeGeos(parts), disc, caliper });
}

const rimMat = (dark) => (dark
  ? (MAT.rimDark ??= new THREE.MeshStandardMaterial({ color: 0x2a2c31, roughness: 0.3, metalness: 0.9 }))
  : chromeMat());
const discMat = () => (MAT.disc ??= new THREE.MeshStandardMaterial({ color: 0x6d6f74, roughness: 0.45, metalness: 0.8 }));
const caliperMat = (hex) => (MAT['cal' + hex] ??= new THREE.MeshStandardMaterial({ color: hex, roughness: 0.4, metalness: 0.2 }));
const grilleMat = () => (MAT.grille ??= new THREE.MeshStandardMaterial({ color: 0x0b0c0e, roughness: 0.4, metalness: 0.5 }));
/** A soft dark blob under each car, so it sits on the road even where the sun shadow misses. */
const contactMat = () => (MAT.contact ??= new THREE.MeshBasicMaterial({ map: glowTexture(), color: 0x000000, transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 }));
let plateN = 0;
function plateMat() {
  // fictional island plates: a sun-yellow band and a serial
  const n = (plateN++ * 7919 + 1234) % 9000 + 1000;
  const letters = 'ABCDEFGHJKLMNPRSTUVWXYZ';
  const tag = letters[n % 23] + letters[(n >> 3) % 23] + ' ' + n;
  return new THREE.MeshStandardMaterial({ map: decalTexture(tag, '#f3f1e8', '#1d2b5c', 128, 30), roughness: 0.5 });
}

function lightMat(hex, k) {
  const key = 'l' + hex;
  const m = (MAT[key] ??= new THREE.MeshBasicMaterial({ color: hex, toneMapped: false }));
  return m;
}

export function buildCarModel(type, color) {
  const S = CARS[type];
  const G = carGeometry(type);
  const g = new THREE.Group();
  const body = new THREE.Group();
  g.add(body);
  const add = (geo, mat) => { const m = new THREE.Mesh(geo, mat); m.castShadow = true; body.add(m); return m; };
  const paintMesh = add(G.paint, paint(color));
  // the extruded body: hidden when a model body is worn (useCarBody)
  const shell = [paintMesh, add(G.glass, glassMat()), add(G.trim, trimMat()), add(G.chrome, chromeMat()), add(G.grille, grilleMat())];
  const pl = new THREE.Mesh(G.plate, plateMat());
  body.add(pl); shell.push(pl);
  const blob = new THREE.Mesh(new THREE.PlaneGeometry(S.W * 1.5, S.L * 1.25).rotateX(-Math.PI / 2), contactMat());
  blob.position.y = 0.025;
  g.add(blob);
  // lights get their own material instances so each car can brake / dim independently
  const head = add(G.head, new THREE.MeshBasicMaterial({ color: 0xfff4dc, toneMapped: false }));
  const tail = add(G.tail, new THREE.MeshBasicMaterial({ color: 0x8a0d0d, toneMapped: false }));
  head.castShadow = tail.castShadow = false;
  const extras = {};
  if (S.police) {
    // white doors, light bar, decals
    const doors = new THREE.Mesh(new THREE.BoxGeometry(S.W + 0.02, S.belt - 0.42, 2.0), paint(0xf4f4f2));
    doors.position.set(0, (S.belt + 0.4) / 2, 0.1);
    body.add(doors); shell.push(doors);
    const bar = new THREE.Group();
    bar.position.set(0, S.roof + 0.1, 0.1);
    const base = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.1, 0.32), trimMat());
    const red = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.13, 0.28), new THREE.MeshBasicMaterial({ color: 0x400000, toneMapped: false }));
    const blue = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.13, 0.28), new THREE.MeshBasicMaterial({ color: 0x000040, toneMapped: false }));
    red.position.set(0.33, 0.1, 0); blue.position.set(-0.33, 0.1, 0);
    bar.add(base, red, blue);
    body.add(bar);
    extras.red = red.material; extras.blue = blue.material;
    const dt = decalTexture('POLICE', '#f4f4f2', '#12254a', 256, 64);
    for (const s of [-1, 1]) {
      const d = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 0.32), new THREE.MeshStandardMaterial({ map: dt, transparent: true, roughness: 0.5 }));
      d.position.set(s * (S.W / 2 + 0.015), (S.belt + 0.42) / 2 + 0.02, 0.1);
      d.rotation.y = s * Math.PI / 2;
      body.add(d); extras.decals = [...(extras.decals || []), d];
    }
  }
  if (S.taxi) {
    const sign = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.24, 0.3), new THREE.MeshStandardMaterial({ map: decalTexture('TAXI', '#ffd23f', '#111111', 128, 48), emissive: 0xffffff, emissiveIntensity: 0.2 }));
    sign.material.emissiveMap = sign.material.map;
    sign.position.set(0, S.roof + 0.15, -0.1);
    body.add(sign);
  }
  // a driver's head, shown while someone is behind the wheel
  const driver = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 8), new THREE.MeshStandardMaterial({ color: 0x3a2a20, roughness: 0.8 }));
  driver.position.set(S.W * 0.22, S.belt + 0.3, S.ws[1] - 0.45);
  body.add(driver);
  extras.driver = driver;
  // wheels
  const rad = S.van ? 0.4 : 0.36;
  const wg = wheelGeo(rad, 0.26);
  const sporty = type === 'vela' || S.police;
  const dark = sporty || (color * 7) % 3 === 0;
  const cal = sporty ? (S.police ? 0x333333 : 0xd8261c) : 0x4a4c52;
  const wheels = [];
  const wb = S.L * 0.31;
  for (const [sx, sz] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
    const pivot = new THREE.Group();
    pivot.position.set(sx * (S.W / 2 - 0.14), rad, sz * wb);
    const spin = new THREE.Group();
    const t = new THREE.Mesh(wg.tyre, tyreMat()); t.castShadow = true;
    const rm = new THREE.Mesh(wg.rim, rimMat(dark));
    const disc = new THREE.Mesh(wg.disc, discMat());
    spin.add(t, rm, disc);
    const cp = new THREE.Mesh(wg.caliper, caliperMat(cal));
    cp.position.x = -sx * 0.06;
    pivot.add(spin, cp);
    g.add(pivot);
    wheels.push({ pivot, spin, front: sz > 0 });
  }
  return { group: g, body, wheels, head: head.material, tail: tail.material, extras, wheelR: rad, wheelbase: wb * 2, paintMesh, shell, headMesh: head, tailMesh: tail };
}

// ── model bodies ────────────────────────────────────────────────────────────────────────────
/**
 * The model body's material: takes the car's paint and lights its own lamps.
 * Paint: the model is painted white, and every pale, unsaturated texel is multiplied by uPaint
 * while dark glass, tyres, trim and coloured lamps keep their texture (uMix 0 keeps the
 * texture's own colours, for the patrol livery).
 * Lamps (the extruded light strips would poke through the model): red texels glow with the
 * tail / brake level, and bright texels in the headlamp zone (the front corners at lamp height)
 * glow at night. One shader program for every car (shared cache key).
 */
function bodyMaterial(src, hex, S, tinted) {
  const m = src.clone();
  const U = {
    uPaint: { value: new THREE.Color(hex) }, uMix: { value: tinted ? 1 : 0 },
    uTail: { value: 0.3 }, uHead: { value: 0 },
    uDim: { value: new THREE.Vector3(S.W / 2, S.belt, S.L / 2) },
  };
  m.userData.paint = U.uPaint; m.userData.lamps = U;
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = 'varying vec3 vCar;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vCar = position;');
    sh.fragmentShader = 'uniform vec3 uPaint; uniform float uMix, uTail, uHead; uniform vec3 uDim; varying vec3 vCar;\n' + sh.fragmentShader
      .replace('#include <map_fragment>', `#include <map_fragment>
      vec3 texC = diffuseColor.rgb;
      {
        float l = dot(texC, vec3(0.2126, 0.7152, 0.0722));
        float sat = max(texC.r, max(texC.g, texC.b)) - min(texC.r, min(texC.g, texC.b));
        float k = smoothstep(0.12, 0.35, l) * (1.0 - smoothstep(0.06, 0.2, sat)) * uMix;
        diffuseColor.rgb = mix(texC, uPaint * min(l * 1.6, 1.0), k);
      }`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      {
        float red = smoothstep(0.04, 0.12, texC.r) * step(texC.g * 2.0, texC.r) * step(texC.b * 2.0, texC.r);
        float rear = step(uDim.z - 0.6, -vCar.z);
        totalEmissiveRadiance += vec3(1.0, 0.05, 0.04) * red * rear * uTail * 1.2;
        float l = dot(texC, vec3(0.2126, 0.7152, 0.0722));
        float front = step(uDim.z - 0.5, vCar.z) * step(uDim.x * 0.45, abs(vCar.x))
          * step(uDim.y * 0.55, vCar.y) * step(vCar.y, uDim.y * 1.15);
        totalEmissiveRadiance += vec3(1.0, 0.95, 0.85) * smoothstep(0.45, 0.8, l) * front * uHead;
      }`);
  };
  m.customProgramCacheKey = () => 'car-body';
  return m;
}

/** Repaint a car (Spray Shack, paint gadget): the extruded paint, or the model body's tint. */
export function repaint(model, hex) {
  model.paintMesh.material = paint(hex);
  // a model body: tint it (this also paints the untinted patrol livery when it's paint-bombed)
  for (const U of model.lamps || []) { U.uPaint.value.setHex(hex); U.uMix.value = 1; }
}

/**
 * Wear the model body for this car type, if one is loaded: hide the extruded shell, add the
 * model (fitted to L × W × roof by tools/blender/prep_vehicle.py, wheels cut out) and move the
 * procedural wheels into its arches. Returns true when worn.
 */
export function useCarBody(M, type, color) {
  if (M.worn) return true;
  const a = Assets.vehicle(type);
  if (!a) return false;
  const S = CARS[type];
  const W = a.spec.wheels || {};
  const tinted = a.spec.tint !== false && !S.police;
  M.lamps = [];
  for (const part of a.parts) {
    const mat = bodyMaterial(part.material, color, S, tinted);
    if (tinted) M.tint = mat.userData.paint;
    M.lamps.push(mat.userData.lamps);
    const mesh = new THREE.Mesh(part.geometry, mat);
    mesh.castShadow = true; mesh.receiveShadow = true;
    M.body.add(mesh);
  }
  for (const m of M.shell) m.visible = false;
  // the model's own lamps glow instead (bodyMaterial); the driver's head would poke through its roof
  M.headMesh.visible = M.tailMesh.visible = false;
  M.extras.noDriver = true;
  if (M.extras.decals && a.spec.decals === false) for (const d of M.extras.decals) d.visible = false;
  // the wheels into the model's arches, sized to its tyres
  if (W.front != null) {
    const k = (W.r || M.wheelR) / M.wheelR;
    for (const w of M.wheels) {
      const sx = Math.sign(w.pivot.position.x);
      // keep the procedural track (the contact-patch estimate runs narrow); axles from the model
      w.pivot.position.set(sx * Math.abs(w.pivot.position.x), W.r || M.wheelR, w.front ? W.front : W.rear);
      w.pivot.scale.setScalar(k);
    }
  }
  M.worn = true;
  return true;
}

// ── car ─────────────────────────────────────────────────────────────────────────────────────
let NEXT_ID = 1;

export class Car {
  constructor(game, type, { x = 0, z = 0, yaw = 0, color } = {}) {
    this.id = NEXT_ID++;
    this.kind = 'car';
    this.game = game;
    this.type = type;
    this.spec = CARS[type];
    this.color = color ?? (this.spec.police ? 0x15181f : PAINTS[Math.floor(Math.random() * PAINTS.length)]);
    const M = buildCarModel(type, this.color);
    useCarBody(M, type, this.color);
    Object.assign(this, { model: M, group: M.group });
    this.group.userData.vehicle = this;
    this.x = x; this.z = z; this.y = 0;
    this.yaw = yaw;
    this.vx = 0; this.vz = 0;
    this.steer = 0;
    this.roll = 0; this.pitch = 0; this.bounce = 0;
    this.vf = 0; this.slip = 0;
    this.health = 100;
    this.driver = null; // 'player' | 'npc' | 'cop' | 'racer' | null
    this.siren = false;
    this.ctl = { throttle: 0, steer: 0, handbrake: false };
    this.radius = this.spec.W * 0.55;
    this.wheelRot = 0;
    this.burning = 0;
    this.dead = false;
    this.fuel = 0.45 + Math.random() * 0.55; // 0..1; only the hero's ride burns it
    this.sync(0);
  }

  get speed() { return Math.hypot(this.vx, this.vz); }
  get fwdX() { return Math.sin(this.yaw); }
  get fwdZ() { return Math.cos(this.yaw); }

  /** Centres of the two collision circles (front and rear axle). */
  circles(out) {
    const o = this.spec.L * 0.27;
    out[0] = this.x + this.fwdX * o; out[1] = this.z + this.fwdZ * o;
    out[2] = this.x - this.fwdX * o; out[3] = this.z - this.fwdZ * o;
    return out;
  }

  update(dt, city) {
    const S = this.spec, c = this.ctl;
    const fx = this.fwdX, fz = this.fwdZ, rx = -fz, rz = fx;
    let vf = this.vx * fx + this.vz * fz;
    let vr = this.vx * rx + this.vz * rz;
    // a stalled engine (the Shock Pulse) coasts with no power or steering for a few seconds
    if (this.stall > 0) this.stall -= dt;
    const alive = this.health > 0 && this.driver && !(this.stall > 0);
    let thr = alive ? clamp(c.throttle, -1, 1) : 0;
    // out of fuel: the engine coughs, catches for a moment, and dies again
    if (this.fuel <= 0 && thr > 0) thr = Math.sin(this.game.time * 13) > 0.85 ? 0.35 : 0;
    this.braking = false;
    if (thr > 0) {
      if (vf < -0.5) { vf = Math.min(0, vf + S.brake * thr * dt); this.braking = true; }
      else vf += S.accel * thr * dt * clamp(1.25 - vf / S.max, 0, 1.25) * (this.boost || 1);
    } else if (thr < 0) {
      if (vf > 0.5) { vf = Math.max(0, vf + S.brake * thr * dt); this.braking = true; }
      else vf += S.accel * 0.7 * thr * dt * clamp(1 + vf / (S.max * 0.3), 0, 1);
    }
    // rolling resistance and air drag
    const drag = (thr === 0 ? 1.6 : 0.4) + 0.0016 * vf * vf;
    vf -= Math.sign(vf) * Math.min(Math.abs(vf), drag * dt);
    if (c.handbrake && alive) { vf -= Math.sign(vf) * Math.min(Math.abs(vf), 6 * dt); this.braking = true; }
    if (!this.driver) vf -= Math.sign(vf) * Math.min(Math.abs(vf), 6 * dt);
    // steering: less lock at speed
    const st = (alive ? c.steer : 0) * S.steer / (1 + Math.abs(vf) / 24);
    this.steer += (st - this.steer) * Math.min(1, dt * 7);
    let yawRate = (vf * Math.tan(this.steer)) / (this.model.wheelbase || 2.8);
    const grip = c.handbrake ? S.grip * 0.16 : S.grip;
    if (c.handbrake) yawRate *= 1.3;
    this.slip = Math.abs(vr);
    vr *= Math.exp(-grip * dt);
    // keep velocity in the world frame: the turn only changes where the car points
    this.vx = fx * vf + rx * vr;
    this.vz = fz * vf + rz * vr;
    this.yaw -= yawRate * dt;
    this.vf = vf;
    this.x += this.vx * dt;
    this.z += this.vz * dt;
    this.yawRate = yawRate;

    // the city
    this.collideCity(city);
    const gy = city.groundAt(this.x, this.z);
    if (gy > this.y + 0.05 && gy - this.y < 0.4) this.bounce = Math.min(0.12, this.bounce + (gy - this.y) * 0.6);
    this.y += (gy - this.y) * Math.min(1, dt * 14);
    if (this.y < -0.6) { // drove into the sea
      this.health = Math.min(this.health, 0);
    }

    // body motion
    const lat = clamp(yawRate * vf * 0.012, -0.09, 0.09);
    this.roll += (lat - this.roll) * Math.min(1, dt * 6);
    const lon = clamp(-thr * 0.025 + (this.braking ? 0.04 : 0), -0.04, 0.05);
    this.pitch += (lon - this.pitch) * Math.min(1, dt * 5);
    this.bounce *= Math.exp(-dt * 6);
    this.wheelRot += (vf * dt) / this.model.wheelR;

    // damage
    if (this.health <= 0 && !this.dead) {
      this.burning += dt;
      if (this.burning > 5) this.game.explode?.(this);
    } else if (this.health < 30) this.burning = Math.max(this.burning, 0.01);
  }

  collideCity(city) {
    const c = this.circles(this._circ || (this._circ = [0, 0, 0, 0]));
    for (let k = 0; k < 2; k++) {
      const cx = c[k * 2], cz = c[k * 2 + 1];
      const res = city.collideCircle(cx, cz, this.radius, this.y + 0.3);
      if (!res) continue;
      this.x += res.x - cx;
      this.z += res.z - cz;
      const vn = this.vx * res.nx + this.vz * res.nz;
      if (vn < 0) {
        const imp = -vn;
        this.vx -= res.nx * vn * 1.25;
        this.vz -= res.nz * vn * 1.25;
        // scrape friction
        this.vx *= 0.97; this.vz *= 0.97;
        if (imp > 3) this.game.onCrash?.(this, null, imp, cx - res.nx * this.radius, cz - res.nz * this.radius);
        if (imp > 8) this.damage((imp - 8) * 1.8);
        // nudge the nose away from the wall
        const side = (k === 0 ? 1 : -1) * Math.sign(this.fwdX * res.nz - this.fwdZ * res.nx);
        this.yaw += side * Math.min(0.05, imp * 0.004);
      }
    }
  }

  damage(n) {
    if (this.dead) return;
    if (this.driver === 'player') n *= 0.6; // the hero car is a little tougher
    this.health = Math.max(0, this.health - n);
  }

  sync(t) {
    const g = this.group;
    g.position.set(this.x, this.y, this.z);
    g.rotation.set(0, this.yaw, 0);
    this.model.body.rotation.set(this.pitch, 0, this.roll);
    this.model.body.position.y = this.bounce;
    for (const w of this.model.wheels) {
      w.spin.rotation.x = this.wheelRot;
      w.pivot.rotation.y = w.front ? -this.steer : 0;
    }
    const night = this.game?.night ?? 0;
    const lightsOn = this.driver && this.health > 0 && !(this.stall > 0 && Math.sin(t * 40) > -0.6);
    this.model.head.color.setScalar(lightsOn ? 0.8 + night * 4 : 0.35);
    this.model.tail.color.setRGB(this.braking ? 6 : lightsOn ? 0.9 + night * 2 : 0.3, 0.02, 0.03);
    if (this.model.lamps) {
      for (const U of this.model.lamps) {
        U.uTail.value = this.model.tail.color.r;
        U.uHead.value = lightsOn ? night * 2.5 : 0;
      }
    }
    const E = this.model.extras;
    if (E.red) {
      const on = this.siren && this.health > 0 && !(this.stall > 0);
      const ph = Math.floor(t * 6 + this.id) % 2;
      E.red.color.setRGB(on && ph ? 9 : 0.3, 0.02, 0.02);
      E.blue.color.setRGB(0.02, 0.05, on && !ph ? 9 : 0.3);
    }
    E.driver.visible = !!this.driver && !E.noDriver;
  }
}

// ── helicopter ──────────────────────────────────────────────────────────────────────────────
export function buildHeliModel(police) {
  const g = new THREE.Group();
  const body = new THREE.Group();
  g.add(body);
  const main = police ? 0x16213a : 0xf2f0ea;
  const stripe = police ? 0xf2f0ea : 0xff6a2b;
  const pm = paint(main);
  const add = (geo, mat, x = 0, y = 0, z = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; body.add(m); return m; };
  add(new THREE.SphereGeometry(1, 24, 16).scale(1.25, 1.15, 2.3), pm, 0, 1.5, 0);
  add(new THREE.SphereGeometry(1, 24, 16, 0, Math.PI * 2, 0, Math.PI * 0.55).scale(1.12, 1.05, 1.5).rotateX(Math.PI / 2.2), glassMat(), 0, 1.6, 1.0);
  add(new THREE.CylinderGeometry(0.28, 0.5, 5.6, 12).rotateX(Math.PI / 2), pm, 0, 1.8, -4.3);
  add(new THREE.BoxGeometry(0.12, 1.6, 0.9), pm, 0, 2.5, -6.9);
  add(new THREE.BoxGeometry(2.0, 0.08, 0.6), pm, 0, 1.85, -5.6);
  add(new THREE.BoxGeometry(2.56, 0.32, 3.8), paint(stripe), 0, 1.15, -0.1);
  add(new THREE.CylinderGeometry(0.16, 0.2, 0.7, 10), trimMat(), 0, 2.85, 0);
  for (const s of [-1, 1]) {
    add(new THREE.CylinderGeometry(0.07, 0.07, 3.8, 8).rotateX(Math.PI / 2), chromeMat(), s * 1.05, 0.08, 0.1);
    for (const z of [-0.9, 1.0]) add(new THREE.CylinderGeometry(0.05, 0.05, 0.7, 6).rotateZ(s * 0.35), chromeMat(), s * 0.92, 0.42, z);
  }
  // main rotor
  const rotor = new THREE.Group();
  rotor.position.set(0, 3.25, 0);
  for (let k = 0; k < 4; k++) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.05, 5.6).translate(0, 0, 2.8), trimMat());
    b.rotation.y = (k / 4) * Math.PI * 2;
    b.castShadow = true;
    rotor.add(b);
  }
  const blur = new THREE.Mesh(new THREE.CircleGeometry(5.6, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x111111, transparent: true, opacity: 0, depthWrite: false }));
  rotor.add(blur);
  body.add(rotor);
  const tail = new THREE.Group();
  tail.position.set(0.18, 2.4, -6.95);
  for (let k = 0; k < 2; k++) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(0.04, 1.4, 0.16), trimMat());
    b.rotation.x = k * Math.PI / 2;
    tail.add(b);
  }
  body.add(tail);
  // nav lights
  const nav = [];
  for (const [x, col] of [[1.3, 0x00ff44], [-1.3, 0xff1a1a]]) {
    const l = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), new THREE.MeshBasicMaterial({ color: col, toneMapped: false }));
    l.position.set(x, 1.4, 0.2);
    body.add(l);
    nav.push(l.material);
  }
  const extras = { nav };
  if (police) {
    const red = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.12, 0.3), new THREE.MeshBasicMaterial({ color: 0x400000, toneMapped: false }));
    const blue = red.clone(); blue.material = new THREE.MeshBasicMaterial({ color: 0x000040, toneMapped: false });
    red.position.set(0.3, 2.7, -1.0); blue.position.set(-0.3, 2.7, -1.0);
    body.add(red, blue);
    extras.red = red.material; extras.blue = blue.material;
    const dt = decalTexture('POLICE', '#16213a', '#f2f0ea', 256, 64);
    for (const s of [-1, 1]) {
      const d = new THREE.Mesh(new THREE.PlaneGeometry(2.0, 0.5), new THREE.MeshStandardMaterial({ map: dt, roughness: 0.5 }));
      d.position.set(s * 1.29, 1.62, -0.7); d.rotation.y = s * Math.PI / 2;
      body.add(d);
    }
  } else {
    const dt = decalTexture('SKYLINE', '#f2f0ea', '#ff6a2b', 256, 64);
    for (const s of [-1, 1]) {
      const d = new THREE.Mesh(new THREE.PlaneGeometry(2.0, 0.5), new THREE.MeshStandardMaterial({ map: dt, roughness: 0.5 }));
      d.position.set(s * 1.29, 1.75, -0.7); d.rotation.y = s * Math.PI / 2;
      body.add(d);
    }
  }
  return { group: g, body, rotor, tail, blur, extras };
}

export class Heli {
  constructor(game, { x = 0, y = 0, z = 0, yaw = 0, police = false } = {}) {
    this.id = NEXT_ID++;
    this.kind = 'heli';
    this.game = game;
    this.police = police;
    this.model = buildHeliModel(police);
    this.group = this.model.group;
    this.x = x; this.y = y; this.z = z;
    this.vx = 0; this.vy = 0; this.vz = 0;
    this.yaw = yaw; this.yawRate = 0;
    this.pitch = 0; this.roll = 0;
    this.spool = 0; this.rotorA = 0;
    this.health = 100;
    this.driver = null;
    this.siren = false;
    this.ctl = { fwd: 0, strafe: 0, turn: 0, lift: 0 };
    this.radius = 2.4;
    this.grounded = true;
    this.dead = false;
    this.burning = 0;
    this.fuel = 1;
    this.sync(0);
  }

  get speed() { return Math.hypot(this.vx, this.vz); }
  get fwdX() { return Math.sin(this.yaw); }
  get fwdZ() { return Math.cos(this.yaw); }

  update(dt, city) {
    const c = this.ctl;
    const live = this.driver && this.health > 0;
    this.spool = clamp(this.spool + (live ? dt / 2.2 : -dt / 4), 0, 1);
    const p = this.spool;
    const fx = this.fwdX, fz = this.fwdZ, rx = -fz, rz = fx;
    const af = live ? c.fwd * 17 * p : 0, ar = live ? c.strafe * 11 * p : 0;
    if (!this.grounded || p > 0.85) {
      this.vx += (fx * af + rx * ar) * dt;
      this.vz += (fz * af + rz * ar) * dt;
    }
    const drag = Math.exp(-0.55 * dt);
    this.vx *= drag; this.vz *= drag;
    // lift: full spool hovers, input climbs/descends; no spool falls
    // dry tanks: no climbing, a slow settling descent (autorotation, roughly)
    const lift = live ? (this.fuel <= 0 ? Math.min(c.lift, -0.3) : c.lift) * 10 * p : 0;
    this.vy += (lift - 9.8 * (1 - p)) * dt;
    this.vy *= Math.exp(-(p > 0.5 ? 1.8 : 0.2) * dt);
    if (p < 0.9 && this.grounded) this.vy = Math.min(this.vy, Math.max(0, lift - 4));
    const yr = live ? -c.turn * 1.5 : 0;
    this.yawRate += (yr - this.yawRate) * Math.min(1, dt * 4);
    if (!this.grounded || p > 0.7) this.yaw += this.yawRate * dt;
    this.x += this.vx * dt; this.y += this.vy * dt; this.z += this.vz * dt;
    if (this.y > 280) { this.y = 280; this.vy = Math.min(0, this.vy); }

    // buildings
    const res = city.collideCircle(this.x, this.z, this.radius, this.y + 0.4);
    if (res) {
      this.x = res.x; this.z = res.z;
      const vn = this.vx * res.nx + this.vz * res.nz;
      if (vn < 0) {
        if (-vn > 6) { this.damage((-vn - 6) * 4); this.game.onCrash?.(this, null, -vn, this.x - res.nx * 2.4, this.z - res.nz * 2.4, this.y + 2); }
        this.vx -= res.nx * vn * 1.4; this.vz -= res.nz * vn * 1.4;
      }
    }
    // ground / roofs
    const floor = city.surfaceAt(this.x, this.z, 1.2);
    if (this.y <= floor) {
      if (this.vy < -9) this.damage((-this.vy - 9) * 9);
      this.y = floor;
      this.vy = Math.max(0, this.vy);
      this.grounded = true;
      const f = Math.exp(-4 * dt);
      this.vx *= f; this.vz *= f;
    } else this.grounded = this.y - floor < 0.05;
    if (this.y < -0.5 && floor < -0.5) { this.health = 0; } // ditched in the sea

    // tilt into the motion
    const tp = clamp(-af * 0.014 + (this.vx * fx + this.vz * fz) * 0.004, -0.35, 0.35);
    const tr = clamp(ar * 0.02 + this.yawRate * -0.12, -0.35, 0.35);
    this.pitch += ((this.grounded ? 0 : -tp) - this.pitch) * Math.min(1, dt * 3);
    this.roll += ((this.grounded ? 0 : tr) - this.roll) * Math.min(1, dt * 3);
    this.rotorA += p * dt * 38;

    if (this.health <= 0 && !this.dead) {
      this.burning += dt;
      this.spool = Math.min(this.spool, 0.4);
      if (this.burning > 3 || (this.grounded && this.burning > 0.5)) this.game.explode?.(this);
    }
  }

  damage(n) { if (!this.dead) this.health = Math.max(0, this.health - n); }

  sync(t) {
    this.group.position.set(this.x, this.y, this.z);
    this.group.rotation.set(0, this.yaw, 0);
    this.model.body.rotation.set(this.pitch, 0, this.roll, 'XYZ');
    this.model.rotor.rotation.y = this.rotorA;
    this.model.tail.rotation.x = this.rotorA * 2.3;
    this.model.blur.material.opacity = this.spool * 0.22;
    const E = this.model.extras;
    const blink = Math.sin(t * 6 + this.id) > 0.6 ? 6 : 0.4;
    for (const n of E.nav) n.color.setScalar(1).multiplyScalar(blink);
    E.nav[0].color.setRGB(0, blink, 0.2 * blink);
    E.nav[1].color.setRGB(blink, 0.05, 0.05);
    if (E.red) {
      const on = this.siren;
      const ph = Math.floor(t * 5) % 2;
      E.red.color.setRGB(on && ph ? 9 : 0.3, 0.02, 0.02);
      E.blue.color.setRGB(0.02, 0.05, on && !ph ? 9 : 0.3);
    }
  }
}

export { lerp };
