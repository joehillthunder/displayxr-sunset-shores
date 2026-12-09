// The phone (P): "Shoreline", the island's social feed, plus a map of places and contacts.
//
// Why: what you do gets talked about. Big air, dives, police escapes, rooftop climbs, gadget
// chaos and finished jobs turn into posts by made-up locals, with a snapshot of the moment and
// likes ticking up. The newest post also slides in at the side of the screen while the phone is
// away, which reads well from a booth crowd. All text is generated from templates; snapshots
// come from the game canvas (left eye when woven), taken a beat after the event.

import { fmt } from './util.js';
import { TIPS } from './tips.js';

const HANDLES = [
  ['@palmtree_pap', '#ff7a3d'], ['@shores_daily', '#36f1ff'], ['@gullwatch', '#f2f0ea'], ['@neon.nina', '#ff3ea5'],
  ['@boardwalk_bob', '#ffb000'], ['@tidepool.tom', '#2ecc71'], ['@marsh_mel', '#9be36b'], ['@scanner_shores', '#5aa2ff'],
  ['@sunset.snaps', '#ff6b9a'], ['@pier_rat', '#c9b79c'], ['@wheel_watcher', '#b46bff'], ['@coastguard_carl', '#ffffff'],
];

const pick = (a) => a[Math.floor(Math.random() * a.length)];

// {name} hero, {veh} vehicle, {where} nearest landmark, {s} seconds, {m} metres, {mission}
const TEMPLATES = {
  air: ['Someone just launched a {veh} off the ramp by {where} 🤯 {s} s of hang time', 'Hang time: {s} seconds. Physics teachers HATE this {veh}', 'Was that a {veh} or a seagull?? 🚀 #SunsetShores'],
  dive: ['Somebody just did a {m} m {flip}dive into the water at {where} 😳', '{m} metres. No hesitation. {name} is built different 🌊', 'Lifeguard here. Please stop diving off things. (10/10 though)'],
  escape: ['Shoreline PD just lost {name} AGAIN 🚔💨', 'Sirens stopped near {where}. Whoever that was, they\'re long gone.', 'Scanner says "suspect lost". Respect 😎'],
  mission: ['Word on the boardwalk: {name} pulled off "{mission}" 💸', '"{mission}"? Done. {name} doesn\'t miss.'],
  copwreck: ['A patrol cruiser just went up in flames near {where}. Stay safe out there 🔥', 'Fire crews heading to {where}. Again.'],
  rooftop: ['Is that... someone free-climbing a {m} m building near {where}?? 🧗', '{name} on a rooftop again. Building management has questions.'],
  wanted: ['Police cars AND a helicopter chasing a {veh} near {where} 🚁', 'Whole squad out for {name} right now. Popcorn ready 🍿'],
  silenced: ['I was about to call it in but someone knocked my phone out of my hand 🙃', 'Saw something wild near {where}, then I was on the ground. Long story.'],
  respray: ['Spray Shack just turned a car {color} in 30 seconds. Witness protection for cars 🎨', 'New paint, who dis 🎨'],
  switch: ['Spotted {name} near {where}. Hi {name} 👋'],
  fireworks: ['Fireworks over {where}?? It\'s not even a holiday 🎆', 'Free fireworks show at {where} 🎇'],
  paint: ['Somebody\'s repainting cars with a paintball gun and honestly it\'s an improvement 🎨'],
  gravity: ['Did that car just... float? Near {where}?? 🛸', 'A car flew past my window. Not a metaphor.'],
  pulse: ['Every engine on the block just died at once ⚡', 'All the streetlights flickered near {where} and everyone fell over?'],
  meteor: ['A METEOR?? In Sunset Shores?? ☄️', 'NASA please explain what just hit {where} ☄️'],
};
const GADGET_KINDS = new Set(['fireworks', 'paint', 'gravity', 'pulse', 'meteor']);

export class Phone {
  constructor(game) {
    this.game = game;
    this.open = false;
    this.tab = 'feed';
    this.posts = [];
    this.queue = [];
    this.lastPost = -99;
    this.lastKind = {};
    const $ = (id) => document.getElementById(id);
    this.el = $('phone');
    this.body = $('ph-body');
    this.card = $('post');
    this.clock = $('ph-time');
    this.tabs = [...this.el.querySelectorAll('[data-t]')];
    for (const t of this.tabs) t.onclick = () => this.show(t.dataset.t);
    this.renderT = 0;
    this.thumb = document.createElement('canvas');
    this.thumb.width = 320; this.thumb.height = 180;
  }

  toggle(force) {
    this.open = force ?? !this.open;
    this.el.classList.toggle('open', this.open);
    if (this.open) { this.card.classList.remove('show'); this.render(); }
    this.game.audio?.blip(this.open ? 990 : 660, 0.05, 0.05);
  }

  show(tab) { this.tab = tab; this.sel = 0; this.render(); }

  cycle(d) {
    const T = ['feed', 'map', 'contacts', 'tips'];
    this.show(T[(T.indexOf(this.tab) + d + T.length) % T.length]);
  }

  /** Something happened: maybe post about it (a moment later, with a snapshot). */
  event(kind, info = {}) {
    const g = this.game;
    const tk = GADGET_KINDS.has(info.id) ? info.id : kind;
    const T = TEMPLATES[tk];
    if (!T) return;
    // don't flood the feed: 7 s between posts, and repeats of one kind are rarer
    const gap = g.time - (this.lastKind[tk] ?? -99);
    if (g.time - this.lastPost < 7 || gap < (GADGET_KINDS.has(tk) || tk === 'switch' ? 45 : 18)) return;
    if (tk === 'switch' && Math.random() < 0.6) return;
    this.lastPost = g.time; this.lastKind[tk] = g.time;
    const pl = g.player, v = pl.vehicle;
    const t = pl.target();
    let where = 'the beach', bd = 1e9;
    for (const l of g.city.landmarks) { const d = Math.hypot(l.x - t.x, l.z - t.z); if (d < bd) { bd = d; where = l.name; } }
    const vars = {
      name: pl.name, veh: !v ? 'person' : v.kind === 'heli' ? 'helicopter' : v.kind === 'boat' ? { speedboat: 'speedboat', jetski: 'jet ski', fanboat: 'fan-boat' }[v.type] : v.spec.name,
      where, s: info.air?.toFixed(1), m: Math.round(info.h || 0), flip: info.flip ? 'flip ' : '', mission: info.name,
      color: pick(['bubblegum pink', 'sunset orange', 'ocean blue', 'mint', 'midnight black']),
    };
    const text = pick(T).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
    const [handle, col] = pick(HANDLES);
    const big = { air: 1.6, dive: 1.4, wanted: 1.3, escape: 1.2, mission: 1.5 }[kind] || 1;
    this.queue.push({ due: g.time + 0.35, post: { handle, col, text, likes: 0, target: Math.round((300 + Math.random() * 4000) * big), at: g.time, img: null, kind: tk } });
  }

  /** A small frame grab of the current view (the left eye when the canvas is side-by-side). */
  snapshot() {
    try {
      const st = this.game.stage, c = st.canvas;
      const w = st.woven ? c.width / 2 : c.width, h = c.height;
      const g = this.thumb.getContext('2d');
      const ar = 16 / 9, sw = Math.min(w, h * ar), sh = sw / ar;
      g.drawImage(c, (w - sw) / 2, (h - sh) / 2, sw, sh, 0, 0, 320, 180);
      return this.thumb.toDataURL('image/jpeg', 0.72);
    } catch { return null; }
  }

  update(dt, input) {
    const g = this.game;
    if (input) {
      if (input.hit('KeyP') && !(this.open && input.padHit(12))) this.toggle();
      // on a pad the phone takes the D-pad, A and B while it's out: ▲▼ move, A press, B close
      input.uiCapture = this.open;
      if (this.open) {
        const rows = [...this.body.querySelectorAll('.pin')];
        if (input.padHit(13) || input.padHit(12)) {
          const d = input.padHit(13) ? 1 : -1;
          if (rows.length) { this.sel = ((this.sel || 0) + d + rows.length) % rows.length; this.mark(); }
          else this.body.scrollBy({ top: d * 140, behavior: 'smooth' });
        }
        if (input.padHit(0) && rows[this.sel || 0]) rows[this.sel || 0].click();
        if (input.padHit(1) && this.open) this.toggle(false);
      }
      if (this.open && (input.hit('BracketRight') || input.padHit(15))) this.cycle(1);
      if (this.open && (input.hit('BracketLeft') || input.padHit(14))) this.cycle(-1);
      const foot = this.el.querySelector('.ph-foot');
      if (this.open && foot) foot.textContent = `${input.label('phone')} · close    ${input.label('phoneTabs')} · tabs`;
    }
    for (let k = this.queue.length - 1; k >= 0; k--) {
      const q = this.queue[k];
      if (g.time < q.due) continue;
      this.queue.splice(k, 1);
      q.post.img = this.snapshot();
      this.posts.unshift(q.post);
      this.posts.length = Math.min(this.posts.length, 24);
      this.showCard(q.post);
      g.audio?.blip(1320, 0.05, 0.04);
    }
    for (const p of this.posts) if (p.likes < p.target) p.likes = Math.min(p.target, p.likes + Math.max(1, (p.target - p.likes) * dt * 0.5));
    if (this.cardPost) this.cardLikes.textContent = '♥ ' + fmt(this.cardPost.likes);
    this.renderT -= dt;
    if (this.open && this.renderT <= 0) { this.renderT = 0.25; this.render(); }
    if (this.clock) this.clock.textContent = document.getElementById('clock')?.textContent || '';
  }

  /** The newest post, sliding in at the side while the phone is away. */
  showCard(p) {
    if (this.open) return;
    const c = this.card;
    c.innerHTML = '';
    c.append(this.postEl(p, true));
    this.cardPost = p;
    this.cardLikes = c.querySelector('.likes');
    c.classList.add('show');
    clearTimeout(this.cardT);
    this.cardT = setTimeout(() => { c.classList.remove('show'); this.cardPost = null; }, 5200);
  }

  postEl(p, compact = false) {
    const d = document.createElement('div');
    d.className = 'pp' + (compact ? ' compact' : '');
    const head = document.createElement('div'); head.className = 'ph';
    const av = document.createElement('b'); av.style.background = p.col; av.textContent = p.handle[1].toUpperCase();
    const h = document.createElement('span'); h.textContent = p.handle;
    const ago = document.createElement('em'); ago.textContent = compact ? 'just now' : this.ago(p.at);
    head.append(av, h, ago);
    const txt = document.createElement('div'); txt.className = 'tx'; txt.textContent = p.text;
    d.append(head, txt);
    if (p.img) { const im = document.createElement('img'); im.src = p.img; d.append(im); }
    const lk = document.createElement('div'); lk.className = 'likes'; lk.textContent = '♥ ' + fmt(p.likes);
    d.append(lk);
    return d;
  }

  ago(at) {
    const s = this.game.time - at;
    return s < 60 ? Math.round(s) + 's' : Math.round(s / 60) + 'm';
  }

  /** Highlight the pad-selected row. */
  mark() {
    const rows = [...this.body.querySelectorAll('.pin')];
    rows.forEach((r, i) => r.classList.toggle('sel', i === (this.sel || 0)));
    if (this.game.input.usingPad) rows[this.sel || 0]?.scrollIntoView({ block: 'nearest' });
  }

  render() {
    const g = this.game, B = this.body;
    for (const t of this.tabs) t.classList.toggle('on', t.dataset.t === this.tab);
    B.innerHTML = '';
    if (this.tab === 'feed') {
      if (!this.posts.length) { const e = document.createElement('div'); e.className = 'empty'; e.textContent = 'Nothing yet. Do something worth posting about: hit a ramp, dive off the pier, lose the police…'; B.append(e); }
      for (const p of this.posts) B.append(this.postEl(p));
    } else if (this.tab === 'map') {
      const t = g.player.target();
      const places = [
        ...g.missions.list.map((m) => ({ name: m.name, x: m.at.x, z: m.at.z, col: '#' + m.color.toString(16).padStart(6, '0'), sub: m.blurb })),
        ...g.city.landmarks.filter((l) => l.icon).map((l) => ({ name: l.name, x: l.x, z: l.z, col: l.icon === 'landmark' ? '#ffd166' : '#9ad9ea', sub: '' })),
      ].map((p) => ({ ...p, d: Math.hypot(p.x - t.x, p.z - t.z) })).sort((a, b) => a.d - b.d);
      for (const p of places) {
        const r = document.createElement('div'); r.className = 'pin';
        const dot = document.createElement('i'); dot.style.background = p.col;
        const n = document.createElement('span'); n.textContent = p.name;
        const dd = document.createElement('em'); dd.textContent = p.d < 1000 ? Math.round(p.d) + ' m' : (p.d / 1000).toFixed(1) + ' km';
        r.append(dot, n, dd);
        r.title = p.sub;
        r.onclick = () => { g.hud.waypoint = { x: p.x, z: p.z }; g.hud.toast('Waypoint: ' + p.name); };
        B.append(r);
      }
    } else if (this.tab === 'tips') {
      for (const [title, key] of [['Lose the police', 'police'], ['Earn cash', 'cash'], ['On foot', 'foot']]) {
        const h = document.createElement('div'); h.className = 'tip-h'; h.textContent = title; B.append(h);
        for (const t of TIPS[key]) { const r = document.createElement('div'); r.className = 'tip'; r.textContent = g.tips.text(t); B.append(r); }
      }
    } else {
      const other = g.players.find((p) => p !== g.player);
      const row = (name, sub, fn) => {
        const r = document.createElement('div'); r.className = 'pin contact';
        const n = document.createElement('span'); n.textContent = name;
        const s = document.createElement('em'); s.textContent = sub;
        r.append(n, s); r.onclick = fn; B.append(r);
      };
      row(other.name, `Switch (${g.input.label('switch')})`, () => { this.toggle(false); g.switchHero(); });
      row('Mobile Mechanic', '$300 · fix your ride', () => {
        const v = g.player.vehicle;
        if (!v || v.dead) { g.hud.toast('You need to be in a vehicle', 'warn'); return; }
        if (g.money < 300) { g.hud.toast('Not enough cash', 'warn'); return; }
        g.money -= 300; v.health = 100; v.burning = 0;
        g.hud.toast('Patched up  −$300', 'good');
      });
      row('Shoreline Weather', 'Skip to the next time of day', () => g.cycleTime?.());
    }
    this.mark();
  }
}
