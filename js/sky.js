// Sky, sun and time of day. A physical sky (three's Sky shader) lights the city through a PMREM
// environment map, so car paint, glass towers and the sea all reflect the same sunset. The sun
// drives one shadow-casting directional light that follows the player (the shadow box only needs
// to cover what the chase camera sees). Night brings stars, a cool moonlight and the `night`
// factor the city uses to light windows, neon and street lamps.
//
// Atmosphere: three's fog chunks are patched (once, globally) so haze is measured along the view
// ray, thins with height and glows toward the sun, which is what makes a low sun read as golden
// hour. A procedural cloud layer catches the sunset from below (pink tops, violet undersides) and
// at night is lit faintly orange by the city. Clouds are mirrored into the env map, so car paint
// and glass reflect them too.

import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { clamp, lerp, smooth } from './util.js';

// ── atmospheric fog (global shader patch) ──────────────────────────────────────────────────
// Plain objects (not Vector4s) on purpose: UniformsUtils.clone copies them by reference, so every
// built-in material shares these two values and one write per frame updates them all.
const FOG = { sun: { x: 0, y: 1, z: 0, w: 0 }, col: { x: 1, y: 0.6, z: 0.3, w: 0.01 } };
let fogPatched = false;
function patchFog() {
  if (fogPatched) return;
  fogPatched = true;
  for (const k of Object.keys(THREE.ShaderLib)) {
    const u = THREE.ShaderLib[k].uniforms;
    if (u && u.fogColor) { u.fogSun = { value: FOG.sun }; u.fogSunCol = { value: FOG.col }; }
  }
  const C = THREE.ShaderChunk;
  C.fog_pars_vertex = `#ifdef USE_FOG
  varying float vFogDepth;
  varying vec3 vFogDir;
#endif`;
  C.fog_vertex = `#ifdef USE_FOG
  vFogDepth = - mvPosition.z;
  vFogDir = (vec4(mvPosition.xyz, 0.0) * viewMatrix).xyz;
#endif`;
  C.fog_pars_fragment = `#ifdef USE_FOG
  uniform vec3 fogColor;
  uniform vec4 fogSun;
  uniform vec4 fogSunCol;
  varying float vFogDepth;
  varying vec3 vFogDir;
  #ifdef FOG_EXP2
    uniform float fogDensity;
  #else
    uniform float fogNear;
    uniform float fogFar;
  #endif
#endif`;
  C.fog_fragment = `#ifdef USE_FOG
  float fogDist = length(vFogDir);
  vec3 fogD = vFogDir / max(fogDist, 1e-4);
  #ifdef FOG_EXP2
    float fogFactor = 1.0 - exp(- fogDensity * fogDensity * fogDist * fogDist);
  #else
    float fogFactor = smoothstep(fogNear, fogFar, fogDist);
  #endif
  float fogY = max(cameraPosition.y + vFogDir.y * 0.5, 0.0);
  fogFactor *= mix(1.0, exp(- fogY * fogSunCol.w), 0.55);
  float fogScat = pow(max(dot(fogD, fogSun.xyz), 0.0), 5.0) * fogSun.w;
  gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor + fogSunCol.rgb * fogScat, fogFactor);
#endif`;
}

// ── clouds ──────────────────────────────────────────────────────────────────────────────────
const cloudVert = /* glsl */`
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const cloudFrag = /* glsl */`
uniform vec3 uSun;
uniform float uTime, uDay, uNight, uGolden, uCover, uBright;
varying vec3 vDir;
float h2(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vn(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h2(i), h2(i + vec2(1, 0)), f.x), mix(h2(i + vec2(0, 1)), h2(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 5; i++) { s += a * vn(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p; a *= 0.5; }
  return s;
}
void main() {
  vec3 d = normalize(vDir);
  if (d.y < 0.0) discard;
  vec2 p = d.xz / (d.y + 0.1) * 1.6 + vec2(uTime * 0.012, uTime * 0.005);
  float n = fbm(p);
  float cov = smoothstep(uCover, uCover + 0.32, n);
  // thin high streaks
  float ci = fbm(vec2(p.x * 0.35, p.y * 2.2) * 0.8 + 7.0);
  float cir = smoothstep(0.55, 0.85, ci) * 0.45;
  // self-shadow: sample toward the sun, denser there = darker here
  float n2 = fbm(p + normalize(uSun.xz + 1e-4) * 0.22);
  float lit = clamp(0.55 + (n - n2) * 3.2, 0.0, 1.0);
  float mu = max(dot(d, uSun), 0.0);
  vec3 litDay = vec3(1.0, 0.98, 0.95), darkDay = vec3(0.55, 0.6, 0.7);
  vec3 litGold = vec3(1.0, 0.5, 0.32), darkGold = vec3(0.42, 0.26, 0.42);
  vec3 litC = mix(litDay, litGold, uGolden), darkC = mix(darkDay, darkGold, uGolden);
  vec3 col = mix(darkC, litC, lit) * mix(0.25, 1.0, uDay + uGolden * 0.6);
  // bright rims around the sun
  col += mix(vec3(1.0, 0.9, 0.7), vec3(1.0, 0.55, 0.25), uGolden) * pow(mu, 12.0) * (1.0 - cov * 0.6) * 2.5 * (uDay + uGolden);
  // night: moonlit grey with a city-light glow underneath
  vec3 nightC = mix(vec3(0.045, 0.05, 0.075), vec3(0.12, 0.13, 0.17), lit) + vec3(0.2, 0.11, 0.07) * (1.0 - smoothstep(0.0, 0.45, d.y)) * 0.6;
  col = mix(col, nightC, uNight);
  float a = max(cov, cir) * smoothstep(0.0, 0.12, d.y);
  gl_FragColor = vec4(col * uBright, a * 0.96);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function makeClouds() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uSun: { value: new THREE.Vector3(0, 1, 0) }, uTime: { value: 0 }, uDay: { value: 1 }, uNight: { value: 0 },
      uGolden: { value: 0 }, uCover: { value: 0.52 }, uBright: { value: 1.6 },
    },
    vertexShader: cloudVert, fragmentShader: cloudFrag,
    transparent: true, depthWrite: false, side: THREE.BackSide, fog: false,
  });
}

/** A small canvas moon: soft maria, bright limb. */
function moonTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(64, 64, 40, 64, 64, 64);
  grd.addColorStop(0, 'rgba(255,255,255,1)'); grd.addColorStop(0.92, 'rgba(235,238,245,1)'); grd.addColorStop(1, 'rgba(235,238,245,0)');
  g.fillStyle = grd; g.beginPath(); g.arc(64, 64, 62, 0, Math.PI * 2); g.fill();
  g.fillStyle = 'rgba(150,155,170,0.35)';
  for (const [x, y, r] of [[48, 50, 16], [74, 44, 11], [80, 74, 18], [52, 84, 9], [62, 64, 7]]) { g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const MOON_DIR = new THREE.Vector3(-0.4, 0.8, 0.45).normalize();

export class Daylight {
  constructor(scene, renderer, { shadowSize = 2048, span = 70, clouds = true } = {}) {
    patchFog();
    this.scene = scene;
    this.renderer = renderer;
    this.hour = 18.2;
    this.speed = 1 / 60; // game hours per real second: a full day in 24 minutes
    this.night = 0;

    const sky = (this.sky = new Sky());
    sky.scale.setScalar(4500);
    const u = sky.material.uniforms;
    u.turbidity.value = 6;
    u.rayleigh.value = 1.6;
    u.mieCoefficient.value = 0.006;
    u.mieDirectionalG.value = 0.86;
    scene.add(sky);

    // the env map is rendered from a private copy of the sky
    this.envScene = new THREE.Scene();
    this.envSky = new Sky();
    this.envSky.scale.setScalar(4000);
    this.envScene.add(this.envSky);
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.envTimer = 0;

    this.sun = new THREE.DirectionalLight(0xffffff, 3);
    const s = this.sun.shadow;
    this.sun.castShadow = shadowSize > 0;
    s.mapSize.set(shadowSize || 512, shadowSize || 512);
    s.camera.left = -span; s.camera.right = span;
    s.camera.top = span; s.camera.bottom = -span;
    s.camera.near = 1; s.camera.far = 600;
    s.bias = -0.0004;
    s.normalBias = 0.6;
    scene.add(this.sun, this.sun.target);

    this.hemi = new THREE.HemisphereLight(0xbfd8ff, 0x6b5a48, 0.6);
    scene.add(this.hemi);

    scene.fog = new THREE.Fog(0xd98a63, 140, 1350);

    // night dome: a deep-blue gradient faded over the physical sky after dusk
    const dg = new THREE.SphereGeometry(1150, 32, 16);
    const cols = [], dp = dg.attributes.position;
    const hor = new THREE.Color(0x1b2a52), zen = new THREE.Color(0x02040c), c = new THREE.Color();
    for (let i = 0; i < dp.count; i++) { const y = Math.max(0, dp.getY(i) / 1150); c.copy(hor).lerp(zen, Math.pow(y, 0.6)); cols.push(c.r, c.g, c.b); }
    dg.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    this.dome = new THREE.Mesh(dg, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, transparent: true, opacity: 0, fog: false, depthWrite: false }));
    this.dome.renderOrder = 1;
    scene.add(this.dome);

    // clouds: one material, drawn in the scene and in the env-map scene
    if (clouds) {
      this.cloudMat = makeClouds();
      const cg = new THREE.SphereGeometry(1000, 48, 16, 0, Math.PI * 2, 0, Math.PI / 2);
      this.clouds = new THREE.Mesh(cg, this.cloudMat);
      this.clouds.renderOrder = 3;
      this.clouds.frustumCulled = false;
      scene.add(this.clouds);
      const ec = new THREE.Mesh(cg, this.cloudMat);
      ec.scale.setScalar(0.9);
      this.envScene.add(ec);
    }

    // the moon
    this.moon = new THREE.Mesh(new THREE.PlaneGeometry(34, 34),
      new THREE.MeshBasicMaterial({ map: moonTexture(), color: 0xdfe6ff, transparent: true, depthWrite: false, fog: false, opacity: 0 }));
    this.moon.renderOrder = 2;
    scene.add(this.moon);

    // stars
    const n = 2500, pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const v = new THREE.Vector3().randomDirection();
      v.y = Math.abs(v.y) * 0.9 + 0.05;
      v.normalize().multiplyScalar(1100);
      pos.set([v.x, v.y, v.z], i * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.stars = new THREE.Points(g, new THREE.PointsMaterial({ size: 2.2, sizeAttenuation: false, color: 0xffffff, transparent: true, opacity: 0, fog: false, depthWrite: false }));
    this.stars.renderOrder = 2;
    scene.add(this.stars);

    this.sunDir = new THREE.Vector3();
    this.apply(true);
  }

  setHour(h) { this.hour = ((h % 24) + 24) % 24; this.apply(true); }

  /** Sun elevation in degrees for the current hour (sunrise ~6, sunset ~19.5). */
  elevation() {
    const t = (this.hour - 6.75) / 12.75; // 0 at sunrise, 1 at sunset
    return Math.sin(t * Math.PI) * 68 - 4;
  }

  apply(forceEnv = false) {
    const el = this.elevation();
    const az = 250 - (this.hour - 6) * 10; // rises over the sea (east), sets over the city
    const phi = THREE.MathUtils.degToRad(90 - Math.max(el, -8));
    const theta = THREE.MathUtils.degToRad(az);
    this.sunDir.setFromSphericalCoords(1, phi, theta);
    for (const s of [this.sky, this.envSky]) s.material.uniforms.sunPosition.value.copy(this.sunDir);

    const day = smooth(clamp((el + 4) / 14, 0, 1)); // 0 at night, 1 in daylight
    const golden = clamp(1 - Math.abs(el - 4) / 12, 0, 1); // warm light near the horizon
    this.night = 1 - smooth(clamp((el + 2) / 8, 0, 1));

    // sun / moon
    const warm = new THREE.Color(1, 0.62, 0.36), white = new THREE.Color(1, 0.97, 0.92), moon = new THREE.Color(0.55, 0.65, 1);
    if (el > -2) {
      this.sun.color.copy(white).lerp(warm, golden);
      this.sun.intensity = lerp(0.4, 3.2, day);
      this.lightDir = this.sunDir.clone();
    } else {
      this.sun.color.copy(moon);
      this.sun.intensity = 0.55;
      this.lightDir = MOON_DIR.clone();
    }
    this.day = day; this.golden = golden;
    this.hemi.intensity = lerp(0.22, 0.75, day);
    this.hemi.color.setRGB(lerp(0.32, 0.75, day), lerp(0.38, 0.85, day), lerp(0.62, 1, day));
    this.hemi.groundColor.setRGB(lerp(0.08, 0.42, day), lerp(0.07, 0.36, day), lerp(0.1, 0.3, day));
    this.renderer.toneMappingExposure = lerp(0.85, 0.5, day) + golden * 0.04;
    const u = this.sky.material.uniforms;
    u.rayleigh.value = lerp(0.6, 1.8, day) + golden * 0.8;
    this.envSky.material.uniforms.rayleigh.value = u.rayleigh.value;
    this.sky.visible = true;
    this.stars.material.opacity = this.night * 0.9;
    this.dome.material.opacity = this.night * 0.97;
    this.dome.visible = this.night > 0.01;

    // fog matches the horizon colour
    const fogDay = new THREE.Color(0x9fbcd6), fogGold = new THREE.Color(0xc9805e), fogNight = new THREE.Color(0x0a1122);
    const fog = fogDay.clone().lerp(fogGold, golden).lerp(fogNight, this.night);
    this.scene.fog.color.copy(fog);
    this.renderer.setClearColor(fog);
    // sun-lit haze: strong and orange at golden hour, faint and white at noon, none at night
    const sc = new THREE.Color(1.0, 0.93, 0.8).lerp(new THREE.Color(1.0, 0.5, 0.2), golden);
    const k = (0.25 * day + 1.1 * golden) * (1 - this.night);
    FOG.sun.x = this.sunDir.x; FOG.sun.y = this.sunDir.y; FOG.sun.z = this.sunDir.z; FOG.sun.w = 1;
    FOG.col.x = sc.r * k; FOG.col.y = sc.g * k; FOG.col.z = sc.b * k;

    if (this.cloudMat) {
      const u = this.cloudMat.uniforms;
      u.uSun.value.copy(el > -2 ? this.sunDir : MOON_DIR);
      u.uDay.value = day; u.uNight.value = this.night; u.uGolden.value = golden * (1 - this.night);
    }
    this.moon.material.opacity = this.night;
    this.moon.visible = this.night > 0.01;

    if (forceEnv || Math.abs(this.hour - (this.envHour ?? -99)) > 0.15) this.updateEnv();
  }

  updateEnv() {
    this.envHour = this.hour;
    this.envSky.material.uniforms.sunPosition.value.copy(this.sunDir);
    const rt = this.pmrem.fromScene(this.envScene, 0, 1, 5000);
    // keep the night env from going pitch black: mixed in via envMapIntensity in the scene
    this.scene.environment?.dispose?.();
    this.envRT?.dispose();
    this.envRT = rt;
    this.scene.environment = rt.texture;
    this.scene.environmentIntensity = 0.35 + (1 - this.night) * 0.65;
  }

  update(dt, focus) {
    this.hour = (this.hour + dt * this.speed) % 24;
    this.apply();
    // the shadow camera follows the player
    // Snap the shadow box to whole shadow-map texels (in light space), so shadow edges stay put
    // as it follows the player instead of crawling and shimmering.
    const d = this.lightDir;
    const sc = this.sun.shadow.camera, size = this.sun.shadow.mapSize.x;
    const texel = (sc.right - sc.left) / size;
    const lz = this._lz || (this._lz = new THREE.Vector3());
    const lx = this._lx || (this._lx = new THREE.Vector3());
    const ly = this._ly || (this._ly = new THREE.Vector3());
    lz.copy(d).normalize();
    lx.set(0, 1, 0).cross(lz); if (lx.lengthSq() < 1e-6) lx.set(1, 0, 0); lx.normalize();
    ly.copy(lz).cross(lx);
    const fp = new THREE.Vector3(focus.x, 0, focus.z);
    const u = Math.round(fp.dot(lx) / texel) * texel, v = Math.round(fp.dot(ly) / texel) * texel, w = fp.dot(lz);
    fp.copy(lx).multiplyScalar(u).addScaledVector(ly, v).addScaledVector(lz, w);
    this.sun.position.copy(fp).addScaledVector(lz, 300);
    this.sun.target.position.copy(fp);
    this.sun.target.updateMatrixWorld();
    this.stars.position.set(focus.x, 0, focus.z);
    this.sky.position.set(focus.x, 0, focus.z);
    this.dome.position.set(focus.x, 0, focus.z);
    if (this.clouds) {
      this.clouds.position.set(focus.x, 0, focus.z);
      this.cloudMat.uniforms.uTime.value += dt;
    }
    this.moon.position.set(focus.x + MOON_DIR.x * 1050, MOON_DIR.y * 1050, focus.z + MOON_DIR.z * 1050);
    this.moon.lookAt(focus.x, 0, focus.z);
  }
}
