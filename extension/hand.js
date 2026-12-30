// La mano disegnata dagli stessi 21 punti che Touch riconosce: icona, dimostrazione e specchio dal vivo.

const KNUCKLES = [[-.33, -.92], [-.05, -.98], [.18, -.9], [.38, -.78]]; // in palmi, polso in (0,0)
const LENGTHS = [.85, .95, .88, .7];
const ANGLES = [-.14, -.03, .08, .22];
const THUMB = { in: [-.12, -.72, -.25], out: [-.95, -.75, -.05], fist: [-.12, -.72, -.45] };
export const HAND_POSES = {
  point: { curl: [0, 1, 1, 1], thumb: 'in' },
  two: { curl: [0, 0, 1, 1], thumb: 'in', spread: .14 },
  three: { curl: [0, 0, 0, 1], thumb: 'in' },
  open: { curl: [0, 0, 0, 0], thumb: 'out' },
  fist: { curl: [1, 1, 1, 1], thumb: 'fist' },
};

/** Mano destra allo specchio: 21 punti [x, y, z] in palmi. pinch: 0 dita lontane, 1 unite (a distanza gap). */
export function handModel({ curl, thumb, spread = 0, pinch = 0, gap = .12 }) {
  const p = Array.from({ length: 21 }, () => [0, 0, 0]);
  KNUCKLES.forEach(([kx, ky], i) => {
    const m = 5 + i * 4, seg = LENGTHS[i] / 3;
    const a = ANGLES[i] + (i === 0 ? -spread : i === 1 ? spread : 0);
    const c = i === 0 ? Math.max(curl[0], pinch * .3) : curl[i];
    let [px, py, pz] = p[m] = [kx, ky, 0], bend = 0;
    for (let j = 1; j <= 3; j++) {
      bend += c * (j === 1 ? 1.3 : 1.5);
      const len = seg * (j === 1 ? 1.3 : .85);
      px += Math.sin(a) * Math.cos(bend) * len; py -= Math.cos(a) * Math.cos(bend) * len; pz -= Math.sin(bend) * len;
      p[m + j] = [px, py, pz];
    }
  });
  let tip = THUMB[thumb];
  if (pinch) { const i = p[8]; tip = tip.map((v, k) => v + ((k === 0 ? i[k] - gap : i[k]) - v) * pinch); }
  p[1] = [-.2, -.2, 0]; p[2] = [-.38, -.45, -.05]; p[3] = [0, 1, 2].map(k => (p[2][k] + tip[k]) / 2); p[4] = tip;
  return p;
}

/** Forma approssimata di una posa personale, ricavata dalle sue caratteristiche numeriche. */
export const poseFromFeatures = mu => ({ curl: mu.slice(0, 4).map(v => Math.min(1, Math.max(0, (1 - v) / .52))), thumb: mu[5] > 1 ? 'out' : 'in' });

const svg = (tag, attrs = {}) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
const line = pts => 'M' + pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L');

let count = 0;
/** Una mano dentro un SVG: sagoma piena, con un punto su ogni dito disteso. set() accetta 21 punti [x, y, z]. */
export class Hand {
  constructor(parent, ghost = false) {
    const id = 'hand' + ++count;
    this.g = svg('g', { class: ghost ? 'hand ghost' : 'hand' });
    const mask = svg('mask', { id: id + 'm', maskUnits: 'userSpaceOnUse', x: -400, y: -400, width: 1200, height: 1200 });
    const shape = mask.appendChild(svg('g', { fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
    const path = (stroke, fill = 'none') => shape.appendChild(svg('path', { stroke, fill }));
    this.arm = path('#fff'); this.palm = path('#fff', '#fff');
    this.fingers = [0, 1, 2, 3, 4].map(() => [path('#000'), path('#fff')]); // il nero apre uno spazio tra le dita
    this.fade = svg('linearGradient', { id: id + 'g', gradientUnits: 'userSpaceOnUse' });
    for (const [offset, opacity] of [[0, 0], [.55, 1]]) this.fade.append(svg('stop', { offset, 'stop-color': 'currentColor', 'stop-opacity': opacity }));
    this.tips = svg('g', { class: 'tips' });
    this.dots = [0, 1, 2, 3, 4].map(() => this.tips.appendChild(svg('circle')));
    this.g.append(mask, this.fade, svg('rect', { x: -400, y: -400, width: 1200, height: 1200, fill: `url(#${id}g)`, mask: `url(#${id}m)` }), this.tips);
    parent.append(this.g);
  }
  set(p) {
    this.g.style.display = p ? '' : 'none';
    if (!p) return;
    const d = (a, b) => Math.hypot(p[a][0] - p[b][0], p[a][1] - p[b][1], (p[a][2] ?? 0) - (p[b][2] ?? 0));
    const size = Math.max(d(0, 5), d(0, 9), d(0, 17)), gap = size * .05;
    const draw = (path, points, width, close = '') => { path.setAttribute('d', line(points) + close); path.setAttribute('stroke-width', width); };
    const mix = (a, b, k) => [p[a][0] + (p[b][0] - p[a][0]) * k, p[a][1] + (p[b][1] - p[a][1]) * k];
    const side = k => [p[0][0] + (p[17][0] - p[5][0]) * k, p[0][1] + (p[17][1] - p[5][1]) * k];
    const end = [p[0][0] + (p[0][0] - p[9][0]) * .75, p[0][1] + (p[0][1] - p[9][1]) * .75];
    draw(this.arm, [p[0], end], size * .62);
    draw(this.palm, [side(-.16), mix(1, 2, .4), p[5], p[9], p[13], p[17], side(.22)], size * .24, 'Z');
    // Lo spazio parte sopra la nocca: le dita distese si fondono col palmo, quelle piegate vi si appoggiano.
    const finger = ([under, over], path, underPath, width) => { draw(under, underPath, width + gap * 2); draw(over, path, width); };
    [17, 13, 9, 5].forEach((m, i) => finger(this.fingers[i], [p[m], p[m + 1], p[m + 2], p[m + 3]], [mix(m, m + 1, .75), p[m + 1], p[m + 2], p[m + 3]], size * .23));
    finger(this.fingers[4], [mix(1, 2, .6), p[2], p[3], p[4]], [mix(2, 3, .35), p[3], p[4]], size * .24);
    for (const [k, v] of Object.entries({ x1: end[0], y1: end[1], x2: p[9][0], y2: p[9][1] })) this.fade.setAttribute(k, v);
    // Quanto pollice e indice sono vicini: colora i loro punti dal blu al corallo.
    // Nel pugno sono vicini anche loro, ma la punta dell'indice è ripiegata verso il polso.
    const close = d(0, 8) / size < 1.1 ? 0 : Math.min(1, Math.max(0, 1 - (d(4, 8) / size - .2) / .6));
    const straight = m => d(m, m + 3) / (d(m, m + 1) + d(m + 1, m + 2) + d(m + 2, m + 3) || 1);
    const index = straight(5) > .85 || close > .5;
    const on = [index && (close > .3 || d(4, 9) / size > .85), index, straight(9) > .85, straight(13) > .85, straight(17) > .85];
    this.tips.style.setProperty('--close', index ? close : 0);
    this.dots.forEach((dot, i) => { const q = p[4 + i * 4]; dot.style.display = on[i] ? '' : 'none'; dot.setAttribute('cx', q[0]); dot.setAttribute('cy', q[1]); dot.setAttribute('r', size * .068); });
  }
}

// Di fronte, il pinch nasconde il pollice dietro l'indice: nei disegni le due dita si incontrano di lato.
const PINCH_LOOK = { 6: [-.52, -1.42], 7: [-.8, -1.55], 8: [-1.05, -1.38], 3: [-.86, -.72], 4: [-1.08, -1.14] };
const drawn = (shape, k) => handModel(shape).map((q, i) => PINCH_LOOK[i] ? [0, 1, 2].map(j => q[j] + ((PINCH_LOOK[i][j] ?? 0) - q[j]) * k) : q);
export const CLICK_SHAPE = { ...HAND_POSES.point, thumb: 'out' };

/* Dimostrazioni: posizione e pinch nel tempo (secondi). */
const wave = t => .5 - .5 * Math.cos(t * Math.PI * 2);
const ease = k => (k = Math.min(1, Math.max(0, k)), k * k * (3 - 2 * k));
const slide = (t, sign) => { const c = t % 2; return [sign * .32 * (ease((c - .5) / .3) - ease((c - 1.4) / .5)) - sign * .1, 0]; };
const MOVES = {
  still: () => [0, 0], hold: () => [0, 0], click: () => [0, 0],
  cursor: t => [.2 * Math.sin(t * 1.8), .1 * Math.sin(t * 3.6)],
  area: t => { const k = (t / 5 % 1) * 4, i = Math.floor(k), f = k - i, c = [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]]; return [(c[i][0] + (c[i + 1][0] - c[i][0]) * f) * .24, (c[i][1] + (c[i + 1][1] - c[i][1]) * f) * .16]; },
  scroll: t => [0, .15 * Math.sin(t * 2.2)],
  left: t => slide(t, -1), right: t => slide(t, 1),
  up: t => slide(t, -1).reverse(), down: t => slide(t, 1).reverse(),
  swipes: t => slide(t % 4, t % 4 < 2 ? 1 : -1),
};
const W = 400, H = 300;
const place = (model, [dx, dy], scale) => model.map(([x, y, z]) => [W / 2 + (x + .02) * scale + dx * H, H * .7 + y * scale + dy * H, z * scale]);

/** Icona fissa di un gesto, con un segno per il movimento. */
export function gestureIcon(shape, motion) {
  const root = svg('svg', { viewBox: '0 0 100 100', class: 'icon', 'aria-hidden': 'true' });
  const opts = typeof shape === 'string' ? HAND_POSES[shape] : shape;
  const marks = { left: 'M27 50H12M18 43L11 50L18 57', right: 'M73 50H88M82 43L89 50L82 57', scroll: 'M82 32V68M75 39L82 32L89 39M75 61L82 68L89 61', up: 'M82 68V32M75 39L82 32L89 39', down: 'M82 32V68M75 61L82 68L89 61' };
  // Centrata e grande quanto lo spazio permette: anche il pugno riempie il cerchio.
  const pts = drawn(opts, motion === 'click' ? 1 : 0), xs = pts.map(q => q[0]), ys = [...pts.map(q => q[1]), .25];
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const k = Math.min((marks[motion] ? 46 : 56) / (x1 - x0), 68 / (y1 - y0)), cx = { left: 61, right: 39 }[motion] ?? (marks[motion] ? 41 : 50);
  new Hand(root).set(pts.map(([x, y, z]) => [cx + (x - (x0 + x1) / 2) * k, 44 + (y - (y0 + y1) / 2) * k, z * k]));
  if (marks[motion]) root.append(svg('path', { d: marks[motion], class: 'mark' }));
  return root;
}

/** Il palco: mostra una dimostrazione, le mani dal vivo o entrambe (la dimostrazione diventa una sagoma da imitare). */
export class Stage {
  constructor(root) {
    this.root = root; root.setAttribute('viewBox', `0 0 ${W} ${H}`);
    this.box = root.appendChild(svg('rect', { class: 'area', rx: 22 }));
    this.ghost = new Hand(root, true); this.solo = new Hand(root); this.hands = [new Hand(root), new Hand(root)];
    this.calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.demo(null); this.live(null); this.area(null);
  }
  /** Rettangolo della webcam che corrisponde all'intera finestra. */
  area(box) {
    this.box.style.display = box ? '' : 'none';
    if (box) for (const [k, v] of Object.entries({ x: (box.cx - box.w / 2) * W, y: (box.cy - box.h / 2) * H, width: box.w * W, height: box.h * H })) this.box.setAttribute(k, v);
  }
  /** landmarks: elenco di mani da MediaPipe (0, 1 o 2), oppure null a webcam spenta. */
  live(landmarks) {
    const was = this.isLive; this.isLive = !!landmarks;
    this.hands.forEach((hand, i) => hand.set(landmarks?.[i]?.map(q => [(1 - q.x) * W, q.y * H, q.z * W]) ?? null));
    if (this.isLive) this.solo.set(null); else this.ghost.set(null);
    if (was !== this.isLive && this.shape && !this.running) this.tick(); // con movimento ridotto l'animazione è ferma
  }
  demo(shape, motion = 'still') {
    const next = shape && (typeof shape === 'string' ? HAND_POSES[shape] : shape);
    this.from = this.points; this.started = performance.now(); this.shape = next; this.motion = motion;
    if (!next) { this.ghost.set(null); this.solo.set(null); this.points = null; return; }
    if (!this.running) { this.running = true; this.tick(); }
  }
  tick() {
    if (!this.shape) { this.running = false; return; }
    const age = (performance.now() - this.started) / 1000, t = this.calm ? 0 : age;
    let pts = drawn(this.shape, this.motion === 'click' ? (this.calm ? 1 : wave(t * .7)) : 0);
    if (this.from && age < .35 && !this.calm) { const k = ease(age / .35); pts = pts.map((q, i) => [0, 1, 2].map(j => this.from[i][j] + (q[j] - this.from[i][j]) * k)); }
    this.points = pts;
    (this.isLive ? this.ghost : this.solo).set(place(pts, this.calm ? [0, 0] : MOVES[this.motion](t), this.isLive ? 70 : 100));
    if (this.calm) { this.running = false; return; }
    requestAnimationFrame(() => this.tick());
  }
}

let port = null;
/** Collega il palco alla webcam quando Touch è attivo. Si può richiamare a ogni aggiornamento dello stato. */
export function mirrorCamera(stage, active) {
  if (active && !port) {
    port = chrome.runtime.connect({ name: 'preview' });
    port.onMessage.addListener(m => stage.live(m.landmarks));
    port.onDisconnect.addListener(() => { port = null; stage.live(null); });
  } else if (!active && port) { port.disconnect(); port = null; stage.live(null); }
}
