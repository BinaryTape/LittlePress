import test from "node:test";
import assert from "node:assert/strict";

import { applyMessages, createEmptyA2uiState } from "../dist/index.js";
import { rendererRegistry } from "../dist/internal/dsh.js";
import { createActionSession } from "../dist/controls/actionDispatch.js";
import { renderSurfaceLink } from "../dist/core/SurfaceLink.js";
import {
  isDefaultOpenableLinkUrl,
  isExecutableUrl,
  validImageUrl,
  validLinkUrl,
  validResolvedImageSrc,
} from "../dist/answer/hostValues.js";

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

test("validImageUrl and validResolvedImageSrc allow http, https, data:image/* (including > 2048 chars) and block executable schemes", () => {
  const longRasterData = `data:image/png;base64,${"A".repeat(3000)}`;
  assert.equal(validImageUrl("http://127.0.0.1:8080/allowed.png"), "http://127.0.0.1:8080/allowed.png");
  assert.equal(validImageUrl("https://cdn.example.com/pic.webp"), "https://cdn.example.com/pic.webp");
  assert.equal(
    validImageUrl("data:image/png;base64,iVBORw0KGgo="),
    "data:image/png;base64,iVBORw0KGgo=",
  );
  assert.equal(validImageUrl(longRasterData), longRasterData);
  assert.equal(validImageUrl("javascript:alert(1)"), null);
  assert.equal(validImageUrl("vbscript:msgbox(1)"), null);
  assert.equal(validImageUrl("data:text/html,<script>alert(1)</script>"), null);
  assert.equal(validImageUrl("file:///etc/passwd"), null);

  assert.equal(validResolvedImageSrc("blob:https://app.example/123"), "blob:https://app.example/123");
  assert.equal(validResolvedImageSrc("/local/avatar.png"), "/local/avatar.png");
  assert.equal(validResolvedImageSrc("javascript:alert(1)"), null);
  assert.equal(validResolvedImageSrc("data:text/html,<svg/>"), null);
  assert.equal(isExecutableUrl("  JaVaScRiPt:void(0)"), true);
});

test("validLinkUrl and isDefaultOpenableLinkUrl allow tel, custom schemes, and raster data:image/* to Host while blocking scriptable schemes", () => {
  const longRasterData = `data:image/png;base64,${"A".repeat(3000)}`;
  assert.equal(validLinkUrl("http://127.0.0.1:8080/page"), "http://127.0.0.1:8080/page");
  assert.equal(validLinkUrl("https://example.com/a"), "https://example.com/a");
  assert.equal(validLinkUrl("mailto:help@example.com"), "mailto:help@example.com");
  assert.equal(validLinkUrl("tel:+12025550123"), "tel:+12025550123");
  assert.equal(validLinkUrl("myapp://open/item/42"), "myapp://open/item/42");
  for (const subtype of ["png", "jpeg", "gif", "webp", "avif", "bmp"]) {
    const uri = `data:image/${subtype};base64,AAAA`;
    assert.equal(validLinkUrl(uri), uri);
    assert.equal(isDefaultOpenableLinkUrl(uri), false);
  }
  assert.equal(validLinkUrl(longRasterData), longRasterData);
  assert.equal(isDefaultOpenableLinkUrl(longRasterData), false);

  assert.equal(isDefaultOpenableLinkUrl("http://127.0.0.1:8080/page"), true);
  assert.equal(isDefaultOpenableLinkUrl("https://example.com/a"), true);
  assert.equal(isDefaultOpenableLinkUrl("mailto:help@example.com"), true);
  assert.equal(isDefaultOpenableLinkUrl("tel:+12025550123"), true);
  assert.equal(isDefaultOpenableLinkUrl("myapp://open/item/42"), false);

  for (const bad of [
    "javascript:void(0)",
    "javascript:alert(1)",
    "vbscript:msgbox(1)",
    "data:text/html,<script>1</script>",
    "data:image/svg+xml,<svg onload=alert(1)/>",
    "data:image/svg+xml;base64,PHN2Zy8+",
  ]) {
    assert.equal(validLinkUrl(bad), null, `expected validLinkUrl to reject ${bad}`);
    assert.equal(isDefaultOpenableLinkUrl(bad), false, `expected default opener to reject ${bad}`);
  }
});

test("SpanNode renders javascript:/svg data inert, renders Host-handled links (including long raster data:image/*) as <button> without href, and opens tel: by default", () => {
  const longRasterData = `data:image/png;base64,${"B".repeat(3000)}`;
  const state = applyMessages(createEmptyA2uiState(), [
    {
      version: "v1.0",
      createSurface: {
        surfaceId: "surface.host-policy-links",
        catalogId: "https://littlepress.ai/catalogs/base",
        components: [
          {
            id: "p1",
            component: "LPRichText_Default",
            role: "body",
            content: [
              { text: "Call support", action: { functionCall: { call: "openUrl", args: { url: "tel:+12025550123" } } } },
              { text: " · " },
              { text: "Inert target", action: { functionCall: { call: "openUrl", args: { url: "javascript:void(0)" } } } },
              { text: " · " },
              { text: "Inert SVG", action: { functionCall: { call: "openUrl", args: { url: "data:image/svg+xml,<svg/>" } } } },
              { text: " · " },
              { text: "Deep link", action: { functionCall: { call: "openUrl", args: { url: "myapp://tickets/9" } } } },
              { text: " · " },
              { text: "Inline raster", action: { functionCall: { call: "openUrl", args: { url: longRasterData } } } },
            ],
          },
        ],
        dataModel: { runtimeState: { answerState: "done" } },
      },
    },
  ]);

  // 1. Host declines -> tel: renders <a href="tel:+12025550123">, javascript:, svg data, custom scheme, and raster data render inert
  const declineSession = createActionSession(() => ({ canHandle: () => false, execute: () => ({ status: "succeeded", message: "ok" }) }), () => {});
  const defaultTree = rendererRegistry.LPRichText_Default(state.components.p1, makeContext(state, { actionSession: declineSession }));
  const defaultNodes = elements(defaultTree);
  const anchors = defaultNodes.filter((n) => n.type === "a");
  const buttons = defaultNodes.filter((n) => n.type === "button");
  assert.equal(anchors.length, 1);
  assert.equal(anchors[0].props.href, "tel:+12025550123");
  assert.equal(buttons.length, 0);

  // 2. Host accepts openUrl -> tel:, myapp://, and long raster data:image/png render <button> (no native href bypass); javascript: and svg data stay inert
  const dispatched = [];
  const acceptSession = createActionSession(
    () => ({
      canHandle: (action) => action.name === "openUrl",
      execute: (inv) => {
        dispatched.push(inv.action.payload.url);
        return { status: "failed", code: "policy_denied", message: "Blocked by host.", retryable: false };
      },
    }),
    () => {},
  );
  const hostTree = rendererRegistry.LPRichText_Default(state.components.p1, makeContext(state, { actionSession: acceptSession }));
  const hostNodes = elements(hostTree);
  assert.equal(hostNodes.filter((n) => n.type === "a").length, 0);
  const hostButtons = hostNodes.filter((n) => n.type === "button" && n.props?.className === "lp-answer-link");
  assert.equal(hostButtons.length, 3);
  hostButtons[0].props.onClick();
  hostButtons[1].props.onClick();
  hostButtons[2].props.onClick();
  assert.deepEqual(dispatched, ["tel:+12025550123", "myapp://tickets/9", longRasterData]);
});

test("Settled paragraph inside a streaming surface renders pending spans with zero <a href>", () => {
  const state = applyMessages(createEmptyA2uiState(), [
    {
      version: "v1.0",
      createSurface: {
        surfaceId: "surface.streaming-settled-links",
        catalogId: "https://littlepress.ai/catalogs/base",
        components: [
          {
            id: "p1",
            component: "LPRichText_Default",
            role: "body",
            content: [
              { text: "Docs", action: { functionCall: { call: "openUrl", args: { url: "https://example.com/docs" } } } },
              { text: " · " },
              { text: "Call", action: { functionCall: { call: "openUrl", args: { url: "tel:+12025550123" } } } },
            ],
          },
        ],
        dataModel: { runtimeState: { answerState: "streaming" } },
      },
    },
  ]);

  const declineSession = createActionSession(() => ({ canHandle: () => false, execute: () => ({ status: "succeeded", message: "ok" }) }), () => {});
  const acceptSession = createActionSession(() => ({ canHandle: () => true, execute: () => ({ status: "succeeded", message: "ok" }) }), () => {});
  for (const session of [declineSession, acceptSession]) {
    const tree = rendererRegistry.LPRichText_Default(state.components.p1, makeContext(state, { actionSession: session }));
    const nodes = elements(tree);
    assert.equal(nodes.filter((n) => n.type === "a").length, 0, "streaming surface must not emit <a>");
    assert.equal(nodes.filter((n) => n.type === "button").length, 0, "streaming surface must not emit clickable link <button>");
    const pending = nodes.filter((n) => n.type === "span" && n.props?.["data-pending-link"] === "true");
    assert.equal(pending.length, 2);

    const directLink = renderSurfaceLink({
      url: "https://example.com/source",
      action: { functionCall: { call: "openUrl", args: { url: "https://example.com/source" } } },
      component: state.components.p1,
      context: makeContext(state, { actionSession: session }),
      actionKey: "source/0",
      className: "lp-answer-link",
      children: "Source",
    });
    assert.equal(directLink.type, "span");
    assert.equal(directLink.props["data-pending-link"], "true");
    assert.equal(directLink.props["aria-disabled"], "true");
    assert.equal(directLink.props.href, undefined);
  }
});

test("ActionSession.dispatch opens tel: by default, keeps raster data:image/* Host-only, and blocks javascript:/svg data unconditionally", () => {
  const opened = [];
  const prevWindow = globalThis.window;
  globalThis.window = {
    open(url, target, features) {
      opened.push({ url, target, features });
      return null;
    },
  };
  try {
    let canHandleCalled = 0;
    const session = createActionSession(
      () => ({
        canHandle() {
          canHandleCalled += 1;
          return false;
        },
        execute() {
          return { status: "succeeded", message: "ok" };
        },
      }),
      () => {},
    );
    const state = applyMessages(createEmptyA2uiState(), [
      { version: "v1.0", createSurface: { surfaceId: "s", catalogId: "https://littlepress.ai/catalogs/base", components: [] } },
    ]);
    const ctx = makeContext(state, { actionSession: session });

    // javascript: and data:image/svg+xml must never reach canHandle or window.open
    for (const [idx, blocked] of ["javascript:void(0)", "data:image/svg+xml,<svg/>"].entries()) {
      session.dispatch(
        { kind: "functionCall", name: "openUrl", payload: { url: blocked }, metadata: {}, surfaceId: "s", componentId: "p1", component: "LPRichText_Default", actionKey: `blocked/${idx}` },
        ctx,
      );
    }
    assert.equal(canHandleCalled, 0);
    assert.equal(opened.length, 0);

    // raster data:image/png reaches canHandle, but default opener never calls window.open when Host declines
    session.dispatch(
      { kind: "functionCall", name: "openUrl", payload: { url: "data:image/png;base64,AAAA" }, metadata: {}, surfaceId: "s", componentId: "p1", component: "LPRichText_Default", actionKey: "raster/0" },
      ctx,
    );
    assert.equal(canHandleCalled, 1);
    assert.equal(opened.length, 0);

    // tel: reaches canHandle, Host declines, default opener invokes window.open
    session.dispatch(
      { kind: "functionCall", name: "openUrl", payload: { url: "tel:+12025550123" }, metadata: {}, surfaceId: "s", componentId: "p1", component: "LPRichText_Default", actionKey: "tel/0" },
      ctx,
    );
    assert.equal(canHandleCalled, 2);
    assert.equal(opened.length, 1);
    assert.equal(opened[0].url, "tel:+12025550123");
  } finally {
    globalThis.window = prevWindow;
  }
});
