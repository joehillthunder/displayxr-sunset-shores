// People: one procedural, jointed figure used for the player and for pedestrians: sculpted
// torso and pelvis, tapered limbs, painted faces, eight hairstyles, layered clothes and a gait
// with heel-to-toe feet, counter-rotating shoulders and an idle breath.
//
// Pedestrians walk the sidewalk loop around their block, scatter when a car comes at them fast,
// and get knocked over (then back up, unhurt, and run) if one hits them: no blood, no weapons.
// The pool is kept around the player and recycled, so the city always feels busy.

import * as THREE from 'three';
import { clamp, rng, angleDiff } from './util.js';
import { ROADS, HALF_ROAD, N, SLAB_H, blockKind, mergeGeos } from './city.js';
import { Assets, RigAdapter, ClipDriver } from './assets.js';

const SKIN = [0xf1c27d, 0xe0ac69, 0xc68642, 0x8d5524, 0xffdbac, 0x6b4226, 0xd9a47a, 0x4a2c1d];
const HAIR = [0x1a1110, 0x2b1a12, 0x3b2314, 0x6a4e2e, 0xc9a96b, 0x8c3b1f, 0xb8b2a6, 0x0e0c0b];
const TOPS = [0xffffff, 0xf2efe6, 0xff6b6b, 0x4ecdc4, 0xffe66d, 0x1a535c, 0xf7a072, 0x9b5de5, 0x00bbf9, 0xf15bb5, 0x2b2d42, 0x06d6a0, 0xef476f, 0x8fb8de, 0xc9b79c];
const DENIM = [0x2c3e63, 0x3d5a80, 0x22283a, 0x5a7394, 0x1b1f2a];
const BOTTOMS = [0x2b2d42, 0xe0e0e0, 0x8d99ae, 0x5c4033, 0xc2b280, 0xf4f1de, 0x3a5a40];
const EYES = ['#3b2414', '#2a1a10', '#4f6d8a', '#4b6b3a', '#1c1410'];

// ── materials ───────────────────────────────────────────────────────────────────────────────
// Skin is a soft, slightly glossy dielectric; clothes are a physical material with sheen, which
// is what makes cotton and denim read as fabric instead of plastic at a glance.
const MATS = new Map();
function skinMat(hex) {
  const k = 'skin' + hex;
  if (!MATS.has(k)) MATS.set(k, new THREE.MeshPhysicalMaterial({ color: hex, roughness: 0.52, sheen: 0.25, sheenRoughness: 0.5, sheenColor: new THREE.Color(hex).lerp(new THREE.Color(0xff9a7a), 0.4) }));
  return MATS.get(k);
}
function cloth(hex, rough = 0.85) {
  const k = 'cloth' + hex + ':' + rough;
  if (!MATS.has(k)) MATS.set(k, new THREE.MeshPhysicalMaterial({ color: hex, roughness: rough, sheen: 0.7, sheenRoughness: 0.7, sheenColor: new THREE.Color(hex).lerp(new THREE.Color(0xffffff), 0.35) }));
  return MATS.get(k);
}
function mat(hex, rough = 0.75, metal = 0) {
  const k = hex + ':' + rough + ':' + metal;
  if (!MATS.has(k)) MATS.set(k, new THREE.MeshStandardMaterial({ color: hex, roughness: rough, metalness: metal }));
  return MATS.get(k);
}
function hairMat(hex) {
  const k = 'hair' + hex;
  if (!MATS.has(k)) MATS.set(k, new THREE.MeshPhysicalMaterial({ color: hex, roughness: 0.55, sheen: 1, sheenRoughness: 0.35, sheenColor: new THREE.Color(hex).lerp(new THREE.Color(0xffffff), 0.25) }));
  return MATS.get(k);
}

/**
 * A painted face on the head sphere: eyes with whites, irises and lids, brows in the hair
 * colour, a nose shadow and lips. The sphere's front (+z) is at u = 0.25 of its UVs.
 */
const FACES = new Map();
function faceMat(look) {
  const k = [look.skin, look.hair, look.eye, look.build, look.lips].join(':');
  if (FACES.has(k)) return FACES.get(k);
  const W = 512, H = 256;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  const skin = '#' + new THREE.Color(look.skin).getHexString();
  g.fillStyle = skin; g.fillRect(0, 0, W, H);
  const cx = W * 0.25, ey = H * 0.46, sep = 25;
  const shade = (x, y, rx, ry, col, a) => { g.save(); g.globalAlpha = a; g.fillStyle = col; g.beginPath(); g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); g.fill(); g.restore(); };
  // soft shading: eye sockets, under the nose, cheek warmth
  for (const s of [-1, 1]) { shade(cx + s * sep, ey + 1, 15, 9, '#000', 0.08); shade(cx + s * 30, ey + 26, 14, 9, '#d0605a', 0.08); }
  shade(cx, ey + 26, 9, 4, '#000', 0.12);
  // eyes
  for (const s of [-1, 1]) {
    const x = cx + s * sep;
    shade(x, ey, 9.5, 5, '#f4efe8', 1);
    shade(x + s * 0.5, ey, 4.6, 4.6, look.eye, 1);
    shade(x + s * 0.5, ey, 2, 2, '#050505', 1);
    shade(x + s * 0.5 - 1.5, ey - 1.6, 1.2, 1.2, '#ffffff', 0.9);
    g.strokeStyle = 'rgba(20,12,8,0.85)'; g.lineWidth = 2.2;
    g.beginPath(); g.ellipse(x, ey + 1, 10, 6.5, 0, Math.PI * 1.08, Math.PI * 1.92); g.stroke();
    // brow
    const hairCol = '#' + new THREE.Color(look.hair).getHexString();
    g.strokeStyle = hairCol; g.lineWidth = look.build === 'f' ? 2.6 : 3.6; g.lineCap = 'round';
    g.beginPath(); g.moveTo(x - s * 8, ey - 12); g.quadraticCurveTo(x + s * 2, ey - 16, x + s * 11, ey - 11); g.stroke();
  }
  // nose bridge highlight and nostrils
  shade(cx, ey + 12, 3, 10, '#fff', 0.08);
  shade(cx - 4, ey + 24, 2, 1.4, '#000', 0.35); shade(cx + 4, ey + 24, 2, 1.4, '#000', 0.35);
  // mouth
  const lip = look.lips || '#b5655a';
  shade(cx, ey + 40, 11, 3.2, lip, 0.9);
  g.strokeStyle = 'rgba(60,20,20,0.7)'; g.lineWidth = 1.4;
  g.beginPath(); g.moveTo(cx - 11, ey + 40); g.quadraticCurveTo(cx, ey + 42, cx + 11, ey + 40); g.stroke();
  if (look.build === 'm' && look.stubble) { g.globalAlpha = 0.18; g.fillStyle = '#1a1208'; g.beginPath(); g.ellipse(cx, ey + 44, 30, 16, 0, 0, Math.PI); g.fill(); g.globalAlpha = 1; }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  const m = new THREE.MeshPhysicalMaterial({ map: t, roughness: 0.5, sheen: 0.25, sheenRoughness: 0.5, sheenColor: new THREE.Color(look.skin).lerp(new THREE.Color(0xff9a7a), 0.4) });
  FACES.set(k, m);
  return m;
}

/** A round portrait for the HUD, cut from the same painted face the 3D head wears. */
export function portrait(look, size = 96) {
  const src = faceMat(look).map.image;
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d');
  g.beginPath(); g.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2); g.clip();
  g.fillStyle = '#' + new THREE.Color(look.hair).getHexString(); g.fillRect(0, 0, size, size);
  // the face sits at (128, 118) in the 512 × 256 head texture
  g.drawImage(src, 128 - 62, 118 - 70, 124, 150, size * 0.08, size * 0.12, size * 0.84, size * 1.0);
  g.fillStyle = '#' + new THREE.Color(look.hair).getHexString();
  g.beginPath(); g.ellipse(size / 2, size * 0.1, size * 0.48, size * 0.22, 0, 0, Math.PI * 2); g.fill();
  return c;
}

let PIP = null;
/** The witness marker: a bright "!" badge (one shared texture, faded per sprite). */
function pipMaterial() {
  if (!PIP) {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const g = c.getContext('2d');
    g.fillStyle = '#ffb000'; g.beginPath(); g.arc(64, 64, 58, 0, Math.PI * 2); g.fill();
    g.lineWidth = 8; g.strokeStyle = '#ffffff'; g.stroke();
    g.fillStyle = '#1a0d00'; g.font = '900 92px Arial'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('!', 64, 70);
    PIP = new THREE.CanvasTexture(c); PIP.colorSpace = THREE.SRGBColorSpace;
  }
  return new THREE.SpriteMaterial({ map: PIP, transparent: true, depthTest: true, toneMapped: false });
}

// ── geometry ────────────────────────────────────────────────────────────────────────────────
const G = {};
/** A tapered limb hanging down from its joint: radius r0 at the top, r1 at the bottom, round ends. */
function limb(r0, r1, len, seg = 14) {
  return mergeGeos([
    new THREE.CylinderGeometry(r0, r1, len, seg, 3).translate(0, -len / 2, 0),
    new THREE.SphereGeometry(r0, seg, 8, 0, Math.PI * 2, 0, Math.PI / 2),
    new THREE.SphereGeometry(r1, seg, 8, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2).translate(0, -len, 0),
  ]);
}
/** A body of revolution from (radius, height) pairs, squashed front-to-back. */
function lathe(profile, sx, sz, seg = 32) {
  return new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), seg).scale(sx, 1, sz);
}
/** Give a geometry one constant UV (a plain-skin spot on the face texture). */
function flatUV(geo, u = 0.75, v = 0.3) {
  const n = geo.attributes.position.count;
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(n * 2).map((_, i) => (i % 2 ? v : u)), 2));
  return geo;
}
/** A capsule between two points. */
function bone(a, b, r, seg = 8) {
  const d = new THREE.Vector3().subVectors(b, a), len = d.length();
  const geo = new THREE.CapsuleGeometry(r, Math.max(0.001, len), 4, seg);
  geo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()));
  return geo.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
}
const V = (x, y, z) => new THREE.Vector3(x, y, z);
/** Mirror a geometry across x, keeping the faces' winding (so it isn't drawn inside out). */
function mirrorX(geo) {
  const g = (geo.index ? geo.toNonIndexed() : geo.clone()).scale(-1, 1, 1);
  for (const a of Object.values(g.attributes)) {
    const n = a.itemSize, arr = a.array;
    for (let t = 0; t < arr.length; t += n * 3) for (let k = 0; k < n; k++) { const v = arr[t + n + k]; arr[t + n + k] = arr[t + 2 * n + k]; arr[t + 2 * n + k] = v; }
  }
  return g;
}
/** Smooth normals across duplicated seam/pole vertices after a geometry has been reshaped. */
function weldNormals(geo) {
  geo.computeVertexNormals();
  const p = geo.attributes.position, nm = geo.attributes.normal, groups = new Map();
  for (let i = 0; i < p.count; i++) {
    const k = `${p.getX(i).toFixed(4)},${p.getY(i).toFixed(4)},${p.getZ(i).toFixed(4)}`;
    (groups.get(k) || groups.set(k, []).get(k)).push(i);
  }
  const v = new THREE.Vector3();
  for (const ids of groups.values()) {
    if (ids.length < 2) continue;
    v.set(0, 0, 0);
    for (const i of ids) v.x += nm.getX(i), v.y += nm.getY(i), v.z += nm.getZ(i);
    v.normalize();
    for (const i of ids) nm.setXYZ(i, v.x, v.y, v.z);
  }
  return geo;
}
/**
 * The head: a sphere sculpted by moving its vertices along their direction (so the painted
 * face's UVs still line up): a brow ridge, eye sockets, cheekbones, a narrower jaw, a chin,
 * a hint of lips and a fuller back of the skull. The face looks down +z.
 */
function sculptHead() {
  const geo = new THREE.SphereGeometry(1, 44, 32);
  const p = geo.attributes.position;
  const b = (x, y, z, cx, cy, cz, r) => Math.exp(-((x - cx) ** 2 + (y - cy) ** 2 + (z - cz) ** 2) / (r * r));
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    let d = 0;
    for (const s of [-1, 1]) {
      d += 0.05 * b(x, y, z, s * 0.3, 0.25, 0.92, 0.2);    // brow ridge
      d -= 0.045 * b(x, y, z, s * 0.3, 0.1, 0.95, 0.13);   // eye socket
      d += 0.045 * b(x, y, z, s * 0.5, -0.12, 0.84, 0.22); // cheekbone
      d -= 0.035 * b(x, y, z, s * 0.78, 0.32, 0.5, 0.25);  // temple
    }
    d += 0.04 * b(x, y, z, 0, -0.62, 0.78, 0.2);  // chin
    d += 0.018 * b(x, y, z, 0, -0.37, 0.93, 0.1); // lips
    d += 0.035 * b(x, y, z, 0, 0.15, -0.95, 0.5); // back of the skull
    const t = Math.min(1, Math.max(0, (-0.05 - y) / 0.7)), jaw = 1 - 0.1 * t * t * (3 - 2 * t) * (0.4 + 0.6 * Math.max(0, z));
    for (const s of [-1, 1]) d += 0.025 * b(x, y, z, s * 0.55, -0.5, 0.6, 0.22); // jaw angle
    p.setXYZ(i, x * (1 + d) * jaw, y * (1 + d), z * (1 + d));
  }
  geo.scale(0.105 * 0.9, 0.105 * 1.1, 0.105);
  return weldNormals(geo);
}
/**
 * A relaxed left hand (on the figure's +x side): a palm facing the thigh, four two-jointed
 * fingers curling toward it and an opposable thumb in front. The right hand is its mirror.
 */
function handGeo() {
  const parts = [
    new THREE.CapsuleGeometry(0.03, 0.035, 4, 12).scale(0.55, 1, 1.18).translate(0, -0.05, 0), // palm
    new THREE.SphereGeometry(0.02, 10, 8).scale(0.7, 1.1, 1).translate(-0.006, -0.05, 0.022),  // thumb pad
  ];
  const L = [0.046, 0.052, 0.049, 0.039];
  L.forEach((len, i) => {
    const z = 0.024 - i * 0.016, r = i === 3 ? 0.0075 : 0.0085;
    const a = V(-0.002, -0.085, z);
    const k1 = V(-0.002 - Math.sin(0.25) * len * 0.55, -0.085 - Math.cos(0.25) * len * 0.55, z);
    const k2 = V(k1.x - Math.sin(0.8) * len * 0.45, k1.y - Math.cos(0.8) * len * 0.45, z);
    parts.push(bone(a, k1, r, 10), bone(k1, k2, r * 0.92, 10));
  });
  const t0 = V(-0.008, -0.035, 0.03), t1 = V(-0.018, -0.07, 0.045), t2 = V(-0.03, -0.095, 0.042);
  parts.push(bone(t0, t1, 0.011, 10), bone(t1, t2, 0.0095, 10));
  return mergeGeos(parts);
}
/** Front-surface depth of a lathe profile at height y (for buttons and lapels). */
function frontZ(profile, sz, y) {
  for (let i = 1; i < profile.length; i++) {
    const [r0, y0] = profile[i - 1], [r1, y1] = profile[i];
    if (y >= y0 && y <= y1) return (r0 + ((y - y0) / (y1 - y0)) * (r1 - r0)) * sz;
  }
  return 0.1;
}
/**
 * Clumps of hair over the cap: flattened ellipsoids lying on the scalp and combed backward,
 * which break the smooth helmet into locks that catch the light.
 */
function hairClumps(seed, n, rad, { top = 0.42, size = 0.032, fringe = 0 } = {}) {
  const r = rng(seed), out = [];
  const q = new THREE.Quaternion(), up = V(0, 1, 0);
  for (let i = 0; i < n + fringe; i++) {
    const front = i >= n;
    const th = front ? 0.3 + r() * 0.12 : r() * Math.PI * top;        // angle from the crown
    const ph = front ? Math.PI / 2 + (r() - 0.5) * 1.6 : r() * Math.PI * 2;
    const dir = V(Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph));
    if (!front && dir.z > 0.55 && dir.y < 0.75) continue; // keep the forehead clear
    const s = size * (0.75 + r() * 0.5);
    const g = new THREE.SphereGeometry(s, 8, 6).scale(0.8, 0.42, 1.9);
    // lie flat on the scalp, long axis combed back (or down over the brow for the fringe)
    q.setFromUnitVectors(up, dir);
    g.applyQuaternion(q);
    g.rotateY((r() - 0.5) * 0.5);
    const p = dir.multiply(V(rad * 0.92, rad * 1.1, rad * 1.02));
    out.push(g.translate(p.x, p.y + 0.012, p.z - 0.008));
  }
  return out;
}
/** Long hair as separate locks falling down the back, not one slab. */
function locks(seed, n, len, { width = 0.17, z = -0.075, y = -0.02 } = {}) {
  const r = rng(seed), out = [];
  for (let i = 0; i < n; i++) {
    const u = i / (n - 1) - 0.5;
    const x = u * width, zz = z - Math.cos(u * Math.PI) * 0.03;
    const l = len * (0.85 + r() * 0.3);
    out.push(bone(V(x * 0.8, y + 0.07, zz + 0.01), V(x * 1.15 + (r() - 0.5) * 0.02, y - l, zz - 0.02 - r() * 0.02), 0.026 + r() * 0.008, 7));
  }
  return out;
}
function geos() {
  if (G.ready) return G;
  G.ready = true;
  const PM = [[0.001, -0.02], [0.15, 0], [0.158, 0.08], [0.15, 0.2], [0.168, 0.31], [0.19, 0.41], [0.185, 0.48], [0.13, 0.535], [0.06, 0.56], [0.001, 0.565]];
  const PF = [[0.001, -0.02], [0.158, 0], [0.16, 0.07], [0.128, 0.2], [0.145, 0.3], [0.158, 0.38], [0.152, 0.46], [0.11, 0.52], [0.055, 0.545], [0.001, 0.55]];
  G.torsoM = lathe(PM, 1.12, 0.66);
  G.torsoF = lathe(PF, 1.1, 0.68);
  // clothing detail merged into the torso so it costs no extra draw: a ribbed crew collar on
  // tees, a shirt collar and buttons, jacket lapels and a hem
  G.torsoTop = {};
  for (const [key, base, prof, sz, top, cy] of [['M', G.torsoM, PM, 0.66, 0.535, 0.553], ['F', G.torsoF, PF, 0.68, 0.52, 0.537]]) {
    const ring = (r, tube, y) => new THREE.TorusGeometry(r, tube, 6, 28).rotateX(Math.PI / 2).translate(0, y, 0.002);
    const buttons = [0.44, 0.36, 0.28, 0.2, 0.12].map((y) => new THREE.SphereGeometry(0.0065, 6, 4).scale(1, 1, 0.5).translate(0, y, frontZ(prof, sz, y) + 0.002));
    const lapel = (s) => {
      const a = V(s * 0.075, top - 0.02, frontZ(prof, sz, top - 0.02) - 0.005), b = V(s * 0.02, 0.24, frontZ(prof, sz, 0.24) + 0.004);
      const g = new THREE.BoxGeometry(0.042, a.distanceTo(b), 0.012);
      g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), a.clone().sub(b).normalize()));
      return g.translate((a.x + b.x) / 2 + s * 0.012, (a.y + b.y) / 2, (a.z + b.z) / 2 + 0.006);
    };
    const hem = new THREE.TorusGeometry(prof[1][0] * 1.0, 0.009, 5, 32).rotateX(Math.PI / 2).scale(key === 'M' ? 1.12 : 1.1, 1, sz).translate(0, 0.01, 0);
    G.torsoTop[key] = {
      tee: mergeGeos([base, ring(0.058, 0.01, cy), hem]),
      tank: mergeGeos([base, hem]),
      shirt: mergeGeos([base, ring(0.061, 0.015, cy), hem, ...buttons]),
      jacket: mergeGeos([base, ring(0.066, 0.018, cy - 0.006), lapel(1), lapel(-1), hem]),
    };
  }
  G.pelvisM = lathe([[0.001, -0.1], [0.11, -0.09], [0.16, -0.04], [0.162, 0.04], [0.152, 0.1], [0.001, 0.1]], 1.12, 0.7);
  G.pelvisF = lathe([[0.001, -0.1], [0.12, -0.09], [0.175, -0.04], [0.172, 0.03], [0.16, 0.1], [0.001, 0.1]], 1.12, 0.72);
  G.neck = new THREE.CylinderGeometry(0.048, 0.056, 0.12, 12).translate(0, 0.02, 0);
  G.head = sculptHead();
  // nose (bridge, tip and nostril wings), ears with a rim, and the jaw: they share the head's
  // skin but read the plain-skin corner of the face map
  const ear = (s) => [
    new THREE.SphereGeometry(0.022, 12, 8).scale(0.4, 1, 0.75).translate(s * 0.092, 0.004, -0.006),
    new THREE.TorusGeometry(0.016, 0.0045, 5, 14, Math.PI * 1.4).rotateZ(-0.7 * Math.PI / 2).rotateY(s * Math.PI / 2).scale(1, 1.25, 1).translate(s * 0.097, 0.006, -0.006),
  ];
  G.headBits = flatUV(mergeGeos([
    bone(V(0, 0.014, 0.1), V(0, -0.014, 0.113), 0.0075, 10),
    new THREE.SphereGeometry(0.0105, 12, 8).scale(1, 0.9, 1).translate(0, -0.017, 0.111),
    new THREE.SphereGeometry(0.0062, 8, 6).scale(1.1, 0.75, 1).translate(0.0095, -0.022, 0.105),
    new THREE.SphereGeometry(0.0062, 8, 6).scale(1.1, 0.75, 1).translate(-0.0095, -0.022, 0.105),
    ...ear(1), ...ear(-1),
  ]));
  G.upperArm = limb(0.048, 0.04, 0.27);
  G.foreArm = limb(0.039, 0.031, 0.24);
  G.handL = handGeo();
  G.handR = mirrorX(G.handL);
  G.shoulder = new THREE.SphereGeometry(0.056, 16, 12).scale(1, 0.85, 0.95);
  G.sleeveShort = limb(0.053, 0.056, 0.12).translate(0, -0.025, 0);
  G.sleeveUpper = limb(0.053, 0.05, 0.26).translate(0, -0.01, 0);
  G.sleeveFore = mergeGeos([limb(0.049, 0.042, 0.23), new THREE.TorusGeometry(0.043, 0.008, 5, 18).rotateX(Math.PI / 2).translate(0, -0.215, 0)]);
  G.thigh = limb(0.085, 0.058, 0.44);
  G.shin = limb(0.056, 0.042, 0.42);
  G.trouserThigh = limb(0.092, 0.066, 0.44);
  G.trouserShin = limb(0.064, 0.058, 0.4);
  G.shortsLeg = limb(0.098, 0.085, 0.2);
  G.shoe = mergeGeos([
    new THREE.SphereGeometry(0.055, 16, 10).scale(0.95, 0.6, 2.1).translate(0, -0.015, 0.05),
    new THREE.SphereGeometry(0.05, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.9, 1.1).translate(0, -0.02, -0.025), // heel counter
  ]);
  // the sole (rounded slab with a toe spring) and the laces share one contrasting material
  G.sole = mergeGeos([
    new THREE.CapsuleGeometry(0.05, 0.16, 3, 12).rotateX(Math.PI / 2).scale(1.04, 0.26, 1).translate(0, -0.04, 0.05),
    ...[0.045, 0.07, 0.095].map((z) => new THREE.BoxGeometry(0.05, 0.006, 0.008).rotateX(-0.45).translate(0, -0.013 + 0.033 * Math.sqrt(1 - ((z - 0.05) / 0.1155) ** 2), z)),
  ]);
  // a belt around the waistband, with a buckle at the front
  G.belt = mergeGeos([
    new THREE.CylinderGeometry(0.165, 0.167, 0.036, 32, 1, true).scale(1.12, 1, 0.71).translate(0, 0.05, 0),
    new THREE.BoxGeometry(0.045, 0.032, 0.008).translate(0, 0.05, 0.121),
  ]);
  G.skirt = new THREE.CylinderGeometry(0.17, 0.27, 0.42, 24, 1, true).scale(1.1, 1, 0.8).translate(0, -0.23, 0);
  G.dressSkirt = new THREE.CylinderGeometry(0.17, 0.3, 0.55, 24, 1, true).scale(1.1, 1, 0.8).translate(0, -0.3, 0);
  // hair styles
  const cap = (r, len, back = -0.5) => new THREE.SphereGeometry(r * 0.965, 26, 14, 0, Math.PI * 2, 0, Math.PI * len).scale(0.92, 1.1, 1.02).rotateX(back);
  const curls = (seed, n, rad, sz) => {
    const r = rng(seed);
    return Array.from({ length: n }, () => {
      const th = r() * 1.45, ph = r() * Math.PI * 2;
      const d = V(Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph));
      if (d.z > 0.6 && d.y < 0.7) d.z *= -1; // keep the face clear
      return new THREE.SphereGeometry(sz * (0.8 + r() * 0.4), 8, 6).translate(d.x * rad * 0.92, d.y * rad * 1.1 + 0.012, d.z * rad - 0.015);
    });
  };
  G.hair = {
    short: mergeGeos([cap(0.112, 0.5).translate(0, 0.012, -0.008), ...hairClumps(11, 26, 0.113, { top: 0.44, size: 0.03, fringe: 4 })]),
    buzz: cap(0.108, 0.48).translate(0, 0.006, -0.004),
    curly: mergeGeos([cap(0.116, 0.52).translate(0, 0.012, -0.01), ...curls(5, 44, 0.112, 0.026)]),
    long: mergeGeos([cap(0.114, 0.55, -0.55).translate(0, 0.01, -0.01), ...hairClumps(21, 18, 0.115, { top: 0.4, size: 0.03, fringe: 3 }), ...locks(23, 9, 0.2)]),
    bob: mergeGeos([cap(0.116, 0.6, -0.6).translate(0, 0.008, -0.008), ...hairClumps(31, 16, 0.117, { top: 0.4, size: 0.03, fringe: 5 }), ...locks(33, 7, 0.05, { width: 0.2, y: -0.01, z: -0.06 })]),
    bun: mergeGeos([cap(0.112, 0.52).translate(0, 0.012, -0.008), ...hairClumps(41, 18, 0.113, { top: 0.42, size: 0.028 }), new THREE.SphereGeometry(0.048, 14, 10).translate(0, 0.1, -0.085), new THREE.TorusGeometry(0.044, 0.008, 6, 18).rotateX(0.9).translate(0, 0.09, -0.07)]),
    ponytail: mergeGeos([cap(0.112, 0.52).translate(0, 0.012, -0.008), ...hairClumps(51, 18, 0.113, { top: 0.42, size: 0.028 }),
      new THREE.TorusGeometry(0.022, 0.007, 6, 14).rotateX(Math.PI / 2 - 0.4).translate(0, 0.0, -0.125),
      bone(V(0, -0.005, -0.13), V(0, -0.1, -0.16), 0.028, 9), bone(V(0, -0.1, -0.16), V(0, -0.22, -0.155), 0.022, 9)]),
  };
  G.capHat = mergeGeos([cap(0.118, 0.42, -0.25).translate(0, 0.02, 0), new THREE.CylinderGeometry(0.09, 0.09, 0.012, 20, 1, false, -Math.PI / 2, Math.PI).scale(1, 1, 0.9).translate(0, 0.045, 0.09)]);
  G.shades = mergeGeos([
    new THREE.SphereGeometry(0.026, 12, 8).scale(1.25, 0.8, 0.35).translate(0.036, 0.02, 0.098),
    new THREE.SphereGeometry(0.026, 12, 8).scale(1.25, 0.8, 0.35).translate(-0.036, 0.02, 0.098),
    new THREE.BoxGeometry(0.2, 0.008, 0.008).translate(0, 0.03, 0.095),
  ]);
  G.bag = new THREE.BoxGeometry(0.1, 0.32, 0.26).translate(0, -0.05, 0);
  G.strap = new THREE.TorusGeometry(0.24, 0.008, 4, 32, Math.PI).rotateZ(Math.PI / 2 + 0.6).scale(1, 1, 0.55);
  return G;
}

export function randomLook(r = Math.random) {
  const pick = (a) => a[Math.floor(r() * a.length)];
  const build = r() < 0.5 ? 'f' : 'm';
  const look = {
    build, skin: pick(SKIN), hair: pick(HAIR), eye: pick(EYES), shoes: pick([0xffffff, 0x222222, 0x8b5a2b, 0xff6b6b, 0xd9d4c7, 0x2e4057]),
    h: build === 'f' ? 0.93 + r() * 0.08 : 0.98 + r() * 0.1,
    hairStyle: build === 'f' ? pick(['long', 'long', 'bun', 'ponytail', 'bob', 'curly']) : pick(['short', 'short', 'buzz', 'curly', 'bald']),
    topType: pick(['tee', 'tee', 'tank', 'shirt', 'jacket']), top: pick(TOPS), inner: pick([0xffffff, 0x222222, 0xf2efe6]),
    bottomType: pick(['jeans', 'jeans', 'trousers', 'shorts']), bottom: pick(BOTTOMS),
    hat: r() < 0.14, hatColor: pick(TOPS), shades: r() < 0.3, bag: r() < 0.22, bagColor: pick([0x6b3e26, 0x222222, 0xc9a37a, 0x9b2335]),
    stubble: r() < 0.4, lips: build === 'f' && r() < 0.6 ? pick(['#b5465a', '#c0605a', '#9e3b4a']) : '#a8645a',
  };
  if (build === 'f' && r() < 0.35) look.bottomType = pick(['skirt', 'dress']);
  if (look.bottomType === 'jeans') look.bottom = pick(DENIM);
  if (look.hairStyle === 'bald') look.hat = r() < 0.3;
  return look;
}

/** Fill in fields that older look objects (the hero's) don't have. */
function normLook(l) {
  return {
    build: 'm', eye: '#3b2414', hairStyle: l.longHair ? 'long' : 'short', topType: 'tee', inner: 0xffffff,
    bottomType: 'jeans', hat: false, shades: false, bag: false, stubble: false, ...l,
  };
}

/**
 * A jointed figure: root at the feet, pelvis → chest → neck/head, shoulders → elbows → hands,
 * hips → knees → feet. Proportions are adult (about 7.5 heads tall); women and men get
 * different torso and pelvis profiles. Clothing is layered over the limbs: short or long
 * sleeves, jeans, shorts, a skirt or a dress, plus hats, sunglasses and shoulder bags.
 */
export function buildPerson(lookIn) {
  const look = normLook(lookIn);
  const g = geos();
  const F = look.build === 'f';
  const root = new THREE.Group();
  const pose = new THREE.Group(); // tilted as a whole when knocked down
  root.add(pose);
  pose.scale.setScalar(look.h * 0.94); // ~1.62–1.76 m women, 1.72–1.9 m men
  // Only the big volumes cast shadows (torso, pelvis, legs, head, skirts): hands, shoes, hair,
  // sleeves and accessories don't change the shadow's shape but would double the shadow pass.
  const BIG = new Set();
  const meshes = []; // everything drawn, so a rigged model can hide it
  const add = (geo, m, parent, x = 0, y = 0, z = 0) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = BIG.has(geo); parent.add(o); meshes.push(o); return o; };
  for (const k of ['torsoM', 'torsoF', 'pelvisM', 'pelvisF', 'head', 'thigh', 'shin', 'trouserThigh', 'trouserShin', 'skirt', 'dressSkirt']) BIG.add(g[k]);
  for (const v of Object.values(g.torsoTop)) for (const t of Object.values(v)) BIG.add(t);
  const skin = skinMat(look.skin);
  const top = look.bottomType === 'dress' ? cloth(look.top) : cloth(look.top, look.topType === 'jacket' ? 0.7 : 0.85);
  const bottom = cloth(look.bottom, look.bottomType === 'jeans' ? 0.9 : 0.8);

  const hips = new THREE.Group(); hips.position.y = 0.93; pose.add(hips);
  const pelvisMat = look.bottomType === 'skirt' || look.bottomType === 'dress' ? (look.bottomType === 'dress' ? top : bottom) : bottom;
  add(F ? g.pelvisF : g.pelvisM, pelvisMat, hips);
  if (look.bottomType === 'skirt') add(g.skirt, bottom, hips, 0, 0.04, 0);
  if (look.bottomType === 'dress') add(g.dressSkirt, top, hips, 0, 0.06, 0);
  if (look.bottomType === 'jeans' || look.bottomType === 'trousers' || look.bottomType === 'shorts') add(g.belt, mat(look.belt ?? 0x2a1d16, 0.55), hips);

  const chest = new THREE.Group(); chest.position.y = 0.08; hips.add(chest);
  add((g.torsoTop[F ? 'F' : 'M'][look.topType] || (F ? g.torsoF : g.torsoM)), top, chest);
  if (look.topType === 'jacket') {
    // an open jacket: a contrasting shirt panel down the front
    add(new THREE.ShapeGeometry(new THREE.Shape([new THREE.Vector2(-0.045, 0.5), new THREE.Vector2(0.045, 0.5), new THREE.Vector2(0.018, 0.12), new THREE.Vector2(-0.018, 0.12)])).translate(0, 0, 0.118), cloth(look.inner), chest);
  }
  if (look.bag) {
    add(g.strap, mat(0x2a1f18, 0.7), chest, 0, 0.3, 0.0);
    add(g.bag, mat(look.bagColor, 0.5), chest, F ? 0.2 : -0.2, 0.02, -0.02);
  }

  const neck = new THREE.Group(); neck.position.y = 0.55; chest.add(neck);
  add(g.neck, skin, neck);
  const head = new THREE.Group(); head.position.y = 0.17; neck.add(head);
  head.scale.setScalar(1.07);
  add(g.head, faceMat(look), head, 0, 0, 0);
  add(g.headBits, skin, head);
  if (look.hairStyle !== 'bald') add(g.hair[look.hairStyle] || g.hair.short, hairMat(look.hair), head);
  if (look.hat) add(g.capHat, cloth(look.hatColor, 0.8), head);
  if (look.shades) add(g.shades, mat(0x0a0a0c, 0.08, 0.6), head);

  const limbs = {};
  const sw = F ? 0.178 : 0.2;
  for (const [s, name] of [[1, 'L'], [-1, 'R']]) {
    const sh = new THREE.Group(); sh.position.set(s * sw, 0.455, 0); chest.add(sh);
    // a rounded shoulder that hides the seam between torso and arm
    add(g.shoulder, look.topType === 'tank' ? skin : top, chest, s * (sw - 0.02), 0.455, 0);
    const longSleeve = look.topType === 'shirt' || look.topType === 'jacket';
    // limbs fully under cloth aren't drawn at all
    if (longSleeve) add(g.sleeveUpper, top, sh, 0, 0.01, 0);
    else add(g.upperArm, skin, sh);
    if (look.topType === 'tee') add(g.sleeveShort, top, sh, 0, 0.01, 0);
    const el = new THREE.Group(); el.position.y = -0.28; sh.add(el);
    if (longSleeve) add(g.sleeveFore, top, el);
    else add(g.foreArm, skin, el);
    const hand = new THREE.Group(); hand.position.y = -0.25; el.add(hand);
    add(s === 1 ? g.handL : g.handR, skin, hand);

    const hp = new THREE.Group(); hp.position.set(s * (F ? 0.088 : 0.092), -0.04, 0); hips.add(hp);
    const bare = look.bottomType === 'shorts' || look.bottomType === 'skirt' || look.bottomType === 'dress';
    if (bare) add(g.thigh, skin, hp);
    if (look.bottomType === 'shorts') add(g.shortsLeg, bottom, hp, 0, 0.02, 0);
    if (!bare) add(g.trouserThigh, bottom, hp);
    const kn = new THREE.Group(); kn.position.y = -0.45; hp.add(kn);
    if (bare) add(g.shin, skin, kn);
    else add(g.trouserShin, bottom, kn, 0, -0.01, 0);
    const ft = new THREE.Group(); ft.position.y = -0.39; kn.add(ft);
    add(g.shoe, mat(look.shoes, 0.55), ft);
    add(g.sole, mat(new THREE.Color(look.shoes).getHSL({}).l > 0.6 ? 0x5a4636 : 0xf2efe6, 0.8), ft);
    limbs['arm' + name] = sh; limbs['elbow' + name] = el; limbs['hand' + name] = hand;
    limbs['hip' + name] = hp; limbs['knee' + name] = kn; limbs['foot' + name] = ft;
  }
  return { root, pose, hips, chest, neck, head, limbs, meshes, female: F };
}

export class Person {
  constructor(look, { x = 0, z = 0, yaw = 0 } = {}) {
    this.look = look;
    this.model = buildPerson(look);
    this.group = this.model.root;
    this.x = x; this.z = z; this.y = SLAB_H; this.yaw = yaw;
    this.vx = 0; this.vz = 0; this.vy = 0;
    this.phase = Math.random() * 6;
    this.breath = Math.random() * 6;
    this.down = 0; // seconds left lying down
    this.spin = 0;
    this.grounded = true;
    this.radius = 0.35;
    // parkour pose inputs (set by parkour.js for the hero; zero for everyone else)
    this.spinX = 0; this.spinZ = 0; this.tuck = 0; this.mantle = 0; this.climbing = false; this.climbPhase = 0;
  }

  /**
   * Gait from horizontal speed: legs swing from the hip with the knee folding on the forward
   * pass, the foot rolls heel-to-toe, arms swing opposite with the elbows bent, the pelvis twists
   * and sways while the chest counter-rotates, and the body bobs twice per stride. Standing
   * still, people breathe and shift their weight.
   */
  animate(dt) {
    this.lastDt = dt;
    const sp = Math.hypot(this.vx, this.vz);
    const M = this.model, L = M.limbs, P = M.pose;
    this.breath += dt;
    if (this.riding) { this.ridePose(); return; }
    if (this.swimming) { this.swimPose(dt, sp); return; }
    if (this.down > 0) {
      if (this.phone) { this.phone.visible = false; this.pip.visible = false; }
      P.rotation.x += (-Math.PI / 2 - P.rotation.x) * Math.min(1, dt * 6);
      P.position.set(0, 0.15, 0); P.rotation.z = 0;
      for (const k of ['armL', 'armR']) L[k].rotation.x = -2.6;
      return;
    }
    P.rotation.x *= Math.exp(-dt * 6);
    P.rotation.z *= Math.exp(-dt * 10);
    P.position.y = 0;
    const run = clamp((sp - 2.6) / 2.5, 0, 1);
    const sprint = clamp((sp - 5.5) / 2.5, 0, 1); // full sprint: high knees, pumping arms, more lean
    this.phase += dt * (sp < 0.2 ? 0 : 3.6 + sp * 1.05);
    const a = clamp(sp / 1.6, 0, 1) * (0.5 + run * 0.4);
    const s = Math.sin(this.phase), c = Math.cos(this.phase);
    L.hipL.rotation.x = -s * a; L.hipR.rotation.x = s * a;
    // the knee folds while the leg swings forward, and only a little in stance
    L.kneeL.rotation.x = (Math.max(0, c) * 1.2 + 0.08) * a * (1 + run * 0.6 + sprint * 0.45);
    L.kneeR.rotation.x = (Math.max(0, -c) * 1.2 + 0.08) * a * (1 + run * 0.6 + sprint * 0.45);
    if (sprint > 0) { L.hipL.rotation.x -= Math.max(0, s) * 0.35 * sprint; L.hipR.rotation.x -= Math.max(0, -s) * 0.35 * sprint; }
    L.footL.rotation.x = -Math.max(0, -s) * 0.4 * a + Math.max(0, s) * 0.25 * a;
    L.footR.rotation.x = -Math.max(0, s) * 0.4 * a + Math.max(0, -s) * 0.25 * a;
    L.armL.rotation.x = s * a * (0.85 + sprint * 0.35); L.armR.rotation.x = -s * a * (0.85 + sprint * 0.35);
    L.armL.rotation.z = 0.06 + run * 0.1; L.armR.rotation.z = -0.06 - run * 0.1;
    L.elbowL.rotation.x = -(0.18 + a * 0.35 + run * 0.9 + Math.max(0, s) * 0.25 * a);
    L.elbowR.rotation.x = -(0.18 + a * 0.35 + run * 0.9 + Math.max(0, -s) * 0.25 * a);
    // pelvis twist and sway, chest counter-twist, a forward lean when running
    M.hips.rotation.y = s * 0.13 * a;
    M.hips.rotation.z = c * 0.035 * a;
    M.chest.rotation.y = -s * 0.2 * a;
    M.chest.rotation.x = 0.03 + run * 0.18 + sprint * 0.12;
    M.neck.rotation.x = -run * 0.12;
    // idle: breathing and a slow weight shift
    const idle = 1 - clamp(sp / 0.6, 0, 1);
    M.chest.scale.set(1, 1 + Math.sin(this.breath * 1.6) * 0.008 * idle, 1);
    M.hips.rotation.z += Math.sin(this.breath * 0.35) * 0.025 * idle;
    M.head.rotation.y = Math.sin(this.breath * 0.23) * 0.35 * idle;
    if (!this.grounded && !this.climbing) { L.hipL.rotation.x = -0.6; L.kneeL.rotation.x = 1.1; L.armL.rotation.x = L.armR.rotation.x = -2.4; }
    M.hips.position.y = 0.93 - (1 - Math.abs(c)) * 0.025 * a + Math.abs(c) * 0.02 * a * run;
    this.parkourPose();
    this.callPose();
  }

  /** A witness on the phone: hand to the ear, a glowing handset, a "!" over the head. */
  callPose() {
    const on = this.calling > 0;
    if (on) {
      const L = this.model.limbs;
      L.armR.rotation.set(-0.35, 0, -0.42); L.elbowR.rotation.x = -2.55;
      this.model.head.rotation.y = 0.15;
      if (!this.phone) {
        this.phone = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.13, 0.07), new THREE.MeshBasicMaterial({ color: new THREE.Color(0x9fe8ff).multiplyScalar(2.5), toneMapped: false }));
        this.phone.position.set(0.02, -0.07, 0.03);
        L.handR.add(this.phone);
        this.pip = new THREE.Sprite(pipMaterial());
        this.pip.scale.set(0.55, 0.55, 1);
        this.pip.position.y = 2.25;
        this.group.add(this.pip);
      }
      this.pip.material.opacity = 0.65 + 0.35 * Math.sin(this.breath * 9);
      this.pip.position.y = 2.25 + Math.sin(this.breath * 4) * 0.06;
    }
    if (this.phone) { this.phone.visible = on; this.pip.visible = on; }
  }

  /** Aboard a boat: seated at the wheel, or standing on a jet ski gripping the bars. */
  ridePose() {
    const M = this.model, L = M.limbs, P = M.pose;
    P.rotation.set(0, 0, 0); P.position.set(0, 0, 0);
    M.hips.rotation.set(0, 0, 0); M.chest.rotation.set(0.12, 0, 0); M.neck.rotation.x = -0.1; M.head.rotation.set(0, 0, 0);
    L.hipL.rotation.z = L.hipR.rotation.z = 0;
    if (this.riding === 'lounge') {
      // stretched out: lying back, legs out along the lounger, hands behind the head
      M.hips.position.y = 0.42;
      M.chest.rotation.x = -1.15; M.neck.rotation.x = 0.35;
      L.hipL.rotation.x = L.hipR.rotation.x = -1.5; L.kneeL.rotation.x = 0.15; L.kneeR.rotation.x = 0.35;
      L.footL.rotation.x = L.footR.rotation.x = 0.3;
      L.armL.rotation.set(-2.7, 0, 0.5); L.armR.rotation.set(-2.7, 0, -0.5);
      L.elbowL.rotation.x = L.elbowR.rotation.x = -2.2;
      return;
    }
    if (this.riding === 'bench') {
      M.hips.position.y = 0.47;
      M.chest.rotation.x = -0.12; M.neck.rotation.x = 0.05;
      L.hipL.rotation.x = L.hipR.rotation.x = -1.5; L.kneeL.rotation.x = L.kneeR.rotation.x = 1.5;
      L.footL.rotation.x = L.footR.rotation.x = 0;
      L.armL.rotation.set(-0.9, 0, 0.25); L.armR.rotation.set(-0.9, 0, -0.25);
      L.elbowL.rotation.x = L.elbowR.rotation.x = -0.8;
      return;
    }
    if (this.riding === 'straddle') {
      // astride a jet ski: knees out round the seat, feet in the footwells, hands on the bars
      M.hips.position.y = 0.52;
      L.hipL.rotation.x = L.hipR.rotation.x = -1.05; L.hipL.rotation.z = 0.32; L.hipR.rotation.z = -0.32;
      L.kneeL.rotation.x = L.kneeR.rotation.x = 1.55;
      L.footL.rotation.x = L.footR.rotation.x = 0.25;
      M.chest.rotation.x = 0.3;
      L.armL.rotation.set(-1.15, 0, 0.32); L.armR.rotation.set(-1.15, 0, -0.32);
      L.elbowL.rotation.x = L.elbowR.rotation.x = -0.45;
    } else if (this.riding === 'stand') {
      M.hips.position.y = 0.82;
      L.hipL.rotation.x = L.hipR.rotation.x = -0.55; L.kneeL.rotation.x = L.kneeR.rotation.x = 0.95;
      L.footL.rotation.x = L.footR.rotation.x = -0.35;
      M.chest.rotation.x = 0.4;
    } else {
      M.hips.position.y = 0.45;
      L.hipL.rotation.x = L.hipR.rotation.x = -1.45; L.kneeL.rotation.x = L.kneeR.rotation.x = 1.4;
      L.footL.rotation.x = L.footR.rotation.x = 0;
    }
    if (this.riding !== 'straddle') {
      L.armL.rotation.set(-1.1, 0, 0.12); L.armR.rotation.set(-1.1, 0, -0.12);
      L.elbowL.rotation.x = L.elbowR.rotation.x = -0.5;
    }
    // the body follows the boat's motion: pushed back when it surges, thrown forward when it
    // slows, leaning into the turn against the sideways pull, and the head held level while
    // the hull rolls under it
    const b = this.rideBoat;
    if (b) {
      const surge = clamp(-b.acc * 0.012, -0.22, 0.18);
      const side = clamp(b.lat * 0.012, -0.3, 0.3);
      M.chest.rotation.x += surge;
      M.chest.rotation.z = side * 0.6 - b.roll * 0.35;
      M.head.rotation.z = -b.roll * 0.5 - side * 0.3;
      M.neck.rotation.x -= surge * 0.6 + b.pitch * 0.5;
    }
  }

  /** Swimming: front crawl, body flat in the water, rolling with each stroke. */
  swimPose(dt, sp) {
    const M = this.model, L = M.limbs, P = M.pose;
    this.phase += dt * (1.6 + sp * 1.1);
    const s = Math.sin(this.phase), c = Math.cos(this.phase);
    const flat = clamp(sp / 1.2, 0.35, 1) * 1.35; // treading water is more upright
    const hc = 0.85 * P.scale.y;
    P.rotation.set(flat, 0, s * 0.18);
    P.position.set(0, hc - hc * Math.cos(flat), -hc * Math.sin(flat));
    M.hips.position.y = 0.93; M.hips.rotation.set(0, 0, 0);
    M.chest.rotation.set(0, s * 0.25, 0);
    M.neck.rotation.x = -flat * 0.55; M.head.rotation.y = c * 0.3;
    // arms windmill (the crawl), legs flutter
    L.armL.rotation.set(-this.phase % (Math.PI * 2), 0, 0.15); L.armR.rotation.set(-(this.phase + Math.PI) % (Math.PI * 2), 0, -0.15);
    L.elbowL.rotation.x = -0.3 - Math.max(0, s) * 0.6; L.elbowR.rotation.x = -0.3 - Math.max(0, -s) * 0.6;
    const k = Math.sin(this.phase * 2.5);
    L.hipL.rotation.x = k * 0.3; L.hipR.rotation.x = -k * 0.3;
    L.kneeL.rotation.x = 0.15 + Math.max(0, k) * 0.3; L.kneeR.rotation.x = 0.15 + Math.max(0, -k) * 0.3;
    L.footL.rotation.x = L.footR.rotation.x = 0.6;
  }

  /**
   * Parkour overlays: hand-over-hand climbing, a mantle push-up, a tuck for flips and rolls,
   * and whole-body spins about the hips (spinX: front flip / forward roll, spinZ: side roll
   * across a car hood). Angles are wrapped so a finished spin never unwinds.
   */
  parkourPose() {
    const M = this.model, L = M.limbs, P = M.pose;
    if (this.climbing) {
      const s = Math.sin(this.climbPhase);
      L.armL.rotation.set(-2.75 + s * 0.4, 0, 0.22); L.armR.rotation.set(-2.75 - s * 0.4, 0, -0.22);
      L.elbowL.rotation.x = -0.35 - Math.max(0, s) * 0.6; L.elbowR.rotation.x = -0.35 - Math.max(0, -s) * 0.6;
      L.hipL.rotation.x = -0.85 - s * 0.45; L.hipR.rotation.x = -0.85 + s * 0.45;
      L.kneeL.rotation.x = 1.45 + s * 0.4; L.kneeR.rotation.x = 1.45 - s * 0.4;
      L.footL.rotation.x = L.footR.rotation.x = 0.3;
      M.hips.rotation.set(0, 0, 0); M.chest.rotation.set(0.08, 0, 0);
      M.neck.rotation.x = -0.4; M.head.rotation.y = 0;
      M.hips.position.y = 0.93;
    }
    if (this.mantle > 0) {
      const u = this.mantle, k = Math.sin(Math.PI * u);
      L.armL.rotation.set(-2.6 + u * 2.3, 0, 0.2); L.armR.rotation.set(-2.6 + u * 2.3, 0, -0.2);
      L.elbowL.rotation.x = L.elbowR.rotation.x = -0.9 * k;
      L.hipL.rotation.x = -1.6 * k; L.hipR.rotation.x = -0.5 * k;
      L.kneeL.rotation.x = 2.0 * k; L.kneeR.rotation.x = 1.0 * k;
      M.chest.rotation.x = 0.45 * k;
    }
    const t = this.tuck;
    if (t > 0.01) {
      for (const sd of ['L', 'R']) {
        L['hip' + sd].rotation.x += (-1.9 - L['hip' + sd].rotation.x) * t;
        L['knee' + sd].rotation.x += (2.3 - L['knee' + sd].rotation.x) * t;
        L['arm' + sd].rotation.x += (-1.0 - L['arm' + sd].rotation.x) * t;
        L['elbow' + sd].rotation.x += (-1.5 - L['elbow' + sd].rotation.x) * t;
      }
      M.chest.rotation.x += (0.5 - M.chest.rotation.x) * t;
      M.neck.rotation.x += (0.4 - M.neck.rotation.x) * t;
    }
    if (this.spinX || this.spinZ) {
      const ax = Math.atan2(Math.sin(this.spinX), Math.cos(this.spinX));
      const az = Math.atan2(Math.sin(this.spinZ), Math.cos(this.spinZ));
      const hc = 0.85 * P.scale.y; // spin about the hips, not the feet
      P.rotation.set(ax, 0, az);
      P.position.set(hc * Math.sin(az), hc - hc * Math.cos(ax) * Math.cos(az), -hc * Math.sin(ax));
    } else if (!this.down) {
      P.position.x = 0; P.position.z = 0;
    }
  }

  sync() {
    this.group.position.set(this.x, this.y, this.z);
    this.group.rotation.y = this.yaw;
    // motion clips first (if this model has them), then the procedural joints on top as needed
    if (this.rig) this.rig.update(this.clips ? this.clips.update(this.lastDt || 1 / 60, this) : 1);
    if (this.handAnchor) this.rig.frameOf('handR', this.handAnchor);
  }

  /** The right hand things are held in: the joint, or with motion clips playing, the model's own hand. */
  handR() {
    if (!this.clips || !this.rig) return this.model.limbs.handR;
    if (!this.handAnchor) { this.handAnchor = new THREE.Object3D(); this.model.root.add(this.handAnchor); this.rig.frameOf('handR', this.handAnchor); }
    return this.handAnchor;
  }

  /**
   * Wear a rigged model from assets/ (see js/assets.js) in place of the procedural meshes. The
   * procedural joints still pose every frame and drive the model's bones. Returns false (and
   * keeps the built-in look) if the model's skeleton can't be matched.
   */
  useSkin(name) {
    if (this.rig) return true;
    const a = Assets.character(name);
    if (!a) return false;
    // the unposed procedural figure, measured once per look
    const t = buildPerson(this.look);
    t.root.updateMatrixWorld(true);
    const box = new THREE.Box3();
    for (const m of t.meshes) box.expandByObject(m, true);
    const rest = { minY: box.min.y, maxY: box.max.y, hipsY: 0.93 * t.pose.scale.y };
    try {
      const rig = new RigAdapter(this.model, a, rest);
      if (!rig.ok) throw new Error(`only ${rig.mapped.length} bones matched`);
      this.rig = rig;
      if (a.clips && !new URLSearchParams(location.search).has('noclips')) this.clips = new ClipDriver(rig, a.clips);
      this.skinName = name;
      return true;
    } catch (e) {
      console.warn('[shores] rig failed, keeping the built-in model:', name, e.message);
      a.scene.removeFromParent();
      for (const m of this.model.meshes) m.visible = true;
      return false;
    }
  }
}

// ── pedestrians ─────────────────────────────────────────────────────────────────────────────
const MAX_PEDS = 34;

export class Pedestrians {
  constructor(game) {
    this.game = game;
    this.list = [];
    this.r = rng(1234);
  }

  /** A sidewalk loop for block (i, j): the rectangle 2 m in from the curb. */
  static loop(i, j) {
    const x0 = ROADS[i] + HALF_ROAD + 1.6, x1 = ROADS[i + 1] - HALF_ROAD - 1.6;
    const z0 = ROADS[j] + HALF_ROAD + 1.6, z1 = ROADS[j + 1] - HALF_ROAD - 1.6;
    return { x0, x1, z0, z1, len: 2 * (x1 - x0) + 2 * (z1 - z0) };
  }

  static along(L, s) {
    const w = L.x1 - L.x0, d = L.z1 - L.z0;
    s = ((s % L.len) + L.len) % L.len;
    if (s < w) return [L.x0 + s, L.z0];
    s -= w; if (s < d) return [L.x1, L.z0 + s];
    s -= d; if (s < w) return [L.x1 - s, L.z1];
    s -= w; return [L.x0, L.z1 - s];
  }

  spawn(px, pz) {
    const r = this.r;
    for (let tries = 0; tries < 8; tries++) {
      const i = Math.floor(r() * (N - 1)), j = Math.floor(r() * (N - 1));
      const k = blockKind(i, j);
      if (k === 'docks') continue;
      const L = Pedestrians.loop(i, j);
      const s = r() * L.len;
      const [x, z] = Pedestrians.along(L, s);
      const d = Math.hypot(x - px, z - pz);
      if (d < 35 || d > 120) continue;
      const p = new Person(randomLook(r), { x, z });
      p.loop = L; p.s = s; p.dir = r() < 0.5 ? 1 : -1; p.walk = 1.1 + r() * 0.6;
      if (r() < 0.16) { p.jogger = true; p.walk = 2.9 + r() * 0.7; }
      p.flee = 0;
      p.pause = 0;
      this.skin(p);
      this.game.scene.add(p.group);
      this.list.push(p);
      return p;
    }
    return null;
  }

  /** A driver pulled out of a car: stands by the door and runs off. */
  addLoose(x, z, look) {
    const p = new Person(look || randomLook(), { x, z });
    p.loop = null; p.flee = 6; p.walk = 1.3; p.dir = 1;
    this.skin(p);
    this.game.scene.add(p.group);
    this.list.push(p);
    return p;
  }

  /** Dress a pedestrian in one of the rigged archetypes for their build, if any are loaded. */
  skin(p) {
    let names = Assets.pedNames(p.look.build);
    if (!names.length) return;
    if (p.jogger) { const fit = names.filter((n) => /jogger|fitness|surfer/.test(n)); if (fit.length) names = fit; }
    p.useSkin(names[Math.floor(Math.random() * names.length)]);
  }

  update(dt, focus) {
    const g = this.game;
    while (this.list.length < MAX_PEDS && g.quality !== 'low') { if (!this.spawn(focus.x, focus.z)) break; }
    for (let k = this.list.length - 1; k >= 0; k--) {
      const p = this.list[k];
      const d = Math.hypot(p.x - focus.x, p.z - focus.z);
      if (d > 150) { g.scene.remove(p.group); this.list.splice(k, 1); continue; }
      this.step(p, dt);
      p.animate(dt);
      p.sync();
    }
  }

  step(p, dt) {
    const g = this.game, city = g.city;
    if (p.down > 0) {
      p.down -= dt;
      // tumbling flight
      p.vy -= 18 * dt;
      p.x += p.vx * dt; p.z += p.vz * dt; p.y += p.vy * dt;
      const gy = city.groundAt(p.x, p.z);
      if (p.y < gy) { p.y = gy; p.vy = 0; p.vx *= 0.8; p.vz *= 0.8; }
      if (p.down <= 0) { p.flee = 5; p.vx = p.vz = 0; }
      return;
    }
    // danger check: a fast car heading at me
    for (const v of g.vehicles) {
      if (v.kind !== 'car') continue;
      const dx = p.x - v.x, dz = p.z - v.z;
      const d = Math.hypot(dx, dz);
      if (d < 3.0 + v.radius && v.speed > 3 && v.y < 1.5) { this.knock(p, v); return; }
      if (d < 12 && v.speed > 7 && (dx * v.vx + dz * v.vz) / (d * v.speed) > 0.75) {
        p.flee = 3;
        p.fleeX = dx / d - v.vz / v.speed; p.fleeZ = dz / d + v.vx / v.speed;
      }
    }
    let tx, tz, speed;
    if (p.calling > 0) {
      p.calling -= dt;
      p.vx = p.vz = 0;
      if (p.callAt) p.yaw += angleDiff(p.yaw, Math.atan2(p.callAt.x - p.x, p.callAt.z - p.z)) * Math.min(1, dt * 6);
      if (p.calling <= 0) p.flee = 3;
      return;
    }
    if (p.flee > 0) {
      p.flee -= dt;
      if (p.fleeX === undefined) { p.fleeX = Math.random() - 0.5; p.fleeZ = Math.random() - 0.5; }
      const l = Math.hypot(p.fleeX, p.fleeZ) || 1;
      tx = p.x + (p.fleeX / l) * 5; tz = p.z + (p.fleeZ / l) * 5;
      speed = 5.5;
      if (p.flee <= 0 && p.loop) p.s = this.nearestS(p.loop, p.x, p.z);
    } else if (p.loop) {
      p.s += p.dir * p.walk * dt;
      [tx, tz] = Pedestrians.along(p.loop, p.s + p.dir * 1.5);
      speed = p.walk;
    } else { tx = p.x; tz = p.z; speed = 0; }
    const dx = tx - p.x, dz = tz - p.z;
    const l = Math.hypot(dx, dz);
    if (l > 0.05) {
      const k = Math.min(speed, l / dt);
      p.vx = (dx / l) * k; p.vz = (dz / l) * k;
      const want = Math.atan2(dx, dz);
      p.yaw += angleDiff(p.yaw, want) * Math.min(1, dt * 8);
    } else { p.vx = p.vz = 0; }
    p.x += p.vx * dt; p.z += p.vz * dt;
    const res = city.collideCircle(p.x, p.z, 0.35, p.y + 0.2);
    if (res) { p.x = res.x; p.z = res.z; }
    p.y += (city.groundAt(p.x, p.z) - p.y) * Math.min(1, dt * 15);
  }

  nearestS(L, x, z) {
    let best = 0, bd = 1e9;
    for (let s = 0; s < L.len; s += 2) {
      const [ax, az] = Pedestrians.along(L, s);
      const d = (ax - x) ** 2 + (az - z) ** 2;
      if (d < bd) { bd = d; best = s; }
    }
    return best;
  }

  knock(p, v) {
    p.down = 4.5;
    p.calling = 0;
    p.vx = v.vx * 0.7 + (Math.random() - 0.5) * 2;
    p.vz = v.vz * 0.7 + (Math.random() - 0.5) * 2;
    p.vy = 3 + v.speed * 0.18;
    p.yaw = Math.atan2(-v.vx, -v.vz);
    this.game.onPedHit?.(p, v);
  }
}
