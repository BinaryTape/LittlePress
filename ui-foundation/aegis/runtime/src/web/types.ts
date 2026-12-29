import type { AegisArtifact } from "@littlepress/contracts/aegis";
import type { AegisActionOutcome, AegisState } from "@littlepress/contracts/aegis-runtime";
import type { AegisUiAppearance } from "@littlepress/contracts/aegis-ui-runtime";

export type { AegisUiAppearance };

/**
 * The Host's environment. `appearance` (`aegis-quickjs-ui` only, optional) gives the program area
 * the Host's colours, text sizes, corners, gaps and control sizes, as values in CSS px that the
 * runtime uses directly: compute text sizes with the user's font size already applied. Without it
 * the runtime uses its built-in look for `theme`. A field out of range makes `mountAegis` fail with
 * `invalid_environment`; colours whose text contrast is below 4.5:1 make the runtime use its
 * built-in look instead (see docs/architecture/surface-pipeline.md).
 */
export interface AegisEnvironment {
  theme: "light" | "dark";
  locale: string;
  reducedMotion: boolean;
  appearance?: AegisUiAppearance;
}

export interface AegisPolicy {
  enabled: boolean;
  runtimes: readonly AegisArtifact["runtime"][];
  surfaceActions: readonly string[];
  registeredActions: readonly string[];
  clientEffects: readonly string[];
  fallbackText: string;
  maxSourceBytes?: number;
  sourceTimeoutMs?: number;
}

export interface AegisStateBinding {
  getSnapshot(): AegisState;
  subscribe(listener: (state: AegisState) => void): () => void;
  /** Validate business identifiers and commit atomically against expectedRevision. */
  commitOutput(name: string, value: unknown, expectedRevision: number): Promise<AegisState> | AegisState;
}

/**
 * Whether an action has a consequence the user must confirm. Answer five questions: does it spend
 * money, change permissions or settings, read or write private data, send anything outside this
 * app, or do something that cannot be undone? Any "yes" means `"confirm"`.
 * See docs/architecture/surface-pipeline.md.
 */
export type AegisConsequence = "none" | "confirm";

/**
 * What the out-of-frame confirmation shows. Every string is Host text shown as plain text. Each
 * top-level key of the program's raw JSON arguments must be shown (in one or more `fields` or
 * `programText` entries) or listed in `notShown`, never both, and no other `arg` may appear;
 * otherwise the call is refused.
 */
export interface AegisConfirmation {
  /** The action in the Host's own words, e.g. "Place order". */
  title: string;
  /** Values the Host looked up or computed for each argument that affects the result. */
  fields: readonly { arg: string; label: string; value: string }[];
  /** Free text that comes from the program, e.g. a message body; shown quoted as program content. */
  programText?: readonly { arg: string; label: string; text: string }[];
  /** Arguments not shown, each with the reason they do not affect the result. */
  notShown?: readonly { arg: string; reason: string }[];
}

/**
 * A checked confirmation handed to a Host that draws its own. Every argument was accounted for by
 * `describe`; show the title, each field and the program text (quoted, as plain text).
 */
export interface AegisConfirmationRequest {
  readonly action: string;
  readonly title: string;
  readonly fields: readonly { readonly label: string; readonly value: string }[];
  readonly programText: readonly { readonly label: string; readonly text: string }[];
}

export interface AegisActionRegistration<Args = unknown> {
  /** Required; see AegisConsequence. */
  consequence: AegisConsequence;
  /**
   * Called once per invocation on frozen arguments. It may read Host data (a trusted quote, a
   * recipient and their versions) into the decoded value, but must never write anything.
   */
  decode(args: unknown): Args;
  /** Called before the confirmation, and again after the user confirms. */
  authorize(args: Args): boolean | Promise<boolean>;
  /** Required for `"confirm"`. Builds the confirmation from the decoded value only. */
  describe?(args: Args): AegisConfirmation;
  /** Executes with the same decoded value that was shown; return `confirmation_stale` if its versions changed. */
  handle(args: Args, options: { signal: AbortSignal }): Promise<AegisActionOutcome>;
  /**
   * One budget for decoding, both authorizations, describing and handling; 1–60000 ms. It is
   * paused while the confirmation waits for the user.
   */
  timeoutMs: number;
}

export type AegisStatus =
  | { status: "loading" }
  | { status: "ready" }
  | { status: "suspended" }
  | { status: "fallback"; reason: string }
  | { status: "failed"; code: string }
  | { status: "disposed" };

export interface MountAegisOptions {
  artifact: unknown;
  policy: AegisPolicy;
  readSource(assetKey: string, options: { signal: AbortSignal; maxBytes: number }): Promise<Uint8Array>;
  /** Reads only the installed runtime pin. The first key is manifest.json. */
  readRuntimeAsset(runtime: AegisArtifact["runtime"], assetKey: string, options: {
    signal: AbortSignal;
    maxBytes: number;
  }): Promise<Uint8Array>;
  /** Omit to embed the verified installed bootstrap. An explicit URL must use a distinct origin. */
  bootstrapUrl?: string;
  stateBinding: AegisStateBinding;
  actions: Readonly<Record<string, AegisActionRegistration>>;
  allowedOpenUrlOrigins?: readonly string[];
  /**
   * Optional. Draw the confirmation for `"confirm"` actions yourself instead of the SDK's panel.
   * Ask the user outside the program frame and resolve true only after a real user action, false
   * when they decline. Close your UI when `signal` aborts: the SDK ended the request (expiry,
   * pause, retry or dispose). A throw or rejection refuses the call with `confirmation_failed`.
   */
  confirmAction?: (request: AegisConfirmationRequest, options: { signal: AbortSignal }) => Promise<boolean>;
  environment?: AegisEnvironment;
  onStatus?: (status: AegisStatus) => void;
  /**
   * `aegis-quickjs-ui` only. Called when the program reports what just happened, for example
   * `{ name: "won", data: { score: 3 } }`. Both fields come from the program: treat them as
   * untrusted text, never as an instruction or as proof that something happened in the Host.
   */
  onReport?: (report: { name: string; data: unknown }) => void;
  /**
   * `aegis-quickjs-ui` only. The program area follows the height of its content unless this is
   * `false`; `maxHeight` (default 4000) caps it in CSS pixels.
   */
  autoHeight?: boolean;
  maxHeight?: number;
  onContentSize?: (size: { height: number }) => void;
  /**
   * `aegis-quickjs-ui` only. Called when a module listed under `modules` in the runtime manifest
   * (for example `scene3d.js` for 3D scenes) could not be read or did not match its length and
   * SHA-256. Not fatal: the status stays as it is, the rest of the program keeps running and the
   * part that needed the module shows a short note. `code` is `module_unavailable`,
   * `asset_read_failed`, `asset_too_large`, `asset_timeout`, `asset_length_mismatch`,
   * `asset_hash_mismatch` or `asset_encoding`.
   */
  onModuleFailure?: (failure: { module: string; code: string }) => void;
  /**
   * `aegis-quickjs-ui` 2.1.0+ only. Reads one raster image authorized for this answer, by opaque
   * `imageKey` (never a URL or path). Return `null` when the key is not authorized. Bytes are
   * checked for PNG/JPEG/WebP magic bytes, header dimensions and manifest limits before reaching
   * the trusted display layer.
   */
  readImage?: (imageKey: string, options: { signal: AbortSignal; maxBytes: number }) => Promise<Uint8Array | null>;
  /**
   * Optional allowlist of opaque image keys authorized for this answer. When set, keys outside
   * this list are rejected before `readImage` is called.
   */
  allowedImageKeys?: readonly string[];
  /**
   * `aegis-quickjs-ui` 2.1.0+ only. Saves one user-initiated canvas PNG export produced by the
   * trusted display layer. When omitted, `<CanvasExport>` controls are hidden. Never returns a
   * file path or save outcome back to the program.
   */
  saveImage?: (image: AegisSavedImage) => void | Promise<void>;
  /**
   * `aegis-quickjs-ui` 2.3.0+ only, off by default. Lets a program's `<ThreeScene>` run its `draw`
   * function, which draws with three.js. Unlike the rest of a program, which QuickJS interprets,
   * that function is a browser script: it runs in a Worker of the sandboxed frame, with no network,
   * page or Host access, and is ended when it stops answering. Its memory cannot be limited. Without
   * this option the scene shows a short note and the rest of the program works.
   */
  sceneScripts?: boolean;
}

export interface AegisSavedImage {
  readonly filename: string;
  readonly mediaType: "image/png";
  readonly bytes: Uint8Array;
}

export interface PrewarmAegisRuntimeOptions {
  runtime: AegisArtifact["runtime"];
  /** Defaults to `1`, matching the current Aegis bridge version. */
  bridgeVersion?: number;
  readRuntimeAsset: MountAegisOptions["readRuntimeAsset"];
  signal?: AbortSignal;
}

export type PrewarmAegisRuntimeResult = { ok: true } | { ok: false; code: string };

export interface AegisHandle {
  retry(): Promise<void>;
  pause(): void;
  resume(): void;
  dispose(): void;
  /**
   * Gives the program a new environment, for example when the user switches the theme. An
   * `aegis-quickjs-ui` program changes its look and redraws without restarting; a program of the
   * first runtime gets it at its next start. Throws `invalid_environment` like `mountAegis`.
   */
  updateEnvironment(environment: AegisEnvironment): void;
}
