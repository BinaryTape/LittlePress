// Deeply nested emphasis must compile in the Rust core's WASM build, and must not poison the module:
// a stack overflow traps the instance, so every later compile in the process would fail.
//
// It runs against a `wasm-bindgen --target nodejs` package named by ANSWER_WASM_PKG
// (generation/answer-core/scripts/verify-mvp.sh sets it) and is skipped without one:
//   ANSWER_WASM_PKG=/path/to/littlepress_answer_wasm.js node --test test/wasm-deep-emphasis.test.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const pkg = process.env.ANSWER_WASM_PKG;
const core = pkg ? createRequire(import.meta.url)(pkg) : undefined;

const inputs = (levels) => [
  ["em/em", "*a _b ".repeat(levels / 2) + "x" + " b_ a*".repeat(levels / 2)],
  ["strong/strong", "**a __b ".repeat(levels / 2) + "x" + " b__ a**".repeat(levels / 2)],
  ["strikethrough", "~~a ".repeat(levels) + "x" + " a~~".repeat(levels)],
  ["delimiter run", "*".repeat(levels) + "x" + "*".repeat(levels)],
];

function compile(text, format, done) {
  const request = {
    text,
    surface_id: "s-deep",
    catalog_id: "littlepress.catalog",
    format,
    done,
  };
  return JSON.parse(core.compileAnswer(JSON.stringify(request)));
}

function texts(bundle) {
  const message = bundle.messages.find((m) => m.createSurface || m.updateComponents);
  const components = (message.createSurface || message.updateComponents).components;
  return components.flatMap((c) => (c.content || []).map((span) => span.text)).join("");
}

for (const levels of [2_000, 20_000]) {
  for (const [name, text] of inputs(levels)) {
    for (const format of ["markdown", "lp-mdx"]) {
      for (const done of [true, false]) {
        test(`${name} x ${levels} (${format}, done=${done})`, { skip: !core && "set ANSWER_WASM_PKG" }, () => {
          assert.ok(texts(compile(text, format, done)).includes("x"));
        });
      }
    }
  }
}

test("the module still compiles after the deep inputs", { skip: !core && "set ANSWER_WASM_PKG" }, () => {
  const bundle = JSON.parse(core.compileMarkdownAnswer("**bold** and *em*", "s-after", "cat-1", true));
  const components = bundle.messages[0].createSurface.components;
  assert.deepEqual(components[1].content.map((s) => s.marks), [["bold"], undefined, ["italic"]]);
});
