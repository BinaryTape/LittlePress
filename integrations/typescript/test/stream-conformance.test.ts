import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { GenerateRequest } from "@littlepress/ui-foundation-contracts";

import {
  CloudGenerator,
  CloudHttpError,
  type FetchTransport,
} from "../src/cloud.js";
import { collect } from "./helpers.js";

type RecordedHttp = {
  status: number;
  content_type: string;
  body: string;
};

type StreamFixture = {
  consumers: string[];
  streams: Record<string, {
    product: "widget" | "report";
    request: Record<string, unknown>;
    idempotency_key?: string;
    create_response?: RecordedHttp;
    first_create_response?: RecordedHttp;
    replay_create_response?: RecordedHttp;
    cancel_response?: RecordedHttp;
    stream_response?: RecordedHttp;
    first_attempt_response?: RecordedHttp;
    resume_header?: Record<string, string>;
    resume_response?: RecordedHttp;
    expect: Record<string, unknown>;
    exceptions: Record<string, string>;
  }>;
  http_errors: Record<string, {
    request: Record<string, unknown>;
    response: RecordedHttp;
    expect: {
      status: number;
      error_code: string;
      retryable: boolean;
      detail_code: string;
      detail_path: string;
    };
    exceptions: Record<string, string>;
  }>;
};

const CONSUMER = "typescript_sdk";
const fixtureUrl = new URL("../../../server/contracts/fixtures/generation-stream-conformance.json", import.meta.url);
const fixture = JSON.parse(readFileSync(fixtureUrl, "utf8")) as StreamFixture;

function chunkedResponse(record: RecordedHttp, splits: number[] = []): Response {
  const bytes = new TextEncoder().encode(record.body);
  const boundaries = [...splits, bytes.length].filter(
    (value, index, all) => value > 0 && value <= bytes.length && value > (all[index - 1] ?? 0),
  );
  let offset = 0;
  const body = new ReadableStream<Uint8Array>({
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

test("shared fixture: widget_normal, widget_partial, and widget_keepalive_and_empty_fields", async () => {
  for (const name of ["widget_normal", "widget_partial", "widget_keepalive_and_empty_fields"] as const) {
    const entry = fixture.streams[name]!;
    assert.equal(CONSUMER in entry.exceptions, false, `${name} should not be excepted`);
    const splits = name === "widget_keepalive_and_empty_fields" ? [1, 5, 17, 43, 109] : [];
    const partialUi = name === "widget_partial";
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const transport: FetchTransport = async (url, init) => {
      requests.push({ url, init });
      if (init.method === "POST") return chunkedResponse(entry.create_response!);
      return chunkedResponse(entry.stream_response!, splits);
    };

    const generator = new CloudGenerator({
      baseUrl: "https://cloud.example.test",
      apiToken: "test-token",
      fetch: transport,
      partialUi,
      maxReconnects: 0,
    });
    const events = await collect(generator.generate(entry.request as unknown as GenerateRequest));

    assert.deepEqual(events.map((e) => e.event), entry.expect.event_names);
    assert.deepEqual(events.map((e) => e.sequence), entry.expect.sequences);
    assert.equal(events.at(-1)?.request_id, entry.expect.request_id);
    assert.equal(events.at(-1)?.run_id, entry.expect.run_id);
    assert.equal(events.at(-1)?.artifact?.artifact_id, entry.expect.artifact_id);
    const createHeaders = requests[0]?.init.headers as Record<string, string>;
    assert.equal(createHeaders["Idempotency-Key"], entry.expect.request_id);
    assert.equal(createHeaders.Prefer, "respond-async");
    if (partialUi) {
      assert.ok(requests[0]?.url.includes("partial_ui=true"));
      const streaming = events.filter((e) => e.event === "progress" && e.stage === "streaming" && e.artifact != null);
      assert.equal(streaming.length, entry.expect.streaming_artifact_count);
    }
  }
});

test("shared fixture: report cases are explicitly marked as typescript_sdk exceptions", () => {
  for (const [name, entry] of Object.entries(fixture.streams)) {
    if (entry.product === "report") {
      assert.equal(typeof entry.exceptions[CONSUMER], "string", `${name} must declare a ${CONSUMER} exception`);
      assert.ok(entry.exceptions[CONSUMER]!.length > 0);
    }
  }
});

test("shared fixture: widget_resume_last_event_id reconnects with Last-Event-ID", async () => {
  const entry = fixture.streams.widget_resume_last_event_id!;
  assert.equal(CONSUMER in entry.exceptions, false);
  let eventCalls = 0;
  const eventHeaders: Array<Record<string, string>> = [];
  const transport: FetchTransport = async (_url, init) => {
    if (init.method === "POST") return chunkedResponse(entry.create_response!);
    eventCalls += 1;
    eventHeaders.push({ ...(init.headers as Record<string, string>) });
    if (eventCalls === 1) return chunkedResponse(entry.first_attempt_response!);
    return chunkedResponse(entry.resume_response!);
  };

  const generator = new CloudGenerator({
    baseUrl: "https://cloud.example.test",
    apiToken: "test-token",
    fetch: transport,
    maxReconnects: 2,
  });
  const events = await collect(generator.generate(entry.request as unknown as GenerateRequest));

  assert.equal(eventCalls, 2);
  assert.equal("Last-Event-ID" in (eventHeaders[0] ?? {}), false);
  assert.equal(eventHeaders[1]?.["Last-Event-ID"], entry.resume_header?.["Last-Event-ID"]);
  assert.deepEqual(events.map((e) => e.event), entry.expect.event_names);
  assert.deepEqual(events.map((e) => e.sequence), entry.expect.sequences);
});

test("shared fixture: widget_cancelled handles terminal event and early-exit POST /cancel", async () => {
  const entry = fixture.streams.widget_cancelled!;
  assert.equal(CONSUMER in entry.exceptions, false);

  // 1. Server-emitted cancelled terminal event
  const requests: Array<{ url: string; method?: string }> = [];
  const terminalGenerator = new CloudGenerator({
    baseUrl: "https://cloud.example.test",
    apiToken: "test-token",
    fetch: async (url, init) => {
      requests.push({ url, method: init.method });
      if (init.method === "POST") return chunkedResponse(entry.create_response!);
      return chunkedResponse(entry.stream_response!);
    },
  });
  const events = await collect(terminalGenerator.generate(entry.request as unknown as GenerateRequest));
  assert.deepEqual(events.map((e) => e.event), entry.expect.event_names);
  assert.equal(events.at(-1)?.detail, entry.expect.detail);
  assert.equal(requests.length, 2);

  // 2. Early stop posts /cancel
  const cancelUrls: string[] = [];
  const cancelGenerator = new CloudGenerator({
    baseUrl: "https://cloud.example.test",
    apiToken: "test-token",
    fetch: async (url, init) => {
      if (init.method === "POST" && url.endsWith("/cancel")) {
        cancelUrls.push(url);
        return chunkedResponse(entry.cancel_response!);
      }
      if (init.method === "POST") return chunkedResponse(entry.create_response!);
      return chunkedResponse(entry.stream_response!);
    },
  });
  let seen = "";
  for await (const event of cancelGenerator.generate(entry.request as unknown as GenerateRequest)) {
    seen = event.event;
    break;
  }
  assert.equal(seen, "started");
  assert.equal(cancelUrls.length, 1);
  assert.ok(cancelUrls[0]!.endsWith(`/v1/widget-generations/${String(entry.expect.run_id)}/cancel`));
});

test("shared fixture: widget_idempotency_replay sends identical Idempotency-Key and follows replayed run_id", async () => {
  const entry = fixture.streams.widget_idempotency_replay!;
  assert.equal(typeof entry.exceptions[CONSUMER], "string");
  const keys: string[] = [];
  let posts = 0;
  const transport: FetchTransport = async (_url, init) => {
    if (init.method === "POST") {
      posts += 1;
      keys.push((init.headers as Record<string, string>)["Idempotency-Key"] ?? "");
      return chunkedResponse(posts === 1 ? entry.first_create_response! : entry.replay_create_response!);
    }
    return chunkedResponse(entry.stream_response!);
  };
  const generator = new CloudGenerator({
    baseUrl: "https://cloud.example.test",
    apiToken: "test-token",
    fetch: transport,
    maxReconnects: 0,
  });

  const first = await collect(generator.generate(entry.request as unknown as GenerateRequest));
  const second = await collect(generator.generate(entry.request as unknown as GenerateRequest));
  assert.deepEqual(keys, [entry.idempotency_key, entry.idempotency_key]);
  assert.equal(first.at(-1)?.run_id, entry.expect.run_id);
  assert.equal(second.at(-1)?.run_id, entry.expect.run_id);
});

test("shared fixture: HTTP errors 401, 409, 422, 501 preserve status and error contract", async () => {
  const validWidgetRequest = fixture.streams.widget_normal!.request as unknown as GenerateRequest;
  for (const name of [
    "unauthorized_401",
    "idempotency_conflict_409",
    "missing_material_422",
    "engine_not_configured_501",
  ] as const) {
    const entry = fixture.http_errors[name]!;
    if (name === "missing_material_422") {
      assert.equal(typeof entry.exceptions[CONSUMER], "string");
    } else {
      assert.equal(CONSUMER in entry.exceptions, false);
    }
    let calls = 0;
    const generator = new CloudGenerator({
      baseUrl: "https://cloud.example.test",
      apiToken: "test-token",
      fetch: async () => {
        calls += 1;
        return chunkedResponse(entry.response);
      },
      maxReconnects: 2,
    });
    const outbound = name === "missing_material_422"
      ? validWidgetRequest
      : (entry.request as unknown as GenerateRequest);

    await assert.rejects(
      () => collect(generator.generate(outbound)),
      (err: unknown) => {
        assert.ok(err instanceof CloudHttpError, `${name}: expected CloudHttpError`);
        assert.equal(err.status, entry.expect.status);
        assert.ok(err.error, `${name}: expected parsed GenerationError`);
        assert.equal(err.error.code, entry.expect.error_code);
        assert.equal(err.error.retryable, entry.expect.retryable);
        assert.equal(err.error.details?.[0]?.code, entry.expect.detail_code);
        assert.equal(err.error.details?.[0]?.path, entry.expect.detail_path);
        return true;
      },
    );
    assert.equal(calls, 1, `${name}: non-retryable HTTP refusal must not retry`);
  }
});
