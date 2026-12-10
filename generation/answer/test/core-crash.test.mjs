// The loader turns WASM traps and stack exhaustion into AnswerCoreError. Each test file runs in
// its own process, so poisoning the module here does not leak into other suites.
import assert from 'node:assert/strict';
import test from 'node:test';

import { AnswerCoreError, coreCrash, wasmCore } from '../dist/_core.js';
import { compileMarkdown } from '../dist/markdown.js';
import { compileLpmdx } from '../dist/mdx.js';

test('other errors pass through untouched', () => {
  const plain = new RangeError('Invalid array length');
  assert.equal(coreCrash(plain), plain);
  const other = new TypeError('boom');
  assert.equal(coreCrash(other), other);
  assert.doesNotThrow(() => wasmCore());
});

// Before the core walked emphasis with a heap stack, these overflowed the WASM stack from about
// 2,000 levels and the trap poisoned the module for every later compile in the process.
const deepEmphasis = (levels) => [
  '*a _b '.repeat(levels / 2) + 'x' + ' b_ a*'.repeat(levels / 2),
  '**a __b '.repeat(levels / 2) + 'x' + ' b__ a**'.repeat(levels / 2),
  '~~a '.repeat(levels) + 'x' + ' a~~'.repeat(levels),
  '*'.repeat(levels) + 'x' + '*'.repeat(levels),
];

const spanText = (compiled) => [...compiled.components.values()]
  .flatMap((component) => component.content ?? []).map((span) => span.text).join('');

test('a normal compile still works after deeply nested emphasis', async () => {
  for (const levels of [2_000, 20_000]) {
    for (const text of deepEmphasis(levels)) {
      assert.ok(spanText(compileMarkdown(text)).includes('x'));
      assert.ok(spanText(await compileLpmdx(text, { final: true })).includes('x'));
    }
  }
  assert.doesNotThrow(() => wasmCore());
  const spans = compileMarkdown('**bold** and *em*').components.get('b1').content;
  assert.deepEqual(spans.map((span) => span.marks), [['bold'], undefined, ['italic']]);
});

test('a JS stack overflow from WASM recursion becomes AnswerCoreError and poisons the module', () => {
  const overflow = new RangeError('Maximum call stack size exceeded');
  const converted = coreCrash(overflow);
  assert.ok(converted instanceof AnswerCoreError);
  assert.match(converted.message, /answer core panicked/);
  assert.throws(() => wasmCore(), AnswerCoreError);
});
