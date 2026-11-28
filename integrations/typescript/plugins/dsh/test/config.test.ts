import assert from "node:assert/strict";
import { executeOne, installComponents, settle, stepTools } from "./dsh.fixtures.js";
import { NativeToolExecutor } from "@deepseek-ai/dsh-tool-executor-native";
import test from "node:test";
import { Context } from "@deepseek-ai/cordis";
import { updateVolatile } from "@deepseek-ai/cosmokit";
import { spawnSync } from "node:child_process";
import Schema from "@deepseek-ai/schemastery";
import type { Agent } from "@deepseek-ai/dsh-agent";
import { createAssistantMessage, createUserMessage, ToolCallId } from "@deepseek-ai/dsh-llm";
import { Session, SessionId } from "@deepseek-ai/dsh-session";
import SessionProjections from "@deepseek-ai/dsh-session-projection";
import { redactSecrets } from "@deepseek-ai/dsh-settings";
import SystemPrompt from "@deepseek-ai/dsh-system-prompt";
import Tools from "@deepseek-ai/dsh-tools";
import type { GenerateRequest } from "@littlepress/ui-foundation-contracts";
import { apiBaseUrl, Config, ServerConfig } from "../src/config.js";
import * as plugin from "../src/server.js";
import { eventFor } from "./widget.fixtures.js";
import { executeWidget } from "../src/widget.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BundleSettings, CORE_NAMESPACE, connectionMessages, SERVER_NAMESPACE, ServedNamespaces, ServerSettings } from "../src/settings-client.js";
import type { SettingsDescribeFace } from "@deepseek-ai/dsh-client-ui-settings/client";

test("the Settings page exposes URL and write-only password inputs without reading a saved token", () => {
  const state = {
    status: "ready" as const, mode: "host" as const, revision: 1, writable: true,
    value: { baseUrl: "http://127.0.0.1:8080", apiToken: "synthetic-unexpected-wire-secret" }, base: {}, user: {},
  };
  const form = {
    getSnapshot: () => state, subscribe: () => () => {},
    mutate: async () => true, set: async () => true, unset: async () => true,
  };
  for (const saved of [false, true, undefined]) {
    const settings: SettingsDescribeFace = {
      getSnapshot: () => ({ status: "ready", error: null, view: {
        writable: true, hasDocument: true,
        namespaces: [{
          ns: "littlepress-server", autoGenerate: false, schema: {}, value: {}, applies: "live", revision: 1,
          secrets: saved === undefined ? [] : [{ path: ["apiToken"], set: saved }],
        }],
      } }),
      subscribe: () => () => {}, ensure: async () => {}, acceptView: () => {},
    };
    const html = renderToStaticMarkup(createElement(ServerSettings, { form, settings, t: (key) => key }));
    assert.match(html, /type="url"[^>]*value="http:\/\/127\.0\.0\.1:8080"/u);
    assert.match(html, /type="password"[^>]*value=""/u);
    assert.doesNotMatch(html, /synthetic-unexpected-wire-secret/u);
    assert.ok(html.includes(saved === true ? "tokenSaved" : saved === false ? "tokenHint" : "tokenUnknown"));
    assert.doesNotMatch(html, /<details\b|type="checkbox"/u);
    const urlInput = html.match(/<input\b[^>]*name="littlepress-api-url"[^>]*>/u)![0];
    const tokenInput = html.match(/<input\b[^>]*name="littlepress-api-token"[^>]*>/u)![0];
    assert.match(urlInput, /\brequired=/u);
    assert.equal(/\brequired=/u.test(tokenInput), saved !== true);
  }
  assert.deepEqual(Object.keys(connectionMessages.en).sort(), Object.keys(connectionMessages.zh).sort());
});

test("official settings expose the server fields live and redact the saved token", () => {
  const schema = ServerConfig;
  assert.equal(schema.dict?.baseUrl.meta.volatile, true);
  assert.equal(schema.dict?.apiToken.meta.volatile, true);
  // The public rc.2 declaration uses Schema<never> even though the walker accepts any schema.
  const wire = redactSecrets(ServerConfig as unknown as Parameters<typeof redactSecrets>[0], { baseUrl: "http://127.0.0.1:8080", apiToken: "synthetic-host-secret" });
  assert.deepEqual(wire, { value: { baseUrl: "http://127.0.0.1:8080" }, secrets: [{ path: ["apiToken"], set: true }] });
  assert.doesNotMatch(JSON.stringify(wire), /synthetic-host-secret/u);
  const defaults = ServerConfig({});
  assert.equal(defaults.baseUrl.get(), undefined);
  assert.equal(defaults.apiToken.get(), undefined);
  assert.equal(Config({}).interactiveAnswers.get(), true);
  assert.equal(Config.dict?.interactiveAnswers.meta.volatile, true);
  // DSH projects a plain schema, then serializes it again for the Client.
  const hostField = new Schema(ServerConfig.dict!.baseUrl.toJSON());
  delete hostField.meta.volatile;
  const rehydrated = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import Schema from "@deepseek-ai/schemastery";
    import { readFileSync } from "node:fs";
    const field = new Schema(JSON.parse(readFileSync(0, "utf8")));
    delete field.meta.volatile;
    if (field("http://127.0.0.1:8080") !== "http://127.0.0.1:8080") process.exit(1);
  `], { input: JSON.stringify(hostField), encoding: "utf8" });
  assert.equal(rehydrated.status, 0, rehydrated.stderr);
});

test("the core entry still accepts legacy keys from single-component profiles and redacts the legacy token", () => {
  const legacy = { generationMode: "server" as const, baseUrl: "http://127.0.0.1:8080", apiToken: "synthetic-legacy-secret", interactiveAnswers: false };
  const config = Config(legacy);
  assert.equal(config.interactiveAnswers.get(), false);
  for (const key of ["generationMode", "baseUrl", "apiToken"] as const) assert.equal(Config.dict?.[key].meta.hidden, true, key);
  const wire = redactSecrets(Config as unknown as Parameters<typeof redactSecrets>[0], legacy);
  assert.doesNotMatch(JSON.stringify(wire), /synthetic-legacy-secret/u);
});

test("settings reject invalid API URLs before saving without echoing credentials", () => {
  for (const baseUrl of ["not-a-url", "ftp://example.invalid", "https://user:synthetic-secret@example.invalid", "https://example.invalid?key=synthetic-secret", "https://example.invalid#synthetic-secret"]) {
    assert.throws(() => ServerConfig({ baseUrl, apiToken: "synthetic-token" }), (error: Error) => !/synthetic-secret|synthetic-token/u.test(error.message));
  }
  assert.equal(apiBaseUrl(ServerConfig({ baseUrl: " http://127.0.0.1:8080/api/// " }).baseUrl.get()!), "http://127.0.0.1:8080/api");
});

function agentFixture(id: string) {
  const ctx = new Context();
  new SystemPrompt(ctx, {});
  new Tools(ctx); ctx.tools.setExecutor(new NativeToolExecutor(ctx));
  new SessionProjections(ctx);
  const session = Session.create(SessionId(id));
  session.append("turn/start", { turn: 1 });
  session.append("user/message", createUserMessage({ source: { kind: "user" }, content: [{ type: "text", text: "What is the total?" }] }), { surfaceOp: "append" });
  session.append("assistant/message", {
    turn: 1, step: 1, stream: [],
    message: createAssistantMessage({ source: { provider: "test", model: "test" }, content: [{ type: "text", text: "The total is 12." }] }),
  }, { surfaceOp: "append" });
  return { ctx, session } as Agent;
}

test("existing and new agents use saved API settings on their next call without reattaching", async (t) => {
  const calls: { url: string; authorization: string | null }[] = [];
  let submitted: GenerateRequest | undefined;
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    if (init.method === "POST") {
      calls.push({ url: input, authorization: new Headers(init.headers).get("authorization") });
      submitted = JSON.parse(String(init.body));
      return Response.json({ request_id: submitted!.request_id, run_id: "run.widget", event_url: "/events", status_url: "/status" }, { status: 202 });
    }
    return new Response(`data: ${JSON.stringify(eventFor(submitted!, "completed"))}\n\n`, { headers: { "Content-Type": "text/event-stream" } });
  });
  const ctx = new Context();
  const existing = agentFixture("settings-existing");
  const agents = [existing];
  ctx.provide("agents", { list: () => agents });
  const config = ServerConfig({});
  installComponents(ctx, { server: config });
  const run = async (agent: Agent, id: string) => {
    const toolSet = await stepTools(agent);
    try {
      return await executeOne(agent.ctx, { agent, toolSet, name: "littlepress_widget", arguments: {}, callId: ToolCallId(id), signal: new AbortController().signal });
    } finally { toolSet.dispose(); }
  };
  try {
    await settle();
    const first = ServerConfig({ baseUrl: "http://127.0.0.1:8080", apiToken: "synthetic-first" });
    updateVolatile(config.baseUrl, first.baseUrl);
    updateVolatile(config.apiToken, first.apiToken);
    const firstResult = await run(existing, "settings-first");
    assert.equal(firstResult.isError, false, JSON.stringify(firstResult));

    const second = ServerConfig({ baseUrl: "http://127.0.0.1:8081", apiToken: "synthetic-second" });
    updateVolatile(config.baseUrl, second.baseUrl);
    updateVolatile(config.apiToken, second.apiToken);
    const nextResult = await run(existing, "settings-second");
    assert.equal(nextResult.isError, false, JSON.stringify(nextResult));

    const created = agentFixture("settings-created");
    agents.push(created);
    ctx.emit("agent/created", { agent: created, source: "startup" });
    await settle();
    const newResult = await run(created, "settings-new-agent");
    assert.equal(newResult.isError, false, JSON.stringify(newResult));
    assert.deepEqual(calls, [
      { url: "http://127.0.0.1:8080/v1/widget-generations", authorization: "Bearer synthetic-first" },
      { url: "http://127.0.0.1:8081/v1/widget-generations", authorization: "Bearer synthetic-second" },
      { url: "http://127.0.0.1:8081/v1/widget-generations", authorization: "Bearer synthetic-second" },
    ]);
    assert.doesNotMatch(JSON.stringify([firstResult, nextResult, newResult]), /synthetic-first|synthetic-second/u);
  } finally {
    await ctx.fiber.dispose();
    await Promise.all(agents.map((agent) => agent.ctx.fiber.dispose()));
  }
});

test("configured user values take precedence over optional Host environment fallbacks", async (t) => {
  const previousUrl = process.env.LITTLEPRESS_API_BASE_URL;
  const previousToken = process.env.LITTLEPRESS_API_TOKEN;
  process.env.LITTLEPRESS_API_BASE_URL = "http://127.0.0.1:8090";
  process.env.LITTLEPRESS_API_TOKEN = "synthetic-environment";
  const calls: { url: string; authorization: string | null }[] = [];
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    calls.push({ url: input, authorization: new Headers(init.headers).get("authorization") });
    return Response.json({ error: { code: "unavailable", message: "Synthetic refusal", retryable: false } }, { status: 503 });
  });
  try {
    for (const config of [
      { baseUrl: "http://127.0.0.1:8080", apiToken: "synthetic-configured" },
      { baseUrl: "http://127.0.0.1:8080" },
      {},
    ]) {
      await assert.rejects(executeWidget({ question: "Total?", answer: "12" }, { callId: "settings-env", questionId: "question.1" }, plugin.configuredGenerator(config)!));
    }
    assert.deepEqual(calls, [
      { url: "http://127.0.0.1:8080/v1/widget-generations", authorization: "Bearer synthetic-configured" },
      { url: "http://127.0.0.1:8080/v1/widget-generations", authorization: "Bearer synthetic-environment" },
      { url: "http://127.0.0.1:8090/v1/widget-generations", authorization: "Bearer synthetic-environment" },
    ]);
  } finally {
    if (previousUrl === undefined) delete process.env.LITTLEPRESS_API_BASE_URL;
    else process.env.LITTLEPRESS_API_BASE_URL = previousUrl;
    if (previousToken === undefined) delete process.env.LITTLEPRESS_API_TOKEN;
    else process.env.LITTLEPRESS_API_TOKEN = previousToken;
  }
});

test("the Settings page shows each component's section only while its namespace is served", () => {
  const form = (value: Record<string, unknown>) => ({
    getSnapshot: () => ({ status: "ready" as const, mode: "host" as const, revision: 1, writable: true, value, base: {}, user: {} }),
    subscribe: () => () => {}, mutate: async () => true, set: async () => true, unset: async () => true,
  });
  const settings: SettingsDescribeFace = {
    getSnapshot: () => ({ status: "ready", error: null, view: { writable: true, hasDocument: true, namespaces: [] } }),
    subscribe: () => () => {}, ensure: async () => {}, acceptView: () => {},
  };
  const served = new ServedNamespaces();
  const render = () => renderToStaticMarkup(createElement(BundleSettings, {
    served, core: form({ interactiveAnswers: false }) as never, server: form({ baseUrl: "http://127.0.0.1:8080" }) as never, settings, t: (key) => key,
  }));
  served.toggle(CORE_NAMESPACE, true);
  const coreOnly = render();
  assert.match(coreOnly, /role="switch"[^>]*aria-checked="false"/u);
  assert.doesNotMatch(coreOnly, /type="url"|type="password"|type="radio"/u);
  served.toggle(SERVER_NAMESPACE, true);
  const both = render();
  assert.match(both, /type="url"[^>]*value="http:\/\/127\.0\.0\.1:8080"/u);
  assert.match(both, /type="password"/u);
  served.toggle(SERVER_NAMESPACE, false);
  assert.doesNotMatch(render(), /type="url"/u);
  assert.equal(connectionMessages.en.serverTitle, "LittlePress service");
  assert.equal(connectionMessages.zh.serverTitle, "LittlePress 服务");
});
