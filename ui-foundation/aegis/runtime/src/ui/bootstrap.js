import * as contractModule from '@littlepress/contracts/aegis-ui-runtime';

/* global __LP_DISPLAY_INTEGRITY__ */
const { AEGIS_UI_HOST_LIMITS: limits, parseAegisUiEnvelope: parseEnvelope, parseAegisState } = contractModule;
const contracts = Object.freeze({ ...contractModule });

// The installed bootstrap is trusted application code. The only scripts it starts are the
// manifest-verified fixed display and the on-demand modules supplied by the Host SDK.
const params = new URLSearchParams(document.currentScript?.getAttribute('data-lp-bootstrap') ?? location.hash.slice(1));
const nonce = params.get('nonce');
const transport = params.get('transport');
let inline = true;
let send, launch, scriptUrl, receiver, stopped = false, imageLimits = null, canSaveImage = false, imageBytesReceived = 0;
const queued = [], modules = new Map(), images = new Map();
const encoder = new TextEncoder();
const IMAGE_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const posInt = value => Number.isSafeInteger(value) && value >= 1;
function parseImageLimits(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!posInt(raw.max_bytes) || !posInt(raw.total_bytes) || !posInt(raw.max_pixels)
    || !posInt(raw.max_side) || !posInt(raw.max_keys) || !posInt(raw.max_nodes)) return null;
  if (!Array.isArray(raw.media_types) || !raw.media_types.length || raw.media_types.length > 3) return null;
  if (raw.media_types.some(type => typeof type !== 'string' || !ALLOWED_IMAGE_TYPES.has(type))) return null;
  return Object.freeze({
    max_bytes: raw.max_bytes, total_bytes: raw.total_bytes, max_pixels: raw.max_pixels,
    max_side: raw.max_side, max_keys: raw.max_keys, max_nodes: raw.max_nodes,
    media_types: Object.freeze([...raw.media_types]),
  });
}
function decodeImageBytes(message, maxBytes) {
  if (message.bytes instanceof Uint8Array) {
    const length = message.bytes.byteLength;
    return length >= 1 && length <= maxBytes ? message.bytes : null;
  }
  if (typeof message.data_base64 === 'string' && message.data_base64.length) {
    if (message.data_base64.length > Math.ceil(maxBytes / 3) * 4 + 4) return null;
    try {
      const binary = atob(message.data_base64);
      if (!binary.length || binary.length > maxBytes) return null;
      const out = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index++) out[index] = binary.charCodeAt(index);
      return out;
    } catch (_) { return null; }
  }
  return null;
}
function encodeBase64(bytes) {
  let binary = '';
  const step = 0x8000;
  for (let index = 0; index < bytes.length; index += step) {
    const slice = bytes.subarray(index, Math.min(index + step, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}
const isIdentity = identity => {
  try { parseEnvelope({ ...identity, request_id: 'bootstrap-check', kind: 'ready', payload: {} }); return true; }
  catch (_) { return false; }
};
function failed(code) {
  if (stopped) return;
  stopped = true;
  if (scriptUrl) URL.revokeObjectURL(scriptUrl);
  for (const waiting of modules.values()) waiting.reject(new Error(code));
  modules.clear();
  for (const waiting of images.values()) if (!waiting.done) { waiting.done = true; waiting.reject(new Error(code)); }
  images.clear();
  if (launch) send?.({ ...launch.identity, request_id: 'bootstrap-failure', kind: 'failed', payload: { code } });
}
/** Asks the Host for one module listed in the manifest. The Host verifies its bytes first. */
function loadModule(assetKey) {
  if (stopped || typeof assetKey !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(assetKey)) return Promise.reject(new Error('module_unavailable'));
  const existing = modules.get(assetKey);
  if (existing) return existing.promise;
  const waiting = {};
  waiting.promise = new Promise((resolve, reject) => { waiting.resolve = resolve; waiting.reject = reject; });
  modules.set(assetKey, waiting);
  send({ type: 'lp-module-request', nonce, asset_key: assetKey });
  return waiting.promise;
}
/**
 * Asks the Host for one answer-authorized raster image by opaque key (`2.1.0+`).
 * Uses the verified resource channel outside the 32 KiB business JSON envelope bridge.
 */
function loadImage(imageKey) {
  if (stopped || !imageLimits || typeof imageKey !== 'string' || !IMAGE_KEY.test(imageKey)) return Promise.reject(new Error('image_unavailable'));
  const existing = images.get(imageKey);
  if (existing) return existing.promise;
  if (images.size >= imageLimits.max_keys) return Promise.reject(new Error('image_unavailable'));
  const waiting = { done: false };
  waiting.promise = new Promise((resolve, reject) => { waiting.resolve = resolve; waiting.reject = reject; });
  images.set(imageKey, waiting);
  send({ type: 'lp-image-request', nonce, image_key: imageKey });
  return waiting.promise;
}
/**
 * Hands one Display-encoded canvas PNG to the Host over the independent resource channel (`2.1.0+`).
 * Fire-and-forget: never returns a file path or save outcome back to the display or QuickJS.
 */
function saveImage({ filename, mediaType, bytes }) {
  if (stopped || !canSaveImage || !imageLimits || mediaType !== 'image/png') return false;
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 1 || bytes.byteLength > imageLimits.max_bytes) return false;
  const name = typeof filename === 'string' && filename.length ? filename.slice(0, 128) : 'image.png';
  if (transport === 'web') {
    const owned = new Uint8Array(bytes);
    send({ type: 'lp-image-save', nonce, filename: name, media_type: 'image/png', bytes: owned }, [owned.buffer]);
    return true;
  }
  send({ type: 'lp-image-save', nonce, filename: name, media_type: 'image/png', data_base64: encodeBase64(bytes) });
  return true;
}
function receive(message) {
  if (stopped || !message || typeof message !== 'object') return;
  if (message.type === 'lp-launch') {
    if (launch) return;
    try {
      if (!isIdentity(message.identity)) throw new Error('identity_invalid');
      launch = message;
      // A native Host serves the verified display and worker beside this page, so its launch
      // carries neither. The Web Host's page has no address of its own and sends both texts.
      inline = message.displaySource !== undefined || message.workerSource !== undefined;
      if (!inline && transport === 'web') throw new Error('launch_sources');
      for (const key of inline ? ['sourceText', 'displaySource', 'workerSource'] : ['sourceText']) {
        const cap = key === 'sourceText' ? 1048576 : limits.runtime_bytes;
        const text = message[key];
        // UTF-8 takes at most 3 bytes per UTF-16 unit: encode only when that bound passes the cap.
        if (typeof text !== 'string' || !text.length || text.length > cap || (text.length * 3 > cap && encoder.encode(text).length > cap)) throw new Error('launch_size');
      }
      message.state = parseAegisState(message.state);
      // Paint the Host's background at once, so the page does not flash white before the
      // display's stylesheet arrives. The display replaces it with its checked look.
      const background = message.environment?.appearance?.color?.bg;
      if (typeof background === 'string' && /^#(?:[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/.test(background)) document.documentElement.style.backgroundColor = background;
      message.loadModule = loadModule;
      imageLimits = parseImageLimits(message.imageLimits);
      canSaveImage = message.canSaveImage === true && imageLimits !== null;
      message.imageLimits = imageLimits;
      message.canSaveImage = canSaveImage;
      // The program's own scene code runs as a browser script, so only a Host that said so gets it.
      message.canRunSceneScripts = message.canRunSceneScripts === true;
      message.loadImage = loadImage;
      message.saveImage = saveImage;
      const script = document.createElement('script');
      if (inline) {
        scriptUrl = URL.createObjectURL(new Blob([message.displaySource], { type: 'text/javascript' }));
        script.src = scriptUrl;
      } else {
        script.src = new URL('display.js', location.href).href;
        script.integrity = __LP_DISPLAY_INTEGRITY__;
        script.crossOrigin = 'anonymous';
      }
      // The display uses this page's contract parsers rather than bundling its own copy.
      globalThis.__littlepressContracts = contracts;
      script.onerror = () => {
        delete globalThis.__littlepressContracts;
        failed('display_load_failed');
      };
      script.onload = () => {
        if (scriptUrl) URL.revokeObjectURL(scriptUrl);
        scriptUrl = null;
        delete globalThis.__littlepressContracts;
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
  if (message.type === 'lp-module') {
    const waiting = modules.get(message.asset_key);
    if (!waiting) return;
    if (typeof message.source === 'string' && message.source.length && message.source.length <= limits.runtime_bytes) waiting.resolve(message.source);
    else { modules.delete(message.asset_key); waiting.reject(new Error('module_unavailable')); }
    return;
  }
  if (message.type === 'lp-image') {
    const waiting = images.get(message.image_key);
    if (!waiting || waiting.done || !imageLimits) return;
    waiting.done = true;
    const mediaType = typeof message.media_type === 'string' && imageLimits.media_types.includes(message.media_type) ? message.media_type : null;
    const bytes = mediaType ? decodeImageBytes(message, imageLimits.max_bytes) : null;
    if (bytes && imageBytesReceived + bytes.byteLength <= imageLimits.total_bytes) {
      imageBytesReceived += bytes.byteLength;
      waiting.resolve({ bytes, mediaType });
    } else {
      waiting.reject(new Error('image_unavailable'));
    }
    return;
  }
  try {
    const envelope = parseEnvelope(message);
    if (!launch || !Object.keys(launch.identity).every(key => envelope[key] === launch.identity[key])) return;
    if (receiver) receiver(envelope);
    else if (queued.length < limits.action_pending) queued.push(envelope);
    else failed('pending_limit');
  } catch (_) { failed('invalid_runtime_message'); }
}
const ready = { type: 'lp-bootstrap-ready', nonce, bridge_version: 1 };
if (typeof nonce !== 'string' || nonce.length < 1 || nonce.length > 160) {
  stopped = true;
} else if (transport === 'web' && parent !== window) {
  const connect = event => {
    if (send || event.source !== parent || event.data?.type !== 'lp-connect' || event.data.nonce !== nonce || event.ports.length !== 1) return;
    removeEventListener('message', connect);
    const port = event.ports[0];
    send = (message, transfer) => (transfer ? port.postMessage(message, transfer) : port.postMessage(message));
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
