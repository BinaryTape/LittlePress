// The space above a section heading is a CSS rule, so what a unit test can hold is its
// contract: which stacks it applies to, which children open a section, where the amount
// comes from and where it is switched off. Compose and SwiftUI make the same decision in
// `StaticSectionRhythm`; a real browser measures it in the Playground's
// tests/e2e/section-rhythm.spec.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const css = await readFile(new URL("../src/styles/renderer.css", import.meta.url), "utf8");
const NEEDLE = "> :is(\n    h2:is(.lp-title, .lp-headline)";

function sectionRule() {
  const hit = css.indexOf(NEEDLE);
  assert.notEqual(hit, -1, "no section heading rule");
  const open = css.indexOf("{", hit);
  const close = css.indexOf("}", open);
  const previous = Math.max(css.lastIndexOf("}", hit), css.lastIndexOf("*/", hit) + 1);
  return { selector: css.slice(previous + 1, open).trim(), body: css.slice(open + 1, close).trim() };
}

test("the heading space applies to vertical stacks at the default rhythm only", () => {
  const [scope] = sectionRule().selector.split("\n  >");
  assert.ok(scope.includes('[data-gap="md"]'), "md stacks are in scope");
  assert.ok(scope.includes(":not([data-gap])"), "a stack with no gap is in scope");
  for (const excluded of ['[data-axis="horizontal"]', '[data-rhythm="tight"]', '[data-rhythm="loose"]']) {
    assert.ok(scope.includes(`:not(${excluded})`), `${excluded} must be excluded`);
  }
  for (const authored of ['[data-gap="xs"]', '[data-gap="sm"]', '[data-gap="lg"]']) {
    assert.ok(!scope.includes(authored), `an author-set ${authored} is never stacked`);
  }
});

test("a title, a headline or a column that opens with one starts a section", () => {
  const { selector } = sectionRule();
  const children = selector.slice(selector.indexOf("\n  >") + 4);
  // The text renderer draws both roles as an H2; body, caption and heading stay inside a section.
  assert.ok(children.includes("h2:is(.lp-title, .lp-headline)"));
  assert.ok(children.includes('.lp-stack:not([data-axis="horizontal"]):has(> h2:first-child:is(.lp-title, .lp-headline))'));
  assert.ok(children.includes('> .lp-stack:first-child:not([data-axis="horizontal"]) > h2:first-child:is(.lp-title, .lp-headline))'));
  assert.ok(!/lp-heading|lp-body|lp-caption/.test(children), "only titles and headlines open a section");

  // A surface or card that starts with its title is unchanged, and a kicker keeps its heading.
  assert.ok(children.includes(":not(:first-child)"));
  assert.ok(children.includes(":not(.lp-kicker + *)"));
});

test("the amount is the section gap minus the stack's own gap, and can be switched off", () => {
  const { body } = sectionRule();
  // Only the leading edge moves, so the heading stays close to the paragraph under it.
  assert.equal(body.split(":")[0].trim(), "margin-block-start");
  assert.equal(body.match(/margin|padding/g).length, 1);
  assert.match(body, /var\(--lp-block-lead, calc\(var\(--lp-section-gap, 36px\) - var\(--lp-block-base, 16px\)\)\)/);
  // 16px is the gap of every stack in scope here.
  assert.match(css, /\.a2ui-surface \.lp-stack,\n\.a2ui-surface \.lp-section,\n\.a2ui-surface \.lp-list \{ display: grid; gap: 16px;/);
  assert.ok(!/\.lp-stack\[data-gap="md"\]/.test(css), "md keeps the 16px default");
});

test("the text renderer draws titles and headlines as the H2 the rule matches", async () => {
  const source = await readFile(new URL("../src/core/baseComponents.tsx", import.meta.url), "utf8");
  assert.match(source, /const Tag = role === "title" \|\| role === "headline" \? "h2" : "p";/);
  assert.match(source, /<Tag id=\{id\} className=\{`lp-\$\{role\}`\}[^>]*>/);
  assert.match(source, /className="lp-kicker|className=\{`lp-kicker/);
});
