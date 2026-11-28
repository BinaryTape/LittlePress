import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { baseCatalogManifest } from "@littlepress/ui-foundation-contracts";
import { createWidgetTool } from "../src/tool.js";
import { executeWidget } from "../src/widget.js";
import { artifactFor, eventFor } from "./widget.fixtures.js";

const output = await build({
  absWorkingDir: fileURLToPath(new URL("..", import.meta.url)), entryPoints: ["src/client.tsx"],
  bundle: true, write: false, platform: "node", format: "cjs", jsx: "automatic",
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
const loaded = { exports: {} as Record<string, any> };
let requests = 0;
const baseRequire = createRequire(import.meta.url);
const stubPrimitives = {
  DisclosureRow: ({ children }: { children?: unknown }) => children ?? null,
  IconThinkOutlineRegular: () => null,
  JsonBlock: () => null,
  MarkdownText: ({ text }: { text: string }) => text,
  TextShimmer: ({ children }: { children?: unknown }) => children ?? null,
};
const testRequire = (id: string) => {
  if (id === "@deepseek-ai/dsh-client-ui-primitives") return stubPrimitives;
  return baseRequire(id);
};
runInNewContext(output.outputFiles[0].text, {
  module: loaded, exports: loaded.exports, require: testRequire, URL, console, structuredClone, Object, TextEncoder, Buffer,
  fetch() { requests += 1; throw new Error("History must not request generation."); },
});
const meta = { littlepress: { version: 1, artifact: artifactFor() } };
const imageArtifact = (url: string) => artifactFor(undefined, [{ id: "root", component: "lp.image", source: { path: "/data/photo" }, alt: "Photo" }], { photo: url });
const observable = (value: unknown) => ({ getSnapshot: () => value, subscribe: () => () => {} });

async function producedToolBlock() {
  const value = await executeWidget(
    { question: "What is the weather in Seattle today?", answer: "Seattle is sunny, 25C." },
    { callId: "history-reopen", questionId: "saved-question" },
    { async *generate(request) { yield eventFor(request, "completed"); } },
  );
  const tool = createWidgetTool();
  const presentationMeta = tool.output.presentationMeta;
  assert.ok(presentationMeta);
  const persisted = JSON.parse(JSON.stringify(value));
  return {
    content: tool.output.render({}, persisted),
    meta: presentationMeta({}, persisted),
  };
}

function render(questionId: string, newerQuestion: string | undefined, artifact: unknown = meta, originalAnswer = "Original Seattle answer"): string {
  const value = { turn: 1, questionId, originalAnswer, meta: artifact };
  const nodes = { turnDataSource: (turn: number, kind: string) => {
    assert.equal(turn, 1); assert.equal(kind, "steering");
    return observable(newerQuestion ? [{ messageId: newerQuestion }] : []);
  } };
  return renderToStaticMarkup(createElement(loaded.exports.TurnCard, {
    turn: { turn: 1, data: { source: () => observable(value) } },
    useChat: (select: (snapshot: unknown) => unknown) => select({ nodes }),
    t: (key: string) => key,
  }));
}

test("saved cards open regardless of obsolete image URL metadata", () => {
  const url = "http://example.invalid/photo.png";
  const artifact = imageArtifact(url);
  for (const littlepress of [{ version: 1, artifact }, { version: 1, artifact, imageUrls: [] }]) {
    const reopened = loaded.exports.readWidget({ littlepress });
    assert.equal(reopened.dataModel.data.photo, url);
  }
});

test("a newer in-turn question hides the previous city's card and failure answer", () => {
  assert.match(render("hangzhou", undefined), /<section/);
  assert.equal(render("hangzhou", "beijing"), "");
  assert.equal(render("hangzhou", "beijing", null), "");
  // Cancelling the new question does not remove its admitted user message.
  assert.equal(render("hangzhou", "beijing"), "");
});

test("a replacement card belongs to the latest question, including history replay", () => {
  assert.match(render("beijing", "beijing"), /<section/);
  assert.match(render("", undefined), /<section/);
  assert.equal(render("", "beijing"), "", "old metadata with unknown ownership must not label a newer answer");
});

test("saved base, complete and invalid results reopen without generation", () => {
  const base = artifactFor();
  base.catalog = baseCatalogManifest().catalog;
  (base.messages[0].createSurface as Record<string, unknown>).catalogId = base.catalog.id;
  const complete = artifactFor(undefined, [{ id: "root", component: "SourcesPanel_Default" }]);
  const invalid = artifactFor();
  Object.assign(invalid, { contract_version: "0.1" });
  const examples = [
    { name: "base", meta: { littlepress: { version: 1, artifact: base } }, supported: true },
    { name: "complete", meta: { littlepress: { version: 1, artifact: complete } }, supported: true },
    { name: "invalid", meta: { littlepress: { version: 1, artifact: invalid } }, supported: false },
  ];
  let definition: any;
  loaded.exports.apply({
    inject() {}, effect(run: () => unknown) { run(); }, locale: { register() {} },
    slots: { inject() {} }, uiConversation: { events: { register(value: unknown) { definition = value; } } },
  });
  for (const example of examples) {
    const saved = { event: { type: "tool/result", data: { turn: 1, meta: example.meta } } };
    assert.notEqual(definition.match(saved.event), null, `${example.name} must reach the real turn projection`);
    const projected = definition.start({}, saved);
    assert.equal(projected.meta, example.meta, `${example.name} saved metadata must reach the turn card`);
    for (let reopen = 0; reopen < 2; reopen += 1) {
      const tool = renderToStaticMarkup(createElement(loaded.exports.WidgetView, {
        phase: "result", callId: example.name,
        block: { meta: example.meta, isError: example.name === "guide-error", content: [{ type: "text", text: "Saved original answer <kept>" }] },
        t: (key: string) => key,
      }));
      const turn = render("saved-question", "saved-question", example.meta);
      if (example.supported) {
        assert.equal(loaded.exports.readWidget(example.meta).rootComponentId, "root", example.name);
        assert.match(tool, /<section/u, example.name);
        assert.match(turn, /<section/u, example.name);
        assert.doesNotMatch(tool + turn, /unsupported/u, example.name);
      } else {
        assert.match(tool, /toolUnavailable/u, example.name);
        assert.doesNotMatch(tool, /role="alert"|<pre/u, example.name);
        assert.doesNotMatch(tool, /Saved original answer &lt;kept&gt;/u, example.name);
        assert.match(turn, /unsupported/u, example.name);
        assert.match(turn, /Original Seattle answer/u, example.name);
        assert.doesNotMatch(tool + turn, /<details|<section/u, example.name);
      }
    }
  }
  assert.equal(requests, 0, "reopening any saved result must make no API request");
});

test("saved guide calls stay hidden and cannot replace a valid card", () => {
  const guideMeta = { littlepress: { version: 1, kind: "guide" } };
  const lpmlGuide = "# Internal LPML guide\n<Stack><Text>syntax</Text></Stack>";
  let definition: any;
  loaded.exports.apply({
    inject() {}, effect(run: () => unknown) { run(); }, locale: { register() {} },
    slots: { inject() {} }, uiConversation: { events: { register(value: unknown) { definition = value; } } },
  });
  const guideEvent = { type: "tool/result", data: { turn: 1, meta: guideMeta } };

  assert.equal(definition.match(guideEvent), null);
  for (const isError of [false, true]) {
    const html = renderToStaticMarkup(createElement(loaded.exports.WidgetView, {
      phase: "result", callId: `guide-${isError}`,
      block: { meta: guideMeta, isError, content: [{ type: "text", text: lpmlGuide }] },
      t: (key: string) => key,
    }));
    assert.equal(html, "");
  }

  const widgetEvent = { type: "tool/result", data: { turn: 1, meta } };
  const widgetMatch = definition.match(widgetEvent);
  assert.notEqual(widgetMatch, null);
  const state = definition.start({}, { event: widgetEvent });
  assert.equal(state.meta, meta);
  assert.equal(definition.update({ state }, { event: guideEvent }), state);
});

test("a reopened unsupported result uses the actual tool output and has one detailed turn alert", async () => {
  const block = await producedToolBlock();
  const status = (block.content as { text: string }[])[0]!.text;
  assert.equal(status, "Generated a read-only LittlePress Widget.");
  Object.assign((block.meta as any).littlepress.artifact, { contract_version: "0.1" });
  const html = renderToStaticMarkup(createElement(loaded.exports.WidgetView, {
    phase: "result", callId: "invalid",
    block: { ...block, isError: false },
    t: (key: string) => key,
  }));
  const turn = render("saved-question", "saved-question", block.meta, "Original Seattle answer");
  const combined = html + turn;
  assert.match(html, /toolUnavailable/u);
  assert.doesNotMatch(html, /unsupported|role="alert"|<pre/u);
  assert.doesNotMatch(html, new RegExp(status));
  assert.equal((combined.match(/role="alert"/gu) ?? []).length, 1);
  assert.equal((combined.match(/unsupportedWithAnswer/gu) ?? []).length, 1);
  assert.match(turn, /Original Seattle answer/u);
});

test("an unsupported turn mentions and renders the original answer only when it exists", () => {
  const invalid = artifactFor();
  Object.assign(invalid, { contract_version: "0.1" });
  const invalidMeta = { littlepress: { version: 1, artifact: invalid } };
  const withAnswer = render("saved-question", "saved-question", invalidMeta, "Original Seattle answer");
  assert.match(withAnswer, /unsupportedWithAnswer/u);
  assert.match(withAnswer, /Original Seattle answer/u);

  const withoutAnswer = render("saved-question", "saved-question", invalidMeta, "");
  assert.match(withoutAnswer, /unsupported/u);
  assert.doesNotMatch(withoutAnswer, /unsupportedWithAnswer|<p[^>]*><\/p>/u);
});

test("a valid card renderer failure reports a display failure and retains the original answer", () => {
  const realRequire = createRequire(import.meta.url);
  const Fragment = Symbol("Fragment");
  const jsx = (type: unknown, props: Record<string, unknown>, key?: unknown) => ({ type, props, key });
  const fakeReact = {
    ...realRequire("react"),
    useCallback: (value: unknown) => value,
    useMemo: (factory: () => unknown) => factory(),
    useState: (value: unknown) => [value, () => {}],
    useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) => getSnapshot(),
  };
  const shallow = { exports: {} as Record<string, any> };
  runInNewContext(output.outputFiles[0].text, {
    module: shallow, exports: shallow.exports,
    require(id: string) {
      if (id === "react") return fakeReact;
      if (id === "react/jsx-runtime") return { Fragment, jsx, jsxs: jsx };
      if (id === "react-dom") return { createPortal: (children: unknown) => children };
      if (id === "@deepseek-ai/dsh-client-ui-primitives") return stubPrimitives;
      return realRequire(id);
    },
    URL, console, structuredClone, Object, TextEncoder, Buffer,
  });
  const value = { turn: 1, questionId: "saved-question", originalAnswer: "Original Seattle answer", meta };
  const tree = shallow.exports.TurnCard({
    turn: { turn: 1, data: { source: () => observable(value) } },
    useChat: (select: (snapshot: unknown) => unknown) => select({ nodes: { turnDataSource: () => observable([{ messageId: "saved-question" }]) } }),
    t: (key: string) => key,
  });
  const boundary = tree.props.children;
  const fallback = boundary.props.fallback;
  assert.equal(fallback.type, Fragment);
  assert.equal(fallback.props.children[0].props.children, "displayFailedWithAnswer");
  assert.equal(fallback.props.children[0].props.role, "alert");
  assert.equal(fallback.props.children[1].props.children, "Original Seattle answer");
  assert.notEqual(fallback.props.children[0].props.children, "noCard");
});
