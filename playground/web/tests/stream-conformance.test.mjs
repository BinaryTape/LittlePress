import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { streamServiceWidget } from "../src/playground/flow/widget/serviceWidgetGeneration.ts";
import { streamServiceReport } from "../src/playground/flow/report/reportServiceGeneration.ts";

const CONSUMER = "studio_web";
const fixture = JSON.parse(
  await readFile(new URL("../../../server/contracts/fixtures/generation-stream-conformance.json", import.meta.url), "utf8"),
);

const readBody = (body) => ({
  surfaceId: body.messages[0].createSurface.surfaceId,
  components: Object.fromEntries(body.messages[0].createSurface.components.map((component) => [component.id, component])),
});

function chunkedResponse(record, splits = []) {
  const bytes = new TextEncoder().encode(record.body);
  const boundaries = [...splits, bytes.length].filter(
    (value, index, all) => value > 0 && value <= bytes.length && value > (all[index - 1] ?? 0),
  );
  let offset = 0;
  const body = new ReadableStream({
    start(controller) {
      for (const boundary of boundaries) {
        controller.enqueue(bytes.slice(offset, boundary));
        offset = boundary;
      }
      controller.close();
    },
  });
  return new Response(body, {
    status: record.status,
    headers: { "Content-Type": record.content_type },
  });
}

test("shared fixture: studio web streams widget_normal, widget_partial, and widget_keepalive_and_empty_fields", async () => {
  for (const name of ["widget_normal", "widget_partial", "widget_keepalive_and_empty_fields"]) {
    const entry = fixture.streams[name];
    assert.equal(CONSUMER in entry.exceptions, false);
    const seen = [];
    const splits = name === "widget_keepalive_and_empty_fields" ? [1, 6, 17, 41, 107] : [];
    const result = await streamServiceWidget(
      "https://studio.example.test",
      entry.request,
      async () => chunkedResponse(entry.stream_response, splits),
      (event) => seen.push(event),
    );
    assert.equal(result.kind, "artifact", name);
    assert.equal(result.requestId, entry.expect.request_id);
    assert.equal(result.runId, entry.expect.run_id);
    assert.equal(result.artifact.artifact_id, entry.expect.artifact_id);
    assert.deepEqual(seen.map((e) => e.event), entry.expect.event_names);
    assert.deepEqual(seen.map((e) => e.sequence), entry.expect.sequences);
    if (name === "widget_partial") {
      const streaming = seen.filter((e) => e.event === "progress" && e.stage === "streaming" && e.artifact != null);
      assert.equal(streaming.length, entry.expect.streaming_artifact_count);
    }
  }
});

test("shared fixture: studio web streams report_normal including partials and final document", async () => {
  const entry = fixture.streams.report_normal;
  assert.equal(CONSUMER in entry.exceptions, false);
  const partials = [];
  const seen = [];
  const result = await streamServiceReport(
    "https://studio.example.test",
    { request: entry.request, requestId: entry.expect.request_id },
    async () => chunkedResponse(entry.stream_response),
    readBody,
    (partial) => partials.push(partial),
    undefined,
    (event) => seen.push(event),
  );
  assert.equal(result.kind, "report");
  assert.equal(result.requestId, entry.expect.request_id);
  assert.equal(result.runId, entry.expect.run_id);
  assert.equal(result.document.report_id, entry.expect.report_id);
  assert.equal(result.document.title, entry.expect.report_title);
  assert.ok(result.answer);
  assert.ok(partials.length >= 1, "partial_ui=true stream should deliver at least one partial report");
  assert.deepEqual(seen.map((e) => e.event), entry.expect.event_names);
});

test("shared fixture: studio web handles terminal cancelled events for widget and report", async () => {
  const wEntry = fixture.streams.widget_cancelled;
  assert.equal(typeof wEntry.exceptions[CONSUMER], "string");
  const wResult = await streamServiceWidget(
    "https://studio.example.test",
    wEntry.request,
    async () => chunkedResponse(wEntry.stream_response),
    () => {},
  );
  assert.deepEqual(wResult, {
    kind: "failed",
    failure: { kind: "cancelled", detail: wEntry.expect.detail },
  });

  const rEntry = fixture.streams.report_cancelled;
  assert.equal(typeof rEntry.exceptions[CONSUMER], "string");
  const rResult = await streamServiceReport(
    "https://studio.example.test",
    { request: rEntry.request, requestId: rEntry.expect.request_id },
    async () => chunkedResponse(rEntry.stream_response),
    readBody,
    () => {},
  );
  assert.deepEqual(rResult, {
    kind: "failed",
    failure: { kind: "cancelled", detail: rEntry.expect.detail },
  });
});

test("shared fixture: studio web reports stream_ended on truncated resume streams and records exceptions", async () => {
  const wEntry = fixture.streams.widget_resume_last_event_id;
  assert.equal(typeof wEntry.exceptions[CONSUMER], "string");
  const wResult = await streamServiceWidget(
    "https://studio.example.test",
    wEntry.request,
    async () => chunkedResponse(wEntry.first_attempt_response),
    () => {},
  );
  assert.deepEqual(wResult, { kind: "failed", failure: { kind: "stream_ended" } });

  const rEntry = fixture.streams.report_resume_last_event_id;
  assert.equal(typeof rEntry.exceptions[CONSUMER], "string");
  const rResult = await streamServiceReport(
    "https://studio.example.test",
    { request: rEntry.request, requestId: rEntry.expect.request_id },
    async () => chunkedResponse(rEntry.first_attempt_response),
    readBody,
    () => {},
  );
  assert.deepEqual(rResult, { kind: "failed", failure: { kind: "stream_ended" } });

  assert.equal(typeof fixture.streams.widget_idempotency_replay.exceptions[CONSUMER], "string");
});

test("shared fixture: studio web parses HTTP 401, 409, 422, 501 refusals", async () => {
  for (const name of [
    "unauthorized_401",
    "idempotency_conflict_409",
    "missing_material_422",
    "engine_not_configured_501",
  ]) {
    const entry = fixture.http_errors[name];
    assert.equal(CONSUMER in entry.exceptions, false, name);
    const result = await streamServiceWidget(
      "https://studio.example.test",
      entry.request,
      async () => chunkedResponse(entry.response),
      () => {},
    );
    assert.equal(result.kind, "failed", name);
    assert.equal(result.failure.kind, "http", name);
    assert.equal(result.failure.status, entry.expect.status, name);
    assert.ok(result.failure.error, `${name}: expected parsed GenerationError`);
    assert.equal(result.failure.error.code, entry.expect.error_code, name);
    assert.equal(result.failure.error.retryable, entry.expect.retryable, name);
    assert.equal(result.failure.error.details?.[0]?.code, entry.expect.detail_code, name);
    assert.equal(result.failure.error.details?.[0]?.path, entry.expect.detail_path, name);
  }
});
