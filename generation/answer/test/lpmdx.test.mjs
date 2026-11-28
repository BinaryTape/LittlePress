// Whole-answer LP-MDX tests ported from generation/tests/test_answer_lpmdx.py: the ones that go through
// compilePartial, compileAnswer and AnswerStream. The helper-level tests live in mdx.test.mjs.
import assert from 'node:assert/strict';
import test from 'node:test';

import { ANSWER_COMPONENTS } from '../dist/markdown.js';
import { CONTROL_COMPONENTS, FORM, LPMDX_COMPONENTS } from '../dist/mdx.js';
import { compilePartial } from '../dist/streaming.js';
import { ACTIONS, CONTROLS, CONTROL_ACTIONS, CONTROL_DATA, DATA, MIXED, noMath, noScripts, subtree, words } from './helpers.mjs';

const compile = (text, { final = true, actions = ACTIONS, data = DATA } = {}) =>
  compilePartial(text, { final, format: 'lp-mdx', actions, data, scripts: noScripts, typesetter: noMath });
const codes = (compiled) => compiled.diagnostics.map((d) => d.code);
const struct = (compiled, id) => compiled.components.get(id);
const pick = (object, keys) => Object.fromEntries(keys.map((key) => [key, object[key]]));

test('each phase-one tag becomes its component', async () => {
  const compiled = await compile(MIXED);
  const got = (id) => struct(compiled, id);
  assert.deepEqual(compiled.diagnostics, [{
    code: 'unknown_tag', path: '/answer', message: 'line 28, column 1: <widget> is not an LP-MDX tag; its text is shown instead' }]);
  assert.equal(got('b1').role, 'title');
  const url = { functionCall: { call: 'openUrl', args: { url: 'https://example.com/plans' } } };
  assert.deepEqual(got('b2').content, [
    { text: 'Plan A is ' }, { text: 'cheaper', marks: ['bold'] }, { text: '; see ' }, { text: 'the ', action: url },
    { text: 'full', marks: ['italic'], action: url }, { text: ' terms', action: url }, { text: '.' }]);
  assert.deepEqual(pick(got('b3'), ['component', 'tone', 'padding']), { component: 'LPCard_Default', tone: 'tonal', padding: 'spacious' });
  assert.deepEqual(got('b3.h1'), { id: 'b3.h1', component: 'LPRichText_Default', role: 'title', content: [{ text: 'Plan A' }], headingLevel: 1 });
  assert.deepEqual(got('b3.p1').content[1], { text: '$3,416', marks: ['bold'] });
  assert.equal(got('b3.s1').axis, 'horizontal');
  assert.deepEqual(got('b3.s1').children, ['b3.s1.x1', 'b3.s1.n1']);
  assert.deepEqual(got('b3.s1.x1'), { id: 'b3.s1.x1', component: 'LPChip_Default', label: 'Recommended', tone: 'positive' });
  assert.deepEqual(got('b3.s1.n1'), { id: 'b3.s1.n1', component: 'LPIcon_Default', name: 'circle-check', size: 'md', tone: 'positive', decorative: true });
  assert.deepEqual(got('b3.u1'), { id: 'b3.u1', component: 'LPButton_Default', label: 'Choose Plan A', intent: 'accent', tapAction: { event: {
    name: 'confirm_order', context: { _littlepress: { handler: 'host', risk: 'medium', loadingBehavior: 'component', invokesModel: false }, id: 'A', qty: 1 } } } });
  assert.equal(got('b4').component, 'LPGrid_Default');
  assert.equal(got('b4').columns, 2);
  assert.deepEqual(got('b4').children.map((id) => got(id).component), ['LPCard_Default', 'LPCard_Default']);
  assert.deepEqual([got('b4.k1.p1').role, got('b4.k1.p2').role], ['caption', 'heading']);
  assert.deepEqual(got('b5'), { id: 'b5', component: 'LPList_Default', ordered: true, start: 1, children: ['b5.i1', 'b5.i2'] });
  assert.equal(got('b5.i2').checked, true);
  assert.equal(words(compiled, 'b5.i1.p1'), 'Check your income');
  assert.deepEqual(got('b6').header, [[{ content: [{ text: 'Plan' }] }, { content: [{ text: 'Interest' }] }]]);
  assert.deepEqual(got('b6').rows[1], [{ content: [{ text: 'Rates as of today' }], colSpan: 2 }]);
  assert.equal(words(compiled, 'b7'), 'An unknown tag keeps its words.');
  assert.deepEqual(got('b8'), { id: 'b8', component: 'LPImage_Default', source: { path: '/answer/images/b8' }, alt: 'Payment chart', ratio: 'wide' });
  assert.deepEqual(compiled.data, { answer: { images: { b8: 'https://example.com/chart.png' } } });
  assert.deepEqual(got('b9'), { id: 'b9', component: 'LPDivider_Default', emphasis: 'normal' });
  assert.equal(words(compiled, 'b10'), '<card> in code and <card> escaped stay text.');
  assert.equal(got('b11').code, '<card>inside a fence</card>\n');
  assert.equal(words(compiled, 'b12'), 'That is all.');
  assert.ok([...compiled.components.values()].every((c) => ANSWER_COMPONENTS.has(c.component) || LPMDX_COMPONENTS.has(c.component)));
});

const FALLBACKS = [
  ['<widget>Inner **words**</widget>', 'unknown_tag', 'Inner words'],
  ['<card shadow="lg">\n<text>Hi</text>\n</card>', 'invalid_attribute', 'Hi'],
  ['<card padding="12px">\n<text>Hi</text>\n</card>', 'invalid_attribute', 'Hi'],
  ['<grid columns="5">\n<card><text>A</text></card>\n</grid>', 'invalid_attribute', 'A'],
  ['<grid>\n<grid-item span="5"><text>A</text></grid-item>\n</grid>', 'invalid_attribute', 'A'],
  ['<grid-item>Cell</grid-item>', 'misplaced_tag', 'Cell'],
  ['<grid>\n<card>\n<grid-item>Deep</grid-item>\n</card>\n</grid>', 'misplaced_tag', 'Deep'],
  ['<icon name="not-an-icon"/>', 'invalid_attribute', null],
  ['<button action="confirm_order" onClick={() => go()}>Go</button>', 'expression_attribute', 'Go'],
  ['<button action="confirm_order" payload=\'{"id": "A"}\' disabled="maybe">Go</button>', 'invalid_attribute', 'Go'],
  ['<button action="delete_all" payload=\'{"id": "A"}\'>Delete</button>', 'undeclared_action', 'Delete'],
  ['<button action="confirm_order" payload=\'{"qty": 1}\'>Go</button>', 'invalid_payload', 'Go'],
  ['<button action="confirm_order" payload=\'{"id": "A", "qty": 0}\'>Go</button>', 'invalid_payload', 'Go'],
  ['<button action="confirm_order" payload=\'{id: 1}\'>Go</button>', 'invalid_payload', 'Go'],
  ['<button action="confirm_order" payload=\'{"id": {"nested": 1}}\'>Go</button>', 'invalid_payload', 'Go'],
  ['<image src="javascript:alert(1)" alt="Alt words"/>', 'unsafe_image', 'Alt words'],
  ['<image src="/plans/9/chart" alt="Alt words"/>', 'image_source_not_allowed', 'Alt words'],
  ['<list>\nloose\n<list-item>a</list-item>\n</list>', 'misplaced_tag', 'loose a'],
  ['<list-item>alone</list-item>', 'misplaced_tag', 'alone'],
  ['<card>\n<text>Hi <bold>there</card>', 'misnested_tag', 'Hi there'],
  ['<card>\n<text>Never closed</text>', 'unclosed_tag', 'Never closed'],
  ['Some </card> stray', 'stray_close_tag', 'Some  stray'],
  ["import Thing from 'thing'", 'unsupported_syntax', "import Thing from 'thing'"],
  ['Status: <badge>Done</badge> today', 'misplaced_tag', 'Status: Done today'],
  ['Use <b>raw</b> HTML', 'unknown_tag', 'Use raw HTML'],
];
const squash = (text) => text.split(/\s+/).filter(Boolean).join(' ');

for (const [text, code, shown] of FALLBACKS) {
  test(`a tag that cannot be drawn falls back to its text and leaves the rest alone: ${code} in ${JSON.stringify(text).slice(0, 50)}`, async () => {
    const compiled = await compile(`Before.\n\n${text}\n\nAfter.`);
    assert.ok(codes(compiled).includes(code));
    assert.ok(compiled.diagnostics.every((d) => d.path === '/answer'));
    assert.equal(words(compiled, compiled.top[0]), 'Before.');
    assert.equal(words(compiled, compiled.top.at(-1)), 'After.');
    const middle = compiled.top.slice(1, -1);
    const parts = middle.flatMap((block) => Object.values(subtree(compiled.components, block)));
    assert.ok(parts.every((c) => c.component !== 'LPButton_Default' && c.component !== 'LPImage_Default'));
    const shownWords = parts.map((c) => (c.content ?? []).map((span) => span.text).join(' ')).join(' ');
    if (shown === null) assert.equal(shownWords.trim(), '');
    else assert.equal(squash(shownWords), squash(shown));
    // Only the rule and place are named, never what the attributes held.
    const diagnostics = JSON.stringify(compiled.diagnostics);
    for (const value of ['12px', 'example.com', 'delete_all', 'confirm_order', 'go()', '"qty"', '{"nested', '{id']) {
      assert.ok(!diagnostics.includes(value), value);
    }
  });
}

test('attributes the renderers cannot draw yet are ignored with a note', async () => {
  const compiled = await compile('<label htmlFor="x">Soft words</label>\n\n<badge pill>Tag</badge>\n\n<checkbox bind="/data/done" lineThrough>Done</checkbox>');
  assert.deepEqual([...compiled.components.values()].map((c) => c.component), ['LPRichText_Default', 'LPChip_Default', 'LPCheckbox_Default']);
  assert.deepEqual(compiled.diagnostics.map((d) => [d.code, d.message.split(' ').at(-1)]), [['ignored_attribute', '(htmlFor)'], ['ignored_attribute', '(pill)']]);
  assert.equal(struct(compiled, 'b3').lineThrough, true);
});

test('a tag cut off at the end is dropped once the answer is done', async () => {
  for (const [tail, code] of [['<card padding="m', 'truncated_tag'], ['<bad', 'truncated_tag'], ['<T', null]]) {
    const compiled = await compile(`Before.\n\n${tail}`);
    assert.deepEqual(codes(compiled), code ? [code] : []);
    assert.deepEqual(compiled.top.map((block) => words(compiled, block)), code ? ['Before.'] : ['Before.', '<T']);
  }
});

test('tags inside code or escaped are text and lone angle brackets are not tags', async () => {
  const compiled = await compile('a < b, x<y, <https://example.com>, `<card>`, \\<card>\n\n~~~\n<card>\n~~~');
  assert.deepEqual(compiled.diagnostics, []);
  assert.equal(words(compiled, 'b1'), 'a < b, x<y, https://example.com, <card>, <card>');
  assert.equal(struct(compiled, 'b2').code, '<card>\n');
});

test('buttons are the same while streaming and when done', async () => {
  const text = '<row>\n<button action="confirm_order" payload=\'{"id": "A"}\'>Choose</button>\n</row>\n\nMore text';
  const streaming = await compile(text, { final: false });
  const done = await compile(text);
  assert.deepEqual(streaming.top, ['b1', 'b2']);
  assert.deepEqual(done.top, ['b1', 'b2']);
  assert.deepEqual(struct(streaming, 'b1.u1'), struct(done, 'b1.u1'));
  assert.equal('disabled' in struct(done, 'b1.u1'), false);
});

test('streaming never shows half a component and ends as one compile does', async () => {
  const final = await compile(MIXED);
  const names = ['<car', '"lg', '</car', '<image src="https://exa', '</table-ro', '<list-item>Check'];
  const covered = new Set();
  for (let cut = 0; cut <= MIXED.length; cut += 1) {
    const partial = await compile(MIXED.slice(0, cut), { final: false });
    for (const name of names) if (MIXED.slice(0, cut).endsWith(name)) covered.add(name);
    assert.ok(codes(partial).every((code) => code === 'unknown_tag'), String(cut));
    const settled = partial.openLast ? partial.top.slice(0, -1) : partial.top;
    for (const block of settled) assert.deepEqual(subtree(partial.components, block), subtree(final.components, block), `${cut} ${block}`);
    if (partial.openLast && partial.top.length) assert.ok(!LPMDX_COMPONENTS.has(struct(partial, partial.top.at(-1)).component));
  }
  assert.equal(covered.size, names.length);
});

test('the answer so far shows text before an open tag and nothing of the tag', async () => {
  for (const tail of ['<car', '<card', '<card padding="', '<card padding="lg">\n<text>Hel', '<card padding="lg">\n<text>Hello</text>\n</car']) {
    const compiled = await compile(`Intro.\n\n${tail}`, { final: false });
    assert.deepEqual(compiled.top, ['b1']);
    assert.equal(words(compiled, 'b1'), 'Intro.');
    assert.deepEqual(compiled.diagnostics, []);
  }
  const open = await compile('Total: <bold>$80', { final: false });
  assert.deepEqual(struct(open, 'b1').content, [{ text: 'Total: $80' }]);
  assert.equal(struct(open, 'b1').streaming, true);
  assert.deepEqual(struct(await compile('Total: <bold>$800</bold>', { final: false }), 'b1').content[1], { text: '$800', marks: ['bold'] });
});

test('markdown inside containers is not read as indented code', async () => {
  const compiled = await compile('<card>\n      Deeply indented **text**\n\n      - one\n      - two\n</card>');
  assert.deepEqual(struct(compiled, 'b1').children.map((id) => struct(compiled, id).component), ['LPRichText_Default', 'LPList_Default']);
});

test('box, row, col and card map tokens onto stack and card', async () => {
  const compiled = await compile(
    '<box direction="row" gap="lg" justify="between">\n<text>a</text>\n<text>b</text>\n</box>\n\n'
    + '<col padding="sm" background="accent">\n<text>c</text>\n</col>\n\n'
    + '<row padding="md" background="success" border="strong" radius="full">\n<text>d</text>\n</row>\n\n'
    + '<card background="warning">\n<text>e</text>\n</card>\n\n'
    + '<card padding="sm" background="accent" variant="elevated" radius="none">\n<text>f</text>\n</card>');
  assert.deepEqual(pick(struct(compiled, 'b1'), ['component', 'axis', 'gap', 'justify']), { component: 'LPStack_Default', axis: 'horizontal', gap: 'lg', justify: 'between' });
  assert.ok(!('padding' in struct(compiled, 'b1')) && !('background' in struct(compiled, 'b1')));
  assert.deepEqual(pick(struct(compiled, 'b2'), ['component', 'axis', 'padding', 'background']), { component: 'LPStack_Default', axis: 'vertical', padding: 'sm', background: 'accent' });
  assert.deepEqual(pick(struct(compiled, 'b3'), ['component', 'axis', 'padding', 'background', 'border', 'radius']),
    { component: 'LPStack_Default', axis: 'horizontal', padding: 'md', background: 'positive', border: 'strong', radius: 'full' });
  // A tone on a card is a tinted card; `success` is the catalog's `positive`.
  assert.equal(struct(compiled, 'b4').tone, 'warning');
  assert.deepEqual(pick(struct(compiled, 'b5'), ['tone', 'padding', 'variant', 'radius']), { tone: 'accent', padding: 'compact', variant: 'elevated', radius: 'none' });
  assert.deepEqual(compiled.diagnostics, []);
});

test('an answer with no actions turns every button into text', async () => {
  const compiled = await compile('<button action="confirm_order" payload=\'{"id": "A"}\'>Choose</button>', { actions: [] });
  assert.equal(words(compiled, 'b1'), 'Choose');
  assert.deepEqual(codes(compiled), ['undeclared_action']);
});

test('an image accepts Host-handled URLs and resolves leading-slash data pointers', async () => {
  const image = (src) => compile(`<image src="${src}" alt="Chart"/>`);
  const fromData = await image('https://example.com/chart.png');
  assert.equal(struct(fromData, 'b1').component, 'LPImage_Default');
  assert.deepEqual(fromData.data, { answer: { images: { b1: 'https://example.com/chart.png' } } });
  assert.deepEqual(fromData.diagnostics, []);
  const byPath = await image('/plans/0/chart');
  assert.deepEqual(byPath.data, fromData.data);
  const direct = await compile('<image src="http://example.com/chart.png" alt="Chart"/>', { data: {} });
  assert.deepEqual(direct.data, { answer: { images: { b1: 'http://example.com/chart.png' } } });
  assert.deepEqual(direct.diagnostics, []);
  for (const source of ['/plans/9/chart', '/plans']) {
    const written = await image(source);
    assert.deepEqual([...written.components.values()].map((c) => c.component), ['LPRichText_Default'], source);
    assert.equal(words(written, 'b1'), 'Chart');
    assert.deepEqual(written.data, {});
    assert.deepEqual(codes(written), ['image_source_not_allowed']);
  }
  for (const source of ['javascript:alert(1)', '/plans/0/name']) {
    const insecure = await image(source);
    assert.equal(words(insecure, 'b1'), 'Chart');
    assert.deepEqual(insecure.data, {});
    assert.deepEqual(codes(insecure), ['unsafe_image']);
  }
  assert.ok(!JSON.stringify((await compile('<image src="javascript:secret" alt="a"/>')).diagnostics).includes('secret'));
});

const NO_CONTENT = [
  ['<button action="missing" label="Choose a plan"/>', 'undeclared_action', ['Choose a plan']],
  ['<badge color="violet" label="Suggested"/>', 'invalid_attribute', ['Suggested']],
  ['<badge color="violet" label="*New* <b> & [x](y)"/>', 'invalid_attribute', ['*New* <b> & [x](y)']],
  ['<widget title="Shown" note="never shown"/>', 'unknown_tag', ['Shown']],
  ['<badge color="violet" variant="never shown"/>', 'invalid_attribute', []],
  ['<button action="missing" payload=\'{"id": "never shown"}\'/>', 'undeclared_action', []],
];
for (const [tag, code, shown] of NO_CONTENT) {
  test(`a tag with no content falls back to its label and nothing else: ${tag.slice(0, 40)}`, async () => {
    const compiled = await compile(`Before.\n\n${tag}\n\nAfter.`);
    assert.deepEqual(compiled.top.map((block) => words(compiled, block)), ['Before.', ...shown, 'After.']);
    assert.deepEqual(codes(compiled), [code]);
    assert.ok(![...compiled.components.values()].some((c) => JSON.stringify(c).includes('never shown')));
    const diagnostics = JSON.stringify(compiled.diagnostics);
    for (const value of ['missing', 'never shown', 'violet', ...shown]) assert.ok(!diagnostics.includes(value), value);
    const inline = await compile(`Pick ${tag} now.`);
    assert.equal(squash(words(inline, 'b1')), squash(['Pick', ...shown, 'now.'].join(' ')));
  });
}

const INERT = new Set([...CONTROL_COMPONENTS, FORM]);

test('controls, local actions, visibility and charts compile with no diagnostics and stream whole', async () => {
  const final = await compile(CONTROLS, { actions: CONTROL_ACTIONS, data: CONTROL_DATA });
  assert.deepEqual(final.diagnostics, []);
  assert.deepEqual(pick(struct(final, 'b2'), ['component', 'variant', 'radius']), { component: 'LPCard_Default', variant: 'outline', radius: 'lg' });
  assert.deepEqual(struct(final, 'b2.y1'), { id: 'b2.y1', component: 'LPCheckbox_Default', fieldId: 'passport', valuePath: '/data/todo/passport',
    label: 'Renew passport', disabled: false, required: false });
  for (const c of final.components.values()) if (INERT.has(c.component)) assert.equal(c.disabled, false);
  for (let cut = 0; cut <= CONTROLS.length; cut += 1) {
    const partial = await compile(CONTROLS.slice(0, cut), { final: false, actions: CONTROL_ACTIONS, data: CONTROL_DATA });
    assert.deepEqual(partial.diagnostics, [], String(cut));
    const settled = partial.openLast ? partial.top.slice(0, -1) : partial.top;
    for (const block of settled) assert.deepEqual(subtree(partial.components, block), subtree(final.components, block), `${cut} ${block}`);
  }
});

test('a grid takes four columns and its cells span columns and rows', async () => {
  const compiled = await compile(`<grid columns="4" gap="sm">
<grid-item span="2" rowSpan="2">
<card><title size="sm">Big</title><text>Body</text></card>
</grid-item>
<card><text>A</text></card>
<grid-item visible="false">
<text>B1</text>
<text>B2</text>
</grid-item>
<grid-item span="4"><text>Wide</text></grid-item>
</grid>`);
  assert.deepEqual(compiled.diagnostics, []);
  const grid = struct(compiled, 'b1');
  assert.deepEqual([grid.columns, grid.gap], [4, 'sm']);
  const [big, , both] = grid.children;
  assert.equal(struct(compiled, big).component, 'LPCard_Default');
  assert.equal(struct(compiled, both).component, 'LPStack_Default');
  assert.equal(struct(compiled, both).axis, 'vertical');
  assert.equal(struct(compiled, both).children.length, 2);
  assert.equal(struct(compiled, both).visible, false);
  assert.deepEqual(grid.itemSpans, [{ columns: 2, rows: 2 }, {}, {}, { columns: 4 }]);
  const plain = struct(await compile('<grid>\n<grid-item><text>A</text></grid-item>\n<text>B</text>\n</grid>'), 'b1');
  assert.equal('itemSpans' in plain, false);
  assert.equal(plain.children.length, 2);
  const cut = await compile('<grid columns="2">\n<grid-item span="4" rowSpan="3"><text>A</text></grid-item>\n</grid>');
  assert.deepEqual(struct(cut, 'b1').itemSpans, [{ columns: 2, rows: 3 }]);
});

test('a flow is a masonry whose items take the full width or an aspect ratio', async () => {
  const compiled = await compile(`<flow columns="3" gap="sm">
<flow-item aspectRatio="portrait"><card><text>Tall</text></card></flow-item>
<card><text>Plain</text></card>
<flow-item span="2">
<text>Wide</text>
<text>More</text>
</flow-item>
</flow>`);
  assert.deepEqual(compiled.diagnostics, []);
  const flow = struct(compiled, 'b1');
  assert.deepEqual(pick(flow, ['component', 'columns', 'gap', 'minItemWidth']),
    { component: 'LPFlow_Default', columns: 3, gap: 'sm', minItemWidth: 'medium' });
  assert.deepEqual(flow.itemLayouts, [{ aspectRatio: 'portrait' }, {}, { fullWidth: true }]);
  assert.equal(struct(compiled, flow.children[2]).component, 'LPStack_Default');
  assert.equal('itemLayouts' in struct(await compile('<flow>\n<card><text>A</text></card>\n</flow>'), 'b1'), false);
  for (const text of ['<flow columns="5">\n<text>A</text>\n</flow>', '<flow>\n<flow-item aspectRatio="1 / 1"><text>A</text></flow-item>\n</flow>',
    '<grid>\n<flow-item><text>A</text></flow-item>\n</grid>', '<flow>\n<grid-item><text>A</text></grid-item>\n</flow>']) {
    assert.ok((await compile(text)).diagnostics.length, text);
  }
});

for (const tag of ['grid', 'flow']) {
  test(`${tag}-item preserves the visibility of its only child`, async () => {
    const compiled = await compile(
      `<${tag}><${tag}-item visible="/data/show"><text visible="false">Hidden detail</text></${tag}-item></${tag}>`,
      { data: { show: true } });
    assert.deepEqual(compiled.diagnostics, []);
    const layout = struct(compiled, compiled.top[0]);
    const item = struct(compiled, layout.children[0]);
    assert.deepEqual(item.visible, { path: '/data/show' });
    assert.equal(struct(compiled, item.children[0]).visible, false);
  });
}

test('a spacer in a row pushes the groups around it apart and draws nothing', async () => {
  const row = async (text) => {
    const compiled = await compile(text);
    assert.deepEqual(compiled.diagnostics, []);
    return [struct(compiled, compiled.top[0]), compiled];
  };
  const [pair] = await row('<row>\n<text>Total</text>\n<spacer/>\n<text>$5</text>\n</row>');
  assert.deepEqual([pair.justify, pair.gap, pair.children.length], ['between', 'sm', 2]);
  const [groups, compiled] = await row('<row gap="xs">\n<icon name="circle-check"/>\n<text>Paid</text>\n<spacer minSize="lg"/>\n'
    + '<badge>Done</badge>\n<button copy="x">Copy</button>\n</row>');
  assert.deepEqual([groups.justify, groups.gap], ['between', 'lg']);
  const [first, last] = groups.children.map((id) => struct(compiled, id));
  assert.deepEqual([first.justify, first.gap, first.children.length], ['start', 'xs', 2]);
  assert.deepEqual([last.justify, last.gap, last.children.length], ['end', 'xs', 2]);
  assert.equal((await row('<row>\n<spacer/>\n<button copy="x">Go</button>\n</row>'))[0].justify, 'end');
  assert.equal((await row('<row>\n<spacer/>\n<text>Mid</text>\n<spacer/>\n</row>'))[0].justify, 'center');
  const column = await compile('<col>\n<text>A</text>\n<spacer/>\n<text>B</text>\n</col>');
  assert.equal([...column.components.values()].filter((c) => c.component === 'LPStack_Default').length, 1);
  assert.equal((await compile('<row><spacer minSize="huge"/><text>A</text></row>')).diagnostics[0].code, 'invalid_attribute');
});

test('spacers align the groups that render', async () => {
  const compiled = await compile('<row><spacer/><text>Title</text><spacer/><col/></row>');
  const row = struct(compiled, compiled.top[0]);
  assert.equal(row.justify, 'center');
  assert.equal(row.children.length, 1);
});
