/**
 * A2UI v1.0 wire shapes, narrowed to what the LittlePress Atlas catalog uses.
 *
 * The contract anchor is the official v1.0 schema suite (ADR 0004, decision 2);
 * these types are a hand-kept mirror of the envelope, not a second spec. When
 * the RC envelope moves, this file is the single place the adapter changes —
 * everything downstream reads through the guards below.
 */

export type A2uiJsonObject = Record<string, unknown>;

/** `{"path": "/data/episode/title"}` — a JSON Pointer into the data model. */
export type A2uiDataBinding = { path: string };

/** `{"call": "formatDuration", "args": {...}}` in a value position. */
export type A2uiFunctionCall = { call: string; catalogId?: string; args?: A2uiJsonObject };

/** DynamicString / DynamicNumber / DynamicBoolean / DynamicValue all share this union. */
export type A2uiDynamic = unknown;

/** `{"event": {...}}` needs a server round trip, `{"functionCall": {...}}` stays client-side. */
export type A2uiAction = {
  event?: { name: string; context?: A2uiJsonObject };
  functionCall?: A2uiFunctionCall;
};

/** Fixed child ids, or a `{componentId, path}` template bound to an array. */
export type A2uiChildList = string[] | { componentId: string; path: string };

export type A2uiComponent = {
  id: string;
  component: string;
  accessibility?: { label?: A2uiDynamic; description?: A2uiDynamic };
  [key: string]: unknown;
};

export type A2uiCreateSurface = {
  surfaceId: string;
  catalogId?: string;
  sendDataModel?: boolean;
  metadata?: { extensions?: A2uiJsonObject };
  components?: A2uiComponent[];
  dataModel?: A2uiJsonObject;
};

export type A2uiUpdateComponents = {
  surfaceId: string;
  components: A2uiComponent[];
};

/** A literal `null` deletes `path`; an omitted path or `/` addresses the root. */
export type A2uiUpdateDataModel = {
  surfaceId: string;
  path?: string;
  value: unknown;
};

export type A2uiDeleteSurface = { surfaceId: string };

export type A2uiCallRendererFunction = {
  functionCallId: string;
  callFunction: A2uiFunctionCall & { catalogId: string };
};

export type A2uiFunctionResponse = {
  functionCallId: string;
  value?: unknown;
  error?: A2uiJsonObject;
};

export type A2uiMessage = { version?: string } & (
  | { createSurface: A2uiCreateSurface }
  | { updateComponents: A2uiUpdateComponents }
  | { updateDataModel: A2uiUpdateDataModel }
  | { deleteSurface: A2uiDeleteSurface }
  | { callRendererFunction: A2uiCallRendererFunction }
  | { agentFunctionResponse: A2uiFunctionResponse }
);

export function isRecord(value: unknown): value is A2uiJsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function isDataBinding(value: unknown): value is A2uiDataBinding {
  return isRecord(value) && typeof value.path === "string" && !("call" in value);
}

export function isFunctionCall(value: unknown): value is A2uiFunctionCall {
  return isRecord(value) && typeof value.call === "string";
}

export function isAction(value: unknown): value is A2uiAction {
  if (!isRecord(value)) return false;
  if (isRecord(value.event) && typeof value.event.name === "string") return true;
  return isFunctionCall(value.functionCall);
}

export function isChildTemplate(value: unknown): value is { componentId: string; path: string } {
  return isRecord(value) && typeof value.componentId === "string" && typeof value.path === "string";
}

export function readComponent(value: unknown): A2uiComponent | null {
  if (!isRecord(value)) return null;
  const id = readString(value.id);
  const component = readString(value.component);
  if (!id || !component) return null;
  return value as A2uiComponent;
}

export function readCreateSurface(message: unknown): A2uiCreateSurface | null {
  if (!isRecord(message) || !isRecord(message.createSurface)) return null;
  const payload = message.createSurface;
  const surfaceId = readString(payload.surfaceId);
  if (!surfaceId) return null;
  const components = Array.isArray(payload.components)
    ? payload.components.map(readComponent).filter((entry): entry is A2uiComponent => Boolean(entry))
    : [];
  return {
    surfaceId,
    catalogId: readString(payload.catalogId) ?? undefined,
    sendDataModel: typeof payload.sendDataModel === "boolean" ? payload.sendDataModel : undefined,
    metadata: isRecord(payload.metadata) ? (payload.metadata as A2uiCreateSurface["metadata"]) : undefined,
    components: components.length > 0 ? components : undefined,
    dataModel: isRecord(payload.dataModel) ? payload.dataModel : {},
  };
}

export function readUpdateComponents(message: unknown): A2uiUpdateComponents | null {
  if (!isRecord(message) || !isRecord(message.updateComponents)) return null;
  const payload = message.updateComponents;
  const surfaceId = readString(payload.surfaceId);
  if (!surfaceId || !Array.isArray(payload.components)) return null;
  return {
    surfaceId,
    components: payload.components.map(readComponent).filter((entry): entry is A2uiComponent => Boolean(entry)),
  };
}

export function readUpdateDataModel(message: unknown): A2uiUpdateDataModel | null {
  if (!isRecord(message) || !isRecord(message.updateDataModel)) return null;
  const payload = message.updateDataModel;
  const surfaceId = readString(payload.surfaceId);
  if (!surfaceId || !("value" in payload)) return null;
  const rawPath = typeof payload.path === "string" ? payload.path : "";
  return { surfaceId, path: rawPath === "/" ? "" : rawPath, value: payload.value };
}

export function readDeleteSurface(message: unknown): A2uiDeleteSurface | null {
  if (!isRecord(message) || !isRecord(message.deleteSurface)) return null;
  const surfaceId = readString(message.deleteSurface.surfaceId);
  return surfaceId ? { surfaceId } : null;
}

export function readCallRendererFunction(message: unknown): A2uiCallRendererFunction | null {
  if (!isRecord(message) || !isRecord(message.callRendererFunction)) return null;
  const payload = message.callRendererFunction;
  const functionCallId = readString(payload.functionCallId);
  if (!functionCallId || !isFunctionCall(payload.callFunction)) return null;
  const catalogId = readString(payload.callFunction.catalogId);
  if (!catalogId) return null;
  return {
    functionCallId,
    callFunction: { ...payload.callFunction, catalogId },
  };
}

export function readAgentFunctionResponse(message: unknown): A2uiFunctionResponse | null {
  if (!isRecord(message) || !isRecord(message.agentFunctionResponse)) return null;
  const payload = message.agentFunctionResponse;
  const functionCallId = readString(payload.functionCallId);
  if (!functionCallId) return null;
  return payload as A2uiFunctionResponse;
}

/** Names the envelope member a message carries, or `null` for anything unrecognized. */
export function readMessageKind(
  message: unknown,
):
  | "createSurface"
  | "updateComponents"
  | "updateDataModel"
  | "deleteSurface"
  | "callRendererFunction"
  | "agentFunctionResponse"
  | null {
  if (!isRecord(message)) return null;
  if (isRecord(message.createSurface)) return "createSurface";
  if (isRecord(message.updateComponents)) return "updateComponents";
  if (isRecord(message.updateDataModel)) return "updateDataModel";
  if (isRecord(message.deleteSurface)) return "deleteSurface";
  if (isRecord(message.callRendererFunction)) return "callRendererFunction";
  if (isRecord(message.agentFunctionResponse)) return "agentFunctionResponse";
  return null;
}

/** Defensive parse of an untrusted `messages` array (bundle JSON, saved run, import). */
export function readMessageList(value: unknown): A2uiMessage[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is A2uiMessage => isRecord(entry));
}
