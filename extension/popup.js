import { COMMANDS, POSE_NAMES, MOTION_NAMES } from './gestures.js';
import { Stage, HAND_POSES, CLICK_SHAPE, poseFromFeatures, gestureIcon, mirrorCamera } from './hand.js';
const $ = id => document.getElementById(id);
const bg = (type, rest) => chrome.runtime.sendMessage({ to: 'bg', type, ...rest });
const data = await bg('data');
const stage = new Stage($('mirror'));
let on;

function show(s) {
  if (on !== s.on) stage.demo(s.on ? null : 'point', 'cursor');
  on = s.on;
  $('power').textContent = on ? 'Disattiva' : 'Attiva Touch';
  $('state').textContent = on ? 'Webcam accesa' : 'Webcam spenta'; $('camera').classList.toggle('on', on);
  $('gesture').textContent = !on ? 'Alza la mano e punta' : s.hand === undefined ? 'Accendo la webcam' : s.suspended ? 'In pausa: tieni chiuso il pugno' : !s.hand ? 'Non vedo la mano' : s.ambiguous ? 'Gesto incerto'
    : s.pose === 'pinch' ? 'Dita unite' : data.poses[s.pose] ?? POSE_NAMES[s.pose] ?? 'Ti vedo';
  $('blocked').hidden = !(on && s.blocked);
  $('error').hidden = !s.error; $('error').textContent = s.error ?? '';
  mirrorCamera(stage, on && s.hand !== undefined);
}
const refresh = async () => show(await bg('status'));

$('power').onclick = async () => {
  if (on) await bg('stop');
  else if ((await navigator.permissions.query({ name: 'camera' })).state === 'granted') await bg('start');
  else { await chrome.tabs.create({ url: 'app.html' }); return window.close(); } // la richiesta di permesso non può comparire nel popup
  refresh();
};
$('settings').onclick = () => { chrome.runtime.openOptionsPage(); window.close(); };
$('sensitivity').onchange = e => bg('settings', { settings: { sensitivity: +e.target.value } });
$('sensitivity').value = data.settings.sensitivity;

const rows = [['Indice esteso', 'Muove il cursore', 'point'], ['Pollice e indice uniti', 'Clicca e trascina', CLICK_SHAPE, 'click'], ['Due dita, su o giù', 'Scorre la pagina', 'two', 'scroll'],
  ...data.bindings.map(b => [`${data.poses[b.pose] ?? POSE_NAMES[b.pose]} ${MOTION_NAMES[b.motion]}`, COMMANDS[b.command], HAND_POSES[b.pose] ? b.pose : poseFromFeatures(data.current.protos[b.pose].mu), b.motion])];
$('guide').replaceChildren(...rows.map(([name, use, shape, motion]) => {
  const li = document.createElement('li'), text = document.createElement('span');
  text.append(Object.assign(document.createElement('b'), { textContent: use }), Object.assign(document.createElement('small'), { textContent: name }));
  li.append(gestureIcon(shape, motion), text); return li;
}));
$('shortcut').textContent = (await chrome.commands.getAll()).find(c => c.name === 'power')?.shortcut || 'nessuna scorciatoia assegnata';
refresh();
setInterval(refresh, 300);
