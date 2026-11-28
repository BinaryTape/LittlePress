import { CONTRACT_VERSION, type GenerationError } from "@littlepress/ui-foundation-contracts/contracts";
import type { ReportDocument } from "@littlepress/playground-contracts/report-document";
import { acceptReportDocument, type ReadBody } from "./reportLoader.ts";
import {
  isRecord,
  readGenerationError,
  readHttpFailure,
  serviceRequestId,
  sseBlocks,
  sseData,
  type ServiceStreamFailure,
} from "../serviceStream.ts";

export const serviceReportStreamPath = "/api/service/report-generations/stream";

export type ReportGenerationRequest = Record<string, unknown> & {
  contract_version: typeof CONTRACT_VERSION;
  request_id: string;
  question: string;
  model?: string | null;
};

export type ReportGenerationEvent = {
  contract_version: typeof CONTRACT_VERSION;
  event: "started" | "progress" | "surface" | "completed" | "failed" | "cancelled";
  request_id: string;
  run_id: string;
  sequence: number;
  stage: string;
  detail?: string | null;
  error?: GenerationError | null;
  report?: ReportDocument | null;
  answer?: string | null;
  sections_written?: number | null;
};

export type ServiceReportPartial = { document: ReportDocument; answer: string | null; sections: number };
export type ServiceReportResult =
  | { kind: "report"; document: ReportDocument; answer: string | null; requestId: string; runId: string }
  | { kind: "failed"; failure: ServiceStreamFailure | { kind: "response_invalid" } };

/**
 * The top-level members of a JSON object, as written: `text` is the whole `"key": value` member and
 * `value` its value text. The text is never re-serialized, so integers past 2^53 - 1 keep their
 * digits. Expects valid JSON; parse it first.
 */
export function jsonObjectMembers(objectText: string): Array<{ key: string | null; text: string; value: string }> {
  const body = objectText.trim().slice(1, -1);
  const members: string[] = [];
  let start = 0;
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === "{" || char === "[") depth += 1;
    else if (char === "}" || char === "]") depth -= 1;
    else if (char === "," && depth === 0) {
      members.push(body.slice(start, index));
      start = index + 1;
    }
  }
  if (body.slice(start).trim()) members.push(body.slice(start));
  return members.map((text) => {
    const match = text.match(/^\s*("(?:\\.|[^"\\])*")\s*:(.*)$/s);
    return match ? { key: JSON.parse(match[1]) as string, text, value: match[2].trim() } : { key: null, text, value: "" };
  });
}

/**
 * Replace the run-shell and selected-model members while preserving all other JSON text.
 * This matters for pasted integers larger than JavaScript can represent exactly.
 */
export function serviceReportRequestJson(
  raw: string,
  requestId = serviceRequestId("report"),
  model: string | null = null,
): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) throw new Error("ReportRequest must be a JSON object.");
  // Validate the original input before rewriting shell fields. Parsing here does not rebuild
  // the request, so large integer digits and the user's member text remain untouched.
  const parsed = JSON.parse(trimmed) as unknown;
  if (!isRecord(parsed)) throw new Error("ReportRequest must be a JSON object.");
  const kept = jsonObjectMembers(trimmed).filter(({ key }) =>
    key !== "contract_version" && key !== "request_id" && key !== "model").map(({ text }) => text);
  const modelMember = model === null ? "" : `,${JSON.stringify("model")}:${JSON.stringify(model)}`;
  return `{${JSON.stringify("contract_version")}:${JSON.stringify(CONTRACT_VERSION)},${JSON.stringify("request_id")}:${JSON.stringify(requestId)}${modelMember}${kept.length ? `,${kept.join(",")}` : ""}}`;
}

export function serviceReportRequest(
  request: Record<string, unknown>,
  requestId = serviceRequestId("report"),
  model: string | null = null,
): ReportGenerationRequest {
  const { contract_version: _contractVersion, request_id: _requestId, model: _model, ...material } = request;
  return {
    contract_version: CONTRACT_VERSION,
    request_id: requestId,
    ...(model === null ? {} : { model }),
    ...material,
  } as ReportGenerationRequest;
}

export async function streamServiceReport(
  apiBaseUrl: string,
  body: { request: Record<string, unknown>; rawRequest?: string; requestId?: string; model?: string | null; sentText?: string },
  fetcher: typeof fetch,
  readBody: ReadBody,
  onPartial: (partial: ServiceReportPartial) => void,
  signal?: AbortSignal,
  onEvent?: (event: ReportGenerationEvent) => void,
): Promise<ServiceReportResult> {
  const requestId = body.requestId ?? serviceRequestId("report");
  const model = body.model ?? null;
  const sent = body.sentText ?? (body.rawRequest === undefined
    ? JSON.stringify(serviceReportRequest(body.request, requestId, model))
    : serviceReportRequestJson(body.rawRequest, requestId, model));
  let response: Response;
  try {
    response = await fetcher(`${apiBaseUrl}${serviceReportStreamPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: sent,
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
  let shown = { sections: 0, issues: 0 };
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
      const event = value as ReportGenerationEvent;
      onEvent?.(event);
      if (event.event === "failed") {
        const error = readGenerationError(event.error);
        return { kind: "failed", failure: error ? { kind: "failed", error } : { kind: "stream_ended" } };
      }
      if (event.event === "cancelled") return { kind: "failed", failure: { kind: "cancelled", detail: event.detail ?? null } };
      if ((event.event === "progress" || event.event === "surface") && event.report) {
        const accepted = acceptReportDocument(event.report, readBody, "the service response");
        if (accepted.ok) {
          const sections = accepted.value.sections.length;
          const issues = accepted.value.issues?.length ?? 0;
          if (sections > shown.sections || (sections === shown.sections && issues > shown.issues)) {
            shown = { sections, issues };
            onPartial({ document: accepted.value, answer: typeof event.answer === "string" ? event.answer : null, sections });
          }
        }
      }
      if (event.event === "completed" && event.report) {
        const accepted = acceptReportDocument(event.report, readBody, "the service response");
        if (!accepted.ok) return { kind: "failed", failure: { kind: "response_invalid" } };
        void reader.cancel().catch(() => {});
        return {
          kind: "report",
          document: accepted.value,
          answer: typeof event.answer === "string" ? event.answer : null,
          requestId: event.request_id,
          runId: event.run_id,
        };
      }
    }
    if (chunk.done) return { kind: "failed", failure: { kind: "stream_ended" } };
  }
}
