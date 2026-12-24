import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { advanceLive, applyEdits, cleanInputs, keepValues, lintSource, parseAnswer, parseEdits, percentProblems, startLive, unsupportedProblems } from '@littlepress/generation-aegis-check/live';
import { authoringGuide, withSection } from '../scripts/guide.mjs';

const texts = async (scenes) => ({ guide: scenes ? 'SCENE GUIDE' : 'GUIDE', rules: 'RULES\n', sceneRule: 'SCENE RULE\n' });

/** Runs the loop on scripted answers and verdicts. The state goes through JSON, as a Host keeps it. */
async function play({ request, answers, verdicts }) {
  const left = [...answers], calls = [], checks = [], events = [], pending = [...verdicts];
  const host = {
    texts,
    async check(asked) {
      checks.push(asked);
      const verdict = pending.shift();
      if (verdict.status === 'error') throw new Error('no verdict');
      return verdict;
    },
    checking: () => events.push({ checking: true }),
    mark: (mark, fields) => events.push({ mark, ...fields }),
  };
  let next = await startLive(request, host);
  while (next.kind === 'model') {
    const { kind: _kind, state, ...call } = next;
    calls.push(call);
    next = await advanceLive(JSON.parse(JSON.stringify(state)), left.shift(), host);
  }
  assert.equal(left.length + pending.length, 0, 'an answer or a verdict was not used');
  return { calls, checks, events, next };
}

// Recorded from the Python loop this module replaced (littlepress_playground.aegis_live.generation),
// word for word: each prompt, each check, each mark, and the program handed over.
const recorded = JSON.parse(fs.readFileSync(new URL('./fixtures/live-writer-service.json', import.meta.url), 'utf8'));
for (const entry of recorded) {
  test(`service: ${entry.name}`, async () => {
    const { next, ...played } = await play(entry);
    const { result, ...expected } = entry.expected;
    assert.deepEqual(played, expected);
    if (result.failed) assert.equal(next.reason, result.failed);
    else {
      const { spec, source, compiled, inputs, hostMeta, sceneScripts } = next.program;
      assert.deepEqual({ spec, source, compiled, inputs, hostMeta, sceneScripts }, result);
    }
  });
}

const SOURCE = 'function App(){ return null }';
const answer = (spec, source = SOURCE) => `\`\`\`json\n${JSON.stringify(spec)}\n\`\`\`\n\`\`\`jsx\n${source}\n\`\`\``;
const SPEC = { title: 'Timer', usage: 'Say start.', inputs: { minutes: { type: 'number', value: 5 } } };
const verdict = (status, more = {}) => ({ status, target: { runtimeId: 'aegis-quickjs-ui', runtimeVersion: '2.0.0' }, diagnostics: [], unsupported: [], ...(status === 'ok' ? { compiled: 'js' } : {}), ...more });
const INPUTS_RULE = 'Answer with both blocks. The ```json block must list in `inputs` the values a person may want to change by voice (at least one), named with English ASCII identifiers such as length_m, and the program must read them with useHostState() under those names.';
const device = (more) => ({ policy: 'device', request: 'a timer', language: 'zh', ...more });

test('device: one request, the inputs rule in it, and a program is taken as it passes', async () => {
  const { calls, events, next } = await play({ request: device({ words: '计时器' }), answers: [answer({ title: 'Timer' }, `${SOURCE} // fontSize: 9`)], verdicts: [verdict('ok', { unsupported: [{ what: 'tag:style', count: 1 }] })] });
  assert.deepEqual(calls.map((call) => call.prompt), [`a timer\n\nThe person's language: Chinese. Their own words: "计时器"\n\n${INPUTS_RULE}`]);
  assert.deepEqual(events.map((event) => event.mark ?? 'checking'), ['model', 'checking', 'check']);
  assert.equal(next.kind, 'ready');
  assert.deepEqual([next.program.title, next.program.usage, next.program.inputs, next.program.runtimeVersion], ['Timer', [], [], '2.0.0']);
});

test('device: words that repeat the request are left out, and a new scene reads its rule', async () => {
  const { calls } = await play({ request: device({ words: 'a timer ', sceneScripts: true }), answers: [answer(SPEC)], verdicts: [verdict('ok')] });
  assert.equal(calls[0].system, 'SCENE GUIDE\n\nRULES');
  assert.equal(calls[0].prompt, `a timer\n\nThe person's language: Chinese.\n\nSCENE RULE\n\n${INPUTS_RULE}`);
});

test('device: the model decides whether the program on screen changes, and writes it whole', async () => {
  const base = { spec: { title: 'Old', inputs: {} }, source: SOURCE };
  const { calls, next } = await play({ request: device({ base }), answers: [answer(SPEC)], verdicts: [verdict('ok')] });
  assert.equal(calls[0].step, 'write');
  assert.ok(calls[0].prompt.startsWith('a timer\n\nThe program on screen now is below. If the request is about it'));
  assert.ok(calls[0].prompt.includes(`\`\`\`json\n{"title":"Old","inputs":{}}\n\`\`\`\n\`\`\`jsx\n${SOURCE}\n\`\`\`\n\nThe person's language: Chinese.`));
  assert.deepEqual(next.program.usage, ['Say start.']);
});

test('device: one repair with at most five errors, warnings left out', async () => {
  const diagnostics = [{ severity: 'warning', message: 'w' }, ...Array.from({ length: 7 }, (_, index) => ({ severity: 'error', code: 'E', line: index, message: `m${index}`, hint: 'h' }))];
  const refused = verdict('invalid', { diagnostics });
  const { calls, next } = await play({ request: device(), answers: [answer(SPEC), answer(SPEC)], verdicts: [refused, refused] });
  assert.ok(calls[1].prompt.includes('did not pass the check:\n- m0 (h)\n- line 1: m1 (h)\n- line 2: m2 (h)\n- line 3: m3 (h)\n- line 4: m4 (h)\n\nYour last answer:\n```json\n{"title":"Timer"'));
  assert.deepEqual(next, { kind: 'failed', about: 'program', reason: 'the program did not pass the check: m0 (h)' });
});

test('device: a checker that reaches no conclusion buys no repair', async () => {
  for (const status of ['incomplete', 'error']) {
    const { next } = await play({ request: device(), answers: [answer(SPEC)], verdicts: [verdict(status)] });
    assert.deepEqual(next, { kind: 'failed', about: 'checker', reason: 'the program did not pass the check: CHECKER_FAILED' });
  }
});

test('a description is read whatever its tag, with comments and trailing commas', () => {
  assert.deepEqual(parseAnswer('```\n{"title": "T", // name\n "inputs": {},}\n```\n```\nshort\n```\n```tsx\nthe longer program\n```'), { spec: { title: 'T', inputs: {} }, source: 'the longer program' });
  assert.deepEqual(parseAnswer('```jsx\ncut off'), { spec: {}, source: 'cut off' });
  assert.throws(() => parseAnswer('```json\n{"title": "T"}\n```'), /the model wrote no program/);
});

test('only typed, named and bounded inputs are kept', () => {
  assert.deepEqual(cleanInputs({
    a: { type: 'number', value: true }, 'b c': { type: 'number', value: 1 }, c: { type: 'number', value: 1, min: 0, max: '9', description: `${'长'.repeat(79)}😀x` },
    d: { type: 'string', value: 'x', options: ['x', 1, 'y'] }, e: { type: 'boolean', value: false }, f: { type: 'date', value: 'x' }, g: { type: 'number', value: 7 },
  }), [
    { name: 'c', type: 'number', value: 1, description: `${'长'.repeat(79)}😀`, min: 0 },
    { name: 'd', type: 'enum', value: 'x', description: '', options: ['x', 'y'] },
    { name: 'e', type: 'boolean', value: false, description: '' },
  ]);
  assert.deepEqual(cleanInputs(['a']), []);
});

test('a set value is kept within the new bounds, type and choices', () => {
  const input = (type, value, more) => ({ name: 'n', type, value, description: '', ...more });
  const kept = (next, old) => keepValues([next], [old])[0].value;
  assert.equal(kept(input('number', 1, { min: 0, max: 5 }), input('number', 5)), 5);
  assert.equal(kept(input('number', 1, { max: 5 }), input('number', 6)), 1);
  assert.equal(kept(input('number', 1), input('number', Infinity)), 1);
  assert.equal(kept(input('enum', 'a', { options: ['a', 'b'] }), input('enum', 'b')), 'b');
  assert.equal(kept(input('enum', 'a', { options: ['a'] }), input('enum', 'b')), 'a');
  assert.equal(kept(input('string', 'a'), input('boolean', true)), 'a');
});

test('an edit matches whole lines in one place, or the same lines with other indents', () => {
  assert.equal(applyEdits('  a = 1\n  b = 2', [['a = 1', '  a = 3\n  c = 4']]), '  a = 3\n  c = 4\n  b = 2');
  assert.equal(applyEdits('a\nb\nc', [['b\n', '']]), 'a\nc');
  assert.equal(applyEdits('a\nb', [['b', '$&$1']]), 'a\n$&$1');
  assert.throws(() => applyEdits('a\na', [['a', 'b']]), /edit 1 matches 2 places/);
  assert.throws(() => applyEdits('subtotal', [['total', 'b']]), /edit 1 matches no place/);
  assert.throws(() => applyEdits('a', [['a', 'b'], ['\n', 'c']]), /edit 2 has nothing to search for/);
});

test('edits keep the inputs the program still names, and refuse leftovers', () => {
  const base = { spec: { title: 'T', changes: ['old'], inputs: { rate: { value: 1 }, gone: { value: 2 }, 价: { value: 3 } } }, source: '// =======\nrate价\nx' };
  const edited = parseEdits('```json\n{"inputs": {"tax": {}}}\n```\n<<<<<<< SEARCH\r\nx\r\n=======\r\nrate + tax\r\n>>>>>>> REPLACE', base);
  assert.deepEqual(edited, { spec: { title: 'T', inputs: { rate: { value: 1 }, tax: {} } }, source: '// =======\nrate价\nrate + tax' });
  assert.throws(() => parseEdits('<<<<<<< SEARCH\nx\n=======\nx\n>>>>>>> REPLACE', base), /change nothing/);
  assert.throws(() => parseEdits('<<<<<<< SEARCH\nx\n=======\n=======\n>>>>>>> REPLACE', base), /marker was left/);
  assert.throws(() => parseEdits('```jsx\nwhole\n```', base), /no edits/);
});

test('the rules of a screen read sizes, pictures and steps', () => {
  const problems = lintSource(`<p style={{fontSize: 12.25}}/><p style={{fontSize: '0.75rem'}}/><p style="font-size: 0.85em"/><svg/><canvas role="img" aria-label="x"/><svg aria-hidden="true"/>`, [], { max_steps: 3 });
  assert.match(problems[0], /^Font sizes 11\.2px, 12\.2px, 12\.8px are below the minimum of 13px/);
  assert.match(problems[1], /^1 <svg>\/<canvas> picture/);
  assert.match(problems[2], /^Declare the current step/);
  assert.deepEqual(lintSource('fontSize: 9', [{ name: 'step', max: 3 }], { min_font_px: 9, max_steps: 3 }), []);
  assert.deepEqual(unsupportedProblems({ unsupported: [{ what: 'style:float', count: 1 }] }), []);
});

const LEVEL = { title: 'Tank', inputs: { level: { type: 'number', value: 45, min: 0, max: 100 } } };
const shows = (text) => verdict('ok', { smoke: { text } });

test('a percentage shown a hundred times too large is a problem, a size of 200% is not', () => {
  const found = (text, input) => percentProblems([{ name: 'level', type: 'number', value: 45, description: '', max: 100, ...input }], { smoke: { text } }).length;
  for (const text of ['Level 4500%', '4,500 %', '水位：4500％', 'at 4500.0%']) assert.equal(found(text), 1, text);
  for (const text of ['Level 45%', '14500%', '4500 L', '3.4500%', '']) assert.equal(found(text), 0, text);
  assert.equal(found('Size 200%', { value: 2 }), 0);
  assert.equal(found('4500%', { max: 60 }), 0);
  assert.equal(found('4500%', { max: undefined, description: '水位百分比' }), 1);
  assert.equal(found('4500%', { max: undefined, name: 'fill_percent' }), 1);
  assert.deepEqual(percentProblems([{ name: 'level', type: 'number', value: 45, description: '', max: 100 }], {}), []);
});

test('a percentage a hundred times too large is rewritten once, under both policies', async () => {
  for (const policy of ['service', 'device']) {
    const { calls, next } = await play({ request: { policy, request: 'a tank' }, answers: [answer(LEVEL), answer(LEVEL, `${SOURCE} // fixed`)], verdicts: [shows('Level 4500%'), shows('Level 45%')] });
    assert.deepEqual(calls.map((call) => call.step), ['write', 'polish'], policy);
    assert.ok(calls[1].prompt.includes('- The screen starts with 4500% although the input `level` is 45, which is already a percentage.'), policy);
    assert.equal(next.program.source, `${SOURCE} // fixed`, policy);
  }
});

test('device: a repaired program is not rewritten again', async () => {
  const { calls, next } = await play({ request: device(), answers: [answer(LEVEL), answer(LEVEL)], verdicts: [verdict('invalid', { diagnostics: [{ severity: 'error', message: 'm' }] }), { ...shows('4500%'), unsupported: [{ what: 'tag:style', count: 1 }] }] });
  assert.deepEqual([calls.length, next.kind], [2, 'ready']);
});

test('a rewrite that cannot be read or does not pass leaves the program before it', async () => {
  for (const policy of ['service', 'device']) {
    const unread = await play({ request: { policy, request: 'a tank' }, answers: [answer(LEVEL), 'Sorry.'], verdicts: [shows('4500%')] });
    assert.equal(unread.next.program?.source, SOURCE, policy);
    assert.equal(unread.events.at(-1).mark, 'polish_failed');
    const broken = await play({ request: { policy, request: 'a tank' }, answers: [answer(LEVEL), answer(LEVEL, 'broken')], verdicts: [shows('4500%'), verdict('invalid')] });
    assert.equal(broken.next.program.source, SOURCE, policy);
  }
});

test('the three.js guide takes the place of the 3D section', async () => {
  assert.equal(withSection('# G\n\n## 3D\nold\n\n## Next\nn\n', '## 3D\nnew\n'), '# G\n\n## 3D\nnew\n\n## Next\nn\n');
  assert.throws(() => withSection('# G\n', '## 3D\nnew\n'), /no section/);
  const [plain, scene] = await Promise.all([authoringGuide(false), authoringGuide(true)]);
  assert.ok(!plain.includes('<ThreeScene') && scene.includes('<ThreeScene'));
});

function step(input) {
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [fileURLToPath(new URL('../scripts/live-step.mjs', import.meta.url))], (error, stdout) =>
      (error ? reject(error) : resolve(stdout.trim().split('\n').map((line) => JSON.parse(line)))));
    child.stdin.end(JSON.stringify(input));
  });
}

test('scripts/live-step.mjs asks, has a broken program repaired by the real checker, and pins the runtime', async () => {
  const [asked] = await step({ request: { policy: 'service', request: 'a counter', language: 'en' } });
  assert.equal(asked.next.kind, 'model');
  assert.ok(asked.next.system.startsWith(await authoringGuide(false)));

  const spec = { title: 'Counter', usage: ['Look.'], inputs: { count: { type: 'number', value: 2 } } };
  const broken = await step({ state: asked.next.state, answer: answer(spec, 'export default function App() { return <p>{missing}</p> }') });
  assert.deepEqual(broken.map((line) => line.step ?? line.type), ['model', 'checking', 'check', 'next']);
  assert.equal(broken.at(-1).next.step, 'fix');

  const fixed = await step({ state: broken.at(-1).next.state, answer: answer(spec, 'export default function App() { const { count } = useHostState(); return <p>{count}</p> }') });
  const { program } = fixed.at(-1).next;
  assert.equal(program.runtime.version, program.runtimeVersion);
  assert.match(program.runtime.manifest_sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(program.hostMeta.state, { revision: 0, inputs: { count: 2 } });
});

test('the real checker finds the percentage a live model got wrong, and passes it once it is right', async () => {
  // Shortened from a program deepseek-chat wrote for "a 3D water tank with an adjustable level".
  const tank = (start) => `export default function App() {
    const { level } = useHostState();
    const target = useRef(level / 100), current = useRef(level / 100);
    const [shown, setShown] = useState(${start});
    useFrame((delta) => {
      const next = current.current + (target.current - current.current) * Math.min(1, delta * 3);
      if (next !== current.current) { current.current = next; setShown(next); }
    }, true);
    return <div><h2>Tank</h2><p>{Math.round(shown * 100)}%</p><p>{shown > 0.8 ? 'Too high' : 'Normal'}</p></div>;
  }`;
  const [asked] = await step({ request: { policy: 'device', request: 'a tank', language: 'en' } });
  const wrong = (await step({ state: asked.next.state, answer: answer(LEVEL, tank('level')) })).at(-1).next;
  assert.deepEqual([wrong.kind, wrong.step], ['model', 'polish']);
  assert.match(wrong.prompt, /starts with 4500% although the input `level` is 45/);
  const right = (await step({ state: wrong.state, answer: answer(LEVEL, tank('level / 100')) })).at(-1).next;
  assert.equal(right.kind, 'ready');
});
