import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { Script } from 'node:vm';
import { isGraphMessage, sameGraphInstance } from '../dist/graph/program/bridge.js';
import { runtimeDocument, relationshipGraphRuntime } from '../dist/graph/program/assets.js';
const identity = { bridge_version: 1, instance_id: '11111111-1111-1111-1111-111111111111', session_id: '22222222-2222-2222-2222-222222222222', execution_id: '33333333-3333-3333-3333-333333333333' };
const initialize = sourceText => ({ ...identity, kind: 'initialize', state_revision: 0, body: { graph: { nodes: [{ id: 'A', label: 'Gateway' }], edges: [] }, selectedId: 'A', locale: 'en', sourceText } });

test('bridge accepts source escape expansion while retaining the original one MiB limit', () => {
  assert.equal(isGraphMessage(initialize('/*' + '\n'.repeat(600000) + '*/')), true);
  assert.equal(isGraphMessage(initialize('界'.repeat(350000))), false);
  assert.equal(isGraphMessage({ ...identity, kind: 'select', state_revision: 1, body: { id: 'A', sourceText: 'not a field' } }), false);
  assert.equal(isGraphMessage({ ...identity, kind: 'select', state_revision: -1, body: { id: 'A' } }), false);
  assert.equal(sameGraphInstance({ ...identity, kind: 'ready', state_revision: 0, execution_id: '44444444-4444-4444-4444-444444444444' }, identity), false);
});

test('packaged runtime HTML is parseable and its manifest identifies the exact fixed bytes', async () => {
  const script = runtimeDocument.match(/<script nonce="lp-fixed-graph">([\s\S]*)<\/script>/)?.[1];
  assert.ok(script);
  assert.doesNotThrow(() => new Script(script));
  assert.equal((runtimeDocument.match(/<\/script>/g) ?? []).length, 1);
  assert.match(runtimeDocument, /worker-src blob:/);
  assert.match(runtimeDocument, /'wasm-unsafe-eval'/);
  assert.doesNotMatch(runtimeDocument, /'unsafe-eval'/);
  const manifestBytes = await readFile(new URL('../dist/graph/program/runtime-manifest.json', import.meta.url));
  const manifest = JSON.parse(manifestBytes);
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  assert.equal(hash(manifestBytes), relationshipGraphRuntime.manifest_sha256);
  assert.equal(manifest.files['runner.html'], hash(runtimeDocument));
  for (const file of ['worker.js', 'bridge.schema.json']) assert.equal(manifest.files[file], hash(await readFile(new URL('../dist/graph/program/' + file, import.meta.url))));
});
