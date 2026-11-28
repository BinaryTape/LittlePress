import { isGraphMessage, sameGraphInstance, type GraphIdentity, type GraphBridgeMessage } from "./bridge.ts";
import { mountGraph } from "./view.ts";
import { validateGraph } from "../model.ts";
declare const RUNTIME_WORKER_SOURCE: string;

let port: MessagePort | null = null;
let identity: GraphIdentity | null = null;
let revision = 0;
let worker: Worker | null = null;
let view: ReturnType<typeof mountGraph> | null = null;
let failed = false;
let suspended = false;
let initialized = false;
let sceneDrawn = false;
let pendingScene: Extract<GraphBridgeMessage, { kind: "scene" }> | null = null;
let latestState: Extract<GraphBridgeMessage, { kind: "state" | "resume" }> | null = null;
let watchdog: ReturnType<typeof setTimeout> | undefined;
let firstFrameRemaining = 10000;
let watchdogStarted: number | null = null;
function pauseWatchdog() {
  clearTimeout(watchdog);
  if (!sceneDrawn && watchdogStarted !== null) firstFrameRemaining = Math.max(0, firstFrameRemaining - (performance.now() - watchdogStarted));
  watchdogStarted = null;
}
const send = (kind: string, body?: unknown) => port?.postMessage({ ...identity, kind, state_revision: revision, ...(body ? { body } : {}) });
function fail(code: Extract<GraphBridgeMessage, { kind: "failed" }>['body']['code']) {
  if (failed) return;
  failed = true;
  clearTimeout(watchdog);
  worker?.terminate();
  view?.dispose();
  send("failed", { code });
}
function armWatchdog() {
  pauseWatchdog();
  if (!suspended) { watchdogStarted = performance.now(); watchdog = setTimeout(() => fail(sceneDrawn ? "worker_timeout" : "first_frame_timeout"), sceneDrawn ? 700 : firstFrameRemaining); }
}
function draw(message: Extract<GraphBridgeMessage, { kind: "scene" }>) {
  view!.scene(message.body.positions);
  if (!sceneDrawn) {
    sceneDrawn = true;
    requestAnimationFrame(() => { if (!failed && !suspended) send("ready"); });
  }
}

window.addEventListener("error", () => fail("execution"));
window.addEventListener("unhandledrejection", () => fail("execution"));
window.addEventListener("pagehide", () => { clearTimeout(watchdog); worker?.terminate(); view?.dispose(); port?.close(); });
window.addEventListener("message", event => {
  const hello = event.data;
  if (event.source !== parent || port || !event.ports[0] || !isGraphMessage(hello) || hello.kind !== "connected") return;
  identity = hello;
  port = event.ports[0];
  port.onmessage = event => {
    const message = event.data;
    if (failed || !isGraphMessage(message) || !sameGraphInstance(message, identity!) || message.state_revision < revision) return;
    revision = message.state_revision;
    if (message.kind === "initialize" && !initialized) {
      initialized = true;
      const parsed = validateGraph(message.body.graph);
      if (!parsed.graph) { fail("protocol"); return; }
      view = mountGraph(parsed.graph, message.body.selectedId, message.body.locale, id => {
        if (failed || suspended || !sceneDrawn) return;
        armWatchdog();
        worker!.postMessage({ ...identity, kind: "input", state_revision: revision, body: { id } });
      });
      const url = URL.createObjectURL(new Blob([RUNTIME_WORKER_SOURCE], { type: "text/javascript" }));
      try { worker = new Worker(url); } catch { fail("engine_init"); return; }
      finally { URL.revokeObjectURL(url); }
      worker.onerror = () => { fail("execution"); };
      worker.onmessageerror = () => { fail("protocol"); };
      worker.onmessage = event => {
        const output = event.data;
        if (failed || !isGraphMessage(output) || !sameGraphInstance(output, identity!) || output.state_revision !== revision) return;
        if (output.kind === "failed") { fail(output.body.code); return; }
        if (output.kind === "settled") { if (sceneDrawn) clearTimeout(watchdog); return; }
        if (suspended) { if (output.kind === "scene") pendingScene = output; return; }
        if (output.kind === "scene") {
          const ids = new Set(output.body.positions.map(point => point.id));
          if (ids.size !== parsed.graph!.nodes.length || output.body.positions.length !== parsed.graph!.nodes.length || parsed.graph!.nodes.some(node => !ids.has(node.id))) { fail("invalid_scene"); return; }
          draw(output);
        } else if (output.kind === "select") {
          if (!parsed.graph!.nodes.some(node => node.id === output.body.id)) { fail("protocol"); return; }
          port!.postMessage(output);
        }
      };
      armWatchdog();
      worker.postMessage(message);
    } else if (message.kind === "dispose") {
      failed = true;
      clearTimeout(watchdog);
      worker?.terminate();
      view?.dispose();
      port?.close();
    } else if (message.kind === "suspend") {
      suspended = true;
      pauseWatchdog();
    } else if (message.kind === "state" || message.kind === "resume") {
      latestState = message;
      view?.select(message.body.selectedId);
      if (message.kind === "resume") {
        suspended = false;
        if (pendingScene?.state_revision === revision) { draw(pendingScene); pendingScene = null; }
        if (sceneDrawn) send("ready");
      }
      if (!suspended && worker) { armWatchdog(); worker.postMessage(latestState); }
    }
  };
  port.start();
  send("connected");
});
