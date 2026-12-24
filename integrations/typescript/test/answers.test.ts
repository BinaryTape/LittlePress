import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { AnswerCompileRequest, ActionEvent, JsonObject, SurfaceArtifact, SurfaceUpdate } from "@littlepress/contracts";

import { AnswerStream, answerHostSection, answerSystemPrompt, diffArtifacts, type AnswerPromptOptions } from "../src/answers.js";
import { validateContract } from "@littlepress/contracts";
import { CloudAnswerCompiler, CloudHttpError, CloudProtocolError } from "../src/cloud.js";
import * as sdk from "../src/index.js";
import { HostActionError, HostBridge } from "../src/host.js";
import { artifact as widgetArtifact, request as widgetRequest } from "./helpers.js";

const CATALOG = "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json";

function answer(revision: number, text: string, state: "streaming" | "done" = "streaming", extra: JsonObject[] = []): SurfaceArtifact {
  return {
    contract_version: "1.0",
    artifact_id: `answer.${revision}`,
    request_id: `ans_1.r${revision}`,
    run_id: `compile.${revision}`,
    surface_id: "ans_1",
    revision,
    protocol: widgetArtifact().protocol,
    catalog: { id: CATALOG, version: "1.0.0" },
    messages: [{
      version: "v1.0",
      createSurface: {
        surfaceId: "ans_1",
        catalogId: CATALOG,
        components: [
          { id: "root", component: "LPStack_Default", axis: "vertical", gap: "md", align: "stretch", justify: "start", wrap: false, children: ["b1", ...extra.map((c) => String(c.id))] },
          { id: "b1", component: "LPRichText_Default", role: "body", content: [{ text }], ...(state === "streaming" ? { streaming: true } : {}) },
          ...extra,
        ],
        dataModel: { runtimeState: { answerState: state } },
      },
    }] as unknown as JsonObject[],
    source: { id: "littlepress.answer-compiler", version: "0.1" },
    authoring: { id: "littlepress.answer-markdown", version: "0.1" },
  };
}

test("diffs carry only what changed, and nothing when nothing did", () => {
  assert.equal(diffArtifacts(answer(1, "Step"), answer(2, "Step")), null);
  const update = diffArtifacts(answer(1, "Step"), answer(2, "Step one")) as SurfaceUpdate;
  assert.equal(update.base_revision, 1);
  assert.equal(update.revision, 2);
  assert.deepEqual(update.messages.map((message) => Object.keys(message).filter((key) => key !== "version")[0]), ["updateComponents"]);
  const done = diffArtifacts(answer(2, "Step one"), answer(3, "Step one", "done")) as SurfaceUpdate;
  const writes = done.messages.flatMap((message) => (message.updateDataModel ? [message.updateDataModel] : []));
  assert.deepEqual(writes, [{ surfaceId: "ans_1", path: "/runtimeState/answerState", value: "done" }]);
  assert.equal(diffArtifacts(answer(3, "x"), { ...answer(4, "x"), surface_id: "other" }), "snapshot");
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => { resolve = yes; });
  return { promise, resolve };
}

test("one compile is in flight; the newest text goes next; updates build on what was handed out", async () => {
  const sent: AnswerCompileRequest[] = [];
  const replies: { resolve: (artifact: SurfaceArtifact) => void }[] = [];
  const compiler = {
    compile(request: AnswerCompileRequest) {
      sent.push(request);
      const reply = deferred<SurfaceArtifact>();
      replies.push(reply);
      return reply.promise;
    },
  };
  const tasks: (() => void)[] = [];
  const stream = new AnswerStream({ compiler, surfaceId: "ans_1", locale: "en", schedule: (run) => tasks.push(run) });
  const snapshots: SurfaceArtifact[] = [];
  const updates: SurfaceUpdate[] = [];
  stream.onSnapshot((artifact) => snapshots.push(artifact));
  stream.onUpdate((update) => updates.push(update));
  const flush = async () => {
    for (let round = 0; round < 3; round += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      while (tasks.length) tasks.shift()!();
    }
    await new Promise((resolve) => setImmediate(resolve));
  };

  stream.append("St");
  await flush();
  stream.append("ep ");
  stream.append("one");
  await flush();
  assert.equal(sent.length, 1, "a second compile waits for the first");
  replies[0].resolve(answer(1, "St"));
  await flush();
  assert.equal(snapshots.length, 1);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].answer, "Step one", "only the newest text is sent");
  replies[1].resolve(answer(2, "St"));
  await flush();
  assert.equal(updates.length, 0, "an unchanged result sends nothing");
  stream.append(".");
  await flush();
  replies[2].resolve(answer(3, "Step one."));
  await flush();
  assert.equal(updates.length, 1);
  assert.equal(updates[0].base_revision, 1, "the base is the last artifact handed out, not revision 2");

  const finished = stream.finish();
  await flush();
  assert.equal(sent.at(-1)!.done, true);
  replies.at(-1)!.resolve(answer(4, "Step one.", "done"));
  assert.equal((await finished).revision, 4);
  stream.resync();
  assert.equal(snapshots.at(-1)!.revision, 4);
  stream.cancel();
  stream.append("later text");
  await flush();
  assert.equal(sent.length, 4, "nothing is sent after cancel");
});

test("a Widget after the answer keeps its own action identity, and a different Widget is refused", async () => {
  const original = widgetArtifact();
  const create = original.messages[0].createSurface as unknown as { components: JsonObject[] };
  const moved = create.components.map((component) => {
    const copy = JSON.parse(JSON.stringify(component)) as Record<string, unknown>;
    copy.id = `w.${String(component.id)}`;
    if (Array.isArray(copy.children)) copy.children = (copy.children as string[]).map((child) => `w.${child}`);
    if (copy.children && typeof copy.children === "object" && !Array.isArray(copy.children)) {
      const template = copy.children as Record<string, unknown>;
      template.componentId = `w.${String(template.componentId)}`;
    }
    return copy as JsonObject;
  });
  const host = new HostBridge();
  let received: ActionEvent | undefined;
  host.register("reservation.slot.select", (event) => { received = event; return { accepted: true }; });
  const bridge = host.attachAnswer(answer(5, "Start with these options.", "done", moved), { request: widgetRequest(), artifact: original });
  await bridge.dispatch({ invocationId: "invoke_answer_1", actionName: "reservation.slot.select", itemId: "slot_1945", payload: { item_id: "slot_1945" } });
  assert.equal(received?.request_id, widgetRequest().request_id);
  assert.equal(received?.run_id, original.run_id);
  assert.equal(received?.surface_id, original.surface_id);
  assert.equal(received?.revision, original.revision);
  assert.throws(() => host.attachAnswer(answer(5, "Start with these options.", "done", moved.slice(1)), { request: widgetRequest(), artifact: original }), HostActionError);
});

function createOf(artifact: SurfaceArtifact): Record<string, any> {
  return artifact.messages[0].createSurface as Record<string, any>;
}

test("a field that becomes null is written with its parent, since a null write deletes", () => {
  const previous = answer(1, "Step one", "done");
  createOf(previous).dataModel.data = { choice: "A", title: "Available" };
  const next = structuredClone(previous);
  next.revision = 2;
  createOf(next).dataModel.data.choice = null;
  const update = diffArtifacts(previous, next) as SurfaceUpdate;
  assert.deepEqual(update.messages.map((message) => message.updateDataModel), [
    { surfaceId: "ans_1", path: "/data", value: { choice: null, title: "Available" } },
  ]);
  // At the root that would be a write of the whole model, which a done answer refuses.
  const rootNull = structuredClone(previous);
  rootNull.revision = 2;
  createOf(rootNull).dataModel.data = null;
  assert.equal(diffArtifacts(previous, rootNull), "snapshot");
});

test("a change of renderer hints is sent as a snapshot, not lost from the diff", () => {
  const previous = answer(1, "Step one");
  createOf(previous).metadata = { extensions: { littlepress: { mode: "light" } } };
  const next = structuredClone(previous);
  next.revision = 2;
  createOf(next).metadata.extensions.littlepress.mode = "dark";
  assert.equal(diffArtifacts(previous, next), "snapshot");
});

test("the default request id fits a surface id of the longest valid length", async () => {
  const surfaceId = "s".repeat(160);
  const sent: AnswerCompileRequest[] = [];
  const compiler = { compile(request: AnswerCompileRequest) {
    sent.push(request);
    return Promise.resolve({ ...answer(request.revision, "", "done"), request_id: request.request_id, surface_id: surfaceId });
  } };
  const stream = new AnswerStream({ compiler, surfaceId, locale: "en-US", minIntervalMs: 0 });
  await stream.finish();
  assert.equal(sent[0].request_id.length, 160);
  assert.ok(sent[0].request_id.endsWith(".r1"));
});

test("an answer is checked against the Widget's final components, after its later updates", () => {
  const widget = widgetArtifact();
  const create = widget.messages[0].createSurface as unknown as { components: JsonObject[] };
  const refreshed = { ...create.components[1], label: "Refreshed" } as JsonObject;
  widget.messages.push({ version: "v1.0", updateComponents: { surfaceId: widget.surface_id, components: [refreshed] } } as unknown as JsonObject);
  const moved = [...create.components.slice(0, 1), refreshed].map((component) => {
    const copy = JSON.parse(JSON.stringify(component)) as Record<string, unknown>;
    copy.id = `w.${String(component.id)}`;
    if (Array.isArray(copy.children)) copy.children = (copy.children as string[]).map((child) => `w.${child}`);
    if (copy.children && typeof copy.children === "object" && !Array.isArray(copy.children)) {
      const template = copy.children as Record<string, unknown>;
      template.componentId = `w.${String(template.componentId)}`;
    }
    return copy as JsonObject;
  });
  const rest = create.components.slice(2).map((component) => {
    const copy = JSON.parse(JSON.stringify(component)) as Record<string, unknown>;
    copy.id = `w.${String(component.id)}`;
    return copy as JsonObject;
  });
  assert.doesNotThrow(() => new HostBridge().attachAnswer(answer(5, "Start with these options.", "done", [...moved, ...rest]), { request: widgetRequest(), artifact: widget }));
});

test("an id inside a Widget's own values is not taken for a component id", () => {
  const widget = widgetArtifact();
  const create = widget.messages[0].createSurface as unknown as { components: JsonObject[] };
  // A business value that happens to start with `w.`, as a customer id might.
  const button = { id: "pick", component: "lp.button", label: "Pick",
    tapAction: { event: { name: "reservation.slot.select", context: { id: "w.customer-17" } } } } as unknown as JsonObject;
  const root = { ...create.components[0], children: [...((create.components[0].children as string[]) ?? []), "pick"] } as JsonObject;
  create.components = [root, ...create.components.slice(1), button];
  const moved = create.components.map((component) => {
    const copy = JSON.parse(JSON.stringify(component)) as Record<string, unknown>;
    copy.id = `w.${String(component.id)}`;
    if (Array.isArray(copy.children)) copy.children = (copy.children as string[]).map((child) => `w.${child}`);
    if (copy.children && typeof copy.children === "object" && !Array.isArray(copy.children)) {
      const template = copy.children as Record<string, unknown>;
      template.componentId = `w.${String(template.componentId)}`;
    }
    return copy as JsonObject;
  });
  assert.doesNotThrow(() => new HostBridge().attachAnswer(answer(5, "Start with these options.", "done", moved), { request: widgetRequest(), artifact: widget }));
  // A child left outside `w.` points into the answer, not the Widget: refused.
  const stray = moved.map((component) => component.id === "w.root" ? { ...component, children: ["b1"] } as JsonObject : component);
  assert.throws(() => new HostBridge().attachAnswer(answer(5, "Start with these options.", "done", stray), { request: widgetRequest(), artifact: widget }), HostActionError);
});

test("a compile call posts the request and checks that the artifact belongs to it", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const reply = (body: unknown, status = 200) => async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  };
  const request: AnswerCompileRequest = {
    contract_version: "1.0", request_id: "ans_1.r1", surface_id: "ans_1", revision: 1, answer: "Step", done: false, locale: "en",
  };
  const compiler = new CloudAnswerCompiler({ baseUrl: "https://cloud.example.test", apiToken: "token_1", fetch: reply(answer(1, "Step")) });
  assert.equal((await compiler.compile(request)).revision, 1);
  assert.equal(calls[0].url, "https://cloud.example.test/v1/answers/compile");
  assert.equal((calls[0].init.headers as Record<string, string>).Authorization, "Bearer token_1");
  const wrong = new CloudAnswerCompiler({ baseUrl: "https://cloud.example.test", fetch: reply(answer(2, "Step")) });
  await assert.rejects(wrong.compile(request), CloudProtocolError);
  const refused = new CloudAnswerCompiler({ baseUrl: "https://cloud.example.test", fetch: reply({ error: { code: "validation", message: "The answer exceeds 200 KiB.", retryable: false, details: [] } }, 422) });
  await assert.rejects(refused.compile(request), (error: unknown) => error instanceof CloudHttpError && error.status === 422 && /200 KiB/u.test(error.message));
});

test("the authoring guide is read once over GET and checked", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const reply = (body: unknown, status = 200) => async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  };
  const guide = "# Writing the answer in LP-MDX\n";
  const compiler = new CloudAnswerCompiler({ baseUrl: "https://cloud.example.test", apiToken: "token_1", fetch: reply({ format: "lp-mdx", guide, sha256: "x" }) });
  assert.equal(await compiler.getAuthoringGuide(), guide);
  assert.equal(calls[0].url, "https://cloud.example.test/v1/answers/authoring-guide");
  assert.equal(calls[0].init.method, "GET");
  assert.equal((calls[0].init.headers as Record<string, string>).Authorization, "Bearer token_1");
  for (const body of [{ format: "markdown", guide }, { format: "lp-mdx", guide: "" }, ["no"]]) {
    await assert.rejects(new CloudAnswerCompiler({ baseUrl: "https://cloud.example.test", fetch: reply(body) }).getAuthoringGuide(), CloudProtocolError);
  }
  const refused = new CloudAnswerCompiler({ baseUrl: "https://cloud.example.test", fetch: reply({ error: { code: "unauthorized", message: "Bearer token missing.", retryable: false, details: [] } }, 401) });
  await assert.rejects(refused.getAuthoringGuide(), (error: unknown) => error instanceof CloudHttpError && error.status === 401);
});

test("the Host's section is the same text the Python SDK writes, and follows the guide", () => {
  const fixture = hostSectionFixture();
  assert.ok(fixture.cases.length >= 3);
  for (const { name, input, expected } of fixture.cases) assert.equal(answerHostSection(input), expected, name);
  const { input, expected } = fixture.cases[1];
  assert.equal(answerSystemPrompt("# Guide\n\n", input), `# Guide\n\n${expected}`);
  assert.equal(sdk.answerSystemPrompt, answerSystemPrompt);
});

function hostSectionFixture() {
  return JSON.parse(readFileSync(new URL("./fixtures/answer-host-section.json", import.meta.url), "utf8")) as {
    cases: { name: string; input: AnswerPromptOptions; expected: string }[];
    invalid_exports: string[][];
  };
}

function compileRequest(exports: string[]): AnswerCompileRequest {
  return { contract_version: "1.0", request_id: "ans_1.r1", surface_id: "ans_1", revision: 1, answer: "", done: false, locale: "en", exports };
}

test("an export path the compile would refuse fails in the Host's section, as it does in the Python SDK", () => {
  const { invalid_exports: invalid } = hostSectionFixture();
  assert.ok(invalid.length >= 5);
  for (const exports of invalid) {
    assert.throws(() => answerHostSection({ exports }), /exports/u, JSON.stringify(exports));
    assert.notDeepEqual(validateContract("AnswerCompileRequest", compileRequest(exports)), [], JSON.stringify(exports));
  }
  const longest = `/data/${"é".repeat(506)}`;
  const section = answerHostSection({ exports: [longest, "/data/a~0b~1c"] });
  assert.ok(section.includes(`- \`${longest}\``) && section.includes("- `/data/a~0b~1c`"));
  assert.deepEqual(validateContract("AnswerCompileRequest", compileRequest([longest, "/data/a~0b~1c"])), []);
  assert.throws(() => answerHostSection({ exports: "/data/points" as unknown as string[] }), /not one path/u);
});

test("an LP-MDX stream sends its exports with every compile", async () => {
  const sent: AnswerCompileRequest[] = [];
  const tasks: (() => void)[] = [];
  const compiler = { compile: (request: AnswerCompileRequest) => { sent.push(request); return Promise.resolve(answer(request.revision, request.answer, request.done ? "done" : "streaming")); } };
  const exports = ["/data/points", "/data/table/rows"];
  const stream = new AnswerStream({
    compiler, surfaceId: "ans_1", locale: "en-US", format: "lp-mdx", data: { points: [], table: { rows: [] } }, exports,
    minIntervalMs: 0, schedule: (run) => tasks.push(run),
  });
  stream.append("Here.");
  tasks.shift()!();
  await new Promise((resolve) => setImmediate(resolve));
  const finished = stream.finish();
  tasks.shift()!();
  await finished;
  assert.equal(sent.length, 2);
  for (const request of sent) assert.deepEqual(request.exports, ["/data/points", "/data/table/rows"]);
  assert.deepEqual(validateContract("AnswerCompileRequest", sent[0]), []);
});

test("the package exports the stream, not the diff behind it or the HTTP error helper", () => {
  assert.equal(typeof sdk.AnswerStream, "function");
  assert.equal(typeof sdk.CloudAnswerCompiler, "function");
  assert.equal("diffArtifacts" in sdk, false);
  assert.equal("httpError" in sdk, false);
});

test("a Widget refreshed after the answer reaches the app as an update it takes, and its actions follow", async () => {
  const { createSurfaceStream } = await import("@littlepress/web");
  const widget = widgetArtifact();
  const moved = (widget.messages[0].createSurface as unknown as { components: JsonObject[] }).components.map((component) => {
    const copy = JSON.parse(JSON.stringify(component)) as Record<string, unknown>;
    copy.id = `w.${String(component.id)}`;
    if (Array.isArray(copy.children)) copy.children = (copy.children as string[]).map((child) => `w.${child}`);
    return copy as JsonObject;
  });
  const final = answer(2, "Start with these options.", "done", moved);
  (createOf(final).dataModel as Record<string, unknown>).data = { title: "Available" };
  const replies = [answer(1, "Start with these options."), final];
  const compiler = { compile: (request: AnswerCompileRequest) => Promise.resolve({ ...replies[request.revision - 1], request_id: request.request_id }) };
  const stream = new AnswerStream({ compiler, surfaceId: "ans_1", locale: "en", widget, minIntervalMs: 0, schedule: (run) => run() });
  const app = createSurfaceStream();
  stream.onSnapshot((artifact) => app.snapshot(artifact));
  const results: unknown[] = [];
  stream.onUpdate((update) => results.push(app.update(update)));
  assert.throws(() => stream.refreshWidget(widget), /finished answer/u);
  stream.append("Start with these options.");
  await new Promise((resolve) => setImmediate(resolve));
  const done = await stream.finish();
  assert.equal(app.getRevision(), done.revision);

  // What the Host's updateData returns: the same Widget, its data refreshed, a newer revision.
  const refreshed = JSON.parse(JSON.stringify(widget)) as SurfaceArtifact;
  refreshed.revision = 1;
  (createOf(refreshed).dataModel as Record<string, unknown>).data = { title: "Two left" };
  const body = JSON.stringify(app.getState()!.components.b1);
  const update = stream.refreshWidget(refreshed) as SurfaceUpdate;
  assert.equal(update.base_revision, done.revision, "built on the last revision handed out");
  assert.ok(update.messages.every((message) => String((message.updateDataModel as { path: string }).path).startsWith("/data")));
  assert.deepEqual(results.at(-1), { status: "applied", revision: done.revision + 1 });
  assert.deepEqual((app.getState()!.dataModel as { data: unknown }).data, { title: "Two left" });
  assert.equal(JSON.stringify(app.getState()!.components.b1), body, "the answer text stays as it was");
  // A late or repeated copy of the update changes nothing.
  assert.deepEqual(app.update(update), { status: "ignored", revision: done.revision + 1 });
  assert.equal(stream.refreshWidget(refreshed), null, "the same data again sends nothing");
  stream.resync();
  assert.equal(app.getRevision(), done.revision + 1, "a resync hands out the refreshed answer");

  // The refreshed Widget's actions carry its own new revision.
  const host = new HostBridge();
  let received: ActionEvent | undefined;
  host.register("reservation.slot.select", (event) => { received = event; return { accepted: true }; });
  const latest = answer(3, "Start with these options.", "done", moved);
  await host.attachAnswer(latest, { request: widgetRequest(), artifact: refreshed })
    .dispatch({ invocationId: "invoke_refresh_1", actionName: "reservation.slot.select", itemId: "slot_1945", payload: { item_id: "slot_1945" } });
  assert.equal(received?.revision, 1);
  assert.throws(() => stream.refreshWidget({ ...refreshed, surface_id: "another_widget" }), /Widget this answer/u);
});

test("a refresh folds the Widget's data by the renderer's pointer rules, and only a newer one of the same Widget counts", async () => {
  const { createSurfaceStream } = await import("@littlepress/web");
  const widget = widgetArtifact();
  (createOf(widget).dataModel as Record<string, unknown>).data = { rows: [{ title: "Old" }] };
  const final = answer(1, "Start with these options.", "done");
  (createOf(final).dataModel as Record<string, unknown>).data = { rows: [{ title: "Old" }] };
  const compiler = { compile: (request: AnswerCompileRequest) => Promise.resolve({ ...final, revision: request.revision, request_id: request.request_id }) };
  const stream = new AnswerStream({ compiler, surfaceId: "ans_1", locale: "en", widget, minIntervalMs: 0, schedule: (run) => run() });
  const app = createSurfaceStream();
  stream.onSnapshot((artifact) => app.snapshot(artifact));
  stream.onUpdate((update) => app.update(update));
  await stream.finish();
  const data = () => (app.getState()!.dataModel as { data: unknown }).data;
  const refreshed = (revision: number, ...writes: [string, unknown][]) => {
    const copy = JSON.parse(JSON.stringify(widget)) as SurfaceArtifact;
    copy.revision = revision;
    for (const [path, value] of writes) {
      copy.messages.push({ version: "v1.0", updateDataModel: { surfaceId: widget.surface_id, path, value } } as unknown as JsonObject);
    }
    return copy;
  };

  // `-` appends to an array; a missing container under a number token is an array.
  stream.refreshWidget(refreshed(1, ["/data/rows/-", { title: "New" }], ["/data/picks/0/title", "First"]));
  assert.deepEqual(data(), { rows: [{ title: "Old" }, { title: "New" }], picks: [{ title: "First" }] });
  const shown = app.getRevision();
  // A late or repeated refresh, or another run's Widget with the same surface name, sends nothing.
  assert.equal(stream.refreshWidget(refreshed(1, ["/data/rows", []])), null);
  assert.equal(stream.refreshWidget(refreshed(0)), null);
  assert.throws(() => stream.refreshWidget({ ...refreshed(2), run_id: "run.other", request_id: "req.other" }), /Widget this answer/u);
  assert.equal(app.getRevision(), shown);
  assert.deepEqual(data(), { rows: [{ title: "Old" }, { title: "New" }], picks: [{ title: "First" }] });
});

test("a Widget whose data becomes null keeps a null, not a missing key", async () => {
  const widget = widgetArtifact();
  const final = answer(1, "Start with these options.", "done");
  (createOf(final).dataModel as Record<string, unknown>).data = { title: "Available" };
  const compiler = { compile: (request: AnswerCompileRequest) => Promise.resolve({ ...final, revision: request.revision, request_id: request.request_id }) };
  const stream = new AnswerStream({ compiler, surfaceId: "ans_1", locale: "en", widget, minIntervalMs: 0, schedule: (run) => run() });
  const snapshots: SurfaceArtifact[] = [];
  stream.onSnapshot((artifact) => snapshots.push(artifact));
  await stream.finish();
  const refreshed = JSON.parse(JSON.stringify(widget)) as SurfaceArtifact;
  refreshed.revision = 1;
  (createOf(refreshed).dataModel as Record<string, unknown>).data = null;
  // A root field that becomes null cannot be an update (a null write deletes): a snapshot.
  assert.equal(stream.refreshWidget(refreshed), null);
  const model = createOf(snapshots.at(-1)!).dataModel as Record<string, unknown>;
  assert.ok("data" in model && model.data === null);
});

test("a Widget refresh changes only the Widget's keys and keeps an LP-MDX answer's own data", async () => {
  const { createSurfaceStream } = await import("@littlepress/web");
  const widget = widgetArtifact();
  const final = answer(1, "Agree first.", "done");
  (createOf(final).dataModel as Record<string, unknown>).data = { agree: false, title: "Available" };
  const sent: AnswerCompileRequest[] = [];
  const compiler = { compile: (request: AnswerCompileRequest) => { sent.push(request); return Promise.resolve({ ...final, request_id: request.request_id }); } };
  const stream = new AnswerStream({
    compiler, surfaceId: "ans_1", locale: "en-US", widget, format: "lp-mdx", data: { agree: false },
    minIntervalMs: 0, schedule: (run) => run(),
  });
  const app = createSurfaceStream();
  stream.onSnapshot((artifact) => app.snapshot(artifact));
  stream.onUpdate((update) => app.update(update));
  await stream.finish();
  assert.equal(sent[0].format, "lp-mdx");
  assert.deepEqual(sent[0].data, { agree: false });

  const withData = (data: unknown, revision: number): SurfaceArtifact => {
    const copy = JSON.parse(JSON.stringify(widget)) as SurfaceArtifact;
    copy.revision = revision;
    const model = createOf(copy).dataModel as Record<string, unknown>;
    if (data === undefined) delete model.data; else model.data = data;
    return copy;
  };
  const update = stream.refreshWidget(withData({ title: "Two left" }, 1)) as SurfaceUpdate;
  assert.deepEqual(update.messages.map((message) => message.updateDataModel), [
    { surfaceId: "ans_1", path: "/data/title", value: "Two left" },
  ]);
  assert.deepEqual((app.getState()!.dataModel as { data: unknown }).data, { agree: false, title: "Two left" });

  // A refreshed Widget that would take one of the answer's keys is refused, and nothing changes.
  assert.throws(() => stream.refreshWidget(withData({ title: "x", agree: true }, 2)), /\/data\/agree/u);
  assert.throws(() => stream.refreshWidget(withData(["not", "an", "object"], 2)), /replace the answer/u);
  // A Widget that drops its data leaves the answer's keys where they are.
  const emptied = stream.refreshWidget(withData(undefined, 2)) as SurfaceUpdate;
  assert.deepEqual(emptied.messages.map((message) => message.updateDataModel), [
    { surfaceId: "ans_1", path: "/data/title", value: null },
  ]);
  assert.deepEqual((app.getState()!.dataModel as { data: unknown }).data, { agree: false });
});

test("a Markdown stream sends no LP-MDX fields", async () => {
  const sent: AnswerCompileRequest[] = [];
  const compiler = { compile: (request: AnswerCompileRequest) => { sent.push(request); return Promise.resolve({ ...answer(1, "x", "done"), request_id: request.request_id }); } };
  const stream = new AnswerStream({ compiler, surfaceId: "ans_1", locale: "en-US", minIntervalMs: 0, schedule: (run) => run() });
  await stream.finish();
  assert.ok(!("format" in sent[0]) && !("actions" in sent[0]) && !("data" in sent[0]) && !("exports" in sent[0]));
});

/** `artifact` with an LP-MDX script block after its text, and that block's program. */
function withScriptBlock(artifact: SurfaceArtifact, program: string): SurfaceArtifact {
  const bytes = Buffer.from(program);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const key = `answer-script-${digest.slice(0, 32)}.js`;
  const next = JSON.parse(JSON.stringify(artifact)) as SurfaceArtifact;
  const create = createOf(next);
  create.components[0].children.push("b2");
  create.components.push({
    id: "b2", component: "LPAegisBlock_Default",
    fallback: { strategy: "replace_with_text", text: "A counter." },
    artifact: {
      schema_version: "1.0", artifact_id: key.slice(0, -3), artifact_revision: 1, bridge_version: 1,
      runtime: { id: "aegis-quickjs-ui", version: "2.0.0", manifest_sha256: "a".repeat(64) },
      source: { asset_key: key, media_type: "text/javascript", size_bytes: bytes.length, sha256: digest },
      dependencies: [], inputs: {}, outputs: {}, required_actions: [], client_effects: [], fallback: { text: "A counter." },
    },
  });
  next.scripts = [{ asset_key: key, media_type: "text/javascript", size_bytes: bytes.length, sha256: digest, content_base64: bytes.toString("base64") }];
  return next;
}

for (const blockAt of ["streaming", "done"] as const) {
  test(`a script block reaches the Host together with its program (block while ${blockAt})`, async () => {
    const sent: AnswerCompileRequest[] = [];
    const replies: { resolve: (artifact: SurfaceArtifact) => void }[] = [];
    const compiler = {
      compile(request: AnswerCompileRequest) {
        sent.push(request);
        const reply = deferred<SurfaceArtifact>();
        replies.push(reply);
        return reply.promise;
      },
    };
    const tasks: (() => void)[] = [];
    const stream = new AnswerStream({ compiler, surfaceId: "ans_1", locale: "en", format: "lp-mdx", schedule: (run) => tasks.push(run) });
    const flush = async () => {
      for (let round = 0; round < 3; round += 1) {
        await new Promise((resolve) => setImmediate(resolve));
        while (tasks.length) tasks.shift()!();
      }
      await new Promise((resolve) => setImmediate(resolve));
    };
    // The Host stores every program it is handed, and no frame may need one it has not stored.
    const stored = new Map<string, string>();
    const frames: ["snapshot" | "update", SurfaceArtifact | SurfaceUpdate][] = [];
    const check = (components: Record<string, any>[]) => {
      for (const component of components) {
        if (component.component === "LPAegisBlock_Default") {
          assert.ok(stored.has(component.artifact.source.asset_key), "a block came before its program");
        }
      }
    };
    stream.onSnapshot((artifact) => {
      for (const script of artifact.scripts ?? []) stored.set(script.asset_key, Buffer.from(script.content_base64, "base64").toString());
      check(createOf(artifact).components);
      frames.push(["snapshot", artifact]);
    });
    stream.onUpdate((update) => {
      check(update.messages.flatMap((message) => ((message as Record<string, any>).updateComponents?.components ?? [])));
      frames.push(["update", update]);
    });

    stream.append("Here is a counter.");
    await flush();
    replies[0].resolve(answer(1, "Here is a counter."));
    await flush();
    if (blockAt === "streaming") {
      stream.append(" <script-block>…</script-block>");
      await flush();
      replies[1].resolve(withScriptBlock(answer(2, "Here is a counter."), ";count();"));
      await flush();
    }
    const finished = stream.finish();
    await flush();
    const final = withScriptBlock(answer(sent.length, "Here is a counter.", "done"), ";count();");
    replies.at(-1)!.resolve(final);
    assert.deepEqual((await finished).scripts, final.scripts);
    assert.deepEqual(frames.map(([kind]) => kind), blockAt === "streaming" ? ["snapshot", "snapshot", "update"] : ["snapshot", "snapshot"]);
    assert.deepEqual([...stored.values()], [";count();"]);
    if (blockAt === "done") {
      assert.equal(createOf(frames.at(-1)![1] as SurfaceArtifact).dataModel.runtimeState.answerState, "done");
    }
  });
}

function pacedStream(clock: { now: number }) {
  const delays: number[] = [];
  const tasks: (() => void)[] = [];
  const replies: { resolve: (artifact: SurfaceArtifact) => void; reject: (error: Error) => void }[] = [];
  const compiler = {
    compile: (request: AnswerCompileRequest) => new Promise<SurfaceArtifact>((resolve, reject) => {
      replies.push({ resolve, reject });
      void request;
    }),
  };
  const stream = new AnswerStream({
    compiler, surfaceId: "ans_1", locale: "en", minIntervalMs: 150, now: () => clock.now,
    schedule: (run, delay) => { delays.push(delay); tasks.push(run); },
  });
  return { stream, delays, tasks, replies };
}

test("a slow compile spaces out the next one", async () => {
  const clock = { now: 0 };
  const { stream, delays, tasks, replies } = pacedStream(clock);
  stream.append("One");
  tasks.shift()!();
  clock.now = 800; // this compile took 800 ms
  stream.append(" two");
  replies.shift()!.resolve(answer(1, "One"));
  await new Promise((resolve) => setImmediate(resolve));
  // Started at 0, took 800 ms: the next starts at 2 x 800 ms = 1 600 ms, 800 ms from now, not 150 ms after the start.
  assert.deepEqual(delays, [0, 800]);
  clock.now = 1_600;
  tasks.shift()!();
  clock.now = 1_700;
  replies.shift()!.resolve(answer(2, "One two")); // this one took 100 ms
  await new Promise((resolve) => setImmediate(resolve));
  stream.append(" three");
  // A fast compile brings back a short gap: 1 600 + 200 is still ahead, 100 ms from now.
  assert.equal(delays.at(-1), 100);
  stream.cancel();
});

test("the pace never waits more than two seconds after a compile starts", async () => {
  const clock = { now: 0 };
  const { stream, delays, tasks, replies } = pacedStream(clock);
  stream.append("One");
  tasks.shift()!();
  clock.now = 1_500; // 2 x 1.5 s would be 3 s; the gap stops at 2 s
  stream.append(" two");
  replies.shift()!.resolve(answer(1, "One"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(delays, [0, 500]);
  stream.cancel();
});

test("finish does not wait out the pace", async () => {
  const clock = { now: 0 };
  const { stream, delays, tasks, replies } = pacedStream(clock);
  stream.append("One");
  tasks.shift()!();
  clock.now = 800; // this compile took 800 ms, so the next one waits 800 ms
  stream.append(" two");
  replies.shift()!.resolve(answer(1, "One"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(delays, [0, 800]);
  const finishing = stream.finish();
  // Nothing is being compiled, so the final compile starts at once.
  assert.equal(replies.length, 1);
  replies.shift()!.resolve(answer(2, "One two"));
  assert.equal((await finishing).revision, 2);
  tasks.shift()!(); // the retired wait sends nothing
  assert.equal(replies.length, 0);
});

test("a failed compile does not slow the pace", async () => {
  const clock = { now: 0 };
  const { stream, delays, tasks, replies } = pacedStream(clock);
  stream.append("One");
  tasks.shift()!();
  clock.now = 1_500; // this compile timed out after 1.5 s
  stream.append(" two");
  replies.shift()!.reject(new Error("timed out"));
  await new Promise((resolve) => setImmediate(resolve));
  // The failure says nothing about the next compile: the gap is minIntervalMs, already past.
  assert.deepEqual(delays, [0, 0]);
  stream.cancel();
});

/** A session that draws `b1` from the text fed so far, as `answer()` does, and records its calls. */
function incrementalCompiler(options: { giveUpAt?: string; failAt?: string } = {}) {
  const compiled: AnswerCompileRequest[] = [];
  const opened: sdk.AnswerSessionRequest[] = [];
  const fed: string[] = [];
  let closed = 0;
  const compiler: sdk.IncrementalAnswerCompiler & { compile(request: AnswerCompileRequest): Promise<SurfaceArtifact> } = {
    compile(request) {
      compiled.push(request);
      return Promise.resolve({ ...answer(request.revision, request.answer, request.done ? "done" : "streaming"), diagnostics: [{ code: "lpmdx_unknown_tag", message: "note" }] } as SurfaceArtifact);
    },
    open(request) {
      opened.push(request);
      let text = "";
      let created = false;
      return {
        feed(delta) {
          fed.push(delta);
          text += delta;
          if (options.failAt && text.includes(options.failAt)) return Promise.reject(new Error("session broke"));
          if (options.giveUpAt && text.includes(options.giveUpAt)) return Promise.resolve(null);
          const b1 = { id: "b1", component: "LPRichText_Default", role: "body", content: [{ text }], streaming: true };
          const frames: JsonObject[] = [];
          if (!created) {
            created = true;
            const create = createOf(answer(0, "")) as JsonObject;
            frames.push({ version: "v1.0", createSurface: create } as unknown as JsonObject);
          }
          frames.push({ version: "v1.0", updateComponents: { surfaceId: "ans_1", components: [b1] } } as unknown as JsonObject);
          return Promise.resolve(frames);
        },
        close() { closed += 1; },
      };
    },
  };
  return { compiler, compiled, opened, fed, closed: () => closed };
}

async function settle(): Promise<void> {
  for (let round = 0; round < 5; round += 1) await new Promise((resolve) => setImmediate(resolve));
}

test("an incremental compiler is fed only new text between the first snapshot and finish", async () => {
  const { compiler, compiled, opened, fed, closed } = incrementalCompiler();
  const stream = new AnswerStream({ compiler, surfaceId: "ans_1", locale: "en", format: "lp-mdx", data: { k: 1 }, minIntervalMs: 0, schedule: (run) => run() });
  const snapshots: SurfaceArtifact[] = [];
  const updates: SurfaceUpdate[] = [];
  stream.onSnapshot((artifact) => snapshots.push(artifact));
  stream.onUpdate((update) => updates.push(update));

  stream.append("Step");
  await settle();
  stream.append(" one");
  await settle();
  stream.append(" two");
  await settle();
  const final = await stream.finish();

  assert.deepEqual(compiled.map((request) => [request.answer, request.done]), [["Step", false], ["Step one two", true]]);
  assert.deepEqual(opened, [{ surface_id: "ans_1", locale: "en", format: "lp-mdx", data: { k: 1 } }]);
  assert.deepEqual(fed, ["Step one", " two"], "the session is fed the text so far once, then only what is new");
  assert.equal(closed(), 1);
  assert.equal(snapshots.length, 1);
  assert.equal(final.revision, 4);
  // Each update builds on the one before it and carries only `b1`; the finish adds only what the whole compile changed.
  assert.deepEqual(updates.map((update) => [update.base_revision, update.revision]), [[1, 2], [2, 3], [3, 4]]);
  for (const update of updates.slice(0, 2)) {
    assert.deepEqual(update.messages.map((message) => (message.updateComponents as { components: JsonObject[] }).components.map((c) => c.id)), [["b1"]]);
  }
  const last = updates[2].messages;
  assert.ok(last.some((message) => (message.updateDataModel as { value?: unknown } | undefined)?.value === "done"));
  for (const update of updates) assert.deepEqual(validateContract("SurfaceUpdate", update), []);
});

test("resync while a session streams hands out the session's surface whole", async () => {
  const { compiler } = incrementalCompiler();
  const stream = new AnswerStream({ compiler, surfaceId: "ans_1", locale: "en", minIntervalMs: 0, schedule: (run) => run() });
  const snapshots: SurfaceArtifact[] = [];
  stream.onSnapshot((artifact) => snapshots.push(artifact));
  stream.append("Step");
  await settle();
  stream.append(" one");
  await settle();
  stream.resync();
  assert.equal(snapshots.length, 2);
  const snapshot = snapshots[1];
  assert.equal(snapshot.revision, 2);
  assert.equal(snapshot.diagnostics, undefined, "the first compile's notes do not describe this text");
  assert.deepEqual((createOf(snapshot).components as JsonObject[]).find((c) => c.id === "b1")?.content, [{ text: "Step one" }]);
  assert.deepEqual(validateContract("SurfaceArtifact", snapshot), []);
});

for (const [name, options] of [["gives up", { giveUpAt: "two" }], ["fails", { failAt: "two" }]] as const) {
  test(`a session that ${name} hands the answer back to whole compiles`, async () => {
    const { compiler, compiled, closed } = incrementalCompiler(options);
    const stream = new AnswerStream({ compiler, surfaceId: "ans_1", locale: "en", minIntervalMs: 0, schedule: (run) => run() });
    const updates: SurfaceUpdate[] = [];
    stream.onUpdate((update) => updates.push(update));
    stream.append("Step");
    await settle();
    stream.append(" one");
    await settle();
    stream.append(" two");
    await settle();
    stream.append(" three");
    await settle();
    await stream.finish();
    assert.deepEqual(compiled.map((request) => request.answer), ["Step", "Step one two", "Step one two three", "Step one two three"]);
    assert.equal(closed(), 1);
    // The whole compiles diff against the surface the session drew, so the revisions stay one chain.
    assert.deepEqual(updates.map((update) => [update.base_revision, update.revision]), [[1, 2], [2, 3], [3, 4], [4, 5]]);
  });
}

test("cancel closes the session", async () => {
  const { compiler, closed } = incrementalCompiler();
  const stream = new AnswerStream({ compiler, surfaceId: "ans_1", locale: "en", minIntervalMs: 0, schedule: (run) => run() });
  stream.append("Step");
  await settle();
  stream.append(" one");
  await settle();
  stream.cancel();
  assert.equal(closed(), 1);
});

test("a session that cannot be opened, or a listener that throws, never stalls the stream", async () => {
  const broken = incrementalCompiler();
  broken.compiler.open = () => { throw new Error("no session"); };
  const first = new AnswerStream({ compiler: broken.compiler, surfaceId: "ans_1", locale: "en", minIntervalMs: 0, schedule: (run) => run() });
  first.append("Step");
  await settle();
  first.append(" one");
  await settle();
  assert.equal((await first.finish()).revision, 3);
  assert.deepEqual(broken.compiled.map((request) => request.answer), ["Step", "Step one", "Step one"]);

  const { compiler, fed } = incrementalCompiler();
  const second = new AnswerStream({ compiler, surfaceId: "ans_1", locale: "en", minIntervalMs: 0, schedule: (run) => run() });
  second.onUpdate(() => { throw new Error("app broke"); });
  second.append("Step");
  await settle();
  second.append(" one");
  await settle();
  second.append(" two");
  await settle();
  assert.deepEqual(fed, ["Step one", " two"], "the next text is still fed once");
  // As before sessions, a listener that throws on the finished answer rejects `finish()` instead of hanging it.
  await assert.rejects(second.finish(), /app broke/u);
});

test("a refused frame batch leaves the folded surface untouched", async () => {
  const { compiler } = incrementalCompiler();
  const open = compiler.open.bind(compiler);
  let feeds = 0;
  compiler.open = (request) => {
    const session = open(request);
    return {
      async feed(delta) {
        const frames = await session.feed(delta);
        feeds += 1;
        // The second feed brings a valid change, then a root write only a snapshot may make.
        if (feeds === 2 && frames) return [...frames, { version: "v1.0", updateDataModel: { surfaceId: "ans_1", path: "/", value: {} } } as unknown as JsonObject];
        return frames;
      },
      close: () => session.close(),
    };
  };
  const stream = new AnswerStream({ compiler, surfaceId: "ans_1", locale: "en", minIntervalMs: 0, schedule: (run) => run() });
  const updates: SurfaceUpdate[] = [];
  stream.onUpdate((update) => updates.push(update));
  stream.append("Step");
  await settle();
  stream.append(" one");
  await settle();
  stream.append(" two");
  await settle();
  // The whole compile that takes over diffs against what the app holds ("Step one"), so `b1` is sent.
  const takeover = updates.at(-1)!;
  assert.deepEqual([takeover.base_revision, takeover.revision], [2, 3]);
  const b1 = (takeover.messages[0].updateComponents as { components: JsonObject[] }).components.find((c) => c.id === "b1");
  assert.deepEqual(b1?.content, [{ text: "Step one two" }]);
});

/** A session whose frames also write the data model: `/data/len` always, `/data/tmp` while the text ends with " x", deleted after. */
function dataSession(text: string, created: boolean): JsonObject[] {
  const frames: JsonObject[] = [];
  if (!created) frames.push({ version: "v1.0", createSurface: createOf(answer(0, "")) as JsonObject } as unknown as JsonObject);
  frames.push({ version: "v1.0", updateComponents: { surfaceId: "ans_1", components: [{ id: "b1", component: "LPRichText_Default", role: "body", content: [{ text }], streaming: true }] } } as unknown as JsonObject);
  frames.push({ version: "v1.0", updateDataModel: { surfaceId: "ans_1", path: "/data/len", value: text.length } } as unknown as JsonObject);
  frames.push({ version: "v1.0", updateDataModel: { surfaceId: "ans_1", path: "/data/tmp", value: text.endsWith(" x") ? 1 : null } } as unknown as JsonObject);
  return frames;
}

test("session data writes reach the app once each, and deleting an absent field sends nothing", async () => {
  const { createSurfaceStream } = await import("@littlepress/web");
  const { compiler } = incrementalCompiler();
  compiler.open = () => {
    let text = "";
    let created = false;
    return {
      feed(delta) { text += delta; const frames = dataSession(text, created); created = true; return Promise.resolve(frames); },
      close() {},
    };
  };
  const stream = new AnswerStream({ compiler, surfaceId: "ans_1", locale: "en", minIntervalMs: 0, schedule: (run) => run() });
  const app = createSurfaceStream();
  const updates: SurfaceUpdate[] = [];
  stream.onSnapshot((artifact) => app.snapshot(artifact));
  stream.onUpdate((update) => { updates.push(update); assert.equal(app.update(update).status, "applied"); });
  const writes = () => updates.at(-1)!.messages.flatMap((message) => (message.updateDataModel ? [message.updateDataModel as { path: string; value: unknown }] : []));

  stream.append("Step");
  await settle();
  stream.append(" x");
  await settle();
  assert.deepEqual(writes(), [{ surfaceId: "ans_1", path: "/data/len", value: 6 }, { surfaceId: "ans_1", path: "/data/tmp", value: 1 }]);
  assert.deepEqual((app.getState()!.dataModel as { data: unknown }).data, { len: 6, tmp: 1 });
  stream.append(" done");
  await settle();
  assert.deepEqual(writes(), [{ surfaceId: "ans_1", path: "/data/len", value: 11 }, { surfaceId: "ans_1", path: "/data/tmp", value: null }]);
  assert.deepEqual((app.getState()!.dataModel as { data: unknown }).data, { len: 11 });
  const before = updates.length;
  stream.append(" ok");
  await settle();
  assert.equal(updates.length, before + 1);
  assert.deepEqual(writes(), [{ surfaceId: "ans_1", path: "/data/len", value: 14 }], "the field is already gone: no second delete");
  // The folded snapshot agrees with what the app holds.
  const snapshots: SurfaceArtifact[] = [];
  stream.onSnapshot((artifact) => snapshots.push(artifact));
  stream.resync();
  assert.deepEqual(createOf(snapshots[0]).dataModel, app.getState()!.dataModel);
});

test("refreshWidget after an incremental stream builds on the finished answer the app holds", async () => {
  const { createSurfaceStream } = await import("@littlepress/web");
  const widget = widgetArtifact();
  (createOf(widget).dataModel as Record<string, unknown>).data = { title: "Available" };
  const { compiler } = incrementalCompiler();
  compiler.compile = (request) => {
    const artifact = answer(request.revision, request.answer, request.done ? "done" : "streaming");
    if (request.done) (createOf(artifact).dataModel as Record<string, unknown>).data = { title: "Available" };
    return Promise.resolve(artifact);
  };
  const stream = new AnswerStream({ compiler, surfaceId: "ans_1", locale: "en", widget, minIntervalMs: 0, schedule: (run) => run() });
  const app = createSurfaceStream();
  stream.onSnapshot((artifact) => app.snapshot(artifact));
  stream.onUpdate((update) => assert.equal(app.update(update).status, "applied"));
  stream.append("Step");
  await settle();
  stream.append(" one");
  await settle();
  const done = await stream.finish();
  assert.equal(app.getRevision(), done.revision);
  const refreshed = JSON.parse(JSON.stringify(widget)) as SurfaceArtifact;
  refreshed.revision = widget.revision + 1;
  (createOf(refreshed).dataModel as Record<string, unknown>).data = { title: "Two left" };
  const update = stream.refreshWidget(refreshed) as SurfaceUpdate;
  assert.equal(update.base_revision, done.revision);
  assert.deepEqual((app.getState()!.dataModel as { data: unknown }).data, { title: "Two left" });
  assert.deepEqual((app.getState()!.components.b1 as JsonObject).content, [{ text: "Step one" }]);
});

test("finish while a session feed is in flight waits for it, then compiles the whole text once", async () => {
  const { compiler, compiled, fed, closed } = incrementalCompiler();
  const open = compiler.open.bind(compiler);
  const gates: { resolve: (value: void) => void }[] = [];
  compiler.open = (request) => {
    const session = open(request);
    return {
      async feed(delta) { const gate = deferred<void>(); gates.push(gate); await gate.promise; return session.feed(delta); },
      close: () => session.close(),
    };
  };
  const stream = new AnswerStream({ compiler, surfaceId: "ans_1", locale: "en", minIntervalMs: 0, schedule: (run) => run() });
  const updates: SurfaceUpdate[] = [];
  stream.onUpdate((update) => updates.push(update));
  stream.append("Step");
  await settle();
  stream.append(" one");
  await settle();
  assert.equal(gates.length, 1, "the feed is waiting");
  stream.append(" two");
  const finishing = stream.finish();
  gates[0].resolve();
  const final = await finishing;
  assert.deepEqual(fed, ["Step one"], "the text after the in-flight feed goes to the whole compile, not the session");
  assert.deepEqual(compiled.map((request) => [request.answer, request.done]), [["Step", false], ["Step one two", true]]);
  assert.equal(closed(), 1);
  assert.deepEqual(updates.map((update) => [update.base_revision, update.revision]), [[1, 2], [2, 3]]);
  assert.equal(final.revision, 3);
});

test("a folded snapshot takes the Host's request id, and a slow session slows the pace", async () => {
  const { compiler } = incrementalCompiler();
  const open = compiler.open.bind(compiler);
  let clock = 0;
  compiler.open = (request) => {
    const session = open(request);
    return { feed(delta) { clock += 400; return session.feed(delta); }, close: () => session.close() };
  };
  const delays: number[] = [];
  const stream = new AnswerStream({
    compiler, surfaceId: "ans_1", locale: "en", minIntervalMs: 100, now: () => clock,
    createRequestId: (revision) => `host.${revision}`,
    schedule: (run, delay) => { delays.push(delay); run(); },
  });
  const snapshots: SurfaceArtifact[] = [];
  stream.onSnapshot((artifact) => snapshots.push(artifact));
  stream.append("Step");
  await settle();
  stream.append(" one");
  await settle();
  // The feed took 400 ms, so the next step waits up to twice that after it started.
  stream.append(" two");
  await settle();
  assert.equal(delays.at(-1), 400, "2 × 400 ms after the feed started, 400 ms of which have passed");
  stream.resync();
  assert.equal(snapshots.at(-1)!.request_id, `host.${snapshots.at(-1)!.revision}`);
});

/** A compiler whose session replies with `frames(text, call)` for each feed after the first. */
function scriptedCompiler(frames: (text: string, call: number) => JsonObject[] | null) {
  const base = incrementalCompiler();
  const open = base.compiler.open.bind(base.compiler);
  base.compiler.open = (request) => {
    const session = open(request);
    let text = "";
    let call = 0;
    return {
      async feed(delta) {
        text += delta;
        call += 1;
        const own = await session.feed(delta);
        return call === 1 ? own : frames(text, call);
      },
      close: () => session.close(),
    };
  };
  return base;
}

const b = (id: string, text: string) => ({ id, component: "LPRichText_Default", role: "body", content: [{ text }] });
const rootOf = (...children: string[]) => ({ id: "root", component: "LPStack_Default", axis: "vertical", gap: "md", align: "stretch", justify: "start", wrap: false, children });
const components = (...list: unknown[]) => [{ version: "v1.0", updateComponents: { surfaceId: "ans_1", components: list } } as unknown as JsonObject];

for (const [name, bad] of [["a component it cannot read", null], ["a value that cannot be compared", { id: "b3", n: 1n }]] as const) {
  test(`a frame batch with ${name} leaves the folded surface as the app holds it`, async () => {
    const { createSurfaceStream } = await import("@littlepress/web");
    const { compiler } = scriptedCompiler((text, call) => (call === 2 ? components(rootOf("b1", "b2"), b("b1", "One"), b("b2", "two"), bad) : components(b("b1", text))));
    const stream = new AnswerStream({ compiler, surfaceId: "ans_1", locale: "en", minIntervalMs: 0, schedule: (run) => run() });
    const app = createSurfaceStream();
    stream.onSnapshot((artifact) => app.snapshot(artifact));
    stream.onUpdate((update) => assert.equal(app.update(update).status, "applied"));
    stream.append("One");
    await settle();
    stream.append(" two");
    await settle();
    // From the take-over on, whole compiles draw exactly what the refused batch tried to fold, so
    // only a fold that kept none of it makes them send `root` and `b2`, which the app never had.
    compiler.compile = (request) => {
      const artifact = answer(request.revision, request.answer, request.done ? "done" : "streaming", [b("b2", "two") as JsonObject]);
      return Promise.resolve(artifact);
    };
    stream.append(" three");
    await settle();
    const final = await stream.finish();
    const finalRoot = (createOf(final).components as JsonObject[]).find((c) => c.id === "root");
    assert.deepEqual((app.getState()!.components.root as JsonObject).children, finalRoot?.children);
    assert.deepEqual(app.getState()!.components.b2, b("b2", "two"));
  });
}

test("a data write that is not a pointer below the root gives up, and an unchanged value is not sent again", async () => {
  const write = (path: string, value: unknown) => ({ version: "v1.0", updateDataModel: { surfaceId: "ans_1", path, value } } as unknown as JsonObject);
  const same = scriptedCompiler((text) => [...components(b("b1", text)), write("/data/k", 1)]);
  const first = new AnswerStream({ compiler: same.compiler, surfaceId: "ans_1", locale: "en", minIntervalMs: 0, schedule: (run) => run() });
  const updates: SurfaceUpdate[] = [];
  first.onUpdate((update) => updates.push(update));
  for (const text of ["Step", " one", " two", " three"]) { first.append(text); await settle(); }
  const writes = updates.map((update) => update.messages.filter((message) => message.updateDataModel).length);
  assert.deepEqual(writes, [0, 1, 0], "the first scripted feed writes /data/k, the next one repeats it and sends nothing");

  const relative = scriptedCompiler((text) => [...components(b("b1", text)), write("data/k", 1)]);
  const second = new AnswerStream({ compiler: relative.compiler, surfaceId: "ans_1", locale: "en", minIntervalMs: 0, schedule: (run) => run() });
  for (const text of ["Step", " one", " two", " three"]) { second.append(text); await settle(); }
  assert.equal(relative.closed(), 1, "a relative path is refused");
  assert.deepEqual(relative.compiled.map((request) => request.answer), ["Step", "Step one two", "Step one two three"]);
});

test("text that arrives during a feed is fed next as exactly the new text", async () => {
  const { compiler, fed } = incrementalCompiler();
  const open = compiler.open.bind(compiler);
  const gates: { resolve: (value: void) => void }[] = [];
  compiler.open = (request) => {
    const session = open(request);
    return { async feed(delta) { const gate = deferred<void>(); gates.push(gate); await gate.promise; return session.feed(delta); }, close: () => session.close() };
  };
  const stream = new AnswerStream({ compiler, surfaceId: "ans_1", locale: "en", minIntervalMs: 0, schedule: (run) => run() });
  stream.append("Step");
  await settle();
  stream.append(" one");
  await settle();
  stream.append(" three");
  stream.append(" four");
  gates[0].resolve();
  await settle();
  gates[1].resolve();
  await settle();
  assert.deepEqual(fed, ["Step one", " three four"]);
});

test("cancel during a feed hands out nothing more and closes once", async () => {
  const { compiler, closed } = incrementalCompiler();
  const open = compiler.open.bind(compiler);
  const gate = deferred<void>();
  compiler.open = (request) => {
    const session = open(request);
    return { async feed(delta) { await gate.promise; return session.feed(delta); }, close: () => session.close() };
  };
  const stream = new AnswerStream({ compiler, surfaceId: "ans_1", locale: "en", minIntervalMs: 0, schedule: (run) => run() });
  const updates: SurfaceUpdate[] = [];
  stream.onUpdate((update) => updates.push(update));
  stream.append("Step");
  await settle();
  stream.append(" one");
  await settle();
  stream.cancel();
  gate.resolve();
  await settle();
  assert.equal(updates.length, 0);
  assert.equal(closed(), 1);
});

test("finish during a feed that gives up compiles the text, then the finished answer", async () => {
  const { compiler, compiled } = incrementalCompiler({ giveUpAt: "one" });
  const open = compiler.open.bind(compiler);
  const gate = deferred<void>();
  compiler.open = (request) => {
    const session = open(request);
    return { async feed(delta) { await gate.promise; return session.feed(delta); }, close: () => session.close() };
  };
  const stream = new AnswerStream({ compiler, surfaceId: "ans_1", locale: "en", minIntervalMs: 0, schedule: (run) => run() });
  stream.append("Step");
  await settle();
  stream.append(" one");
  await settle();
  const finishing = stream.finish();
  gate.resolve();
  const final = await finishing;
  assert.deepEqual(compiled.map((request) => [request.answer, request.done]), [["Step", false], ["Step one", false], ["Step one", true]]);
  assert.equal(final.revision, 3);
});

test("the session is opened with every setting the stream compiles with", async () => {
  const { compiler, opened } = incrementalCompiler();
  const settings = {
    format: "lp-mdx" as const,
    actions: [{ name: "confirm", risk: "low", loading_behavior: "component", invokes_model: false, payload_schema: { type: "object" } }] as never,
    data: { k: 1 }, exports: ["/data/k"],
    sources: [{ id: "s1", title: "Source", url: "https://example.com" }] as never,
    entities: [{ id: "e1", name: "Entity" }] as never,
  };
  const stream = new AnswerStream({ compiler, surfaceId: "ans_1", locale: "en-GB", minIntervalMs: 0, schedule: (run) => run(), ...settings });
  stream.append("Step");
  await settle();
  stream.append(" one");
  await settle();
  assert.deepEqual(opened, [{ surface_id: "ans_1", locale: "en-GB", ...settings }]);
});

test("a frame that carries two messages gives up instead of writing the second one unchecked", async () => {
  const { createSurfaceStream } = await import("@littlepress/web");
  const { compiler, closed } = scriptedCompiler((text) => [{
    version: "v1.0",
    updateComponents: { surfaceId: "ans_1", components: [b("b1", text)] },
    updateDataModel: { surfaceId: "another_surface", path: "/data/leak", value: 1 },
  } as unknown as JsonObject]);
  const stream = new AnswerStream({ compiler, surfaceId: "ans_1", locale: "en", minIntervalMs: 0, schedule: (run) => run() });
  const app = createSurfaceStream();
  stream.onSnapshot((artifact) => app.snapshot(artifact));
  stream.onUpdate((update) => app.update(update));
  for (const text of ["Step", " one", " two"]) { stream.append(text); await settle(); }
  assert.equal(closed(), 1);
  assert.equal(JSON.stringify(app.getState()!.dataModel).includes("leak"), false);
});
