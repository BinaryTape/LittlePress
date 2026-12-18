import assert from "node:assert/strict";
import test from "node:test";
import { authoringGuide, authoringGuideSha256, defaultTypesetter, type Typesetter } from "@littlepress/generation-answer";
import type { AnswerCompileRequest, JsonObject, SurfaceArtifact, SurfaceUpdate } from "@littlepress/contracts";
import { AnswerStream, CloudAnswerCompiler, CloudHttpError, CloudProtocolError } from "@littlepress/integrations";
import { LocalAnswerCompiler } from "../src/local-compiler.js";

const noMath = { typeset: async () => ({ status: "unavailable" as const, code: "test" }) } as unknown as Typesetter;
const noScripts = { check: async () => ({ status: "unavailable" as const, code: "test" }) };
const request = (overrides: Partial<AnswerCompileRequest> = {}): AnswerCompileRequest => ({
  contract_version: "1.0", request_id: "req_1", surface_id: "ans_1", revision: 1,
  answer: "Hello **world**.", done: true, locale: "en", format: "lp-mdx", ...overrides,
});

test("LocalAnswerCompiler serves the authoring guide and compiles without a network", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => { throw new Error("no network expected"); });
  const compiler = new LocalAnswerCompiler({ typesetter: noMath, scripts: noScripts });
  assert.equal(await compiler.getAuthoringGuide(), authoringGuide());
  assert.equal(authoringGuideSha256().length, 64);
  const artifact = await compiler.compile(request());
  assert.equal(artifact.surface_id, "ans_1");
  assert.equal(artifact.revision, 1);
  assert.equal(artifact.request_id, "req_1");
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("LocalAnswerCompiler has the CloudAnswerCompiler call surface", () => {
  const local: Pick<CloudAnswerCompiler, "compile" | "getAuthoringGuide"> = new LocalAnswerCompiler();
  assert.equal(typeof local.compile, "function");
  assert.equal(typeof local.getAuthoringGuide, "function");
});

test("LocalAnswerCompiler maps a rejected request to the CloudHttpError the service raises", async () => {
  const compiler = new LocalAnswerCompiler({ typesetter: noMath, scripts: noScripts });
  await assert.rejects(compiler.compile(request({ answer: "" , contract_version: "0.0" as "1.0" })), (error: unknown) => {
    assert.ok(error instanceof CloudHttpError);
    assert.equal(error.status, 422);
    assert.equal(error.error?.code, "validation");
    assert.equal(error.error?.retryable, false);
    assert.ok(error.error?.details?.[0]?.code);
    assert.ok(error.error?.details?.[0]?.path);
    return true;
  });
});

test("LocalAnswerCompiler honours an aborted signal", async () => {
  const compiler = new LocalAnswerCompiler({ typesetter: noMath, scripts: noScripts });
  await assert.rejects(compiler.compile(request(), AbortSignal.abort()));
  await assert.rejects(compiler.getAuthoringGuide(AbortSignal.abort()));
});

test("LocalAnswerCompiler rejects at once when aborted during a compile", async () => {
  const slowMath = { typeset: () => new Promise<never>(() => {}) };
  const compiler = new LocalAnswerCompiler({ typesetter: slowMath, scripts: noScripts });
  const controller = new AbortController();
  const pending = compiler.compile(request({ answer: "Area $x^2$." }), controller.signal);
  controller.abort(new Error("newer question"));
  await assert.rejects(pending, /newer question/);
});

test("LocalAnswerCompiler reports other compiler failures as CloudProtocolError", async () => {
  const brokenMath = { typeset: async () => { throw new Error("engine crashed"); } };
  const compiler = new LocalAnswerCompiler({ typesetter: brokenMath, scripts: noScripts });
  await assert.rejects(compiler.compile(request({ answer: "Area $x^2$." })), (error: unknown) =>
    error instanceof CloudProtocolError && /Local answer compile failed: engine crashed/.test(error.message));
});

/** What an app holds after applying the snapshots and updates: components by id and the data model. */
function app() {
  const components = new Map<string, JsonObject>();
  let data: Record<string, unknown> = {};
  const write = (path: string, value: unknown) => {
    const tokens = path.slice(1).split("/").map((token) => token.replace(/~1/gu, "/").replace(/~0/gu, "~"));
    let cursor = data as Record<string, unknown>;
    for (const token of tokens.slice(0, -1)) cursor = (cursor[token] ??= {}) as Record<string, unknown>;
    if (value === null) delete cursor[tokens.at(-1)!];
    else cursor[tokens.at(-1)!] = value;
  };
  return {
    snapshot(artifact: SurfaceArtifact) {
      const create = artifact.messages[0].createSurface as { components: JsonObject[]; dataModel?: Record<string, unknown> };
      components.clear();
      for (const component of create.components) components.set(String(component.id), component);
      data = structuredClone(create.dataModel ?? {});
    },
    update(update: SurfaceUpdate) {
      for (const message of update.messages) {
        const changed = message.updateComponents as { components: JsonObject[] } | undefined;
        const written = message.updateDataModel as { path: string; value: unknown } | undefined;
        for (const component of changed?.components ?? []) components.set(String(component.id), component);
        if (written) write(written.path, written.value);
      }
    },
    state: () => ({ components: Object.fromEntries([...components].sort(([a], [b]) => a.localeCompare(b))), data }),
  };
}

const LONG_ANSWER = [
  "# Trip plan", "", "Here is a **plan** with `code`, a [link](https://example.com) and a list:", "",
  "- Day one: museum", "- Day two: *hike*", "  - pack water", "", "| Day | Cost |", "| --- | ---: |", "| 1 | 20 |", "| 2 | 35 |", "",
  "```ts", "const total = 20 + 35;", "```", "", "> A quote to close.", "", "<Callout tone=\"info\">Bring a jacket.</Callout>", "",
  "Final paragraph with an emoji 🎒 split across chunks.",
].join("\n");

type StreamExtras = Pick<ConstructorParameters<typeof AnswerStream>[0], "actions" | "data" | "exports" | "sources" | "entities">;
type Compiler = Pick<CloudAnswerCompiler, "compile"> & Partial<Pick<LocalAnswerCompiler, "open">>;

/**
 * Streams `text` a few UTF-16 units at a time and records what the app holds after every
 * append, once each compile or feed it started has settled. The whole-compile and incremental
 * paths must agree at every step, not only once `finish()` has compiled the whole answer.
 */
async function streamWith(compiler: Compiler, text: string, extras: StreamExtras = {}, chunk = 7) {
  let busy = 0;
  const track = <T>(work: Promise<T>) => { busy += 1; return work.finally(() => { busy -= 1; }); };
  const tracked: Compiler = { compile: (request) => track(compiler.compile(request)) };
  if (compiler.open) {
    const open = compiler.open;
    tracked.open = (request) => {
      const session = open(request);
      return { feed: (delta) => track(session.feed(delta)), close: () => session.close() };
    };
  }
  const idle = async () => {
    do { for (let round = 0; round < 3; round += 1) await new Promise((resolve) => setImmediate(resolve)); } while (busy > 0);
  };
  const view = app();
  const snapshots: SurfaceArtifact[] = [];
  const stream = new AnswerStream({ compiler: tracked, surfaceId: "ans_1", locale: "en", format: "lp-mdx", minIntervalMs: 0, schedule: (run) => run(), ...extras });
  stream.onSnapshot((artifact) => { snapshots.push(artifact); view.snapshot(artifact); });
  stream.onUpdate(view.update);
  const steps: unknown[] = [];
  for (let at = 0; at < text.length; at += chunk) {
    stream.append(text.slice(at, at + chunk));
    await idle();
    steps.push(structuredClone(view.state()));
  }
  const final = await stream.finish();
  steps.push(structuredClone(view.state()));
  return { view, final, steps, snapshots };
}

test("LocalAnswerCompiler streams an answer incrementally to the same surface as whole compiles", async () => {
  const local = new LocalAnswerCompiler({ typesetter: noMath, scripts: noScripts });
  const calls: AnswerCompileRequest[] = [];
  const incremental = {
    compile: (request: AnswerCompileRequest) => { calls.push(request); return local.compile(request); },
    open: local.open.bind(local),
  };
  const wholeOnly = { compile: (request: AnswerCompileRequest) => local.compile(request) };
  const fed = await streamWith(incremental, LONG_ANSWER);
  const whole = await streamWith(wholeOnly, LONG_ANSWER);
  assert.equal(calls.length, 2, "only the first snapshot and the finished answer are whole compiles");
  assert.equal(calls[1].done, true);
  assert.deepEqual(fed.steps, whole.steps, "the app holds the same surface after every append");
  const finalCreate = fed.final.messages[0].createSurface as { components: JsonObject[] };
  assert.equal(Object.keys(fed.view.state().components).length, finalCreate.components.length);
});

test("LocalAnswerCompiler hands an LP-MDX answer with a script block back to whole compiles", async () => {
  const local = new LocalAnswerCompiler({ typesetter: noMath, scripts: noScripts });
  const session = local.open({ surface_id: "ans_1", locale: "en", format: "lp-mdx" });
  assert.ok(Array.isArray(await session.feed("Intro paragraph.\n\n")));
  assert.equal(await session.feed("<script-block>"), null);
  assert.equal(await session.feed("More."), null, "a session that gave up stays closed");
});

test("LocalAnswerCompiler streams data, actions, sources, entities, a chart, a download and real math to the same surface as whole compiles", async () => {
  const local = new LocalAnswerCompiler({ typesetter: defaultTypesetter(), scripts: noScripts });
  const calls: AnswerCompileRequest[] = [];
  const incremental = {
    compile: (request: AnswerCompileRequest) => { calls.push(request); return local.compile(request); },
    open: local.open.bind(local),
  };
  const wholeOnly = { compile: (request: AnswerCompileRequest) => local.compile(request) };
  const extras: StreamExtras = {
    actions: [{
      name: "confirm_order", risk: "medium", loading_behavior: "component", invokes_model: false,
      payload_schema: { type: "object", additionalProperties: false, required: ["id"], properties: { id: { type: "string" } } },
    }] as StreamExtras["actions"],
    data: { prices: [{ month: "Jan", fare: 300, hotel: 120 }, { month: "Feb", fare: 280, hotel: 110 }] },
    exports: ["/data/prices"],
    sources: [{ id: "s1", title: "Fare report", url: "https://example.com/fares", site: "Example" }],
    entities: [{ id: "e1", name: "Plan A", category: "plan" }],
  };
  const text = [
    "<entity id=\"e1\"/> is the cheapest <cite source=\"s1\"/>.", "",
    "Fares are rising: the ratio is $\\frac{280}{300} \\approx 0.93$ and $x^2 + y^2 = r^2$ holds.", "",
    "<chart data=\"/data/prices\" xAxis=\"month\" title=\"Fares\"/>", "",
    "<download data=\"/data/prices\" columns=\"month\" label=\"Save the fares\"/>", "",
    "<button action=\"confirm_order\" payload='{\"id\": \"A\"}'>Book plan A</button>", "",
    "Display math:", "", "$$\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}$$", "", "Done.",
  ].join("\n");
  const fed = await streamWith(incremental, text, extras);
  const whole = await streamWith(wholeOnly, text, extras);
  assert.equal(calls.length, 2, "only the first snapshot and the finished answer are whole compiles");
  assert.deepEqual(fed.steps, whole.steps, "the app holds the same surface after every append");
  const kinds = new Set(Object.values(fed.view.state().components).map((component) => String(component.component)));
  for (const kind of ["InsightChart_BarChart", "LPDownload_Default", "LPButton_Default", "LPMath_Default"]) assert.ok(kinds.has(kind), `renders ${kind}`);
  assert.ok(JSON.stringify(fed.view.state().data).includes("glyphs"), "math was typeset into the data model");
  assert.equal(fed.final.diagnostics, undefined, `no fallback notes: ${JSON.stringify(fed.final.diagnostics)}`);
});

test("LocalAnswerCompiler hands an LP-MDX answer over to whole compiles at its script block, step for step", async () => {
  const local = new LocalAnswerCompiler({ typesetter: noMath, scripts: noScripts });
  const calls: AnswerCompileRequest[] = [];
  const incremental = {
    compile: (request: AnswerCompileRequest) => { calls.push(request); return local.compile(request); },
    open: local.open.bind(local),
  };
  const wholeOnly = { compile: (request: AnswerCompileRequest) => local.compile(request) };
  const text = "Intro paragraph.\n\nSecond paragraph.\n\n<script-block fallback=\"A tap counter.\">\nfunction App() { return <Button>Tap</Button>; }\n</script-block>\n\nAfter.";
  const fed = await streamWith(incremental, text);
  const whole = await streamWith(wholeOnly, text);
  assert.deepEqual(fed.steps, whole.steps);
  const handover = text.indexOf("<script-block");
  assert.ok(calls.length > 2, "whole compiles take over");
  assert.ok(calls.slice(1).every((request) => request.answer.length > handover), "and only once the block has started");
});

test("an LP-MDX session gives up on any <svg>; a Markdown session keeps going past tag-like text", async () => {
  const local = new LocalAnswerCompiler({ typesetter: noMath, scripts: noScripts });
  const lpmdx = local.open({ surface_id: "ans_1", locale: "en", format: "lp-mdx" });
  assert.ok(Array.isArray(await lpmdx.feed("Intro.\n\n")));
  assert.equal(await lpmdx.feed("<SVG viewBox=\"0 0 1 1\">"), null);
  const markdown = local.open({ surface_id: "ans_2", locale: "en" });
  assert.ok(Array.isArray(await markdown.feed("Intro.\n\n<script-block> and <svg> are just text here.")));
  markdown.close();
});
