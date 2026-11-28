import assert from "node:assert/strict";
import test from "node:test";

import {
  CloudGenerator,
  CloudHttpError,
  CloudProtocolError,
  DEFAULT_GENERATION_PATH,
  type FetchTransport,
} from "../src/cloud.js";
import { DEFAULT_MODELS_PATH, type ModelCatalog } from "../src/index.js";
import { artifact, collect, completed, request, started } from "./helpers.js";

function sseResponse(events: unknown[], splits: number[] = []): Response {
  const bytes = new TextEncoder().encode(
    events.map((event, index) => `: heartbeat\r\nid: ${index}\r\ndata: ${JSON.stringify(event)}\r\n\r\n`).join(""),
  );
  const boundaries = [...splits, bytes.length].filter((value, index, all) => value > 0 && value <= bytes.length && value > (all[index - 1] ?? 0));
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
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
}

function operationResponse(): Response {
  return Response.json({
    run_id: "run_dsh_001",
    request_id: "req_dsh_001",
    status: "accepted",
    event_url: "/v1/widget-generations/run_dsh_001/events",
    status_url: "/v1/widget-generations/run_dsh_001",
  }, { status: 202 });
}

function interruptedSseResponse(event: unknown): Response {
  const bytes = new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
  let sent = false;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!sent) {
          sent = true;
          controller.enqueue(bytes);
          return;
        }
        controller.error(new TypeError("stream reset"));
      },
    }),
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );
}

function stagedTransport(stream: () => Response): FetchTransport {
  return async (url, init) => {
    if (init.method === "POST" && url.endsWith(DEFAULT_GENERATION_PATH)) return operationResponse();
    if (init.method === "GET" && url.endsWith("/events")) return stream();
    if (init.method === "POST" && url.endsWith("/cancel")) return Response.json({ status: "cancelled" });
    return new Response("not found", { status: 404 });
  };
}

test("CloudGenerator sends the versioned request and parses chunked SSE", async () => {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const transport: FetchTransport = async (url, init) => {
    requests.push({ url, init });
    if (init.method === "POST") return operationResponse();
    return sseResponse([started(), completed()], [1, 7, 31, 79]);
  };
  const signal = new AbortController().signal;
  const generator = new CloudGenerator({
    baseUrl: "https://cloud.example.test/",
    apiToken: "test-token",
    fetch: transport,
    headers: { "Idempotency-Key": "forged", "X-Partner-Tenant": "tenant_001" },
  });

  const events = await collect(generator.generate(request(), signal));

  assert.deepEqual(events.map((event) => event.event), ["started", "completed"]);
  assert.equal(requests.length, 2);
  assert.equal(requests[0]?.url, `https://cloud.example.test${DEFAULT_GENERATION_PATH}`);
  assert.equal(requests[0]?.init.method, "POST");
  assert.equal(requests[0]?.init.signal, signal);
  const createHeaders = new Headers(requests[0]?.init.headers);
  assert.equal(createHeaders.get("accept"), "application/json");
  assert.equal(createHeaders.get("authorization"), "Bearer test-token");
  assert.equal(createHeaders.get("idempotency-key"), "req_dsh_001");
  assert.equal(createHeaders.get("x-littlepress-contract-version"), "1.0");
  assert.equal(createHeaders.get("x-partner-tenant"), "tenant_001");
  assert.deepEqual(JSON.parse(String(requests[0]?.init.body)), request());
  assert.equal(requests[1]?.url, "https://cloud.example.test/v1/widget-generations/run_dsh_001/events");
  assert.equal(requests[1]?.init.method, "GET");
  assert.equal(new Headers(requests[1]?.init.headers).get("accept"), "text/event-stream");
});

test("CloudGenerator lists models with authentication, cancellation, and open response fields", async () => {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const payload = {
    models: [{
      id: "lmstudio/team/model-v1",
      provider: "lmstudio",
      model: "team/model-v1",
      later_field: true,
    }],
    defaults: {
      widget: "lmstudio/team/model-v1",
      report: "lmstudio/team/model-v1",
      later_field: true,
    },
    later_field: true,
  };
  const generator = new CloudGenerator({
    baseUrl: "https://cloud.example.test/",
    apiToken: "server-token",
    headers: { "X-Partner-Tenant": "tenant_001" },
    fetch: async (url, init) => {
      requests.push({ url, init });
      return Response.json(payload);
    },
  });
  const signal = new AbortController().signal;

  const catalog: ModelCatalog = await generator.listModels(signal);

  assert.deepEqual(catalog, {
    models: [{ id: "lmstudio/team/model-v1", provider: "lmstudio", model: "team/model-v1" }],
    defaults: { widget: "lmstudio/team/model-v1", report: "lmstudio/team/model-v1" },
  });
  assert.equal(requests[0]?.url, `https://cloud.example.test${DEFAULT_MODELS_PATH}`);
  assert.equal(requests[0]?.init.method, "GET");
  assert.equal(requests[0]?.init.signal, signal);
  const headers = new Headers(requests[0]?.init.headers);
  assert.equal(headers.get("accept"), "application/json");
  assert.equal(headers.get("authorization"), "Bearer server-token");
  assert.equal(headers.get("x-littlepress-contract-version"), "1.0");
  assert.equal(headers.get("x-partner-tenant"), "tenant_001");
});

test("CloudGenerator accepts an empty model catalog", async () => {
  const generator = new CloudGenerator({
    baseUrl: "https://cloud.example.test",
    fetch: async () => Response.json({ models: [], defaults: { widget: null, report: null } }),
  });

  assert.deepEqual(await generator.listModels(), {
    models: [], defaults: { widget: null, report: null },
  });
});

test("CloudGenerator rejects malformed model catalogs", async (t) => {
  for (const [name, payload] of [
    ["top level", []],
    ["models", { models: {}, defaults: { widget: null, report: null } }],
    ["model", { models: [{ id: 1, provider: "gemini", model: "flash" }], defaults: { widget: null, report: null } }],
    ["defaults", { models: [], defaults: { widget: null } }],
  ] as const) {
    await t.test(name, async () => {
      const generator = new CloudGenerator({
        baseUrl: "https://cloud.example.test",
        fetch: async () => Response.json(payload),
      });
      await assert.rejects(generator.listModels(), CloudProtocolError);
    });
  }
});

test("CloudGenerator keeps model-list HTTP errors", async () => {
  const generator = new CloudGenerator({
    baseUrl: "https://cloud.example.test",
    fetch: async () => refusal(401, "Bearer project credential missing or unknown."),
  });

  await assert.rejects(
    generator.listModels(),
    (error) => error instanceof CloudHttpError && error.status === 401,
  );
});

test("CloudGenerator rejects out-of-order and truncated streams", async () => {
  const outOfOrder = new CloudGenerator({
    baseUrl: "https://cloud.example.test",
    fetch: stagedTransport(() => sseResponse([started(2), started(2)])),
  });
  await assert.rejects(collect(outOfOrder.generate(request())), /sequence must strictly increase/u);

  // With reconnection switched off, a truncated stream is a protocol error, as before.
  const truncated = new CloudGenerator({
    baseUrl: "https://cloud.example.test",
    fetch: stagedTransport(() => sseResponse([started()])),
    maxReconnects: 0,
  });
  await assert.rejects(collect(truncated.generate(request())), /before a terminal event/u);
});

test("CloudGenerator resumes a truncated stream with Last-Event-ID", async () => {
  // Cloud Run caps a request's lifetime and replaces instances; clients must reconnect.
  // The server replays everything after Last-Event-ID, so the resume must pick up exactly
  // where the first stream stopped: no repeat, no gap, no cancel.
  const first = started();
  const rest = completed();
  const gets: Array<{ url: string; init: RequestInit }> = [];
  let calls = 0;
  const transport: FetchTransport = async (url, init) => {
    if (init.method === "POST" && url.endsWith(DEFAULT_GENERATION_PATH)) return operationResponse();
    if (init.method === "GET" && url.endsWith("/events")) {
      gets.push({ url, init });
      calls += 1;
      return calls === 1 ? sseResponse([first]) : sseResponse([rest]);
    }
    if (init.method === "POST" && url.endsWith("/cancel")) throw new Error("a resumed run must not be cancelled");
    return new Response("not found", { status: 404 });
  };
  const generator = new CloudGenerator({ baseUrl: "https://cloud.example.test", fetch: transport });

  const events = await collect(generator.generate(request()));

  assert.deepEqual(events.map((event) => event.event), ["started", "completed"]);
  assert.deepEqual(events.map((event) => event.sequence), [first.sequence, rest.sequence]);
  assert.equal(gets.length, 2, "one stream, one resume");
  assert.equal(new Headers(gets[0]?.init.headers).get("last-event-id"), null);
  assert.equal(new Headers(gets[1]?.init.headers).get("last-event-id"), String(first.sequence));
});

test("CloudGenerator resumes after a midstream transport error", async () => {
  const first = started();
  const interrupted = interruptedSseResponse(first);
  const gets: Array<{ url: string; init: RequestInit }> = [];
  const transport: FetchTransport = async (url, init) => {
    if (init.method === "POST" && url.endsWith(DEFAULT_GENERATION_PATH)) return operationResponse();
    if (init.method === "GET" && url.endsWith("/events")) {
      gets.push({ url, init });
      return gets.length === 1 ? interrupted : sseResponse([completed()]);
    }
    if (init.method === "POST" && url.endsWith("/cancel")) throw new Error("completed run must not be cancelled");
    return new Response("not found", { status: 404 });
  };
  const generator = new CloudGenerator({ baseUrl: "https://cloud.example.test", fetch: transport });

  const events = await collect(generator.generate(request()));

  assert.deepEqual(events.map((event) => event.event), ["started", "completed"]);
  assert.equal(gets.length, 2);
  assert.equal(new Headers(gets[1]?.init.headers).get("last-event-id"), String(first.sequence));
  assert.equal(interrupted.body?.locked, false);
});

test("CloudGenerator retries an event stream connect error", async () => {
  const gets: RequestInit[] = [];
  const transport: FetchTransport = async (url, init) => {
    if (init.method === "POST" && url.endsWith(DEFAULT_GENERATION_PATH)) return operationResponse();
    if (init.method === "GET" && url.endsWith("/events")) {
      gets.push(init);
      if (gets.length === 1) throw new TypeError("fetch failed");
      return sseResponse([started(), completed()]);
    }
    if (init.method === "POST" && url.endsWith("/cancel")) throw new Error("completed run must not be cancelled");
    return new Response("not found", { status: 404 });
  };
  const generator = new CloudGenerator({ baseUrl: "https://cloud.example.test", fetch: transport });

  const events = await collect(generator.generate(request()));

  assert.deepEqual(events.map((event) => event.event), ["started", "completed"]);
  assert.equal(gets.length, 2);
  assert.equal(new Headers(gets[0]?.headers).get("last-event-id"), null);
  assert.equal(new Headers(gets[1]?.headers).get("last-event-id"), null);
});

test("CloudGenerator gives up after the reconnect budget", async () => {
  let cancelled = false;
  let calls = 0;
  const transport: FetchTransport = async (url, init) => {
    if (init.method === "POST" && url.endsWith(DEFAULT_GENERATION_PATH)) return operationResponse();
    if (init.method === "GET" && url.endsWith("/events")) {
      calls += 1;
      return calls === 1 ? sseResponse([started()]) : sseResponse([]);
    }
    if (init.method === "POST" && url.endsWith("/cancel")) {
      cancelled = true;
      return Response.json({ status: "cancelled" });
    }
    return new Response("not found", { status: 404 });
  };
  const generator = new CloudGenerator({ baseUrl: "https://cloud.example.test", fetch: transport, maxReconnects: 2 });
  await assert.rejects(collect(generator.generate(request())), /reconnecting 2 time/u);
  assert.equal(calls, 3);
  assert.equal(cancelled, true);
});

test("CloudGenerator cancels after transport reconnect exhaustion", async () => {
  let gets = 0;
  let cancelled = false;
  const transport: FetchTransport = async (url, init) => {
    if (init.method === "POST" && url.endsWith(DEFAULT_GENERATION_PATH)) return operationResponse();
    if (init.method === "GET" && url.endsWith("/events")) {
      gets += 1;
      throw new TypeError("fetch failed");
    }
    if (init.method === "POST" && url.endsWith("/cancel")) {
      cancelled = true;
      return Response.json({ status: "cancelled" });
    }
    return new Response("not found", { status: 404 });
  };
  const generator = new CloudGenerator({ baseUrl: "https://cloud.example.test", fetch: transport, maxReconnects: 1 });

  await assert.rejects(collect(generator.generate(request())), /transport failed.*reconnecting 1 time/u);
  assert.equal(gets, 2);
  assert.equal(cancelled, true);
});

test("CloudGenerator validates response media type and event correlation", async () => {
  const wrongMedia = new CloudGenerator({
    baseUrl: "https://cloud.example.test",
    fetch: stagedTransport(() => new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } })),
  });
  await assert.rejects(collect(wrongMedia.generate(request())), CloudProtocolError);

  const mismatched = { ...started(), request_id: "req_other_001" };
  const wrongRequest = new CloudGenerator({
    baseUrl: "https://cloud.example.test",
    fetch: stagedTransport(() => sseResponse([mismatched])),
  });
  await assert.rejects(collect(wrongRequest.generate(request())), /request_id does not match/u);
});

function refusal(status: number, message: string): Response {
  return Response.json({ error: { code: "validation", message, retryable: false } }, { status });
}

test("CloudHttpError carries the sentence Cloud wrote", async () => {
  // A Cloud refusal is `{"error": {...}}`; the host sees `error.message` and the status.
  const generator = new CloudGenerator({
    baseUrl: "https://cloud.example.test",
    fetch: async () => refusal(409, "Idempotency-Key was already used."),
  });
  await assert.rejects(
    collect(generator.generate(request())),
    (error) =>
      error instanceof CloudHttpError
      && error.status === 409
      && error.message === "Cloud generation request failed with HTTP 409: Idempotency-Key was already used.",
  );
});

test("CloudHttpError keeps what a program branches on", async () => {
  // Code, retryable, the wait and details survive, so a host can decide what to do.
  const generator = new CloudGenerator({
    baseUrl: "https://cloud.example.test",
    fetch: async () => Response.json({
      error: {
        code: "quota",
        message: "Too many generations are running.",
        retryable: true,
        retry_after_ms: 47_570_000,
        details: [{ code: "concurrency_limit", path: "", message: "Too many generations are running." }],
      },
    }, { status: 429, headers: { "Retry-After": "47570" } }),
  });
  await assert.rejects(collect(generator.generate(request())), (error) => {
    assert.ok(error instanceof CloudHttpError);
    assert.equal(error.status, 429);
    assert.equal(error.error?.retry_after_ms, 47_570_000);
    assert.equal(error.error?.code, "quota");
    assert.equal(error.error?.retryable, true);
    assert.deepEqual(error.error?.details?.map((detail) => detail.code), ["concurrency_limit"]);
    return true;
  });
});

test("CloudHttpError shows a message that does not match the contract", async () => {
  // The sentence is still shown; only a full GenerationError is handed to a program.
  const generator = new CloudGenerator({
    baseUrl: "https://cloud.example.test",
    fetch: async () => Response.json({ error: { message: "Try again later." } }, { status: 500 }),
  });
  await assert.rejects(collect(generator.generate(request())), (error) =>
    error instanceof CloudHttpError
    && error.error === undefined
    && error.message === "Cloud generation request failed with HTTP 500: Try again later.",
  );
});

test("CloudHttpError reads all details before parsing, including a chunked body", async () => {
  const message = "错误🧪".repeat(160);
  const bytes = new TextEncoder().encode(JSON.stringify({
    error: {
      code: "validation", message, retryable: false, retry_after_ms: null,
      details: Array.from({ length: 32 }, (_, index) => ({
        code: "unknown_field", path: `/unexpected_field_${index}`, message: "This field is not allowed.",
      })),
    },
  }));
  assert.ok(bytes.length > 2048);
  for (const chunkSize of [512, bytes.length]) {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let index = 0; index < bytes.length; index += chunkSize) {
          controller.enqueue(bytes.slice(index, index + chunkSize));
        }
        controller.close();
      },
    });
    const response = new Response(body, { status: 422 });
    const generator = new CloudGenerator({
      baseUrl: "https://cloud.example.test", fetch: async () => response,
    });
    await assert.rejects(collect(generator.generate(request())), (error) =>
      error instanceof CloudHttpError && error.status === 422
      && error.message === `Cloud generation request failed with HTTP 422: ${message}`,
    );
    assert.equal(body.locked, false);
  }
});

test("CloudHttpError stops reading and closes an oversized body", async () => {
  const bytes = new TextEncoder().encode(JSON.stringify({
    error: { message: "Do not display this." }, padding: "x".repeat(300_000),
  }));
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) { controller.enqueue(bytes); },
    cancel() { cancelled = true; },
  });
  const generator = new CloudGenerator({
    baseUrl: "https://cloud.example.test", fetch: async () => new Response(body, { status: 502 }),
  });
  await assert.rejects(collect(generator.generate(request())), (error) =>
    error instanceof CloudHttpError
    && error.message === "Cloud generation request failed with HTTP 502.",
  );
  assert.equal(cancelled, true);
  assert.equal(body.locked, false);
});

test("CloudHttpError reports only the status when the body is not a refusal", async () => {
  // A proxy's HTML page is not a sentence Cloud wrote, so none of it is repeated.
  const generator = new CloudGenerator({
    baseUrl: "https://cloud.example.test",
    fetch: async () => new Response("<html>502 Bad Gateway</html>", { status: 502, headers: { "Content-Type": "text/html" } }),
  });
  await assert.rejects(
    collect(generator.generate(request())),
    (error) =>
      error instanceof CloudHttpError
      && error.status === 502
      && error.message === "Cloud generation request failed with HTTP 502.",
  );
});

test("CloudGenerator does not retry HTTP, protocol, or user abort errors", async () => {
  for (const scenario of ["http", "protocol", "abort"] as const) {
    let gets = 0;
    let cancelled = false;
    const controller = new AbortController();
    const transport: FetchTransport = async (url, init) => {
      if (init.method === "POST" && url.endsWith(DEFAULT_GENERATION_PATH)) return operationResponse();
      if (init.method === "GET" && url.endsWith("/events")) {
        gets += 1;
        if (scenario === "http") return refusal(400, "Last-Event-ID is not an integer.");
        if (scenario === "protocol") return sseResponse([started(2), started(2)]);
        controller.abort(new DOMException("cancelled", "AbortError"));
        throw controller.signal.reason;
      }
      if (init.method === "POST" && url.endsWith("/cancel")) {
        cancelled = true;
        return Response.json({ status: "cancelled" });
      }
      return new Response("not found", { status: 404 });
    };
    const generator = new CloudGenerator({ baseUrl: "https://cloud.example.test", fetch: transport });

    if (scenario === "http") {
      await assert.rejects(
        collect(generator.generate(request(), controller.signal)),
        (error) =>
          error instanceof CloudHttpError
          && error.status === 400
          && error.message === "Cloud event stream failed with HTTP 400: Last-Event-ID is not an integer.",
      );
    } else if (scenario === "protocol") {
      await assert.rejects(collect(generator.generate(request(), controller.signal)), /sequence must strictly increase/u);
    } else {
      await assert.rejects(
        collect(generator.generate(request(), controller.signal)),
        (error) => error instanceof DOMException && error.name === "AbortError",
      );
    }
    assert.equal(gets, 1, scenario);
    assert.equal(cancelled, true, scenario);
  }
});

test("CloudGenerator bounds a stuck remote cancellation and preserves the caller abort", async (t) => {
  const caller = new AbortController();
  const reason = new DOMException("caller stopped", "AbortError");
  let cancelSignal: AbortSignal | undefined;
  let cleared = false;
  t.mock.method(globalThis, "setTimeout", (callback: () => void, delay: number) => {
    assert.equal(delay, 1_000);
    queueMicrotask(callback);
    return 1;
  });
  t.mock.method(globalThis, "clearTimeout", (timer: ReturnType<typeof setTimeout>) => {
    assert.equal(timer, 1);
    cleared = true;
  });
  const transport: FetchTransport = async (url, init) => {
    if (init.method === "POST" && url.endsWith(DEFAULT_GENERATION_PATH)) return operationResponse();
    if (init.method === "GET" && url.endsWith("/events")) {
      caller.abort(reason);
      throw reason;
    }
    if (init.method === "POST" && url.endsWith("/cancel")) {
      cancelSignal = init.signal ?? undefined;
      return new Promise<Response>((resolve) => {
        cancelSignal?.addEventListener("abort", () => resolve(Response.json({ status: "cancelled" })), { once: true });
      });
    }
    return new Response("not found", { status: 404 });
  };

  await assert.rejects(
    collect(new CloudGenerator({ baseUrl: "https://cloud.example.test", fetch: transport }).generate(request(), caller.signal)),
    (error) => error === reason,
  );
  assert.equal(cancelSignal?.aborted, true);
  assert.equal(cleared, true);
});

test("CloudGenerator reconnects after a temporary event stream error instead of cancelling", async () => {
  // A 5xx on the event stream says nothing about the run, which is still going.
  for (const outage of [
    () => Response.json({
      error: { code: "internal", message: "An internal service error occurred.", retryable: true, retry_after_ms: 1000 },
    }, { status: 500 }),
    () => new Response("<html>502 Bad Gateway</html>", { status: 502, headers: { "Content-Type": "text/html" } }),
  ]) {
    let gets = 0;
    let cancelled = false;
    const transport: FetchTransport = async (url, init) => {
      if (init.method === "POST" && url.endsWith(DEFAULT_GENERATION_PATH)) return operationResponse();
      if (init.method === "GET" && url.endsWith("/events")) {
        gets += 1;
        return gets === 1 ? outage() : sseResponse([started(), completed()]);
      }
      if (init.method === "POST" && url.endsWith("/cancel")) {
        cancelled = true;
        return Response.json({ status: "cancelled" });
      }
      return new Response("not found", { status: 404 });
    };
    const generator = new CloudGenerator({ baseUrl: "https://cloud.example.test", fetch: transport });

    const events = await collect(generator.generate(request()));

    assert.deepEqual(events.map((event) => event.event), ["started", "completed"]);
    assert.equal(gets, 2);
    assert.equal(cancelled, false);
  }
});

test("CloudGenerator waits for Cloud's retry delay without shortening its backoff", async (t) => {
  const delays: number[] = [];
  t.mock.method(globalThis, "setTimeout", (callback: () => void, delay: number) => {
    delays.push(delay);
    queueMicrotask(callback);
    return 0;
  });
  for (const retryAfterMs of [60_000, 100, 0, null, undefined]) {
    let gets = 0;
    const transport: FetchTransport = async (url, init) => {
      if (init.method === "POST") return operationResponse();
      gets += 1;
      return gets === 1
        ? Response.json({ error: { code: "quota", message: "Wait before retrying.", retryable: true, retry_after_ms: retryAfterMs } }, { status: 429 })
        : sseResponse([started(), completed()]);
    };
    await collect(new CloudGenerator({ baseUrl: "https://cloud.example.test", fetch: transport }).generate(request()));
    assert.equal(gets, 2);
  }
  assert.deepEqual(delays, [60_000, 250, 250, 250, 250]);
});

test("CloudGenerator can cancel while waiting for Cloud's retry delay", async (t) => {
  const controller = new AbortController();
  let enteredWait!: () => void;
  const waiting = new Promise<void>((resolve) => { enteredWait = resolve; });
  let cleared = false;
  t.mock.method(globalThis, "setTimeout", (_callback: () => void, delay: number) => {
    assert.equal(delay, 60_000);
    enteredWait();
    return 1;
  });
  t.mock.method(globalThis, "clearTimeout", () => { cleared = true; });
  let gets = 0;
  let cancelled = false;
  const transport: FetchTransport = async (url, init) => {
    if (url.endsWith("/cancel")) {
      cancelled = true;
      return Response.json({ status: "cancelled" });
    }
    if (init.method === "POST") return operationResponse();
    gets += 1;
    return Response.json({ error: { code: "quota", message: "Wait before retrying.", retryable: true, retry_after_ms: 60_000 } }, { status: 429 });
  };
  const output = collect(new CloudGenerator({ baseUrl: "https://cloud.example.test", fetch: transport }).generate(request(), controller.signal));
  await waiting;
  const reason = new DOMException("cancelled while waiting", "AbortError");
  controller.abort(reason);
  await assert.rejects(output, (error) => error === reason);
  assert.equal(gets, 1);
  assert.equal(cancelled, true);
  assert.equal(cleared, true);
});

test("CloudGenerator gives up on a lasting event stream error after the reconnect budget", async () => {
  let gets = 0;
  let cancelled = false;
  const transport: FetchTransport = async (url, init) => {
    if (init.method === "POST" && url.endsWith(DEFAULT_GENERATION_PATH)) return operationResponse();
    if (init.method === "GET" && url.endsWith("/events")) {
      gets += 1;
      return Response.json({
        error: { code: "internal", message: "Unavailable.", retryable: true, retry_after_ms: 1000 },
      }, { status: 503 });
    }
    if (init.method === "POST" && url.endsWith("/cancel")) {
      cancelled = true;
      return Response.json({ status: "cancelled" });
    }
    return new Response("not found", { status: 404 });
  };
  const generator = new CloudGenerator({ baseUrl: "https://cloud.example.test", fetch: transport, maxReconnects: 1 });

  await assert.rejects(collect(generator.generate(request())), (error) =>
    error instanceof CloudProtocolError
    && /retryable HTTP error/u.test(error.message)
    && error.cause instanceof CloudHttpError
    && error.cause.status === 503,
  );
  assert.equal(gets, 2);
  assert.equal(cancelled, true);
});

test("closing a Cloud generation iterator cancels the response body", async () => {
  let cancelled = false;
  const bytes = new TextEncoder().encode(`data: ${JSON.stringify(started())}\n\n`);
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
      },
      cancel() {
        cancelled = true;
      },
    }),
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );
  const generator = new CloudGenerator({
    baseUrl: "https://cloud.example.test",
    fetch: stagedTransport(() => response),
  });
  const iterator = generator.generate(request())[Symbol.asyncIterator]();

  assert.equal((await iterator.next()).value?.event, "started");
  await iterator.return?.();

  assert.equal(cancelled, true);
});

test("CloudGenerator asks for partial UI only when configured", async () => {
  const requests: string[] = [];
  const transport: FetchTransport = async (url, init) => {
    requests.push(url);
    if (init.method === "POST") return operationResponse();
    return sseResponse([started(), completed()]);
  };
  const sections = new CloudGenerator({ baseUrl: "https://cloud.example.test", fetch: transport, partialUi: true });
  await collect(sections.generate(request()));
  assert.equal(requests[0], `https://cloud.example.test${DEFAULT_GENERATION_PATH}?partial_ui=true`);
  const plain = new CloudGenerator({ baseUrl: "https://cloud.example.test", fetch: transport });
  await collect(plain.generate(request()));
  assert.equal(requests[2], `https://cloud.example.test${DEFAULT_GENERATION_PATH}`);
});

test("CloudGenerator asks for the offline engine only when configured", async () => {
  const requests: string[] = [];
  const transport: FetchTransport = async (url, init) => {
    requests.push(url);
    if (init.method === "POST") return operationResponse();
    return sseResponse([started(), completed()]);
  };
  const offline = new CloudGenerator({
    baseUrl: "https://cloud.example.test",
    fetch: transport,
    partialUi: true,
    engine: "offline",
  });
  await collect(offline.generate(request()));
  assert.equal(
    requests[0],
    `https://cloud.example.test${DEFAULT_GENERATION_PATH}?partial_ui=true&engine=offline`,
  );
});

test("CloudGenerator rejects an invalid reconnect budget", () => {
  assert.throws(
    () => new CloudGenerator({ baseUrl: "https://cloud.example.test", maxReconnects: -1 }),
    /non-negative integer/u,
  );
});

test("CloudGenerator keeps working when the server adds fields", async () => {
  // The contract only adds fields within a version; a field this client was built
  // without must be ignored, not treated as a protocol error.
  const newer = { ...completed(), answer_preview: "not in this client's schema" } as Record<string, unknown>;
  newer.artifact = { ...completed().artifact, checks: { warnings: [] } };
  const generator = new CloudGenerator({
    baseUrl: "https://cloud.example.test/",
    apiToken: "test-token",
    fetch: async (_url, init) => (init.method === "POST" ? operationResponse() : sseResponse([started(), newer])),
  });

  const events = await collect(generator.generate(request()));

  assert.deepEqual(events.map((event) => event.event), ["started", "completed"]);
  assert.ok(events[1]?.artifact);
});

test("Cloud refresh sends arbitrary raw JSON and returns the latest full artifact for reattachment", async () => {
  const outbound: Array<{ url: string; init: RequestInit }> = [];
  const latest = { ...completed().artifact!, revision: 2 };
  const data = [{ tool: "availability", result: { items: [{ id: "slot_2015", title: "20:15" }] } }];
  const client = new CloudGenerator({
    baseUrl: "https://cloud.example.test", apiToken: "server-token", engine: "offline", partialUi: true,
    fetch: async (url, init) => {
      outbound.push({ url, init });
      return init.method === "POST"
        ? Response.json({ run_id: "run_dsh_001", request_id: "req_dsh_001", surface_id: latest.surface_id, revision: 2 })
        : Response.json({ run_id: "run_dsh_001", request_id: "req_dsh_001", artifact: latest });
    },
  });
  const recovered = await client.updateData(request(), "run_dsh_001", data);
  assert.deepEqual(recovered, latest);
  assert.equal(outbound[0]?.url, "https://cloud.example.test/v1/widget-generations/run_dsh_001/data-updates");
  assert.deepEqual(JSON.parse(String(outbound[0]?.init.body)), { data });
  assert.equal(outbound[1]?.url, "https://cloud.example.test/v1/widget-generations/run_dsh_001");
  assert.equal((outbound[0]?.init.headers as Record<string, string>).Authorization, "Bearer server-token");
});

test("Cloud recovery after a lost refresh reply queries without repeating the write", async () => {
  let writes = 0;
  let reads = 0;
  const latest = { ...completed().artifact!, revision: 3 };
  const client = new CloudGenerator({ baseUrl: "https://cloud.example.test", fetch: async (_url, init) => {
    if (init.method === "POST") { writes += 1; throw new TypeError("reply lost after commit"); }
    reads += 1;
    return Response.json({ run_id: "run_dsh_001", request_id: "req_dsh_001", artifact: latest });
  } });
  await assert.rejects(client.updateData(request(), "run_dsh_001", false), TypeError);
  const recovered = await client.getArtifact(request(), "run_dsh_001");
  assert.equal(recovered.revision, 3);
  assert.equal(writes, 1);
  assert.equal(reads, 1);
});

for (const failure of ["run", "request", "artifact", "stale"] as const) {
  test(`Cloud refresh rejects ${failure} correlation or a stale recovered artifact`, async () => {
    const latest = { ...completed().artifact!, revision: failure === "stale" ? 0 : 2 };
    const client = new CloudGenerator({ baseUrl: "https://cloud.example.test", fetch: async (_url, init) => {
      if (init.method === "POST") return Response.json({ run_id: "run_dsh_001", request_id: "req_dsh_001", surface_id: latest.surface_id, revision: 2 });
      return Response.json({
        run_id: failure === "run" ? "run.other" : "run_dsh_001",
        request_id: failure === "request" ? "request.other" : "req_dsh_001",
        artifact: failure === "artifact" ? { ...latest, request_id: "request.other" } : latest,
      });
    } });
    await assert.rejects(client.updateData(request(), "run_dsh_001", 0), CloudProtocolError);
  });
}

test("Cloud permits an empty collection refresh but still rejects empty initial generation", async () => {
  const sent: RequestInit[] = [];
  const latest = { ...completed().artifact!, revision: 1 };
  const client = new CloudGenerator({ baseUrl: "https://cloud.example.test", fetch: async (_url, init) => {
    sent.push(init);
    return init.method === "POST"
      ? Response.json({ run_id: latest.run_id, request_id: latest.request_id, surface_id: latest.surface_id, revision: 1 })
      : Response.json({ run_id: latest.run_id, request_id: latest.request_id, artifact: latest });
  } });
  const original = { ...request(), data: [{ id: "a", title: "Alpha" }] };
  assert.throws(() => client.generate({ ...original, data: [] }), CloudProtocolError);
  assert.equal(sent.length, 0, "missing material is rejected before initial generation");
  const recovered = await client.updateData(original, latest.run_id, []);
  assert.equal(recovered.revision, 1);
  assert.deepEqual(JSON.parse(String(sent[0]?.body)), { data: [] });
});

test("Cloud empty-refresh support retains JSON types and complete input budgets", async () => {
  let calls = 0;
  const client = new CloudGenerator({ baseUrl: "https://cloud.example.test", fetch: async () => {
    calls += 1;
    throw new Error("invalid refresh must not be sent");
  } });
  let deep: unknown = 1;
  for (let index = 0; index < 200; index += 1) deep = [deep];
  for (const data of [NaN, undefined, deep, "x".repeat(1024 * 1024)]) {
    await assert.rejects(client.updateData(request(), "run_dsh_001", data), CloudProtocolError);
  }
  assert.equal(calls, 0);
});


// A late subscriber may get only `completed`, as on PostgreSQL: no `started` or `surface`
// before it, and a sequence that does not start at 0. That event holds the full result, and
// the client neither waits for a `surface` nor asks again.
test("CloudGenerator recovers a delayed async subscription from completed only", async () => {
  const late = completed(7);
  const methods: string[] = [];
  const recorded = (stream: () => Response): FetchTransport => {
    const staged = stagedTransport(stream);
    return async (url, init) => {
      methods.push(String(init.method));
      return staged(url, init);
    };
  };
  const generator = new CloudGenerator({ baseUrl: "https://cloud.example.test", fetch: recorded(() => sseResponse([late])) });
  const events = await collect(generator.generate(request()));
  assert.deepEqual(events.map((event) => event.event), ["completed"]);
  assert.deepEqual(events[0].artifact, artifact());
  assert.deepEqual(methods, ["POST", "GET"], "no resume, no cancel");

  // The server keeps the stream open after `completed`: the result still arrives at once.
  methods.length = 0;
  const heldOpen = () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`id: 7\ndata: ${JSON.stringify(late)}\n\n`));
        },
      }),
      { status: 200, headers: { "Content-Type": "text/event-stream" } },
    );
  const held = new CloudGenerator({ baseUrl: "https://cloud.example.test", fetch: recorded(heldOpen) });
  const iterator = held.generate(request())[Symbol.asyncIterator]();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("waited for more than completed")), 5000);
  });
  try {
    const first = await Promise.race([iterator.next(), timeout]);
    assert.equal(first.done, false);
    assert.equal(first.value.event, "completed");
    assert.deepEqual(first.value.artifact, artifact());
  } finally {
    clearTimeout(timer);
    await iterator.return?.(undefined);
  }
  assert.deepEqual(methods, ["POST", "GET"], "a completed run is kept");
});
