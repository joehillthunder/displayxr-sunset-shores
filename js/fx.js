// Effects: particles (sparks, tyre smoke, exhaust, fire, explosions, rotor dust), skid marks and
// short-lived explosion light.
//
// Two fixed pools of soft point sprites (one additive for glowing things, one alpha-blended for
// smoke and dust) keep this to two draw calls however much is going on. Sprite size is in metres
// and scaled by the eye's viewport height, so particles have the same depth in both eyes.

import * as THREE from 'three';

const VERT = `
attribute float size;
attribute float alpha;
attribute vec3 color;
varying float vAlpha;
varying vec3 vColor;
uniform float uScale;
void main() {
  vAlpha = alpha;
  vColor = color;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = size * uScale / max(0.1, -mv.z);
  gl_Position = projectionMatrix * mv;
}`;
const FRAG = `
varying float vAlpha;
varying vec3 vColor;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float d = dot(p, p);
  if (d > 1.0) discard;
  float a = (1.0 - d) * (1.0 - d) * vAlpha;
  gl_FragColor = vec4(vColor, a);
}`;

class Pool {
  constructor(scene, n, additive) {
    this.n = n;
    this.next = 0;
    this.p = new Float32Array(n * 3);
    this.v = new Float32Array(n * 3);
    this.c = new Float32Array(n * 3);
    this.c0 = new Float32Array(n * 3);
    this.size = new Float32Array(n);
    this.s0 = new Float32Array(n);
    this.s1 = new Float32Array(n);
    this.alpha = new Float32Array(n);
    this.a0 = new Float32Array(n);
    this.life = new Float32Array(n);
    this.max = new Float32Array(n);
    this.grav = new Float32Array(n);
    this.drag = new Float32Array(n);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.p, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(this.c, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('size', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('alpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uScale: { value: 500 } },
      vertexShader: VERT, fragmentShader: FRAG,
      transparent: true, depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.points = new THREE.Points(g, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = additive ? 3 : 2;
    scene.add(this.points);
    this.geo = g;
  }

  emit(x, y, z, vx, vy, vz, { life = 1, size = 1, size1, color = [1, 1, 1], alpha = 1, grav = 0, drag = 0 } = {}) {
    const i = this.next;
    this.next = (this.next + 1) % this.n;
    this.p.set([x, y, z], i * 3);
    this.v.set([vx, vy, vz], i * 3);
    this.c0.set(color, i * 3);
    this.s0[i] = size; this.s1[i] = size1 ?? size;
    this.a0[i] = alpha;
    this.life[i] = life; this.max[i] = life;
    this.grav[i] = grav; this.drag[i] = drag;
  }

  update(dt) {
    const { p, v, c, c0, size, s0, s1, alpha, a0, life, max, grav, drag } = this;
    for (let i = 0; i < this.n; i++) {
      if (life[i] <= 0) { alpha[i] = 0; continue; }
      life[i] -= dt;
      const t = 1 - Math.max(0, life[i]) / max[i];
      const k = Math.exp(-drag[i] * dt);
      const j = i * 3;
      v[j] *= k; v[j + 1] = v[j + 1] * k - grav[i] * dt; v[j + 2] *= k;
      p[j] += v[j] * dt; p[j + 1] += v[j + 1] * dt; p[j + 2] += v[j + 2] * dt;
      if (p[j + 1] < 0.05 && grav[i] > 0) { p[j + 1] = 0.05; v[j + 1] *= -0.3; }
      size[i] = s0[i] + (s1[i] - s0[i]) * t;
      alpha[i] = a0[i] * (1 - t) * Math.min(1, t * 12 + 0.2);
      c[j] = c0[j]; c[j + 1] = c0[j + 1]; c[j + 2] = c0[j + 2];
    }
    for (const n of ['position', 'color', 'size', 'alpha']) this.geo.attributes[n].needsUpdate = true;
  }
}

export class FX {
  constructor(scene, { quality = 'high' } = {}) {
    this.scene = scene;
    const big = quality === 'low' ? 0.5 : 1;
    this.glow = new Pool(scene, Math.floor(1600 * big), true);
    this.smoke = new Pool(scene, Math.floor(1400 * big), false);
    // skid marks: a ring buffer of dark quads on the road
    this.skidN = 500;
    this.skids = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(0.26, 1).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x050505, transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 }),
      this.skidN,
    );
    this.skids.frustumCulled = false;
    const hide = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < this.skidN; i++) this.skids.setMatrixAt(i, hide);
    this.skidNext = 0;
    scene.add(this.skids);
    this.lastSkid = new Map();
    // explosion light
    this.boom = new THREE.PointLight(0xff8a3c, 0, 60, 1.6);
    scene.add(this.boom);
    this.boomT = 0;
    this.shake = 0;
    this._m = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._s = new THREE.Vector3();
    this._p = new THREE.Vector3();
  }

  setScale(eyeHeightPx, fovDeg) {
    const s = eyeHeightPx / (2 * Math.tan(THREE.MathUtils.degToRad(fovDeg) / 2));
    this.glow.mat.uniforms.uScale.value = s;
    this.smoke.mat.uniforms.uScale.value = s;
  }

  sparks(x, y, z, n = 14, power = 1) {
    for (let i = 0; i < n; i++) {
      this.glow.emit(x, y, z, (Math.random() - 0.5) * 9 * power, 2 + Math.random() * 5 * power, (Math.random() - 0.5) * 9 * power,
        { life: 0.35 + Math.random() * 0.4, size: 0.12, size1: 0.04, color: [4, 2.4, 0.8], grav: 14, drag: 1.5 });
    }
  }

  tyreSmoke(x, z, amount) {
    if (Math.random() > amount) return;
    this.smoke.emit(x, 0.3, z, (Math.random() - 0.5) * 1.5, 0.6 + Math.random(), (Math.random() - 0.5) * 1.5,
      { life: 1.6, size: 0.8, size1: 3.2, color: [0.86, 0.86, 0.86], alpha: 0.35, drag: 1.2 });
  }

  exhaust(x, y, z) {
    this.smoke.emit(x, y, z, (Math.random() - 0.5) * 0.4, 0.4, (Math.random() - 0.5) * 0.4,
      { life: 0.8, size: 0.15, size1: 0.7, color: [0.6, 0.6, 0.62], alpha: 0.18, drag: 1 });
  }

  damageSmoke(x, y, z, heavy) {
    this.smoke.emit(x + (Math.random() - 0.5) * 0.6, y, z + (Math.random() - 0.5) * 0.6, 0, 2 + Math.random(), 0,
      { life: 2.2, size: 0.6, size1: 3.5, color: heavy ? [0.12, 0.12, 0.12] : [0.55, 0.55, 0.55], alpha: 0.45, drag: 0.6 });
  }

  fire(x, y, z) {
    this.glow.emit(x + (Math.random() - 0.5) * 1.2, y, z + (Math.random() - 0.5) * 1.2, 0, 2.5 + Math.random() * 2, 0,
      { life: 0.6, size: 1.1, size1: 0.2, color: [4, 1.4 + Math.random(), 0.25], alpha: 0.9, drag: 1 });
  }

  dust(x, y, z, strength) {
    for (let i = 0; i < 3; i++) {
      const a = Math.random() * Math.PI * 2;
      this.smoke.emit(x + Math.cos(a) * 3, y + 0.2, z + Math.sin(a) * 3, Math.cos(a) * 9 * strength, 0.5, Math.sin(a) * 9 * strength,
        { life: 1.4, size: 1, size1: 4, color: [0.8, 0.74, 0.62], alpha: 0.25 * strength, drag: 1.6 });
    }
  }

  splash(x, y, z) {
    for (let i = 0; i < 30; i++) {
      this.smoke.emit(x, y, z, (Math.random() - 0.5) * 6, 4 + Math.random() * 6, (Math.random() - 0.5) * 6,
        { life: 1.2, size: 0.5, size1: 1.4, color: [0.9, 0.97, 1], alpha: 0.7, grav: 12, drag: 0.5 });
    }
  }

  /** Boat wake: foam puffs that spread out on the water and fade. */
  wake(x, y, z, vx, vz, k = 1) {
    this.smoke.emit(x + (Math.random() - 0.5) * 0.4, y, z + (Math.random() - 0.5) * 0.4, vx + (Math.random() - 0.5) * 0.5, 0, vz + (Math.random() - 0.5) * 0.5,
      { life: 2.2 + Math.random(), size: 0.35, size1: 1.5 + k * 1.3, color: [0.94, 0.98, 1], alpha: 0.2 + k * 0.22, drag: 1.4 });
  }

  /** Bow spray: droplets thrown up and sideways, falling back. */
  spray(x, y, z, vx, vz, k = 1) {
    for (let i = 0; i < 3; i++) {
      const s = Math.random() < 0.5 ? -1 : 1;
      const sp = Math.hypot(vx, vz) || 1, rx = -vz / sp * s, rz = vx / sp * s;
      this.smoke.emit(x, y, z, vx * 0.4 + rx * (2 + Math.random() * 3), 2 + Math.random() * 3 * k, vz * 0.4 + rz * (2 + Math.random() * 3),
        { life: 0.8, size: 0.25, size1: 0.9, color: [0.92, 0.97, 1], alpha: 0.55, grav: 10, drag: 0.6 });
    }
  }

  /** Swimmer: a few small ripples and splashes. */
  paddle(x, y, z) {
    this.smoke.emit(x + (Math.random() - 0.5) * 0.6, y, z + (Math.random() - 0.5) * 0.6, (Math.random() - 0.5) * 0.6, 1 + Math.random(), (Math.random() - 0.5) * 0.6,
      { life: 0.6, size: 0.15, size1: 0.5, color: [0.92, 0.97, 1], alpha: 0.5, grav: 9, drag: 0.5 });
  }

  explosion(x, y, z) {
    for (let i = 0; i < 90; i++) {
      const v = new THREE.Vector3().randomDirection().multiplyScalar(4 + Math.random() * 10);
      v.y = Math.abs(v.y) * 1.2;
      this.glow.emit(x, y + 0.8, z, v.x, v.y, v.z, { life: 0.5 + Math.random() * 0.7, size: 2.4, size1: 0.6, color: [5, 1.8 + Math.random(), 0.3], drag: 3 });
    }
    for (let i = 0; i < 40; i++) {
      const v = new THREE.Vector3().randomDirection().multiplyScalar(2 + Math.random() * 4);
      v.y = Math.abs(v.y) + 2;
      this.smoke.emit(x, y + 1, z, v.x, v.y, v.z, { life: 3 + Math.random() * 2, size: 2, size1: 9, color: [0.1, 0.1, 0.1], alpha: 0.6, drag: 1 });
    }
    this.sparks(x, y + 1, z, 50, 2.5);
    this.boom.position.set(x, y + 3, z);
    this.boomT = 1;
    this.shake = 1;
  }

  /** Lay a skid mark from the wheel's last position to this one. */
  skid(key, x, z, y = 0.02) {
    const last = this.lastSkid.get(key);
    this.lastSkid.set(key, { x, z, t: performance.now() });
    if (!last || performance.now() - last.t > 120) return;
    const dx = x - last.x, dz = z - last.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.05 || len > 3) return;
    const i = this.skidNext;
    this.skidNext = (i + 1) % this.skidN;
    this._q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(dx, dz));
    this._m.compose(this._p.set((x + last.x) / 2, y + 0.015, (z + last.z) / 2), this._q, this._s.set(1, 1, len + 0.05));
    this.skids.setMatrixAt(i, this._m);
    this.skids.instanceMatrix.needsUpdate = true;
  }

  endSkid(key) { this.lastSkid.delete(key); }

  update(dt) {
    this.glow.update(dt);
    this.smoke.update(dt);
    this.boomT = Math.max(0, this.boomT - dt * 1.4);
    this.boom.intensity = this.boomT * this.boomT * 900;
    this.shake = Math.max(0, this.shake - dt * 1.5);
  }
}
