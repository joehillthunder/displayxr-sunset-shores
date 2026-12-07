// Boot: stage, title screen, pause menu and URL parameters.
//
// URL params: ?play (skip the title), ?auto (demo / attract mode), ?time=0..24, ?freeze (stop the
// clock), ?heat=0..5, ?quality=ultra|high|medium|low, ?mono (force 2D), ?depth=0..2, ?seed=n

import { Stage } from './stage.js';
import { Game } from './game.js';
import { Audio } from './audio.js';
import { Input } from './input.js';

const P = new URLSearchParams(location.search);
const $ = (id) => document.getElementById(id);

const canvas = $('scene');
const stage = new Stage(canvas);
const audio = new Audio();
const input = new Input(canvas);
const quality = P.get('quality') || localStorage.getItem('shores.quality') || 'ultra';
const opts = {
  quality,
  auto: P.has('auto'),
  hour: P.has('time') ? parseFloat(P.get('time')) : 18.9,
  freezeTime: P.has('freeze'),
  heat: P.has('heat') ? parseInt(P.get('heat'), 10) : 0,
  seed: P.has('seed') ? parseInt(P.get('seed'), 10) : 7,
  // tuning overrides for panel tests: ?eye=3200 (per-eye width cap), ?msaa=2, ?noao
  eye: P.has('eye') ? parseInt(P.get('eye'), 10) : 0,
  msaa: P.has('msaa') ? parseInt(P.get('msaa'), 10) : -1,
  noao: P.has('noao'),
};

let game = null;
let started = false;

function boot() {
  game = new Game(stage, audio, input, opts);
  window.shores = { game, stage, audio };
  game.paused = !(P.has('play') || P.has('auto'));
  game.onPause = () => togglePause();
  const TIMES = [[18.2, 'Golden hour'], [21.5, 'Night'], [12, 'Midday'], [6.6, 'Sunrise']];
  let ti = 0;
  game.cycleTime = () => { ti = (ti + 1) % TIMES.length; game.sky.setHour(TIMES[ti][0]); game.hud.toast('🕑 ' + TIMES[ti][1]); };
  stage.onTick = (dt) => game.update(dt);
  if (P.has('depth')) stage.setDepth(parseFloat(P.get('depth')));
  if (P.has('play') || P.has('auto')) begin();
}

function begin(auto = opts.auto) {
  if (started) return;
  started = true;
  $('title').classList.add('hidden');
  $('hud').classList.remove('hidden');
  audio.start();
  if (auto && !game.auto) { game.auto = true; game.startAuto(); }
  document.body.classList.toggle('demo', !!game.auto);
  game.paused = false;
}

function togglePause(force) {
  if (!started) return;
  game.paused = force ?? !game.paused;
  $('pause').classList.toggle('hidden', !game.paused);
}

// ── title & menus ────────────────────────────────────────────────────────────────────────────
$('btn-play').onclick = () => begin(false);
$('btn-demo').onclick = () => begin(true);
$('btn-resume').onclick = () => togglePause(false);
$('btn-time').onclick = () => game.cycleTime();
$('btn-radio').onclick = () => { audio.start(); game.hud.toast('📻 ' + audio.setStation(audio.station + 1)); };
$('sel-quality').value = quality;
$('sel-quality').onchange = (e) => { localStorage.setItem('shores.quality', e.target.value); location.reload(); };
$('rng-depth').oninput = (e) => stage.setDepth(parseFloat(e.target.value));
$('rng-vol').oninput = (e) => { audio.volume = parseFloat(e.target.value); if (audio.master) audio.master.gain.value = audio.volume; };
$('btn-3d').onclick = async () => {
  const ok = await stage.setStereo(!stage.stereo);
  if (!ok) game.hud.toast('3D needs the DisplayXR browser and a 3D display');
};
addEventListener('keydown', (e) => {
  if (!started && (e.code === 'Enter' || e.code === 'Space')) begin(false);
  if (started && game?.auto && e.code !== 'Escape') { game.auto = false; document.body.classList.remove('demo'); if (game.player.vehicle) game.player.vehicle.driverAI = null; game.hud.toast('Demo off: you have the wheel'); }
});

// ── start ───────────────────────────────────────────────────────────────────────────────────
(async () => {
  boot();
  if (P.has('fixedres')) stage.adaptive = false; // pin the tier's full resolution (benchmarks)
  if (P.has('mono')) { stage.monoLoop(); }
  else {
    const r = await stage.start();
    $('mode').textContent = r.woven ? '3D' : '2D';
    stage.onModeChange = (on) => { $('mode').textContent = on ? '3D' : '2D'; };
    r.firstWoven?.then?.((w) => console.info('[shores] firstWoven', JSON.stringify(w)));
  }
  $('loading').classList.add('hidden');
})().catch((e) => {
  console.error(e);
  $('loading').textContent = 'Failed to start: ' + e.message;
});
