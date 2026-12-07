// Procedural textures, drawn once into canvases. The game ships no image files: every surface
// (asphalt, sidewalks, sand, palm fronds, signs, the sea's normal map) is painted here, so the repo
// stays tiny and nothing is borrowed from another game.

import * as THREE from 'three';
import { rng, makeNoise } from './util.js';

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d')];
}

function tex(c, { repeat = [1, 1], srgb = true, aniso = 8 } = {}) {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat[0], repeat[1]);
  t.anisotropy = aniso;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Speckle noise over a base colour: the grain that keeps flat surfaces from looking plastic. */
function grain(g, w, h, base, amt, seed, count = w * h * 0.25) {
  g.fillStyle = base; g.fillRect(0, 0, w, h);
  const r = rng(seed);
  for (let i = 0; i < count; i++) {
    const v = (r() - 0.5) * amt;
    g.fillStyle = v > 0 ? `rgba(255,255,255,${v})` : `rgba(0,0,0,${-v})`;
    g.fillRect(r() * w, r() * h, 1 + r() * 2, 1 + r() * 2);
  }
}

// ── roads ───────────────────────────────────────────────────────────────────────────────────
/** One 14 m road cross-section (u across), 10 m long (v along): two lanes, double yellow, edges. */
export function asphaltTexture() {
  const [c, g] = canvas(256, 256);
  grain(g, 256, 256, '#34373c', 0.22, 11);
  // tyre polish in each lane
  g.fillStyle = 'rgba(0,0,0,0.12)';
  for (const x of [46, 82, 174, 210]) g.fillRect(x - 8, 0, 16, 256);
  // cracks / patches
  const r = rng(5);
  g.strokeStyle = 'rgba(15,15,18,0.5)'; g.lineWidth = 1;
  for (let i = 0; i < 9; i++) {
    g.beginPath(); let x = r() * 256, y = r() * 256; g.moveTo(x, y);
    for (let k = 0; k < 6; k++) { x += (r() - 0.5) * 30; y += r() * 18; g.lineTo(x, y); }
    g.stroke();
  }
  // edge lines
  g.fillStyle = '#d9d6cc';
  g.fillRect(14, 0, 4, 256); g.fillRect(238, 0, 4, 256);
  // double yellow centre
  g.fillStyle = '#e2b437';
  g.fillRect(122, 0, 4, 256); g.fillRect(130, 0, 4, 256);
  return tex(c);
}

/** Intersection patch with crosswalk stripes on all four sides. */
export function intersectionTexture() {
  const [c, g] = canvas(256, 256);
  grain(g, 256, 256, '#33363b', 0.22, 21);
  g.fillStyle = 'rgba(235,232,222,0.92)';
  for (let i = 0; i < 9; i++) {
    const p = 26 + i * 24;
    g.fillRect(p, 4, 12, 30); g.fillRect(p, 222, 12, 30);
    g.fillRect(4, p, 30, 12); g.fillRect(222, p, 30, 12);
  }
  return tex(c);
}

export function sidewalkTexture() {
  const [c, g] = canvas(256, 256);
  grain(g, 256, 256, '#a9a59d', 0.18, 31);
  g.strokeStyle = 'rgba(60,58,55,0.45)'; g.lineWidth = 2;
  for (let i = 0; i <= 256; i += 64) {
    g.beginPath(); g.moveTo(i, 0); g.lineTo(i, 256); g.stroke();
    g.beginPath(); g.moveTo(0, i); g.lineTo(256, i); g.stroke();
  }
  return tex(c);
}

export function grassTexture() {
  const [c, g] = canvas(256, 256);
  grain(g, 256, 256, '#4f7a35', 0.3, 41, 40000);
  const r = rng(42);
  for (let i = 0; i < 1600; i++) {
    g.strokeStyle = `rgba(${90 + r() * 60},${140 + r() * 60},${50 + r() * 30},0.5)`;
    const x = r() * 256, y = r() * 256;
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + (r() - 0.5) * 3, y - 3 - r() * 4); g.stroke();
  }
  return tex(c);
}

export function sandTexture() {
  const [c, g] = canvas(256, 256);
  grain(g, 256, 256, '#e2cf9f', 0.2, 51, 50000);
  const n = makeNoise(52);
  const img = g.getImageData(0, 0, 256, 256);
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
    const v = n.fbm(x / 40, y / 40) * 18 + Math.sin((x + n(x / 30, y / 30) * 30) / 6) * 4;
    const i = (y * 256 + x) * 4;
    img.data[i] += v; img.data[i + 1] += v; img.data[i + 2] += v * 0.7;
  }
  g.putImageData(img, 0, 0);
  return tex(c);
}

/** Corrugated steel for shipping containers and warehouses (greyscale: tinted per instance). */
export function corrugatedTexture() {
  const [c, g] = canvas(128, 128);
  for (let x = 0; x < 128; x++) {
    const v = 175 + Math.sin(x / 128 * Math.PI * 16) * 45;
    g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(x, 0, 1, 128);
  }
  g.fillStyle = 'rgba(60,40,20,0.15)';
  const r = rng(61);
  for (let i = 0; i < 300; i++) g.fillRect(r() * 128, r() * 128, 1 + r() * 3, 1 + r() * 6);
  return tex(c);
}

// ── the sea ─────────────────────────────────────────────────────────────────────────────────
/** A tileable normal map built from periodic noise: rolled across the ocean in two directions. */
export function waterNormalTexture() {
  const S = 256;
  const [c, g] = canvas(S, S);
  const h = new Float32Array(S * S);
  const r = rng(71);
  const waves = Array.from({ length: 22 }, () => ({
    kx: Math.round((r() - 0.5) * 16), ky: Math.round((r() - 0.5) * 16), a: 0.4 + r(), p: r() * 6.28,
  })).filter((w) => w.kx || w.ky);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let v = 0;
    for (const w of waves) v += w.a / Math.hypot(w.kx, w.ky) * Math.sin((w.kx * x + w.ky * y) / S * Math.PI * 2 + w.p);
    h[y * S + x] = v;
  }
  const img = g.createImageData(S, S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const dx = h[y * S + ((x + 1) % S)] - h[y * S + ((x + S - 1) % S)];
    const dy = h[((y + 1) % S) * S + x] - h[((y + S - 1) % S) * S + x];
    const nx = -dx * 2.2, ny = -dy * 2.2, nz = 1;
    const l = Math.hypot(nx, ny, nz);
    const i = (y * S + x) * 4;
    img.data[i] = (nx / l * 0.5 + 0.5) * 255;
    img.data[i + 1] = (ny / l * 0.5 + 0.5) * 255;
    img.data[i + 2] = (nz / l * 0.5 + 0.5) * 255;
    img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return tex(c, { srgb: false });
}

export function foamTexture() {
  const [c, g] = canvas(256, 64);
  const r = rng(81);
  for (let i = 0; i < 900; i++) {
    const x = r() * 256, y = 32 + (r() - 0.5) * 50 * r();
    g.fillStyle = `rgba(255,255,255,${0.2 + r() * 0.5})`;
    g.beginPath(); g.arc(x, y, 1 + r() * 3, 0, 6.28); g.fill();
  }
  return tex(c);
}

// ── plants and props ────────────────────────────────────────────────────────────────────────
/** One palm frond: a rib with angled leaflets on a transparent ground (alpha-tested). */
export function frondTexture() {
  const [c, g] = canvas(128, 512);
  const r = rng(91);
  g.lineCap = 'round';
  for (let y = 10; y < 500; y += 6) {
    const t = y / 512;
    const len = 58 * Math.sin(Math.PI * Math.min(1, t * 1.1)) + 6;
    const sh = 70 + r() * 40;
    g.strokeStyle = `rgb(${40 + r() * 30},${sh + 30},${30 + r() * 20})`;
    g.lineWidth = 3 + (1 - t) * 2;
    for (const s of [-1, 1]) {
      g.beginPath(); g.moveTo(64, y);
      g.quadraticCurveTo(64 + s * len * 0.6, y + 6, 64 + s * len, y + 22 + r() * 6);
      g.stroke();
    }
  }
  g.strokeStyle = '#6b7d3a'; g.lineWidth = 4;
  g.beginPath(); g.moveTo(64, 0); g.lineTo(64, 512); g.stroke();
  const t = tex(c);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

export function barkTexture() {
  const [c, g] = canvas(64, 256);
  grain(g, 64, 256, '#8a7358', 0.25, 101, 4000);
  for (let y = 0; y < 256; y += 9) {
    g.fillStyle = 'rgba(50,38,25,0.55)'; g.fillRect(0, y, 64, 2);
    g.fillStyle = 'rgba(200,180,150,0.25)'; g.fillRect(0, y + 3, 64, 1);
  }
  return tex(c);
}

/** Soft round glow: under street lamps at night, headlight pools, marker halos. */
export function glowTexture() {
  const [c, g] = canvas(128, 128);
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.35, 'rgba(255,255,255,0.45)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
  const t = tex(c);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

export function helipadTexture(color = '#e7e2d4') {
  const [c, g] = canvas(256, 256);
  grain(g, 256, 256, '#3b3f45', 0.15, 111);
  g.strokeStyle = '#e8c53a'; g.lineWidth = 10;
  g.beginPath(); g.arc(128, 128, 110, 0, Math.PI * 2); g.stroke();
  g.fillStyle = color;
  g.font = 'bold 150px Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('H', 128, 136);
  const t = tex(c);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

/**
 * A neon sign: glowing text on a transparent ground. Drawn white-hot in the middle with a
 * coloured halo, so the bloom pass turns it into tube light at night.
 */
export function neonSignTexture(text, color, { w = 512, h = 128, font = 'bold 84px "Brush Script MT", "Segoe Script", cursive' } = {}) {
  const [c, g] = canvas(w, h);
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = font;
  g.shadowColor = color; g.shadowBlur = 24;
  g.strokeStyle = color; g.lineWidth = 9;
  g.strokeText(text, w / 2, h / 2 + 4);
  g.shadowBlur = 8;
  g.lineWidth = 3; g.strokeStyle = '#ffffff';
  g.strokeText(text, w / 2, h / 2 + 4);
  const t = tex(c);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

/** A painted sign board (daytime legible): block letters on a coloured panel. */
export function boardTexture(text, bg, fg, { w = 512, h = 128, font = 'bold 72px Arial, sans-serif' } = {}) {
  const [c, g] = canvas(w, h);
  g.fillStyle = bg; g.fillRect(0, 0, w, h);
  g.fillStyle = fg; g.font = font; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, w / 2, h / 2 + 3);
  const t = tex(c);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

/** Car number plates, police door decals and taxi roof signs share this. */
export function decalTexture(text, bg, fg, w = 256, h = 64) {
  return boardTexture(text, bg, fg, { w, h, font: `bold ${Math.round(h * 0.62)}px Arial, sans-serif` });
}
