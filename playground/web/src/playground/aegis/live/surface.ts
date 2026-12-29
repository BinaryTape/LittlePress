// The area where generated programs run. One program at a time: a new one replaces the old.
// Mounting goes through the same SDK entry a customer App uses (admission, sandboxed frame,
// QuickJS Worker); this file only supplies the Host side: state, actions and events.

import { mountAegis } from '@littlepress/aegis';

export interface HostMeta {
  inputs?: Record<string, { type: string; nullable?: boolean }>;
  outputs?: Record<string, { type: string; nullable?: boolean }>;
  actions?: Record<string, 'none' | 'confirm'>;
  state?: { revision: number; inputs: Record<string, unknown> };
}
export interface RuntimePin { id: string; version: string; manifest_sha256: string }
/**
 * `runtime` is the runtime the checker ran the program on; without one the page's default runs it.
 * `scene_scripts`: the program draws a scene with three.js itself, which this page asked for.
 */
export interface ArtifactFile { program: string; sha256: string; host_meta: HostMeta | null; runtime?: RuntimePin | null; scene_scripts?: boolean }
export type SurfaceEvent = { kind: 'report' | 'output' | 'action'; name: string; data: unknown };
export type SurfaceStatus = { status: string; code?: string };

export interface Surface {
  /** Fetches, verifies and mounts the program of one job. Resolves once mounting has begun. */
  show(jobId: string, artifactUrl: string): Promise<void>;
  /** The fast path: push a new Host input into the running program. False if there is none. */
  setInput(name: string, value: unknown): boolean;
  readonly jobId: string | null;
  clear(): void;
}

const bytesOf = (text: string) => new TextEncoder().encode(text);
const hex = async (bytes: Uint8Array) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource))].map(byte => byte.toString(16).padStart(2, '0')).join('');
async function fetchBytes(url: string, credentials: RequestCredentials, signal?: AbortSignal): Promise<Uint8Array> {
  const response = await fetch(url, { signal, credentials, cache: 'no-store' });
  if (!response.ok) throw new Error(`Could not read ${url} (${response.status})`);
  return new Uint8Array(await response.arrayBuffer());
}

export function createSurface(
  container: HTMLElement,
  options: {
    environment: { theme: 'light' | 'dark'; locale: string; reducedMotion: boolean };
    /** Where the page serves the runtime files, ending in a slash. Default: `runtime/`. */
    runtimeBase?: string;
    /** The manifest digest the page was built with; the runtime is refused if it differs. */
    manifestSha256?: string;
    /**
     * Other runtime versions the page serves, under `<runtimeBase><version>/`, with the manifest
     * digest it was built with for each. A program checked on one of them runs on it.
     */
    versions?: Record<string, string>;
    /** How the page's own requests are sent. A signed-in site needs `same-origin`. */
    credentials?: RequestCredentials;
    onEvent(jobId: string, event: SurfaceEvent): void;
    onStatus(jobId: string, status: SurfaceStatus): void;
  },
): Surface {
  let current: { jobId: string; handle: { dispose(): void }; setInput(name: string, value: unknown): boolean } | null = null;
  let turn = 0;
  const runtimeBase = options.runtimeBase ?? 'runtime/';
  const credentials = options.credentials ?? 'omit';

  // The runtime files are copied next to the page at build time. They never change while the
  // page is open, so each is fetched once and every later program reuses the bytes; the SDK
  // still checks them against the manifest on every mount. `''` is the default runtime.
  const runtimeFiles = new Map<string, Promise<Uint8Array>>();
  const runtimeFile = (folder: string, key: string) => {
    let file = runtimeFiles.get(`${folder}${key}`);
    if (!file) {
      file = fetchBytes(`${runtimeBase}${folder}${key}`, credentials);
      runtimeFiles.set(`${folder}${key}`, file);
      file.catch(() => runtimeFiles.delete(`${folder}${key}`));
    }
    return file;
  };
  const pins = new Map<string, Promise<RuntimePin & { folder: string }>>();
  const runtime = (version?: string) => {
    // A version the page has no folder for is the default one, or else refused below.
    const folder = version && options.versions?.[version] ? `${version}/` : '';
    let pin = pins.get(folder);
    if (!pin) {
      pin = (async () => {
        const manifest = await runtimeFile(folder, 'manifest.json');
        const parsed = JSON.parse(new TextDecoder().decode(manifest));
        // Start fetching the rest now, before the first program asks for them.
        for (const asset of Object.values(parsed.assets ?? {}) as { asset_key?: string }[]) if (asset.asset_key) void runtimeFile(folder, asset.asset_key);
        const digest = await hex(manifest);
        const expected = folder ? options.versions?.[version!] : options.manifestSha256;
        if (expected && expected !== digest) throw new Error('The runtime files do not match this page.');
        return { id: parsed.runtime_id as string, version: parsed.runtime_version as string, manifest_sha256: digest, folder };
      })();
      pins.set(folder, pin);
      pin.catch(() => pins.delete(folder));
    }
    return pin;
  };
  void runtime().catch(() => undefined);

  const clear = () => {
    turn++;
    current?.handle.dispose();
    current = null;
    container.replaceChildren();
  };

  return {
    get jobId() { return current?.jobId ?? null; },
    clear,
    setInput(name, value) { return current ? current.setInput(name, value) : false; },
    async show(jobId, artifactUrl) {
      const mine = ++turn;
      const response = await fetch(artifactUrl, { credentials, cache: 'no-store' });
      if (!response.ok) throw new Error(`Could not read the program (${response.status})`);
      const file = (await response.json()) as ArtifactFile;
      const source = bytesOf(file.program);
      // The digest travels with the program so a swapped body is caught before anything runs.
      if ((await hex(source)) !== file.sha256) throw new Error('The program does not match its digest.');
      // The program runs on the runtime it was checked on, and only on the very files checked.
      const { folder, ...pin } = await runtime(file.runtime?.version);
      if (file.runtime && (file.runtime.id !== pin.id || file.runtime.version !== pin.version || file.runtime.manifest_sha256 !== pin.manifest_sha256)) {
        throw new Error('The program was checked on other runtime files than this page has.');
      }
      if (mine !== turn) return;
      current?.handle.dispose();
      current = null;
      container.replaceChildren();

      const meta = file.host_meta ?? {};
      const actions = meta.actions ?? {};
      const state = structuredClone(meta.state ?? { revision: 0, inputs: {} });
      const listeners = new Set<(snapshot: unknown) => void>();
      const publish = () => { for (const listener of listeners) listener(structuredClone(state)); };
      const artifact = {
        schema_version: '1.0', artifact_id: `job-${jobId}`.slice(0, 64), artifact_revision: 1, bridge_version: 1, runtime: pin,
        source: { asset_key: 'program.js', media_type: 'text/javascript', size_bytes: source.length, sha256: file.sha256 },
        dependencies: [], inputs: meta.inputs ?? {}, outputs: meta.outputs ?? {},
        required_actions: Object.keys(actions), client_effects: [],
        fallback: { text: 'The program is unavailable.' },
      };
      const registrations = Object.fromEntries(Object.entries(actions).map(([name, consequence]) => [name, {
        consequence: consequence === 'confirm' ? 'confirm' as const : 'none' as const,
        decode: (args: unknown) => args,
        authorize: () => true,
        describe: (args: unknown) => ({
          title: name,
          fields: Object.entries((args ?? {}) as Record<string, unknown>).map(([arg, value]) => ({ arg, label: arg, value: typeof value === 'string' ? value : JSON.stringify(value) })),
        }),
        // The demo Host has nothing real behind an action: it tells the agent and reports success.
        handle: async (args: unknown) => { options.onEvent(jobId, { kind: 'action', name, data: args }); return { status: 'succeeded' as const, value: null }; },
        timeoutMs: 10000,
      }]));
      const mount = document.createElement('div');
      container.append(mount);
      const handle = mountAegis(mount, {
        artifact,
        policy: { enabled: true, runtimes: [pin], surfaceActions: Object.keys(actions), registeredActions: Object.keys(actions), clientEffects: [], fallbackText: 'The program is unavailable.' },
        readSource: async () => source,
        readRuntimeAsset: async (_runtime, key, { maxBytes }) => {
          const data = await runtimeFile(folder, key);
          if (data.length > maxBytes) throw new Error('too_large');
          return data;
        },
        stateBinding: {
          getSnapshot: () => structuredClone(state),
          subscribe(listener: (snapshot: unknown) => void) { listeners.add(listener); return () => listeners.delete(listener); },
          commitOutput(name: string, value: unknown, expectedRevision: number) {
            if (expectedRevision !== state.revision) throw new Error('stale_revision');
            state.revision++;
            if (name in (meta.inputs ?? {})) state.inputs[name] = value;
            publish();
            options.onEvent(jobId, { kind: 'output', name, data: value });
            return structuredClone(state);
          },
        } as never,
        actions: registrations as never,
        environment: options.environment,
        sceneScripts: file.scene_scripts === true,
        onStatus: status => options.onStatus(jobId, status as SurfaceStatus),
        onReport: report => options.onEvent(jobId, { kind: 'report', name: report.name, data: report.data }),
      });
      current = {
        jobId,
        handle,
        setInput(name, value) {
          if (!(name in (meta.inputs ?? {}))) return false;
          state.revision++;
          state.inputs[name] = value;
          publish();
          return true;
        },
      };
    },
  };
}
