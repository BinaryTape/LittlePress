// What runs in the Worker of a `<ThreeScene>`: three.js, the kit and the program's own `draw` function.
//
// The function is a browser script, not QuickJS code. What holds it is the page around it: a sandboxed
// frame (a web view of its own on Android and iOS) with a policy that allows no network, and a display
// that checks every message sent from here and ends the Worker when it stops answering. The names taken
// away below are a second barrier; for storage on Android and iOS, whose page has a real origin, the first.
import * as THREE from 'three';
import * as kit from './three-kit/index.js';
import { view } from './three-kit/view.js';

const post = self.postMessage.bind(self), later = self.setTimeout.bind(self), load = self.importScripts.bind(self), { createObjectURL, revokeObjectURL } = URL;
const makeUrl = createObjectURL.bind(URL), dropUrl = revokeObjectURL.bind(URL);
const NAMES = ['fetch', 'fetchLater', 'XMLHttpRequest', 'WebSocket', 'WebSocketStream', 'WebTransport', 'EventSource', 'importScripts', 'Worker', 'SharedWorker', 'BroadcastChannel',
  'indexedDB', 'caches', 'cookieStore', 'Notification', 'RTCDataChannel', 'postMessage', 'close', 'webkitRequestFileSystem', 'webkitRequestFileSystemSync', 'webkitResolveLocalFileSystemURL'];
for (const name of NAMES) for (let at = self; at; at = Object.getPrototypeOf(at)) try { delete at[name]; } catch (_) { /* stays, and the page's policy still holds */ }
// The policy lets a script come from a blob, which is how this Worker and `draw` got here. Nothing else does.
delete URL.createObjectURL;
// Of what the browser offers here (files, locks, devices, the GPU), a scene keeps what describes the device.
const DEVICE = new Set(['constructor', 'userAgent', 'platform', 'language', 'languages', 'hardwareConcurrency']);
for (let at = Object.getPrototypeOf(self.navigator); at && at !== Object.prototype; at = Object.getPrototypeOf(at)) {
  for (const name of Object.getOwnPropertyNames(at)) if (!DEVICE.has(name)) try { delete at[name]; } catch (_) { /* stays */ }
}

// ---- What the scene says leaves once a frame, the last of each kind -----------------------
// A scene that says something in a loop would otherwise bury the page's thread in messages.
const leaving = new Map(); let scheduled = false;
function leave(kind, message) {
  if (!leaving.has(kind) && leaving.size >= 20) return;
  leaving.set(kind, message); if (scheduled) return; scheduled = true;
  later(() => { scheduled = false; const messages = [...leaving.values()]; leaving.clear(); for (const item of messages) post(item); }, 16);
}

// ---- Errors, in the lines of the program's function --------------------------------------
const told = new Set();
function tell(error) {
  const message = String(error?.message ?? error).slice(0, 400), name = String(error?.name ?? 'Error').slice(0, 40), at = /scene\.js:(\d+)/.exec(String(error?.stack ?? ''));
  const key = `${name}${message}`; if (told.has(key) || told.size >= 8) return; told.add(key);
  post({ type: 'error', message: `${name}: ${message}`, line: at ? Number(at[1]) : null });
}
self.addEventListener('error', event => { event.preventDefault(); tell(event.error ?? event.message); });
self.addEventListener('unhandledrejection', event => { event.preventDefault(); tell(event.reason); });
const warn = console.error.bind(console);
console.error = (...values) => { const error = values.find(value => value instanceof Error); if (error) tell(error); else warn(...values); };

// ---- Frames stop while the program is paused ---------------------------------------------
const nextFrame = self.requestAnimationFrame?.bind(self) ?? (run => setTimeout(() => run(performance.now()), 16)), dropFrame = self.cancelAnimationFrame?.bind(self) ?? clearTimeout.bind(self);
let paused = false, frameId = 0; const held = new Map();
const ask = (id, run) => held.set(id, { run, real: paused ? null : nextFrame(now => { held.delete(id); run(now); }) });
self.requestAnimationFrame = run => { ask(++frameId, run); return frameId; };
self.cancelAnimationFrame = id => { const item = held.get(id); if (!item) return; held.delete(id); if (item.real !== null) dropFrame(item.real); };
function pause(value) {
  if (paused === value) return; paused = value;
  for (const [id, item] of [...held]) { if (item.real !== null) dropFrame(item.real); ask(id, item.run); }
}

// ---- Names a three.js author expects from a page -----------------------------------------
self.window = self;
for (const [name, of] of [['innerWidth', () => view.width], ['innerHeight', () => view.height], ['devicePixelRatio', () => view.ratio]]) Object.defineProperty(self, name, { get: of, configurable: true });
const element = tag => { if (String(tag).toLowerCase() === 'canvas') return new OffscreenCanvas(300, 150); throw new Error(`A scene has no page, so it cannot make <${tag}>. Draw text with stage.label() or createPicture(), and put panels beside the <ThreeScene>.`); };
self.document = { createElement: element, createElementNS: (_, tag) => element(tag), addEventListener() {}, removeEventListener() {} };
Object.assign(self, kit, { THREE });

// ---- What the program and its scene tell each other --------------------------------------
const values = {}, watching = new Set(); let most = 0;
function take(text) {
  let next; try { next = JSON.parse(text); } catch (_) { return; }
  if (!next || typeof next !== 'object' || Array.isArray(next)) next = { value: next };
  for (const key of Object.keys(values)) if (!Object.hasOwn(next, key)) delete values[key];
  Object.assign(values, next);
}
const run = callback => { try { callback(values); } catch (error) { tell(error); } };
/** Runs `callback(values)` now and after every change of the component's `values`. */
const onValues = callback => { if (typeof callback !== 'function') return; watching.add(callback); run(callback); };
/** Runs the component's `onEvent(name, data)`. */
const send = (name, data) => {
  let text; try { text = JSON.stringify(data === undefined ? null : data); } catch (error) { tell(error); return; }
  if (text.length > most) { tell(new Error(`send(${JSON.stringify(String(name).slice(0, 64))}) holds more than ${most} bytes, so it was not delivered.`)); return; }
  leave(`event ${name}`, { type: 'event', name: String(name), data: text });
};

view.onframe = () => post({ type: 'ready', light: view.light });
view.onlook = look => leave('look', { type: 'look', cursor: look.cursor, wheel: look.wheel });

async function start(message) {
  most = message.most; view.canvas = message.canvas; view.still = message.still === true; resize(message); if (message.values) take(message.values);
  view.canvas.addEventListener('webglcontextlost', () => post({ type: 'lost' }));
  // Asked of another canvas, so the function chooses the settings of its own.
  const probe = new OffscreenCanvas(1, 1).getContext('webgl2'); if (!probe) { post({ type: 'lost' }); return; }
  probe.getExtension('WEBGL_lose_context')?.loseContext();
  // Written on the line before the function, so a line number in an error is a line of the function.
  const url = makeUrl(new Blob([`self.__lpDraw = (${message.source}\n);\n//# sourceURL=scene.js`], { type: 'text/javascript' }));
  try { load(url); } catch (error) { tell(error); return; } finally { dropUrl(url); }
  const draw = self.__lpDraw; delete self.__lpDraw;
  // Also by name, for a function that forgot to list one of them.
  Object.assign(self, { values, onValues, send });
  if (typeof draw !== 'function') { tell(new Error('`draw` is not a function.')); return; }
  // A function that takes the canvas draws by itself; otherwise the first stage does.
  let own = false; const given = { view, values, onValues, send, THREE, ...kit, get canvas() { if (!own) { own = true; nextFrame(() => post({ type: 'ready', light: false })); } return view.canvas; } };
  try { await draw(given); } catch (error) { tell(error); }
  // A stage that was made but not started still shows what was added to it.
  if (view.stage) try { view.stage.start(); } catch (error) { tell(error); } else if (!own) tell(new Error('The scene never called createStage().'));
}
function resize({ width, height, ratio, free }) { view.width = width; view.height = height; view.ratio = ratio; view.free = free ?? null; }

self.onmessage = ({ data }) => {
  if (data.type === 'ping') post({ type: 'pong' });
  else if (data.type === 'start') start(data).catch(tell);
  else if (data.type === 'size') resize(data);
  else if (data.type === 'input') { if (!paused) try { view.input(data.event); } catch (error) { tell(error); } }
  else if (data.type === 'values') { take(data.values); for (const callback of watching) run(callback); }
  else if (data.type === 'paused') pause(data.value);
  else if (data.type === 'report') { let report = null; try { report = view.stage?.report() ?? null; } catch (error) { report = { notes: [String(error)] }; } post({ type: 'report', report: JSON.stringify(report) }); }
};
