import { PROGRAM_RUNTIME_LIMITS as limits, parseAegisEnvelope, parseAegisState } from '@littlepress/ui-foundation-contracts/aegis-runtime';

// The installed bootstrap is trusted application code. Its only dynamic script
// is the manifest-verified fixed display payload supplied by the Host SDK.
const params = new URLSearchParams(document.currentScript?.getAttribute('data-lp-bootstrap') ?? location.hash.slice(1));
const nonce = params.get('nonce');
const transport = params.get('transport');
let send, launch, scriptUrl, receiver, stopped = false;
const queued = [];
const encoder = new TextEncoder();
const isIdentity = identity => {
  try { parseAegisEnvelope({...identity, request_id: 'bootstrap-check', kind: 'ready', payload: {}}); return true; }
  catch (_) { return false; }
};
function failed(code) {
  if (stopped) return;
  stopped = true;
  if (scriptUrl) URL.revokeObjectURL(scriptUrl);
  if (launch) send?.({...launch.identity, request_id: 'bootstrap-failure', kind: 'failed', payload: {code}});
}
function receive(message) {
  if (stopped || !message || typeof message !== 'object') return;
  if (message.type === 'lp-launch') {
    if (launch) return;
    try {
      if (!isIdentity(message.identity)) throw new Error('identity_invalid');
      launch = message;
      for (const key of ['sourceText', 'displaySource', 'workerSource']) {
        const cap = key === 'sourceText' ? 1048576 : limits.runtime_bytes;
        if (typeof message[key] !== 'string' || !message[key].length || message[key].length > cap || encoder.encode(message[key]).length > cap) throw new Error('launch_size');
      }
      if (encoder.encode(message.displaySource).length + encoder.encode(message.workerSource).length > limits.runtime_bytes) throw new Error('launch_size');
      message.state = parseAegisState(message.state);
      const script = document.createElement('script');
      scriptUrl = URL.createObjectURL(new Blob([message.displaySource], {type: 'text/javascript'}));
      script.src = scriptUrl;
      script.onerror = () => failed('display_load_failed');
      script.onload = () => {
        URL.revokeObjectURL(scriptUrl);
        scriptUrl = null;
        const start = globalThis.__littlepressStart;
        delete globalThis.__littlepressStart;
        if (typeof start !== 'function') { failed('display_load_failed'); return; }
        try {
          receiver = start(message, send);
          for (const item of queued.splice(0)) receiver(item);
        } catch (_) { failed('display_initialization_failed'); }
      };
      document.head.append(script);
    } catch (_) { failed('invalid_launch'); }
    return;
  }
  try {
    const envelope = parseAegisEnvelope(message);
    if (!launch || !Object.keys(launch.identity).every(key => envelope[key] === launch.identity[key])) return;
    if (receiver) receiver(envelope);
    else if (queued.length < limits.action_pending) queued.push(envelope);
    else failed('pending_limit');
  } catch (_) { failed('invalid_runtime_message'); }
}
const ready = {type: 'lp-bootstrap-ready', nonce, bridge_version: 1};
if (typeof nonce !== 'string' || nonce.length < 1 || nonce.length > 160) {
  stopped = true;
} else if (transport === 'web' && parent !== window) {
  const connect = event => {
    if (send || event.source !== parent || event.data?.type !== 'lp-connect' || event.data.nonce !== nonce || event.ports.length !== 1) return;
    removeEventListener('message', connect);
    const port = event.ports[0];
    send = message => port.postMessage(message);
    port.onmessage = event => receive(event.data);
    port.onmessageerror = () => failed('transport_failed');
    port.start();
  };
  addEventListener('message', connect);
  parent.postMessage(ready, '*');
} else if (transport === 'android' && globalThis.LittlePressAegisNative) {
  const native = globalThis.LittlePressAegisNative;
  native.onmessage = event => { try { receive(JSON.parse(event.data)); } catch (_) { failed('transport_failed'); } };
  send = message => native.postMessage(JSON.stringify(message));
  send(ready);
} else if (transport === 'ios' && globalThis.webkit?.messageHandlers?.littlepressProgram) {
  const native = globalThis.webkit.messageHandlers.littlepressProgram;
  globalThis.__littlepressNativeReceive = receive;
  send = message => {
    try { Promise.resolve(native.postMessage(message)).then(reply => { if (reply) receive(reply); }).catch(() => failed('transport_failed')); }
    catch (_) { failed('transport_failed'); }
  };
  send(ready);
}
