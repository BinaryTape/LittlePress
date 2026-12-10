// Check an LP-MDX script block with the Aegis UI checker and describe the program it delivers.
// Ported from generation/src/littlepress_generation/answer/scripts.py.
//
// The Python port starts `generation/aegis-check/scripts/ui-check.mjs` in a child process. Here the same
// checker, `checkUiProgram` from `@littlepress/generation-aegis-check/ui`, runs in this process;
// the verdicts are the ones the CLI prints. A program it passes is delivered as compiled
// JavaScript, described by an AegisArtifact manifest that pins the runtime it was checked
// against: `2.1.0` when the program uses Host-authorized images (`HostImage` or an `lp-image`
// element), `2.2.0` when it uses the cinematic 3D scene, `2.3.0` when it also uses instanced meshes or scene reflections, `2.0.0` otherwise; the checker decides which. Results are cached by the program's SHA-256; only a verdict is cached (passed,
// refused, or ran out of time), a checker that could not run is asked again next time.
//
// Limit: an in-process check cannot be killed. `timeoutSeconds` stops waiting for the verdict
// and reports `timeout`, but a runaway trial keeps its thread until the checker's own limits end it.

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { prepareAegisArtifact } from '@littlepress/contracts/aegis';

/** Most script blocks one answer runs (`MAX_ANSWER_SCRIPTS` in the Foundation contracts). */
export const MAX_SCRIPT_BLOCKS = 3;
/** The runtime script blocks run in; the checker reports the exact manifest it checked against. */
export const RUNTIME_ID = 'aegis-quickjs-ui';
export const RUNTIME_VERSION = '2.0.0';
/** The runtime a program that shows Host-authorized images (`HostImage`) is checked against and pinned to. */
export const RUNTIME_IMAGE_VERSION = '2.1.0';
/** The runtime a program with cinematic 3D scenes (points, ocean, flock, shafts, sky, bloom, transitions) is pinned to. */
export const RUNTIME_CINEMATIC_VERSION = '2.2.0';
/** The runtime a program with instanced meshes or procedural scene reflections is pinned to. */
export const RUNTIME_SCENE_VERSION = '2.3.0';
export const RUNTIME_VERSIONS: ReadonlySet<string> = new Set([RUNTIME_VERSION, RUNTIME_IMAGE_VERSION, RUNTIME_CINEMATIC_VERSION, RUNTIME_SCENE_VERSION]);
/** The largest program the checker reads (`UI_SOURCE_BYTES` in generation/aegis-check). */
export const MAX_PROGRAM_BYTES = 262_144;
/** The largest compiled program an AegisArtifact may deliver (`MAX_SCRIPT_BYTES`). */
export const MAX_COMPILED_BYTES = 1024 * 1024;
/** How long one check may take. */
export const CHECK_TIMEOUT_SECONDS = 20.0;
/** Checks that may run at once in this process. */
export const MAX_CONCURRENT_CHECKS = 2;
/** Cached verdicts, and the compiled bytes they may hold together. */
export const CACHE_ENTRIES = 256;
export const CACHE_BYTES = 32 * 1024 * 1024;

const CHECKER_CODE = /^[A-Z][A-Z0-9_]{0,39}$/;
const SHA256 = /^[0-9a-f]{64}$/;

export type ScriptStatus = 'ok' | 'invalid' | 'timeout' | 'unavailable';

/** What the checker said about one program. `compiled` and `runtime` are set only when `status`
 * is `ok`. `code` is the checker's first error code for `invalid`: a fixed identifier, never a
 * message, since messages can quote the program. */
export interface ScriptCheck {
  status: ScriptStatus;
  compiled?: Uint8Array;
  runtime?: { id: string; version: string; manifest_sha256: string };
  code: string;
}

/** Anything that can check one program. */
export interface ScriptChecker {
  check(program: string): Promise<ScriptCheck>;
}

/** Where a checker comes from: the Aegis UI checker's entry point and the runtime manifests it pins. */
export interface AegisCheckerSource {
  /** Loads `checkUiProgram` (the default imports `@littlepress/generation-aegis-check/ui`). */
  load: () => Promise<{ checkUiProgram: (request: { source: string }) => Promise<any> }>;
  /** Reads the bytes of the `aegis-quickjs-ui` runtime `manifest.json` of `version` (`2.0.0` or
   * `2.1.0`, the version the checker named for the program). */
  readManifest: (version: string) => Promise<Uint8Array>;
}

const packageSource: AegisCheckerSource = {
  load: () => import('@littlepress/generation-aegis-check/ui'),
  readManifest: async (version) => {
    const resolve = createRequire(import.meta.resolve('@littlepress/generation-aegis-check/ui')).resolve;
    // As `scripts/ui-check.mjs`: the versioned folder first, and for 2.0.0 the unversioned legacy path.
    const candidates = [
      `@littlepress/aegis/assets/${RUNTIME_ID}/${version}/manifest.json`,
      ...(version === RUNTIME_VERSION ? [`@littlepress/aegis/assets/${RUNTIME_ID}/manifest.json`] : []),
    ];
    let failure: unknown;
    for (const specifier of candidates) {
      try {
        return await readFile(resolve(specifier));
      } catch (error) {
        failure = error;
      }
    }
    throw failure;
  },
};

/** The pinned runtime `version` a program was checked against, or `undefined` when its manifest
 * cannot be read or names another runtime. */
async function runtimePin(source: AegisCheckerSource, version: string): Promise<{ id: string; version: string; manifest_sha256: string } | undefined> {
  try {
    const bytes = await source.readManifest(version);
    const manifest = JSON.parse(Buffer.from(bytes).toString('utf8')) as { runtime_id?: string; runtime_version?: string };
    if (manifest.runtime_id !== RUNTIME_ID || manifest.runtime_version !== version) return undefined;
    return { id: RUNTIME_ID, version, manifest_sha256: createHash('sha256').update(bytes).digest('hex') };
  } catch {
    return undefined;
  }
}

/** The checker as a `run` function for `AegisScriptChecker`: what `scripts/ui-check.mjs` computes, as a `ScriptCheck`.
 * A host that bundles the checker passes its own `source`; the default loads the workspace packages. */
export function aegisRunner(source: AegisCheckerSource = packageSource): (program: string) => Promise<ScriptCheck> {
  let loaded: ReturnType<AegisCheckerSource['load']> | undefined;
  return async (program) => {
    let result;
    try {
      loaded ??= source.load();
      result = await (await loaded).checkUiProgram({ source: program });
    } catch {
      loaded = undefined; // a failed load is attempted again by the next program
      return { status: 'unavailable', code: 'CHECKER_FAILED' };
    }
    if (result.status === 'invalid') {
      const first = result.diagnostics.find((item: { severity: string }) => item.severity === 'error');
      const code = first?.code;
      return { status: 'invalid', code: typeof code === 'string' && CHECKER_CODE.test(code) ? code : '' };
    }
    if (result.status !== 'ok') return { status: 'unavailable', code: 'CHECKER_FAILED' };
    const version = result.target?.runtimeVersion;
    if (result.target?.runtimeId !== RUNTIME_ID || typeof version !== 'string' || !RUNTIME_VERSIONS.has(version)) {
      return { status: 'unavailable', code: 'NO_RUNTIME' };
    }
    const runtime = await runtimePin(source, version);
    if (runtime === undefined || !SHA256.test(runtime.manifest_sha256)) {
      return { status: 'unavailable', code: 'NO_RUNTIME' };
    }
    const compiled = Buffer.from(result.compiled ?? '', 'utf8');
    if (compiled.length === 0) return { status: 'unavailable', code: 'NO_OUTPUT' };
    return { status: 'ok', compiled: new Uint8Array(compiled), runtime, code: '' };
  };
}

/** The in-process checker over the workspace packages. */
export const runAegisCheck: (program: string) => Promise<ScriptCheck> = aegisRunner();

export interface AegisScriptCheckerOptions {
  /** Runs one check; defaults to the in-process Aegis UI checker. */
  run?: (program: string) => Promise<ScriptCheck>;
  timeoutSeconds?: number;
  concurrency?: number;
  cacheEntries?: number;
  cacheBytes?: number;
}

/** Runs the checker with a time limit and a concurrency cap, and caches each verdict by the program's hash. */
export class AegisScriptChecker implements ScriptChecker {
  readonly timeoutSeconds: number;
  readonly cacheEntries: number;
  readonly cacheBytes: number;
  /** How many times the checker was started (tests read it). */
  runs = 0;
  private readonly run: (program: string) => Promise<ScriptCheck>;
  private readonly cache = new Map<string, ScriptCheck>();
  private cachedBytes = 0;
  private free: number;
  private readonly waiting: Array<() => void> = [];

  constructor(options: AegisScriptCheckerOptions = {}) {
    this.run = options.run ?? runAegisCheck;
    this.timeoutSeconds = options.timeoutSeconds ?? CHECK_TIMEOUT_SECONDS;
    this.free = Math.max(1, options.concurrency ?? MAX_CONCURRENT_CHECKS);
    this.cacheEntries = options.cacheEntries ?? CACHE_ENTRIES;
    this.cacheBytes = options.cacheBytes ?? CACHE_BYTES;
  }

  async check(program: string): Promise<ScriptCheck> {
    const key = createHash('sha256').update(program, 'utf8').digest('hex');
    const cached = this.cache.get(key);
    if (cached !== undefined) {
      this.cache.delete(key);
      this.cache.set(key, cached);
      return cached;
    }
    const result = await this.execute(program);
    if (result.status !== 'unavailable') this.remember(key, result);
    return result;
  }

  private remember(key: string, result: ScriptCheck): void {
    const size = result.compiled?.length ?? 0;
    if (this.cache.has(key) || size > this.cacheBytes) return;
    this.cache.set(key, result);
    this.cachedBytes += size;
    while (this.cache.size > this.cacheEntries || this.cachedBytes > this.cacheBytes) {
      const oldest = this.cache.entries().next().value as [string, ScriptCheck];
      this.cache.delete(oldest[0]);
      this.cachedBytes -= oldest[1].compiled?.length ?? 0;
    }
  }

  private async execute(program: string): Promise<ScriptCheck> {
    const deadline = Date.now() + this.timeoutSeconds * 1000;
    // Waiting for a slot counts against the same limit as the check itself.
    if (!(await this.acquire(this.timeoutSeconds * 1000))) return { status: 'unavailable', code: 'BUSY' };
    try {
      this.runs += 1;
      let timer: NodeJS.Timeout | undefined;
      const expired = new Promise<ScriptCheck>((resolve) => {
        timer = setTimeout(() => resolve({ status: 'timeout', code: 'TIMEOUT' }), Math.max(0, deadline - Date.now()));
      });
      try {
        return await Promise.race([this.run(program).catch((): ScriptCheck => ({ status: 'unavailable', code: 'NOT_STARTED' })), expired]);
      } finally {
        clearTimeout(timer);
      }
    } finally {
      this.release();
    }
  }

  private acquire(timeoutMs: number): Promise<boolean> {
    if (this.free > 0) {
      this.free -= 1;
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const grant = (): void => {
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        const index = this.waiting.indexOf(grant);
        if (index >= 0) this.waiting.splice(index, 1);
        resolve(false);
      }, timeoutMs);
      this.waiting.push(grant);
    });
  }

  private release(): void {
    const next = this.waiting.shift();
    if (next === undefined) this.free += 1;
    else next();
  }
}

/** Every program is refused as unavailable: no checker installed. */
class MissingChecker implements ScriptChecker {
  async check(): Promise<ScriptCheck> {
    return { status: 'unavailable', code: 'NOT_INSTALLED' };
  }
}

let shared: ScriptChecker | undefined;

/** The checker this process uses unless a caller passes its own; one per process, with the
 * in-process Aegis UI checker. A process where the checker package cannot be loaded gets one that
 * reports every block as unavailable. */
export function defaultScriptChecker(): ScriptChecker {
  if (shared === undefined) {
    try {
      import.meta.resolve('@littlepress/generation-aegis-check/ui');
      shared = new AegisScriptChecker();
    } catch {
      shared = new MissingChecker();
    }
  }
  return shared;
}

/** The checks of one compile. An answer is compiled in several passes; each program is put to
 * the checker once per compile, whatever it answers, and the first few side by side. */
export class CheckSession {
  readonly results = new Map<string, ScriptCheck>();
  private provided: ScriptChecker | undefined;

  constructor(checker?: ScriptChecker) {
    this.provided = checker;
  }

  get checker(): ScriptChecker {
    this.provided ??= defaultScriptChecker();
    return this.provided;
  }

  async check(program: string): Promise<ScriptCheck> {
    let result = this.results.get(program);
    if (result === undefined) {
      result = await this.checker.check(program);
      this.results.set(program, result);
    }
    return result;
  }

  /** Check several programs at once, so an answer with a few blocks waits about one check. */
  async prefetch(programs: Iterable<string>): Promise<void> {
    const pending = [...new Set(programs)].filter((program) => !this.results.has(program));
    if (pending.length < 2) {
      for (const program of pending) await this.check(program);
      return;
    }
    const checker = this.checker;
    const outcomes = await Promise.all(pending.map((program) => checker.check(program)));
    pending.forEach((program, index) => this.results.set(program, outcomes[index]));
  }
}

const FENCE_OPEN = /^[ \t]*(`{3,})[ \t]*(?:jsx|tsx)?[ \t]*$/;
const FENCE_CLOSE = /^[ \t]*(`{3,})[ \t]*$/;

/** The program inside one Markdown code fence that wraps the whole block, as models often write
 * it: an opening fence line (plain, `jsx` or `tsx`), the program, and a closing fence at least as
 * long, with only blank lines around them. Anything else is the program as written. */
export function unfenced(program: string): string {
  const lines = pySplitLines(pyStripText(program));
  if (lines.length < 2) return program;
  const opening = FENCE_OPEN.exec(lines[0]);
  const closing = FENCE_CLOSE.exec(lines[lines.length - 1]);
  if (opening === null || closing === null || closing[1].length < opening[1].length) return program;
  const body = lines.slice(1, -1);
  const marker = opening[1];
  if (body.some((line) => line.replace(/^[ \t]+/, '').startsWith(marker))) return program;
  return `${body.join('\n')}\n`;
}

const PY_SPACE = '\\t\\n\\u000b\\f\\r\\u001c-\\u001f \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';

function pyStripText(text: string): string {
  return text.replace(new RegExp(`^[${PY_SPACE}]+|[${PY_SPACE}]+$`, 'g'), '');
}

const LINE_BREAK = '\\r\\n|[\\n\\r\\u000b\\f\\u001c\\u001d\\u001e\\u0085\\u2028\\u2029]';
/** `str.splitlines()`: splits on the Unicode line boundaries, without a trailing empty line. */
function pySplitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split(new RegExp(LINE_BREAK));
  if (new RegExp(`(?:${LINE_BREAK})$`).test(text)) lines.pop();
  return lines;
}

export function scriptAssetKey(digest: string): string {
  return `answer-script-${digest.slice(0, 32)}.js`;
}

/** The AegisArtifact v1.0 manifest of a checked program: content-addressed, with no inputs,
 * outputs, actions or effects, since a script block in an answer is self-contained. Rejects when
 * the manifest is not valid (a fallback with no visible character, say). */
export async function artifactManifest(
  compiled: Uint8Array,
  runtime: { id: string; version: string; manifest_sha256: string },
  fallback: string,
): Promise<Record<string, unknown>> {
  const digest = createHash('sha256').update(compiled).digest('hex');
  const manifest = {
    schema_version: '1.0',
    artifact_id: `answer-script-${digest.slice(0, 32)}`,
    artifact_revision: 1,
    runtime: { ...runtime },
    bridge_version: 1,
    source: {
      asset_key: scriptAssetKey(digest), media_type: 'text/javascript', size_bytes: compiled.length, sha256: digest,
    },
    dependencies: [], inputs: {}, outputs: {}, required_actions: [], client_effects: [],
    fallback: { text: fallback },
  };
  const prepared = await prepareAegisArtifact({
    artifact: manifest,
    policy: {
      enabled: true, runtimes: [runtime], surfaceActions: [], registeredActions: [], clientEffects: [],
      fallbackText: fallback.trim() === '' ? 'Program unavailable.' : fallback,
    },
    readSource: async () => compiled,
  });
  if (prepared.status !== 'ready') {
    const issues = prepared.status === 'failed' ? prepared.error.issues ?? [] : [];
    throw new AegisArtifactError(issues.map((issue) => ({ path: issue.path, message: issue.message })));
  }
  return manifest;
}

/** The manifest of a script block is not a valid AegisArtifact. */
export class AegisArtifactError extends Error {
  readonly code = 'invalid_artifact';
  readonly issues: Array<{ path: string; message: string }>;

  constructor(issues: Array<{ path: string; message: string }>) {
    super(issues.map((issue) => `${issue.path || '<root>'}: ${issue.message}`).join('; ') || 'invalid_artifact');
    this.name = 'AegisArtifactError';
    this.issues = issues;
  }
}
