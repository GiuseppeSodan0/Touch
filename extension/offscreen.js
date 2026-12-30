// Webcam e MediaPipe. Le immagini restano qui: escono solo coordinate ed eventi.
import { FilesetResolver, HandLandmarker } from './vendor/vision_bundle.mjs';
import { Hands, toSample } from './gestures.js';

const IDLE_MS = 125, REST_AFTER_MS = 5000, REST_FPS = 10; // in pausa, senza mano o con Chrome in secondo piano
const video = document.getElementById('video');
const hands = new Hands();
const ports = new Map(); // pagina di calibrazione/anteprima -> comandi disattivati?
let focused = true, landmarker, delegate, numHands = 1, applying = null;
let track, resting = false, activeT = 0, want60 = false, overloaded = false, gap = null, prevT = 0, slow60 = 0, retryAt = 0; // gap: intervallo medio tra fotogrammi
let lastFrame = -1, newFrameT = 0, lastHandT = 0, lastSentT = 0, wasIdle = false, inferMs = null;

const send = message => chrome.runtime.sendMessage({ to: 'bg', ...message }).catch(() => {});

const cameraFps = () => resting ? REST_FPS : want60 ? 60 : 30;
const cameraOptions = () => ({ width: 640, height: 480, frameRate: { ideal: cameraFps(), max: cameraFps() } });
const applyCamera = () => track?.applyConstraints(cameraOptions()).catch(() => {}); // se la webcam non può, resta alla frequenza attuale
/** Dopo qualche secondo senza bisogno anche la webcam rallenta; torna veloce appena serve. */
function rest(idle, t) {
  if (!idle) activeT = t;
  const next = t - activeT > REST_AFTER_MS;
  if (next !== resting) { resting = next; applyCamera(); }
}

function configure(config) {
  hands.configure(config);
  if (want60 !== !!config.fps60) {
    want60 = !!config.fps60; overloaded = false; gap = null; slow60 = 0;
    applyCamera();
  }
  const wanted = config.twoHands ? 2 : 1; // la seconda mano costa: si cerca solo se serve
  if (wanted === numHands) return;
  numHands = wanted;
  if (landmarker) applying = landmarker.setOptions({ numHands });
}

chrome.runtime.onMessage.addListener((m, _sender, reply) => {
  if (m.to !== 'off') return;
  if (m.type === 'config') configure(m.config);
  if (m.type === 'focus') focused = m.focused;
  if (m.type === 'suspend') hands.suspend();
  if (m.type === 'snapshot') reply(hands.snapshot(m.id));
  else if (m.type === 'missed') reply(hands.findMissed(m.pose, m.motion));
  else reply(true);
});
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'calibration' && port.name !== 'preview') return;
  ports.set(port, port.name === 'calibration');
  if (port.name === 'preview') { port.onDisconnect.addListener(() => ports.delete(port)); return; }
  hands.release();
  port.onDisconnect.addListener(() => { ports.delete(port); hands.release(); });
});

async function createLandmarker() {
  const files = await FilesetResolver.forVisionTasks(chrome.runtime.getURL('vendor/wasm'));
  for (delegate of ['GPU', 'CPU']) {
    try {
      return await HandLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetPath: chrome.runtime.getURL('vendor/hand_landmarker.task'), delegate },
        runningMode: 'VIDEO', numHands, minHandDetectionConfidence: .6, minHandPresenceConfidence: .6, minTrackingConfidence: .5,
      });
    } catch (e) { if (delegate === 'CPU') throw e; }
  }
}

const STUCK_MS = 2000; // a volte il video smette di consegnare fotogrammi pur con la webcam attiva: serve un documento nuovo

function step() {
  if (!focused && !ports.size) { rest(true, performance.now()); return IDLE_MS; } // Chrome non è in primo piano: nessuna elaborazione
  // currentTime avanza anche senza fotogrammi nuovi: solo questo contatore evita di elaborarne uno due volte.
  const count = video.getVideoPlaybackQuality().totalVideoFrames;
  const t = performance.now();
  if (count === lastFrame) {
    if (t - newFrameT > STUCK_MS) { newFrameT = t; send({ type: 'stalled' }); }
    return want60 ? 1 : 4;
  }
  lastFrame = count; newFrameT = t;
  const result = landmarker.detectForVideo(video, t);
  const ms = performance.now() - t;
  inferMs = inferMs === null ? ms : inferMs + .1 * (ms - inferMs);
  // A 60 fps ci sono 16,7 ms per fotogramma: se il calcolo non ci sta, meglio 30 regolari.
  // Conta solo una lentezza prolungata, non un rallentamento isolato; poi si riprova ogni 30 s.
  slow60 = !resting && inferMs > 16 ? slow60 + 1 : 0;
  if (want60 && !overloaded && slow60 > 90) { overloaded = true; retryAt = t + 30000; }
  else if (overloaded && t > retryAt) { overloaded = false; slow60 = 0; inferMs = null; }
  if (t - prevT < 100) gap = gap === null ? t - prevT : gap + .05 * (t - prevT - gap);
  prevT = t;

  const aspect = video.videoWidth / video.videoHeight;
  const found = result.landmarks.map((lm, i) => ({ lm, side: result.handedness[i][0].categoryName, score: result.handedness[i][0].score, sample: toSample(lm, aspect, t) }));
  const assigned = hands.assign(t, found), first = assigned.main ?? assigned.other;
  if (first) lastHandT = t;
  for (const port of ports.keys()) port.postMessage({ sample: first?.sample ?? null, side: first?.side, landmarks: found.map(h => h.lm) });
  const muted = [...ports.values()].some(Boolean);
  const out = hands.update(t, muted ? { main: null, other: null } : assigned);

  // Senza mano basta un segnale periodico.
  const idle = !out.hand && !out.events.length;
  if (!idle || !wasIdle || t - lastSentT > 500) {
    lastSentT = t;
    send({ type: 'frame', frame: { ...out, muted, inferMs, delegate, fps: gap && 1000 / gap, overloaded, cameraFps: track.getSettings().frameRate, resting, sentAt: Date.now() } });
  }
  wasIdle = idle;
  const slow = !muted && (hands.main.suspended || t - lastHandT > 2000);
  rest(slow, t);
  return Math.max(0, (slow ? (resting && !first ? 2 * IDLE_MS : IDLE_MS) : overloaded ? 30 : want60 ? 12 : 25) - (performance.now() - t));
}

async function loop() {
  let wait;
  try { if (applying) { await applying; applying = null; } wait = step(); } catch (e) { send({ type: 'error', error: 'Riconoscimento interrotto: ' + e.message }); return; }
  if (wait < 1) channel.port2.postMessage(null); else setTimeout(() => channel.port2.postMessage(null), wait);
}
// requestAnimationFrame non scatta in un documento offscreen, e i setTimeout concatenati durano almeno 4 ms:
// passando da un messaggio l'attesa resta quella richiesta, e a 60 fps ogni millisecondo conta.
const channel = new MessageChannel();
channel.port1.onmessage = loop;

try {
  const config = await chrome.runtime.sendMessage({ to: 'bg', type: 'config' });
  configure(config.config); focused = config.focused;
  if (config.suspended) hands.suspend();
  const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: cameraOptions() });
  track = stream.getVideoTracks()[0];
  track.addEventListener('ended', () => send({ type: 'error', error: 'Webcam scollegata o permesso revocato' }));
  video.srcObject = stream;
  await video.play();
  send({ type: 'camera' });
  const created = numHands;
  landmarker = await createLandmarker();
  if (numHands !== created) applying = landmarker.setOptions({ numHands }); // opzione cambiata durante il caricamento
  activeT = newFrameT = performance.now();
  loop();
} catch (e) {
  send({ type: 'error', error: e.name === 'NotAllowedError' ? 'Permesso webcam mancante' : e.name === 'NotFoundError' ? 'Nessuna webcam trovata' : 'Avvio non riuscito: ' + e.message });
}
