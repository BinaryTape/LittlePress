import { prepareAegisArtifact, type AegisArtifact } from "@littlepress/contracts/aegis";
import {
  PROGRAM_RUNTIME_LIMITS, parseAegisActionOutcome, parseAegisEnvelope, parseAegisState,
  type AegisActionOutcome, type AegisState,
} from "@littlepress/contracts/aegis-runtime";
import { AEGIS_UI_RUNTIME, parseAegisUiEnvelope, parseAegisUiEnvironment } from "@littlepress/contracts/aegis-ui-runtime";
import { HostFailure, loadRuntime, readRuntimeModule, type RuntimeAssets } from "./assets.js";
import { HOST_IMAGE_KEY_RE, inspectExportPng, readHostImageBounded, sanitizeExportPngFilename } from "./images.js";
import type {
  MountAegisOptions, AegisEnvironment, AegisHandle, AegisStatus, AegisActionRegistration, AegisConfirmationRequest,
} from "./types.js";

const WATCHDOG_MS = PROGRAM_RUNTIME_LIMITS.first_frame_ms;
// Out-of-frame confirmations, for links and for consequential actions
// (docs/architecture/surface-pipeline.md).
const CONFIRM_MS = 25_000;
const CONFIRM_ARM_MS = 500;
const CONFIRM_REFUSALS = 3;
const CONFIRM_TEXT_MAX = 2_000;
const CONFIRM_TOTAL_MAX = 8_000;
// Settle Host output work before the fixed display's 30 second RPC deadline.
const OUTPUT_COMMIT_MS = 29_000;
const MAX_PENDING = PROGRAM_RUNTIME_LIMITS.action_pending;
const MAX_INVOCATIONS = PROGRAM_RUNTIME_LIMITS.invocation_records;
const MAX_EXEC_REQUEST_IDS = 4096;
/** The keys of the fixed bootstrap's module request, sorted. */
const MODULE_REQUEST_KEYS = ["asset_key", "nonce", "type"];
/** The keys of the fixed bootstrap's host-image request, sorted. */
const IMAGE_REQUEST_KEYS = ["image_key", "nonce", "type"];
/** The keys of the fixed bootstrap's canvas PNG export message, sorted. */
const IMAGE_SAVE_KEYS = ["bytes", "filename", "media_type", "nonce", "type"];
const IMAGE_SAVE_COOLDOWN_MS = 400;
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/;
const encoder = new TextEncoder();

type Envelope = ReturnType<typeof parseAegisEnvelope>;
type UiEnvelope = ReturnType<typeof parseAegisUiEnvelope>;
type Attempt = {
  epoch: number;
  controller: AbortController;
  iframe?: HTMLIFrameElement;
  /** The `aegis-quickjs-ui` runtime: extra message kinds, on-demand modules and content height. */
  ui?: boolean;
  assets?: RuntimeAssets;
  /** The content height the program asked for while a confirmation was open, applied when it closes. */
  heldHeight?: number;
  /** The latest content height received before first_frame, flushed atomically when the first frame paints. */
  pendingHeight?: number;
  loading?: HTMLParagraphElement;
  port?: MessagePort;
  nonce: string;
  ready: boolean;
  runnerReady: boolean;
  executableRequestIds: Set<string>;
  watchdog?: ReturnType<typeof setTimeout>;
  /** Set once the iframe is in the page; source and asset reads have their own deadlines. */
  watchdogArmed: boolean;
  remaining: number;
  startedAt: number;
  settle: () => void;
  outputChain: Promise<void>;
  pendingOutputs: number;
  /** Consecutive cancellations or expiries of action confirmations in this attempt. */
  confirmRefusals: number;
  /** Distinct host-image keys requested in this attempt and total bytes delivered. */
  requestedImageKeys: Set<string>;
  deliveredImageBytes: number;
  /** Single-flight guard and cooldown timestamp for Host-mediated PNG export. */
  savingImage: boolean;
  lastSavedImageAt: number;
};
type Invocation = {
  fingerprint: string;
  result: Promise<AegisActionOutcome>;
  complete: (outcome: AegisActionOutcome) => void;
  abort: AbortController;
  finished: boolean;
  invoked: boolean;
  cancelAuthorization?: () => void;
};
type Confirmation = { epoch: number; cancel: () => void };

function randomId(): string {
  if (!globalThis.crypto?.randomUUID) throw new HostFailure("crypto_unavailable");
  return globalThis.crypto.randomUUID();
}

function copyFinite(value: unknown, maxBytes: number = PROGRAM_RUNTIME_LIMITS.message_bytes): unknown {
  const ancestors = new Set<object>();
  let budget = maxBytes;
  function copy(item: unknown, depth: number): unknown {
    if (--budget < 0 || depth > PROGRAM_RUNTIME_LIMITS.container_depth) throw new HostFailure("invalid_json");
    if (item === null || typeof item === "boolean") return item;
    if (typeof item === "number" && Number.isFinite(item)) return item;
    if (typeof item === "string") {
      if (item.length > budget) throw new HostFailure("invalid_json");
      for (const char of item) {
        const cp = char.codePointAt(0)!;
        if (cp >= 0xd800 && cp <= 0xdfff) throw new HostFailure("invalid_json");
      }
      budget -= encoder.encode(item).byteLength;
      if (budget < 0) throw new HostFailure("invalid_json");
      return item;
    }
    if (!item || typeof item !== "object" || ancestors.has(item)
      || depth === PROGRAM_RUNTIME_LIMITS.container_depth) throw new HostFailure("invalid_json");
    const array = Array.isArray(item);
    if (!array && Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null)
      throw new HostFailure("invalid_json");
    if (Object.getOwnPropertySymbols(item).length) throw new HostFailure("invalid_json");
    if (array && item.length > budget) throw new HostFailure("invalid_json");
    const names = array ? undefined : Object.keys(item);
    if (names && names.length > budget) throw new HostFailure("invalid_json");
    ancestors.add(item);
    const result: unknown[] | Record<string, unknown> = array ? [] : Object.create(null);
    const size = array ? item.length : names!.length;
    for (let index = 0; index < size; index++) {
      const name = array ? String(index) : names![index];
      if (!array) budget -= encoder.encode(name).byteLength;
      if (budget < 0) throw new HostFailure("invalid_json");
      const descriptor = Object.getOwnPropertyDescriptor(item, name);
      if (!descriptor || !("value" in descriptor)) throw new HostFailure("invalid_json");
      const child = copy(descriptor.value, depth + 1);
      if (Array.isArray(result)) result.push(child);
      else result[name] = child;
    }
    ancestors.delete(item);
    return result;
  }
  const snapshot = copy(value, 0);
  if (encoder.encode(JSON.stringify(snapshot)).byteLength > maxBytes) throw new HostFailure("invalid_json");
  return snapshot;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function deepFreeze(value: unknown): void {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return;
  Object.freeze(value);
  for (const child of Object.values(value)) deepFreeze(child);
}

function registrationsValid(actions: MountAegisOptions["actions"]): boolean {
  for (const registration of Object.values(actions) as unknown[]) {
    if (!registration || typeof registration !== "object") return false;
    const { consequence, describe } = registration as Partial<AegisActionRegistration>;
    if (consequence !== "none" && consequence !== "confirm") return false;
    if (consequence === "confirm" && typeof describe !== "function") return false;
  }
  return true;
}

type ShownConfirmation = {
  title: string;
  fields: { label: string; value: string }[];
  programText: { label: string; text: string }[];
};

/** The Host's description, checked against the program's raw arguments; or a refusal code. */
function checkConfirmation(value: unknown, keys: readonly string[]): ShownConfirmation | string {
  const plain = (item: unknown): item is Record<string, unknown> =>
    !!item && typeof item === "object" && !Array.isArray(item);
  const text = (item: unknown): item is string => typeof item === "string";
  const list = (item: unknown): item is unknown[] => item === undefined || Array.isArray(item);
  if (!plain(value) || !text(value.title) || !value.title.trim() || !Array.isArray(value.fields)
    || !list(value.programText) || !list(value.notShown)) return "confirmation_incomplete";
  const shown = new Set<string>();
  const hidden = new Set<string>();
  const fields: ShownConfirmation["fields"] = [];
  const programText: ShownConfirmation["programText"] = [];
  let total = value.title.length;
  for (const field of value.fields) {
    if (!plain(field) || !text(field.arg) || !text(field.label) || !field.label.trim() || !text(field.value))
      return "confirmation_incomplete";
    if (field.value.length > CONFIRM_TEXT_MAX) return "confirmation_too_long";
    total += field.label.length + field.value.length;
    shown.add(field.arg);
    fields.push({ label: field.label, value: field.value });
  }
  for (const entry of (value.programText ?? []) as unknown[]) {
    if (!plain(entry) || !text(entry.arg) || !text(entry.label) || !entry.label.trim() || !text(entry.text))
      return "confirmation_incomplete";
    if (entry.text.length > CONFIRM_TEXT_MAX) return "confirmation_too_long";
    total += entry.label.length + entry.text.length;
    shown.add(entry.arg);
    programText.push({ label: entry.label, text: entry.text });
  }
  for (const entry of (value.notShown ?? []) as unknown[]) {
    if (!plain(entry) || !text(entry.arg) || !text(entry.reason) || !entry.reason.trim())
      return "confirmation_incomplete";
    hidden.add(entry.arg);
  }
  if (total > CONFIRM_TOTAL_MAX) return "confirmation_too_long";
  const named = new Set(keys);
  // Every argument is shown (possibly on several lines) or not shown with a reason, never both;
  // and nothing is invented.
  for (const key of keys) if (shown.has(key) === hidden.has(key)) return "confirmation_incomplete";
  for (const arg of [...shown, ...hidden]) if (!named.has(arg)) return "confirmation_incomplete";
  return { title: value.title, fields, programText };
}

function validPort(value: unknown, port: AegisArtifact["inputs"][string]): boolean {
  if (value === null) return port.nullable;
  if (port.type === "string") return typeof value === "string";
  if (port.type === "number") return typeof value === "number" && Number.isFinite(value);
  if (port.type === "boolean") return typeof value === "boolean";
  return true;
}

function checkedState(value: unknown, artifact: AegisArtifact): AegisState {
  let state: AegisState;
  try { state = parseAegisState(copyFinite(value)); }
  catch { throw new HostFailure("invalid_state"); }
  for (const [name, input] of Object.entries(state.inputs)) {
    if (!Object.hasOwn(artifact.inputs, name) || !validPort(input, artifact.inputs[name]))
      throw new HostFailure("invalid_state");
  }
  return state;
}

function safeOutcome(value: unknown): AegisActionOutcome {
  try { return parseAegisActionOutcome(copyFinite(value)); }
  catch { return { status: "failed", code: "invalid_outcome" }; }
}

function codeOf(error: unknown): string {
  return error instanceof HostFailure ? error.code : "runtime_failed";
}

function urlAllowed(raw: unknown, origins: readonly string[]): URL | null {
  if (typeof raw !== "string" || raw.length > 4096) return null;
  try {
    const url = new URL(raw);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password
      || url.href !== raw || !origins.includes(url.origin)) return null;
    return url;
  } catch { return null; }
}

function environmentOf(value: MountAegisOptions["environment"]): AegisEnvironment {
  if (value === undefined) return { theme: "light", locale: "en", reducedMotion: false };
  if ((value.theme !== "light" && value.theme !== "dark") || typeof value.locale !== "string"
    || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$/.test(value.locale)
    || typeof value.reducedMotion !== "boolean") throw new HostFailure("invalid_environment");
  const environment = { theme: value.theme, locale: value.locale, reducedMotion: value.reducedMotion };
  if (value.appearance === undefined) return environment;
  // Field formats and ranges, with the contract's parser; the runtime checks text contrast itself.
  try { return parseAegisUiEnvironment(copyFinite({ ...environment, appearance: value.appearance })) as AegisEnvironment; }
  catch { throw new HostFailure("invalid_environment"); }
}

function isLoopback(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

function messagesFor(locale: string | undefined) {
  return /^zh(?:-|_|$)/i.test(locale ?? "") ? {
    loading: "正在加载程序…", failed: "程序无法加载。", retry: "重试程序",
    title: "交互式程序", open: (url: string) => `打开 ${url}？`, openLink: "打开链接", cancel: "取消",
    confirm: "确认", programContent: "来自程序的内容", confirmationRequired: "需要你确认",
  } : {
    loading: "Loading program…", failed: "Program could not load.", retry: "Retry program",
    title: "Interactive program", open: (url: string) => `Open ${url}?`, openLink: "Open link", cancel: "Cancel",
    confirm: "Confirm", programContent: "From the program", confirmationRequired: "Your confirmation is needed",
  };
}

function styleControl(control: HTMLAnchorElement | HTMLButtonElement): void {
  control.style.boxSizing = "border-box";
  control.style.display = "inline-flex";
  control.style.alignItems = "center";
  control.style.justifyContent = "center";
  control.style.minWidth = "44px";
  control.style.minHeight = "44px";
  control.style.padding = "8px 12px";
  control.style.color = "inherit";
  control.style.font = "inherit";
  control.style.lineHeight = "1.4";
  control.style.cursor = "pointer";
  control.addEventListener("focus", () => {
    control.style.outline = "2px solid currentColor";
    control.style.outlineOffset = "2px";
  });
  control.addEventListener("blur", () => {
    control.style.outline = "";
    control.style.outlineOffset = "";
  });
}

/**
 * The SDK's own look for a confirmation: a tinted, bordered panel with its own heading, set apart
 * from the program frame, so it does not read as one more control the program drew.
 */
function styleConfirmationPanel(panel: HTMLElement, dark: boolean): void {
  panel.style.boxSizing = "border-box";
  panel.style.marginTop = "8px";
  panel.style.padding = "12px 16px";
  panel.style.border = `2px solid ${dark ? "#a1a1aa" : "#3f3f46"}`;
  panel.style.borderRadius = "8px";
  panel.style.backgroundColor = dark ? "#27272a" : "#f4f4f5";
  panel.style.color = dark ? "#fafafa" : "#18181b";
}

/** The accepting control is the panel's primary button; its focus ring uses the panel's text color. */
function stylePrimary(control: HTMLAnchorElement | HTMLButtonElement, dark: boolean): void {
  const ink = dark ? "#fafafa" : "#18181b";
  control.style.backgroundColor = ink;
  control.style.color = dark ? "#18181b" : "#fafafa";
  control.style.border = `1px solid ${ink}`;
  control.style.borderRadius = "4px";
  control.style.fontWeight = "600";
  control.style.textDecoration = "none";
  control.addEventListener("focus", () => { control.style.outline = `2px solid ${ink}`; });
}

function panelHeading(doc: Document, text: string): HTMLElement {
  const heading = doc.createElement("p");
  heading.textContent = text;
  heading.style.margin = "0";
  heading.style.fontSize = "0.875em";
  heading.style.fontWeight = "600";
  heading.style.letterSpacing = "0.02em";
  return heading;
}

export function mountAegis(element: HTMLElement, options: MountAegisOptions): AegisHandle {
  const doc = element.ownerDocument;
  const view = doc.defaultView;
  if (!view) throw new HostFailure("no_window");
  const browser = view;
  let instanceId = "";
  let sessionId = "";
  let environmentOption = options.environment;
  let messages = messagesFor(environmentOption?.locale);
  let dark = environmentOption?.theme === "dark";
  let epoch = 0;
  let current: Attempt | undefined;
  let artifact: AegisArtifact | undefined;
  let state: AegisState | undefined;
  let stateFingerprint = "";
  let disposed = false;
  let manualPaused = false;
  let pagePaused = false;
  let hidden = doc.visibilityState === "hidden";
  let paused = hidden;
  // Browsers do not run requestAnimationFrame for an iframe outside the viewport, so a program
  // mounted off screen cannot paint its first frame. The first-frame budget only counts while
  // the program area intersects the viewport; loading continues either way.
  let offscreen = false;
  let status: AegisStatus = { status: "loading" };
  let pendingStart: Promise<void> | undefined;
  let confirmation: Confirmation | undefined;
  let pendingInvocations = 0;
  const invocations = new Map<string, Invocation>();
  const root = doc.createElement("div");
  root.className = "littlepress-program";
  element.replaceChildren(root);

  function notify(next: AegisStatus): void {
    status = next;
    try { options.onStatus?.(next); } catch { /* Host observer cannot break isolation. */ }
  }

  function show(message: string, retry = false): HTMLParagraphElement {
    root.replaceChildren();
    const text = doc.createElement("p");
    text.textContent = message;
    text.style.maxWidth = "100%";
    text.style.overflowWrap = "anywhere";
    text.style.lineHeight = "1.5";
    root.append(text);
    if (retry) {
      const button = doc.createElement("button");
      button.type = "button";
      button.textContent = messages.retry;
      styleControl(button);
      button.style.marginTop = "8px";
      button.style.backgroundColor = "transparent";
      button.style.border = "1px solid currentColor";
      button.style.borderRadius = "4px";
      button.addEventListener("click", () => { void retryProgram(); });
      root.append(button);
    }
    return text;
  }

  function clearWatchdog(attempt: Attempt): void {
    if (attempt.watchdog) {
      clearTimeout(attempt.watchdog);
      attempt.watchdog = undefined;
      attempt.remaining = Math.max(0, attempt.remaining - (performance.now() - attempt.startedAt));
    }
  }

  function startWatchdog(attempt: Attempt): void {
    if (!attempt.watchdogArmed || paused || offscreen || attempt.watchdog || current !== attempt || attempt.ready) return;
    attempt.startedAt = performance.now();
    attempt.watchdog = setTimeout(() => fail(attempt, "first_frame_timeout"), attempt.remaining);
  }

  function revokeConfirmation(): void {
    const open = confirmation;
    open?.cancel();
    endConfirmation(open);
  }

  /** Clears the open confirmation and applies the content height the program asked for meanwhile. */
  function endConfirmation(mine: Confirmation | undefined): void {
    if (!mine || confirmation !== mine) return;
    confirmation = undefined;
    const attempt = current;
    if (attempt?.epoch !== mine.epoch || attempt.heldHeight === undefined) return;
    const height = attempt.heldHeight;
    attempt.heldHeight = undefined;
    resizeToContent(attempt, height);
  }

  /**
   * A confirming control accepts a click only after it has stayed at one place on screen for
   * CONFIRM_ARM_MS. Any move (layout above it, a scroll, a resize) starts the delay again, so
   * nothing can slide the control under a pointer that is already clicking.
   */
  function steadyArming(control: HTMLElement, isOpen: () => boolean): () => boolean {
    const placeOf = () => {
      const rect = typeof control.getBoundingClientRect === "function" ? control.getBoundingClientRect() : undefined;
      return rect ? [rect.left, rect.top, rect.width, rect.height].map(Math.round).join(",") : "";
    };
    let place = placeOf();
    let armedAt = performance.now() + CONFIRM_ARM_MS;
    const armed = () => {
      const now = placeOf();
      if (now !== place) { place = now; armedAt = performance.now() + CONFIRM_ARM_MS; }
      return performance.now() >= armedAt;
    };
    // Watch between clicks too, so a move long before the click does not cost the user a click.
    const watch = () => { if (!isOpen()) return; armed(); browser.requestAnimationFrame(watch); };
    if (typeof browser.requestAnimationFrame === "function") browser.requestAnimationFrame(watch);
    return armed;
  }

  function stop(attempt: Attempt): void {
    clearWatchdog(attempt);
    attempt.controller.abort();
    revokeConfirmation();
    if (attempt.port) {
      try {
        attempt.port.postMessage({
          bridge_version: 1, instance_id: instanceId, session_id: sessionId,
          execution_epoch: attempt.epoch, request_id: randomId(), kind: "dispose", payload: {},
        });
      } catch { /* Port may already be closed. */ }
      attempt.port.onmessage = null;
      attempt.port.close();
    }
    attempt.iframe?.remove();
    attempt.settle();
    for (const invocation of invocations.values()) {
      if (!invocation.finished) {
        invocation.abort.abort();
        invocation.complete(invocation.invoked
          ? { status: "unknown", code: "interrupted" }
          : { status: "rejected", code: "interrupted" });
      }
    }
  }

  function fail(attempt: Attempt, code: string): void {
    if (current !== attempt || disposed) return;
    current = undefined;
    stop(attempt);
    show(messages.failed, true);
    notify({ status: "failed", code });
  }

  function send(attempt: Attempt, kind: string, payload: unknown, requestId?: string): void {
    if (current !== attempt || !attempt.port || disposed) return;
    const message = {
      bridge_version: 1, instance_id: instanceId, session_id: sessionId,
      execution_epoch: attempt.epoch, request_id: requestId ?? randomId(), kind, payload,
    };
    // Local messages use the same bounded schema as incoming messages.
    if (attempt.ui) parseAegisUiEnvelope(message); else parseAegisEnvelope(message);
    attempt.port.postMessage(message);
  }

  function updateState(next: unknown): void {
    if (!artifact || disposed) return;
    let checked: AegisState;
    try { checked = checkedState(next, artifact); }
    catch { if (current) fail(current, "invalid_state"); return; }
    if (state && checked.revision < state.revision) return;
    const fingerprint = canonical(checked.inputs);
    if (state && checked.revision === state.revision) {
      if (fingerprint !== stateFingerprint && current) fail(current, "state_revision_conflict");
      return;
    }
    state = checked;
    stateFingerprint = fingerprint;
    if (current?.port && !paused) send(current, "state", checked);
  }

  function respond(attempt: Attempt, requestId: string, value: unknown, ok = true): void {
    if (current !== attempt) return;
    if (ok) {
      try { send(attempt, "result", { ok: true, value: copyFinite(value) }, requestId); }
      catch { send(attempt, "result", { ok: false, error: { code: "result_too_large" } }, requestId); }
    } else send(attempt, "result", { ok: false, error: { code: String(value) } }, requestId);
  }

  function handleOutput(attempt: Attempt, envelope: Envelope): void {
    const payload = envelope.payload as { name: string; value: unknown; expected_revision: number };
    const deadline = performance.now() + OUTPUT_COMMIT_MS;
    if (attempt.pendingOutputs >= MAX_PENDING) {
      respond(attempt, envelope.request_id, "output_capacity", false);
      return;
    }
    attempt.pendingOutputs++;
    attempt.outputChain = attempt.outputChain.then(async () => {
      if (current !== attempt || !artifact || !state) return;
      if (performance.now() >= deadline) {
        respond(attempt, envelope.request_id, "output_timeout", false);
        return;
      }
      const port = artifact.outputs[payload.name];
      if (!port || !validPort(payload.value, port)) { respond(attempt, envelope.request_id, "invalid_output", false); return; }
      try { copyFinite(payload.value); } catch { respond(attempt, envelope.request_id, "invalid_output", false); return; }
      if (payload.expected_revision !== state.revision) {
        send(attempt, "state", state);
        respond(attempt, envelope.request_id, "stale_revision", false);
        return;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      let onAbort: (() => void) | undefined;
      const limit = new Promise<{ kind: "timeout" | "retired" }>(resolve => {
        timer = setTimeout(() => resolve({ kind: "timeout" }), Math.max(0, deadline - performance.now()));
        onAbort = () => resolve({ kind: "retired" });
        attempt.controller.signal.addEventListener("abort", onAbort, { once: true });
      });
      const commit = Promise.resolve().then(async () => {
        if (current !== attempt || attempt.controller.signal.aborted) return { kind: "retired" as const };
        if (performance.now() >= deadline) return { kind: "timeout" as const };
        const value = await options.stateBinding.commitOutput(payload.name, payload.value, payload.expected_revision);
        return { kind: "committed" as const, value };
      }).catch(() => ({ kind: "rejected" as const }));
      const outcome = await Promise.race([commit, limit]);
      if (timer) clearTimeout(timer);
      if (onAbort) attempt.controller.signal.removeEventListener("abort", onAbort);
      if (current !== attempt || outcome.kind === "retired") return;
      if (outcome.kind === "committed" && performance.now() < deadline) {
        updateState(outcome.value);
        if (current === attempt && state) respond(attempt, envelope.request_id, state);
        return;
      }
      try { updateState(options.stateBinding.getSnapshot()); }
      catch { fail(attempt, "invalid_state"); return; }
      if (current === attempt && state) send(attempt, "state", state);
      respond(attempt, envelope.request_id,
        outcome.kind === "timeout" || performance.now() >= deadline ? "output_timeout" : "output_rejected", false);
    }).catch(() => { if (current === attempt) respond(attempt, envelope.request_id, "output_rejected", false); })
      .finally(() => { attempt.pendingOutputs--; });
  }

  function invoke(attempt: Attempt, envelope: Envelope): void {
    const payload = envelope.payload as { name: string; args: unknown; invocation_id: string };
    const registration = options.actions[payload.name];
    if (!artifact?.required_actions.includes(payload.name) || !registration || !ID.test(payload.invocation_id)) {
      respond(attempt, envelope.request_id, { status: "rejected", code: "action_unavailable" }); return;
    }
    let args: unknown;
    let fingerprint: string;
    try {
      args = copyFinite(payload.args);
      fingerprint = `${payload.name}\n${canonical(args)}`;
    } catch { respond(attempt, envelope.request_id, { status: "rejected", code: "invalid_args" }); return; }
    const old = invocations.get(payload.invocation_id);
    if (old) {
      if (old.fingerprint !== fingerprint) {
        respond(attempt, envelope.request_id, { status: "rejected", code: "invocation_conflict" }); return;
      }
      void old.result.then(outcome => respond(attempt, envelope.request_id, outcome));
      return;
    }
    if (paused) {
      respond(attempt, envelope.request_id, { status: "rejected", code: "paused" }); return;
    }
    if (invocations.size >= MAX_INVOCATIONS || pendingInvocations >= MAX_PENDING) {
      respond(attempt, envelope.request_id, { status: "rejected", code: "invocation_limit" }); return;
    }
    if (!Number.isSafeInteger(registration.timeoutMs) || registration.timeoutMs < 1 || registration.timeoutMs > 60_000) {
      respond(attempt, envelope.request_id, { status: "rejected", code: "invalid_registration" }); return;
    }
    let complete!: (outcome: AegisActionOutcome) => void;
    const result = new Promise<AegisActionOutcome>(resolve => { complete = resolve; });
    const entry: Invocation = { fingerprint, result, complete: outcome => {
      if (entry.finished) return;
      entry.finished = true;
      entry.cancelAuthorization?.();
      entry.cancelAuthorization = undefined;
      pendingInvocations--;
      complete(safeOutcome(outcome));
    }, abort: new AbortController(), finished: false, invoked: false };
    invocations.set(payload.invocation_id, entry);
    pendingInvocations++;
    // One budget for decode, both authorizations, describe and handle; paused while the user decides.
    let deadline = performance.now() + registration.timeoutMs;
    void result.then(outcome => respond(attempt, envelope.request_id, outcome));
    void (async () => {
      // Show and execute the same value: the program cannot change it once it has been sent.
      deepFreeze(args);
      let decoded: unknown;
      try { decoded = registration.decode(args); }
      catch { entry.complete({ status: "rejected", code: "invalid_args" }); return; }
      const authorize = async (): Promise<"allowed" | "denied" | "timed_out" | "gone"> => {
        if (performance.now() >= deadline) return "timed_out";
        let cancelAuthorization!: () => void;
        const authorizationLimit = new Promise<"timed_out" | "cancelled">(resolve => {
          const timer = setTimeout(() => resolve("timed_out"), Math.max(0, deadline - performance.now()));
          cancelAuthorization = () => { clearTimeout(timer); resolve("cancelled"); };
        });
        entry.cancelAuthorization = cancelAuthorization;
        const authorization = Promise.resolve().then(() =>
          entry.finished || current !== attempt || performance.now() >= deadline ? false : registration.authorize(decoded)).then(
          allowed => allowed === true, () => false,
        );
        const authorized = await Promise.race([authorization, authorizationLimit]);
        cancelAuthorization();
        entry.cancelAuthorization = undefined;
        if (entry.finished || current !== attempt) return "gone";
        if (authorized === "timed_out" || performance.now() >= deadline) return "timed_out";
        return authorized === true ? "allowed" : "denied";
      };
      const refused = (verdict: "denied" | "timed_out" | "gone"): void => {
        if (verdict === "timed_out") entry.complete({ status: "rejected", code: "authorization_timeout" });
        else if (verdict === "denied") entry.complete({ status: "rejected", code: "not_authorized" });
      };
      const first = await authorize();
      if (first !== "allowed") { refused(first); return; }
      if (registration.consequence === "confirm") {
        const { answer, waited } = await confirmAction(attempt, payload.name, registration, args, decoded, entry, deadline);
        deadline += waited;
        if (entry.finished || current !== attempt) return;
        if (answer !== "confirmed") { entry.complete(answer); return; }
        // Host state may have changed while the user read the confirmation.
        const second = await authorize();
        if (second !== "allowed") { refused(second); return; }
      }
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        entry.complete({ status: "rejected", code: "authorization_timeout" }); return;
      }
      const timer = setTimeout(() => {
        entry.abort.abort();
        entry.complete({ status: "unknown", code: "action_timeout" });
      }, remaining);
      try {
        entry.invoked = true;
        const outcome = await registration.handle(decoded, { signal: entry.abort.signal });
        entry.complete(performance.now() >= deadline
          ? { status: "unknown", code: "action_timeout" }
          : safeOutcome(outcome));
      } catch {
        entry.complete(performance.now() >= deadline
          ? { status: "unknown", code: "action_timeout" }
          : { status: "failed", code: "action_failed" });
      } finally { clearTimeout(timer); }
    })();
  }

  /**
   * Called just before a confirmation bar is removed. If keyboard focus is still inside it, return
   * focus to where it was (usually the program frame) once the bar is gone, so Tab order continues
   * from there. Never move focus the user already took elsewhere, or into a paused or retired frame.
   */
  function handBackFocus(bar: HTMLElement, previous: Element | null, attempt: Attempt): () => void {
    const focused = doc.activeElement;
    if (!focused || (focused !== bar && !bar.contains?.(focused))) return () => {};
    return () => {
      if (paused || disposed || current !== attempt) return;
      const target = previous && previous !== bar && previous.isConnected ? previous
        : attempt.iframe?.isConnected ? attempt.iframe : undefined;
      (target as HTMLElement | undefined)?.focus?.({ preventScroll: true });
    };
  }

  function confirmationControl(label: string): HTMLButtonElement {
    const button = doc.createElement("button");
    button.type = "button";
    button.textContent = label;
    styleControl(button);
    button.style.backgroundColor = "transparent";
    button.style.border = "1px solid currentColor";
    button.style.borderRadius = "4px";
    return button;
  }

  /**
   * The Host draws its own confirmation. Same rules as the SDK's panel: one at a time, the 25 s
   * expiry, revocation and the refusal limit stay here; the signal tells the Host to close its UI
   * when the SDK ends the request. Only an explicit false is the user saying no.
   */
  function askHost(attempt: Attempt, action: string, shown: ShownConfirmation):
    Promise<{ answer: "confirmed" | AegisActionOutcome; waited: number }> {
    return new Promise(resolve => {
      const controller = new AbortController();
      const askedAt = performance.now();
      let active = true;
      const mine = { epoch: attempt.epoch, cancel: () => finish({ status: "rejected", code: "confirmation_revoked" }, false, true) };
      const finish = (answer: "confirmed" | AegisActionOutcome, refusal = false, ended = false) => {
        if (!active) return;
        active = false;
        clearTimeout(timer);
        if (ended) controller.abort();
        endConfirmation(mine);
        if (refusal) attempt.confirmRefusals++;
        else if (answer === "confirmed") attempt.confirmRefusals = 0;
        resolve({ answer, waited: performance.now() - askedAt });
      };
      const timer = setTimeout(() => finish({ status: "rejected", code: "confirmation_expired" }, true, true), CONFIRM_MS);
      confirmation = mine;
      const request: AegisConfirmationRequest = {
        action, title: shown.title,
        fields: shown.fields.map(field => ({ ...field })),
        programText: shown.programText.map(entry => ({ ...entry })),
      };
      deepFreeze(request);
      const failed = () => finish({ status: "rejected", code: "confirmation_failed" }, false, true);
      let answer: Promise<boolean>;
      try { answer = Promise.resolve(options.confirmAction!(request, { signal: controller.signal })); }
      catch { failed(); return; }
      answer.then(value => {
        if (current !== attempt || paused || disposed) finish({ status: "rejected", code: "confirmation_revoked" }, false, true);
        // The expiry timer may not have run yet on a busy page; the clock decides.
        else if (performance.now() - askedAt >= CONFIRM_MS) finish({ status: "rejected", code: "confirmation_expired" }, true, true);
        else if (value === true) finish("confirmed");
        else if (value === false) finish({ status: "cancelled" }, true);
        else failed();
      }, failed);
    });
  }

  /**
   * Ask the user, outside the program frame, with Host text only. Resolves "confirmed" or the
   * outcome to return to the program; never calls the handler itself.
   */
  function confirmAction(
    attempt: Attempt, name: string, registration: AegisActionRegistration, rawArgs: unknown, decoded: unknown,
    entry: Invocation, deadline: number,
  ): Promise<{ answer: "confirmed" | AegisActionOutcome; waited: number }> {
    const refuse = (code: string) => Promise.resolve({ answer: { status: "rejected", code } as const, waited: 0 });
    if (!rawArgs || typeof rawArgs !== "object" || Array.isArray(rawArgs)) return refuse("invalid_args");
    if (attempt.confirmRefusals >= CONFIRM_REFUSALS) return refuse("confirmation_blocked");
    if (confirmation) return refuse("confirmation_pending");
    if (paused || disposed || current !== attempt || entry.finished) return refuse("confirmation_revoked");
    let described: ShownConfirmation | string;
    try { described = checkConfirmation(registration.describe!(decoded), Object.keys(rawArgs)); }
    catch { described = "confirmation_incomplete"; }
    if (typeof described === "string") return refuse(described);
    // describe is Host work and uses the budget; only the time the user has the bar is paused.
    if (performance.now() >= deadline) return refuse("authorization_timeout");
    const shown = described;
    if (options.confirmAction) return askHost(attempt, name, shown);
    return new Promise(resolve => {
      const bar = doc.createElement("div");
      bar.className = "littlepress-program-confirmation";
      bar.setAttribute("role", "group");
      bar.setAttribute("aria-label", shown.title);
      bar.tabIndex = -1;
      bar.style.boxSizing = "border-box";
      bar.style.display = "flex";
      bar.style.flexDirection = "column";
      bar.style.gap = "8px";
      bar.style.maxWidth = "100%";
      bar.style.minWidth = "0";
      bar.style.maxHeight = "60vh";
      bar.style.overflowY = "auto";
      styleConfirmationPanel(bar, dark);
      const plainLine = (content: string, weight = "") => {
        const line = doc.createElement("p");
        line.textContent = content;
        line.style.margin = "0";
        line.style.overflowWrap = "anywhere";
        line.style.whiteSpace = "pre-wrap";
        line.style.lineHeight = "1.5";
        if (weight) line.style.fontWeight = weight;
        return line;
      };
      bar.append(panelHeading(doc, messages.confirmationRequired), plainLine(shown.title, "600"));
      for (const field of shown.fields) bar.append(plainLine(`${field.label}: ${field.value}`));
      if (shown.programText.length) {
        const quoted = doc.createElement("div");
        quoted.style.borderLeft = "3px solid currentColor";
        quoted.style.paddingLeft = "8px";
        quoted.append(plainLine(messages.programContent, "600"));
        for (const entry of shown.programText) {
          quoted.append(plainLine(entry.label));
          quoted.append(plainLine(entry.text));
        }
        bar.append(quoted);
      }
      const buttons = doc.createElement("div");
      buttons.style.display = "flex";
      buttons.style.flexWrap = "wrap";
      buttons.style.gap = "8px";
      const cancel = confirmationControl(messages.cancel);
      const accept = confirmationControl(messages.confirm);
      stylePrimary(accept, dark);
      buttons.append(cancel, accept);
      bar.append(buttons);
      root.append(bar);
      let active = true;
      const shownAt = performance.now();
      let armed = () => false;
      const focusedBefore = doc.activeElement;
      const mine = { epoch: attempt.epoch, cancel: () => finish({ status: "rejected", code: "confirmation_revoked" }) };
      const finish = (answer: "confirmed" | AegisActionOutcome, refusal = false) => {
        if (!active) return;
        active = false;
        clearTimeout(timer);
        const restoreFocus = handBackFocus(bar, focusedBefore, attempt);
        bar.remove();
        restoreFocus();
        endConfirmation(mine);
        if (refusal) attempt.confirmRefusals++;
        else if (answer === "confirmed") attempt.confirmRefusals = 0;
        resolve({ answer, waited: performance.now() - shownAt });
      };
      const timer = setTimeout(() => finish({ status: "rejected", code: "confirmation_expired" }, true), CONFIRM_MS);
      confirmation = mine;
      // The contract's "cancelled" is exactly "the user said no"; it carries no code.
      cancel.addEventListener("click", () => finish({ status: "cancelled" }, true));
      accept.addEventListener("click", (event: Event) => {
        // Only a real click on our own control, once it has held still for the arming delay, can confirm.
        if (!event.isTrusted || !armed()) return;
        // The expiry timer may not have run yet on a busy page; the clock decides.
        if (performance.now() - shownAt >= CONFIRM_MS) {
          finish({ status: "rejected", code: "confirmation_expired" }, true);
          return;
        }
        if (current !== attempt || paused || disposed) {
          finish({ status: "rejected", code: "confirmation_revoked" });
          return;
        }
        finish("confirmed");
      });
      // Bring it into view, but leave focus off Confirm so a held key cannot accept it.
      bar.scrollIntoView?.({ block: "nearest" });
      bar.focus?.({ preventScroll: true });
      armed = steadyArming(accept, () => active);
    });
  }

  function openUrl(attempt: Attempt, envelope: Envelope): void {
    const payload = envelope.payload as { name: string; url: string };
    const url = payload.name === "openUrl" && artifact?.client_effects.includes("openUrl")
      ? urlAllowed(payload.url, options.allowedOpenUrlOrigins ?? []) : null;
    if (paused) { respond(attempt, envelope.request_id, "paused", false); return; }
    if (!url || !attempt.ready) { respond(attempt, envelope.request_id, "effect_rejected", false); return; }
    if (confirmation) { respond(attempt, envelope.request_id, "effect_pending", false); return; }
    const bar = doc.createElement("div");
    bar.className = "littlepress-program-confirmation";
    bar.style.boxSizing = "border-box";
    bar.style.display = "flex";
    bar.style.flexWrap = "wrap";
    bar.style.alignItems = "center";
    bar.style.gap = "8px";
    bar.style.maxWidth = "100%";
    bar.style.minWidth = "0";
    styleConfirmationPanel(bar, dark);
    const heading = panelHeading(doc, messages.confirmationRequired);
    heading.style.flexBasis = "100%";
    const label = doc.createElement("span");
    label.textContent = messages.open(url.href);
    label.style.flexBasis = "100%";
    label.style.minWidth = "0";
    label.style.overflowWrap = "anywhere";
    label.style.lineHeight = "1.5";
    const link = doc.createElement("a");
    link.textContent = messages.openLink;
    link.href = url.href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.referrerPolicy = "no-referrer";
    styleControl(link);
    stylePrimary(link, dark);
    const cancel = doc.createElement("button");
    cancel.type = "button";
    cancel.textContent = messages.cancel;
    styleControl(cancel);
    cancel.style.backgroundColor = "transparent";
    cancel.style.border = "1px solid currentColor";
    cancel.style.borderRadius = "4px";
    // Same order as action confirmations: Cancel first, the primary control last.
    bar.append(heading, label, cancel, link);
    const focusedBefore = doc.activeElement;
    root.append(bar);
    let active = true;
    let activating = false;
    const finish = (code: string, success = false) => {
      if (!active) return;
      active = false;
      clearTimeout(timer);
      const restoreFocus = handBackFocus(bar, focusedBefore, attempt);
      bar.remove();
      restoreFocus();
      if (confirmation?.epoch === attempt.epoch) endConfirmation(confirmation);
      respond(attempt, envelope.request_id, success ? { status: "link_activated" } : code, success);
    };
    const expiresAt = Date.now() + CONFIRM_MS;
    const armed = steadyArming(link, () => active);
    const timer = setTimeout(() => finish("effect_expired"), CONFIRM_MS);
    confirmation = { epoch: attempt.epoch, cancel: () => finish("effect_cancelled") };
    cancel.addEventListener("click", () => finish("effect_cancelled"));
    link.addEventListener("click", event => {
      if (Date.now() >= expiresAt) {
        event.preventDefault();
        finish("effect_expired");
        return;
      }
      if (!active || !event.isTrusted || current !== attempt || paused || disposed) {
        event.preventDefault();
        finish("effect_cancelled");
        return;
      }
      if (activating) { event.preventDefault(); return; }
      // Like Confirm, the link ignores a click until it has held still for the arming delay.
      if (!armed()) { event.preventDefault(); return; }
      activating = true;
      // Leave the anchor connected until the browser completes its native click default action.
      setTimeout(() => finish(event.defaultPrevented ? "effect_cancelled" : "", !event.defaultPrevented), 0);
    });
  }

  /**
   * Reads one manifest-listed module, verifies its bytes and hands the text to the fixed display.
   * Only a request with exactly the bootstrap's keys and the page's nonce is answered, as on Android
   * and iOS; any other gets no answer.
   */
  function sendModule(attempt: Attempt, request: { nonce?: unknown; asset_key?: unknown }): void {
    const assetKey = request.asset_key;
    const keys = Object.keys(request).sort();
    if (keys.length !== MODULE_REQUEST_KEYS.length || keys.some((key, index) => key !== MODULE_REQUEST_KEYS[index])) return;
    if (request.nonce !== attempt.nonce || typeof assetKey !== "string" || !attempt.assets || !artifact) return;
    const reply = (source: string | null) => {
      if (current === attempt && !disposed) attempt.port?.postMessage({ type: "lp-module", asset_key: assetKey, source });
    };
    readRuntimeModule(options, artifact, attempt.assets, assetKey, attempt.controller.signal).then(reply, (error: unknown) => {
      reply(null);
      // The program keeps running and its frame shows a short note; the Host learns why, so a
      // missing or altered module file is not mistaken for a device without WebGL.
      const code = error instanceof HostFailure ? error.code : "asset_read_failed";
      if (current !== attempt || disposed || code === "cancelled") return;
      try { options.onModuleFailure?.({ module: assetKey, code }); } catch { /* Host callback */ }
    });
  }

  /**
   * Reads one answer-authorized raster image for `aegis-quickjs-ui` 2.1.0+, verifies PNG/JPEG/WebP
   * magic bytes, header dimensions and manifest limits, and hands the bytes directly to the
   * trusted display layer over the independent resource channel (outside the 32 KiB JSON bridge).
   */
  function sendImage(attempt: Attempt, request: { nonce?: unknown; image_key?: unknown }): void {
    const imageKey = request.image_key;
    const keys = Object.keys(request).sort();
    if (keys.length !== IMAGE_REQUEST_KEYS.length || keys.some((key, index) => key !== IMAGE_REQUEST_KEYS[index])) return;
    if (request.nonce !== attempt.nonce || typeof imageKey !== "string" || !attempt.assets) return;
    const replyNull = () => {
      if (current === attempt && !disposed) {
        attempt.port?.postMessage({ type: "lp-image", image_key: imageKey, media_type: null, bytes: null });
      }
    };
    const limits = attempt.assets.imageLimits;
    const reader = options.readImage;
    const allowed = options.allowedImageKeys;
    if (!limits || !reader || !HOST_IMAGE_KEY_RE.test(imageKey)) { replyNull(); return; }
    if (allowed && !allowed.includes(imageKey)) { replyNull(); return; }
    if (!attempt.requestedImageKeys.has(imageKey)) {
      if (attempt.requestedImageKeys.size >= limits.max_keys) { replyNull(); return; }
      attempt.requestedImageKeys.add(imageKey);
    }
    readHostImageBounded(reader, imageKey, limits, attempt.controller.signal).then((resolved) => {
      if (current !== attempt || disposed) return;
      if (!resolved || attempt.deliveredImageBytes + resolved.bytes.byteLength > limits.total_bytes) {
        replyNull();
        return;
      }
      attempt.deliveredImageBytes += resolved.bytes.byteLength;
      attempt.port?.postMessage(
        { type: "lp-image", image_key: imageKey, media_type: resolved.mediaType, bytes: resolved.bytes },
        [resolved.bytes.buffer],
      );
    });
  }

  /**
   * Handles one Display-encoded canvas PNG export for `aegis-quickjs-ui` 2.1.0+ over the
   * independent resource channel. Re-validates PNG magic bytes, dimensions and manifest limits,
   * sanitizes the filename, and hands the bytes to the Host's `saveImage` without ever reporting
   * a file path or save outcome back to the page.
   */
  function saveExportedImage(
    attempt: Attempt,
    request: { nonce?: unknown; filename?: unknown; media_type?: unknown; bytes?: unknown },
  ): void {
    const keys = Object.keys(request).sort();
    if (keys.length !== IMAGE_SAVE_KEYS.length || keys.some((key, index) => key !== IMAGE_SAVE_KEYS[index])) return;
    if (request.nonce !== attempt.nonce || !attempt.assets || !attempt.ready || paused || disposed) return;
    const limits = attempt.assets.imageLimits;
    const saver = options.saveImage;
    if (!limits || !saver || attempt.savingImage) return;
    const now = performance.now();
    if (now - attempt.lastSavedImageAt < IMAGE_SAVE_COOLDOWN_MS) return;
    if (request.media_type !== "image/png" || !(request.bytes instanceof Uint8Array)) return;
    if (request.bytes.byteLength < 1 || request.bytes.byteLength > limits.max_bytes) return;
    const owned = new Uint8Array(request.bytes);
    if (!inspectExportPng(owned, limits)) return;
    const filename = sanitizeExportPngFilename(request.filename);
    attempt.savingImage = true;
    attempt.lastSavedImageAt = now;
    Promise.resolve()
      .then(() => {
        if (current !== attempt || paused || disposed) return;
        return saver({ filename, mediaType: "image/png", bytes: owned });
      })
      .catch(() => { /* Never leak save errors back to the page or program. */ })
      .finally(() => { attempt.savingImage = false; });
  }

  /** The program area takes the height its content needs, within the Host's own layout. */
  function resizeToContent(attempt: Attempt, height: number): void {
    if (!attempt.iframe || options.autoHeight === false) return;
    // Retain only the latest content_size before first_frame so pre-paint measurements never flash
    // and a sole early measurement is never lost.
    if (!attempt.ready) { attempt.pendingHeight = height; return; }
    // The confirmation sits below the program area. While it is open the area keeps its height,
    // so the program cannot move Confirm under the user's pointer; the latest request waits.
    if (confirmation?.epoch === attempt.epoch) { attempt.heldHeight = height; return; }
    const next = Math.max(1, Math.min(height, options.maxHeight ?? 4000));
    attempt.iframe.style.minHeight = "0";
    attempt.iframe.style.height = `${next}px`;
    root.style.minHeight = "0";
    root.style.height = "auto";
    try { options.onContentSize?.({ height: next }); } catch { /* Host callback */ }
  }

  function onPort(attempt: Attempt, raw: unknown): void {
    if (current !== attempt || disposed) return;
    if (attempt.ui && raw !== null && typeof raw === "object" && (raw as { type?: unknown }).type === "lp-module-request") {
      sendModule(attempt, raw as { nonce?: unknown; asset_key?: unknown });
      return;
    }
    if (attempt.ui && raw !== null && typeof raw === "object" && (raw as { type?: unknown }).type === "lp-image-request") {
      sendImage(attempt, raw as { nonce?: unknown; image_key?: unknown });
      return;
    }
    if (attempt.ui && raw !== null && typeof raw === "object" && (raw as { type?: unknown }).type === "lp-image-save") {
      saveExportedImage(attempt, raw as { nonce?: unknown; filename?: unknown; media_type?: unknown; bytes?: unknown });
      return;
    }
    let envelope: Envelope;
    try {
      const parsed: Envelope | UiEnvelope = attempt.ui ? parseAegisUiEnvelope(raw) : parseAegisEnvelope(raw);
      // Only the Host sends `environment`.
      if (parsed.kind === "environment") { fail(attempt, "unexpected_message"); return; }
      if (parsed.kind === "report" || parsed.kind === "content_size") {
        if (parsed.bridge_version !== 1 || parsed.instance_id !== instanceId
          || parsed.session_id !== sessionId || parsed.execution_epoch !== attempt.epoch) return;
        if (parsed.kind === "report") {
          // What the program says happened is untrusted text for the Host to interpret.
          try { options.onReport?.({ name: parsed.payload.name, data: parsed.payload.data }); } catch { /* Host callback */ }
        } else resizeToContent(attempt, parsed.payload.height);
        return;
      }
      envelope = parsed;
    }
    catch { fail(attempt, "invalid_message"); return; }
    if (envelope.bridge_version !== 1 || envelope.instance_id !== instanceId
      || envelope.session_id !== sessionId || envelope.execution_epoch !== attempt.epoch) return;
    if (envelope.kind === "set_output" || envelope.kind === "invoke" || envelope.kind === "client_effect") {
      // Keep at most 4,096 executable request IDs per attempt; control notices consume no slots.
      if (attempt.executableRequestIds.has(envelope.request_id)
        || attempt.executableRequestIds.size >= MAX_EXEC_REQUEST_IDS) {
        fail(attempt, "request_conflict"); return;
      }
      attempt.executableRequestIds.add(envelope.request_id);
    }
    if (paused && (envelope.kind === "set_output" || envelope.kind === "client_effect")) {
      respond(attempt, envelope.request_id, "paused", false); return;
    }
    switch (envelope.kind) {
      case "ready": attempt.runnerReady = true; return;
      case "first_frame": {
        const payload = envelope.payload as { state_revision: number };
        if (!attempt.runnerReady) { fail(attempt, "unexpected_message"); return; }
        if (!state || payload.state_revision !== state.revision) {
          if (state) send(attempt, "state", state);
          return;
        }
        if (!attempt.ready) {
          attempt.ready = true;
          clearWatchdog(attempt);
          attempt.loading?.remove();
          if (attempt.iframe) {
            if (attempt.ui && options.autoHeight !== false) {
              attempt.iframe.style.position = "";
              attempt.iframe.style.inset = "";
            }
            if (attempt.pendingHeight !== undefined) {
              const pending = attempt.pendingHeight;
              attempt.pendingHeight = undefined;
              resizeToContent(attempt, pending);
            }
            attempt.iframe.style.opacity = "1";
            attempt.iframe.style.pointerEvents = "auto";
            attempt.iframe.inert = false;
            attempt.iframe.setAttribute("aria-hidden", "false");
          }
          if (!paused) notify({ status: "ready" });
          attempt.settle();
        }
        return;
      }
      case "failed": fail(attempt, envelope.payload.code); return;
      case "set_output": handleOutput(attempt, envelope); return;
      case "invoke": invoke(attempt, envelope); return;
      case "client_effect": openUrl(attempt, envelope); return;
      default: fail(attempt, "unexpected_message");
    }
  }

  function bootstrapUrl(nonce: string): string {
    let url: URL;
    try { url = new URL(options.bootstrapUrl!); }
    catch { throw new HostFailure("invalid_bootstrap_url"); }
    if (!(url.protocol === "https:" || (url.protocol === "http:" && isLoopback(url.hostname)))
      || url.origin === browser.location.origin || url.username || url.password
      || url.search || url.hash || !url.pathname.endsWith("/bootstrap.html"))
      throw new HostFailure("invalid_bootstrap_url");
    url.hash = new URLSearchParams({ nonce, transport: "web" }).toString();
    return url.href;
  }

  async function start(): Promise<void> {
    if (disposed) return;
    const previous = current;
    current = undefined;
    if (previous) stop(previous);
    const attempt: Attempt = {
      epoch: ++epoch, controller: new AbortController(), nonce: "", ready: false, runnerReady: false,
      executableRequestIds: new Set(), watchdogArmed: false, remaining: WATCHDOG_MS, startedAt: 0,
      settle: () => {}, outputChain: Promise.resolve(), pendingOutputs: 0, confirmRefusals: 0,
      requestedImageKeys: new Set(), deliveredImageBytes: 0, savingImage: false, lastSavedImageAt: -IMAGE_SAVE_COOLDOWN_MS,
    };
    current = attempt;
    attempt.loading = show(messages.loading);
    notify({ status: "loading" });
    try {
      // Every registration states its consequence before anything is read or framed.
      if (!registrationsValid(options.actions)
        || (options.confirmAction !== undefined && typeof options.confirmAction !== "function"))
        throw new HostFailure("invalid_registration");
      const policy = { ...options.policy,
        registeredActions: options.policy.registeredActions.filter(name => Object.hasOwn(options.actions, name)),
        clientEffects: options.policy.clientEffects.filter(name => name === "openUrl" &&
          (options.allowedOpenUrlOrigins?.length ?? 0) > 0),
      };
      const prepared = await prepareAegisArtifact({
        artifact: options.artifact, policy, readSource: options.readSource,
        signal: attempt.controller.signal,
      });
      if (current !== attempt) return;
      if (prepared.status === "fallback") {
        current = undefined;
        stop(attempt);
        show(prepared.fallbackText);
        notify({ status: "fallback", reason: prepared.reason });
        return;
      }
      if (prepared.status === "failed") throw new HostFailure(prepared.error.code);
      artifact = prepared.artifact;
      if (!instanceId) instanceId = randomId();
      if (!sessionId) sessionId = randomId();
      attempt.nonce = randomId();
      // URL validation precedes runtime reads and iframe creation.
      const url = options.bootstrapUrl === undefined ? undefined : bootstrapUrl(attempt.nonce);
      environmentOf(environmentOption);
      const assets = await loadRuntime(options, artifact, attempt.controller.signal);
      if (current !== attempt) return;
      attempt.ui = artifact.runtime.id === AEGIS_UI_RUNTIME.id;
      attempt.assets = assets;
      updateState(options.stateBinding.getSnapshot());
      if (current !== attempt || !state) return;
      const autoSizedUi = attempt.ui && options.autoHeight !== false;
      const iframe = doc.createElement("iframe");
      iframe.title = messages.title;
      iframe.setAttribute("sandbox", "allow-scripts");
      iframe.referrerPolicy = "no-referrer";
      iframe.style.display = "block";
      iframe.style.width = "100%";
      iframe.style.height = autoSizedUi ? "1px" : "100%";
      iframe.style.minHeight = autoSizedUi ? "0" : "480px";
      iframe.style.border = "0";
      if (autoSizedUi) {
        iframe.style.position = "absolute";
        iframe.style.inset = "0";
      }
      // Keep rendering active: visibility:hidden suspends iframe animation frames.
      iframe.style.opacity = "0";
      iframe.style.pointerEvents = "none";
      iframe.inert = true;
      iframe.setAttribute("aria-hidden", "true");
      root.style.position = "relative";
      root.style.width = "100%";
      root.style.height = autoSizedUi ? "auto" : "100%";
      root.style.minHeight = autoSizedUi ? "0" : "480px";
      if (url) {
        iframe.src = url;
      } else {
        // Only manifest-verified fixed code enters srcdoc. Delivered programs go through lp-launch
        // into QuickJS and are never interpolated into the HTML. With `sceneScripts`, the fixed
        // display hands a `<ThreeScene>`'s function to a Worker of the frame as a browser script.
        const script = /<script src="bootstrap\.js" integrity="(sha256-[A-Za-z0-9+/=]+)" crossorigin="anonymous"><\/script>/g;
        const matches = [...assets.bootstrapHtml.matchAll(script)];
        if (matches.length !== 1 || !assets.bootstrapHtml.includes("script-src 'self'")
          || /<\/script[\s/>]/i.test(assets.bootstrapSource)) throw new HostFailure("invalid_bootstrap_html");
        const params = new URLSearchParams({ nonce: attempt.nonce, transport: "web" }).toString().replaceAll("&", "&amp;");
        iframe.srcdoc = assets.bootstrapHtml.replace("script-src 'self'", `script-src '${matches[0][1]}'`)
          .replace(script, () => `<script data-lp-bootstrap="${params}">${assets.bootstrapSource}</script>`);
      }
      attempt.iframe = iframe;
      const ready = new Promise<void>(resolve => { attempt.settle = resolve; });
      const onReady = (event: MessageEvent) => {
        if (current !== attempt || event.source !== iframe.contentWindow || event.origin !== "null") return;
        const data = event.data;
        if (!data || typeof data !== "object" || Object.getPrototypeOf(data) !== Object.prototype
          || Object.keys(data).length !== 3 || data.type !== "lp-bootstrap-ready"
          || data.nonce !== attempt.nonce || data.bridge_version !== 1 || attempt.port) return;
        const channel = new MessageChannel();
        attempt.port = channel.port1;
        channel.port1.onmessage = portEvent => onPort(attempt, portEvent.data);
        browser.removeEventListener("message", onReady);
        iframe.contentWindow?.postMessage({ type: "lp-connect", nonce: attempt.nonce }, "*", [channel.port2]);
        if (current !== attempt || !state) return;
        channel.port1.postMessage({
          type: "lp-launch",
          identity: { bridge_version: 1, instance_id: instanceId, session_id: sessionId, execution_epoch: attempt.epoch },
          artifact, sourceText: prepared.sourceText,
          displaySource: assets.displaySource, workerSource: assets.workerSource,
          ...(assets.imageLimits ? { imageLimits: assets.imageLimits } : {}),
          canSaveImage: Boolean(assets.imageLimits && options.saveImage),
          canRunSceneScripts: options.sceneScripts === true,
          state, environment: environmentOf(environmentOption),
        });
        if (paused) send(attempt, "pause", {});
      };
      browser.addEventListener("message", onReady);
      const oldSettle = attempt.settle;
      attempt.settle = () => { browser.removeEventListener("message", onReady); oldSettle(); };
      if (attempt.loading && !autoSizedUi) {
        attempt.loading.style.position = "absolute";
        attempt.loading.style.inset = "0";
        attempt.loading.style.margin = "0";
      }
      root.append(iframe);
      attempt.watchdogArmed = true;
      startWatchdog(attempt);
      await ready;
    } catch (error) {
      if (current === attempt) fail(attempt, codeOf(error));
    }
  }

  function retryProgram(): Promise<void> {
    if (disposed) return Promise.resolve();
    if (pendingStart) return pendingStart;
    const promise = start();
    pendingStart = promise;
    void promise.finally(() => { if (pendingStart === promise) pendingStart = undefined; });
    return promise;
  }

  function synchronizePause(): void {
    if (disposed) return;
    const next = manualPaused || pagePaused || hidden;
    if (next === paused) return;
    paused = next;
    if (paused) {
      revokeConfirmation();
      if (current) {
        clearWatchdog(current);
        send(current, "pause", {});
        notify({ status: "suspended" });
      }
      return;
    }
    if (current) {
      if (artifact) updateState(options.stateBinding.getSnapshot());
      if (current?.port && state) send(current, "state", state);
      if (current) {
        send(current, "resume", {});
        startWatchdog(current);
        notify(current.ready ? { status: "ready" } : { status: "loading" });
      }
    }
  }
  function onVisibility(): void { hidden = doc.visibilityState === "hidden"; synchronizePause(); }
  function onPageHide(): void { pagePaused = true; synchronizePause(); }
  function onPageShow(): void {
    pagePaused = false;
    hidden = doc.visibilityState === "hidden";
    synchronizePause();
  }
  function onIntersection(entries: IntersectionObserverEntry[]): void {
    const entry = entries.at(-1);
    if (!entry || disposed) return;
    // Keep this to isIntersecting: with the default threshold, moving from touching the viewport
    // edge to visible produces no new entry, so a zero-area rule could leave the timer stopped.
    offscreen = !entry.isIntersecting;
    if (!current) return;
    if (offscreen) clearWatchdog(current);
    else startWatchdog(current);
  }
  function updateEnvironment(next: AegisEnvironment): void {
    if (disposed) return;
    const checked = environmentOf(next);
    environmentOption = next;
    messages = messagesFor(checked.locale);
    dark = checked.theme === "dark";
    // `aegis-quickjs-ui` takes it without a restart. A program that has not connected yet gets it
    // in its launch; the first runtime gets it at its next start.
    if (current?.ui && current.port) send(current, "environment", checked);
  }
  function pause(): void { manualPaused = true; synchronizePause(); }
  function resume(): void { manualPaused = false; synchronizePause(); }
  function dispose(): void {
    if (disposed) return;
    disposed = true;
    doc.removeEventListener("visibilitychange", onVisibility);
    doc.removeEventListener("freeze", onPageHide);
    doc.removeEventListener("resume", onPageShow);
    browser.removeEventListener("pagehide", onPageHide);
    browser.removeEventListener("pageshow", onPageShow);
    browser.removeEventListener("freeze", onPageHide);
    browser.removeEventListener("resume", onPageShow);
    unsubscribe();
    viewport?.disconnect();
    const attempt = current;
    current = undefined;
    if (attempt) stop(attempt);
    root.remove();
    notify({ status: "disposed" });
  }

  const unsubscribe = options.stateBinding.subscribe(updateState);
  const viewport = typeof browser.IntersectionObserver === "function" ? new browser.IntersectionObserver(onIntersection) : undefined;
  viewport?.observe(root);
  doc.addEventListener("visibilitychange", onVisibility);
  doc.addEventListener("freeze", onPageHide);
  doc.addEventListener("resume", onPageShow);
  browser.addEventListener("pagehide", onPageHide);
  browser.addEventListener("pageshow", onPageShow);
  browser.addEventListener("freeze", onPageHide);
  browser.addEventListener("resume", onPageShow);
  void retryProgram();
  return { retry: retryProgram, pause, resume, dispose, updateEnvironment };
}
