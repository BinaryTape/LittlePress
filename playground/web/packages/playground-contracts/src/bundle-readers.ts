import type { Bundle } from "./contracts";

export type RecordValue = Record<string, unknown>;
export type BundlePaneKey = keyof Bundle;
export type BundlePaneTone = "ok" | "warning" | "error" | "neutral";

/**
 * Compact description of the surface a bundle delivers, read straight off the
 * first `createSurface` message plus the adjacent LittlePress release manifest.
 * Renderer hints and governance deliberately have different owners.
 */
export type A2uiSurfaceSummary = {
  surfaceId: string;
  surfaceType: string;
  stylePack: string;
  mode: string;
  pageFormat: string;
  publishState: string;
  catalogId: string;
  componentCount: number;
  messageCount: number;
};

export type DiagnosticsCounts = {
  errors: number;
  warnings: number;
  infos: number;
};

export type ValidationSnapshot = {
  status: string | null;
  errors: number;
  warnings: number;
  /** Informational only: recorded, but they never move status or publish policy. */
  notes: number;
};

export type QaSnapshot = {
  status: string | null;
  issues: number;
};

export type PublishSnapshot = {
  status: string | null;
  firstReason: string | null;
};

export type TraceSnapshot = {
  workflow: string | null;
  provider: string | null;
  model: string | null;
  warningCount: number;
};

export type TraceWarningSnapshot = {
  code: string | null;
  severity: string | null;
  message: string;
};

export type TraceStageEntry = {
  key: string;
  workflow: string;
};

export type TraceDetails = {
  workflow: string | null;
  workflowVersion: string | null;
  provider: string | null;
  model: string | null;
  warningCount: number;
  warnings: TraceWarningSnapshot[];
  toolCallCount: number;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  surfaceType: string | null;
  contentKind: string | null;
  presentation: string | null;
  promptPack: string | null;
  guidedRepairApplied: boolean | null;
  diagnosticsBefore: string[];
  diagnosticsAfter: string[];
  stageEntries: TraceStageEntry[];
  relevantComponents: string[];
  providerRawPlan: string | null;
  providerRawLpml: string | null;
};

export type BundlePaneDescriptor = {
  key: BundlePaneKey;
  label: string;
  present: boolean;
  tone: BundlePaneTone;
  summary: string;
};

const paneLabels: Record<BundlePaneKey, string> = {
  request: "Request",
  editorial_plan: "Editorial plan",
  lpml_draft: "LPML",
  original_lpml: "Original LPML",
  repaired_lpml: "Repaired LPML",
  diagnostics: "Diagnostics",
  diagnostics_before: "Before repair",
  diagnostics_after: "After repair",
  repair_context: "Repair context",
  a2ui: "A2UI",
  a2ui_variants: "A2UI · portrait + landscape",
  validation_report: "Validation",
  qa_report: "QA",
  publish_policy: "Publish policy",
  trace: "Trace",
};

export function isRecord(value: unknown): value is RecordValue {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readStatus(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => String(item)).filter((item) => item.length > 0);
}

function readNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function readBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

export function countDiagnostics(value: unknown): DiagnosticsCounts {
  if (!Array.isArray(value)) {
    return { errors: 0, warnings: 0, infos: 0 };
  }
  return value.reduce<DiagnosticsCounts>(
    (accumulator, item) => {
      if (!isRecord(item)) return accumulator;
      const level = readStatus(item.level);
      if (level === "error") accumulator.errors += 1;
      if (level === "warning") accumulator.warnings += 1;
      if (level === "info") accumulator.infos += 1;
      return accumulator;
    },
    { errors: 0, warnings: 0, infos: 0 },
  );
}

/** The `messages` array of `bundle.a2ui`, or an empty list. */
export function readA2uiMessages(a2ui: unknown): RecordValue[] {
  if (!isRecord(a2ui) || !Array.isArray(a2ui.messages)) return [];
  return a2ui.messages.filter(isRecord);
}

/** The first `createSurface` payload in the bundle — always `messages[0]`. */
export function readCreateSurfacePayload(a2ui: unknown): RecordValue | null {
  for (const message of readA2uiMessages(a2ui)) {
    if (isRecord(message.createSurface)) return message.createSurface;
  }
  return null;
}

export function summarizeA2uiSurface(a2ui: unknown): A2uiSurfaceSummary | null {
  const createSurface = readCreateSurfacePayload(a2ui);
  if (!createSurface) return null;

  const metadata = isRecord(createSurface.metadata) ? createSurface.metadata : {};
  const extensions = isRecord(metadata.extensions) ? metadata.extensions : {};
  const hints = isRecord(extensions.littlepress) ? extensions.littlepress : {};
  const section = isRecord(a2ui) ? a2ui : {};
  const manifest = isRecord(section.release_manifest) ? section.release_manifest : {};
  const publication = isRecord(manifest.publication) ? manifest.publication : {};
  const components = Array.isArray(createSurface.components) ? createSurface.components : [];

  return {
    surfaceId: readStatus(createSurface.surfaceId) ?? "unknown",
    surfaceType: readStatus(hints.surfaceType) ?? "unknown",
    stylePack: readStatus(hints.stylePack) ?? "neutral",
    mode: readStatus(hints.mode) ?? "system",
    pageFormat: readStatus(hints.flowModel) ?? "linear_feed",
    publishState: readStatus(publication.state) ?? "unknown",
    catalogId: readStatus(createSurface.catalogId) ?? "unknown",
    componentCount: components.length,
    messageCount: readA2uiMessages(a2ui).length,
  };
}

export function readValidationSnapshot(bundle: Bundle | null): ValidationSnapshot {
  const validation = isRecord(bundle?.validation_report) ? bundle.validation_report : null;
  return {
    status: readStatus(validation?.status),
    errors: validation && Array.isArray(validation.errors) ? validation.errors.length : 0,
    warnings: validation && Array.isArray(validation.warnings) ? validation.warnings.length : 0,
    notes: validation && Array.isArray(validation.notes) ? validation.notes.length : 0,
  };
}

export function readQaSnapshot(bundle: Bundle | null): QaSnapshot {
  const qa = isRecord(bundle?.qa_report) ? bundle.qa_report : null;
  return {
    status: readStatus(qa?.status),
    issues: qa && Array.isArray(qa.issues) ? qa.issues.length : 0,
  };
}

export function readPublishSnapshot(bundle: Bundle | null): PublishSnapshot {
  const publish = isRecord(bundle?.publish_policy) ? bundle.publish_policy : null;
  return {
    status: readStatus(publish?.status),
    firstReason:
      publish && Array.isArray(publish.reasons) && publish.reasons.length > 0
        ? String(publish.reasons[0])
        : null,
  };
}

export function readTraceSnapshot(bundle: Bundle | null): TraceSnapshot {
  const details = readTraceDetails(bundle);
  return {
    workflow: details.workflow,
    provider: details.provider,
    model: details.model,
    warningCount: details.warningCount,
  };
}

export function readTraceDetails(bundle: Bundle | null): TraceDetails {
  const trace = isRecord(bundle?.trace) ? bundle.trace : null;
  const usage = trace && isRecord(trace.usage) ? trace.usage : null;
  const metadata = trace && isRecord(trace.metadata) ? trace.metadata : null;
  const warnings = trace && Array.isArray(trace.warnings) ? trace.warnings : [];
  const stages = metadata && isRecord(metadata.stages) ? metadata.stages : null;

  const stageEntries = stages
    ? Object.entries(stages)
        .map(([key, value]) => {
          const workflow = readStatus(value);
          return workflow ? { key, workflow } : null;
        })
        .filter((entry): entry is TraceStageEntry => Boolean(entry))
    : [];

  const warningEntries = warnings
    .map((warning) => {
      if (!isRecord(warning)) return null;
      const message = readStatus(warning.message);
      if (!message) return null;
      return {
        code: readStatus(warning.code),
        severity: readStatus(warning.severity),
        message,
      };
    })
    .filter((entry): entry is TraceWarningSnapshot => Boolean(entry));

  return {
    workflow: readStatus(trace?.workflow),
    workflowVersion: readStatus(trace?.workflow_version),
    provider: readStatus(usage?.provider),
    model: readStatus(usage?.model),
    warningCount: warnings.length,
    warnings: warningEntries,
    toolCallCount: trace && Array.isArray(trace.tool_calls) ? trace.tool_calls.length : 0,
    inputTokens: readNumber(usage?.input_tokens),
    outputTokens: readNumber(usage?.output_tokens),
    estimatedCostUsd: readNumber(usage?.estimated_cost_usd),
    surfaceType: readStatus(metadata?.surface_type),
    contentKind: readStatus(metadata?.content_kind),
    presentation: readStatus(metadata?.presentation),
    promptPack: readStatus(metadata?.prompt_pack),
    guidedRepairApplied: readBoolean(metadata?.guided_repair_applied),
    diagnosticsBefore: readStringArray(metadata?.diagnostics_before),
    diagnosticsAfter: readStringArray(metadata?.diagnostics_after),
    stageEntries,
    relevantComponents: readStringArray(metadata?.relevant_components),
    providerRawPlan: readStatus(metadata?.provider_raw_plan),
    providerRawLpml: readStatus(metadata?.provider_raw_lpml),
  };
}

function hasPaneValue(bundle: Bundle | null, key: BundlePaneKey): boolean {
  if (!bundle) return false;
  if (!Object.prototype.hasOwnProperty.call(bundle, key)) return false;
  const value = bundle[key];
  if (typeof value === "string") return value.trim().length > 0;
  return value !== undefined && value !== null;
}

function describeDiagnosticsPane(value: unknown, emptyMessage: string): Pick<BundlePaneDescriptor, "tone" | "summary"> {
  const counts = countDiagnostics(value);
  if (counts.errors > 0) {
    return {
      tone: "error",
      summary: `${counts.errors} errors, ${counts.warnings} warnings`,
    };
  }
  if (counts.warnings > 0) {
    return {
      tone: "warning",
      summary: `${counts.warnings} warnings, ${counts.infos} infos`,
    };
  }
  if (counts.infos > 0) {
    return {
      tone: "ok",
      summary: `${counts.infos} infos`,
    };
  }
  return {
    tone: "ok",
    summary: emptyMessage,
  };
}

export function describeBundlePanes(bundle: Bundle | null): BundlePaneDescriptor[] {
  const validation = readValidationSnapshot(bundle);
  const qa = readQaSnapshot(bundle);
  const publish = readPublishSnapshot(bundle);
  const trace = readTraceSnapshot(bundle);
  const surface = summarizeA2uiSurface(bundle?.a2ui);

  const descriptors: BundlePaneDescriptor[] = [
    {
      key: "request",
      label: paneLabels.request,
      present: hasPaneValue(bundle, "request"),
      tone: hasPaneValue(bundle, "request") ? "ok" : "neutral",
      summary: hasPaneValue(bundle, "request") ? "Normalized authoring input" : "Not captured yet",
    },
    {
      key: "editorial_plan",
      label: paneLabels.editorial_plan,
      present: hasPaneValue(bundle, "editorial_plan"),
      tone: hasPaneValue(bundle, "editorial_plan") ? "ok" : "neutral",
      summary: hasPaneValue(bundle, "editorial_plan") ? "Editorial structure extracted" : "Not generated yet",
    },
    {
      key: "lpml_draft",
      label: paneLabels.lpml_draft,
      present: hasPaneValue(bundle, "lpml_draft"),
      tone: hasPaneValue(bundle, "lpml_draft") ? "ok" : "neutral",
      summary: hasPaneValue(bundle, "lpml_draft") ? "Draft ready for compile" : "No LPML draft yet",
    },
    {
      key: "original_lpml",
      label: paneLabels.original_lpml,
      present: hasPaneValue(bundle, "original_lpml"),
      tone: hasPaneValue(bundle, "original_lpml") ? "warning" : "neutral",
      summary: hasPaneValue(bundle, "original_lpml") ? "Captured before repair" : "No repair baseline",
    },
    {
      key: "repaired_lpml",
      label: paneLabels.repaired_lpml,
      present: hasPaneValue(bundle, "repaired_lpml"),
      tone: hasPaneValue(bundle, "repaired_lpml") ? "ok" : "neutral",
      summary: hasPaneValue(bundle, "repaired_lpml") ? "Provider-repaired authoring draft" : "No repaired draft",
    },
    {
      key: "diagnostics",
      label: paneLabels.diagnostics,
      present: hasPaneValue(bundle, "diagnostics"),
      ...describeDiagnosticsPane(bundle?.diagnostics, "No diagnostics reported"),
    },
    {
      key: "diagnostics_before",
      label: paneLabels.diagnostics_before,
      present: hasPaneValue(bundle, "diagnostics_before"),
      ...describeDiagnosticsPane(bundle?.diagnostics_before, "No pre-repair diagnostics"),
    },
    {
      key: "diagnostics_after",
      label: paneLabels.diagnostics_after,
      present: hasPaneValue(bundle, "diagnostics_after"),
      ...describeDiagnosticsPane(bundle?.diagnostics_after, "No post-repair diagnostics"),
    },
    {
      key: "repair_context",
      label: paneLabels.repair_context,
      present: hasPaneValue(bundle, "repair_context"),
      tone: hasPaneValue(bundle, "repair_context") ? "warning" : "neutral",
      summary: hasPaneValue(bundle, "repair_context") ? "Repair payload and component hints" : "No repair context",
    },
    {
      key: "a2ui",
      label: paneLabels.a2ui,
      present: hasPaneValue(bundle, "a2ui"),
      tone: surface ? "ok" : "neutral",
      summary: surface
        ? `${surface.componentCount} components · ${surface.messageCount} messages · ${surface.stylePack}`
        : "No A2UI messages",
    },
    {
      key: "validation_report",
      label: paneLabels.validation_report,
      present: hasPaneValue(bundle, "validation_report"),
      tone:
        validation.status === "fail"
          ? "error"
          : validation.status === "warning"
            ? "warning"
            : validation.status === "pass"
              ? "ok"
              : "neutral",
      summary:
        validation.status === null
          ? "Validation not run"
          : `${validation.errors} errors, ${validation.warnings} warnings` +
            (validation.notes > 0 ? `, ${validation.notes} notes` : ""),
    },
    {
      key: "qa_report",
      label: paneLabels.qa_report,
      present: hasPaneValue(bundle, "qa_report"),
      tone: qa.status === "fail" ? "error" : qa.status === "warning" ? "warning" : qa.status === "pass" ? "ok" : "neutral",
      summary: qa.status === null ? "QA not run" : `${qa.issues} issues`,
    },
    {
      key: "publish_policy",
      label: paneLabels.publish_policy,
      present: hasPaneValue(bundle, "publish_policy"),
      tone:
        publish.status === "blocked"
          ? "error"
          : publish.status === "needs_human_review"
            ? "warning"
            : publish.status === "publishable"
              ? "ok"
              : "neutral",
      summary: publish.firstReason ?? "No publish decision",
    },
    {
      key: "trace",
      label: paneLabels.trace,
      present: hasPaneValue(bundle, "trace"),
      tone: trace.warningCount > 0 ? "warning" : trace.workflow ? "ok" : "neutral",
      summary: trace.workflow ? `${trace.workflow} · ${trace.provider ?? "unknown"} / ${trace.model ?? "unknown"}` : "No execution trace",
    },
  ];

  return descriptors;
}

export function pickDefaultBundlePane(bundle: Bundle | null): BundlePaneKey {
  const descriptors = describeBundlePanes(bundle);
  const preferredOrder: BundlePaneKey[] = [
    "a2ui",
    "validation_report",
    "qa_report",
    "publish_policy",
    "trace",
    "lpml_draft",
    "request",
  ];
  for (const key of preferredOrder) {
    const descriptor = descriptors.find((item) => item.key === key);
    if (descriptor?.present) return key;
  }
  return "a2ui";
}
