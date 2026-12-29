import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Context } from "@deepseek-ai/cordis";
import { updateVolatile } from "@deepseek-ai/cosmokit";
import type { Agent } from "@deepseek-ai/dsh-agent";
import { createAssistantMessage, createUserMessage } from "@deepseek-ai/dsh-llm";
import { Session, SessionId, type SessionEvent } from "@deepseek-ai/dsh-session";
import SystemPrompt, { renderPrompt } from "@deepseek-ai/dsh-system-prompt";
import { answerSystemPrompt } from "@littlepress/integrations";
import {
  CONTRACT_VERSION,
  type AnswerCompileRequest,
  type SurfaceArtifact,
} from "@littlepress/contracts";
import { rendererCatalogId, rendererCatalogVersion } from "@littlepress/web";
import { androidAnswerTransport } from "../src/answer-android.js";
import {
  CONFIRM_ACTION_NAME,
  executeHostAnswerAction,
  FOLLOW_UP_EVENT,
  HOST_ANSWER_ACTIONS,
  HOST_ANSWER_INSTRUCTIONS,
  OPEN_SOURCE_EVENT,
} from "../src/answer-guide.js";
import { createLocalAnswerCompiler } from "../src/local-answers.js";
import { answerSources } from "../src/sources.js";
import {
  AnswerHostController,
  attachAnswerHostToAgent,
  readBundledRuntimeAsset,
} from "../src/answer-host.js";
import {
  PLUGIN_RECORD_TYPE,
  type AnswerStreamFrame,
  type PersistedAnswerRecord,
} from "../src/answer-remote-spec.js";
import { Config } from "../src/config.js";
import { configuredAnswerCompiler } from "../src/server.js";
import { settle } from "./dsh.fixtures.js";

test("Android answer transport publishes keyed frames and validates SDK calls", () => {
  const previous = process.env.DSH_ANDROID_ENV_CJS;
  const emitted: unknown[][] = [];
  let resolveMethod: ((method: string) => ((params: unknown) => unknown) | undefined) | undefined;
  const ctx = {
    emit(...args: unknown[]) { emitted.push(args); },
    on(_event: string, resolve: typeof resolveMethod) { resolveMethod = resolve; },
  } as unknown as Context;
  try {
    delete process.env.DSH_ANDROID_ENV_CJS;
    assert.equal(androidAnswerTransport(ctx), undefined);
    process.env.DSH_ANDROID_ENV_CJS = "/fixture/android-env.cjs";
    const transport = androidAnswerTransport(ctx);
    assert.ok(transport);
    const step = { sessionId: "s1", turn: 2, step: 0 };
    const frame: AnswerStreamFrame = { ...step, kind: "fallback", surfaceId: "s1.answer", reason: "compile_failed" };
    transport.notify(frame);
    assert.deepEqual(emitted, [["sdk-extensions/notify", "answer.presentation", { ...frame, recordType: PLUGIN_RECORD_TYPE }]]);
    transport.register({
      resync(sessionId, turn, index) {
        assert.deepEqual([sessionId, turn, index], ["s1", 2, 0]);
        return { ok: true };
      },
      dispatchAction(request) {
        return executeHostAnswerAction(request.actionName, request.payload);
      },
    });
    assert.ok(resolveMethod);
    const resync = resolveMethod("littlepress/answer/resync");
    const dispatch = resolveMethod("littlepress/answer/dispatch");
    assert.ok(resync);
    assert.ok(dispatch);
    assert.deepEqual(resync(step), { ok: true });
    assert.throws(() => resync({ ...step, step: -1 }));
    assert.deepEqual(dispatch({ ...step, surfaceId: "s1.answer", actionName: CONFIRM_ACTION_NAME, payload: { id: "garden" } }),
      { status: "succeeded", message: "Confirmed garden" });
    assert.throws(() => dispatch({ ...step, surfaceId: "s1.answer", actionName: CONFIRM_ACTION_NAME, payload: [] }));
    assert.equal(resolveMethod("littlepress/answer/unknown"), undefined);
  } finally {
    if (previous === undefined) delete process.env.DSH_ANDROID_ENV_CJS;
    else process.env.DSH_ANDROID_ENV_CJS = previous;
  }
});

test("Android answers use the application locale and default to English", () => {
  const previousPreload = process.env.DSH_ANDROID_ENV_CJS;
  const previousLocale = process.env.DSH_ANDROID_LOCALE;
  try {
    process.env.DSH_ANDROID_ENV_CJS = "/fixture/android-env.cjs";
    delete process.env.DSH_ANDROID_LOCALE;
    const transport = androidAnswerTransport({} as Context);
    assert.ok(transport);
    assert.equal(transport.locale(), "en");
    process.env.DSH_ANDROID_LOCALE = " zh-Hant ";
    assert.equal(transport.locale(), "zh-Hant");
  } finally {
    if (previousPreload === undefined) delete process.env.DSH_ANDROID_ENV_CJS;
    else process.env.DSH_ANDROID_ENV_CJS = previousPreload;
    if (previousLocale === undefined) delete process.env.DSH_ANDROID_LOCALE;
    else process.env.DSH_ANDROID_LOCALE = previousLocale;
  }
});

function makeAnswerArtifact(
  request: AnswerCompileRequest,
  scripts?: SurfaceArtifact["scripts"],
): SurfaceArtifact {
  return {
    contract_version: CONTRACT_VERSION,
    artifact_id: `artifact.${request.surface_id}.r${request.revision}`,
    request_id: request.request_id,
    run_id: `run.${request.revision}`,
    surface_id: request.surface_id,
    revision: request.revision,
    protocol: {
      version: "v1.0",
      schema: "agent_to_renderer",
      schema_commit: "05437cb7283a5f6e09eec4c4cd627d3f88072e48",
      media_type: "application/a2ui+json",
    },
    catalog: { id: rendererCatalogId, version: rendererCatalogVersion },
    messages: [
      {
        version: "v1.0",
        createSurface: {
          surfaceId: request.surface_id,
          catalogId: rendererCatalogId,
          sendDataModel: true,
          components: [
            { id: "root", component: "lp.stack", children: ["body"] },
            { id: "body", component: "lp.text", text: request.answer },
          ],
          dataModel: {
            runtimeState: {
              answerState: request.done ? "done" : "streaming",
            },
          },
        },
      },
    ],
    source: { id: "littlepress.test", version: "1" },
    ...(scripts ? { scripts } : {}),
  };
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 25));
}

test("Host action validates closed schema strictly and returns visible receipts without model calls", () => {
  const okEn = executeHostAnswerAction(
    CONFIRM_ACTION_NAME,
    { id: "booking-42", label: "Booking #42", note: "Approved" },
    "en-US",
  );
  assert.equal(okEn.status, "succeeded");
  assert.match(okEn.message, /Confirmed Booking #42 \(booking-42\)/);

  const okZh = executeHostAnswerAction(CONFIRM_ACTION_NAME, { id: "plan-a" }, "zh-CN");
  assert.equal(okZh.status, "succeeded");
  assert.match(okZh.message, /已确认 plan-a/);

  const unknown = executeHostAnswerAction("other.action", { id: "1" });
  assert.equal(unknown.status, "failed");
  assert.equal(unknown.code, "unknown_action");

  for (const badPayload of [
    null,
    [],
    {},
    { id: "" },
    { id: "ok", extra: "forbidden" },
    { id: "ok", label: "" },
    { id: "ok", note: 123 },
  ]) {
    const res = executeHostAnswerAction(CONFIRM_ACTION_NAME, badPayload);
    assert.equal(res.status, "failed", JSON.stringify(badPayload));
    assert.equal(res.code, "invalid_payload");
    assert.equal(res.retryable, false);
  }
});

test("readBundledRuntimeAsset serves allowlisted 2.0.0, 2.1.0, 2.2.0 and 2.3.0 aegis-quickjs-ui assets and blocks invalid versions or path traversal", () => {
  const manifest200Res = readBundledRuntimeAsset("2.0.0", "manifest.json");
  assert.equal(manifest200Res.runtimeVersion, "2.0.0");
  assert.equal(manifest200Res.assetKey, "manifest.json");
  const parsed200 = JSON.parse(Buffer.from(manifest200Res.base64, "base64").toString("utf8"));
  assert.equal(parsed200.runtime_id, "aegis-quickjs-ui");
  assert.equal(parsed200.runtime_version, "2.0.0");
  assert.equal(parsed200.image_limits, undefined);

  const manifest210Res = readBundledRuntimeAsset("2.1.0", "manifest.json");
  assert.equal(manifest210Res.runtimeVersion, "2.1.0");
  assert.equal(manifest210Res.assetKey, "manifest.json");
  const parsed210 = JSON.parse(Buffer.from(manifest210Res.base64, "base64").toString("utf8"));
  assert.equal(parsed210.runtime_id, "aegis-quickjs-ui");
  assert.equal(parsed210.runtime_version, "2.1.0");
  assert.ok(parsed210.image_limits);
  assert.notEqual(manifest200Res.base64, manifest210Res.base64);

  for (const badVersion of ["1.0.0", "2.4.0", "../2.0.0", "2.0.0/..", ""]) {
    assert.throws(() => readBundledRuntimeAsset(badVersion, "manifest.json"), /Invalid runtime version/);
  }
  for (const badKey of ["../package.json", "aegis-quickjs-ui/manifest.json", "evil.js", "..\\manifest.json", ""]) {
    assert.throws(() => readBundledRuntimeAsset("2.0.0", badKey), /Invalid runtime asset key/);
    assert.throws(() => readBundledRuntimeAsset("2.1.0", badKey), /Invalid runtime asset key/);
    assert.throws(() => readBundledRuntimeAsset("2.2.0", badKey), /Invalid runtime asset key/);
    assert.throws(() => readBundledRuntimeAsset("2.3.0", badKey), /Invalid runtime asset key/);
  }

  // 2.2.0 declares one on-demand module; the display reads it by asset key and verifies it against the manifest.
  const manifest220Res = readBundledRuntimeAsset("2.2.0", "manifest.json");
  assert.equal(manifest220Res.runtimeVersion, "2.2.0");
  const parsed220 = JSON.parse(Buffer.from(manifest220Res.base64, "base64").toString("utf8"));
  assert.equal(parsed220.runtime_version, "2.2.0");
  assert.equal(parsed220.modules.length, 1);
  const [module220] = parsed220.modules;
  assert.equal(module220.asset_key, "scene3d.js");
  const moduleRes = readBundledRuntimeAsset("2.2.0", module220.asset_key);
  assert.equal(moduleRes.assetKey, "scene3d.js");
  const moduleBytes = Buffer.from(moduleRes.base64, "base64");
  assert.equal(moduleBytes.byteLength, module220.size_bytes);
  assert.equal(createHash("sha256").update(moduleBytes).digest("hex"), module220.sha256);
  for (const file of ["bootstrap.html", "bootstrap.js", "display.js", "worker.js"]) {
    assert.ok(readBundledRuntimeAsset("2.2.0", file).base64.length > 0, file);
  }
  assert.throws(() => readBundledRuntimeAsset("2.2.0", "scene3d.map"), /Invalid runtime asset key/);
  assert.throws(() => readBundledRuntimeAsset("2.2.0", "NOTICE"), /Invalid runtime asset key/);
  // 2.3.0 declares the same module, and `three-stage.js`, which only a Host with `sceneScripts` asks for. This one is not.
  const parsed230 = JSON.parse(Buffer.from(readBundledRuntimeAsset("2.3.0", "manifest.json").base64, "base64").toString("utf8"));
  assert.equal(parsed230.runtime_version, "2.3.0");
  assert.deepEqual(parsed230.modules.map((m: { asset_key: string }) => m.asset_key), ["scene3d.js", "three-stage.js"]);
  assert.throws(() => readBundledRuntimeAsset("2.3.0", "three-stage.js"), /Invalid runtime asset key/);
});

test("HOST_ANSWER_INSTRUCTIONS hints inline <script-block> for unspecified mini apps without blocking explicit platform/file asks", () => {
  assert.match(HOST_ANSWER_INSTRUCTIONS, /littlepress\.confirm/);
  assert.match(HOST_ANSWER_INSTRUCTIONS, /<script-block>/);
  assert.match(HOST_ANSWER_INSTRUCTIONS, /小程序/);
  assert.match(HOST_ANSWER_INSTRUCTIONS, /in-session state/i);
  assert.match(HOST_ANSWER_INSTRUCTIONS, /specifies a platform, file, or codebase deliverable/i);
});

test("configuredAnswerCompiler accepts baseUrl with or without apiToken", () => {
  assert.equal(configuredAnswerCompiler({}), undefined);
  assert.ok(configuredAnswerCompiler({ baseUrl: "http://127.0.0.1:8080" }));
  assert.ok(configuredAnswerCompiler({ baseUrl: "http://127.0.0.1:8080", apiToken: "tok" }));
});

test("Host turn snapshot fetches & caches authoring guide, records sha256, aligns Off -> On -> Off, and fails closed on guide error", async () => {
  const compileCalls: AnswerCompileRequest[] = [];
  let guideCalls = 0;
  let guideError: Error | null = null;
  const serverGuide = "# Writing the answer in LP-MDX\n\nUse standard Markdown and compiler tags.\n";
  const expectedGuideSha256 = createHash("sha256").update(serverGuide, "utf8").digest("hex");
  const expectedPromptSection = answerSystemPrompt(serverGuide, {
    instructions: HOST_ANSWER_INSTRUCTIONS,
    actions: HOST_ANSWER_ACTIONS,
  });
  const sampleScriptBase64 = Buffer.from('console.log("compiled");', "utf8").toString("base64");
  const compiler = {
    async getAuthoringGuide(): Promise<string> {
      guideCalls += 1;
      if (guideError) throw guideError;
      return serverGuide;
    },
    async compile(request: AnswerCompileRequest): Promise<SurfaceArtifact> {
      compileCalls.push(request);
      const scripts = request.answer.includes("<script-block")
        ? [{
          asset_key: "answer-script-abc123.js",
          media_type: "text/javascript" as const,
          size_bytes: Buffer.from(sampleScriptBase64, "base64").byteLength,
          sha256: "0".repeat(64),
          content_base64: sampleScriptBase64,
        }]
        : undefined;
      return makeAnswerArtifact(request, scripts);
    },
  };

  const config = Config({ baseUrl: "http://127.0.0.1:8080", interactiveAnswers: false });
  const controller = new AnswerHostController({
    isEnabled: () => Boolean(config.interactiveAnswers.get()),
    getCompiler: () => compiler,
    getLocale: () => "en-US",
    minIntervalMs: 0,
  });

  const agentCtx = new Context();
  const sysPrompt = new SystemPrompt(agentCtx, {});
  const session = Session.create(SessionId("session-off-on-off"));
  const agent = { ctx: agentCtx, session, id: session.id } as unknown as Agent;
  attachAnswerHostToAgent(agentCtx, agent, controller);
  await settle();

  const frames: AnswerStreamFrame[] = [];
  const ac = new AbortController();
  const reader = (async () => {
    for await (const frame of controller.subscribe(session.id, ac.signal)) {
      frames.push(frame);
    }
  })();

  const emitLastEvent = (event: SessionEvent) => {
    agentCtx.emit("session/event", session, event);
  };
  const persistedRecords = () =>
    session.ownEvents()
      .filter((event) => (event.type as string) === PLUGIN_RECORD_TYPE)
      .map((event) => event.data as unknown as PersistedAnswerRecord);

  // Turn 1: OFF — must not fetch guide or inject prompt
  emitLastEvent(session.append("turn/start", { turn: 1 }));
  assert.equal(renderPrompt(await sysPrompt.assemble()).includes("Writing the answer in LP-MDX"), false);
  assert.equal(guideCalls, 0);
  assert.deepEqual(controller.getTurnSnapshot(session.id), { turn: 1, enabled: false });
  emitLastEvent(session.append("user/message", createUserMessage({ source: { kind: "user" }, content: [{ type: "text", text: "Hi" }] }), { surfaceOp: "append" }));
  emitLastEvent(session.append("assistant/message", {
    turn: 1, step: 1, stream: [],
    message: createAssistantMessage({ source: { provider: "test", model: "test" }, content: [{ type: "text", text: "Plain answer." }] }),
  }, { surfaceOp: "append" }));
  await flushMicrotasks();
  assert.equal(compileCalls.length, 0);
  assert.equal(persistedRecords().length, 0);

  // Turn 2: ON (flip toggle ON before turn/start, then flip OFF mid-turn; Turn 2 must stay ON!)
  updateVolatile(config.interactiveAnswers, Config({ interactiveAnswers: true }).interactiveAnswers);
  emitLastEvent(session.append("turn/start", { turn: 2 }));
  const turn2Prompt = renderPrompt(await sysPrompt.assemble());
  assert.ok(turn2Prompt.includes(expectedPromptSection), "prompt must use SDK answerSystemPrompt(guide, HOST_ANSWER_ACTIONS)");
  assert.ok(turn2Prompt.includes("`littlepress.confirm`"), "Host action must appear in From the Host section");
  assert.equal(guideCalls, 1);
  assert.deepEqual(controller.getTurnSnapshot(session.id), {
    turn: 2,
    enabled: true,
    guideSha256: expectedGuideSha256,
  });

  // Flip toggle OFF mid-turn — Turn 2 snapshot must still keep prompt & rendering ON
  updateVolatile(config.interactiveAnswers, Config({ interactiveAnswers: false }).interactiveAnswers);
  assert.ok(renderPrompt(await sysPrompt.assemble()).includes(expectedPromptSection));

  (agentCtx as any).emit("agent/assistant-stream", { agent, frame: { type: "start", turn: 2, step: 1 } });
  (agentCtx as any).emit("agent/assistant-stream", { agent, frame: { type: "chunk", chunk: { type: "text-delta", text: "Hello " } } });
  await flushMicrotasks();
  (agentCtx as any).emit("agent/assistant-stream", { agent, frame: { type: "chunk", chunk: { type: "text-delta", text: "<script-block/>" } } });
  await flushMicrotasks();
  emitLastEvent(session.append("assistant/message", {
    turn: 2, step: 1, stream: [],
    message: createAssistantMessage({
      source: { provider: "test", model: "test" },
      content: [{ type: "text", text: "Hello <script-block/>" }],
    }),
  }, { surfaceOp: "append" }));
  await flushMicrotasks();

  assert.ok(compileCalls.some((req) => req.format === "lp-mdx" && req.done === true));
  const savedList = persistedRecords();
  assert.equal(savedList.length, 1);
  const saved = savedList[0];
  assert.equal(saved.version, 1);
  assert.equal(saved.turn, 2);
  assert.equal(saved.step, 1);
  assert.equal(saved.status, "done");
  assert.equal(saved.scripts?.["answer-script-abc123.js"], sampleScriptBase64);
  assert.ok(frames.some((f) => f.kind === "snapshot" && f.scripts?.["answer-script-abc123.js"] === sampleScriptBase64));
  assert.ok(frames.some((f) => f.kind === "complete" && f.status === "done"));

  // Turn 3: OFF (already flipped OFF during Turn 2, takes effect on Turn 3)
  const compilesAfterTurn2 = compileCalls.length;
  emitLastEvent(session.append("turn/start", { turn: 3 }));
  assert.equal(renderPrompt(await sysPrompt.assemble()).includes("Writing the answer in LP-MDX"), false);
  emitLastEvent(session.append("assistant/message", {
    turn: 3, step: 1, stream: [],
    message: createAssistantMessage({ source: { provider: "test", model: "test" }, content: [{ type: "text", text: "Back to native." }] }),
  }, { surfaceOp: "append" }));
  await flushMicrotasks();
  assert.equal(compileCalls.length, compilesAfterTurn2);
  assert.equal(persistedRecords().length, 1);

  // Turn 4: ON again — must reuse cached authoring guide (guideCalls remains 1) and keep same sha256
  updateVolatile(config.interactiveAnswers, Config({ interactiveAnswers: true }).interactiveAnswers);
  emitLastEvent(session.append("turn/start", { turn: 4 }));
  assert.ok(renderPrompt(await sysPrompt.assemble()).includes(expectedPromptSection));
  assert.equal(guideCalls, 1, "cached authoring guide must not refetch on subsequent turns");
  assert.deepEqual(controller.getTurnSnapshot(session.id), {
    turn: 4,
    enabled: true,
    guideSha256: expectedGuideSha256,
  });

  // Failing authoring guide fetch must fail closed (treat turn as OFF: no prompt, no compile, no persistence)
  guideError = new Error("guide 503");
  const failingCompiler = {
    getAuthoringGuide: compiler.getAuthoringGuide,
    compile: compiler.compile,
  };
  const failController = new AnswerHostController({
    isEnabled: () => true,
    getCompiler: () => failingCompiler,
    getLocale: () => "en-US",
    minIntervalMs: 0,
  });
  const failCtx = new Context();
  const failSysPrompt = new SystemPrompt(failCtx, {});
  const failSession = Session.create(SessionId("session-guide-fail"));
  const failAgent = { ctx: failCtx, session: failSession, id: failSession.id } as unknown as Agent;
  attachAnswerHostToAgent(failCtx, failAgent, failController);
  await settle();

  const compilesBeforeFail = compileCalls.length;
  failCtx.emit("session/event", failSession, failSession.append("turn/start", { turn: 1 }));
  const failPrompt = renderPrompt(await failSysPrompt.assemble());
  assert.equal(failPrompt.includes("Writing the answer in LP-MDX"), false);
  assert.equal(failPrompt.includes("## From the Host"), false);
  assert.deepEqual(failController.getTurnSnapshot(failSession.id), { turn: 1, enabled: false });
  assert.equal(failController.isTurnEnabled(failSession.id), false);
  (failCtx as any).emit("agent/assistant-stream", { agent: failAgent, frame: { type: "start", turn: 1, step: 1 } });
  failCtx.emit("session/event", failSession, failSession.append("assistant/message", {
    turn: 1, step: 1, stream: [],
    message: createAssistantMessage({ source: { provider: "test", model: "test" }, content: [{ type: "text", text: "Native fallback." }] }),
  }, { surfaceOp: "append" }));
  await flushMicrotasks();
  assert.equal(compileCalls.length, compilesBeforeFail, "failed guide fetch must skip compilation");
  assert.equal(
    failSession.ownEvents().filter((e) => (e.type as string) === PLUGIN_RECORD_TYPE).length,
    0,
    "failed guide fetch must not persist a record",
  );

  // Next turn recovers cleanly once guide endpoint comes back (failure is not cached)
  guideError = null;
  failCtx.emit("session/event", failSession, failSession.append("turn/start", { turn: 2 }));
  assert.ok(renderPrompt(await failSysPrompt.assemble()).includes(expectedPromptSection));
  assert.deepEqual(failController.getTurnSnapshot(failSession.id), {
    turn: 2,
    enabled: true,
    guideSha256: expectedGuideSha256,
  });

  failController.dispose();
  await failCtx.fiber.dispose();

  ac.abort();
  await reader;
  controller.dispose();
  await agentCtx.fiber.dispose();
});

test("Host bounds finalized step resync cache per session and clears it on disposeSession", async () => {
  const compiler = {
    async getAuthoringGuide(): Promise<string> {
      return "# Writing the answer in LP-MDX\n";
    },
    async compile(request: AnswerCompileRequest): Promise<SurfaceArtifact> {
      return makeAnswerArtifact(request, [{
        asset_key: `answer-script-${request.surface_id}.js`,
        media_type: "text/javascript" as const,
        size_bytes: 8,
        sha256: "b".repeat(64),
        content_base64: Buffer.from("console;").toString("base64"),
      }]);
    },
  };

  const controller = new AnswerHostController({
    isEnabled: () => true,
    getCompiler: () => compiler,
    getLocale: () => "en-US",
    minIntervalMs: 0,
  });

  const agentCtx = new Context();
  const session = Session.create(SessionId("session-bounded-cache"));
  const agent = { ctx: agentCtx, session, id: session.id } as unknown as Agent;
  attachAnswerHostToAgent(agentCtx, agent, controller);

  for (let turn = 1; turn <= 10; turn += 1) {
    agentCtx.emit("session/event", session, session.append("turn/start", { turn }));
    await flushMicrotasks();
    agentCtx.emit("session/event", session, session.append("assistant/message", {
      turn,
      step: 1,
      stream: [],
      message: createAssistantMessage({
        source: { provider: "test", model: "test" },
        content: [{ type: "text", text: `Completed turn ${turn}` }],
      }),
    }, { surfaceOp: "append" }));
    await flushMicrotasks();
  }

  // Only the latest 8 turns stay in the in-memory resync cache; older turns are evicted (restored from disk).
  assert.deepEqual(controller.resync(session.id, 1, 1), { ok: false });
  assert.deepEqual(controller.resync(session.id, 2, 1), { ok: false });
  assert.deepEqual(controller.resync(session.id, 3, 1), { ok: true });
  assert.deepEqual(controller.resync(session.id, 10, 1), { ok: true });

  // Disposing the session must drop every finalized artifact and script from memory.
  controller.disposeSession(session.id);
  for (let turn = 1; turn <= 10; turn += 1) {
    assert.deepEqual(controller.resync(session.id, turn, 1), { ok: false });
  }

  // Disposing a session while guideReady is pending after assistant/message must NOT resurrect it.
  let resolveSlowGuide!: (guide: string) => void;
  const slowGuidePromise = new Promise<string>((resolve) => { resolveSlowGuide = resolve; });
  let slowCompileCalls = 0;
  const slowCompiler = {
    getAuthoringGuide: () => slowGuidePromise,
    async compile(request: AnswerCompileRequest): Promise<SurfaceArtifact> {
      slowCompileCalls += 1;
      return makeAnswerArtifact(request);
    },
  };
  const raceController = new AnswerHostController({
    isEnabled: () => true,
    getCompiler: () => slowCompiler,
    getLocale: () => "en-US",
    minIntervalMs: 0,
  });
  const raceCtx = new Context();
  const raceSession = Session.create(SessionId("session-dispose-during-guide"));
  const raceAgent = { ctx: raceCtx, session: raceSession, id: raceSession.id } as unknown as Agent;
  attachAnswerHostToAgent(raceCtx, raceAgent, raceController);

  raceCtx.emit("session/event", raceSession, raceSession.append("turn/start", { turn: 1 }));
  raceCtx.emit("session/event", raceSession, raceSession.append("assistant/message", {
    turn: 1,
    step: 1,
    stream: [],
    message: createAssistantMessage({
      source: { provider: "test", model: "test" },
      content: [{ type: "text", text: "Answer arriving before guide resolves" }],
    }),
  }, { surfaceOp: "append" }));
  raceController.disposeSession(raceSession.id);
  resolveSlowGuide("# Writing the answer in LP-MDX\n");
  await flushMicrotasks();

  assert.equal(slowCompileCalls, 0, "disposed session must not start a compile after guideReady resolves");
  assert.equal(
    raceSession.ownEvents().filter((e) => (e.type as string) === PLUGIN_RECORD_TYPE).length,
    0,
    "disposed session must not persist a record",
  );
  assert.deepEqual(raceController.resync(raceSession.id, 1, 1), { ok: false });

  raceController.dispose();
  await raceCtx.fiber.dispose();

  controller.dispose();
  await agentCtx.fiber.dispose();
});

test("Host interruption preserves partial text without done=true, and compile failure emits fallback without persisting", async () => {
  let shouldFail = false;
  const requests: AnswerCompileRequest[] = [];
  const compiler = {
    async getAuthoringGuide(): Promise<string> {
      return "# Writing the answer in LP-MDX\n";
    },
    async compile(request: AnswerCompileRequest): Promise<SurfaceArtifact> {
      requests.push(request);
      if (shouldFail) throw new Error("API 500");
      return makeAnswerArtifact(request);
    },
  };

  const controller = new AnswerHostController({
    isEnabled: () => true,
    getCompiler: () => compiler,
    getLocale: () => "en-US",
    minIntervalMs: 0,
  });

  const agentCtx = new Context();
  const session = Session.create(SessionId("session-interrupt-fail"));
  const agent = { ctx: agentCtx, session, id: session.id } as unknown as Agent;
  attachAnswerHostToAgent(agentCtx, agent, controller);

  const frames: AnswerStreamFrame[] = [];
  const ac = new AbortController();
  const reader = (async () => {
    for await (const frame of controller.subscribe(session.id, ac.signal)) {
      frames.push(frame);
    }
  })();

  const emitLastEvent = (event: SessionEvent) => {
    agentCtx.emit("session/event", session, event);
  };
  const persistedRecords = () =>
    session.ownEvents()
      .filter((event) => (event.type as string) === PLUGIN_RECORD_TYPE)
      .map((event) => event.data as unknown as PersistedAnswerRecord);

  // Interrupted turn after snapshot + update: must keep BOTH sentences (never roll back to snapshot 1) and never compile with done=true
  emitLastEvent(session.append("turn/start", { turn: 1 }));
  (agentCtx as any).emit("agent/assistant-stream", { agent, frame: { type: "start", turn: 1, step: 1 } });
  (agentCtx as any).emit("agent/assistant-stream", { agent, frame: { type: "chunk", chunk: { type: "text-delta", text: "First sentence." } } });
  await flushMicrotasks();
  (agentCtx as any).emit("agent/assistant-stream", { agent, frame: { type: "chunk", chunk: { type: "text-delta", text: " Second sentence." } } });
  await flushMicrotasks();
  assert.ok(frames.some((f) => f.kind === "snapshot" && f.turn === 1), "first sentence must emit snapshot");
  assert.ok(frames.some((f) => f.kind === "update" && f.turn === 1), "second sentence must emit update");

  const fullInterruptedText = "First sentence. Second sentence.";
  emitLastEvent(session.append("assistant/message", {
    turn: 1, step: 1, stream: [], interrupted: true,
    message: createAssistantMessage({ source: { provider: "test", model: "test" }, content: [{ type: "text", text: fullInterruptedText }] }),
  }, { surfaceOp: "append" }));
  await flushMicrotasks();

  assert.equal(requests.some((r) => r.done === true), false);
  const persistedAfterInterrupt = persistedRecords();
  assert.equal(persistedAfterInterrupt.length, 1);
  assert.equal(persistedAfterInterrupt[0].status, "interrupted");
  const persistedBody = (persistedAfterInterrupt[0].artifact.messages[0].createSurface as { components: Array<{ id: string; text?: string }> })
    .components.find((c) => c.id === "body")?.text;
  assert.equal(persistedBody, fullInterruptedText, "persisted interrupted record must keep all delivered updates");
  const completeInterruptFrame = frames.find((f) => f.kind === "complete" && f.turn === 1 && f.status === "interrupted");
  assert.ok(completeInterruptFrame && completeInterruptFrame.kind === "complete");
  const frameBody = (completeInterruptFrame.artifact.messages[0].createSurface as { components: Array<{ id: string; text?: string }> })
    .components.find((c) => c.id === "body")?.text;
  assert.equal(frameBody, fullInterruptedText, "interrupted complete frame must not roll back second sentence");
  assert.ok(completeInterruptFrame.revision >= 3, "interrupted snapshot revision must advance past delivered updates");

  // Compile failure turn: emits fallback frame and persists nothing
  shouldFail = true;
  emitLastEvent(session.append("turn/start", { turn: 2 }));
  (agentCtx as any).emit("agent/assistant-stream", { agent, frame: { type: "start", turn: 2, step: 1 } });
  emitLastEvent(session.append("assistant/message", {
    turn: 2, step: 1, stream: [],
    message: createAssistantMessage({ source: { provider: "test", model: "test" }, content: [{ type: "text", text: "Fallback text" }] }),
  }, { surfaceOp: "append" }));
  await flushMicrotasks();

  assert.equal(persistedRecords().length, 1, "failed compile must not persist a broken record");
  assert.ok(frames.some((f) => f.kind === "fallback" && f.turn === 2));

  // Stop after sentence 1 snapshot + debounced sentence 2 when interrupted compile fails:
  // must fall back to native Markdown without persisting a truncated sentence-1-only record.
  shouldFail = false;
  const debouncedController = new AnswerHostController({
    isEnabled: () => true,
    getCompiler: () => compiler,
    getLocale: () => "en-US",
    minIntervalMs: 5_000,
  });
  const debCtx = new Context();
  const debSession = Session.create(SessionId("session-interrupt-debounced-fail"));
  const debAgent = { ctx: debCtx, session: debSession, id: debSession.id } as unknown as Agent;
  attachAnswerHostToAgent(debCtx, debAgent, debouncedController);

  const debFrames: AnswerStreamFrame[] = [];
  const debAc = new AbortController();
  const debReader = (async () => {
    for await (const frame of debouncedController.subscribe(debSession.id, debAc.signal)) {
      debFrames.push(frame);
    }
  })();

  debCtx.emit("session/event", debSession, debSession.append("turn/start", { turn: 1 }));
  await flushMicrotasks();
  (debCtx as any).emit("agent/assistant-stream", { agent: debAgent, frame: { type: "start", turn: 1, step: 1 } });
  (debCtx as any).emit("agent/assistant-stream", { agent: debAgent, frame: { type: "chunk", chunk: { type: "text-delta", text: "First sentence." } } });
  await flushMicrotasks();
  assert.ok(debFrames.some((f) => f.kind === "snapshot" && f.turn === 1));

  // Second sentence arrives inside debounce window (no update compiled yet), then Stop compile fails.
  (debCtx as any).emit("agent/assistant-stream", { agent: debAgent, frame: { type: "chunk", chunk: { type: "text-delta", text: " Second sentence." } } });
  shouldFail = true;
  debCtx.emit("session/event", debSession, debSession.append("assistant/message", {
    turn: 1,
    step: 1,
    stream: [],
    interrupted: true,
    message: createAssistantMessage({
      source: { provider: "test", model: "test" },
      content: [{ type: "text", text: "First sentence. Second sentence." }],
    }),
  }, { surfaceOp: "append" }));
  await flushMicrotasks();

  assert.equal(
    debSession.ownEvents().filter((e) => (e.type as string) === PLUGIN_RECORD_TYPE).length,
    0,
    "interrupted compile failure must not persist a truncated snapshot",
  );
  assert.ok(
    debFrames.some((f) => f.kind === "fallback" && f.turn === 1 && f.reason === "interrupted_compile_failed"),
    "interrupted compile failure must fall back to native Markdown to preserve both sentences",
  );

  debAc.abort();
  await debReader;
  debouncedController.dispose();
  await debCtx.fiber.dispose();

  ac.abort();
  await reader;
  controller.dispose();
  await agentCtx.fiber.dispose();
});

test("Host final snapshot advances past delivered revisions when the final text diverges from the streamed chunks", async () => {
  const requests: AnswerCompileRequest[] = [];
  const compiler = {
    async getAuthoringGuide(): Promise<string> {
      return "# Writing the answer in LP-MDX\n";
    },
    async compile(request: AnswerCompileRequest): Promise<SurfaceArtifact> {
      requests.push(request);
      return makeAnswerArtifact(request);
    },
  };
  const controller = new AnswerHostController({
    isEnabled: () => true,
    getCompiler: () => compiler,
    getLocale: () => "en-US",
    minIntervalMs: 0,
  });
  const agentCtx = new Context();
  const session = Session.create(SessionId("session-diverged-final"));
  const agent = { ctx: agentCtx, session, id: session.id } as unknown as Agent;
  attachAnswerHostToAgent(agentCtx, agent, controller);

  const frames: AnswerStreamFrame[] = [];
  const ac = new AbortController();
  const reader = (async () => {
    for await (const frame of controller.subscribe(session.id, ac.signal)) frames.push(frame);
  })();

  agentCtx.emit("session/event", session, session.append("turn/start", { turn: 1 }));
  (agentCtx as any).emit("agent/assistant-stream", { agent, frame: { type: "start", turn: 1, step: 1 } });
  (agentCtx as any).emit("agent/assistant-stream", { agent, frame: { type: "chunk", chunk: { type: "text-delta", text: "First sentence." } } });
  await flushMicrotasks();
  (agentCtx as any).emit("agent/assistant-stream", { agent, frame: { type: "chunk", chunk: { type: "text-delta", text: " Second sentence." } } });
  await flushMicrotasks();
  const delivered = frames.flatMap((f) => (f.turn === 1 && (f.kind === "snapshot" || f.kind === "update") ? [f] : []));
  assert.ok(delivered.length >= 2, "streamed chunks must deliver a snapshot and an update");
  const deliveredRevision = Math.max(...delivered.map((f) => f.revision));

  // The final message joins two text blocks, so it is not an extension of the streamed text.
  const finalText = "First sentence.\nSecond sentence.";
  agentCtx.emit("session/event", session, session.append("assistant/message", {
    turn: 1, step: 1, stream: [],
    message: createAssistantMessage({
      source: { provider: "test", model: "test" },
      content: [{ type: "text", text: "First sentence." }, { type: "text", text: "Second sentence." }],
    }),
  }, { surfaceOp: "append" }));
  await flushMicrotasks();

  const complete = frames.find((f) => f.kind === "complete" && f.turn === 1);
  assert.ok(complete && complete.kind === "complete");
  assert.equal(complete.status, "done");
  assert.ok(complete.revision > deliveredRevision, "final snapshot must not be stale for the client");
  const body = (complete.artifact.messages[0].createSurface as { components: Array<{ id: string; text?: string }> })
    .components.find((c) => c.id === "body")?.text;
  assert.equal(body, finalText);
  const finalRequest = requests.find((r) => r.done === true);
  assert.ok(finalRequest);
  assert.equal(finalRequest.revision, complete.revision);

  ac.abort();
  await reader;
});

test("Host final compile failure on diverged text falls back, unless a newer stream replaced the step", async () => {
  const requests: AnswerCompileRequest[] = [];
  const pending: { rejectFinal?: (error: Error) => void } = {};
  const compiler = {
    async getAuthoringGuide(): Promise<string> {
      return "# Writing the answer in LP-MDX\n";
    },
    async compile(request: AnswerCompileRequest): Promise<SurfaceArtifact> {
      requests.push(request);
      if (request.done) {
        return new Promise<SurfaceArtifact>((_resolve, reject) => { pending.rejectFinal = reject; });
      }
      return makeAnswerArtifact(request);
    },
  };
  const controller = new AnswerHostController({
    isEnabled: () => true,
    getCompiler: () => compiler,
    getLocale: () => "en-US",
    minIntervalMs: 0,
  });
  const agentCtx = new Context();
  const session = Session.create(SessionId("session-diverged-failure"));
  const agent = { ctx: agentCtx, session, id: session.id } as unknown as Agent;
  attachAnswerHostToAgent(agentCtx, agent, controller);

  const frames: AnswerStreamFrame[] = [];
  const ac = new AbortController();
  const reader = (async () => {
    for await (const frame of controller.subscribe(session.id, ac.signal)) frames.push(frame);
  })();
  const records = () => session.ownEvents().filter((event) => (event.type as string) === PLUGIN_RECORD_TYPE);
  const streamTurn = async (turn: number) => {
    (agentCtx as any).emit("agent/assistant-stream", { agent, frame: { type: "start", turn, step: 1 } });
    (agentCtx as any).emit("agent/assistant-stream", { agent, frame: { type: "chunk", chunk: { type: "text-delta", text: "First sentence." } } });
    await flushMicrotasks();
  };
  const finishDiverged = async (turn: number) => {
    agentCtx.emit("session/event", session, session.append("assistant/message", {
      turn, step: 1, stream: [],
      message: createAssistantMessage({
        source: { provider: "test", model: "test" },
        content: [{ type: "text", text: "First sentence." }, { type: "text", text: "Second sentence." }],
      }),
    }, { surfaceOp: "append" }));
    await flushMicrotasks();
  };

  // The final compile fails: the live client falls back to Markdown and nothing is persisted.
  agentCtx.emit("session/event", session, session.append("turn/start", { turn: 1 }));
  await streamTurn(1);
  await finishDiverged(1);
  assert.ok(pending.rejectFinal, "diverged final text must be compiled with done=true");
  (pending.rejectFinal as (error: Error) => void)(new Error("API 500"));
  await flushMicrotasks();
  const fallback = frames.find((f) => f.kind === "fallback" && f.turn === 1);
  assert.ok(fallback && fallback.kind === "fallback");
  assert.equal(fallback.reason, "compile_failed");
  assert.equal(records().length, 0);

  // A newer stream for the same step replaces it while the final compile is pending: the failure
  // must not delete the newer step or tell the client to fall back.
  pending.rejectFinal = undefined;
  agentCtx.emit("session/event", session, session.append("turn/start", { turn: 2 }));
  await streamTurn(2);
  await finishDiverged(2);
  assert.ok(pending.rejectFinal);
  await streamTurn(2);
  const framesBefore = frames.length;
  (pending.rejectFinal as (error: Error) => void)(new Error("API 500"));
  await flushMicrotasks();
  assert.equal(frames.some((f) => f.kind === "fallback" && f.turn === 2), false);
  (agentCtx as any).emit("agent/assistant-stream", { agent, frame: { type: "chunk", chunk: { type: "text-delta", text: " More." } } });
  await flushMicrotasks();
  assert.ok(frames.slice(framesBefore).some((f) => f.turn === 2 && (f.kind === "snapshot" || f.kind === "update")),
    "the newer stream must keep streaming");

  ac.abort();
  await reader;
});

test("ClientAnswerStore isolates stale updates, handles fallback, hydrates persisted scripts, and assistant-step renders without duplicate prose", async () => {
  const built = await build({
    absWorkingDir: fileURLToPath(new URL("..", import.meta.url)),
    entryPoints: ["src/answer-client.tsx"],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    jsx: "automatic",
    loader: { ".css": "text" },
    external: [
      "react",
      "react/jsx-runtime",
      "react-dom",
      "zod",
      "@deepseek-ai/dsh-client-ui-primitives",
      "@deepseek-ai/dsh-client-ui-slots",
      "@deepseek-ai/dsh-client-store",
    ],
  });
  const mod = { exports: {} as Record<string, any> };
  const baseRequire = createRequire(import.meta.url);
  const primitives = {
    DisclosureRow: ({ title, open, children }: { title?: string; open?: boolean; children?: unknown }) =>
      createElement("div", { "data-disclosure": title, "data-open": String(Boolean(open)) }, children as any),
    IconThinkOutlineRegular: () => createElement("span", { "data-icon": "think" }),
    JsonBlock: ({ label }: { label: string }) => createElement("pre", null, label),
    MarkdownText: ({ text }: { text: string }) => createElement("div", { "data-native-md": "true" }, text),
    TextShimmer: ({ children }: { children?: unknown }) => createElement("span", null, children as any),
  };
  runInNewContext(built.outputFiles[0].text, {
    module: mod,
    exports: mod.exports,
    require(id: string) {
      if (id === "@deepseek-ai/dsh-client-ui-primitives") return primitives;
      return baseRequire(id);
    },
    URL,
    console,
    structuredClone,
    Object,
    TextEncoder,
    Buffer,
    AbortController,
    queueMicrotask,
    setTimeout,
    clearTimeout,
  });

  const { ClientAnswerStore, answerRecordDefinition, answerMessages, createAssistantStepView } = mod.exports;
  assert.deepEqual(Object.keys(answerMessages.en).sort(), Object.keys(answerMessages.zh).sort());

  const store = new ClientAnswerStore();
  const artifactT1 = makeAnswerArtifact({
    contract_version: CONTRACT_VERSION,
    request_id: "req.1",
    surface_id: "lp.sess.t1.s1",
    revision: 1,
    answer: "Turn 1 Surface text",
    done: true,
    locale: "en-US",
  });
  const artifactT2 = makeAnswerArtifact({
    contract_version: CONTRACT_VERSION,
    request_id: "req.2",
    surface_id: "lp.sess.t2.s1",
    revision: 1,
    answer: "Turn 2 Surface text",
    done: true,
    locale: "en-US",
  });

  store.applyFrame({
    kind: "snapshot",
    sessionId: "sess",
    turn: 1,
    step: 1,
    surfaceId: "lp.sess.t1.s1",
    revision: 1,
    status: "done",
    artifact: artifactT1,
  });
  store.applyFrame({
    kind: "snapshot",
    sessionId: "sess",
    turn: 2,
    step: 1,
    surfaceId: "lp.sess.t2.s1",
    revision: 1,
    status: "done",
    artifact: artifactT2,
  });

  // Stale streaming update for already-done Turn 1 must be ignored
  const staleDoneRes = store.applyFrame({
    kind: "update",
    sessionId: "sess",
    turn: 1,
    step: 1,
    surfaceId: "lp.sess.t1.s1",
    revision: 2,
    status: "streaming",
    update: {
      contract_version: CONTRACT_VERSION,
      surface_id: "lp.sess.t1.s1",
      base_revision: 1,
      revision: 2,
      messages: [],
    },
  });
  assert.equal(staleDoneRes?.status, "ignored");

  // Mismatched surfaceId targeting Turn 2 must fail with surface_mismatch and leave Turn 2 intact
  const mismatchRes = store.applyFrame({
    kind: "update",
    sessionId: "sess",
    turn: 2,
    step: 1,
    surfaceId: "lp.sess.t1.s1",
    revision: 2,
    status: "done",
    update: {
      contract_version: CONTRACT_VERSION,
      surface_id: "lp.sess.t1.s1",
      base_revision: 1,
      revision: 2,
      messages: [],
    },
  });
  assert.equal(mismatchRes?.status, "needs_snapshot");
  assert.equal(mismatchRes?.reason, "surface_mismatch");

  // Fallback removes Surface entry so client renders native MarkdownText
  store.applyFrame({
    kind: "fallback",
    sessionId: "sess",
    turn: 3,
    step: 1,
    surfaceId: "lp.sess.t3.s1",
    reason: "compile_failed",
  });
  assert.equal(store.getEntry("sess", 3, 1), undefined);

  // Persisted record projection + hydration carries scripts by asset_key
  const persistedRecord: PersistedAnswerRecord = {
    version: 1,
    turn: 4,
    step: 1,
    surfaceId: "lp.sess.t4.s1",
    status: "done",
    artifact: makeAnswerArtifact({
      contract_version: CONTRACT_VERSION,
      request_id: "req.4",
      surface_id: "lp.sess.t4.s1",
      revision: 1,
      answer: "Persisted answer",
      done: true,
      locale: "en-US",
    }, [{
      asset_key: "answer-script-persisted.js",
      media_type: "text/javascript",
      size_bytes: 12,
      sha256: "a".repeat(64),
      content_base64: Buffer.from("persisted-js").toString("base64"),
    }]),
  };
  const event = { type: PLUGIN_RECORD_TYPE, data: persistedRecord };
  const matched = answerRecordDefinition.match(event);
  assert.equal(matched?.id, "4:1");
  assert.equal(matched?.role, "start");
  const loc = answerRecordDefinition.buildLocationData({ state: persistedRecord }, "step");
  assert.equal(loc?.kind, "step");
  assert.equal(loc?.key, "littlepress-answer");
  const hydrated = store.ensureFromPersisted("sess", persistedRecord);
  assert.equal(hydrated?.scripts["answer-script-persisted.js"], Buffer.from("persisted-js").toString("base64"));

  // AssistantStepView: OFF turn renders native MarkdownText; ON turn renders single Surface host with 0 native MarkdownText; reasoning uses renderFactorySlot
  const AssistantStepView = createAssistantStepView(store);
  let factorySlotArgs: unknown = null;
  const renderFactorySlot = (name: string, props: unknown) => {
    factorySlotArgs = { name, props };
    return createElement("div", { "data-factory-reasoning": "true" }, (props as { text: string }).text);
  };

  const offHtml = renderToStaticMarkup(createElement(AssistantStepView, {
    sessionId: "sess",
    node: {
      kind: "assistant-step",
      location: { kind: "step", step: { data: { source: () => ({ subscribe: () => () => {}, getSnapshot: () => undefined }) } } },
      data: {
        turn: 9,
        step: 1,
        status: "settled",
        blocks: [{ kind: "text", text: "Native OFF prose" }],
      },
    },
    useDisclosure: () => ({ expanded: true, toggle: () => {} }),
    renderFactorySlot,
    t: (k: string) => k,
  }));
  assert.match(offHtml, /data-lp-mode="native-markdown"/);
  assert.match(offHtml, /data-native-md="true">Native OFF prose/);
  assert.doesNotMatch(offHtml, /data-lp-surface-host="true"/);

  const onHtml = renderToStaticMarkup(createElement(AssistantStepView, {
    sessionId: "sess",
    node: {
      kind: "assistant-step",
      location: { kind: "step", step: { data: { source: () => ({ subscribe: () => () => {}, getSnapshot: () => undefined }) } } },
      data: {
        turn: 1,
        step: 1,
        status: "settled",
        blocks: [
          { kind: "reasoning", text: "Step-by-step thought" },
          { kind: "text", text: "Turn 1 Surface text" },
        ],
      },
    },
    useDisclosure: () => ({ expanded: true, toggle: () => {} }),
    renderFactorySlot,
    t: (k: string) => k,
  }));
  assert.match(onHtml, /data-lp-mode="littlepress-surface"/);
  assert.match(onHtml, /data-lp-surface-host="true"/);
  assert.doesNotMatch(onHtml, /data-native-md="true"/, "ON turn must not duplicate prose in native MarkdownText");
  assert.match(onHtml, /data-factory-reasoning="true">Step-by-step thought/);
  assert.deepEqual(JSON.parse(JSON.stringify(factorySlotArgs)), {
    name: "conversation.chat.reasoning.content",
    props: { text: "Step-by-step thought", running: false },
  });

  // Client session retention: leaving a session aborts its stream and drops its cached artifacts/scripts,
  // while leaving other sessions intact; returning restores history from DSH persisted records.
  const streamStarts: string[] = [];
  const abortedSessions: string[] = [];
  store.setRemote({
    streamAnswer(sessionId: string, signal?: AbortSignal) {
      streamStarts.push(sessionId);
      return {
        async *[Symbol.asyncIterator]() {
          await new Promise<void>((resolve) => {
            if (signal?.aborted) {
              abortedSessions.push(sessionId);
              resolve();
              return;
            }
            signal?.addEventListener("abort", () => {
              abortedSessions.push(sessionId);
              resolve();
            }, { once: true });
          });
        },
      };
    },
    resyncAnswer: async () => ({ ok: true }),
    dispatchAction: async () => ({ ok: true }),
    readRuntimeAsset: async () => ({ ok: false }),
  });

  const releaseSess1 = store.retainSession("sess");
  const releaseSess2 = store.retainSession("sess");
  const releaseOther = store.retainSession("other-sess");
  assert.deepEqual(streamStarts, ["sess", "other-sess"]);
  assert.equal(store.hasActiveStream("sess"), true);
  assert.equal(store.hasActiveStream("other-sess"), true);

  store.applyFrame({
    kind: "snapshot",
    sessionId: "other-sess",
    turn: 1,
    step: 1,
    surfaceId: "lp.other.t1.s1",
    revision: 1,
    status: "done",
    artifact: makeAnswerArtifact({
      contract_version: CONTRACT_VERSION,
      request_id: "req.other",
      surface_id: "lp.other.t1.s1",
      revision: 1,
      answer: "Other session answer",
      done: true,
      locale: "en-US",
    }),
  });

  // Releasing one view while another is still mounted keeps the stream and entries alive.
  releaseSess1();
  await flushMicrotasks();
  assert.equal(store.hasActiveStream("sess"), true);
  assert.ok(store.getEntry("sess", 4, 1));

  // Releasing the last view for "sess" aborts its stream and drops its cached entries/scripts.
  releaseSess2();
  await flushMicrotasks();
  assert.equal(store.hasActiveStream("sess"), false);
  assert.deepEqual(abortedSessions, ["sess"]);
  assert.equal(store.getEntry("sess", 4, 1), undefined);
  assert.equal(store.getEntry("sess", 1, 1), undefined);
  // Other active session stays subscribed and cached.
  assert.equal(store.hasActiveStream("other-sess"), true);
  assert.ok(store.getEntry("other-sess", 1, 1));

  // Returning to "sess" re-subscribes and rehydrates from DSH's persisted record.
  const releaseSessAgain = store.retainSession("sess");
  const rehydrated = store.ensureFromPersisted("sess", persistedRecord);
  assert.equal(store.hasActiveStream("sess"), true);
  assert.equal(rehydrated?.scripts["answer-script-persisted.js"], Buffer.from("persisted-js").toString("base64"));

  releaseSessAgain();
  releaseOther();
  await flushMicrotasks();
  assert.deepEqual(abortedSessions, ["sess", "sess", "other-sess"]);

  // A stream that ends on its own (disconnect, Host error) while the session is still shown reconnects
  // with backoff and asks the Host to resync every step that is still streaming.
  const reconnectStore = new ClientAnswerStore();
  const reconnectStarts: string[] = [];
  const reconnectResyncs: string[] = [];
  const firstStreams = new Set<string>();
  reconnectStore.setRemote({
    streamAnswer(sessionId: string, signal?: AbortSignal) {
      reconnectStarts.push(sessionId);
      const first = !firstStreams.has(sessionId);
      firstStreams.add(sessionId);
      // "throws" fails synchronously, as a disconnected transport proxy may; the rest drop once.
      if (first && sessionId === "throws") throw new Error("transport closed");
      return {
        async *[Symbol.asyncIterator]() {
          if (first) throw new Error("connection lost");
          await new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve(), { once: true }));
        },
      };
    },
    resyncAnswer: async (sessionId: string, turn: number, step: number) => {
      reconnectResyncs.push(`${sessionId}:${turn}:${step}`);
      // The Host lost "gone"'s step (fell back while disconnected, or restarted).
      return { ok: true, value: { ok: sessionId !== "gone" } };
    },
    dispatchAction: async () => ({ ok: true }),
    readRuntimeAsset: async () => ({ ok: false }),
  });
  for (const sessionId of ["live", "gone"]) {
    reconnectStore.applyFrame({
      kind: "snapshot",
      sessionId,
      turn: 4,
      step: 1,
      surfaceId: artifactT1.surface_id,
      revision: artifactT1.revision,
      status: "streaming",
      artifact: artifactT1,
    });
  }
  const releaseLive = reconnectStore.retainSession("live");
  const releaseGone = reconnectStore.retainSession("gone");
  const releaseThrows = reconnectStore.retainSession("throws");
  const releaseLeft = reconnectStore.retainSession("left");
  await flushMicrotasks();
  for (const sessionId of ["live", "gone", "throws", "left"]) {
    assert.equal(reconnectStore.hasActiveStream(sessionId), false, `${sessionId}: the dropped stream must be gone`);
  }
  // Leaving a session while its reconnect is pending cancels the reconnect.
  releaseLeft();
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.deepEqual([...reconnectStarts].sort(), ["gone", "gone", "left", "live", "live", "throws", "throws"],
    "retained sessions reopen their streams; a released one does not");
  assert.equal(reconnectStore.hasActiveStream("live"), true);
  assert.equal(reconnectStore.hasActiveStream("throws"), true, "a synchronous transport error must not wedge the session");
  assert.equal(reconnectStore.hasActiveStream("left"), false);
  assert.deepEqual([...reconnectResyncs].sort(), ["gone:4:1", "live:4:1"], "streaming steps must resync after reconnecting");
  assert.equal(reconnectStore.getEntry("live", 4, 1)?.status, "streaming");
  // A fallen-back step is no longer served, so the view renders native Markdown instead of waiting.
  assert.equal(reconnectStore.getEntry("gone", 4, 1), undefined, "a step the Host no longer knows must stop streaming");
  releaseLive();
  releaseGone();
  releaseThrows();
  await flushMicrotasks();
  assert.equal(reconnectStore.hasActiveStream("live"), false);
});

test("ClientAnswerStore isolates 2.0.0 and 2.1.0 runtime asset caches and downloadExportedPng triggers a clean PNG download", async () => {
  const built = await build({
    absWorkingDir: fileURLToPath(new URL("..", import.meta.url)),
    entryPoints: ["src/answer-client.tsx"],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    jsx: "automatic",
    loader: { ".css": "text" },
    external: [
      "react",
      "react/jsx-runtime",
      "react-dom",
      "zod",
      "@deepseek-ai/dsh-client-ui-primitives",
      "@deepseek-ai/dsh-client-ui-slots",
      "@deepseek-ai/dsh-client-store",
    ],
  });
  const mod = { exports: {} as Record<string, any> };
  const baseRequire = createRequire(import.meta.url);
  const createdBlobs: Array<{ parts: unknown[]; type?: string }> = [];
  const revokedUrls: string[] = [];
  const clickedAnchors: Array<{ href: string; download: string; rel: string; removed: boolean; appended: boolean }> = [];

  class FakeBlob {
    readonly parts: unknown[];
    readonly type?: string;
    constructor(parts: unknown[], options?: { type?: string }) {
      this.parts = parts;
      this.type = options?.type;
      createdBlobs.push({ parts, type: options?.type });
    }
  }
  const fakeUrl = {
    createObjectURL: () => "blob:littlepress-export-1",
    revokeObjectURL: (url: string) => { revokedUrls.push(url); },
  };
  const fakeDocument = {
    body: {
      appendChild(node: { appended: boolean }) {
        node.appended = true;
      },
    },
    createElement(tag: string) {
      assert.equal(tag, "a");
      const anchor = {
        href: "",
        download: "",
        rel: "",
        style: { display: "" },
        appended: false,
        removed: false,
        click() {
          clickedAnchors.push({
            href: anchor.href,
            download: anchor.download,
            rel: anchor.rel,
            appended: anchor.appended,
            removed: anchor.removed,
          });
        },
        remove() {
          anchor.removed = true;
          const last = clickedAnchors.at(-1);
          if (last) last.removed = true;
        },
      };
      return anchor;
    },
  };

  runInNewContext(built.outputFiles[0].text, {
    module: mod,
    exports: mod.exports,
    require(id: string) {
      if (id === "@deepseek-ai/dsh-client-ui-primitives") return {};
      return baseRequire(id);
    },
    Blob: FakeBlob,
    URL: fakeUrl,
    document: fakeDocument,
    crypto: globalThis.crypto,
    console,
    structuredClone,
    Object,
    TextEncoder,
    Buffer,
    AbortController,
    queueMicrotask,
    setTimeout,
    clearTimeout,
  });

  const { ClientAnswerStore, declaredAegisUiVersion, downloadExportedPng } = mod.exports;
  const store = new ClientAnswerStore();
  const calls: string[] = [];
  let fail210Manifest = true;
  let fail210DisplayOnce = true;

  store.setRemote({
    streamAnswer: () => ({ async *[Symbol.asyncIterator]() {} }),
    resyncAnswer: async () => ({ ok: true, value: { ok: true } }),
    dispatchAction: async () => ({ ok: true }),
    async readRuntimeAsset(runtimeVersion: string, assetKey: string) {
      calls.push(`${runtimeVersion}/${assetKey}`);
      if (runtimeVersion === "2.1.0" && assetKey === "manifest.json" && fail210Manifest) {
        return { ok: false, error: "2.1.0 manifest unreadable" };
      }
      if (runtimeVersion === "2.1.0" && assetKey === "display.js" && fail210DisplayOnce) {
        fail210DisplayOnce = false;
        return { ok: false, error: "transient" };
      }
      const res = readBundledRuntimeAsset(runtimeVersion, assetKey);
      return { ok: true, value: res };
    },
  });

  // declaredAegisUiVersion accepts only allowlisted aegis-quickjs-ui versions.
  assert.equal(declaredAegisUiVersion({ runtime: { id: "aegis-quickjs-ui", version: "2.0.0" } }), "2.0.0");
  assert.equal(declaredAegisUiVersion({ runtime: { id: "aegis-quickjs-ui", version: "2.1.0" } }), "2.1.0");
  assert.equal(declaredAegisUiVersion({ runtime: { id: "aegis-quickjs-ui", version: "2.2.0" } }), "2.2.0");
  assert.equal(declaredAegisUiVersion({ runtime: { id: "aegis-quickjs-ui", version: "2.3.0" } }), "2.3.0");
  assert.equal(declaredAegisUiVersion({ runtime: { id: "aegis-quickjs-ui", version: "2.4.0" } }), null);
  // A real 2.2.0 program artifact pins the bundled manifest.
  const seedHill = JSON.parse(readFileSync(fileURLToPath(new URL("../../../../../ui-foundation/aegis/spec/runtime/aegis-quickjs-ui/2.2.0/example/seed-hill-artifact.json", import.meta.url)), "utf8"));
  assert.equal(declaredAegisUiVersion(seedHill), "2.2.0");
  assert.equal(
    seedHill.runtime.manifest_sha256,
    createHash("sha256").update(Buffer.from(readBundledRuntimeAsset("2.2.0", "manifest.json").base64, "base64")).digest("hex"),
  );
  assert.equal(declaredAegisUiVersion({ runtime: { id: "aegis-quickjs-2d", version: "1.0.0" } }), null);
  assert.equal(declaredAegisUiVersion(null), null);

  const expected200Sha = createHash("sha256")
    .update(Buffer.from(readBundledRuntimeAsset("2.0.0", "manifest.json").base64, "base64"))
    .digest("hex");
  const expected210Sha = createHash("sha256")
    .update(Buffer.from(readBundledRuntimeAsset("2.1.0", "manifest.json").base64, "base64"))
    .digest("hex");

  // Fault isolation: when 2.1.0 manifest fails, a 2.0.0 block still loads its own pin without touching 2.1.0.
  const pin200 = await store.installedUiRuntimePin("2.0.0");
  assert.equal(pin200.id, "aegis-quickjs-ui");
  assert.equal(pin200.version, "2.0.0");
  assert.equal(pin200.manifest_sha256, expected200Sha);
  assert.deepEqual(calls, ["2.0.0/manifest.json"], "loading a 2.0.0 pin must not fetch 2.1.0/manifest.json");

  // A 2.1.0 block fails while 2.1.0/manifest.json is broken, then recovers cleanly without poisoning retries.
  await assert.rejects(() => store.installedUiRuntimePin("2.1.0"), /Failed to read runtime asset 2\.1\.0\/manifest\.json/);
  fail210Manifest = false;
  const pin210 = await store.installedUiRuntimePin("2.1.0");
  assert.equal(pin210.id, "aegis-quickjs-ui");
  assert.equal(pin210.version, "2.1.0");
  assert.equal(pin210.manifest_sha256, expected210Sha);
  assert.notEqual(pin200.manifest_sha256, pin210.manifest_sha256);

  // Version-isolated asset cache: 2.0.0 and 2.1.0 display.js never collide, and a failed fetch does not poison retries.
  const display200 = await store.readRuntimeAsset("2.0.0", "display.js");
  await assert.rejects(() => store.readRuntimeAsset("2.1.0", "display.js"), /Failed to read runtime asset 2\.1\.0\/display\.js/);
  const display210 = await store.readRuntimeAsset("2.1.0", "display.js");
  assert.notEqual(Buffer.from(display200).toString("base64"), Buffer.from(display210).toString("base64"));

  // Repeated reads hit the per-version cache without additional remote calls.
  const callsBeforeCacheHit = calls.length;
  const display200Again = await store.readRuntimeAsset("2.0.0", "display.js");
  const display210Again = await store.readRuntimeAsset("2.1.0", "display.js");
  const pin200Again = await store.installedUiRuntimePin("2.0.0");
  const pin210Again = await store.installedUiRuntimePin("2.1.0");
  assert.equal(calls.length, callsBeforeCacheHit, "cached per-version assets and manifests must not refetch");
  assert.equal(Buffer.from(display200Again).toString("base64"), Buffer.from(display200).toString("base64"));
  assert.equal(Buffer.from(display210Again).toString("base64"), Buffer.from(display210).toString("base64"));
  assert.deepEqual(JSON.parse(JSON.stringify(pin200Again)), JSON.parse(JSON.stringify(pin200)));
  assert.deepEqual(JSON.parse(JSON.stringify(pin210Again)), JSON.parse(JSON.stringify(pin210)));

  // Unsupported runtime versions are rejected before calling the remote.
  await assert.rejects(() => store.readRuntimeAsset("1.0.0", "manifest.json"), /Unsupported runtime version/);
  assert.equal(calls.length, callsBeforeCacheHit);

  // downloadExportedPng creates an image/png Blob, triggers a hidden <a download>, removes it, and revokes the URL.
  const sampleBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  downloadExportedPng({ filename: "layered-sketch.png", mediaType: "image/png", bytes: sampleBytes });
  assert.equal(createdBlobs.length, 1);
  assert.equal(createdBlobs[0].type, "image/png");
  assert.deepEqual(Array.from(createdBlobs[0].parts[0] as Uint8Array), Array.from(sampleBytes));
  assert.deepEqual(clickedAnchors, [{
    href: "blob:littlepress-export-1",
    download: "layered-sketch.png",
    rel: "noopener",
    appended: true,
    removed: true,
  }]);
  await flushMicrotasks();
  assert.deepEqual(revokedUrls, ["blob:littlepress-export-1"]);

  store.dispose();
});

test("answer action handler leaves HTTPS citations to renderer default links while dispatching confirm and followUp", async () => {
  const built = await build({
    absWorkingDir: fileURLToPath(new URL("..", import.meta.url)),
    stdin: {
      contents: [
        'export { answerMessages, ClientAnswerStore, createAnswerActionHandler } from "./src/answer-client.tsx";',
        'export { createSurfaceStream, rendererStylePacks } from "@littlepress/web";',
        'export { rendererPrintMetadata, rendererRegistry, Surface } from "@littlepress/web/internal/dsh";',
      ].join("\n"),
      resolveDir: fileURLToPath(new URL("..", import.meta.url)),
      loader: "ts",
    },
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    jsx: "automatic",
    loader: { ".css": "text" },
    external: [
      "react",
      "react/jsx-runtime",
      "react-dom",
      "zod",
      "@deepseek-ai/dsh-client-ui-primitives",
      "@deepseek-ai/dsh-client-ui-slots",
      "@deepseek-ai/dsh-client-store",
    ],
  });
  const mod = { exports: {} as Record<string, any> };
  const baseRequire = createRequire(import.meta.url);
  runInNewContext(built.outputFiles[0].text, {
    module: mod,
    exports: mod.exports,
    require(id: string) {
      if (id === "@deepseek-ai/dsh-client-ui-primitives") return {};
      return baseRequire(id);
    },
    URL,
    console,
    structuredClone,
    Object,
    TextEncoder,
    Buffer,
    AbortController,
    queueMicrotask,
    setTimeout,
    clearTimeout,
  });

  const dispatched: Array<{
    sessionId: string;
    turn: number;
    step: number;
    surfaceId: string;
    actionName: string;
    payload: Record<string, unknown>;
  }> = [];
  const handler = mod.exports.createAnswerActionHandler(
    {
      async dispatchAction(
        sessionId: string,
        turn: number,
        step: number,
        surfaceId: string,
        actionName: string,
        payload: Record<string, unknown>,
      ) {
        dispatched.push({ sessionId, turn, step, surfaceId, actionName, payload });
        return { status: "succeeded" };
      },
    },
    { sessionId: "session-1", turn: 2, step: 0, surfaceId: "ans_sources_ui" },
  );

  // Only the Host-implemented events are accepted; openUrl and openSource stay declined.
  assert.equal(handler.canHandle({ kind: "event", name: CONFIRM_ACTION_NAME, payload: { id: "c1" } }), true);
  assert.equal(handler.canHandle({ kind: "event", name: FOLLOW_UP_EVENT, payload: { query: "More details" } }), true);
  assert.equal(
    handler.canHandle({ kind: "functionCall", name: "openUrl", payload: { url: "https://doc.rust-lang.org/book/" } }),
    false,
  );
  assert.equal(handler.canHandle({ kind: "event", name: OPEN_SOURCE_EVENT, payload: { sourceId: "s2" } }), false);
  assert.equal(handler.canHandle({ kind: "event", name: "unknown.event", payload: {} }), false);

  // Compile an answer with an HTTPS web source, a code source, and a follow-up button.
  const sources = answerSources([
    { name: "web_search", text: "Sources:\n- [The Rust Book](https://doc.rust-lang.org/book/) — Learn Rust." },
    { name: "read", text: "<path>/repo/src/main.ts</path>\n<type>file</type>\n<content>\n1: export const n = 1;\n</content>" },
  ]);
  const artifact = await createLocalAnswerCompiler().compile({
    contract_version: "1.0",
    request_id: "req_sources_ui",
    surface_id: "ans_sources_ui",
    revision: 1,
    answer: 'Read the book <cite source="s1"/> and source <cite source="s2"/>.\n\n<follow-up query="More details">More details</follow-up>',
    done: true,
    locale: "en",
    format: "lp-mdx",
    sources,
  });
  assert.deepEqual(artifact.diagnostics ?? [], []);

  const stream = mod.exports.createSurfaceStream();
  assert.equal(stream.snapshot(artifact).status, "applied");
  const html = renderToStaticMarkup(
    createElement(mod.exports.Surface, {
      stream,
      layout: "flow",
      frame: "none",
      registry: mod.exports.rendererRegistry,
      stylePacks: mod.exports.rendererStylePacks,
      componentMetadata: mod.exports.rendererPrintMetadata,
      actionHandler: handler,
    }),
  );
  // Because canHandle(openUrl) is false, SurfaceLink renders a native anchor rather than a Host-dispatched button.
  assert.match(html, /<a\b[^>]*href="https:\/\/doc\.rust-lang\.org\/book\/"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/);

  // Executing a follow-up forwards the event through the Host action store.
  const outcome = await handler.execute({
    id: "inv-1",
    action: { kind: "event", name: FOLLOW_UP_EVENT, payload: { query: "More details" } },
  });
  assert.deepEqual(outcome, { status: "succeeded" });
  assert.deepEqual(dispatched, [{
    sessionId: "session-1",
    turn: 2,
    step: 0,
    surfaceId: "ans_sources_ui",
    actionName: FOLLOW_UP_EVENT,
    payload: { query: "More details" },
  }]);

  // Client RPC fallback errors default to English and honor localized client messages.
  const store = new mod.exports.ClientAnswerStore();
  assert.equal(
    (await store.dispatchAction("session-1", 2, 0, "ans_sources_ui", FOLLOW_UP_EVENT, { query: "Next" })).message,
    "Host action bridge is unavailable.",
  );
  assert.equal(
    (await store.dispatchAction("session-1", 2, 0, "ans_sources_ui", FOLLOW_UP_EVENT, { query: "Next" }, {
      bridgeUnavailable: mod.exports.answerMessages.zh.actionBridgeUnavailable,
    })).message,
    "宿主操作通道暂不可用。",
  );
  store.dispose();
});
