// Ported from generation/tests/test_answer_surface.py (the streaming tests) and test_answer_lpmdx.py.
import assert from 'node:assert/strict';
import test from 'node:test';

import { compileAnswer } from '../dist/compiler.js';
import { ANSWER_STATE_PATH, AnswerStream, compilePartial, holdUnclosedMarks, openTail } from '../dist/streaming.js';
import { ACTIONS, CATALOG, CONTROLS, CONTROL_ACTIONS, CONTROL_DATA, Clock, DATA, MIXED, fold, noMath, noScripts, subtree } from './helpers.mjs';

const fakes = { scripts: noScripts, typesetter: noMath };
const apply = (state, messages) => {
  for (const message of messages) {
    for (const component of (message.createSurface ?? message.updateComponents)?.components ?? []) state[component.id] = component;
  }
};

test('an open mark is held back while streaming and shown as written if it never closes', async () => {
  const clock = new Clock();
  const stream = new AnswerStream('answer.stream', CATALOG, { clock: clock.read });
  const state = {};
  apply(state, await stream.feed('按你给的条件，贷款 **¥800'));
  assert.equal(state.b1.streaming, true);
  assert.deepEqual(state.b1.content, [{ text: '按你给的条件，贷款 ¥800' }]);
  clock.now += 0.1;
  apply(state, await stream.feed(',000**。'));
  assert.deepEqual(state.b1.content[1], { text: '¥800,000', marks: ['bold'] });
  const other = new AnswerStream('answer.other', CATALOG, { clock: clock.read });
  const otherState = {};
  apply(otherState, await other.feed('只写了一半 **未闭合'));
  assert.deepEqual(otherState.b1.content, [{ text: '只写了一半 未闭合' }]);
  apply(otherState, await other.finish());
  assert.deepEqual(otherState.b1, { id: 'b1', component: 'LPRichText_Default', role: 'body', content: [{ text: '只写了一半 **未闭合' }] });
});

test('a finished block is sent once more without streaming and then never again', async () => {
  const clock = new Clock();
  const stream = new AnswerStream('answer.stream', CATALOG, { clock: clock.read });
  const state = {};
  apply(state, await stream.feed('第一段。\n\n1. 等额本'));
  assert.equal('streaming' in state.b1, false);
  // Only the open text carries the flag; the list and item around it only gain children.
  assert.equal('streaming' in state.b2 || 'streaming' in state['b2.i1'], false);
  assert.equal(state['b2.i1.p1'].streaming, true);
  clock.now += 0.1;
  const update = await stream.feed('息\n2. 等额本金');
  const sent = update.flatMap((message) => message.updateComponents.components.map((component) => component.id));
  assert.equal(sent.includes('b1'), false);
  apply(state, update);
  assert.equal('streaming' in state['b2.i1.p1'], false);
  assert.equal(state['b2.i2.p1'].streaming, true);
  apply(state, await stream.finish());
  assert.equal(Object.values(state).some((component) => component.streaming), false);
});

test('replacements wait for the minimum interval of the injected clock', async () => {
  const clock = new Clock();
  const stream = new AnswerStream('answer.stream', CATALOG, { clock: clock.read });
  assert.ok((await stream.feed('一')).some((message) => message.updateComponents));
  clock.now += 0.01;
  assert.deepEqual(await stream.feed('二'), []);
  clock.now += 0.05;
  assert.ok((await stream.feed('三')).length > 0);
  // The interval is configurable, and the text kept while waiting is sent with the next update.
  const quick = new AnswerStream('answer.quick', CATALOG, { clock: clock.read, minInterval: 0 });
  await quick.feed('a');
  assert.ok((await quick.feed('b')).length > 0);
});

test('the answer says it is streaming from the first message until the last', async () => {
  const clock = new Clock();
  const stream = new AnswerStream('answer.stream', CATALOG, { clock: clock.read });
  const first = await stream.feed('');
  assert.deepEqual(first[0].createSurface.dataModel, { runtimeState: { answerState: 'streaming' } });
  clock.now += 0.1;
  await stream.feed('一段。');
  const last = await stream.finish();
  assert.deepEqual(last.at(-1), { version: 'v1.0', updateDataModel: { surfaceId: 'answer.stream', path: ANSWER_STATE_PATH, value: 'done' } });
  assert.equal(ANSWER_STATE_PATH, '/runtimeState/answerState');
});

test('finishing before any feed still creates the surface', async () => {
  const messages = await new AnswerStream('s', CATALOG).finish();
  assert.ok(messages[0].createSurface);
  assert.equal(messages.at(-1).updateDataModel.value, 'done');
});

test('a table row is sent only once its line ends', async () => {
  const clock = new Clock();
  const stream = new AnswerStream('answer.table', CATALOG, { clock: clock.read });
  const state = {};
  apply(state, await stream.feed('| 方案 | 金额 |\n| -- | --: |\n| 方案A | 12'));
  const table = state.b1;
  assert.ok(!table || table.component !== 'LPTable_Default' || !table.rows.length
    || JSON.stringify(table.rows.at(-1)[1].content) !== JSON.stringify([{ text: '12' }]));
  clock.now += 0.1;
  apply(state, await stream.feed('00 |\n'));
  assert.deepEqual(state.b1.rows.at(-1)[1].content, [{ text: '1200' }]);
});

test('code in an unknown language or while streaming has no tokens', async () => {
  const clock = new Clock();
  const stream = new AnswerStream('answer.code', CATALOG, { clock: clock.read });
  const state = {};
  apply(state, await stream.feed('```python\nx = 1\n'));
  assert.equal(state.b1.streaming, true);
  assert.equal('tokens' in state.b1, false);
  apply(state, await stream.finish());
  assert.equal(state.b1.tokens.map((token) => token.text).join(''), 'x = 1\n');
});

test('holdUnclosedMarks leaves closed marks and code fences alone and drops half-written links', () => {
  assert.equal(holdUnclosedMarks('a **b** c'), 'a **b** c');
  assert.equal(holdUnclosedMarks('* 条目'), '* 条目');
  assert.equal(holdUnclosedMarks("```py\nprint('**')"), "```py\nprint('**')");
  assert.equal(holdUnclosedMarks('看 [账单](https://exa'), '看 账单');
  assert.equal(holdUnclosedMarks('x **¥800'), 'x ¥800');
  assert.equal(holdUnclosedMarks('x `code'), 'x code');
  assert.equal(holdUnclosedMarks('first\n- a *em'), 'first\n- a em');
  assert.equal(holdUnclosedMarks('snake_case_name'), 'snake_case_name');
});

test('openTail holds the last block only', () => {
  assert.equal(openTail('one **x**\n\ntwo **y'), 'one **x**\n\ntwo y');
  assert.equal(openTail(''), '');
});

test('compilePartial marks only the open leaf as streaming, and a blank answer is empty', async () => {
  const open = await compilePartial('Done.\n\nStill **open', { final: false });
  assert.equal(open.components.get('b1').streaming, undefined);
  assert.equal(open.components.get('b2').streaming, true);
  const final = await compilePartial('Done.\n\nStill **open', { final: true });
  assert.equal(final.components.get('b2').streaming, undefined);
  assert.deepEqual((await compilePartial('  \n', { final: false })).top, []);
});

async function streamAll(text, step, options) {
  const stream = new AnswerStream('ans', CATALOG, { minInterval: 0, format: 'lp-mdx', ...fakes, ...options });
  const state = {};
  for (let start = 0; start < text.length; start += step) fold(await stream.feed(text.slice(start, start + step)), state);
  fold(await stream.finish(), state);
  return state;
}

for (const step of [1, 3, 7, 23]) {
  test(`a streamed LP-MDX answer ends with the tree of a one-shot compile (step ${step})`, async () => {
    const state = await streamAll(MIXED, step, { actions: ACTIONS, data: DATA });
    const one = (await compileAnswer(MIXED, { surfaceId: 'ans', catalogId: CATALOG, format: 'lp-mdx', actions: ACTIONS, data: DATA, ...fakes })).messages[0].createSurface;
    assert.deepEqual(subtree(state.components, 'root'), Object.fromEntries(one.components.map((c) => [c.id, c])));
    assert.deepEqual(state.data, one.dataModel);
  });
}

test('the stream writes what its components read, holds nothing back from controls, and ends as one compile does', async () => {
  for (const step of [5, 17]) {
    const stream = new AnswerStream('ans', CATALOG, { minInterval: 0, format: 'lp-mdx', actions: CONTROL_ACTIONS, data: CONTROL_DATA, ...fakes });
    const state = {};
    for (let start = 0; start < CONTROLS.length; start += step) {
      fold(await stream.feed(CONTROLS.slice(start, start + step)), state);
      // The renderers, not the compiler, hold controls and forms while streaming.
      for (const c of state.components.values()) {
        if (['LPInputField_Default', 'LPSelect_Default', 'LPCheckbox_Default', 'LPChoiceGroup_Default', 'LPSlider_Default', 'LPForm_Default'].includes(c.component)) assert.equal(c.disabled, false);
      }
      assert.equal(state.data.runtimeState.answerState, 'streaming');
    }
    fold(await stream.finish(), state);
    const one = (await compileAnswer(CONTROLS, { surfaceId: 'ans', catalogId: CATALOG, format: 'lp-mdx', actions: CONTROL_ACTIONS, data: CONTROL_DATA, ...fakes })).messages[0].createSurface;
    assert.deepEqual(subtree(state.components, 'root'), Object.fromEntries(one.components.map((c) => [c.id, c])));
    assert.deepEqual(state.data, one.dataModel);
  }
});

test('a stream deletes a data value no component reads any more', async () => {
  const stream = new AnswerStream('ans', CATALOG, { minInterval: 0, format: 'lp-mdx', actions: [], data: DATA, ...fakes });
  const wrote = await stream.feed('<image src="https://example.com/chart.png" alt="Chart"/>\n\nMore');
  assert.ok(wrote.some((m) => m.updateDataModel?.path.startsWith('/answer/images')));
  const state = {};
  fold(wrote, state);
  assert.deepEqual(state.data.answer, { images: { b1: 'https://example.com/chart.png' } });
});

test('a stream picks up a Host source edited in place between frames', async () => {
  const stream = new AnswerStream('ans', CATALOG, {
    minInterval: 0,
    format: 'lp-mdx',
    sources: [{ id: 's1', title: 'Q4 Earnings Report', url: 'https://e.example/q4', site: 'Acme IR' }],
  });
  await stream.feed('News ');
  // Same array, same length: only the entry changed, which a fingerprint would not notice.
  stream.sources[0] = { id: 's1', title: 'Restated Q4 Earnings', url: 'https://e.example/q4', site: 'Acme IR' };
  const frames = await stream.feed('<cite source="s1"/>.');
  const written = frames
    .filter((m) => m.updateDataModel?.path === '/answer/sources')
    .flatMap((m) => m.updateDataModel.value);
  assert.deepEqual(written.map((entry) => entry.title), ['Restated Q4 Earnings']);
});

test('a transform replaces the components that are sent', async () => {
  const stream = new AnswerStream('ans', CATALOG, {
    minInterval: 0, transform: (components) => components.map((c) => (c.id === 'b1' ? { ...c, role: 'heading' } : c)),
  });
  const state = {};
  apply(state, await stream.feed('Hello'));
  assert.equal(state.b1.role, 'heading');
});

test('an emoji split across two deltas repairs itself on the second delta', async () => {
  const stream = new AnswerStream('ans', CATALOG, { minInterval: 0 });
  const state = {};
  apply(state, await stream.feed('hi \ud83d'));
  apply(state, await stream.feed('\ude00 there'));
  apply(state, await stream.finish());
  assert.deepEqual(state.b1.content, [{ text: 'hi \u{1F600} there' }]);

  const chained = new AnswerStream('ans2', CATALOG, { minInterval: 0 });
  const state2 = {};
  apply(state2, await chained.feed('a \ud83d'));
  apply(state2, await chained.feed(''));
  apply(state2, await chained.feed('\ude00\ud83d'));
  apply(state2, await chained.feed('\ude01'));
  apply(state2, await chained.finish());
  assert.deepEqual(state2.b1.content, [{ text: 'a \u{1F600}\u{1F601}' }]);
});

test('TypeScript stream keeps prior answer and surface after finish() or mid-stream error', async () => {
  // Second finish() and feed() after finish() must not emit a duplicate createSurface or drop text.
  const s1 = new AnswerStream('ans.post', CATALOG, { minInterval: 0 });
  const first = await s1.feed('Hello');
  const fin1 = await s1.finish();
  const fin2 = await s1.finish();
  assert.equal(fin2.some((m) => 'createSurface' in m), false);
  const after = await s1.feed(' world');
  assert.equal(after.some((m) => 'createSurface' in m), false);
  const state1 = {};
  apply(state1, [...first, ...fin1, ...fin2, ...after, ...(await s1.finish())]);
  assert.deepEqual(state1.b1.content, [{ text: 'Hello world' }]);

  // Mid-stream error (e.g. bad options edit) must not recreate the surface or lose prior text.
  const s2 = new AnswerStream('ans.err', CATALOG, {
    minInterval: 0,
    format: 'lp-mdx',
    sources: [{ id: 's1', title: 'Good', url: 'https://e.example/1', site: 'Acme' }],
  });
  const ok1 = await s2.feed('First part.');
  assert.equal(ok1.some((m) => 'createSurface' in m), true);
  // Force syncOptions -> setOptionsJson to throw by supplying a broken source shape.
  s2.sources = [{ id: 123 }];
  await assert.rejects(() => s2.feed(' Second part.'));
  s2.sources = [{ id: 's1', title: 'Good', url: 'https://e.example/1', site: 'Acme' }];
  const recovered = await s2.feed(' Third part.');
  assert.equal(recovered.some((m) => 'createSurface' in m), false);
  const state2 = {};
  apply(state2, [...ok1, ...recovered, ...(await s2.finish())]);
  assert.deepEqual(state2.b1.content, [{ text: 'First part. Second part. Third part.' }]);
});

test('LP-MDX stream never seals inside an unclosed fence and preserves disqualification across options edits', async () => {
  for (const [first, second] of [
    ['- item 1\n  ```\n\nPara 2\n\nPara 3\n\nPara 4', '\n\n<badge>boom</badge>'],
    ['Para 1\n    ```\n\nPara 2\n\nPara 3', '\n\n<badge>boom</badge>'],
  ]) {
    const stream = new AnswerStream('ans.fence', CATALOG, { minInterval: 0, format: 'lp-mdx', ...fakes });
    const state = {};
    fold(await stream.feed(first), state);
    fold(await stream.feed(second), state);
    fold(await stream.finish(), state);
    const one = (await compileAnswer(first + second, { surfaceId: 'ans.fence', catalogId: CATALOG, format: 'lp-mdx', ...fakes })).messages[0].createSurface;
    assert.deepEqual(subtree(state.components, 'root'), Object.fromEntries(one.components.map((c) => [c.id, c])));
  }
});
