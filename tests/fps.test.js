import test from 'node:test';
import assert from 'node:assert/strict';
import { GestureEngine, Hands } from '../extension/gestures.js';
import { play, playTwo } from './hand.js';

const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
const still = (pose, ms = 400, o = {}) => ({ ms, pose, ...o });
const pinch = (close, hold) => [{ ms: close, from: { pinch: 0 }, to: { pinch: 1 } }, { ms: hold, pinch: 1 }, { ms: close, from: { pinch: 1 }, to: { pinch: 0 } }];
const count = (steps, dt, ok) => SEEDS.filter(seed => ok(play(new GestureEngine(), steps, { seed, dt }))).length;

test('60 fps: gli stessi gesti danno gli stessi risultati', () => {
  for (const dt of [33, 16.7]) {
    assert.equal(count([still('point', 500), ...pinch(130, 130), still('point', 300)], dt, r => String(r.types) === 'pinch,click'), 20);
    assert.equal(count([still('open'), { ms: 250, pose: 'open', from: { x: .5 }, to: { x: .75 } }, still('open', 250, { x: .75 }), { ms: 300, pose: 'open', from: { x: .75 }, to: { x: .5 } }, still('open')], dt, r => String(r.commands) === 'forward'), 20);
    assert.equal(count([still('fist', 1500)], dt, r => String(r.commands) === 'toggle'), 20);
    assert.equal(count(['point', 'two', 'three', 'open', 'fist', 'point', 'fist', 'open', 'two', 'point'].map(p => still(p, 350)), dt, r => !r.types.some(t => /click|command/.test(t))), 20);
  }
});
test('60 fps: riconosce pinch più rapidi', () => {
  const quick = [still('point', 500), { ms: 34, pinch: 1 }, still('point', 300)];
  const at30 = count(quick, 33, r => r.types.includes('click')), at60 = count(quick, 16.7, r => r.types.includes('click'));
  console.log(`# pinch chiuso per circa 35 ms: ${at30}/20 a 30 fps, ${at60}/20 a 60 fps`);
  assert.ok(at60 > at30 && at60 === 20);
});
test('60 fps: tremolio e click involontari non aumentano', () => {
  const shaky = dt => count([still('point', 4000)], dt, r => r.types.length === 0);
  assert.equal(shaky(33), 20); assert.equal(shaky(16.7), 20);
  const sd = dt => { const xs = play(new GestureEngine(), [still('point', 3000)], { noise: .003, dt }).frames.slice(40).map(f => f.x), m = xs.reduce((a, b) => a + b) / xs.length; return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / xs.length); };
  assert.ok(sd(16.7) <= sd(33) * 1.1, `${sd(33)} ${sd(16.7)}`);
});

test('due mani a 60 fps: stessi risultati che a 30, scambi compresi', () => {
  const R = o => ({ pose: 'point', x: .75, ...o }), L = (pose, o) => ({ pose, x: .3, ...o });
  const swipe = ms => [{ ms: 600, right: R(), left: L('open') }, { ms, right: R(), left: { pose: 'open', from: { x: .3 }, to: { x: .05 } } }, { ms: 500, right: R(), left: L('open', { x: .05 }) }];
  const cases = {
    comando: [swipe(250), r => String(r.commands) === 'back'],
    'comando veloce': [swipe(66), r => String(r.commands) === 'back'],
    click: [[{ ms: 500, right: R(), left: L('open') }, { ms: 130, right: R({ from: { pinch: 0 }, to: { pinch: 1 } }), left: L('open') }, { ms: 130, right: R({ from: { pinch: 1 }, to: { pinch: 0 } }), left: L('open') }, { ms: 200, right: R(), left: L('open') }], r => String(r.types) === 'pinch,click'],
    'cursore e scroll': [[{ ms: 500, right: R(), left: L('two') }, { ms: 500, right: R(), left: L('two', { from: { y: .5 }, to: { y: .65 } }) }], r => r.types.includes('scroll') && r.last.pose === 'point'],
    scambio: [[{ ms: 600, right: L('open', { x: .75 }), left: L('open') }, { ms: 100, right: L('open', { x: .75 }), left: L('open'), sides: ['Left', 'Right'] }, { ms: 600, right: L('open', { x: .75 }), left: L('open') }], r => !r.commands.length],
  };
  for (const dt of [33, 16.7]) for (const [name, [steps, ok]] of Object.entries(cases))
    assert.equal(SEEDS.filter(seed => ok(playTwo(new Hands({ twoHands: true, hand: 'Right' }), steps, { seed, dt }))).length, 20, `${name} a ${dt} ms`);
});
