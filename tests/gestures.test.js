import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { GestureEngine, DEFAULT_PROTOS, classify, toSample } from '../extension/gestures.js';
import { hand, play, ASPECT, POSES, rng } from './hand.js';

const run = (steps, opt) => play(new GestureEngine(), steps, opt);
const still = (pose, ms = 400, o = {}) => ({ ms, pose, ...o });
const swipe = (pose, a, b, ms = 270) => ({ ms, pose, from: { x: a }, to: { x: b } });

test('immagini reali: pose corrette, pollice in su rifiutato', () => {
  const real = JSON.parse(fs.readFileSync(new URL('./fixtures/real-landmarks.json', import.meta.url)));
  const got = name => real[name].hands.map(h => classify(toSample(h.map(([x, y, z]) => ({ x, y, z })), real[name].aspect, 0).f, DEFAULT_PROTOS));
  for (const [name, pose] of [['pointing_up', 'point'], ['victory', 'two'], ['fist', 'fist'], ['woman_hands', 'open']]) {
    for (const c of got(name)) { assert.equal(c.pose, pose, name); assert.ok(c.conf > .5, `${name} ${c.conf}`); }
  }
  assert.ok(got('thumb_up')[0].conf < .5);
});

test('pose sintetiche riconosciute per entrambe le mani, a varie distanze', () => {
  for (const pose in POSES) for (const left of [false, true]) for (const scale of [.12, .2, .3]) {
    const c = classify(toSample(hand({ pose, left, scale }), ASPECT, 0).f, DEFAULT_PROTOS);
    assert.equal(c.pose, pose); assert.ok(c.conf > .5, `${pose} ${c.conf.toFixed(2)}`);
  }
});

test('il cursore segue la mano con effetto specchio e copre i bordi', () => {
  assert.ok(run([still('point', 500, { x: .3 })]).last.x < .15);
  assert.ok(run([still('point', 500, { x: .75 })]).last.x > .95);
});

test('il cursore riduce il tremolio', () => {
  const { frames } = run([still('point', 3000)], { noise: .003 });
  const xs = frames.slice(20).map(f => f.x), m = xs.reduce((a, b) => a + b) / xs.length;
  const sd = Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / xs.length);
  assert.ok(sd < .003 / .5 * .7, `sd ${sd}`); // rumore grezzo / larghezza area
});

test('pinch breve = un click, nel punto mirato', () => {
  const r = run([still('point', 500, { x: .55 }), { ms: 130, x: .55, from: { pinch: 0 }, to: { pinch: 1 } }, { ms: 130, x: .55, pinch: 1 }, { ms: 130, x: .55, from: { pinch: 1 }, to: { pinch: 0 } }, still('point', 300, { x: .55 })]);
  assert.deepEqual(r.types, ['pinch', 'click']);
  assert.ok(Math.abs(r.events[1].x - .6) < .02);
});

test('pinch tenuto fermo resta un click, tenuto e spostato è un trascinamento', () => {
  const close = { ms: 130, from: { pinch: 0 }, to: { pinch: 1 } }, open = { ms: 130, from: { pinch: 1 }, to: { pinch: 0 } };
  assert.deepEqual(run([still('point'), close, { ms: 800, pinch: 1 }, open, still('point')]).types, ['pinch', 'click']);
  const r = run([still('point'), close, { ms: 400, pinch: 1 }, { ms: 600, pinch: 1, from: { x: .5 }, to: { x: .6 } }, { ...open, x: .6 }, still('point', 300, { x: .6 })]);
  assert.equal(r.types.filter(x => x === 'dragstart').length, 1);
  assert.ok(!r.types.includes('click'));
  const drop = r.events.find(e => e.type === 'drop');
  assert.ok(Math.abs(drop.x - .7) < .03, `drop ${drop.x}`);
});

test('mano persa durante il trascinamento: annullato, mai rilasciato', () => {
  const r = run([still('point'), { ms: 130, from: { pinch: 0 }, to: { pinch: 1 } }, { ms: 400, pinch: 1 }, { ms: 500, pinch: 1, from: { x: .5 }, to: { x: .6 } }, { ms: 500, none: true }]);
  assert.equal(r.types.at(-1), 'cancel'); assert.ok(!r.types.includes('drop'));
});

test('buco di rilevamento breve: il click non si perde', () => {
  const r = run([still('point'), { ms: 130, from: { pinch: 0 }, to: { pinch: 1 } }, { ms: 132, none: true }, { ms: 66, pinch: 1 }, still('point', 200)]);
  assert.deepEqual(r.types, ['pinch', 'click']);
});

test('due dita: scroll proporzionale, con zona morta', () => {
  assert.ok(!run([still('two', 800)]).types.includes('scroll'));
  const v = to => run([still('two', 300), { ms: 300, pose: 'two', from: { y: .5 }, to: { y: to } }, still('two', 300, { y: to })]).events.filter(e => e.type === 'scroll').at(-1).v;
  assert.ok(v(.6) > 0 && v(.7) > v(.6) && v(.4) < 0);
});

test('swipe: comando giusto, una sola volta, senza effetto dal ritorno', () => {
  const go = (pose, dir) => { const b = .5 + dir * .25; return run([still(pose), swipe(pose, .5, b), still(pose, 250, { x: b }), swipe(pose, b, .5, 300), still(pose)]).commands; };
  assert.deepEqual(go('open', -1), ['back']); assert.deepEqual(go('open', 1), ['forward']);
  assert.deepEqual(go('three', -1), ['prevTab']); assert.deepEqual(go('three', 1), ['nextTab']);
});

test('nessun comando da ingresso laterale, spostamento lento o verticale', () => {
  assert.deepEqual(run([{ ms: 300, none: true }, swipe('open', .9, .5, 300), still('open')]).commands, []);
  assert.deepEqual(run([still('open'), swipe('open', .5, .8, 2500), still('open', 400, { x: .8 })]).commands, []);
  assert.deepEqual(run([still('open'), { ms: 270, pose: 'open', from: { y: .4 }, to: { y: .7 } }, still('open', 300, { y: .7 })]).commands, []);
});

test('pugno mantenuto sospende e riattiva una volta per gesto; da sospeso nulla passa', () => {
  const e = new GestureEngine();
  assert.deepEqual(play(e, [still('fist', 500), still('point')]).commands, []);
  assert.deepEqual(play(e, [still('fist', 2500)]).commands, ['toggle']);
  assert.ok(e.suspended);
  const r = play(e, [still('open'), swipe('open', .5, .25), still('point'), { ms: 200, pinch: 1 }, still('point')]);
  assert.deepEqual(r.types.filter(x => x !== 'ambiguous'), []);
  assert.deepEqual(play(e, [still('fist', 1300)]).commands, ['toggle']);
  assert.ok(!e.suspended);
});

test('posa ambigua: nessuna azione, solo segnalazione', () => {
  const r = run([{ ms: 1500, curl: [0, .35, .35, .35], thumb: 'in' }]);
  assert.deepEqual([...new Set(r.types)], ['ambiguous']); assert.equal(r.types.length, 1);
});

test('passaggi tra pose e chiusura a pugno non generano click o comandi', () => {
  const seq = ['point', 'two', 'three', 'open', 'fist', 'point', 'fist', 'open', 'two', 'point'].map(p => still(p, 350));
  for (let seed = 1; seed < 20; seed++) {
    const r = run(seq, { seed, noise: .003 });
    assert.deepEqual(r.types.filter(x => x === 'click' || x === 'command'), []);
  }
  const closing = { ms: 200, thumb: 'fist', from: { c: 0 }, to: { c: 1 } };
  const e = new GestureEngine(); const rand = rng(3); let t = 0, types = [];
  for (let i = 0; i < 40; i++) { t += 33; const c = Math.min(1, Math.max(0, (i - 15) / 6));
    types.push(...e.update(t, toSample(hand({ curl: [c, 1, 1, 1], thumb: c > .3 ? 'fist' : 'in', noise: .001, rand }), ASPECT, t)).events.map(x => x.type)); }
  assert.ok(!types.includes('click'), String(closing && types));
});

test('gesto mancato: recupera il tentativo recente solo se plausibile', () => {
  const e = new GestureEngine();
  play(e, [still('open'), swipe('open', .5, .58), still('open', 300, { x: .58 }), still('point', 2000)]);
  const m = e.findMissed('open', 'right');
  assert.ok(m && m.amp > .3 && m.amp < 1.1, JSON.stringify(m));
  assert.equal(e.findMissed('fist', 'hold'), null);
});
