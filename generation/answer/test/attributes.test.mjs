// Attribute-table intent from generation/tests/test_answer_lpmdx.py: tinted cards, password inputs,
// form progress and aliases the guide leaves out.
import assert from 'node:assert/strict';
import test from 'node:test';
import { TAG_ATTRS } from '../dist/mdx.js';
import { authoringGuide } from '../dist/guide.js';
import { compilePartial } from '../dist/streaming.js';
import { noMath, noScripts } from './helpers.mjs';

const compile = (text, data = {}) =>
  compilePartial(text, { final: true, format: 'lp-mdx', actions: [], data, scripts: noScripts, typesetter: noMath });

test('a tone on a card draws a tinted card, without a note', async () => {
  for (const [background, tone] of [['info', 'info'], ['success', 'positive'], ['danger', 'danger']]) {
    const compiled = await compile(`<card background="${background}">Hi</card>`);
    assert.equal(compiled.components.get('b1').tone, tone);
    assert.deepEqual(compiled.diagnostics, []);
  }
});

test('a password input validates nothing beyond its text', async () => {
  const compiled = await compile('<input bind="/data/pw" inputType="password" label="Password"/>');
  const input = [...compiled.components.values()].find((component) => component.inputType === 'password');
  assert.equal(input.validation, 'none');
});

test('aliases are accepted but never taught', () => {
  assert.equal(TAG_ATTRS.button.fullWidth.alias, 'block');
  assert.equal(TAG_ATTRS.Link.href.alias, 'url');
  assert.equal(TAG_ATTRS.text.textAlign.alias, 'align');
  assert.ok(!authoringGuide().includes('fullWidth'));
});
