// Port of generation/tests/test_answer_cjk_emphasis.py: Markdown emphasis next to CJK punctuation, read from
// the fixture the Python compiler shares.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { compilePartial } from '../dist/streaming.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const CASES = JSON.parse(fs.readFileSync(path.join(ROOT, 'generation/tests/fixtures/answer/cjk-emphasis.json'), 'utf8'));

for (const format of ['markdown', 'lp-mdx']) {
  for (const final of [false, true]) {
    for (const testCase of CASES) {
      test(`${format} ${final ? 'finished' : 'streaming'} ${testCase.id}`, async () => {
        const compiled = await compilePartial(testCase.source, { final, format });
        assert.deepEqual(compiled.components.get('b1').content, testCase.spans);
      });
    }
  }
}
