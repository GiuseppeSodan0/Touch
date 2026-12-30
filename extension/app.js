// Pagina dell'estensione: consenso webcam, calibrazione, gesti, apprendimento, impostazioni.
import { COMMANDS, POSE_NAMES, MOTION_NAMES, CORE_POSES, PARAMS, GestureEngine, clamp, workArea } from './gestures.js';
import { Stage, HAND_POSES, CLICK_SHAPE, poseFromFeatures, gestureIcon, mirrorCamera } from './hand.js';
import * as L from './learning.js';

const $ = id => document.getElementById(id);
const bg = (type, rest) => chrome.runtime.sendMessage({ to: 'bg', type, ...rest });
const el = (tag, props = {}, ...children) => { const e = Object.assign(document.createElement(tag), props); e.append(...children); return e; };
const wait = ms => new Promise(r => setTimeout(r, ms));
const options = (select, entries) => select.replaceChildren(...entries.map(([value, text]) => el('option', { value, textContent: text })));
const stage = new Stage($('mirror'));
let data, status = {}, busy = false;

/* Il palco: descrive ciò che Touch vede, oppure guida una procedura */
const shapeOf = pose => HAND_POSES[pose] ? pose : data.current.protos[pose] ? poseFromFeatures(data.current.protos[pose].mu) : null;
function guide(text, progress = null) {
  $('guide').hidden = text === null; $('say').hidden = $('stageActions').hidden = text !== null;
  if (text === null) { stage.demo(null); hovered = undefined; return; }
  if ($('guideText').textContent !== text) $('guideText').textContent = text;
  $('guideBar').hidden = progress === null; $('guideBar').value = progress ?? 0;
}
/** Mostra il gesto della riga su cui si trova il puntatore, o il cursore quando Touch è spento. */
let hovered;
function showDemo(row) {
  if (busy || !data) return;
  const key = row ?? (status.on ? null : 'idle');
  if (key === hovered) return;
  hovered = key;
  if (row) stage.demo(...row.demo); else stage.demo(status.on ? null : 'point', 'cursor');
}
for (const type of ['mouseover', 'focusin']) document.addEventListener(type, e => showDemo(e.target.closest?.('.gestures li') ?? null));

const SEEN = { point: ['Ti vedo puntare', 'Il cursore segue la tua mano. Unisci pollice e indice per cliccare.'], pinch: ['Dita unite', 'Riaprile per cliccare, oppure sposta la mano per trascinare.'], two: ['Due dita', 'Alza o abbassa la mano per scorrere.'] };
function describe() {
  if (!status.on) return ['Alza la mano e punta', 'Touch la guarda con la webcam e muove il cursore al posto del mouse. Le immagini restano su questo computer e non vengono salvate.'];
  if (status.hand === undefined) return ['Accendo la webcam', 'Tra un attimo vedrai qui la tua mano.'];
  if (status.suspended) return ['In pausa', 'Tieni chiuso il pugno per riprendere.'];
  if (!status.hand) return ['Non vedo la mano', 'Alzala davanti alla webcam, tutta dentro l’inquadratura.'];
  if (status.ambiguous) return ['Gesto incerto', 'Distendi bene le dita, o tieni la mano ferma un istante.'];
  if (SEEN[status.pose]) return SEEN[status.pose];
  const uses = data.bindings.filter(b => b.pose === status.pose).map(b => `${MOTION_NAMES[b.motion]}: ${COMMANDS[b.command].toLowerCase()}`).join('; ');
  return status.pose ? [poseName(status.pose), uses ? uses[0].toUpperCase() + uses.slice(1) + '.' : 'Nessun comando associato.'] : ['Ti vedo', 'Mostra un gesto.'];
}

/* Attivazione */
async function start() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true }); // qui Chrome mostra la richiesta di permesso
    stream.getTracks().forEach(t => t.stop());
  } catch (e) {
    $('error').hidden = false;
    $('error').textContent = e.name === 'NotFoundError' ? 'Nessuna webcam trovata. Collegane una e riprova.' : 'Chrome non può usare la webcam. Consentila dall’icona accanto alla barra degli indirizzi, poi riprova.';
    return false;
  }
  await bg('start');
  for (let i = 0; i < 100; i++) { await refreshStatus(); if (status.hand !== undefined) return true; if (!status.on) return false; await wait(150); }
  return false;
}
async function refreshStatus() {
  status = await bg('status') ?? {};
  $('power').textContent = status.on ? 'Disattiva' : 'Attiva Touch';
  $('state').textContent = status.on ? 'Webcam accesa' : 'Webcam spenta'; $('camera').classList.toggle('on', !!status.on);
  if (data) {
    const [title, text] = describe();
    $('sayTitle').textContent = title; $('sayText').textContent = text;
    stage.area(status.on ? workArea(L.engineConfig(data)) : null);
    if (hovered === 'idle' || hovered == null) showDemo(null);
  }
  mirrorCamera(stage, status.on && status.hand !== undefined && !document.hidden);
  const real = Math.round(status.fps ?? 0);
  $('fpsNote').textContent = !status.on || !real ? 'La frequenza reale compare qui quando Touch è attivo.'
    : `Ora: ${real} rilevamenti al secondo.` + (!$('fps60').checked || real > 45 || !status.hand ? '' : status.overloaded ? ' Il computer non sta al passo: Touch è tornato a 30.' : ' La webcam non fornisce 60 fotogrammi, oppure c’è poca luce.');
  if (status.error) { $('error').hidden = false; $('error').textContent = status.error; } else if (status.on) $('error').hidden = true;
}
$('power').onclick = async () => { if (status.on) { if ($('preview').checked) $('preview').click(); await bg('stop'); } else await start(); refreshStatus(); };

/* Flusso di campioni; finché è aperto con nome "calibration" i gesti non eseguono comandi. */
function listen(onSample, name = 'calibration') {
  let port, stopped = false;
  (function connect() {
    if (stopped) return;
    port = chrome.runtime.connect({ name });
    port.onMessage.addListener(onSample);
    port.onDisconnect.addListener(() => setTimeout(connect, 200)); // il motore può riaprirsi a metà
  })();
  return () => { stopped = true; port.disconnect(); };
}

/* Immagine della webcam, facoltativa: resta in questa pagina */
$('preview').onchange = async e => {
  $('video').srcObject?.getTracks().forEach(t => t.stop()); $('video').srcObject = null; $('video').hidden = true;
  if (!e.target.checked) return;
  if (!status.on && !await start()) { e.target.checked = false; return; }
  $('video').srcObject = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 } });
  $('video').hidden = false; $('video').play();
};

/* Calibrazione */
const CAL_DEMO = { rest: ['point', 'still'], area: ['point', 'area'], pinch: [CLICK_SHAPE, 'click'], scroll: ['two', 'scroll'], open: ['open', 'still'], swipe: ['open', 'swipes'], three: ['three', 'still'], fist: ['fist', 'hold'] };
$('calibrate').onclick = async () => {
  if (busy) return;
  busy = true; $('calibrate').disabled = true; $('calResult').replaceChildren();
  try {
    if (!status.on && !await start()) return;
    $('avvio').scrollIntoView({ block: 'nearest' });
    let sink = null; const steps = {}, hands = [];
    const close = listen(({ sample, side }) => {
      if (sample && sink) { sink.push(sample); hands.push(side); }
    });
    try {
      for (const [i, { id, ms, title }] of L.CALIBRATION.entries()) {
        const text = `${i + 1} di ${L.CALIBRATION.length}. ${title}`;
        stage.demo(...CAL_DEMO[id]); guide(text, 0);
        await wait(1500);
        sink = steps[id] = [];
        for (let t = 0; t < ms; t += 100) { await wait(100); guide(text, t / ms); }
        sink = null;
      }
    } finally { close(); guide(null); }
    const result = L.analyzeCalibration(steps, hands);
    if (!result.examples.length) { $('calResult').append(el('p', { className: 'bad', textContent: 'La mano non è stata vista abbastanza a lungo. Il profilo non è cambiato.' })); return; }
    const outcome = await bg('calibration', { result });
    await refresh();
    const s = data.sessions.at(-1), names = { rest: 'indice fermo', area: 'area di movimento', pinch: 'pinch', scroll: 'due dita', open: 'mano aperta', swipe: 'spostamento laterale', three: 'tre dita', fist: 'pugno' };
    $('calResult').append(
      el('p', { textContent: { adopted: 'Profilo personale salvato.', unchanged: 'Profilo già aggiornato.', rejected: 'Gli esempi non miglioravano il riconoscimento: soglie invariate, area di movimento aggiornata.', rolledback: 'Ripristinato il profilo più affidabile.', waiting: 'Esempi insufficienti: soglie invariate.' }[outcome] ?? 'Calibrazione non salvata.' }),
      el('p', { textContent: `Esempi di verifica riconosciuti: ${s.before} su ${s.total} con la configurazione iniziale, ${s.after} su ${s.total} con quella personale.` }));
    if (result.missing.length) $('calResult').append(el('p', { className: 'bad', textContent: 'Passi non acquisiti: ' + result.missing.map(m => names[m]).join(', ') + '. Per questi restano i valori precedenti.' }));
  } finally { busy = false; $('calibrate').disabled = false; }
};

/* Associazioni */
const poseName = id => data.poses[id] ?? POSE_NAMES[id];
const gestureName = b => `${poseName(b.pose)} ${MOTION_NAMES[b.motion]}`;
const CORE = [['Indice esteso', 'Muove il cursore', 'point', 'cursor', 'still'], ['Pollice e indice uniti', 'Clicca e trascina', CLICK_SHAPE, 'click'], ['Due dita, su o giù', 'Scorre la pagina', 'two', 'scroll']];
const gestureRow = (name, shape, motion, iconMotion, ...controls) => Object.assign(el('li', {}, shape ? gestureIcon(shape, iconMotion) : '', el('span', { className: 'name', textContent: name }), ...controls), { demo: [shape, motion] });
const note = text => { $('bindingNote').textContent = text; };
function saveBindings(bindings) {
  if (!bindings.some(b => b.command === 'toggle')) { note('Serve almeno un gesto per la pausa, altrimenti non potresti riprendere.'); return renderBindings(); }
  note(''); return bg('bindings', { bindings }).then(refresh);
}
function renderBindings() {
  $('bindings').replaceChildren(...CORE.map(([name, use, shape, motion, icon = motion]) => gestureRow(name, shape, motion, icon, el('span', { className: 'fixed', textContent: use }))), ...data.bindings.map((b, i) => {
    const select = el('select', { ariaLabel: `Comando per ${gestureName(b)}`, onchange: () => saveBindings(data.bindings.map((x, j) => j === i ? { ...x, command: select.value } : x)) });
    options(select, Object.entries(COMMANDS)); select.value = b.command;
    return gestureRow(gestureName(b), shapeOf(b.pose), b.motion, b.motion, select, el('button', { className: 'quiet remove', textContent: '×', title: 'Rimuovi', ariaLabel: `Rimuovi ${gestureName(b)}`, onclick: () => {
      const rest = data.bindings.filter((_, j) => j !== i);
      // Una posa personale senza più comandi non serve: si eliminano anche i suoi esempi.
      if (data.poses[b.pose] && !rest.some(x => x.pose === b.pose) && rest.some(x => x.command === 'toggle')) return bg('removePose', { pose: b.pose }).then(refresh);
      return saveBindings(rest);
    } }));
  }));
  const chosen = $('tPose').value;
  options($('tPose'), [['new', 'una nuova forma'], ...Object.entries({ ...POSE_NAMES, ...data.poses }).filter(([id]) => !CORE_POSES.includes(id))]);
  if (chosen) $('tPose').value = chosen;
}
options($('tCommand'), [...Object.entries(COMMANDS), ['point', 'Muovi il cursore (indice)'], ['two', 'Scroll (due dita)']]);
options($('tMotion'), Object.entries(MOTION_NAMES));
function syncForm() {
  const core = CORE_POSES.includes($('tCommand').value);
  $('tPose').disabled = $('tMotion').disabled = core;
  $('tName').hidden = core || $('tPose').value !== 'new';
  $('bindOnly').hidden = core || $('tPose').value === 'new';
}
$('tCommand').onchange = $('tPose').onchange = syncForm;

function readForm() {
  const command = $('tCommand').value;
  if (CORE_POSES.includes(command)) return { pose: command, title: POSE_NAMES[command] };
  const isNew = $('tPose').value === 'new', name = $('tName').value.trim();
  if (isNew && !name) { note('Scrivi un nome per il nuovo gesto.'); $('tName').focus(); return null; }
  const pose = isNew ? 'c' + Date.now().toString(36) : $('tPose').value;
  const binding = { pose, motion: $('tMotion').value, command };
  const conflict = L.bindingConflict(data.bindings, binding);
  if (conflict) { note(`“${gestureName(conflict)}” è già associato a “${COMMANDS[conflict.command]}”. Cambia movimento oppure modifica quella associazione.`); return null; }
  note('');
  return { pose, binding, name: isNew ? name : undefined, title: name && isNew ? name : gestureName(binding) };
}
$('bindOnly').onclick = () => { const f = readForm(); if (f && !data.bindings.some(b => b.pose === f.pose && b.motion === f.binding.motion)) saveBindings([...data.bindings, f.binding]); };

const choose = (text, ...labels) => new Promise(resolve => {
  guide(text);
  $('guideActions').replaceChildren(...labels.map((l, i) => el('button', { textContent: l, className: i ? '' : 'main', onclick: () => { $('guideActions').replaceChildren(); resolve(i); } })));
});
$('teach').onclick = async () => {
  if (busy) return;
  const form = readForm();
  if (!form) return;
  busy = true; $('teach').disabled = true;
  try {
    if (!status.on && !await start()) return;
    $('avvio').scrollIntoView({ block: 'nearest' });
    const shape = shapeOf(form.pose), motion = form.binding?.motion ?? 'still';
    if (shape) stage.demo(shape, motion); else stage.demo(null);
    // 1. Ripetizioni: ogni terza è riservata alla verifica.
    let sink = null; const reps = [];
    let close = listen(({ sample }) => { if (sample) sink?.push(sample); });
    try {
      for (let i = 0; i < 6; i++) {
        guide(`Ripetizione ${i + 1} di 6. Rilassa la mano`, 0); await wait(1300);
        guide('Fai il gesto e tienilo fermo', 0); await wait(900);
        sink = []; for (let t = 0; t <= 10; t++) { await wait(100); guide('Fai il gesto e tienilo fermo', t / 10); }
        reps.push(sink); sink = null;
      }
    } finally { close(); }
    const examples = reps.flatMap((samples, i) => {
      const n = Math.floor(samples.length / 3);
      return n < 2 ? [] : [0, 1, 2].map(k => ({ kind: 'pose', src: 'teach', label: form.pose, hold: i % 3 === 2, f: samples.slice(k * n, (k + 1) * n).reduce((m, s, _, a) => m.map((v, j) => v + s.f[j] / a.length), Array(9).fill(0)) }));
    });
    const seen = examples.length / 3;
    if (seen < 5) { await choose(`La mano è stata vista in ${seen} ripetizioni su 6: ne servono almeno 5. Migliora la luce o l’inquadratura e riprova.`, 'Chiudi'); return; }
    const vectors = examples.map(e => e.f);
    const clash = L.poseConflict(vectors, data.current.protos, form.pose);
    if (clash) { await choose(`Questa forma è troppo simile a “${poseName(clash)}” e verrebbe confusa. Scegline una diversa.`, 'Chiudi'); return; }
    // 2. Conferma
    if (await choose(`${seen} ripetizioni acquisite. Erano tutte corrette?`, 'Sì, prova il gesto', 'No, annulla')) return;
    // 3. Prova con il profilo candidato, senza eseguire comandi
    const trial = L.addExamples(data, examples), engine = new GestureEngine({ ...L.engineConfig(data), protos: L.build(trial.examples).protos, bindings: form.binding ? [form.binding] : [] });
    let hits = 0, was = null, t0 = 0;
    close = listen(({ sample }) => {
      t0 = sample ? sample.t : t0 + 33; // stesso orologio dei campioni
      const out = engine.update(t0, sample);
      const hit = form.binding ? out.events.some(e => e.type === 'command') : out.pose === form.pose && was !== form.pose;
      engine.suspended = false; was = out.pose;
      if (hit) hits++;
    });
    try {
      for (let t = 0; t < 100; t++) { await wait(100); guide(hits ? `Riconosciuto: ${hits}` : 'Prova: ripeti il gesto alcune volte', t / 100); }
    } finally { close(); }
    // 4. Salvataggio
    if (await choose(hits ? `Riconosciuto ${hits} ${hits === 1 ? 'volta' : 'volte'}. Salvare?` : 'Il gesto non è stato riconosciuto nella prova. Salvare comunque?', 'Salva', 'Annulla')) return;
    const outcome = await bg('teach', { ...form, examples });
    await refresh();
    await choose(outcome === 'adopted' ? 'Gesto salvato.' : 'Non salvato: gli esempi peggiorano il riconoscimento degli altri gesti.', 'Chiudi');
  } finally { busy = false; $('teach').disabled = false; guide(null); }
};
$('resetBindings').onclick = () => bg('resetBindings').then(refresh);

/* Apprendimento */
const PARAM_NAMES = { pinchOn: ['Distanza delle dita per cliccare', 'palmi'], poseMs: ['Stabilità della posa', 'ms'], holdMs: ['Gesto mantenuto', 'ms'], swipeDist: ['Ampiezza dello spostamento', 'palmi'], swipeMaxMs: ['Durata massima dello spostamento', 'ms'], cooldownMs: ['Pausa tra comandi', 'ms'], scrollGain: ['Velocità di scorrimento', 'px/s'], minCutoff: ['Filtro del cursore', 'Hz'], minConf: ['Confidenza minima', ''] };
const track = (name, note, from, to, range = true) => {
  const bar = el('div', { className: range ? 'track' : 'track fill' }, el('i'), ...(range ? [el('b')] : []));
  bar.style.setProperty('--from', from); bar.style.setProperty('--to', to);
  return el('div', { className: 'measure' }, el('span', { textContent: name }), el('span', { className: 'value', textContent: note }), bar);
};
function renderLearning() {
  const s = data.stats, count = src => data.examples.filter(e => e.src === src).length;
  const before = L.evaluate(L.DEFAULT_PROFILE, data.examples), after = L.evaluate(data.current, data.examples);
  $('comparison').replaceChildren(...(after.total ? [
    track('Configurazione iniziale', `${before.right} su ${before.total}`, 0, before.right / before.total, false),
    track('La tua configurazione', `${after.right} su ${after.total}`, 0, after.right / after.total, false),
    el('small', { textContent: 'Misurato solo su esempi di cui si conosce il risultato e che Touch non ha usato per imparare.' }),
  ] : [el('p', { textContent: 'Dati insufficienti. Fai la calibrazione per avere un primo confronto.' })]));
  const now = L.engineConfig(data).params, fmt = v => (v >= 100 ? Math.round(v) : +v.toFixed(2)).toLocaleString('it');
  const changed = Object.entries(PARAM_NAMES).filter(([k]) => Math.abs(now[k] - PARAMS[k][0]) > .005 * PARAMS[k][0]);
  $('tracks').replaceChildren(...(changed.length ? [
    ...changed.map(([k, [name, unit]]) => { const [first, lo, hi] = PARAMS[k], at = v => clamp((v - lo) / (hi - lo), 0, 1); return track(name, `da ${fmt(first)} a ${fmt(now[k])} ${unit}`, at(first), at(now[k])); }),
    el('small', { textContent: 'Il cerchio vuoto è il valore iniziale, quello pieno il tuo. La linea mostra fin dove Touch può spostarsi.' }),
  ] : [el('p', { textContent: 'Le soglie sono ancora quelle iniziali.' })]));
  $('metrics').replaceChildren(...[['Gesti riconosciuti', s.recognized], ['Gesti confermati', s.confirmed], ['Correzioni effettuate', s.corrections], ['Gesti ambigui', s.ambiguous], ['Comandi annullati subito dopo', s.undone],
    ['Esempi personalizzati acquisiti', count('teach')], ['Esempi ricavati dai gesti ripetuti', count('auto')], ['Tempo medio di riconoscimento', s.recN ? `${Math.round(s.recMs / s.recN)} ms` : 'nessun dato']]
    .map(([k, v]) => el('div', {}, el('dt', { textContent: k }), el('dd', { textContent: v }))));
  $('sessions').replaceChildren(data.sessions.length ? el('ul', { className: 'plain' }, ...data.sessions.toReversed().map(x => el('li', {}, el('span', { textContent: x.type === 'teach' ? `Gesto: ${x.name}` : 'Calibrazione' }), el('span', { className: 'soft', textContent: new Date(x.date).toLocaleString('it', { dateStyle: 'medium', timeStyle: 'short' }) }),
    el('span', { className: 'value', textContent: !x.total ? 'nessuna verifica' : x.type === 'teach' ? `${x.after} su ${x.total}` : `da ${x.before} a ${x.after} su ${x.total}` })))) : el('p', { textContent: 'Ancora nessuna.' }));
  $('restore').disabled = !data.previous;
}
$('restore').onclick = async () => { await bg('restore'); await refresh(); $('learnNote').textContent = 'Configurazione precedente ripristinata.'; };
$('forget').onclick = async () => {
  if ($('forget').dataset.armed) { delete $('forget').dataset.armed; $('forget').textContent = 'Cancella tutti i dati appresi'; await bg('forget'); await refresh(); $('learnNote').textContent = 'Dati appresi cancellati.'; return; }
  $('forget').dataset.armed = '1'; $('forget').textContent = 'Conferma: cancella profilo, gesti ed esempi';
  setTimeout(() => { delete $('forget').dataset.armed; $('forget').textContent = 'Cancella tutti i dati appresi'; }, 6000);
};

/* Impostazioni */
for (const id of ['autoLearn', 'feedback', 'twoHands', 'fps60']) $(id).onchange = e => bg('settings', { settings: { [id]: e.target.checked } });
$('sensitivity').onchange = e => bg('settings', { settings: { sensitivity: clamp(+e.target.value, .6, 1.8) } });
$('hand').onchange = e => bg('settings', { settings: { hand: e.target.value } });

/* Schede: una sezione alla volta, così con i gesti si scorre meno */
function showTab() {
  const id = ['calibrazione', 'gesti', 'impostazioni', 'apprendimento'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'calibrazione';
  for (const s of document.querySelectorAll('main > section')) s.classList.toggle('current', s.id === id);
  for (const a of document.querySelectorAll('nav a')) if (a.hash === '#' + id) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
}
addEventListener('hashchange', () => { showTab(); document.querySelector('section.current').scrollIntoView(); });
showTab();

async function refresh() {
  data = await bg('data');
  for (const id of ['autoLearn', 'feedback', 'twoHands', 'fps60']) $(id).checked = !!data.settings[id];
  $('sensitivity').value = data.settings.sensitivity; document.querySelector(`[name=hand][value=${data.settings.hand}]`).checked = true;
  renderBindings(); syncForm(); renderLearning();
}
await refresh();
await refreshStatus();
setInterval(refreshStatus, 500);
document.addEventListener('visibilitychange', () => { refreshStatus(); if (!document.hidden && !busy) refresh(); });
