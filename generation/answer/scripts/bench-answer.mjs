// Time the answer compiler through its TypeScript face, offline. Same three workloads as
// generation/scripts/run-answer-benchmark.py (plain Markdown, the guide examples as LP-MDX, the
// compile_answer parity corpus), compiled with `compileAnswer` the way the DSH plugin does it,
// plus `compilePartial` alone to separate the compile from the bundle and validation.
//
//   corepack pnpm --dir generation/answer run build
//   node generation/answer/scripts/bench-answer.mjs [--rounds 7] [--json build/answer-bench-ts.json]
import assert from 'node:assert/strict';
import { entries, normalize, serializeError } from '../test/parity.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, '..', 'dist');
const { compileAnswer } = await import(path.join(dist, 'compiler.js'));
const { compilePartial } = await import(path.join(dist, 'streaming.js'));
const { authoringGuide } = await import(path.join(dist, 'guide.js'));
const { defaultScriptChecker } = await import(path.join(dist, 'scripts.js'));
const { defaultTypesetter } = await import(path.join(dist, 'typeset.js'));
const { wasmCore } = await import(path.join(dist, '_core.js'));

const args = process.argv.slice(2);
const option = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const rounds = Number(option('--rounds', 7));
const jsonOut = option('--json', null);
const CATALOG_ID = 'https://littlepress.ai/catalogs/base';

const line = 'Some *emphasis*, `code`, and a [link](https://example.com/a/b) in a line. '.repeat(16);
const markdown = Array.from({ length: 80 }, (_, i) => `## Section ${i}\n\n${line}`).join('\n\n');
const blocks = [...authoringGuide().matchAll(/```(?:lp-mdx|lpmdx|xml|html)?\n([\s\S]*?)```/g)].map((m) => m[1]);
const lpmdx = Array.from({ length: 30 }, () => blocks).flat().join('\n\n');
// Without the Aegis checker or the typesetter every script block or formula falls back to its text
// and the diagnostic goes unread, so the timings would measure failures. Stop before timing.
const [firstProgram] = wasmCore().extractScriptPrograms(lpmdx, true);
const missing = [];
if (firstProgram !== undefined && (await defaultScriptChecker().check(firstProgram)).status === 'unavailable') missing.push('the Aegis checker (set up generation/aegis-check)');
if ((await defaultTypesetter().typeset('x^2', false)).status === 'unavailable') missing.push('the math typesetter (set up generation/typeset)');
if (missing.length) { console.error(`The benchmark needs ${missing.join(' and ')}.`); process.exit(2); }
const corpusDir = path.join(here, '..', 'test', 'parity', 'compile_answer');
const corpus = fs.readdirSync(corpusDir).filter((f) => f.endsWith('.json')).sort()
  .map((name) => ({ name, ...JSON.parse(fs.readFileSync(path.join(corpusDir, name), 'utf8')) }));
assert.ok(corpus.length, 'No compile_answer parity fixtures found');

async function best(run) {
  const times = [];
  for (let k = 0; k < rounds; k++) { const t = performance.now(); await run(); times.push(performance.now() - t); }
  times.sort((a, b) => a - b);
  return { best: times[0], median: times[Math.floor(times.length / 2)] };
}
const answer = (text, format, extra = {}) => compileAnswer(text, { surfaceId: 'ans', catalogId: CATALOG_ID, format, actions: [], ...extra });
const partial = (text, format) => compilePartial(text, { final: true, format, actions: [] });
async function corpusRun() {
  for (const { input: i, expected } of corpus) {
    const compile = () => compileAnswer(i.markdown, {
      surfaceId: i.surface_id, catalogId: i.catalog_id, widgetMessages: i.widget_messages, done: i.done,
      format: i.format, actions: i.actions, data: i.data, sources: i.sources, entities: i.entities, exports: i.exports,
    });
    if (expected.error) {
      await assert.rejects(compile, error => {
        assert.deepEqual(serializeError(error).error, expected.error);
        return true;
      });
    } else {
      await compile();
    }
  }
}

const results = { node: process.version, rounds };
for (const [name, text, format] of [['markdown', markdown, 'markdown'], ['lpmdx', lpmdx, 'lp-mdx']]) {
  await answer(text, format);
  const whole = await best(() => answer(text, format));
  const compileOnly = await best(() => partial(text, format));
  results[name] = { bytes: text.length, best_ms: whole.best, median_ms: whole.median, compile_partial_ms: compileOnly.best };
  console.log(`${name} (${(text.length / 1024).toFixed(0)} KB): compileAnswer best ${whole.best.toFixed(1)} ms, median ${whole.median.toFixed(1)} ms; compilePartial alone ${compileOnly.best.toFixed(1)} ms`);
}
for (const { name, input, expected } of corpus) {
  assert.deepEqual(normalize(await entries.compile_answer(input)), normalize(expected), name);
}
const corpusTimes = await best(corpusRun);
results.parity = { cases: corpus.length, best_ms: corpusTimes.best, median_ms: corpusTimes.median };
console.log(`parity corpus, ${corpus.length} answers: best ${corpusTimes.best.toFixed(1)} ms, median ${corpusTimes.median.toFixed(1)} ms`);
if (jsonOut) { fs.mkdirSync(path.dirname(jsonOut), { recursive: true }); fs.writeFileSync(jsonOut, JSON.stringify(results, null, 2) + '\n'); console.log(`wrote ${jsonOut}`); }
process.exit(0);
