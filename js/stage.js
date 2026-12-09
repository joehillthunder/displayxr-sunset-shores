// The 3D stage: one persistent canvas, woven by the DisplayXR inline-3D SDK when the browser and
// display support it, and rendered as ordinary 2D otherwise.
//
// Why a CAMERA rig: a chase camera follows the player on foot, in a car or in a helicopter, and the
// camera is state this game owns. The world is authored in metres. Convergence sits on the player
// (stage.focusDist = camera-to-player distance), so the car you drive rests on the glass, the city
// recedes behind it, and close traffic, sparks and rotor wash come toward you. The eye separation
// grows with the camera distance (ipdFactorFor), so the high helicopter camera still has depth;
// the Depth slider scales it. The eyes hang off the app camera and the rig is sent identity-posed
// every frame (the attach pattern), so a fast chase camera has no one-frame stereo lag.

import * as THREE from 'three';
import { createInline3D, inline3dDisplayModesSupported } from '@displayxr/inline3d';
import { EyeCamera, cameraRigFromCamera } from '@displayxr/inline3d/three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { clamp } from './util.js';

const MIN_CONVERGENCE = 0.6; // metres; comfort floor for the zero-disparity plane
const POP = 1.0; // convergence = camera-to-player distance: the car sits on the glass, the city recedes
const MAX_EYE_W = 3840; // per-eye backing-store cap: native for an 8K panel's eyes (7680 / 2)
// Dynamic resolution: when the frame rate sags the per-eye size steps down (never below this
// fraction of the cap) and climbs back when there is headroom, so ultra stays smooth.
const RES_MIN = 0.62, RES_LOW_FPS = 33, RES_HIGH_FPS = 52, RES_STEP = 0.08, RES_EVERY = 3;

/**
 * Film grade, run on the display-referred image after tone mapping: a gentle S-curve, teal
 * shadows and warm highlights, a little extra saturation and a soft vignette. Both eyes get the
 * identical grade (no grain, no aberration), so it never creates a left/right mismatch.
 */
const GradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uContrast: { value: 0.22 },
    uSat: { value: 1.12 },
    uShadow: { value: new THREE.Vector3(-0.012, 0.01, 0.03) },
    uHigh: { value: new THREE.Vector3(0.035, 0.012, -0.025) },
    uVignette: { value: 0.28 },
    uSharp: { value: 0.0 },
    uTexel: { value: new THREE.Vector2(1 / 1920, 1 / 1080) },
  },
  vertexShader: /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */`
uniform sampler2D tDiffuse;
uniform float uContrast, uSat, uVignette, uSharp;
uniform vec3 uShadow, uHigh;
uniform vec2 uTexel;
varying vec2 vUv;
void main() {
  vec4 t = texture2D(tDiffuse, vUv);
  vec3 c = clamp(t.rgb, 0.0, 1.0);
  if (uSharp > 0.0) {
    // contrast-adaptive sharpening (CAS-style): crisper edges and texture without ringing,
    // weaker where local contrast is already high
    vec3 n = clamp(texture2D(tDiffuse, vUv + vec2(0.0, uTexel.y)).rgb, 0.0, 1.0);
    vec3 s = clamp(texture2D(tDiffuse, vUv - vec2(0.0, uTexel.y)).rgb, 0.0, 1.0);
    vec3 e = clamp(texture2D(tDiffuse, vUv + vec2(uTexel.x, 0.0)).rgb, 0.0, 1.0);
    vec3 w = clamp(texture2D(tDiffuse, vUv - vec2(uTexel.x, 0.0)).rgb, 0.0, 1.0);
    vec3 mn = min(c, min(min(n, s), min(e, w)));
    vec3 mx = max(c, max(max(n, s), max(e, w)));
    vec3 amp = sqrt(clamp(min(mn, 1.0 - mx) / max(mx, 1e-4), 0.0, 1.0));
    vec3 k = -amp * mix(0.125, 0.2, uSharp);
    c = clamp((c + (n + s + e + w) * k) / (1.0 + 4.0 * k), 0.0, 1.0);
  }
  c = mix(c, c * c * (3.0 - 2.0 * c), uContrast);
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c += uShadow * (1.0 - smoothstep(0.0, 0.45, l)) + uHigh * smoothstep(0.45, 1.0, l);
  c = mix(vec3(l), c, uSat);
  vec2 d = vUv - 0.5;
  c *= 1.0 - uVignette * smoothstep(0.25, 0.85, dot(d, d) * 2.2);
  gl_FragColor = vec4(clamp(c, 0.0, 1.0), t.a);
}`,
};

/** Stereo strength for a follow camera `dist` metres from the player (63 mm eyes at 1). */
export function ipdFactorFor(dist, gain = 1) {
  return gain * clamp(dist / 3, 1, 6);
}

export class Stage {
  constructor(canvas) {
    this.canvas = canvas;
    this.woven = false;
    this.stereo = true;
    this.depthGain = 1;
    this.focusDist = 9;
    this.onTick = () => {};
    this.onModeChange = () => {};
    this.frames = 0;
    this.resScale = 1;
    this.adaptive = true;
    this.fpsAcc = 0; this.fpsN = 0;

    const r = (this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' }));
    // pixelRatio MUST be 1: layer.getViewport() reports backing-store pixels, and three would
    // multiply them again. The backing store is sized by hand (sizeToCanvas).
    r.setPixelRatio(1);
    r.autoClear = false;
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 0.95;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    // One shadow pass per frame, shared by both eyes.
    r.shadowMap.autoUpdate = false;

    this.scene = new THREE.Scene();
    // The app camera is IN the scene: the eye cameras hang off it (attach pattern), and three only
    // updates a parented camera through a scene traversal.
    this.cam = new THREE.PerspectiveCamera(55, 16 / 9, 0.3, 1400);
    this.scene.add(this.cam);
    this.eyes = [new EyeCamera(THREE), new EyeCamera(THREE)];
    this.rigScratch = {};
    window.addEventListener('resize', () => this.sizeToCanvas());
  }

  async start() {
    this.sizeToCanvas();
    try {
      this.wall = await createInline3D({ lazy: false });
    } catch (e) {
      console.warn('[shores] inline-3D unavailable', e);
    }
    if (!this.wall?.supported) {
      console.info('[shores] no inline-3D session: rendering 2D');
      this.monoLoop();
      return { woven: false, firstWoven: Promise.resolve({ woven: false }) };
    }
    this.woven = true;
    this.sizeToCanvas();
    for (const eye of this.eyes) this.cam.add(eye.camera);
    // The first rig goes in at construction so the very first located frame is already ours.
    this.handle = this.wall.addScene(this.canvas, (views, layer) => this.xrFrame(views, layer), {
      viewRig: this.currentRig(),
      onLayerLost: () => {
        console.warn('[shores] 3D layer lost: falling back to 2D');
        this.woven = false;
        this.sizeToCanvas();
        this.monoLoop();
        this.onModeChange(false);
      },
    });
    this.wall.on?.('renderingmodechange', (e) => {
      this.stereo = e.viewCount !== 1;
      this.onModeChange(this.stereo);
    });
    window.addEventListener('pagehide', () => this.wall?.close());
    console.info('[shores] inline-3D session live: addScene registered');
    setInterval(() => {
      const s = this.handle?.stats?.();
      if (s) console.info(`[shores] frames=${s.frames} monoFrames=${s.monoFrames} wovenState=${this.handle.wovenState ?? 'n/a'} buffer=${this.canvas.width}x${this.canvas.height}`);
    }, 5000);
    return { woven: true, firstWoven: this.handle.firstWoven };
  }

  get displayModesSupported() {
    return this.woven && inline3dDisplayModesSupported();
  }

  /** 2D/3D lens toggle (the display-modes sample's pattern). */
  async setStereo(on) {
    if (!this.displayModesSupported) return false;
    await this.wall.setStereoEnabled(on);
    this.stereo = on;
    this.onModeChange(on);
    return true;
  }

  setDepth(gain) {
    this.depthGain = clamp(gain, 0, 2);
  }

  currentRig() {
    const d = this.focusDist;
    return cameraRigFromCamera(THREE, this.cam, {
      convergence: Math.max(MIN_CONVERGENCE, d * POP),
      ipdFactor: ipdFactorFor(d, this.depthGain),
      attach: true,
      out: this.rigScratch,
    });
  }

  sizeToCanvas() {
    const dpr = window.devicePixelRatio || 1;
    let w = Math.max(1, Math.round((this.canvas.clientWidth || 960) * dpr));
    let h = Math.max(1, Math.round((this.canvas.clientHeight || 540) * dpr));
    // Both axes by one factor, so the eye split stays at exactly half the buffer.
    const s = Math.min(1, ((this.maxEyeW || MAX_EYE_W) * this.resScale) / w);
    w = Math.floor(w * s);
    h = Math.floor(h * s);
    // Woven: a DOUBLE-WIDTH side-by-side store (left eye | right eye) in the same CSS box.
    const bw = this.woven ? w * 2 : w;
    if (this.canvas.width !== bw || this.canvas.height !== h) this.renderer.setSize(bw, h, false);
    this.cam.aspect = w / h;
    this.cam.updateProjectionMatrix();
  }

  step() {
    const now = performance.now();
    const dt = this.last ? Math.min(0.05, (now - this.last) / 1000) : 1 / 60;
    this.last = now;
    this.adaptRes(now);
    this.onTick(dt);
    this.frames++;
  }

  /** Dynamic resolution: average the real frame time over a few seconds, then step the eye size. */
  adaptRes(now) {
    // skip the first seconds: shader compiles and texture uploads make loading look slow
    if (!this.adaptive || !this.fpsT0 || this.frames < 300) { this.fpsT0 = now; this.fpsN = 0; return; }
    this.fpsN++;
    const span = (now - this.fpsT0) / 1000;
    if (span < RES_EVERY) return;
    const fps = this.fpsN / span;
    this.fpsT0 = now; this.fpsN = 0;
    if (document.hidden) return;
    let next = this.resScale;
    if (fps < RES_LOW_FPS) next = Math.max(RES_MIN, next - (fps < 24 ? 2 : 1) * RES_STEP);
    else if (fps > RES_HIGH_FPS) next = Math.min(1, next + RES_STEP / 2);
    if (Math.abs(next - this.resScale) > 1e-3) {
      this.resScale = next;
      this.sizeToCanvas();
      console.info(`[shores] res ${Math.round(next * 100)}% fps=${fps.toFixed(1)} buffer=${this.canvas.width}x${this.canvas.height}`);
    }
  }

  xrFrame(views, layer) {
    // Validate BEFORE clearing: a short view list or a missing viewport must not become a dark tile.
    if (!views || views.length < 2 || !layer) return;
    const vps = views.map((v) => layer.getViewport(v));
    if (vps.some((vp) => !vp || vp.width <= 0 || vp.height <= 0)) return;
    this.step();
    this.handle.setViewRig(this.currentRig());
    this.scene.updateMatrixWorld();
    const r = this.renderer;
    r.shadowMap.needsUpdate = true;
    r.setScissorTest(false);
    r.clear();
    r.setScissorTest(true);
    for (let i = 0; i < 2; i++) {
      const vp = vps[i];
      r.setViewport(vp.x, vp.y, vp.width, vp.height);
      r.setScissor(vp.x, vp.y, vp.width, vp.height);
      this.eyes[i].setLocalFromView(views[i]);
      this.renderEye(this.eyes[i].camera, vp);
    }
    r.setScissorTest(false);
  }

  /**
   * Draw one eye (or the mono view) into the current viewport. With bloom on, the scene renders
   * into an HDR target and the composer's last pass writes into this viewport and scissor, which
   * is the pattern the music visualizer uses on the panel. Both eyes are the same size, so the
   * composer is rebuilt only when the size or the settings change.
   */
  renderEye(camera, vp) {
    const P = this.post;
    if (!P?.enabled) { this.renderer.render(this.scene, camera); return; }
    const key = `${vp.width}x${vp.height}:${P.samples}:${!!P.ao}:${!!P.grade}`;
    if (key !== this.composerKey) {
      this.composerKey = key;
      this.composer?.dispose?.();
      const rt = new THREE.WebGLRenderTarget(vp.width, vp.height, { type: THREE.HalfFloatType, samples: P.samples });
      this.composer = new EffectComposer(this.renderer, rt);
      this.composer.setPixelRatio(1);
      this.renderPass = new RenderPass(this.scene, camera);
      this.composer.addPass(this.renderPass);
      this.aoPass = null;
      if (P.ao) {
        // ground-truth AO: contact shadows where walls meet streets, under cars, in doorways
        this.aoPass = new GTAOPass(this.scene, camera, vp.width, vp.height);
        this.aoPass.updateGtaoMaterial({ radius: 1.4, distanceExponent: 1.6, thickness: 2, scale: 1.2, samples: 12 });
        this.aoPass.blendIntensity = 0.85;
        // The AO prepass draws the scene with its own depth/normal material, so it ignores each
        // mesh's own shader, opacity and blending. Glows, light streaks laid flat by a vertex
        // shader, and fade-to-0 blur discs (boat props, rotors) came out as solid black squares,
        // mostly over the water. A transparent mesh that writes no depth can't occlude anything
        // on screen either, so keep it out of the prepass (three hides only points and lines).
        const ao = this.aoPass, base = ao.overrideVisibility.bind(ao);
        ao.overrideVisibility = () => {
          base();
          ao.scene.traverse((o) => {
            const m = o.isMesh && (Array.isArray(o.material) ? o.material[0] : o.material);
            if (m && m.transparent && !m.depthWrite) o.visible = false;
          });
        };
        this.composer.addPass(this.aoPass);
      }
      this.bloomPass = new UnrealBloomPass(new THREE.Vector2(vp.width, vp.height), P.strength, P.radius, P.threshold);
      this.composer.addPass(this.bloomPass);
      this.composer.addPass(new OutputPass());
      this.gradePass = P.grade ? new ShaderPass(GradeShader) : null;
      if (this.gradePass) this.composer.addPass(this.gradePass);
      this.composer.setSize(vp.width, vp.height);
    }
    this.bloomPass.strength = P.strength;
    this.bloomPass.radius = P.radius;
    this.bloomPass.threshold = P.threshold;
    if (this.gradePass) {
      if (P.gradeU) for (const k in P.gradeU) this.gradePass.uniforms[k].value = P.gradeU[k];
      this.gradePass.uniforms.uSharp.value = P.sharpen ?? 0;
      this.gradePass.uniforms.uTexel.value.set(1 / vp.width, 1 / vp.height);
    }
    this.renderPass.camera = camera;
    if (this.aoPass) this.aoPass.camera = camera;
    this.composer.render();
  }

  monoLoop() {
    if (this.monoRunning) return;
    this.monoRunning = true;
    const loop = () => {
      if (this.woven) { this.monoRunning = false; return; }
      requestAnimationFrame(loop);
      this.step();
      const r = this.renderer;
      r.shadowMap.needsUpdate = true;
      r.setViewport(0, 0, this.canvas.width, this.canvas.height);
      r.clear();
      this.renderEye(this.cam, { x: 0, y: 0, width: this.canvas.width, height: this.canvas.height });
    };
    requestAnimationFrame(loop);
  }
}
