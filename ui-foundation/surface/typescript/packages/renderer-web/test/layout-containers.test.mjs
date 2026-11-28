import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  isLayoutContainer,
  layoutContainerComponents,
  layoutGridStyle,
  layoutPageStyle,
  layoutSlotStyle,
  printPageSize,
  printSlotStyle,
  printTextAreaStyle,
  printTypeVariables,
} from "../src/page/layoutGeometry.ts";
import { legacyFoundationComponentAliases } from "../src/core/catalog.ts";

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));

test("page margins become percentages of the trim box", () => {
  const style = layoutPageStyle({
    trimWidthMm: 297,
    trimHeightMm: 210,
    marginInnerPt: 155.6299,
    marginOuterPt: 311.2598,
    marginTopPt: 63.0919,
    marginBottomPt: 126.1837,
  });
  // 297mm = 841.8898pt; 155.6299 / 841.8898 = 18.486%
  assert.equal(style.paddingLeft, "18.486%");
  assert.equal(style.paddingRight, "36.972%");
  assert.equal(style.paddingTop, "10.599%");
  assert.equal(style.paddingBottom, "21.198%");
});

test("grid exposes the engine's column count and gutter ratio", () => {
  const style = layoutGridStyle({ columns: 12, gutterPt: 14, trackWidthPt: 18.4167 });
  assert.equal(style.display, "grid");
  assert.equal(style.gridTemplateColumns, "repeat(12, minmax(0, 1fr))");
  // total = 12*18.4167 + 11*14 = 375.0004pt; 14/375 = 3.733%
  assert.equal(style.columnGap, "3.733%");
});

test("slot placement maps 1:1 onto grid lines", () => {
  const style = layoutSlotStyle({ col: 1, colSpan: 8, row: 3, rowSpan: 3 });
  assert.equal(style.gridColumn, "1 / span 8");
  assert.equal(style.gridRow, "3 / span 3");
});

test("missing or invalid geometry degrades to no style, never throws", () => {
  assert.deepEqual(layoutPageStyle({}), {});
  assert.deepEqual(layoutSlotStyle({ col: "x", colSpan: -1 }), {});
  const grid = layoutGridStyle({});
  assert.equal(grid.display, "grid");
  assert.equal(grid.gridTemplateColumns, undefined);
});

test("print page size prefers the engine's pt dims and falls back to trim mm", () => {
  assert.deepEqual(printPageSize({ pageWidthPt: 595.2756, pageHeightPt: 841.8898 }), {
    width: 595.2756,
    height: 841.8898,
  });
  // Older bundle without pt dims: 210mm x 297mm -> 595.2756 x 841.8898pt.
  const fallback = printPageSize({ trimWidthMm: 210, trimHeightMm: 297 });
  assert.ok(Math.abs(fallback.width - 595.2756) < 0.001);
  assert.ok(Math.abs(fallback.height - 841.8898) < 0.001);
  assert.equal(printPageSize({}), null);
});

test("print text area and slots are absolute rectangles in engine points", () => {
  const area = printTextAreaStyle({
    marginInnerPt: 51,
    marginTopPt: 45.5,
    textAreaWidthPt: 466,
    textAreaHeightPt: 663,
  });
  assert.equal(area.position, "absolute");
  assert.equal(area.left, "51px");
  assert.equal(area.top, "45.5px");
  assert.equal(area.width, "466px");
  assert.equal(area.height, "663px");

  const slot = printSlotStyle({ xPt: 0, yPt: 117, widthPt: 306, heightPt: 208 });
  assert.equal(slot.left, "0px");
  assert.equal(slot.top, "117px");
  assert.equal(slot.width, "306px");
  assert.equal(slot.height, "208px");
});

test("print type scale derives every role from bodySizePt x modularRatio", () => {
  const vars = printTypeVariables({
    bodySizePt: 10,
    lineHeightRatio: 1.45,
    baselinePt: 14.5,
    modularRatio: 1.25,
  });
  assert.equal(vars["--pp-body"], "10px");
  assert.equal(vars["--pp-body-lh"], "1.45");
  assert.equal(vars["--pp-baseline"], "14.50px");
  // 10 x 1.25^4 = 24.41, ^2 = 15.63, ^1 = 12.50, ^-1 = 8.00
  assert.equal(vars["--pp-display"], "24.41px");
  assert.equal(vars["--pp-title"], "15.63px");
  assert.equal(vars["--pp-heading"], "12.50px");
  assert.equal(vars["--pp-caption"], "8.00px");
  // No body size -> no print typography takeover.
  assert.equal(printTypeVariables({}), null);
  // Missing ratio falls back to 1.2 so old bundles still get a hierarchy.
  const fallback = printTypeVariables({ bodySizePt: 10 });
  assert.equal(fallback["--pp-heading"], "12.00px");
});

test("print and flow materializations are both wired into the renderers", async () => {
  const source = await readFile(resolve(packageRoot, "src/page/layoutComponents.tsx"), "utf8");
  // Print half: fixed page with zoom-to-fit, absolute slots, overset flags.
  assert.match(source, /a2ui-print-page/);
  assert.match(source, /a2ui-print-textarea/);
  assert.match(source, /data-overset/);
  assert.match(source, /data-overlay/);
  assert.match(source, /a2ui-print-unplaced/);
  // Flow half: plain column, no print geometry.
  assert.match(source, /a2ui-flow-grid/);
  assert.match(source, /a2ui-flow-slot/);
  // The mode comes from the render context, resolved once at the surface.
  assert.match(source, /context\.layout === "print"/);
});

test("the container table and the degraded branch are wired into the dispatcher", async () => {
  const source = await readFile(resolve(packageRoot, "src/core/registry.tsx"), "utf8");
  for (const name of layoutContainerComponents) {
    assert.ok(isLayoutContainer(name));
    assert.match(
      legacyFoundationComponentAliases[name] ?? "",
      /^lp\.layout-/,
      `${name} must map to a Foundation primitive`,
    );
  }
  assert.match(source, /"lp\.layout-page": renderLayoutPage/);
  assert.match(source, /"lp\.layout-grid": renderLayoutGrid/);
  assert.match(source, /"lp\.layout-slot": renderLayoutSlot/);
  const dispatcher = source.slice(source.indexOf("export function RenderComponent"));
  assert.match(dispatcher, /context\.registry\[component\.component\]/);
  assert.match(dispatcher, /hasRenderableChildren\(component\)/);
  assert.match(dispatcher, /a2ui-degraded-container/);
});
