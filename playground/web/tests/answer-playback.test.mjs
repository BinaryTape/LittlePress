import test from "node:test";
import assert from "node:assert/strict";
import { createSurfaceStream } from "@littlepress/renderer-web";
import {
  answerGuidePath,
  answerStreamPath,
  extractSnapshotScripts,
  fetchAuthoringGuide,
  playAnswer,
  settleStoppedAegisBlocks,
} from "../src/playground/answer/answerPlayback.ts";
import { answerSamples } from "../src/playground/answer/answerSamples.ts";

// The Playground service plays the Host: one snapshot, then updates, then `done`. The page
// applies each to a renderer stream exactly as an app would.
const pin = { version: "v1.0", schema: "agent_to_renderer", schema_commit: "05437cb7283a5f6e09eec4c4cd627d3f88072e48", media_type: "application/a2ui+json" };
const catalog = "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json";
const block = (text) => ({ id: "b1", component: "LPRichText_Default", role: "body", content: [{ text }] });
const snapshot = {
  contract_version: "1.0", artifact_id: "answer.1", request_id: "a.r1", run_id: "compile.1", surface_id: "a", revision: 1,
  protocol: pin, catalog: { id: catalog, version: "1.0.0" },
  messages: [{ version: "v1.0", createSurface: { surfaceId: "a", catalogId: catalog,
    components: [{ id: "root", component: "LPStack_Default", children: ["b1"] }, block("Step")],
    dataModel: { runtimeState: { answerState: "streaming" } } } }],
};
const update = (base, revision, messages) => ({ contract_version: "1.0", surface_id: "a", base_revision: base, revision, messages });
const sse = (...events) => new Response(events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join(""), {
  status: 200, headers: { "Content-Type": "text/event-stream" },
});
const t = (english) => english;

test("a played answer lands in the stream as one snapshot and its updates", async () => {
  const stream = createSurfaceStream();
  const seen = [];
  let request;
  const outcome = await playAnswer({ answer: "Step one", locale: "en" }, stream, (counts) => seen.push(counts), t,
    new AbortController().signal, async (url, init) => {
      request = { url, body: JSON.parse(init.body) };
      return sse(
        ["snapshot", snapshot],
        ["update", update(1, 2, [{ version: "v1.0", updateComponents: { surfaceId: "a", components: [block("Step one")] } }])],
        // A gap the page cannot apply: counted, and the surface keeps revision 2.
        ["update", update(3, 4, [{ version: "v1.0", updateComponents: { surfaceId: "a", components: [block("x")] } }])],
        ["update", update(2, 3, [{ version: "v1.0", updateDataModel: { surfaceId: "a", path: "/runtimeState/answerState", value: "done" } }])],
        ["done", { revision: 3 }],
      );
    });
  assert.equal(request.url, answerStreamPath);
  assert.deepEqual(request.body, { answer: "Step one", locale: "en" });
  assert.deepEqual(outcome, { kind: "done", revision: 3 });
  assert.deepEqual(seen.at(-1), { snapshots: 1, updates: 2, ignored: 0, refused: ["base_mismatch"], revision: 3 });
  assert.equal(stream.getState().components.b1.content[0].text, "Step one");
  assert.equal(stream.getState().dataModel.runtimeState.answerState, "done");
});

test("an LP-MDX play forwards format, actions, and data and captures snapshot scripts", async () => {
  const stream = createSurfaceStream();
  const capturedScripts = [];
  let request;
  const scriptSnapshot = {
    ...snapshot,
    revision: 2,
    artifact_id: "answer.2",
    scripts: [
      {
        asset_key: "script-1.js",
        media_type: "text/javascript",
        size_bytes: 12,
        sha256: "0".repeat(64),
        content_base64: "ZnVuY3Rpb24gQXBwKCkge30=",
      },
    ],
  };
  const payload = {
    answer: "<title>Loan</title>",
    locale: "en-US",
    format: "lp-mdx",
    data: { schedule: [{ year: "Y1", payment: 1800 }] },
    actions: [
      {
        name: "playground.confirm",
        risk: "low",
        loading_behavior: "component",
        invokes_model: false,
        payload_schema: { type: "object", additionalProperties: false, properties: {} },
      },
    ],
  };
  const outcome = await playAnswer(
    payload,
    stream,
    () => {},
    t,
    new AbortController().signal,
    async (url, init) => {
      request = { url, body: JSON.parse(init.body) };
      return sse(["snapshot", snapshot], ["snapshot", scriptSnapshot], ["done", { revision: 2 }]);
    },
    (scripts) => capturedScripts.push(scripts),
  );
  assert.equal(request.url, answerStreamPath);
  assert.deepEqual(request.body, payload);
  assert.deepEqual(outcome, { kind: "done", revision: 2 });
  assert.deepEqual(capturedScripts, [{ "script-1.js": "ZnVuY3Rpb24gQXBwKCkge30=" }]);
  assert.deepEqual(extractSnapshotScripts(scriptSnapshot), { "script-1.js": "ZnVuY3Rpb24gQXBwKCkge30=" });
});

test("fetchAuthoringGuide loads the guide and surfaces service errors cleanly", async () => {
  let requestedUrl = "";
  const ok = await fetchAuthoringGuide(
    t,
    new AbortController().signal,
    async (url) => {
      requestedUrl = String(url);
      return new Response(JSON.stringify({ format: "lp-mdx", guide: "# Guide\n", sha256: "abc123" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  );
  assert.equal(requestedUrl, answerGuidePath);
  assert.deepEqual(ok, { kind: "ok", format: "lp-mdx", guide: "# Guide\n", sha256: "abc123" });

  const failed = await fetchAuthoringGuide(
    t,
    new AbortController().signal,
    async () =>
      new Response(JSON.stringify({ error: { code: "upstream", message: "Service unavailable", retryable: true } }), {
        status: 502,
        headers: { "Content-Type": "application/json" },
      }),
  );
  assert.deepEqual(failed, { kind: "failed", message: "Service unavailable" });

  const unreachable = await fetchAuthoringGuide(t, new AbortController().signal, async () => {
    throw new TypeError("Failed to fetch");
  });
  assert.equal(unreachable.kind, "failed");
});

test("mortgage LP-MDX sample chart data matches each language's loan parameters", () => {
  const sample = answerSamples.find((entry) => entry.id === "loan-interactive");
  assert.ok(sample?.data);
  assert.deepEqual(sample.data.en.schedule, [
    { year: "Y1", equalPayment: 21.6, equalPrincipal: 27.7 },
    { year: "Y10", equalPayment: 21.6, equalPrincipal: 22.3 },
    { year: "Y20", equalPayment: 21.6, equalPrincipal: 16.3 },
    { year: "Y30", equalPayment: 21.6, equalPrincipal: 10.3 },
  ]);
  assert.deepEqual(sample.data.zh.schedule, [
    { year: "第 1 年", equalPayment: 51.2, equalPrincipal: 63.9 },
    { year: "第 10 年", equalPayment: 51.2, equalPrincipal: 54.6 },
    { year: "第 20 年", equalPayment: 51.2, equalPrincipal: 44.2 },
    { year: "第 30 年", equalPayment: 51.2, equalPrincipal: 33.9 },
  ]);
});

test("stopping mid-stream settles Aegis blocks to fallback without unlocking answerState", () => {
  const stream = createSurfaceStream();
  stream.snapshot({
    ...snapshot,
    messages: [
      {
        version: "v1.0",
        createSurface: {
          surfaceId: "a",
          catalogId: catalog,
          components: [
            { id: "root", component: "LPStack_Default", children: ["b1", "aegis1"] },
            block("Streaming…"),
            {
              id: "aegis1",
              component: "LPAegisBlock_Default",
              fallback: { text: "Calculator unavailable while stopped." },
              artifact: {
                schema_version: "1.0",
                artifact_id: "calc-1",
                fallback: { text: "Fallback from artifact." },
              },
            },
          ],
          dataModel: { runtimeState: { answerState: "streaming" } },
        },
      },
    ],
  });
  assert.equal(settleStoppedAegisBlocks(stream), true);
  const state = stream.getState();
  assert.equal(state.dataModel.runtimeState.answerState, "streaming");
  assert.equal(state.components.aegis1.component, "LPRichText_Default");
  assert.equal(state.components.aegis1.content[0].text, "Calculator unavailable while stopped.");
  // Second call is a no-op once settled.
  assert.equal(settleStoppedAegisBlocks(stream), false);
});

test("a refusal or a cut-off stream ends the play with one sentence", async () => {
  const failed = await playAnswer({ answer: "x", locale: "en-US" }, createSurfaceStream(), () => {}, t, new AbortController().signal,
    async () => sse(["error", { message: "The answer exceeds 200 KiB." }]));
  assert.deepEqual(failed, { kind: "failed", message: "The answer exceeds 200 KiB." });
  const cut = await playAnswer({ answer: "x", locale: "en-US" }, createSurfaceStream(), () => {}, t, new AbortController().signal,
    async () => sse(["snapshot", snapshot]));
  assert.equal(cut.kind, "failed");
  const unreachable = await playAnswer({ answer: "x", locale: "en-US" }, createSurfaceStream(), () => {}, t, new AbortController().signal,
    async () => { throw new TypeError("Failed to fetch"); });
  assert.equal(unreachable.kind, "failed");
  const erroredStream = await playAnswer({ answer: "x", locale: "en-US" }, createSurfaceStream(), () => {}, t, new AbortController().signal,
    async () => {
      const encoder = new TextEncoder();
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(`event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`));
          controller.error(new TypeError("network reset"));
        },
      });
      return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    });
  assert.equal(erroredStream.kind, "failed");
  assert.match(erroredStream.message, /ended before the answer was done/);
});
