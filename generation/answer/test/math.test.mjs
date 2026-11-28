// Ported from generation/tests/test_answer_math.py: LP-MDX formulas through the whole compiler. The
// typesetter-level cases (limits, cache, malformed engine answers) live in typeset.test.mjs; the Python
// subprocess-worker plumbing (crash restarts, timeouts, missing Node) has no equivalent here.
import assert from 'node:assert/strict';
import test from 'node:test';

import { compileAnswerArtifact } from '../dist/artifact.js';
import { compileAnswer } from '../dist/compiler.js';
import { AnswerStream } from '../dist/streaming.js';
import { GLYPHS_PATH, MathTypesetter, defaultTypesetter, refused } from '../dist/typeset.js';
import { CATALOG, fold, noScripts } from './helpers.mjs';

const ANSWER = `Euler: $e^{i\\pi}+1=0$, and **bold $x_1$** too.

$$
x=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}
$$

| Term | Value |
| --- | --- |
| $a^2$ | area |
`;

function drawn(glyphs = [['Math-Italic.78', 'f M 0 0 L 0.5 0 L 0.5 -0.4 Z']]) {
  const paths = [...glyphs.map(([name]) => `g ${name} 0.1 0.8`), 'f M 0 0.9 L 1 0.9 L 1 0.94 L 0 0.94 Z'].join('|');
  return { status: 'ok', code: '', width: 1.25, height: 0.8, depth: 0.2, paths, glyphs };
}

/** Answers from a table; records what it was asked. */
class Fake {
  constructor(results = {}) {
    this.results = results;
    this.asked = [];
  }
  async typeset(tex, display) {
    this.asked.push([tex, display]);
    return this.results[tex] ?? drawn();
  }
}

const lpmdx = (text, typesetter, done = true) =>
  compileAnswer(text, { surfaceId: 'ans', catalogId: CATALOG, format: 'lp-mdx', typesetter, scripts: noScripts, done });
const create = (bundle) => bundle.messages[0].createSurface;
const components = (bundle) => new Map(create(bundle).components.map((c) => [c.id, c]));
const codes = (bundle) => bundle.diagnostics.map((d) => [d.code, d.message.split('(').at(-1).replace(/\)$/, '')]);

/** The real typesetter, or undefined when generation/typeset's packages are not installed. */
async function realWorker(t) {
  const previous = process.env.LITTLEPRESS_MATH_CJK_FONT;
  // No CJK font: a CJK formula keeps its TeX, whatever the machine has installed.
  process.env.LITTLEPRESS_MATH_CJK_FONT = '/nonexistent/font.otf';
  t.after(() => {
    if (previous === undefined) delete process.env.LITTLEPRESS_MATH_CJK_FONT;
    else process.env.LITTLEPRESS_MATH_CJK_FONT = previous;
  });
  const typesetter = defaultTypesetter();
  if ((await typesetter.typeset('x', false)).status === 'unavailable') {
    t.skip('generation/typeset packages are not installed');
    return undefined;
  }
  return typesetter;
}

test('block and inline formulas are drawn from one glyph dictionary', async (t) => {
  const worker = await realWorker(t);
  if (!worker) return;
  const bundle = await lpmdx(ANSWER, worker);
  const got = components(bundle);
  const paragraph = got.get('b1').content;
  assert.deepEqual(paragraph.map((span) => span.text), ['Euler: ', '$e^{i\\pi}+1=0$', ', and ', 'bold ', '$x_1$', ' too.']);
  const inline = paragraph[1].math;
  assert.equal(inline.tex, 'e^{i\\pi}+1=0');
  assert.deepEqual(Object.keys(inline).sort(), ['geometry', 'tex']);
  assert.deepEqual(paragraph[4].marks, ['bold']);
  assert.equal(paragraph[4].math.tex, 'x_1');
  const block = got.get('b2');
  assert.equal(block.tex, 'x=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}');
  const { geometry } = block;
  assert.deepEqual(geometry.glyphs, { path: GLYPHS_PATH });
  assert.ok(geometry.width > 4 && geometry.height > 0.9 && geometry.depth > 0.6);
  const cell = got.get('b3').rows[0][0].content;
  assert.equal(cell[0].math.tex, 'a^2');
  const glyphs = create(bundle).dataModel.answer.glyphs;
  const named = [];
  for (const paths of [inline.geometry.paths, paragraph[4].math.geometry.paths, geometry.paths, cell[0].math.geometry.paths]) {
    named.push(...paths.split('|').filter((element) => element.startsWith('g ')).map((element) => element.split(' ')[1]));
  }
  // Every glyph a formula names is in the dictionary once, and nothing else is.
  assert.deepEqual(new Set(named), new Set(Object.keys(glyphs)));
  assert.ok(named.length > Object.keys(glyphs).length);
  assert.ok(Object.values(glyphs).every((outline) => outline.startsWith('f M ')));
  assert.deepEqual(bundle.diagnostics, []);
});

test('a markdown answer never typesets and shows its tex as before', async () => {
  const fake = new Fake();
  const bundle = await compileAnswer(ANSWER, { surfaceId: 'ans', catalogId: CATALOG, typesetter: fake });
  assert.deepEqual(fake.asked, []);
  const got = components(bundle);
  assert.deepEqual(got.get('b1').content, [{ text: 'Euler: $e^{i\\pi}+1=0$, and ' }, { text: 'bold $x_1$', marks: ['bold'] }, { text: ' too.' }]);
  assert.deepEqual(got.get('b2'), { id: 'b2', component: 'LPMath_Default', tex: 'x=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}' });
  assert.equal('answer' in create(bundle).dataModel, false);
  assert.equal('diagnostics' in bundle, false);
});

test('dollar amounts stay text and double dollars in a sentence are one display formula', async () => {
  const fake = new Fake();
  const bundle = await lpmdx('It costs $5 and $10, or $ x $. Then $$\\sum x$$ ends.', fake);
  assert.deepEqual(fake.asked, [['\\sum x', true]]);
  assert.deepEqual(components(bundle).get('b1').content.map((span) => span.text), [
    'It costs $5 and $10, or $ x $. Then ', '$$\\sum x$$', ' ends.']);
});

test('a formula that is not drawn keeps its source joined to the text beside it', async () => {
  const fake = new Fake({ '\\frac{a': refused('invalid', 'PARSE_ERROR') });
  const bundle = await lpmdx('Bad $\\frac{a$ here, good $x$.\n\n$$\n\\frac{a\n$$', fake);
  const got = components(bundle);
  assert.deepEqual(got.get('b1').content[0], { text: 'Bad $\\frac{a$ here, good ' });
  assert.deepEqual(got.get('b2'), { id: 'b2', component: 'LPMath_Default', tex: '\\frac{a' });
  assert.deepEqual(codes(bundle), [['math_invalid', 'PARSE_ERROR'], ['math_invalid', 'PARSE_ERROR']]);
  assert.deepEqual(bundle.diagnostics.map((d) => d.message.slice(0, 20)), ['formula 1 (inline) i', 'formula 3 (block) is']);
  // Each formula is asked once per compile, the same TeX once per display style.
  assert.deepEqual(fake.asked, [['\\frac{a', false], ['x', false], ['\\frac{a', true]]);
});

const REFUSED = [
  ['\\sqrt[3]{x+1}', 'math_unsupported', 'INDEXED_ROOT'],
  ['\\def\\x{\\x\\x}\\x', 'math_invalid', 'EXPANSION_LIMIT'],
  ['\\def\\a{aaaaaaaaaa}\\def\\b{\\a\\a\\a\\a\\a\\a\\a\\a\\a\\a}\\def\\c{\\b\\b\\b\\b\\b\\b\\b\\b\\b\\b}\\c\\c', 'math_limit', 'ITEMS'],
  [`${'\\frac{'.repeat(60)}a${'}{b}'.repeat(60)}`, 'math_invalid', 'RECURSION_LIMIT'],
  [`${'x+'.repeat(600)}x`, 'math_limit', 'TEX_LENGTH'],
  ['\\text{面积}=\\pi r^2', 'math_unavailable', 'NO_CJK_FONT'],
];
test('refused formulas keep their tex with a coded diagnostic', async (t) => {
  const worker = await realWorker(t);
  if (!worker) return;
  for (const [tex, code, detail] of REFUSED) {
    const bundle = await lpmdx(`$$\n${tex}\n$$`, worker);
    assert.deepEqual(components(bundle).get('b1'), { id: 'b1', component: 'LPMath_Default', tex }, detail);
    assert.deepEqual(codes(bundle), [[code, detail]], detail);
    // The diagnostic names the formula by its place, never by its TeX.
    assert.ok(!bundle.diagnostics[0].message.includes(tex.slice(0, 6)), detail);
  }
});

test('a streamed answer typesets closed formulas once and ends as one compile', async (t) => {
  const worker = await realWorker(t);
  if (!worker) return;
  for (const step of [1, 5, 17]) {
    const stream = new AnswerStream('ans', CATALOG, { minInterval: 0, format: 'lp-mdx', typesetter: worker, scripts: noScripts });
    const state = { components: new Map(), data: {} };
    let seenOpen = false;
    for (let start = 0; start < ANSWER.length; start += step) {
      fold(await stream.feed(ANSWER.slice(start, start + step)), state);
      for (const component of state.components.values()) {
        for (const span of component.content ?? []) {
          // A formula is drawn only from its closing delimiter on, never half written.
          if ('math' in span) assert.ok(span.text.endsWith('$') && ANSWER.includes(span.math.tex));
          seenOpen = seenOpen || span.text.split('$').length % 2 === 0;
        }
      }
    }
    fold(await stream.finish(), state);
    assert.ok(seenOpen, `step ${step}`);
    const oneShot = create(await lpmdx(ANSWER, worker));
    assert.deepEqual(state.components, new Map(oneShot.components.map((c) => [c.id, c])), `step ${step}`);
    assert.deepEqual(state.data, oneShot.dataModel, `step ${step}`);
  }
});

test('streaming snapshots typeset each formula once', async () => {
  const asked = [];
  const counting = new MathTypesetter({
    engine: async () => ({
      typeset: (tex, display) => {
        asked.push(JSON.stringify([tex, display]));
        return { ...drawn(), glyphs: Object.fromEntries(drawn().glyphs) };
      },
    }),
  });
  const stream = new AnswerStream('ans', CATALOG, { minInterval: 0, format: 'lp-mdx', typesetter: counting, scripts: noScripts });
  for (const character of ANSWER) await stream.feed(character);
  await stream.finish();
  assert.equal(new Set(asked).size, asked.length);
  assert.equal(asked.length, 4);
});

test('the artifact carries the dictionary so history replays without the worker', async (t) => {
  const worker = await realWorker(t);
  if (!worker) return;
  const artifact = await compileAnswerArtifact({
    contract_version: '1.0', request_id: 'r1', surface_id: 'ans', revision: 3, answer: ANSWER, done: true, locale: 'en', format: 'lp-mdx',
  }, { typesetter: worker, scripts: noScripts });
  const stored = JSON.parse(JSON.stringify(artifact));
  assert.deepEqual(stored, artifact);
  const { components: list, dataModel } = stored.messages[0].createSurface;
  const glyphs = dataModel.answer.glyphs;
  const formulas = list.filter((c) => 'geometry' in c).map((c) => c.geometry);
  formulas.push(...list.flatMap((c) => (c.content ?? []).filter((span) => 'math' in span).map((span) => span.math.geometry)));
  assert.equal(formulas.length, 3);
  for (const geometry of formulas) {
    for (const element of geometry.paths.split('|')) assert.ok(element.startsWith('f ') || element.split(' ')[1] in glyphs);
  }
});

test('a braced fraction is drawn while the label and fallback keep the tex as written', async (t) => {
  const worker = await realWorker(t);
  if (!worker) return;
  const bundle = await lpmdx('Half: $a\\frac12$.\n\n$$\nx=\\frac{1}{2}\n$$', worker);
  const got = components(bundle);
  const inline = got.get('b1').content[1];
  assert.equal(inline.text, '$a\\frac12$');
  assert.equal(inline.math.tex, 'a\\frac12');
  assert.equal(got.get('b2').tex, 'x=\\frac{1}{2}');
  // The geometry is that of the braced fraction, which the worker typesets instead.
  const braced = await worker.typeset('a{\\frac12}', false);
  assert.equal(inline.math.geometry.paths, braced.paths);
});

test('verbatim tex is drawn as written', async (t) => {
  const worker = await realWorker(t);
  if (!worker) return;
  const bundle = await lpmdx('Write $\\verb|\\frac12|$ for a half.', worker);
  const formula = components(bundle).get('b1').content[1].math;
  assert.equal(formula.tex, '\\verb|\\frac12|');
  assert.ok(!formula.geometry.paths.includes('.7b ') && !formula.geometry.paths.includes('.7d '));
});

for (const length of [1500, 2500, 4500]) {
  test(`a formula over the length limit keeps its source and says so: ${length}`, async () => {
    const fake = new Fake();
    const tex = `${'x+'.repeat(length)}`.slice(0, length - 1) + 'y';
    const bundle = await lpmdx(`Inline $${tex}$ ends.\n\n$$\n${tex}\n$$\n\nAfter.`, fake);
    const got = components(bundle);
    // The worker is never asked; the source is kept as Markdown would keep it.
    assert.deepEqual(fake.asked, []);
    assert.equal(got.get('b1').content.map((span) => span.text).join(''), `Inline $${tex}$ ends.`);
    assert.ok(got.get('b1').content.every((span) => !('math' in span) && span.text.length <= 4000));
    const block = got.get('b2');
    if (length <= 2000) assert.deepEqual(block, { id: 'b2', component: 'LPMath_Default', tex });
    else {
      assert.equal(block.component, 'LPCodeBlock_Default');
      assert.equal(block.code, `${tex}\n`);
    }
    assert.deepEqual(codes(bundle), [['math_limit', 'TEX_LENGTH'], ['math_limit', 'TEX_LENGTH']]);
    assert.deepEqual(bundle.diagnostics.map((d) => d.message.slice(0, 19)), ['formula 1 (inline) ', 'formula 2 (block) i']);
  });
}

test('a long formula in a markdown answer stays as before', async () => {
  const tex = 'x+'.repeat(1500);
  const bundle = await compileAnswer(`$$\n${tex}\n$$`, { surfaceId: 'ans', catalogId: CATALOG, typesetter: new Fake() });
  assert.equal(components(bundle).get('b1').component, 'LPCodeBlock_Default');
  assert.equal('diagnostics' in bundle, false);
});
