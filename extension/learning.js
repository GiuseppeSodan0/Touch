// Apprendimento adattivo: logica pura. Il profilo è sempre ricalcolato da valori iniziali + esempi
// confermati dall'utente, mai dalle predizioni del sistema: così gli errori non si accumulano.
import { DEFAULT_PROTOS, DEFAULT_PARAMS, DEFAULT_BINDINGS, DEFAULT_BOX, PARAMS, PINCH, clamp, classify, meanVector, largestStroke } from './gestures.js';

const CAP = 20, CAP_HOLD = 10; // esempi conservati per gruppo: addestramento e validazione
const PRIOR = 8;           // peso dei valori iniziali, in numero di esempi
const AUTO_WEIGHT = .25;  // peso di un esempio dedotto dall'uso rispetto a uno confermato
const AUTO_MIN = 3;        // un episodio isolato non basta: serve uno schema ricorrente
const MIN_HOLDOUT = 2;     // sotto questa soglia una modifica non è validabile
const GENERIC_SD = [.12, .12, .12, .12, .25, .3, .3, .25, .25]; // per le pose personali
export const DEFAULT_PROFILE = { protos: DEFAULT_PROTOS, params: DEFAULT_PARAMS, upTo: 0 };

export const newStats = () => ({ recognized: 0, confirmed: 0, corrections: 0, ambiguous: 0, undone: 0, recMs: 0, recN: 0 });
export const newData = () => ({
  settings: { sensitivity: 1, hand: 'auto', twoHands: false, fps60: false, autoLearn: true, feedback: true },
  box: DEFAULT_BOX, bindings: DEFAULT_BINDINGS, poses: {}, // poses: nomi delle pose personali
  examples: [], nextId: 1, current: DEFAULT_PROFILE, previous: null,
  jitter: null, stats: newStats(), sessions: [],
});

/* Esempi. { id, kind, src, ok, hold, ... }
   kind 'pose':  label (null = nessun gesto), f
   kind 'swipe': ok, amp, ms       kind 'pinch': ok, d
   kind 'hold':  ok                kind 'cooldown' (solo negativi)
   ok=false indica un'attivazione involontaria. hold = riservato alla validazione. */
const group = e => `${e.kind}:${e.kind === 'pose' ? e.label : e.ok}${e.src === 'auto' ? ':auto' : ''}`;

/* Gli esempi 'auto' vengono dai gesti ripetuti: non sono certi, quindi pesano poco, non fanno mai
   da verifica e non possono espellere quelli confermati. */
const isAuto = e => e.src === 'auto';
/** Solo gli esempi automatici che formano uno schema ricorrente. */
function recurring(examples) {
  const count = {};
  for (const e of examples) if (isAuto(e)) count[group(e)] = (count[group(e)] ?? 0) + 1;
  return examples.filter(e => isAuto(e) && count[group(e)] >= AUTO_MIN);
}

/** Esempi da un comando riuscito e non contestato. snap: descrizione del gesto; retry: tentativo precedente fallito. */
export function repeatExamples(event, snap) {
  const out = [], add = e => out.push({ src: 'auto', hold: false, ...e });
  const { retry } = event;
  // Un successo dice solo com'è fatta la posa; le soglie si muovono solo per i tentativi mancati.
  if (snap?.f && event.conf >= .6) add({ kind: 'pose', label: event.pose, f: snap.f });
  if (retry?.f) add({ kind: 'pose', label: event.pose, f: retry.f });
  if (retry?.amp) add({ kind: 'swipe', ok: true, amp: retry.amp });
  if (retry?.ms) add({ kind: 'slow', ok: true, ms: retry.ms });
  if (retry?.heldMs) add({ kind: 'hold', ok: true, heldMs: retry.heldMs });
  if (retry?.d) add({ kind: 'pinch', ok: true, d: retry.d });
  return out;
}
/** Una contestazione dell'utente annulla ciò che era stato dedotto su quel gesto. */
export const dropAuto = (data, { pose, motion }) => ({ ...data, examples: data.examples.filter(e => !isAuto(e) ||
  !(pose === 'pinch' ? e.kind === 'pinch' : (e.kind === 'pose' && e.label === pose) || (motion === 'hold' ? e.kind === 'hold' : e.kind === 'swipe' || e.kind === 'slow'))) });

/** Aggiunge esempi; se non indicato, uno ogni tre per gruppo è riservato alla validazione. */
export function addExamples(data, list) {
  const examples = [...data.examples];
  let nextId = data.nextId;
  for (const e of list) {
    const same = examples.filter(x => group(x) === group(e));
    const lastHeld = same.findLastIndex(x => x.hold);
    const hold = e.hold ?? same.length - 1 - lastHeld >= 2;
    examples.push({ ...e, id: nextId++, hold });
    // Limiti separati: gli esempi di addestramento non possono espellere quelli di validazione.
    const kept = same.filter(x => x.hold === hold);
    if (kept.length >= (hold ? CAP_HOLD : CAP)) examples.splice(examples.indexOf(kept[0]), 1);
  }
  return { ...data, examples, nextId };
}

const ema = (list, a = .25) => list.reduce((m, v) => m === null ? v : m + a * (v - m), null);
const limit = (name, v) => clamp(v, PARAMS[name][1], PARAMS[name][2]);
/** Si allontana dal valore iniziale in proporzione agli esempi disponibili. */
const shrink = (name, target, n) => limit(name, DEFAULT_PARAMS[name] + (target - DEFAULT_PARAMS[name]) * n / (n + 2));

/** Calcola prototipi e parametri dai soli esempi di addestramento. */
export function build(examples) {
  const train = examples.filter(e => !e.hold && !isAuto(e)), auto = recurring(examples);
  const protos = {};
  const labels = new Set([...Object.keys(DEFAULT_PROTOS), ...train.filter(e => e.kind === 'pose' && e.label).map(e => e.label)]);
  for (const label of labels) {
    const extra = auto.filter(e => e.kind === 'pose' && e.label === label).map(e => e.f);
    const fs = train.filter(e => e.kind === 'pose' && e.label === label).map(e => e.f), n = fs.length;
    const base = DEFAULT_PROTOS[label];
    if (!n && !extra.length) { protos[label] = base; continue; }
    const k = base ? PRIOR : 0, w = n + extra.length * AUTO_WEIGHT;
    const sum = (list, i) => list.reduce((s, f) => s + f[i], 0);
    const mean = (fs[0] ?? extra[0]).map((_, i) => (sum(fs, i) + AUTO_WEIGHT * sum(extra, i)) / w), sd0 = base?.sd ?? GENERIC_SD;
    const mu = mean.map((m, i) => base ? base.mu[i] + clamp((m - base.mu[i]) * w / (w + k), -3 * sd0[i], 3 * sd0[i]) : m);
    const sd = sd0.map((s, i) => {
      const spread = list => list.reduce((a, f) => a + (f[i] - mu[i]) ** 2, 0);
      const sure = Math.sqrt((PRIOR * s * s + spread(fs)) / (PRIOR + n));
      // I gesti già riconosciuti si somigliano: se restringessero la tolleranza, il sistema diventerebbe sempre più rigido.
      const all = Math.sqrt((PRIOR * s * s + spread(fs) + AUTO_WEIGHT * spread(extra)) / (PRIOR + w));
      return clamp(Math.max(sure, all), .6 * s, 1.5 * s);
    });
    protos[label] = { mu, sd };
  }

  const pick = (kind, ok, key) => train.filter(e => e.kind === kind && e.ok === ok && e[key] !== undefined).map(e => e[key]);
  const params = { ...DEFAULT_PARAMS };
  // Pinch: soglia tra dita unite (volute) e avvicinamenti involontari.
  const pOk = pick('pinch', true, 'd'), pNo = pick('pinch', false, 'd');
  if (pOk.length + pNo.length) {
    const yes = ema(pOk), no = ema(pNo);
    const target = yes === null ? Math.min(DEFAULT_PARAMS.pinchOn, no * .85) : no === null || no < yes ? yes * 1.4 : yes + .4 * (Math.min(no, .6) - yes);
    params.pinchOn = shrink('pinchOn', target, pOk.length + pNo.length);
  }
  // Swipe: ampiezza tra movimenti involontari e voluti.
  const sOk = pick('swipe', true, 'amp'), sNo = pick('swipe', false, 'amp');
  if (sOk.length + sNo.length) {
    const yes = ema(sOk), no = ema(sNo);
    const target = yes === null ? Math.max(DEFAULT_PARAMS.swipeDist, no * 1.15) : no === null || no > yes ? yes * .6 : no + .5 * (yes - no);
    params.swipeDist = shrink('swipeDist', target, sOk.length + sNo.length);
  }
  const ms = pick('swipe', true, 'ms');
  if (ms.length) params.swipeMaxMs = shrink('swipeMaxMs', ema(ms) * 1.6, ms.length);
  // Ampiezza verticale comoda -> velocità di scroll.
  const reach = pick('scroll', true, 'amp');
  if (reach.length) params.scrollGain = shrink('scrollGain', 1400 / Math.max(.3, ema(reach)), reach.length + 4);
  // Tempi: piccoli passi a ogni correzione, sempre entro i limiti.
  for (const e of train) {
    if (e.kind === 'hold') params.holdMs = limit('holdMs', params.holdMs * (e.ok ? .93 : 1.1));
    if (e.kind === 'cooldown') params.cooldownMs = limit('cooldownMs', params.cooldownMs * 1.12);
    if (e.kind === 'pose' && e.src === 'feedback') params.poseMs = limit('poseMs', params.poseMs * (e.label ? .97 : 1.08));
  }
  // Tentativi mancati e ripetuti: avvicinano la soglia quanto basta a farli riuscire, in proporzione a quanti sono.
  const nudge = (name, kind, key, factor, cap = Infinity) => {
    const seen = auto.filter(e => e.kind === kind).map(e => e[key]), w = seen.length * AUTO_WEIGHT;
    if (!seen.length) return;
    const target = Math.min(cap, ema(seen) * factor), now = params[name];
    if (factor > 1 ? target > now : target < now) params[name] = limit(name, now + (target - now) * w / (w + 1));
  };
  nudge('pinchOn', 'pinch', 'd', 1.2, .42); // oltre, un pollice rilassato terrebbe chiuso il pinch
  nudge('swipeDist', 'swipe', 'amp', .9);
  nudge('swipeMaxMs', 'slow', 'ms', 1.1);
  nudge('holdMs', 'hold', 'heldMs', .95);
  // Confidenza minima: valore più vicino all'iniziale tra quelli migliori sugli esempi di addestramento.
  const poses = train.filter(e => e.kind === 'pose');
  if (poses.length >= 6) {
    const seen = poses.map(e => ({ label: e.label, ...classify(e.f, protos) }));
    let best = -1;
    for (const c of [.5, .45, .55, .4, .6, .65, .7]) {
      const score = seen.filter(s => (s.conf >= c ? s.pose : null) === s.label).length;
      if (score > best) { best = score; params.minConf = c; }
    }
  }
  return { protos, params, upTo: examples.reduce((m, e) => Math.max(m, e.id), 0) };
}

const VERIFIABLE = ['pose', 'swipe', 'pinch'];
/** Un esempio con esito noto è interpretato correttamente dal profilo? */
export function judge(e, { protos, params }) {
  if (e.kind === 'pose') {
    const c = classify(e.f, protos), got = c.conf >= params.minConf ? c.pose : null;
    return { right: got === e.label, conf: got === e.label && e.label ? c.conf : 0 };
  }
  if (e.kind === 'pinch') return { right: (e.d < params.pinchOn) === e.ok, conf: 0 };
  return { right: (e.amp >= params.swipeDist && e.ms <= params.swipeMaxMs * 1.3) === e.ok, conf: 0 };
}

/** Accuratezza sui soli esempi di validazione (mai usati per calcolare il profilo). */
export function evaluate(profile, examples) {
  const held = examples.filter(e => e.hold && VERIFIABLE.includes(e.kind));
  const res = held.map(e => judge(e, profile));
  return { right: res.filter(r => r.right).length, total: held.length, conf: res.reduce((s, r) => s + r.conf, 0) / (held.length || 1) };
}

/* Gesti standard che un profilo ricavato dai soli gesti ripetuti deve continuare a interpretare bene. */
const REFERENCE = [
  ...Object.entries(DEFAULT_PROTOS).map(([label, { mu }]) => ({ kind: 'pose', label, f: mu })),
  { kind: 'pinch', ok: true, d: .15 }, { kind: 'pinch', ok: false, d: .5 },
  { kind: 'swipe', ok: true, amp: 1.6, ms: 300 }, { kind: 'swipe', ok: false, amp: .5, ms: 300 },
].map(e => ({ ...e, hold: true }));

const same = (a, b) => JSON.stringify([a.protos, a.params]) === JSON.stringify([b.protos, b.params]);
const better = (a, b) => a.right > b.right || (a.right === b.right && a.conf >= b.conf - .02);

/**
 * Propone un nuovo profilo e lo adotta solo se non peggiora sugli esempi di validazione.
 * Se con le nuove prove è quello precedente (o iniziale) a comportarsi meglio, torna a quello.
 */
export function learn(data) {
  const usable = data.examples;
  const score = p => evaluate(p, usable);
  if (score(DEFAULT_PROFILE).total < MIN_HOLDOUT) {
    // Senza esempi di verifica contano solo i gesti ripetuti, e i gesti standard devono restare tutti riconosciuti.
    const candidate = { ...build(usable.filter(isAuto)), upTo: usable.reduce((m, e) => Math.max(m, e.id), 0) }, check = evaluate(candidate, REFERENCE);
    if (same(candidate, data.current)) return { data, outcome: 'waiting' };
    if (check.right < check.total) return { data, outcome: 'rejected' };
    return { data: { ...data, previous: data.current, current: candidate }, outcome: 'adopted' };
  }
  const complete = p => Object.keys(data.poses).every(id => p.protos[id]);
  const now = score(data.current);
  // Se i gesti ripetuti peggiorano la verifica, si riprova con i soli esempi confermati.
  const candidate = [build(usable), build(usable.filter(e => !isAuto(e)))].find(c => better(score(c), now));
  if (candidate) {
    if (same(candidate, data.current)) return { data, outcome: 'unchanged' };
    return { data: { ...data, previous: data.current, current: candidate }, outcome: 'adopted' };
  }
  for (const old of [data.previous, DEFAULT_PROFILE]) {
    if (old && complete(old) && score(old).right > now.right) return { data: { ...data, current: old, previous: null }, outcome: 'rolledback' };
  }
  return { data, outcome: 'rejected' };
}

/** Ripristino manuale: scarta anche gli esempi successivi, altrimenti verrebbero riappresi. */
export function restorePrevious(data) {
  if (!data.previous) return data;
  const protos = data.previous.protos;
  const poses = Object.fromEntries(Object.entries(data.poses).filter(([id]) => protos[id]));
  return { ...data, current: data.previous, previous: null, poses,
    bindings: data.bindings.filter(b => protos[b.pose]),
    examples: data.examples.filter(e => e.id <= data.previous.upTo) };
}

/** Cancella tutto ciò che è stato appreso; restano solo le preferenze generali. */
export const forget = data => ({ ...newData(), settings: data.settings });

/** Traduce una segnalazione dell'utente in esempi. snap: descrizione numerica del gesto. */
export function feedbackExamples(kind, snap, intended) {
  const src = 'feedback', out = [];
  if (!snap) return out;
  if (snap.pose === 'pinch') return [{ kind: 'pinch', src, ok: kind !== 'accidental', d: snap.d }];
  const motion = (ok) => {
    if (snap.motion === 'hold') out.push({ kind: 'hold', src, ok });
    else if (snap.amp !== undefined) out.push({ kind: 'swipe', src, ok, amp: snap.amp, ms: snap.strokeMs });
  };
  if (kind === 'ok') { out.push({ kind: 'pose', src: 'confirm', label: snap.pose, f: snap.f }); if (snap.motion !== 'hold') motion(true); }
  if (kind === 'missed') { out.push({ kind: 'pose', src, label: snap.pose, f: snap.f }); motion(true); }
  if (kind === 'wrong' && intended && intended.pose !== snap.pose) out.push({ kind: 'pose', src, label: intended.pose, f: snap.f });
  if (kind === 'accidental') {
    motion(false);
    if (snap.sinceLast !== null && snap.sinceLast < 2000) out.push({ kind: 'cooldown', src, ok: false });
    // Una posa chiara eseguita per caso non è un errore di riconoscimento della posa.
    if (snap.conf < .7) out.push({ kind: 'pose', src, label: null, f: snap.f });
  }
  return out;
}

/** Il tremolio misurato a mano ferma regola il filtro: più tremolio, più stabilizzazione. */
export const cutoffFor = jitter => jitter === null ? DEFAULT_PARAMS.minCutoff : limit('minCutoff', 1.2 * .003 / Math.max(jitter, .001));
export const updateJitter = (old, value, a = .05) => old === null ? value : old + a * (value - old);

/** Configurazione completa per il motore dei gesti. */
export const engineConfig = d => ({
  protos: d.current.protos, params: { ...d.current.params, minCutoff: cutoffFor(d.jitter) },
  bindings: d.bindings, box: d.box, sensitivity: d.settings.sensitivity, hand: d.settings.hand, twoHands: d.settings.twoHands, fps60: d.settings.fps60,
});

/** Nuova posa personale: è troppo simile a una esistente? */
export function poseConflict(vectors, protos, self) {
  const others = Object.fromEntries(Object.entries(protos).filter(([id]) => id !== self));
  const hits = {};
  for (const f of vectors) { const c = classify(f, others); if (c.pose && c.d2 < 1.5) hits[c.pose] = (hits[c.pose] ?? 0) + 1; }
  const [pose, n] = Object.entries(hits).sort((a, b) => b[1] - a[1])[0] ?? [];
  return n >= vectors.length / 3 ? pose : null;
}
export const bindingConflict = (bindings, b) => bindings.find(x => x.pose === b.pose && x.motion === b.motion && x.command !== b.command) ?? null;

/* Calibrazione. */
export const CALIBRATION = [
  { id: 'rest', ms: 4000, pose: 'point', title: 'Indica con l’indice e tieni ferma la mano' },
  { id: 'area', ms: 6000, title: 'Con l’indice esteso, traccia lentamente un ampio rettangolo restando comodo' },
  { id: 'pinch', ms: 7000, title: 'Unisci e separa pollice e indice, quattro volte' },
  { id: 'scroll', ms: 5000, pose: 'two', title: 'Con due dita estese, muovi la mano su e giù' },
  { id: 'open', ms: 3000, pose: 'open', title: 'Mostra la mano aperta, ferma' },
  { id: 'swipe', ms: 7000, title: 'Mano aperta: spostala a destra e a sinistra, due volte, con una pausa tra i movimenti' },
  { id: 'three', ms: 3000, pose: 'three', title: 'Mostra tre dita: indice, medio e anulare' },
  { id: 'fist', ms: 3000, pose: 'fist', title: 'Chiudi il pugno' },
];
const quantile = (list, q) => { const s = [...list].sort((a, b) => a - b); return s[Math.round((s.length - 1) * q)]; };

/** Pose da un gruppo di campioni: 12 vettori, con l'ultimo terzo del tempo riservato alla validazione. */
export function poseExamples(samples, label, src, reference) {
  // Scarta i campioni che somigliano di più a un'altra posa (mano non ancora in posizione).
  const good = reference ? samples.filter(s => { const c = classify(s.f, DEFAULT_PROTOS); return c.pose === label && c.d2 < 12; }) : samples;
  if (good.length < 12) return [];
  const size = good.length / 12;
  return Array.from({ length: 12 }, (_, i) => ({ kind: 'pose', src, label, hold: i >= 8,
    f: meanVector(good.slice(Math.floor(i * size), Math.floor((i + 1) * size)).map(s => s.f)) }));
}

/** Escursioni di un segnale: minimi locali separati da risalite. */
function valleys(values, high) {
  const out = []; let min = Infinity, start = 0;
  values.forEach(({ v, t }) => {
    if (v < high) { if (min === Infinity) start = t; min = Math.min(min, v); }
    else if (min < Infinity) { out.push({ min, ms: t - start }); min = Infinity; }
  });
  return out;
}

/** Dai campioni registrati per ogni passo ricava esempi, area di movimento e misure descrittive. */
export function analyzeCalibration(steps, hands = []) {
  const examples = [], missing = [], r = {};
  for (const { id, pose } of CALIBRATION) {
    if (!pose) continue;
    const list = poseExamples(steps[id] ?? [], pose, 'calib', DEFAULT_PROTOS[pose]);
    if (list.length) examples.push(...list); else missing.push(id);
  }
  const rest = steps.rest ?? [];
  if (rest.length > 20) {
    r.x = quantile(rest.map(s => s.x), .5); r.y = quantile(rest.map(s => s.y), .5);
    r.palm = quantile(rest.map(s => s.palm), .5);
    // Differenze tra campioni vicini: misura il tremolio, non la deriva lenta.
    const steps3 = rest.slice(3).map((s, i) => Math.hypot(s.x - rest[i].x, s.y - rest[i].y));
    r.jitter = quantile(steps3, .5) / 2 / DEFAULT_BOX.w;
  }
  const area = steps.area ?? [];
  if (area.length > 40) {
    const xs = area.map(s => s.x), ys = area.map(s => s.y);
    const [x0, x1, y0, y1] = [quantile(xs, .05), quantile(xs, .95), quantile(ys, .05), quantile(ys, .95)];
    const w = clamp(x1 - x0, .25, .8), h = clamp(y1 - y0, .22, .75);
    if (x1 - x0 > .1 && y1 - y0 > .08) r.box = { w, h, cx: clamp((x0 + x1) / 2, w / 2, 1 - w / 2), cy: clamp((y0 + y1) / 2, h / 2, 1 - h / 2) };
    const path = area.slice(1).reduce((s, q, i) => s + Math.hypot(q.mx - area[i].mx, q.my - area[i].my) / q.palm, 0);
    r.speed = path / ((area.at(-1).t - area[0].t) / 1000);
  }
  if (!r.box) missing.push('area');
  const pin = (steps.pinch ?? []).filter(s => s.f[4] > 1.1).map(s => ({ v: s.f[PINCH], t: s.t }));
  if (pin.length > 20) {
    const lo = quantile(pin.map(q => q.v), .05), hi = quantile(pin.map(q => q.v), .9);
    const found = hi - lo > .2 ? valleys(pin, (lo + hi) / 2) : [];
    if (found.length >= 2) {
      r.pinch = found.reduce((s, v) => s + v.min, 0) / found.length;
      r.pinchMs = found.reduce((s, v) => s + v.ms, 0) / found.length;
      examples.push(...found.map(v => ({ kind: 'pinch', src: 'calib', ok: true, d: v.min })), ...found.map(() => ({ kind: 'pinch', src: 'calib', ok: false, d: hi })));
    }
  }
  if (r.pinch === undefined) missing.push('pinch');
  const vertical = largestStroke(steps.scroll ?? [], 'my', 2500);
  if (vertical.amp > .3) { r.scroll = vertical.amp; examples.push({ kind: 'scroll', src: 'calib', ok: true, amp: vertical.amp, hold: false }); }
  // Swipe: il movimento più ampio, poi i successivi escludendo quelli già contati.
  let rest2 = steps.swipe ?? []; const strokes = [];
  for (let i = 0; i < 4 && rest2.length > 5; i++) {
    const s = largestStroke(rest2, 'mx');
    if (s.amp < .5) break;
    strokes.push(s);
    rest2 = rest2.map(q => q.t > s.end - s.ms - 100 && q.t < s.end + 100 ? null : q).filter(Boolean);
  }
  if (strokes.length >= 2) {
    r.swipe = strokes.reduce((s, q) => s + q.amp, 0) / strokes.length;
    r.swipeMs = strokes.reduce((s, q) => s + q.ms, 0) / strokes.length;
    examples.push(...strokes.map(s => ({ kind: 'swipe', src: 'calib', ok: true, amp: s.amp, ms: s.ms })));
  } else missing.push('swipe');
  const right = hands.filter(h => h === 'Right').length;
  if (hands.length) r.hand = right >= hands.length / 2 ? 'Right' : 'Left';
  return { examples, missing, measures: r };
}

/** Applica una calibrazione, sostituendo la precedente. */
export function applyCalibration(data, { examples, missing, measures }, date) {
  let next = { ...data, examples: data.examples.filter(e => e.src !== 'calib') };
  next = addExamples(next, examples);
  if (measures.box) next.box = measures.box;
  if (measures.hand) next.settings = { ...next.settings, hand: measures.hand };
  if (measures.jitter) next.jitter = measures.jitter;
  const res = learn(next);
  next = res.data;
  const before = evaluate(DEFAULT_PROFILE, next.examples), after = evaluate(next.current, next.examples);
  next.sessions = [...next.sessions, { date, type: 'calibration', measures, missing, outcome: res.outcome, before: before.right, after: after.right, total: after.total }].slice(-5);
  return { data: next, outcome: res.outcome };
}
