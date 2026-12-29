import { STAGE_MODULE } from './catalog.js';

// The display's side of `<ThreeScene>`: one Worker per scene that draws on a canvas of this page.
// The program's `draw` function runs there as a browser script, so nothing that comes back is
// trusted: each message is checked here, and a Worker that stops answering is ended.
const NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/, CURSORS = new Set(['', 'pointer', 'grab', 'grabbing', 'crosshair', 'move', 'default']);
const START_MS = 20000, ANSWER_MS = 5000, BEAT_MS = 1000, RESTARTS = 8;
// The Worker sends each kind of message once a frame, about 1000 a second at most.
const MESSAGES = 5000;
const POINTER = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'pointerleave'];

/**
 * @param options.launch The checked launch message; scenes run only when its `canRunSceneScripts` is true.
 * @param options.root The element that holds the program's page.
 * @param options.deliver Called with `(id, name, data)` for a checked event of a scene.
 * @param options.waiting How many messages the program has yet to handle.
 * @param options.unavailable Shows the fixed note in place of a scene.
 */
export function createStages({ launch, limits, root, signal, deliver, waiting, unavailable }) {
  const entries = new Map(); let paused = document.visibilityState === 'hidden', stopped = false, source = null, beat = null, roomTask = null;
  const log = [];
  const record = (id, code, detail) => { if (log.length < 32) log.push({ id, code, ...detail }); };
  const observer = new ResizeObserver(() => measure());

  function moduleUrl() {
    source ??= Promise.resolve().then(() => launch.loadModule(STAGE_MODULE)).then(text => URL.createObjectURL(new Blob([text], { type: 'text/javascript' })));
    return source;
  }
  function add(id, element) { entries.set(id, { id, element, source: null, values: null, label: '', running: null, worker: null, canvas: null, note: null, restarts: 0, pending: new Map(), flush: null, size: '', reports: [] }); }
  function attribute(id, name, value) {
    const entry = entries.get(id);
    if (name === 'source') entry.source = value;
    else if (name === 'values') { if (entry.values === value) return; entry.values = value; entry.worker?.postMessage({ type: 'values', values: value ?? '{}' }); }
    else if (name === 'label') { entry.label = value ?? ''; if (entry.canvas) entry.canvas.setAttribute('aria-label', entry.label || '3D'); }
  }
  /** Brings the Workers in line with the page after a turn. */
  function sync() {
    if (stopped) return;
    for (const [id, entry] of entries) {
      if (!entry.element.isConnected) { end(entry); continue; }
      if (entry.source !== entry.running) begin(id, entry);
    }
    if (entries.size) roomTask ??= requestAnimationFrame(() => { roomTask = null; measure(); });
  }
  function begin(id, entry) {
    end(entry); entry.running = entry.source; if (!entry.source) return;
    if (!launch.canRunSceneScripts) { record(id, 'not_allowed'); fallback(entry); return; }
    if (++entry.restarts > RESTARTS) { record(id, 'restarted_too_often'); fallback(entry); return; }
    const running = entry.source;
    moduleUrl().then(url => {
      if (stopped || entries.get(id) !== entry || entry.running !== running || entry.worker || !entry.element.isConnected) return;
      const canvas = document.createElement('canvas'); canvas.className = 'lp-scene-canvas lp-stage-canvas'; canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', entry.label || '3D');
      if (typeof canvas.transferControlToOffscreen !== 'function') { record(id, 'no_offscreen_canvas'); fallback(entry); return; }
      entry.note?.remove(); entry.note = null; entry.canvas = canvas; entry.element.append(canvas); observer.observe(entry.element);
      const worker = new Worker(url, { name: 'LittlePress scene' }), now = performance.now();
      entry.worker = worker; entry.ready = false; entry.heard = now; entry.limit = START_MS; entry.wheel = true; entry.second = now; entry.messages = 0;
      worker.onmessage = event => { if (entry.worker === worker) receive(id, entry, event.data); };
      worker.onerror = event => { event.preventDefault?.(); if (entry.worker === worker) halt(id, entry, 'worker_failed', { message: String(event.message ?? '').slice(0, 400) }); };
      const surface = canvas.transferControlToOffscreen(), size = sizeOf(entry); entry.size = JSON.stringify(size);
      worker.postMessage({ type: 'start', canvas: surface, source: running, values: entry.values, still: launch.environment?.reducedMotion === true, most: limits.stage_event_bytes, ...size }, [surface]);
      if (paused) worker.postMessage({ type: 'paused', value: true });
      listen(entry, canvas, worker); beat ??= setInterval(check, BEAT_MS);
    }, () => { if (!stopped && entries.get(id) === entry) { record(id, 'module_failed'); fallback(entry); } });
  }
  function end(entry) {
    entry.running = null; if (entry.flush !== null) cancelAnimationFrame(entry.flush); entry.flush = null; entry.pending.clear();
    if (entry.worker) { entry.worker.onmessage = entry.worker.onerror = null; entry.worker.terminate(); entry.worker = null; }
    if (entry.canvas) { observer.unobserve(entry.element); entry.canvas.remove(); entry.canvas = null; }
    if (![...entries.values()].some(item => item.worker)) { clearInterval(beat); beat = null; }
  }
  function fallback(entry) { if (!entry.note) unavailable(entry); }
  function halt(id, entry, code, detail) { const kept = entry.running; record(id, code, detail); end(entry); entry.running = kept; fallback(entry); }

  // ---- Is the scene still answering? -------------------------------------------------------
  function check() {
    if (paused || document.visibilityState === 'hidden') return;
    const now = performance.now();
    for (const [id, entry] of entries) {
      if (!entry.worker) continue;
      if (now - entry.heard > entry.limit) { halt(id, entry, 'timeout'); continue; }
      entry.worker.postMessage({ type: 'ping' });
    }
  }
  function receive(id, entry, message) {
    entry.heard = performance.now();
    if (entry.heard - entry.second > 1000) { entry.second = entry.heard; entry.messages = 0; }
    if (++entry.messages > MESSAGES) { halt(id, entry, 'flooded'); return; }
    if (!message || typeof message !== 'object') return;
    if (message.type === 'ready') { entry.ready = true; entry.limit = ANSWER_MS; entry.element.closest('.lp-board')?.toggleAttribute('data-light', message.light === true); }
    else if (message.type === 'look') {
      if (CURSORS.has(message.cursor)) entry.canvas.style.cursor = message.cursor;
      entry.wheel = message.wheel === true; entry.canvas.style.touchAction = entry.wheel ? 'pan-y' : '';
    } else if (message.type === 'lost') halt(id, entry, 'webgl_lost');
    else if (message.type === 'error') record(id, 'program_error', { message: String(message.message).slice(0, 450), ...(Number.isSafeInteger(message.line) ? { line: message.line } : {}) });
    else if (message.type === 'report') { if (typeof message.report === 'string' && message.report.length < 16384) for (const done of entry.reports.splice(0)) done(message.report); }
    else if (message.type === 'event') {
      if (typeof message.name !== 'string' || !NAME.test(message.name) || typeof message.data !== 'string' || message.data.length > limits.stage_event_bytes) return;
      if (!entry.pending.has(message.name) && entry.pending.size >= 16) return;
      // Of several with one name in a frame the last counts, so a scene cannot flood the program.
      entry.pending.set(message.name, message.data); entry.flush ??= requestAnimationFrame(() => flush(id, entry));
    }
  }
  function flush(id, entry) {
    entry.flush = null; if (stopped || paused) { entry.pending.clear(); return; }
    if (waiting() > 8) { entry.flush = requestAnimationFrame(() => flush(id, entry)); return; }
    for (const [name, text] of entry.pending) { let data; try { data = JSON.parse(text); } catch (_) { continue; } deliver(id, name, data); }
    entry.pending.clear();
  }

  // ---- Input -------------------------------------------------------------------------------
  function listen(entry, canvas, worker) {
    const options = { signal, passive: true }; let moves = new Map(), task = null;
    const post = (event, type = event.type) => {
      const rect = canvas.getBoundingClientRect();
      worker.postMessage({ type: 'input', event: { type, clientX: event.clientX - rect.left, clientY: event.clientY - rect.top, pointerId: event.pointerId ?? 1, pointerType: event.pointerType ?? 'mouse', button: event.button ?? 0, buttons: event.buttons ?? 0, isPrimary: event.isPrimary !== false, ctrlKey: !!event.ctrlKey, metaKey: !!event.metaKey, shiftKey: !!event.shiftKey, altKey: !!event.altKey, deltaX: event.deltaX ?? 0, deltaY: event.deltaY ?? 0, deltaMode: event.deltaMode ?? 0 } });
    };
    const flushMoves = () => { if (task !== null) cancelAnimationFrame(task); task = null; for (const event of moves.values()) post(event); moves = new Map(); };
    for (const type of POINTER) canvas.addEventListener(type, event => {
      if (entry.worker !== worker) return;
      if (type === 'pointermove') { moves.set(event.pointerId, event); task ??= requestAnimationFrame(flushMoves); return; }
      if (type === 'pointerdown') try { canvas.setPointerCapture(event.pointerId); } catch (_) { /* pointer already gone */ }
      flushMoves(); post(event);
    }, options);
    canvas.addEventListener('contextmenu', event => event.preventDefault(), { signal });
    canvas.addEventListener('wheel', event => { if (entry.worker !== worker || !entry.wheel) return; event.preventDefault(); post(event); }, { signal, passive: false });
  }

  // ---- Size, and the part of the view that no panel covers -----------------------------------
  function sizeOf(entry) {
    const rect = entry.element.getBoundingClientRect(), width = Math.max(1, Math.round(rect.width)), height = Math.max(1, Math.round(rect.height));
    return { width, height, ratio: Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(limits.stage_pixels / (width * height))), free: freePart(entry.element, rect) };
  }
  function measure() {
    for (const entry of entries.values()) { if (!entry.worker) continue; const size = sizeOf(entry), text = JSON.stringify(size); if (text === entry.size) continue; entry.size = text; entry.worker.postMessage({ type: 'size', ...size }); }
  }
  /** The boxes of what the program laid over the scene, in the scene's own pixels. */
  function panels(stage, rect) {
    const found = [], area = rect.width * rect.height;
    const visit = node => {
      if (node === stage || found.length >= 14) return;
      if (node.contains(stage)) { for (const child of node.children) visit(child); return; }
      const box = node.getBoundingClientRect(), left = Math.max(0, box.left - rect.left), top = Math.max(0, box.top - rect.top), right = Math.min(rect.width, box.right - rect.left), bottom = Math.min(rect.height, box.bottom - rect.top);
      if (right - left < 4 || bottom - top < 4) return;
      const look = getComputedStyle(node); if (look.visibility === 'hidden' || look.display === 'none' || Number(look.opacity) < 0.05) return;
      const painted = look.backgroundImage !== 'none' || !/^(?:transparent|rgba\(.*, 0\))$/.test(look.backgroundColor) || look.borderTopWidth !== '0px';
      if (node.children.length && (!painted || (right - left) * (bottom - top) > area * 0.8)) { for (const child of node.children) visit(child); return; }
      if ((right - left) * (bottom - top) > area * 0.8 || (right - left) * (bottom - top) < area * 0.004) return;
      // Something in the middle of the view is a message over it, not a panel beside it.
      const near = Math.min(left / rect.width, top / rect.height, 1 - right / rect.width, 1 - bottom / rect.height); if (near > 0.08) return;
      found.push({ left, top, right, bottom });
    };
    visit(root); return found;
  }
  function freePart(stage, rect) {
    const taken = panels(stage, rect); if (!taken.length) return null;
    const xs = [...new Set([0, rect.width, ...taken.flatMap(p => [p.left, p.right])])].sort((a, b) => a - b), ys = [...new Set([0, rect.height, ...taken.flatMap(p => [p.top, p.bottom])])].sort((a, b) => a - b);
    let best = null;
    for (let i = 0; i < xs.length; i++) for (let j = i + 1; j < xs.length; j++) for (let k = 0; k < ys.length; k++) for (let l = k + 1; l < ys.length; l++) {
      const size = (xs[j] - xs[i]) * (ys[l] - ys[k]); if (best && size <= best.size) continue;
      if (taken.some(p => p.left < xs[j] && p.right > xs[i] && p.top < ys[l] && p.bottom > ys[k])) continue;
      best = { size, left: Math.round(xs[i]), top: Math.round(ys[k]), right: Math.round(xs[j]), bottom: Math.round(ys[l]) };
    }
    if (!best || best.right - best.left < rect.width * 0.3 || best.bottom - best.top < rect.height * 0.3) return null;
    const { left, top, right, bottom } = best; return { left, top, right, bottom };
  }

  return {
    log, add, attribute, sync,
    has: id => entries.has(id),
    /** Whether every scene that may run has drawn its first frame or been replaced by the note. */
    get settled() { return [...entries.values()].every(entry => entry.note || entry.ready || !entry.source); },
    remove(id) { const entry = entries.get(id); if (entry) { end(entry); entries.delete(id); } },
    setPaused(value) {
      paused = value; const now = performance.now();
      for (const entry of entries.values()) { entry.heard = now; entry.worker?.postMessage({ type: 'paused', value }); }
    },
    /** What each scene says about its own picture, for tools and tests. */
    report: () => Promise.all([...entries.values()].filter(entry => entry.worker).map(entry => new Promise(resolve => { const timer = setTimeout(() => resolve(null), 3000); entry.reports.push(text => { clearTimeout(timer); resolve(JSON.parse(text)); }); entry.worker.postMessage({ type: 'report' }); }))),
    stop() {
      stopped = true; for (const entry of entries.values()) end(entry); entries.clear(); observer.disconnect(); clearInterval(beat); if (roomTask !== null) cancelAnimationFrame(roomTask);
      source?.then(url => URL.revokeObjectURL(url), () => {});
    },
  };
}
