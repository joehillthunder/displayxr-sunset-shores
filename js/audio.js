// Sound, all synthesised with Web Audio: engine, tyres, crashes, sirens, rotor, surf and three
// generative radio stations. Nothing is sampled, so nothing is borrowed: the "songs" are chord
// loops and drum patterns composed on the fly from a seed.

import { clamp } from './util.js';

export const STATIONS = [
  { name: 'Radio Off' },
  { name: 'Coral 88.1', style: 'synthwave', bpm: 100, key: 45, prog: [[0, 3, 7], [-4, 0, 3], [-2, 2, 5], [-5, -1, 2]] },
  { name: 'Low Tide FM', style: 'lofi', bpm: 78, key: 50, prog: [[0, 4, 7, 11], [-3, 0, 4, 7], [2, 5, 9, 12], [-5, -1, 2, 5]] },
  { name: 'Pulse 104', style: 'house', bpm: 122, key: 48, prog: [[0, 3, 7, 10], [0, 3, 7, 10], [-2, 2, 5, 9], [-4, 0, 3, 7]] },
];

const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

export class Audio {
  constructor() {
    this.ctx = null;
    this.station = 1;
    this.volume = 0.8;
  }

  /** Must run from a user gesture. */
  start() {
    if (this.ctx) { this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const c = (this.ctx = new AC());
    this.master = c.createGain(); this.master.gain.value = this.volume;
    const comp = c.createDynamicsCompressor();
    this.master.connect(comp); comp.connect(c.destination);
    this.sfx = c.createGain(); this.sfx.gain.value = 0.9; this.sfx.connect(this.master);
    this.music = c.createGain(); this.music.gain.value = 0; this.music.connect(this.master);
    this.musicLP = c.createBiquadFilter(); this.musicLP.type = 'lowpass'; this.musicLP.frequency.value = 18000;
    this.musicLP.connect(this.music);
    this.noiseBuf = this.makeNoise();

    // engine: two detuned saws through a lowpass
    this.eng = c.createGain(); this.eng.gain.value = 0;
    const lp = (this.engLP = c.createBiquadFilter()); lp.type = 'lowpass'; lp.frequency.value = 900; lp.Q.value = 3;
    this.eo1 = c.createOscillator(); this.eo1.type = 'sawtooth';
    this.eo2 = c.createOscillator(); this.eo2.type = 'square';
    const g2 = c.createGain(); g2.gain.value = 0.4;
    this.eo1.connect(lp); this.eo2.connect(g2); g2.connect(lp);
    lp.connect(this.eng); this.eng.connect(this.sfx);
    this.eo1.start(); this.eo2.start();

    // tyre squeal: band-passed noise
    this.skidG = c.createGain(); this.skidG.gain.value = 0;
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1800; bp.Q.value = 6;
    this.loopNoise(bp); bp.connect(this.skidG); this.skidG.connect(this.sfx);

    // rotor: low noise, amplitude-chopped
    this.rotG = c.createGain(); this.rotG.gain.value = 0;
    const rlp = c.createBiquadFilter(); rlp.type = 'lowpass'; rlp.frequency.value = 420;
    this.loopNoise(rlp);
    this.chop = c.createGain(); this.chop.gain.value = 0.5;
    this.chopLFO = c.createOscillator(); this.chopLFO.frequency.value = 16;
    const chopAmt = c.createGain(); chopAmt.gain.value = 0.5;
    this.chopLFO.connect(chopAmt); chopAmt.connect(this.chop.gain); this.chopLFO.start();
    rlp.connect(this.chop); this.chop.connect(this.rotG); this.rotG.connect(this.sfx);

    // siren: one oscillator with a wail LFO on its pitch
    this.sirG = c.createGain(); this.sirG.gain.value = 0;
    this.sirO = c.createOscillator(); this.sirO.type = 'triangle'; this.sirO.frequency.value = 900;
    this.sirLFO = c.createOscillator(); this.sirLFO.frequency.value = 0.35;
    const depth = c.createGain(); depth.gain.value = 380;
    this.sirLFO.connect(depth); depth.connect(this.sirO.frequency);
    this.sirO.connect(this.sirG); this.sirG.connect(this.sfx);
    this.sirO.start(); this.sirLFO.start();

    // surf and city ambience
    this.surfG = c.createGain(); this.surfG.gain.value = 0;
    const slp = c.createBiquadFilter(); slp.type = 'lowpass'; slp.frequency.value = 600;
    this.loopNoise(slp); slp.connect(this.surfG); this.surfG.connect(this.sfx);

    // crowd murmur: voice-band noise, slowly swelling, louder in a crowd
    this.crowdG = c.createGain(); this.crowdG.gain.value = 0;
    const cbp = c.createBiquadFilter(); cbp.type = 'bandpass'; cbp.frequency.value = 520; cbp.Q.value = 1.4;
    const cw = c.createGain(); cw.gain.value = 0.6;
    const clfo = c.createOscillator(); clfo.frequency.value = 0.7;
    const cAmt = c.createGain(); cAmt.gain.value = 0.35;
    clfo.connect(cAmt); cAmt.connect(cw.gain); clfo.start();
    this.loopNoise(cbp); cbp.connect(cw); cw.connect(this.crowdG); this.crowdG.connect(this.sfx);

    this.nextBeat = c.currentTime + 0.1;
    this.beat = 0;
    this.bar = 0;
    this.setStation(this.station, true);
  }

  makeNoise() {
    const c = this.ctx, n = c.sampleRate * 2;
    const b = c.createBuffer(1, n, c.sampleRate), d = b.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    return b;
  }

  loopNoise(dest) {
    const s = this.ctx.createBufferSource();
    s.buffer = this.noiseBuf; s.loop = true; s.connect(dest); s.start();
    return s;
  }

  setStation(i, quiet) {
    this.station = ((i % STATIONS.length) + STATIONS.length) % STATIONS.length;
    return STATIONS[this.station].name;
  }

  /** Per frame: engine pitch from speed and gear, rotor, siren distance, music scheduling. */
  update(dt, s) {
    const c = this.ctx;
    if (!c) return;
    const now = c.currentTime;
    const set = (p, v, tc = 0.06) => p.setTargetAtTime(v, now, tc);
    // engine
    if (s.car) {
      const sp = Math.abs(s.car.vf);
      const gear = Math.min(5, Math.floor(sp / 13));
      const rpm = clamp((sp - gear * 13) / 13, 0, 1) * 0.75 + 0.25 * (gear > 0 ? 1 : 0) + Math.abs(s.car.ctl.throttle) * 0.12;
      const f = 38 + rpm * 70 + gear * 6;
      set(this.eo1.frequency, f); set(this.eo2.frequency, f * 1.503);
      set(this.engLP.frequency, 500 + rpm * 1500 + Math.abs(s.car.ctl.throttle) * 600);
      set(this.eng.gain, s.car.health > 0 ? 0.08 + Math.abs(s.car.ctl.throttle) * 0.07 : 0);
      set(this.skidG.gain, s.car.kind === 'boat' ? 0 : clamp((s.car.slip - 3) / 10, 0, 0.11) * (s.car.y < 0.5 ? 1 : 0.3));
      // an outboard is a higher, buzzier single gear; a fan-boat is a deep airplane drone
      if (s.car.kind === 'boat') {
        const k = clamp(sp / s.car.spec.max, 0, 1);
        const fb = s.car.type === 'fanboat';
        const f2 = (fb ? 30 : 55) + k * (fb ? 45 : 95) + Math.abs(s.car.ctl.throttle) * 12;
        set(this.eo1.frequency, f2); set(this.eo2.frequency, f2 * (fb ? 2.01 : 1.498));
        set(this.engLP.frequency, (fb ? 380 : 700) + k * 1400 + (s.car.air > 0 ? 900 : 0));
      }
    } else { set(this.eng.gain, 0, 0.2); set(this.skidG.gain, 0); }
    // rotor: loudest when you fly, quieter for a police heli nearby
    const rot = s.heli ? s.heli.spool * 0.5 : 0;
    const rotNear = s.copHeliDist !== undefined ? clamp(1 - s.copHeliDist / 160, 0, 1) * 0.3 : 0;
    set(this.rotG.gain, Math.max(rot, rotNear), 0.2);
    set(this.chopLFO.frequency, 6 + (s.heli ? s.heli.spool : 1) * 12);
    // siren
    set(this.sirG.gain, s.sirenDist !== undefined ? clamp(1 - s.sirenDist / 140, 0, 1) * 0.06 : 0, 0.2);
    // surf
    set(this.surfG.gain, s.beach * 0.12, 0.5);
    set(this.crowdG.gain, s.inVehicle ? 0 : clamp(s.crowd || 0, 0, 1) * 0.05, 0.6);
    // radio: only inside a vehicle
    const on = s.inVehicle && this.station > 0;
    set(this.music.gain, on ? 0.32 : 0, 0.3);
    set(this.musicLP.frequency, s.inVehicle ? 18000 : 900, 0.3);
    if (this.station > 0) this.schedule(now);
  }

  // ── radio ────────────────────────────────────────────────────────────────────────────────
  schedule(now) {
    const st = STATIONS[this.station];
    const step = 60 / st.bpm / 4; // sixteenths
    if (this.nextBeat < now - 0.2) this.nextBeat = now + 0.05;
    while (this.nextBeat < now + 0.15) {
      this.playStep(st, this.beat, this.nextBeat, step);
      this.nextBeat += step * (st.style === 'lofi' && this.beat % 2 ? 1.12 : st.style === 'lofi' ? 0.88 : 1);
      this.beat = (this.beat + 1) % 64;
    }
  }

  playStep(st, b, t, step) {
    const chord = st.prog[Math.floor(b / 16) % st.prog.length];
    const root = st.key;
    const s16 = b % 16;
    // drums
    if (st.style === 'house') {
      if (s16 % 4 === 0) this.kick(t, 0.9);
      if (s16 % 4 === 2) this.hat(t, 0.25, true);
      if (s16 === 4 || s16 === 12) this.clap(t, 0.35);
    } else if (st.style === 'synthwave') {
      if (s16 === 0 || s16 === 8 || s16 === 10) this.kick(t, 0.8);
      if (s16 === 4 || s16 === 12) this.snare(t, 0.45, true);
      if (s16 % 2 === 0) this.hat(t, 0.12);
    } else {
      if (s16 === 0 || s16 === 7 || s16 === 10) this.kick(t, 0.6);
      if (s16 === 4 || s16 === 12) this.snare(t, 0.25, false);
      if (s16 % 2 === 0) this.hat(t, 0.08);
    }
    // bass
    if (st.style === 'synthwave' && s16 % 2 === 0) this.tone(mtof(root - 12 + chord[0]), t, step * 1.6, 'sawtooth', 0.11, 700);
    if (st.style === 'house' && (s16 % 4 === 2)) this.tone(mtof(root - 12 + chord[0]), t, step * 1.8, 'square', 0.12, 500);
    if (st.style === 'lofi' && (s16 === 0 || s16 === 10)) this.tone(mtof(root - 12 + chord[0]), t, step * 5, 'sine', 0.2, 400);
    // chords
    if (s16 === 0) {
      const dur = step * 16;
      const wave = st.style === 'lofi' ? 'triangle' : 'sawtooth';
      for (const n of chord) this.tone(mtof(root + n), t, dur * 0.95, wave, st.style === 'lofi' ? 0.045 : 0.03, st.style === 'house' ? 1400 : 2200, true);
    }
    if (st.style === 'house' && (s16 === 2 || s16 === 6 || s16 === 10 || s16 === 14)) {
      for (const n of chord) this.tone(mtof(root + 12 + n), t, step * 0.8, 'square', 0.018, 2600);
    }
    // a lead melody: a seeded walk over chord tones
    const r = Math.sin((b + this.station * 31) * 12.9898 + Math.floor(this.bar / 2) * 78.233) * 43758.5453;
    const rnd = r - Math.floor(r);
    if ((st.style === 'synthwave' && s16 % 4 === 0 && rnd < 0.7) || (st.style === 'lofi' && s16 % 4 === 2 && rnd < 0.45)) {
      const n = chord[Math.floor(rnd * chord.length)] + 12 + (rnd > 0.5 ? 12 : 0);
      this.tone(mtof(root + n), t, step * 3, st.style === 'lofi' ? 'sine' : 'square', 0.035, 3000);
    }
    if (b === 63) this.bar++;
  }

  tone(f, t, dur, type, vol, cutoff, pad = false) {
    const c = this.ctx;
    const o = c.createOscillator(); o.type = type; o.frequency.value = f;
    if (pad) o.detune.value = (Math.random() - 0.5) * 14;
    const g = c.createGain();
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = cutoff;
    const a = pad ? dur * 0.25 : 0.01;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + a);
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    o.connect(lp); lp.connect(g); g.connect(this.musicLP);
    o.start(t); o.stop(t + dur + 0.05);
  }

  kick(t, v) {
    const c = this.ctx, o = c.createOscillator(), g = c.createGain();
    o.frequency.setValueAtTime(140, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.12);
    g.gain.setValueAtTime(v * 0.5, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    o.connect(g); g.connect(this.musicLP); o.start(t); o.stop(t + 0.32);
  }

  noiseHit(t, v, dur, type, freq, dest) {
    const c = this.ctx, s = c.createBufferSource();
    s.buffer = this.noiseBuf;
    const f = c.createBiquadFilter(); f.type = type; f.frequency.value = freq;
    const g = c.createGain();
    g.gain.setValueAtTime(v, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    s.connect(f); f.connect(g); g.connect(dest || this.musicLP);
    s.start(t, Math.random()); s.stop(t + dur + 0.02);
  }

  hat(t, v, open) { this.noiseHit(t, v * 0.25, open ? 0.12 : 0.04, 'highpass', 8000); }
  snare(t, v, big) { this.noiseHit(t, v * 0.35, big ? 0.25 : 0.15, 'bandpass', 1800); }
  clap(t, v) { for (let k = 0; k < 3; k++) this.noiseHit(t + k * 0.012, v * 0.25, 0.09, 'bandpass', 1400); }

  // ── one-shots ────────────────────────────────────────────────────────────────────────────
  crash(power) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const v = clamp(power / 20, 0.1, 1);
    this.noiseHit(t, v * 0.6, 0.35, 'lowpass', 1200, this.sfx);
    this.noiseHit(t, v * 0.25, 0.18, 'highpass', 3000, this.sfx);
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.frequency.setValueAtTime(90, t); o.frequency.exponentialRampToValueAtTime(40, t + 0.2);
    g.gain.setValueAtTime(v * 0.4, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
    o.connect(g); g.connect(this.sfx); o.start(t); o.stop(t + 0.3);
  }

  thud() { if (this.ctx) this.noiseHit(this.ctx.currentTime, 0.3, 0.15, 'lowpass', 500, this.sfx); }

  explosion() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.noiseHit(t, 1.2, 1.8, 'lowpass', 700, this.sfx);
    this.noiseHit(t, 0.5, 0.5, 'lowpass', 3000, this.sfx);
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.frequency.setValueAtTime(70, t); o.frequency.exponentialRampToValueAtTime(25, t + 1);
    g.gain.setValueAtTime(0.8, t); g.gain.exponentialRampToValueAtTime(0.001, t + 1.2);
    o.connect(g); g.connect(this.sfx); o.start(t); o.stop(t + 1.3);
  }

  horn(car) {
    if (!this.ctx || (car && this.game && Math.hypot(car.x - this.game.player.target().x, car.z - this.game.player.target().z) > 60)) return;
    const t = this.ctx.currentTime;
    for (const f of [392, 494]) {
      const o = this.ctx.createOscillator(), g = this.ctx.createGain();
      o.type = 'square'; o.frequency.value = f;
      const lp = this.ctx.createBiquadFilter(); lp.frequency.value = 1500;
      g.gain.setValueAtTime(0.05, t); g.gain.setTargetAtTime(0, t + 0.35, 0.03);
      o.connect(lp); lp.connect(g); g.connect(this.sfx); o.start(t); o.stop(t + 0.5);
    }
  }

  blip(f = 880, dur = 0.12, v = 0.12) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = 'sine'; o.frequency.value = f;
    g.gain.setValueAtTime(v, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(this.sfx); o.start(t); o.stop(t + dur + 0.02);
  }

  /** A pitch sweep from f0 to f1 Hz: rocket whistles, beams, meteors. */
  sweep(f0, f1, dur, type = 'sine', v = 0.1) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(v, t + Math.min(0.05, dur * 0.2)); g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    o.connect(g); g.connect(this.sfx); o.start(t); o.stop(t + dur + 0.05);
  }

  /** Firework burst: a boom and a tail of crackle. */
  pop() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.noiseHit(t, 0.7, 0.7, 'lowpass', 900, this.sfx);
    for (let k = 0; k < 14; k++) this.noiseHit(t + 0.25 + Math.random() * 1.1, 0.08 + Math.random() * 0.1, 0.03, 'highpass', 5000, this.sfx);
  }

  splat() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.noiseHit(t, 0.3, 0.12, 'bandpass', 700, this.sfx);
  }

  /** One footstep. surface: 'sand' | 'wood' | 'water' | 'grass' | 'pave'; v: 0..1 (sprint = 1). */
  step(surface, v = 0.5) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime, k = 0.5 + v * 0.7, j = 0.85 + Math.random() * 0.3;
    if (surface === 'sand') this.noiseHit(t, 0.07 * k, 0.09, 'lowpass', 420 * j, this.sfx);
    else if (surface === 'grass') this.noiseHit(t, 0.05 * k, 0.07, 'bandpass', 1300 * j, this.sfx);
    else if (surface === 'water') { this.noiseHit(t, 0.08 * k, 0.2, 'bandpass', 900 * j, this.sfx); this.noiseHit(t + 0.05, 0.04 * k, 0.15, 'highpass', 3000, this.sfx); }
    else if (surface === 'wood') { this.noiseHit(t, 0.06 * k, 0.05, 'bandpass', 700 * j, this.sfx); this.noiseHit(t, 0.09 * k, 0.09, 'lowpass', 170 * j, this.sfx); }
    else { this.noiseHit(t, 0.05 * k, 0.035, 'bandpass', 2600 * j, this.sfx); this.noiseHit(t, 0.06 * k, 0.05, 'lowpass', 220, this.sfx); }
  }

  /** One out-of-breath gasp (in, then out). */
  breath() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.noiseHit(t, 0.035, 0.32, 'bandpass', 1500, this.sfx);
    this.noiseHit(t + 0.42, 0.03, 0.4, 'bandpass', 900, this.sfx);
  }

  checkpoint() { this.blip(1046, 0.1); setTimeout(() => this.blip(1568, 0.16), 90); }
  heatUp() { this.blip(330, 0.2, 0.15); setTimeout(() => this.blip(262, 0.3, 0.15), 160); }
  cash() { [784, 988, 1175, 1568].forEach((f, k) => setTimeout(() => this.blip(f, 0.12, 0.1), k * 70)); }
}
