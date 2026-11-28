import { CloudHttpError } from "@littlepress/harness-integrations/cloud";
import {
  CONTRACT_VERSION,
  validateContract,
  type GenerateRequest,
  type Generator,
  type SurfaceArtifact,
} from "@littlepress/ui-foundation-contracts";
import { rendererCatalogId, rendererCatalogVersion } from "@littlepress/renderer-web";
import { assertWidgetResultSize, readWidgetArtifact } from "./artifact.js";

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type WidgetMaterials = { question: string; answer?: string; data?: JsonValue; locale?: string };
export type WidgetContext = {
  callId: string;
  signal?: AbortSignal;
  questionId?: string;
};
export type WidgetToolValue = {
  kind: "widget";
  summary: string;
  artifact: SurfaceArtifact;
  questionId?: string;
};

const READ_ONLY_POLICY = "Display existing materials as a read-only card. Do not include input controls, forms, or business actions. Local tabs are allowed.";
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,139}$/u;

class WidgetError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "WidgetError";
  }
}

function cancelled(): WidgetError {
  return new WidgetError("cancelled", "Card generation was cancelled. The original answer is still available.");
}

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw cancelled();
}

function requestFor(materials: WidgetMaterials, callId: string): GenerateRequest {
  if (!ID_PATTERN.test(callId)) throw new WidgetError("invalid_call_id", "The card call ID is invalid.");
  const request: GenerateRequest = {
    contract_version: CONTRACT_VERSION,
    request_id: `request.${callId}`,
    question: materials.question,
    ...(materials.answer === undefined ? {} : { answer: materials.answer }),
    ...(materials.data === undefined ? {} : { data: materials.data }),
    instructions: READ_ONLY_POLICY,
    actions: { allowed: [], required: [] },
    locale: materials.locale ?? "en",
    footprint: "medium",
    state: "success",
    chrome: { frame: "card", section_dividers: "subtle", item_dividers: "inset" },
    render_target: {
      protocol: "a2ui",
      protocol_version: "1.0",
      catalog: { id: rendererCatalogId, version: rendererCatalogVersion },
      capabilities: [],
    },
  };
  if (validateContract("GenerateRequest", request).length) {
    throw new WidgetError("invalid_request", "The card needs a valid question and answer or business data within the request limits.");
  }
  return request;
}

/** The injected Generator owns transport, generation, compilation, and repair. */
export async function executeWidget(
  materials: WidgetMaterials,
  context: WidgetContext,
  generator: Generator,
): Promise<WidgetToolValue> {
  const { signal } = context;
  checkAbort(signal);
  let abortListener: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    if (!signal) return;
    abortListener = () => reject(cancelled());
    signal.addEventListener("abort", abortListener, { once: true });
  });
  const run = async (): Promise<WidgetToolValue> => {
    const request = requestFor(materials, context.callId);
    let runId: string | undefined;
    let sequence = -1;
    let terminal = false;
    let artifact: SurfaceArtifact | undefined;
    for await (const event of generator.generate(request, signal)) {
      checkAbort(signal);
      // Validate injected generators too; no partial artifact becomes a saved result.
      assertWidgetResultSize(event);
      if (terminal || validateContract("GenerationEvent", event).length
          || event.request_id !== request.request_id
          || (runId !== undefined && event.run_id !== runId)
          || event.sequence <= sequence) {
        throw new WidgetError("invalid_result", "The card service returned an invalid or unrelated generation result.");
      }
      runId = event.run_id;
      sequence = event.sequence;
      if (event.event === "failed") {
        const messages: Record<string, string> = {
          auth: "The card service rejected the credentials. Check the Host API configuration.",
          quota: "The card service quota is unavailable. Try again later.",
          timeout: "The card service timed out. Try again later.",
        };
        const providerQuotaExhausted = event.error!.code === "provider"
          && event.error!.details?.some((detail) => detail.code === "provider_quota_exhausted");
        throw new WidgetError("generation_failed", providerQuotaExhausted
          ? "The model provider account has no remaining quota or balance. Ask the card service operator to check its billing or API key. The original answer is still available."
          : messages[event.error!.code] ?? "The card service could not generate a card. The original answer is still available.");
      }
      if (event.event === "cancelled") throw cancelled();
      if (event.event === "completed") {
        terminal = true;
        artifact = event.artifact!;
      }
    }
    checkAbort(signal);
    if (!terminal || !artifact) throw new WidgetError("incomplete_result", "The card service ended before completing the card. Try again later.");
    if (artifact.request_id !== request.request_id || artifact.run_id !== runId
        || artifact.catalog.id !== request.render_target.catalog.id || artifact.catalog.version !== request.render_target.catalog.version) {
      throw new WidgetError("invalid_result", "The card service returned an unrelated artifact or a different catalog than requested.");
    }
    readWidgetArtifact(artifact);
    const value: WidgetToolValue = {
      kind: "widget",
      summary: "Generated a read-only LittlePress Widget.",
      artifact,
      ...(context.questionId === undefined ? {} : { questionId: context.questionId }),
    };
    assertWidgetResultSize(value);
    checkAbort(signal);
    return value;
  };
  try {
    return await Promise.race([run(), aborted]);
  } catch (error) {
    if (signal?.aborted) throw cancelled();
    if (error instanceof WidgetError) throw error;
    if (error instanceof CloudHttpError) {
      const message = error.status === 401 || error.status === 403
        ? "The card service refused this request. Check the Host API credential and catalog permissions."
        : error.status === 429
          ? "The card service request limit was reached. Wait before trying again."
          : error.status === 501 && error.error?.details?.some((detail) => detail.code === "engine_not_configured")
            ? "No model is configured on the card service. Ask its operator to configure a model provider."
            : "The card service is unavailable. Try again later or check its configuration.";
      throw new WidgetError("generation_failed", message);
    }
    // Transport and API errors can contain credentials and private request data.
    throw new WidgetError("generation_failed", "The card could not be generated or did not pass validation. Check the card service configuration and try again.");
  } finally {
    if (abortListener) signal?.removeEventListener("abort", abortListener);
  }
}
