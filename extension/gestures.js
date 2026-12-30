// Interpretazione dei gesti: logica pura, senza DOM né API di Chrome.

// Vettore delle caratteristiche: distensione di indice, medio, anulare, mignolo; distanza punta indice-polso;
// pollice-mignolo; pollice-indice; indice-medio; medio-anulare. Le distanze sono in palmi.
export const PINCH = 6; // posizione della distanza pollice-indice

// Prototipi iniziali [media, deviazione], in unità di palmo; controllati su immagini reali nei test.
export const DEFAULT_PROTOS = {
  point: { mu: [.97, .48, .45, .45, 1.85, .7, .95, 1.1, .25], sd: [.1, .14, .14, .14, .25, .3, .3, .3, .2] },
  two:   { mu: [.97, .97, .47, .45, 1.85, .6, .95, .4, 1.2], sd: [.1, .1, .14, .14, .25, .3, .3, .25, .3] },
  three: { mu: [.97, .97, .97, .45, 1.85, .6, .9, .4, .4], sd: [.1, .1, .1, .14, .25, .3, .3, .25, .25] },
  open:  { mu: [.97, .97, .97, .97, 1.75, 1.2, .75, .4, .35], sd: [.1, .1, .1, .1, .25, .35, .35, .25, .25] },
  fist:  { mu: [.42, .42, .35, .38, .95, .7, .35, .2, .25], sd: [.14, .14, .14, .14, .2, .2, .25, .15, .15] },
};

// Parametri adattivi: [valore iniziale, minimo, massimo].
export const PARAMS = {
  pinchOn: [.28, .15, .5],       // soglia di chiusura del pinch (palmi)
  poseMs: [90, 60, 200],         // stabilità richiesta a una posa
  holdMs: [900, 600, 1500],      // gesti mantenuti
  dragHoldMs: [300, 200, 600],   // pinch prolungato
  swipeDist: [1.1, .6, 2],       // ampiezza minima dello swipe (palmi)
  swipeMaxMs: [500, 300, 900],   // durata massima dello swipe
  cooldownMs: [700, 400, 1500],
  scrollGain: [900, 400, 2000],  // px/s per palmo di spostamento
  minCutoff: [1.2, .5, 3],       // filtro del cursore: più basso = più stabile
  minConf: [.5, .4, .7],
};
export const DEFAULT_PARAMS = Object.fromEntries(Object.entries(PARAMS).map(([k, v]) => [k, v[0]]));
export const DEFAULT_BOX = { cx: .5, cy: .5, w: .5, h: .45 };

export const COMMANDS = {
  back: 'Pagina precedente', forward: 'Pagina successiva',
  prevTab: 'Scheda precedente', nextTab: 'Scheda successiva',
  newTab: 'Nuova scheda', closeTab: 'Chiudi scheda', reload: 'Ricarica la pagina',
  menu: 'Apri il menu', omnibox: 'Cerca o apri un indirizzo', toggle: 'Pausa e ripresa',
};
export const POSE_NAMES = { point: 'Indice esteso', two: 'Due dita', three: 'Tre dita', open: 'Mano aperta', fist: 'Pugno' };
export const MOTION_NAMES = { hold: 'mantenuto', left: 'verso sinistra', right: 'verso destra', up: 'verso l’alto', down: 'verso il basso' };
export const CORE_POSES = ['point', 'two']; // cursore e scroll: non associabili a comandi
export const DEFAULT_BINDINGS = [
  { pose: 'open', motion: 'left', command: 'back' },
  { pose: 'open', motion: 'right', command: 'forward' },
  { pose: 'three', motion: 'left', command: 'prevTab' },
  { pose: 'three', motion: 'right', command: 'nextTab' },
  { pose: 'fist', motion: 'hold', command: 'toggle' },
];
const OPPOSITE = { left: 'right', right: 'left', up: 'down', down: 'up' };

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Landmark MediaPipe -> campione: feature indipendenti da distanza e rotazione, posizione già specchiata. */
export function toSample(lm, aspect, t) {
  const p = lm.map(q => [q.x * aspect, q.y, q.z * aspect]);
  const d = (a, b) => Math.hypot(p[a][0] - p[b][0], p[a][1] - p[b][1], p[a][2] - p[b][2]);
  const palm = (d(0, 5) + d(0, 9) + d(0, 17)) / 3 || 1e-6;
  const straight = m => d(m, m + 3) / (d(m, m + 1) + d(m + 1, m + 2) + d(m + 2, m + 3) || 1e-6);
  return {
    t, palm,
    f: [straight(5), straight(9), straight(13), straight(17), d(8, 0) / palm, d(4, 17) / palm, d(4, 8) / palm, d(8, 12) / palm, d(12, 16) / palm],
    // Nocca dell'indice: non si sposta quando pollice e indice si uniscono.
    x: 1 - lm[5].x, y: lm[5].y,
    // Centro del palmo: gli spostamenti si misurano dividendo per palm.
    mx: (1 - lm[9].x) * aspect, my: lm[9].y,
  };
}

export const distance2 = (f, { mu, sd }) => f.reduce((s, v, i) => s + ((v - mu[i]) / sd[i]) ** 2, 0) / f.length;

/** Prototipo più vicino. La confidenza unisce aderenza al prototipo e margine sul secondo. */
export function classify(f, protos) {
  let pose = null, best = Infinity, second = Infinity;
  for (const id in protos) {
    const d2 = distance2(f, protos[id]);
    if (d2 < best) { second = best; best = d2; pose = id; } else if (d2 < second) second = d2;
  }
  const margin = second === Infinity ? 1 : 1 - 2 / (1 + Math.exp(second - best));
  return { pose, conf: Math.exp(-best / 4) * margin, d2: best };
}

/** One Euro Filter: stabile da fermo, reattivo in movimento. */
export class OneEuro {
  constructor(beta = 5) { this.beta = beta; this.reset(); }
  reset() { this.x = null; this.dx = 0; }
  next(x, t, minCutoff) {
    if (this.x === null) { this.x = x; this.t = t; return x; }
    const dt = Math.max(.001, (t - this.t) / 1000);
    const alpha = c => 1 / (1 + 1 / (2 * Math.PI * c * dt));
    this.dx += alpha(1) * ((x - this.x) / dt - this.dx);
    this.x += alpha(minCutoff + this.beta * Math.abs(this.dx)) * (x - this.x);
    this.t = t;
    return this.x;
  }
}

/** Spostamento più ampio in una sequenza di campioni, entro maxMs. */
export function largestStroke(samples, axis, maxMs = 900) {
  let best = { amp: 0, ms: 0, dir: null, end: 0 };
  for (let j = 1; j < samples.length; j++) {
    for (let i = j - 1; i >= 0 && samples[j].t - samples[i].t <= maxMs; i--) {
      const v = (samples[j][axis] - samples[i][axis]) / samples[j].palm;
      if (Math.abs(v) > best.amp + .02) {
        best = { amp: Math.abs(v), ms: samples[j].t - samples[i].t, end: samples[j].t,
          dir: axis === 'mx' ? (v > 0 ? 'right' : 'left') : (v > 0 ? 'down' : 'up') };
      }
    }
  }
  return best;
}

export const meanVector = list => list[0].map((_, i) => list.reduce((s, f) => s + f[i], 0) / list.length);

const RETRY_MS = 4000;   // entro questo tempo un secondo tentativo ripete il primo
const LOST_MS = 250;     // buchi di rilevamento tollerati
const HISTORY_MS = 15000;
const DRAG_DIST = .025;  // frazione della finestra
const SCROLL_DEAD = .2;  // palmi

/** Per ogni campione, la soglia minima con cui il pinch sarebbe scattato: servono due campioni chiusi di seguito. */
const pinchNeeds = list => list.map((h, i) => ({ ...h, d: i ? Math.max(h.f[PINCH], list[i - 1].f[PINCH]) : h.f[PINCH] }));

const ALL = { pointer: true, scroll: true, commands: true };

/** Macchina a stati di una mano: un campione per volta, restituisce cursore, stato ed eventi. */
export class GestureEngine {
  /** shared: sospensione, ultimo comando e numerazione, in comune tra le due mani. */
  constructor(config, shared = { suspended: false, lastCommand: null, nextId: 1 }) {
    this.shared = shared;
    this.history = [];
    this.snaps = [];
    this.fx = new OneEuro(); this.fy = new OneEuro();
    this.cursor = { x: .5, y: .5 };
    this.configure(config);
    this.release();
  }

  configure({ protos = DEFAULT_PROTOS, params = DEFAULT_PARAMS, bindings = DEFAULT_BINDINGS, box = DEFAULT_BOX, sensitivity = 1 } = {}) {
    Object.assign(this, { protos, p: { ...DEFAULT_PARAMS, ...params }, bindings, box: { ...DEFAULT_BOX, ...box }, sensitivity });
  }

  get suspended() { return this.shared.suspended; }
  set suspended(v) { this.shared.suspended = v; }
  get lastCommand() { return this.shared.lastCommand; }
  set lastCommand(v) { this.shared.lastCommand = v; }

  /** Dimentica la mano corrente. */
  release() {
    this.cand = null; this.stable = null; this.stableConf = 0;
    this.pinch = null; this.scroll = null; this.armedAt = 0; this.restSince = 0;
    this.holdDone = false; this.lastPointT = -Infinity; this.unknownSince = 0; this.ambiguous = false;
    this.fx.reset(); this.fy.reset(); this.trail = [];
  }

  /** role: che cosa può fare questa mano. */
  update(t, sample, role = ALL) {
    const events = [];
    this.finishSnaps(t);
    if (!sample) {
      if (this.lastSeen !== undefined && t - this.lastSeen > LOST_MS && !this.lost) {
        if (this.pinch?.drag) events.push({ type: 'cancel' });
        this.release();
        this.lost = true;
      }
      return this.output(events, !this.lost && this.lastSeen !== undefined);
    }
    this.lost = false; this.lastSeen = t;
    this.history.push(sample);
    while (this.history[0].t < t - HISTORY_MS) this.history.shift();

    this.trackPose(t, sample, events);
    if (!this.suspended) {
      if (role.pointer) this.trackPointer(t, sample, events);
      else if (this.pinch) { if (this.pinch.drag) events.push({ type: 'cancel' }); this.pinch = null; }
      if (role.scroll) this.trackScroll(sample, events); else this.scroll = null;
    }
    if (role.commands) { if (!this.pinch) this.trackCommands(t, sample, events); }
    else { this.progress = 0; this.armedAt = 0; this.restSince = 0; this.holdFrom = t; } // alla ripresa si riparte da zero
    return this.output(events, true);
  }

  output(events, hand) {
    return { hand, x: this.cursor.x, y: this.cursor.y, pose: this.pinch ? 'pinch' : this.stable, conf: this.stableConf,
      ambiguous: this.ambiguous, suspended: this.suspended, progress: this.progress ?? 0, closeness: this.closeness ?? 0, dragging: !!this.pinch?.drag, events };
  }

  trackPose(t, { f }, events) {
    const c = classify(f, this.protos);
    const id = c.conf >= this.p.minConf ? c.pose : null;
    if (id !== this.cand?.id) this.cand = { id, since: t, conf: c.conf };
    else this.cand.conf += .3 * (c.conf - this.cand.conf); // coerenza nel tempo
    const age = t - this.cand.since;
    if (id && id !== this.stable && age >= this.p.poseMs) {
      // Un gesto mantenuto lasciato poco prima del termine: utile solo se subito dopo viene ripetuto.
      if (this.held && !this.holdDone && this.held.ms >= .6 * this.p.holdMs) this.holdTry = this.held;
      this.held = null;
      this.stable = id; this.stableSince = this.cand.since;
      this.armedAt = 0; this.restSince = 0; this.holdDone = false; this.scroll = null;
    } else if (!id && this.stable && age > LOST_MS) {
      this.stable = null; this.scroll = null;
    }
    this.stableConf = id && id === this.stable ? this.cand.conf : 0;
    const unknown = !id && !this.pinch && t - this.lastPointT > 400;
    if (!unknown) { this.unknownSince = 0; this.ambiguous = false; }
    else {
      this.unknownSince ||= t;
      if (!this.ambiguous && t - this.unknownSince > 400) { this.ambiguous = true; events.push({ type: 'ambiguous' }); }
    }
  }

  trackPointer(t, s, events) {
    const d = s.f[PINCH];
    this.closeness = this.pinch ? 1 : clamp(1 - (d - this.p.pinchOn) / (.85 - this.p.pinchOn), 0, 1); // 1 = click
    const pointing = this.stable === 'point' && this.cand.id !== 'fist';
    if (pointing && this.cand.id === 'point') this.lastPointT = t;
    if (!this.pinch && t - this.lastPointT > 300) { this.fx.reset(); this.fy.reset(); this.trail = []; return; }

    const w = this.box.w / this.sensitivity, h = this.box.h / this.sensitivity;
    const x = this.fx.next(clamp((s.x - this.box.cx) / w + .5, 0, 1), t, this.p.minCutoff);
    const y = this.fy.next(clamp((s.y - this.box.cy) / h + .5, 0, 1), t, this.p.minCutoff);
    this.trail.push({ t, x, y });
    while (this.trail[0].t < t - 400) this.trail.shift();

    // Nel pugno pollice e indice sono vicini, ma la punta dell'indice è ripiegata verso il polso.
    const closed = s.f[4] > 1.1 && d < (this.pinch ? this.p.pinchOn * 1.5 : this.p.pinchOn);
    if (!this.pinch) {
      if (!closed) { this.closedFrames = 0; this.cursor = { x, y }; return; }
      this.closedFrames = (this.closedFrames ?? 0) + 1;
      if (this.closedFrames < 2) return;
      // Punto mirato poco prima che le dita si chiudessero.
      const aim = this.trail.findLast(q => q.t <= t - 100) ?? this.trail[0];
      this.pinch = { t, ox: x, oy: y, ax: aim.x, ay: aim.y, min: d, drag: false, jitter: this.restJitter() };
      this.cursor = { x: aim.x, y: aim.y };
      events.push({ type: 'pinch' });
      return;
    }
    const k = this.pinch;
    if (closed) {
      k.min = Math.min(k.min, d); k.openFrames = 0;
      const moved = Math.hypot(x - k.ox, y - k.oy), held = t - k.t;
      if (!k.drag && ((held > this.p.dragHoldMs && moved > DRAG_DIST) || moved > DRAG_DIST * 4)) {
        k.drag = true;
        events.push({ type: 'dragstart', x: k.ax, y: k.ay });
      }
      if (k.drag) {
        this.cursor = { x: clamp(k.ax + x - k.ox, 0, 1), y: clamp(k.ay + y - k.oy, 0, 1) };
        events.push({ type: 'drag', ...this.cursor });
      }
      return;
    }
    k.openFrames = (k.openFrames ?? 0) + 1;
    if (k.openFrames < 2) return;
    const fist = s.f[4] <= 1.1; // chiusura a pugno: non è un rilascio intenzionale
    if (k.drag) events.push(fist ? { type: 'cancel' } : { type: 'drop', ...this.cursor });
    else if (!fist) events.push({ type: 'click', x: k.ax, y: k.ay, ms: t - k.t, d: k.min, jitter: k.jitter, retry: this.pinchRetry(k.t, s) });
    this.pinch = null; this.pinchEnd = t; this.closedFrames = 0;
    this.lastPointT = t;
  }

  /** Tremolio a mano ferma prima del pinch (null se era in movimento). */
  restJitter() {
    const h = this.trail.slice(0, -2);
    if (h.length < 5) return null;
    const mx = h.reduce((s, q) => s + q.x, 0) / h.length, my = h.reduce((s, q) => s + q.y, 0) / h.length;
    const j = Math.sqrt(h.reduce((s, q) => s + (q.x - mx) ** 2 + (q.y - my) ** 2, 0) / h.length);
    return j < .02 ? j : null;
  }

  /** Scroll "a joystick": la distanza dal punto di partenza determina la velocità. */
  trackScroll(s, events) {
    if (this.stable !== 'two' || this.cand.id !== 'two' || this.pinch) { return; }
    this.scroll ??= { y: s.y, palm: s.palm };
    const d = (s.y - this.scroll.y) / this.scroll.palm;
    const v = Math.sign(d) * Math.max(0, Math.abs(d) - SCROLL_DEAD) * this.p.scrollGain;
    if (v) events.push({ type: 'scroll', v });
  }

  trackCommands(t, s, events) {
    this.progress = 0;
    const options = this.bindings.filter(b => b.pose === this.stable && (!this.suspended || b.command === 'toggle'));
    if (!options.length) return;
    const recent = this.history.filter(h => h.t >= Math.max(this.stableSince, t - 120));
    const span = t - recent[0].t;
    const speed = span < 60 ? Infinity : Math.hypot(s.mx - recent[0].mx, s.my - recent[0].my) / s.palm / span * 1000;
    const cooling = t - (this.lastCommand?.t ?? -Infinity) < this.p.cooldownMs;

    const hold = options.find(b => b.motion === 'hold');
    if (hold && !this.holdDone && this.cand.id === this.stable) {
      this.holdFrom ??= null;
      if (speed > 2 && span >= 60) this.holdFrom = t;
      const start = Math.max(this.stableSince, this.holdFrom ?? 0);
      this.progress = clamp((t - start) / this.p.holdMs, 0, 1);
      this.held = { pose: this.stable, ms: t - start, t };
      if (this.progress === 1 && !cooling) { this.holdDone = true; this.progress = 0; this.fire(t, hold, start, events); return; }
    }

    // Uno swipe parte solo da mano ferma: così né l'ingresso né il ritorno della mano lo attivano.
    if (!this.armedAt) {
      if (speed < 1) { this.restSince ||= t; if (t - this.restSince >= 100) this.armedAt = t; } else this.restSince = 0;
      return;
    }
    for (const b of options) {
      const axis = b.motion === 'left' || b.motion === 'right' ? 'mx' : b.motion === 'hold' ? null : 'my';
      if (!axis) continue;
      const cross = axis === 'mx' ? 'my' : 'mx', sign = b.motion === 'right' || b.motion === 'down' ? 1 : -1;
      const from = this.history.find(h => h.t >= Math.max(this.armedAt - 100, t - this.p.swipeMaxMs) &&
        (s[axis] - h[axis]) * sign >= this.p.swipeDist * s.palm && Math.abs(s[axis] - h[axis]) > 1.8 * Math.abs(s[cross] - h[cross]));
      if (!from) continue;
      this.armedAt = 0; this.restSince = 0;
      const returning = this.lastCommand?.motion === OPPOSITE[b.motion] && t - this.lastCommand.t < 2 * this.p.cooldownMs;
      if (!cooling && !returning) this.fire(t, b, from.t, events);
      return;
    }
  }

  fire(t, binding, start, events) {
    const retry = binding.motion === 'hold' ? this.holdRetry(binding, start) : this.swipeRetry(binding, start);
    const event = { retry, type: 'command', id: this.shared.nextId++, command: binding.command, pose: binding.pose, motion: binding.motion,
      conf: this.cand.conf, ms: Math.round(t - start), sinceLast: this.lastCommand ? t - this.lastCommand.t : null };
    if (binding.command === 'toggle') { this.suspended = !this.suspended; this.cursor = { x: .5, y: .5 }; }
    this.lastCommand = { t, motion: binding.motion };
    this.snaps.push({ ...event, t, start });
    if (this.snaps.length > 5) this.snaps.shift();
    events.push(event);
  }

  /* Tentativi falliti e subito ripetuti con successo. Restituiscono di quanto è stata mancata la soglia, o null. */

  holdRetry(binding, start) {
    const h = this.holdTry;
    this.holdTry = null;
    return h && h.pose === binding.pose && start - h.t < RETRY_MS ? { heldMs: h.ms } : null;
  }

  swipeRetry({ pose, motion }, start) {
    const from = Math.max(start - RETRY_MS, (this.lastCommand?.t ?? -Infinity) + 300);
    const axis = motion === 'left' || motion === 'right' ? 'mx' : 'my';
    const seen = this.history.filter(h => h.t >= from && h.t <= start).map(h => ({ ...h, c: classify(h.f, this.protos) })).filter(h => h.c.pose === pose && h.c.d2 < 6);
    if (seen.length < 5) return null;
    const { amp, ms, dir, end } = largestStroke(seen, axis);
    if (dir !== motion || amp < .5 * this.p.swipeDist) return null;
    // È una ripetizione solo se la mano era tornata indietro prima del tentativo riuscito.
    const peak = seen.find(h => h.t === end), last = this.history.findLast(h => h.t <= start);
    if (Math.abs(last[axis] - peak[axis]) / last.palm < .5 * amp) return null;
    const during = seen.filter(h => h.t >= end - ms - 100 && h.t <= end), f = meanVector(during.map(h => h.f));
    const unsure = classify(f, this.protos).conf < this.p.minConf;
    const short = amp < this.p.swipeDist, slow = !short && ms > this.p.swipeMaxMs;
    return short || slow || unsure ? { ...(short && { amp }), ...(slow && { ms }), ...(unsure && { f }) } : null;
  }

  pinchRetry(start, now) {
    const h = pinchNeeds(this.history.filter(q => q.t >= Math.max(start - RETRY_MS, this.pinchEnd ?? 0) && q.t < start - 150 && q.f[4] > 1.1));
    if (h.length < 5) return null;
    let k = 0;
    h.forEach((q, i) => { if (q.d < h[k].d) k = i; });
    const d = h[k].d, reopened = part => part.some(q => q.d > 1.8 * d); // non un pollice che oscilla vicino all'indice
    const near = d >= this.p.pinchOn && d < this.p.pinchOn * 1.7;
    return near && reopened(h.slice(0, k)) && reopened(h.slice(k + 1)) && Math.hypot(h[k].x - now.x, h[k].y - now.y) < .05 ? { d } : null;
  }

  /** Completa la descrizione numerica del gesto quando il movimento è terminato. */
  finishSnaps(t) {
    for (const s of this.snaps) if (!s.f && t - s.t > 500) this.describe(s, this.history.filter(h => h.t >= s.start - 100 && h.t <= s.t + 400), s.t);
  }

  describe(target, samples, until) {
    const during = samples.filter(h => h.t <= until);
    target.f = meanVector((during.length ? during : samples).map(h => h.f));
    if (target.motion !== 'hold') {
      const { amp, ms } = largestStroke(samples, target.motion === 'left' || target.motion === 'right' ? 'mx' : 'my');
      Object.assign(target, { amp, strokeMs: ms });
    }
    return target;
  }

  /** Dati numerici di un comando recente, per una conferma o una correzione. */
  snapshot(id) {
    const s = this.snaps.find(q => q.id === id);
    if (s && !s.f) this.describe(s, this.history.filter(h => h.t >= s.start - 100), s.t);
    return s?.f ? s : null;
  }

  /** Cerca negli ultimi secondi il tentativo più simile a un gesto non riconosciuto. */
  findMissed(pose, motion) {
    if (pose === 'pinch') {
      // Avvicinamenti di pollice e indice che non hanno mai raggiunto la soglia.
      let min = Infinity, best = null;
      for (const h of [...pinchNeeds(this.history), null]) {
        if (h && h.f[4] > 1.1 && h.d < .6) { min = Math.min(min, h.d); continue; }
        if (min < Infinity && min >= this.p.pinchOn) best = Math.min(best ?? min, min);
        min = Infinity;
      }
      return best === null ? null : { pose, d: best };
    }
    const proto = this.protos[pose];
    if (!proto) return null;
    let best = null;
    for (let i = 0; i + 5 <= this.history.length; i++) {
      const win = this.history.slice(i, i + 5), f = meanVector(win.map(h => h.f));
      const pointer = classify(f, this.protos);
      if (pointer.pose === 'point' && pointer.conf > this.p.minConf) continue;
      const d2 = distance2(f, proto);
      if (d2 < 6 && (!best || d2 < best.d2)) best = { d2, t: win[2].t };
    }
    if (!best) return null;
    const around = this.history.filter(h => Math.abs(h.t - best.t) < 700 && distance2(h.f, proto) < 9);
    const found = this.describe({ pose, motion }, around, Infinity);
    return motion !== 'hold' && !(found.amp > .3) ? { ...found, amp: undefined, strokeMs: undefined } : found;
  }
}

const PAIR_MS = 1000;   // una mano uscita da meno di così conta ancora come presente
const JUMP = 1.5;       // palmi: spostamento tra due rilevamenti oltre il quale si sospetta uno scambio di mani
const apart = (a, b) => Math.hypot(a.mx - b.mx, a.my - b.my) / Math.max(a.palm, b.palm);

/** Parte dell'inquadratura che corrisponde alla finestra, per la mano dominante. */
export function workArea({ box, twoHands, hand } = {}) {
  const area = { ...DEFAULT_BOX, ...box };
  // Con due mani la dominante sta di lato: senza calibrazione, l'area si sposta verso di lei.
  if (twoHands && area.cx === DEFAULT_BOX.cx) area.cx += hand === 'Left' ? -.12 : .12;
  return area;
}

/**
 * Coordina una o due mani. Con due: la dominante muove il cursore e clicca, l'altra scorre e dà comandi.
 * Se ne resta visibile una sola, quella fa tutto, come nella modalità a una mano.
 */
export class Hands {
  constructor(config) {
    const shared = { suspended: false, lastCommand: null, nextId: 1 };
    this.main = new GestureEngine(undefined, shared);
    this.other = new GestureEngine(undefined, shared);
    this.configure(config);
  }

  configure(config = {}) {
    const two = !!config.twoHands, hand = config.hand ?? 'auto';
    if (two !== this.two || hand !== this.hand) this.release();
    this.two = two; this.hand = hand;
    this.dominant = hand === 'auto' ? 'Right' : hand;
    const box = workArea(config);
    this.main.configure({ ...config, box });
    this.other.configure({ ...config, box: { ...box, cx: 1 - box.cx } }); // area comoda speculare
  }

  release() { this.main.release(); this.other.release(); this.last = {}; this.mainT = this.otherT = -Infinity; }
  suspend() { this.main.suspended = true; this.release(); }

  /** Assegna le mani rilevate ({ side, score, sample }). Se non sono distinguibili non ne assegna nessuna. */
  assign(t, hands) {
    if (!this.two) return { main: hands.find(h => this.hand === 'auto' || h.side === this.hand || h.score < .8) ?? null, other: null };
    let list = [...hands].sort((a, b) => b.score - a.score);
    if (list.length === 2) {
      const close = apart(list[0].sample, list[1].sample) < 1, same = list[0].side === list[1].side;
      if (close && same) list = [list[0]]; // la stessa mano rilevata due volte
      else if (close || same) return { main: null, other: null };
    }
    // Scambio: una mano "salta" lontano da sé e vicino a dov'era l'altra. Un salto altrove è solo un movimento veloce.
    const recent = side => { const p = this.last[side]; return p && t - p.t < 300 ? p : null; };
    const swapped = list.some(({ side, sample }) => {
      const own = recent(side), rival = recent(side === 'Right' ? 'Left' : 'Right');
      if (!own || !rival) return false;
      const toRival = apart(rival, sample), moved = apart(own, sample);
      return moved > JUMP && toRival < JUMP && toRival < moved;
    });
    if (swapped) return { main: null, other: null };
    for (const { side, sample } of list) this.last[side] = { t, mx: sample.mx, my: sample.my, palm: sample.palm };
    return { main: list.find(h => h.side === this.dominant) ?? null, other: list.find(h => h.side !== this.dominant) ?? null };
  }

  update(t, { main, other }) {
    if (!this.two) return { ...this.main.update(t, main?.sample ?? null), hands: main ? 1 : 0, other: null };
    if (main) this.mainT = t;
    if (other) this.otherT = t;
    const pair = t - this.mainT < PAIR_MS && t - this.otherT < PAIR_MS;
    const a = this.main.update(t, main?.sample ?? null, pair ? { pointer: true } : ALL);
    // Durante un pinch l'altra mano può solo scorrere: un cambio pagina interromperebbe il trascinamento.
    const b = this.other.update(t, other?.sample ?? null, pair ? { scroll: true, commands: !this.main.pinch } : ALL);
    const lead = pair || a.hand ? a : b, count = +!!main + +!!other;
    // La mano di supporto a riposo ha spesso una forma qualsiasi: non è un gesto incerto da segnalare.
    const events = [...a.events, ...b.events.filter(e => !pair || e.type !== 'ambiguous')];
    return { ...lead, hand: a.hand || b.hand, suspended: this.main.suspended, progress: Math.max(a.progress, b.progress), events, hands: count, other: pair ? b.pose : null };
  }

  snapshot(id) { return this.main.snapshot(id) ?? this.other.snapshot(id); }
  findMissed(pose, motion) {
    const order = this.two && pose !== 'pinch' ? [this.other, this.main] : [this.main, this.other];
    return order[0].findMissed(pose, motion) ?? order[1].findMissed(pose, motion);
  }
}
