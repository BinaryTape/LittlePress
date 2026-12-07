// Markdown parser edge cases where the Rust core once differed from markdown-it, found by differential fuzzing.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { compilePartial } from '../dist/streaming.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const CASES = JSON.parse(fs.readFileSync(path.join(ROOT, 'generation/tests/fixtures/answer/parser-parity.json'), 'utf8'));

for (const testCase of CASES) {
  test(`parser parity: ${testCase.id}`, async () => {
    for (const [key, expected] of Object.entries(testCase.expected)) {
      const [format, frame] = key.split('/');
      const compiled = await compilePartial(testCase.source, { final: frame === 'final', format });
      assert.deepEqual({ top: [...compiled.top], components: Object.fromEntries(compiled.components) }, expected, key);
    }
  });
}
