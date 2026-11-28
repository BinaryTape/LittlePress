// Copyable writing blocks (ported from generation/tests/test_answer_writing_block.py).
import assert from 'node:assert/strict';
import test from 'node:test';

import { compileAnswer } from '../dist/compiler.js';
import { noMath, noScripts, readJson } from './helpers.mjs';

const compile = (answer, extra = {}) =>
  compileAnswer(answer, { surfaceId: 'answer.writing', catalogId: 'https://littlepress.ai/a2ui/v1_0/atlas-catalog.json', format: 'lp-mdx', scripts: noScripts, typesetter: noMath, ...extra });

test('a writing block displays markdown and copies the same draft', async () => {
  const fixture = readJson('ui-foundation/surface/contracts/fixtures/renderer/writing-block.json');
  const answer = await compile(fixture.answer);
  assert.deepEqual(answer.diagnostics, []);
  assert.deepEqual(answer.messages, fixture.surface.messages);
  const surface = answer.messages[0].createSurface;
  const components = new Map(surface.components.map((c) => [c.id, c]));
  const card = components.get(components.get('root').children[0]);
  const children = card.children.map((id) => components.get(id));
  assert.equal(card.component, 'LPCard_Default');
  assert.deepEqual(children.map((c) => c.component), [
    'LPRichText_Default', 'LPDivider_Default', 'LPRichText_Default', 'LPList_Default', 'LPRichText_Default', 'LPButton_Default',
  ]);
  assert.deepEqual(children[0].content, [{ text: '差旅安排 ✈️' }]);
  assert.equal(children[2].content.map((s) => s.text).join(''), 'Hello team,\nHere is the plan.');
  const button = children.at(-1);
  assert.deepEqual(button.tapAction, {
    functionCall: { call: 'copyText', args: { text: { path: `/data/__lp_writing/${button.id}` } } },
  });
  assert.equal(surface.dataModel.data.__lp_writing[button.id], fixture.copyText);
});

test('fences and inline code do not close a writing block or arm its tags', async () => {
  const source = `Intro.

<writing-block>
\`</writing-block>\`

\`\`\`text
</writing-block>
\`\`\`

<script-block fallback="Still text">
<input bind="/data/unsafe"/>
</writing-block>

Outro.`;
  const bundle = await compile(source);
  assert.deepEqual(bundle.diagnostics, []);
  const components = bundle.messages[0].createSurface.components;
  assert.equal(components.filter((c) => c.component === 'LPButton_Default').length, 1);
  assert.ok(!components.some((c) => ['LPAegisBlock_Default', 'LPInputField_Default'].includes(c.component)));
  assert.deepEqual(components.at(-1).content, [{ text: 'Outro.' }]);
});

test('an incomplete writing block does not offer a copy of a partial draft', async () => {
  const text = 'Intro.\n\n<writing-block>\nDraft remains readable once the answer ends.';
  for (const done of [false, true]) {
    const bundle = await compile(text, { done });
    const components = bundle.messages[0].createSurface.components;
    assert.ok(components.every((c) => !['LPButton_Default', 'LPCard_Default'].includes(c.component)));
    const shown = components.some((c) => (c.content ?? []).some((s) => s.text === 'Draft remains readable once the answer ends.'));
    assert.equal(shown, done);
  }
});

test('a long copy keeps all text without clobbering host data', async () => {
  const text = 'Line of draft text. '.repeat(300);
  const answer = await compile(
    `<button copy="/data/__lp_writing">Copy Host text</button>\n\n<writing-block>${text}</writing-block>`,
    { data: { __lp_writing: 'Host text' } },
  );
  assert.deepEqual(answer.diagnostics, []);
  const surface = answer.messages[0].createSurface;
  const data = surface.dataModel.data;
  assert.equal(data.__lp_writing, 'Host text');
  const copy = surface.components.find((c) => c.label === 'Copy');
  const [, key, child] = copy.tapAction.functionCall.args.text.path.slice(1).split('/');
  assert.equal(data[key][child], text.trimEnd());
});
