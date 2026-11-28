import variant from "@jitl/quickjs-singlefile-browser-release-sync";
import { newQuickJSWASMModuleFromVariant, type QuickJSContext, type QuickJSRuntime, type QuickJSHandle } from "quickjs-emscripten-core";
import { isGraphMessage, sameGraphInstance, type GraphBridgeMessage, type GraphIdentity } from "./bridge.ts";
import { validateGraph, type RelationshipGraphData } from "../model.ts";

const scope = globalThis as unknown as { postMessage: (value: unknown) => void; onmessage: ((event: MessageEvent) => void) | null; close: () => void };
let identity: GraphIdentity | null = null;
let revision = 0;
let graph: RelationshipGraphData;
let context: QuickJSContext | null = null;
let runtime: QuickJSRuntime | null = null;
let dispatch: QuickJSHandle | null = null;
let pendingState: Extract<GraphBridgeMessage, { kind: "state" | "resume" }> | null = null;
let deadline = 0;
let count = 0;
let stopped = false;
let rejected = false;
let failure: Extract<GraphBridgeMessage, { kind: "failed" }>['body']['code'] = "execution";

function fail() {
  if (stopped) return;
  stopped = true;
  scope.postMessage({ ...identity, kind: "failed", state_revision: revision, body: { code: failure } });
  dispatch?.dispose();
  context?.dispose();
  runtime?.dispose();
  scope.close();
}

function evaluate(operation: () => void, milliseconds = 60) {
  deadline = performance.now() + milliseconds;
  count = 0;
  failure = "execution";
  try {
    operation();
    const jobs = runtime!.executePendingJobs(256);
    if (jobs.error) { jobs.error.dispose(); throw new Error("jobs"); }
    if (runtime!.hasPendingJob()) { failure = "budget"; throw new Error("jobs budget"); }
    if (rejected) throw new Error("guest callback rejected");
    scope.postMessage({ ...identity, kind: "settled", state_revision: revision });
  } catch { fail(); }
}

async function initialize(message: Extract<GraphBridgeMessage, { kind: "initialize" }>) {
    identity = { bridge_version: message.bridge_version, instance_id: message.instance_id, session_id: message.session_id, execution_id: message.execution_id };
  revision = message.state_revision;
  graph = validateGraph(message.body.graph).graph!;
  if (!graph) { failure = "protocol"; fail(); return; }
  try {
    const engine = await newQuickJSWASMModuleFromVariant(variant);
    if (stopped) return;
    runtime = engine.newRuntime();
    runtime.setMemoryLimit(8 * 1024 * 1024);
    runtime.setMaxStackSize(512 * 1024);
    runtime.setInterruptHandler(() => {
      const expired = performance.now() > deadline;
      if (expired) failure = "budget";
      return expired;
    });
    // No module loader, DOM, network, timers or platform object is provided to the guest.
    context = runtime.newContext();
    const emit = context.newFunction("emit", handle => {
      if (context!.typeof(handle) !== "string") throw new Error("message");
      const length = context!.getProp(handle, "length");
      const size = context!.getNumber(length);
      length.dispose();
      if (size > 32768 || ++count > 32) { failure = "budget"; throw new Error("output budget"); }
      const text = context!.getString(handle);
      if (new TextEncoder().encode(text).length > 32768) { failure = "budget"; throw new Error("output bytes"); }
      const output = { ...JSON.parse(text), bridge_version: 1, instance_id: identity!.instance_id, session_id: identity!.session_id, execution_id: identity!.execution_id };
      if (!isGraphMessage(output) || (output.kind !== "scene" && output.kind !== "select" && output.kind !== "failed")) {
        failure = "protocol"; throw new Error("output shape");
      }
      if (output.state_revision !== revision) return;
      if (output.kind === "failed") { rejected = true; return; }
      if (output.kind === "scene") {
        const ids = new Set(output.body.positions.map(point => point.id));
        if (ids.size !== graph.nodes.length || output.body.positions.length !== graph.nodes.length || graph.nodes.some(node => !ids.has(node.id))) {
          failure = "invalid_scene"; throw new Error("scene identities");
        }
      } else if (!graph.nodes.some(node => node.id === output.body.id)) {
        failure = "protocol"; throw new Error("selection identity");
      }
      scope.postMessage(output);
    });
    context.setProp(context.global, "__emit", emit);
    emit.dispose();
    const selectedId = pendingState ? pendingState.body.selectedId : message.body.selectedId;
    revision = pendingState?.state_revision ?? revision;
    const snapshot = JSON.stringify({ graph, selectedDeviceId: selectedId, state_revision: revision });
    evaluate(() => {
      const bootstrap = context!.evalCode(`(() => {
        const emit = globalThis.__emit;
        delete globalThis.__emit;
        let state = ${snapshot};
        let stateListener = () => {};
        let selectListener = () => {};
        const post = (kind, body, state_revision) => emit(JSON.stringify({kind, body, state_revision}));
        const deliver = (listener, input) => {
          const result = listener(input);
          if(result && typeof result.then === 'function') Promise.resolve(result).catch(() => post('failed', {code:'execution'}, input.state_revision));
        };
        globalThis.lp = Object.freeze({
          onState(fn) { if(typeof fn !== 'function') throw Error('state listener'); stateListener = fn; deliver(fn, state); },
          onSelect(fn) { if(typeof fn !== 'function') throw Error('select listener'); selectListener = fn; },
          graph: Object.freeze({render: (positions, revision) => post('scene', {positions}, revision)}),
          setOutput(name, id, revision) { if(name !== 'selectedDeviceId') throw Error('output'); post('select', {id}, revision); }
        });
        return function dispatch(inputText) {
          const input = JSON.parse(inputText);
          if(input.kind === 'input') deliver(selectListener, {id:input.body.id, state_revision:input.state_revision});
          else { state = {graph:state.graph, selectedDeviceId:input.body.selectedId, state_revision:input.state_revision}; deliver(stateListener, state); }
        };
      })()`);
      dispatch = context!.unwrapResult(bootstrap);
      const result = context!.evalCode(message.body.sourceText, "program.js", { type: "global" });
      context!.unwrapResult(result).dispose();
    }, 500);
    pendingState = null;
  } catch { failure = "engine_init"; fail(); }
}

scope.onmessage = event => {
  const message = event.data;
  if (stopped || !isGraphMessage(message)) return;
  if (message.kind === "initialize" && !identity) { void initialize(message); return; }
  if (!identity || !sameGraphInstance(message, identity) || message.state_revision < revision) return;
  if (message.kind !== "state" && message.kind !== "resume" && message.kind !== "input") return;
  if (!dispatch || !context) {
    if (message.kind !== "input") pendingState = message;
    return;
  }
  revision = message.state_revision;
  evaluate(() => {
    const input = context!.newString(JSON.stringify(message));
    try { context!.unwrapResult(context!.callFunction(dispatch!, context!.undefined, input)).dispose(); }
    finally { input.dispose(); }
  });
};
