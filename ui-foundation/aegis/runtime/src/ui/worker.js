import variant from '@jitl/quickjs-singlefile-browser-release-sync';
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten';
import { parseAegisUiEnvelope as parseEnvelope, parseAegisState, parseAegisUiEnvironment } from '@littlepress/ui-foundation-contracts/aegis-ui-runtime';
import { UI_LIMITS as limits } from './catalog.js';
import { createUiSession } from './session.js';

// Only this fixed module has Worker APIs. The delivered program and the fixed in-realm
// code both execute inside QuickJS and reach the page only as checked operations.
/* global __LP_UI_GUEST_SOURCE__ */
let session, identity, state, initialized = false, sequence = 0;
const pending = new Map();
const send = message => self.postMessage(message);
const bridge = (kind, payload) => parseEnvelope({ ...identity, request_id: `guest-${++sequence}`, kind, payload });

function onRequest(message) {
  if (pending.size >= limits.requests_per_turn) {
    send({ type: 'local-result', token: message.token, payload: { ok: false, error: { code: 'pending_limit' } } });
    return;
  }
  const envelope = bridge(message.kind, message.payload);
  pending.set(envelope.request_id, message.token);
  send({ type: 'envelope', envelope });
}
function reply(id, turn) {
  if (!turn.ok) { send({ type: 'failed', code: turn.code, detail: turn.detail, logs: turn.logs }); return; }
  send({ type: 'turn', id, ops: turn.ops, wants: turn.wants, ms: turn.ms, logs: turn.logs });
}

self.onmessage = async event => {
  const message = event.data;
  if (message.type === 'boot') {
    if (initialized) return;
    initialized = true;
    try {
      identity = message.identity;
      state = parseAegisState(message.state);
      const module = await newQuickJSWASMModuleFromVariant(variant);
      session = createUiSession(module, {
        guestSource: __LP_UI_GUEST_SOURCE__,
        onRequest,
        onReport: report => send({ type: 'envelope', envelope: bridge('report', report) }),
      });
      send({ type: 'ready' });
      reply(message.id, session.boot({ programSource: message.sourceText, state, environment: message.environment, viewport: message.viewport }));
    } catch (_) { send({ type: 'failed', code: 'engine_initialization_failed' }); }
    return;
  }
  if (!session || session.failed) return;
  try {
    let delivery = null;
    if (message.type === 'state') {
      const next = parseAegisState(message.state);
      if (next.revision > state.revision) { state = next; delivery = { kind: 'state', payload: state }; }
    } else if (message.type === 'event') {
      delivery = { kind: 'event', path: message.path, type: message.event, data: message.data, nodes: message.nodes, viewport: message.viewport };
    } else if (message.type === 'frame') {
      delivery = { kind: 'frame', now: message.now, animate: message.animate, viewport: message.viewport };
    } else if (message.type === 'environment') {
      delivery = { kind: 'environment', payload: parseAegisUiEnvironment(message.environment) };
    } else if (message.type === 'layout') {
      delivery = { kind: 'layout', nodes: message.nodes, viewport: message.viewport };
    } else if (message.type === 'result') {
      const envelope = parseEnvelope(message.envelope);
      const token = pending.get(envelope.request_id);
      if (token !== undefined && envelope.kind === 'result') {
        pending.delete(envelope.request_id);
        delivery = { kind: 'result', token, payload: envelope.payload };
      }
    } else if (message.type === 'local-result') {
      delivery = { kind: 'result', token: message.token, payload: message.payload };
    } else throw new Error('message_invalid');
    if (delivery) reply(message.id, session.deliver(delivery));
    else send({ type: 'turn', id: message.id, ops: [], wants: null, ms: 0 });
  } catch (_) { send({ type: 'failed', code: 'invalid_runtime_message' }); }
};
