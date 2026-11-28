import test from "node:test";
import assert from "node:assert/strict";

import {
  countDiagnostics,
  describeBundlePanes,
  pickDefaultBundlePane,
  readPublishSnapshot,
  readQaSnapshot,
  readTraceDetails,
  readTraceSnapshot,
  readValidationSnapshot,
  readA2uiMessages,
  readCreateSurfacePayload,
  summarizeA2uiSurface,
} from "../src/bundle-readers.ts";

/** The bundle shape the service now delivers: messages[0] is always createSurface. */
const a2uiSection = {
  protocol: {
    version: "v1.0",
    schema: "agent_to_renderer",
    schema_commit: "05437cb7283a5f6e09eec4c4cd627d3f88072e48",
    media_type: "application/a2ui+json",
  },
  catalog_id: "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
  page_format: { preset: "mag_portrait_iso", orientation: "portrait", aspectWidth: 1, aspectHeight: 1.414 },
  release_manifest: { publication: { state: "draft" } },
  messages: [
    {
      version: "v1.0",
      createSurface: {
        surfaceId: "surface_demo_001",
        catalogId: "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
        metadata: {
          extensions: {
            littlepress: {
              surfaceType: "podcast_episode",
              stylePack: "editorial",
              mode: "system",
              flowModel: "linear_feed",
            },
          },
        },
        components: [
          { id: "root", component: "LPStack_Default", children: ["hero"] },
          { id: "hero", component: "PageHero_ArticleHeader", title: { path: "/data/episode/title" } },
        ],
        dataModel: { data: { episode: { title: "Demo" } } },
      },
    },
    { version: "v1.0", updateDataModel: { surfaceId: "surface_demo_001", path: "/data/episode/title", value: "New" } },
  ],
};

test("summarizeA2uiSurface reads the surface off the first createSurface message", () => {
  assert.deepEqual(summarizeA2uiSurface(a2uiSection), {
    surfaceId: "surface_demo_001",
    surfaceType: "podcast_episode",
    stylePack: "editorial",
    mode: "system",
    pageFormat: "linear_feed",
    publishState: "draft",
    catalogId: "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
    componentCount: 2,
    messageCount: 2,
  });

  assert.equal(readA2uiMessages(a2uiSection).length, 2);
  assert.equal(readCreateSurfacePayload(a2uiSection)?.surfaceId, "surface_demo_001");
});

test("summarizeA2uiSurface rejects anything that is not the new contract", () => {
  assert.equal(summarizeA2uiSurface(null), null);
  assert.equal(summarizeA2uiSurface({ messages: [] }), null);
  assert.equal(summarizeA2uiSurface({ messages: [{ updateDataModel: {} }] }), null);
  // The retired artifact payload must not resolve as a surface any more.
  assert.equal(summarizeA2uiSurface({ id: "demo.surface", nodes: [{ id: "root" }] }), null);
});

test("bundle reader snapshots extract validation, qa, publish, and trace details", () => {
  const bundle = {
    validation_report: { status: "warning", errors: [{}, {}], warnings: [{}], notes: [{}] },
    qa_report: { status: "pass", issues: [{}, {}] },
    publish_policy: { status: "needs_human_review", reasons: ["Needs one final review"] },
    trace: {
      workflow: "guided_surface_loop",
      warnings: [{}, {}],
      usage: { provider: "deterministic", model: "local" },
    },
  };

  // Notes are counted, never folded into the warning count: they do not degrade anything.
  assert.deepEqual(readValidationSnapshot(bundle), {
    status: "warning",
    errors: 2,
    warnings: 1,
    notes: 1,
  });
  assert.deepEqual(readQaSnapshot(bundle), {
    status: "pass",
    issues: 2,
  });
  assert.deepEqual(readPublishSnapshot(bundle), {
    status: "needs_human_review",
    firstReason: "Needs one final review",
  });
  assert.deepEqual(readTraceSnapshot(bundle), {
    workflow: "guided_surface_loop",
    provider: "deterministic",
    model: "local",
    warningCount: 2,
  });
});

test("trace details extract metadata, warnings, usage, and provider raw outputs", () => {
  const details = readTraceDetails({
    trace: {
      workflow: "surface_draft",
      workflow_version: "0.1.0",
      tool_calls: ["generate_plan", "generate_lpml"],
      warnings: [
        { code: "playground_local_pipeline", severity: "info", message: "Deterministic compile/validate path." },
      ],
      usage: {
        provider: "openai",
        model: "gpt-5",
        input_tokens: 123,
        output_tokens: 456,
        estimated_cost_usd: 0.0123,
      },
      metadata: {
        surface_type: "chat_widget",
        content_kind: "flight_status",
        presentation: "flow",
        prompt_pack: "flight_status",
        guided_repair_applied: false,
        diagnostics_before: ["lpml_parse_error"],
        diagnostics_after: [],
        relevant_components: ["LPText_Default", "LPMetricRow_Default"],
        stages: {
          draft: "surface_draft",
          diagnose: "diagnose_lpml",
        },
        provider_raw_plan: "{\"narrative\":\"demo\"}",
        provider_raw_lpml: "<surface />",
      },
    },
  });

  assert.deepEqual(details, {
    workflow: "surface_draft",
    workflowVersion: "0.1.0",
    provider: "openai",
    model: "gpt-5",
    warningCount: 1,
    warnings: [
      {
        code: "playground_local_pipeline",
        severity: "info",
        message: "Deterministic compile/validate path.",
      },
    ],
    toolCallCount: 2,
    inputTokens: 123,
    outputTokens: 456,
    estimatedCostUsd: 0.0123,
    surfaceType: "chat_widget",
    contentKind: "flight_status",
    presentation: "flow",
    promptPack: "flight_status",
    guidedRepairApplied: false,
    diagnosticsBefore: ["lpml_parse_error"],
    diagnosticsAfter: [],
    stageEntries: [
      { key: "draft", workflow: "surface_draft" },
      { key: "diagnose", workflow: "diagnose_lpml" },
    ],
    relevantComponents: ["LPText_Default", "LPMetricRow_Default"],
    providerRawPlan: "{\"narrative\":\"demo\"}",
    providerRawLpml: "<surface />",
  });
});

test("countDiagnostics counts levels from bundle diagnostics arrays", () => {
  assert.deepEqual(
    countDiagnostics([
      { level: "error" },
      { level: "warning" },
      { level: "warning" },
      { level: "info" },
      { level: "other" },
      null,
    ]),
    {
      errors: 1,
      warnings: 2,
      infos: 1,
    },
  );
});

test("bundle pane descriptors summarize pane availability and statuses", () => {
  const descriptors = describeBundlePanes({
    request: { project_id: "playground" },
    lpml_draft: "<surface />",
    diagnostics: [{ level: "warning" }],
    a2ui: a2uiSection,
    validation_report: { status: "pass", errors: [], warnings: [] },
    publish_policy: { status: "needs_human_review", reasons: ["Check one final detail"] },
    trace: { workflow: "guided_surface_loop", warnings: [], usage: { provider: "deterministic", model: "local" } },
  });

  assert.equal(descriptors.find((item) => item.key === "request")?.present, true);
  assert.deepEqual(descriptors.find((item) => item.key === "diagnostics"), {
    key: "diagnostics",
    label: "Diagnostics",
    present: true,
    tone: "warning",
    summary: "1 warnings, 0 infos",
  });
  assert.equal(descriptors.find((item) => item.key === "publish_policy")?.tone, "warning");
  assert.deepEqual(descriptors.find((item) => item.key === "a2ui"), {
    key: "a2ui",
    label: "A2UI",
    present: true,
    tone: "ok",
    summary: "2 components · 2 messages · editorial",
  });
  assert.ok(!descriptors.some((item) => item.key === "artifact"), "the artifact pane is gone");
  assert.equal(pickDefaultBundlePane({ a2ui: a2uiSection }), "a2ui");
  assert.equal(pickDefaultBundlePane(null), "a2ui");
});
