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
// the marina jetty off the beach, north of the pier
export const JETTY = { x0: 318, x1: 374, z0: 36, z1: 40, y: 0.7 };
// Saltgrass Marsh: a lagoon inside block (0, 4) on the west side, ringed with mangroves and reeds
export const MARSH = { x: -240, z: 80, y: 0.02, dock: { x0: -242.5, x1: -237.5, z0: 88, z1: 109, y: 0.57 } };
export const marshR = (a) => 23 + 2.5 * Math.sin(3 * a) + 1.5 * Math.sin(5 * a + 1);
export const inMarsh = (x, z) => {
  const dx = x - MARSH.x, dz = z - MARSH.z;
  return dx * dx + dz * dz < 28 * 28 && Math.hypot(dx, dz) < marshR(Math.atan2(dz, dx));
};
// floating jump ramps out at sea: { x, z, yaw (the run-up direction), len, w, h }
// the high-dive tower at the end of the pier, and the beach volleyball court
export const TOWER = { x0: 477, x1: 480, z0: 16, z1: 20, h: 13.2 };
export const COURT = { x: 326, z: -40 };
// gas stations take the corner lot of these blocks
const STATIONS = [[5, 1], [1, 5]];
export const RAMPS = [
  { x: 430, z: 95, yaw: Math.atan2(60, 50), len: 11, w: 7, h: 2.6 },
  { x: 440, z: -125, yaw: Math.atan2(-80, -70), len: 11, w: 7, h: 2.6 },
  { x: 395, z: 175, yaw: 0, len: 11, w: 7, h: 2.6 },
];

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
  if (i === 0 && j === 4) return 'marsh';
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

const shHashJS = (v) => { const x = Math.sin(v * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };

// ── materials ───────────────────────────────────────────────────────────────────────────────
/**
 * Facades: a MeshStandardMaterial whose fragment stage paints windows from world position.
 * Per-instance aStyle = (column width, floor height, share of windows lit at night, kind) where
 * kind 0 = punched windows, 1 = glass curtain wall, 2 = house, 3 = industrial bands.
 *
 * Every window looks into a room: the view ray is traced into a box behind the glass (interior
 * mapping), so you see back walls, ceilings and side walls shift with parallax as you drive past,
 * and in stereo each eye sees into the room from its own angle. Rooms get their own wall colour,
 * blinds at random heights and, at night, a warm or cool ceiling light. Glass is glossy with a
 * per-pane roughness jitter so reflections ripple from pane to pane; walls get low-frequency
 * colour variation, grime near the street and streaks under sills.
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
float shHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
// filtered band [lo, hi] with edge softness w (cells per pixel): no stair-steps, no sparkle
float shBand(float x, float lo, float hi, float w) { return smoothstep(lo - w, lo + w, x) * (1.0 - smoothstep(hi - w, hi + w, x)); }
float shNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(shHash(i), shHash(i + vec2(1, 0)), f.x), mix(shHash(i + vec2(0, 1)), shHash(i + vec2(1, 1)), f.x), f.y);
}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
{
  vec3 wn = normalize(vWNrm);
  float side = 1.0 - step(0.5, abs(wn.y));
  bool alongZ = abs(wn.x) > abs(wn.z);
  float along = alongZ ? vWPos.z : vWPos.x;
  float colW = vStyle.x, floorH = vStyle.y, litShare = vStyle.z, kind = vStyle.w;
  vec2 cell = vec2(along / colW, (vWPos.y - 0.2) / floorH);
  vec2 f = fract(cell);
  vec2 id = floor(cell);
  // Anti-aliasing: fw = how many window cells one pixel covers. Edges are filtered over that
  // width, and far away (lod -> 1) every per-window detail (lit or dark, blinds, room, glass
  // roughness) fades to its average, so distant towers glow evenly instead of sparkling, and
  // the two eyes, which sample different pixels, see the same thing.
  vec2 fw = fwidth(cell);
  float wx = clamp(fw.x * 0.75, 0.002, 0.25), wy = clamp(fw.y * 0.75, 0.002, 0.25);
  float lod = smoothstep(0.08, 0.35, max(fw.x, fw.y));
  vec4 wr = vec4(0.2, 0.8, 0.28, 0.86);
  if (kind > 0.5 && kind < 1.5) wr = vec4(0.04, 1.0, 0.0, 0.9);
  if (kind > 2.5) wr = vec4(0.1, 0.9, 0.45, 0.7);
  float store = (kind < 1.5 && vWPos.y < floorH * 1.05) ? 1.0 : 0.0;
  if (store > 0.5) wr = vec4(0.06, 0.94, 0.1, 0.85);
  float win = shBand(f.x, wr.x, wr.y, wx) * shBand(f.y, wr.z, wr.w, wy);
  if (kind > 0.5 && kind < 1.5 && store < 0.5) win = smoothstep(0.04 - wx, 0.04 + wx, f.x) * (1.0 - smoothstep(0.9 - wy, 0.9 + wy, f.y));
  float winFrac = (wr.y - wr.x) * (wr.w - wr.z);
  if (kind > 2.5) { win *= step(0.5, fract(id.y * 0.5)); winFrac *= 0.5; }
  win = mix(win, winFrac, lod) * side;
  // mullions: a vertical bar in punched windows, a grid on curtain walls (gone when sub-pixel)
  float mull = 0.0;
  if (kind < 0.5 && store < 0.5) mull = 1.0 - smoothstep(0.012 - wx, 0.012 + wx, abs(f.x - 0.5));
  if (kind > 0.5 && kind < 1.5) mull = max(1.0 - smoothstep(0.008 - wx, 0.008 + wx, abs(f.x - 0.52)), 1.0 - smoothstep(0.012 - wy, 0.012 + wy, abs(f.y - 0.45)));
  win *= 1.0 - mull * (1.0 - lod);

  // ── walls: tone variation, street grime, streaks under sills, darker ledges
  float bigN = shNoise(vWPos.xz * 0.05 + vWPos.y * 0.03);
  float smallN = shNoise(vec2(along * 1.7, vWPos.y * 0.25));
  diffuseColor.rgb *= 0.9 + 0.18 * bigN;
  diffuseColor.rgb *= mix(0.78, 1.0, smoothstep(0.0, 3.5, vWPos.y));
  float streak = side * (1.0 - win) * smoothstep(0.28, 0.0, f.y) * shBand(f.x, wr.x, wr.y, wx) * smallN * (1.0 - lod);
  diffuseColor.rgb *= 1.0 - streak * 0.22;
  float ledge = side * (1.0 - smoothstep(0.05 - wy, 0.05 + wy, f.y)) * step(kind, 1.5) * (1.0 - store) * (1.0 - lod * 0.6);
  diffuseColor.rgb *= 1.0 - ledge * 0.35;
  // a soft shadow line under each lintel: the glass sits back in the wall
  float recess = win * smoothstep(wr.w - 0.06, wr.w, f.y) * (1.0 - lod);
  if (side < 0.5 && wn.y > 0.5) diffuseColor.rgb *= 0.55;
  roughnessFactor = mix(roughnessFactor, roughnessFactor * (0.85 + 0.3 * smallN), 1.0 - win);

  // ── the room behind the glass
  float r = shHash(id + floor(vWPos.xz * 0.013) * 17.0);
  float r2 = shHash(id.yx * 1.31 + floor(vWPos.xz * 0.013) * 5.0);
  vec3 V = normalize(vWPos - cameraPosition);
  vec3 tang = alongZ ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
  float depth = (kind > 0.5 && kind < 1.5) ? 1.6 : 1.1;
  vec3 rd = vec3(dot(V, tang) / colW, V.y / floorH, dot(V, -wn) / (depth * floorH));
  rd.z = max(rd.z, 1e-3);
  vec3 ro = vec3(f.x, f.y, 0.0);
  float tx = (rd.x > 0.0 ? 1.0 - ro.x : -ro.x) / (abs(rd.x) < 1e-4 ? 1e-4 : rd.x);
  float ty = (rd.y > 0.0 ? 1.0 - ro.y : -ro.y) / (abs(rd.y) < 1e-4 ? 1e-4 : rd.y);
  float tz = 1.0 / rd.z;
  float t = min(min(tx, ty), tz);
  vec3 h = ro + rd * t;
  vec3 wallC = mix(vec3(0.82, 0.78, 0.7), vec3(0.62, 0.7, 0.78), step(0.5, r2));
  wallC = mix(wallC, vec3(0.75, 0.62, 0.55), step(0.8, r2));
  vec3 room;
  float onLight = 0.0; // how much this surface sees the ceiling lamp
  if (t == tz) {
    room = wallC * 0.9;
    // furniture: a low dark band and a shelf/picture blob on the back wall
    room *= 1.0 - 0.55 * step(h.y, 0.3) * step(0.15, h.x) * step(h.x, 0.75 + 0.2 * r);
    room *= 1.0 - 0.3 * step(0.5, h.y) * step(h.y, 0.75) * step(0.55, h.x) * step(h.x, 0.8) * step(0.4, r2);
    onLight = 0.8;
  } else if (t == ty) {
    room = rd.y > 0.0 ? vec3(0.92) : mix(vec3(0.35, 0.27, 0.2), vec3(0.3, 0.32, 0.36), step(0.5, r));
    onLight = rd.y > 0.0 ? 1.2 : 0.55;
  } else {
    room = wallC * 0.75;
    onLight = 0.65;
  }
  float fall = 1.0 - 0.45 * h.z; // darker toward the back of the room
  float lit = step(1.0 - litShare, r);
  vec3 lampC = mix(vec3(1.0, 0.74, 0.45), vec3(0.78, 0.88, 1.0), step(0.7, fract(r * 7.3)));
  if (kind > 0.5 && kind < 1.5) lampC = mix(lampC, vec3(0.85, 0.92, 1.0), 0.6); // offices: cooler panels
  float lampK = (0.6 + 0.9 * fract(r * 13.7));
  // a round ceiling lamp
  if (t == ty && rd.y > 0.0) room += lampC * 3.0 * smoothstep(0.22, 0.0, length(h.xz - vec2(0.5, 0.55))) * lit * uNight;
  // blinds hanging inside the glass, lowered to a random height
  float blind = step(1.0 - (0.15 + 0.6 * fract(r2 * 9.1)) * step(0.35, r2), (f.y - wr.z) / (wr.w - wr.z));
  if (kind > 2.5) blind = 0.0;
  vec3 blindC = mix(vec3(0.85, 0.82, 0.74), vec3(0.6, 0.66, 0.72), step(0.6, fract(r * 3.7)));

  vec3 dayIn = room * fall * 0.07;
  vec3 nightIn = room * fall * lampC * onLight * lampK * lit;
  vec3 interior = mix(dayIn, nightIn * 0.85 + room * 0.006, uNight);
  vec3 blindIn = mix(blindC * 0.22, blindC * lampC * lampK * lit * 0.9 + blindC * 0.01, uNight);
  interior = mix(interior, blindIn, blind);
  interior *= 1.0 - recess * 0.5;
  // far away: the average of a wall of rooms, some lit and some dark
  vec3 farLamp = (kind > 0.5 && kind < 1.5) ? vec3(0.85, 0.9, 1.0) : vec3(1.0, 0.8, 0.55);
  vec3 interiorFar = mix(wallC * 0.05, farLamp * 0.55 * litShare + vec3(0.004), uNight);
  if (store > 0.5) interiorFar = mix(vec3(0.03), vec3(1.0, 0.82, 0.6) * 0.5, uNight);
  interior = mix(interior, interiorFar, lod);
  if (kind > 0.5 && kind < 1.5) interior *= mix(0.45, 0.8, uNight); // tinted office glass

  // shopfronts: bright display interiors
  if (store > 0.5) {
    vec3 shopC = mix(vec3(1.0, 0.82, 0.56), vec3(0.9, 0.95, 1.0), step(0.6, r));
    interior = mix(room * fall * 0.2, room * fall * shopC * 1.2 + shopC * 0.15, uNight);
  }

  // glass: dark, glossy, roughness jittered per pane; fresnel trades interior for reflection
  float fres = pow(1.0 - clamp(dot(-V, wn), 0.0, 1.0), 4.0);
  vec3 glass = mix(vec3(0.03, 0.04, 0.05), vec3(0.06, 0.09, 0.12), kind > 0.5 && kind < 1.5 ? 1.0 : 0.0);
  diffuseColor.rgb = mix(diffuseColor.rgb, glass, win);
  roughnessFactor = mix(roughnessFactor, mix(0.03 + 0.09 * fract(r * 31.7), 0.08, lod), win);
  metalnessFactor = mix(metalnessFactor, 0.85, win);
  totalEmissiveRadiance += win * interior * (1.0 - 0.8 * fres);
}`);
  };
  m.customProgramCacheKey = () => 'shores-facade';
  return m;
}

/** Emissive "neon" material whose brightness follows the night uniform (set in City.update). */
function neonMaterial(opts = {}) {
  return new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false, ...opts });
}

/**
 * Wet asphalt: the city just had a shower. Puddles (world-space noise) go mirror-smooth and dark,
 * and the whole surface gets glossier at night, so the low sun and the headlights glint off it.
 */
function wetRoad(mat, uWet) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uWet = uWet;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
varying vec3 vRoadW;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vRoadW = (modelMatrix * instanceMatrix * vec4(position, 1.0)).xyz;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
uniform float uWet;
varying vec3 vRoadW;
float rdHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float rdNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(rdHash(i), rdHash(i + vec2(1, 0)), f.x), mix(rdHash(i + vec2(0, 1)), rdHash(i + vec2(1, 1)), f.x), f.y);
}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
{
  float pn = rdNoise(vRoadW.xz * 0.09) * 0.65 + rdNoise(vRoadW.xz * 0.41) * 0.35;
  float puddle = smoothstep(0.6, 0.68, pn);
  float damp = smoothstep(0.45, 0.6, pn);
  roughnessFactor = mix(roughnessFactor, 0.45, uWet * 0.6);
  roughnessFactor = mix(roughnessFactor, 0.28, damp * uWet);
  roughnessFactor = mix(roughnessFactor, 0.03, puddle * (0.4 + 0.6 * uWet));
  diffuseColor.rgb *= 1.0 - damp * 0.18 * uWet - puddle * 0.5 * (0.5 + 0.5 * uWet);
}`);
  };
  mat.customProgramCacheKey = () => 'shores-wet-road';
  return mat;
}

/**
 * Light streaks on the wet road under bright lights: a quad that lies on the ground, starts under
 * the light and always stretches toward the viewer, the way a street lamp smears across a wet
 * street at night. Additive, faded with distance.
 */
function streakMaterial(color, len, width) {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(color) }, uK: { value: 0 }, uLen: { value: len }, uWidth: { value: width } },
    vertexShader: /* glsl */`
uniform float uLen, uWidth;
varying vec2 vUv;
varying float vFade;
void main() {
  vec3 c = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  vec2 toCam = cameraPosition.xz - c.xz;
  float D = length(toCam);
  vec2 dir = toCam / max(D, 1e-3);
  vec2 perp = vec2(-dir.y, dir.x);
  float len = min(uLen, D * 0.85);
  vec2 xz = c.xz + dir * position.y * len + perp * position.x * uWidth * (0.6 + 0.4 * position.y);
  vUv = vec2(position.x * 2.0, position.y);
  vFade = 1.0 - smoothstep(70.0, 180.0, D);
  gl_Position = projectionMatrix * viewMatrix * vec4(xz.x, c.y, xz.y, 1.0);
}`,
    fragmentShader: /* glsl */`
uniform vec3 uColor;
uniform float uK;
varying vec2 vUv;
varying float vFade;
void main() {
  float a = pow(1.0 - vUv.x * vUv.x, 2.0) * smoothstep(0.0, 0.12, vUv.y) * (1.0 - smoothstep(0.35, 1.0, vUv.y));
  gl_FragColor = vec4(uColor * a * uK * vFade, 1.0);
}`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, side: THREE.DoubleSide,
    // ground decals: pull them toward the camera in depth so they never z-fight the road far away
    polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6,
  });
}

// prop types added with the Tripo models: shown only as models, never as their stand-in boxes
const MODEL_ONLY = /^(busstop|newsstand|foodtruck|icecream|beachbar|hydrant|planter|pier_lamp|pier_shack|raft|buoy|boat_yacht|shrub|lm_\w+)$/;

// Placed props: footprint w × d (front faces +z), height h, stand-in boxes [dx, dy, dz, w, h, d, colour]
// (dz runs toward the front). solid: false for things you walk or swim through; top: share of
// the height that is solid (a lounger or raft is low).
const PROPS = {
  bench: { w: 1.8, d: 0.6, h: 0.88, box: [[0, 0.42, 0, 1.8, 0.08, 0.5, 0xa0703f], [0, 0.5, -0.24, 1.8, 0.4, 0.06, 0xa0703f], [0, 0, 0, 1.6, 0.42, 0.4, 0x24452f]] },
  bin: { w: 0.6, d: 0.6, h: 1.0, box: [[0, 0, 0, 0.55, 0.95, 0.55, 0x24452f]] },
  lounger: { w: 0.7, d: 1.9, h: 0.8, solid: false, box: [[0, 0, 0, 0.7, 0.32, 1.9, 0xf2f0ea], [0, 0.32, -0.7, 0.7, 0.35, 0.45, 0xf2f0ea]] },
  hydrant: { w: 0.4, d: 0.4, h: 0.8, box: [[0, 0, 0, 0.35, 0.8, 0.35, 0xf2c230]] },
  busstop: { w: 4, d: 1.6, h: 2.6, box: [[0, 2.45, 0, 4, 0.12, 1.6, 0xdddddd], [0, 0, -0.72, 4, 2.45, 0.08, 0xcfe8f0], [0, 0, 0, 3.4, 0.45, 0.45, 0x8b5a2b]] },
  newsstand: { w: 2.2, d: 1.8, h: 2.8, box: [[0, 0, 0, 2.2, 2.6, 1.8, 0x2a9d8f]] },
  foodtruck: { w: 6, d: 2.4, h: 3.0, box: [[0, 0.4, 0, 6, 2.6, 2.3, 0xffffff]] },
  icecream: { w: 1.4, d: 0.9, h: 2.2, box: [[0, 0, 0, 1.4, 1.0, 0.8, 0xbff0d8]] },
  beachbar: { w: 5, d: 5, h: 4, box: [[0, 0, 0, 5, 3.2, 5, 0xc8a26a]] },
  shrub: { w: 1.2, d: 1.2, h: 1.1, solid: false, box: [[0, 0, 0, 1.2, 1.0, 1.2, 0x2f7d3a]] },
  planter: { w: 1.6, d: 1.6, h: 1.0, top: 0.8, box: [[0, 0, 0, 1.6, 0.8, 1.6, 0x9a9a9a]] },
  buoy: { w: 0.8, d: 0.8, h: 2.6, solid: false, box: [[0, 0, 0, 0.8, 2.4, 0.8, 0xdd3333]] },
  raft: { w: 3, d: 3, h: 0.9, top: 0.55, box: [[0, 0, 0, 3, 0.5, 3, 0x9b7a52]] },
  boat_yacht: { w: 7, d: 30, h: 11, top: 0.35, box: [[0, 0, 0, 7, 4, 30, 0xf4f4f4], [0, 4, -2, 5, 3, 16, 0xe8e8e8]] },
  pier_shack: { w: 4, d: 4, h: 3.4, box: [[0, 0, 0, 4, 3, 4, 0x9ad9ea]] },
  pier_lamp: { w: 0.3, d: 0.3, h: 4.5, box: [[0, 0, 0, 0.2, 4.2, 0.2, 0x1e4d3a]] },
  lm_lighthouse: { w: 5, d: 5, h: 26, box: [[0, 0, 0, 5, 24, 5, 0xffffff]] },
  lm_pavilion: { w: 16, d: 12, h: 9, box: [[0, 0, 0, 16, 8, 12, 0xf2f0ea]] },
  lm_marinaclub: { w: 18, d: 12, h: 10, box: [[0, 0, 0, 18, 8, 12, 0xffffff]] },
  lm_arcade: { w: 20, d: 14, h: 10, box: [[0, 0, 0, 20, 9, 14, 0x3ec1d3]] },
};

// Tree species by spot (weights; the rest is the coconut palm) and their height next to a palm.
const TREE_MIX = {
  beach: [['seagrape', 0.2], ['palm2', 0.15]],
  promenade: [['palm2', 0.5]],
  street: [['palm2', 0.6]],
  park: [['banyan', 0.35], ['seagrape', 0.2]],
  yard: [['seagrape', 0.35], ['palm2', 0.25]],
};
const TREE_H = { palm2: 1.3, banyan: 1.05, seagrape: 0.5 };

// Stand-alone landmarks: [name, x, z, facing]
// map names for the landmark models (police HQ and the heliport are on the map already)
const LANDMARK_NAMES = {
  lm_lighthouse: 'Beacon Point Lighthouse', lm_pavilion: 'Palmetto Bandshell', lm_marinaclub: 'Shoreline Yacht Club',
  lm_arcade: 'Pier Arcade', lm_grandhotel: 'The Coral Grand', lm_crowntower: 'Crown Tower',
};

const LANDMARK_SPOTS = [
  ['lm_lighthouse', 474, -19, -Math.PI / 2],
  ['lm_marinaclub', 312, 58, Math.PI / 2],
  ['lm_arcade', 440, -15, 0],
];

// Landmark buildings: the Tripo model replaces the one building of `type` with the highest score.
const LANDMARK_BUILDINGS = {
  lm_grandhotel: { type: 'hotel', score: (b) => b.w * b.d * b.h },
  lm_crowntower: { type: 'tower', score: (b) => b.h },
  lm_policehq: { type: 'police', score: () => 1 },
  lm_heliterminal: { type: 'heliport', score: () => 1 },
};

/**
 * A building model's material, with windows that light up at night: texels that read as glass
 * (darker and bluer than the walls) glow warm, and about half the floors are lit, varying with
 * the world position so instances of one model don't all light the same windows.
 */
function nightWindows(src, uNight) {
  const mat = src.clone();
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uNight = uNight;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWorldW;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWorldW = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uNight;\nvarying vec3 vWorldW;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
  {
    vec3 tc = diffuseColor.rgb;
    float lum = dot(tc, vec3(0.299, 0.587, 0.114));
    float glass = smoothstep(0.02, 0.12, tc.b - tc.r) * (1.0 - smoothstep(0.35, 0.6, lum));
    vec3 cell = floor(vec3(vWorldW.x / 3.0, vWorldW.y / 3.3, vWorldW.z / 3.0));
    float h = fract(sin(dot(cell, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
    float lit = step(0.5, h);
    vec3 lamp = mix(vec3(1.0, 0.76, 0.48), vec3(0.8, 0.9, 1.0), step(0.8, h));
    totalEmissiveRadiance += lamp * glass * lit * uNight * 1.6;
  }`);
  };
  mat.customProgramCacheKey = () => 'shores-bldwin';
  return mat;
}

function streakGeometry() {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0], 3));
  g.setIndex([0, 2, 1, 0, 3, 2]);
  return g;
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
    this.uWet = { value: 0.35 };
    this.neons = []; // { mat, base: Color, flicker }
    this.nightFades = []; // { mat, prop, max }
    this.spawns = { parked: [], helis: [], policeCars: [], boats: [] };
    this.fuelStops = []; // { x, z, r, kind: car | heli | boat }
    this.landmarks = [];
    this.lots = []; // building footprints, for the minimap
    this.bld = []; // { x, z, w, d, h, y, color, style }
    this.trim = []; // neon roof trims, instanced
    this.palms = [];
    this.lamps = [];
    this.roofs = []; // pitched roofs for houses
    this.boxes = []; // misc solid props (AC units, containers) { x,y,z,w,h,d,color }
    // procedural props a model asset can stand in for (see useProps): where each copy stands
    this.propSlots = { umbrella: [], lifeguard: [], palm: [], lounger: [], bench: [], bin: [] };

    this.buildGround();
    this.buildRoads();
    for (let i = 0; i < N - 1; i++) for (let j = 0; j < N - 1; j++) this.buildBlock(i, j);
    this.buildEdges();
    this.buildBeach();
    this.buildPier();
    this.buildMarina();
    this.buildRamps();
    this.buildLamps();
    this.buildStreetExtras();
    this.flushBuildings();
    this.flushDetails();
    this.flushProps();
    this.buildSignals();
    this.flushPalms();
    this.buildSea();
    this.buildBounds();
  }

  // ── terrain queries ──────────────────────────────────────────────────────────────────────
  /** Height of the walkable/drivable surface (roads 0, sidewalks a curb up, the beach slopes). */
  groundAt(x, z) {
    if (x >= PIER.x0 && x <= PIER.x1 && Math.abs(z) <= PIER.hw) return PIER.y;
    if (x >= PIER.px0 && x <= PIER.px1 && Math.abs(z) <= PIER.phw) return PIER.y;
    if (x >= JETTY.x0 && x <= JETTY.x1 && z >= JETTY.z0 && z <= JETTY.z1) return JETTY.y;
    if (Math.abs(x - MARSH.x) < 30 && Math.abs(z - MARSH.z) < 30) {
      const D = MARSH.dock;
      if (x >= D.x0 && x <= D.x1 && z >= D.z0 && z <= D.z1) return D.y;
      if (inMarsh(x, z)) return MARSH.y - 1.7;
    }
    if (x > EDGE) return sandY(x);
    if (Math.abs(x) > EDGE || Math.abs(z) > EDGE) return SEA_Y - 3;
    if (onRoad(x, z)) return 0;
    return SLAB_H;
  }

  /**
   * The water surface at (x, z) if there is open water at least `depth` deep there (the sea or
   * the marsh lagoon), else null. Boats float on it and people swim in it.
   */
  waterAt(x, z, depth = 0.3) {
    const gy = this.groundAt(x, z);
    if (Math.abs(x - MARSH.x) < 30 && Math.abs(z - MARSH.z) < 30 && inMarsh(x, z)) return gy < MARSH.y - depth ? MARSH.y : null;
    return gy < SEA_Y - depth ? SEA_Y : null;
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
  collideCircle(x, z, r, y = 0, skipBound = false) {
    const q = this.solids.query(x, z, r + 1, this._c || (this._c = []));
    let px = x, pz = z, nx = 0, nz = 0, depth = 0;
    for (const b of q) {
      if (y >= b.h - 0.05) continue;
      if (skipBound && b.bound) continue;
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
        if (b.bound || b.prop || b.h < y) continue;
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
    const mat = wetRoad(new THREE.MeshStandardMaterial({ map: t, roughness: 0.78, metalness: 0.0 }), this.uWet);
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
    const imat = wetRoad(new THREE.MeshStandardMaterial({ map: it, roughness: 0.78, polygonOffset: true, polygonOffsetFactor: -2 }), this.uWet);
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
        this.addPalm(px, pz, 'park');
      }
      // benches around the pond, facing the water (the box stand-ins are drawn square-on)
      for (let k = 0; k < 8; k++) {
        const a = k / 8 * Math.PI * 2 + 0.2, bx = pond.position.x + Math.sin(a) * 13.6, bz = pond.position.z + Math.cos(a) * 13.6;
        const rot = Math.round((a + Math.PI) / (Math.PI / 2)) * (Math.PI / 2);
        if (this.clearAt(bx, bz, 1.1)) this.addStreetProp('bench', bx, bz, rot);
      }
      this.landmarks.push({ name: 'Palmetto Park', x: (x0 + x1) / 2, z: (z0 + z1) / 2 });
      return;
    }
    if (kind === 'marsh') { this.buildMarsh(x0, z0, x1, z1); return; }
    this.slab(x0, z0, x1, z1, this._walkMat);
    const inX0 = x0 + 4, inX1 = x1 - 4, inZ0 = z0 + 4, inZ1 = z1 - 4;
    const cxB = (x0 + x1) / 2, czB = (z0 + z1) / 2;

    if (kind === 'police') {
      this.btype = 'police';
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
      this.btype = 'heliport';
      this.addBuilding(cxB - 18, czB + 18, 18, 14, 7, new THREE.Color(0xf1ede4), [3.0, 3.5, 0.7, 1]);
      this.addTrim(cxB - 18, czB + 18, 18, 14, 7, 0xff7a3d);
      for (const [hx, hz] of [[cxB + 10, czB - 12], [cxB - 12, czB - 12]]) {
        this.addHelipad(hx, SLAB_H + 0.02, hz, 10);
        this.spawns.helis.push({ x: hx, y: SLAB_H, z: hz, yaw: -Math.PI / 2, police: false });
        this.fuelStops.push({ x: hx, z: hz, r: 9, kind: 'heli', name: 'heliport' });
      }
      this.addBoard('SKYLINE HELI TOURS', '#ffffff', '#e2562c', cxB - 18, 5, czB + 10.95, 0, 16, 2.2);
      this.landmarks.push({ name: 'Heliport', x: cxB, z: czB, icon: 'heli' });
      for (let k = 0; k < 6; k++) this.addPalm(x0 + 3 + k * 12, z1 - 2, 'street');
      return;
    }
    if (kind === 'docks') {
      // the Spray Shack on the road side of block (1, 1): drive in for a respray
      const shack = i === 1 && j === 1 ? { x0: x1 - 18, x1: x1 - 2, z0: czB + 8, z1: czB + 22 } : null;
      if (shack) {
        const sx = (shack.x0 + shack.x1) / 2, sz = (shack.z0 + shack.z1) / 2;
        this.addBuilding(sx, sz, shack.x1 - shack.x0, shack.z1 - shack.z0, 6.5, new THREE.Color(0x3a3f4a), [5, 6.5, 0, 3]);
        this.addTrim(sx, sz, shack.x1 - shack.x0, shack.z1 - shack.z0, 6.5, 0xff3ea5);
        this.addNeonSign('Spray Shack', '#ff3ea5', shack.x1 + 0.1, 5.2, sz, Math.PI / 2, 12);
        const door = new THREE.Mesh(new THREE.PlaneGeometry(7, 4.4), new THREE.MeshStandardMaterial({ color: 0x15161a, roughness: 0.6, emissive: 0xff3ea5, emissiveIntensity: 0.05 }));
        door.position.set(shack.x1 + 0.06, SLAB_H + 2.2, sz); door.rotation.y = Math.PI / 2;
        this.root.add(door);
        this.spray = { x: ROADS[i + 1] - LANE, z: sz, r: 7 };
        this.landmarks.push({ name: 'Spray Shack', x: sx, z: sz, icon: 'spray' });
      }
      const wh = r() < 0.5;
      if (wh) this.addBuilding(inX0 + 14, czB, 26, inZ1 - inZ0, 10 + r() * 4, new THREE.Color().setHSL(0.08, 0.1, 0.55 + r() * 0.15), [6, 5, 0.3, 3]);
      const cols = [0xc0392b, 0x2471a3, 0xd68910, 0x1e8449, 0x7d3c98, 0xa6acaf, 0xba4a00, 0x117a65];
      const sx0 = wh ? inX0 + 30 : inX0 + 2;
      for (let cx = sx0; cx < inX1 - 12; cx += 13.5) {
        for (let cz = inZ0 + 2; cz < inZ1 - 3; cz += 3.2) {
          if (r() < 0.25) continue;
          if (shack && cx + 14 > shack.x0 && cz + 4.5 > shack.z0 && cz - 2 < shack.z1) continue;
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
      for (let k = 0; k < 4; k++) this.addPalm(x0 + 2, z0 + 8 + k * 16, 'street');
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
        this.btype = 'hotel';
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
      for (let pz = z0 + 4; pz < z1 - 2; pz += 11) this.addPalm(x1 - 1.5, pz, 'street');
      return;
    }
    // suburb / midtown lots
    const pastels = [0xf3e3c3, 0xf1c7a8, 0xe8d6b5, 0xcfe3d2, 0xf6e7d7, 0xe5c9c0, 0xd9e4ea, 0xf0d9a8];
    const sub = kind === 'suburb';
    const n = sub ? 3 : 2;
    const lw = (inX1 - inX0) / n, ld = (inZ1 - inZ0) / n;
    const station = STATIONS.some(([si, sj]) => si === i && sj === j);
    for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) {
      const lx = inX0 + lw * (a + 0.5), lz = inZ0 + ld * (b + 0.5);
      if (station && a === 0 && b === 0) { this.addGasStation(lx - 2, lz - 2); continue; }
      const col = new THREE.Color(r.pick(pastels));
      if (sub) {
        const w = lw - 5 - r() * 3, d = ld - 5 - r() * 3, h = 4 + r() * 3.5;
        this.btype = 'house';
        this.addBuilding(lx, lz, w, d, h, col, [3.4, 3.2, 0.5, 2]);
        this.roofs.push({ x: lx, z: lz, w: w + 1, d: d + 1, y: h, h: 1.5 + r() * 1.2, color: r.pick([0xb5553a, 0xa0482f, 0xc56a45, 0x6d6e72]), b: this.bld[this.bld.length - 1] });
        if (r() < 0.6) this.addPalm(lx + lw / 2 - 1.2, lz + ld / 2 - 1.2, 'yard');
        // flowering shrubs by the front corners (no r(): keep the seeded layout)
        for (const sx of [-1, 1]) this.addStreetProp('shrub', lx + sx * (lw / 2 - 1.3), lz - ld / 2 + 1.3, 0);
      } else {
        const w = lw - 3, d = ld - 3, h = 12 + r() * 30;
        this.btype = 'mid';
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
      this.btype = 'tower'; // each tier of a stacked tower gets the same model (same x, z), so set-backs stay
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
    // type: which Tripo building models may stand in for it (useBuildings); set by the caller
    this.bld.push({ x, z, w, d, h, y: y0 + SLAB_H, color, style, type: this.btype || null, base: y0 === 0 });
    this.btype = null;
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
    this.neons.push({ mat, base: new THREE.Color(1, 1, 1), day: 0.55 });
    (this.signs ||= []).push({ x, z, y0: y - width / 8 - 0.3, y1: y + width / 8 + 0.3 });
  }

  addBoard(text, bg, fg, x, y, z, rotY, w, h) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map: T.boardTexture(text, bg, fg), roughness: 0.6, emissive: 0xffffff, emissiveIntensity: 0 }));
    m.material.emissiveMap = m.material.map;
    m.position.set(x, y, z);
    m.rotation.y = rotY;
    this.root.add(m);
    this.nightFades.push({ mat: m.material, prop: 'emissiveIntensity', max: 0.9 });
  }

  /** A tree: a palm, or (when the models load) another species picked for `ctx` (useProps). */
  addPalm(x, z, ctx = 'street') {
    const r = this.r;
    this.palms.push({ x, z, s: 0.8 + r() * 0.55, rot: r() * Math.PI * 2, lean: (r() - 0.5) * 0.25, ctx });
    this.solids.add({ x0: x - 0.3, x1: x + 0.3, z0: z - 0.3, z1: z + 0.3, h: 6, prop: true });
  }

  /** True when nothing solid (a palm, a lamp, a wall) stands within r of (x, z). */
  clearAt(x, z, r, { props = true } = {}) {
    for (const b of this.solids.query(x, z, r + 1, this._ca || (this._ca = []))) {
      if (this.solids.bounds.includes(b) || (!props && b.prop)) continue;
      if (x + r > b.x0 && x - r < b.x1 && z + r > b.z0 && z - r < b.z1) return false;
    }
    return true;
  }

  /**
   * A placed prop (PROPS below: benches, bins, loungers, street furniture, trees, buoys, rafts,
   * stand-alone landmarks). rot turns its front (+z) to face a direction. The built-in look is a
   * few boxes (axis-aligned: rot is a multiple of π/2, or the boxes are square-ish), swapped for
   * the Tripo model by useProps when it loads, scaled to the prop's height. y defaults to the
   * ground there; `solid` adds a collision box of the prop's footprint.
   */
  addStreetProp(name, x, z, rot, { solid, y } = {}) {
    const P = PROPS[name];
    y ??= this.groundAt(x, z);
    const across = Math.abs(Math.sin(rot)) > 0.7; // front faces ±x: swap the boxes' w and d
    const parts = P.box.map(([dx, dy, dz, w, h, d, color]) => across
      ? { x: x + dz * Math.sin(rot), y: y + dy, z: z + dx, w: d, h, d: w, color, kind: 'pole' }
      : { x: x + dx, y: y + dy, z: z + dz * Math.cos(rot), w, h, d, color, kind: 'pole' });
    this.boxes.push(...parts);
    (this.propSlots[name] ??= []).push({ x, y, z, rot, h: P.h, parts });
    if (solid ?? P.solid !== false) {
      const hw = (across ? P.d : P.w) / 2, hd = (across ? P.w : P.d) / 2;
      const sb = { x0: x - hw, x1: x + hw, z0: z - hd, z1: z + hd, h: y + P.h * (P.top ?? 1), y0: P.y0 != null ? y + P.y0 : undefined, prop: true };
      this.solids.add(sb);
      this.propSlots[name][this.propSlots[name].length - 1].solid = sb;
    }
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
      this.addPalm(p, EDGE - 4, 'promenade'); this.addPalm(p, -EDGE + 4, 'promenade'); this.addPalm(-EDGE + 4, p, 'promenade');
      this.addPalm(o + 5, p + 9, 'street');
    }
    // ice-cream carts on the promenades
    for (const [x, z, rot] of [[-150, EDGE - 6, 0], [60, EDGE - 6, 0], [-60, -EDGE + 6, Math.PI], [150, -EDGE + 6, Math.PI], [-EDGE + 6, 100, -Math.PI / 2]]) {
      if (this.clearAt(x, z, 1)) this.addStreetProp('icecream', x, z, rot);
    }
    // benches between the palms, facing the sea, with a litter bin beside every other one
    for (let p = -261; p <= 261; p += 18) {
      const bin = ((p + 261) / 18) % 2 === 0;
      for (const [x, z, rot, bx, bz] of [[p, EDGE - 3, 0, 1.7, 0], [p, -EDGE + 3, Math.PI, 1.7, 0], [-EDGE + 3, p, -Math.PI / 2, 0, 1.7]]) {
        if (!this.clearAt(x, z, 1.2)) continue;
        this.addStreetProp('bench', x, z, rot);
        if (bin && this.clearAt(x + bx, z + bz, 0.4)) this.addStreetProp('bin', x + bx, z + bz, rot);
      }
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
    for (let k = 0; k < 46; k++) this.addPalm(EDGE + 3 + r() * 14, -285 + r() * 570, 'beach');
    // beach bars and food: tiki bars on the sand, a food truck and ice-cream carts by the promenade
    const bars = [[EDGE + 17, -150], [EDGE + 17, 40], [EDGE + 17, 175]];
    for (const [x, z] of bars) this.addStreetProp('beachbar', x, z, Math.PI / 2);
    for (const z of [-60, 120, 240]) if (this.clearAt(EDGE + 7, z, 3.2)) this.addStreetProp('foodtruck', EDGE + 7, z, -Math.PI / 2);
    for (const z of [-235, -110, 70, 205]) if (this.clearAt(EDGE + 9, z, 1)) this.addStreetProp('icecream', EDGE + 9, z, -Math.PI / 2);
    const umb = [0xff5a5f, 0x3ec1d3, 0xffd166, 0xffffff, 0x06d6a0];
    for (let k = 0; k < 60; k++) {
      const x = EDGE + 12 + r() * 14, z = -280 + r() * 560;
      const col = r.pick(umb);
      // keep the pier approach, the volleyball court and the beach bars clear
      if (Math.abs(z) < 12 || (Math.abs(x - COURT.x) < 10.5 && Math.abs(z - COURT.z) < 7)) continue;
      if (bars.some(([bx, bz]) => Math.abs(x - bx) < 5.5 && Math.abs(z - bz) < 5.5)) continue;
      const parts = [
        { x, y: this.groundAt(x, z), z, w: 0.08, h: 2.3, d: 0.08, color: 0xeeeeee, kind: 'pole' },
        { x, y: this.groundAt(x, z) + 2.2, z, w: 2.6, h: 0.25, d: 2.6, color: col, kind: 'umbrella' },
      ];
      this.boxes.push(...parts);
      this.propSlots.umbrella.push({ x, y: this.groundAt(x, z), z, rot: (x * 12.99 + z * 78.23) % (Math.PI * 2), h: 2.45, tint: col, parts }); // no r(): keep the seeded layout
      // a pair of loungers in its shade, feet to the sea (no r() here either)
      if (((x * 7.31 + z * 3.17) % 1 + 1) % 1 < 0.75) {
        for (const dz of [-0.75, 0.75]) this.addStreetProp('lounger', x + 0.4, z + dz, Math.PI / 2, { solid: false });
      }
    }
    // lifeguard towers
    for (const z of [-200, -80, 90, 210]) {
      const x = EDGE + 20, y = this.groundAt(x, z);
      const parts = [
        { x, y: y + 2.2, z, w: 3, h: 2.4, d: 3, color: 0xff6f91, kind: 'hut' },
        { x, y, z, w: 0.3, h: 2.2, d: 0.3, color: 0xffffff, kind: 'pole' },
      ];
      this.boxes.push(...parts);
      // faces the sea (+x)
      this.propSlots.lifeguard.push({ x, y, z, rot: Math.PI / 2, h: 4.8, parts });
      this.solids.add({ x0: x - 1.5, x1: x + 1.5, z0: z - 1.5, z1: z + 1.5, h: y + 4.6, y0: y + 2.2 });
    }
    // swim rafts off the beach and marker buoys further out (no r(): keep the seeded layout)
    for (const z of [-205, -95, 105, 215]) this.addStreetProp('raft', SHORE_X + 16, z, 0, { y: SEA_Y - 0.25 });
    for (let k = 0; k < 18; k++) {
      const x = SHORE_X + 70 + ((k * 61) % 230), z = -300 + ((k * 137) % 600);
      if (Math.abs(z) < 40 && x < 500) continue; // not across the pier
      this.addStreetProp('buoy', x, z, 0, { y: SEA_Y - 0.7 });
    }
    // moored yachts offshore
    for (const [x, z, rot] of [[590, 140, 0.4], [560, -230, -0.9]]) this.addStreetProp('boat_yacht', x, z, rot, { y: SEA_Y - 1.4 });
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
    this.pierParts = { deck, piles, rails: [] };
    // railings
    const rail = new THREE.MeshStandardMaterial({ color: 0xf5f2ea, roughness: 0.5 });
    for (const s of [-1, 1]) {
      const rm = new THREE.Mesh(new THREE.BoxGeometry(P.x1 - P.x0 - 34, 1, 0.12), rail);
      rm.position.set((P.x0 + P.x1 + 34) / 2, P.y + 0.5, s * P.hw);
      this.root.add(rm);
      this.pierParts.rails.push(rm);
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
    this.buildDiveTower();
  }

  /** A 12 m dive tower at the pier's end: climb it like any wall, then run off the board. */
  buildDiveTower() {
    const T0 = TOWER, P = PIER;
    const white = new THREE.MeshStandardMaterial({ color: 0xf4f2ec, roughness: 0.5 });
    const blue = new THREE.MeshStandardMaterial({ color: 0x1f8ad0, roughness: 0.5 });
    const cx = (T0.x0 + T0.x1) / 2, cz = (T0.z0 + T0.z1) / 2, H = T0.h - P.y;
    const add = (geo, m, x, y, z) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = o.receiveShadow = true; this.root.add(o); return o; };
    for (const sx of [T0.x0 + 0.2, T0.x1 - 0.2]) for (const sz of [T0.z0 + 0.2, T0.z1 - 0.2]) add(new THREE.BoxGeometry(0.3, H, 0.3), white, sx, P.y + H / 2, sz);
    add(new THREE.BoxGeometry(T0.x1 - T0.x0 + 0.4, 0.3, T0.z1 - T0.z0 + 0.4), blue, cx, T0.h - 0.15, cz);
    // a ladder face (where it looks climbable), cross braces, and the board over the water
    for (let y = P.y + 0.6; y < T0.h - 0.4; y += 0.5) add(new THREE.BoxGeometry(0.06, 0.06, 1.2), white, T0.x0 - 0.05, y, cz);
    for (let k = 0; k < 4; k++) add(new THREE.BoxGeometry(0.12, 0.12, T0.z1 - T0.z0).rotateX(k % 2 ? 0.9 : -0.9), white, T0.x1 - 0.2, P.y + 1.6 + k * 2.9, cz);
    add(new THREE.BoxGeometry(2.8, 0.12, 0.7), blue, T0.x1 + 1.3, T0.h - 0.05, cz);
    this.addBoard('HIGH DIVE', '#1f8ad0', '#ffffff', T0.x0 - 0.1, P.y + 4.5, cz, -Math.PI / 2, 3.6, 0.9);
    this.solids.add({ x0: T0.x0, x1: T0.x1, z0: T0.z0, z1: T0.z1, h: T0.h });
  }

  /** A Sunfuel gas station: a lit canopy you can drive under, two pump islands, a price board. */
  addGasStation(x, z) {
    const white = new THREE.MeshStandardMaterial({ color: 0xf2f0ea, roughness: 0.5 });
    const add = (geo, m, px, py, pz) => { const o = new THREE.Mesh(geo, m); o.position.set(px, py, pz); o.castShadow = o.receiveShadow = true; this.root.add(o); return o; };
    const W = 16, D = 11, Y = 5.2;
    add(new THREE.BoxGeometry(W, 0.6, D), white, x, SLAB_H + Y, z);
    // the fascia: a glowing orange band, and a lit underside after dark
    const fascia = new THREE.MeshBasicMaterial({ color: 0xff7a1a, toneMapped: false });
    add(new THREE.BoxGeometry(W + 0.1, 0.25, D + 0.1), fascia, x, SLAB_H + Y + 0.05, z);
    this.neons.push({ mat: fascia, base: new THREE.Color(0xff7a1a), day: 0.7 });
    const under = new THREE.MeshBasicMaterial({ color: 0xfff1d8, toneMapped: false });
    add(new THREE.PlaneGeometry(W - 1, D - 1).rotateX(Math.PI / 2), under, x, SLAB_H + Y - 0.31, z);
    this.neons.push({ mat: under, base: new THREE.Color(0xfff1d8), day: 0.15 });
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      add(new THREE.BoxGeometry(0.4, Y, 0.4), white, x + sx * (W / 2 - 1.2), SLAB_H + Y / 2, z + sz * (D / 2 - 1));
      this.solids.add({ x0: x + sx * (W / 2 - 1.2) - 0.25, x1: x + sx * (W / 2 - 1.2) + 0.25, z0: z + sz * (D / 2 - 1) - 0.25, z1: z + sz * (D / 2 - 1) + 0.25, h: SLAB_H + Y, prop: true });
    }
    this.solids.add({ x0: x - W / 2, x1: x + W / 2, z0: z - D / 2, z1: z + D / 2, h: SLAB_H + Y + 0.3, y0: SLAB_H + Y - 0.3 });
    // pump islands
    for (const pz of [-2.2, 2.2]) {
      add(new THREE.BoxGeometry(5, 0.2, 1.2), new THREE.MeshStandardMaterial({ color: 0x8d8a83, roughness: 0.9 }), x, SLAB_H + 0.1, z + pz);
      for (const px of [-1.4, 1.4]) {
        add(new THREE.BoxGeometry(0.7, 1.6, 0.5), new THREE.MeshStandardMaterial({ color: 0xff7a1a, roughness: 0.5 }), x + px, SLAB_H + 1, z + pz);
        add(new THREE.BoxGeometry(0.5, 0.3, 0.52), new THREE.MeshBasicMaterial({ color: 0x9fe8ff, toneMapped: false }), x + px, SLAB_H + 1.35, z + pz);
      }
      this.solids.add({ x0: x - 2.5, x1: x + 2.5, z0: z + pz - 0.6, z1: z + pz + 0.6, h: SLAB_H + 1.8, prop: true });
    }
    this.addBoard('SUNFUEL  3.49', '#ff7a1a', '#ffffff', x - W / 2 - 2, SLAB_H + 6.5, z - D / 2 - 2.5, Math.PI / 4, 4.5, 1.6);
    this.boxes.push({ x: x - W / 2 - 2, y: SLAB_H, z: z - D / 2 - 2.5, w: 0.3, h: 5.7, d: 0.3, color: 0xdddddd, kind: 'pole' });
    this.fuelStops.push({ x, z, r: 9, kind: 'car', name: 'Sunfuel' });
    this.landmarks.push({ name: 'Sunfuel', x, z, icon: 'fuel' });
  }

  // ── water features ─────────────────────────────────────────────────────────────────────
  /** A wooden jetty with boats moored along it, off the beach north of the pier. */
  buildMarina() {
    const J = JETTY;
    const wood = new THREE.MeshStandardMaterial({ color: 0xa27f58, roughness: 0.85 });
    const deck = new THREE.Mesh(new THREE.BoxGeometry(J.x1 - J.x0, 0.35, J.z1 - J.z0), wood);
    deck.position.set((J.x0 + J.x1) / 2, J.y - 0.175, (J.z0 + J.z1) / 2);
    deck.castShadow = deck.receiveShadow = true;
    this.root.add(deck);
    const piles = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.22, 0.22, 4.4, 6), new THREE.MeshStandardMaterial({ color: 0x5b4a3a, roughness: 1 }), 40);
    const m = new THREE.Matrix4();
    let k = 0;
    for (let x = J.x0 + 6; x <= J.x1; x += 7) for (const z of [J.z0 + 0.2, J.z1 - 0.2]) { m.makeTranslation(x, J.y - 1.2, z); piles.setMatrixAt(k++, m); }
    piles.count = k;
    this.root.add(piles);
    // bollards with a white band
    for (let x = J.x0 + 26; x <= J.x1 - 2; x += 10) for (const z of [J.z0 + 0.3, J.z1 - 0.3]) this.boxes.push({ x, y: J.y, z, w: 0.3, h: 0.5, d: 0.3, color: 0xf2f0ea, kind: 'pole' });
    this.addBoard('SHORELINE MARINA · BOATS & JET SKIS', '#0b4f6c', '#ffffff', J.x0 + 6, J.y + 2.6, J.z1 + 0.05, 0, 12, 1.4);
    this.boxes.push({ x: J.x0 + 6, y: J.y, z: J.z1, w: 0.2, h: 3.3, d: 0.2, color: 0xffffff, kind: 'pole' });
    for (const [type, x, z, yaw] of [
      ['speedboat', 344, J.z1 + 2.1, Math.PI / 2], ['speedboat', 354, J.z1 + 2.1, Math.PI / 2], ['speedboat', 364, J.z1 + 2.1, Math.PI / 2],
      ['jetski', 346, J.z0 - 1.3, Math.PI / 2], ['jetski', 352, J.z0 - 1.3, Math.PI / 2], ['jetski', 358, J.z0 - 1.3, Math.PI / 2],
    ]) this.spawns.boats.push({ type, x, z, yaw });
    this.landmarks.push({ name: 'Shoreline Marina', x: (J.x0 + J.x1) / 2 + 10, z: J.z1, icon: 'boat' });
    this.fuelStops.push({ x: 356, z: 38, r: 14, kind: 'boat', name: 'marina' });
  }

  /** Inflatable jump ramps floating off the beach: hit one at speed for big air. */
  buildRamps() {
    const shape = new THREE.Shape([new THREE.Vector2(0, 0), new THREE.Vector2(1, 0), new THREE.Vector2(1, 1)]);
    const geo = new THREE.ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false }).translate(0, 0, -0.5);
    geo.rotateY(-Math.PI / 2); // profile x → +z (along the run), extrusion → x (across)
    const mat = new THREE.MeshStandardMaterial({ color: 0xff7a1a, roughness: 0.55 });
    const white = new THREE.MeshStandardMaterial({ color: 0xf6f4ee, roughness: 0.5 });
    for (const R of RAMPS) {
      const g = new THREE.Group();
      const body = new THREE.Mesh(geo, mat);
      body.scale.set(R.w, R.h + 0.5, R.len);
      body.position.set(0, -0.5, -R.len / 2);
      // white side tubes
      for (const s of [-1, 1]) {
        const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, Math.hypot(R.len, R.h) + 0.6, 12).rotateX(Math.PI / 2 - Math.atan2(R.h, R.len)), white);
        tube.position.set(s * (R.w / 2 + 0.3), R.h / 2 - 0.1, 0);
        g.add(tube);
      }
      g.add(body);
      g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
      g.position.set(R.x, SEA_Y, R.z);
      g.rotation.y = R.yaw;
      this.root.add(g);
      R.mesh = g;
    }
  }

  /**
   * Saltgrass Marsh: a lagoon in a ring of mud banks, mangroves and reeds, with a boardwalk dock
   * where the fan-boats are moored. Its water sits just above street level (MARSH.y), so the
   * island's ground plane never shows through.
   */
  buildMarsh(x0, z0, x1, z1) {
    const r = this.r;
    const W = x1 - x0;
    // a sidewalk ring where the pedestrians walk, grass and mud inside it
    for (const [a, b, c, d] of [[x0, z0, x1, z0 + 4], [x0, z1 - 4, x1, z1], [x0, z0 + 4, x0 + 4, z1 - 4], [x1 - 4, z0 + 4, x1, z1 - 4]]) this.slab(a, b, c, d, this._walkMat);
    const pond = [];
    for (let k = 0; k < 72; k++) {
      const a = (k / 72) * Math.PI * 2, R = marshR(a);
      pond.push(new THREE.Vector2(MARSH.x + Math.cos(a) * R, -(MARSH.z + Math.sin(a) * R)));
    }
    const outer = new THREE.Shape([new THREE.Vector2(x0 + 4, -(z0 + 4)), new THREE.Vector2(x1 - 4, -(z0 + 4)), new THREE.Vector2(x1 - 4, -(z1 - 4)), new THREE.Vector2(x0 + 4, -(z1 - 4))]);
    outer.holes.push(new THREE.Path(pond));
    const gt = T.grassTexture(); gt.repeat.set(0.12, 0.12);
    const bank = new THREE.Mesh(new THREE.ExtrudeGeometry(outer, { depth: SLAB_H, bevelEnabled: false }).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ map: gt, color: 0x9a9a70, roughness: 1 }));
    bank.receiveShadow = true;
    this.root.add(bank);
    // the lagoon: dark tea-coloured water with the sea's moving normals
    const nt = T.waterNormalTexture(); nt.repeat.set(0.15, 0.15);
    this.marshNormal = nt;
    const water = new THREE.Mesh(new THREE.ShapeGeometry(new THREE.Shape(pond)).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0x24402f, roughness: 0.06, metalness: 0.2, normalMap: nt, normalScale: new THREE.Vector2(0.35, 0.35) }));
    water.position.y = MARSH.y;
    water.receiveShadow = true;
    this.root.add(water);
    // mud fringe: a darker ring just inside the bank
    const fringe = [];
    for (let k = 0; k < 72; k++) { const a = (k / 72) * Math.PI * 2, R = marshR(a) - 1.6; fringe.push(new THREE.Vector2(MARSH.x + Math.cos(a) * R, -(MARSH.z + Math.sin(a) * R))); }
    const ring = new THREE.Shape(pond); ring.holes.push(new THREE.Path(fringe.slice().reverse()));
    const mud = new THREE.Mesh(new THREE.ShapeGeometry(ring).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x3b3322, roughness: 0.4, transparent: true, opacity: 0.75, depthWrite: false }));
    mud.position.y = MARSH.y + 0.01;
    this.root.add(mud);
    // boardwalk dock
    const D = MARSH.dock;
    const wood = new THREE.MeshStandardMaterial({ color: 0x8a6a48, roughness: 0.9 });
    const deck = new THREE.Mesh(new THREE.BoxGeometry(D.x1 - D.x0, 0.25, D.z1 - D.z0), wood);
    deck.position.set((D.x0 + D.x1) / 2, D.y - 0.125, (D.z0 + D.z1) / 2);
    deck.castShadow = deck.receiveShadow = true;
    this.root.add(deck);
    for (let z = D.z0 + 1; z < D.z1; z += 4) for (const x of [D.x0 + 0.2, D.x1 - 0.2]) this.boxes.push({ x, y: MARSH.y - 1, z, w: 0.25, h: D.y + 1.6, d: 0.25, color: 0x5b4a3a, kind: 'pole' });
    this.addBoard('SALTGRASS MARSH · FAN-BOAT RIDES', '#2f4a2a', '#f3e9c6', (D.x0 + D.x1) / 2, D.y + 2.5, D.z1 - 0.3, Math.PI, 11, 1.4);
    this.spawns.boats.push({ type: 'fanboat', x: D.x0 - 2.6, z: 92, yaw: Math.PI }, { type: 'fanboat', x: D.x1 + 2.6, z: 92, yaw: Math.PI });
    // mangroves on the banks and standing in the shallows, reeds in clumps along the edge
    this.mangroves = [];
    for (let k = 0; k < 26; k++) {
      const a = r() * Math.PI * 2, R = marshR(a) + (r() < 0.45 ? -2 - r() * 3 : 1 + r() * 4);
      const x = MARSH.x + Math.cos(a) * R, z = MARSH.z + Math.sin(a) * R;
      if (x > D.x0 - 4 && x < D.x1 + 4 && z > D.z0 - 4) continue;
      const s = 0.8 + r() * 0.7;
      this.mangroves.push({ x, z, s, rot: r() * 6.28 });
      this.solids.add({ x0: x - 0.6 * s, x1: x + 0.6 * s, z0: z - 0.6 * s, z1: z + 0.6 * s, h: 5 * s, prop: true });
    }
    this.reeds = [];
    for (let c = 0; c < 40; c++) {
      const a = r() * Math.PI * 2, R = marshR(a) + (r() - 0.6) * 3;
      for (let k = 0; k < 9; k++) this.reeds.push({ x: MARSH.x + Math.cos(a) * R + (r() - 0.5) * 2.2, z: MARSH.z + Math.sin(a) * R + (r() - 0.5) * 2.2, h: 1 + r() * 1.3, lean: (r() - 0.5) * 0.3, rot: r() * 6.28 });
    }
    this.buildMarshPlants();
    for (let k = 0; k < 6; k++) this.addPalm(x0 + 6 + r() * (W - 12), z0 + 2, 'yard');
    this.landmarks.push({ name: 'Saltgrass Marsh', x: MARSH.x, z: MARSH.z, icon: 'marsh' });
    this.fuelStops.push({ x: (D.x0 + D.x1) / 2, z: 96, r: 9, kind: 'boat', name: 'marsh dock' });
  }

  buildMarshPlants() {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3(), e = new THREE.Euler();
    // a mangrove: a short trunk on arching prop roots, under a wide, low canopy
    const roots = [];
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2;
      roots.push(new THREE.CylinderGeometry(0.05, 0.09, 1.9, 5).rotateZ(0.55).translate(0.55, 0.6, 0).rotateY(a));
    }
    roots.push(new THREE.CylinderGeometry(0.13, 0.2, 2.4, 7).translate(0, 2.2, 0));
    const trunkG = mergeGeos(roots);
    trunkG.computeVertexNormals();
    const canopyG = mergeGeos([
      new THREE.IcosahedronGeometry(1.8, 1).scale(1.3, 0.6, 1.2).translate(0, 3.8, 0),
      new THREE.IcosahedronGeometry(1.3, 1).scale(1.2, 0.65, 1.1).translate(0.9, 4.3, 0.5),
      new THREE.IcosahedronGeometry(1.2, 1).scale(1.1, 0.6, 1.2).translate(-0.8, 4.2, -0.6),
    ]);
    canopyG.computeVertexNormals();
    const n = this.mangroves.length;
    const trunks = new THREE.InstancedMesh(trunkG, new THREE.MeshStandardMaterial({ color: 0x5a4632, roughness: 1 }), n);
    const leaves = new THREE.InstancedMesh(canopyG, new THREE.MeshStandardMaterial({ color: 0x2f5a2a, roughness: 0.9, flatShading: true }), n);
    this.mangroves.forEach((t, i) => {
      const base = inMarsh(t.x, t.z) ? MARSH.y - 0.3 : SLAB_H;
      m.compose(p.set(t.x, base, t.z), q.setFromEuler(e.set(0, t.rot, 0)), sc.setScalar(t.s));
      trunks.setMatrixAt(i, m); leaves.setMatrixAt(i, m);
    });
    trunks.castShadow = leaves.castShadow = true;
    this.root.add(trunks, leaves);
    const reedG = new THREE.ConeGeometry(0.035, 1, 4).translate(0, 0.5, 0);
    const reeds = new THREE.InstancedMesh(reedG, new THREE.MeshStandardMaterial({ color: 0x7d8a45, roughness: 0.9 }), this.reeds.length);
    this.reeds.forEach((r, i) => {
      const base = inMarsh(r.x, r.z) ? MARSH.y - 0.1 : SLAB_H;
      m.compose(p.set(r.x, base, r.z), q.setFromEuler(e.set(r.lean, r.rot, r.lean * 0.5)), sc.set(1, r.h, 1));
      reeds.setMatrixAt(i, m);
    });
    this.root.add(reeds);
  }

  /**
   * Bus stops on the main avenues, newsstands on downtown corners, and the stand-alone landmark
   * models (a lighthouse, a park bandshell, a marina clubhouse, a boardwalk arcade) with their
   * box stand-ins. Spots are checked against everything solid already placed.
   */
  buildStreetExtras() {
    for (const rd of [ROADS[2], ROADS[5]]) {
      for (const p of [-180, -20, 140]) {
        for (const s of [-1, 1]) {
          const x = rd + s * 10.2, z = p;
          if (this.clearAt(x, z, 2.2)) this.addStreetProp('busstop', x, z, Math.atan2(-s, 0));
        }
      }
    }
    for (const a of [-120, -40, 40, 120]) for (const b of [-120, -40, 40, 120]) {
      const x = a + 10.5, z = b + 10.5;
      if (this.clearAt(x, z, 1.4)) this.addStreetProp('newsstand', x, z, 0);
    }
    // the pier: lamp posts along both rails, snack shacks on the platform
    for (let x = PIER.x0 + 40; x < PIER.x1; x += 14) for (const s of [-1, 1]) this.addStreetProp('pier_lamp', x, s * (PIER.hw - 0.5), 0, { y: PIER.y });
    for (const [x, z] of [[426, 18], [426, -21]]) if (this.clearAt(x, z, 2.2)) this.addStreetProp('pier_shack', x, z, Math.PI / 2, { y: PIER.y });
    for (const [name, x, z, rot] of LANDMARK_SPOTS) {
      // a landmark clears the trees off its own spot (their small solids end up inside its own)
      const R = Math.max(PROPS[name].w, PROPS[name].d) / 2 + 1;
      if (!this.clearAt(x, z, R - 1, { props: false })) { console.warn('[shores] no room for', name, 'at', x, z); continue; }
      this.palms = this.palms.filter((t) => Math.abs(t.x - x) > R || Math.abs(t.z - z) > R);
      for (const k of ['umbrella', 'lounger', 'shrub']) {
        const gone = this.propSlots[k].filter((t) => Math.abs(t.x - x) < R && Math.abs(t.z - z) < R);
        if (!gone.length) continue;
        const parts = new Set(gone.flatMap((t) => t.parts));
        this.boxes = this.boxes.filter((b) => !parts.has(b));
        this.propSlots[k] = this.propSlots[k].filter((t) => !gone.includes(t));
      }
      this.addStreetProp(name, x, z, rot);
    }
  }

  buildLamps() {
    for (const r of ROADS) {
      for (let p = -EDGE + 20; p < EDGE - 10; p += 40) {
        if (ROADS.some((q) => Math.abs(q - p) < 12)) continue;
        for (const s of [-1, 1]) {
          this.lamps.push({ x: r + s * 8.3, z: p, ax: -s, az: 0 }); // along a road running in z
          this.lamps.push({ x: p, z: r + s * 8.3, ax: 0, az: -s }); // along a road running in x
          // a litter bin a step along from every other lamp, facing the road
          if ((Math.round(p / 40) + s) % 2 === 0) {
            this.addStreetProp('bin', r + s * 8.6, p + 1.6, Math.atan2(-s, 0));
            this.addStreetProp('bin', p + 1.6, r + s * 8.6, Math.atan2(0, -s));
          } else if ((Math.round(p / 40) + Math.round(r / 80)) % 2 === 0) {
            this.addStreetProp('hydrant', r + s * 8.0, p - 2.2, Math.atan2(-s, 0));
            this.addStreetProp('hydrant', p - 2.2, r + s * 8.0, Math.atan2(0, -s));
          }
          // downtown: planters along the sidewalks
          if (Math.abs(r) <= 120 && Math.abs(p) <= 120) {
            this.addStreetProp('planter', r + s * 9.2, p + 9, 0);
            this.addStreetProp('planter', p + 9, r + s * 9.2, 0);
          }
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
        if (r.b) r.b.roof = [rm, i];
      });
      rm.castShadow = true;
      this.root.add(rm);
    }
  }

  /**
   * Architectural detail on the facade boxes, all instanced: a cornice and parapet on every roof,
   * a ledge at each floor line, wrap-around condo balconies with glass rails, striped shop awnings,
   * corner fins on glass towers and water tanks on older roofs. Placement uses a hash of the
   * building position, not this.r, so the city's random sequence (and every spawn) stays the same.
   */
  flushDetails() {
    const hash = (x, z, k) => { const v = Math.sin(x * 12.9898 + z * 78.233 + k * 37.719) * 43758.5453; return v - Math.floor(v); };
    const lite = this.quality === 'low';
    const solid = [], glass = [], awn = [], tanks = [];
    let owner = null; // the building the next details belong to, so useBuildings can hide them
    const box = (list, x, y, z, w, h, d, col, ry = 0, rx = 0) => list.push({ x, y, z, w, h, d, col, ry, rx, b: owner });
    // the top tier of a stacked tower is the one with nothing above it
    const top = new Map();
    for (const b of this.bld) { const k = `${b.x.toFixed(1)},${b.z.toFixed(1)}`; top.set(k, Math.max(top.get(k) ?? -1, b.y)); }
    const trimW = new THREE.Color(0xf6f2ea);
    for (const b of this.bld) {
      owner = b;
      const [, floorH, , kind] = b.style;
      const y0 = b.y, yt = b.y + b.h;
      const isTop = top.get(`${b.x.toFixed(1)},${b.z.toFixed(1)}`) === b.y;
      const tint = b.color.clone().lerp(trimW, 0.45);
      const dark = b.color.clone().multiplyScalar(0.55);
      if (kind === 2) continue; // houses have pitched roofs
      if (kind === 1) {
        // glass: dark metal cap and four corner fins
        box(solid, b.x, yt + 0.1, b.z, b.w + 0.3, 0.4, b.d + 0.3, dark);
        for (const sx of [-1, 1]) for (const sz of [-1, 1]) box(solid, b.x + sx * b.w / 2, y0 + b.h / 2, b.z + sz * b.d / 2, 0.45, b.h, 0.45, dark);
        continue;
      }
      // cornice and parapet
      box(solid, b.x, yt, b.z, b.w + 0.5, 0.3, b.d + 0.5, tint);
      if (isTop) box(solid, b.x, yt + 0.35, b.z, b.w + 0.1, 0.4, b.d + 0.1, tint);
      if (kind === 3) continue; // warehouses: just the parapet
      // ledges on the floor lines
      const floors = Math.floor((b.h - 0.6) / floorH);
      const sign = (this.signs || []).find((g) => Math.abs(g.x - b.x) < b.w / 2 + 1 && Math.abs(g.z - b.z) < b.d / 2 + 1);
      for (let f = 1; f <= floors; f++) if (!sign || Math.abs(y0 + 0.2 + f * floorH - (sign.y0 + sign.y1) / 2) > (sign.y1 - sign.y0) / 2) box(solid, b.x, y0 + 0.2 + f * floorH, b.z, b.w + 0.24, 0.16, b.d + 0.24, tint);
      // storefronts at street level: striped awnings, a few segments per side
      if (y0 < 1 && !lite) {
        for (const [nx, nz, len] of [[1, 0, b.d], [-1, 0, b.d], [0, 1, b.w], [0, -1, b.w]]) {
          if (hash(b.x + nx, b.z + nz, 3) < 0.35 || len < 6) continue;
          const n = Math.max(1, Math.round(len / 7)), seg = len / n;
          const hue = hash(b.x, b.z + nx + nz * 2, 4);
          for (let i = 0; i < n; i++) {
            const along = -len / 2 + seg * (i + 0.5);
            const fx = b.x + nx * (b.w / 2 + 0.62) + (nz ? along : 0);
            const fz = b.z + nz * (b.d / 2 + 0.62) + (nx ? along : 0);
            const col = new THREE.Color().setHSL((hue + (i % 2) * 0.04) % 1, 0.65, 0.5);
            box(awn, fx, y0 + 0.2 + floorH * 0.86, fz, seg - 0.9, 0.08, 1.35, col, Math.atan2(nx, nz), 0.32);
          }
        }
      }
      // condo balconies: wrap-around slabs with glass rails, up to just under the roof sign
      if (b.h > 12 && floorH < 4 && hash(b.x, b.z, 1) < 0.5) {
        const fTop = Math.floor(((sign ? sign.y0 - y0 : b.h - 3) - 1.3) / floorH);
        for (let f = 1; f <= fTop; f++) {
          const y = y0 + 0.2 + f * floorH;
          for (const [nx, nz, len] of [[1, 0, b.d], [-1, 0, b.d], [0, 1, b.w], [0, -1, b.w]]) {
            const L = len * 0.86, ry = Math.atan2(nx, nz);
            const cx = b.x + nx * (b.w / 2 + 0.55), cz = b.z + nz * (b.d / 2 + 0.55);
            box(solid, cx, y - 0.1, cz, L, 0.2, 1.1, trimW, ry);
            if (!lite) box(glass, b.x + nx * (b.w / 2 + 1.07), y + 0.55, b.z + nz * (b.d / 2 + 1.07), L, 1.0, 0.04, null, ry);
            box(solid, b.x + nx * (b.w / 2 + 1.07), y + 1.06, b.z + nz * (b.d / 2 + 1.07), L, 0.06, 0.08, trimW, ry);
          }
        }
      }
      // older mid-rises: a water tank on the roof, clear of the trim
      if (isTop && b.h < 40 && hash(b.x, b.z, 2) < 0.3 && b.w > 9 && b.d > 9) {
        tanks.push({ x: b.x - b.w / 2 + 2.6, y: yt, z: b.z - b.d / 2 + 2.6 });
      }
    }
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3(), p = new THREE.Vector3();
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const fill = (list, mat, { shadow = true, colors = true } = {}) => {
      if (!list.length) return null;
      const im = new THREE.InstancedMesh(geo, mat, list.length);
      list.forEach((o, i) => {
        // y is the box centre; ry turns local +z to face out so w runs along the facade, rx tilts it
        q.setFromEuler(e.set(o.rx, o.ry, 0, 'YXZ'));
        im.setMatrixAt(i, m.compose(p.set(o.x, o.y, o.z), q, s.set(o.w, o.h, o.d)));
        if (colors && o.col) im.setColorAt(i, o.col);
        if (o.b) (o.b.detail ??= []).push([im, i]);
      });
      im.castShadow = shadow; im.receiveShadow = true;
      im.userData.detail = true;
      this.root.add(im);
      return im;
    };
    fill(solid, new THREE.MeshStandardMaterial({ roughness: 0.7 }));
    fill(glass, new THREE.MeshStandardMaterial({ color: 0x9fd8e8, transparent: true, opacity: 0.32, roughness: 0.1, metalness: 0.3, depthWrite: false }), { shadow: false, colors: false });
    // awnings: canvas stripes multiplied by each shop's colour
    const c = document.createElement('canvas'); c.width = 64; c.height = 8;
    const g = c.getContext('2d');
    for (let i = 0; i < 8; i++) { g.fillStyle = i % 2 ? '#ffffff' : '#8a8a8a'; g.fillRect(i * 8, 0, 8, 8); }
    const at = new THREE.CanvasTexture(c); at.colorSpace = THREE.SRGBColorSpace; at.wrapS = THREE.RepeatWrapping; at.repeat.set(3, 1);
    fill(awn, new THREE.MeshStandardMaterial({ map: at, roughness: 0.85 }));
    // water tanks: barrel, cone cap and four legs
    if (tanks.length) {
      const parts = [
        [new THREE.CylinderGeometry(1.3, 1.3, 2.4, 14).translate(0, 2.7, 0), 0x8a6a4a],
        [new THREE.ConeGeometry(1.45, 0.9, 14).translate(0, 4.35, 0), 0x5a4a3c],
        [mergeLegs(), 0x3a3d42],
      ];
      for (const [pg, col] of parts) {
        const im = new THREE.InstancedMesh(pg, new THREE.MeshStandardMaterial({ color: col, roughness: 0.8 }), tanks.length);
        tanks.forEach((t, i) => im.setMatrixAt(i, m.makeTranslation(t.x, t.y, t.z)));
        im.castShadow = true;
        im.userData.detail = true;
        this.root.add(im);
      }
    }
    function mergeLegs() {
      const pos = [], idx = [];
      for (const [x, z] of [[-0.9, -0.9], [0.9, -0.9], [-0.9, 0.9], [0.9, 0.9]]) {
        const lg = new THREE.BoxGeometry(0.14, 1.5, 0.14).translate(x, 0.75, z);
        const o = pos.length / 3;
        pos.push(...lg.attributes.position.array);
        idx.push(...Array.from(lg.index.array, (v) => v + o));
      }
      const out = new THREE.BufferGeometry();
      out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      out.setIndex(idx); out.computeVertexNormals();
      return out;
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
        b.im = im; b.i = i; // so useProps can hide it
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
      new THREE.MeshBasicMaterial({ map: gt, color: 0xffc27a, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 }), L.length);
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
    // wet-road reflections of the lamp heads
    const streaks = new THREE.InstancedMesh(streakGeometry(), streakMaterial(0xffc27a, 14, 1.2), L.length);
    L.forEach((l, i) => streaks.setMatrixAt(i, new THREE.Matrix4().makeTranslation(l.x + l.ax * 2.5, 0.05, l.z + l.az * 2.5)));
    streaks.frustumCulled = false;
    this.root.add(streaks);
    this.streakMats = [streaks.material];
  }

  // ── traffic signals ─────────────────────────────────────────────────────────────────────
  /**
   * A signal mast on every corner of every junction, arms in a pinwheel so each approach has a
   * head over its lanes. The lights cycle (north-south, then east-west, with amber and an
   * all-red), offset per junction. Cosmetic: the AI drivers don't stop for them.
   */
  buildSignals() {
    const nodes = [];
    for (const x of ROADS) for (const z of ROADS) nodes.push({ x, z });
    const n = nodes.length * 4;
    const metal = new THREE.MeshStandardMaterial({ color: 0x2b2e33, metalness: 0.6, roughness: 0.5 });
    const poleG = new THREE.CylinderGeometry(0.13, 0.17, 6.2, 8).translate(0, 3.1, 0);
    const armG = new THREE.CylinderGeometry(0.08, 0.1, 5.4, 6).rotateZ(Math.PI / 2).translate(-2.7, 5.9, 0);
    const headG = new THREE.BoxGeometry(0.42, 1.15, 0.32).translate(-4.6, 5.25, 0);
    const poles = new THREE.InstancedMesh(poleG, metal, n);
    const arms = new THREE.InstancedMesh(armG, metal, n);
    const heads = new THREE.InstancedMesh(headG, new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.6 }), n);
    const bulbs = new THREE.InstancedMesh(new THREE.CircleGeometry(0.12, 12), neonMaterial(), n * 3);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1), up = new THREE.Vector3(0, 1, 0);
    const o = HALF_ROAD + 1.1;
    this.signals = [];
    nodes.forEach((nd, ni) => {
      const phase = shHashJS(nd.x * 0.37 + nd.z * 1.91) * 24;
      for (let k = 0; k < 4; k++) {
        // corner k: pole offset (1,1), arm (-1,0) and head facing (0,1), turned k quarter turns,
        // which puts each head over the right-hand lanes of the traffic it faces
        let ox = 1, oz = 1, ax = -1, az = 0, fx = 0, fz = 1;
        for (let r = 0; r < k; r++) { [ox, oz] = [oz, -ox]; [ax, az] = [az, -ax]; [fx, fz] = [fz, -fx]; }
        q.setFromAxisAngle(up, Math.atan2(az, -ax)); // local -x (the arm) -> (ax, az)
        const px = nd.x + ox * o, pz = nd.z + oz * o;
        m.compose(new THREE.Vector3(px, SLAB_H, pz), q, one);
        const id = ni * 4 + k;
        poles.setMatrixAt(id, m); arms.setMatrixAt(id, m); heads.setMatrixAt(id, m);
        const hx = px + ax * 4.6, hz = pz + az * 4.6;
        for (let b = 0; b < 3; b++) {
          const bm = new THREE.Matrix4().compose(
            new THREE.Vector3(hx + fx * 0.17, SLAB_H + 5.62 - b * 0.36, hz + fz * 0.17),
            new THREE.Quaternion().setFromAxisAngle(up, Math.atan2(fx, fz)), one);
          bulbs.setMatrixAt(id * 3 + b, bm);
        }
        // a head facing ±z serves the north-south road
        this.signals.push({ id, ns: fz !== 0, phase });
        this.solids.add({ x0: px - 0.18, x1: px + 0.18, z0: pz - 0.18, z1: pz + 0.18, h: 6, prop: true });
      }
    });
    poles.castShadow = true; arms.castShadow = true; heads.castShadow = true;
    for (const x of [poles, arms, heads, bulbs]) this.root.add(x);
    this.bulbs = bulbs;
    this.signalT = 0;
    this.updateSignals(0);
  }

  updateSignals(t) {
    const R = [1, 0.08, 0.05], A = [1, 0.55, 0.02], G = [0.1, 1, 0.45];
    const c = new THREE.Color();
    const glow = 3.2, dim = 0.05;
    for (const s of this.signals) {
      // 24 s cycle: NS green 9, amber 2, all red 1, EW green 9, amber 2, all red 1
      const tt = ((t + s.phase) % 24 + 24) % 24;
      const ph = s.ns ? tt : (tt + 12) % 24;
      const lamp = ph < 9 ? 2 : ph < 11 ? 1 : 0; // 0 red (top), 1 amber, 2 green (bottom)
      for (let b = 0; b < 3; b++) {
        const col = b === 0 ? R : b === 1 ? A : G;
        const k = b === lamp ? glow : dim;
        this.bulbs.setColorAt(s.id * 3 + b, c.setRGB(col[0] * k, col[1] * k, col[2] * k));
      }
    }
    this.bulbs.instanceColor.needsUpdate = true;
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
    this.palmMeshes = [trunks, crowns];
    this.propSlots.palm = P.map((t) => ({ x: t.x, y: this.groundAt(t.x, t.z), z: t.z, rot: t.rot, lean: t.lean, h: 9.8 * t.s, ctx: t.ctx }));
  }

  /**
   * Swap procedural props for model assets (js/assets.js) once they load: every copy of a prop
   * becomes one InstancedMesh per material, scaled to the procedural prop's height and stood
   * where it stood. Collision boxes are unchanged. Props without an asset keep their built-in look.
   */
  useProps(assets) {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), p = new THREE.Vector3(), sc = new THREE.Vector3();
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    const white = new THREE.Color(), tc = new THREE.Color();
    const jobs = [];
    for (const [name, slots] of Object.entries(this.propSlots)) {
      if (!assets.prop(name) || !slots.length || this.propsSwapped?.[name]) continue;
      if (name !== 'palm') { jobs.push([name, name, slots]); continue; }
      // trees: other species where they suit the spot, the coconut palm everywhere else
      const by = {};
      slots.forEach((t, i) => {
        const mix = TREE_MIX[t.ctx] || TREE_MIX.street;
        let u = (Math.sin(t.x * 7.13 + t.z * 3.71 + i * 0.37) * 43758.5453) % 1; u = u < 0 ? u + 1 : u;
        let sp = 'palm';
        for (const [n, w] of mix) { if (u < w) { sp = n; break; } u -= w; }
        if (!assets.prop(sp)) sp = 'palm';
        (by[sp] ??= []).push(sp === 'palm' ? t : { ...t, h: t.h * TREE_H[sp], lean: 0 });
      });
      for (const [sp, list] of Object.entries(by)) jobs.push([sp, 'palm', list]);
    }
    for (const [model, name, slots] of jobs) {
      const a = assets.prop(model);
      for (const part of a.parts) {
        const im = new THREE.InstancedMesh(part.geometry, part.material, slots.length);
        slots.forEach((t, i) => {
          const k = t.h / a.height;
          q.setFromEuler(e.set((t.lean || 0) * 0.3, t.rot, t.lean || 0));
          im.setMatrixAt(i, m.compose(p.set(t.x, t.y, t.z), q, sc.set(k, k, k)));
          // keep the procedural colour variety: a light wash of the colour the box had
          if (t.tint != null) im.setColorAt(i, white.setRGB(1, 1, 1).lerp(tc.setHex(t.tint), 0.55));
        });
        im.castShadow = true; im.receiveShadow = true;
        this.root.add(im);
      }
      // hide the procedural copies
      if (name === 'palm') for (const pm of this.palmMeshes || []) pm.visible = false;
      if (name !== model) { (this.propsSwapped ??= {})[name] = true; continue; }
      const dirty = new Set();
      for (const t of slots) for (const b of t.parts || []) if (b.im) { b.im.setMatrixAt(b.i, zero); dirty.add(b.im); }
      for (const im of dirty) im.instanceMatrix.needsUpdate = true;
      (this.propsSwapped ??= {})[name] = true;
    }
    for (const [name, x, z] of LANDMARK_SPOTS) {
      if (this.propsSwapped?.[name] && assets.prop(name) && !this.landmarks.some((l) => l.name === LANDMARK_NAMES[name])) this.landmarks.push({ name: LANDMARK_NAMES[name], x, z, icon: 'landmark' });
    }
    // props that only make sense as models: with no model (generation failed), no grey box either
    const dirty = new Set();
    for (const [name, slots] of Object.entries(this.propSlots)) {
      if (!MODEL_ONLY.test(name) || assets.prop(name) || this.propsSwapped?.[name]) continue;
      for (const t of slots) {
        for (const b of t.parts || []) if (b.im) { b.im.setMatrixAt(b.i, zero); dirty.add(b.im); }
        if (t.solid) { t.solid.x1 = t.solid.x0 - 1; t.solid.z1 = t.solid.z0 - 1; } // an empty footprint: nothing to bump into
      }
      (this.propsSwapped ??= {})[name] = true;
    }
    for (const im of dirty) im.instanceMatrix.needsUpdate = true;
  }

  /**
   * Swap procedural building boxes for Tripo building models (js/assets.js) once they load. Each
   * building has a type (house, hotel, mid, tower, police, heliport); a model named bld_<type>N
   * (any N) or a landmark (LANDMARK_BUILDINGS) stands in for it, stretched to the box so its
   * facades sit where the box's did. Collision, signs, neon trims and roof props stay as they
   * are; the box's own cornices, ledges, balconies and awnings (and a house's pitched roof) go.
   * A model whose proportions are too far from the box (more than about 2× on any axis) is not
   * used there, so it never looks squashed. At night a model's dark/blue window glass lights up
   * (nightWindows), floor by floor.
   */
  /**
   * types: which building types get model variants (null: all); landmarks: which landmark models
   * to use (null: all).
   */
  useBuildings(assets, types = null, landmarks = null) {
    if (this.buildingsSwapped) return;
    const variants = {};
    for (const name of assets.props.keys()) {
      const m = /^bld_([a-z]+)\d*$/.exec(name);
      if (m && (!types || types.includes(m[1]))) (variants[m[1]] ??= []).push(name);
    }
    // landmarks: one building each, picked by a rule
    const pick = {};
    const singles = this.bld.filter((b) => b.base && b.type && !this.bld.some((o) => o !== b && !o.base && o.x === b.x && o.z === b.z));
    const maxBy = (list, f) => list.reduce((a, b) => (!a || f(b) > f(a) ? b : a), null);
    for (const [name, rule] of Object.entries(LANDMARK_BUILDINGS)) {
      if (!assets.prop(name) || (landmarks && !landmarks.includes(name))) continue;
      const b = maxBy(singles.filter((x) => x.type === rule.type && !x.lm), rule.score);
      if (b) { b.lm = name; pick[name] = true; if (LANDMARK_NAMES[name]) this.landmarks.push({ name: LANDMARK_NAMES[name], x: b.x, z: b.z, icon: 'landmark' }); }
    }
    if (!Object.keys(variants).length && !Object.keys(pick).length) return;
    const hash = (x, z) => { const v = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453; return v - Math.floor(v); };
    const groups = new Map(); // model name -> [{ b, rot }]
    for (const b of this.bld) {
      if (!b.type) continue;
      let name = b.lm;
      const rot = b.type === 'hotel' ? Math.PI / 2 : b.type === 'police' ? Math.PI / 2 : hash(b.x, b.z) < 0.5 ? 0 : Math.PI;
      if (!name) {
        const list = (variants[b.type] || []).filter((n) => {
          const a = assets.prop(n), turned = Math.abs(Math.sin(rot)) > 0.5;
          const kx = (turned ? b.d : b.w) / a.size.x, kz = (turned ? b.w : b.d) / a.size.z, ky = b.h / a.size.y;
          const lo = Math.min(kx, ky, kz), hi = Math.max(kx, ky, kz);
          return hi / lo < 2.2;
        });
        if (!list.length) continue;
        name = list[Math.floor(hash(b.x + 3.1, b.z - 7.7) * list.length)];
      }
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push({ b, rot });
    }
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), sc = new THREE.Vector3();
    const zero = new THREE.Matrix4().makeScale(0, 0, 0), up = new THREE.Vector3(0, 1, 0);
    const dirty = new Set();
    for (const [name, list] of groups) {
      const a = assets.prop(name);
      for (const part of a.parts) {
        const im = new THREE.InstancedMesh(part.geometry, nightWindows(part.material, this.uNight), list.length);
        list.forEach(({ b, rot }, i) => {
          const turned = Math.abs(Math.sin(rot)) > 0.5;
          q.setFromAxisAngle(up, rot);
          sc.set((turned ? b.d : b.w) / a.size.x, b.h / a.size.y, (turned ? b.w : b.d) / a.size.z);
          im.setMatrixAt(i, m.compose(p.set(b.x, b.y, b.z), q, sc));
        });
        im.castShadow = true; im.receiveShadow = true;
        im.computeBoundingSphere();
        this.root.add(im);
      }
      for (const { b } of list) {
        this.buildings.setMatrixAt(this.bld.indexOf(b), zero); dirty.add(this.buildings);
        for (const [dm, i] of [...(b.detail || []), ...(b.roof ? [b.roof] : [])]) { dm.setMatrixAt(i, zero); dirty.add(dm); }
      }
    }
    for (const im of dirty) im.instanceMatrix.needsUpdate = true;
    this.buildingsSwapped = true;
    console.info('[shores] buildings:', [...groups].map(([n, l]) => `${n}×${l.length}`).join(', '));
  }

  /**
   * The pier walkway from Tripo deck sections (assets: pier_section, long axis along x), tiled
   * from the beach to the platform in place of the plain deck, its pilings and rails. The model's
   * deck top (spec.deck: share of its height, measured in prep) sits where the walkable deck is,
   * so the pilings run down into the sea; collision is the same box as before.
   */
  /** On a park lawn (for footstep sounds)? */
  isGrass(x, z) {
    const i = ROADS.findIndex((r, k) => k < N - 1 && x > r && x < ROADS[k + 1]);
    const j = ROADS.findIndex((r, k) => k < N - 1 && z > r && z < ROADS[k + 1]);
    if (i < 0 || j < 0 || blockKind(i, j) !== 'park') return false;
    const m = HALF_ROAD + 3;
    return x > ROADS[i] + m && x < ROADS[i + 1] - m && z > ROADS[j] + m && z < ROADS[j + 1] - m;
  }

  usePier(assets) {
    const a = assets.prop('pier_section');
    if (!a || this.pierSwapped) return;
    const P = PIER, len = P.x1 - P.x0, W = P.hw * 2;
    const deckK = a.spec.deck ?? 0.8;
    // as wide as the deck; tall enough for a 1.1 m railing above it (pilings run down into the sea)
    const kz = W / a.size.z, ky = 1.1 / ((1 - deckK) * a.size.y);
    const n = Math.max(1, Math.round(len / (a.size.x * kz)));
    const kx = len / n / a.size.x;
    const base = P.y - deckK * a.size.y * ky;
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), sc = new THREE.Vector3(kx, ky, kz);
    for (const part of a.parts) {
      const im = new THREE.InstancedMesh(part.geometry, part.material, n);
      for (let i = 0; i < n; i++) im.setMatrixAt(i, m.compose(p.set(P.x0 + (i + 0.5) * len / n, base, 0), q, sc));
      im.castShadow = true; im.receiveShadow = true;
      im.computeBoundingSphere();
      this.root.add(im);
    }
    const { deck, piles, rails } = this.pierParts;
    deck.visible = false;
    for (const rm of rails) rm.visible = false;
    // the platform keeps its own pilings: hide only the walkway's
    const mm = new THREE.Matrix4(), zero = new THREE.Matrix4().makeScale(0, 0, 0), v = new THREE.Vector3();
    for (let i = 0; i < piles.count; i++) { piles.getMatrixAt(i, mm); v.setFromMatrixPosition(mm); if (v.x < P.px0) piles.setMatrixAt(i, zero); }
    piles.instanceMatrix.needsUpdate = true;
    this.pierSwapped = true;
  }

  buildSea() {
    const nt = T.waterNormalTexture();
    nt.repeat.set(160, 160);
    this.seaNormal = nt;
    const mat = new THREE.MeshStandardMaterial({
      color: 0x0b5670, roughness: 0.05, metalness: 0.15, normalMap: nt, normalScale: new THREE.Vector2(0.6, 0.6),
      transparent: true, opacity: 0.94,
    });
    // two wave sets crossing at different scales and speeds, so the sea never tiles or freezes,
    // and a deeper blue offshore with a glancing-angle sheen
    this.uSeaT = { value: 0 };
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uSeaT = this.uSeaT;
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
uniform float uSeaT;`)
        .replace('vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;',
          `vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
  vec3 mapN2 = texture2D( normalMap, vNormalMapUv * 0.37 + vec2(-uSeaT * 0.0021, uSeaT * 0.0033) ).xyz * 2.0 - 1.0;
  vec3 mapN3 = texture2D( normalMap, vNormalMapUv * 2.3 + vec2(uSeaT * 0.006, -uSeaT * 0.004) ).xyz * 2.0 - 1.0;
  mapN = normalize(vec3(mapN.xy + mapN2.xy * 0.8 + mapN3.xy * 0.35, mapN.z));`);
    };
    mat.customProgramCacheKey = () => 'shores-sea';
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
    this.shallow = shallow;
  }

  buildBounds() {
    const B = this.solids.bounds;
    const far = 3000, h = 2.2;
    const add = (x0, x1, z0, z1) => B.push({ x0, x1, z0, z1, h, bound: true });
    add(-far, far, EDGE, far); add(-far, far, -far, -EDGE); add(-far, -EDGE, -EDGE, EDGE);
    add(SHORE_X, PIER.px0, -EDGE, -PIER.hw); add(SHORE_X, PIER.px0, PIER.hw, JETTY.z0); add(SHORE_X, PIER.px0, JETTY.z1, EDGE); add(JETTY.x1, PIER.px0, JETTY.z0, JETTY.z1);
    add(PIER.px0, far, -EDGE, -PIER.phw); add(PIER.px0, far, PIER.phw, EDGE); add(PIER.px1, far, -PIER.phw, PIER.phw);
  }

  // ── per frame ───────────────────────────────────────────────────────────────────────────
  update(dt, t, night) {
    this.uNight.value = night;
    // the streets dry a little in daylight and glisten after dark
    this.uWet.value = 0.35 + 0.65 * night;
    for (const m of this.streakMats || []) m.uniforms.uK.value = night * 0.9 * this.uWet.value;
    this.signalT -= dt;
    if (this.signals && this.signalT <= 0) { this.signalT = 0.25; this.updateSignals(t); }
    for (const n of this.neons) {
      const f = n.day + (1 - n.day) * night;
      let v = f * (0.6 + 2.2 * night);
      n.mat.color.copy(n.base).multiplyScalar(v);
    }
    for (const f of this.nightFades) f.mat[f.prop] = f.max * night;
    // aviation lights: a slow, soft pulse (a hard on/off strobe read as flicker, worse with bloom)
    if (this.blink) this.blink.color.setScalar(0.35 + 1.6 * Math.pow(0.5 + 0.5 * Math.sin(t * 1.6), 3));
    // observation wheel
    const a = t * 0.06;
    this.wheel.rotation.x = a;
    for (const g of this.gondolas) {
      const ang = g.a + a;
      g.g.position.set(this.wheel.position.x, this.wheel.position.y + Math.cos(ang) * this.wheelR - 1.6, Math.sin(ang) * this.wheelR);
    }
    // sea and surf
    this.seaNormal.offset.set(t * 0.004, t * 0.0027);
    this.uSeaT.value = t;
    if (this.marshNormal) this.marshNormal.offset.set(t * 0.002, -t * 0.0013);
    this.shallow.material.opacity = 0.22 * (1 - 0.85 * night);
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
