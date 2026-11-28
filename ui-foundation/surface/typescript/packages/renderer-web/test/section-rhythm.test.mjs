// The section rhythm is a CSS rule, so what a unit test can hold is its contract:
// which stacks it applies to, which children count as data blocks, where the amount
// comes from, and where it is switched off. The measured behaviour is covered by
// playground/web/tests/e2e/section-rhythm.spec.ts, which runs a real browser.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const PACKS = ["neutral", "editorial", "minimal", "system", "m3"];
const BLOCKS = [".lp-metric-strip", ".lp-chart-frame", ".lp-comparison-table", ".lp-step-flow", ".lp-stack:has(> .lp-row)"];

async function css(name) {
  return readFile(new URL(`../src/styles/${name}`, import.meta.url), "utf8");
}

/** The whole selector and the declarations of the first rule containing `needle`. */
function ruleAfter(source, needle) {
  const hit = source.indexOf(needle);
  assert.notEqual(hit, -1, `no rule containing ${needle}`);
  const open = source.indexOf("{", hit);
  const close = source.indexOf("}", open);
  // Back up to whatever ended the previous rule or comment, so the selector is whole.
  const previous = Math.max(source.lastIndexOf("}", hit), source.lastIndexOf("*/", hit) + 1);
  return {
    selector: source.slice(previous + 1, open).trim(),
    body: source.slice(open + 1, close).trim(),
  };
}

test("every style pack sets its own --block-gap", async () => {
  const tokens = await css("pack-tokens.generated.css");
  for (const pack of PACKS) {
    const block = ruleAfter(tokens, `.a2ui-surface[data-pack="${pack}"] {`);
    assert.match(block.body, /--block-gap: \d+px;/, `${pack} has no --block-gap`);
  }
});

test("the section rhythm applies to vertical stacks at the default rhythm only", async () => {
  const primitives = await css("semantic-primitives.css");
  const rule = ruleAfter(primitives, "> :is(.lp-metric-strip");
  const [scope] = rule.selector.split(">");

  // Only the default rhythm: an author who tightened or loosened a stack keeps it.
  assert.ok(scope.includes('[data-gap="md"]'), "md stacks are in scope");
  assert.ok(scope.includes(":not([data-gap])"), "a stack with no gap is in scope");
  for (const excluded of ['[data-axis="horizontal"]', '[data-rhythm="tight"]', '[data-rhythm="loose"]']) {
    assert.ok(scope.includes(`:not(${excluded})`), `${excluded} must be excluded`);
  }
  for (const authored of ['[data-gap="xs"]', '[data-gap="sm"]', '[data-gap="lg"]']) {
    assert.ok(!scope.includes(authored), `${authored} must not be in scope`);
  }
});

test("the space goes above a data block, and never to the first child", async () => {
  const primitives = await css("semantic-primitives.css");
  const rule = ruleAfter(primitives, "> :is(.lp-metric-strip");
  const children = rule.selector.slice(rule.selector.indexOf(">") + 1);

  const listed = children
    .slice(children.indexOf(":is(") + 4, children.indexOf("):not(:first-child)"))
    .split(",")
    .map((part) => part.trim());
  assert.deepEqual(listed, BLOCKS);
  assert.ok(children.includes(":not(:first-child)"), "the first child is never pushed down");

  // Only the leading edge moves, so a caption written after a block stays with it.
  assert.equal(rule.body.split(":")[0].trim(), "margin-block-start");
  assert.equal(rule.body.match(/margin|padding/g).length, 1);
});

test("the amount is the pack token minus the gap the stack already provides", async () => {
  const primitives = await css("semantic-primitives.css");
  const rule = ruleAfter(primitives, "> :is(.lp-metric-strip");
  assert.match(rule.body, /var\(--lp-block-lead, calc\(var\(--block-gap, var\(--space-lg\)\) - var\(--lp-block-base\)\)\)/);

  // The eligible stack publishes its own gap; a block that is itself a stack carries
  // a --lp-stack-gap of its own and would otherwise subtract the wrong number.
  const base = ruleAfter(primitives, '.a2ui-surface .lp-stack:is([data-gap="md"]');
  assert.equal(base.body, "--lp-block-base: var(--lp-stack-gap);");

  // Every gap the stack can have has to be readable as a value, or the subtraction
  // silently falls back to the 20px default.
  for (const [selector, value] of [
    [".a2ui-surface .lp-stack {", "20px"],
    ['.a2ui-surface .lp-stack[data-gap="xs"]', "6px"],
    ['.a2ui-surface .lp-stack[data-gap="sm"]', "10px"],
    ['.a2ui-surface .lp-stack[data-gap="md"] {', "16px"],
    ['.a2ui-surface .lp-stack[data-gap="lg"]', "24px"],
    ['.a2ui-surface .lp-stack[data-rhythm="tight"]', "10px"],
    ['.a2ui-surface .lp-stack[data-rhythm="loose"]', "32px"],
  ]) {
    assert.match(ruleAfter(primitives, selector).body, new RegExp(`--lp-stack-gap: ${value};`), selector);
  }
  assert.match(ruleAfter(primitives, ".a2ui-surface .lp-stack {").body, /gap: var\(--lp-stack-gap\)/);
});

test("a Fixed Layout print page keeps its own baseline rhythm", async () => {
  const materialization = await css("semantic-materialization.css");
  const off = ruleAfter(materialization, ".a2ui-print-page { --lp-block-lead");
  assert.equal(off.selector, ".a2ui-print-page");
  assert.equal(off.body, "--lp-block-lead: 0px;");
});

test("a section heading sits further from the content above it than a data block does", async () => {
  // Foundation puts the space above a heading that opens a section and reads the total
  // from --lp-section-gap. Every pack must give it more than its own --block-gap.
  const primitives = await css("semantic-primitives.css");
  const rule = ruleAfter(primitives, ".a2ui-surface { --lp-section-gap");
  assert.equal(rule.selector, ".a2ui-surface");
  assert.equal(rule.body, "--lp-section-gap: calc(var(--block-gap, var(--space-lg)) + var(--space-xs, 8px));");

  const tokens = await css("pack-tokens.generated.css");
  for (const pack of PACKS) {
    const block = ruleAfter(tokens, `.a2ui-surface[data-pack="${pack}"] {`).body;
    const blockGap = Number(block.match(/--block-gap: (\d+)px;/)[1]);
    const step = Number(block.match(/--space-xs: (\d+)px;/)[1]);
    assert.ok(step >= 8, `${pack}: a section must sit at least 8px further than a block`);
    assert.ok(blockGap > 16, `${pack}: a block must sit further than the paragraph gap`);
  }
});
