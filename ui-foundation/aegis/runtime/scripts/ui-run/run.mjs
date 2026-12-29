// A page that mounts one compiled program with the real SDK entry, the way a customer
// App does: admission, sandboxed frame, QuickJS Worker. Used for local viewing and by the
// evaluation tool. Query: program=<url> [meta=<url>] [theme=dark] [locale=zh] [width=390]
// [appearance=<url of an appearance JSON>] [scripts=1] lets `<ThreeScene>` run its own code. `__lpSetEnvironment(environment)` sends a new environment.
import { mountAegis } from '@littlepress/aegis';

const query = new URLSearchParams(location.search);
const programUrl = query.get('program');
const theme = query.get('theme') === 'dark' ? 'dark' : 'light';
const locale = query.get('locale') ?? 'en';
document.body.dataset.theme = theme;
if (query.get('width')) document.querySelector('main').style.setProperty('--width', `${Number(query.get('width'))}px`);
const statusLine = document.getElementById('status'), logBox = document.getElementById('log');
const started = performance.now();
const run = { status: 'loading', statuses: [], reports: [], calls: [], outputs: [], moduleFailures: [], state: null };
globalThis.__lpRun = run;
const note = text => { logBox.textContent += `${text}\n`; };
const bytesOf = text => new TextEncoder().encode(text);
const sha256 = async bytes => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(byte => byte.toString(16).padStart(2, '0')).join('');
const fetchBytes = async (url, signal) => {
  const response = await fetch(url, { signal, credentials: 'omit', cache: 'no-store' });
  if (!response.ok) throw new Error(`Could not read ${url}`);
  return new Uint8Array(await response.arrayBuffer());
};

async function main() {
  if (!programUrl) { statusLine.textContent = 'Add ?program=<compiled program url>'; return; }
  const source = await fetchBytes(programUrl);
  // Optional description of the Host side: declared ports, actions and the starting state.
  const meta = query.get('meta') ? JSON.parse(new TextDecoder().decode(await fetchBytes(query.get('meta')))) : {};
  const manifest = await fetchBytes('runtime/manifest.json');
  const manifestJson = JSON.parse(new TextDecoder().decode(manifest));
  const runtime = { id: manifestJson.runtime_id, version: manifestJson.runtime_version, manifest_sha256: await sha256(manifest) };
  const actions = meta.actions ?? {};
  const artifact = {
    schema_version: '1.0', artifact_id: 'run', artifact_revision: 1, bridge_version: 1, runtime,
    source: { asset_key: 'program.js', media_type: 'text/javascript', size_bytes: source.length, sha256: await sha256(source) },
    dependencies: [], inputs: meta.inputs ?? {}, outputs: meta.outputs ?? {},
    required_actions: Object.keys(actions), client_effects: [],
    fallback: { text: 'The program is unavailable.' },
  };
  const state = structuredClone(meta.state ?? { revision: 0, inputs: {} });
  run.state = state;
  const listeners = new Set();
  const publish = () => { for (const listener of listeners) listener(structuredClone(state)); };
  // The evaluation tool changes Host inputs through this hook.
  globalThis.__lpSetInput = (name, value) => { state.revision++; state.inputs[name] = value; publish(); };
  const registrations = Object.fromEntries(Object.entries(actions).map(([name, consequence]) => [name, {
    consequence: consequence === 'confirm' ? 'confirm' : 'none',
    decode: args => args,
    authorize: () => true,
    describe: args => ({ title: name, fields: Object.entries(args ?? {}).map(([arg, value]) => ({ arg, label: arg, value: typeof value === 'string' ? value : JSON.stringify(value) })) }),
    handle: async args => { run.calls.push({ name, args, t: performance.now() - started }); note(`action ${name} ${JSON.stringify(args)}`); return { status: 'succeeded', value: null }; },
    timeoutMs: 10000,
  }]));
  const appearance = query.get('appearance') ? JSON.parse(new TextDecoder().decode(await fetchBytes(query.get('appearance')))) : undefined;
  const handle = mountAegis(document.getElementById('program'), {
    artifact,
    policy: { enabled: true, runtimes: [runtime], surfaceActions: Object.keys(actions), registeredActions: Object.keys(actions), clientEffects: [], fallbackText: 'The program is unavailable.' },
    readSource: async () => source,
    readRuntimeAsset: async (_runtime, key, { signal, maxBytes }) => {
      const data = await fetchBytes(`runtime/${key}`, signal);
      if (data.length > maxBytes) throw new Error('too_large');
      return data;
    },
    stateBinding: {
      getSnapshot: () => structuredClone(state),
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      commitOutput(name, value, expectedRevision) {
        if (expectedRevision !== state.revision) throw new Error('stale_revision');
        run.outputs.push({ name, value, t: performance.now() - started });
        note(`output ${name} ${JSON.stringify(value)}`);
        state.revision++;
        if (name in (meta.inputs ?? {})) state.inputs[name] = value;
        publish();
        return structuredClone(state);
      },
    },
    actions: registrations,
    sceneScripts: query.get('scripts') === '1',
    environment: { theme, locale, reducedMotion: false, ...(appearance ? { appearance } : {}) },
    onStatus: status => {
      run.status = status.status;
      run.statuses.push({ ...status, t: performance.now() - started });
      statusLine.textContent = status.status === 'ready' ? '' : status.status === 'failed' ? `failed: ${status.code}` : status.status;
    },
    onReport: report => { run.reports.push({ ...report, t: performance.now() - started }); note(`report ${report.name} ${JSON.stringify(report.data)}`); },
    onModuleFailure: failure => { run.moduleFailures.push(failure); note(`module ${failure.module} ${failure.code}`); },
  });
  globalThis.__lpSetEnvironment = environment => handle.updateEnvironment(environment);
}
main().catch(error => { run.status = 'failed'; run.statuses.push({ status: 'failed', code: 'run_page_error', t: performance.now() - started }); statusLine.textContent = String(error?.message ?? error); });
