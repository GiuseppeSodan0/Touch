// Ciclo di vita, comandi sulle schede e archivio. È l'unico componente che scrive nello storage.
import { COMMANDS, DEFAULT_BINDINGS } from './gestures.js';
import * as L from './learning.js';

const ORIGIN = chrome.runtime.getURL('');
const TOAST_MS = 6000;
const TRUST_MS = 8000; // un comando non annullato né corretto entro questo tempo è considerato voluto
const UNDO = { back: 'forward', forward: 'back', prevTab: 'nextTab', nextTab: 'prevTab', toggle: 'toggle' };

let data, session, saveTimer, target = null, focused = true;
let toast = null, lastCommand = null, lastClick = null, suspendEvent = null, clicks = 0;
let pending = [], autoCount = 0; // comandi in attesa di eventuali contestazioni
let live = {}; // ultimo stato noto, per il popup

const ready = (async () => {
  data = { ...L.newData(), ...(await chrome.storage.local.get('data')).data };
  session = (await chrome.storage.session.get('session')).session ?? { on: false, error: null };
  await refreshTarget();
})();

const save = (delay = 0) => { clearTimeout(saveTimer); if (delay) saveTimer = setTimeout(save, delay); else return chrome.storage.local.set({ data }); };
const setSession = patch => { session = { ...session, ...patch }; badge(); return chrome.storage.session.set({ session }); };
const toOffscreen = m => chrome.runtime.sendMessage({ to: 'off', ...m }).catch(() => null);
const toTab = (m, frameId = 0, tabId = target?.id) => tabId === undefined ? Promise.reject() : chrome.tabs.sendMessage(tabId, m, { frameId });
const pushConfig = () => session.on && toOffscreen({ type: 'config', config: L.engineConfig(data) });

function badge() {
  const [text, color] = !session.on ? ['', '#777'] : live.suspended ? ['II', '#565e6c'] : ['ON', '#e5342b'];
  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color });
  chrome.action.setTitle({ title: !session.on ? 'Touch: disattivato' : live.suspended ? 'Touch: in pausa, webcam accesa' : 'Touch: attivo, webcam accesa' });
}

// Le pagine ricevono il codice solo mentre Touch è attivo: quelle aperte dopo l'avvio durante il caricamento,
// quelle già aperte quando la loro scheda viene in primo piano.
const PAGE_SCRIPT = { id: 'page', js: ['content.js'], matches: ['<all_urls>'], allFrames: true, matchOriginAsFallback: true, runAt: 'document_idle', persistAcrossSessions: false };
const register = () => chrome.scripting.registerContentScripts([PAGE_SCRIPT]).catch(() => {}); // già registrato
const unregister = () => chrome.scripting.unregisterContentScripts({ ids: [PAGE_SCRIPT.id] }).catch(() => {});
const inject = () => { if (session.on && target) chrome.scripting.executeScript({ target: { tabId: target.id, allFrames: true }, files: PAGE_SCRIPT.js }).catch(() => {}); };

let refreshes = 0;
async function refreshTarget() {
  const turn = ++refreshes;
  const win = await chrome.windows.getLastFocused().catch(() => null);
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (turn !== refreshes) return; // superata da un aggiornamento più recente
  target = tab ?? null;
  inject();
  if (win && win.focused !== focused) { focused = win.focused; if (session.on) toOffscreen({ type: 'focus', focused }); }
}

const hasOffscreen = async () => (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length > 0;
const openOffscreen = () => chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['USER_MEDIA'], justification: 'Riconoscimento locale dei gesti della mano tramite webcam' });
async function start() {
  if (await hasOffscreen()) return;
  live = {}; toast = null; pending = [];
  await setSession({ on: true, error: null });
  await register();
  await refreshTarget();
  await openOffscreen();
}
/** Il video si è bloccato: il motore riparte da zero, ma se era in pausa ci resta. */
let restarting = false;
async function restart() {
  if (restarting || !session.on) return;
  restarting = true;
  await chrome.offscreen.closeDocument().catch(() => {});
  if (session.on) await openOffscreen().catch(e => stop('Riconoscimento interrotto: ' + e.message));
  restarting = false;
}
async function stop(error = null) {
  if (await hasOffscreen()) await chrome.offscreen.closeDocument(); // rilascia la webcam
  live = {};
  await setSession({ on: false, error });
  await unregister();
  for (const tab of await chrome.tabs.query({ active: true })) toTab({ to: 'ui', type: 'off' }, 0, tab.id).catch(() => {});
  save();
}

async function run(command) {
  const inPage = (m, fallback) => toTab({ to: 'ui', ...m }).catch(fallback ?? (() => {}));
  if (command === 'back') return inPage({ type: 'history', delta: -1 }, () => chrome.tabs.goBack(target.id).catch(() => {}));
  if (command === 'forward') return inPage({ type: 'history', delta: 1 }, () => chrome.tabs.goForward(target.id).catch(() => {}));
  if (command === 'reload') return target && chrome.tabs.reload(target.id);
  if (command === 'newTab') return chrome.tabs.create({ url: 'start.html' });
  if (command === 'prevTab' || command === 'nextTab') {
    const tabs = await chrome.tabs.query({ lastFocusedWindow: true });
    const i = tabs.findIndex(t => t.active), n = tabs.length;
    if (n > 1) return chrome.tabs.update(tabs[(i + (command === 'nextTab' ? 1 : n - 1)) % n].id, { active: true });
  }
  // Dove l'estensione non può disegnare il menu, si apre la pagina interna.
  if (command === 'menu' || command === 'omnibox') return inPage({ type: 'open', panel: command }, () => run('newTab'));
  if (command === 'closeTab') return inPage({ type: 'open', panel: 'close' }); // richiede sempre conferma
}

function onFrame(frame) {
  if (!session.on) return;
  const wasSuspended = live.suspended;
  live = { ...frame, blocked: live.blocked };
  const s = data.stats;
  for (const e of frame.events) {
    if (e.type === 'ambiguous') { s.ambiguous++; save(5000); }
    if (e.type === 'click') { s.recognized++; save(5000); }
    if (e.type !== 'command') continue;
    s.recognized++; s.recMs += e.ms; s.recN++;
    // Un comando annullato subito dopo non insegna nulla.
    const undo = lastCommand && UNDO[e.command] === lastCommand.command && Date.now() - lastCommand.at < 3000;
    if (undo) { s.undone++; pending = pending.filter(p => p.e.id !== lastCommand.id); }
    // Una sospensione involontaria può passare inosservata: non fa da esempio.
    else if (e.command !== 'toggle' || e.retry) pending.push({ e, at: Date.now() });
    lastCommand = { id: e.id, command: e.command, at: Date.now() };
    save(5000);
    if (e.command === 'toggle') { if (frame.suspended) suspendEvent = e; else if (suspendEvent) toast = { id: suspendEvent.id, label: 'Pausa', until: Date.now() + TOAST_MS }; }
    else { toast = { id: e.id, label: COMMANDS[e.command], until: Date.now() + TOAST_MS }; run(e.command); }
  }
  while (pending[0] && Date.now() - pending[0].at > TRUST_MS) learnRepeat(pending.shift().e);
  if (wasSuspended !== frame.suspended) badge();
  if (toast && toast.until < Date.now()) toast = null;
  toTab({ to: 'ui', type: 'frame', frame, toast: data.settings.feedback ? toast : null, left: data.settings.hand === 'Left' })
    .then(() => { live.blocked = false; }, () => { live.blocked = true; });
}

/** Gesti ripetuti: esempi a peso ridotto. Il profilo si aggiorna a gruppi, non a ogni gesto. */
async function learnRepeat(e) {
  if (!data.settings.autoLearn) return;
  const snap = e.command && e.command !== 'toggle' ? await toOffscreen({ type: 'snapshot', id: e.id }) : null;
  const examples = L.repeatExamples(e, snap);
  if (!examples.length) return;
  data = L.addExamples(data, examples);
  if (++autoCount % 3 === 0) commit(L.learn(data)); else save(5000);
}

/** Conferme e correzioni esplicite dell'utente. */
async function onFeedback({ kind, id, pose, motion, intended }) {
  const snap = kind === 'missed' ? await toOffscreen({ type: 'missed', pose, motion })
    : pose === 'pinch' ? lastClick && { pose, d: lastClick.d } : await toOffscreen({ type: 'snapshot', id });
  if (toast?.id === id) toast = null;
  pending = pending.filter(p => p.e.id !== id);
  data.stats[kind === 'ok' ? 'confirmed' : 'corrections']++;
  if (!data.settings.autoLearn) { save(); return 'off'; }
  if (snap && (kind === 'wrong' || kind === 'accidental')) data = L.dropAuto(data, snap);
  const examples = L.feedbackExamples(kind, snap, data.bindings.find(b => b.command === intended));
  if (!examples.length) { save(); return snap ? 'counted' : 'nodata'; }
  return commit(L.learn(L.addExamples(data, examples)));
}
function commit({ data: next, outcome }) {
  data = next;
  save(); pushConfig();
  return outcome;
}

function toUrl(text) {
  text = text.trim();
  if (/^https?:\/\/\S+$/i.test(text)) return text;
  if (/^localhost(:\d+)?(\/\S*)?$/i.test(text)) return 'http://' + text;
  return /^[\w-]+(\.[\w-]+)*\.[a-z]{2,}(:\d+)?([/?#]\S*)?$/i.test(text) ? 'https://' + text : null;
}

// Messaggi ammessi dalle pagine web (content script).
const fromPage = {
  relay: (m, { tab }) => toTab({ to: 'frame', event: m.event }, m.frameId, tab.id),
  hello: (m, { tab, frameId }) => chrome.tabs.sendMessage(tab.id, { to: 'token', token: m.token, frameId }),
  ask: (m, { tab, frameId }) => toTab({ to: 'ui', type: 'ask', ask: m.ask, frameId }, 0, tab.id),
  command: m => m.command in COMMANDS && run(m.command),
  close: (_m, { tab }) => chrome.tabs.remove(tab.id),
  suspend: () => toOffscreen({ type: 'suspend' }),
  stop: () => stop(),
  bindings: () => data.bindings.map(b => ({ ...b, poseName: data.poses[b.pose] })),
  feedback: onFeedback,
  clicked: m => {
    lastClick = { d: m.d };
    // Solo i click andati a segno su un elemento interattivo valgono come misura del tremolio.
    if (!m.interactive || !data.settings.autoLearn) return;
    if (m.retry) learnRepeat({ retry: m.retry });
    if (!m.jitter) return;
    data.jitter = L.updateJitter(data.jitter, m.jitter);
    if (++clicks % 20 === 0) { save(); pushConfig(); }
  },
  openUrl: (m, { tab }) => /^https?:/i.test(m.url) && chrome.tabs.create({ url: m.url, index: tab.index + 1, openerTabId: tab.id }),
  go: (m, { tab }) => {
    const url = toUrl(m.text);
    if (url) return chrome.tabs.update(tab.id, { url });
    if (m.text.trim()) return chrome.search.query({ text: m.text.trim(), tabId: tab.id });
  },
};
// Messaggi ammessi solo dalle pagine dell'estensione.
const fromExtension = {
  config: () => ({ config: L.engineConfig(data), focused, suspended: !!live.suspended }),
  stalled: () => { restart(); },
  camera: () => { live.camera = true; },
  frame: m => onFrame(m.frame),
  error: m => stop(m.error),
  start, status: () => ({ ...session, ...live }), data: () => data,
  settings: m => { data = { ...data, settings: { ...data.settings, ...m.settings } }; save(); pushConfig(); },
  bindings: m => { data = { ...data, bindings: m.bindings }; save(); pushConfig(); },
  calibration: m => commit(L.applyCalibration(data, m.result, Date.now())),
  teach: m => {
    // Verifica prima di salvare: un gesto che peggiora il riconoscimento non viene adottato.
    let next = L.addExamples({ ...data, poses: m.name ? { ...data.poses, [m.pose]: m.name } : data.poses }, m.examples);
    const res = L.learn(next);
    if (res.outcome !== 'adopted') return res.outcome;
    if (m.binding) res.data.bindings = [...data.bindings.filter(b => b.pose !== m.binding.pose || b.motion !== m.binding.motion), m.binding];
    const score = L.evaluate(res.data.current, res.data.examples.filter(e => e.label === m.pose));
    res.data.sessions = [...data.sessions, { date: Date.now(), type: 'teach', name: m.title, after: score.right, total: score.total }].slice(-5);
    return commit(res);
  },
  removePose: m => {
    const { [m.pose]: _gone, ...poses } = data.poses, { [m.pose]: _proto, ...protos } = data.current.protos;
    data = { ...data, poses, previous: null, current: { ...data.current, protos }, examples: data.examples.filter(e => e.label !== m.pose), bindings: data.bindings.filter(b => b.pose !== m.pose) };
    save(); pushConfig();
  },
  resetBindings: () => { data = { ...data, bindings: DEFAULT_BINDINGS }; save(); pushConfig(); },
  restore: () => commit({ data: L.restorePrevious(data), outcome: 'restored' }),
  forget: () => commit({ data: L.forget(data), outcome: 'forgotten' }),
};

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m.to !== 'bg') return;
  const trusted = sender.url?.startsWith(ORIGIN);
  const handler = (trusted && Object.hasOwn(fromExtension, m.type) && !(m.type === 'bindings' && !m.bindings)) ? fromExtension[m.type]
    : Object.hasOwn(fromPage, m.type) ? fromPage[m.type] : null;
  if (!handler) return;
  ready.then(() => handler(m, sender)).then(r => reply(r ?? null), () => reply(null));
  return true;
});

chrome.commands.onCommand.addListener(async () => {
  await ready;
  if (session.on) return stop();
  start();
});
for (const event of [chrome.tabs.onActivated, chrome.tabs.onRemoved, chrome.windows.onFocusChanged]) event.addListener(() => ready.then(refreshTarget));

chrome.runtime.onInstalled.addListener(({ reason }) => { if (reason === 'install') chrome.tabs.create({ url: 'app.html' }); });
