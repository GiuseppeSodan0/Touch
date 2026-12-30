import test from 'node:test';
import assert from 'node:assert/strict';
import { Hands } from '../extension/gestures.js';
import { playTwo } from './hand.js';

const two = (o = {}) => new Hands({ twoHands: true, hand: 'Right', ...o });
const R = (o = {}) => ({ pose: 'point', x: .7, ...o }), L = (pose, o = {}) => ({ pose, x: .3, ...o });
const swipeL = (pose, a, b) => ({ pose, from: { x: a }, to: { x: b } });
const pinchTo = (a, b) => R({ from: { pinch: a }, to: { pinch: b } });

test('due mani: cursore e scroll nello stesso momento', () => {
  const r = playTwo(two(), [{ ms: 500, right: R(), left: L('two') }, { ms: 600, right: R({ from: { x: .7 }, to: { x: .6 } }), left: L('two', { from: { y: .5 }, to: { y: .65 } }) }]);
  assert.ok(r.types.includes('scroll')); assert.equal(r.last.hands, 2); assert.equal(r.last.other, 'two'); assert.equal(r.last.pose, 'point');
  assert.ok(Math.abs(r.last.x - .46) < .05, String(r.last.x)); // (.6 - .62) / .5 + .5
});
test('due mani: comando dalla mano di supporto, cursore fermo', () => {
  const r = playTwo(two(), [{ ms: 500, right: R({ x: .6 }), left: L('open') }, { ms: 270, right: R({ x: .6 }), left: swipeL('open', .3, .05) }, { ms: 400, right: R({ x: .6 }), left: L('open', { x: .05 }) }]);
  assert.deepEqual(r.commands, ['back']);
  const xs = r.frames.slice(8).map(f => f.x); assert.ok(Math.max(...xs) - Math.min(...xs) < .02);
});
test('due mani: la dominante non dà comandi, la mano di supporto non clicca', () => {
  const r = playTwo(two(), [{ ms: 500, right: L('open', { x: .6 }), left: L('point') }, { ms: 270, right: swipeL('open', .6, .85), left: L('point', { pinch: 1 }) }, { ms: 500, right: L('open', { x: .85 }), left: L('point') }, { ms: 1500, right: L('fist', { x: .8 }), left: L('point') }]);
  assert.deepEqual(r.types.filter(t => t !== 'ambiguous'), []);
});
test('due mani: click e trascinamento con la dominante; durante il pinch nessun comando', () => {
  const click = playTwo(two(), [{ ms: 500, right: R(), left: L('open') }, { ms: 130, right: pinchTo(0, 1), left: L('open') }, { ms: 130, right: pinchTo(1, 0), left: L('open') }, { ms: 200, right: R(), left: L('open') }]);
  assert.deepEqual(click.types, ['pinch', 'click']);
  const drag = playTwo(two(), [{ ms: 500, right: R(), left: L('open') }, { ms: 130, right: pinchTo(0, 1), left: L('open') }, { ms: 400, right: R({ pinch: 1 }), left: L('open') },
    { ms: 270, right: R({ pinch: 1, from: { x: .7 }, to: { x: .62 } }), left: swipeL('open', .3, .05) }, { ms: 300, right: R({ x: .62, pinch: 1 }), left: L('open', { x: .05 }) }]);
  assert.ok(drag.types.includes('dragstart')); assert.deepEqual(drag.commands, []);
});
test('due mani: due pugni insieme sospendono una volta; il pugno di supporto riattiva', () => {
  const h = two(), fists = { right: L('fist', { x: .7 }), left: L('fist') };
  assert.deepEqual(playTwo(h, [{ ms: 4000, ...fists }]).commands, ['toggle']); assert.ok(h.main.suspended);
  assert.deepEqual(playTwo(h, [{ ms: 400, right: R(), left: L('open') }, { ms: 1400, right: R(), left: L('fist') }]).commands, ['toggle']); assert.ok(!h.main.suspended);
});
test('una sola mano visibile fa tutto, destra o sinistra', () => {
  for (const key of ['right', 'left']) {
    const r = playTwo(two(), [{ ms: 400, [key]: L('point', { x: .5 }) }, { ms: 130, [key]: { pose: 'point', from: { pinch: 0 }, to: { pinch: 1 } } }, { ms: 130, [key]: { pose: 'point', from: { pinch: 1 }, to: { pinch: 0 } } },
      { ms: 500, [key]: L('open', { x: .5 }) }, { ms: 270, [key]: swipeL('open', .5, .25) }, { ms: 300, [key]: L('open', { x: .25 }) }]);
    assert.ok(r.types.includes('click'), key); assert.deepEqual(r.commands, ['back'], key);
  }
});
test('la dominante persa per un attimo non cede il cursore all’altra', () => {
  const r = playTwo(two(), [{ ms: 600, right: R({ x: .6 }), left: L('point') }, { ms: 600, left: L('point') }, { ms: 300, right: R({ x: .6 }), left: L('point') }]);
  const xs = r.frames.slice(8).map(f => f.x); assert.ok(Math.max(...xs) - Math.min(...xs) < .03);
});
test('etichette scambiate, uguali o mani sovrapposte: nessuna azione', () => {
  const pose = { right: L('open', { x: .7 }), left: L('open') };
  for (const bad of [{ ms: 100, ...pose, sides: ['Left', 'Right'] }, { ms: 200, ...pose, sides: ['Right', 'Right'] }, { ms: 200, right: L('open', { x: .5 }), left: L('open', { x: .5 }) }]) {
    const r = playTwo(two(), [{ ms: 500, ...pose }, bad, { ms: 500, ...pose }, bad, { ms: 500, ...pose }]);
    assert.deepEqual(r.types.filter(t => t !== 'ambiguous'), [], JSON.stringify(bad.sides));
  }
});
test('stessa mano rilevata due volte: continua a funzionare', () => {
  const h = { pose: 'point', x: .5, left: false };
  assert.equal(playTwo(two(), [{ ms: 500, right: h, left: h, sides: ['Right', 'Right'] }]).last.pose, 'point');
});
test('mancino: ruoli invertiti', () => {
  const r = playTwo(two({ hand: 'Left' }), [{ ms: 500, left: L('point', { x: .4 }), right: L('two', { x: .7 }) }, { ms: 400, left: L('point', { x: .4 }), right: L('two', { x: .7, from: { y: .5 }, to: { y: .65 } }) }]);
  assert.equal(r.last.pose, 'point'); assert.ok(r.types.includes('scroll')); assert.ok(Math.abs(r.last.x - .54) < .05, String(r.last.x));
  const calibrated = playTwo(two({ box: { cx: .6, cy: .5, w: .4, h: .4 } }), [{ ms: 400, right: R({ x: .6 }) }]);
  assert.ok(Math.abs(calibrated.last.x - .5) < .03); // l'area calibrata non viene spostata
});
test('opzione spenta: la seconda mano è ignorata', () => {
  const r = playTwo(new Hands({ hand: 'Right' }), [{ ms: 500, right: R(), left: L('two') }, { ms: 500, right: R(), left: L('two', { from: { y: .5 }, to: { y: .7 } }) }]);
  assert.ok(!r.types.includes('scroll')); assert.equal(r.last.hands, 1);
});
test('gesto mancato: cercato nella mano di supporto', () => {
  const h = two(); playTwo(h, [{ ms: 500, right: R(), left: L('open') }, { ms: 270, right: R(), left: swipeL('open', .3, .22) }, { ms: 300, right: R(), left: L('open', { x: .22 }) }]);
  assert.ok(h.findMissed('open', 'left')?.amp > .3);
});

const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
// Swipe di circa 2 palmi: dopo l'attesa, "lost" ms senza rilevamento e "ms" di movimento visibile.
const fast = (key, a, b, ms, lost, rest = {}) => [{ ms: 600, ...rest, [key]: L('open', { x: a }) }, ...(lost ? [{ ms: lost, ...rest }] : []), { ms, ...rest, [key]: swipeL('open', a, b) }, { ms: 500, ...rest, [key]: L('open', { x: b }) }];
for (const [name, key, a, b, rest] of [['una sola mano visibile', 'right', .4, .7, {}], ['mano di supporto, dominante ferma', 'left', .35, .05, { right: R({ x: .75 }) }]]) {
  test(`movimenti veloci, ${name}: lo swipe riesce anche con fotogrammi persi`, () => {
    for (const [ms, lost] of [[264, 0], [132, 0], [66, 0], [33, 0], [33, 99], [33, 165]]) {
      const ok = SEEDS.filter(seed => String(playTwo(two(), fast(key, a, b, ms, lost, rest), { seed }).commands) === (b > a ? 'forward' : 'back')).length;
      assert.equal(ok, 20, `${ms} ms, persi ${lost} ms: ${ok}/20`);
    }
  });
}
test('movimenti veloci: scambio di etichette, anche con mani in moto o una sola rilevata, nessun comando', () => {
  const sides = ['Left', 'Right'], pose = { right: L('open', { x: .75 }), left: L('open', { x: .25 }) };
  for (const seed of SEEDS) for (const bad of [
    [{ ms: 66, ...pose, sides }], [{ ms: 200, ...pose, sides }],
    [{ ms: 99, right: L('open', { x: .65 }), left: L('open', { x: .35 }), sides }], // spostate mentre venivano scambiate
    [{ ms: 99, left: L('open', { x: .25 }), sides }], [{ ms: 99, right: L('open', { x: .75 }), sides }],
    [{ ms: 132 }, { ms: 99, ...pose, sides }],
  ]) assert.deepEqual(playTwo(two(), [{ ms: 600, ...pose }, ...bad, { ms: 600, ...pose }], { seed }).commands, [], JSON.stringify(bad));
});
test('movimenti veloci: mano persa troppo a lungo, nessun comando', () => {
  for (const seed of SEEDS) assert.deepEqual(playTwo(two(), fast('right', .4, .7, 33, 330), { seed }).commands, []);
});
