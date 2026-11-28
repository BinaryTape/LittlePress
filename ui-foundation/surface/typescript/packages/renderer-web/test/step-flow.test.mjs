import test from "node:test";
import assert from "node:assert/strict";

import { stepFlowState } from "../src/core/components/stepFlow.ts";

test("a step written as upcoming is drawn as pending", () => {
  // The component description said `upcoming` until 2026-09-23 while every renderer
  // read `pending`, so stored hand-written surfaces may carry either word.
  assert.equal(stepFlowState("upcoming"), "pending");
  for (const state of ["done", "current", "pending", "error"]) {
    assert.equal(stepFlowState(state), state);
  }
  // An unknown state keeps the plain marker; a missing one is inferred from the current step.
  assert.equal(stepFlowState("skipped"), "skipped");
  assert.equal(stepFlowState(null), null);
});
