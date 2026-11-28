import assert from "node:assert/strict";
import test from "node:test";
import { Context } from "@deepseek-ai/cordis";
import { updateVolatile } from "@deepseek-ai/cosmokit";
import type { Agent } from "@deepseek-ai/dsh-agent";
import { createToolResultMessage, createUserMessage, ToolCallId } from "@deepseek-ai/dsh-llm";
import { Session, SessionId } from "@deepseek-ai/dsh-session";
import SessionProjections from "@deepseek-ai/dsh-session-projection";
import SystemPrompt, { renderPrompt } from "@deepseek-ai/dsh-system-prompt";
import Tools from "@deepseek-ai/dsh-tools";
import { NativeToolExecutor } from "@deepseek-ai/dsh-tool-executor-native";
import { authoringGuide } from "@littlepress/generation-answer";
import type { AnswerCompileRequest } from "@littlepress/ui-foundation-contracts";
import { Config, ServerConfig } from "../src/config.js";
import { createLocalAnswerCompiler } from "../src/local-answers.js";
import { createSurfaceStream } from "@littlepress/renderer-web";
import { PLUGIN_RECORD_TYPE, type PersistedAnswerRecord } from "../src/answer-remote-spec.js";
import { installComponents, settle, stepTools } from "./dsh.fixtures.js";

const GUIDE_MARKER = "Writing the answer in LP-MDX";
const SERVER = { baseUrl: "http://127.0.0.1:8080", apiToken: "synthetic-server" };
const request = (answer: string): AnswerCompileRequest => ({
  contract_version: "1.0", request_id: "req_mode", surface_id: "ans_mode", revision: 1,
  answer, done: true, locale: "en", format: "lp-mdx",
});

function agentFixture(id: string) {
  const ctx = new Context();
  new SystemPrompt(ctx, {});
  new Tools(ctx); ctx.tools.setExecutor(new NativeToolExecutor(ctx));
  new SessionProjections(ctx);
  const session = Session.create(SessionId(id));
  return { ctx, session, id: session.id } as unknown as Agent;
}

async function promptFor(agent: Agent): Promise<string> {
  agent.ctx.emit("session/event", agent.session, agent.session.append("turn/start", { turn: 1 }));
  await settle();
  return renderPrompt(await agent.ctx.systemPrompt.assemble());
}

async function offersWidget(agent: Agent): Promise<boolean> {
  const toolSet = await stepTools(agent);
  try { return agent.ctx.tools.get("littlepress_widget", agent, toolSet) !== undefined; } finally { toolSet.dispose(); }
}

async function withHost(id: string, run: (ctx: Context, agent: Agent) => Promise<void>) {
  const ctx = new Context();
  const agent = agentFixture(id);
  ctx.provide("agents", { list: () => [agent] });
  try { await run(ctx, agent); } finally {
    await ctx.fiber.dispose();
    await agent.ctx.fiber.dispose();
  }
}

function guideFetch(t: test.TestContext) {
  const calls: { url: string; authorization: string | null }[] = [];
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    calls.push({ url: String(input), authorization: new Headers(init.headers).get("authorization") });
    return Response.json({ format: "lp-mdx", guide: `# ${GUIDE_MARKER}\nServer guide.` });
  });
  return calls;
}

test("DSH model alone compiles answers offline and ignores the API environment", async (t) => {
  const environment = { url: process.env.LITTLEPRESS_API_BASE_URL, token: process.env.LITTLEPRESS_API_TOKEN };
  process.env.LITTLEPRESS_API_BASE_URL = "http://127.0.0.1:8090";
  process.env.LITTLEPRESS_API_TOKEN = "synthetic-environment";
  const fetchMock = t.mock.method(globalThis, "fetch", async () => { throw new Error("DSH model must not use the network"); });
  try {
    await withHost("local-only", async (ctx, agent) => {
      installComponents(ctx, { local: true });
      await settle();
      assert.deepEqual(ctx.littlepress.sources(), ["littlepress-local"]);
      const prompt = await promptFor(agent);
      assert.ok(prompt.includes(GUIDE_MARKER), "the bundled authoring guide reaches the system prompt");
      assert.ok(prompt.includes(authoringGuide().slice(0, 200)));
      assert.equal(await offersWidget(agent), false, "no widget source, so no widget tool");
      assert.equal(fetchMock.mock.callCount(), 0);
    });
  } finally {
    for (const [name, value] of [["LITTLEPRESS_API_BASE_URL", environment.url], ["LITTLEPRESS_API_TOKEN", environment.token]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
});

test("this turn's web_search results reach the prompt as citable sources", async (t) => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("DSH model must not use the network"); });
  await withHost("sources", async (ctx, agent) => {
    installComponents(ctx, { local: true });
    await settle();
    const session = agent.session;
    agent.ctx.emit("session/event", session, session.append("turn/start", { turn: 1 }));
    session.append("user/message", createUserMessage({ source: { kind: "user" }, content: [{ type: "text", text: "What is Rust?" }] }), { surfaceOp: "append" });
    const callId = ToolCallId("search-1");
    session.append("tool/call", { turn: 1, step: 1, callId, name: "web_search", arguments: "{}" });
    session.append("tool/result", {
      turn: 1, step: 1,
      message: createToolResultMessage({ callId, isError: false, content: [{ type: "text", text: "Sources:\n- [The Rust Book](https://doc.rust-lang.org/book/) — Learn Rust." }] }),
    }, { surfaceOp: "append" });
    await settle();
    const prompt = renderPrompt(await agent.ctx.systemPrompt.assemble());
    assert.ok(prompt.includes("- `s1`: The Rust Book (doc.rust-lang.org)"), "the source is listed by id");
    assert.ok(prompt.includes("Cite them with `<cite source="), "the prompt asks for <cite> instead of markdown links");
  });
});

test("LittlePress server alone uses the configured API for the authoring guide and offers the widget tool", async (t) => {
  const calls = guideFetch(t);
  await withHost("server-only", async (ctx, agent) => {
    installComponents(ctx, { server: ServerConfig(SERVER) });
    await settle();
    const prompt = await promptFor(agent);
    assert.ok(prompt.includes("Server guide."));
    assert.deepEqual(calls, [{ url: "http://127.0.0.1:8080/v1/answers/authoring-guide", authorization: "Bearer synthetic-server" }]);
    assert.equal(await offersWidget(agent), true);
  });
});

test("with both producers on the server wins, and disabling it falls back to DSH model on the next step", async (t) => {
  const calls = guideFetch(t);
  await withHost("both", async (ctx, agent) => {
    const forks = installComponents(ctx, { local: true, server: ServerConfig(SERVER) });
    await settle();
    assert.deepEqual(ctx.littlepress.sources(), ["littlepress-server", "littlepress-local"]);
    assert.ok((await promptFor(agent)).includes("Server guide."));
    assert.equal(calls.length, 1);
    assert.equal(await offersWidget(agent), true);
    await forks.server!.dispose();
    await settle();
    assert.deepEqual(ctx.littlepress.sources(), ["littlepress-local"]);
    assert.equal(await offersWidget(agent), false, "turning the server off hides the tool");
    const prompt = await promptFor(agent);
    assert.ok(prompt.includes(authoringGuide().slice(0, 200)));
    assert.equal(calls.length, 1);
  });
});

test("an enabled server without an API URL leaves DSH model in charge until one is saved", async (t) => {
  const calls = guideFetch(t);
  const previous = process.env.LITTLEPRESS_API_BASE_URL;
  delete process.env.LITTLEPRESS_API_BASE_URL;
  try {
    await withHost("server-unconfigured", async (ctx, agent) => {
      const config = ServerConfig({});
      installComponents(ctx, { local: true, server: config });
      await settle();
      assert.equal(await offersWidget(agent), false);
      assert.ok((await promptFor(agent)).includes(authoringGuide().slice(0, 200)));
      const saved = ServerConfig(SERVER);
      updateVolatile(config.baseUrl, saved.baseUrl);
      updateVolatile(config.apiToken, saved.apiToken);
      assert.equal(await offersWidget(agent), true, "a saved URL and token apply from the next step");
      assert.equal(calls.length, 0);
    });
  } finally {
    if (previous !== undefined) process.env.LITTLEPRESS_API_BASE_URL = previous;
  }
});

test("an invalid service URL leaves the server unavailable instead of stopping the step", async (t) => {
  const calls = guideFetch(t);
  const previous = { url: process.env.LITTLEPRESS_API_BASE_URL, token: process.env.LITTLEPRESS_API_TOKEN };
  try {
    for (const source of ["settings", "environment"] as const) {
      delete process.env.LITTLEPRESS_API_BASE_URL;
      delete process.env.LITTLEPRESS_API_TOKEN;
      const invalid = { baseUrl: "http://127.0.0.1:99999", apiToken: "synthetic-server" };
      if (source === "environment") {
        process.env.LITTLEPRESS_API_BASE_URL = invalid.baseUrl;
        process.env.LITTLEPRESS_API_TOKEN = invalid.apiToken;
      }
      await withHost(`server-invalid-${source}`, async (ctx, agent) => {
        installComponents(ctx, { local: true, server: ServerConfig(source === "settings" ? invalid : {}) });
        await settle();
        assert.equal(await offersWidget(agent), false, `${source}: tools still resolve, without the widget tool`);
        assert.ok((await promptFor(agent)).includes(authoringGuide().slice(0, 200)), `${source}: DSH model keeps answering`);
      });
    }
    assert.equal(calls.length, 0);
  } finally {
    for (const [name, value] of [["LITTLEPRESS_API_BASE_URL", previous.url], ["LITTLEPRESS_API_TOKEN", previous.token]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
});

test("the core alone has no card source: answers stay native and no widget tool is offered", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => { throw new Error("no network"); });
  await withHost("core-only", async (ctx, agent) => {
    installComponents(ctx, { core: Config({ generationMode: "server", baseUrl: "http://127.0.0.1:8080", apiToken: "synthetic-legacy" }) });
    await settle();
    assert.deepEqual(ctx.littlepress.sources(), []);
    assert.equal((await promptFor(agent)).includes(GUIDE_MARKER), false);
    assert.equal(await offersWidget(agent), false);
    assert.equal(fetchMock.mock.callCount(), 0, "legacy keys on the core entry are ignored");
  });
});

test("disabling the core stops the producers that inject its service", async () => {
  await withHost("core-disposed", async (ctx) => {
    let applied = 0;
    const forks = installComponents(ctx, { local: true });
    ctx.plugin({ name: "probe", inject: ["littlepress"], apply: (child: Context) => { applied++; child.effect(() => () => { applied--; }); } });
    await settle();
    assert.equal(applied, 1);
    await forks.core.dispose();
    await settle();
    assert.equal(applied, 0);
  });
});

test("a saved answer recompiles to the same artifact, so conversations reopen", async () => {
  const compiler = createLocalAnswerCompiler();
  const first = await compiler.compile(request("Total: **12**."));
  const again = await compiler.compile(request("Total: **12**."));
  assert.deepEqual(again, first);
});

const SCRIPT_BLOCK = (program: string) => `Before.\n\n<script-block fallback="A tap counter.">\n${program}\n</script-block>`;

test("a script block is checked and delivered with its compiled program", async () => {
  const artifact = await createLocalAnswerCompiler().compile(request(SCRIPT_BLOCK("function App() { return <Button>Tap</Button>; }")));
  assert.equal(artifact.scripts?.length, 1);
  assert.deepEqual(artifact.diagnostics ?? [], []);
});

test("a saved Answer with a program reopens from its record and recompiles unchanged", async () => {
  const answer = SCRIPT_BLOCK("function App() { return <Button>Tap</Button>; }");
  const artifact = await createLocalAnswerCompiler().compile(request(answer));
  const [script] = artifact.scripts ?? [];
  assert.ok(script);
  // The record as the Host saves it under `plugin:littlepress/answer`, read back from the session file.
  assert.equal(PLUGIN_RECORD_TYPE, "plugin:littlepress/answer");
  const saved: PersistedAnswerRecord = JSON.parse(JSON.stringify({
    version: 1, turn: 1, step: 1, surfaceId: artifact.surface_id, status: "done", artifact,
    scripts: { [script.asset_key]: script.content_base64 },
  } satisfies PersistedAnswerRecord));
  // Reopening applies the saved artifact as one snapshot, as `ClientAnswerStore.ensureFromPersisted` does.
  assert.equal(createSurfaceStream().snapshot(saved.artifact).status, "applied");
  assert.equal(saved.scripts?.[script.asset_key], script.content_base64);
  assert.deepEqual(await createLocalAnswerCompiler().compile(request(answer)), artifact);
});

test("a script block the checker cannot run keeps its fallback text instead of failing", async () => {
  const compiler = createLocalAnswerCompiler({ scripts: { check: async () => ({ status: "unavailable", code: "CHECKER_FAILED" }) } });
  const artifact = await compiler.compile(request(SCRIPT_BLOCK("function App() { return <Button>Tap</Button>; }")));
  assert.ok(JSON.stringify(artifact).includes("A tap counter."));
  assert.equal(artifact.scripts?.length ?? 0, 0);
  assert.ok((artifact.diagnostics ?? []).some((item) => item.code === "script_unavailable"));
});

test("a program the checker refuses keeps its fallback text", async () => {
  const artifact = await createLocalAnswerCompiler().compile(request(SCRIPT_BLOCK("function App() { return <div>{ }")));
  assert.ok(JSON.stringify(artifact).includes("A tap counter."));
  assert.equal(artifact.scripts?.length ?? 0, 0);
  assert.ok((artifact.diagnostics ?? []).some((item) => item.code === "script_invalid"));
});

test("formulas are typeset locally or keep their TeX source", async () => {
  const artifact = await createLocalAnswerCompiler().compile(request("Area: $x^2+1$."));
  assert.equal(artifact.surface_id, "ans_mode");
  const text = JSON.stringify(artifact);
  assert.ok(text.includes("/answer/glyphs") || (artifact.diagnostics ?? []).some((item) => item.code === "math_unavailable"));
});
