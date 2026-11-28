import { CloudHttpError } from "@littlepress/harness-integrations/cloud";
import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import { rendererCatalogId, rendererCatalogVersion } from "@littlepress/renderer-web";
import { baseCatalogManifest, calculationFunctionCatalog, validateContract, type GenerateRequest, type GenerationEvent, type Generator } from "@littlepress/ui-foundation-contracts";
import type { A2uiComponent, A2uiSurfaceState } from "@littlepress/renderer-web";

import { executeWidget, type WidgetMaterials } from "../src/widget.js";
import { readWidgetArtifact } from "../src/artifact.js";
import { artifactFor, eventFor, imageArtifactFor } from "./widget.fixtures.js";

// Match the Client bundle: all renderers use the Host's React, even when linked
// Renderer workspaces have a different React installed for their own tests.
const renderer = await build({
  stdin: {
    contents: `import { createElement } from "react";
      import { renderToStaticMarkup } from "react-dom/server";
      import { Surface, rendererRegistry } from "@littlepress/renderer-web/internal/dsh";
      export function render(state) {
        return renderToStaticMarkup(createElement(Surface, { state, registry: rendererRegistry, layout: "flow", frame: "card" }));
      }`,
    resolveDir: fileURLToPath(new URL("..", import.meta.url)),
    sourcefile: "widget-render-test.ts",
    loader: "ts",
  },
  bundle: true, write: false, platform: "node", format: "cjs", jsx: "automatic",
  external: ["react", "react/jsx-runtime", "react-dom/server"],
});
const runtime = { exports: {} as { render: (state: A2uiSurfaceState) => string } };
runInNewContext(renderer.outputFiles[0].text, {
  module: runtime, exports: runtime.exports, require: createRequire(import.meta.url), console, URL, TextEncoder, structuredClone, Object,
});

const context = { callId: "call_widget_001", questionId: "question.1" };
const materials = { question: "How were sales today?", answer: "Revenue reached $1,280." };
type Script = (request: GenerateRequest, signal?: AbortSignal) => AsyncIterable<GenerationEvent>;
const generator = (generate: Script): Generator => ({ generate });
const completed = generator(async function* (request) { yield eventFor(request, "completed"); });
const createWith = (component: A2uiComponent) => artifactFor(undefined, [component]);

test("passes exact original materials and read-only policy through the public Generator", async () => {
  const input: WidgetMaterials = {
    question: "  How were sales today?  ", answer: "  Original answer.\n", locale: "en-SG",
    data: { revenue: 1280, unused: "Original business data", rows: [null, true, "https://example.com/image.png"] },
  };
  const original = structuredClone(input);
  const controller = new AbortController();
  const value = await executeWidget(input, { ...context, signal: controller.signal }, generator(async function* (request, signal) {
    assert.equal(signal, controller.signal);
    assert.equal(request.question, input.question);
    assert.equal(request.answer, input.answer);
    assert.deepEqual(request.data, input.data);
    assert.equal(request.locale, input.locale);
    assert.deepEqual(request.actions, { allowed: [], required: [] });
    assert.deepEqual(request.render_target.catalog, { id: rendererCatalogId, version: rendererCatalogVersion });
    assert.match(request.instructions!, /read-only/u);
    assert.doesNotMatch(request.instructions!, /LPML|<ui-|repair|grammar/u);
    assert.deepEqual(validateContract("GenerateRequest", request), []);
    yield eventFor(request, "completed");
  }));
  assert.deepEqual(input, original);
  assert.equal(value.kind, "widget");
  assert.equal(value.questionId, context.questionId);
  assert.deepEqual(validateContract("SurfaceArtifact", value.artifact), []);
});

test("HTTP refusals give fixed recovery guidance without echoing service data", async () => {
  for (const [status, code, expected] of [[401, "invalid_credential", /credential/u], [429, "concurrency_limit", /limit/u], [501, "engine_not_configured", /model provider/u]] as const) {
    const api = generator(async function* () { throw new CloudHttpError(status, "secret-token private request", { code: "validation", message: "private payload", retryable: false, details: [{ code, path: "", message: "private detail" }] }); });
    await assert.rejects(executeWidget(materials, context, api), (error: Error) => {
      assert.match(error.message, expected);
      assert.doesNotMatch(error.message, /secret-token|private/u);
      return true;
    });
  }
});

test("SSE provider quota refusals explain account recovery without exposing service data", async () => {
  await assert.rejects(executeWidget(materials, context, generator(async function* (request) {
    yield eventFor(request, "surface", 0);
    yield {
      ...eventFor(request, "failed", 1),
      error: {
        code: "provider", message: "secret-token private request", retryable: false,
        details: [{ code: "provider_quota_exhausted", path: "", message: "private provider response" }],
      },
    };
  })), (error: Error) => {
    assert.match(error.message, /model provider account.*quota|balance/u);
    assert.match(error.message, /billing|API key/u);
    assert.doesNotMatch(error.message, /secret-token|private request|private provider/u);
    return true;
  });
});

test("supports answer-only and scalar/array data without inventing missing material", async () => {
  for (const data of [undefined, null, 0, false, [1, "two"]]) {
    await executeWidget({ ...materials, data }, context, generator(async function* (request) {
      assert.equal(Object.hasOwn(request, "data"), data !== undefined);
      assert.deepEqual(request.data, data);
      assert.equal(request.locale, "en");
      yield eventFor(request, "completed");
    }));
  }
  for (const input of [{ question: "question" }, { question: " ", answer: "answer" }, { ...materials, question: "q".repeat(1001) }]) {
    await assert.rejects(executeWidget(input, context, completed), /valid question and answer or business data/u);
  }
  await assert.rejects(executeWidget(materials, { ...context, callId: "invalid / id" }, completed), /call ID/u);
});

test("waits for completed and stream closure; surface/progress never yields a saved value", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let sawCompleted!: () => void;
  const ready = new Promise<void>((resolve) => { sawCompleted = resolve; });
  let settled = false;
  const result = executeWidget(materials, context, generator(async function* (request) {
    yield eventFor(request, "started", 0);
    yield eventFor(request, "surface", 1);
    yield eventFor(request, "progress", 2);
    yield eventFor(request, "completed", 3);
    sawCompleted();
    await gate;
  })).finally(() => { settled = true; });
  await ready;
  assert.equal(settled, false);
  release();
  assert.equal((await result).artifact.request_id, "request.call_widget_001");
});

test("rejects empty streams and partial results without completed", async () => {
  const scripts: GenerationEvent["event"][][] = [[], ["started"], ["surface"], ["started", "surface", "progress"]];
  for (const events of scripts) {
    await assert.rejects(executeWidget(materials, context, generator(async function* (request) {
      for (const [index, kind] of events.entries()) yield eventFor(request, kind, index);
    })), /before completing/u);
  }
});

test("rejects failed/cancelled streams after partial artifacts and hides raw details", async () => {
  for (const code of ["auth", "quota", "timeout", "provider", "internal"] as const) {
    await assert.rejects(executeWidget(materials, context, generator(async function* (request) {
      yield eventFor(request, "surface");
      yield { ...eventFor(request, "failed", 1), error: { code, message: "secret-token request-material", retryable: false } };
    })), (error: Error) => {
      assert.doesNotMatch(error.message, /secret-token|request-material/u);
      assert.match(error.message, /credentials|quota|timed out|could not generate/u);
      return true;
    });
  }
  await assert.rejects(executeWidget(materials, context, generator(async function* (request) {
    yield eventFor(request, "surface");
    yield eventFor(request, "cancelled", 1);
  })), /cancelled/u);
  await assert.rejects(executeWidget(materials, context, generator(async function* () {
    throw new Error("Authorization: Bearer secret-token, full API response");
  })), (error: Error) => !/secret-token|Bearer|full API/u.test(error.message));
});

test("enforces event/artifact request, run, sequence, and terminal correlation", async () => {
  const mutations: ((event: GenerationEvent) => void)[] = [
    (event) => { event.request_id = "request.other"; event.artifact!.request_id = "request.other"; },
    (event) => { event.run_id = "run.other"; event.artifact!.run_id = "run.other"; },
    (event) => { event.artifact!.request_id = "request.other"; },
    (event) => { event.artifact!.run_id = "run.other"; },
    (event) => { event.sequence = 0; },
    (event) => { delete event.artifact; },
    (event) => { event.sequence = -1; },
  ];
  for (const mutate of mutations) {
    await assert.rejects(executeWidget(materials, context, generator(async function* (request) {
      yield eventFor(request, "started", 0);
      const event = eventFor(request, "completed", 1);
      mutate(event);
      yield event;
    })), /invalid or unrelated/u);
  }
  await assert.rejects(executeWidget(materials, context, generator(async function* (request) {
    yield eventFor(request, "completed", 0);
    yield eventFor(request, "progress", 1);
  })), /invalid or unrelated/u);
  await assert.rejects(executeWidget(materials, context, generator(async function* (request) {
    yield eventFor(request, "completed");
    throw new Error("stream failure with secret-token");
  })), /could not be generated/u);
  await assert.rejects(executeWidget(materials, context, generator(async function* (request) {
    const event = eventFor(request, "completed");
    yield event;
    event.artifact!.request_id = "request.changed_after_yield";
  })), /unrelated artifact/u);
  await assert.rejects(executeWidget(materials, context, generator(async function* (request) {
    const event = eventFor(request, "completed");
    event.artifact!.catalog = baseCatalogManifest().catalog;
    (event.artifact!.messages[0].createSurface as Record<string, unknown>).catalogId = event.artifact!.catalog.id;
    yield event;
  })), /different catalog/u);
});

test("aborts before invocation, during a stalled stream, and after completed", async () => {
  const before = new AbortController();
  before.abort("secret abort reason");
  let called = false;
  await assert.rejects(executeWidget(materials, { ...context, signal: before.signal }, generator(async function* () { called = true; })), /cancelled/u);
  assert.equal(called, false);
  const during = new AbortController();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const pending = executeWidget(materials, { ...context, signal: during.signal }, generator(async function* (request, signal) {
    assert.equal(signal, during.signal);
    during.abort("secret abort reason");
    await gate;
    yield eventFor(request, "completed");
  }));
  await assert.rejects(pending, /cancelled/u);
  release();
  const after = new AbortController();
  await assert.rejects(executeWidget(materials, { ...context, signal: after.signal }, generator(async function* (request) {
    yield eventFor(request, "completed");
    after.abort();
  })), /cancelled/u);
});

test("rejects oversized results, excessive JSON depth, and non-JSON values safely", async () => {
  for (const data of ["图".repeat(400_000), Number.NaN, new Date(), 1n]) {
    await assert.rejects(executeWidget(materials, context, generator(async function* (request) {
      const event = eventFor(request, "completed");
      event.artifact!.messages[0].extra = data;
      yield event;
    })), /could not be generated/u);
  }
  await assert.rejects(executeWidget(materials, { ...context, questionId: "q".repeat(1024 * 1024) }, completed), /could not be generated/u);
  const artifact = artifactFor();
  let deep: Record<string, unknown> = {};
  artifact.messages[0].extra = deep;
  for (let index = 0; index < 110; index += 1) { const next = {}; deep.next = next; deep = next; }
  assert.throws(() => readWidgetArtifact(artifact), /resource limits/u);
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  assert.throws(() => readWidgetArtifact(cyclic), /resource limits/u);
});

test("reads historical base and complete renderer text/metrics/lists/charts/sources/local Tabs", () => {
  const base = artifactFor();
  base.catalog = baseCatalogManifest().catalog;
  (base.messages[0].createSurface as Record<string, unknown>).catalogId = base.catalog.id;
  assert.equal(readWidgetArtifact(base).rootComponentId, "root");
  const mislabeled = artifactFor(undefined, [{ id: "root", component: "SourcesPanel_Default" }]);
  mislabeled.catalog = baseCatalogManifest().catalog;
  (mislabeled.messages[0].createSurface as Record<string, unknown>).catalogId = mislabeled.catalog.id;
  assert.throws(() => readWidgetArtifact(mislabeled), /cannot be displayed/u);
  for (const component of ["lp.text", "lp.stat", "lp.list-row", "lp.tabs", "LPTabs_Default", "MetricStrip_MetricRow", "BenefitList_ChecklistCard", "ComparisonTable_Default", "InsightChart_LineChart", "SourcesPanel_Default", "InsightCard_Default"]) {
    assert.equal(readWidgetArtifact(createWith({ id: "root", component })).components.root.component, component);
  }
});

test("rejects incompatible protocol/catalog, malformed and nonrenderable surfaces", () => {
  const mutations = [
    (artifact: ReturnType<typeof artifactFor>) => { Object.assign(artifact.protocol, { schema_commit: "unsupported" }); },
    (artifact: ReturnType<typeof artifactFor>) => { artifact.catalog.version = "unsupported"; },
    (artifact: ReturnType<typeof artifactFor>) => { artifact.catalog.id = "https://unrelated.example/catalog"; },
    (artifact: ReturnType<typeof artifactFor>) => { artifact.surface_id = "different"; },
    (artifact: ReturnType<typeof artifactFor>) => { (artifact.messages[0].createSurface as Record<string, unknown>).components = [{}]; },
    (artifact: ReturnType<typeof artifactFor>) => { artifact.messages.push({ version: "v1.0", deleteSurface: { surfaceId: artifact.surface_id } }); },
  ];
  for (const mutate of mutations) { const artifact = artifactFor(); mutate(artifact); assert.throws(() => readWidgetArtifact(artifact)); }
  assert.throws(() => readWidgetArtifact(createWith({ id: "root", component: "Unknown_Component" })));
});

test("rejects an explicit component catalog that differs from the artifact catalog", async () => {
  const component = { id: "root", component: "SourcesPanel_Default", catalogId: baseCatalogManifest().catalog.id };
  const artifact = artifactFor(undefined, [component]);

  assert.throws(() => readWidgetArtifact(artifact), /unsupported component catalog/u);
  await assert.rejects(executeWidget(materials, context, generator(async function* (request) {
    const event = eventFor(request, "completed");
    const body = event.artifact!.messages[0].createSurface as { components: Record<string, unknown>[] };
    body.components[0]!.catalogId = baseCatalogManifest().catalog.id;
    yield event;
  })), /did not pass validation/u);

  component.catalogId = rendererCatalogId;
  assert.equal(readWidgetArtifact(artifact).components.root.component, "SourcesPanel_Default");
  delete (component as Partial<typeof component>).catalogId;
  assert.equal(readWidgetArtifact(artifact).components.root.component, "SourcesPanel_Default");
});

test("rejects input/form aliases, business actions, and callable effects", () => {
  for (const component of ["lp.input-field", "LPInputField_Default", "lp.select", "LPCheckbox_Default", "lp.choice-group", "LPSlider_Default", "lp.form", "LPForm_Default", "lp.button"]) {
    assert.throws(() => readWidgetArtifact(createWith({ id: "root", component })), /input, form, or action control/u);
  }
  for (const action of ["action", "tapAction", "itemAction", "retryAction", "shareAction", "primaryAction", "choiceAction"]) {
    assert.throws(() => readWidgetArtifact(createWith({ id: "root", component: "PageHero_ArticleHeader", [action]: { path: "/data/action" } })), /business action/u);
  }
  assert.throws(() => readWidgetArtifact(createWith({ id: "root", component: "lp.text", text: { call: "openUrl", args: { url: "https://example.com" } } })), /unsupported function/u);
  assert.throws(() => readWidgetArtifact(createWith({ id: "root", component: "lp.text", nested: { event: { name: "save" } } })), /action or unsupported function/u);
  assert.doesNotThrow(() => readWidgetArtifact(createWith({ id: "root", component: "lp.text", text: { call: "formatDuration", args: { ms: 60_000 } } })));
  const updated = artifactFor();
  updated.messages.push({ version: "v1.0", updateComponents: { surfaceId: updated.surface_id, components: [{ id: "root", component: "lp.form" }] } });
  assert.throws(() => readWidgetArtifact(updated), /input, form/u);
});

test("rejects a foreign catalog on recursive formatDuration calls", () => {
  const artifactWithCall = (catalogId: string | undefined, update: boolean) => {
    const text = {
      call: "formatDuration",
      ...(catalogId === undefined ? {} : { catalogId }),
      args: { ms: 60_000 },
    };
    const artifact = artifactFor(undefined, [{ id: "root", component: "lp.text", text: update ? "Before" : text }]);
    if (update) {
      artifact.messages.push({
        version: "v1.0",
        updateComponents: { surfaceId: artifact.surface_id, components: [{ id: "root", component: "lp.text", text }] },
      });
    }
    return artifact;
  };

  for (const update of [false, true]) {
    assert.throws(() => readWidgetArtifact(artifactWithCall(baseCatalogManifest().catalog.id, update)), /unsupported function catalog/u);
    assert.doesNotThrow(() => readWidgetArtifact(artifactWithCall(rendererCatalogId, update)));
    assert.doesNotThrow(() => readWidgetArtifact(artifactWithCall(undefined, update)));
  }
});

test("reopens saved cards that carry local calculations but stays read-only", () => {
  // A read-only viewer can evaluate the fixed pure functions: they read the delivered
  // data and format a value without reaching the network or the Host.
  const total = {
    call: "formatMoney",
    args: {
      minor: { call: "multiply", args: { left: { path: "/data/revenue" }, right: 100 } },
      currency: "CNY",
    },
  };
  assert.doesNotThrow(() => readWidgetArtifact(createWith({ id: "root", component: "lp.stat", label: "Total", value: total })));
  assert.doesNotThrow(() => readWidgetArtifact(createWith({ id: "root", component: "lp.text", text: total })));

  // A calculation may name its own function catalog; a foreign one is still refused.
  const calculationCatalogId = calculationFunctionCatalog().catalog.id;
  const withCatalog = (catalogId: string) => createWith({
    id: "root", component: "lp.stat", label: "Total",
    value: { call: "roundMinor", catalogId, args: { value: 150 } },
  });
  assert.doesNotThrow(() => readWidgetArtifact(withCatalog(calculationCatalogId)));
  assert.throws(() => readWidgetArtifact(withCatalog(baseCatalogManifest().catalog.id)), /unsupported function catalog/u);

  // Side effects and unknown functions stay refused.
  for (const call of ["openUrl", "openHostAdapter", "toggleLocalFlag", "evaluate"]) {
    assert.throws(
      () => readWidgetArtifact(createWith({ id: "root", component: "lp.text", text: { call, args: {} } })),
      /action or unsupported function/u,
      call,
    );
  }
});

const url = "http://images.example.test/picture.png";
const updatedUrl = "https://images.example.test/current.png";

test("saves and renders an image supplied only by the card artifact", async () => {
  const value = await executeWidget(materials, context, generator(async function* (request) {
    yield { ...eventFor(request, "completed"), artifact: imageArtifactFor(url, request.request_id) };
  }));
  const html = runtime.exports.render(readWidgetArtifact(value.artifact));
  assert.match(html, /<img\b/u);
  assert.ok(html.includes(url));
  assert.equal("imageUrls" in value, false);
});

test("a saved image follows data updates without changing the artifact", () => {
  const artifact = imageArtifactFor(url);
  artifact.messages.push({
    version: "v1.0",
    updateDataModel: { surfaceId: artifact.surface_id, path: "/data/image/url", value: updatedUrl },
  });
  const original = structuredClone(artifact);
  const html = runtime.exports.render(readWidgetArtifact(artifact));
  assert.match(html, /<img\b/u);
  assert.ok(html.includes(updatedUrl));
  assert.ok(!html.includes(url));
  assert.deepEqual(artifact, original);
});
