// Goldens: every corpus entry in test/parity/ was recorded from the Python face of the compiler. Both faces
// wrap the Rust core in generation/answer-core/, so a deliberate change in its output needs new goldens, and
// any other difference is in the TypeScript binding or the host code around it.
// `parity.mjs` exports `entries`, one adapter per entry point taking the corpus `input` and returning
// `{ok: ...}` or `{error: ...}` in the corpus's serialized form. Entry points without an adapter are
// skipped, never silently passed. `LITTLEPRESS_PARITY_DIR` runs the suite against another corpus, such as
// one generation/scripts/export_answer_parity.py --full --out just recorded.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = process.env.LITTLEPRESS_PARITY_DIR
  ? path.resolve(process.env.LITTLEPRESS_PARITY_DIR)
  : path.join(path.dirname(fileURLToPath(import.meta.url)), 'parity');
let entries = {};
let normalize = (v) => v;
try {
  ({ entries, normalize } = await import('./parity.mjs'));
} catch (error) {
  if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error;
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
