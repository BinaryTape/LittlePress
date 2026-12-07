// The loader turns WASM traps and stack exhaustion into AnswerCoreError. Each test file runs in
// its own process, so poisoning the module here does not leak into other suites.
import assert from 'node:assert/strict';
import test from 'node:test';

import { AnswerCoreError, coreCrash, wasmCore } from '../dist/_core.js';

test('other errors pass through untouched', () => {
  const plain = new RangeError('Invalid array length');
  assert.equal(coreCrash(plain), plain);
  const other = new TypeError('boom');
  assert.equal(coreCrash(other), other);
  assert.doesNotThrow(() => wasmCore());
});

test('a JS stack overflow from WASM recursion becomes AnswerCoreError and poisons the module', () => {
  const overflow = new RangeError('Maximum call stack size exceeded');
  const converted = coreCrash(overflow);
  assert.ok(converted instanceof AnswerCoreError);
  assert.match(converted.message, /answer core panicked/);
  assert.throws(() => wasmCore(), AnswerCoreError);
});
