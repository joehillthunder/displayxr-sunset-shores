// The sea: real waves you can ride, depth-coloured water, foam and caustics.
//
// Techniques (all standard, implemented here from scratch for three r161 / WebGL):
// - Geometry: a radial grid centred under the camera, fine near it and coarse at the horizon, so
//   waves are smooth close up and cheap far away. It follows the camera, but the waves are
//   computed in world space, so they never slide with it.
// - Waves: the long crossing swell the boats always rode, plus two shorter, peaked wave trains
//   (exp(sin θ − 1): sharp crests, flat troughs) rolling in toward the beach. `swell()` is the
//   single source of truth: the vertex shader evaluates the same sum, so hulls sit on what you see.
//   Waves shrink as the water shoals.
// - Colour: water depth is analytic (the beach slope, the sea walls round the rest of the island),
//   so no depth pre-pass is needed: light is absorbed with depth (turquoise over the sand, deep
//   blue offshore), and the shallows go see-through to show the sand and its caustics.
// - Foam: bands that roll up the beach, lapping foam along the sea walls, whitecaps on the
//   steepest crests, and Kelvin wakes (19.5° arms plus a churned centre trail) behind boats.
// - Light: the PBR material keeps the sky reflection, sun glitter and Fresnel; wave crests
//   facing away from the sun glow teal (light scattered through thin water), by day only.
// Everything is a pure function of world position and time, so both eyes see the same water.

import * as THREE from 'three';
import { clamp } from './util.js';
import { EDGE, SEA_Y, SHORE_X } from './city.js';

const MAX_WAKES = 6;

// ── shared wave maths (JS) ──────────────────────────────────────────────────────────────────
/** Water depth below the mean surface at (x, z): the beach slope east, sea walls elsewhere. */
export function seaDepth(x, z) {
  // the beach slope, then a drop-off past the sandbar into deep blue
  if (x > EDGE && Math.abs(z) < EDGE) return (x - SHORE_X) * 0.028 + 0.05 + Math.max(x - SHORE_X - 40, 0) * 0.07;
  const dx = Math.max(Math.abs(x) - EDGE, 0), dz = Math.max(Math.abs(z) - EDGE, 0);
  return 2 + Math.hypot(dx, dz) * 0.08;
}

const peak = (a) => Math.exp(Math.sin(a) - 1) - 0.466;

/**
 * Sea surface height above SEA_Y at (x, z), time t. Three long crossing swells plus two short
 * peaked trains heading onshore (toward −x); both die down in the shallows. The marsh lagoon
 * only ripples.
 */
export function swell(x, z, t, marsh = false) {
  const long = 0.22 * Math.sin(0.045 * x + 1.1 * t) + 0.16 * Math.sin(0.06 * z - 0.8 * t) + 0.08 * Math.sin(0.1 * (x + z) + 1.9 * t);
  if (marsh) return long * 0.12;
  const s = clamp(seaDepth(x, z) / 2.5, 0, 1), shoal = s * s * (3 - 2 * s);
  const chop = 0.28 * peak(0.27 * (-0.8 * x + 0.6 * z) - 1.63 * t) + 0.12 * peak(0.55 * (-0.3 * x + 0.95 * z) - 2.32 * t);
  return long * (0.35 + 0.65 * shoal) + chop * shoal;
}

// ── shared wave maths (GLSL), kept identical to the JS above ───────────────────────────────
const GLSL_WAVES = /* glsl */`
uniform float uSeaT;
uniform float uEdge;
uniform float uShoreX;
float seaDepth(vec2 p) {
  if (p.x > uEdge && abs(p.y) < uEdge) return (p.x - uShoreX) * 0.028 + 0.05 + max(p.x - uShoreX - 40.0, 0.0) * 0.07;
  vec2 d = max(abs(p) - uEdge, 0.0);
  return 2.0 + length(d) * 0.08;
}
// height and its gradient (dh/dx, dh/dz); far = 0..1 fades the short trains with distance
vec3 seaWave(vec2 p, float t, float far) {
  float A = 0.045 * p.x + 1.1 * t, B = 0.06 * p.y - 0.8 * t, C = 0.1 * (p.x + p.y) + 1.9 * t;
  float h = 0.22 * sin(A) + 0.16 * sin(B) + 0.08 * sin(C);
  vec2 g = vec2(0.22 * 0.045 * cos(A) + 0.008 * cos(C), 0.16 * 0.06 * cos(B) + 0.008 * cos(C));
  float s = clamp(seaDepth(p) / 2.5, 0.0, 1.0); s = s * s * (3.0 - 2.0 * s);
  float D = 0.27 * (-0.8 * p.x + 0.6 * p.y) - 1.63 * t, E = 0.55 * (-0.3 * p.x + 0.95 * p.y) - 2.32 * t;
  float eD = exp(sin(D) - 1.0), eE = exp(sin(E) - 1.0);
  float chop = (0.28 * (eD - 0.466) + 0.12 * (eE - 0.466)) * s * (1.0 - far);
  vec2 cg = (0.28 * cos(D) * eD * 0.27 * vec2(-0.8, 0.6) + 0.12 * cos(E) * eE * 0.55 * vec2(-0.3, 0.95)) * s * (1.0 - far);
  float L = 0.35 + 0.65 * s;
  return vec3(h * L + chop, g * L + cg);
}
float seaHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float seaNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(seaHash(i), seaHash(i + vec2(1, 0)), f.x), mix(seaHash(i + vec2(0, 1)), seaHash(i + vec2(1, 1)), f.x), f.y);
}
float seaFbm(vec2 p) { return seaNoise(p) * 0.65 + seaNoise(p * 2.37 + 7.1) * 0.35; }
`;

// ── geometry ────────────────────────────────────────────────────────────────────────────────
/** Rings at r = a(e^(b·i) − 1): ~0.5 m apart under the camera, ~3 m at 50 m, kilometres at the horizon (30k vertices). */
function radialGrid(rings = 150, segs = 200, a = 12, b = 0.045) {
  const pos = [], idx = [];
  pos.push(0, 0, 0);
  for (let i = 1; i <= rings; i++) {
    const r = a * (Math.exp(b * i) - 1);
    for (let k = 0; k < segs; k++) { const t = (k / segs) * Math.PI * 2; pos.push(Math.cos(t) * r, 0, Math.sin(t) * r); }
  }
  for (let k = 0; k < segs; k++) idx.push(0, 1 + ((k + 1) % segs), 1 + k);
  for (let i = 1; i < rings; i++) {
    const o0 = 1 + (i - 1) * segs, o1 = 1 + i * segs;
    for (let k = 0; k < segs; k++) {
      const k1 = (k + 1) % segs;
      idx.push(o0 + k, o0 + k1, o1 + k, o0 + k1, o1 + k1, o1 + k);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(new Array(pos.length).fill(0).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
  g.setIndex(idx);
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5); // displaced in the shader: never cull
  return g;
}

// ── the sea ─────────────────────────────────────────────────────────────────────────────────
export class Sea {
  constructor(city, normalTex) {
    this.city = city;
    this.U = {
      uSeaT: { value: 0 }, uEdge: { value: EDGE }, uShoreX: { value: SHORE_X },
      uDay: { value: 1 },
      uWake: { value: Array.from({ length: MAX_WAKES }, () => new THREE.Vector4(1e6, 1e6, 0, 1)) },
      uWakeSp: { value: new Array(MAX_WAKES).fill(0) },
    };
    normalTex.repeat.set(1, 1);
    this.normalTex = normalTex;
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.06, metalness: 0.12, normalMap: normalTex, normalScale: new THREE.Vector2(0.5, 0.5),
      transparent: true,
    });
    mat.onBeforeCompile = (sh) => this.patch(sh);
    mat.customProgramCacheKey = () => 'shores-sea-v2';
    const sea = new THREE.Mesh(radialGrid(), mat);
    sea.position.y = SEA_Y;
    sea.receiveShadow = true;
    sea.frustumCulled = false;
    sea.renderOrder = -1; // under boats' glows and wakes drawn as sprites
    this.mesh = sea;
  }

  patch(sh) {
    Object.assign(sh.uniforms, this.U);
    // ── vertex: displace by the waves, normal from their gradient, world-space varyings
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
${GLSL_WAVES}
varying vec3 vSeaW;
varying float vSeaH;
varying float vSeaSlope;`)
      .replace('#include <beginnormal_vertex>', `
vec4 seaW0 = modelMatrix * vec4(position, 1.0);
float seaFar = smoothstep(140.0, 420.0, length(seaW0.xz - cameraPosition.xz));
vec3 seaWv = seaWave(seaW0.xz, uSeaT, seaFar);
vec3 objectNormal = normalize(vec3(-seaWv.y, 1.0, -seaWv.z));
vSeaSlope = length(seaWv.yz);
#ifdef USE_TANGENT
  vec3 objectTangent = vec3( tangent.xyz );
#endif`)
      .replace('#include <begin_vertex>', `vec3 transformed = vec3(position.x, position.y + seaWv.x, position.z);
vSeaH = seaWv.x;
vSeaW = vec3(seaW0.x, seaW0.y + seaWv.x, seaW0.z);`)
      .replace('#include <uv_vertex>', `#include <uv_vertex>
#ifdef USE_NORMALMAP
  vNormalMapUv = (modelMatrix * vec4(position, 1.0)).xz * 0.045;
#endif`);
    // ── fragment
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
${GLSL_WAVES}
uniform float uDay;
uniform vec4 uWake[${MAX_WAKES}];
uniform float uWakeSp[${MAX_WAKES}];
varying vec3 vSeaW;
varying float vSeaH;
varying float vSeaSlope;
float seaFoam;`)
      // three scales of ripple, rolling different ways, so the surface never visibly tiles
      .replace('vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;', `
vec3 mapN = texture2D( normalMap, vNormalMapUv + vec2(uSeaT * 0.011, uSeaT * 0.007) ).xyz * 2.0 - 1.0;
vec3 mapN2 = texture2D( normalMap, vNormalMapUv * 0.31 + vec2(-uSeaT * 0.0042, uSeaT * 0.0061) ).xyz * 2.0 - 1.0;
vec3 mapN3 = texture2D( normalMap, vNormalMapUv * 2.7 + vec2(uSeaT * 0.019, -uSeaT * 0.013) ).xyz * 2.0 - 1.0;
float seaDist = length(vSeaW - cameraPosition);
// far away the ripple maps would tile into moire: let them fade into the smooth swell
float seaFarN = 1.0 - 0.85 * smoothstep(120.0, 600.0, seaDist);
mapN = normalize(vec3((mapN.xy * seaFarN + mapN2.xy * 0.9 * mix(1.0, 0.4, smoothstep(250.0, 900.0, seaDist)) + mapN3.xy * 0.4 * (1.0 - smoothstep(30.0, 120.0, seaDist))) * mix(1.0, 0.35, seaFoam), mapN.z));`)
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  vec2 p = vSeaW.xz;
  float depth = seaDepth(p) + vSeaH;
  float t = uSeaT;
  // absorption: red goes first, then green; what is left is the water's own blue-green
  vec3 deep = vec3(0.012, 0.11, 0.17), mid = vec3(0.03, 0.3, 0.36), shallow = vec3(0.12, 0.58, 0.55);
  vec3 col = mix(shallow, mid, 1.0 - exp(-depth * 0.9));
  col = mix(col, deep, 1.0 - exp(-max(depth - 1.0, 0.0) * 0.18));
  // crests a touch lighter and greener (thinner water lets more light through)
  col += vec3(0.0, 0.05, 0.045) * smoothstep(0.0, 0.45, vSeaH);
  // ── foam
  // foam noise (skipped far out, where foam is sub-pixel anyway)
  float seaD = length(vSeaW - cameraPosition);
  float n = 0.5, n2 = 0.5;
  if (seaD < 350.0) { n = seaFbm(p * 0.35 + vec2(t * 0.05, -t * 0.03)); n2 = seaFbm(p * 1.3 - vec2(t * 0.11, t * 0.07)); }
  float foam = 0.0;
  bool beach = p.x > uEdge && abs(p.y) < uEdge;
  if (beach) {
    // surf: bands rolling onshore, thickest at the waterline, broken up by noise
    float d = seaDepth(p);
    float band = 0.5 + 0.5 * sin(d * 14.0 + t * 2.1 + n * 4.0);
    foam += smoothstep(0.34, 0.03, d) * smoothstep(0.62, 0.95, band * 0.75 + n2 * 0.45);
    foam += smoothstep(0.07, 0.0, abs(depth - 0.04)) * 0.85 * smoothstep(0.35, 0.65, n2); // the swash line
  } else {
    // lapping against the sea walls
    vec2 dd = max(abs(p) - uEdge, 0.0);
    float dw = length(dd);
    foam += exp(-dw * 1.1) * smoothstep(0.35, 0.75, n2 * 0.7 + 0.35 + 0.25 * sin(t * 1.3 + n * 6.0));
  }
  // whitecaps on the steepest crests
  foam += smoothstep(0.32, 0.5, vSeaH + vSeaSlope * 1.5) * smoothstep(0.45, 0.8, n2) * 0.8;
  // boat wakes: Kelvin arms at ±19.5° and the churned trail down the middle
  for (int i = 0; i < ${MAX_WAKES}; i++) {
    float sp = uWakeSp[i];
    if (sp < 0.5) continue;
    vec2 rel = p - uWake[i].xy;
    vec2 f = uWake[i].zw;
    float al = -dot(rel, f), sd = dot(rel, vec2(f.y, -f.x));
    if (al < -2.5 || al > 70.0) continue;
    float k = clamp(sp / 10.0, 0.0, 1.0) * exp(-max(al, 0.0) / (10.0 + sp * 1.2));
    float arm = abs(abs(sd) - max(al, 0.0) * 0.354);
    float wk = exp(-arm * arm / (0.25 + al * 0.03)) * 0.8 + exp(-sd * sd / (0.6 + max(al, 0.0) * 0.06)) * smoothstep(-2.5, 0.5, al);
    foam += wk * k * (0.55 + 0.6 * n2);
  }
  seaFoam = clamp(foam, 0.0, 1.0);
  col = mix(col, vec3(0.9, 0.93, 0.93), seaFoam);
  diffuseColor.rgb = col;
  // see-through shallows over the sand (only where there is a seabed to see)
  float a = beach ? mix(0.35, 0.97, 1.0 - exp(-depth * 1.3)) : 0.97;
  diffuseColor.a = max(a, seaFoam);
}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.75, seaFoam);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
#ifdef USE_FOG
{
  // light through thin wave crests, seen looking toward the sun
  vec3 V = normalize(vSeaW - cameraPosition);
  float toward = pow(max(dot(V, normalize(fogSun.xyz)), 0.0), 3.0);
  float crest = smoothstep(-0.05, 0.4, vSeaH) * (1.0 - seaFoam);
  totalEmissiveRadiance += vec3(0.05, 0.42, 0.36) * toward * crest * uDay * 0.6;
}
#endif`);
  }

  /** Sand under the water: moving caustics, and darker wet sand up to the swash line. */
  patchSand(mat) {
    const U = this.U;
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, U);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vSandW;')
        .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvSandW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
${GLSL_WAVES}
uniform float uDay;
varying vec3 vSandW;
float caustic(vec2 p, float t) {
  // two warped ridge grids crossing: bright where the warped lines meet
  vec2 q = p * 0.9;
  q += vec2(sin(q.y * 1.3 + t * 1.1), sin(q.x * 1.1 - t * 0.9)) * 0.9;
  float a = 1.0 - abs(sin(q.x) * 0.5 + sin(q.y) * 0.5);
  vec2 r = p * 1.37 + 4.0;
  r += vec2(sin(r.y * 1.1 - t * 0.8), sin(r.x * 1.4 + t * 0.7)) * 0.8;
  float b = 1.0 - abs(sin(r.x) * 0.5 + sin(r.y) * 0.5);
  return pow(a, 8.0) + pow(b, 8.0);
}`)
        .replace('#include <color_fragment>', `#include <color_fragment>
float sandUnder = ${SEA_Y.toFixed(2)} + seaWave(vSandW.xz, uSeaT, 0.0).x - vSandW.y;
// wet sand: darker and a little glossier from the swash line down
diffuseColor.rgb *= mix(1.0, 0.68, smoothstep(-0.25, 0.05, sandUnder));`)
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.45, smoothstep(-0.25, 0.05, sandUnder));`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
if (sandUnder > 0.0) {
  float c = caustic(vSandW.xz, uSeaT) * smoothstep(0.0, 0.25, sandUnder) * exp(-sandUnder * 0.9);
  totalEmissiveRadiance += diffuseColor.rgb * vec3(0.75, 1.0, 0.95) * c * uDay * 0.55;
}`);
    };
    mat.customProgramCacheKey = () => 'shores-sand-caustics';
    mat.needsUpdate = true;
  }

  /** Per frame: time, daylight, follow the camera, and up to six boats' wakes. */
  update(t, night, camPos, vehicles) {
    this.U.uSeaT.value = t;
    this.U.uDay.value = clamp(1 - night * 1.2, 0, 1);
    if (camPos) this.mesh.position.set(camPos.x, SEA_Y, camPos.z);
    const W = this.U.uWake.value, S = this.U.uWakeSp.value;
    let n = 0;
    if (vehicles) {
      for (const v of vehicles) {
        if (v.kind !== 'boat' || v.marsh || n >= MAX_WAKES) continue;
        const sp = Math.hypot(v.vx, v.vz);
        if (sp < 1) continue;
        if (camPos && Math.hypot(v.x - camPos.x, v.z - camPos.z) > 400) continue;
        // the hull's heading, not its slide: wakes stream straight out astern
        W[n].set(v.x, v.z, Math.sin(v.yaw), Math.cos(v.yaw));
        S[n] = sp;
        n++;
      }
    }
    for (; n < MAX_WAKES; n++) S[n] = 0;
  }
}
