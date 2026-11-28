import variant from '@jitl/quickjs-singlefile-browser-release-sync';
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten';
import {
  PROGRAM_RUNTIME_LIMITS as limits,
  parseAegisEnvelope, parseAegisFrame, parseAegisInput, parseAegisState,
} from '@littlepress/ui-foundation-contracts/aegis-runtime';

// Only this fixed module has Worker APIs. All delivered source executes in QuickJS.
let runtime, vm, receiver, identity, source, state, initialized = false;
let deadline = 0, fault = null, emitted = 0, sequence = 0;
const pending = new Map();
const encoder = new TextEncoder();
const send = message => self.postMessage(message);
const fail = code => { fault ??= code; };
const bridge = (kind, payload, requestId = `guest-${++sequence}`) => parseAegisEnvelope({ ...identity, request_id: requestId, kind, payload });

// This string is trusted source evaluated in QuickJS, not in the browser realm.
// Capture the native closure before deleting its global entry points.
const shim = `(() => {
  const send = globalThis.__lpEmit;
  const parse = JSON.parse, stringify = JSON.stringify;
  const initial = parse(globalThis.__lpContext);
  const states = new Set(), inputs = new Set(), pending = new Map();
  let sequence = 0, state = initial.state;
  function request(kind, payload) {
    if (pending.size >= ${limits.action_pending}) return Promise.reject(Object.assign(new Error('pending_limit'), {code:'pending_limit'}));
    const token = ++sequence;
    return new Promise((resolve, reject) => {
      pending.set(token, {resolve, reject});
      try { send(stringify({kind, payload, token})); }
      catch (_) { pending.delete(token); reject(Object.assign(new Error('request_failed'), {code:'request_failed'})); }
    });
  }
  const lp = Object.freeze({
    ready: () => Promise.resolve({state, environment: initial.environment}),
    onState: callback => { if (typeof callback !== 'function') throw new TypeError('callback_required'); states.add(callback); return () => states.delete(callback); },
    onInput: callback => { if (typeof callback !== 'function') throw new TypeError('callback_required'); inputs.add(callback); return () => inputs.delete(callback); },
    present: frame => send(stringify({kind:'frame', payload:frame})),
    setOutput: (name, value, options) => request('set_output', {name, value, expected_revision:options?.expectedRevision}),
    invoke: (name, args, options) => request('invoke', {name, args, invocation_id:options?.invocationId}),
    openUrl: url => request('client_effect', {name:'openUrl', url}),
  });
  Object.defineProperty(globalThis, 'lp', {value:lp, writable:false, configurable:false});
  delete globalThis.__lpEmit;
  delete globalThis.__lpContext;
  return raw => {
    const message = parse(raw);
    if (message.kind === 'state') {
      state = message.payload;
      for (const callback of states) callback(state);
    } else if (message.kind === 'input') {
      for (const callback of inputs) callback(message.payload);
    } else if (message.kind === 'result') {
      const item = pending.get(message.token);
      if (!item) return;
      pending.delete(message.token);
      if (message.payload.ok) item.resolve(message.payload.value);
      else item.reject(Object.assign(new Error(message.payload.error.code), {code:message.payload.error.code}));
    }
  };
})()`;

function readString(handle) {
  if (vm.typeof(handle) !== 'string') throw new Error('message_invalid');
  const length = vm.getProp(handle, 'length');
  const count = vm.getNumber(length);
  length.dispose();
  if (count > limits.message_bytes) throw new Error('message_too_large');
  const text = vm.getString(handle);
  if (encoder.encode(text).byteLength > limits.message_bytes) throw new Error('message_too_large');
  return text;
}

function emit(handle) {
  if (fault) throw new Error('program_failed');
  if (++emitted > limits.messages_per_turn) {
    fail('message_limit');
    throw new Error('message_limit');
  }
  try {
    const message = JSON.parse(readString(handle));
    if (message.kind === 'frame') {
      const frame = parseAegisFrame(message.payload);
      // A queued old render cannot replace a newer Host state.
      if (frame.state_revision === state.revision) send({type: 'frame', frame});
    } else if (['set_output', 'invoke', 'client_effect'].includes(message.kind)) {
      if (!Number.isSafeInteger(message.token) || message.token < 1) throw new Error('request_invalid');
      if (pending.size >= limits.action_pending) {
        send({type: 'local-result', token: message.token, payload: {ok: false, error: {code: 'pending_limit'}}});
        return vm.undefined;
      }
      const envelope = bridge(message.kind, message.payload);
      pending.set(envelope.request_id, message.token);
      send({type: 'envelope', envelope});
    } else throw new Error('message_invalid');
  } catch (_) {
    fail('invalid_program_message');
    throw new Error('invalid_program_message');
  }
  return vm.undefined;
}

function turn(action, budget) {
  deadline = performance.now() + budget;
  fault = null;
  emitted = 0;
  let jobs = 0;
  try {
    const result = action();
    if (result.error) {
      result.error.dispose();
      fail('program_error');
    } else result.value?.dispose();
    while (!fault && runtime.hasPendingJob()) {
      if (jobs >= limits.promise_jobs || performance.now() > deadline) { fail('job_limit'); break; }
      const step = runtime.executePendingJobs(Math.min(16, limits.promise_jobs - jobs));
      if (step.error) { step.error.dispose(); fail('program_error'); }
      else jobs += step.value;
    }
  } catch (_) { fail('engine_error'); }
  if (fault) send({type: 'failed', code: fault});
  return !fault;
}

function deliver(message) {
  return turn(() => {
    const value = vm.newString(JSON.stringify(message));
    try { return vm.callFunction(receiver, vm.undefined, value); }
    finally { value.dispose(); }
  }, limits.evaluation_ms);
}

self.onmessage = async event => {
  const message = event.data;
  if (message.type === 'boot') {
    if (initialized) return;
    initialized = true;
    try {
      identity = message.identity;
      state = parseAegisState(message.state);
      source = message.sourceText;
      const module = await newQuickJSWASMModuleFromVariant(variant);
      runtime = module.newRuntime();
      runtime.setMemoryLimit(limits.heap_bytes);
      runtime.setMaxStackSize(limits.stack_bytes);
      runtime.setInterruptHandler(() => {
        if (fault) return true;
        if (performance.now() > deadline) { fail('cpu_limit'); return true; }
        return false;
      });
      runtime.setModuleLoader(() => { throw new Error('module_denied'); });
      vm = runtime.newContext();
      const native = vm.newFunction('emit', emit);
      vm.setProp(vm.global, '__lpEmit', native);
      native.dispose();
      const context = vm.newString(JSON.stringify({state, environment: message.environment}));
      vm.setProp(vm.global, '__lpContext', context);
      context.dispose();
      deadline = performance.now() + limits.initialization_ms;
      const result = vm.evalCode(shim, 'littlepress-shim.js');
      if (result.error) { result.error.dispose(); throw new Error('shim_failed'); }
      receiver = result.value;
      send({type: 'ready'});
      turn(() => vm.evalCode(source, 'program.js', {type: 'global'}), limits.initialization_ms);
      source = null;
      send({type: 'ack', id: message.id});
    } catch (_) { send({type: 'failed', code: 'engine_initialization_failed'}); }
    return;
  }
  if (!vm || fault) return;
  try {
    if (message.type === 'state') {
      const next = parseAegisState(message.state);
      if (next.revision > state.revision) { state = next; deliver({kind: 'state', payload: state}); }
    } else if (message.type === 'input') {
      const input = parseAegisInput(message.input);
      if (input.revision === state.revision) deliver({kind: 'input', payload: input});
    } else if (message.type === 'result') {
      const envelope = parseAegisEnvelope(message.envelope);
      const token = pending.get(envelope.request_id);
      if (token !== undefined && envelope.kind === 'result') {
        pending.delete(envelope.request_id);
        deliver({kind: 'result', token, payload: envelope.payload});
      }
    } else if (message.type === 'local-result') {
      deliver({kind: 'result', token: message.token, payload: message.payload});
    } else if (message.type !== 'ping') throw new Error('message_invalid');
    send({type: 'ack', id: message.id});
  } catch (_) { send({type: 'failed', code: 'invalid_runtime_message'}); }
};
