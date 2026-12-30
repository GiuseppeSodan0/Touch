// Test end-to-end in Chromium. "webcam": catena reale con video simulato; "dom": azioni, schede, menu, apprendimento.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), EXT = process.env.EXT ?? path.join(ROOT, 'extension');
const only = process.argv[2], filter = new RegExp(process.argv[3] ?? '.'), shots = process.env.SHOTS;

function findChromium() {
  if (process.env.CHROMIUM) return process.env.CHROMIUM;
  try { if (fs.existsSync(chromium.executablePath())) return; } catch { /* si cerca in cache */ }
  const base = path.join(os.homedir(), 'Library/Caches/ms-playwright');
  const dir = fs.existsSync(base) && fs.readdirSync(base).filter(d => /^chromium-\d+$/.test(d)).sort().at(-1);
  if (dir) for (const f of fs.readdirSync(path.join(base, dir), { recursive: true })) if (/\.app\/Contents\/MacOS\/[^/]+$/.test(f) && !f.includes('Helper')) return path.join(base, dir, f);
}
async function launch(profile, args, fresh = true) {
  const context = await chromium.launchPersistentContext(profile, { executablePath: findChromium(), headless: false, viewport: { width: 1200, height: 760 },
    args: ['--headless=new', `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', ...args] });
  context.setDefaultTimeout(6000);
  const sw = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const id = sw.url().split('/')[2];
  // Alla prima installazione l'estensione apre la propria pagina: va attesa, altrimenti ruba il primo piano.
  if (fresh) { const welcome = () => context.pages().find(p => p.url().includes('app.html')); await until(welcome, 'pagina di benvenuto'); await welcome().close(); }
  const driver = await context.newPage();
  await driver.goto(`chrome-extension://${id}/start.html`);
  const bg = (type, rest = {}) => driver.evaluate(m => chrome.runtime.sendMessage(m), { to: 'bg', type, ...rest });
  return { context, sw, id, driver, bg };
}
async function until(fn, what, ms = 8000) {
  const end = Date.now() + ms; let last;
  while (Date.now() < end) { try { last = await fn(); if (last) return last; } catch (e) { last = e; } await new Promise(r => setTimeout(r, 50)); }
  throw new Error(`Timeout: ${what} (${last})`);
}
const failures = [];
const suite = name => async (title, fn) => {
  if (!filter.test(title)) return;
  try { await fn(); console.log(`ok     [${name}] ${title}`); } catch (e) { failures.push(title); console.log(`FALLITO [${name}] ${title}\n        ${e.stack.split('\n').slice(0, process.env.VERBOSE ? 30 : 4).join('\n        ')}`); }
};
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'touch-e2e-'));

async function webcam() {
  const check = suite('webcam'), hosts = new Set();
  const proxy = http.createServer((q, r) => { hosts.add(q.url); r.writeHead(502).end(); }).on('connect', (q, s) => { hosts.add(q.url); s.end('HTTP/1.1 502 x\r\n\r\n'); });
  const site = http.createServer((_q, r) => r.setHeader('content-type', 'text/html').end('<title>lunga</title><body style="height:9000px">Pagina lunga'));
  await Promise.all([proxy, site].map(s => new Promise(r => s.listen(0, '127.0.0.1', r))));
  const { context, bg, driver, id } = await launch(tmp(), [`--use-file-for-fake-video-capture=${ROOT}/tests/fixtures/hand.mjpeg`, `--proxy-server=127.0.0.1:${proxy.address().port}`, '--proxy-bypass-list=127.0.0.1']);
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${site.address().port}`);
  await page.bringToFront(); await page.evaluate(() => scrollTo(0, 5000));

  await check('spento per impostazione predefinita', async () => { const s = await bg('status'); assert.equal(s.on, false); });
  await driver.evaluate(() => { window.frames_ = []; chrome.runtime.onMessage.addListener(m => { if (m.type === 'frame') window.frames_.push({ ...m.frame, lag: Date.now() - m.frame.sentAt, at: performance.now() }); }); });
  await bg('start');
  await check('mano rilevata nell’offscreen e cursore nella pagina', async () => {
    await until(async () => (await bg('status')).pose === 'point', 'posa indice', 15000);
    await until(() => page.evaluate(() => !!document.querySelector('div[popover]:popover-open')), 'interfaccia');
  });
  await check('da video reale: cursore in movimento, scroll, sospensione con il pugno', async () => {
    const r = await until(() => driver.evaluate(() => { const f = window.frames_, xs = f.filter(q => q.pose === 'point').map(q => q.x), ev = f.flatMap(q => q.events.map(e => e.type + (e.command ?? '')));
      return Math.max(...xs) - Math.min(...xs) > .2 && ev.includes('scroll') && ev.includes('commandtoggle') && { ev: [...new Set(ev)] }; }), 'eventi', 20000);
    assert.ok(!r.ev.some(e => /click|drag|commandback|commandforward/.test(e)), String(r.ev));
    const y = await page.evaluate(() => scrollY); assert.ok(y < 4990, `la mano sale, la pagina deve salire: ${y}`);
  });
  await check('misure', async () => {
    const m = await driver.evaluate(() => { const f = window.frames_.filter(q => q.hand && !q.suspended), med = l => l.sort((a, b) => a - b)[l.length >> 1]; return { inferenza: f.at(-1).inferMs, delegate: f.at(-1).delegate, messaggio: med(f.map(q => q.lag)), intervallo: med(f.slice(1).map((q, i) => q.at - f[i].at)) }; });
    console.log(`        inferenza media ${m.inferenza.toFixed(1)} ms (${m.delegate}), intervallo mediano ${m.intervallo.toFixed(0)} ms, consegna messaggi ${m.messaggio} ms`);
  });
  await check('la registrazione di MediaPipe verso Google è bloccata', async () => {
    const blocked = await driver.evaluate(async () => {
      const seen = []; document.addEventListener('securitypolicyviolation', e => seen.push(e.blockedURI));
      const { FilesetResolver, HandLandmarker } = await import(chrome.runtime.getURL('vendor/vision_bundle.mjs'));
      const hl = await HandLandmarker.createFromOptions(await FilesetResolver.forVisionTasks(chrome.runtime.getURL('vendor/wasm')), { baseOptions: { modelAssetPath: chrome.runtime.getURL('vendor/hand_landmarker.task'), delegate: 'CPU' }, runningMode: 'IMAGE' });
      hl.detect(new OffscreenCanvas(64, 64)); hl.close(); await new Promise(r => setTimeout(r, 500)); return seen;
    });
    console.log(`        tentativi bloccati dalla CSP: ${JSON.stringify(blocked)}`);
    assert.ok(![...hosts].some(u => /odml|gstatic|mediapipe/.test(u)), [...hosts].join());
    console.log(`        host contattati dal browser: ${[...hosts].join(', ') || 'nessuno'}`);
  });
  await check('disattivazione: webcam rilasciata e interfaccia rimossa', async () => {
    await bg('stop');
    assert.equal(await driver.evaluate(async () => (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length), 0);
    await until(() => page.evaluate(() => !document.querySelector('div[popover]')), 'rimozione interfaccia');
  });
  await context.close(); proxy.close(); site.close();
}

async function calibrazione() {
  const check = suite('calibrazione');
  const { context, bg, id } = await launch(tmp(), [`--use-file-for-fake-video-capture=${ROOT}/tests/fixtures/hand.mjpeg`]);
  await check('calibrazione dalla pagina con video reale: comandi sospesi, dati acquisiti o segnalati', async () => {
    const app = await context.newPage(); await app.goto(`chrome-extension://${id}/app.html`); await app.locator('#calibrate').click();
    await until(async () => (await bg('status')).muted, 'comandi disattivati');
    await app.waitForTimeout(3000); await bg('stalled'); // il motore si riapre a metà: la calibrazione deve proseguire, senza comandi
    const from = Date.now(); await until(async () => { const q = await bg('status'); return q.sentAt > from + 500 && q.muted; }, 'ancora senza comandi', 15000);
    await app.waitForSelector('#calResult p', { timeout: 70000 });
    console.log('        ' + (await app.locator('#calResult p').allTextContents()).join(' '));
    const d = await bg('data'); assert.equal(d.sessions.length, 1); assert.ok(d.examples.length > 0);
    await until(async () => (await bg('status')).muted === false, 'ripresa');
  });
  await context.close();
}

async function dueMani() {
  const check = suite('due mani');
  const site = http.createServer((_q, r) => r.setHeader('content-type', 'text/html').end('<body style="height:9000px">'));
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  const { context, bg, driver, id } = await launch(tmp(), [`--use-file-for-fake-video-capture=${ROOT}/tests/fixtures/two-hands.mjpeg`]);
  const page = await context.newPage(); await page.goto(`http://127.0.0.1:${site.address().port}`); await page.bringToFront(); await page.evaluate(() => scrollTo(0, 5000));
  await driver.evaluate(() => { window.seen = []; chrome.runtime.onMessage.addListener(m => { if (m.type === 'frame') window.seen.push(m.frame); }); });
  const collect = async ms => { await driver.evaluate(() => { window.seen = []; }); await page.waitForTimeout(ms); return driver.evaluate(() => window.seen); };
  const ms = frames => frames.at(-1).inferMs.toFixed(1);
  await bg('start');
  await check('opzione spenta: una sola mano seguita', async () => {
    await until(async () => (await bg('status')).hand, 'mano', 15000);
    const f = await collect(4000); assert.ok(f.every(q => q.hands <= 1 && !q.other)); console.log(`        inferenza con una mano: ${ms(f)} ms, ${(f.length / 4).toFixed(0)} campioni/s`);
  });
  await check('attivata senza riavvio: cursore e scroll insieme da due mani reali', async () => {
    const app = await context.newPage(); await app.goto(`chrome-extension://${id}/app.html#impostazioni`); await app.locator('#twoHands').check(); await app.close(); await page.bringToFront();
    await until(async () => (await bg('status')).hands === 2, 'seconda mano');
    const y = await page.evaluate(() => scrollY), f = await collect(6000);
    console.log(`        inferenza con due mani: ${ms(f)} ms, ${(f.length / 6).toFixed(0)} campioni/s, entrambe visibili nel ${(100 * f.filter(q => q.hands === 2).length / f.length).toFixed(0)}% dei campioni`);
    assert.ok(f.some(q => q.pose === 'point' && q.other === 'two' && q.events.some(e => e.type === 'scroll')));
    const xs = f.filter(q => q.pose === 'point').map(q => q.x); assert.ok(Math.max(...xs) - Math.min(...xs) > .05);
    // Il verso dipende dal punto del video in cui la mano compare: la pagina deve seguire la velocità richiesta.
    const moved = await page.evaluate(() => scrollY) - y, asked = f.flatMap(q => q.events).filter(e => e.type === 'scroll').reduce((sum, e) => sum + e.v, 0) / 30;
    console.log(`        scroll richiesto ${asked.toFixed(0)} px, ottenuto ${moved} px`);
    assert.ok(Math.abs(moved) > 50 && Math.sign(moved) === Math.sign(asked)); assert.ok(!f.some(q => q.events.some(e => /click|command|drag/.test(e.type))));
    if (shots) await page.screenshot({ path: path.join(shots, 'due-mani.png') });
  });
  await check('disattivata: torna a una mano', async () => { await bg('settings', { settings: { twoHands: false } }); await until(async () => (await bg('status')).hands === 1, 'una mano'); assert.ok((await collect(1500)).every(q => q.hands <= 1)); });
  await context.close(); site.close();
}

async function sessanta() {
  const check = suite('60 fps'), dir = tmp(), video = path.join(dir, 'fast.y4m');
  fs.writeFileSync(video, zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'tests/fixtures/fast60.y4m.gz'))));
  const { context, bg, driver, id } = await launch(tmp(), [`--use-file-for-fake-video-capture=${video}`]);
  await driver.evaluate(() => { window.seen = []; chrome.runtime.onMessage.addListener(m => { if (m.type === 'frame') window.seen.push({ ...m.frame, lag: Date.now() - m.frame.sentAt }); }); });
  const rate = async () => { await driver.evaluate(() => { window.seen = []; }); await new Promise(r => setTimeout(r, 4000)); const f = await driver.evaluate(() => window.seen.filter(q => q.hand)), q = f.at(-1); assert.ok(f.length, 'nessuna mano');
    console.log(`        ${(f.length / 4).toFixed(0)} campioni/s, webcam ${q.cameraFps}, inferenza ${q.inferMs.toFixed(1)} ms, sovraccarico: ${q.overloaded}, consegna massima ${Math.max(...f.map(x => x.lag))} ms`); return { n: f.length / 4, last: q }; };
  const app = await context.newPage(); await app.goto(`chrome-extension://${id}/app.html#impostazioni`); await app.bringToFront(); await bg('start');
  await until(async () => (await bg('status')).hand, 'mano', 15000);
  await check('opzione spenta: 30 al secondo', async () => { const r = await rate(); assert.ok(r.n > 25 && r.n < 36, r.n); });
  await check('attivata senza riavvio: verso 60, o ritorno dichiarato a 30 se il computer è carico', async () => {
    await app.locator('#fps60').check(); await new Promise(r => setTimeout(r, 1500));
    const r = await rate(); assert.ok(r.last.overloaded ? r.n > 25 : r.n > 50 && r.n < 66, JSON.stringify(r)); console.log('        ' + await app.locator('#fpsNote').textContent());
    if (process.env.EXPECT60) assert.ok(!r.last.overloaded);
  });
  await check('due mani a 60: oltre 50 al secondo, o ritorno dichiarato a 30', async () => {
    await app.locator('#twoHands').check(); await until(async () => (await bg('status')).hands === 2, 'due mani'); await new Promise(r => setTimeout(r, 2500));
    const r = await rate(); assert.equal(r.last.hands, 2); assert.ok(r.last.overloaded ? r.n > 25 : r.n > 50, JSON.stringify(r)); if (process.env.EXPECT60) assert.ok(!r.last.overloaded);
    await app.locator('#twoHands').uncheck();
  });
  await check('disattivata: torna a 30', async () => { await app.locator('#fps60').uncheck(); await new Promise(r => setTimeout(r, 1500)); const r = await rate(); assert.ok(r.n < 36, r.n); });
  await context.close();
}

async function riposo() {
  const check = suite('riposo');
  const { context, bg, driver } = await launch(tmp(), [`--use-file-for-fake-video-capture=${ROOT}/tests/fixtures/rest.mjpeg`]); // 9 s senza mano, 5 s con la mano
  await driver.evaluate(() => { window.seen = []; chrome.runtime.onMessage.addListener(m => { if (m.to === 'bg' && m.type === 'frame') window.seen.push({ at: performance.now(), hand: m.frame.hand, resting: m.frame.resting, cam: m.frame.cameraFps }); }); });
  await driver.bringToFront(); await bg('start');
  await check('senza mano la webcam rallenta, con la mano torna subito veloce', async () => {
    await until(async () => { const s = await bg('status'); return s.resting && s.cameraFps <= 10; }, 'webcam lenta', 20000);
    await until(async () => { const s = await bg('status'); return s.hand && !s.resting && s.cameraFps === 30; }, 'webcam veloce', 15000); await new Promise(r => setTimeout(r, 2500));
    const r = await driver.evaluate(() => { const f = window.seen, i = f.findLastIndex(q => q.resting) + 1, h = f.slice(i).filter(q => q.hand), first = h[0].at;
      const steady = h.findIndex((q, k) => k > 3 && h[k].at - h[k - 4].at < 190); return { wake: h[steady - 4]?.at - first, gap: Math.max(...h.slice(1, 20).map((q, k) => q.at - h[k].at)), rate: h.filter(q => q.at > first + 1000 && q.at < first + 2000).length }; });
    console.log(`        risveglio: a regime dopo ${r.wake.toFixed(0)} ms dal primo rilevamento, buco massimo ${r.gap.toFixed(0)} ms, poi ${r.rate} campioni/s`);
    assert.ok(r.gap < 250, `buco ${r.gap}`); assert.ok(r.rate >= 25 && r.rate <= 35, `${r.rate}/s`);
  });
  await check('video bloccato: il motore si riapre e resta in pausa se lo era', async () => {
    const engine = () => driver.evaluate(async () => (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).map(c => c.documentId).join());
    await driver.evaluate(() => chrome.runtime.sendMessage({ to: 'off', type: 'suspend' })); await until(async () => (await bg('status')).suspended, 'pausa');
    const before = await engine(); await bg('stalled');
    await until(async () => { const id = await engine(); return id && id !== before; }, 'motore nuovo');
    const from = Date.now(); await until(async () => (await bg('status')).sentAt > from, 'nuovi fotogrammi', 15000);
    const s = await bg('status'); assert.equal(s.on, true); assert.equal(s.suspended, true);
  });
  await context.close();
}

async function serve() {
  const check = suite('codice');
  const server = http.createServer((q, r) => r.setHeader('content-type', 'text/html').end(q.url === '/f' ? 'f' : '<button>x</button><iframe src="/f"></iframe>'));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const { context, bg, id } = await launch(tmp(), []), url = `http://127.0.0.1:${server.address().port}/`;
  const open = async () => { const p = await context.newPage(); await p.goto(url); return p; };
  const loaded = async p => { const cdp = await context.newCDPSession(p), worlds = []; cdp.on('Runtime.executionContextCreated', e => worlds.push(e.context)); await cdp.send('Runtime.enable'); let n = 0;
    for (const w of worlds.filter(w => w.origin.includes(id))) if ((await cdp.send('Runtime.evaluate', { contextId: w.id, expression: '!!globalThis.__touchLoaded' })).result.value) n++; await cdp.detach(); return n; };
  await check('spento: nessun codice nelle pagine; attivo: solo dove serve; spento di nuovo: nessuno', async () => {
    const a = await open(), b = await open(); await b.waitForTimeout(400); assert.deepEqual([await loaded(a), await loaded(b)], [0, 0]);
    await b.bringToFront(); await bg('start'); await until(async () => await loaded(b) === 2, 'pagina attiva e suo riquadro'); assert.equal(await loaded(a), 0);
    await a.bringToFront(); await until(async () => await loaded(a) === 2, 'scheda portata in primo piano');
    await a.reload(); await until(async () => await loaded(a) === 2, 'pagina ricaricata');
    await bg('stop'); await a.reload(); await a.waitForTimeout(400); assert.equal(await loaded(a), 0);
    await bg('start'); await until(async () => await loaded(a) === 2, 'seconda attivazione');
  });
  await context.close(); server.close();
}

async function insegna() {
  const check = suite('insegna');
  const { context, bg, id } = await launch(tmp(), [`--use-file-for-fake-video-capture=${ROOT}/tests/fixtures/thumb.mjpeg`]);
  await check('nuovo gesto da immagini reali: prima rifiutato, poi insegnato, provato, salvato ed eseguito', async () => {
    const app = await context.newPage(); app.on('pageerror', e => console.log('        errore pagina: ' + e.message));
    await app.goto(`chrome-extension://${id}/app.html#gesti`); await app.bringToFront(); await app.locator('#power').click();
    await until(async () => (await bg('status')).ambiguous, 'gesto incerto prima dell’insegnamento', 15000);
    await app.locator('#tCommand').selectOption('newTab'); await app.locator('#tName').fill('Pollice su'); await app.locator('#teach').click();
    const next = async text => { await app.locator('#guideText', { hasText: text }).waitFor({ timeout: 40000 }); console.log('        ' + await app.locator('#guideText').textContent()); };
    await next('ripetizioni acquisite'); await app.locator('#guideActions button').first().click();
    await next('Salvare?'); assert.match(await app.locator('#guideText').textContent(), /^Riconosciuto [1-9]/);
    const opened = context.waitForEvent('page', { timeout: 10000 });
    await app.locator('#guideActions button').first().click(); await next('Gesto salvato');
    assert.match((await opened).url(), /start\.html/);
    const d = await bg('data'); assert.equal(Object.values(d.poses)[0], 'Pollice su'); assert.ok(d.bindings.some(b => b.command === 'newTab'));
  });
  await context.close();
}

const PAGES = {
  '/': `<title>uno</title><style>body{margin:0;font:16px sans-serif}.a{position:absolute}</style><body style="height:4000px">
    <a class=a style="left:20px;top:20px" href="/due" id=link>vai a due</a><a class=a style="left:20px;top:60px" href="/tre" target=_blank id=blank>nuova</a>
    <button class=a style="left:200px;top:20px" id=btn onclick="this.dataset.n=(+this.dataset.n||0)+1">b</button>
    <form class=a style="left:20px;top:110px" action="/due"><input id=text name=q><input type=password id=pw></form>
    <select class=a style="left:20px;top:160px" id=sel onchange="this.dataset.c=this.value"><option>uno<option>due<option>tre</select>
    <input class=a style="left:200px;top:160px;width:200px" type=range id=range><input class=a type=checkbox id=chk style="left:450px;top:160px">
    <div class=a id=ed contenteditable style="left:20px;top:210px;width:200px;height:30px;border:1px solid"></div>
    <div class=a id=src draggable=true style="left:20px;top:270px;width:60px;height:60px;background:#9cf">trascina</div><div class=a id=dst style="left:300px;top:270px;width:80px;height:80px;background:#fc9">qui</div>
    <p class=a id=par style="left:20px;top:340px;margin:0">testo da selezionare nella pagina</p>
    <iframe class=a style="left:600px;top:20px;width:300px;height:200px" id=fr></iframe>
    <div class=a id=box style="left:600px;top:260px;width:200px;height:100px;overflow:auto"><div style="height:900px">x</div></div>
    <button class=a style="left:20px;top:400px" id=dlg onclick="d.showModal()">dialogo</button><dialog id=d><button id=ok onclick="d.close();window.closed_=1">ok</button></dialog>
    <script>fr.src='http://localhost:'+location.port+'/frame';src.ondragstart=e=>e.dataTransfer.setData('text','ciao');dst.ondragover=e=>e.preventDefault();dst.ondrop=e=>dst.dataset.got=e.dataTransfer.getData('text')</script>`,
  '/due': '<title>due</title><h1>due</h1><a id=link href="/tre">tre</a>', '/tre': '<title>tre</title><h1>tre</h1>',
  '/frame': '<body style="margin:0;height:2000px"><button id=fb style="width:80px;height:40px" onclick="this.dataset.n=1">f</button><br><input id=fi><br><select id=fs><option>a<option>b</select>',
};
async function dom() {
  const check = suite('dom');
  const server = http.createServer((q, r) => { const body = PAGES[q.url.split('?')[0]]; r.writeHead(body ? 200 : 404, { 'content-type': 'text/html', 'content-security-policy': "require-trusted-types-for 'script'; style-src 'unsafe-inline'" }).end('<!doctype html>' + (body ?? '')); });
  await new Promise(r => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`, profile = tmp();
  let env = await launch(profile, ['--host-resolver-rules=MAP * 127.0.0.1:9, EXCLUDE 127.0.0.1, EXCLUDE localhost']);
  let { context, bg, driver, id } = env;
  let page = await context.newPage();
  const open = async (url = '/') => { await page.goto(base + url); await page.bringToFront(); };
  await open(); await bg('start');
  await until(async () => (await bg('status')).hand === false, 'avvio motore', 15000);

  // Invia fotogrammi come farebbe il motore dei gesti; coordinate in pixel.
  const size = () => page.evaluate(() => [innerWidth - 1, innerHeight - 1]);
  const frame = async (x, y, events = [], extra = {}) => { const [w, hgt] = await size(); const n = e => 'x' in e ? { ...e, x: e.x / w, y: e.y / hgt } : e;
    await bg('frame', { frame: { hand: true, x: x / w, y: y / hgt, pose: 'point', conf: .9, ambiguous: false, suspended: false, progress: 0, dragging: false, events: events.map(n), ...extra } }); };
  const clickAt = async (x, y) => { await frame(x, y); await frame(x, y, [{ type: 'click', x, y, d: .15, jitter: .002, ms: 150 }]); await page.waitForTimeout(80).catch(() => {}); };
  const center = async (sel, root = page) => { const b = await root.locator(sel).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  const click = async (sel, root) => clickAt(...await center(sel, root));
  const drag = async (a, b) => { await frame(...a, [{ type: 'dragstart', x: a[0], y: a[1] }]); for (let k = 1; k <= 5; k++) { const x = a[0] + (b[0] - a[0]) * k / 5, y = a[1] + (b[1] - a[1]) * k / 5; await frame(x, y, [{ type: 'drag', x, y }], { pose: 'pinch', dragging: true }); } await frame(...b, [{ type: 'drop', x: b[0], y: b[1] }]); await page.waitForTimeout(80); };
  let nextId = 100;
  const command = (c, extra = {}) => frame(600, 500, [{ type: 'command', id: nextId++, command: c, ms: 300, conf: .9, sinceLast: null, ...extra }]);
  // L'interfaccia è in uno shadow DOM chiuso: si legge tramite il protocollo di debug.
  const uiButton = async (text, p = page) => {
    const cdp = await context.newCDPSession(p), { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    let found; const textOf = n => n.nodeType === 3 ? n.nodeValue : (n.children ?? []).map(textOf).join('');
    const walk = (n, ours) => { if (ours && n.nodeName === 'BUTTON' && textOf(n) === text) found ??= n; for (const c of n.children ?? []) walk(c, ours); for (const c of n.shadowRoots ?? []) walk(c, c.shadowRootType === 'closed'); };
    walk(root, false);
    try { if (!found) return null; const { model } = await cdp.send('DOM.getBoxModel', { backendNodeId: found.backendNodeId }); const c = model.content; return [(c[0] + c[4]) / 2, (c[1] + c[5]) / 2]; } catch { return null; } finally { await cdp.detach(); }
  };
  const press = async text => clickAt(...await until(() => uiButton(text), `pulsante ${text}`));
  const type = async text => { for (const c of text) await press(c === ' ' ? 'spazio' : c); };
  const activeUrl = () => driver.evaluate(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.url);
  const shot = async name => { if (shots) await page.screenshot({ path: path.join(shots, name + '.png') }); };

  await check('pulsante, checkbox, tolleranza di mira', async () => {
    await click('#btn'); assert.equal(await page.locator('#btn').getAttribute('data-n'), '1');
    await click('#chk'); assert.ok(await page.locator('#chk').isChecked());
    const b = await page.locator('#btn').boundingBox(); await clickAt(b.x + b.width / 2, b.y + b.height + 7);
    assert.equal(await page.locator('#btn').getAttribute('data-n'), '2');
  });
  await check('aggancio: vicino prende il pulsante, da lontano o di passaggio no', async () => {
    const n = async () => +(await page.locator('#btn').getAttribute('data-n') ?? 0), b = await page.locator('#btn').boundingBox(), y = b.y + b.height / 2, right = b.x + b.width;
    // Il motore vero, che nel video non vede mani, non deve inserirsi tra i movimenti simulati.
    const engine = focused => driver.evaluate(focused => chrome.runtime.sendMessage({ to: 'off', type: 'focus', focused }).catch(() => {}), focused);
    await engine(false); await page.waitForTimeout(200);
    try {
    const slowTo = async (x, yy) => { for (let k = 6; k >= 0; k--) { await frame(x + k * 4, yy); await page.waitForTimeout(30); } };
    const at = (x, yy) => frame(x, yy, [{ type: 'click', x, y: yy, d: .15, jitter: null, ms: 150 }], { pose: 'pinch' });
    let was = await n(); await slowTo(right + 20, y); await at(right + 20, y); await until(async () => await n() === was + 1, 'click agganciato');
    was = await n(); for (const d of [28, 34, 40]) { await frame(right + d, y); await page.waitForTimeout(30); } await at(right + 40, y); await until(async () => await n() === was + 1, 'presa mantenuta');
    was = await n(); await slowTo(right + 60, y); await at(right + 60, y); await page.waitForTimeout(150); assert.equal(await n(), was, 'troppo lontano');
    await frame(900, 600); await frame(right + 20, y); await at(right + 20, y); await page.waitForTimeout(150); assert.equal(await n(), was, 'di passaggio');
    // Tra due bersagli vicini: a metà nessuno dei due, appena più vicino a uno prende quello.
    const tight = await page.evaluate(() => { const box = document.createElement('div'); box.id = 'tight'; box.style.cssText = 'position:fixed;left:700px;top:300px;z-index:9;background:#fff;padding:40px'; for (const [text, gap] of [['su', 14], ['giù', 0]]) { const b = document.createElement('button'); b.textContent = text; b.style.cssText = `display:block;width:90px;height:24px;margin:0 0 ${gap}px`; box.append(b); }
      window.tight = []; box.onclick = e => e.target.tagName === 'BUTTON' && window.tight.push(e.target.textContent); document.body.append(box); const r = box.children[0].getBoundingClientRect(); return { x: r.x + 45, bottom: r.bottom }; });
    const hits = () => page.evaluate(() => window.tight.join());
    await frame(900, 700); await slowTo(tight.x, tight.bottom + 7); await at(tight.x, tight.bottom + 7); await page.waitForTimeout(150); assert.equal(await hits(), '', 'a metà');
    await slowTo(tight.x, tight.bottom + 5); await at(tight.x, tight.bottom + 5); await until(async () => await hits() === 'su', 'il più vicino');
    await page.evaluate(() => document.querySelector('#tight').remove());
    } finally { await engine(true); }
  });
  await check('scrittura con tastiera virtuale in input e contenteditable', async () => {
    await click('#text'); await type('ciao '); await press('⇧'); await type('A'); await press('⌫'); await type('b');
    await shot('tastiera');
    assert.equal(await page.locator('#text').inputValue(), 'ciao b');
    await click('#ed'); await type('ok'); assert.equal((await page.locator('#ed').textContent()), 'ok');
  });
  await check('menu a tendina con elenco proprio', async () => { await click('#sel'); await shot('elenco'); await press('tre'); assert.equal(await page.locator('#sel').inputValue(), 'tre'); assert.equal(await page.locator('#sel').getAttribute('data-c'), 'tre'); });
  await check('trascinamento: cursore a scorrimento, drag and drop, selezione', async () => {
    const r = await page.locator('#range').boundingBox(); await drag([r.x + 100, r.y + 8], [r.x + 198, r.y + 8]); assert.ok(+(await page.locator('#range').inputValue()) > 90);
    await drag(await center('#src'), await center('#dst')); assert.equal(await page.locator('#dst').getAttribute('data-got'), 'ciao');
    const p = await page.locator('#par').boundingBox(); await drag([p.x + 2, p.y + 9], [p.x + 90, p.y + 9]); assert.ok((await page.evaluate(() => getSelection().toString())).startsWith('testo da'));
  });
  await check('iframe di altra origine: click, scrittura, elenco, scroll', async () => {
    const f = page.frameLocator('#fr');
    await click('#fb', f); await until(async () => await f.locator('#fb').getAttribute('data-n') === '1', 'click iframe');
    await click('#fi', f); await type('si'); await until(async () => await f.locator('#fi').inputValue() === 'si', 'testo iframe');
    await click('#fs', f); await press('b'); await until(async () => await f.locator('#fs').inputValue() === 'b', 'elenco iframe');
    for (let i = 0; i < 8; i++) { await frame(750, 180, [{ type: 'scroll', v: 900 }], { pose: 'two' }); await page.waitForTimeout(33); }
    await until(() => f.locator('body').evaluate(() => scrollY > 40), 'scroll iframe');
  });
  await check('scroll della pagina e di un riquadro interno', async () => {
    for (let i = 0; i < 8; i++) { await frame(700, 300, [{ type: 'scroll', v: 900 }], { pose: 'two' }); await page.waitForTimeout(33); }
    assert.ok(await page.locator('#box').evaluate(e => e.scrollTop) > 40); assert.equal(await page.evaluate(() => scrollY), 0);
    for (let i = 0; i < 8; i++) { await frame(400, 600, [{ type: 'scroll', v: 900 }], { pose: 'two' }); await page.waitForTimeout(33); }
    assert.ok(await page.evaluate(() => scrollY) > 40); await page.waitForTimeout(250); await page.evaluate(() => scrollTo(0, 0));
  });
  await check('dialogo modale: contenuto e menu restano utilizzabili', async () => {
    await click('#dlg'); await click('#ok'); assert.equal(await page.evaluate(() => window.closed_), 1);
    await click('#dlg'); await frame(500, 500); await press('Menu'); assert.ok(await uiButton('Nuova scheda')); await shot('menu'); await press('Menu'); await click('#ok');
  });
  await check('link, indietro e avanti di una sola pagina alla volta', async () => {
    await click('#link'); await page.waitForURL('**/due'); await click('#link'); await page.waitForURL('**/tre');
    await command('back'); await page.waitForURL('**/due'); await command('back'); await page.waitForURL(base + '/');
    await command('forward'); await page.waitForURL('**/due'); await open();
  });
  await check('link esterno in nuova scheda, cambio e chiusura con conferma', async () => {
    const wait = context.waitForEvent('page'); await click('#blank'); const other = await wait;
    await until(async () => (await activeUrl())?.endsWith('/tre'), 'nuova scheda attiva');
    const first = page; page = other; await page.waitForLoadState();
    await command('prevTab'); await until(async () => (await activeUrl()) === base + '/', 'scheda precedente');
    await command('nextTab'); await until(async () => (await activeUrl())?.endsWith('/tre'), 'scheda successiva');
    await command('closeTab'); await until(() => uiButton('Chiudi scheda'), 'conferma'); assert.ok(!page.isClosed());
    await page.waitForTimeout(650); await press('Chiudi scheda').catch(() => {}); await until(() => page.isClosed(), 'chiusura');
    page = first; await page.bringToFront();
  });
  await check('ricerca e URL dal menu, senza mouse né tastiera', async () => {
    await frame(500, 500); await press('Menu'); await press('Cerca o scrivi un indirizzo'); await type('gatti'); await shot('ricerca'); 
    const nav = page.waitForRequest(r => r.isNavigationRequest() && /gatti/.test(r.url()), { timeout: 6000 }); await press('Vai');
    console.log(`        ricerca inviata a ${new URL((await nav).url()).host}`);
    await open(); await frame(500, 500); await press('Menu'); await press('Cerca o scrivi un indirizzo'); await type('esempio.it');
    const nav2 = page.waitForRequest(r => r.isNavigationRequest() && r.url() === 'https://esempio.it/', { timeout: 6000 }); await press('Vai'); await nav2; await open();
  });
  await check('nuova scheda interna: il cursore funziona anche lì', async () => {
    const wait = context.waitForEvent('page'); await command('newTab'); const first = page; page = await wait; await page.waitForLoadState();
    await until(async () => (await activeUrl())?.includes('start.html'), 'pagina iniziale'); await click('#text'); await type('ab');
    assert.equal(await page.locator('#text').inputValue(), 'ab'); await shot('inizio'); await page.close(); page = first; await page.bringToFront();
  });
  await check('pagina di Chrome: stato segnalato, nessun errore', async () => {
    await page.goto('chrome://version'); await frame(100, 100); await until(async () => (await bg('status')).blocked, 'pagina bloccata'); await open(); await frame(100, 100); await until(async () => (await bg('status')).blocked === false, 'pagina sbloccata');
  });
  await check('conferme e correzioni dalla pagina; dati persistenti', async () => {
    await click('#btn');
    await frame(500, 500); await press('Menu'); await press('Segnala un errore'); await press('L’ultimo click era involontario');
    await until(async () => (await bg('data')).examples.some(e => e.kind === 'pinch' && !e.ok && e.d === .15), 'esempio');
    await command('nextTab'); await page.bringToFront(); await frame(500, 500); await page.waitForTimeout(shots ? 2500 : 0); await frame(500, 500); await shot('conferma'); await press('Sì'); await until(async () => (await bg('data')).stats.confirmed === 1, 'conferma');
  });
  await check('gesti ripetuti: tentativi mancati adattano le soglie, una contestazione li annulla', async () => {
    await open(); await bg('forget'); const params = async () => (await bg('data')).current.params, [x, y] = await center('#btn');
    const retryClick = async () => { await frame(x, y); await frame(x, y, [{ type: 'click', x, y, d: .15, jitter: null, ms: 150, retry: { d: .36 } }]); };
    await retryClick(); await retryClick(); await page.waitForTimeout(200); assert.equal((await params()).pinchOn, .28);
    await retryClick(); await until(async () => (await params()).pinchOn > .28, 'soglia del pinch');
    await frame(500, 500); await press('Menu'); await press('Segnala un errore'); await press('L’ultimo click era involontario'); await until(async () => (await params()).pinchOn === .28, 'annullamento');
    // I comandi diventano esempi solo dopo 8 secondi senza ripensamenti; quelli annullati mai.
    for (let i = 0; i < 3; i++) await command('menu', { retry: { amp: .8 }, pose: 'open', motion: 'left' });
    await command('nextTab', { retry: { amp: .8 } }); await command('prevTab', { retry: { amp: .8 } });
    const swipes = async () => (await bg('data')).examples.filter(e => e.kind === 'swipe').length;
    await page.waitForTimeout(3000); assert.equal(await swipes(), 0);
    await until(async () => (await params()).swipeDist < 1.1, 'soglia dello swipe', 9000); assert.equal(await swipes(), 3); await open();
  });
  await check('i messaggi riservati non sono accettati dalle pagine web', async () => {
    const cdp = await context.newCDPSession(page), worlds = []; cdp.on('Runtime.executionContextCreated', e => worlds.push(e.context)); await cdp.send('Runtime.enable');
    const w = worlds.find(c => c.origin.includes(id)); assert.ok(w);
    const ask = async t => (await cdp.send('Runtime.evaluate', { contextId: w.id, awaitPromise: true, returnByValue: true, expression: `Promise.race([chrome.runtime.sendMessage({to:'bg',type:'${t}'}),new Promise(r=>setTimeout(r,500,'nessuna risposta'))]).catch(()=>'nessuna risposta')` })).result.value;
    for (const t of ['data', 'forget', 'start', 'config', 'settings']) assert.ok([undefined, null, 'nessuna risposta'].includes(await ask(t)), t);
    assert.ok((await bg('data')).examples.length > 0);
  });
  await check('persistenza dopo il riavvio del browser, sistema spento', async () => {
    await bg('settings', { settings: { sensitivity: 1.3 } }); const before = await bg('data');
    await context.close(); env = await launch(profile, [], false); ({ context, bg, driver, id } = env);
    const after = await bg('data'); assert.equal(after.settings.sensitivity, 1.3); assert.deepEqual(after.examples, before.examples); assert.equal((await bg('status')).on, false);
  });
  await check('pagina impostazioni e popup: nessun errore, cancellazione dei dati', async () => {
    const errors = []; await bg('settings', { settings: { sensitivity: 1.3 } });
    for (const [name, w] of [['app', 1280], ['popup', 340]]) {
      const p = await context.newPage(); p.on('pageerror', e => errors.push(name + e.message)); p.on('console', m => m.type() === 'error' && errors.push(name + ': ' + m.text()));
      await p.setViewportSize({ width: w, height: 760 }); await p.goto(`chrome-extension://${id}/${name}.html#apprendimento`); await p.waitForTimeout(400);
      if (shots) await p.screenshot({ path: path.join(shots, name + '.png'), fullPage: true });
      if (name === 'app') { await p.locator('#forget').click(); await p.locator('#forget').click(); await until(async () => (await bg('data')).examples.length === 0, 'cancellazione'); assert.equal((await bg('data')).settings.sensitivity, 1.3); }
    }
    assert.equal(errors.join('\n'), '');
  });
  await context.close(); server.close();
}

const jobs = { webcam, dom, calibrazione, insegna, 'due mani': dueMani, '60 fps': sessanta, riposo, codice: serve };
await Promise.all(Object.entries(jobs).filter(([n]) => !only || n === only).map(([n, f]) => f().catch(e => { failures.push(n); console.log(`FALLITO [${n}] interrotto: ${e.stack}`); })));
console.log(failures.length ? `\n${failures.length} falliti` : '\nTutto superato');
process.exit(failures.length ? 1 : 0);
