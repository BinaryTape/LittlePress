// Goldens: every corpus entry in test/parity/ was recorded from the Python compiler, which stays the
// reference implementation. A Python behavior change needs new goldens and a matching TypeScript change.
// `dist/parity.js` exports `entries`, one adapter per entry point taking the corpus `input` and returning
// `{ok: ...}` or `{error: ...}` in the corpus's serialized form. Entry points without an adapter are
// skipped, never silently passed. `LITTLEPRESS_PARITY_DIR` runs the suite against another corpus, such as
// one generation/scripts/export_answer_parity.py --out just recorded from the current Python compiler.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = process.env.LITTLEPRESS_PARITY_DIR
  ? path.resolve(process.env.LITTLEPRESS_PARITY_DIR)
  : path.join(path.dirname(fileURLToPath(import.meta.url)), 'parity');
let entries = {};
try {
  ({ entries } = await import('../dist/parity.js'));
} catch (error) {
  if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error;
}

// Code highlighting is the one intended difference: the goldens hold pygments tokens, the compiler uses highlight.js.
// Token arrays of code blocks are compared separately (see highlight tests), never here.
function normalize(value) {
  if (Array.isArray(value)) return value.map(normalize);
  if (value === null || typeof value !== 'object') return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === 'tokens' && value.component === 'LPCodeBlock_Default') continue;
    out[key] = normalize(item);
  }
  return out;
}

for (const entry of fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()) {
  const adapter = entries[entry];
  const files = fs.readdirSync(path.join(root, entry)).filter((name) => name.endsWith('.json')).sort();
  test(`parity: ${entry} (${files.length} cases)`, { skip: adapter ? false : 'not ported yet' }, async (t) => {
    for (const name of files) {
      const { input, expected } = JSON.parse(fs.readFileSync(path.join(root, entry, name), 'utf8'));
      await t.test(name, async () => {
        assert.deepEqual(normalize(await adapter(input)), normalize(expected));
      });
    }
  });
}
