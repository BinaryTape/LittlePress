import {mountAegis} from '@littlepress/ui-foundation-aegis';

const inline = new URLSearchParams(location.search).has('inline');
const runtimeOrigin = inline ? `${location.origin}/runtime` : __RUNTIME_ORIGIN__;
const statuses = [], listeners = new Set(), calls = [];
let handle, mode = 'succeeded', pending, enabled = true, sourceOverride, tamper = false, workerOverride;
let sourceReads = 0, runtimeReads = 0, actionTimeoutMs = 2000, consequence = 'none';
let environment = {theme:'light',locale:'en',reducedMotion:false};
const state = await fetch('/state.json').then(response => response.json());
const originalArtifact = await fetch('/artifact.json').then(response => response.json());
const originalSource = await fetch('/relationships.js').then(response => response.text());
const bytes = value => new TextEncoder().encode(value);
const hash = async value => [...new Uint8Array(await crypto.subtle.digest('SHA-256', value))].map(n => n.toString(16).padStart(2,'0')).join('');
const snapshot = () => structuredClone(state);
function update(value) {
  state.revision++;
  state.inputs.selectedDeviceId = value;
  document.getElementById('selection').value = value;
  document.getElementById('detail').textContent = state.inputs.devices.find(device => device.id === value)?.label ?? 'No selection';
  for (const listener of listeners) listener(snapshot());
}
async function mount() {
  handle?.dispose();
  statuses.length = 0;
  const sourceText = sourceOverride ?? originalSource;
  const source = bytes(sourceText);
  const artifact = structuredClone(originalArtifact);
  artifact.source.size_bytes = source.length;
  artifact.source.sha256 = await hash(source);
  if (sourceOverride?.includes('lp.openUrl')) artifact.client_effects = ['openUrl'];
  let variantManifest;
  if (workerOverride) {
    variantManifest = await fetch(`${runtimeOrigin}/manifest.json`).then(response => response.json());
    variantManifest.assets.worker_script.size_bytes = bytes(workerOverride).length;
    variantManifest.assets.worker_script.sha256 = await hash(bytes(workerOverride));
    variantManifest = bytes(JSON.stringify(variantManifest));
    artifact.runtime.manifest_sha256 = await hash(variantManifest);
  }
  handle = mountAegis(document.getElementById('program'), {
    artifact,
    policy: {enabled, runtimes:[artifact.runtime], surfaceActions:['device.open'], registeredActions:['device.open'], clientEffects:artifact.client_effects, fallbackText:'Use the device list while the diagram is unavailable.'},
    readSource: async () => { sourceReads++; return source; },
    readRuntimeAsset: async (_runtime,key,{signal,maxBytes}) => {
      runtimeReads++;
      if (workerOverride && key === 'worker.js') return bytes(workerOverride);
      if (variantManifest && key === 'manifest.json') return variantManifest;
      const response = await fetch(`${runtimeOrigin}/${key}`, {signal,credentials:'omit'});
      if (!response.ok) throw new Error('asset_unavailable');
      const data = new Uint8Array(await response.arrayBuffer());
      if (data.length > maxBytes) throw new Error('too_large');
      if (tamper && key === 'worker.js') data[0] ^= 1;
      return data;
    },
    bootstrapUrl:inline ? undefined : `${runtimeOrigin}/bootstrap.html`,
    stateBinding: {
      getSnapshot:snapshot,
      subscribe(listener) {listeners.add(listener); return () => listeners.delete(listener);},
      commitOutput(name,value,revision) {
        if (name !== 'selectedDeviceId' || revision !== state.revision || !state.inputs.devices.some(device => device.id === value)) throw new Error('output_rejected');
        update(value);
        return snapshot();
      },
    },
    actions: {'device.open': {
      consequence,
      describe: args => ({title:'Open device details', fields:[{arg:'deviceId', label:'Device',
        value:state.inputs.devices.find(device => device.id === args.deviceId)?.label ?? args.deviceId}]}),
      decode(args) {
        if (!args || typeof args !== 'object' || Object.keys(args).length !== 1 || typeof args.deviceId !== 'string') throw new Error('invalid_argument');
        return args;
      },
      authorize: args => state.inputs.devices.some(device => device.id === args.deviceId),
      async handle(args) {
        calls.push(structuredClone(args));
        if (mode === 'pending') return new Promise(resolve => {pending = resolve;});
        if (mode === 'failed') throw new Error('private business error must not cross');
        if (mode === 'cancelled') return {status:'cancelled'};
        return {status:'succeeded', value:{deviceId:args.deviceId}};
      },
      timeoutMs:actionTimeoutMs,
    }},
    environment,
    allowedOpenUrlOrigins:[location.origin],
    onStatus(value) { statuses.push(value); document.getElementById('status').textContent = JSON.stringify(value); },
  });
}
document.getElementById('selection').onchange = event => update(event.target.value);
document.getElementById('retry').onclick = () => handle.retry();
document.getElementById('pause').onclick = () => handle.pause();
document.getElementById('resume').onclick = () => handle.resume();
document.getElementById('remove').onclick = () => handle.dispose();
// Acceptance-only Host hooks. Neither SDK nor fixed runtime ships these controls.
globalThis.acceptance = {
  snapshot: () => ({state:snapshot(), statuses:structuredClone(statuses), calls:structuredClone(calls), sourceReads,runtimeReads}),
  useSource: async source => {sourceOverride = source; await mount();},
  setMode(value) {mode = value;},
  setActionTimeout: async value => {actionTimeoutMs=value;await mount();},
  setConsequence: async value => {consequence=value;await mount();},
  setEnvironment: async value => {environment=value;await mount();},
  complete(outcome) {pending?.(outcome);},
  externalSelect:update,
  setEnabled: async value => {enabled = value; await mount();},
  tamper: async value => {tamper = value; await mount();},
  retry: () => handle.retry(),
  pause: () => handle.pause(),
  resume: () => handle.resume(),
  setWorker: async value => {workerOverride=value;await mount();},
  setDevices(values) {state.inputs.devices=values;update(values[0]?.id ?? null);},
  dispose: () => handle.dispose(),
};
await mount();

// Browser-only multiple-instance fixture. Both handles use the public package API.
if (new URLSearchParams(location.search).has('multiple')) {
  const secondState = structuredClone(state);
  const secondListeners = new Set(), secondStatuses = [], secondCalls = [];
  const secondRoot = document.createElement('section');
  secondRoot.id = 'program-second';
  secondRoot.setAttribute('aria-label', 'Second interactive relationship diagram');
  document.querySelector('main').append(secondRoot);
  const secondSnapshot = () => structuredClone(secondState);
  const secondUpdate = value => {
    secondState.revision++;
    secondState.inputs.selectedDeviceId = value;
    for (const listener of secondListeners) listener(secondSnapshot());
  };
  const secondHandle = mountAegis(secondRoot, {
    artifact:structuredClone(originalArtifact),
    policy:{enabled:true,runtimes:[originalArtifact.runtime],surfaceActions:['device.open'],registeredActions:['device.open'],clientEffects:[],fallbackText:'Use the device list while the diagram is unavailable.'},
    readSource:async () => bytes(originalSource),
    readRuntimeAsset:async (_runtime,key,{signal,maxBytes}) => {
      const response = await fetch(`${runtimeOrigin}/${key}`,{signal,credentials:'omit'});
      if (!response.ok) throw new Error('asset_unavailable');
      const data = new Uint8Array(await response.arrayBuffer());
      if (data.length > maxBytes) throw new Error('asset_too_large');
      return data;
    },
    bootstrapUrl:inline ? undefined : `${runtimeOrigin}/bootstrap.html`,
    stateBinding:{
      getSnapshot:secondSnapshot,
      subscribe(listener) {secondListeners.add(listener);return () => secondListeners.delete(listener);},
      commitOutput(name,value,revision) {
        if (name !== 'selectedDeviceId' || revision !== secondState.revision ||
          !secondState.inputs.devices.some(device => device.id === value)) throw new Error('output_rejected');
        secondUpdate(value);
        return secondSnapshot();
      },
    },
    actions:{'device.open':{
      consequence: "none",
      decode(args) {
        if (!args || typeof args !== 'object' || Object.keys(args).length !== 1 || typeof args.deviceId !== 'string') throw new Error('invalid_argument');
        return args;
      },
      authorize:args => secondState.inputs.devices.some(device => device.id === args.deviceId),
      async handle(args) {secondCalls.push(structuredClone(args));return {status:'succeeded',value:{deviceId:args.deviceId}};},
      timeoutMs:2000,
    }},
    environment,
    onStatus(value) {secondStatuses.push(value);},
  });
  globalThis.multipleAcceptance = {
    snapshot:() => ({first:acceptance.snapshot(),second:{state:secondSnapshot(),statuses:structuredClone(secondStatuses),calls:structuredClone(secondCalls)}}),
    selectSecond:secondUpdate,
    retryFirst:() => handle.retry(),
    remountFirst:() => mount(),
    disposeFirst:() => handle.dispose(),
    retrySecond:() => secondHandle.retry(),
    disposeSecond:() => secondHandle.dispose(),
  };
}
