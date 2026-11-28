import test from "node:test";
import assert from "node:assert/strict";
import React from "react";

import { applyMessages, createEmptyA2uiState } from "../dist/index.js";
import { rendererRegistry } from "../dist/internal/dsh.js";
import { RenderComponent } from "../dist/core/registry.js";
import { collectAdmittedAegisBlockIds } from "../dist/core/FoundationA2uiSurface.js";

function makeState(components, dataModel = { data: {}, runtimeState: { answerState: "done" } }) {
  return applyMessages(createEmptyA2uiState(), [
    {
      version: "v1.0",
      createSurface: {
        surfaceId: "surface.w2-test",
        catalogId: "https://littlepress.ai/catalogs/base",
        components,
        dataModel,
      },
    },
  ]);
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

test("LPPopover_Default registers under lp.popover and passes trigger/content children and metadata", () => {
  assert.equal(typeof rendererRegistry["lp.popover"], "function");
  assert.equal(rendererRegistry["LPPopover_Default"], rendererRegistry["lp.popover"]);

  const state = makeState([
    {
      id: "root",
      component: "LPPopover_Default",
      placement: "top",
      label: "Fee breakdown",
      closeLabel: "Dismiss",
      triggerVariant: "outline",
      triggerIntent: "ink",
      triggerSize: "sm",
      children: ["trig", "panel"],
    },
    { id: "trig", component: "LPRichText_Default", role: "body", content: [{ text: "View fees" }] },
    { id: "panel", component: "LPRichText_Default", role: "body", content: [{ text: "Origination fee: 0.5%" }] },
  ]);

  const element = rendererRegistry["lp.popover"](state.components["root"], makeContext(state));
  assert.ok(React.isValidElement(element));
  assert.equal(element.props.component.id, "root");
  assert.equal(element.props.component.placement, "top");
  assert.equal(element.props.component.label, "Fee breakdown");
  assert.equal(element.props.component.closeLabel, "Dismiss");
  assert.equal(element.props.component.triggerVariant, "outline");
  assert.deepEqual(element.props.component.children, ["trig", "panel"]);

  // Child traversal includes popover subtrees for Aegis admission accounting.
  const withAegis = makeState([
    { id: "root", component: "LPPopover_Default", children: ["trig", "aegis-1"] },
    { id: "trig", component: "LPRichText_Default", role: "body", content: [{ text: "Calc" }] },
    {
      id: "aegis-1",
      component: "LPAegisBlock_Default",
      artifact: {
        schema_version: "1.0",
        artifact_id: "a1",
        artifact_revision: 1,
        bridge_version: 1,
        runtime: { id: "aegis-quickjs-ui", version: "1.0.0", manifest_sha256: "a".repeat(64) },
        source: { asset_key: "a1.js", media_type: "text/javascript", size_bytes: 12, sha256: "b".repeat(64) },
        dependencies: [],
        inputs: {},
        outputs: {},
        required_actions: [],
        client_effects: [],
        fallback: { text: "Fallback" },
      },
      fallback: { strategy: "replace_with_text", text: "Fallback" },
    },
  ]);
  const admitted = collectAdmittedAegisBlockIds(withAegis, { dataModel: withAegis.dataModel ?? {}, itemPointer: null });
  assert.deepEqual([...admitted], ["root/1:aegis-1"]);
});

test("LPTabs_Default and LPChoiceGroup_Default accept variant=segmented", () => {
  const state = makeState(
    [
      {
        id: "tabs",
        component: "LPTabs_Default",
        variant: "segmented",
        labels: ["Monthly", "Yearly"],
        initialIndex: 1,
        children: ["p0", "p1"],
      },
      { id: "p0", component: "LPRichText_Default", role: "body", content: [{ text: "$29/mo" }] },
      { id: "p1", component: "LPRichText_Default", role: "body", content: [{ text: "$278/yr" }] },
      {
        id: "choice",
        component: "LPChoiceGroup_Default",
        fieldId: "billing",
        label: "Billing",
        valuePath: "/data/billing",
        multiple: false,
        variant: "segmented",
        options: { path: "/data/options" },
      },
    ],
    {
      data: {
        billing: "monthly",
        options: [
          { value: "monthly", label: "Monthly" },
          { value: "yearly", label: "Yearly" },
        ],
      },
      runtimeState: { answerState: "done" },
    },
  );

  const tabsEl = rendererRegistry["lp.tabs"](state.components["tabs"], makeContext(state));
  assert.ok(React.isValidElement(tabsEl));
  assert.equal(tabsEl.props.component.variant, "segmented");
  assert.deepEqual(tabsEl.props.component.labels, ["Monthly", "Yearly"]);
  assert.equal(tabsEl.props.component.initialIndex, 1);

  const choiceEl = rendererRegistry["lp.choice-group"](state.components["choice"], makeContext(state));
  assert.ok(React.isValidElement(choiceEl));
  assert.equal(choiceEl.props.component.variant, "segmented");
  assert.equal(choiceEl.props.component.multiple, false);
});
