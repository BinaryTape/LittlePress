// Ported from generation/tests/test_answer_surface.py and test_answer_lpmdx.py (whole-answer compile).
import assert from 'node:assert/strict';
import test from 'node:test';

import { AnswerCompileError, checkMessages } from '../dist/checks.js';
import { appendWidget, compileAnswer, foldMessages, setPointer } from '../dist/compiler.js';
import { leadingBom, tableShape, unicodeClash } from '../dist/download.js';
import { resolvePointer } from '../dist/json-pointer.js';
import { compileMarkdown, plainText } from '../dist/markdown.js';
import { rootComponent } from '../dist/streaming.js';
import { ACTIONS, CATALOG, DATA, MIXED, byId, noMath, noScripts, readJson } from './helpers.mjs';

const fakes = { scripts: noScripts, typesetter: noMath };
const ANSWER = `## 三种还款方式怎么选

按你给的条件，贷款 **¥800,000**、期限 \`30 年\`，年利率 3.1%。算法说明见[还款规则](https://example.com/loan-rules)。

1. **等额本息**：每月还款额固定。
   - 适合收入稳定的人
   - 前几年还的大多是利息
2. **等额本金**：每月本金固定，月供逐月减少。
3. **先息后本**：前期只还利息，到期还本金。

| 方式 | 首月月供 | 总利息 |
| :-- | --: | --: |
| 等额本息 | ¥3,416 | **¥429,860** |

- [x] 已核对收入证明
- [ ] 还要补近 6 个月的银行流水

> 原方案的 ~~4.2%~~ 利率已经下调，*最终以合同为准*。<b>写在回答里的 HTML</b>

\`\`\`python
r = rate / 12
\`\`\`

$$
M = P \\frac{r(1+r)^n}{(1+r)^n - 1}
$$

---

经办人：王经理\\
办理网点：见合同首页
`;

function wireWidget() {
  const fixture = readJson('ui-foundation/surface/contracts/fixtures/renderer/action-payload.json');
  const base = readJson('ui-foundation/surface/contracts/catalog/base-catalog.json');
  const wire = Object.fromEntries(base.components.map((c) => [c.name, c.wire_name]));
  for (const item of fixture.bundle.messages[0].createSurface.components) item.component = wire[item.component] ?? item.component;
  return fixture.bundle.messages;
}

test('a markdown answer is valid for the catalog and only emits the chat answer scope', async () => {
  const bundle = await compileAnswer(ANSWER, { surfaceId: 'answer.test', catalogId: CATALOG, ...fakes });
  assert.equal(bundle.messages.length, 1);
  assert.equal('diagnostics' in bundle, false);
  const kinds = new Set(bundle.messages[0].createSurface.components.map((c) => c.component));
  const { ANSWER_COMPONENTS } = await import('../dist/markdown.js');
  assert.ok([...kinds].every((kind) => ANSWER_COMPONENTS.has(kind)));
});

test('an lp-mdx answer returns diagnostics and scripts, and says whether it is streaming', async () => {
  const done = await compileAnswer(MIXED, { surfaceId: 's', catalogId: CATALOG, format: 'lp-mdx', actions: ACTIONS, data: DATA, ...fakes });
  assert.deepEqual(done.diagnostics.map((d) => d.code), ['unknown_tag']);
  assert.equal(done.scripts.size, 0);
  assert.deepEqual(done.messages[0].createSurface.dataModel, { runtimeState: { answerState: 'done' }, answer: { images: { b8: 'https://example.com/chart.png' } } });
  const open = await compileAnswer('Hello **wor', { surfaceId: 's', catalogId: CATALOG, done: false });
  assert.equal(open.messages[0].createSurface.dataModel.runtimeState.answerState, 'streaming');
});

test('buttons are sent while streaming, as they are once done', async () => {
  const surface = (await compileAnswer('<row>\n<button action="confirm_order" payload=\'{"id": "A"}\'>Choose</button>\n</row>\n\nMore', {
    surfaceId: 'ans', catalogId: CATALOG, done: false, format: 'lp-mdx', actions: ACTIONS, ...fakes,
  })).messages[0].createSurface;
  assert.deepEqual(surface.dataModel.runtimeState, { answerState: 'streaming' });
  assert.equal('disabled' in surface.components.find((c) => c.id === 'b1.u1'), false);
});

test('a widget after the answer keeps reading and writing the same data', () => {
  const widget = wireWidget();
  const original = byId(widget[0].createSurface.components);
  const answer = compileMarkdown('先看这三家。');
  const [components, data] = appendWidget([rootComponent(answer.top), ...answer.ordered()], { runtimeState: { answerState: 'done' } }, widget);
  const found = byId(components);
  assert.equal(found.get('root').children.at(-1).startsWith('w.'), true);
  for (const [oldId, old] of original) {
    const moved = found.get(`w.${oldId}`);
    for (const key of ['value', 'valuePath', 'text', 'label', 'tapAction', 'submitAction', 'itemId', 'items']) {
      if (key in old) assert.deepEqual(moved[key], old[key], `${oldId} ${key}`);
    }
  }
  const source = widget[0].createSurface.dataModel;
  assert.deepEqual(data.data, source.data);
  assert.deepEqual(data.runtimeState, { ...source.runtimeState, answerState: 'done' });
  const field = components.find((c) => ['lp.input-field', 'LPInputField_Default'].includes(c.component));
  assert.deepEqual(field.value, { path: field.valuePath });
  const messages = [{ version: 'v1.0', createSurface: { surfaceId: 's', catalogId: CATALOG, components, dataModel: data } }];
  assert.deepEqual(checkMessages(messages), messages);
});

const widgetWith = (dataModel) => [{ version: 'v1.0', createSurface: { surfaceId: 'w', catalogId: CATALOG, components: [
  { id: 'root', component: 'LPText_Default', role: 'body', text: 'x' }], dataModel } }];

test('a widget whose data would replace the answers is refused', () => {
  assert.throws(() => appendWidget([rootComponent([])], { answer: 2 }, widgetWith({ answer: 1 })), AnswerCompileError);
  assert.throws(() => appendWidget([rootComponent([])], { data: { city: 1 } }, widgetWith({ data: { city: 2 } })),
    /the Widget's data `\/data\/city` would replace the answer's/);
  const [, merged] = appendWidget([rootComponent([])], { data: { a: 1 } }, widgetWith({ data: { b: 2 } }));
  assert.deepEqual(merged.data, { a: 1, b: 2 });
});

test('an lp-mdx answer and its widget share data but not a key', async () => {
  const widget = [{ version: 'v1.0', createSurface: { surfaceId: 'w', catalogId: CATALOG, components: [
    { id: 'root', component: 'LPText_Default', role: 'body', text: { path: '/data/city' } }], dataModel: { data: { city: 'Kyoto' } } } }];
  const merged = (await compileAnswer('<checkbox bind="/data/agree" label="Agree"/>', {
    surfaceId: 'ans', catalogId: CATALOG, format: 'lp-mdx', widgetMessages: widget, data: {}, ...fakes,
  })).messages[0].createSurface.dataModel;
  assert.deepEqual(merged.data, { agree: false, city: 'Kyoto' });
  await assert.rejects(compileAnswer('<checkbox bind="/data/city" label="City"/>', {
    surfaceId: 'ans', catalogId: CATALOG, format: 'lp-mdx', widgetMessages: widget, data: {}, ...fakes,
  }), /would replace the answer/);
});

test('a widget is taken as it finally is after its updates', () => {
  const widget = [
    { version: 'v1.0', createSurface: { surfaceId: 'w', catalogId: CATALOG, components: [
      { id: 'root', component: 'LPText_Default', role: 'title', text: { path: '/data/title' } }],
    dataModel: { data: { title: 'Before', price: '¥120' } } } },
    { version: 'v1.0', updateDataModel: { surfaceId: 'w', path: '/data/title', value: 'After' } },
    { version: 'v1.0', updateComponents: { surfaceId: 'w', components: [
      { id: 'root', component: 'LPText_Default', role: 'heading', text: { path: '/data/title' } }] } },
  ];
  const [components, data] = appendWidget([rootComponent([])], {}, widget);
  assert.deepEqual(data.data, { title: 'After', price: '¥120' });
  assert.equal(byId(components).get('w.root').role, 'heading');
  assert.throws(() => foldMessages([{ deleteSurface: { surfaceId: 'w' } }]), /delete its surface/);
  assert.throws(() => foldMessages([{ createSurface: { components: [], dataModel: {} } }, { updateDataModel: { path: '', value: 5 } }]),
    /not an object/);
});

test('widget data updates follow the renderers pointer rules', () => {
  assert.deepEqual(setPointer({ items: ['A'] }, '/items/1', 'B'), { items: ['A', 'B'] });
  assert.deepEqual(setPointer({ items: ['A'] }, '/items/-', 'B'), { items: ['A', 'B'] });
  assert.deepEqual(setPointer({}, '/items/0/name', '等额本息'), { items: [{ name: '等额本息' }] });
  assert.deepEqual(setPointer({ data: { a: 1, b: 2 } }, '/data/a', null), { data: { b: 2 } });
  assert.deepEqual(setPointer({ items: ['A', 'B'] }, '/items/0', null), { items: ['B'] });
  assert.deepEqual(setPointer({ x: 1 }, '/', 2), { x: 1, '': 2 });
  assert.deepEqual(setPointer({ x: 1 }, '', { y: 2 }), { y: 2 });
  assert.deepEqual(setPointer({ x: 1 }, '/__proto__', 2).__proto__, 2);
  assert.throws(() => setPointer({}, 'items', 1), /'items' is not a JSON Pointer/);
});

test('a lone surrogate in Host data or a widget becomes U+FFFD, as in the Python face', async () => {
  const files = { files: [{ id: 'f-1', name: 'a\ud83db.txt' }], 'k\ude00': 'an emoji \ud83d\ude00 and a typed \\ud83d' };
  const answer = await compileAnswer('<file-list data="/data/files"/>', {
    surfaceId: 's', catalogId: CATALOG, format: 'lp-mdx', data: files, ...fakes,
  });
  assert.deepEqual(answer.diagnostics, []);
  assert.match(JSON.stringify(answer.messages), /a\ufffdb\.txt/);

  const widgetMessages = [{
    version: 'v1.0',
    createSurface: {
      surfaceId: 'w', catalogId: CATALOG, dataModel: { data: { note: 'n\ude00m' } },
      components: [{ id: 'root', component: 'LPText_Default', role: 'body', text: 'hello \ud83d world' }],
    },
  }];
  const withWidget = await compileAnswer('Intro', { surfaceId: 's', catalogId: CATALOG, widgetMessages, ...fakes });
  assert.match(JSON.stringify(withWidget.messages), /hello \ufffd world/);
  const [components, folded] = foldMessages(widgetMessages);
  assert.equal(components[0].text, 'hello \ufffd world');
  assert.equal(folded.data.note, 'n\ufffdm');

  assert.deepEqual(setPointer(files, '/p\ude00', 'v\ud83d'), {
    files: [{ id: 'f-1', name: 'a\ufffdb.txt' }],
    'k\ufffd': 'an emoji \ud83d\ude00 and a typed \\ud83d',
    'p\ufffd': 'v\ufffd',
  });
  assert.equal(plainText({ content: [{ text: 'plain \ud83d text' }] }), 'plain \ufffd text');
  assert.equal(resolvePointer(files, '/files/0/name'), 'a\ufffdb.txt');
  assert.equal(unicodeClash([{ 'c\ud83d': 1 }], ['c\ud83d']), null);
  assert.equal(leadingBom([{ 'c\ud83d': 'ok' }], ['c\ud83d']), false);
  assert.equal(tableShape([{ 'c\ud83d': 'ok' }]), 'objects');
});

test('long content is split, never cut', async () => {
  const code = Array.from({ length: 1800 }, (_, index) => `line_${index} = ${index}\n`).join('');
  const tex = 'x'.repeat(2100);
  const longText = '很长的一段话'.repeat(700);
  const rows = Array.from({ length: 205 }, (_, index) => `| 第 ${index} 行 | ${index} |`).join('\n');
  const markdown = `\`\`\`python\n${code}\`\`\`\n\n$$\n${tex}\n$$\n\n${longText}\n\n| 行 | 值 |\n| -- | -- |\n${rows}\n`;
  const components = (await compileAnswer(markdown, { surfaceId: 's', catalogId: CATALOG, ...fakes })).messages[0].createSurface.components;
  const codes = components.filter((c) => c.component === 'LPCodeBlock_Default' && c.language === 'python');
  assert.ok(codes.length > 1);
  assert.equal(codes.map((c) => c.code).join(''), code);
  const latex = components.filter((c) => c.language === 'latex');
  assert.equal(latex[0].code.trim(), tex);
  const paragraph = components.find((c) => c.component === 'LPRichText_Default' && c.content[0].text.startsWith('很长'));
  assert.ok(paragraph.content.every((span) => [...span.text].length <= 4000));
  assert.equal(paragraph.content.map((span) => span.text).join(''), longText);
});
