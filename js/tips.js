// Tips: how to lose the police and how to earn cash, in the phone's Tips tab and as hints that
// pop up when they're useful: the first time the police come after you, when an arrest is close,
// when you run out of breath, and now and then while you cruise around with nothing going on.
//
// Every tip describes what the code actually does (police.js, game.js, parkour.js, beach.js),
// so keep them in step when those rules change. {key} is replaced by the control's label for
// keyboard or pad (input.label).

export const TIPS = {
  police: [
    'Break line of sight. Patrol cars must see you to keep chasing. Duck round corners and behind buildings, and stay hidden until the search timer runs out (longer at more stars).',
    'Can\'t get arrested at a sprint. On foot, the arrest bar only fills while you\'re slow next to a cruiser, so hold {sprint} and keep moving.',
    'Watch your stamina. A sprint lasts about 7 s. Ease off before you\'re winded, or you\'ll be stuck at a jog with a cruiser on you.',
    'Respray at the Spray Shack. Roll in slowly while no cop can see you and the heat is gone on the spot ($250).',
    'Change rides. A new vehicle, or new paint, no longer fits the police description, so the search gives up sooner.',
    'Switch heroes ({switch}). The police lose track of you, but that hero keeps the heat until you switch back.',
    'Stop the call. A witness needs about 3 s on the phone to report you. Knock them over first and the call drops.',
    'The helicopter (3+ stars) sees you from about 110 m, buildings or not. Get far away fast, in a fast car or out to sea by boat.',
    'Throw a Disco Decoy (gadget 9) and get more than 25 m away. Every unit goes to the party instead of you, and stays there while it plays (about 10 s).',
    'Losing them pays. Escaping out of sight is worth $150 a star, and double on foot.',
  ],
  cash: [
    'Big air: $120 for every second off a ramp.',
    'Dives: $15 a metre into the sea, and double if you flip (press {jump} twice). The dive tower is on the pier.',
    'Missions pay the most: Tide Run $3,500, Boardwalk Sprint $2,500, Wave Runner and Clean Getaway $2,200, Sky Tour $2,000, Hot Parcel $1,800, High Dive $800.',
    'Lose the police out of sight: $150 a star, double on foot.',
    'Beach volleyball: keep a rally going over the net. Each rally of 3 or more pays $25 a hit.',
    'Avoid the costs: an arrest is −$500, a wreck −$250, and fuel, resprays and the mechanic all cost money.',
  ],
  foot: [
    '{sprint}: sprint. Shoulder-barge people, roll over car hoods, climb walls faster.',
    '{autorun}: auto-run. Steer with {move}, and pull back or press it again to stop.',
    '{walk}: walk. A slow pace for looking around.',
    '{jump} twice: front flip. Run into a wall to climb it, and you can stand on any roof.',
  ],
};

export class Tips {
  constructor(game) {
    this.game = game;
    this.i = { police: 0, cash: 0 };
    this.lastTip = -999;
    this.calm = 0; // seconds of free roam with no heat and no mission
    this.cashShown = 0;
    this.windedShown = 0;
    this.bustShown = false;
  }

  /** A tip with its control labels filled in. */
  text(t) {
    const L = (a) => this.game.input.label(a);
    return t.replace(/\{(\w+)\}/g, (_, a) => L(a));
  }

  next(kind) {
    const list = TIPS[kind];
    const t = list[this.i[kind] % list.length];
    this.i[kind]++;
    return this.text(t);
  }

  show(kind, force = false) {
    const g = this.game;
    if (g.auto || g.trailer?.active) return;
    if (!force && g.time - this.lastTip < 25) return;
    this.lastTip = g.time;
    g.hud.toast('💡 ' + this.next(kind), 'tip');
  }

  /** Heat went up: the first time it starts, a tip on how to lose them. */
  onHeat(heat, before) {
    if (before === 0) { this.bustShown = false; this.show('police'); }
  }

  onWinded() {
    const g = this.game;
    if (g.auto || this.windedShown++ >= 3) return;
    g.hud.toast(`💨 Out of breath: let go of ${g.input.label('sprint')} for a few seconds and your stamina comes back`, 'tip');
  }

  update(dt) {
    const g = this.game;
    if (g.auto || g.paused || g.trailer?.active) return;
    const P = g.police;
    // an arrest is close: say how to get out of it, once a chase
    if (P.heat > 0 && P.bust > 0.25 && !this.bustShown) {
      this.bustShown = true;
      this.lastTip = g.time;
      g.hud.toast(g.player.vehicle ? '💡 Keep moving! They cuff you when you stop next to a cruiser' : `💡 Sprint (${g.input.label('sprint')})! A sprinter can't be cuffed`, 'tip');
    }
    // cruising with nothing on: now and then, a way to earn
    if (P.heat === 0 && !g.missions.active) this.calm += dt; else this.calm = 0;
    if (this.calm > 75 && this.cashShown < 6) { this.calm = 0; this.cashShown++; this.show('cash'); }
  }
}
