/**
 * Reading a SurfaceArtifact or raw A2UI message list into a renderable surface state.
 */
import { isRecord, readMessageList, type A2uiMessage } from "./messages.ts";
import {
  applyMessages,
  createEmptyA2uiState,
  type ApplyMessagesOptions,
  type A2uiSurfaceState,
} from "./state.ts";

export const A2UI_SCHEMA_COMMIT = "05437cb7283a5f6e09eec4c4cd627d3f88072e48";
export const A2UI_MEDIA_TYPE = "application/a2ui+json";

function hasPinnedProtocol(value: unknown): boolean {
  return isRecord(value)
    && value.version === "v1.0"
    && value.schema === "agent_to_renderer"
    && value.schema_commit === A2UI_SCHEMA_COMMIT
    && value.media_type === A2UI_MEDIA_TYPE;
}

export type LocalA2uiArtifact = {
  messages: A2uiMessage[];
  catalogId: string | null;
};

/**
 * Reads the public SurfaceArtifact shape. The protocol pin and declared
 * surface/catalog identity must agree with the first createSurface message.
 */
export function readLocalA2uiArtifact(value: unknown): LocalA2uiArtifact | null {
  if (!isRecord(value) || !hasPinnedProtocol(value.protocol)) return null;
  if (typeof value.surface_id !== "string" || !isRecord(value.catalog)) return null;
  const messages = readMessageList(value.messages);
  if (messages.length === 0) return null;
  const firstMessage: unknown = messages[0];
  const first = isRecord(firstMessage) && isRecord(firstMessage.createSurface)
    ? firstMessage.createSurface
    : null;
  const catalogId = typeof value.catalog.id === "string" ? value.catalog.id : null;
  if (!first || first.surfaceId !== value.surface_id || first.catalogId !== catalogId) return null;
  return { messages, catalogId };
}

export function readA2uiSurfaceStateFromMessages(
  messages: readonly A2uiMessage[],
  options: ApplyMessagesOptions = {},
): A2uiSurfaceState | null {
  const parsed = readMessageList(messages);
  if (parsed.length === 0) return null;
  return applyMessages(createEmptyA2uiState(), parsed, options);
}

/**
 * Folds a SurfaceArtifact or message list (plus any live updates already applied
 * in this session) into a renderable surface state. Replaying the full history on
 * every call keeps the result a pure function of its inputs.
 */
export function readA2uiSurfaceState(
  input: unknown,
  extraMessages: readonly A2uiMessage[] = [],
  options: ApplyMessagesOptions = {},
): A2uiSurfaceState | null {
  // Live messages may echo input edits. Only the source artifact identifies a new operation context.
  const sourceRevision = isRecord(input) ? JSON.stringify([
    input.artifact_id, input.request_id, input.run_id, input.revision,
    input.messages,
  ]) : JSON.stringify(input);
  const withSource = (state: A2uiSurfaceState, baseMessages: readonly A2uiMessage[]): A2uiSurfaceState => {
    const base = applyMessages(createEmptyA2uiState(), baseMessages, options);
    const inputPaths = new Set(Object.values(base.components).map(component => component.valuePath)
      .filter((path): path is string => typeof path === "string"));
    const businessUpdates = extraMessages.filter(message => {
      if (!("updateDataModel" in message)) return true;
      const update = message.updateDataModel;
      return update.surfaceId !== base.surfaceId || !inputPaths.has(update.path ?? "");
    });
    return { ...state, sourceRevision: JSON.stringify([sourceRevision, businessUpdates]) };
  };

  const artifact = readLocalA2uiArtifact(input);
  const directMessages = Array.isArray(input)
    ? readMessageList(input)
    : isRecord(input) && Array.isArray(input.messages)
      ? readMessageList(input.messages)
      : [];
  const messages = artifact?.messages ?? directMessages;
  if (messages.length === 0) return null;
  return withSource(applyMessages(createEmptyA2uiState(), [...messages, ...extraMessages], options), messages);
}
