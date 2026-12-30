// Cursore, eventi DOM e pannelli. In ogni frame agisce sul DOM; l'interfaccia esiste solo nel frame principale.
(() => {
  if (globalThis.__touchLoaded) return;
  globalThis.__touchLoaded = true;

  const send = m => { try { return chrome.runtime.sendMessage({ to: 'bg', ...m }).catch(() => null); } catch { return Promise.resolve(null); } };
  const isTop = window === window.top;

  /* ---------- Azioni sul DOM (tutti i frame) ---------- */

  const INTERACTIVE = 'a[href],button,input,select,textarea,label,summary,[role=button],[role=link],[role=menuitem],[role=tab],[role=checkbox],[role=radio],[role=switch],[role=option],[onclick],[contenteditable=""],[contenteditable=true],[tabindex]:not([tabindex="-1"])';
  const NOT_TEXT = ['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'color', 'file', 'image', 'date', 'time', 'month', 'week', 'datetime-local', 'hidden'];
  let hovered = null, editable = null, drag = null, scrolling = null;
  const noScroll = new WeakSet(); // iframe senza contenuto scorrevole

  function at(x, y) {
    let el = document.elementFromPoint(x, y);
    while (el?.shadowRoot) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    return el;
  }
  const isInteractive = el => !!el && (!!el.closest?.(INTERACTIVE) || getComputedStyle(el).cursor === 'pointer');
  const isFrame = el => el?.tagName === 'IFRAME' || el?.tagName === 'FRAME';

  /** Bersaglio del click: se il punto è vuoto, tollera un piccolo errore di mira, ma tra due bersagli non sceglie a caso. */
  function aim(x, y) {
    const el = at(x, y);
    if (isInteractive(el) || isFrame(el)) return { el, x, y };
    const found = new Map();
    for (const [dx, dy] of [[0, -10], [0, 10], [-10, 0], [10, 0], [-8, -8], [8, -8], [-8, 8], [8, 8]]) {
      const near = at(x + dx, y + dy), target = near?.closest?.(INTERACTIVE);
      if (target && !found.has(target)) found.set(target, { el: near, x: x + dx, y: y + dy, d: nearest(target, x, y)?.d ?? 10 });
    }
    return clearest([...found.values()], MARGIN) ?? { el, x, y };
  }

  function fire(el, type, x, y, extra = {}) {
    const init = { bubbles: !/enter|leave/.test(type), cancelable: true, composed: true, view: window, clientX: x, clientY: y, screenX: x, screenY: y, button: 0, detail: type === 'click' ? 1 : 0, ...extra };
    const event = type.startsWith('pointer') ? new PointerEvent(type, { ...init, pointerId: 1, pointerType: 'mouse', isPrimary: true }) : new MouseEvent(type, init);
    return el.dispatchEvent(event);
  }

  // Chrome non dice quale frameId corrisponda a un elemento <iframe>: si invia al frame un gettone casuale,
  // il suo content script lo rimanda al service worker, che ne conosce il frameId.
  const frameIds = new WeakMap(), tokens = new Map();
  function frameIdOf(frame) {
    let known = frameIds.get(frame);
    if (known) return known;
    known = new Promise(resolve => {
      const token = crypto.randomUUID();
      const done = id => { tokens.delete(token); resolve(id); };
      tokens.set(token, done);
      frame.contentWindow?.postMessage({ touchToken: token }, '*');
      setTimeout(() => { if (tokens.has(token)) { done(null); setTimeout(() => frameIds.delete(frame), 1500); } }, 500);
    });
    frameIds.set(frame, known);
    return known;
  }
  window.addEventListener('message', e => {
    if (typeof e.data?.touchToken === 'string' && e.source === window.parent && !isTop) { e.stopImmediatePropagation(); send({ type: 'hello', token: e.data.touchToken }); }
  }, true);

  async function forward(frame, event) {
    const r = frame.getBoundingClientRect(), x = event.x - r.left - frame.clientLeft, y = event.y - r.top - frame.clientTop;
    const frameId = await frameIdOf(frame);
    return frameId === null ? null : send({ type: 'relay', frameId, event: { ...event, x, y } });
  }

  function move(e) {
    const el = at(e.x, e.y);
    if (isFrame(el)) forward(el, e);
    if (el !== hovered) {
      if (hovered?.isConnected) { fire(hovered, 'pointerout', e.x, e.y); fire(hovered, 'mouseout', e.x, e.y); fire(hovered, 'mouseleave', e.x, e.y); }
      if (el) { fire(el, 'pointerover', e.x, e.y); fire(el, 'mouseover', e.x, e.y); fire(el, 'mouseenter', e.x, e.y); }
      hovered = el;
    }
    if (el) { fire(el, 'pointermove', e.x, e.y); fire(el, 'mousemove', e.x, e.y); }
  }

  function press(el, x, y) {
    fire(el, 'pointerdown', x, y, { buttons: 1 });
    const allowed = fire(el, 'mousedown', x, y, { buttons: 1, detail: 1 });
    if (allowed) {
      const focusable = el.closest('input,textarea,select,button,a[href],[contenteditable=""],[contenteditable=true],[tabindex]');
      if (focusable) focusable.focus({ preventScroll: true }); else document.activeElement?.blur?.();
    }
    return allowed;
  }

  function click(e) {
    const { el, x, y } = aim(e.x, e.y);
    if (!el) return;
    if (isFrame(el)) { forward(el, { ...e, x, y }); return; }
    send({ type: 'clicked', d: e.d, jitter: e.jitter, retry: e.retry, interactive: isInteractive(el) });

    const select = el.closest('select');
    if (select && !select.disabled) { select.focus(); chooseOption(select); return; }
    press(el, x, y);
    fire(el, 'pointerup', x, y); fire(el, 'mouseup', x, y, { detail: 1 });
    // Senza un gesto "fidato" Chrome bloccherebbe le nuove finestre: i link esterni li apre l'estensione.
    const link = el.closest('a[href]');
    const external = ev => { if (link && !ev.defaultPrevented && link.target && !['_self', '_top', '_parent'].includes(link.target)) { ev.preventDefault(); send({ type: 'openUrl', url: link.href }); } };
    window.addEventListener('click', external, { once: true });
    fire(el, 'click', x, y);
    window.removeEventListener('click', external);

    const field = el.closest('label')?.control ?? el;
    const text = field.closest('input,textarea,[contenteditable=""],[contenteditable=true]');
    editable = text && !text.disabled && !text.readOnly && !(text.tagName === 'INPUT' && NOT_TEXT.includes(text.type)) ? text : null;
    ask(editable ? { type: 'keyboard' } : { type: 'blur' });
  }

  function chooseOption(select) {
    pendingSelect = select;
    ask({ type: 'select', options: [...select.options].map((o, i) => ({ i, label: o.label || o.text, disabled: o.disabled })).slice(0, 200) });
  }
  let pendingSelect = null;
  function setOption(index) {
    if (!pendingSelect?.isConnected) return;
    pendingSelect.selectedIndex = index;
    for (const type of ['input', 'change']) pendingSelect.dispatchEvent(new Event(type, { bubbles: true }));
    pendingSelect = null;
  }

  function startDrag(e) {
    const el = at(e.x, e.y);
    if (!el) return;
    if (isFrame(el)) { drag = { frame: el }; forward(el, e); return; }
    drag = { el, x: e.x, y: e.y };
    const range = el.closest('input[type=range]');
    if (range) { drag.range = range; range.focus(); return; }
    const allowed = press(el, e.x, e.y);
    const source = el.closest('[draggable=true]');
    if (source) {
      const dataTransfer = new DataTransfer();
      if (source.dispatchEvent(dragEvent('dragstart', e, dataTransfer))) { drag.source = source; drag.data = dataTransfer; }
    } else if (allowed && getComputedStyle(el).userSelect !== 'none') drag.caret = document.caretRangeFromPoint(e.x, e.y);
  }
  const dragEvent = (type, e, dataTransfer) => new DragEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: e.x, clientY: e.y, dataTransfer });

  function continueDrag(e) {
    if (!drag) return;
    if (drag.frame) { forward(drag.frame, e); return; }
    const el = at(e.x, e.y) ?? document.documentElement;
    if (drag.range) {
      const { range } = drag, r = range.getBoundingClientRect(), min = +(range.min || 0), max = +(range.max || 100);
      range.value = min + Math.min(1, Math.max(0, (e.x - r.left) / r.width)) * (max - min);
      range.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    if (drag.source) {
      if (el !== drag.over) { drag.over?.dispatchEvent(dragEvent('dragleave', e, drag.data)); el.dispatchEvent(dragEvent('dragenter', e, drag.data)); drag.over = el; }
      drag.accepts = !el.dispatchEvent(dragEvent('dragover', e, drag.data));
      return;
    }
    fire(el, 'pointermove', e.x, e.y, { buttons: 1 }); fire(el, 'mousemove', e.x, e.y, { buttons: 1 });
    const caret = drag.caret && document.caretRangeFromPoint(e.x, e.y);
    if (caret) getSelection().setBaseAndExtent(drag.caret.startContainer, drag.caret.startOffset, caret.startContainer, caret.startOffset);
  }

  function endDrag(e, cancelled) {
    if (!drag) return;
    const d = drag, x = e.x ?? d.x, y = e.y ?? d.y;
    drag = null;
    if (d.frame) { forward(d.frame, { ...e, x, y }); return; }
    if (d.range) { d.range.dispatchEvent(new Event('change', { bubbles: true })); return; }
    const el = at(x, y) ?? document.documentElement;
    if (d.source) {
      if (d.accepts && !cancelled) el.dispatchEvent(dragEvent('drop', { x, y }, d.data));
      d.source.dispatchEvent(dragEvent('dragend', { x, y }, d.data));
      return;
    }
    if (cancelled) { fire(d.el, 'pointercancel', x, y); getSelection().removeAllRanges(); }
    else fire(el, 'pointerup', x, y);
    fire(cancelled ? d.el : el, 'mouseup', x, y);
  }

  function scrollTarget(x, y) {
    for (let el = at(x, y); el; el = el.parentElement ?? el.getRootNode().host) {
      if (el === document.body || el === document.documentElement) break;
      if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
    }
    const root = document.scrollingElement;
    return root && root.scrollHeight > window.innerHeight + 1 ? root : null;
  }
  /** La velocità arriva a circa 30 Hz; lo scorrimento segue la frequenza dello schermo. */
  function scroll(e) {
    const under = at(e.x, e.y);
    if (isFrame(under) && !noScroll.has(under)) { forward(under, e).then(ok => { if (ok === false) noScroll.add(under); }); return true; }
    const el = scrollTarget(e.x, e.y);
    if (!el) return false;
    const running = scrolling;
    scrolling = { el, v: e.v, until: performance.now() + 150, last: running?.last ?? performance.now(), rest: running?.rest ?? 0 };
    if (!running) requestAnimationFrame(scrollFrame);
    return true;
  }
  function scrollFrame(now) {
    const s = scrolling;
    if (!s || now > s.until) { scrolling = null; return; }
    const want = s.v * Math.max(0, now - s.last) / 1000 + s.rest, px = Math.trunc(want);
    s.rest = want - px; s.last = now;
    if (px) s.el.scrollBy({ top: px, behavior: 'instant' });
    requestAnimationFrame(scrollFrame);
  }

  function key(k) {
    const el = editable;
    if (!el?.isConnected) return;
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    if (active !== el) el.focus({ preventScroll: true });
    const init = { key: k, bubbles: true, cancelable: true, composed: true, keyCode: { Enter: 13, Backspace: 8 }[k] ?? k.toUpperCase().charCodeAt(0) };
    if (el.dispatchEvent(new KeyboardEvent('keydown', init))) {
      if (k === 'Enter' && el.tagName === 'INPUT') { el.dispatchEvent(new Event('change', { bubbles: true })); el.form?.requestSubmit(); }
      else if (k === 'Backspace') document.execCommand('delete');
      else document.execCommand(k === 'Enter' ? 'insertLineBreak' : 'insertText', false, k);
    }
    el.dispatchEvent(new KeyboardEvent('keyup', init));
  }

  function act(e) {
    switch (e.type) {
      case 'move': return move(e);
      case 'click': return click(e);
      case 'dragstart': return startDrag(e);
      case 'drag': return continueDrag(e);
      case 'drop': return endDrag(e, false);
      case 'cancel': return endDrag(e, true);
      case 'scroll': return scroll(e);
      case 'key': return key(e.key);
      case 'option': return setOption(e.index);
    }
  }

  // Tastiera e liste sono mostrate dal frame principale anche per i campi negli iframe.
  function ask(request) { if (isTop) onAsk(request, 0); else send({ type: 'ask', ask: request }); }

  chrome.runtime.onMessage.addListener((m, _s, reply) => {
    if (m.to === 'token') tokens.get(m.token)?.(m.frameId);
    if (m.to === 'frame') reply(act(m.event) ?? null);
    if (m.to === 'ui' && isTop) { onUi(m); reply(true); }
  });
  if (!isTop) return;

  /* ---------- Interfaccia (solo frame principale) ---------- */

  // Vetro scuro e cursore con doppio bordo: si distinguono su qualsiasi pagina.
  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; font: 600 16px/1.35 system-ui, -apple-system, 'Segoe UI', sans-serif; -webkit-font-smoothing: antialiased; }
    [hidden] { display: none !important; }
    .cursor { position: fixed; left: 0; top: 0; width: 0; height: 0; will-change: transform; --tone: color-mix(in oklab, #ff4f2e calc(var(--close, 0) * 100%), #1f5fff); }
    .cursor::before, .cursor::after { content: ''; position: absolute; border-radius: 50%; }
    .cursor::before { inset: -24px; border: 3.5px solid var(--tone); background: color-mix(in srgb, var(--tone) 12%, transparent); box-shadow: 0 0 0 1.5px #fff, inset 0 0 0 1.5px #fff, 0 2px 14px #14171d59; transform: scale(calc(1 - .55 * var(--close, 0))); }
    .cursor::after { inset: -5px; background: var(--tone); box-shadow: 0 0 0 1.5px #fff; }
    .cursor.over::before { background: color-mix(in srgb, var(--tone) 32%, transparent); }
    .cursor.pinch::before, .cursor.drag::before { background: #ff4f2e; }
    .cursor.drag::before { transform: scale(.75); } .cursor.drag::after { background: #fff; }
    .cursor.unsure { --tone: #6b7280; } .cursor.unsure::before { border-style: dashed; box-shadow: 0 0 0 1.5px #fff; }
    .cursor.ui::before { background: none; } .cursor.ui::after { display: none; }
    .cursor.away { opacity: .4; }
    .panel, .pill, .fab, .toast { background: #1b1e24db; -webkit-backdrop-filter: blur(28px) saturate(1.7); backdrop-filter: blur(28px) saturate(1.7); color: #fff; box-shadow: inset 0 0 0 1px #ffffff2b, 0 12px 40px #14171d4d; pointer-events: auto; }
    .pill { position: fixed; left: 16px; bottom: 16px; display: flex; gap: 9px; align-items: center; padding: 8px 15px 8px 13px; border-radius: 18px; font-size: 14px; pointer-events: none; }
    .typing .pill { bottom: auto; top: 16px; }
    .pill i { width: 9px; height: 9px; border-radius: 50%; background: #ff4539; }
    .pill b { width: 72px; height: 6px; border-radius: 3px; background: linear-gradient(90deg, #fff var(--p), #ffffff40 var(--p)); }
    .fab { position: fixed; right: 10px; top: 50%; width: 64px; height: 64px; margin-top: -32px; padding: 0; border-radius: 22px; text-align: center; font-size: 15px; cursor: pointer; }
    .left .fab { right: auto; left: 10px; }
    .panel { position: fixed; border-radius: 30px; padding: 12px; }
    .side { right: 86px; top: 50%; transform: translateY(-50%); width: 384px; max-width: calc(100vw - 100px); max-height: 92vh; overflow-y: auto; display: grid; gap: 8px; }
    .left .side { right: auto; left: 86px; }
    .side.grid { grid-template-columns: 1fr 1fr; } .side.grid .full { grid-column: 1 / -1; }
    h2 { margin: 10px 10px 8px; font-size: 21px; font-weight: 650; letter-spacing: -.02em; line-height: 1.2; grid-column: 1 / -1; }
    button { border: 0; } button:disabled { opacity: .45; }
    .panel button, .toast button { min-height: 60px; padding: 8px 16px; border-radius: 18px; background: #ffffff1f; color: #fff; cursor: pointer; text-align: left; transition: background .12s; }
    .panel button.main { background: #1f5fff; } .panel button.danger { background: #c4291c; } .panel button.quiet { background: none; box-shadow: inset 0 0 0 1px #ffffff4d; }
    .panel button:hover, .panel button.hot, .toast button:hover, .toast button.hot, .fab:hover, .fab.hot { background: #fff; color: #14171d; }
    .toast { position: fixed; right: 16px; top: 16px; display: grid; grid-template-columns: 1fr 1fr; gap: 8px; padding: 12px; border-radius: 26px; min-width: 260px; max-width: 340px; }
    .toast span { grid-column: 1 / -1; padding: 2px 8px 4px; } .toast small { display: block; font-weight: 400; font-size: 15px; color: #d5dae3; }
    .left .toast { right: auto; left: 16px; }
    .toast button { text-align: center; min-height: 54px; }
    .keys { left: 50%; bottom: 16px; transform: translateX(-50%); width: min(960px, 97vw); display: grid; gap: 7px; }
    .keys.top { bottom: auto; top: 16px; }
    .row { display: flex; gap: 7px; justify-content: center; }
    .row button { flex: 1; max-width: 104px; text-align: center; padding: 0; font-size: 22px; font-weight: 500; min-height: 60px; border-radius: 16px; }
    .row .wide { flex: 2; max-width: none; font-size: 16px; font-weight: 600; } .row .space { flex: 5; max-width: none; font-size: 16px; }
    .field { min-height: 60px; padding: 15px 20px; border-radius: 18px; background: #fff; color: #14171d; font-size: 20px; font-weight: 500; overflow: hidden; white-space: nowrap; }
    .field::after { content: ''; display: inline-block; width: 2.5px; height: 24px; margin-left: 2px; background: #1f5fff; vertical-align: -5px; }
    .field.empty::before { content: 'Cerca o scrivi un indirizzo'; color: #565e6c; float: right; width: calc(100% - 12px); }`;

  const h = (tag, props = {}, ...children) => { const el = Object.assign(document.createElement(tag), props); el.append(...children); return el; };
  let ui = null, pointer = { x: 0, y: 0 }, shown = { x: 0, y: 0 }, frameRequest = 0, lastFrameAt = 0, watchdog = 0, overUi = false;
  let keysFrame = 0, omni = null, layout = 'abc', shift = false, openedAt = 0, reporting = false;

  function build() {
    const host = h('div', { popover: 'manual' });
    host.style.cssText = 'all:initial;position:fixed;inset:0;width:100vw;height:100vh;margin:0;padding:0;border:0;background:none;overflow:visible;pointer-events:none;';
    const root = host.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS);
    root.adoptedStyleSheets = [sheet];
    const cursor = h('div', { className: 'cursor', hidden: true });
    const label = h('span'), bar = h('b', { hidden: true });
    // La pagina di Touch mostra già lo stato, più in grande.
    const pill = h('div', { className: 'pill', hidden: location.href.startsWith(chrome.runtime.getURL('app.html')) }, h('i'), label, bar);
    const fab = h('button', { className: 'fab', ariaLabel: 'Menu di Touch', textContent: 'Menu', onclick: () => ui.panel.childElementCount ? closePanel() : openMenu() });
    const panel = h('div', { className: 'panel side', hidden: true }), keys = h('div', { className: 'panel keys', hidden: true }), toast = h('div', { className: 'toast', hidden: true });
    const wrap = h('div', {}, pill, fab, panel, keys, toast, cursor);
    // I pulsanti non devono togliere il focus al campo in cui si sta scrivendo.
    wrap.addEventListener('mousedown', e => e.preventDefault());
    root.append(wrap);
    ui = { host, root, wrap, cursor, label, bar, pill, fab, panel, keys, toast };
  }

  /** Mantiene l'interfaccia sopra dialoghi modali e contenuti a schermo intero. */
  function mount() {
    if (!ui) build();
    const parent = [...document.querySelectorAll('dialog:modal')].at(-1) ?? document.documentElement;
    if (ui.host.parentNode !== parent) parent.append(ui.host);
    if (!ui.host.matches(':popover-open')) ui.host.showPopover();
  }
  function unmount() {
    clearInterval(watchdog); watchdog = 0;
    if (drag) endDrag({}, true);
    ui?.host.remove(); ui = null; omni = null; reporting = false;
  }

  const button = (text, onclick, className = '') => h('button', { textContent: text, onclick, className });
  function openPanel(title, items, grid = false) {
    openedAt = performance.now();
    ui.panel.className = 'panel side' + (grid ? ' grid' : '');
    ui.panel.replaceChildren(h('h2', { textContent: title }), ...items);
    ui.panel.hidden = false; ui.panel.scrollTop = 0;
  }
  function closePanel() { ui.panel.replaceChildren(); ui.panel.hidden = true; reporting = false; }
  const command = c => () => { closePanel(); send({ type: 'command', command: c }); };

  function openMenu() {
    openPanel('Che cosa vuoi fare?', [
      button('Cerca o scrivi un indirizzo', () => { closePanel(); openOmnibox(); }, 'main full'),
      button('Scheda precedente', command('prevTab')), button('Scheda successiva', command('nextTab')),
      button('Nuova scheda', command('newTab')), button('Chiudi scheda', confirmClose),
      button('Ricarica la pagina', command('reload')), button('Apri la tastiera', () => { closePanel(); if (document.activeElement?.matches('input,textarea,[contenteditable]')) editable = document.activeElement; openKeys(keysFrame); }),
      button('Segnala un errore', openReport, 'full'),
      button('Pausa', () => { closePanel(); send({ type: 'suspend' }); }, 'quiet'),
      button('Disattiva', () => confirm('Disattivare Touch? Per riattivarlo serviranno mouse o tastiera.', 'Disattiva', () => send({ type: 'stop' })), 'quiet'),
    ], true);
  }
  function confirm(question, action, run) {
    openPanel(question, [button('Annulla', closePanel, 'quiet'), button(action, () => {
      if (performance.now() - openedAt < 600) return; // evita la doppia attivazione dello stesso click
      closePanel(); run();
    }, 'danger')]);
  }
  const confirmClose = () => confirm('Chiudere questa scheda?', 'Chiudi scheda', () => send({ type: 'close' }));

  const RESULT = { adopted: 'Grazie, ho imparato', unchanged: 'Grazie, esempio salvato', waiting: 'Salvato. Mi servono altri esempi', rejected: 'Salvato. Per ora non cambio nulla', rolledback: 'Tornato alla configurazione affidabile', counted: 'Segnalazione salvata', off: 'Segnalazione salvata. L’apprendimento è disattivato', nodata: 'Non trovo quel movimento. Prova “Insegna un gesto” nelle impostazioni' };
  async function feedback(m) {
    closePanel();
    ui.toast.hidden = true;
    const outcome = await send({ type: 'feedback', ...m });
    if (!ui) return;
    ui.toast.replaceChildren(h('span', { textContent: RESULT[outcome] ?? 'Segnalazione non riuscita' })); ui.toast.hidden = false;
    ui.toast.dataset.note = '1';
    setTimeout(() => { if (ui) { ui.toast.hidden = true; delete ui.toast.dataset.note; } }, 2200);
  }
  const POSES = { open: 'Mano aperta', three: 'Tre dita', fist: 'Pugno' }, MOTIONS = { left: 'verso sinistra', right: 'verso destra', up: 'verso l’alto', down: 'verso il basso', hold: 'mantenuto' };
  const bindingName = b => `${b.poseName ?? POSES[b.pose]} ${MOTIONS[b.motion]}`;
  async function openReport() {
    const bindings = await send({ type: 'bindings' }) ?? [];
    if (!ui) return;
    openPanel('Che cosa è successo?', [
      button('L’ultimo click era involontario', () => feedback({ kind: 'accidental', pose: 'pinch' })),
      button('Un click non è stato riconosciuto', () => feedback({ kind: 'missed', pose: 'pinch' })),
      ...bindings.map(b => button(`Non riconosciuto: ${bindingName(b)}`, () => feedback({ kind: 'missed', pose: b.pose, motion: b.motion }))),
      button('Annulla', closePanel, 'quiet'),
    ]);
  }
  async function correct(id) {
    reporting = true;
    const bindings = await send({ type: 'bindings' }) ?? [];
    if (!ui) return;
    openPanel('Che cosa volevi fare?', [
      button('Niente, era involontario', () => feedback({ kind: 'accidental', id })),
      ...bindings.map(b => button(bindingName(b), () => feedback({ kind: 'wrong', id, intended: b.command }))),
      button('Annulla', closePanel, 'quiet'),
    ]);
  }
  function showToast(t) {
    if (ui.toast.dataset.note || reporting) return;
    if (!t || !ui.keys.hidden) { ui.toast.hidden = true; return; } // mai sopra la tastiera
    if (!ui.toast.hidden && ui.toast.dataset.id === String(t.id)) return;
    ui.toast.dataset.id = t.id;
    ui.toast.replaceChildren(h('span', { textContent: t.label }, h('small', { textContent: 'Era quello che volevi?' })), h('button', { textContent: 'Sì', onclick: () => feedback({ kind: 'ok', id: t.id }) }), h('button', { textContent: 'No', onclick: () => correct(t.id) }));
    ui.toast.hidden = false;
  }

  /* Tastiera */
  const LAYOUTS = {
    abc: ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'],
    num: ['1234567890', '@#€&-_/:;+', 'àèéìòù!?\'"()'],
  };
  function openKeys(frameId) { keysFrame = frameId; layout = 'abc'; shift = false; drawKeys(); }
  function openOmnibox() { omni = ''; openKeys(0); }
  function closeKeys() { ui.keys.hidden = true; omni = null; }
  function typeKey(k) {
    if (omni !== null) {
      if (k === 'Enter') { const text = omni; closeKeys(); send({ type: 'go', text }); return; }
      omni = k === 'Backspace' ? [...omni].slice(0, -1).join('') : omni + k;
    } else if (keysFrame) send({ type: 'relay', frameId: keysFrame, event: { type: 'key', key: k } });
    else key(k);
    if (k === 'Enter' && editable?.tagName === 'INPUT') { closeKeys(); return; }
    if (shift && k.length === 1) shift = false;
    drawKeys();
  }
  function drawKeys() {
    const rows = LAYOUTS[layout].map(r => h('div', { className: 'row' }, ...[...r].map(c => { const k = shift ? c.toUpperCase() : c; return button(k, () => typeKey(k)); })));
    if (layout === 'abc') rows[2].prepend(button('⇧', () => { shift = !shift; drawKeys(); }, shift ? 'main wide' : 'wide'));
    rows[2].append(button('⌫', () => typeKey('Backspace'), 'wide'));
    rows.push(h('div', { className: 'row' }, button('Chiudi', closeKeys, 'wide quiet'), button(layout === 'abc' ? '123 àè' : 'abc', () => { layout = layout === 'abc' ? 'num' : 'abc'; drawKeys(); }, 'wide'), button(',', () => typeKey(',')), button('spazio', () => typeKey(' '), 'space'), button('.', () => typeKey('.')), button(omni === null ? 'Invio' : 'Vai', () => typeKey('Enter'), 'wide main')));
    if (omni !== null) rows.unshift(h('div', { className: 'field' + (omni ? '' : ' empty'), textContent: omni }));
    // Non copre il campo in cui si scrive.
    const r = omni === null && !keysFrame && editable?.getBoundingClientRect();
    ui.keys.classList.toggle('top', !!r && r.bottom > innerHeight - 380 && r.top > 380);
    ui.keys.replaceChildren(...rows); ui.keys.hidden = false;
  }

  function onAsk(request, frameId) {
    if (!ui) return;
    if (request.type === 'keyboard') { omni = null; openKeys(frameId); }
    if (request.type === 'blur' && omni === null) closeKeys();
    if (request.type === 'select') {
      const answer = i => () => { closePanel(); const event = { type: 'option', index: i }; if (frameId) send({ type: 'relay', frameId, event }); else act(event); };
      openPanel('Scegli un’opzione', [...request.options.map(o => Object.assign(button(o.label, answer(o.i)), { disabled: o.disabled })), button('Annulla', closePanel, 'quiet')]);
    }
  }

  const uiAt = (x, y) => { const el = ui.root.elementFromPoint(x, y); return el && ui.root.contains(el) ? el : null; };

  /* Aggancio: vicino a un pulsante o a un link il cursore ci si posa sopra, e lo lascia solo allontanandosi un po'. */
  const GRAB = 28, LET_GO = 44, TOO_FAST = 900; // px, px, px/s: di passaggio non si aggancia nulla
  const MARGIN = 2; // px: tra più bersagli si aggancia il più vicino solo se lo è di almeno tanto
  const AROUND = [14, 28].flatMap(r => Array.from({ length: 8 }, (_, i) => [Math.cos(i * Math.PI / 4) * r, Math.sin(i * Math.PI / 4) * r]));
  let lock = null, rawBefore = null;

  function snapTarget(x, y) {
    const own = uiAt(x, y);
    if (own) return own.closest('button:not(:disabled)');
    const el = at(x, y)?.closest(INTERACTIVE);
    if (!el || el.disabled) return null;
    const r = el.getBoundingClientRect();
    return r.width > innerWidth / 2 && r.height > 200 ? null : el; // un contenitore, non un pulsante
  }
  /** Punto dell'elemento più vicino a (x, y), un po' all'interno del bordo: quelli piccoli si prendono al centro. */
  function nearest(el, x, y) {
    let best = null;
    for (const r of el.getClientRects()) {
      if (!r.width || !r.height) continue;
      const d = Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));
      const ix = Math.min(12, r.width / 2), iy = Math.min(12, r.height / 2);
      if (!best || d < best.d) best = { el, d, x: Math.min(r.right - ix, Math.max(r.left + ix, x)), y: Math.min(r.bottom - iy, Math.max(r.top + iy, y)) };
    }
    return best;
  }
  /** Il più vicino, se stacca il secondo di almeno `margin` px: altrimenti la scelta sarebbe a caso. */
  function clearest(list, margin) {
    const [first, second] = list.sort((a, b) => a.d - b.d);
    return first && (!second || second.d - first.d >= margin) ? first : null;
  }
  function magnet(x, y, acquire) {
    const here = snapTarget(x, y);
    let best = null;
    if (here) best = nearest(here, x, y);
    else {
      const under = at(x, y);
      if (isFrame(under) || (!uiAt(x, y) && isInteractive(under))) { lock = null; return { x, y }; }
      const near = new Map(); // bersagli a portata
      for (const [dx, dy] of AROUND) {
        const el = snapTarget(x + dx, y + dy), c = el && !near.has(el) && nearest(el, x, y);
        if (c && c.d <= GRAB) near.set(el, c);
      }
      const held = lock?.isConnected ? nearest(lock, x, y) : null;
      if (held && held.d <= LET_GO) near.set(lock, held);
      best = clearest([...near.values()], MARGIN);
      if (!acquire && best?.el !== lock) best = null;
    }
    // Se il punto è coperto da altro, o l'elemento ha una forma insolita, resta la posizione reale.
    if (!best || (here && best.d > 0) || snapTarget(best.x, best.y) !== best.el) { lock = here; return { x, y }; }
    lock = best.el;
    return { x: best.x, y: best.y };
  }

  /** Disegno alla frequenza dello schermo: compensa i circa 30 fps della webcam. */
  function draw() {
    if (!ui) { frameRequest = 0; return; }
    shown.x += (pointer.x - shown.x) * .55; shown.y += (pointer.y - shown.y) * .55;
    ui.cursor.style.transform = `translate3d(${shown.x}px,${shown.y}px,0)`;
    const settled = Math.abs(pointer.x - shown.x) + Math.abs(pointer.y - shown.y) < .2;
    frameRequest = settled ? 0 : requestAnimationFrame(draw);
  }

  const STATUS = { point: 'Cursore', pinch: 'Dita unite', two: 'Scorrimento', three: 'Tre dita', open: 'Mano aperta', fist: 'Pugno' };
  function onFrame(f, toast, left) {
    mount();
    ui.wrap.classList.toggle('left', !!left);
    ui.wrap.classList.toggle('typing', !ui.keys.hidden && !ui.keys.classList.contains('top'));
    const sinceLast = Math.min(100, performance.now() - lastFrameAt) / 1000;
    lastFrameAt = performance.now();
    // Se l'estensione viene spenta o ricaricata, l'interfaccia scompare da sola.
    watchdog ||= setInterval(() => { if (performance.now() - lastFrameAt > 1500) unmount(); }, 500);
    const raw = { x: f.x * (innerWidth - 1), y: f.y * (innerHeight - 1) };
    const pointing = f.hand && !f.suspended && (f.pose === 'point' || f.pose === 'pinch');
    const speed = rawBefore ? Math.hypot(raw.x - rawBefore.x, raw.y - rawBefore.y) / Math.max(sinceLast, .001) : Infinity;
    rawBefore = pointing ? raw : null;
    if (!pointing || f.dragging) lock = null;
    const { x, y } = pointing && !f.dragging ? magnet(raw.x, raw.y, f.pose === 'point' && speed < TOO_FAST) : raw;
    pointer = { x, y };
    frameRequest ||= requestAnimationFrame(draw);

    const hit = pointing ? uiAt(x, y) : null, hot = hit?.closest('button') ?? null;
    ui.hot?.classList.remove('hot'); hot?.classList.add('hot'); ui.hot = hot;
    overUi = !!hit;
    ui.cursor.hidden = !f.hand || f.suspended;
    ui.cursor.className = `cursor${f.dragging ? ' drag' : f.pose === 'pinch' ? ' pinch' : ''}${f.ambiguous ? ' unsure' : ''}${pointing ? '' : ' away'}${hot ? ' ui' : ''}${hot || (pointing && isInteractive(at(x, y))) ? ' over' : ''}`;
    ui.cursor.style.setProperty('--close', f.closeness ?? (f.pose === 'pinch' ? 1 : 0)); // l'anello si stringe con le dita
    ui.label.textContent = f.muted ? 'Calibrazione' : f.suspended ? 'In pausa. Tieni chiuso il pugno per riprendere' : !f.hand ? 'Non vedo la mano' : f.ambiguous ? 'Gesto incerto' : [f.pose, f.other].filter(Boolean).map(p => STATUS[p] ?? 'Gesto personale').join(' e ') || 'Ti vedo';
    ui.bar.hidden = !(f.progress > .1); ui.bar.style.setProperty('--p', `${f.progress * 100}%`);
    if (!f.suspended) showToast(toast);

    if (pointing && f.pose === 'point' && !overUi) act({ type: 'move', x, y });
    for (const e of f.events) {
      let ex = (e.x ?? f.x) * (innerWidth - 1), ey = (e.y ?? f.y) * (innerHeight - 1);
      // Click e trascinamento partono da dove il cursore appariva.
      if (lock && (e.type === 'click' || e.type === 'dragstart')) ({ x: ex, y: ey } = magnet(ex, ey, false));
      if (e.type === 'click') {
        const target = uiAt(ex, ey);
        if (target) target.closest('button:not(:disabled)')?.click(); else act({ ...e, x: ex, y: ey });
      } else if (e.type === 'dragstart') { ui.dragUi = uiAt(ex, ey); if (!ui.dragUi) act({ ...e, x: ex, y: ey }); }
      else if (e.type === 'scroll') {
        const panel = ui.root.elementFromPoint(x, y)?.closest?.('.side');
        if (panel && ui.root.contains(panel)) panel.scrollBy({ top: e.v * sinceLast, behavior: 'instant' }); else act({ ...e, x, y });
      } else if (['drag', 'drop', 'cancel'].includes(e.type) && !ui.dragUi) act({ ...e, x: ex, y: ey });
    }
  }

  function onUi(m) {
    if (m.type === 'frame') onFrame(m.frame, m.toast, m.left);
    if (m.type === 'off') unmount();
    if (m.type === 'history') history.go(m.delta);
    if (m.type === 'ask') onAsk(m.ask, m.frameId);
    if (m.type === 'open') { mount(); ({ menu: openMenu, omnibox: openOmnibox, close: confirmClose })[m.panel]?.(); }
  }
})();
