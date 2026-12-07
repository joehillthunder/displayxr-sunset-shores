// Sky, sun and time of day. A physical sky (three's Sky shader) lights the city through a PMREM
// environment map, so car paint, glass towers and the sea all reflect the same sunset. The sun
// drives one shadow-casting directional light that follows the player (the shadow box only needs
// to cover what the chase camera sees). Night brings stars, a cool moonlight and the `night`
// factor the city uses to light windows, neon and street lamps.

import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { clamp, lerp, smooth } from './util.js';

const SHADOW_SPAN = 70;

export class Daylight {
  constructor(scene, renderer, { shadowSize = 2048 } = {}) {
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
    s.camera.left = -SHADOW_SPAN; s.camera.right = SHADOW_SPAN;
    s.camera.top = SHADOW_SPAN; s.camera.bottom = -SHADOW_SPAN;
    s.camera.near = 1; s.camera.far = 600;
    s.bias = -0.0004;
    s.normalBias = 0.6;
    scene.add(this.sun, this.sun.target);

    this.hemi = new THREE.HemisphereLight(0xbfd8ff, 0x6b5a48, 0.6);
    scene.add(this.hemi);

    scene.fog = new THREE.Fog(0xd98a63, 380, 1500);

    // night dome: a deep-blue gradient faded over the physical sky after dusk
    const dg = new THREE.SphereGeometry(1150, 32, 16);
    const cols = [], dp = dg.attributes.position;
    const hor = new THREE.Color(0x1b2a52), zen = new THREE.Color(0x02040c), c = new THREE.Color();
    for (let i = 0; i < dp.count; i++) { const y = Math.max(0, dp.getY(i) / 1150); c.copy(hor).lerp(zen, Math.pow(y, 0.6)); cols.push(c.r, c.g, c.b); }
    dg.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    this.dome = new THREE.Mesh(dg, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, transparent: true, opacity: 0, fog: false, depthWrite: false }));
    this.dome.renderOrder = 1;
    scene.add(this.dome);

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
      this.lightDir = new THREE.Vector3(-0.4, 0.8, 0.45).normalize();
    }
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
    const d = this.lightDir;
    this.sun.position.set(focus.x + d.x * 300, Math.max(30, d.y * 300), focus.z + d.z * 300);
    this.sun.target.position.set(focus.x, 0, focus.z);
    this.sun.target.updateMatrixWorld();
    this.stars.position.set(focus.x, 0, focus.z);
    this.sky.position.set(focus.x, 0, focus.z);
    this.dome.position.set(focus.x, 0, focus.z);
  }
}
