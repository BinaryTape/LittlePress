// Runs a compiled program without a page: the same QuickJS session and the same operation
// checks as the browser runtime, with a counting sink instead of real nodes. The service-side
// checker uses it to try a generated program before delivery.
import variant from '@jitl/quickjs-singlefile-browser-release-sync';
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten';
import { UI_LIMITS, HTML_TAGS, SVG_TAGS, INERT_TAGS, STYLE_PROPERTIES, EVENTS, GLOBAL_EVENTS, CANVAS_METHODS, CANVAS_PROPERTIES, INPUT_TYPES, SCENE_NODES } from './catalog.js';
import * as components from './guest/components.js';
import * as scene from './guest/scene.js';
import { createUiSession } from './session.js';
import { createProtocol, createCountingSink, ProtocolError } from './protocol.js';
import { largeTextEnvironment } from './appearance.js';

/* global __LP_UI_GUEST_SOURCE__ */
const guestSource = __LP_UI_GUEST_SOURCE__;
let modulePromise;
// Scene attributes a runtime before 2.3.0 drops, by the tags that take them.
const SCENE_TRACE_LIMIT = 20000;
const SCENE_V3_ATTRIBUTES = { 'lp-scene3d': ['reflections', 'edges', 'collide'], 'lp-mesh': ['emissive-intensity'], 'lp-instanced-mesh': ['emissive-intensity'] };

// Follows the 3D scene elements the protocol attaches: snapshots of every scene and the ordered
// changes between them. Only the elements that are attached under the root are reported.
function createSceneTrace(frameMs, frameOf) {
  const sceneTags = new Set(['lp-scene3d', ...Object.keys(SCENE_NODES)]);
  const parents = new Map(), children = new Map(), tracked = new Map(), order = new Map();
  const trace = { frameMs, first: [], last: [], changes: [], truncated: false };
  let recording = false, serial = 0;
  const record = change => {
    if (!recording) return;
    if (trace.changes.length >= SCENE_TRACE_LIMIT) { trace.truncated = true; return; }
    trace.changes.push({ frame: frameOf(), ...change });
  };
  const attached = id => { for (let at = id, guard = 0; at !== undefined && at !== null && guard < 10000; at = parents.get(at), guard++) if (at === 1) return true; return false; };
  const subtree = id => { const out = [id]; for (const child of children.get(id) ?? []) out.push(...subtree(child)); return out; };
  const parentOf = id => parents.get(id) ?? null;
  const added = id => { const node = tracked.get(id); record({ id, added: { tag: node.tag, parent: parentOf(id), attributes: { ...node.attributes } } }); };
  const copy = id => { const node = tracked.get(id); return { id, tag: node.tag, parent: parentOf(id), attributes: { ...node.attributes } }; };
  const scenes = () => {
    const list = [];
    for (const [id, node] of tracked) {
      if (node.tag !== 'lp-scene3d' || !attached(id)) continue;
      const nodes = subtree(id).slice(1).filter(child => tracked.has(child)).sort((a, b) => order.get(a) - order.get(b)).map(copy);
      list.push({ id, attributes: { ...node.attributes }, nodes });
    }
    return list;
  };
  return {
    trace,
    wrap(sink) {
      const { element, insert, remove, attribute } = sink;
      sink.element = (id, tag, svg) => {
        element(id, tag, svg);
        parents.delete(id);
        if (sceneTags.has(tag)) tracked.set(id, { tag, attributes: {} }); else tracked.delete(id);
      };
      sink.insert = (parent, child, before) => {
        insert(parent, child, before);
        const wasAttached = attached(child);
        const old = parents.get(child);
        if (old !== undefined && old !== null) children.get(old)?.delete(child);
        parents.set(child, parent);
        if (!children.has(parent)) children.set(parent, new Set());
        children.get(parent).add(child);
        order.set(child, serial++);
        if (!attached(child)) return;
        for (const id of subtree(child).sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0))) if (tracked.has(id) && (!wasAttached || id === child)) added(id);
      };
      sink.remove = id => {
        remove(id);
        const ids = subtree(id);
        if (attached(id)) for (const gone of ids) if (tracked.has(gone)) record({ id: gone, removed: true });
        const parent = parents.get(id);
        if (parent !== undefined && parent !== null) children.get(parent)?.delete(id);
        for (const gone of ids) { parents.delete(gone); children.delete(gone); tracked.delete(gone); order.delete(gone); }
      };
      sink.attribute = (id, name, value) => {
        attribute(id, name, value);
        const node = tracked.get(id);
        if (!node) return;
        if (value === null) { if (!Object.hasOwn(node.attributes, name)) return; delete node.attributes[name]; }
        else { if (node.attributes[name] === String(value)) return; node.attributes[name] = String(value); }
        if (attached(id)) record({ id, name, value: value === null ? null : String(value) });
      };
    },
    start() { trace.first = scenes(); recording = true; },
    finish() { trace.last = scenes(); return trace; },
  };
}

const TEXT_LIMIT = 20000;

// Follows the text nodes, so the trial can tell what the page says.
function createTextReader(sink) {
  const values = new Map(), parents = new Map(), children = new Map();
  const { text, data, insert, remove } = sink;
  const detach = id => { children.get(parents.get(id))?.delete(id); parents.delete(id); };
  const drop = id => { for (const child of children.get(id) ?? []) { parents.delete(child); drop(child); } children.delete(id); values.delete(id); };
  sink.text = (id, value) => { text(id, value); values.set(id, value); };
  sink.data = (id, value) => { data(id, value); values.set(id, value); };
  sink.insert = (parent, child, before) => {
    insert(parent, child, before);
    detach(child);
    const list = children.get(parent) ?? new Set();
    if (before === null) list.add(child);
    children.set(parent, before === null ? list : new Set([...list].flatMap(id => (id === before ? [child, id] : [id]))));
    parents.set(child, parent);
  };
  sink.remove = id => { remove(id); detach(id); drop(id); };
  /** In reading order: the pieces of one element joined (`{45}%` is two), elements a space apart. */
  const read = id => [...children.get(id) ?? []].map(child => values.get(child) ?? ` ${read(child)} `).join('');
  return () => read(1).replace(/\s+/g, ' ').trim().slice(0, TEXT_LIMIT);
}

/**
 * @param programSource Compiled JavaScript (no JSX) that ends by calling `__lpMount`.
 * @param options.frames Display frames to simulate after the first render (default 30, at most 240).
 * @param options.budgetMs Time everything after the first render may take together (default
 *   5000): settling Host requests, the frames and the click. Each step has its own limit, but
 *   a program that stays just under it on every frame, or answers every Host reply with a new
 *   request, would hold the caller without end; past this budget the trial ends as `trial_time`.
 * @param options.frameMs Milliseconds the clock advances per simulated frame (default 16, clamped to 1..100).
 * @param options.sceneTrace Record the 3D scene tree and its changes into `result.scene` (default false).
 * @param options.text Put what the page says after the frames, before the click, into `result.text` (default false).
 * @param options.interact Activate the first clickable control once (default true).
 * @param options.actionResult What `lp.invoke` resolves with (default `{ status: "cancelled" }`).
 * @param options.environment The Host environment, optionally with an `appearance` (see `largeTextEnvironment`).
 */
export async function trialRun(programSource, options = {}) {
  modulePromise ??= newQuickJSWASMModuleFromVariant(variant);
  const module = await modulePromise;
  const state = options.state ?? { revision: 0, inputs: {} };
  const environment = options.environment ?? { theme: 'light', locale: 'en', reducedMotion: false };
  const viewport = options.viewport ?? { width: 390, height: 640 };
  let clock = 0;
  const requests = [], reports = [], logs = [], listeners = new Map();
  const sink = createCountingSink();
  const listen = sink.listen;
  sink.listen = (id, type, on) => { listen(id, type, on); const key = `${id}:${type}`; if (on) listeners.set(key, { id, type }); else listeners.delete(key); };
  // The 2.3.0 scene attributes the program sets, counted as `"<tag> <attribute>"`, so the checker
  // pins the runtime that draws them whichever way the program spelled them.
  const sceneAttributes = sink.stats.sceneAttributes = {};
  const watched = new Map();
  const element = sink.element;
  sink.element = (id, tag, svg) => { element(id, tag, svg); if (Object.hasOwn(SCENE_V3_ATTRIBUTES, tag)) watched.set(id, tag); else watched.delete(id); };
  sink.attribute = (id, name, value) => {
    const tag = watched.get(id);
    if (tag === undefined || value === null || !SCENE_V3_ATTRIBUTES[tag].includes(name)) return;
    sceneAttributes[`${tag} ${name}`] = (sceneAttributes[`${tag} ${name}`] ?? 0) + 1;
  };
  const frameMs = Math.min(Math.max(options.frameMs ?? 16, 1), 100);
  const tracer = options.sceneTrace ? createSceneTrace(frameMs, () => result.frames) : null;
  // Wrapped last, so it sees the counting wrappers' effects and forwards to them.
  tracer?.wrap(sink);
  const readText = options.text ? createTextReader(sink) : null;
  const protocol = createProtocol(sink, UI_LIMITS, options.imageLimits ?? null);
  const session = createUiSession(module, { guestSource, now: () => performance.now(), onRequest: message => requests.push(message), onReport: report => reports.push(report) });
  const result = { status: 'ok', bootMs: 0, firstRenderMs: 0, nodes: 0, wantsFrame: false, frames: 0, maxTurnMs: 0, requests: [], reports, logs, unsupported: [], imageKeys: [], stats: sink.stats };
  const finish = () => { if (tracer) result.scene = tracer.finish(); result.nodes = protocol.size; result.unsupported = protocol.unsupported(); result.imageKeys = protocol.imageKeys(); session.dispose(); return result; };
  const take = turn => {
    if (turn.logs) logs.push(...turn.logs);
    if (!turn.ok) { result.status = 'invalid'; result.failure = { code: turn.code, ...(turn.detail ?? {}) }; return false; }
    try { protocol.applyAll(turn.ops); }
    catch (error) { if (!(error instanceof ProtocolError)) throw error; result.status = 'invalid'; result.failure = { code: error.code, operation: error.operation }; return false; }
    result.maxTurnMs = Math.max(result.maxTurnMs, turn.ms);
    result.wantsFrame = turn.wants.frame;
    result.wantsTimer = turn.wants.timer;
    // Pending Host requests settle on the next turn, as they would after a Host reply.
    for (const request of requests.splice(0)) {
      result.requests.push({ kind: request.kind, name: request.payload?.name });
      const payload = request.kind === 'invoke' ? { ok: true, value: options.actionResult ?? { status: 'cancelled' } } : request.kind === 'set_output' ? { ok: true, value: state } : { ok: true, value: null };
      queue.push({ kind: 'result', token: request.token, payload });
    }
    return true;
  };
  const queue = [];
  let deadline = Infinity;
  const late = () => {
    if (performance.now() <= deadline) return false;
    result.status = 'invalid';
    result.failure = { code: 'trial_time', message: 'The program was too slow to finish its trial.' };
    return true;
  };
  // A reply may make the program ask again at once, so this loop is held to the budget too.
  const drain = () => { while (queue.length) if (late() || !take(session.deliver(queue.shift()))) return false; return true; };

  const started = performance.now();
  const first = session.boot({ programSource, state, environment, viewport });
  result.bootMs = performance.now() - started;
  result.firstRenderMs = first.ms ?? 0;
  deadline = performance.now() + (options.budgetMs ?? 5000);
  if (!take(first) || !drain()) return finish();
  tracer?.start();
  if (sink.stats.elements === 0) { result.status = 'invalid'; result.failure = { code: 'empty_first_frame', message: 'The program rendered nothing visible.' }; return finish(); }
  const frame = () => {
    if (late()) return false;
    clock += frameMs; result.frames++;
    return take(session.deliver({ kind: 'frame', now: clock, animate: true })) && drain();
  };
  const frames = Math.min(options.frames ?? 30, 240);
  for (let index = 0; index < frames; index++) {
    if (!result.wantsFrame && !(result.wantsTimer >= 0)) break;
    if (!result.wantsFrame) clock += Math.min(result.wantsTimer, 2000);
    if (!frame()) return finish();
  }
  if (readText) result.text = readText();
  if (options.interact !== false) {
    const click = [...listeners.values()].find(entry => entry.id !== 0 && entry.type === 'click');
    if (click) {
      if (late() || !take(session.deliver({ kind: 'event', path: [click.id], type: 'click', data: { clientX: 10, clientY: 10, offsetX: 10, offsetY: 10, button: 0, buttons: 0 }, nodes: {} })) || !drain()) return finish();
      result.interacted = 'click';
      for (let index = 0; index < 5 && (result.wantsFrame || result.wantsTimer >= 0); index++) if (!frame()) return finish();
    }
  }
  return finish();
}

export { UI_LIMITS, largeTextEnvironment };
// What three-stage.js puts in the scope of a `<ThreeScene>`'s `draw` function. Kept here, not read from
// the kit, which would bring three.js along; a test compares the two.
const SCENE_SCRIPT_NAMES = ['THREE', 'values', 'onValues', 'send', 'createStage', 'material', 'MATERIALS', 'MOODS', 'shape', 'part', 'repeat', 'scatter', 'trim', 'createPath',
  'createParticles', 'PARTICLES', 'createLight', 'createFlow', 'ghost', 'heat', 'section', 'createPicture', 'createWetGlass', 'random', 'clamp', 'lerp'];
/** What a program may use, as plain data. The authoring guide for models is generated from it. */
export const UI_CATALOG = Object.freeze({
  htmlTags: [...HTML_TAGS], svgTags: [...SVG_TAGS], inertTags: Object.keys(INERT_TAGS), inputTypes: [...INPUT_TYPES],
  styleProperties: [...STYLE_PROPERTIES], events: [...EVENTS], globalEvents: [...GLOBAL_EVENTS],
  canvasMethods: [...CANVAS_METHODS], canvasProperties: [...CANVAS_PROPERTIES],
  components: Object.keys(components).filter(name => /^[A-Z]/.test(name)), hooks: Object.keys(components).filter(name => /^use/.test(name)),
  sceneComponents: Object.keys(scene), sceneScriptNames: [...SCENE_SCRIPT_NAMES],
});
