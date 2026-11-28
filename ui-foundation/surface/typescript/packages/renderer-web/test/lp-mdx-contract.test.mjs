import test from "node:test";
import assert from "node:assert/strict";
import React from "react";

import { applyMessages, createEmptyA2uiState } from "../dist/index.js";
import { rendererRegistry } from "../dist/internal/dsh.js";
import { RenderComponent } from "../dist/core/registry.js";
import { actionHandler } from "../dist/core/context.js";
import { collectAdmittedAegisBlockIds } from "../dist/core/FoundationA2uiSurface.js";
import { MAX_ANSWER_AEGIS_BLOCKS, tableRows } from "../dist/answer/answerComponents.js";
import { PasswordToggle, emitInputChange, isControlDisabled } from "../dist/controls/formComponents.js";
import { formatSliderValue, normalizeSliderMarks } from "../dist/controls/controlState.js";
import { readFile } from "node:fs/promises";

function makeState(components, dataModel = { data: {}, runtimeState: { answerState: "done" } }) {
  return applyMessages(createEmptyA2uiState(), [
    {
      version: "v1.0",
      createSurface: {
        surfaceId: "surface.mdx-c2",
        catalogId: "https://littlepress.ai/catalogs/base",
        components,
        dataModel,
      },
    },
  ]);
}

function makeArtifact(id) {
  return {
    schema_version: "1.0",
    artifact_id: `aegis-${id}`,
    artifact_revision: 1,
    bridge_version: 1,
    runtime: {
      id: "aegis-quickjs-ui",
      version: "1.0.0",
      manifest_sha256: "a".repeat(64),
    },
    source: {
      asset_key: `aegis-${id}.js`,
      media_type: "text/javascript",
      size_bytes: 128,
      sha256: "b".repeat(64),
    },
    dependencies: [],
    inputs: {},
    outputs: {},
    required_actions: [],
    client_effects: [],
    fallback: { text: `Fallback ${id}` },
  };
}

function makeContext(state, extra = {}) {
  return {
    state,
    registry: rendererRegistry,
    binding: { dataModel: state.dataModel ?? {}, itemPointer: null },
    layout: "flow",
    depth: 0,
    ancestors: [],
    onAction() {},
    ...extra,
  };
}

/** Recursively expands stateless function components (`RenderComponent`, `SpanNode`, etc.) to inspect elements. */
function expand(node) {
  if (node === null || node === undefined || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.flatMap((child) => expand(child));
  if (typeof node.type === "function") {
    return expand(node.type(node.props));
  }
  if (node.props && "children" in node.props) {
    return { ...node, props: { ...node.props, children: expand(node.props.children) } };
  }
  return node;
}

function collectElements(node) {
  if (node === null || node === undefined || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(collectElements);
  return [node, ...collectElements(node.props?.children)];
}

function textOf(node) {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (!node || typeof node !== "object") return "";
  return textOf(node.props?.children);
}

test("LPAegisBlock_Default enforces 3-block cap, streaming placeholder, and optional Host hook", () => {
  assert.equal(MAX_ANSWER_AEGIS_BLOCKS, 3);
  const blocks = [1, 2, 3, 4].map((n) => ({
    id: `aegis-${n}`,
    component: "LPAegisBlock_Default",
    artifact: makeArtifact(n),
    fallback: { strategy: "replace_with_text", text: `Fallback ${n}` },
    maxHeight: 320,
  }));
  const root = {
    id: "root",
    component: "LPStack_Default",
    axis: "vertical",
    gap: "md",
    align: "stretch",
    justify: "start",
    wrap: false,
    children: blocks.map((b) => b.id),
  };
  const state = makeState([root, ...blocks]);
  const admitted = collectAdmittedAegisBlockIds(state, { dataModel: state.dataModel ?? {}, itemPointer: null });
  assert.deepEqual([...admitted], ["root/0:aegis-1", "root/1:aegis-2", "root/2:aegis-3"]);

  // Without Host hook: all blocks degrade to fallback text.
  const withoutHook = expand(RenderComponent({ componentId: "root", context: makeContext(state, { admittedAegisBlockIds: admitted }) }));
  const withoutHookText = textOf(withoutHook);
  for (const n of [1, 2, 3, 4]) {
    assert.match(withoutHookText, new RegExp(`Fallback ${n}`));
  }

  // With Host hook: first 3 render via hook, 4th degrades to fallback text.
  const invoked = [];
  const withHook = expand(
    RenderComponent({
      componentId: "root",
      context: makeContext(state, {
        admittedAegisBlockIds: admitted,
        renderAegisBlock: ({ componentId, maxHeight }) => {
          invoked.push([componentId, maxHeight]);
          return React.createElement("div", { "data-mounted-aegis": componentId }, `Mounted ${componentId}`);
        },
      }),
    }),
  );
  assert.deepEqual(invoked, [["aegis-1", 320], ["aegis-2", 320], ["aegis-3", 320]]);
  const withHookText = textOf(withHook);
  assert.match(withHookText, /Mounted aegis-1/);
  assert.match(withHookText, /Mounted aegis-3/);
  assert.doesNotMatch(withHookText, /Mounted aegis-4/);
  assert.match(withHookText, /Fallback 4/);

  // While streaming: blocks render placeholder instead of mounting Host hook.
  const streamingInvoked = [];
  const streamingRoot = { ...root, children: ["aegis-1"] };
  const streamingState = makeState([streamingRoot, blocks[0]], { data: {}, runtimeState: { answerState: "streaming" } });
  const streamingTree = expand(
    RenderComponent({
      componentId: "root",
      context: makeContext(streamingState, {
        admittedAegisBlockIds: collectAdmittedAegisBlockIds(streamingState, { dataModel: streamingState.dataModel ?? {}, itemPointer: null }),
        renderAegisBlock: ({ componentId }) => {
          streamingInvoked.push(componentId);
          return React.createElement("div", null, "Should not mount");
        },
      }),
    }),
  );
  assert.deepEqual(streamingInvoked, []);
  assert.ok(collectElements(streamingTree).some((el) => el.props?.className === "lp-aegis-block-placeholder"));
  assert.match(textOf(streamingTree), /Preparing interactive block/);
});

test("LPAegisBlock_Default counts rendered instances inside repeated list templates (1-row and 4-row)", () => {
  const components = [
    {
      id: "root",
      component: "LPStack_Default",
      axis: "vertical",
      gap: "sm",
      align: "stretch",
      justify: "start",
      wrap: false,
      children: { componentId: "row-aegis", path: "/data/items" },
    },
    {
      id: "row-aegis",
      component: "LPAegisBlock_Default",
      artifact: makeArtifact("row"),
      fallback: { strategy: "replace_with_text", text: "Row Fallback" },
    },
  ];

  // Single-row repeated list: admitted and invokes Host renderAegisBlock.
  const oneRowState = makeState(components, { data: { items: [{ id: "r0" }] }, runtimeState: { answerState: "done" } });
  const oneRowAdmitted = collectAdmittedAegisBlockIds(oneRowState, { dataModel: oneRowState.dataModel, itemPointer: null });
  assert.deepEqual([...oneRowAdmitted], ["root/0:row-aegis"]);
  const oneRowMounted = [];
  const oneRowTree = expand(RenderComponent({
    componentId: "root",
    context: makeContext(oneRowState, {
      admittedAegisBlockIds: oneRowAdmitted,
      renderAegisBlock: ({ componentId }) => {
        oneRowMounted.push(componentId);
        return React.createElement("div", null, "Mounted Row");
      },
    }),
  }));
  assert.deepEqual(oneRowMounted, ["row-aegis"]);
  assert.match(textOf(oneRowTree), /Mounted Row/);

  // 4-row repeated list: first 3 rows invoke Host hook, 4th degrades to fallback text.
  const fourRowState = makeState(components, {
    data: { items: [{ id: "r0" }, { id: "r1" }, { id: "r2" }, { id: "r3" }] },
    runtimeState: { answerState: "done" },
  });
  const fourRowAdmitted = collectAdmittedAegisBlockIds(fourRowState, { dataModel: fourRowState.dataModel, itemPointer: null });
  assert.deepEqual([...fourRowAdmitted], ["root/0:row-aegis", "root/1:row-aegis", "root/2:row-aegis"]);
  let mountedCount = 0;
  const fourRowTree = expand(RenderComponent({
    componentId: "root",
    context: makeContext(fourRowState, {
      admittedAegisBlockIds: fourRowAdmitted,
      renderAegisBlock: () => {
        mountedCount += 1;
        return React.createElement("div", null, `Mounted #${mountedCount}`);
      },
    }),
  }));
  assert.equal(mountedCount, 3);
  assert.match(textOf(fourRowTree), /Mounted #3/);
  assert.match(textOf(fourRowTree), /Row Fallback/);

  // Two sibling lists sharing the same row template and 2-row data: 3 mount total, 4th degrades to fallback.
  const sharedTemplateComponents = [
    {
      id: "root",
      component: "LPStack_Default",
      axis: "vertical",
      gap: "sm",
      align: "stretch",
      justify: "start",
      wrap: false,
      children: ["list-a", "list-b"],
    },
    {
      id: "list-a",
      component: "LPStack_Default",
      axis: "vertical",
      gap: "sm",
      align: "stretch",
      justify: "start",
      wrap: false,
      children: { componentId: "row-aegis", path: "/data/items" },
    },
    {
      id: "list-b",
      component: "LPStack_Default",
      axis: "vertical",
      gap: "sm",
      align: "stretch",
      justify: "start",
      wrap: false,
      children: { componentId: "row-aegis", path: "/data/items" },
    },
    components[1],
  ];
  const sharedState = makeState(sharedTemplateComponents, {
    data: { items: [{ id: "r0" }, { id: "r1" }] },
    runtimeState: { answerState: "done" },
  });
  const sharedAdmitted = collectAdmittedAegisBlockIds(sharedState, { dataModel: sharedState.dataModel, itemPointer: null });
  assert.deepEqual([...sharedAdmitted], ["root/0/0:row-aegis", "root/0/1:row-aegis", "root/1/0:row-aegis"]);
  let sharedMountedCount = 0;
  const sharedTree = expand(RenderComponent({
    componentId: "root",
    context: makeContext(sharedState, {
      admittedAegisBlockIds: sharedAdmitted,
      renderAegisBlock: () => {
        sharedMountedCount += 1;
        return React.createElement("div", null, `Shared Mounted #${sharedMountedCount}`);
      },
    }),
  }));
  assert.equal(sharedMountedCount, 3);
  assert.match(textOf(sharedTree), /Shared Mounted #3/);
  assert.doesNotMatch(textOf(sharedTree), /Shared Mounted #4/);
  assert.match(textOf(sharedTree), /Row Fallback/);
});

test("visible hides components both literally and via data binding", () => {
  const components = [
    {
      id: "root",
      component: "LPStack_Default",
      axis: "vertical",
      gap: "sm",
      align: "stretch",
      justify: "start",
      wrap: false,
      children: ["hidden-literal", "hidden-bound", "shown-bound"],
    },
    { id: "hidden-literal", component: "LPText_Default", role: "body", text: "Literal Hidden", visible: false },
    { id: "hidden-bound", component: "LPText_Default", role: "body", text: "Bound Hidden", visible: { path: "/data/open" } },
    { id: "shown-bound", component: "LPText_Default", role: "body", text: "Bound Visible", visible: { path: "/data/shown" } },
  ];
  const state = makeState(components, { data: { open: false, shown: true }, runtimeState: { answerState: "done" } });
  const tree = expand(RenderComponent({ componentId: "root", context: makeContext(state) }));
  const text = textOf(tree);
  assert.doesNotMatch(text, /Literal Hidden/);
  assert.doesNotMatch(text, /Bound Hidden/);
  assert.match(text, /Bound Visible/);
});

test("local actions toggleLocalFlag, setValue, and copyText dispatch via onLocalAction and stay inert while streaming", () => {
  const state = makeState(
    [
      {
        id: "btn-toggle",
        component: "LPButton_Default",
        label: "Toggle",
        tapAction: { functionCall: { call: "toggleLocalFlag", args: { path: "/data/open" } } },
      },
      {
        id: "btn-set",
        component: "LPButton_Default",
        label: "Set",
        tapAction: { functionCall: { call: "setValue", args: { path: "/data/tab", value: "details" } } },
      },
      {
        id: "btn-copy",
        component: "LPButton_Default",
        label: "Copy",
        tapAction: { functionCall: { call: "copyText", args: { text: { path: "/data/code" } } } },
      },
    ],
    { data: { open: false, tab: "summary", code: "npm test" }, runtimeState: { answerState: "done" } },
  );
  const received = [];
  const ctx = makeContext(state, {
    onAction() { assert.fail("local action must not hit Host onAction"); },
    onLocalAction(action) {
      received.push([action.name, action.payload]);
      return true;
    },
  });
  for (const id of ["btn-toggle", "btn-set", "btn-copy"]) {
    const comp = state.components[id];
    const fn = actionHandler(comp.tapAction, comp, ctx);
    assert.ok(fn);
    assert.equal(fn.disabled, false);
    fn();
  }
  assert.deepEqual(received, [
    ["toggleLocalFlag", { path: "/data/open" }],
    ["setValue", { path: "/data/tab", value: "details" }],
    ["copyText", { text: "npm test" }],
  ]);

  // While streaming: local action handler is disabled and does not invoke onLocalAction.
  const streamingState = makeState([state.components["btn-toggle"]], { data: { open: false }, runtimeState: { answerState: "streaming" } });
  const streamingCtx = { ...ctx, state: streamingState, binding: { dataModel: streamingState.dataModel, itemPointer: null } };
  const streamingFn = actionHandler(streamingState.components["btn-toggle"].tapAction, streamingState.components["btn-toggle"], streamingCtx);
  assert.ok(streamingFn);
  assert.equal(streamingFn.disabled, true);
  streamingFn();
  assert.equal(received.length, 3);
});

test("LP-MDX component props render expected data attributes and table cell align overrides column align", () => {
  const components = [
    {
      id: "root",
      component: "LPStack_Default",
      axis: "vertical",
      gap: "sm",
      align: "stretch",
      justify: "start",
      wrap: false,
      padding: "md",
      background: "muted",
      border: "subtle",
      radius: "lg",
      children: ["card", "txt", "rich", "chip", "btn", "div"],
    },
    { id: "card", component: "LPCard_Default", variant: "elevated", radius: "lg", children: [] },
    { id: "txt", component: "LPText_Default", role: "body", text: "Styled", tone: "positive", align: "end" },
    { id: "rich", component: "LPRichText_Default", role: "body", tone: "warning", align: "center", content: [{ text: "Warn" }] },
    { id: "chip", component: "LPChip_Default", label: "Beta", tone: "accent", variant: "solid", size: "sm" },
    {
      id: "btn",
      component: "LPButton_Default",
      label: "Disabled",
      disabled: true,
      size: "lg",
      fullWidth: true,
      tapAction: { functionCall: { call: "copyText", args: { text: "hi" } } },
    },
    { id: "div", component: "LPDivider_Default", spacing: "lg" },
    {
      id: "tbl",
      component: "LPTable_Default",
      columns: [{ align: "start" }, { align: "start" }],
      header: [[{ content: [{ text: "Col A" }] }, { content: [{ text: "Col B" }], align: "end" }]],
      rows: [[{ content: [{ text: "Span" }], colSpan: 2, align: "center" }]],
    },
  ];
  const state = makeState(components);
  const ctx = makeContext(state);
  const tree = expand(RenderComponent({ componentId: "root", context: ctx }));
  const els = collectElements(tree);

  const stack = els.find((el) => el.props?.className === "lp-stack");
  assert.equal(stack.props["data-padding"], "md");
  assert.equal(stack.props["data-background"], "muted");
  assert.equal(stack.props["data-border"], "subtle");
  assert.equal(stack.props["data-radius"], "lg");

  const card = els.find((el) => el.props?.className?.includes("lp-card"));
  assert.equal(card.props["data-variant"], "elevated");
  assert.equal(card.props["data-radius"], "lg");

  const txt = els.find((el) => el.type === "p" && textOf(el) === "Styled");
  assert.equal(txt.props["data-tone"], "positive");
  assert.equal(txt.props["data-align"], "end");

  const rich = els.find((el) => el.props?.className?.includes("lp-rich-text"));
  assert.equal(rich.props["data-tone"], "warning");
  assert.equal(rich.props["data-align"], "center");

  const chip = els.find((el) => el.props?.className?.includes("lp-chip"));
  assert.equal(chip.props["data-variant"], "solid");
  assert.equal(chip.props["data-size"], "sm");

  const btn = els.find((el) => el.type === "button");
  assert.equal(btn.props.disabled, true);
  assert.equal(btn.props["data-size"], "lg");
  assert.equal(btn.props["data-full-width"], "true");

  const divider = els.find((el) => el.type === "hr");
  assert.equal(divider.props["data-spacing"], "lg");

  const { head, rows } = tableRows(state.components["tbl"], ctx);
  const thB = collectElements(expand(head[0])).find((el) => el.type === "th" && textOf(el) === "Col B");
  assert.equal(thB.props.style.textAlign, "end");

  const tdSpan = collectElements(expand(rows[0])).find((el) => el.type === "td" && textOf(el) === "Span");
  assert.equal(tdSpan.props.colSpan, 2);
  assert.equal(tdSpan.props.style.textAlign, "center");
});

test("form controls disable and drop input changes while streaming, and CSS styles checkbox lineThrough and slider marks", async () => {
  const controlComponents = [
    { id: "c-input", component: "LPInputField_Default", fieldId: "name", valuePath: "/data/name", label: "Name", inputType: "text", validation: "none", required: false, disabled: false },
    { id: "c-select", component: "LPSelect_Default", fieldId: "tier", valuePath: "/data/tier", label: "Tier", options: { path: "/data/tiers" }, required: false, disabled: false },
    { id: "c-check", component: "LPCheckbox_Default", fieldId: "done", valuePath: "/data/done", label: "Done", required: false, disabled: false, lineThrough: true },
    { id: "c-choice", component: "LPChoiceGroup_Default", fieldId: "plan", valuePath: "/data/plan", label: "Plan", options: { path: "/data/tiers" }, multiple: false, required: false, disabled: false },
    { id: "c-slider", component: "LPSlider_Default", fieldId: "seats", valuePath: "/data/seats", label: "Seats", min: 1, max: 100, step: 1, disabled: false, marks: [{ value: 1, label: "1" }, { value: 50, label: "50" }, { value: 100, label: "100+" }] },
    { id: "c-form", component: "LPForm_Default", title: "Config", submitLabel: "Apply", disabled: false, submitAction: { event: { name: "apply", context: {} } }, children: ["c-input", "c-select", "c-check", "c-choice", "c-slider"] },
  ];
  const baseData = { name: "Ada", tier: "pro", done: true, plan: "pro", seats: 100, tiers: [{ value: "pro", label: "Pro" }] };
  const streamingState = makeState(controlComponents, { data: baseData, runtimeState: { answerState: "streaming" } });
  const doneState = makeState(controlComponents, { data: baseData, runtimeState: { answerState: "done" } });

  const emitted = [];
  const streamingCtx = makeContext(streamingState, { onInputChange: (ev) => emitted.push(ev) });
  const doneCtx = makeContext(doneState, { onInputChange: (ev) => emitted.push(ev) });

  for (const comp of controlComponents) {
    assert.equal(isControlDisabled(comp, streamingCtx), true, `${comp.component} must disable while streaming`);
    assert.equal(isControlDisabled(comp, doneCtx), false, `${comp.component} must enable once done`);
    assert.equal(isControlDisabled({ ...comp, disabled: true }, doneCtx), true, `${comp.component} respects explicit disabled`);
    if (comp.valuePath) {
      emitInputChange(comp, streamingCtx, comp.fieldId, comp.valuePath, "next", true, null);
    }
  }
  assert.equal(emitted.length, 0, "streaming suppresses all onInputChange events");

  emitInputChange(controlComponents[0], doneCtx, "name", "/data/name", "Grace", true, null);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].value, "Grace");

  const marks = normalizeSliderMarks(controlComponents[4].marks, 1, 100);
  assert.equal(formatSliderValue(100, marks), "100+");

  const css = await readFile(new URL("../dist/styles/renderer.css", import.meta.url), "utf8");
  assert.match(css, /\.lp-check-option\[data-line-through="true"\]\s+label\s*\{[^}]*text-decoration:\s*line-through/);
  assert.match(css, /\.lp-slider-marks\s*\{/);
  assert.match(css, /\.lp-slider-mark-tick\s*\{/);
});

test("a password field's toggle names what it does, never the value, and follows the surface language", () => {
  const state = makeState([
    { id: "pw", component: "LPInputField_Default", fieldId: "pw", value: { path: "/data/pw" }, valuePath: "/data/pw",
      label: "Password", inputType: "password", validation: "none", required: true },
  ], { data: { pw: "hunter2" }, runtimeState: { answerState: "done" } });
  const toggled = [];
  const toggle = (revealed, extra = {}) => PasswordToggle({
    controlId: "f-pw", revealed, disabled: false, context: makeContext(state, extra), onToggle: () => toggled.push(revealed),
  });
  const hidden = toggle(false);
  assert.equal(hidden.type, "button");
  assert.equal(hidden.props.type, "button");
  assert.equal(hidden.props["aria-label"], "Show password");
  assert.equal(hidden.props["aria-controls"], "f-pw");
  assert.equal(hidden.props.children.props.name, "eye");
  assert.equal(hidden.props.children.props.decorative, true);
  const shown = toggle(true);
  assert.equal(shown.props["aria-label"], "Hide password");
  assert.equal(shown.props.children.props.name, "eye-off");
  shown.props.onClick();
  assert.deepEqual(toggled, [true]);
  assert.ok(!JSON.stringify([hidden.props, shown.props], (key, value) => (key === "context" ? undefined : value)).includes("hunter2"));
  const zh = makeState(state.components ? Object.values(state.components) : [], { data: { pw: "" }, runtimeState: { answerState: "done" } });
  zh.rendererHints = { locale: "zh-CN" };
  assert.equal(PasswordToggle({ controlId: "f", revealed: false, disabled: true, context: makeContext(zh), onToggle() {} }).props["aria-label"], "显示密码");
  assert.equal(PasswordToggle({ controlId: "f", revealed: false, disabled: true, context: makeContext(zh), onToggle() {} }).props.disabled, true);
});

test("renderer CSS keeps the password toggle a real target inside the field", async () => {
  const css = await readFile(new URL("../dist/styles/renderer.css", import.meta.url), "utf8");
  assert.match(css, /\.lp-field-reveal\s*\{[^}]*width:\s*40px;[^}]*height:\s*40px/);
  assert.match(css, /\.lp-field-reveal\s*\{\s*width:\s*44px;\s*height:\s*44px/);
  assert.match(css, /\.lp-field-reveal:focus-visible\s*\{[^}]*outline:/);
});
