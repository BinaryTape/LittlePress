// The WASM package `generation/answer-core/scripts/build-wasm.sh` builds, which the DSH plugin ships.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const wasm = new URL('../wasm/littlepress_answer_wasm_bg.wasm', import.meta.url);

test('the core ships without debug sections', () => {
  const module = new WebAssembly.Module(fs.readFileSync(wasm));
  for (const section of ['name', '.debug_info', '.debug_line']) {
    assert.equal(WebAssembly.Module.customSections(module, section).length, 0, section);
  }
});
