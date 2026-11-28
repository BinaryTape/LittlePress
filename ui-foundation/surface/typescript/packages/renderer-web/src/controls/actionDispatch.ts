import { actionOutcomeShapes, type ActionOutcome } from "./actionOutcome.generated.ts";
import { isRecord } from "../core/messages.ts";
import type { A2uiSurfaceState } from "../core/state.ts";
import type { RenderContext, ResolvedAction } from "../core/context.ts";
import { isDefaultOpenableLinkUrl, validLinkUrl } from "../answer/hostValues.ts";

export type { ActionOutcome } from "./actionOutcome.generated.ts";

/** One local execution and its original input snapshot; not a persistent business receipt. */
export type ActionInvocation = Readonly<{ id: string; action: ResolvedAction }>;

/** Routing is synchronous and side-effect free. Business work returns its result directly. */
export interface A2uiActionHandler {
  canHandle(action: ResolvedAction): boolean;
  execute(invocation: ActionInvocation): ActionOutcome | Promise<ActionOutcome>;
  canQuery?(invocation: ActionInvocation): boolean;
  query?(invocation: ActionInvocation): ActionOutcome | Promise<ActionOutcome>;
}

export type ActionExecution = {
  key: string;
  scope: string;
  action: ResolvedAction;
  pending: boolean;
  querying: boolean;
  outcome?: ActionOutcome;
  invocation: ActionInvocation;
  handler?: A2uiActionHandler;
  queryable: boolean;
};

/** Validate against owner-generated shapes; neither truthy values nor HTTP success confirm completion. */
export function readActionOutcome(value: unknown): ActionOutcome {
  try {
  if (!isRecord(value)) return { status: "unknown" };
  const valid = actionOutcomeShapes.some(shape => {
    const properties = shape as Record<string, { type: string; const?: string; minLength?: number; maxLength?: number }>;
    return Object.keys(value).length === Object.keys(properties).length
      && Object.entries(properties).every(([key, rule]) => {
        const entry = value[key];
        return typeof entry === rule.type
          && (rule.const === undefined || entry === rule.const)
          && (typeof entry !== "string" || ((rule.minLength === undefined || [...entry].length >= rule.minLength)
            && (rule.maxLength === undefined || [...entry].length <= rule.maxLength)));
      });
  });
  return valid ? structuredClone(value) as ActionOutcome : { status: "unknown" };
  } catch {
    return { status: "unknown" };
  }
}

/** Artifact provenance survives input echoes; lower-level states invalidate conservatively. */
export function actionRevisionOf(state: A2uiSurfaceState | null): string {
  if (!state) return "null";
  return JSON.stringify([state.sourceRevision, state.surfaceId, state.deleted, state.components,
    state.rendererHints, state.releaseManifest, state.sourceRevision === undefined ? state.dataModel : null]);
}

/**
 * Whether a whole answer is still being written: its data model's
 * `/runtimeState/answerState` is "streaming" from createSurface until the last message.
 * A block's own `streaming` flag cannot say this: there are moments between blocks, and
 * while the last tokens arrive, when no block is open although the answer is not done.
 */
export function surfaceIsStreaming(state: A2uiSurfaceState | null): boolean {
  const runtime = isRecord(state?.dataModel) ? state!.dataModel.runtimeState : undefined;
  return isRecord(runtime) && runtime.answerState === "streaming";
}

export function actionScope(componentId: string, itemPointer: string | null): string {
  return JSON.stringify([componentId, itemPointer]);
}

/** JSON with object keys sorted, so equal payloads give equal text. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * An action's state belongs to its component and, in a repeated row, to that row's item. A
 * list row names its item with `itemId`. A composed row has none, so its item is named by the
 * action's own payload, which the Host binds to the item's fields: after a refresh reorders the
 * rows, a pending or failed state stays with the same item rather than the same position.
 */
function keyOf(action: ResolvedAction, context?: RenderContext): string {
  const rowItem = action.itemId === undefined && context?.composedRow && Object.keys(action.payload).length
    ? canonicalJson(action.payload)
    : null;
  return JSON.stringify([action.componentId, action.itemId ?? rowItem, action.kind, action.name, action.actionKey ?? null]);
}

function invocationId(): string {
  // randomUUID is restricted to secure contexts; getRandomValues also supports HTTP Hosts.
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(value => value.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function feedbackScope(action: ResolvedAction, context: RenderContext): string {
  if (action.metadata.loadingBehavior === "surface") return "surface";
  if (action.metadata.loadingBehavior === "container") {
    const id = [action.componentId, ...context.ancestors.slice().reverse()].find(id =>
      /^(lp\.(form|card)|LP(Form|Card)_Default)$/.test(context.state.components[id]?.component ?? ""));
    return id ? context.actionScopes?.[id] ?? actionScope(id, context.binding.itemPointer) : "surface";
  }
  return actionScope(action.componentId, context.binding.itemPointer);
}

const defaultOpenSchemes = new Set(["http:", "https:", "mailto:", "tel:"]);

/** Open an `openUrl` target the Host left to the renderer; false when it cannot be opened. */
function openUrlByDefault(action: ResolvedAction): boolean {
  if (action.kind !== "functionCall" || action.name !== "openUrl") return false;
  const safeUrl = typeof action.payload.url === "string" ? validLinkUrl(action.payload.url) : null;
  if (!safeUrl || !isDefaultOpenableLinkUrl(safeUrl)) return false;
  let parsed: URL;
  try { parsed = new URL(safeUrl); } catch { return false; }
  if (!defaultOpenSchemes.has(parsed.protocol)) return false;
  const activation = (globalThis.navigator as { userActivation?: { isActive: boolean } } | undefined)?.userActivation;
  if (activation && !activation.isActive) return false;
  const isHttp = parsed.protocol === "http:" || parsed.protocol === "https:";
  const opened = isHttp
    ? globalThis.window?.open(parsed.href, "_blank", "noopener,noreferrer")
    : globalThis.window?.open(parsed.href, "_self");
  // With `noopener` most browsers return null even when the tab opened.
  return opened !== undefined;
}

/** One mounted revision owns these local execution tokens, never business invocation IDs. */
export function createActionSession(handler: () => A2uiActionHandler | undefined, changed: () => void) {
  const records = new Map<string, ActionExecution>();
  let active = true;
  const publish = () => { if (active) changed(); };
  const settle = (record: ActionExecution, result: unknown) => {
    if (!active || records.get(record.key) !== record) return;
    record.pending = false;
    record.querying = false;
    record.outcome = readActionOutcome(result);
    publish();
  };
  const blocked = (action: ResolvedAction, context?: RenderContext) => {
    const record = records.get(keyOf(action, context));
    return Boolean(record && (record.pending || record.querying || record.outcome?.status === "unknown"
      || (record.outcome?.status === "failed" && !record.outcome.retryable)));
  };
  return {
    records,
    blocked,
    hostAccepts(action: ResolvedAction): boolean {
      try {
        const accepted: unknown = handler()?.canHandle(structuredClone(action));
        if (accepted !== undefined && typeof accepted !== "boolean") {
          void Promise.resolve(accepted).catch(() => undefined);
        }
        return accepted === true;
      } catch {
        return false;
      }
    },
    pending(action: ResolvedAction, context?: RenderContext) { const record = records.get(keyOf(action, context)); return Boolean(record?.pending || record?.querying); },
    dispose() { active = false; },
    activate() { active = true; },
    dispatch(action: ResolvedAction, context: RenderContext) {
      if (!active || blocked(action, context)) return;
      if (action.kind === "functionCall" && action.name === "openUrl" && validLinkUrl(action.payload.url) === null) {
        return;
      }
      const record: ActionExecution = {
        key: keyOf(action, context), scope: feedbackScope(action, context), action: structuredClone(action), pending: true, querying: false,
        invocation: Object.freeze({ id: invocationId(), action: structuredClone(action) }), queryable: false,
      };
      // Reserve before invoking customer code, including synchronous re-entry.
      records.set(record.key, record);
      publish();
      try {
        const host = handler();
        const accepted: unknown = host ? host.canHandle(record.action) : false;
        if (accepted === false && openUrlByDefault(record.action)) {
          // `openUrl` is a client function: when the Host does not take it, the renderer opens
          // the link itself, inside the same user gesture (ADR 0004 §7). A link keeps no state
          // afterwards and shows no message: it can be opened again like any link.
          records.delete(record.key);
          publish();
        } else if (accepted === false) {
          settle(record, { status: "failed", code: "action_unavailable", message: "This action is unavailable in this app.", retryable: false });
        } else if (accepted === true && host) {
          // Keep this Host and invocation even if the mounted view receives another handler.
          record.handler = host;
          const queryable: unknown = host.canQuery?.(record.invocation) ?? false;
          if (typeof queryable !== "boolean" || (queryable && typeof host.query !== "function")) {
            void Promise.resolve(queryable).catch(() => undefined);
            settle(record, { status: "unknown" });
            return;
          }
          record.queryable = queryable;
          // Invoke before returning from the trusted gesture; never defer routing until completion.
          void Promise.resolve(host.execute(record.invocation)).then(value => settle(record, value), () => settle(record, { status: "unknown" }));
        } else {
          // An async or malformed routing decision cannot trigger a fallback or business execution.
          void Promise.resolve(accepted).catch(() => undefined);
          settle(record, { status: "unknown" });
        }
      } catch {
        settle(record, { status: "unknown" });
      }
    },
    recover(key: string) {
      const record = records.get(key);
      if (!active || !record || record.querying || record.outcome?.status !== "unknown" || !record.queryable || !record.handler?.query) return;
      record.querying = true;
      publish();
      try {
        void Promise.resolve(record.handler.query(record.invocation)).then(value => settle(record, value), () => settle(record, { status: "unknown" }));
      } catch {
        settle(record, { status: "unknown" });
      }
    },
  };
}

export type ActionSession = ReturnType<typeof createActionSession>;
