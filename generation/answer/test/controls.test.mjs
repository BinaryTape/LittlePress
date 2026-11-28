// Ported from generation/tests/test_answer_lpmdx.py: controls, forms, local actions, visibility, charts, bound
// paths, slider marks and the property tests over them. The checkpoint test counts structuredClone calls where
// Python counted copy.deepcopy.
import assert from 'node:assert/strict';
import test from 'node:test';

import { compileAnswer } from '../dist/compiler.js';
import { AnswerCompileError } from '../dist/checks.js';
import { ANSWER_COMPONENTS } from '../dist/markdown.js';
import { CONTROL_COMPONENTS, FORM, LPMDX_COMPONENTS } from '../dist/mdx.js';
import { compilePartial, AnswerStream } from '../dist/streaming.js';
import { compileAnswerArtifact } from '../dist/artifact.js';
import { validateContract } from '@littlepress/ui-foundation-contracts';
import { CATALOG, CONTROLS, CONTROL_ACTIONS, CONTROL_DATA, fold, noMath, noScripts, subtree, words } from './helpers.mjs';

const INERT = new Set([...CONTROL_COMPONENTS, FORM]);
const controls = (text, { final = true, data = CONTROL_DATA } = {}) =>
  compilePartial(text, { final, format: 'lp-mdx', actions: CONTROL_ACTIONS, data, scripts: noScripts, typesetter: noMath });
const codes = (compiled) => compiled.diagnostics.map((d) => d.code);
const last = (d) => d.message.split(' ').at(-1);
const kinds = (compiled) => [...compiled.components.values()].map((c) => c.component);
const compile = (text, options) => controls(text, options);
const whole = (compiled) => compiled.top.map((block) => words(compiled, block));
const dump = (value) => JSON.stringify(value);

const create = async (text, data, extra = {}) =>
  (await compileAnswer(text, { surfaceId: 'ans', catalogId: CATALOG, format: 'lp-mdx', actions: CONTROL_ACTIONS, data, scripts: noScripts, typesetter: noMath, ...extra }))
    .messages[0].createSurface;
const asObject = (list) => Object.fromEntries(list.map((c) => [c.id, c]));

async function streamTo(text, data, step) {
  const stream = new AnswerStream('ans', CATALOG, { minInterval: 0, format: 'lp-mdx', actions: CONTROL_ACTIONS, data, scripts: noScripts, typesetter: noMath });
  const state = {};
  const steps = [];
  for (let start = 0; start < text.length; start += step) {
    fold(await stream.feed(text.slice(start, start + step)), state);
    steps.push(structuredClone([...state.components.values()]));
  }
  fold(await stream.finish(), state);
  return { state, steps };
}

async function assertStreamEnds(text, data, step, where) {
  const { state } = await streamTo(text, data, step);
  const one = await create(text, data);
  assert.deepEqual(subtree(state.components, 'root'), asObject(one.components), where);
  assert.deepEqual(state.data, one.dataModel, where);
}

test('the controls answer passes the catalog and the contract', async () => {
  const request = { contract_version: '1.0', request_id: 'req_c', surface_id: 'ans_c', revision: 1, answer: CONTROLS, done: true,
    locale: 'en-US', format: 'lp-mdx', actions: CONTROL_ACTIONS, data: CONTROL_DATA };
  const artifact = await compileAnswerArtifact(request, { scripts: noScripts, typesetter: noMath });
  assert.deepEqual(validateContract('SurfaceArtifact', artifact), []);
  assert.equal('diagnostics' in artifact, false);
  const { components, dataModel } = artifact.messages[0].createSurface;
  assert.ok(components.every((c) => ANSWER_COMPONENTS.has(c.component) || LPMDX_COMPONENTS.has(c.component)));
  assert.equal(dataModel.data.trip.date, '');
  // Container taps are for repeated list rows only, and an answer never makes one.
  assert.ok(!components.some((c) => ['LPCard_Default', 'LPStack_Default'].includes(c.component) && 'tapAction' in c));
  const streaming = await compileAnswerArtifact({ ...request, done: false }, { scripts: noScripts, typesetter: noMath });
  assert.deepEqual(validateContract('SurfaceArtifact', streaming), []);
});

const STYLES = [
  ['<text color="secondary" textAlign="end">a</text>', { tone: 'muted', align: 'end' }],
  ['<caption color="success">a</caption>', { tone: 'positive' }],
  ['<badge variant="solid" size="sm" color="warning">New</badge>', { variant: 'solid', size: 'sm', tone: 'warning' }],
  ['<divider spacing="lg" emphasis="strong"/>', { spacing: 'lg', emphasis: 'strong' }],
  ['<button href="https://example.com" size="lg" block>Go</button>', { size: 'lg', fullWidth: true }],
];
test('style attributes map onto their tokens', async () => {
  for (const [text, expected] of STYLES) {
    const compiled = await controls(text);
    assert.deepEqual(compiled.diagnostics, [], text);
    const component = compiled.components.get('b1');
    assert.deepEqual(Object.fromEntries(Object.keys(expected).map((key) => [key, component[key]])), expected, text);
  }
});

test('a table cell keeps its own alignment', async () => {
  const compiled = await controls('<table>\n<table-row><table-cell align="end">1</table-cell><table-cell>2</table-cell></table-row>\n</table>');
  assert.deepEqual(compiled.components.get('b1').rows, [[{ content: [{ text: '1' }], align: 'end' }, { content: [{ text: '2' }] }]]);
});

test('a button may be disabled literally or by a flag in data', async () => {
  const compiled = await controls('<button href="https://example.com" disabled>A</button>\n\n'
    + '<button href="https://example.com" disabled="false">B</button>\n\n'
    + '<button toggle="/data/showMore" disabled="/data/todo/passport">C</button>');
  assert.deepEqual(compiled.top.map((block) => compiled.components.get(block).disabled), [true, false, { path: '/data/todo/passport' }]);
  assert.deepEqual(compiled.diagnostics, []);
});

const LOCAL = [
  ['<button toggle="/runtimeState/answerState">Flip</button>', 'invalid_path', 'toggle'],
  ['<button toggle="showMore">Flip</button>', 'invalid_path', 'toggle'],
  ['<button toggle="/data/">Flip</button>', 'invalid_path', 'toggle'],
  ['<button toggle="/data/missing">Flip</button>', 'undeclared_path', 'toggle'],
  ['<button toggle="/data/code">Flip</button>', 'invalid_attribute', 'toggle'],
  ['<button set="/data/answer/x" value="1">Set</button>', 'undeclared_path', 'set'],
  ['<button set="/data/count" value="many">Set</button>', 'invalid_attribute', 'value'],
  ['<button set="/data/count">Set</button>', 'invalid_attribute', 'value'],
  ['<button set="/data/todo" value="x">Set</button>', 'invalid_attribute', 'value'],
  ['<button copy="/data/missing">Copy</button>', 'undeclared_path', 'copy'],
  ['<button copy="/data/count">Copy</button>', 'invalid_attribute', 'copy'],
  ['<button href="/relative/path">Open</button>', 'unsafe_link', 'href'],
  ['<button href="javascript:alert(1)">Open</button>', 'unsafe_link', 'href'],
  ['<button toggle="/data/showMore" copy="x">Both</button>', 'invalid_attribute', 'copy'],
  ['<button toggle="/data/showMore" value="x">Flip</button>', 'invalid_attribute', 'value'],
  ['<button toggle="/data/showMore" disabled="/data/code">Flip</button>', 'invalid_attribute', 'disabled'],
  ['<button toggle="/data/showMore" disabled="/other">Flip</button>', 'invalid_path', 'disabled'],
  ['<button toggle="/data/showMore" onClick="flip()">Flip</button>', 'invalid_attribute', 'onClick'],
  ['<button submit>Send</button>', 'misplaced_tag', ''],
];
test('a local action must name a declared path below data', async () => {
  for (const [text, code, attr] of LOCAL) {
    const compiled = await controls(`Before.\n\n${text}\n\nAfter.`);
    assert.deepEqual(codes(compiled), [code], text);
    assert.ok(compiled.diagnostics[0].message.endsWith(attr ? `(${attr})` : 'instead'), text);
    assert.ok([...compiled.components.values()].every((c) => c.component === 'LPRichText_Default'), text);
    assert.equal(words(compiled, compiled.top[0]), 'Before.');
    assert.equal('data' in compiled.data, false, text);
    // Never the path, the value or the address the answer wrote.
    for (const value of ['answerState', 'missing', 'many', 'example.com', 'alert', 'flip()', '/other']) {
      assert.ok(!dump(compiled.diagnostics).includes(value), `${text} ${value}`);
    }
  }
});

test('set values take the type their target holds', async () => {
  const compiled = await controls('<button set="/data/count" value="3.5">A</button>\n\n<button set="/data/showMore" value="true">B</button>\n\n'
    + '<button set="/data/note" value="x">C</button>');
  assert.deepEqual(compiled.top.map((b) => compiled.components.get(b).tapAction.functionCall.args.value), [3.5, true, 'x']);
});

test('a literal copy text is copied as written', async () => {
  const compiled = await controls('<button copy="SAVE10">Copy code</button>');
  assert.deepEqual(compiled.components.get('b1').tapAction, { functionCall: { call: 'copyText', args: { text: 'SAVE10' } } });
  assert.equal('data' in compiled.data, false);
});

const TAPPABLE = [
  ['<card action="confirm_order">\n<text>x</text>\n</card>', 'action'],
  ['<box toggle="/data/showMore">\n<text>x</text>\n</box>', 'toggle'],
  ['<row href="https://example.com">\n<text>x</text>\n</row>', 'href'],
  ['<col copy="x">\n<text>x</text>\n</col>', 'copy'],
];
test('a card or stack is never tappable in an answer', async () => {
  for (const [tag, attr] of TAPPABLE) {
    // LPCard and LPStack take a tapAction only as the root of a repeated list row.
    const compiled = await controls(tag);
    assert.deepEqual(codes(compiled), ['tap_not_allowed']);
    assert.ok(compiled.diagnostics[0].message.endsWith(`(${attr})`));
    assert.deepEqual(kinds(compiled), ['LPRichText_Default']);
    assert.equal(words(compiled, 'b1'), 'x');
  }
});

test('visible hides a component literally or by a flag', async () => {
  const compiled = await controls('<text visible="false">a</text>\n\n<badge visible>b</badge>\n\n'
    + '<card visible="/data/showMore">\n<text>c</text>\n</card>\n\n'
    + '<list>\n<list-item visible="/data/todo/passport">d</list-item>\n</list>\n\n'
    + '<chart data="/data/prices" xAxis="month" series="fare" visible="/data/showMore"/>');
  const got = compiled.components;
  assert.deepEqual(compiled.diagnostics, []);
  assert.equal(got.get('b1').visible, false);
  assert.equal(got.get('b2').visible, true);
  assert.deepEqual(got.get('b3').visible, { path: '/data/showMore' });
  assert.equal('visible' in got.get('b3.p1'), false);
  assert.deepEqual(got.get('b4.i1').visible, { path: '/data/todo/passport' });
  assert.deepEqual(got.get('b5').visible, { path: '/data/showMore' });
});

const VISIBLE = [
  ['<text visible="/data/code">a</text>', 'invalid_attribute'],
  ['<text visible="/data/nothing">a</text>', 'undeclared_path'],
  ['<text visible="/answer/x">a</text>', 'invalid_path'],
  ['<text visible="sometimes">a</text>', 'invalid_attribute'],
  ['Say <bold visible="false">a</bold>', 'invalid_attribute'],
  ['<table>\n<table-row><table-cell visible="false">a</table-cell></table-row>\n</table>', 'invalid_attribute'],
];
test('visible needs a boolean or a declared boolean path', async () => {
  for (const [text, code] of VISIBLE) {
    const compiled = await controls(text);
    assert.ok(codes(compiled).includes(code), text);
    const shown = compiled.top.filter((b) => compiled.components.get(b).component === 'LPRichText_Default').map((b) => words(compiled, b)).join(' ');
    assert.ok(shown.includes('a'), text);
    assert.ok(!dump(compiled.diagnostics).includes('nothing'), text);
  }
});

test('a control declares its path for toggles and visibility anywhere in the answer', async () => {
  // The toggle and the box come before the checkbox that declares the flag they read.
  const compiled = await controls('<button toggle="/data/ui/extra">More</button>\n\n<box visible="/data/ui/extra">\n<text>x</text>\n</box>\n\n'
    + '<checkbox bind="/data/ui/extra" label="Show extra"/>\n\n<slider bind="/data/level" label="Level" min="2" max="8" step="2"/>\n\n'
    + '<input bind="/data/todo/note" label="Note"/>');
  assert.deepEqual(compiled.diagnostics, []);
  assert.deepEqual(compiled.components.get('b1').tapAction.functionCall.args, { path: '/data/ui/extra' });
  assert.deepEqual(compiled.data.data, { ui: { extra: false }, level: 2, todo: { passport: false, note: '' } });
  // A path under something that is not an object cannot be declared.
  assert.deepEqual(codes(await controls('<input bind="/data/code/x" label="X"/>')), ['conflicting_path']);
});

const UNDRAWN = [
  ['<checkbox bind="/data/code" label="A"/>', 'invalid_attribute', 'bind'],
  ['<checkbox bind="/data/a" label="A" name="1bad"/>', 'invalid_attribute', 'name'],
  ['<checkbox bind="data/a" label="A"/>', 'invalid_path', 'bind'],
  ['<checkbox label="A"/>', 'invalid_attribute', 'bind'],
  ['<input bind="/data/a"/>', 'invalid_attribute', 'label'],
  ['<input bind="/data/todo" label="A"/>', 'invalid_attribute', 'bind'],
  ['<input bind="/data/a" label="A" inputType="secret"/>', 'invalid_attribute', 'inputType'],
  ['<input bind="/data/count" label="A" inputType="password"/>', 'invalid_attribute', 'bind'],
  ['<input bind="/data/a" label="A" value={name}/>', 'expression_attribute', 'value'],
  ['<textarea bind="/data/a" label="A" rows="20"/>', 'invalid_attribute', 'rows'],
  ['<date-picker bind="/data/a" label="A" min="2026-02-30"/>', 'invalid_attribute', 'min'],
  ['<date-picker bind="/data/a" label="A" min="2026-03-01" max="2026-02-01"/>', 'invalid_attribute', 'max'],
  ['<date-picker bind="/data/code" label="A"/>', 'invalid_attribute', 'bind'],
  ['<slider bind="/data/count" label="A" min="5" max="9"/>', 'invalid_attribute', 'bind'],
  ['<slider bind="/data/count" label="A" min="0" max="10" step="3"/>', 'invalid_attribute', 'bind'],
  ['<slider bind="/data/a" label="A" min="9" max="1"/>', 'invalid_attribute', 'max'],
  ['<slider bind="/data/a" label="A" step="0"/>', 'invalid_attribute', 'step'],
  ['<slider bind="/data/a" label="A" marks={[1, 2]}/>', 'expression_attribute', 'marks'],
  ['<slider bind="/data/a" label="A" required/>', 'invalid_attribute', 'required'],
  ['<select bind="/data/a" label="A"/>', 'invalid_attribute', 'options'],
  ['<select bind="/data/a" label="A" options="/data/code"/>', 'invalid_attribute', 'options'],
  ['<select bind="/data/a" label="A" options="/data/nothing"/>', 'undeclared_path', 'options'],
  ['<select bind="/data/trip/seat" label="A" options="/data/cities"/>', 'invalid_attribute', 'bind'],
  ['<select bind="/data/a" label="A" options="/data/cities"><option value="x">X</option></select>', 'invalid_attribute', 'options'],
  ['<select bind="/data/a" label="A"><option value="x">X</option><option value="x">Y</option></select>', 'invalid_attribute', 'options'],
  ['<select bind="/data/a" label="A"><option>X</option></select>', 'invalid_attribute', 'value'],
  ['<radio-group bind="/data/a" label="A"><radio value="x">X</radio>loose</radio-group>', 'misplaced_tag', 'text'],
  ['<radio-group bind="/data/a" label="A"><option value="x">X</option></radio-group>', 'misplaced_tag', 'option'],
];
test('a control that cannot be drawn falls back to its text', async () => {
  for (const [text, code, attr] of UNDRAWN) {
    const compiled = await controls(`Before.\n\n${text}\n\nAfter.`);
    assert.deepEqual(codes(compiled), [code], text);
    assert.ok(compiled.diagnostics[0].message.endsWith(`(${attr})`), text);
    assert.deepEqual(new Set(kinds(compiled)), new Set(['LPRichText_Default']), text);
    assert.equal(words(compiled, compiled.top[0]), 'Before.');
    assert.equal(words(compiled, compiled.top.at(-1)), 'After.');
    assert.ok(!('answer' in compiled.data) && !('data' in compiled.data), text);
    for (const value of ['TRIP-42', 'password', '2026-02-30', 'nothing', '1bad']) assert.ok(!dump(compiled.diagnostics).includes(value), `${text} ${value}`);
  }
});

test('a control that falls back keeps its label or its choices', async () => {
  const compiled = await controls('<checkbox bind="/data/code" label="Agree"/>\n\n'
    + '<radio-group bind="/data/code" label="Size"><radio value="s">Small</radio><radio value="l">Large</radio></radio-group>');
  assert.deepEqual(whole(compiled), ['Agree', 'Small Large']);
});

test('controls and forms are sent as written and held by the renderers while streaming', async () => {
  const streaming = await controls(CONTROLS, { final: false });
  const done = await controls(CONTROLS);
  const inert = [...streaming.components.values()].filter((c) => INERT.has(c.component));
  // The catalog requires a boolean `disabled` on these: the author's value, or false.
  assert.equal(inert.length, 8);
  assert.ok(inert.every((c) => c.disabled === false));
  assert.ok(inert.every((c) => JSON.stringify(done.components.get(c.id)) === JSON.stringify(c)));
  assert.equal((await controls('<checkbox bind="/data/x" label="A" disabled/>', { final: false })).components.get('b1').disabled, true);
  // What keeps them inert is the answer's state, which every renderer reads.
  const surface = (await compileAnswer(CONTROLS, { surfaceId: 'ans', catalogId: CATALOG, done: false, format: 'lp-mdx', actions: CONTROL_ACTIONS,
    data: CONTROL_DATA, scripts: noScripts, typesetter: noMath })).messages[0].createSurface;
  assert.deepEqual(surface.dataModel.runtimeState, { answerState: 'streaming' });
  // Buttons with local actions are sent as written; the renderers hold their taps.
  assert.deepEqual(streaming.components.get('b2.u1'), done.components.get('b2.u1'));
});

const FORM_FIELDS = '<input bind="/data/f/name" name="name" label="Name"/>\n<input bind="/data/f/date" name="date" label="Date"/>\n';

test('a form posts its named fields to a declared action', async () => {
  const form = (body, attrs = 'action="book_trip"') => controls(`<form ${attrs}>\n${body}\n</form>`);
  const fields = '<input bind="/data/f/name" name="name" label="Name"/>\n<date-picker bind="/data/f/date" name="date" label="Date"/>\n'
    + '<checkbox bind="/data/f/extra" name="extra" label="Local only"/>\n';
  const ok = await form(`${fields}<button submit label="Send"/>`, 'action="book_trip" submitLabel="Book now"');
  assert.deepEqual(ok.diagnostics, []);
  const { _littlepress, ...context } = ok.components.get('b1').submitAction.event.context;
  assert.ok(_littlepress);
  // A field whose name the payload schema does not have stays local to the form.
  assert.deepEqual(context, { name: { path: '/data/f/name' }, date: { path: '/data/f/date' } });
  assert.equal(ok.components.get('b1').submitLabel, 'Book now');
  const cases = [
    [await form(fields, 'action="refund"'), 'undeclared_action', 'action'],
    [await form(fields), 'invalid_attribute', 'submitLabel'],
    [await form('<input bind="/data/f/name" name="name" label="Name"/>\n<button submit>Go</button>'), 'invalid_payload', 'payload: required'],
    [await form(`${fields}<button submit>Go</button>`, 'action="book_trip" payload=\'{"nights": "two"}\''), 'invalid_payload', 'payload: type'],
    [await form(`${fields}<button submit>Go</button>`, 'action="book_trip" payload=\'{"extra": 1}\''), 'invalid_payload', 'payload: additionalProperties'],
    [await form('<button submit>Go</button>'), 'misplaced_tag', 'form'],
    [await form('<select bind="/data/f/name" name="name" label="Name"><option value="a">A</option></select>\n'
      + '<image src="https://example.com/chart.png" alt="Chart"/>\n<button submit>Go</button>'), 'invalid_payload', 'payload: required'],
  ];
  for (const [compiled, code, detail] of cases) {
    assert.ok(codes(compiled).includes(code), `${code} ${dump(compiled.diagnostics)}`);
    const { message } = compiled.diagnostics.find((d) => d.code === code);
    assert.ok(message.endsWith(`(${detail})`), message);
    assert.ok([...compiled.components.values()].every((c) => c.component === 'LPRichText_Default'));
    // Nothing the form's fields wrote stays: no data, no written-out options, no image.
    assert.deepEqual(compiled.data, {});
  }
  const duplicate = await form('<input bind="/data/f/a" name="name" label="A"/>\n<input bind="/data/f/b" name="name" label="B"/>\n'
    + '<input bind="/data/f/date" name="date" label="Date"/>\n<button submit>Go</button>');
  assert.deepEqual(codes(duplicate), ['invalid_attribute']);
  assert.equal(duplicate.components.get('b1').component, 'LPForm_Default');
  const nested = await form(`${fields}<form action="book_trip">\n<button submit>Inner</button>\n</form>\n<button submit>Go</button>`);
  assert.ok(codes(nested).includes('misplaced_tag'));
  assert.equal(nested.components.get('b1').component, 'LPForm_Default');
});

const CHARTS = [
  ['<chart data=\'[{"x": 1}]\' title="Sales"/>', 'invalid_path', 'data'],
  ['<chart title="Sales"/>', 'invalid_attribute', 'data'],
  ['<chart data="/data/nothing" title="Sales"/>', 'undeclared_path', 'data'],
  ['<chart data="/data/code" title="Sales"/>', 'invalid_chart_data', 'data'],
  ['<chart type="area" data="/data/prices" xAxis="month" title="Sales"/>', 'invalid_chart_data', 'data'],
  ['<chart data="/data/prices" xAxis="day" title="Sales"/>', 'invalid_chart_data', 'xAxis'],
  ['<chart data="/data/prices" xAxis="month" series="fare,tax" title="Sales"/>', 'invalid_chart_data', 'series'],
  ['<chart data="/data/prices" xAxis="month" series="fare,fare" title="Sales"/>', 'invalid_attribute', 'series'],
  ['<chart data="/data/prices" xAxis="month" series="fare" seriesLabels="A,B" title="Sales"/>', 'invalid_attribute', 'seriesLabels'],
  ['<chart type="line" data="/data/prices" xAxis="month" layout="vertical" title="Sales"/>', 'invalid_attribute', 'layout'],
  ['<chart type="line" data="/data/prices" xAxis="month" stacked title="Sales"/>', 'invalid_attribute', 'stacked'],
  ['<chart type="pie" data="/data/prices" title="Sales"/>', 'invalid_attribute', 'type'],
  ['<chart type="line" data="/data/prices" xAxis="month" xAxisLabel="Month" title="Sales"/>', 'invalid_attribute', 'xAxisLabel'],
  ['<pie-chart data="/data/prices" xAxis="month" title="Sales"/>', 'invalid_chart_data', 'series'],
  ['<pie-chart data="/data/losses" xAxis="item" title="Sales"/>', 'invalid_chart_data', 'series'],
];
test('a chart draws only rows from data its component accepts', async () => {
  const data = { ...CONTROL_DATA, losses: [{ item: 'a', v: -1 }, { item: 'b', v: 2 }] };
  for (const [text, code, attr] of CHARTS) {
    const compiled = await controls(text, { data });
    assert.deepEqual(codes(compiled), [code], text);
    assert.ok(compiled.diagnostics[0].message.endsWith(`(${attr})`), text);
    assert.deepEqual(whole(compiled), ['Sales'], text);
    assert.equal('data' in compiled.data, false, text);
  }
});

test('a bar chart reads layout and stacking like recharts', async () => {
  const compiled = await controls('<chart data="/data/prices" xAxis="month" layout="vertical" stacked/>\n\n'
    + '<chart type="area" data="/data/prices" xAxis="month" series="fare"/>',
  { data: { ...CONTROL_DATA, prices: [...'ABC'].map((month) => ({ month, fare: 1, hotel: 2 })) } });
  assert.deepEqual(compiled.diagnostics, []);
  const first = compiled.components.get('b1');
  assert.deepEqual(Object.fromEntries(['component', 'orientation', 'variant', 'seriesFields'].map((k) => [k, first[k]])),
    { component: 'InsightChart_BarChart', orientation: 'horizontal', variant: 'stacked', seriesFields: ['fare', 'hotel'] });
  assert.equal(compiled.components.get('b2').variant, 'overlay');
});

test('the stream writes what its components read and ends as one compile does', async () => {
  const final = await controls(CONTROLS);
  for (let cut = 0; cut <= CONTROLS.length; cut += 1) {
    const partial = await controls(CONTROLS.slice(0, cut), { final: false });
    assert.deepEqual(partial.diagnostics, [], String(cut));
    const settled = partial.openLast ? partial.top.slice(0, -1) : partial.top;
    for (const block of settled) assert.deepEqual(subtree(partial.components, block), subtree(final.components, block), `${cut} ${block}`);
  }
  for (const step of [1, 5, 17]) {
    const stream = new AnswerStream('ans', CATALOG, { minInterval: 0, format: 'lp-mdx', actions: CONTROL_ACTIONS, data: CONTROL_DATA, scripts: noScripts, typesetter: noMath });
    const state = {};
    for (let start = 0; start < CONTROLS.length; start += step) {
      fold(await stream.feed(CONTROLS.slice(start, start + step)), state);
      assert.ok([...state.components.values()].filter((c) => INERT.has(c.component)).every((c) => c.disabled === false));
      assert.equal(state.data.runtimeState.answerState, 'streaming');
    }
    fold(await stream.finish(), state);
    const one = await create(CONTROLS, CONTROL_DATA);
    assert.deepEqual(subtree(state.components, 'root'), asObject(one.components));
    assert.deepEqual(state.data, one.dataModel);
  }
});

test('an lpmdx answer and its widget share data but not a key', async () => {
  const widget = [{ version: 'v1.0', createSurface: { surfaceId: 'w', catalogId: CATALOG,
    components: [{ id: 'root', component: 'LPText_Default', role: 'body', text: { path: '/data/city' } }], dataModel: { data: { city: 'Kyoto' } } } }];
  const merged = (await create('<checkbox bind="/data/agree" label="Agree"/>', {}, { widgetMessages: widget })).dataModel;
  assert.deepEqual(merged.data, { agree: false, city: 'Kyoto' });
  await assert.rejects(create('<checkbox bind="/data/city" label="City"/>', {}, { widgetMessages: widget }),
    (error) => error instanceof AnswerCompileError && /would replace the answer/.test(error.message));
});

test('a submit button can disable its form', async () => {
  const form = (submit, attrs = 'action="book_trip"') => controls(`<form ${attrs}>\n${FORM_FIELDS}${submit}\n</form>`);
  // LPForm disables its submit button only together with the form, so that is what happens.
  const drawn = [
    [await form('<button submit disabled>Go</button>'), true],
    [await form('<button type="submit" disabled="true">Go</button>'), true],
    [await form('<button submit disabled="false">Go</button>'), false],
    [await form('<button submit>Go</button>'), false],
    [await form('', 'action="book_trip" submitLabel="Go" disabled'), true],
  ];
  for (const [compiled, disabled] of drawn) {
    assert.deepEqual(compiled.diagnostics, []);
    assert.equal(compiled.components.get('b1').component, 'LPForm_Default');
    assert.equal(compiled.components.get('b1').disabled, disabled);
  }
  // A form's disabled flag is a literal; a path cannot disable it.
  const bound = await form('<button submit disabled="/data/showMore">Go</button>');
  // The submit button falls back, and a form whose submit button falls back falls back too.
  assert.deepEqual(bound.diagnostics.map((d) => [d.code, last(d)]), [['invalid_attribute', '(submit)'], ['invalid_attribute', '(disabled)']]);
  assert.deepEqual(new Set(kinds(bound)), new Set(['LPRichText_Default']));
  // The form draws its own submit button: a button's look is noted and ignored.
  const styled = await form('<button submit intent="danger" size="lg" fullWidth>Go</button>');
  assert.deepEqual(styled.diagnostics.map((d) => [d.code, last(d)]),
    [['ignored_attribute', '(intent)'], ['ignored_attribute', '(size)'], ['ignored_attribute', '(fullWidth)']]);
  assert.equal(styled.components.get('b1').disabled, false);
});

const OVERLAPS = [
  // One above the other: the data model can hold a string or an object at /data/contact, not both.
  ['<input bind="/data/contact" label="Contact"/>\n\n<input bind="/data/contact/name" label="Name"/>', 'LPInputField_Default', { contact: '' }],
  ['<input bind="/data/contact/name" label="Name"/>\n\n<input bind="/data/contact" label="Contact"/>', 'LPInputField_Default', { contact: { name: '' } }],
  // The same new path, declared as a boolean and then as text.
  ['<checkbox bind="/data/agree" label="Agree"/>\n\n<input bind="/data/agree" label="Why"/>', 'LPCheckbox_Default', { agree: false }],
  // Other uses of a path above or below a declared one.
  ['<input bind="/data/c/name" label="Name"/>\n\n<text visible="/data/c">Shown</text>', 'LPInputField_Default', { c: { name: '' } }],
  ['<input bind="/data/c" label="C"/>\n\n<button toggle="/data/c/open">Open</button>', 'LPInputField_Default', { c: '' }],
  ['<input bind="/data/c/name" label="Name"/>\n\n<chart data="/data/c" title="Chart"/>', 'LPInputField_Default', { c: { name: '' } }],
];
test('overlapping bound paths keep the first and fall back on the later', async () => {
  for (const [text, kept, data] of OVERLAPS) {
    const compiled = await controls(text);
    assert.deepEqual(kinds(compiled), [kept, 'LPRichText_Default'], text);
    assert.deepEqual(codes(compiled), ['conflicting_path'], text);
    assert.ok(compiled.diagnostics[0].message.startsWith('line 3, column 1:'), text);
    assert.deepEqual(compiled.data.data, data, text);
    assert.ok(!dump(compiled.diagnostics).includes('contact') && !dump(compiled.diagnostics).includes('/data/'), text);
  }
});

test('a bind through a value in data that is not an object conflicts', async () => {
  for (const text of ['<input bind="/data/code/x" label="X"/>', '<checkbox bind="/data/count/on" label="X"/>',
    '<input bind="/data/cities/name" label="X"/>', '<input bind="/data/cities/9/x" label="X"/>']) {
    const compiled = await controls(`Before.\n\n${text}\n\nAfter.`);
    assert.deepEqual(codes(compiled), ['conflicting_path'], text);
    assert.deepEqual(whole(compiled), ['Before.', 'X', 'After.'], text);
    assert.deepEqual(compiled.data, {}, text);
  }
});

test('paths in data and shared binds do not conflict', async () => {
  // Two controls on one new path of the same kind share it; a path below an object in data
  // is new, and one already in data has one shape by construction.
  const compiled = await controls('<checkbox bind="/data/a" label="A"/>\n\n<checkbox bind="/data/a" label="B"/>\n\n'
    + '<input bind="/data/trip/name" label="C"/>\n\n<input bind="/data/trip/extra" label="D"/>\n\n<input bind="/data/cities/0/note" label="E"/>');
  assert.deepEqual(compiled.diagnostics, []);
  assert.equal(compiled.data.data.a, false);
  assert.equal(compiled.data.data.trip.extra, '');
  assert.deepEqual(compiled.data.data.cities[0], { value: 'tokyo', label: 'Tokyo', note: '' });
});

test('a tag that draws nothing puts nothing of data in the model', async () => {
  const compiled = await controls('<box visible="/data/showMore">\n</box>\n\n<row visible="/data/todo/passport">\n<badge label=""/>\n</row>\n\n'
    + '<list visible="/data/todo/passport">\n</list>\n\nText.');
  assert.deepEqual(compiled.diagnostics, []);
  assert.deepEqual(kinds(compiled), ['LPRichText_Default']);
  assert.deepEqual(compiled.data, {});
});

test('a submit button is visible or falls back', async () => {
  for (const [visible, drawn] of [['', true], [' visible="true"', true], [' visible="false"', false], [' visible="/data/showMore"', false]]) {
    const compiled = await controls(`<form action="book_trip">\n${FORM_FIELDS}<button submit${visible}>Go</button>\n</form>`);
    const forms = [...compiled.components.values()].filter((c) => c.component === 'LPForm_Default');
    assert.equal(forms.length > 0, drawn, visible);
    if (drawn) {
      assert.deepEqual(compiled.diagnostics, []);
      assert.equal('visible' in forms[0], false);
    } else {
      // The form cannot hide its submit button alone, so the button falls back, and with it the form.
      assert.ok(compiled.diagnostics.some((d) => d.code === 'invalid_attribute' && last(d) === '(visible)'), visible);
      assert.equal('data' in compiled.data, false);
    }
  }
});

const BROKEN_SUBMITS = [
  '<button submit visible="false">Book</button>',
  '<button submit visible="false" disabled>Book</button>',
  '<button submit visible="/data/showMore">Book</button>',
  '<button submit disabled="/data/showMore">Book</button>',
  '<button submit onClick="go()">Book</button>',
  '<button submit toggle="/data/showMore">Book</button>',
  '<button submit>Book</button>\n<button submit>Again</button>',
];
test('a submit button that falls back takes its form along whatever its submit label', async () => {
  for (const submit of BROKEN_SUBMITS) {
    const compiled = await controls(`<form action="book_trip" submitLabel="Book via form">\n${FORM_FIELDS}${submit}\n</form>`);
    // No clickable form is left, and nothing the invalid button said reached a form.
    assert.deepEqual(new Set(kinds(compiled)), new Set(['LPRichText_Default']), submit);
    assert.ok(compiled.diagnostics.some((d) => d.code === 'invalid_attribute' && last(d) === '(submit)'), submit);
    assert.deepEqual(compiled.data, {}, submit);
  }
});

test('only a valid submit button writes the forms label and state', async () => {
  const valid = await controls(`<form action="book_trip">\n${FORM_FIELDS}<button submit disabled>Book</button>\n</form>`);
  assert.equal(valid.components.get('b1').submitLabel, 'Book');
  assert.equal(valid.components.get('b1').disabled, true);
  // Without a submit button the form's own submitLabel and disabled still apply.
  const plain = await controls(`<form action="book_trip" submitLabel="Book via form">\n${FORM_FIELDS}\n</form>`);
  assert.equal(plain.components.get('b1').submitLabel, 'Book via form');
  assert.equal(plain.components.get('b1').disabled, false);
});

const RESERVE = [
  // The first control falls back on its own attribute: it reserves nothing.
  ['<input bind="/data/contact" unknownAttr="x" label="Contact"/>', true],
  // The first control sits in a form that falls back: it is not drawn, so it reserves nothing.
  ['<form action="undeclared">\n<input bind="/data/contact" name="contact" label="Contact"/>\n<button submit>Go</button>\n</form>', true],
  // The first control is drawn: the later one conflicts with it.
  ['<input bind="/data/contact" label="Contact"/>', false],
];
test('only drawn controls reserve their paths', async () => {
  for (const [first, keptAfter] of RESERVE) {
    const text = `${first}\n\n<input bind="/data/contact/name" label="Name"/>\n\nDone.`;
    const compiled = await controls(text);
    const byPath = (c) => [...c.components.values()].filter((component) => component.valuePath === '/data/contact/name');
    const later = byPath(compiled);
    assert.equal(later.length > 0, keptAfter);
    assert.equal(codes(compiled).includes('conflicting_path'), !keptAfter);
    assert.deepEqual(compiled.data.data.contact, keptAfter ? { name: '' } : '');
    // Streaming at every cut never shows the later field before the finished answer does,
    // and once both tags are complete it shows exactly what the finished answer shows.
    const second = text.indexOf('<input bind="/data/contact/name"');
    for (let cut = 0; cut <= text.length; cut += 1) {
      const partial = await controls(text.slice(0, cut), { final: false });
      const shown = byPath(partial);
      if (cut < second) assert.equal(shown.length, 0);
      else if (shown.length) {
        assert.ok(keptAfter);
        assert.deepEqual({ ...shown[0], disabled: false }, later[0]);
      }
      assert.ok(!codes(partial).includes('conflicting_path') || !keptAfter, String(cut));
    }
  }
});

test('a later control that falls back never takes a path from an earlier one', async () => {
  const compiled = await controls('<input bind="/data/contact" label="Contact"/>\n\n<input bind="/data/contact/name" bad="1" label="Name"/>\n\n'
    + '<input bind="/data/contact/name" label="Name again"/>');
  assert.deepEqual(kinds(compiled), ['LPInputField_Default', 'LPRichText_Default', 'LPRichText_Default']);
  assert.deepEqual(codes(compiled), ['invalid_attribute', 'conflicting_path']);
  assert.deepEqual(compiled.data.data, { contact: '' });
});

test('a control that falls back no longer declares its path', async () => {
  const compiled = await controls('<checkbox bind="/data/agree" bad="1" label="Agree"/>\n\n<button toggle="/data/agree">Flip</button>');
  assert.deepEqual(codes(compiled), ['invalid_attribute', 'undeclared_path']);
  assert.deepEqual(compiled.data, {});
});

const REPRO = '<input bind="/data/guest" visible="/data/ui/show" label="Guest"/>\n\n'
  + '<input bind="/data/ui" unknownAttr="x" label="UI"/>\n\n'
  + '<checkbox bind="/data/ui/show" label="Show"/>\n\n'
  + '<button set="/data/guest" value="Ada">Prefill</button>\n\nDone.';

test('a control drawn again after another falls back declares its path', async () => {
  // (b) falls back, which lets (c) declare /data/ui/show, which lets (a) be drawn: (a) must
  // then declare /data/guest for the data model and for the set button, as if (b) were text.
  const compiled = await controls(REPRO, { data: {} });
  assert.deepEqual(kinds(compiled), ['LPInputField_Default', 'LPRichText_Default', 'LPCheckbox_Default', 'LPButton_Default', 'LPRichText_Default']);
  assert.deepEqual(codes(compiled), ['invalid_attribute']);
  assert.deepEqual(compiled.components.get('b1').visible, { path: '/data/ui/show' });
  assert.deepEqual(compiled.data, { data: { ui: { show: false }, guest: '' } });
  const declaredAt = REPRO.indexOf('/>', REPRO.indexOf('<checkbox')) + 2;
  for (let cut = 0; cut <= REPRO.length; cut += 1) {
    const partial = await controls(REPRO.slice(0, cut), { final: false, data: {} });
    const settled = partial.openLast ? partial.top.slice(0, -1) : partial.top;
    if (cut < declaredAt) {
      // Until the checkbox that declares /data/ui/show has arrived, (a) reads a path no
      // one declares yet and shows its label; it is never half a component.
      assert.ok([...partial.components.values()].every((c) => c.component !== 'LPInputField_Default' || c.id !== 'b1'));
      continue;
    }
    assert.ok('data' in partial.data && partial.data.data.guest === '', String(cut));
    for (const block of settled) assert.deepEqual(subtree(partial.components, block), subtree(compiled.components, block), `${cut} ${block}`);
  }
  await assertStreamEnds(REPRO, {}, 7, 'repro');
});

// Six controls whose paths overlap, and what reads them. Each control sits on its own line, so
// replacing one with its label gives the text it falls back to, line for line.
const PROPERTY_CONTROLS = [
  ['<input bind="/data/guest" visible="/data/ui/show" label="Guest"/>', 'Guest'],
  ['<input bind="/data/ui" label="UI"/>', 'UI'],
  ['<checkbox bind="/data/ui/show" label="Show"/>', 'Show'],
  ['<input bind="/data/contact" label="Contact"/>', 'Contact'],
  ['<input bind="/data/contact/name" label="Name"/>', 'Name'],
  ['<checkbox bind="/data/contact/name" label="Name flag"/>', 'Name flag'],
];
const PROPERTY_READERS = '<button set="/data/guest" value="Ada">Prefill</button>\n\n<button toggle="/data/ui/show">Show more</button>'
  + '\n\n<text visible="/data/ui/show">Details</text>\n\n<button copy="/data/contact/name">Copy</button>';

const propertyAnswer = (invalid, asText) => [...PROPERTY_CONTROLS.map(([tag, label], index) => {
  if (!invalid.has(index)) return tag;
  return asText ? label : tag.replace('/>', ' bogus="1"/>');
}), PROPERTY_READERS].join('\n\n');

test('controls that fall back change nothing but their own text', async () => {
  for (let subset = 0; subset < 2 ** PROPERTY_CONTROLS.length; subset += 1) {
    const invalid = new Set(PROPERTY_CONTROLS.map((_, index) => index).filter((index) => (subset >> index) & 1));
    const withInvalid = await controls(propertyAnswer(invalid, false), { data: {} });
    const asText = await controls(propertyAnswer(invalid, true), { data: {} });
    assert.deepEqual(withInvalid.components, asText.components, String(subset));
    assert.deepEqual(withInvalid.data, asText.data, String(subset));
    const own = withInvalid.diagnostics.filter((d) => d.message.endsWith('(bogus)'));
    assert.equal(own.length, invalid.size);
    assert.deepEqual(withInvalid.diagnostics.filter((d) => !own.includes(d)), asText.diagnostics);
  }
});

const FORM_HEAD = `<form action="book_trip" submitLabel="Book via form">\n${FORM_FIELDS}`;
const DROPPED = [
  // The button's closing tag is missing: it is still open when the form closes.
  [`${FORM_HEAD}<button submit disabled>Book\n</form>\n\nAfter.`, ['invalid_attribute', 'misnested_tag']],
  [`${FORM_HEAD}<button type="submit">Book\n</form>\n\nAfter.`, ['invalid_attribute', 'misnested_tag']],
  // Nothing closes, the answer simply ends: no form is drawn either.
  [`${FORM_HEAD}<button submit>Book`, ['unclosed_tag', 'unclosed_tag']],
  // Cut off inside the button tag.
  [`${FORM_HEAD}<button submit disab`, ['unclosed_tag', 'truncated_tag']],
];
test('a submit button the parser drops takes its form along', async () => {
  for (const [text, expected] of DROPPED) {
    const compiled = await controls(text);
    // No form, so nothing submits; an unclosed form keeps its fields as content, as any
    // unclosed tag keeps its content, and the button's words stay as text.
    assert.ok(!kinds(compiled).some((k) => k === 'LPForm_Default' || k === 'LPButton_Default'), text);
    assert.deepEqual(codes(compiled).sort(), [...expected].sort(), text);
    if (expected.includes('misnested_tag')) {
      assert.deepEqual(new Set(kinds(compiled)), new Set(['LPRichText_Default']));
      assert.deepEqual(compiled.data, {});
    }
    // While streaming, no cut ever shows a form either.
    for (let cut = 0; cut <= text.length; cut += 1) {
      assert.ok(!kinds(await controls(text.slice(0, cut), { final: false })).includes('LPForm_Default'), `${text} ${cut}`);
    }
  }
});

test('a stray close or a closed submit button leaves a valid form alone', async () => {
  const compiled = await controls(`${FORM_HEAD}<button submit>Book</button>\n</form>`);
  assert.equal(compiled.components.get('b1').component, 'LPForm_Default');
  assert.deepEqual(compiled.diagnostics, []);
  // A submit button outside any form never reaches a form, broken or not.
  const outside = await controls(`<button submit>Book\n\n${FORM_HEAD}<button submit>Go</button>\n</form>`);
  assert.ok(kinds(outside).includes('LPForm_Default'));
});

test('the reviewers four controls compile as if the invalid one were text', async () => {
  const guest = '<input bind="/data/guest" visible="/data/ui/show" label="Guest"/>';
  const name = '<input bind="/data/guest/name" label="Name"/>';
  const show = '<checkbox bind="/data/ui/show" label="Show"/>';
  const invalid = await controls([guest, '<input bind="/data/ui" unknownAttr="x" label="UI"/>', name, show].join('\n\n'), { data: {} });
  const asText = await controls([guest, 'UI', name, show].join('\n\n'), { data: {} });
  assert.deepEqual(invalid.components, asText.components);
  assert.deepEqual(invalid.data, asText.data);
  // The earliest drawn control keeps /data/guest; the later /data/guest/name conflicts.
  assert.equal(invalid.components.get('b1').component, 'LPInputField_Default');
  assert.deepEqual(invalid.data, { data: { ui: { show: false }, guest: '' } });
});

/** A seeded generator with the few operations the property test needs. */
function seeded(seed) {
  let state = seed >>> 0;
  const random = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    random,
    choice: (list) => list[Math.floor(random() * list.length)],
    randint: (low, high) => low + Math.floor(random() * (high - low + 1)),
    shuffle(list) {
      for (let i = list.length - 1; i > 0; i -= 1) {
        const j = Math.floor(random() * (i + 1));
        [list[i], list[j]] = [list[j], list[i]];
      }
    },
  };
}

const RANDOM_PATHS = ['/data/a', '/data/a/b', '/data/c', '/data/c/d', '/data/e'];
const RANDOM_DATA = [{}, { e: true }, { c: {} }, { a: 'text' }];
// Submit buttons a random form may end with; the last three fall back on their own.
const RANDOM_SUBMITS = ['', '<button submit>Send</button>', '<button submit visible="false">Send</button>',
  '<button submit disabled="/data/e">Send</button>', '<button submit>Send'];

// A control as [kind, tag, the words it falls back to, number, path]; a control with only a
// placeholder has no words, so it leaves nothing behind when it falls back.
function randomControl(rng, number, name = '', wordless = false) {
  const label = `Field ${'ABCDEFGH'[number]}`;
  const kind = rng.choice(['input', 'checkbox']);
  const visible = rng.random() < 0.35 ? ` visible="${rng.choice(RANDOM_PATHS)}"` : '';
  const named = name ? ` name="${name}"` : '';
  const path = rng.choice(RANDOM_PATHS);
  if (wordless || (kind === 'input' && rng.random() < 0.3)) return ['control', `<input bind="${path}"${named}${visible} placeholder="${label}"/>`, '', number, path];
  return ['control', `<${kind} bind="${path}"${named}${visible} label="${label}"/>`, label, number, path];
}

// Up to six controls on overlapping paths, some visible by a path, some in forms (with or
// without a submit button, required fields covered or not), and tags reading those paths
// (half of them a path a form field binds), in a random document order.
function randomAnswer(rng) {
  const blocks = [];
  const count = rng.randint(1, 6);
  let number = 0;
  let forms = 0;
  while (number < count) {
    if (rng.random() < 0.35) {
      const size = Math.min(rng.randint(1, 2), count - number);
      const names = rng.random() < 0.7 ? ['guest', 'other'] : ['other', 'guest'];
      // Some forms have no words at all and no way to submit: they fall back leaving
      // nothing, so the tags after them take their ids.
      const wordless = rng.random() < 0.25;
      const fields = Array.from({ length: size }, (_, offset) => randomControl(rng, number + offset, names[offset], wordless));
      number += size;
      const action = rng.random() < 0.85 ? 'book' : 'undeclared';
      const label = rng.random() < 0.4 && !wordless ? ' submitLabel="Book"' : '';
      // Mostly a submit button that is drawn; sometimes none, or one that falls back.
      const submit = wordless ? '' : rng.random() < 0.6 ? RANDOM_SUBMITS[1] : rng.choice(RANDOM_SUBMITS);
      blocks.push(['form', action, label, fields, submit, forms]);
      forms += 1;
    } else {
      blocks.push(randomControl(rng, number));
      number += 1;
    }
  }
  const formPaths = blocks.filter((block) => block[0] === 'form').flatMap((block) => block[3].map((field) => field[4]));
  const readers = rng.randint(0, 3);
  for (let index = 0; index < readers; index += 1) {
    const path = formPaths.length && rng.random() < 0.5 ? rng.choice(formPaths) : rng.choice(RANDOM_PATHS);
    blocks.push(['reader', rng.choice([`<button set="${path}" value="x">Set ${index}</button>`, `<button toggle="${path}">Toggle ${index}</button>`,
      `<text visible="${path}">Shown ${index}</text>`])]);
  }
  rng.shuffle(blocks);
  if (rng.random() < 0.4) {
    // A withdrawn form right before a form that takes its ids, and later a tag reading the
    // withdrawn form's path: nothing of the withdrawn form may stay alive.
    const withdrawnField = randomControl(rng, 6, 'guest', true);
    const withdrawn = ['form', 'book', '', [withdrawnField], '', forms];
    const taker = ['form', 'book', '', [randomControl(rng, 7, 'guest')], RANDOM_SUBMITS[1], forms + 1];
    const at = rng.randint(0, blocks.length);
    blocks.splice(at, 0, withdrawn, taker);
    const path = withdrawnField[4];
    const reader = rng.choice([`<button set="${path}" value="x">Set late</button>`, `<button toggle="${path}">Toggle late</button>`,
      `<text visible="${path}">Shown late</text>`, `<button copy="${path}">Copy late</button>`]);
    blocks.splice(rng.randint(at + 2, blocks.length), 0, ['reader', reader]);
  }
  return [blocks, rng.choice(RANDOM_DATA)];
}

// Ways a control falls back on its own: an attribute it does not take, a malformed name.
const INVALID_MARKS = [' bogus="1"', ' name="1bad"'];

/** Whether a random form falls back whatever the answer's paths are: an undeclared action,
 * no way to submit, a submit button that cannot be drawn, or no valid `guest` field. */
function formFallsBackAlone(block, invalid) {
  const [, action, label, fields, submit] = block;
  const guest = fields.filter((field) => field[1].includes(' name="guest"') && !(field[3] in invalid));
  return action === 'undeclared' || (!submit && !label) || !['', RANDOM_SUBMITS[1]].includes(submit) || guest.length === 0;
}

function render(blocks, invalid, asText, invalidForms) {
  const control = (block) => {
    const [, tag, words_, number] = block;
    if (!(number in invalid)) return tag;
    return asText ? words_ : tag.replace('/>', `${invalid[number]}/>`);
  };
  const out = [];
  for (const block of blocks) {
    if (block[0] === 'reader') out.push(block[1]);
    else if (block[0] === 'control') out.push(control(block));
    else {
      const [, action, label, fields, submit, number] = block;
      if (asText && (invalidForms.has(number) || formFallsBackAlone(block, invalid))) {
        // A form that falls back leaves its fields' and its submit button's words; one
        // with none leaves nothing, and the tags after it take its ids.
        out.push([...fields.map((field) => String(field[2])), ...(submit ? ['Send'] : [])].filter(Boolean).join('\n\n'));
        continue;
      }
      const inner = [...fields.map(control), ...(submit ? [submit] : [])].join('\n\n');
      const bogus = invalidForms.has(number) ? ' bogus="1"' : '';
      out.push(`<form${bogus} action="${action}"${label}>\n\n${inner}\n\n</form>`);
    }
  }
  return out.join('\n\n');
}

const numbers = (blocks) => blocks.flatMap((block) => (block[0] === 'control' ? [block[3]] : block[0] === 'form' ? block[3].map((f) => f[3]) : []));

test('random answers compile as if their invalid controls were text', async () => {
  const rng = seeded(20261126);
  for (let example = 0; example < 2000; example += 1) {
    const [blocks, data] = randomAnswer(rng);
    const invalid = {};
    for (const number of numbers(blocks)) if (rng.random() < 0.4) invalid[number] = rng.choice(INVALID_MARKS);
    const forms = new Set(blocks.filter((block) => block[0] === 'form' && rng.random() < 0.3).map((block) => block[5]));
    const marked = render(blocks, invalid, false, forms);
    const written = render(blocks, invalid, true, forms);
    const got = await controls(marked, { data });
    const want = await controls(written, { data });
    assert.deepEqual(got.components, want.components, `${example} ${marked}`);
    assert.deepEqual(got.data, want.data, `${example} ${marked}`);
    // The stream ends where a one-shot compile of the same answer does.
    if (example % 200 === 0) await assertStreamEnds(marked, data, 13, `example ${example}`);
  }
});

const GUEST = '<input bind="/data/guest" visible="/data/ui/show" label="Guest"/>';
const GUEST_REST = ['<input bind="/data/guest/name" label="Name"/>', '<checkbox bind="/data/ui/show" label="Show"/>'];
const FALLS_ALONE = [
  // No submit button and no submitLabel.
  ['<form action="book">\n<input bind="/data/ui" name="guest" label="UI"/>\n</form>', 'UI'],
  // A submit label, but the required field is not one of its fields.
  ['<form action="book" submitLabel="Go">\n<input bind="/data/ui" name="other" label="UI"/>\n</form>', 'UI'],
  // An action the request does not declare.
  ['<form action="undeclared" submitLabel="Go">\n<input bind="/data/ui" name="guest" label="UI"/>\n</form>', 'UI'],
  // A submit button that cannot be drawn: hidden, disabled by a path, never closed.
  ['<form action="book">\n<input bind="/data/ui" name="guest" label="UI"/>\n<button submit visible="false">Go</button>\n</form>', 'UI\n\nGo'],
  ['<form action="book">\n<input bind="/data/ui" name="guest" label="UI"/>\n<button submit disabled="/data/x">Go</button>\n</form>', 'UI\n\nGo'],
  ['<form action="book">\n<input bind="/data/ui" name="guest" label="UI"/>\n<button submit>Go\n</form>', 'UI\n\nGo'],
  // Two submit buttons.
  ['<form action="book">\n<input bind="/data/ui" name="guest" label="UI"/>\n<button submit>Go</button>\n<button submit>Again</button>\n</form>', 'UI\n\nGo\n\nAgain'],
];
test('a form that falls back on its own reserves none of its fields paths', async () => {
  for (const [form, text] of FALLS_ALONE) {
    const compiled = await controls([GUEST, form, ...GUEST_REST].join('\n\n'), { data: {} });
    const asText = await controls([GUEST, text, ...GUEST_REST].join('\n\n'), { data: {} });
    assert.deepEqual(compiled.components, asText.components, form);
    assert.deepEqual(compiled.data, asText.data, form);
    assert.deepEqual(compiled.data, { data: { ui: { show: false }, guest: '' } }, form);
  }
});

test('a form inside a form falls back and reserves nothing', async () => {
  const inner = '<form action="book">\n<input bind="/data/ui" name="guest" label="UI"/>\n<button submit>Go</button>\n</form>';
  const outer = `<form action="book">\n<input bind="/data/z" name="guest" label="Z"/>\n${inner}\n<button submit>Send</button>\n</form>`;
  const compiled = await controls([GUEST, outer, ...GUEST_REST].join('\n\n'), { data: {} });
  assert.equal(compiled.components.get('b1').component, 'LPInputField_Default');
  assert.ok('ui' in compiled.data.data);
  assert.equal(compiled.data.data.guest, '');
});

const WITHDRAWN = '<form action="book">\n<input name="unrelated" bind="/data/old" placeholder="Old"/>\n</form>\n\n'
  + '<form action="book">\n<input name="guest" bind="/data/guest" label="Guest"/>\n<button submit>Book</button>\n</form>\n\n'
  + '<button set="/data/old" value="Ada">Prefill</button>';
test('a withdrawn form leaves nothing behind even when its ids are reused', async () => {
  // Form 1 misses its required field and has no words, so it leaves nothing: form 2 takes
  // its ids. Its control must not look drawn, and /data/old must not be declared.
  const compiled = await controls(WITHDRAWN, { data: {} });
  const without = await controls(WITHDRAWN.split('\n\n').slice(1).join('\n\n'), { data: {} });
  assert.deepEqual(compiled.components, without.components);
  assert.deepEqual(compiled.data, without.data);
  assert.deepEqual(compiled.data, { data: { guest: '' } });
  assert.equal(compiled.components.get('b1').component, 'LPForm_Default');
  assert.equal(compiled.components.get('b2').component, 'LPRichText_Default');
  assert.ok(codes(compiled).includes('undeclared_path'));
});

function manySelects(count, options) {
  const blocks = [];
  for (let index = 0; index < count; index += 1) {
    const choices = Array.from({ length: options }, (_, choice) => `<option value="v${index}_${choice}">Choice ${choice} of select ${index}</option>`).join('');
    blocks.push(`Text before select ${index}.`, `<select bind="/data/s${index}" label="Select ${index}">${choices}</select>`);
  }
  // One tag that falls back at the end, after every choice is stored.
  blocks.push('<select bind="/data/late" label="Late" bogus="1"><option value="x">X</option></select>');
  return blocks.join('\n\n');
}

test('a checkpoint copies nothing the answer already holds', async (t) => {
  // Every tag takes a checkpoint, so one that copied the stored choices (or any other table that
  // grows with the answer) would make compiling quadratic. Copies are counted instead of timed.
  let copied = 0;
  const real = globalThis.structuredClone;
  t.mock.method(globalThis, 'structuredClone', (value, ...rest) => {
    copied += JSON.stringify(value).length;
    return real(value, ...rest);
  });
  const compiled = await controls(manySelects(120, 20), { data: {} });
  const stored = JSON.stringify(compiled.data.answer.options).length;
  assert.equal(Object.keys(compiled.data.answer.options).length, 120);
  assert.ok(stored > 100_000);
  assert.deepEqual(codes(compiled), ['invalid_attribute']);
  // What is copied is the data the answer's controls start with, once, never the choices.
  assert.ok(copied > 0 && copied < 2_000, String(copied));
});

test('a checkbox may strike its label through once checked', async () => {
  const compiled = await controls('<checkbox bind="/data/a" lineThrough>Pack</checkbox>\n\n'
    + '<checkbox bind="/data/b" lineThrough="false">Ship</checkbox>\n\n<checkbox bind="/data/c">Pay</checkbox>');
  assert.deepEqual(compiled.top.map((b) => compiled.components.get(b).lineThrough), [true, false, undefined]);
  assert.deepEqual(compiled.diagnostics, []);
});

const MARKS = '[{"value": 0, "label": "None"}, {"value": 4}, {"value": 8, "label": "All"}]';
test('slider marks come from the tag or from data', async () => {
  const written = await controls(`<slider bind="/data/n" label="Guests" min="0" max="8" marks='${MARKS}'/>`);
  assert.deepEqual(written.diagnostics, []);
  assert.deepEqual(written.components.get('b1').marks, JSON.parse(MARKS));
  const data = { stops: JSON.parse(MARKS), n: 4 };
  const tag = '<slider bind="/data/n" label="Guests" min="0" max="8" marks="/data/stops"/>';
  const fromData = await compilePartial(tag, { final: true, format: 'lp-mdx', data, scripts: noScripts, typesetter: noMath });
  assert.deepEqual(fromData.diagnostics, []);
  assert.deepEqual(fromData.components.get('b1').marks, JSON.parse(MARKS));
  const surface = (await compileAnswer(tag, { surfaceId: 'ans', catalogId: CATALOG, format: 'lp-mdx', data, scripts: noScripts, typesetter: noMath })).messages[0].createSurface;
  assert.deepEqual(surface.components[1].marks, JSON.parse(MARKS));
});

const BAD_MARKS = ['marks', "marks='not json'", 'marks=\'{"value": 1}\'', "marks='[1, 2]'", 'marks=\'[{"value": "1"}]\'',
  'marks=\'[{"value": true}]\'', 'marks=\'[{"value": 1, "color": "red"}]\'', 'marks=\'[{"value": 1, "label": ""}]\'',
  'marks=\'[{"value": 99}]\'', 'marks=\'[{"value": 1}, {"value": 1}]\'',
  `marks='${JSON.stringify(Array.from({ length: 21 }, (_, n) => ({ value: n % 9 })))}'`, 'marks="/data/missing"', 'marks="/data/label"'];
test('slider marks that do not fit make the slider its text', async () => {
  for (const marks of BAD_MARKS) {
    const compiled = await compilePartial(`<slider bind="/data/n" label="Guests" min="0" max="8" ${marks}/>`,
      { final: true, format: 'lp-mdx', data: { n: 4, label: 'x' }, scripts: noScripts, typesetter: noMath });
    assert.deepEqual(kinds(compiled), ['LPRichText_Default'], marks);
    assert.ok(['invalid_attribute', 'undeclared_path'].includes(compiled.diagnostics[0].code), marks);
    assert.ok(compiled.diagnostics[0].message.endsWith('(marks)'), marks);
  }
});
