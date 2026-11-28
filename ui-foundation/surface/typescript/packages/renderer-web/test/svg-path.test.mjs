import assert from "node:assert/strict";
import test from "node:test";

import { elementToCommands, encodeIcon, formatNumber, nativeElements, pathToCommands, samplePoints } from "../scripts/svg-path.mjs";
import { lucideIconNodes } from "../dist/core/iconNodes.generated.js";

/** Evaluate a cubic segment at t. */
test("arcs become cubics that stay on the circle", () => {
  // Two half-circle arcs (the way Lucide draws `circle` in path form).
  const commands = pathToCommands("M0 12a12 12 0 1 0 24 0a12 12 0 1 0-24 0");
  const arcs = commands.filter(([op]) => op === "C");
  assert.equal(arcs.length, 4, "each 180° arc splits into two ≤90° cubics");
  for (const [x, y] of samplePoints(commands)) {
    assert.ok(Math.abs(Math.hypot(x - 12, y - 12) - 12) < 0.03, `point (${x}, ${y}) left the circle`);
  }
});

test("arc flags may be packed without separators", () => {
  const spaced = pathToCommands("M1 1a1 1 0 0 1 2 2");
  const packed = pathToCommands("M1 1a1 1 0 012 2");
  assert.deepEqual(packed, spaced);
  const trailingFraction = pathToCommands("M1 1a1 1 0 01.5 .5");
  assert.equal(trailingFraction.at(-1)[5], 1.5);
});

test("quadratics are elevated exactly and shorthand reflects the last control", () => {
  const quad = pathToCommands("M0 0Q4 8 8 0");
  assert.deepEqual(quad[1].slice(1, 5).map((v) => +v.toFixed(6)), [2.666667, 5.333333, 5.333333, 5.333333]);
  const [mid] = samplePoints(quad).filter(([x]) => Math.abs(x - 4) < 1e-9);
  assert.ok(Math.abs(mid[1] - 4) < 1e-9, "quadratic midpoint is preserved");

  const explicit = pathToCommands("M0 0C1 2 3 2 4 0C5 -2 7 -2 8 0");
  const shorthand = pathToCommands("M0 0C1 2 3 2 4 0S7 -2 8 0");
  assert.deepEqual(shorthand, explicit);
  // Without a preceding curve the reflected control collapses onto the current point.
  assert.deepEqual(pathToCommands("M0 0S7 -2 8 0")[1].slice(1, 3), [0, 0]);
});

test("relative commands after a close resume from the subpath start", () => {
  const commands = pathToCommands("M2 2h4v4h-4zm1 1h2");
  assert.deepEqual(commands.at(-2), ["M", 3, 3]);
  assert.deepEqual(commands.at(-1), ["L", 5, 3]);
});

test("primitives resolve to closed outlines with rounded corners clamped", () => {
  const circle = elementToCommands(["circle", { cx: 12, cy: 12, r: 3 }]).commands;
  assert.equal(circle.filter(([op]) => op === "C").length, 4);
  assert.deepEqual(circle.at(-1), ["Z"]);
  for (const [x, y] of samplePoints(circle)) assert.ok(Math.abs(Math.hypot(x - 12, y - 12) - 3) < 0.01);

  const square = elementToCommands(["rect", { x: 2, y: 2, width: 8, height: 8 }]).commands;
  assert.deepEqual(square, [["M", 2, 2], ["L", 10, 2], ["L", 10, 10], ["L", 2, 10], ["Z"]]);

  // SVG clamps rx and ry independently: rx to half the width, ry (defaulting to rx) to half the height.
  const pill = elementToCommands(["rect", { x: 0, y: 0, width: 20, height: 8, rx: 100 }]).commands;
  assert.deepEqual(pill[0], ["M", 10, 0]);
  assert.deepEqual(pill[2].slice(5), [20, 4], "first corner ends at the right edge, half way down");

  assert.deepEqual(elementToCommands(["line", { x1: 1, y1: 2, x2: 3, y2: 4 }]).commands, [["M", 1, 2], ["L", 3, 4]]);
  assert.deepEqual(elementToCommands(["polygon", { points: "0 0 4 0 2 3" }]).commands.at(-1), ["Z"]);
  assert.equal(elementToCommands(["circle", { cx: 1, cy: 1, r: 1, fill: "currentColor" }]).fill, true);
  assert.throws(() => elementToCommands(["circle", { cx: 1, cy: 1, r: 1, fill: "red" }]), /unexpected fill/u);
});

test("every bundled icon normalises to finite M/L/C/Z inside the viewBox", () => {
  let elementCount = 0;
  const droppers = [];
  for (const [name, iconNode] of Object.entries(lucideIconNodes)) {
    const { elements, dropped } = nativeElements(iconNode, name);
    if (dropped.length > 0) droppers.push(name);
    assert.ok(elements.length > 0, `${name} has nothing to draw`);
    for (const { commands } of elements) {
      elementCount += 1;
      assert.equal(commands[0][0], "M", `${name} does not start with a move`);
      for (const [op, ...numbers] of commands) {
        assert.ok(["M", "L", "C", "Z"].includes(op), `${name} emitted ${op}`);
        for (const value of numbers) assert.ok(Number.isFinite(value), `${name} has a non-finite coordinate`);
      }
      // Control points of an arc's cubic may legitimately sit outside the box; the
      // curve itself must not.
      for (const [x, y] of samplePoints(commands)) {
        assert.ok(x > -0.5 && x < 24.5 && y > -0.5 && y < 24.5, `${name} draws outside the 24-unit box at (${x}, ${y})`);
      }
    }
  }
  assert.ok(elementCount > 4000, `only ${elementCount} elements were normalised`);
  // Upstream `save-off` carries one stray path far outside the viewBox; nothing else does.
  assert.deepEqual(droppers, ["save-off"]);
});

test("the compact encoding round-trips element count and fill markers", () => {
  const encoded = encodeIcon(lucideIconNodes.hospital, "hospital");
  assert.equal(encoded.split("|").length, lucideIconNodes.hospital.length);
  assert.ok(encoded.split("|").every((element) => element.startsWith("s ")));
  const scatter = encodeIcon(lucideIconNodes["chart-scatter"], "chart-scatter");
  assert.ok(scatter.split("|").some((element) => element.startsWith("f ")));
  assert.equal(formatNumber(-0.0004), "0");
  assert.equal(formatNumber(16.8954), "16.895");
});
