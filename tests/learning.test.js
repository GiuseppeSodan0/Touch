import test from 'node:test';
import assert from 'node:assert/strict';
import { GestureEngine, DEFAULT_PROTOS, DEFAULT_PARAMS, PARAMS, toSample } from '../extension/gestures.js';
import * as L from '../extension/learning.js';
import { hand, play, rng, ASPECT } from './hand.js';

const samples = (n, opt, seed = 5, noise = .002) => { const rand = rng(seed); return Array.from({ length: n }, (_, i) => toSample(hand({ noise, rand, ...(typeof opt === 'function' ? opt(i / (n - 1)) : opt) }), ASPECT, i * 33)); };
const tri = k => 1 - Math.abs(2 * (k % 1) - 1); // 0→1→0

/** Utente con dita che non si distendono del tutto, pinch largo e swipe corti. */
const PEOPLE = {
  typical: { bent: 0, gap: .1, swing: .3, jitter: .0015 },
  atypical: { bent: .27, gap: .33, swing: .16, jitter: .003 },
};
const pose = (id, bent) => ({ point: { curl: [bent, .8, .8, .8], thumb: 'in' }, two: { curl: [bent, bent, .8, .8], thumb: 'in', spread: .14 },
  three: { curl: [bent, bent, bent, .8], thumb: 'in' }, open: { curl: [bent, bent, bent, bent], thumb: 'out' }, fist: { curl: [1, 1, 1, 1], thumb: 'fist' } })[id];
function calibrate({ bent, gap, swing, jitter }, seed = 1) {
  const s = (n, o, k) => samples(n, o, seed * 100 + k, jitter);
  return L.analyzeCalibration({
    rest: s(120, pose('point', bent), 1),
    area: s(180, k => ({ ...pose('point', bent), x: .5 + .2 * Math.cos(k * 6.28), y: .5 + .16 * Math.sin(k * 6.28) }), 2),
    pinch: s(210, k => ({ ...pose('point', bent), pinch: Math.min(1, 1.6 * tri(k * 4)), gap }), 3),
    scroll: s(150, k => ({ ...pose('two', bent), y: .4 + .2 * tri(k * 2) }), 4),
    open: s(90, pose('open', bent), 5),
    swipe: s(210, k => { const q = k * 4, i = Math.floor(q), r = Math.min(1, (q - i) * 6); return { ...pose('open', bent), x: .5 + swing * (i % 2 ? 1 - r : r) }; }, 6),
    three: s(90, pose('three', bent), 7), fist: s(90, pose('fist', bent), 8),
  }, Array(50).fill('Right'));
}
/** Scenario d'uso indipendente dalla calibrazione: quanti gesti attesi vengono eseguiti? */
function usage(data, { bent, gap, swing, jitter }, seed) {
  const still = (id, ms, o) => ({ ms, ...pose(id, bent), ...o }), out = {};
  const expect = (name, steps, ok) => { const e = new GestureEngine(L.engineConfig(data)); const r = play(e, steps, { seed, noise: jitter }); (out[name] ??= []).push(ok(r)); };
  const p = pose('point', bent);
  expect('click', [still('point', 500), { ms: 150, ...p, gap, from: { pinch: 0 }, to: { pinch: 1 } }, { ms: 130, ...p, gap, pinch: 1 }, { ms: 150, ...p, gap, from: { pinch: 1 }, to: { pinch: 0 } }, still('point', 300)], r => r.types.filter(x => x === 'click').length === 1);
  for (const [id, d, cmd] of [['open', -1, 'back'], ['open', 1, 'forward'], ['three', 1, 'nextTab']])
    expect(cmd, [still(id, 400), { ms: 250, ...pose(id, bent), from: { x: .5 }, to: { x: .5 + d * swing } }, still(id, 400, { x: .5 + d * swing })], r => String(r.commands) === cmd);
  expect('scroll', [still('two', 300), still('two', 600, { y: .62 })], r => r.types.includes('scroll'));
  return Object.values(out).flat();
}
const total = (data, person) => [11, 12, 13, 14].flatMap(s => usage(data, person, s)).filter(Boolean).length;

test('calibrazione: tutti i passi acquisiti, misure coerenti, sotto i 60 secondi', () => {
  assert.ok(L.CALIBRATION.reduce((s, c) => s + c.ms + 1500, 0) <= 60000);
  const c = calibrate(PEOPLE.typical);
  assert.deepEqual(c.missing, []);
  assert.equal(c.measures.hand, 'Right');
  assert.ok(Math.abs(c.measures.box.w - .4) < .04 && c.measures.swipe > 1 && c.measures.pinch < .28, JSON.stringify(c.measures));
});

test('calibrazione: passi non eseguiti o sbagliati non producono esempi', () => {
  const c = L.analyzeCalibration({ rest: samples(120, { pose: 'fist' }), fist: [] });
  assert.ok(c.missing.includes('rest') && c.missing.includes('fist') && c.missing.includes('swipe'));
  assert.equal(c.examples.length, 0);
});

test('utente atipico: il profilo personale migliora su scenari non usati per apprendere', () => {
  const base = L.newData(), { data, outcome } = L.applyCalibration(base, calibrate(PEOPLE.atypical), 0);
  assert.equal(outcome, 'adopted');
  const before = total(base, PEOPLE.atypical), after = total(data, PEOPLE.atypical);
  console.log(`# utente atipico simulato: ${before}/20 -> ${after}/20; validazione ${data.sessions[0].before}/${data.sessions[0].total} -> ${data.sessions[0].after}/${data.sessions[0].total}`);
  assert.ok(after > before && after >= 18, `${before} -> ${after}`);
});

test('utente tipico: la calibrazione non peggiora', () => {
  const base = L.newData(), { data } = L.applyCalibration(base, calibrate(PEOPLE.typical), 0);
  const before = total(base, PEOPLE.typical), after = total(data, PEOPLE.typical);
  console.log(`# utente tipico simulato: ${before}/20 -> ${after}/20`);
  assert.ok(before >= 19 && after >= before, `${before} -> ${after}`);
});

test('i parametri restano nei limiti anche con segnalazioni estreme', () => {
  let d = L.newData();
  for (let i = 0; i < 60; i++) d = L.addExamples(d, [{ kind: 'hold', ok: false }, { kind: 'cooldown', ok: false }, { kind: 'swipe', ok: false, amp: 9, ms: 10 }, { kind: 'pinch', ok: false, d: .01 },
    { kind: 'pose', src: 'feedback', label: 'open', f: Array(9).fill(50) }]);
  const { params, protos } = L.build(d.examples);
  for (const k in PARAMS) assert.ok(params[k] >= PARAMS[k][1] && params[k] <= PARAMS[k][2], k);
  protos.open.mu.forEach((m, i) => assert.ok(Math.abs(m - DEFAULT_PROTOS.open.mu[i]) <= 3.001 * DEFAULT_PROTOS.open.sd[i]));
  assert.ok(d.examples.length <= 150);
});

test('esempi sbagliati che peggiorano la validazione vengono rifiutati', () => {
  const { data } = L.applyCalibration(L.newData(), calibrate(PEOPLE.typical), 0);
  // Pugni etichettati come mano aperta, solo tra gli esempi di addestramento.
  const bad = L.addExamples(data, samples(30, { pose: 'three' }).map(s => ({ kind: 'pose', src: 'feedback', label: 'open', f: s.f, hold: false })));
  const r = L.learn(bad);
  assert.equal(r.outcome, 'rejected'); assert.deepEqual(r.data.current, data.current);
});

test('peggioramento rilevato dopo l’adozione: torna alla configurazione precedente', () => {
  const { data: good } = L.applyCalibration(L.newData(), calibrate(PEOPLE.typical), 0);
  const broken = structuredClone(good.current); broken.protos.open.mu = broken.protos.fist.mu.map(v => v + .3); broken.params.pinchOn = .15;
  // Il candidato è reso inutilizzabile da addestramento errato: resta solo il ritorno al profilo stabile.
  const bad = samples(30, { pose: 'three' }).map(s => ({ kind: 'pose', src: 'feedback', label: 'open', f: s.f, hold: false }));
  const r = L.learn(L.addExamples({ ...good, previous: good.current, current: broken }, bad));
  assert.ok(['rolledback', 'adopted'].includes(r.outcome));
  assert.ok(L.evaluate(r.data.current, r.data.examples).right > L.evaluate(broken, r.data.examples).right);
  const only = L.learn({ ...L.addExamples({ ...good, previous: good.current, current: broken }, bad), examples: [...good.examples.filter(e => e.hold), ...bad.map((e, i) => ({ ...e, id: 900 + i }))] });
  assert.equal(only.outcome, 'rolledback'); assert.deepEqual(only.data.current, good.current);
});

test('pochi esempi: in attesa, nessuna modifica', () => {
  const d = L.addExamples(L.newData(), [{ kind: 'pinch', ok: true, d: .35 }]);
  assert.equal(L.learn(d).outcome, 'waiting');
});

test('click mancati segnalati: la soglia si adatta e il click viene poi riconosciuto', () => {
  const wide = { ...PEOPLE.typical, gap: .36 };
  let d = L.newData();
  assert.equal(usage(d, wide, 3)[0], false);
  let steps = 0;
  while (!usage(d, wide, 3)[0] && steps < 20) {
    const e = new GestureEngine(L.engineConfig(d)), p = pose('point', 0);
    play(e, [{ ms: 500, ...p }, { ms: 200, ...p, gap: .36, pinch: 1 }, { ms: 800, ...p }], { seed: ++steps });
    const snap = e.findMissed('pinch');
    d = L.learn(L.addExamples(d, L.feedbackExamples('missed', snap))).data;
  }
  console.log(`# click con pinch largo riconosciuto dopo ${steps} segnalazioni (soglia ${d.current.params.pinchOn.toFixed(2)})`);
  assert.ok(steps > 1 && steps < 20);
});

test('attivazioni involontarie: la posa chiara non viene penalizzata, il movimento sì', () => {
  const snap = { pose: 'open', motion: 'left', conf: .9, amp: 1.2, strokeMs: 200, sinceLast: null, f: DEFAULT_PROTOS.open.mu };
  assert.deepEqual(L.feedbackExamples('accidental', snap).map(e => e.kind), ['swipe']);
  let d = L.addExamples(L.newData(), Array(6).fill(L.feedbackExamples('accidental', snap)[0]));
  assert.ok(L.build(d.examples).params.swipeDist > DEFAULT_PARAMS.swipeDist);
});

test('ripristino manuale, cancellazione e serializzazione', () => {
  const first = L.applyCalibration(L.newData(), calibrate(PEOPLE.atypical), 0).data;
  const second = L.learn(L.addExamples(first, samples(6, pose('open', .27), 9).map(s => ({ kind: 'pose', src: 'confirm', label: 'open', f: s.f })))).data;
  assert.notDeepEqual(second.current, first.current);
  const back = L.restorePrevious(second);
  assert.deepEqual(back.current, first.current);
  assert.equal(L.learn(back).outcome, 'unchanged'); // non riapprende ciò che è stato scartato
  assert.deepEqual(JSON.parse(JSON.stringify(second)), second);
  const wiped = L.forget({ ...second, settings: { ...second.settings, sensitivity: 1.4 } });
  assert.equal(wiped.examples.length, 0); assert.deepEqual(wiped.current.params, DEFAULT_PARAMS); assert.equal(wiped.settings.sensitivity, 1.4);
  assert.ok(JSON.stringify(second).length < 200000);
});

test('posa personale: appresa, distinta dalle altre, conflitti segnalati', () => {
  const horns = samples(60, { curl: [0, 1, 1, 0], thumb: 'in' });
  assert.equal(L.poseConflict(horns.map(s => s.f), DEFAULT_PROTOS), null);
  assert.equal(L.poseConflict(samples(20, { pose: 'two' }).map(s => s.f), DEFAULT_PROTOS), 'two');
  let d = L.addExamples({ ...L.newData(), poses: { c1: 'Corna' }, bindings: [{ pose: 'c1', motion: 'hold', command: 'reload' }] }, L.poseExamples(horns, 'c1', 'teach'));
  d = L.learn(d).data;
  const r = play(new GestureEngine(L.engineConfig(d)), [{ ms: 1500, curl: [0, 1, 1, 0], thumb: 'in' }]);
  assert.deepEqual(r.commands, ['reload']);
  assert.ok(L.bindingConflict(d.bindings, { pose: 'c1', motion: 'hold', command: 'back' }));
});
