import { readA2uiSurfaceState } from "@littlepress/renderer-web";
import type { GenerateRequest, SurfaceArtifact } from "@littlepress/ui-foundation-contracts/contracts";
import { acceptReportDocument } from "../report/reportLoader";
import { jsonObjectMembers } from "../report/reportServiceGeneration";
import type { GeneratedReport } from "../report/useReportGeneration";
import type { ChatHistoryEntry, WidgetFootprint } from "../widget/chatPlaygroundTypes";
import type { ServiceRunIdentity } from "../serviceModels";
import type { RunDetail, StoredRun } from "./localHistory";

/*
 * A page's value as a history record and back: the original request and its result. Only what
 * the record stores comes back; the preset a Widget came from, materials edited by hand and the
 * browser's timing are not part of it.
 */

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const nullableText = (value: unknown) => value === null || value === undefined || typeof value === "string";
const footprints: WidgetFootprint[] = ["narrow", "medium", "wide"];

function identity(detail: RunDetail): ServiceRunIdentity {
  const chosen = typeof detail.request.model === "string" ? detail.request.model : null;
  return detail.engine === "offline" ? { engine: "offline", modelId: null } : { engine: "live", modelId: chosen ?? detail.model };
}

export function decodeWidgetRun(detail: RunDetail): ChatHistoryEntry {
  const request = detail.request;
  const artifact = detail.artifact;
  const actions = isRecord(request.actions) ? request.actions : {};
  const footprint = request.footprint as WidgetFootprint;
  // The artifact must be the one this request produced in this run, as on the live page.
  if (detail.product !== "widget" || typeof request.request_id !== "string" || typeof request.question !== "string"
    || !footprints.includes(footprint) || !nullableText(request.answer) || !nullableText(request.instructions)
    || typeof request.locale !== "string"
    || (actions.allowed !== undefined && !Array.isArray(actions.allowed)) || (actions.required !== undefined && !Array.isArray(actions.required))
    || artifact.request_id !== request.request_id || artifact.run_id !== detail.id
    || !readA2uiSurfaceState(artifact)) throw new Error("The saved Widget is invalid.");
  const serviceRequest = request as unknown as GenerateRequest;
  return {
    id: detail.id,
    title: detail.title,
    userMessage: request.question,
    createdAt: detail.createdAt,
    footprint,
    styleRef: "neutral",
    providerId: detail.engine === "offline" ? "deterministic" : "public_api",
    model: detail.engine === "offline" ? null : detail.model,
    presentation: {
      project_id: "playground-custom",
      question: request.question,
      answer: (request.answer as string | null | undefined) ?? null,
      data: request.data ?? null,
      instructions: (request.instructions as string | null | undefined) ?? null,
      allowed_actions: (actions.allowed as ChatHistoryEntry["presentation"]["allowed_actions"] | undefined) ?? [],
      required_actions: (actions.required as string[] | undefined) ?? [],
      footprint,
      chrome: serviceRequest.chrome,
      state: serviceRequest.state ?? "success",
      style_ref: "neutral",
      locale: request.locale,
      benchmark_id: null,
    },
    artifact: artifact as unknown as SurfaceArtifact,
    serviceRequest,
    serviceRunId: detail.id,
    serviceIdentity: identity(detail),
    timing: { toolSimulationMs: null, littlePressMs: null, observedTotalMs: null },
    usage: detail.usage ?? undefined,
    materialSource: detail.materialSource,
    restoredFromHistory: true,
  };
}

/** The request member as it was sent, so a pasted integer past 2^53 - 1 keeps its digits. */
function requestText(detail: RunDetail): string | undefined {
  const member = jsonObjectMembers(detail.rawText).find(({ key }) => key === "request");
  if (!member) return undefined;
  try { return isRecord(JSON.parse(member.value)) ? member.value : undefined; } catch { return undefined; }
}

export function decodeReportRun(detail: RunDetail): GeneratedReport {
  const request = detail.request;
  const accepted = acceptReportDocument(detail.artifact.report, readA2uiSurfaceState, "history");
  const surface = accepted.ok ? readA2uiSurfaceState(accepted.value.body) : null;
  if (detail.product !== "report" || !nullableText(detail.artifact.answer) || !accepted.ok || !surface
    || !Number.isFinite(Date.parse(detail.completedAt))) throw new Error("The saved report cannot be displayed.");
  const sentText = requestText(detail);
  return {
    key: typeof request.request_id === "string" ? request.request_id : detail.id,
    document: accepted.value,
    answer: (detail.artifact.answer as string | null | undefined) ?? null,
    surface,
    run: null,
    model: null,
    request,
    source: sentText ? { kind: "history", sentText } : { kind: "history" },
    serviceRequestId: typeof request.request_id === "string" ? request.request_id : null,
    serviceRunId: detail.id,
    serviceIdentity: identity(detail),
    finishedAt: new Date(detail.completedAt),
    observedMs: null,
    usage: detail.usage ?? undefined,
  };
}

export type HistoryRecord = { run: StoredRun; requestText?: string };

/** The record a finished Widget run leaves; null for an entry that did not come from the service. */
export function encodeWidgetRun(entry: ChatHistoryEntry): HistoryRecord | null {
  if (!entry.serviceRequest || !entry.artifact || !entry.serviceRunId) return null;
  return { run: {
    run_id: entry.serviceRunId,
    product: "widget",
    title: entry.title,
    created_at: entry.createdAt,
    completed_at: new Date().toISOString(),
    model: entry.model ?? null,
    engine: entry.serviceIdentity?.engine ?? (entry.providerId === "deterministic" ? "offline" : "live"),
    usage: entry.usage ?? null,
    request: entry.serviceRequest as unknown as Record<string, unknown>,
    artifact: entry.artifact as unknown as Record<string, unknown>,
    material_source: entry.materialSource ?? null,
  } };
}

const TITLE_LIMIT = 80;

/** The record a finished report leaves, titled by its preset or question. */
export function encodeReportRun(report: GeneratedReport): HistoryRecord | null {
  if (!report.serviceRunId) return null;
  const question = typeof report.request.question === "string" ? report.request.question.trim() : "";
  const named = report.source.kind === "preset" ? report.source.title : question || "Report";
  const title = named.length > TITLE_LIMIT ? `${named.slice(0, TITLE_LIMIT - 3)}...` : named;
  const finished = report.finishedAt.toISOString();
  return {
    run: {
      run_id: report.serviceRunId,
      product: "report",
      title,
      created_at: finished,
      completed_at: finished,
      model: report.serviceIdentity?.modelId ?? null,
      engine: report.serviceIdentity?.engine ?? "live",
      usage: report.usage ?? null,
      request: report.request,
      artifact: { report: report.document, answer: report.answer },
      material_source: null,
    },
    ...(report.source.sentText ? { requestText: report.source.sentText } : {}),
  };
}
