// Ported from generation/tests/test_answer_follow_up.py.
import assert from 'node:assert/strict';
import test from 'node:test';

import { compileAnswerArtifact } from '../dist/artifact.js';
import { compilePartial } from '../dist/streaming.js';
import { noMath, noScripts, readJson } from './helpers.mjs';

const compile = (text, final = true) => compilePartial(text, { final, format: 'lp-mdx', scripts: noScripts, typesetter: noMath });

test('the shared follow-up fixture is what the compiler sends for its answer', async () => {
  const fixture = readJson('ui-foundation/surface/contracts/fixtures/renderer/follow-up.json');
  const artifact = await compileAnswerArtifact(fixture.request, { scripts: noScripts, typesetter: noMath });
  assert.deepEqual(artifact, fixture.surface);
  const button = fixture.surface.messages[0].createSurface.components.at(-1);
  assert.equal(button.component, 'LPButton_Default');
  assert.equal(button.intent, 'ghost');
  const event = button.tapAction.event;
  assert.equal(event.name, fixture.event.name);
  assert.equal(event.context.query, fixture.event.payload.query);
});

test('only the first four valid suggestions at the end survive', async () => {
  const answer = `Start.

<follow-up query="Misplaced?">Misplaced</follow-up>
<card><follow-up query="Nested?">Nested</follow-up>Card content.</card>

Keep this.

<follow-up query="   ">Blank query</follow-up>
<follow-up query="   "/>
<follow-up query="First?">First</follow-up>
<follow-up query="Self-closing?"/>
<follow-up query="Wrong body?"><follow-up query="Nested again?">Inner</follow-up>Wrong markup</follow-up>
<follow-up query="Wrong attribute?" action="other">Wrong attribute</follow-up>
<follow-up query="Empty body?">   </follow-up>
<follow-up query="Fourth?">Fourth</follow-up>
<follow-up query="Overflow?">Overflow</follow-up>
<follow-up query="Overflow self-closing?"/>
<follow-up query="Unfinished?">Unfinished
`;
  const compiled = await compile(answer);
  const all = [...compiled.components.values()];
  assert.deepEqual(
    all
      .filter((node) => node.component === 'LPButton_Default')
      .map((node) => [node.label, node.tapAction.event.context.query]),
    [
      ['First', 'First?'],
      ['Self-closing?', 'Self-closing?'],
      ['Empty body?', 'Empty body?'],
      ['Fourth', 'Fourth?'],
    ],
  );
  assert.deepEqual(all.flatMap((node) => (node.content ?? []).map((span) => span.text)), [
    'Start.', 'Misplaced', 'Nested', 'Card content.', 'Keep this.', 'Blank query', 'InnerWrong markup',
    'Wrong attribute', 'Overflow', 'Overflow self-closing?', 'Unfinished',
  ]);
  assert.deepEqual(compiled.diagnostics.map((note) => note.code), [
    'misplaced_tag', 'misplaced_tag', 'invalid_follow_up', 'invalid_follow_up', 'invalid_follow_up',
    'invalid_attribute', 'follow_up_limit', 'follow_up_limit', 'unclosed_tag',
  ]);
});

test('a follow-up does not render while its label is unfinished', async () => {
  const source = '<follow-up query="Next?">Next step';
  assert.equal((await compile(source, false)).components.size, 0);
  const closed = await compile(`${source}</follow-up>`, false);
  assert.equal([...closed.components.values()][0].label, 'Next step');
});

test('a self-closing follow-up renders its query as the label while streaming', async () => {
  const compiled = await compile('<follow-up query="How should I warm up on Saturday?"/>', false);
  const button = [...compiled.components.values()][0];
  assert.equal(button.component, 'LPButton_Default');
  assert.equal(button.label, 'How should I warm up on Saturday?');
  assert.equal(button.tapAction.event.context.query, 'How should I warm up on Saturday?');
  assert.deepEqual(compiled.diagnostics, []);
});
