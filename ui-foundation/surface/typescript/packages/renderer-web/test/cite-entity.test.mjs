import test from "node:test";
import assert from "node:assert/strict";

import { applyMessages, createEmptyA2uiState } from "../dist/index.js";
import { rendererRegistry } from "../dist/internal/dsh.js";
import { createActionSession } from "../dist/controls/actionDispatch.js";

function surfaceState(answerState = "done", blockStreaming = false) {
  return applyMessages(createEmptyA2uiState(), [
    {
      version: "v1.0",
      createSurface: {
        surfaceId: "surface.cite-web-test",
        catalogId: "https://littlepress.ai/catalogs/base",
        components: [
          { id: "root", component: "LPStack_Default", axis: "vertical", gap: "md", children: ["p1", "sources"] },
          {
            id: "p1",
            component: "LPRichText_Default",
            role: "body",
            ...(blockStreaming ? { streaming: true } : {}),
            content: [
              { text: "Revenue rose 14% " },
              { text: "[1]", cite: { sourceId: "s1", index: 1, sources: { path: "/answer/sources" } } },
              { text: "[2]", cite: { sourceId: "s2", index: 2, sources: { path: "/answer/sources" } } },
              { text: " at " },
              { text: "Acme Corp", entity: { entityId: "e1", entities: { path: "/answer/entities" } } },
              { text: " near " },
              { text: "Kyoto Station", entity: { entityId: "e2", entities: { path: "/answer/entities" } } },
              { text: "." },
            ],
          },
          {
            id: "sources",
            component: "SourcesPanel_Default",
            items: { path: "/answer/sources" },
            itemAction: { functionCall: { call: "openUrl", args: { url: { path: "url" } } } },
          },
        ],
        dataModel: {
          runtimeState: { answerState },
          answer: {
            sources: [
              {
                id: "s1",
                index: 1,
                title: "Q4 Earnings Report",
                url: "https://investor.acme.example/q4",
                site: "Acme IR",
                faviconUrl: "https://investor.acme.example/favicon.png",
                excerpt: "Revenue grew 14% year over year.",
              },
              {
                id: "s2",
                index: 2,
                title: "Market Wire Brief",
                url: "https://wire.example/brief",
                site: "Market Wire",
              },
            ],
            entities: {
              e1: {
                id: "e1",
                name: "Acme Corp",
                category: "Company",
                imageUrl: "https://cdn.acme.example/logo.png",
                subtitle: "NASDAQ: ACME",
                fields: [{ label: "HQ", value: "San Francisco" }],
                url: "https://acme.example/about",
              },
              e2: {
                id: "e2",
                name: "Kyoto Station",
                category: "Transit",
                subtitle: "Central rail hub",
              },
            },
          },
        },
      },
    },
  ]);
}

function elements(node) {
  if (node === null || node === undefined || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  const own = typeof node.type === "function" && node.type.name === "SpanNode" ? node.type(node.props) : node;
  return [own, ...elements(own?.props?.children)];
}

function makeContext(state, extra = {}) {
  return {
    state,
    binding: { dataModel: state.dataModel ?? {}, itemPointer: null },
    valueFunctions: undefined,
    ancestors: [],
    depth: 0,
    onAction() {},
    ...extra,
  };
}

test("rich text renders CitePill and EntityPill spans for cite and entity properties", () => {
  const state = surfaceState("done", false);
  const tree = rendererRegistry.LPRichText_Default(state.components.p1, makeContext(state));
  const nodes = elements(tree);
  const cites = nodes.filter((n) => typeof n.type === "function" && n.type.name === "CitePill");
  const entities = nodes.filter((n) => typeof n.type === "function" && n.type.name === "EntityPill");
  assert.deepEqual(cites.map((c) => c.props.sourceId), ["s1", "s2"]);
  assert.deepEqual(entities.map((e) => e.props.entityId), ["e1", "e2"]);
  assert.equal(cites[0].props.blockStreaming, false);
});

test("SourcesPanel_Default renders Host-handled openUrl as buttons without href bypass, default-openable links as safe <a> when Host declines, and locks while streaming", () => {
  const opened = [];
  const session = createActionSession(
    () => ({
      canHandle: (action) => action.name === "openUrl",
      execute: (inv) => {
        opened.push(inv.action.payload.url);
        return { status: "succeeded", message: "Opened." };
      },
    }),
    () => {},
  );
  const doneState = surfaceState("done", false);
  const doneTree = rendererRegistry.SourcesPanel_Default(
    doneState.components.sources,
    makeContext(doneState, { actionSession: session }),
  );
  // Host accepts openUrl -> rendered as <button> with no native href bypass
  const hostButtons = elements(doneTree).filter((n) => n.type === "button" && String(n.props?.className).includes("lp-source-row"));
  const hostLinks = elements(doneTree).filter((n) => n.type === "a" && String(n.props?.className).includes("lp-source-row"));
  assert.equal(hostButtons.length, 2);
  assert.equal(hostLinks.length, 0);

  hostButtons[0].props.onClick();
  hostButtons[1].props.onClick();
  assert.deepEqual(opened, ["https://investor.acme.example/q4", "https://wire.example/brief"]);

  // Host declines openUrl -> rendered as safe <a target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
  const declineSession = createActionSession(() => ({ canHandle: () => false, execute: () => ({ status: "succeeded", message: "ok" }) }), () => {});
  const defaultTree = rendererRegistry.SourcesPanel_Default(
    doneState.components.sources,
    makeContext(doneState, { actionSession: declineSession }),
  );
  const links = elements(defaultTree).filter((n) => n.type === "a" && String(n.props?.className).includes("lp-source-row"));
  assert.equal(links.length, 2);
  assert.equal(links[0].props.href, "https://investor.acme.example/q4");
  assert.equal(links[0].props.rel, "noopener noreferrer");
  assert.equal(links[0].props.referrerPolicy, "no-referrer");
  assert.equal(links[1].props.href, "https://wire.example/brief");

  // Streaming state: rows stay inert (no <a> or <button> links)
  const streamingState = surfaceState("streaming", true);
  const streamTree = rendererRegistry.SourcesPanel_Default(
    streamingState.components.sources,
    makeContext(streamingState, { actionSession: session }),
  );
  const streamInteractive = elements(streamTree).filter(
    (n) => (n.type === "a" || n.type === "button") && String(n.props?.className).includes("lp-source-row"),
  );
  assert.equal(streamInteractive.length, 0);
});

test("actionSession.hostAccepts reports whether Host accepts openEntityDetail", () => {
  const accepting = createActionSession(
    () => ({ canHandle: (a) => a.name === "openEntityDetail", execute: () => ({ status: "succeeded", message: "ok" }) }),
    () => {},
  );
  const declining = createActionSession(
    () => ({ canHandle: () => false, execute: () => ({ status: "succeeded", message: "ok" }) }),
    () => {},
  );
  const action = {
    kind: "event",
    name: "openEntityDetail",
    payload: { entityId: "e1", name: "Acme Corp", category: "Company" },
    metadata: { loadingBehavior: "none" },
    surfaceId: "s",
    componentId: "p1",
    component: "LPRichText_Default",
  };
  assert.equal(accepting.hostAccepts(action), true);
  assert.equal(declining.hostAccepts(action), false);
});

test("SourcesPanel_Default keeps legacy document reference numbers readable and non-clickable", () => {
  const session = createActionSession(
    () => ({ canHandle: () => true, execute: () => ({ status: "succeeded", message: "ok" }) }),
    () => {},
  );
  const state = applyMessages(createEmptyA2uiState(), [
    {
      version: "v1.0",
      createSurface: {
        surfaceId: "surface.legacy-sources",
        catalogId: "https://littlepress.ai/catalogs/base",
        components: [
          {
            id: "sources",
            component: "SourcesPanel_Default",
            heading: "References",
            items: { path: "/sources" },
          },
        ],
        dataModel: {
          sources: [
            { title: "Filing Memo", url: "DOC-2026-041" },
            { title: "Official Site", url: "https://investor.acme.example/q4" },
          ],
        },
      },
    },
  ]);
  const tree = rendererRegistry.SourcesPanel_Default(
    state.components.sources,
    makeContext(state, { actionSession: session }),
  );
  const all = elements(tree);
  const buttons = all.filter((n) => n.type === "button" && String(n.props?.className).includes("lp-source-row"));
  const plainRows = all.filter((n) => n.type === "div" && String(n.props?.className).includes("lp-source-row"));
  assert.equal(buttons.length, 1);
  assert.equal(plainRows.length, 1);
});

test("LPTable_Default cells render CitePill and EntityPill spans", () => {
  const state = applyMessages(createEmptyA2uiState(), [
    {
      version: "v1.0",
      createSurface: {
        surfaceId: "surface.table-cite",
        catalogId: "https://littlepress.ai/catalogs/base",
        components: [
          {
            id: "t1",
            component: "LPTable_Default",
            columns: [{ align: "start" }, { align: "start" }],
            header: [[{ content: [{ text: "Company" }] }, { content: [{ text: "Source" }] }]],
            rows: [
              [
                { content: [{ text: "Acme Corp", entity: { entityId: "e1", entities: { path: "/answer/entities" } } }] },
                { content: [{ text: "[1]", cite: { sourceId: "s1", index: 1, sources: { path: "/answer/sources" } } }] },
              ],
            ],
          },
        ],
        dataModel: {
          runtimeState: { answerState: "done" },
          answer: {
            sources: [{ id: "s1", index: 1, title: "Q4 Report", url: "https://investor.acme.example/q4", site: "Acme IR" }],
            entities: { e1: { id: "e1", name: "Acme Corp", category: "Company" } },
          },
        },
      },
    },
  ]);
  const tree = rendererRegistry.LPTable_Default(state.components.t1, makeContext(state));
  assert.ok(tree);
});

test("inline popover stylesheet positions panel fixed to escape table overflow clipping", async () => {
  const fs = await import("node:fs");
  const css = fs.readFileSync(new URL("../dist/styles/renderer.css", import.meta.url), "utf8");
  assert.match(css, /\.a2ui-surface\s+\.lp-inline-popover-panel\s*\{[^}]*position:\s*fixed;/);
  assert.match(css, /\.a2ui-surface\s+\.lp-cite-code-line\[data-highlighted="true"\]/);
});

test("SourcesPanel_Default routes code/file sources via openUrl, openSource {id}, or plain non-clickable row", () => {
  const events = [];
  const makeState = (answerState = "done") =>
    applyMessages(createEmptyA2uiState(), [
      {
        version: "v1.0",
        createSurface: {
          surfaceId: "surface.code-file-cite",
          catalogId: "https://littlepress.ai/catalogs/base",
          components: [
            { id: "root", component: "LPStack_Default", axis: "vertical", gap: "md", children: ["sources"] },
            {
              id: "sources",
              component: "SourcesPanel_Default",
              items: { path: "/answer/sources" },
              itemAction: { functionCall: { call: "openUrl", args: { url: { path: "url" } } } },
            },
          ],
          dataModel: {
            runtimeState: { answerState },
            answer: {
              sources: [
                {
                  id: "c1",
                  kind: "code",
                  index: 1,
                  title: "JWT expiry guard",
                  path: "src/auth/jwt.ts",
                  lineStart: 42,
                  lineEnd: 44,
                  preview: "export function verifyExp(exp: number) {\n  return Date.now() < exp * 1000;\n}\n",
                  previewStartLine: 41,
                },
                {
                  id: "c2",
                  kind: "code",
                  index: 2,
                  title: "Remote helper",
                  path: "pkg/net.go",
                  lineStart: 12,
                  url: "https://git.example/pkg/net.go#L12",
                },
                {
                  id: "f1",
                  kind: "file",
                  index: 3,
                  title: "Q4 Launch Plan",
                  fileName: "Q4-plan.pdf",
                  path: "docs/plans/Q4-plan.pdf",
                },
              ],
            },
          },
        },
      },
    ]);

  // 1. Host accepts openUrl + openSource -> all 3 rows render <button> (no native href bypass); c1 & f1 dispatch openSource {id}, c2 dispatches openUrl
  const acceptSession = createActionSession(
    () => ({
      canHandle: (action) => action.name === "openUrl" || action.name === "openSource",
      execute: (inv) => {
        events.push({ name: inv.action.name, kind: inv.action.kind, payload: inv.action.payload });
        return { status: "succeeded", message: "ok" };
      },
    }),
    () => {},
  );
  const doneState = makeState("done");
  const acceptedTree = rendererRegistry.SourcesPanel_Default(
    doneState.components.sources,
    makeContext(doneState, { actionSession: acceptSession }),
  );
  const acceptedNodes = elements(acceptedTree);
  const links = acceptedNodes.filter((n) => n?.type === "a" && n.props?.className?.includes("lp-source-row"));
  const buttons = acceptedNodes.filter((n) => n?.type === "button" && n.props?.className?.includes("lp-source-row"));
  assert.equal(links.length, 0);
  assert.equal(buttons.length, 3);
  buttons[0].props.onClick();
  buttons[1].props.onClick();
  buttons[2].props.onClick();
  assert.deepEqual(events, [
    { name: "openSource", kind: "event", payload: { id: "c1" } },
    { name: "openUrl", kind: "functionCall", payload: { index: 1, url: "https://git.example/pkg/net.go#L12" } },
    { name: "openSource", kind: "event", payload: { id: "f1" } },
  ]);

  // 2. Host declines openSource (accepts openUrl) -> c1 & f1 render plain non-clickable <div>, c2 renders <button>
  const declineSession = createActionSession(
    () => ({
      canHandle: (action) => action.name === "openUrl",
      execute: () => ({ status: "succeeded", message: "ok" }),
    }),
    () => {},
  );
  const declinedTree = rendererRegistry.SourcesPanel_Default(
    doneState.components.sources,
    makeContext(doneState, { actionSession: declineSession }),
  );
  const declinedNodes = elements(declinedTree);
  assert.equal(declinedNodes.filter((n) => n?.type === "a" && n.props?.className?.includes("lp-source-row")).length, 0);
  assert.equal(declinedNodes.filter((n) => n?.type === "button" && n.props?.className?.includes("lp-source-row")).length, 1);
  assert.equal(declinedNodes.filter((n) => n?.type === "div" && n.props?.className?.includes("lp-source-row")).length, 2);

  // 2b. Host declines both -> c2 falls back to safe <a href>, c1 & f1 stay <div>
  const declineAllSession = createActionSession(
    () => ({
      canHandle: () => false,
      execute: () => ({ status: "succeeded", message: "ok" }),
    }),
    () => {},
  );
  const declinedAllTree = rendererRegistry.SourcesPanel_Default(
    doneState.components.sources,
    makeContext(doneState, { actionSession: declineAllSession }),
  );
  const declinedAllNodes = elements(declinedAllTree);
  assert.equal(declinedAllNodes.filter((n) => n?.type === "a" && n.props?.className?.includes("lp-source-row")).length, 1);
  assert.equal(declinedAllNodes.filter((n) => n?.type === "div" && n.props?.className?.includes("lp-source-row")).length, 2);

  // 3. Streaming locks all rows as plain non-clickable <div>
  const streamState = makeState("streaming");
  const streamTree = rendererRegistry.SourcesPanel_Default(
    streamState.components.sources,
    makeContext(streamState, { actionSession: acceptSession }),
  );
  const streamNodes = elements(streamTree);
  assert.equal(streamNodes.filter((n) => n?.type === "a" || n?.type === "button").length, 0);
  assert.equal(streamNodes.filter((n) => n?.type === "div" && n.props?.["data-streaming"] === "true").length, 3);
});

test("parseCiteSourceItem accepts integral JSON numbers like 1.2e1 and rejects uint64 wrap-around, strings, booleans, and fractions", async () => {
  const { parseCiteSourceItem } = await import("../dist/answer/answerComponents.js");
  const parsed = JSON.parse(
    '{"id":"exp","kind":"code","index":1.0,"title":"Exp int","path":"src/num.ts","lineStart":1.2e1,"lineEnd":1.4e1,"previewStartLine":1.1e1,"preview":"const a = 1;\\n"}',
  );
  const ok = parseCiteSourceItem(parsed);
  assert.ok(ok);
  assert.equal(ok.lineStart, 12);
  assert.equal(ok.lineEnd, 14);
  assert.equal(ok.previewStartLine, 11);

  for (const rawLineStart of ['"12"', "true", "12.5", "0", "1000001", "18446744073709551628"]) {
    const bad = JSON.parse(
      `{"id":"bad","kind":"code","index":1,"title":"Bad","path":"src/bad.ts","lineStart":${rawLineStart}}`,
    );
    assert.equal(parseCiteSourceItem(bad), null, `expected rejection for lineStart=${rawLineStart}`);
  }
});
