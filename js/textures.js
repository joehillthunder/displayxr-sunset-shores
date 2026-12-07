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

function tex(c, { repeat = [1, 1], srgb = true, aniso = 16 } = {}) {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat[0], repeat[1]);
  t.anisotropy = aniso;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Ground textures are painted at this size (px); coordinates below are in a 256 grid × K. */
const S = 1024, K = S / 256;

/**
 * Grain over a base colour: per-pixel aggregate (fine speckle plus 2–3 px stones), then soft
 * stains and wear blotches drawn wrapped across the edges so the tile repeats without seams.
 */
function grain(g, w, h, base, amt, seed) {
  g.fillStyle = base; g.fillRect(0, 0, w, h);
  const img = g.getImageData(0, 0, w, h), d = img.data, r = rng(seed);
  for (let i = 0; i < w * h; i++) {
    const v = (r() - 0.5) * amt * 230;
    d[i * 4] += v; d[i * 4 + 1] += v; d[i * 4 + 2] += v;
  }
  // stones: small lighter and darker clumps
  for (let n = 0; n < w * h / 60; n++) {
    const x = Math.floor(r() * w), y = Math.floor(r() * h), sz = 1 + Math.floor(r() * 3), v = (r() - 0.45) * amt * 260;
    for (let yy = 0; yy < sz; yy++) for (let xx = 0; xx < sz; xx++) {
      const i = (((y + yy) % h) * w + ((x + xx) % w)) * 4;
      d[i] += v; d[i + 1] += v; d[i + 2] += v;
    }
  }
  g.putImageData(img, 0, 0);
  for (let n = 0; n < (w * h) / 9000; n++) {
    const x = r() * w, y = r() * h, rad = (10 + r() * 45) * (w / 256);
    const dark = r() < 0.65, a = 0.04 + r() * 0.08;
    for (const ox of [-w, 0, w]) for (const oy of [-h, 0, h]) {
      if (x + ox + rad < 0 || x + ox - rad > w || y + oy + rad < 0 || y + oy - rad > h) continue;
      const gr = g.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, rad);
      gr.addColorStop(0, dark ? `rgba(0,0,0,${a})` : `rgba(255,255,255,${a * 0.6})`);
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = gr; g.fillRect(x + ox - rad, y + oy - rad, rad * 2, rad * 2);
    }
  }
}

// ── roads ───────────────────────────────────────────────────────────────────────────────────
/** One 14 m road cross-section (u across), 10 m long (v along): two lanes, double yellow, edges. */
export function asphaltTexture() {
  const [c, g] = canvas(S, S);
  grain(g, S, S, '#34373c', 0.22, 11);
  g.setTransform(K, 0, 0, K, 0, 0);
  // tyre polish in each lane, soft-edged
  for (const x of [46, 82, 174, 210]) {
    const gr = g.createLinearGradient(x - 10, 0, x + 10, 0);
    gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(0.5, 'rgba(0,0,0,0.14)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr; g.fillRect(x - 10, 0, 20, 256);
  }
  // oil drips down the middle of each lane
  const r = rng(5);
  for (let i = 0; i < 40; i++) {
    const x = [64, 192][i % 2] + (r() - 0.5) * 10, y = r() * 256, rad = 1.5 + r() * 4;
    const gr = g.createRadialGradient(x, y, 0, x, y, rad);
    gr.addColorStop(0, 'rgba(10,8,6,0.35)'); gr.addColorStop(1, 'rgba(10,8,6,0)');
    g.fillStyle = gr; g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
  // cracks, with sealed tar strips over some
  for (let i = 0; i < 12; i++) {
    let x = r() * 256, y = r() * 256;
    const pts = [[x, y]];
    for (let k = 0; k < 7; k++) { x += (r() - 0.5) * 26; y += r() * 16; pts.push([x, y]); }
    const sealed = r() < 0.4;
    g.strokeStyle = sealed ? 'rgba(12,12,14,0.55)' : 'rgba(8,8,10,0.7)'; g.lineWidth = sealed ? 2.2 : 0.5;
    g.beginPath(); pts.forEach(([a, b], k) => (k ? g.lineTo(a, b) : g.moveTo(a, b))); g.stroke();
  }
  // paint: worn edges (lighter in the middle, chipped)
  const paint = (x, w, col) => {
    g.fillStyle = col; g.fillRect(x, 0, w, 256);
    // worn by tyres: many tiny soft specks rather than chunky chips
    for (let i = 0; i < 260; i++) {
      g.fillStyle = `rgba(52,55,60,${0.15 + r() * 0.3})`;
      g.fillRect(x + r() * w, r() * 256, 0.25 + r() * 0.4, 0.25 + r() * 0.6);
    }
  };
  paint(14, 4, '#d9d6cc'); paint(238, 4, '#d9d6cc');
  paint(122, 4, '#e2b437'); paint(130, 4, '#e2b437');
  return tex(c);
}

/** Intersection patch with crosswalk stripes on all four sides. */
export function intersectionTexture() {
  const [c, g] = canvas(S, S);
  grain(g, S, S, '#33363b', 0.22, 21);
  g.setTransform(K, 0, 0, K, 0, 0);
  const r = rng(22);
  g.fillStyle = 'rgba(235,232,222,0.92)';
  for (let i = 0; i < 9; i++) {
    const p = 26 + i * 24;
    g.fillRect(p, 4, 12, 30); g.fillRect(p, 222, 12, 30);
    g.fillRect(4, p, 30, 12); g.fillRect(222, p, 30, 12);
  }
  // tyres wear the crossings
  g.fillStyle = 'rgba(51,54,59,0.5)';
  for (let i = 0; i < 500; i++) g.fillRect(r() * 256, r() * 256, 0.4 + r() * 1.5, 0.4 + r() * 1.5);
  return tex(c);
}

export function sidewalkTexture() {
  const [c, g] = canvas(S, S);
  grain(g, S, S, '#a9a59d', 0.16, 31);
  g.setTransform(K, 0, 0, K, 0, 0);
  // slabs: each a slightly different shade, with dark joints and a light chamfer
  const r = rng(32);
  for (let y = 0; y < 256; y += 64) for (let x = 0; x < 256; x += 64) {
    const v = (r() - 0.5) * 0.12;
    g.fillStyle = v > 0 ? `rgba(255,255,255,${v})` : `rgba(0,0,0,${-v})`;
    g.fillRect(x, y, 64, 64);
  }
  g.strokeStyle = 'rgba(40,38,36,0.6)'; g.lineWidth = 1.6;
  g.fillStyle = 'rgba(255,255,255,0.12)';
  for (let i = 0; i <= 256; i += 64) {
    g.beginPath(); g.moveTo(i, 0); g.lineTo(i, 256); g.stroke();
    g.beginPath(); g.moveTo(0, i); g.lineTo(256, i); g.stroke();
    g.fillRect(i + 1, 0, 0.8, 256); g.fillRect(0, i + 1, 256, 0.8);
  }
  // gum spots
  g.fillStyle = 'rgba(70,68,64,0.35)';
  for (let i = 0; i < 40; i++) { g.beginPath(); g.arc(r() * 256, r() * 256, 0.6 + r() * 1.2, 0, Math.PI * 2); g.fill(); }
  return tex(c);
}

export function grassTexture() {
  const [c, g] = canvas(S, S);
  grain(g, S, S, '#4f7a35', 0.3, 41);
  const r = rng(42);
  g.lineWidth = 1.2;
  for (let i = 0; i < 26000; i++) {
    g.strokeStyle = `rgba(${70 + r() * 70},${120 + r() * 80},${40 + r() * 35},0.55)`;
    const x = r() * S, y = r() * S;
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + (r() - 0.5) * 8, y - 8 - r() * 14); g.stroke();
  }
  return tex(c);
}

export function sandTexture() {
  const [c, g] = canvas(512, 512);
  grain(g, 512, 512, '#e2cf9f', 0.2, 51);
  const n = makeNoise(52);
  const img = g.getImageData(0, 0, 512, 512);
  for (let y = 0; y < 512; y++) for (let x = 0; x < 512; x++) {
    const v = n.fbm(x / 80, y / 80) * 18 + Math.sin((x + n(x / 60, y / 60) * 60) / 12) * 4;
    const i = (y * 512 + x) * 4;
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
