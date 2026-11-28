import assert from 'node:assert/strict';
import test from 'node:test';
import { braceFractions } from '../src/fractions.mjs';
import { createTypesetter } from '../src/typeset.mjs';

test('a fraction that stands alone is braced, so RaTeX spaces it as an Ord atom', () => {
  const cases = [
    ['a\\frac{1}{2}b', 'a{\\frac{1}{2}}b'],
    ['\\frac12,', '{\\frac12},'],
    ['\\frac a b', '{\\frac a b}'],
    ['a\\frac\\pi2', 'a{\\frac\\pi2}'],
    ['\\dfrac{a}{b}=\\tfrac12', '{\\dfrac{a}{b}}={\\tfrac12}'],
    ['\\sin\\frac{1}{x}', '\\sin{\\frac{1}{x}}'],
    ['x^{2}\\frac12', 'x^{2}{\\frac12}'],
    ['\\left(\\frac{a}{b}\\right)', '\\left({\\frac{a}{b}}\\right)'],
    ['a&\\frac12\\\\\\frac34', 'a&{\\frac12}\\\\{\\frac34}'],
  ];
  for (const [tex, expected] of cases) assert.equal(braceFractions(tex), expected, tex);
});

test('nested fractions are braced at every level', () => {
  assert.equal(braceFractions('\\frac{1}{1+\\frac{1}{1+\\frac{1}{x}}}'), '{\\frac{1}{1+{\\frac{1}{1+{\\frac{1}{x}}}}}}');
  assert.equal(braceFractions('\\frac{\\frac12}{3}'), '{\\frac{{\\frac12}}{3}}');
});

test('anything that is not certainly a lone fraction is left as written', () => {
  for (const tex of [
    'x^\\frac12', 'x_\\frac12', // a script argument
    '\\overset{n}\\frac12', '{a}{b}\\frac12', '\\sqrt{2}\\frac12', '\\mathbf{x}\\frac12', // maybe an argument
    '\\frac{a}', '\\frac{a}{', '\\frac\\sqrt{2}{3}', '\\frac^12', // arguments it cannot read for certain
    '\\frac12 % a comment',
  ]) assert.equal(braceFractions(tex), tex, tex);
});

test('text and macro definitions are left exactly as written', () => {
  assert.equal(braceFractions('\\text{see \\frac12 here}+\\frac12'), '\\text{see \\frac12 here}+{\\frac12}');
  assert.equal(braceFractions('\\mbox{$\\frac12$}'), '\\mbox{$\\frac12$}');
  for (const tex of ['\\def\\h{\\frac12}\\h+\\frac12', '\\newcommand{\\h}{\\frac12}a\\frac12',
    '\\renewcommand\\frac[2]{#1/#2}\\frac12']) assert.equal(braceFractions(tex), tex, tex);
});

test('verbatim and every text command, starred or not, keep what they hold', () => {
  for (const command of ['text', 'textrm', 'textsf', 'texttt', 'textnormal', 'textbf', 'textit', 'textup', 'textmd',
    'textsc', 'textsl', 'emph', 'mbox', 'hbox', 'operatorname', 'tag']) {
    assert.equal(braceFractions(`\\${command}{a \\frac12}+\\frac12`), `\\${command}{a \\frac12}+{\\frac12}`, command);
  }
  assert.equal(braceFractions('\\operatorname*{\\frac12}_x\\frac12'), '\\operatorname*{\\frac12}_x{\\frac12}');
  assert.equal(braceFractions('\\tag*{\\frac12}'), '\\tag*{\\frac12}');
  assert.equal(braceFractions('\\verb|\\frac12|'), '\\verb|\\frac12|');
  assert.equal(braceFractions('\\verb*+\\frac{1}{2}+=\\frac12'), '\\verb*+\\frac{1}{2}+={\\frac12}');
  // A \\verb never closed: nothing is rewritten.
  assert.equal(braceFractions('\\verb|\\frac12 \\frac12'), '\\verb|\\frac12 \\frac12');
});

test('verbatim TeX is drawn as written, with no braces added', async () => {
  const typesetter = await createTypesetter({});
  const result = typesetter.typeset('\\verb|\\frac12|', false);
  assert.equal(result.status, 'ok');
  // Typewriter glyphs for \\, f, r, a, c, 1, 2 and no { or }.
  assert.doesNotMatch(result.paths, /\.7[bd] /);
  assert.match(result.paths, /Typewriter-Regular\.5c /);
});

test('the typesetter lays out the braced fraction and answers for the TeX as written', async () => {
  const typesetter = await createTypesetter({});
  const written = typesetter.typeset('a\\frac12', false);
  const braced = typesetter.typeset('a{\\frac12}', false);
  assert.equal(written.status, 'ok');
  assert.deepEqual(written, braced);
  // RaTeX alone would put the numerator 1/6 em further right.
  assert.match(written.paths, /^g Math-Italic\.61 0 [\d.]+\|g Main-Regular\.31 0\.6\d /);
});
