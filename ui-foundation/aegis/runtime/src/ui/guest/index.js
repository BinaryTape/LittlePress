// Entry of the fixed code evaluated inside QuickJS before a program. It gives the program
// the names it expects from a React page and turns everything it does into checked
// operations. The realm has no page, network or storage: this file only records.
import * as preact from 'preact';
import * as hooks from 'preact/hooks';
import { UI_LIMITS } from '../catalog.js';
import { ops, nodes, root, document as fakeDocument, FakeElement } from './dom.js';
import { Path2D, flushCanvases } from './canvas.js';
import { clock, advance, wants } from './clock.js';
import * as components from './components.js';
import * as scene from './scene.js';
import * as route from './route.js';
import { keepApart } from './solid.js';

const { h, Fragment, render, options } = preact;
const emit = globalThis.__lpEmit;
const parse = JSON.parse, stringify = JSON.stringify;
const initial = parse(globalThis.__lpContext);
delete globalThis.__lpEmit;
delete globalThis.__lpContext;

// Rendering and effects run when the Worker asks for the turn's result, never on a timer.
const renders = [], effects = [];
options.debounceRendering = callback => { renders.push(callback); };
options.requestAnimationFrame = callback => { effects.push(callback); };

const frozen = value => { if (value && typeof value === 'object') { Object.values(value).forEach(frozen); Object.freeze(value); } return value; };
let state = initial.state, viewport = initial.viewport ?? { width: 360, height: 480 };
let environment = frozen(initial.environment);
const stateListeners = new Set(), environmentListeners = new Set(), pending = new Map(), logs = [];
let sequence = 0;

function request(kind, payload) {
  if (pending.size >= UI_LIMITS.requests_per_turn) return Promise.reject(Object.assign(new Error('pending_limit'), { code: 'pending_limit' }));
  const token = ++sequence;
  return new Promise((resolve, reject) => {
    pending.set(token, { resolve, reject });
    try { emit(stringify({ kind, payload, token })); }
    catch (_) { pending.delete(token); reject(Object.assign(new Error('request_failed'), { code: 'request_failed' })); }
  });
}
const lp = Object.freeze({
  ready: () => Promise.resolve({ state, environment }),
  get state() { return state; },
  get inputs() { return state.inputs; },
  /** Read-only. `appearance` is present only when the Host gave one; it can change while the program runs. */
  get environment() { return environment; },
  onState(callback) { if (typeof callback !== 'function') throw new TypeError('lp.onState needs a function.'); stateListeners.add(callback); return () => stateListeners.delete(callback); },
  onEnvironment(callback) { if (typeof callback !== 'function') throw new TypeError('lp.onEnvironment needs a function.'); environmentListeners.add(callback); return () => environmentListeners.delete(callback); },
  setOutput: (name, value, options) => request('set_output', { name, value, expected_revision: options?.expectedRevision ?? state.revision }),
  // Each call is its own invocation unless the program names one to make a retry idempotent.
  invoke: (name, args, options) => request('invoke', { name, args: args ?? {}, invocation_id: options?.invocationId ?? `call-${sequence + 1}` }),
  openUrl: url => request('client_effect', { name: 'openUrl', url }),
  /** Tells the Host what just happened, e.g. `lp.report("won", { score: 3 })`. Never waits. */
  report(name, data) { try { emit(stringify({ kind: 'report', payload: { name: String(name), data: data === undefined ? null : data } })); } catch (_) { /* over the report limit: dropped */ } },
});

/** Host inputs as component state: re-renders when the Host changes them. */
function useHostState() {
  const [value, setValue] = hooks.useState(state);
  hooks.useEffect(() => { setValue(state); return lp.onState(setValue); }, []);
  return value.inputs;
}
/** The Host's environment as component state: re-renders when the Host changes theme or appearance. */
function useEnvironment() {
  const [value, setValue] = hooks.useState(environment);
  hooks.useEffect(() => { setValue(environment); return lp.onEnvironment(setValue); }, []);
  return value;
}
function useHostInput(name, fallback) {
  const inputs = useHostState();
  return inputs[name] === undefined ? fallback : inputs[name];
}

// ---- Names a program expects from a page -----------------------------------------------
const windowHandlers = new Map();
const globalListen = (type, on) => ops.push(['l', 0, type, on]);
function addWindowListener(type, handler) {
  if (typeof handler !== 'function') return;
  let set = windowHandlers.get(type);
  if (!set) { set = new Set(); windowHandlers.set(type, set); if (!fakeDocument._handlers.has(type)) globalListen(type, 1); }
  set.add(handler);
}
function removeWindowListener(type, handler) {
  const set = windowHandlers.get(type);
  if (!set || !set.delete(handler) || set.size) return;
  windowHandlers.delete(type);
  if (!fakeDocument._handlers.has(type)) globalListen(type, 0);
}
const unavailable = (name, advice) => function () { throw new Error(`${name} is not available in a LittlePress program. ${advice}`); };
const memory = new Map();
const storage = { getItem: key => (memory.has(String(key)) ? memory.get(String(key)) : null), setItem: (key, value) => { memory.set(String(key), String(value)); }, removeItem: key => { memory.delete(String(key)); }, clear: () => memory.clear(), key: index => [...memory.keys()][index] ?? null, get length() { return memory.size; } };
const log = level => (...args) => {
  if (logs.length >= 50) return;
  logs.push([level, args.map(value => { try { return typeof value === 'string' ? value : value instanceof Error ? `${value.name}: ${value.message}` : stringify(value); } catch (_) { return String(value); } }).join(' ').slice(0, 500)]);
};
// QuickJS has no Intl. Programs format money and percentages with it from habit, so the
// common calls work with one fixed, locale-independent format: 1,234.5, 12%, $1,234.50.
const CURRENCY = { USD: '$', EUR: '€', GBP: '£', JPY: '¥', CNY: '¥', KRW: '₩', INR: '₹', HKD: 'HK$', SGD: 'S$' };
function formatNumber(input, options = {}) {
  let value = Number(input);
  if (!Number.isFinite(value)) return String(value);
  const style = options?.style;
  if (style === 'percent') value *= 100;
  const least = Math.min(20, Math.max(0, options?.minimumFractionDigits ?? (style === 'currency' ? 2 : 0)));
  const most = Math.min(20, Math.max(least, options?.maximumFractionDigits ?? (style === 'currency' ? 2 : style === 'percent' ? 0 : 3)));
  let [whole, fraction = ''] = Math.abs(value).toFixed(most).split('.');
  while (fraction.length > least && fraction.endsWith('0')) fraction = fraction.slice(0, -1);
  if (options?.useGrouping !== false) whole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const text = `${value < 0 && Number(`${whole.replace(/,/g, '')}.${fraction || 0}`) !== 0 ? '-' : ''}${style === 'currency' ? CURRENCY[options.currency] ?? `${options.currency ?? ''} ` : ''}${whole}${fraction ? `.${fraction}` : ''}`;
  return style === 'percent' ? `${text}%` : text;
}
const pad = value => String(value).padStart(2, '0');
function formatDate(input, options = {}) {
  const date = input instanceof Date ? input : new Date(input ?? Date.now());
  if (Number.isNaN(date.getTime())) return 'Invalid Date';
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`, time = `${pad(date.getHours())}:${pad(date.getMinutes())}${options?.second ? `:${pad(date.getSeconds())}` : ''}`;
  const wantsTime = options?.hour || options?.minute || options?.timeStyle, wantsDay = options?.year || options?.month || options?.day || options?.dateStyle || !wantsTime;
  return [wantsDay && day, wantsTime && time].filter(Boolean).join(' ');
}
const formatter = format => function (_locale, options) { return { format: value => format(value, options), formatToParts: value => [{ type: 'literal', value: format(value, options) }], resolvedOptions: () => ({ locale: environment.locale, ...options }) }; };
const Intl = {
  NumberFormat: formatter(formatNumber), DateTimeFormat: formatter(formatDate),
  PluralRules: function () { return { select: value => (value === 1 ? 'one' : 'other') }; },
  Collator: function () { return { compare: (a, b) => (a < b ? -1 : a > b ? 1 : 0) }; },
  ListFormat: function () { return { format: items => [...items].join(', ') }; },
};
Number.prototype.toLocaleString = function (_locale, options) { return formatNumber(this, options); };
const createRoot = () => ({ render: vnode => mount(vnode), unmount: () => render(null, root) });
const React = {
  ...hooks, createElement: h, Fragment, createContext: preact.createContext, cloneElement: preact.cloneElement,
  createRef: preact.createRef, Component: preact.Component, isValidElement: preact.isValidElement,
  Children: { toArray: preact.toChildArray, map: (children, fn) => preact.toChildArray(children).map(fn), count: children => preact.toChildArray(children).length, forEach: (children, fn) => preact.toChildArray(children).forEach(fn), only: children => preact.toChildArray(children)[0] },
  memo: component => component,
  forwardRef: component => props => component(props, props.ref),
  startTransition: callback => callback(),
  useTransition: () => [false, callback => callback()],
  useDeferredValue: value => value,
  useSyncExternalStore(subscribe, getSnapshot) {
    const [value, setValue] = hooks.useState(getSnapshot);
    hooks.useEffect(() => { setValue(getSnapshot()); return subscribe(() => setValue(getSnapshot())); }, [subscribe]);
    return value;
  },
  StrictMode: Fragment,
};
const page = {
  React, ReactDOM: { createRoot, render: vnode => mount(vnode) },
  h, Fragment, createElement: h, render: vnode => mount(vnode), ...React, ...components, ...scene, planRoute: route.planRoute, routeAt: route.routeAt, useAnimationFrame: components.useFrame,
  useHostState, useHostInput, useEnvironment, lp, Path2D, Intl,
  document: fakeDocument, HTMLElement: FakeElement, HTMLCanvasElement: FakeElement, Element: FakeElement,
  setTimeout: clock.setTimeout, setInterval: clock.setInterval, clearTimeout: clock.clearTimeout,
  clearInterval: clock.clearTimeout, requestAnimationFrame: clock.requestAnimationFrame,
  cancelAnimationFrame: clock.cancelAnimationFrame, queueMicrotask: callback => { Promise.resolve().then(callback); },
  performance: { now: clock.now },
  console: { log: log('log'), info: log('info'), warn: log('warn'), error: log('error'), debug: log('debug') },
  navigator: Object.freeze({ userAgent: 'LittlePress', language: initial.environment.locale, languages: [initial.environment.locale], maxTouchPoints: 1, onLine: false }),
  localStorage: storage, sessionStorage: storage,
  addEventListener: addWindowListener, removeEventListener: removeWindowListener,
  devicePixelRatio: 1, scrollX: 0, scrollY: 0,
  matchMedia: query => ({ matches: /dark/.test(query) ? environment.theme === 'dark' : /reduce/.test(query) ? !!environment.reducedMotion : false, media: String(query), addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
  getComputedStyle: element => element?.style ?? {},
  alert: log('alert'), confirm: () => false, prompt: () => null,
  fetch: unavailable('fetch', 'Programs cannot use the network. Put the data in the program, or read Host data with useHostState().'),
  XMLHttpRequest: unavailable('XMLHttpRequest', 'Programs cannot use the network.'),
  WebSocket: unavailable('WebSocket', 'Programs cannot use the network.'),
  Image: unavailable('Image', 'Programs cannot load pictures. Draw with shapes, paths, gradients and text.'),
  Audio: unavailable('Audio', 'Programs cannot play sound.'),
  AudioContext: unavailable('AudioContext', 'Programs cannot play sound.'),
  Worker: unavailable('Worker', 'Run the work inside the program.'),
};
for (const [name, value] of Object.entries(page)) Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
for (const name of ['innerWidth', 'innerHeight']) Object.defineProperty(globalThis, name, { get: () => viewport[name === 'innerWidth' ? 'width' : 'height'], configurable: true });
globalThis.window = globalThis.self = globalThis.top = globalThis.parent = globalThis;

let mounted = false, rootVnode = null;
function mount(vnode) {
  mounted = true;
  rootVnode = typeof vnode === 'function' ? h(vnode, null) : vnode;
  render(rootVnode, root);
}
/** The compiled program ends by handing over its root component. */
Object.defineProperty(globalThis, '__lpMount', { value: component => {
  if (mounted) return;
  if (typeof component !== 'function' && !preact.isValidElement(component)) throw new Error('The program must define a component named App, for example: function App() { return <Column>…</Column>; }');
  mount(component);
} });

function runEvent(message) {
  const { path, type, data } = message;
  for (const [id, values] of Object.entries(message.nodes ?? {})) {
    const node = nodes.get(Number(id));
    if (!node || node.nodeType !== 1) continue;
    if (values.rect) node._rect = values.rect;
    // Values the user entered are stored without an operation: the page already shows them.
    if ('value' in values) node._attributes.set('value', values.value);
    if ('checked' in values) node._attributes.set('checked', values.checked);
  }
  if (message.viewport) viewport = message.viewport;
  const targets = path.map(id => (id === 0 ? null : nodes.get(id) ?? undefined)).filter(target => target !== undefined);
  const target = targets.find(Boolean) ?? fakeDocument.body;
  const event = {
    ...data, type, target, currentTarget: target, bubbles: true, cancelable: true, defaultPrevented: false, isTrusted: true,
    preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this._stop = true; },
    stopImmediatePropagation() { this._stop = this._stopNow = true; }, persist() {}, getModifierState: () => false,
  };
  event.nativeEvent = event;
  if (type === 'focus') fakeDocument.activeElement = target; else if (type === 'blur') fakeDocument.activeElement = null;
  for (const node of targets) {
    if (event._stop) break;
    if (node) { node.deliver(event); continue; }
    fakeDocument._dispatch(event);
    if (event._stop) break;
    const set = windowHandlers.get(type);
    if (set) for (const handler of [...set]) { event.currentTarget = globalThis; handler.call(globalThis, event); if (event._stopNow) break; }
  }
}

/** Receives one message from the Worker. The Worker then runs promise jobs and calls `__lpFlush`. */
function receive(raw) {
  const message = parse(raw);
  if (message.kind === 'event') runEvent(message);
  else if (message.kind === 'frame') { if (message.viewport) viewport = message.viewport; advance(message.now, message.animate !== false); }
  else if (message.kind === 'state') { state = message.payload; for (const callback of [...stateListeners]) callback(state); }
  else if (message.kind === 'environment') {
    environment = frozen(message.payload);
    for (const callback of [...environmentListeners]) callback(environment);
    // Components that read `lp.environment` while rendering redraw too: the whole tree renders
    // again with its state kept. Drawing done once in an effect needs `useEnvironment()` instead.
    if (rootVnode) render(preact.cloneElement(rootVnode), root);
  }
  else if (message.kind === 'result') {
    const item = pending.get(message.token);
    if (!item) return;
    pending.delete(message.token);
    if (message.payload.ok) item.resolve(message.payload.value);
    else item.reject(Object.assign(new Error(message.payload.error.code), { code: message.payload.error.code }));
  } else if (message.kind === 'layout') {
    for (const [id, rect] of Object.entries(message.nodes ?? {})) { const node = nodes.get(Number(id)); if (node && node.nodeType === 1) node._rect = rect; }
    if (message.viewport) viewport = message.viewport;
  }
}

/** Finishes queued renders and effects, then returns this round's operations as JSON. */
function flush() {
  let rounds = 0;
  while ((renders.length || effects.length) && rounds++ < 50) {
    for (const callback of renders.splice(0)) callback();
    for (const callback of effects.splice(0)) callback();
  }
  flushCanvases();
  keepApart(ops, clock.now());
  const out = { ops: ops.splice(0), wants: wants(), mounted };
  if (logs.length) out.logs = logs.splice(0);
  return stringify(out);
}
globalThis.__lpHost = Object.freeze({ receive, flush });
