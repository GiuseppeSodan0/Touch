import test from 'node:test';
import assert from 'node:assert/strict';
import { GestureEngine, DEFAULT_PROTOS, DEFAULT_PARAMS, PARAMS, classify, toSample } from '../extension/gestures.js';
import * as L from '../extension/learning.js';
import { hand, play, rng, ASPECT } from './hand.js';

const engine = d => new GestureEngine(L.engineConfig(d));
const still = (pose, ms = 400, o = {}) => ({ ms, pose, ...o });
const move = (pose, a, b, ms = 250) => ({ ms, pose, from: { x: a }, to: { x: b } });
const absorb = (d, r) => { let next = d; for (const e of r.events) if (e.type === 'command' || e.type === 'click') next = L.addExamples(next, L.repeatExamples(e, null)); return L.learn(next).data; };
const event = (r, type) => r.events.find(e => e.type === type);

// Tentativo corto, ritorno, tentativo ampio.
const shortSwipe = [still('open'), move('open', .5, .63), still('open', 300, { x: .63 })];
const swipeTwice = [...shortSwipe, move('open', .63, .5, 500), still('open', 300), move('open', .5, .72), still('open', 300, { x: .72 })];
// Pinch largo che non scatta, poi uno stretto.
const pinch = gap => [{ ms: 150, gap, from: { pinch: 0 }, to: { pinch: 1 } }, { ms: 130, gap, pinch: 1 }, { ms: 150, gap, from: { pinch: 1 }, to: { pinch: 0 } }];
const pinchTwice = [still('point', 500), ...pinch(.33), still('point', 300), ...pinch(.1), still('point', 300)];
const fistTwice = [still('open'), still('fist', 800), still('open', 400), still('fist', 1300)];

for (const [name, twice, alone, type, param] of [
  ['swipe corto', swipeTwice, shortSwipe, 'command', 'swipeDist'],
  ['pinch largo', pinchTwice, [still('point', 500), ...pinch(.33), still('point', 300)], 'click', 'pinchOn'],
  ['pugno breve', fistTwice, [still('open'), still('fist', 800), still('open', 400)], 'command', 'holdMs'],
]) test(`${name}: ripetendo il gesto, il primo tentativo comincia a riuscire`, () => {
  const works = (d, seed) => !!event(play(engine(d), alone, { seed }), type);
  let d = L.newData(), n = 0;
  const rate = x => [901, 902, 903, 904, 905, 906, 907, 908, 909, 910].filter(s => works(x, s)).length; // semi mai usati per apprendere
  const before = rate(d);
  while (rate(d) < 10 && n < 30) d = absorb(d, play(engine(d), twice, { seed: ++n }));
  console.log(`# ${name}: ${before}/10 -> ${rate(d)}/10 dopo ${n} ripetizioni; ${param} ${DEFAULT_PARAMS[param]} -> ${d.current.params[param].toFixed(2)}`);
  assert.equal(before, 0); assert.ok(n >= 3 && n < 30, `n=${n}`); assert.equal(rate(d), 10);
});

test('nessun tentativo fallito dedotto da gesti normali', () => {
  for (let seed = 1; seed < 15; seed++) {
    const one = play(engine(L.newData()), [still('open'), move('open', .5, .75), still('open', 500, { x: .75 })], { seed });
    assert.equal(event(one, 'command').retry, null);
    const windup = play(engine(L.newData()), [still('open'), move('open', .5, .4), still('open', 200, { x: .4 }), move('open', .4, .7), still('open', 300, { x: .7 })], { seed });
    assert.equal(event(windup, 'command').retry, null);
    const clicks = play(engine(L.newData()), [still('point', 500), ...pinch(.1), still('point', 300), ...pinch(.1), still('point', 300)], { seed });
    assert.deepEqual(clicks.events.filter(e => e.type === 'click').map(e => e.retry), [null, null]);
    const hover = play(engine(L.newData()), [still('point', 300), ...[1, 2, 3].flatMap(() => [{ ms: 150, gap: .33, from: { pinch: .8 }, to: { pinch: .95 } }, { ms: 150, gap: .33, from: { pinch: .95 }, to: { pinch: .8 } }]), ...pinch(.1), still('point', 300)], { seed });
    assert.ok(!hover.events.some(e => e.retry));
    assert.equal(event(play(engine(L.newData()), [still('fist', 1300)], { seed }), 'command').retry, null);
  }
});

test('meno di tre episodi: nessuna modifica', () => {
  const add = n => L.learn(L.addExamples(L.newData(), Array(n).fill({ kind: 'pinch', src: 'auto', ok: true, hold: false, d: .36 })));
  assert.equal(add(2).outcome, 'waiting'); assert.equal(add(3).outcome, 'adopted');
});

test('nessuna deriva: 1500 gesti auto-confermati, i gesti standard restano riconosciuti', () => {
  // Caso peggiore: il sistema impara a ciclo chiuso da ciò che accetta, con una mano che tende verso altre pose.
  let d = L.newData(); const rand = rng(7), ids = ['three', 'open', 'fist'];
  for (let i = 0; i < 1500; i++) {
    const bias = rand() * .35, id = ids[i % 3];
    const curl = { three: [bias, bias, bias, 1 - bias], open: [bias, bias, bias, bias], fist: [1 - bias, 1, 1, 1] }[id];
    const f = toSample(hand({ curl, thumb: id === 'open' ? 'out' : id === 'fist' ? 'fist' : 'in', noise: .003, rand }), ASPECT, 0).f, c = classify(f, d.current.protos);
    if (c.pose && c.conf >= d.current.params.minConf) d = L.addExamples(d, L.repeatExamples({ pose: c.pose, conf: c.conf }, { f }));
    if (i % 3 === 0) d = L.learn(d).data;
  }
  for (const [id, { mu, sd }] of Object.entries(DEFAULT_PROTOS)) {
    const c = classify(mu, d.current.protos); assert.equal(c.pose, id); assert.ok(c.conf > .5, `${id} ${c.conf}`);
    d.current.protos[id].sd.forEach((s, i) => assert.ok(s >= sd[i] - 1e-9)); // la tolleranza non si restringe
  }
  assert.ok(d.examples.length <= 60);
});

test('soglie: anche con tentativi estremi restano nei limiti e non accettano movimenti minimi', () => {
  let d = L.newData();
  for (let i = 0; i < 40; i++) d = L.learn(L.addExamples(d, L.repeatExamples({ retry: { amp: .55, ms: 900, heldMs: 540, d: .47 } }, null))).data;
  for (const k in PARAMS) assert.ok(d.current.params[k] >= PARAMS[k][1] && d.current.params[k] <= PARAMS[k][2], k);
  assert.ok(d.current.params.pinchOn < .5 && d.current.params.swipeDist > .5);
});

test('gli esempi ripetuti non fanno da verifica, non espellono i confermati e non bloccano le correzioni', () => {
  const sure = ['open', 'three', 'fist'].flatMap(id => L.poseExamples(Array.from({ length: 24 }, (_, i) => toSample(hand({ pose: id, noise: .002, rand: rng(i + 1) }), ASPECT, i)), id, 'calib'));
  let d = L.learn(L.addExamples(L.newData(), sure)).data;
  const three = toSample(hand({ pose: 'three' }), ASPECT, 0).f;
  // Avvelenamento: "tre dita" dedotte come mano aperta.
  d = L.addExamples(d, Array(60).fill({ kind: 'pose', src: 'auto', hold: false, label: 'open', f: three }));
  assert.equal(d.examples.filter(e => e.src === 'calib').length, sure.length);
  assert.equal(d.examples.filter(e => e.src === 'auto' && e.hold).length, 0);
  const r = L.learn(L.addExamples(d, [{ kind: 'swipe', src: 'feedback', ok: true, amp: 1, ms: 250, hold: false }]));
  assert.equal(classify(three, r.data.current.protos).pose, 'three');
  assert.equal(L.evaluate(r.data.current, r.data.examples).right, L.evaluate(d.current, r.data.examples).right);
  assert.ok(r.data.current.params.swipeDist < DEFAULT_PARAMS.swipeDist);
});

test('una contestazione elimina solo quanto dedotto su quel gesto', () => {
  let d = L.addExamples(L.newData(), [...Array(4).fill({ kind: 'pinch', src: 'auto', ok: true, hold: false, d: .36 }), ...Array(4).fill({ kind: 'swipe', src: 'auto', ok: true, hold: false, amp: .8 })]);
  d = L.learn(d).data; assert.ok(d.current.params.pinchOn > .28 && d.current.params.swipeDist < 1.1);
  d = L.learn(L.dropAuto(d, { pose: 'pinch' })).data;
  assert.equal(d.current.params.pinchOn, .28); assert.ok(d.current.params.swipeDist < 1.1);
});
