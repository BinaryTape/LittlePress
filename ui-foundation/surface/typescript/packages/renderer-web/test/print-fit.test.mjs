import test from "node:test";
import assert from "node:assert/strict";

import { validateSlotAllocation } from "../src/page/printFit.ts";

test("fixed children plus gaps may exactly fill a slot", () => {
  assert.deepEqual(
    validateSlotAllocation({
      slotHeightPt: 100,
      gapPt: 10,
      children: [
        { componentId: "lead", heightPt: 45, mode: "fixed" },
        { componentId: "body", heightPt: 45, mode: "fixed" },
      ],
    }),
    [],
  );
});

test("fixed children plus gaps cannot exceed the slot", () => {
  const issues = validateSlotAllocation({
    slotHeightPt: 100,
    gapPt: 10,
    children: [
      { componentId: "lead", heightPt: 47, mode: "fixed" },
      { componentId: "body", heightPt: 45, mode: "fixed" },
    ],
  });
  assert.equal(issues.length, 1);
  assert.equal(issues[0].kind, "allocation-overflow");
  assert.deepEqual(issues[0].componentIds, ["lead", "body"]);
});

test("fill is slot-exclusive", () => {
  const issues = validateSlotAllocation({
    slotHeightPt: 100,
    gapPt: 0,
    children: [
      { componentId: "hero", heightPt: 100, mode: "fill" },
      { componentId: "caption", heightPt: 10, mode: "fixed" },
    ],
  });
  assert.equal(issues.length, 1);
  assert.match(issues[0].detail, /only child/);
});

test("two-dimensional child rectangles may share a row without a false height overflow", () => {
  const issues = validateSlotAllocation({
    slotWidthPt: 100,
    slotHeightPt: 50,
    gapPt: 10,
    children: [
      { componentId: "left", heightPt: 50, mode: "fixed", rect: { xPt: 0, yPt: 0, widthPt: 45, heightPt: 50 } },
      { componentId: "right", heightPt: 50, mode: "fixed", rect: { xPt: 55, yPt: 0, widthPt: 45, heightPt: 50 } },
    ],
  });
  assert.deepEqual(issues, []);
});

test("two-dimensional child rectangles cannot overlap or leave the slot", () => {
  const issues = validateSlotAllocation({
    slotWidthPt: 100,
    slotHeightPt: 50,
    gapPt: 0,
    children: [
      { componentId: "left", heightPt: 40, rect: { xPt: 0, yPt: 0, widthPt: 60, heightPt: 40 } },
      { componentId: "right", heightPt: 40, rect: { xPt: 50, yPt: 20, widthPt: 60, heightPt: 40 } },
    ],
  });
  assert.deepEqual(issues.map((issue) => issue.kind).sort(), ["child-out-of-bounds", "child-overlap"]);
});
