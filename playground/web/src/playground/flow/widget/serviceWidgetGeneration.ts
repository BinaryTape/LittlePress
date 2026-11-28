import {
  CONTRACT_VERSION,
  type GenerateRequest,
  type GenerationEvent,
  type HostAction,
  type SurfaceArtifact,
} from "@littlepress/ui-foundation-contracts/contracts";
import { rendererCatalogId, rendererCatalogVersion, rendererCapabilities, rendererProtocolVersion } from "@littlepress/renderer-web";
import type { WidgetActionCapability, WidgetPresentationRequest } from "./chatPlaygroundTypes.ts";
import { readApiError } from "../../playgroundApi.ts";
import {
  isRecord,
  readGenerationError,
  readHttpFailure,
  serviceRequestId,
  sseBlocks,
  sseData,
  type ServiceStreamFailure,
} from "../serviceStream.ts";

export const serviceWidgetStreamPath = "/api/service/widget-generations/stream";

export type ServiceWidgetActionTarget = {
  requestId: string;
  runId: string;
  artifactId: string;
};

export type ServiceWidgetActionInvocation = {
  invocationId: string;
  actionName: string;
  itemId?: string;
  payload: Record<string, unknown>;
};

export type ServiceWidgetActionResult = {
  status: "simulated";
  invocation_id: string;
  action_name: string;
  result: unknown;
};

export async function invokeServiceWidgetAction(
  apiBaseUrl: string,
  target: ServiceWidgetActionTarget,
  invocation: ServiceWidgetActionInvocation,
  fetcher: typeof fetch,
): Promise<ServiceWidgetActionResult> {
  const body = {
    request_id: target.requestId,
    artifact_id: target.artifactId,
    invocation_id: invocation.invocationId,
    action_name: invocation.actionName,
    item_id: invocation.itemId ?? null,
    payload: invocation.payload,
  };
  let response: Response | null = null;
  let lastError: unknown = null;
  // A dropped connection is retried once with the same invocation ID. The backend
  // owns deduplication, so a handler that already started is never run twice.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      response = await fetcher(
        `${apiBaseUrl}/api/service/widget-generations/${encodeURIComponent(target.runId)}/actions`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify(body),
        },
      );
      break;
    } catch (error) {
      lastError = error;
    }
  }
  if (response === null) throw lastError instanceof Error ? lastError : new Error(String(lastError));
  if (!response.ok) throw new Error(await readApiError(response));
  return await response.json() as ServiceWidgetActionResult;
}

const closedEmptyPayload = { type: "object", properties: {}, additionalProperties: false };

function formalAction(action: WidgetActionCapability): HostAction {
  const { handler: _handler, ...kept } = action;
  return {
    ...kept,
    payload_schema: isRecord(kept.payload_schema) ? kept.payload_schema : closedEmptyPayload,
  };
}

export function toServiceWidgetRequest(
  presentation: WidgetPresentationRequest,
  requestId = serviceRequestId("widget"),
  model: string | null = null,
): GenerateRequest {
  const request: GenerateRequest = {
    contract_version: CONTRACT_VERSION,
    request_id: requestId,
    question: presentation.question,
    answer: presentation.answer,
    data: presentation.data,
    instructions: presentation.instructions,
    actions: {
      allowed: presentation.allowed_actions.map(formalAction),
      required: [...presentation.required_actions],
    },
    locale: presentation.locale,
    footprint: presentation.footprint,
    state: presentation.state,
    chrome: presentation.chrome ?? { frame: "card", section_dividers: "subtle", item_dividers: "inset" },
    render_target: {
      protocol: "a2ui",
      protocol_version: rendererProtocolVersion,
      catalog: { id: rendererCatalogId, version: rendererCatalogVersion },
      capabilities: [...rendererCapabilities],
    },
  };
  if (model !== null) request.model = model;
  return request;
}

export type ServiceWidgetResult =
  | { kind: "artifact"; artifact: SurfaceArtifact; requestId: string; runId: string }
  | { kind: "failed"; failure: ServiceStreamFailure };

export async function streamServiceWidget(
  apiBaseUrl: string,
  request: GenerateRequest,
  fetcher: typeof fetch,
  onEvent: (event: GenerationEvent) => void,
  signal?: AbortSignal,
): Promise<ServiceWidgetResult> {
  let response: Response;
  try {
    response = await fetcher(`${apiBaseUrl}${serviceWidgetStreamPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(request),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    return { kind: "failed", failure: { kind: "unreachable" } };
  }
  if (!response.ok || !response.body) {
    let raw = "";
    try { raw = await response.text(); } catch (error) {
      if (signal?.aborted) throw error;
      return { kind: "failed", failure: { kind: "unreachable" } };
    }
    return { kind: "failed", failure: readHttpFailure(response.status, raw) };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try { chunk = await reader.read(); } catch (error) {
      if (signal?.aborted) throw error;
      return { kind: "failed", failure: { kind: "stream_ended" } };
    }
    signal?.throwIfAborted();
    buffer += decoder.decode(chunk.value, { stream: !chunk.done });
    const parsed = sseBlocks(buffer, chunk.done);
    buffer = parsed.rest;
    for (const block of parsed.blocks) {
      const value = sseData(block);
      if (!isRecord(value) || typeof value.event !== "string") continue;
      const event = value as GenerationEvent;
      onEvent(event);
      if (event.event === "failed") {
        const error = readGenerationError(event.error);
        return { kind: "failed", failure: error ? { kind: "failed", error } : { kind: "stream_ended" } };
      }
      if (event.event === "cancelled") return { kind: "failed", failure: { kind: "cancelled", detail: event.detail ?? null } };
      if (event.event === "completed" && event.artifact) {
        void reader.cancel().catch(() => {});
        return { kind: "artifact", artifact: event.artifact, requestId: event.request_id, runId: event.run_id };
      }
    }
    if (chunk.done) return { kind: "failed", failure: { kind: "stream_ended" } };
  }
}
