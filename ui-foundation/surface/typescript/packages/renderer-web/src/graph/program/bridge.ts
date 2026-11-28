import validate from "./bridgeValidator.cjs";
import type { GraphBridgeMessage } from "./bridge.generated.ts";
export type { GraphBridgeMessage } from "./bridge.generated.ts";

export type GraphIdentity = Pick<GraphBridgeMessage, "bridge_version" | "instance_id" | "session_id" | "execution_id">;

/** Both ends use the validator generated from Foundation's canonical bridge schema. */
export function isGraphMessage(value: unknown): value is GraphBridgeMessage {
  try {
    const encoder = new TextEncoder();
    const initial = (value as { kind?: unknown })?.kind === "initialize";
    if (initial) {
      const source = (value as { body?: { sourceText?: unknown } }).body?.sourceText;
      if (typeof source !== "string" || encoder.encode(source).length > 1024 * 1024) return false;
    }
    const size = encoder.encode(JSON.stringify(value)).length;
    // JSON escapes one source byte into up to six bytes; admission still caps the original text.
    const limit = initial ? 6 * 1024 * 1024 + 32768 : 32768;
    return size <= limit && validate(value);
  } catch { return false; }
}

export function sameGraphInstance(message: GraphBridgeMessage, identity: GraphIdentity): boolean {
  return message.bridge_version === identity.bridge_version && message.instance_id === identity.instance_id
    && message.session_id === identity.session_id && message.execution_id === identity.execution_id;
}
