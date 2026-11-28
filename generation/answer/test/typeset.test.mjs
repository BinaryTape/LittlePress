import assert from 'node:assert/strict';
import test from 'node:test';
import { Compiled } from '../dist/markdown.js';
import {
  CACHE_ENTRIES, GLYPHS_PATH, MATH_REASONS, MAX_ANSWER_CJK_BYTES, MAX_ANSWER_FORMULAS, MAX_ANSWER_GEOMETRY_BYTES,
  MAX_TEX_LENGTH, MathTypesetter, defaultTypesetter, mathDiagnostic, parse, refused, typesetFormulas, typesetSize,
} from '../dist/typeset.js';

const OUTLINE = 'f M 0 0 L 0.5 0 L 0.5 -0.4 Z';

function drawn(glyphs = [['Math-Italic.78', OUTLINE]]) {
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

function inline(tex, text = `$${tex}$`) {
  return { text, math: { tex, display: false } };
}

function answer(content) {
  const compiled = new Compiled();
  compiled.components.set('b1', { id: 'b1', component: 'LPRichText_Default', content });
  return compiled;
}

function engineOf(answerFor) {
  return { engine: async () => ({ typeset: answerFor }) };
}

const text = '$a$ $b$ $c$ $d$';
const four = () => answer([inline('a'), { text: ' ' }, inline('b'), { text: ' ' }, inline('c'), { text: ' ' }, inline('d')]);

test('the public constants match the Python module', () => {
  assert.equal(GLYPHS_PATH, '/answer/glyphs');
  assert.equal(MAX_TEX_LENGTH, 1000);
  assert.equal(MAX_ANSWER_FORMULAS, 200);
  assert.equal(MAX_ANSWER_GEOMETRY_BYTES, 224 * 1024);
  assert.equal(MAX_ANSWER_CJK_BYTES, 48 * 1024);
  assert.equal(CACHE_ENTRIES, 4096);
  assert.equal(text.length, 15);
});

test('block and inline formulas share one glyph dictionary', async () => {
  const compiled = answer([{ text: 'E: ' }, inline('x')]);
  compiled.components.set('b2', { id: 'b2', component: 'LPMath_Default', tex: 'y' });
  const notes = await typesetFormulas(compiled, new Fake());
  assert.deepEqual(notes, []);
  const block = compiled.components.get('b2');
  assert.deepEqual(block.geometry.glyphs, { path: GLYPHS_PATH });
  const span = compiled.components.get('b1').content[1];
  assert.deepEqual(Object.keys(span.math), ['tex', 'geometry']);
  assert.deepEqual(compiled.data.answer.glyphs, { 'Math-Italic.78': OUTLINE });
});

test('a formula that is not drawn keeps its source joined to the text beside it', async () => {
  const compiled = answer([{ text: 'a ' }, inline('bad'), { text: ' c', marks: [] }, { text: ' d' }]);
  const notes = await typesetFormulas(compiled, new Fake({ bad: refused('invalid', 'PARSE_ERROR') }));
  assert.deepEqual(notes, [{ code: 'math_invalid', ordinal: 1, display: false, detail: 'PARSE_ERROR' }]);
  assert.deepEqual(compiled.components.get('b1').content, [{ text: 'a $bad$' }, { text: ' c', marks: [] }, { text: ' d' }]);
  assert.equal(compiled.data.answer, undefined);
});

test('answer limits count formulas and bytes in document order', async () => {
  let compiled = four();
  let notes = await typesetFormulas(compiled, new Fake(), { maxAnswerFormulas: 3 });
  assert.deepEqual(compiled.components.get('b1').content.map((span) => 'math' in span), [true, false, true, false, true, false]);
  assert.deepEqual(compiled.components.get('b1').content.at(-1), { text: ' $d$' });
  assert.deepEqual(notes.map((n) => [n.code, n.detail]), [['math_limit', 'ANSWER_FORMULAS']]);

  const one = typesetSize(drawn());
  // Room for the first formula and for the second's paths (its glyph is already shipped), not a third.
  compiled = four();
  notes = await typesetFormulas(compiled, new Fake(), { maxAnswerGeometryBytes: one + drawn().paths.length });
  assert.deepEqual(compiled.components.get('b1').content.map((span) => span.text), ['$a$', ' ', '$b$', ' $c$ $d$']);
  assert.deepEqual(notes.map((n) => [n.code, n.detail]), [['math_limit', 'ANSWER_BYTES'], ['math_limit', 'ANSWER_BYTES']]);
});

test('CJK outlines have their own budget', async () => {
  const cjk = (...names) => drawn(names.map((name) => [`CJK-Regular.${name}`, 'f M 0 0 L 1 0 L 1 -0.8 Z']));
  const fake = new Fake({ '\\text{面}': cjk('9762'), '\\text{面积}': cjk('9762', '79ef'), '\\text{速度}': cjk('901f', '5ea6') });
  const compiled = answer([inline('\\text{面}'), { text: ' ' }, inline('\\text{面积}'), { text: ' ' }, inline('\\text{速度}')]);
  const notes = await typesetFormulas(compiled, fake, { maxAnswerCjkBytes: 2 * 'f M 0 0 L 1 0 L 1 -0.8 Z'.length });
  assert.deepEqual(compiled.components.get('b1').content.map((span) => 'math' in span), [true, false, true, false]);
  assert.deepEqual(Object.keys(compiled.data.answer.glyphs), ['CJK-Regular.9762', 'CJK-Regular.79ef']);
  assert.deepEqual(notes.map((n) => [n.code, n.detail]), [['math_limit', 'CJK_BYTES']]);
});

test('a formula over the length limit is never asked of the typesetter and counts by code points', async () => {
  const fake = new Fake();
  const tex = `${'x+'.repeat(600)}y`;
  const compiled = answer([{ text: 'Inline ' }, inline(tex), { text: ' ends.' }]);
  compiled.components.set('b2', { id: 'b2', component: 'LPMath_Default', tex });
  const notes = await typesetFormulas(compiled, fake);
  assert.deepEqual(fake.asked, []);
  assert.deepEqual(compiled.components.get('b1').content, [{ text: `Inline $${tex}$ ends.` }]);
  assert.deepEqual(notes.map((n) => [n.code, n.ordinal, n.display, n.detail]),
    [['math_limit', 1, false, 'TEX_LENGTH'], ['math_limit', 2, true, 'TEX_LENGTH']]);
  const astral = '😀'.repeat(MAX_TEX_LENGTH);
  assert.equal(astral.length, 2 * MAX_TEX_LENGTH);
  const fake2 = new Fake();
  await typesetFormulas(answer([inline(astral)]), fake2);
  assert.equal(fake2.asked.length, 1);
});

test('a block formula too long for LPMath_Default is counted and reported', async () => {
  const compiled = new Compiled();
  const code = { id: 'b1', component: 'LPCodeBlock_Default', code: 'x\n' };
  compiled.components.set('b1', code);
  compiled.mathOverflow.push(code);
  const notes = await typesetFormulas(compiled, new Fake());
  assert.deepEqual(notes, [{ code: 'math_limit', ordinal: 1, display: true, detail: 'TEX_LENGTH' }]);
});

test('table cells are typeset', async () => {
  const compiled = new Compiled();
  compiled.components.set('t', { id: 't', component: 'LPTable_Default', header: [[{ content: [inline('h')] }]], rows: [[{ content: [inline('r')] }]] });
  assert.deepEqual(await typesetFormulas(compiled, new Fake()), []);
  assert.ok(compiled.components.get('t').rows[0][0].content[0].math.geometry);
});

test('diagnostics name the formula by its place, never by its TeX', () => {
  const message = mathDiagnostic({ code: 'math_unsupported', ordinal: 2, display: true, detail: 'INDEXED_ROOT' });
  assert.deepEqual(message, { code: 'math_unsupported', path: '/answer',
    message: `formula 2 (block) ${MATH_REASONS.math_unsupported} (INDEXED_ROOT)` });
});

test('the typesetter caches each verdict but asks again after it could not run', async () => {
  let calls = 0;
  const typesetter = new MathTypesetter(engineOf(() => { calls += 1; return { status: 'invalid', code: 'PARSE_ERROR' }; }));
  assert.deepEqual(await typesetter.typeset('x', false), refused('invalid', 'PARSE_ERROR'));
  await typesetter.typeset('x', false);
  await typesetter.typeset('x', true);
  assert.equal(calls, 2);
  assert.equal(typesetter.starts, 1);

  let tries = 0;
  const broken = new MathTypesetter({ engine: async () => { tries += 1; throw new Error('x'); }, restartDelaySeconds: 0.05 });
  assert.deepEqual(await broken.typeset('x', false), refused('unavailable', 'NOT_STARTED'));
  assert.deepEqual(await broken.typeset('x', false), refused('unavailable', 'NOT_STARTED'));
  assert.equal(tries, 1);
  await new Promise((resolve) => setTimeout(resolve, 80));
  await broken.typeset('x', false);
  assert.equal(tries, 2);
});

test('the cache is bounded by entries', async () => {
  let calls = 0;
  const typesetter = new MathTypesetter({ ...engineOf(() => { calls += 1; return { status: 'invalid', code: 'EMPTY' }; }), cacheEntries: 2 });
  for (const tex of ['a', 'b', 'c', 'a']) await typesetter.typeset(tex, false);
  assert.equal(calls, 4);
});

test('an engine that throws is dropped and loaded again; the formula keeps its TeX', async () => {
  let loads = 0;
  const typesetter = new MathTypesetter({
    engine: async () => {
      loads += 1;
      return { typeset: (tex) => { if (tex === 'crash') throw new Error('boom'); const r = drawn(); return { ...r, glyphs: Object.fromEntries(r.glyphs) }; } };
    },
  });
  assert.equal((await typesetter.typeset('x', false)).status, 'ok');
  assert.deepEqual(await typesetter.typeset('crash', false), refused('invalid', 'ENGINE_ERROR'));
  assert.equal((await typesetter.typeset('y', true)).status, 'ok');
  assert.equal(loads, 2);
  const compiled = answer([inline('crash'), { text: ' ' }, inline('z')]);
  const notes = await typesetFormulas(compiled, typesetter);
  assert.deepEqual(notes.map((n) => [n.code, n.detail]), [['math_invalid', 'ENGINE_ERROR']]);
});

test('a malformed answer from the engine is not drawn', async () => {
  const typesetter = new MathTypesetter(engineOf(() => ({ status: 'ok', width: 1, height: 1, depth: 0, paths: 'rm -rf', glyphs: {} })));
  assert.deepEqual(await typesetter.typeset('x', false), refused('unavailable', 'BAD_ANSWER'));
});

test('parse checks the answer as untrusted', () => {
  const good = { id: 1, status: 'ok', width: 1, height: 2, depth: 0, paths: 'g A-B.1f 0 0|f M 0 0 Z',
    glyphs: { 'A-B.1f': 'f M 0 0 Z' } };
  assert.equal(parse(JSON.stringify(good), 1).status, 'ok');
  assert.equal(parse(JSON.stringify(good), 2).code, 'BAD_ANSWER');
  assert.equal(parse('not json', 1).code, 'BAD_ANSWER');
  assert.equal(parse('[]', 1).code, 'BAD_ANSWER');
  assert.equal(parse(JSON.stringify({ id: 1, status: 'bogus' }), 1).code, 'BAD_ANSWER');
  for (const patch of [
    { width: null }, { width: '1' }, { paths: 'f M 0 0 Z|x' }, { glyphs: [] }, { glyphs: {} },
    { glyphs: { 'A-B.1f': 'f M 0 0 Z', 'C-D.1': 'f M 0 0 Z' } }, { glyphs: { 'A-B.1f': 'not an outline' } },
    { glyphs: { 'bad id': 'f M 0 0 Z' } },
  ]) assert.equal(parse(JSON.stringify({ ...good, ...patch }), 1).code, 'BAD_ANSWER', JSON.stringify(patch));
  // A refusal keeps only a well-formed code, never a message.
  assert.deepEqual(parse(JSON.stringify({ id: 1, status: 'invalid', code: 'x^2 leaked' }), 1), refused('invalid', ''));
  assert.deepEqual(parse(JSON.stringify({ id: 1, status: 'limit', code: 'ITEMS' }), 1), refused('limit', 'ITEMS'));
});

test('without an installed typesetter every formula keeps its TeX and nothing throws', async () => {
  const previous = process.env.LITTLEPRESS_MATH_TYPESET_DIR;
  process.env.LITTLEPRESS_MATH_TYPESET_DIR = '/nonexistent/typeset';
  try {
    assert.deepEqual(await defaultTypesetter().typeset('x', false), refused('unavailable', 'NOT_INSTALLED'));
  } finally {
    if (previous === undefined) delete process.env.LITTLEPRESS_MATH_TYPESET_DIR;
    else process.env.LITTLEPRESS_MATH_TYPESET_DIR = previous;
  }
});

test('the real typesetter refuses what it cannot draw and draws the rest', async (t) => {
  const previous = process.env.LITTLEPRESS_MATH_CJK_FONT;
  // No CJK font: a CJK formula keeps its TeX, whatever the machine has installed.
  process.env.LITTLEPRESS_MATH_CJK_FONT = '/nonexistent/font.otf';
  try {
    const typesetter = defaultTypesetter();
    const first = await typesetter.typeset('x^2', false);
    if (first.status === 'unavailable') return t.skip('generation/typeset packages are not installed');
    assert.equal(first.status, 'ok');
    assert.match(first.paths, /^g /);
    const cases = [
      ['\\sqrt[3]{x+1}', 'unsupported', 'INDEXED_ROOT'],
      ['\\def\\x{\\x\\x}\\x', 'invalid', 'EXPANSION_LIMIT'],
      [`${'\\frac{'.repeat(60)}a${'}{b}'.repeat(60)}`, 'invalid', 'RECURSION_LIMIT'],
      ['x+'.repeat(600) + 'x', 'limit', 'TEX_LENGTH'],
      ['\\text{面积}=\\pi r^2', 'unavailable', 'NO_CJK_FONT'],
    ];
    for (const [tex, status, code] of cases) assert.deepEqual(await typesetter.typeset(tex, false), refused(status, code), tex);
    const braced = await typesetter.typeset('a{\\frac12}', false);
    assert.equal(braced.status, 'ok');
    const verbatim = await typesetter.typeset('\\verb|\\frac12|', false);
    assert.ok(!verbatim.paths.includes('.7b ') && !verbatim.paths.includes('.7d '));
    const compiled = answer([{ text: 'Euler ' }, inline('e^{i\\pi}+1=0')]);
    compiled.components.set('b2', { id: 'b2', component: 'LPMath_Default', tex: 'x=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}' });
    assert.deepEqual(await typesetFormulas(compiled, typesetter), []);
    assert.ok(Object.keys(compiled.data.answer.glyphs).length > 0);
  } finally {
    if (previous === undefined) delete process.env.LITTLEPRESS_MATH_CJK_FONT;
    else process.env.LITTLEPRESS_MATH_CJK_FONT = previous;
  }
});
