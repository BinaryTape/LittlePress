import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  AegisScriptChecker, CACHE_ENTRIES, aegisRunner, CheckSession, MAX_SCRIPT_BLOCKS, RUNTIME_ID, RUNTIME_VERSION,
  artifactManifest, defaultScriptChecker, scriptAssetKey, unfenced,
} from '../dist/scripts.js';

const PROGRAM = `function App() {
  const [n, setN] = useState(0);
  return <Button onClick={() => setN(n + 1)}>{\`Tapped \${n}\`}</Button>;
}`;
const PIN = { id: RUNTIME_ID, version: RUNTIME_VERSION, manifest_sha256: 'a'.repeat(64) };

test('the public constants match the Python module', () => {
  assert.equal(MAX_SCRIPT_BLOCKS, 3);
  assert.equal(RUNTIME_ID, 'aegis-quickjs-ui');
  assert.equal(RUNTIME_VERSION, '2.0.0');
  assert.equal(CACHE_ENTRIES, 256);
});

for (const opening of ['```jsx', '```tsx', '```', '  ```jsx  ', '````jsx']) {
  test(`a code fence around the whole program is taken off: ${JSON.stringify(opening)}`, () => {
    const closing = '`'.repeat(Math.max(3, opening.trim().split('`').length - 1));
    assert.equal(unfenced(`\n${opening}\n${PROGRAM}\n${closing}\n`), `${PROGRAM}\n`);
  });
}

test('anything but one whole fence is the program as written', () => {
  for (const program of [
    `\`\`\`js\n${PROGRAM}\n\`\`\``,
    `~~~jsx\n${PROGRAM}\n~~~`,
    `// note\n\`\`\`jsx\n${PROGRAM}\n\`\`\``,
    `\`\`\`jsx\n${PROGRAM}\n\`\`\`\nconst extra = 1;`,
    `\`\`\`jsx\n${PROGRAM}\n\`\`\`\n\`\`\`jsx\n${PROGRAM}\n\`\`\``,
    `\`\`\`\`jsx\n${PROGRAM}\n\`\`\``,
    `\`\`\`jsx ${PROGRAM}\`\`\``,
  ]) {
    assert.equal(unfenced(`\n${program}\n`), `\n${program}\n`);
  }
});

test('the asset key and the manifest are content addressed', async () => {
  const compiled = new TextEncoder().encode('function App() { return null; }');
  const manifest = await artifactManifest(compiled, PIN, 'A button.');
  assert.equal(manifest.source.asset_key, scriptAssetKey(manifest.source.sha256));
  assert.equal(manifest.artifact_id, `answer-script-${manifest.source.sha256.slice(0, 32)}`);
  assert.equal(manifest.source.size_bytes, compiled.length);
  assert.deepEqual(manifest.runtime, PIN);
  await assert.rejects(() => artifactManifest(compiled, PIN, '   '), { name: 'AegisArtifactError' });
});

function counting(result) {
  const programs = [];
  return { programs, run: async (program) => { programs.push(program); return typeof result === 'function' ? result(program) : result; } };
}

test('a verdict is cached by the program, a checker that could not run is asked again', async () => {
  const ok = counting({ status: 'ok', compiled: new Uint8Array([1]), runtime: PIN, code: '' });
  const checker = new AegisScriptChecker({ run: ok.run });
  assert.equal((await checker.check('a')).status, 'ok');
  assert.equal((await checker.check('a')).status, 'ok');
  assert.equal(checker.runs, 1);
  const down = counting({ status: 'unavailable', code: 'NOT_STARTED' });
  const flaky = new AegisScriptChecker({ run: down.run });
  await flaky.check('a');
  await flaky.check('a');
  assert.equal(flaky.runs, 2);
});

test('a check that runs out of time is reported once and not tried again', async () => {
  const checker = new AegisScriptChecker({ run: () => new Promise(() => {}), timeoutSeconds: 0.05 });
  assert.deepEqual(await checker.check('SLEEP'), { status: 'timeout', code: 'TIMEOUT' });
  assert.equal((await checker.check('SLEEP')).status, 'timeout');
  assert.equal(checker.runs, 1);
});

test('the cache is bounded by entries and bytes', async () => {
  const fake = counting((program) => ({ status: 'ok', compiled: new Uint8Array(4), runtime: PIN, code: program }));
  const checker = new AegisScriptChecker({ run: fake.run, cacheEntries: 2 });
  for (const program of ['a', 'b', 'c', 'a']) await checker.check(program);
  assert.equal(checker.runs, 4);
  const small = new AegisScriptChecker({ run: fake.run, cacheBytes: 3 });
  await small.check('a');
  await small.check('a');
  assert.equal(small.runs, 2);
});

test('only a few checks run at once and the rest wait', async () => {
  let active = 0;
  let peak = 0;
  const checker = new AegisScriptChecker({
    concurrency: 2,
    run: async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return { status: 'invalid', code: 'X' };
    },
  });
  await Promise.all(['a', 'b', 'c', 'd', 'e'].map((program) => checker.check(program)));
  assert.equal(peak, 2);
});

test('a session checks each program once, prefetching side by side', async () => {
  const fake = counting({ status: 'invalid', code: 'PARSE_ERROR' });
  const session = new CheckSession({ check: async (program) => { await fake.run(program); return { status: 'invalid', code: 'PARSE_ERROR' }; } });
  await session.prefetch(['a', 'b', 'a']);
  await session.check('a');
  await session.check('b');
  assert.deepEqual(fake.programs.sort(), ['a', 'b']);
});

test('the real checker passes a program and refuses a broken one', async () => {
  const checker = defaultScriptChecker();
  const passed = await checker.check(PROGRAM);
  assert.equal(passed.status, 'ok');
  assert.ok(passed.compiled.length > 0);
  assert.equal(passed.runtime.id, RUNTIME_ID);
  assert.match(passed.runtime.manifest_sha256, /^[0-9a-f]{64}$/);
  const manifest = await artifactManifest(passed.compiled, passed.runtime, 'A button that counts taps.');
  assert.equal(manifest.runtime.manifest_sha256, passed.runtime.manifest_sha256);
  const broken = await checker.check('function App() { return <div>{ }');
  assert.equal(broken.status, 'invalid');
  assert.match(broken.code, /^[A-Z][A-Z0-9_]*$/);
});

test('aegisRunner takes the checker and the runtime manifest from the host and degrades when either is missing', async () => {
  const manifest = Buffer.from(JSON.stringify({ runtime_id: 'aegis-quickjs-ui', runtime_version: '2.0.0' }));
  const target = { runtimeId: 'aegis-quickjs-ui', runtimeVersion: '2.0.0' };
  const ok = aegisRunner({ load: async () => ({ checkUiProgram: async () => ({ status: 'ok', target, compiled: ';x;' }) }), readManifest: async () => manifest });
  const verdict = await ok('p');
  assert.equal(verdict.status, 'ok');
  assert.equal(verdict.runtime.manifest_sha256, createHash('sha256').update(manifest).digest('hex'));
  const refused = aegisRunner({
    load: async () => ({ checkUiProgram: async () => ({ status: 'invalid', diagnostics: [{ severity: 'error', code: 'PARSE_ERROR' }] }) }),
    readManifest: async () => manifest,
  });
  assert.deepEqual(await refused('p'), { status: 'invalid', code: 'PARSE_ERROR' });
  const noLoad = aegisRunner({ load: async () => { throw new Error('missing'); }, readManifest: async () => manifest });
  assert.deepEqual(await noLoad('p'), { status: 'unavailable', code: 'CHECKER_FAILED' });
  const noManifest = aegisRunner({ load: async () => ({ checkUiProgram: async () => ({ status: 'ok', target, compiled: ';x;' }) }), readManifest: async () => { throw new Error('missing'); } });
  assert.deepEqual(await noManifest('p'), { status: 'unavailable', code: 'NO_RUNTIME' });
});

test('aegisRunner pins the runtime version the checker named, reading that version\'s manifest', async () => {
  const manifests = {
    '2.0.0': Buffer.from(JSON.stringify({ runtime_id: 'aegis-quickjs-ui', runtime_version: '2.0.0' })),
    '2.1.0': Buffer.from(JSON.stringify({ runtime_id: 'aegis-quickjs-ui', runtime_version: '2.1.0' })),
  };
  const read = [];
  const runner = (runtimeVersion, readManifest = async (version) => { read.push(version); return manifests[version]; }) => aegisRunner({
    load: async () => ({ checkUiProgram: async () => ({ status: 'ok', target: { runtimeId: 'aegis-quickjs-ui', runtimeVersion }, compiled: ';x;' }) }),
    readManifest,
  });
  const image = await runner('2.1.0')('p');
  assert.deepEqual(image.runtime, { id: 'aegis-quickjs-ui', version: '2.1.0', manifest_sha256: createHash('sha256').update(manifests['2.1.0']).digest('hex') });
  const plain = await runner('2.0.0')('p');
  assert.deepEqual(plain.runtime, { id: 'aegis-quickjs-ui', version: '2.0.0', manifest_sha256: createHash('sha256').update(manifests['2.0.0']).digest('hex') });
  assert.deepEqual(read, ['2.1.0', '2.0.0']);
  // A version outside the pinned set, or a manifest that names another version, is not pinned.
  assert.deepEqual(await runner('3.0.0')('p'), { status: 'unavailable', code: 'NO_RUNTIME' });
  assert.deepEqual(await runner('2.1.0', async () => manifests['2.0.0'])('p'), { status: 'unavailable', code: 'NO_RUNTIME' });
});
