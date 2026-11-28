// The compiler-side cases of the shared Host-value fixture (generation/tests/test_host_values.py).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { httpsUrl } from '../dist/host_values.js';

const fixture = JSON.parse(fs.readFileSync(
  new URL('../../../ui-foundation/surface/contracts/fixtures/renderer/host-values.json', import.meta.url), 'utf8'));

test('compiler URLs are accepted and normalized as the shared fixture says', () => {
  for (const { name, value, expected, maxLen } of fixture.compiler.httpsUrlCases) {
    assert.equal(httpsUrl(value, ...(maxLen === undefined ? [] : [maxLen])), expected ?? null, name);
  }
});
