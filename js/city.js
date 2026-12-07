// The island city of Sunset Shores: an 8 × 8 street grid on a square island, a palm-lined beach
// and pier on the east coast, downtown towers in the middle, docks to the south-west.
//
// Why a grid: traffic, police pathfinding, pedestrians, the minimap and collision all read the
// same simple layout (roads at ROADS[i] on both axes, 66 m blocks between them). Everything is
// generated from a seed and drawn with a handful of InstancedMeshes: the ~1,000 buildings are ONE
// draw call, and their windows come from a shader that reads world position (lit at night), so
// they need no textures and never stretch.

import * as THREE from 'three';
import { rng, clamp } from './util.js';
import * as T from './textures.js';

// ── layout ──────────────────────────────────────────────────────────────────────────────────
export const ROADS = [-280, -200, -120, -40, 40, 120, 200, 280];
export const HALF_ROAD = 7;
export const LANE = 3.5;
export const SLAB_H = 0.22;
export const SEA_Y = -0.9;
export const EDGE = 300; // the island's promenade ends here (west, north, south)
export const SHORE_X = 334; // east: sand meets deep water
export const PIER = { x0: 300, x1: 420, hw: 7, px0: 420, px1: 480, phw: 25, y: 0.7 };
export const N = ROADS.length;

/** The beach: sand falls gently from the promenade and meets the sea near SHORE_X. */
export const sandY = (x) => Math.max(SEA_Y - 1.2, -(x - EDGE) * 0.028);

export const nodePos = (i, j) => ({ x: ROADS[i], z: ROADS[j] });

/** The road-grid node nearest a point. */
export function nearestNode(x, z) {
  let bi = 0, bj = 0;
  for (let k = 0; k < N; k++) {
    if (Math.abs(ROADS[k] - x) < Math.abs(ROADS[bi] - x)) bi = k;
    if (Math.abs(ROADS[k] - z) < Math.abs(ROADS[bj] - z)) bj = k;
  }
  return { i: bi, j: bj };
}

export function neighbours(i, j) {
  const out = [];
  if (i > 0) out.push([i - 1, j]);
  if (i < N - 1) out.push([i + 1, j]);
  if (j > 0) out.push([i, j - 1]);
  if (j < N - 1) out.push([i, j + 1]);
  return out;
}

/** Breadth-first route over the grid: the list of nodes from a to b (both included). */
export function route(a, b) {
  const key = (i, j) => i * N + j;
  const prev = new Map([[key(a.i, a.j), -1]]);
  const q = [[a.i, a.j]];
  while (q.length) {
    const [i, j] = q.shift();
    if (i === b.i && j === b.j) break;
    for (const [ni, nj] of neighbours(i, j)) {
      const k = key(ni, nj);
      if (!prev.has(k)) { prev.set(k, key(i, j)); q.push([ni, nj]); }
    }
  }
  const out = [];
  let k = key(b.i, b.j);
  while (k !== -1 && k !== undefined) { out.unshift({ i: Math.floor(k / N), j: k % N }); k = prev.get(k); }
  return out;
}

export function blockKind(i, j) {
  if (i === 1 && j === 3) return 'police';
  if (i === 5 && j === 6) return 'heliport';
  if (i === 2 && j === 5) return 'park';
  if (i === 6) return 'beachfront';
  if (i <= 1 && j <= 1) return 'docks';
  if (i >= 2 && i <= 4 && j >= 2 && j <= 4) return 'downtown';
  if (i === 0 || j === 6 || j === 0) return 'suburb';
  return 'midtown';
}

/** Is (x, z) on a road surface (inside the island)? */
export function onRoad(x, z) {
  for (const r of ROADS) if (Math.abs(x - r) < HALF_ROAD || Math.abs(z - r) < HALF_ROAD) return true;
  return false;
}

// ── collision ───────────────────────────────────────────────────────────────────────────────
/**
 * Axis-aligned solids ({x0, x1, z0, z1, h}) in a 16 m spatial hash, plus a short list of
 * boundary rectangles (the sea) that are always checked. Heights matter: a helicopter above a
 * roof passes over it and can land on it.
 */
class Solids {
  constructor() {
    this.cell = 16;
    this.map = new Map();
    this.list = [];
    this.bounds = [];
    this.stamp = 0;
  }

  add(b) {
    b.h ??= 999;
    b.mark = 0;
    this.list.push(b);
    const c = this.cell;
    for (let cx = Math.floor(b.x0 / c); cx <= Math.floor(b.x1 / c); cx++) {
      for (let cz = Math.floor(b.z0 / c); cz <= Math.floor(b.z1 / c); cz++) {
        const k = cx * 4096 + cz;
        let a = this.map.get(k);
        if (!a) this.map.set(k, (a = []));
        a.push(b);
      }
    }
    return b;
  }

  query(x, z, r, out = []) {
    out.length = 0;
    const c = this.cell;
    const s = ++this.stamp;
    for (let cx = Math.floor((x - r) / c); cx <= Math.floor((x + r) / c); cx++) {
      for (let cz = Math.floor((z - r) / c); cz <= Math.floor((z + r) / c); cz++) {
        const a = this.map.get(cx * 4096 + cz);
        if (!a) continue;
        for (const b of a) if (b.mark !== s) { b.mark = s; out.push(b); }
      }
    }
    for (const b of this.bounds) out.push(b);
    return out;
  }
}

// ── materials ───────────────────────────────────────────────────────────────────────────────
/**
 * Facades: a MeshStandardMaterial whose fragment stage paints windows from world position.
 * Per-instance aStyle = (column width, floor height, share of windows lit at night, kind) where
 * kind 0 = punched windows, 1 = glass curtain wall, 2 = house, 3 = industrial bands.
 * By day the glass is dark and glossy (it reflects the sky env map); at night lit windows glow.
 */
function facadeMaterial(uNight) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82, metalness: 0.04 });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uNight = uNight;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
attribute vec4 aStyle;
varying vec4 vStyle;
varying vec3 vWPos;
varying vec3 vWNrm;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vStyle = aStyle;
mat4 shoresM = modelMatrix * instanceMatrix;
vWPos = (shoresM * vec4(position, 1.0)).xyz;
vWNrm = normalize(mat3(shoresM) * normal);`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
uniform float uNight;
varying vec4 vStyle;
varying vec3 vWPos;
varying vec3 vWNrm;
float shHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
{
  vec3 wn = normalize(vWNrm);
  float side = 1.0 - step(0.5, abs(wn.y));
  float along = abs(wn.x) > abs(wn.z) ? vWPos.z : vWPos.x;
  float colW = vStyle.x, floorH = vStyle.y, litShare = vStyle.z, kind = vStyle.w;
  vec2 cell = vec2(along / colW, (vWPos.y - 0.2) / floorH);
  vec2 f = fract(cell);
  vec2 id = floor(cell);
  float win = step(0.2, f.x) * step(f.x, 0.8) * step(0.28, f.y) * step(f.y, 0.86);
  if (kind > 0.5 && kind < 1.5) win = step(0.04, f.x) * step(f.y, 0.9);
  if (kind > 2.5) win = step(0.45, f.y) * step(f.y, 0.7) * step(0.1, f.x) * step(f.x, 0.9) * step(0.5, fract(id.y * 0.5));
  float store = (kind < 1.5 && vWPos.y < floorH * 1.05) ? 1.0 : 0.0;
  if (store > 0.5) win = step(0.06, f.x) * step(f.x, 0.94) * step(0.1, f.y) * step(f.y, 0.85);
  win *= side;
  float ledge = side * (1.0 - step(0.05, f.y)) * step(kind, 1.5) * (1.0 - store);
  diffuseColor.rgb *= 1.0 - ledge * 0.35;
  if (side < 0.5 && wn.y > 0.5) diffuseColor.rgb *= 0.55;
  vec3 glass = mix(vec3(0.05, 0.07, 0.1), vec3(0.09, 0.13, 0.18), kind > 0.5 && kind < 1.5 ? 1.0 : 0.0);
  diffuseColor.rgb = mix(diffuseColor.rgb, glass, win);
  roughnessFactor = mix(roughnessFactor, 0.06, win);
  metalnessFactor = mix(metalnessFactor, 0.55, win);
  float r = shHash(id + floor(vWPos.xz * 0.013) * 17.0);
  float on = step(1.0 - litShare, r) * win;
  vec3 warm = mix(vec3(1.0, 0.72, 0.42), vec3(0.75, 0.86, 1.0), step(0.7, fract(r * 7.3)));
  totalEmissiveRadiance += on * warm * (0.6 + 0.9 * fract(r * 13.7)) * uNight * 1.1;
  totalEmissiveRadiance += store * win * vec3(1.0, 0.78, 0.5) * uNight * 0.45;
}`);
  };
  m.customProgramCacheKey = () => 'shores-facade';
  return m;
}

/** Emissive "neon" material whose brightness follows the night uniform (set in City.update). */
function neonMaterial(opts = {}) {
  return new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false, ...opts });
}

// ── the city ────────────────────────────────────────────────────────────────────────────────
export class City {
  constructor(scene, { seed = 7, quality = 'high' } = {}) {
    this.scene = scene;
    this.quality = quality;
    this.r = rng(seed);
    this.root = new THREE.Group();
    this.root.name = 'city';
    scene.add(this.root);
    this.solids = new Solids();
    this.uNight = { value: 0 };
    this.neons = []; // { mat, base: Color, flicker }
    this.nightFades = []; // { mat, prop, max }
    this.spawns = { parked: [], helis: [], policeCars: [] };
    this.landmarks = [];
    this.lots = []; // building footprints, for the minimap
    this.bld = []; // { x, z, w, d, h, y, color, style }
    this.trim = []; // neon roof trims, instanced
    this.palms = [];
    this.lamps = [];
    this.roofs = []; // pitched roofs for houses
    this.boxes = []; // misc solid props (AC units, containers) { x,y,z,w,h,d,color }

    this.buildGround();
    this.buildRoads();
    for (let i = 0; i < N - 1; i++) for (let j = 0; j < N - 1; j++) this.buildBlock(i, j);
    this.buildEdges();
    this.buildBeach();
    this.buildPier();
    this.buildLamps();
    this.flushBuildings();
    this.flushProps();
    this.flushPalms();
    this.buildSea();
    this.buildBounds();
  }

  // ── terrain queries ──────────────────────────────────────────────────────────────────────
  /** Height of the walkable/drivable surface (roads 0, sidewalks a curb up, the beach slopes). */
  groundAt(x, z) {
    if (x >= PIER.x0 && x <= PIER.x1 && Math.abs(z) <= PIER.hw) return PIER.y;
    if (x >= PIER.px0 && x <= PIER.px1 && Math.abs(z) <= PIER.phw) return PIER.y;
    if (x > EDGE) return sandY(x);
    if (Math.abs(x) > EDGE || Math.abs(z) > EDGE) return SEA_Y - 3;
    if (onRoad(x, z)) return 0;
    return SLAB_H;
  }

  /** Top of whatever is under (x, z): a roof, the ground or the sea. For helicopters. */
  surfaceAt(x, z, r = 0.5) {
    let y = Math.max(this.groundAt(x, z), SEA_Y);
    for (const b of this.solids.query(x, z, r, this._q || (this._q = []))) {
      if (b.bound) continue;
      if (x + r > b.x0 && x - r < b.x1 && z + r > b.z0 && z - r < b.z1) y = Math.max(y, b.h);
    }
    return y;
  }

  /**
   * Push a circle at (x, z), radius r, standing at height y out of every solid it overlaps.
   * Returns null or { x, z (corrected), nx, nz (summed normal), depth }.
   */
  collideCircle(x, z, r, y = 0) {
    const q = this.solids.query(x, z, r + 1, this._c || (this._c = []));
    let px = x, pz = z, nx = 0, nz = 0, depth = 0;
    for (const b of q) {
      if (y >= b.h - 0.05) continue;
      if (b.y0 !== undefined && y + 1.5 < b.y0) continue;
      const cx = clamp(px, b.x0, b.x1), cz = clamp(pz, b.z0, b.z1);
      let dx = px - cx, dz = pz - cz;
      const d = Math.hypot(dx, dz);
      if (d >= r) continue;
      let pen;
      if (d > 1e-4) { dx /= d; dz /= d; pen = r - d; }
      else {
        // centre inside: leave by the nearest face
        const l = px - b.x0, rr = b.x1 - px, t = pz - b.z0, bo = b.z1 - pz;
        const m = Math.min(l, rr, t, bo);
        dx = m === l ? -1 : m === rr ? 1 : 0;
        dz = m === t ? -1 : m === bo ? 1 : 0;
        if (dx && dz) dz = 0;
        pen = m + r;
      }
      px += dx * pen; pz += dz * pen;
      nx += dx; nz += dz; depth = Math.max(depth, pen);
    }
    if (!depth) return null;
    const l = Math.hypot(nx, nz) || 1;
    return { x: px, z: pz, nx: nx / l, nz: nz / l, depth };
  }

  /** Clear line of sight at street level between two points (for police spotting you). */
  lineOfSight(ax, az, bx, bz, y = 1.5) {
    const d = Math.hypot(bx - ax, bz - az);
    const steps = Math.ceil(d / 5);
    for (let s = 1; s < steps; s++) {
      const t = s / steps, x = ax + (bx - ax) * t, z = az + (bz - az) * t;
      for (const b of this.solids.query(x, z, 0.5, this._l || (this._l = []))) {
        if (b.bound || b.h < y) continue;
        if (x > b.x0 && x < b.x1 && z > b.z0 && z < b.z1) return false;
      }
    }
    return true;
  }

  // ── ground, roads ────────────────────────────────────────────────────────────────────────
  buildGround() {
    const g = new THREE.Mesh(
      new THREE.PlaneGeometry(2 * EDGE + 4, 2 * EDGE + 4).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0x2c2e31, roughness: 0.95 }),
    );
    g.position.y = -0.03;
    g.receiveShadow = true;
    this.root.add(g);
  }

  buildRoads() {
    const t = T.asphaltTexture();
    t.repeat.set(1, (2 * EDGE) / 12);
    const mat = new THREE.MeshStandardMaterial({ map: t, roughness: 0.78, metalness: 0.0 });
    this.roadMat = mat;
    const len = 2 * EDGE;
    const geo = new THREE.PlaneGeometry(HALF_ROAD * 2, len).rotateX(-Math.PI / 2);
    const inst = new THREE.InstancedMesh(geo, mat, N * 2);
    const m = new THREE.Matrix4();
    let k = 0;
    for (const r of ROADS) {
      m.makeTranslation(r, 0, 0); inst.setMatrixAt(k++, m);
      m.makeRotationY(Math.PI / 2).setPosition(0, 0.001, r); inst.setMatrixAt(k++, m);
    }
    inst.receiveShadow = true;
    this.root.add(inst);

    const it = T.intersectionTexture();
    const imat = new THREE.MeshStandardMaterial({ map: it, roughness: 0.78, polygonOffset: true, polygonOffsetFactor: -2 });
    const ig = new THREE.PlaneGeometry(HALF_ROAD * 2, HALF_ROAD * 2).rotateX(-Math.PI / 2);
    const ii = new THREE.InstancedMesh(ig, imat, N * N);
    k = 0;
    for (const x of ROADS) for (const z of ROADS) { m.makeTranslation(x, 0.006, z); ii.setMatrixAt(k++, m); }
    ii.receiveShadow = true;
    this.root.add(ii);
  }

  slab(x0, z0, x1, z1, mat) {
    const w = x1 - x0, d = z1 - z0;
    const geo = new THREE.BoxGeometry(w, SLAB_H, d);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set((x0 + x1) / 2, SLAB_H / 2, (z0 + z1) / 2);
    mesh.receiveShadow = true;
    this.root.add(mesh);
    return mesh;
  }

  sidewalkMat(w, d) {
    const t = T.sidewalkTexture();
    t.repeat.set(w / 4, d / 4);
    return new THREE.MeshStandardMaterial({ map: t, roughness: 0.9 });
  }

  // ── blocks ───────────────────────────────────────────────────────────────────────────────
  buildBlock(i, j) {
    const x0 = ROADS[i] + HALF_ROAD, x1 = ROADS[i + 1] - HALF_ROAD;
    const z0 = ROADS[j] + HALF_ROAD, z1 = ROADS[j + 1] - HALF_ROAD;
    const kind = blockKind(i, j);
    const r = this.r;
    const W = x1 - x0;
    if (!this._walkMat) this._walkMat = this.sidewalkMat(W, W);
    if (kind === 'park') {
      const gt = T.grassTexture(); gt.repeat.set(10, 10);
      this.slab(x0, z0, x1, z1, this._walkMat);
      const grass = new THREE.Mesh(new THREE.PlaneGeometry(W - 6, W - 6).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ map: gt, roughness: 1 }));
      grass.position.set((x0 + x1) / 2, SLAB_H + 0.01, (z0 + z1) / 2);
      grass.receiveShadow = true;
      this.root.add(grass);
      const pond = new THREE.Mesh(new THREE.CircleGeometry(11, 40).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x1d5f72, roughness: 0.05, metalness: 0.3 }));
      pond.position.set((x0 + x1) / 2 + 6, SLAB_H + 0.03, (z0 + z1) / 2 - 4);
      this.root.add(pond);
      for (let k = 0; k < 26; k++) {
        const px = x0 + 5 + r() * (W - 10), pz = z0 + 5 + r() * (W - 10);
        if (Math.hypot(px - pond.position.x, pz - pond.position.z) < 13) continue;
        this.addPalm(px, pz);
      }
      this.landmarks.push({ name: 'Palmetto Park', x: (x0 + x1) / 2, z: (z0 + z1) / 2 });
      return;
    }
    this.slab(x0, z0, x1, z1, this._walkMat);
    const inX0 = x0 + 4, inX1 = x1 - 4, inZ0 = z0 + 4, inZ1 = z1 - 4;
    const cxB = (x0 + x1) / 2, czB = (z0 + z1) / 2;

    if (kind === 'police') {
      this.addBuilding(cxB - 8, czB, 34, 26, 15, new THREE.Color(0xe9e6df), [3.2, 3.6, 0.6, 0]);
      this.addTrim(cxB - 8, czB, 34, 26, 15, 0x2f7bff);
      this.addHelipad(cxB - 8, 15.1, czB, 9);
      this.addBoard('POLICE', '#14305e', '#ffffff', cxB + 9.05, 9, czB, Math.PI / 2, 14, 3.4);
      this.spawns.helis.push({ x: cxB - 8, y: 15.1, z: czB, yaw: Math.PI / 2, police: true });
      for (let k = 0; k < 3; k++) this.spawns.policeCars.push({ x: cxB + 20, z: czB - 14 + k * 9, yaw: -Math.PI / 2 });
      this.spawns.policeStation = { x: cxB + 14, z: czB + 26, yaw: Math.PI / 2 };
      this.landmarks.push({ name: 'Police HQ', x: cxB, z: czB, icon: 'police' });
      return;
    }
    if (kind === 'heliport') {
      this.addBuilding(cxB - 18, czB + 18, 18, 14, 7, new THREE.Color(0xf1ede4), [3.0, 3.5, 0.7, 1]);
      this.addTrim(cxB - 18, czB + 18, 18, 14, 7, 0xff7a3d);
      for (const [hx, hz] of [[cxB + 10, czB - 12], [cxB - 12, czB - 12]]) {
        this.addHelipad(hx, SLAB_H + 0.02, hz, 10);
        this.spawns.helis.push({ x: hx, y: SLAB_H, z: hz, yaw: -Math.PI / 2, police: false });
      }
      this.addBoard('SKYLINE HELI TOURS', '#ffffff', '#e2562c', cxB - 18, 5, czB + 10.95, 0, 16, 2.2);
      this.landmarks.push({ name: 'Heliport', x: cxB, z: czB, icon: 'heli' });
      for (let k = 0; k < 6; k++) this.addPalm(x0 + 3 + k * 12, z1 - 2);
      return;
    }
    if (kind === 'docks') {
      // warehouses along one side, container stacks on the rest
      const wh = r() < 0.5;
      if (wh) this.addBuilding(inX0 + 14, czB, 26, inZ1 - inZ0, 10 + r() * 4, new THREE.Color().setHSL(0.08, 0.1, 0.55 + r() * 0.15), [6, 5, 0.3, 3]);
      const cols = [0xc0392b, 0x2471a3, 0xd68910, 0x1e8449, 0x7d3c98, 0xa6acaf, 0xba4a00, 0x117a65];
      const sx0 = wh ? inX0 + 30 : inX0 + 2;
      for (let cx = sx0; cx < inX1 - 12; cx += 13.5) {
        for (let cz = inZ0 + 2; cz < inZ1 - 3; cz += 3.2) {
          if (r() < 0.25) continue;
          const stack = 1 + Math.floor(r() * 4);
          for (let s = 0; s < stack; s++) this.boxes.push({ x: cx + 6, y: s * 2.6, z: cz + 1.25, w: 12, h: 2.55, d: 2.45, color: r.pick(cols), kind: 'container' });
          this.solids.add({ x0: cx, x1: cx + 12, z0: cz, z1: cz + 2.5, h: stack * 2.6 });
        }
      }
      if (i === 0 && j === 0) this.landmarks.push({ name: 'Port Docks', x: x1, z: z1, icon: 'docks' });
      return;
    }
    if (kind === 'downtown') {
      const d = Math.hypot(cxB, czB);
      const tall = clamp(1 - d / 160, 0.15, 1);
      if (r() < 0.45) {
        this.addTower(cxB, czB, inX1 - inX0 - 4, inZ1 - inZ0 - 4, 70 + tall * 110 * (0.7 + r() * 0.5));
      } else {
        const hw = (inX1 - inX0) / 2, hd = (inZ1 - inZ0) / 2;
        for (const [ox, oz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
          this.addTower(cxB + ox * hw / 2, czB + oz * hd / 2, hw - 3, hd - 3, 30 + tall * 90 * (0.4 + r() * 0.8));
        }
      }
      for (let k = 0; k < 4; k++) this.addPalm(x0 + 2, z0 + 8 + k * 16);
      return;
    }
    if (kind === 'beachfront') {
      const pastel = [0xf4b6c2, 0xa8e6cf, 0xffd3b6, 0xfff1a8, 0xc5b3e6, 0x9ad9ea, 0xf7f3ea, 0xffc4a3];
      const names = ['Coral Palms', 'The Seabreeze', 'Hotel Marisol', 'Pelican Inn', 'Azure', 'Tidewater', 'Starlight', 'La Brisa', 'Breakers', 'Flamingo Court', 'Moonrise', 'Palm Haven'];
      const neonCols = ['#ff3ea5', '#36f1ff', '#ffb000', '#7cff6b', '#b46bff', '#ff5a36'];
      let z = inZ0;
      while (z < inZ1 - 12) {
        const w = Math.min(inZ1 - z, 18 + r() * 12);
        const depth = 30 + r() * 10;
        const h = 12 + r() * 22;
        const col = new THREE.Color(r.pick(pastel));
        const bx = inX1 - depth / 2;
        this.addBuilding(bx, z + w / 2, depth, w - 2, h, col, [2.4 + r() * 0.6, 3.2, 0.55, 0]);
        const nc = r.pick(neonCols);
        this.addTrim(bx, z + w / 2, depth, w - 2, h, new THREE.Color(nc).getHex());
        // the hotel's name in neon across the ocean-facing facade
        this.addNeonSign(r.pick(names), nc, inX1 + 0.08, h - 3.5, z + w / 2, Math.PI / 2, Math.min(w - 4, 16));
        // vertical deco fin
        if (r() < 0.6) this.boxes.push({ x: inX1 + 0.4, y: h * 0.25, z: z + w / 2 + (w / 2 - 3), w: 0.6, h: h * 0.8, d: 1.6, color: new THREE.Color(r.pick(pastel)).getHex(), kind: 'fin' });
        z += w;
      }
      // palms on the beach side of the boulevard
      for (let pz = z0 + 4; pz < z1 - 2; pz += 11) this.addPalm(x1 - 1.5, pz);
      return;
    }
    // suburb / midtown lots
    const pastels = [0xf3e3c3, 0xf1c7a8, 0xe8d6b5, 0xcfe3d2, 0xf6e7d7, 0xe5c9c0, 0xd9e4ea, 0xf0d9a8];
    const sub = kind === 'suburb';
    const n = sub ? 3 : 2;
    const lw = (inX1 - inX0) / n, ld = (inZ1 - inZ0) / n;
    for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) {
      const lx = inX0 + lw * (a + 0.5), lz = inZ0 + ld * (b + 0.5);
      const col = new THREE.Color(r.pick(pastels));
      if (sub) {
        const w = lw - 5 - r() * 3, d = ld - 5 - r() * 3, h = 4 + r() * 3.5;
        this.addBuilding(lx, lz, w, d, h, col, [3.4, 3.2, 0.5, 2]);
        this.roofs.push({ x: lx, z: lz, w: w + 1, d: d + 1, y: h, h: 1.5 + r() * 1.2, color: r.pick([0xb5553a, 0xa0482f, 0xc56a45, 0x6d6e72]) });
        if (r() < 0.6) this.addPalm(lx + lw / 2 - 1.2, lz + ld / 2 - 1.2);
      } else {
        const w = lw - 3, d = ld - 3, h = 12 + r() * 30;
        this.addBuilding(lx, lz, w, d, h, col, [2.6 + r(), 3.4, 0.45, r() < 0.25 ? 1 : 0]);
        if (r() < 0.5) this.addTrim(lx, lz, w, d, h, r.pick([0xff3ea5, 0x36f1ff, 0xffb000, 0xb46bff]));
        this.addRoofClutter(lx, lz, w, d, h);
      }
    }
    // some curbside parking
    if (r() < 0.7) {
      const side = r() < 0.5 ? x0 + 1.4 : x1 - 1.4;
      const pz = z0 + 10 + r() * (W - 20);
      this.spawns.parked.push({ x: side < cxB ? ROADS[i] + 5.2 : ROADS[i + 1] - 5.2, z: pz, yaw: r() < 0.5 ? 0 : Math.PI });
    }
  }

  addTower(cx, cz, w, d, h) {
    const r = this.r;
    const glassy = r() < 0.55;
    const col = glassy
      ? new THREE.Color().setHSL(0.55 + r() * 0.08, 0.25 + r() * 0.2, 0.42 + r() * 0.15)
      : new THREE.Color().setHSL(0.08 + r() * 0.06, 0.12 + r() * 0.1, 0.62 + r() * 0.18);
    const style = [glassy ? 1.6 : 2.4, 3.8, 0.4 + r() * 0.3, glassy ? 1 : 0];
    let y = 0, cw = w, cd = d;
    const tiers = 1 + Math.floor(r() * 3);
    let left = h;
    for (let t = 0; t < tiers; t++) {
      const th = t === tiers - 1 ? left : left * (0.5 + r() * 0.2);
      this.addBuilding(cx, cz, cw, cd, th, col, style, y);
      y += th; left -= th;
      cw *= 0.72 + r() * 0.12; cd *= 0.72 + r() * 0.12;
    }
    const trimCol = [0x36f1ff, 0xff3ea5, 0xffffff, 0xffb000, 0x7cff6b][Math.floor(r() * 5)];
    this.addTrim(cx, cz, cw / (0.78), cd / 0.78, y, trimCol);
    if (r() < 0.5) {
      // antenna spire with an aviation light
      this.boxes.push({ x: cx, y, z: cz, w: 0.6, h: 8 + r() * 14, d: 0.6, color: 0x9aa0a6, kind: 'spire' });
    } else if (cw > 14 && r() < 0.6) {
      this.addHelipad(cx, y + 0.05, cz, Math.min(cw, cd) * 0.4);
    } else this.addRoofClutter(cx, cz, cw / 0.78, cd / 0.78, y);
  }

  /** A building box (bottom at y0) that is also a solid and a minimap footprint. */
  addBuilding(x, z, w, d, h, color, style, y0 = 0) {
    this.bld.push({ x, z, w, d, h, y: y0 + SLAB_H, color, style });
    if (y0 === 0) {
      this.solids.add({ x0: x - w / 2, x1: x + w / 2, z0: z - d / 2, z1: z + d / 2, h: h + SLAB_H });
      this.lots.push({ x, z, w, d, h });
    } else {
      // upper tier: raise the solid under it so roofs stay correct for landing
      for (const b of this.solids.list) {
        if (Math.abs((b.x0 + b.x1) / 2 - x) < 0.1 && Math.abs((b.z0 + b.z1) / 2 - z) < 0.1) b.hLow = b.h;
      }
      this.solids.add({ x0: x - w / 2, x1: x + w / 2, z0: z - d / 2, z1: z + d / 2, h: y0 + h + SLAB_H, y0: y0 + SLAB_H });
    }
  }

  addTrim(x, z, w, d, h, color) {
    this.trim.push({ x, z, w: w + 0.3, d: d + 0.3, y: h + SLAB_H, color: new THREE.Color(color) });
  }

  addRoofClutter(x, z, w, d, h) {
    const r = this.r;
    const n = 1 + Math.floor(r() * 3);
    for (let k = 0; k < n; k++) {
      const s = 1.5 + r() * 2.5;
      this.boxes.push({ x: x + (r() - 0.5) * (w - s - 2), y: h + SLAB_H, z: z + (r() - 0.5) * (d - s - 2), w: s, h: 1 + r() * 1.5, d: s * (0.6 + r() * 0.6), color: 0x8f9396, kind: 'ac' });
    }
  }

  addHelipad(x, y, z, rad) {
    if (!this._padMat) this._padMat = new THREE.MeshStandardMaterial({ map: T.helipadTexture(), roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -2 });
    const pad = new THREE.Mesh(new THREE.CircleGeometry(rad, 32).rotateX(-Math.PI / 2), this._padMat);
    pad.position.set(x, y + 0.03, z);
    pad.receiveShadow = true;
    this.root.add(pad);
    // edge lights
    const ring = new THREE.Mesh(new THREE.TorusGeometry(rad, 0.08, 6, 48).rotateX(-Math.PI / 2), neonMaterial());
    ring.position.copy(pad.position);
    this.root.add(ring);
    this.neons.push({ mat: ring.material, base: new THREE.Color(0x9cff6b), day: 0.3 });
  }

  addNeonSign(text, color, x, y, z, rotY, width) {
    const t = T.neonSignTexture(text, color);
    const mat = new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false, toneMapped: false });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(width, width / 4), mat);
    m.position.set(x, y, z);
    m.rotation.y = rotY;
    this.root.add(m);
    this.neons.push({ mat, base: new THREE.Color(1, 1, 1), day: 0.55, flicker: this.r() < 0.2 });
  }

  addBoard(text, bg, fg, x, y, z, rotY, w, h) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map: T.boardTexture(text, bg, fg), roughness: 0.6, emissive: 0xffffff, emissiveIntensity: 0 }));
    m.material.emissiveMap = m.material.map;
    m.position.set(x, y, z);
    m.rotation.y = rotY;
    this.root.add(m);
    this.nightFades.push({ mat: m.material, prop: 'emissiveIntensity', max: 0.9 });
  }

  addPalm(x, z) {
    const r = this.r;
    this.palms.push({ x, z, s: 0.8 + r() * 0.55, rot: r() * Math.PI * 2, lean: (r() - 0.5) * 0.25 });
    this.solids.add({ x0: x - 0.3, x1: x + 0.3, z0: z - 0.3, z1: z + 0.3, h: 6, prop: true });
  }

  // ── edges, beach, pier ──────────────────────────────────────────────────────────────────
  buildEdges() {
    const o = ROADS[N - 1] + HALF_ROAD; // 287
    const bands = [
      [-EDGE, -EDGE, EDGE, -o], [-EDGE, o, EDGE, EDGE], // south, north promenades
      [-EDGE, -o, -o, o], [o, -o, EDGE, o], // west, east
    ];
    for (const [x0, z0, x1, z1] of bands) this.slab(x0, z0, x1, z1, this.sidewalkMat(x1 - x0, z1 - z0));
    // sea walls (north, south, west)
    const wall = new THREE.MeshStandardMaterial({ color: 0x8d8a83, roughness: 0.95 });
    for (const [x, z, w, d] of [[0, EDGE + 0.5, 2 * EDGE + 1, 1], [0, -EDGE - 0.5, 2 * EDGE + 1, 1], [-EDGE - 0.5, 0, 1, 2 * EDGE]]) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, 4, d), wall);
      m.position.set(x, SLAB_H - 2, z);
      this.root.add(m);
    }
    // a railing along the promenade edge
    const rail = new THREE.MeshStandardMaterial({ color: 0xe8e6e0, roughness: 0.4, metalness: 0.6 });
    for (const [x, z, w, d] of [[0, EDGE - 0.3, 2 * EDGE, 0.12], [0, -EDGE + 0.3, 2 * EDGE, 0.12], [-EDGE + 0.3, 0, 0.12, 2 * EDGE]]) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.08, d), rail);
      m.position.set(x, SLAB_H + 1.0, z);
      this.root.add(m);
    }
    // palms along the outer promenades
    for (let p = -270; p <= 270; p += 18) {
      this.addPalm(p, EDGE - 4); this.addPalm(p, -EDGE + 4); this.addPalm(-EDGE + 4, p);
      this.addPalm(o + 5, p + 9);
    }
  }

  buildBeach() {
    const len = 2 * EDGE;
    const g = new THREE.PlaneGeometry(SHORE_X + 40 - EDGE, len + 40, 30, 1).rotateX(-Math.PI / 2);
    const pos = g.attributes.position;
    for (let k = 0; k < pos.count; k++) {
      const x = pos.getX(k) + (SHORE_X + 40 + EDGE) / 2;
      pos.setY(k, sandY(x) - 0.01);
    }
    g.computeVertexNormals();
    const st = T.sandTexture(); st.repeat.set(6, 60);
    const sand = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: st, roughness: 0.95 }));
    sand.position.x = (SHORE_X + 40 + EDGE) / 2;
    sand.receiveShadow = true;
    this.root.add(sand);
    // beach palms, loungers and umbrellas
    const r = this.r;
    for (let k = 0; k < 46; k++) this.addPalm(EDGE + 3 + r() * 14, -285 + r() * 570);
    const umb = [0xff5a5f, 0x3ec1d3, 0xffd166, 0xffffff, 0x06d6a0];
    for (let k = 0; k < 60; k++) {
      const x = EDGE + 12 + r() * 14, z = -280 + r() * 560;
      if (Math.abs(z) < 12) continue;
      this.boxes.push({ x, y: this.groundAt(x, z), z, w: 0.08, h: 2.3, d: 0.08, color: 0xeeeeee, kind: 'pole' });
      this.boxes.push({ x, y: this.groundAt(x, z) + 2.2, z, w: 2.6, h: 0.25, d: 2.6, color: r.pick(umb), kind: 'umbrella' });
    }
    // lifeguard towers
    for (const z of [-200, -80, 90, 210]) {
      const x = EDGE + 20, y = this.groundAt(x, z);
      this.boxes.push({ x, y: y + 2.2, z, w: 3, h: 2.4, d: 3, color: 0xff6f91, kind: 'hut' });
      this.boxes.push({ x, y, z, w: 0.3, h: 2.2, d: 0.3, color: 0xffffff, kind: 'pole' });
      this.solids.add({ x0: x - 1.5, x1: x + 1.5, z0: z - 1.5, z1: z + 1.5, h: y + 4.6, y0: y + 2.2 });
    }
    // breaking waves
    const ft = T.foamTexture(); ft.repeat.set(30, 1);
    this.foam = new THREE.Mesh(new THREE.PlaneGeometry(len + 40, 6).rotateX(-Math.PI / 2).rotateY(Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: ft, transparent: true, depthWrite: false, opacity: 0.8 }));
    this.foam.position.set(SHORE_X - 3, SEA_Y + 0.04, 0);
    this.root.add(this.foam);
    this.landmarks.push({ name: 'Sunset Beach', x: EDGE + 18, z: -150, icon: 'beach' });
  }

  buildPier() {
    const P = PIER;
    const wood = new THREE.MeshStandardMaterial({ color: 0x9b7a55, roughness: 0.85 });
    const deck = new THREE.Mesh(new THREE.BoxGeometry(P.x1 - P.x0, 0.4, P.hw * 2), wood);
    deck.position.set((P.x0 + P.x1) / 2, P.y - 0.2, 0);
    const plat = new THREE.Mesh(new THREE.BoxGeometry(P.px1 - P.px0, 0.4, P.phw * 2), wood);
    plat.position.set((P.px0 + P.px1) / 2, P.y - 0.2, 0);
    for (const m of [deck, plat]) { m.receiveShadow = true; m.castShadow = true; this.root.add(m); }
    const pile = new THREE.MeshStandardMaterial({ color: 0x5b4a3a, roughness: 1 });
    const pg = new THREE.CylinderGeometry(0.3, 0.3, 6, 6);
    const piles = new THREE.InstancedMesh(pg, pile, 200);
    const m = new THREE.Matrix4();
    let k = 0;
    for (let x = P.x0 + 4; x < P.px1 && k < 200; x += 8) {
      const hw = x > P.px0 ? P.phw : P.hw;
      for (const s of [-1, 1]) { m.makeTranslation(x, P.y - 3.2, s * (hw - 0.5)); piles.setMatrixAt(k++, m); }
    }
    piles.count = k;
    this.root.add(piles);
    // railings
    const rail = new THREE.MeshStandardMaterial({ color: 0xf5f2ea, roughness: 0.5 });
    for (const s of [-1, 1]) {
      const rm = new THREE.Mesh(new THREE.BoxGeometry(P.x1 - P.x0 - 34, 1, 0.12), rail);
      rm.position.set((P.x0 + P.x1 + 34) / 2, P.y + 0.5, s * P.hw);
      this.root.add(rm);
    }
    // the observation wheel: rim lights in rainbow LEDs, spokes, gondolas
    const wheel = new THREE.Group();
    wheel.position.set(455, P.y + 24, 0);
    const R = 21;
    const steel = new THREE.MeshStandardMaterial({ color: 0xe8e8ea, metalness: 0.7, roughness: 0.35 });
    const rim = new THREE.Mesh(new THREE.TorusGeometry(R, 0.35, 8, 96), steel);
    rim.rotation.y = Math.PI / 2;
    wheel.add(rim);
    for (let s = 0; s < 16; s++) {
      const a = (s / 16) * Math.PI * 2;
      const sp = new THREE.Mesh(new THREE.BoxGeometry(0.18, R * 2, 0.18), steel);
      sp.rotation.x = a;
      wheel.add(sp);
    }
    const ledG = new THREE.SphereGeometry(0.28, 6, 4);
    const leds = new THREE.InstancedMesh(ledG, neonMaterial(), 96);
    const c = new THREE.Color();
    for (let s = 0; s < 96; s++) {
      const a = (s / 96) * Math.PI * 2;
      m.makeTranslation(0, Math.cos(a) * R, Math.sin(a) * R);
      leds.setMatrixAt(s, m);
      leds.setColorAt(s, c.setHSL(s / 96, 1, 0.6));
    }
    wheel.add(leds);
    this.wheelLeds = leds;
    this.neons.push({ mat: leds.material, base: new THREE.Color(1, 1, 1), day: 0.35 });
    this.gondolas = [];
    const gm = [0xff5a5f, 0x3ec1d3, 0xffd166, 0x06d6a0, 0xb46bff, 0xff8fab];
    for (let s = 0; s < 16; s++) {
      const g = new THREE.Mesh(new THREE.BoxGeometry(2.2, 2.4, 2.2), new THREE.MeshStandardMaterial({ color: gm[s % gm.length], roughness: 0.4 }));
      g.castShadow = true;
      this.root.add(g);
      this.gondolas.push({ g, a: (s / 16) * Math.PI * 2 });
    }
    this.wheel = wheel;
    this.wheelR = R;
    wheel.traverse((o) => { o.castShadow = true; });
    this.root.add(wheel);
    // A-frame legs
    for (const s of [-1, 1]) for (const dz of [-1, 1]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.7, 27, 0.7), steel);
      leg.position.set(455 + s * 3, P.y + 12, dz * 9);
      leg.rotation.x = dz * 0.33;
      this.root.add(leg);
    }
    this.solids.add({ x0: 451, x1: 459, z0: -12, z1: 12, h: P.y + 3 });
    this.addNeonSign('Sunset Pier', '#ff3ea5', P.x0 + 6, P.y + 6.5, 0, Math.PI / 2, 12);
    for (const s of [-1, 1]) this.boxes.push({ x: P.x0 + 6, y: P.y, z: s * 6.4, w: 0.5, h: 7.5, d: 0.5, color: 0xf5f2ea, kind: 'pole' });
    this.landmarks.push({ name: 'Sunset Pier', x: 440, z: 0, icon: 'pier' });
  }

  buildLamps() {
    for (const r of ROADS) {
      for (let p = -EDGE + 20; p < EDGE - 10; p += 40) {
        if (ROADS.some((q) => Math.abs(q - p) < 12)) continue;
        for (const s of [-1, 1]) {
          this.lamps.push({ x: r + s * 8.3, z: p, ax: -s, az: 0 }); // along a road running in z
          this.lamps.push({ x: p, z: r + s * 8.3, ax: 0, az: -s }); // along a road running in x
        }
      }
    }
  }

  // ── instanced flush ─────────────────────────────────────────────────────────────────────
  flushBuildings() {
    const n = this.bld.length;
    const geo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    const style = new Float32Array(n * 4);
    const mesh = new THREE.InstancedMesh(geo, facadeMaterial(this.uNight), n);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
    this.bld.forEach((b, k) => {
      mesh.setMatrixAt(k, m.compose(p.set(b.x, b.y, b.z), q, s.set(b.w, b.h, b.d)));
      mesh.setColorAt(k, b.color);
      style.set(b.style, k * 4);
    });
    geo.setAttribute('aStyle', new THREE.InstancedBufferAttribute(style, 4));
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    this.root.add(mesh);
    this.buildings = mesh;

    // neon roof trims: four thin bars per roof
    const tm = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), neonMaterial(), this.trim.length * 4);
    let k = 0;
    for (const t of this.trim) {
      for (const [ox, oz, w, d] of [[0, -t.d / 2, t.w, 0.22], [0, t.d / 2, t.w, 0.22], [-t.w / 2, 0, 0.22, t.d], [t.w / 2, 0, 0.22, t.d]]) {
        tm.setMatrixAt(k, m.compose(p.set(t.x + ox, t.y - 0.4, t.z + oz), q, s.set(w, 0.22, d)));
        tm.setColorAt(k++, t.color);
      }
    }
    this.root.add(tm);
    this.neons.push({ mat: tm.material, base: new THREE.Color(1, 1, 1), day: 0.25 });

    // pitched roofs (4-sided cones)
    if (this.roofs.length) {
      const rg = new THREE.ConeGeometry(Math.SQRT1_2, 1, 4).rotateY(Math.PI / 4).translate(0, 0.5, 0);
      const rm = new THREE.InstancedMesh(rg, new THREE.MeshStandardMaterial({ roughness: 0.75 }), this.roofs.length);
      const c = new THREE.Color();
      this.roofs.forEach((r, i) => {
        rm.setMatrixAt(i, m.compose(p.set(r.x, r.y + SLAB_H, r.z), q, s.set(r.w, r.h, r.d)));
        rm.setColorAt(i, c.setHex(r.color));
      });
      rm.castShadow = true;
      this.root.add(rm);
    }
  }

  flushProps() {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
    const c = new THREE.Color();
    const geo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    const ct = T.corrugatedTexture();
    ct.repeat.set(3, 1);
    const groups = {
      container: new THREE.MeshStandardMaterial({ map: ct, roughness: 0.6, metalness: 0.35 }),
      other: new THREE.MeshStandardMaterial({ roughness: 0.6, metalness: 0.2 }),
    };
    for (const [key, mat] of Object.entries(groups)) {
      const list = this.boxes.filter((b) => (key === 'container') === (b.kind === 'container'));
      if (!list.length) continue;
      const im = new THREE.InstancedMesh(geo, mat, list.length);
      list.forEach((b, i) => {
        im.setMatrixAt(i, m.compose(p.set(b.x, (b.y || 0) + (b.kind === 'container' ? SLAB_H : 0), b.z), q, s.set(b.w, b.h, b.d)));
        im.setColorAt(i, c.setHex(b.color));
      });
      im.castShadow = true; im.receiveShadow = true;
      this.root.add(im);
    }
    // aviation lights on spires
    const spires = this.boxes.filter((b) => b.kind === 'spire');
    if (spires.length) {
      const lm = new THREE.InstancedMesh(new THREE.SphereGeometry(0.45, 8, 6), neonMaterial(), spires.length);
      spires.forEach((b, i) => { lm.setMatrixAt(i, m.makeTranslation(b.x, b.y + b.h, b.z)); lm.setColorAt(i, c.setRGB(1, 0.1, 0.05)); });
      this.root.add(lm);
      this.blink = lm.material;
    }

    // street lamps: pole + arm, glowing head, and a light pool on the road at night
    const L = this.lamps;
    const pole = new THREE.CylinderGeometry(0.09, 0.13, 7, 6).translate(0, 3.5, 0);
    const arm = new THREE.BoxGeometry(0.1, 0.1, 2.6).translate(0, 7, 1.3);
    const poles = new THREE.InstancedMesh(pole, new THREE.MeshStandardMaterial({ color: 0x3a3d42, metalness: 0.7, roughness: 0.45 }), L.length);
    const arms = new THREE.InstancedMesh(arm, poles.material, L.length);
    const heads = new THREE.InstancedMesh(new THREE.BoxGeometry(0.5, 0.18, 0.9).translate(0, 6.92, 2.5), neonMaterial(), L.length);
    const gt = T.glowTexture();
    const pools = new THREE.InstancedMesh(new THREE.PlaneGeometry(14, 14).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: gt, color: 0xffc27a, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }), L.length);
    L.forEach((l, i) => {
      const yaw = Math.atan2(l.ax, l.az);
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
      m.compose(p.set(l.x, SLAB_H, l.z), q, s.set(1, 1, 1));
      poles.setMatrixAt(i, m); arms.setMatrixAt(i, m); heads.setMatrixAt(i, m);
      heads.setColorAt(i, c.setRGB(1, 0.85, 0.6));
      pools.setMatrixAt(i, new THREE.Matrix4().makeTranslation(l.x + l.ax * 2.5, 0.03, l.z + l.az * 2.5));
      this.solids.add({ x0: l.x - 0.15, x1: l.x + 0.15, z0: l.z - 0.15, z1: l.z + 0.15, h: 7, prop: true });
    });
    poles.castShadow = true;
    for (const o of [poles, arms, heads, pools]) this.root.add(o);
    this.neons.push({ mat: heads.material, base: new THREE.Color(1, 1, 1), day: 0.15 });
    this.nightFades.push({ mat: pools.material, prop: 'opacity', max: 0.55 });
  }

  flushPalms() {
    const P = this.palms;
    // trunk: a tapered cylinder bent into a gentle curve
    const tg = new THREE.CylinderGeometry(0.17, 0.3, 9, 8, 10, true).translate(0, 4.5, 0);
    const pos = tg.attributes.position;
    for (let k = 0; k < pos.count; k++) {
      const y = pos.getY(k);
      pos.setX(k, pos.getX(k) + Math.pow(y / 9, 2) * 1.1);
    }
    tg.computeVertexNormals();
    const bt = T.barkTexture(); bt.repeat.set(1, 3);
    const trunks = new THREE.InstancedMesh(tg, new THREE.MeshStandardMaterial({ map: bt, roughness: 0.95 }), P.length);
    // crown: 9 drooping fronds merged into one geometry
    const fronds = [];
    for (let f = 0; f < 9; f++) {
      const g = new THREE.PlaneGeometry(1.3, 4.6, 1, 8).translate(0, 2.3, 0);
      const pp = g.attributes.position;
      for (let k = 0; k < pp.count; k++) {
        const y = pp.getY(k);
        const t = y / 4.6;
        // lay the frond out horizontally and let it droop
        pp.setXYZ(k, pp.getX(k), 0.6 * Math.sin(t * 1.4) * 1.6 - t * t * 2.0, -y);
      }
      g.rotateY((f / 9) * Math.PI * 2 + (f % 2) * 0.2);
      g.rotateX(0);
      fronds.push(g);
    }
    const fg = mergeGeos(fronds);
    fg.translate(1.1, 9, 0);
    fg.computeVertexNormals();
    const crowns = new THREE.InstancedMesh(fg, new THREE.MeshStandardMaterial({ map: T.frondTexture(), alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.8 }), P.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
    const e = new THREE.Euler();
    P.forEach((t, i) => {
      const y = this.groundAt(t.x, t.z);
      q.setFromEuler(e.set(t.lean * 0.3, t.rot, t.lean));
      m.compose(p.set(t.x, y, t.z), q, s.set(t.s, t.s, t.s));
      trunks.setMatrixAt(i, m); crowns.setMatrixAt(i, m);
    });
    trunks.castShadow = crowns.castShadow = true;
    this.root.add(trunks, crowns);
  }

  buildSea() {
    const nt = T.waterNormalTexture();
    nt.repeat.set(160, 160);
    this.seaNormal = nt;
    const mat = new THREE.MeshStandardMaterial({
      color: 0x0d5b74, roughness: 0.06, metalness: 0.15, normalMap: nt, normalScale: new THREE.Vector2(0.6, 0.6),
      transparent: true, opacity: 0.94,
    });
    const sea = new THREE.Mesh(new THREE.PlaneGeometry(5000, 5000).rotateX(-Math.PI / 2), mat);
    sea.position.y = SEA_Y;
    sea.receiveShadow = true;
    this.root.add(sea);
    this.sea = sea;
    // shallow turquoise band near the beach
    const shallow = new THREE.Mesh(new THREE.PlaneGeometry(60, 2 * EDGE + 40).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x38d0c8, transparent: true, opacity: 0.22, depthWrite: false }));
    shallow.position.set(SHORE_X + 10, SEA_Y + 0.02, 0);
    this.root.add(shallow);
  }

  buildBounds() {
    const B = this.solids.bounds;
    const far = 3000, h = 2.2;
    const add = (x0, x1, z0, z1) => B.push({ x0, x1, z0, z1, h, bound: true });
    add(-far, far, EDGE, far); add(-far, far, -far, -EDGE); add(-far, -EDGE, -EDGE, EDGE);
    add(SHORE_X, PIER.px0, -EDGE, -PIER.hw); add(SHORE_X, PIER.px0, PIER.hw, EDGE);
    add(PIER.px0, far, -EDGE, -PIER.phw); add(PIER.px0, far, PIER.phw, EDGE); add(PIER.px1, far, -PIER.phw, PIER.phw);
  }

  // ── per frame ───────────────────────────────────────────────────────────────────────────
  update(dt, t, night) {
    this.uNight.value = night;
    for (const n of this.neons) {
      const f = n.day + (1 - n.day) * night;
      let v = f * (0.6 + 2.2 * night);
      if (n.flicker && night > 0.3 && Math.sin(t * 23) * Math.sin(t * 7.1) > 0.85) v *= 0.15;
      n.mat.color.copy(n.base).multiplyScalar(v);
    }
    for (const f of this.nightFades) f.mat[f.prop] = f.max * night;
    if (this.blink) this.blink.color.setScalar(Math.sin(t * 3) > 0.4 ? 3 : 0.1);
    // observation wheel
    const a = t * 0.06;
    this.wheel.rotation.x = a;
    for (const g of this.gondolas) {
      const ang = g.a + a;
      g.g.position.set(this.wheel.position.x, this.wheel.position.y + Math.cos(ang) * this.wheelR - 1.6, Math.sin(ang) * this.wheelR);
    }
    // sea and surf
    this.seaNormal.offset.set(t * 0.004, t * 0.0027);
    this.foam.position.x = SHORE_X - 3 + Math.sin(t * 0.5) * 1.6;
    this.foam.material.opacity = 0.45 + Math.sin(t * 0.5 + 1) * 0.3;
  }
}

/** Minimal geometry merge (position/normal/uv, non-indexed or indexed): avoids another import. */
export function mergeGeos(list) {
  const geos = list.map((g) => (g.index ? g.toNonIndexed() : g));
  let n = 0;
  for (const g of geos) n += g.attributes.position.count;
  const out = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'uv']) {
    if (!geos.every((g) => g.attributes[name])) continue;
    const size = geos[0].attributes[name].itemSize;
    const arr = new Float32Array(n * size);
    let o = 0;
    for (const g of geos) { arr.set(g.attributes[name].array, o); o += g.attributes[name].array.length; }
    out.setAttribute(name, new THREE.BufferAttribute(arr, size));
  }
  return out;
}
