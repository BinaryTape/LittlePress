import assert from "node:assert/strict";
import { executeOne } from "./dsh.fixtures.js";
import { NativeToolExecutor } from "@deepseek-ai/dsh-tool-executor-native";
import test from "node:test";
import { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import { createAssistantMessage, createToolResultMessage, createUserMessage, ToolCallId, type UserMessage } from "@deepseek-ai/dsh-llm";
import { Session, SessionId } from "@deepseek-ai/dsh-session";
import SessionProjections from "@deepseek-ai/dsh-session-projection";
import SystemPrompt from "@deepseek-ai/dsh-system-prompt";
import Tools, { defineTool } from "@deepseek-ai/dsh-tools";
import { createWidgetTool } from "../src/tool.js";
import { configuredGenerator } from "../src/server.js";
import type { Generator, GenerateRequest } from "@littlepress/ui-foundation-contracts";
import { CloudGenerator } from "@littlepress/harness-integrations/cloud";
import { eventFor } from "./widget.fixtures.js";

const generator: Generator = { async *generate(request) { yield eventFor(request, "completed"); } };
import { installPresentation, toolMaterials } from "../src/presentation.js";
import { PRESENTATION_SOURCE } from "../src/presentation-contract.js";

async function fixture(hasLookup: boolean, activeGenerator: Generator | undefined = generator, registerTool = false) {
  const ctx = new Context();
  new SystemPrompt(ctx, {});
  new Tools(ctx); ctx.tools.setExecutor(new NativeToolExecutor(ctx));
  new SessionProjections(ctx);
  const session = Session.create(SessionId(`test-${hasLookup ? "weather" : "greeting"}`));
  const sent: UserMessage[] = [];
  const inbox = { nextTurn: [] as UserMessage[], nextStep: [] as UserMessage[] };
  const agent = {
    ctx, session, inbox,
    steer(message: UserMessage) {
      sent.push(message);
      session.append("user/message", message, { surfaceOp: "append" });
    },
  } as unknown as Agent;
  const prepared = await installPresentation(ctx, agent);
  if (registerTool) ctx.tools.register(createWidgetTool(activeGenerator, (_agent, questionId) => prepared(questionId)));
  session.append("turn/start", { turn: 1 });
  session.append("user/message", createUserMessage({ source: { kind: "user" }, content: [{ type: "text", text: hasLookup ? "What is the weather in Seattle today?" : "Hello" }] }), { surfaceOp: "append" });
  if (hasLookup) {
    const callId = ToolCallId("weather-lookup");
    session.append("tool/call", { turn: 1, step: 1, callId, name: "web_search", arguments: "{}" });
    session.append("tool/result", {
      turn: 1, step: 1,
      message: createToolResultMessage({ callId, isError: false, content: [{ type: "text", text: "Mock weather: Seattle is sunny, 25C." }] }),
    }, { surfaceOp: "append" });
  }
  session.append("assistant/message", {
    turn: 1, step: 1, stream: [],
    message: createAssistantMessage({ source: { provider: "test", model: "test" }, content: [{ type: "text", text: hasLookup ? "Mock weather: Seattle is sunny, 25C." : "Hello!" }] }),
  }, { surfaceOp: "append" });
  return { ctx, agent, session, sent, prepared, inbox };
}

test("API failure leaves the completed answer and session unchanged without a presentation step", async () => {
  let requests = 0;
  const { ctx, agent, session, sent } = await fixture(true, { async *generate() { requests++; throw new Error("API unavailable"); } }, true);
  const before = session.snapshotEvents();
  try {
    const payload = { agent, turn: 1, signal: new AbortController().signal };
    await ctx.serial("agent/turn-stopping", payload);
    await ctx.serial("agent/turn-stopping", payload);
    assert.equal(requests, 1);
    assert.equal(sent.length, 0);
    assert.deepEqual(session.snapshotEvents(), before);
  } finally { await ctx.fiber.dispose(); }
});

test("a skipped automatic card logs the reason without request materials", async () => {
  const { ctx, agent } = await fixture(true, { async *generate() { throw new Error("What is the weather in Seattle today? secret-token"); } }, true);
  const records: string[] = [];
  ctx.logger.exporter({ export: (message) => { if (message.name === "littlepress") records.push(`${message.type} ${message.args.join(" ")}`); } });
  try {
    await ctx.serial("agent/turn-stopping", { agent, turn: 1, signal: new AbortController().signal });
    assert.equal(records.length, 1);
    assert.match(records[0]!, /^info automatic card skipped/u);
    assert.match(records[0]!, /could not be generated/u);
    assert.doesNotMatch(records[0]!, /Seattle|sunny|secret-token/u);
  } finally { await ctx.fiber.dispose(); }
});

test("host tool policy denial prevents the automatic API request", async () => {
  let requests = 0;
  const api: Generator = { async *generate(request) { requests++; yield eventFor(request, "completed"); } };
  const { ctx, agent, sent } = await fixture(true, api, true);
  ctx.tools.guard((exec) => exec.name === "littlepress_widget" ? "Host denies LittlePress" : undefined);
  try {
    await ctx.serial("agent/turn-stopping", { agent, turn: 1, signal: new AbortController().signal });
    assert.equal(requests, 0);
    assert.equal(sent.length, 0);
  } finally { await ctx.fiber.dispose(); }
});

test("a user question already queued for the next turn prevents prefetch", async () => {
  let requests = 0;
  const api: Generator = { async *generate(request) { requests++; yield eventFor(request, "completed"); } };
  const { ctx, agent, sent, inbox } = await fixture(true, api, true);
  inbox.nextTurn.push(createUserMessage({ source: { kind: "user" }, content: [{ type: "text", text: "What about Denver?" }] }));
  try {
    await ctx.serial("agent/turn-stopping", { agent, turn: 1, signal: new AbortController().signal });
    assert.equal(requests, 0);
    assert.equal(sent.length, 0);
  } finally { await ctx.fiber.dispose(); }
});

test("successful prefetch is saved by the native tool without another API request", async () => {
  let requests = 0;
  const api: Generator = { async *generate(request) { requests++; yield eventFor(request, "completed"); } };
  const { ctx, agent, sent } = await fixture(true, api, true);
  try {
    await ctx.serial("agent/turn-stopping", { agent, turn: 1, signal: new AbortController().signal });
    assert.equal(sent.length, 1);
    const result = await executeOne(ctx, { agent, callId: ToolCallId("save-prepared"), name: "littlepress_widget", arguments: {}, signal: new AbortController().signal });
    assert.equal(result.isError, false);
    assert.ok(result.meta);
    assert.equal(requests, 1);
  } finally { await ctx.fiber.dispose(); }
});

test("automatic generation uses the saved DSH language and falls back to English when unavailable", async () => {
  for (const [preference, expected] of [["en", "en"], ["zh", "zh"], ["zh-CN", "zh-CN"], ["auto", "en"], [undefined, "en"], ["invalid!", "en"]] as const) {
    let locale: string | undefined;
    const api: Generator = { async *generate(request) { locale = request.locale; yield eventFor(request, "completed"); } };
    const { ctx, agent } = await fixture(true, api, true);
    ctx.provide("settings", { describe: () => [{ ns: "locale", value: { preference } }] } as unknown as Context["settings"]);
    try {
      await ctx.serial("agent/turn-stopping", { agent, turn: 1, signal: new AbortController().signal });
      assert.equal(locale, expected);
    } finally { await ctx.fiber.dispose(); }
  }
});

test("manual littlepress_widget follows explicit locale, then Host locale, then English", async () => {
  for (const [explicitLocale, hostLocale, expected] of [
    ["ja", () => "zh-CN", "ja"],
    [undefined, () => "zh-CN", "zh-CN"],
    [undefined, () => "zh", "zh"],
    [undefined, undefined, "en"],
  ] as const) {
    let observed: string | undefined;
    const api: Generator = { async *generate(request) { observed = request.locale; yield eventFor(request, "completed"); } };
    const { ctx, agent } = await fixture(true);
    ctx.tools.register(createWidgetTool(api, undefined, hostLocale));
    try {
      const result = await executeOne(ctx, {
        agent,
        callId: ToolCallId(`manual-locale-${expected}`),
        name: "littlepress_widget",
        arguments: explicitLocale ? { locale: explicitLocale } : {},
        signal: new AbortController().signal,
      });
      assert.equal(result.isError, false);
      assert.equal(observed, expected);
    } finally { await ctx.fiber.dispose(); }
  }
});

test("a newer question cancels prefetch without presenting the old card", async () => {
  let started!: () => void;
  const ready = new Promise<void>((resolve) => { started = resolve; });
  let observed: AbortSignal | undefined;
  let release!: () => void;
  const finished = new Promise<void>((resolve) => { release = resolve; });
  const api: Generator = { async *generate(_request, signal) {
    observed = signal;
    started();
    await finished;
  } };
  const { ctx, agent, session, sent } = await fixture(true, api, true);
  try {
    const stopping = ctx.serial("agent/turn-stopping", { agent, turn: 1, signal: new AbortController().signal });
    await ready;
    const message = createUserMessage({ source: { kind: "user" }, content: [{ type: "text", text: "What about Denver?" }] });
    session.append("agent/inbox/spliced", { target: "next-step", start: 0, inserted: [message] });
    ctx.emit("agent/inbox/inserted", { agent, message });
    const aborted = observed?.aborted;
    release();
    await stopping;
    assert.equal(aborted, true);
    assert.equal(sent.length, 0);
  } finally { await ctx.fiber.dispose(); }
});

test("a normal weather question starts one attributed presentation phase without asking for UI", async () => {
  const { ctx, agent, session, sent } = await fixture(true, generator, true);
  try {
    const payload = { agent, turn: 1, signal: new AbortController().signal };
    await ctx.serial("agent/turn-stopping", { ...payload, agent: { ...agent } as Agent });
    assert.equal(sent.length, 0, "another Agent's completion must not steer this Agent");
    await ctx.serial("agent/turn-stopping", payload);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].source.kind, PRESENTATION_SOURCE);
    assert.ok(JSON.stringify(sent[0].content).includes("Call littlepress_widget once"));
    assert.doesNotMatch(JSON.stringify(sent[0].content), /ui-surface|operation=guide|25C/u, "the model is not asked to author or rewrite original materials");
    await ctx.serial("agent/turn-stopping", payload);
    assert.equal(sent.length, 1, "the presentation phase must not trigger itself again");
    const restored = Session.create(SessionId("restored-presentation"), session.snapshotEvents());
    assert.ok(restored.seq > session.seq, "ordinary known events can restore with the lifecycle marker");
  } finally {
    await ctx.fiber.dispose();
  }
});

test("presentation blocks business tools, bounds API generation, and releases the guard for a new user message", async () => {
  const { ctx, agent, session } = await fixture(true, generator, true);
  let writes = 0;
  ctx.tools.register(defineTool({
    name: "test_business_write", description: "A test-only business operation.", parameters: {},
    output: { schema: { type: "null" }, render: () => [] },
    async execute() { writes += 1; return null; },
  }));
  const signal = new AbortController().signal;
  try {
    await ctx.serial("agent/turn-stopping", { agent, turn: 1, signal });
    const denied = await executeOne(ctx, { callId: ToolCallId("business-denied"), name: "test_business_write", arguments: {}, signal });
    assert.equal(denied.isError, true);
    assert.equal(writes, 0);
    const attempts = await Promise.all([1, 2, 3].map((attempt) => executeOne(ctx, {
      agent, callId: ToolCallId(`render-${attempt}`), name: "littlepress_widget", signal,
      arguments: {},
    })));
    assert.equal(attempts[0].isError, false);
    assert.ok(attempts.slice(1).every((result) => result.isError));
    assert.match(JSON.stringify(attempts[1]), /one API generation call/);
    assert.match(JSON.stringify(attempts[2]), /one API generation call/);
    assert.doesNotMatch(JSON.stringify(attempts[0]), /one API generation call/);
    session.append("user/message", createUserMessage({ source: { kind: "user" }, content: [{ type: "text", text: "A new business task" }] }), { surfaceOp: "append" });
    const allowed = await executeOne(ctx, { callId: ToolCallId("business-allowed"), name: "test_business_write", arguments: {}, signal });
    assert.equal(allowed.isError, false);
    assert.equal(writes, 1);
  } finally {
    await ctx.fiber.dispose();
  }
});

test("replacing result text retains widget metadata through native result storage and replay", async () => {
  const { ctx, agent, session } = await fixture(false);
  ctx.tools.register(createWidgetTool(generator));
  const callId = ToolCallId("metadata-preservation");
  const args = {};
  const execution = { callId, name: "littlepress_widget", arguments: args, agent, signal: new AbortController().signal };
  try {
    const original = await executeOne(ctx, execution);
    assert.equal(original.isError, false);
    assert.ok(original.meta);
    ctx.on("tools/post-execute", async () => ({ kind: "accept", content: [{ type: "text", text: "Result text replaced." }] }));
    const replaced = await executeOne(ctx, execution);
    assert.equal(replaced.isError, false);
    assert.deepEqual(replaced.content, [{ type: "text", text: "Result text replaced." }]);
    assert.deepEqual(replaced.meta, original.meta);
    session.append("tool/call", { turn: 1, step: 1, callId, name: execution.name, arguments: JSON.stringify(args) });
    session.append("tool/result", {
      turn: 1, step: 1,
      message: createToolResultMessage({ callId, isError: false, content: replaced.content }),
      meta: replaced.meta,
    }, { surfaceOp: "append" });
    const restored = Session.create(SessionId("restored-replaced-result"), session.snapshotEvents());
    const saved = restored.snapshotEvents().find((event) => event.type === "tool/result");
    assert.ok(saved && saved.type === "tool/result");
    assert.deepEqual(saved.data.meta, original.meta);
    assert.deepEqual(saved.data.message.content, replaced.content);
  } finally {
    await ctx.fiber.dispose();
  }
});

test("native tool submits original turn materials over the existing API client", async () => {
  const { ctx, agent, session } = await fixture(true);
  let submitted: GenerateRequest | undefined;
  const api = new CloudGenerator({
    baseUrl: "https://api.example.invalid", apiToken: "synthetic-host-token",
    fetch: async (url, init) => {
      assert.equal(new Headers(init.headers).get("authorization"), "Bearer synthetic-host-token");
      if (init.method === "POST" && url.endsWith("/v1/widget-generations")) {
        submitted = JSON.parse(String(init.body));
        return Response.json({ request_id: submitted!.request_id, run_id: "run.widget", event_url: "/events", status_url: "/status" }, { status: 202 });
      }
      assert.equal(url, "https://api.example.invalid/events");
      return new Response(`data: ${JSON.stringify(eventFor(submitted!, "completed"))}\n\n`, { headers: { "Content-Type": "text/event-stream" } });
    },
  });
  ctx.tools.register(createWidgetTool(api));
  try {
    const result = await executeOne(ctx, { agent, callId: ToolCallId("api-original"), name: "littlepress_widget", arguments: { locale: "en" }, signal: new AbortController().signal });
    assert.equal(result.isError, false);
    assert.equal(submitted!.question, "What is the weather in Seattle today?");
    assert.equal(submitted!.answer, "Mock weather: Seattle is sunny, 25C.");
    assert.equal(submitted!.locale, "en");
    assert.deepEqual(submitted!.data, { web_search: { result: "Mock weather: Seattle is sunny, 25C." } });
    assert.deepEqual(submitted!.actions, { allowed: [], required: [] });
    assert.doesNotMatch(JSON.stringify(result), /synthetic-host-token|ui-surface|guide/u);
    assert.ok(result.meta);
    assert.equal(session.snapshotEvents().filter((event) => event.type === "tool/result").length, 1, "the adapter does not fabricate tool events");
  } finally { await ctx.fiber.dispose(); }
});

test("new questions abort an in-flight API request and discard its result", async () => {
  const { ctx, agent, session } = await fixture(true);
  let started!: () => void;
  const ready = new Promise<void>((resolve) => { started = resolve; });
  let observedSignal: AbortSignal | undefined;
  const api: Generator = { async *generate(_request, signal) {
    observedSignal = signal;
    started();
    await new Promise<void>((_resolve, reject) => signal!.addEventListener("abort", () => reject(signal!.reason), { once: true }));
  } };
  ctx.tools.register(createWidgetTool(api));
  try {
    const pending = executeOne(ctx, { agent, callId: ToolCallId("cancel-new-question"), name: "littlepress_widget", arguments: {}, signal: new AbortController().signal });
    await ready;
    session.append("user/message", createUserMessage({ source: { kind: "user" }, content: [{ type: "text", text: "What about Denver?" }] }), { surfaceOp: "append" });
    ctx.emit("session/event", session, session.snapshotEvents().at(-1)!);
    const result = await pending;
    assert.equal(observedSignal?.aborted, true);
    assert.equal(result.isError, true);
    assert.equal(result.meta, undefined);
  } finally { await ctx.fiber.dispose(); }
});

test("JSON tool results become bindable data while integers outside JavaScript's safe numeric range keep their exact text", async () => {
  const { ctx, agent, session } = await fixture(true);
  const text = '\n  {\n    "invoice_id":9007199254740993,"amount":"1280.00"\n  }\n';
  const question = "\n  Read the original invoice.\n";
  const answer = "\n  The amount is 1280.00.\n";
  session.append("user/message", createUserMessage({ source: { kind: "user" }, content: [{ type: "text", text: question }] }), { surfaceOp: "append" });
  const callId = ToolCallId("invoice-lookup");
  session.append("tool/call", { turn: 1, step: 2, callId, name: "invoice_lookup", arguments: "{}" });
  session.append("tool/result", { turn: 1, step: 2, message: createToolResultMessage({ callId, isError: false, content: [{ type: "text", text }] }) }, { surfaceOp: "append" });
  session.append("assistant/message", {
    turn: 1, step: 2, stream: [],
    message: createAssistantMessage({ source: { provider: "test", model: "test" }, content: [{ type: "text", text: answer }] }),
  }, { surfaceOp: "append" });
  const api: Generator = { async *generate(request) {
    assert.equal(request.question, question);
    assert.equal(request.answer, answer);
    const data = request.data as Record<string, { result: unknown }>;
    assert.deepEqual(data.invoice_lookup!.result, { invoice_id: "9007199254740993", amount: "1280.00" });
    yield eventFor(request, "completed");
  } };
  ctx.tools.register(createWidgetTool(api));
  try {
    const result = await executeOne(ctx, { agent, callId: ToolCallId("invoice-card"), name: "littlepress_widget", arguments: {}, signal: new AbortController().signal });
    assert.equal(result.isError, false);
  } finally { await ctx.fiber.dispose(); }
});

test("Host configuration rejects invalid API addresses without echoing credentials", () => {
  for (const baseUrl of ["not-a-url", "ftp://example.invalid", "https://user:synthetic-secret@example.invalid", "https://example.invalid?key=synthetic-secret"]) {
    assert.throws(() => configuredGenerator({ baseUrl, apiToken: "synthetic-token" }), (error: Error) => !/synthetic-secret|synthetic-token/u.test(error.message));
  }
});

test("greetings and cancelled turns do not start a presentation phase", async () => {
  for (const hasLookup of [false, true]) {
    const { ctx, agent, sent } = await fixture(hasLookup);
    try {
      const controller = new AbortController();
      if (hasLookup) controller.abort();
      await ctx.serial("agent/turn-stopping", { agent, turn: 1, signal: controller.signal });
      assert.equal(sent.length, 0);
    } finally {
      await ctx.fiber.dispose();
    }
  }
});

test("tool materials drop NUL and repair lone surrogates, which the LittlePress API refuses", () => {
  const data = toolMaterials([
    { callId: "c1", name: "bash", arguments: JSON.stringify({ command: "head -c 8 a.bin" }), text: "ELF\u0000\u0000ok \ud83d" },
    { callId: "c2", name: "query", arguments: "{}", text: JSON.stringify({ "na\u0000me": ["x\u0000y"] }) },
  ]);
  const json = JSON.stringify(data);
  assert.ok(!json.includes("\\u0000"), json);
  assert.deepEqual(data.bash, { arguments: { command: "head -c 8 a.bin" }, result: "ELFok \ufffd" });
  assert.deepEqual(data.query, { result: { name: ["xy"] } });
});

test("a cleaned key never replaces a valid field, whatever the input order", () => {
  for (const text of [
    `{"name":"real","na\\u0000me":"fake","nested":{"na\\u0000me":"fake","name":"real"}}`,
    `{"na\\u0000me":"fake","name":"real","nested":{"name":"real","na\\u0000me":"fake"}}`,
  ]) {
    const data = toolMaterials([{ callId: "c1", name: "query", arguments: "{}", text }]);
    assert.deepEqual(data.query, { result: { name: "real", nested: { name: "real" } } }, text);
  }
});
