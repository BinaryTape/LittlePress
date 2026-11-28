// The fake Host page the Web host tests mount programs into: a minimal DOM, a fixed runtime and
// a guest port the tests speak for. Shared by web-host.test.mjs and ui-host-conformance.test.mjs.
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { mountAegis } from "../../dist/index.js";

globalThis.crypto ??= webcrypto;

export const bytes = text => new TextEncoder().encode(text);
export const hash = input => createHash("sha256").update(input).digest("hex");
export const pause = () => new Promise(resolve => setTimeout(resolve, 0));
/** Poll by wall-clock time, so a slow machine (asset hashing on CI) gets the same chance. */
export async function eventually(check, ms = 5_000) {
  for (const until = Date.now() + ms; !check() && Date.now() < until;) await pause();
  return check();
}

export class Node {
  constructor(tag, doc) {
    this.tagName = tag;
    this.ownerDocument = doc;
    this.children = [];
    this.listeners = new Map();
    this.style = {};
    this.contentWindow = tag === "iframe" ? { postMessage: (...args) => this.sent?.(...args) } : undefined;
  }
  replaceChildren(...children) {
    for (const child of this.children) if (!children.includes(child)) child.parent = undefined;
    this.children = children;
    for (const child of children) child.parent = this;
  }
  append(...children) { this.children.push(...children); for (const child of children) child.parent = this; }
  remove() {
    this.removed = true;
    if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this);
  }
  setAttribute(name, value) { this[name] = value; }
  addEventListener(name, handler) { this.listeners.set(name, handler); }
  focus() { this.ownerDocument.activeElement = this; }
  /** Tests move a node on screen by setting `place`. */
  getBoundingClientRect() { return { left: 0, top: 0, width: 80, height: 32, ...this.place }; }
  contains(node) { for (let item = node; item; item = item.parent) if (item === this) return true; return false; }
  get isConnected() { return !this.removed && (this.parent ? this.parent.isConnected : this.root === true); }
}

export function hostDocument() {
  const listeners = new Map();
  const documentListeners = new Map();
  const win = {
    location: { origin: "https://host.example" },
    addEventListener(name, fn) { listeners.set(name, fn); },
    removeEventListener(name, fn) { if (listeners.get(name) === fn) listeners.delete(name); },
    emit(name, event) { listeners.get(name)?.(event); },
  };
  const doc = {
    defaultView: win, visibilityState: "visible",
    createElement(tag) { return new Node(tag, doc); },
    addEventListener(name, fn) { documentListeners.set(name, fn); },
    removeEventListener(name, fn) { if (documentListeners.get(name) === fn) documentListeners.delete(name); },
    emit(name) { documentListeners.get(name)?.(); },
  };
  const element = new Node("section", doc);
  element.root = true;
  return { doc, win, element };
}

export function fixture() {
  const files = {
    "bootstrap.html": bytes("<html></html>"),
    "bootstrap.js": bytes("bootstrap"),
    "display.js": bytes("display"),
    "worker.js": bytes("worker"),
  };
  const item = (key, media) => ({ asset_key: key, media_type: media, size_bytes: files[key].length, sha256: hash(files[key]) });
  const manifest = {
    schema_version: "1.0", runtime_id: "aegis-quickjs-2d", runtime_version: "1.0.0", bridge_version: 1,
    assets: {
      bootstrap_html: item("bootstrap.html", "text/html"),
      bootstrap_script: item("bootstrap.js", "text/javascript"),
      display_script: item("display.js", "text/javascript"),
      worker_script: item("worker.js", "text/javascript"),
    },
  };
  files["manifest.json"] = bytes(JSON.stringify(manifest));
  const source = bytes("await lp.ready();");
  const runtime = { id: manifest.runtime_id, version: manifest.runtime_version, manifest_sha256: hash(files["manifest.json"]) };
  const artifact = {
    schema_version: "1.0", artifact_id: "test-program", artifact_revision: 0,
    runtime, bridge_version: 1,
    source: { asset_key: "source.js", media_type: "text/javascript", size_bytes: source.length, sha256: hash(source) },
    dependencies: [], inputs: { selected: { type: "string", nullable: false } },
    outputs: { selected: { type: "string", nullable: false } },
    required_actions: ["device.open"], client_effects: [], fallback: { text: "Unavailable" },
  };
  return { files, source, artifact, runtime };
}

export function options(data, changes = {}) {
  const current = { revision: 0, inputs: { selected: "A" } };
  return {
    artifact: data.artifact,
    policy: {
      enabled: true, runtimes: [data.runtime], surfaceActions: ["device.open"],
      registeredActions: ["device.open"], clientEffects: [], fallbackText: "Unavailable",
    },
    readSource: async () => data.source,
    readRuntimeAsset: async (_runtime, key) => data.files[key],
    bootstrapUrl: "https://runtime.example/aegis/bootstrap.html",
    stateBinding: {
      getSnapshot: () => current,
      subscribe: () => () => {},
      commitOutput: async (_name, value) => ({ revision: 1, inputs: { selected: value } }),
    },
    actions: { "device.open": {
      consequence: "none", decode: args => args, authorize: () => true,
      handle: async () => ({ status: "cancelled" }), timeoutMs: 1000,
    } },
    ...changes,
  };
}

export async function launched(data, changes = {}, firstFrame = true) {
  const { doc, win, element } = hostDocument();
  const statuses = [];
  const handle = mountAegis(element, options(data, { ...changes, onStatus: value => statuses.push(value) }));
  const iframeOf = () => element.children[0].children.find(child => child.tagName === "iframe");
  await eventually(() => iframeOf());
  const frame = iframeOf();
  assert.ok(frame);
  let guestPort;
  frame.sent = (_message, _origin, ports) => { guestPort = ports[0]; };
  win.emit("message", { source: frame.contentWindow, origin: "null", data: {
    type: "lp-bootstrap-ready", nonce: new URL(frame.src).hash.match(/nonce=([^&]+)/)[1], bridge_version: 1,
  } });
  assert.ok(guestPort);
  const received = [];
  guestPort.onmessage = event => received.push(event.data);
  await eventually(() => received.some(message => message.type === "lp-launch"));
  const identity = received.find(message => message.type === "lp-launch")?.identity;
  assert.ok(identity);
  const send = (kind, payload, requestId) => guestPort.postMessage({ ...identity, request_id: requestId, kind, payload });
  if (firstFrame) {
    send("ready", {}, "runner-ready");
    send("first_frame", { state_revision: 0 }, "initial-frame");
    await eventually(() => statuses.at(-1)?.status === "ready");
    assert.equal(statuses.at(-1)?.status, "ready");
  }
  return { doc, win, element, frame, handle, guestPort, received, send, statuses };
}

export async function resultFor(received, requestId) {
  await eventually(() => received.some(message => message.request_id === requestId));
  const result = received.find(message => message.request_id === requestId);
  assert.ok(result, `missing result ${requestId}`);
  return result;
}

export function withClock() {
  const performanceNowDescriptor = Object.getOwnPropertyDescriptor(performance, "now");
  const nativeSetTimeout = globalThis.setTimeout;
  const nativeClearTimeout = globalThis.clearTimeout;
  const timers = new Set();
  const clock = { now: performance.now() };
  Object.defineProperty(performance, "now", { configurable: true, value: () => clock.now });
  globalThis.setTimeout = (callback, delay, ...args) => {
    if (delay >= 1000) {
      const timer = { callback: () => callback(...args), due: clock.now + delay };
      timers.add(timer);
      return timer;
    }
    return nativeSetTimeout(callback, delay, ...args);
  };
  globalThis.clearTimeout = timer => { if (!timers.delete(timer)) nativeClearTimeout(timer); };
  clock.advance = async ms => {
    clock.now += ms;
    for (const timer of [...timers]) if (timer.due <= clock.now && timers.delete(timer)) timer.callback();
    for (let index = 0; index < 5; index++) await pause();
  };
  clock.restore = () => {
    if (performanceNowDescriptor) Object.defineProperty(performance, "now", performanceNowDescriptor);
    else delete performance.now;
    globalThis.setTimeout = nativeSetTimeout;
    globalThis.clearTimeout = nativeClearTimeout;
  };
  return clock;
}

/** The same fake runtime registered as `aegis-quickjs-ui`, whose display reports its content height. */
export function uiFixture() {
  const data = fixture();
  const manifest = { ...JSON.parse(new TextDecoder().decode(data.files["manifest.json"])), runtime_id: "aegis-quickjs-ui", runtime_version: "2.0.0", modules: [] };
  data.files["manifest.json"] = bytes(JSON.stringify(manifest));
  data.runtime = { id: "aegis-quickjs-ui", version: "2.0.0", manifest_sha256: hash(data.files["manifest.json"]) };
  data.artifact.runtime = data.runtime;
  return data;
}
