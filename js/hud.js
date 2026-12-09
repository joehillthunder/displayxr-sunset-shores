// HUD: heat badges, money, speed, vehicle and radio, objective line, toasts, banners and the
// rotating minimap. The minimap's city layer is painted once (1 px per metre) and drawn rotated
// under the blips each frame.

import { ROADS, HALF_ROAD, EDGE, SHORE_X, PIER, N, blockKind, JETTY, MARSH, marshR, RAMPS } from './city.js';
import { fmt, clamp } from './util.js';
import { portrait } from './people.js';
import { Assets } from './assets.js';

const X0 = -330, Z0 = -330, MW = 840, MH = 660;

const GLY = (g, a) => g.input.label(a);

export class HUD {
  constructor(game) {
    this.game = game;
    const $ = (id) => document.getElementById(id);
    this.el = {
      heat: $('heat'), money: $('money'), speed: $('speed'), veh: $('veh'), objective: $('objective'),
      toasts: $('toasts'), banner: $('banner'), center: $('center'), prompt: $('prompt'), bust: $('bust'),
      desc: $('desc'), witness: $('witness'), fuel: $('fuel'), fuelFill: $('fuel-fill'), stamina: $('stamina'), staminaFill: $('stamina-fill'),
      bustFill: $('bust-fill'), health: $('health'), healthFill: $('health-fill'), clock: $('clock'), map: $('minimap'),
    };
    this.ctx = this.el.map.getContext('2d');
    this.waypoint = null;
    this.moneyShown = game.money;
    this.paintCity();
    this.lastHeat = -1;
    // hero chips: a portrait per hero, the one you play ringed in their colour
    this.heroEl = $('heroes');
    this.heroChips = game.players.map((p) => {
      const d = document.createElement('div');
      d.className = 'hero';
      d.style.setProperty('--c', p.color);
      d.append(portrait(p.hero.look, 96));
      const n = document.createElement('span'); n.textContent = p.name; d.append(n);
      this.heroEl.append(d);
      return d;
    });
    const k = document.createElement('div'); k.className = 'hint'; k.textContent = 'X · switch'; this.heroEl.append(k);
    this.heroHint = k;
    // a rigged model ships with a rendered portrait (tools/blender/portrait.py): paint it over
    // the procedural face once it loads, on the hero's colour
    Assets.onReady(() => game.players.forEach((p, i) => {
      const url = Assets.url(Assets.chars.get(p.name.toLowerCase())?.spec?.portrait);
      if (!url) return;
      const img = new Image();
      img.onload = () => {
        const c = this.heroChips[i].querySelector('canvas'), g = c.getContext('2d'), S = c.width;
        g.save(); g.clearRect(0, 0, S, S);
        g.beginPath(); g.arc(S / 2, S / 2, S / 2, 0, Math.PI * 2); g.clip();
        const bg = g.createRadialGradient(S / 2, S * 0.4, S * 0.1, S / 2, S / 2, S * 0.7);
        bg.addColorStop(0, '#ffffff'); bg.addColorStop(0.25, p.color); bg.addColorStop(1, '#0b1020');
        g.fillStyle = bg; g.fillRect(0, 0, S, S);
        g.drawImage(img, 0, 0, S, S);
        g.restore();
      };
      img.src = url;
    }));
  }

  paintCity() {
    const c = document.createElement('canvas');
    c.width = MW; c.height = MH;
    const g = c.getContext('2d');
    const X = (x) => x - X0, Z = (z) => z - Z0;
    g.fillStyle = '#16465c'; g.fillRect(0, 0, MW, MH);
    g.fillStyle = '#2a2d33'; g.fillRect(X(-EDGE), Z(-EDGE), 2 * EDGE, 2 * EDGE);
    g.fillStyle = '#d8c48f'; g.fillRect(X(EDGE), Z(-EDGE), SHORE_X - EDGE, 2 * EDGE);
    g.fillStyle = '#8b6b48';
    g.fillRect(X(PIER.x0), Z(-PIER.hw), PIER.x1 - PIER.x0, PIER.hw * 2);
    g.fillRect(X(PIER.px0), Z(-PIER.phw), PIER.px1 - PIER.px0, PIER.phw * 2);
    for (let i = 0; i < N - 1; i++) for (let j = 0; j < N - 1; j++) {
      const k = blockKind(i, j);
      g.fillStyle = k === 'park' ? '#3f6b35' : k === 'docks' ? '#4a4038' : '#575b63';
      g.fillRect(X(ROADS[i] + HALF_ROAD), Z(ROADS[j] + HALF_ROAD), ROADS[i + 1] - ROADS[i] - 2 * HALF_ROAD, ROADS[j + 1] - ROADS[j] - 2 * HALF_ROAD);
    }
    // the marsh lagoon, the marina jetty and the jump ramps
    g.fillStyle = '#3e5a37';
    g.fillRect(X(ROADS[0] + HALF_ROAD), Z(ROADS[4] + HALF_ROAD), ROADS[1] - ROADS[0] - 2 * HALF_ROAD, ROADS[5] - ROADS[4] - 2 * HALF_ROAD);
    g.fillStyle = '#245a5a';
    g.beginPath();
    for (let k = 0; k <= 48; k++) { const a = (k / 48) * Math.PI * 2, R = marshR(a); g.lineTo(X(MARSH.x + Math.cos(a) * R), Z(MARSH.z + Math.sin(a) * R)); }
    g.fill();
    g.fillStyle = '#8b6b48';
    g.fillRect(X(JETTY.x0), Z(JETTY.z0), JETTY.x1 - JETTY.x0, JETTY.z1 - JETTY.z0);
    g.fillStyle = '#ff7a1a';
    for (const R of RAMPS) { g.beginPath(); g.arc(X(R.x), Z(R.z), 4, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = '#8a8f99';
    for (const l of this.game.city.lots) g.fillRect(X(l.x - l.w / 2), Z(l.z - l.d / 2), l.w, l.d);
    g.fillStyle = '#c9ccd2';
    for (const r of ROADS) { g.fillRect(X(r - 2), Z(-EDGE), 4, 2 * EDGE); g.fillRect(X(-EDGE), Z(r - 2), 2 * EDGE, 4); }
    this.cityLayer = c;
  }

  /** Crosshair while aiming on foot, in the gadget's colour. */
  crosshair() {
    const g = this.game;
    const x = this.xhair || (this.xhair = document.getElementById('xhair'));
    if (!x) return;
    x.style.display = g.aiming ? '' : 'none';
    if (g.aiming) x.style.color = g.gadgets.current.color;
  }

  toast(text, kind = '') {
    const d = document.createElement('div');
    d.className = 'toast ' + kind;
    d.textContent = text;
    this.el.toasts.appendChild(d);
    setTimeout(() => d.classList.add('out'), 2800);
    setTimeout(() => d.remove(), 3400);
    while (this.el.toasts.children.length > 4) this.el.toasts.firstChild.remove();
  }

  banner(title, sub = '', kind = '') {
    const b = this.el.banner;
    b.className = 'show ' + kind;
    b.innerHTML = `<div class="t"></div><div class="s"></div>`;
    b.querySelector('.t').textContent = title;
    b.querySelector('.s').textContent = sub;
    clearTimeout(this.bannerT);
    this.bannerT = setTimeout(() => { b.className = ''; }, 3600);
  }

  center(text) {
    this.el.center.textContent = text;
    this.el.center.classList.add('show');
    clearTimeout(this.centerT);
    this.centerT = setTimeout(() => this.el.center.classList.remove('show'), 600);
  }

  objective(text) { this.el.objective.textContent = text; this.el.objective.style.display = text ? '' : 'none'; }

  update(dt) {
    const g = this.game, E = this.el;
    const P = g.police;
    // heat badges
    if (P.heat !== this.lastHeat || !P.seen) {
      this.lastHeat = P.heat;
      E.heat.innerHTML = '';
      for (let k = 0; k < 5; k++) {
        const s = document.createElement('span');
        s.className = 'badge' + (k < P.heat ? ' on' : '') + (k < P.heat && !P.seen && Math.floor(g.time * 3) % 2 ? ' blink' : '');
        E.heat.appendChild(s);
      }
    }
    // a witness on the phone, and what the police know about you
    if (P.pending) { E.witness.style.display = ''; E.witness.textContent = `☎ WITNESS CALLING · ${Math.max(0, P.pending.t).toFixed(1)}`; }
    else E.witness.style.display = 'none';
    const d = P.desc, pv = g.player.vehicle;
    const dk = d ? [d.hero, d.veh?.id, d.veh?.color, d.plate, g.player.name, pv?.id, pv?.color].join('|') : '';
    if (dk !== this.lastDesc) {
      this.lastDesc = dk;
      E.desc.innerHTML = '';
      if (d) {
        const chip = (stale, text, swatch) => {
          const c = document.createElement('span'); c.className = 'd' + (stale ? ' stale' : '');
          if (swatch !== undefined) { const i = document.createElement('i'); i.style.background = '#' + swatch.toString(16).padStart(6, '0'); c.append(i); }
          c.append(text); E.desc.append(c);
        };
        const l = document.createElement('span'); l.className = 'lbl'; l.textContent = 'WANTED:'; E.desc.append(l);
        chip(d.hero !== g.player.name, d.hero.toUpperCase());
        const vStale = !pv || pv.id !== d.veh?.id || pv.color !== d.veh?.color;
        if (d.veh) chip(vStale, d.veh.name, d.veh.color);
        if (d.plate) chip(vStale, d.plate);
      }
    }
    // hero chips
    if (this.activeHero !== g.player) {
      this.activeHero = g.player;
      g.players.forEach((p, i) => this.heroChips[i].classList.toggle('on', p === g.player));
    }
    g.players.forEach((p, i) => this.heroChips[i].classList.toggle('wanted', p !== g.player && p.heat > 0));
    // money counts up
    this.moneyShown += (g.money - this.moneyShown) * Math.min(1, dt * 6);
    E.money.textContent = '$' + fmt(Math.round(this.moneyShown));
    // vehicle
    const v = g.player.vehicle;
    if (v) {
      const mph = v.kind === 'heli' ? Math.round(v.speed * 2.237) : Math.round(Math.abs(v.vf) * 2.237);
      E.speed.innerHTML = `${mph}<small>${v.kind === 'heli' ? ' mph · ' + Math.round(v.y) + ' m' : ' mph'}</small>`;
      E.veh.textContent = v.kind === 'heli' ? (v.police ? 'Police Helicopter' : 'Skyline Heli') : v.spec.name;
      E.health.style.display = '';
      E.healthFill.style.width = clamp(v.health, 0, 100) + '%';
      E.healthFill.style.background = v.health > 50 ? '#7cff6b' : v.health > 25 ? '#ffb000' : '#ff3b3b';
      E.fuel.style.display = g.auto ? 'none' : '';
      E.fuelFill.style.width = clamp((v.fuel ?? 1) * 100, 0, 100) + '%';
      E.fuel.classList.toggle('low', (v.fuel ?? 1) < 0.15);
    } else { E.speed.textContent = ''; E.veh.textContent = ''; E.health.style.display = 'none'; E.fuel.style.display = 'none'; }
    // on foot: the pace, and the stamina bar while it isn't full
    const pk = !v && g.player.parkour, pl = g.player;
    if (pk && !g.auto && !g.trailer?.active) {
      E.veh.textContent = pk.winded ? 'Out of breath' : pk.sprinting ? 'Sprinting' : pl.autoRun ? 'Auto-run' : pl.walking ? 'Walking' : '';
      const show = pk.stamina < 0.999 || pk.sprinting;
      E.stamina.style.display = show ? '' : 'none';
      if (show) { E.staminaFill.style.width = (pk.stamina * 100).toFixed(1) + '%'; E.stamina.classList.toggle('winded', pk.winded); }
    } else E.stamina.style.display = 'none';
    // gadget
    const G = g.gadgets?.current;
    if (G) {
      const key = G.id + (g.gadgets.held ? 'h' : '') + (g.input.usingPad ? g.input.padKind : 'k') + (g.auto ? 'a' : '') + (g.player.mode === 'foot' ? 'f' : 'v');
      if (this.heroHint) this.heroHint.textContent = `${g.input.label('switch')} · switch`;
      if (key !== this.lastGadget) {
        this.lastGadget = key;
        const el = document.getElementById('gadget');
        el.style.color = G.color;
        el.innerHTML = '';
        el.append(`${(g.gadgets.sel + 1) % 10} · ${G.name}`);
        const sm = document.createElement('small');
        const L = (a) => g.input.label(a);
        const pad = g.input.usingPad, foot = g.player.mode === 'foot';
        const fire = pad ? (foot ? GLY(g, 'fire') : L('gadget')) : 'G';
        sm.textContent = g.gadgets.held ? `${fire} · throw it` : g.auto ? 'gadget showcase'
          : pad ? `${foot ? L('aim') + ' aim · ' : ''}${fire} fire · ${L('wheel')}: wheel`
            : `G · use   1–0 · switch${foot ? '   right mouse · aim' : ''}`;
        el.append(sm);
      }
    }
    this.crosshair();
    // arrest meter
    E.bust.style.display = P.bust > 0.02 ? '' : 'none';
    E.bustFill.style.width = P.bust * 100 + '%';
    // prompt
    const m = g.missions.prompt;
    const near = g.player.mode === 'foot' ? g.nearestVehicle() : null;
    const L = (a) => g.input.label(a);
    E.prompt.textContent = m ? `${L('action')} · ${m.name}` : g.fuelPrompt ? g.fuelPrompt : near ? `${L('use')} · ${near.kind === 'heli' ? 'Fly' : near.driver ? 'Take' : near.kind === 'boat' ? 'Board' : 'Drive'} ${near.kind === 'heli' ? 'helicopter' : near.spec.name}` : (g.player.mode === 'heli' && g.player.vehicle.grounded ? `${L('use')} · Get out` : g.player.person.swimming ? `Swimming · ${L('sprint')} faster · swim into a dock or wall to climb out` : '');
    E.prompt.style.display = E.prompt.textContent ? '' : 'none';
    // clock
    const h = g.sky.hour;
    const hh = Math.floor(h), mm = Math.floor((h - hh) * 60);
    E.clock.textContent = `${((hh + 11) % 12) + 1}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'AM' : 'PM'}`;
    this.drawMap();
  }

  drawMap() {
    const g = this.game, ctx = this.ctx;
    const W = this.el.map.width, H = this.el.map.height;
    const t = g.player.target();
    const cy = g.camera.yaw + g.camera.orbit;
    const dx = Math.sin(cy), dz = Math.cos(cy);
    const rx = -dz, rz = dx;
    const v = g.player.vehicle;
    const s = (v ? clamp(1.25 - v.speed / 60, 0.55, 1.25) : 1.4) * (W / 220) * (g.player.mode === 'heli' ? 0.7 : 1);
    const cx = W / 2, cyy = H / 2;
    const toScreen = (x, z) => {
      const ox = x - t.x, oz = z - t.z;
      return [cx + (ox * rx + oz * rz) * s, cyy - (ox * dx + oz * dz) * s];
    };
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cyy, W / 2 - 2, 0, Math.PI * 2); ctx.clip();
    ctx.setTransform(rx * s, -dx * s, rz * s, -dz * s, cx + s * (rx * (X0 - t.x) + rz * (Z0 - t.z)), cyy - s * (dx * (X0 - t.x) + dz * (Z0 - t.z)));
    ctx.drawImage(this.cityLayer, 0, 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    // mission markers
    const blink = Math.floor(g.time * 4) % 2;
    const dot = (x, z, col, r = 4, edge = true) => {
      let [sx, sy] = toScreen(x, z);
      const ddx = sx - cx, ddy = sy - cyy, d = Math.hypot(ddx, ddy), R = W / 2 - 8;
      if (d > R) { if (!edge) return; sx = cx + ddx / d * R; sy = cyy + ddy / d * R; }
      ctx.fillStyle = col; ctx.beginPath(); ctx.arc(sx, sy, r, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 1.5; ctx.stroke();
    };
    if (!g.missions.active) for (const m of g.missions.list) dot(m.at.x, m.at.z, '#' + m.color.toString(16).padStart(6, '0'), 5);
    for (const l of g.city.landmarks) if (l.icon === 'heli' || l.icon === 'boat' || l.icon === 'marsh' || l.icon === 'landmark') dot(l.x, l.z, l.icon === 'heli' ? '#9ad9ea' : l.icon === 'boat' ? '#4dd8ff' : l.icon === 'landmark' ? '#ffd166' : '#9be36b', 4);
    if (this.waypoint) dot(this.waypoint.x, this.waypoint.z, '#ffe14d', 6);
    for (const h of g.players) if (h !== g.player) { const ht = h.target(); dot(ht.x, ht.z, h.color, 5); }
    for (const c of g.police.cars) dot(c.x, c.z, blink ? '#ff3b3b' : '#3b7bff', 3.5, false);
    if (g.police.heli) dot(g.police.heli.x, g.police.heli.z, blink ? '#3b7bff' : '#ff3b3b', 4.5, false);
    if (g.missions.active?.rivals) for (const r of g.missions.active.rivals) dot(r.x, r.z, '#ff8fd0', 3, false);
    // search radius while hiding
    if (g.police.heat > 0 && !g.police.seen) {
      ctx.strokeStyle = 'rgba(255,80,80,0.5)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(cx, cyy, 90 * s, 0, Math.PI * 2); ctx.stroke();
    }
    // player arrow
    const ent = v || g.player.person;
    const a = -(ent.yaw - cy);
    ctx.translate(cx, cyy); ctx.rotate(a);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.moveTo(0, -8); ctx.lineTo(6, 6); ctx.lineTo(0, 3); ctx.lineTo(-6, 6); ctx.closePath(); ctx.fill();
    ctx.restore();
    // north
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const [nx, ny] = [cx + (-rz) * 0, 0];
    void nx; void ny;
    ctx.strokeStyle = 'rgba(255,255,255,0.75)'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(cx, cyy, W / 2 - 2, 0, Math.PI * 2); ctx.stroke();
  }
}
