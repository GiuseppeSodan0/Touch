// Mano sintetica: 21 landmark da parametri anatomici semplici, con rumore riproducibile.
import { toSample } from '../extension/gestures.js';
import { handModel, HAND_POSES } from '../extension/hand.js';

export const ASPECT = 4 / 3;
export function rng(seed = 1) {
  return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
}
const gauss = r => Math.sqrt(-2 * Math.log(r() + 1e-9)) * Math.cos(2 * Math.PI * r());

export { HAND_POSES as POSES };

/** pinch: 0 = dita lontane, 1 = unite. gap: distanza residua (palmi) a dita unite. */
export function hand({ pose = 'point', curl, thumb, spread = 0, pinch = 0, gap = .12, x = .5, y = .5, scale = .2, left = false, noise = 0, rand = Math.random } = {}) {
  const base = HAND_POSES[pose] ?? {};
  curl ??= base.curl; thumb ??= base.thumb; spread ||= base.spread ?? 0;
  const p = handModel({ curl, thumb, spread, pinch, gap });
  // x, y: posizione della nocca dell'indice già nello spazio specchiato dell'utente.
  const s = left ? 1 : -1, [ix, iy] = p[5];
  return p.map(([a, b, c]) => ({
    x: 1 - x + ((a - ix) * s * scale) / ASPECT + noise * gauss(rand),
    y: y + (b - iy) * scale + noise * gauss(rand),
    z: c * scale / ASPECT + noise * gauss(rand),
  }));
}

/** Esegue una sequenza su un motore a 30 fps. Ogni passo: { ms, from, to, ...opzioni mano } oppure { ms, none: true }. */
export function play(engine, steps, { t = engine.clock ?? 0, noise = .0015, seed = 1, common = {}, dt = 33 } = {}) {
  const rand = rng(seed), events = [], frames = [];
  for (const { ms, none, from = {}, to = {}, ...rest } of steps) {
    const n = Math.round(ms / dt);
    for (let i = 1; i <= n; i++) {
      t += dt;
      const k = i / n, opt = { ...common, ...rest };
      for (const key in to) opt[key] = from[key] + (to[key] - from[key]) * k;
      const out = engine.update(t, none ? null : toSample(hand({ noise, rand, ...opt }), ASPECT, t));
      frames.push({ t, ...out });
      events.push(...out.events.map(e => ({ t, ...e })));
    }
  }
  engine.clock = t;
  return { events, frames, last: frames.at(-1), commands: events.filter(e => e.type === 'command').map(e => e.command), types: events.map(e => e.type) };
}

/** Come play, per due mani: ogni passo ha { ms, right, left } con le opzioni di ciascuna (o null). sides: etichette rilevate. */
export function playTwo(hands, steps, { noise = .0015, seed = 1, dt = 33 } = {}) {
  const rand = rng(seed), frames = [], events = [];
  let t = hands.clock ?? 0;
  for (const { ms, sides = ['Right', 'Left'], ...pair } of steps) {
    const n = Math.round(ms / dt);
    for (let i = 1; i <= n; i++) {
      t += dt;
      const found = ['right', 'left'].flatMap((key, j) => {
        if (!pair[key]) return [];
        const { from = {}, to = {}, ...opt } = pair[key];
        for (const k in to) opt[k] = from[k] + (to[k] - from[k]) * i / n;
        return [{ side: sides[j], score: .95 - j * .01, sample: toSample(hand({ noise, rand, left: key === 'left', ...opt }), ASPECT, t) }];
      });
      const out = hands.update(t, hands.assign(t, found));
      frames.push({ t, ...out }); events.push(...out.events.map(e => ({ t, ...e })));
    }
  }
  hands.clock = t;
  return { frames, events, last: frames.at(-1), commands: events.filter(e => e.type === 'command').map(e => e.command), types: events.map(e => e.type) };
}
