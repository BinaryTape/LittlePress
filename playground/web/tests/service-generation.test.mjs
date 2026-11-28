import { rendererCatalogId, rendererCatalogVersion } from "@littlepress/renderer-web";
import test from "node:test";
import { CONTRACT_VERSION } from "@littlepress/ui-foundation-contracts/contracts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { invokeServiceWidgetAction, streamServiceWidget, toServiceWidgetRequest } from "../src/playground/flow/widget/serviceWidgetGeneration.ts";
import { serviceReportRequestJson, streamServiceReport } from "../src/playground/flow/report/reportServiceGeneration.ts";
import { modelShortName, readServiceModels, serviceRunIdentity } from "../src/playground/flow/serviceModels.ts";
import { readHttpFailure, serviceFailureHasDetailCode, serviceFailureText } from "../src/playground/flow/serviceStream.ts";
import { loadRunUsage, usageNotReadyRetryMs } from "../src/playground/flow/runUsage.ts";

const artifact = JSON.parse(await readFile(new URL("../../../ui-foundation/surface/contracts/fixtures/valid/surface-artifact.json", import.meta.url), "utf8"));
const catalog = JSON.parse(await readFile(new URL("../public/presets/report/catalog.json", import.meta.url), "utf8"));
const report = catalog.entries.find((entry) => entry.scenarioId === "marketing-profit-conflict").result.document;
const readBody = (body) => ({
  surfaceId: body.messages[0].createSurface.surfaceId,
  components: Object.fromEntries(body.messages[0].createSurface.components.map((component) => [component.id, component])),
});
const sse = (...events) => new Response(events.map((event) => `event: ${event.event}\ndata: ${JSON.stringify(event)}\n\n`).join(""), {
  status: 200,
  headers: { "Content-Type": "text/event-stream" },
});

test("missing materials from relay validation or the formal API give actionable feedback without echoing input", () => {
  const failures = [
    readHttpFailure(422, JSON.stringify({ detail: [{ type: "missing_material", loc: ["body"], msg: "answer or data must contain material", input: { question: "private-request-marker" } }] })),
    readHttpFailure(422, JSON.stringify({ error: { code: "validation", message: "Check details", retryable: false, details: [{ code: "missing_material" }] } })),
  ];
  for (const failure of failures) {
    assert.equal(serviceFailureHasDetailCode(failure, "missing_material"), true);
    assert.match(serviceFailureText(failure), /existing answer or JSON data/);
    assert.match(serviceFailureText(failure, (_english, chinese) => chinese), /请先补充已有答案或 JSON 数据/);
    assert.doesNotMatch(JSON.stringify(failure), /private-request-marker/);
  }
  assert.equal(serviceFailureText(readHttpFailure(503, "Service unavailable")), "Service unavailable");
});

test("Widget formal request uses the canonical shell and removes debug-only action fields", () => {
  const request = toServiceWidgetRequest({
    project_id: "playground",
    question: "Show current sales.",
    answer: "Sales are 42.",
    data: { sales: 42 },
    instructions: null,
    allowed_actions: [{
      name: "sales.open",
      label: "Open sales",
      risk: "low",
      loading_behavior: "none",
      invokes_model: false,
      payload_schema: null,
      payload_bindings: {},
      handler: "host",
    }],
    required_actions: [],
    footprint: "medium",
    state: "success",
    style_ref: "debug-theme",
    locale: "en",
    benchmark_id: "debug-benchmark",
  }, "req_widget_test");
  assert.equal(request.request_id, "req_widget_test");
  assert.equal(request.question, "Show current sales.");
  assert.equal("style_ref" in request, false);
  assert.equal("benchmark_id" in request, false);
  assert.equal("handler" in request.actions.allowed[0], false);
  assert.deepEqual(request.actions.allowed[0].payload_schema, { type: "object", properties: {}, additionalProperties: false });
  assert.deepEqual(request.render_target.catalog, { id: rendererCatalogId, version: rendererCatalogVersion });
  assert.equal("model" in request, false);

  const explicit = toServiceWidgetRequest({ ...request, project_id: "playground", style_ref: "neutral", benchmark_id: null, allowed_actions: [], required_actions: [] }, "req_widget_model", "gateway/acme/model-v2");
  assert.equal(explicit.model, "gateway/acme/model-v2");
});

test("formal model catalog keeps engine, slash ids, null defaults, and rejects ambiguous choices", () => {
  const ready = readServiceModels({
    engine: "offline",
    models: [{ id: "gateway/acme/model-v2", provider: "gateway", model: "acme/model-v2" }],
    defaults: { widget: null, report: null },
  });
  assert.equal(ready.engine, "offline");
  assert.equal(ready.models[0].id, "gateway/acme/model-v2");
  assert.throws(() => readServiceModels({ engine: "live", models: [ready.models[0], ready.models[0]], defaults: { widget: null, report: null } }));
  assert.throws(() => readServiceModels({ engine: "live", models: ready.models, defaults: { widget: "missing/model", report: null } }));
  assert.throws(() => readServiceModels({ engine: "debug", models: [], defaults: { widget: null, report: null } }));
});

test("a run that keeps the deployment default names the default model it runs with", () => {
  // The request leaves model out for the default, and Cloud then runs the catalog's default.
  const live = readServiceModels({
    engine: "live",
    models: [
      { id: "gemini/gemini-3.8-flash", provider: "gemini", model: "gemini-3.8-flash" },
      { id: "gemini/gemini-3.8-pro", provider: "gemini", model: "gemini-3.8-pro" },
    ],
    defaults: { widget: "gemini/gemini-3.8-flash", report: "gemini/gemini-3.8-pro" },
  });
  assert.deepEqual(serviceRunIdentity(live, null, "widget"), { engine: "live", modelId: "gemini/gemini-3.8-flash" });
  assert.deepEqual(serviceRunIdentity(live, null, "report"), { engine: "live", modelId: "gemini/gemini-3.8-pro" });
  assert.deepEqual(serviceRunIdentity(live, "gemini/gemini-3.8-pro", "widget"), { engine: "live", modelId: "gemini/gemini-3.8-pro" });
  const offline = { ...live, engine: "offline" };
  assert.deepEqual(serviceRunIdentity(offline, null, "widget"), { engine: "offline", modelId: null });
});

test("a finished run's usage is read once for the run facts and the Usage panel; a failed read is asked again", async () => {
  const asked = [];
  const answers = [
    new Response("not ready", { status: 503 }),
    Response.json({ provider: "gemini", model: "gemini-3.8-flash-001", input_tokens: 3, output_tokens: 4, reasoning_tokens: null, model_calls: 1, estimated_cost_usd: 0.001 }),
    Response.json({ provider: null, model: null, input_tokens: 0, output_tokens: 0, reasoning_tokens: null, model_calls: 0, estimated_cost_usd: 0 }),
  ];
  const fetcher = async (url) => { asked.push(url); return answers.shift(); };
  const wait = async () => { throw new Error("Only a 409 waits to ask again."); };
  // A 503 is final, even after the terminal event: no second request until Retry asks again.
  await assert.rejects(loadRunUsage("widget", "run_usage_once", { terminalSeen: true, fetcher, wait }), /Usage unavailable/);
  const [facts, panel] = await Promise.all([loadRunUsage("widget", "run_usage_once", { fetcher, wait }), loadRunUsage("widget", "run_usage_once", { fetcher, wait })]);
  assert.equal(facts.model, "gemini-3.8-flash-001");
  assert.equal(panel, facts);
  assert.equal((await loadRunUsage("report", "run_usage_once", { fetcher, wait })).model, null);
  assert.deepEqual(asked, [
    "/api/service/widget-generations/run_usage_once/usage",
    "/api/service/widget-generations/run_usage_once/usage",
    "/api/service/report-generations/run_usage_once/usage",
  ]);
});

test("a usage read after the run's terminal event that Cloud answers 409 asks once more after a pause", async () => {
  const usage = { provider: "gemini", model: "gemini-3.8-flash-001", input_tokens: 3, output_tokens: 4, reasoning_tokens: null, model_calls: 1, estimated_cost_usd: 0.001 };
  const notReady = () => Response.json({ error: { code: "usage_not_ready", message: "The run has not finished yet.", retryable: true, details: [] } }, { status: 409 });
  const waits = [];
  const wait = async (ms) => { waits.push(ms); };
  let asked = 0;
  const settled = await loadRunUsage("report", "run_usage_not_ready", {
    terminalSeen: true,
    fetcher: async () => (asked += 1) === 1 ? notReady() : Response.json(usage),
    wait,
  });
  assert.equal(settled.model, "gemini-3.8-flash-001");
  assert.equal(asked, 2);
  assert.deepEqual(waits, [usageNotReadyRetryMs]);
  assert.equal(usageNotReadyRetryMs, 1500);

  // Only once: a second 409 is a failure, which Retry in the Usage panel can ask again.
  let stillRunning = 0;
  await assert.rejects(loadRunUsage("report", "run_usage_still_running", {
    terminalSeen: true,
    fetcher: async () => { stillRunning += 1; return notReady(); },
    wait,
  }), /Usage unavailable/);
  assert.equal(stillRunning, 2);

  // A run whose end the page did not see may really still be running: its 409 is shown at once.
  let unseen = 0;
  await assert.rejects(loadRunUsage("report", "run_usage_end_unseen", {
    fetcher: async () => { unseen += 1; return notReady(); },
    wait,
  }), /Usage unavailable/);
  assert.equal(unseen, 1);
  assert.deepEqual(waits, [usageNotReadyRetryMs, usageNotReadyRetryMs]);
});

test("model pickers show a short name made from the catalog's model name", () => {
  // The catalog has no display name, so the picker makes one; the full ID stays beside it.
  assert.equal(modelShortName({ id: "gemini/gemini-3.8-flash", model: "gemini-3.8-flash" }), "Gemini 3.8 Flash");
  assert.equal(modelShortName({ id: "gemini/gemini-3.8-pro-preview", model: "gemini-3.8-pro-preview" }), "Gemini 3.8 Pro Preview");
  assert.equal(modelShortName({ id: "gateway/acme/model-v2", model: "acme/model-v2" }), "Model V2");
  assert.equal(modelShortName({ id: "openai/gpt-4o-mini", model: "gpt-4o-mini" }), "GPT 4o Mini");
  assert.equal(modelShortName({ id: "vertex/deepseek-v41-flash", model: "deepseek-v41-flash" }), "DeepSeek V41 Flash");
  assert.equal(modelShortName({ id: "anthropic/claude-sonnet-4-5", model: "claude-sonnet-4-5" }), "Claude Sonnet 4.5");
  assert.equal(modelShortName({ id: "test/widget-default", model: "" }), "Widget Default");
});

test("Report formal request replaces shell fields without changing large integer digits", () => {
  const raw = '{"contract_version":"old","request_id":"old","question":"Sales?","locale":"en","data":{"order_id":90071992547409931234}}';
  const sent = serviceReportRequestJson(raw, "req_report_fresh");
  assert.match(sent, /90071992547409931234/);
  assert.equal((sent.match(/"contract_version"/g) ?? []).length, 1);
  assert.equal((sent.match(/"request_id"/g) ?? []).length, 1);
  assert.equal(JSON.parse(sent).request_id, "req_report_fresh");
});

test("Report picker replaces every decoded top-level model and preserves nested JSON text", () => {
  const raw = String.raw`{"m\u006fdel":"old/one","model":"old/two","nested":{"model":"keep/me","text":"comma, quote \" and } ]"},"order_id":90071992547409931234}`;
  const explicit = serviceReportRequestJson(raw, "req_report_model", "gateway/acme/model-v2");
  assert.match(explicit, /90071992547409931234/);
  assert.equal((explicit.match(/"model"\s*:/g) ?? []).length, 2);
  assert.equal(JSON.parse(explicit).model, "gateway/acme/model-v2");
  assert.equal(JSON.parse(explicit).nested.model, "keep/me");

  const deploymentDefault = serviceReportRequestJson(raw, "req_report_default", null);
  assert.equal(Object.hasOwn(JSON.parse(deploymentDefault), "model"), false);
  assert.equal(JSON.parse(deploymentDefault).nested.model, "keep/me");
  assert.throws(() => serviceReportRequestJson('{"question":"broken",}', "req_invalid", null));
});

test("Widget comparison requests share one material snapshot and differ only by request and model", () => {
  const presentation = {
    project_id: "playground",
    question: "Compare this.",
    answer: "Same answer.",
    data: { exact: 42 },
    instructions: null,
    allowed_actions: [],
    required_actions: [],
    footprint: "medium",
    state: "success",
    style_ref: "neutral",
    locale: "en",
    benchmark_id: null,
  };
  const left = toServiceWidgetRequest(presentation, "req_left", "provider/left/model");
  const right = toServiceWidgetRequest(presentation, "req_right", "provider/right/model");
  const { request_id: _leftId, model: _leftModel, ...leftMaterial } = left;
  const { request_id: _rightId, model: _rightModel, ...rightMaterial } = right;
  assert.deepEqual(leftMaterial, rightMaterial);
  assert.notEqual(left.request_id, right.request_id);
  assert.notEqual(left.model, right.model);
});

test("Widget formal stream returns the completed artifact and reports terminal failures", async () => {
  const shell = { contract_version: CONTRACT_VERSION, request_id: "req_widget_test", run_id: "run_widget_test", sequence: 0, stage: "authoring" };
  const seen = [];
  const completed = await streamServiceWidget("", { request_id: shell.request_id }, async () => sse(
    { ...shell, event: "started" },
    { ...shell, sequence: 1, event: "surface", artifact },
    { ...shell, sequence: 2, event: "completed", artifact },
  ), (event) => seen.push(event.event));
  assert.equal(completed.kind, "artifact");
  assert.deepEqual(seen, ["started", "surface", "completed"]);

  const failed = await streamServiceWidget("", { request_id: shell.request_id }, async () => sse({
    ...shell,
    event: "failed",
    error: { code: "provider", message: "Provider unavailable", retryable: true },
  }), () => {});
  assert.deepEqual(failed, { kind: "failed", failure: { kind: "failed", error: { code: "provider", message: "Provider unavailable", retryable: true } } });

  const cancelled = await streamServiceWidget("", { request_id: shell.request_id }, async () => sse({ ...shell, event: "cancelled", detail: "Stopped" }), () => {});
  assert.deepEqual(cancelled, { kind: "failed", failure: { kind: "cancelled", detail: "Stopped" } });
  const ended = await streamServiceWidget("", { request_id: shell.request_id }, async () => sse({ ...shell, event: "progress" }), () => {});
  assert.deepEqual(ended, { kind: "failed", failure: { kind: "stream_ended" } });
});

test("Widget Action retries a dropped connection with the same backend locators and invocation ID", async () => {
  const calls = [];
  const result = await invokeServiceWidgetAction(
    "https://playground.example",
    { requestId: "req_widget_test", runId: "run_widget_test", artifactId: "artifact_widget_test" },
    { invocationId: "invoke_widget_test", actionName: "ticket.escalate", itemId: "ticket_1", payload: { ticket_id: "ticket_1" } },
    async (url, init) => {
      calls.push({ url, body: init.body });
      if (calls.length === 1) throw new TypeError("connection dropped");
      return new Response(JSON.stringify({
        status: "simulated",
        invocation_id: "invoke_widget_test",
        action_name: "ticket.escalate",
        result: { accepted: true },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    },
  );
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
  assert.match(calls[0].url, /run_widget_test\/actions$/);
  assert.deepEqual(JSON.parse(calls[0].body), {
    request_id: "req_widget_test",
    artifact_id: "artifact_widget_test",
    invocation_id: "invoke_widget_test",
    action_name: "ticket.escalate",
    item_id: "ticket_1",
    payload: { ticket_id: "ticket_1" },
  });
  assert.deepEqual(result.result, { accepted: true });

  let refusedCalls = 0;
  await assert.rejects(
    invokeServiceWidgetAction("", {
      requestId: "req_widget_test", runId: "run_widget_test", artifactId: "artifact_widget_test",
    }, {
      invocationId: "invoke_expired", actionName: "ticket.escalate", payload: {},
    }, async () => {
      refusedCalls += 1;
      return new Response(JSON.stringify({ detail: "This Widget action context has expired." }), {
        status: 404, headers: { "Content-Type": "application/json" },
      });
    }),
    /expired/,
  );
  assert.equal(refusedCalls, 1);
});

test("formal streams keep early HTTP errors and Report partial/final events", async () => {
  const early = await streamServiceWidget("", { request_id: "req_widget_test" }, async () => new Response(JSON.stringify({
    error: { code: "configuration", message: "Server token is missing", retryable: false },
  }), { status: 503 }), () => {});
  assert.equal(early.kind, "failed");
  assert.equal(early.failure.kind, "http");
  assert.equal(early.failure.error.message, "Server token is missing");

  const shell = { contract_version: CONTRACT_VERSION, request_id: "req_report_test", run_id: "run_report_test", stage: "streaming" };
  const partials = [];
  const result = await streamServiceReport("", { request: { question: "What changed?", locale: "en", answer: "Profit changed." }, requestId: shell.request_id }, async (_url, init) => {
    assert.equal(JSON.parse(init.body).request_id, shell.request_id);
    return sse(
      { ...shell, sequence: 0, event: "started" },
      { ...shell, sequence: 1, event: "progress", report, answer: "Draft", sections_written: report.sections.length },
      { ...shell, sequence: 2, event: "completed", report, answer: "Final" },
    );
  }, readBody, (partial) => partials.push(partial));
  assert.equal(result.kind, "report");
  assert.equal(result.answer, "Final");
  assert.equal(partials.length, 1);
  assert.equal(partials[0].answer, "Draft");
});

// Private reads must remain independent of formal generation and its credentials.
const { DiagnosticReadError, internalDiagnosticsEnabled, readDiagnosticRecord, readInternalDiagnostics } = await import("../src/playground/diagnostics/internalDiagnostics.ts");
const diagnosticStage = {
  sequence: 1, stage: "authoring", attempt: 1, outcome: "success", elapsed_ms: 12,
  raw_text: '<img src=x onerror="window.diagnosticInjected=true">', lpml: "<card />",
  validation: null, qa: null, publish_policy: null, timings_ms: { authoring: 12 },
  auxiliary_run_id: null, check_error: null, error_code: null,
};
const diagnosticRecord = {
  schema_version: 1, run_id: "run_diagnostic",
  run_status: "completed", availability: "available", collection_status: "complete",
  expires_at: "2026-10-18T00:00:00Z", truncated: false, stages: [diagnosticStage], usage: null,
};

test("private diagnostic reads are a same-origin uncached GET with no credential of their own", async () => {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(url.endsWith("capabilities") ? { enabled: true } : diagnosticRecord));
  };
  assert.equal(await internalDiagnosticsEnabled(fetcher), true);
  assert.deepEqual(await readInternalDiagnostics("run_diagnostic", fetcher), diagnosticRecord);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "/api/internal/diagnostics/capabilities");
  assert.equal(calls[1].url, "/api/internal/diagnostics/runs/run_diagnostic");
  for (const { url, init } of calls) {
    assert.equal(init.cache, "no-store");
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.redirect, "error");
    assert.equal(init.body, undefined);
  }
  assert.equal(calls[0].init.headers, undefined);
  // No credential of its own: the service's relay sends the studio token upstream.
  assert.deepEqual(calls[1].init.headers, { Accept: "application/json" });
});

test("private read failures do not echo upstream content or turn into generation", async () => {
  for (const status of [401, 403, 404, 500]) {
    let calls = 0;
    await assert.rejects(readInternalDiagnostics("run_diagnostic", async (_url, init) => {
      calls += 1;
      assert.equal(init.method, undefined);
      return new Response("secret upstream content", { status });
    }), (error) => error instanceof DiagnosticReadError
      && error.kind === (status === 500 ? "unavailable" : "not_found")
      && !error.message.includes("secret"));
    assert.equal(calls, 1);
  }
  assert.equal(await internalDiagnosticsEnabled(async () => new Response("{}", { status: 404 })), false);
});

test("private records retain literal model text and reject mismatched runs or malformed checkpoints", () => {
  assert.equal(readDiagnosticRecord(diagnosticRecord, "run_diagnostic").stages[0].raw_text, diagnosticStage.raw_text);
  for (const value of [
    { ...diagnosticRecord, run_id: "other_run" },
    { ...diagnosticRecord, schema_version: 2 },
    { ...diagnosticRecord, stages: Array(65).fill(diagnosticStage) },
    ...[
      { raw_text: {} }, { validation: [] }, { timings_ms: { model: "12" } },
      { elapsed_ms: -1 }, { outcome: "invented" }, { attempt: 0 }, { sequence: 0 },
    ].map((fields) => ({ ...diagnosticRecord, stages: [{ ...diagnosticStage, ...fields }] })),
  ]) assert.throws(() => readDiagnosticRecord(value, "run_diagnostic"), DiagnosticReadError);
});

test("Report failure and cancellation retain their received Cloud run ID without a second request", async () => {
  const shell = { contract_version: CONTRACT_VERSION, request_id: "req_failed_report", run_id: "run_failed_report", sequence: 0, stage: "authoring" };
  for (const terminal of [
    { event: "failed", error: { code: "provider", message: "Unavailable", retryable: true } },
    { event: "cancelled", detail: "Stopped" },
  ]) {
    let calls = 0;
    const received = [];
    const result = await streamServiceReport("", { request: { question: "Report?" } }, async () => {
      calls += 1;
      return sse({ ...shell, event: "started" }, { ...shell, sequence: 1, ...terminal });
    }, readBody, () => {}, undefined, (event) => received.push(event));
    assert.equal(result.kind, "failed");
    assert.equal(received.at(-1).run_id, shell.run_id);
    assert.equal(calls, 1);
  }
});
