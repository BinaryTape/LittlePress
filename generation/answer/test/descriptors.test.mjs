import assert from 'node:assert/strict';
import test from 'node:test';
import { ANSWER_AUTHORING, ANSWER_SOURCE, LPMDX_AUTHORING } from '../dist/index.js';

test('descriptors match the Python compiler (answer/artifact.py)', () => {
  assert.deepEqual(ANSWER_SOURCE, { id: 'littlepress.answer-compiler', version: '0.1' });
  assert.deepEqual(ANSWER_AUTHORING, { id: 'littlepress.answer-markdown', version: '0.1' });
  assert.deepEqual(LPMDX_AUTHORING, { id: 'littlepress.answer-lp-mdx', version: '0.1' });
});
