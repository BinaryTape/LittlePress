// Ported from generation/tests/test_answer_lpmdx.py: table sections, footer rows, row spans and the rules for
// empty rows. The shared renderer fixture and the artifact contract tests are not ported.
import assert from 'node:assert/strict';
import test from 'node:test';

import { compilePartial } from '../dist/streaming.js';
import { CONTROL_ACTIONS, CONTROL_DATA, noMath, noScripts, words } from './helpers.mjs';

const controls = (text) =>
  compilePartial(text, { final: true, format: 'lp-mdx', actions: CONTROL_ACTIONS, data: CONTROL_DATA, scripts: noScripts, typesetter: noMath });
const codes = (compiled) => compiled.diagnostics.map((d) => d.code);
const cells = (rows) => rows.map((row) => row.map((cell) => [
  cell.content.map((span) => span.text).join(''), cell.colSpan ?? 1, cell.rowSpan ?? 1]));
const table = (compiled) => compiled.components.get('b1');

const SECTIONED = `<table>
<table-row header><table-cell>Store</table-cell><table-cell>Item</table-cell><table-cell>Q1</table-cell></table-row>
<table-section label="East">
<table-row><table-cell rowSpan="2">Shanghai</table-cell><table-cell>Tea</table-cell><table-cell>1,200</table-cell></table-row>
<table-row><table-cell>Cake</table-cell><table-cell>860</table-cell></table-row>
</table-section>
<table-section label=" South ">
<table-row><table-cell>Canton</table-cell><table-cell>Tea</table-cell></table-row>
</table-section>
<table-row footer><table-cell colSpan="2">Total</table-cell><table-cell>3,040</table-cell></table-row>
</table>`;

test('table sections head their rows and footer rows come last', async () => {
  const compiled = await controls(SECTIONED);
  assert.deepEqual(compiled.diagnostics, []);
  assert.equal(table(compiled).component, 'LPTable_Default');
  assert.deepEqual(cells(table(compiled).header), [[['Store', 1, 1], ['Item', 1, 1], ['Q1', 1, 1]]]);
  assert.deepEqual(cells(table(compiled).rows), [
    [['East', 3, 1]],
    [['Shanghai', 1, 2], ['Tea', 1, 1], ['1,200', 1, 1]],
    [['Cake', 1, 1], ['860', 1, 1]],
    [['South', 3, 1]],
    [['Canton', 1, 1], ['Tea', 1, 1], ['', 1, 1]],
    [['Total', 2, 1], ['3,040', 1, 1]],
  ]);
  assert.deepEqual(table(compiled).sectionRows, [0, 3]);
  assert.equal(table(compiled).footerRows, 1);
});

test('section and row flags put rows in the header or the footer wherever written', async () => {
  const compiled = await controls(`<table>
<table-section footer><table-row><table-cell>Sum</table-cell><table-cell>3</table-cell></table-row></table-section>
<table-row><table-cell>a</table-cell><table-cell>1</table-cell></table-row>
<table-section><table-row><table-cell>b</table-cell><table-cell>2</table-cell></table-row></table-section>
<table-section header><table-row><table-cell>Name</table-cell><table-cell>N</table-cell></table-row></table-section>
</table>`);
  assert.deepEqual(compiled.diagnostics, []);
  assert.deepEqual(cells(table(compiled).header), [[['Name', 1, 1], ['N', 1, 1]]]);
  assert.deepEqual(cells(table(compiled).rows), [[['a', 1, 1], ['1', 1, 1]], [['b', 1, 1], ['2', 1, 1]], [['Sum', 1, 1], ['3', 1, 1]]]);
  assert.ok(!('sectionRows' in table(compiled)) && table(compiled).footerRows === 1);
});

test('row spans take their columns in the header and the body', async () => {
  const compiled = await controls(`<table>
<table-row header><table-cell rowSpan="2">Time</table-cell><table-cell colSpan="2" align="center">Week</table-cell></table-row>
<table-row header><table-cell>Mon</table-cell><table-cell>Tue</table-cell></table-row>
<table-row><table-cell>09:00</table-cell><table-cell rowSpan="2">Stand-up</table-cell><table-cell>Design</table-cell></table-row>
<table-row><table-cell>10:00</table-cell><table-cell>Review</table-cell></table-row>
<table-row><table-cell>11:00</table-cell></table-row>
</table>`);
  assert.deepEqual(compiled.diagnostics, []);
  assert.equal(table(compiled).columns.length, 3);
  assert.deepEqual(cells(table(compiled).header), [[['Time', 1, 2], ['Week', 2, 1]], [['Mon', 1, 1], ['Tue', 1, 1]]]);
  assert.equal(table(compiled).header[0][1].align, 'center');
  assert.deepEqual(cells(table(compiled).rows), [
    [['09:00', 1, 1], ['Stand-up', 1, 2], ['Design', 1, 1]], [['10:00', 1, 1], ['Review', 1, 1]], [['11:00', 1, 1], ['', 1, 1], ['', 1, 1]]]);
  const edge = await controls('<table>\n<table-row><table-cell>a</table-cell><table-cell>b</table-cell><table-cell rowSpan="2">c</table-cell></table-row>\n'
    + '<table-row><table-cell>d</table-cell></table-row>\n</table>');
  assert.deepEqual(edge.diagnostics, []);
  assert.deepEqual(cells(table(edge).rows), [[['a', 1, 1], ['b', 1, 1], ['c', 1, 2]], [['d', 1, 1], ['', 1, 1]]]);
});

const row = (...texts) => `<table-row>${texts.map((t) => `<table-cell>${t}</table-cell>`).join('')}</table-row>`;
const FALLBACKS = [
  ['<table-row><table-cell rowSpan="2">a</table-cell><table-cell>b</table-cell></table-row>', 'invalid_table_span', 'rowSpan'],
  ['<table-section label="X"><table-row><table-cell rowSpan="2">a</table-cell></table-row></table-section>'
    + '<table-section label="Y"><table-row><table-cell>b</table-cell></table-row></table-section>', 'invalid_table_span', 'rowSpan'],
  ['<table-row header><table-cell rowSpan="2">h</table-cell></table-row><table-row><table-cell>a</table-cell></table-row>', 'invalid_table_span', 'rowSpan'],
  ['<table-row><table-cell rowSpan="2">a</table-cell></table-row><table-row footer><table-cell>t</table-cell></table-row>', 'invalid_table_span', 'rowSpan'],
  ['<table-row><table-cell>a</table-cell><table-cell rowSpan="2">b</table-cell></table-row><table-row><table-cell colSpan="2">c</table-cell></table-row>',
    'invalid_table_span', 'colSpan'],
  ['<table-row><table-cell rowSpan="17">a</table-cell></table-row>', 'invalid_attribute', 'rowSpan'],
  ['<table-row><table-cell rowSpan="0">a</table-cell></table-row>', 'invalid_attribute', 'rowSpan'],
  ['<table-row><table-cell colSpan="17">a</table-cell></table-row>', 'invalid_attribute', 'colSpan'],
  [row('a') + '<table-row footer><table-cell>t</table-cell></table-row>'.repeat(5), 'too_large', ''],
  ['<table-row><table-cell rowSpan="2">a</table-cell><table-cell>b</table-cell></table-row><table-row>' + '<table-cell>y</table-cell>'.repeat(16) + '</table-row>',
    'too_large', ''],
  ['<table-section label="X">' + row('a') + '</table-section>' + row('b'), 'misplaced_tag', 'table-row'],
  ['<table-section label="X">' + row('a') + '</table-section><table-section>' + row('b') + '</table-section>', 'misplaced_tag', 'table-section'],
  ['<table-section label="X"><table-row header><table-cell>a</table-cell></table-row></table-section>', 'misplaced_tag', 'table-row'],
  ['<table-section><table-section>' + row('a') + '</table-section></table-section>', 'misplaced_tag', 'table-section'],
  ['<table-row footer><table-cell>t</table-cell></table-row>', 'misplaced_tag', 'table-row'],
  ['<table-section label="X"></table-section>', 'misplaced_tag', 'table-row'],
  ['<table-section label="X" header>' + row('a') + '</table-section>', 'invalid_attribute', 'label'],
  ['<table-section label=" ">' + row('a') + '</table-section>', 'invalid_attribute', 'label'],
  ['<table-section header footer>' + row('a') + '</table-section>', 'invalid_attribute', 'footer'],
  ['<table-row header footer><table-cell>a</table-cell></table-row>', 'invalid_attribute', 'footer'],
  ['<table-section label="X" visible="false">' + row('a') + '</table-section>', 'invalid_attribute', 'visible'],
];

test('a table that cannot be drawn falls back to its text', async () => {
  for (const [text, code, detail] of FALLBACKS) {
    const compiled = await controls(`Before.\n\n<table>\n${text}\n</table>\n\nAfter.`);
    assert.deepEqual(codes(compiled), [code], text);
    assert.ok(compiled.diagnostics[0].message.endsWith(detail ? `(${detail})` : 'instead'), text);
    assert.deepEqual(new Set([...compiled.components.values()].map((c) => c.component)), new Set(['LPRichText_Default']), text);
    assert.equal(words(compiled, compiled.top[0]), 'Before.');
    assert.equal(words(compiled, compiled.top.at(-1)), 'After.');
  }
});

test('section parts outside a table are misplaced', async () => {
  const compiled = await controls('<table-section label="X">' + row('a') + '</table-section>');
  assert.deepEqual(codes(compiled), ['misplaced_tag']);
  assert.deepEqual(compiled.top.map((block) => words(compiled, block)), ['a']);
});

test('a row divider is accepted but not drawn', async () => {
  const compiled = await controls('<table>\n<table-section label="X" rowDivider>' + row('a') + '</table-section>\n</table>');
  assert.deepEqual(codes(compiled), ['ignored_attribute']);
  assert.deepEqual(table(compiled).sectionRows, [0]);
});

test('a row the cells above fill completely is kept empty so their span ends where written', async () => {
  const compiled = await controls(`<table>
<table-row header><table-cell>Day</table-cell><table-cell>Hours</table-cell></table-row>
<table-row><table-cell rowSpan="2" colSpan="2">Closed for the holiday</table-cell></table-row>
<table-row></table-row>
<table-row><table-cell>Mon</table-cell><table-cell>9-5</table-cell></table-row>
</table>`);
  assert.deepEqual(compiled.diagnostics, []);
  assert.equal(table(compiled).columns.length, 2);
  assert.deepEqual(cells(table(compiled).rows), [[['Closed for the holiday', 2, 2]], [], [['Mon', 1, 1], ['9-5', 1, 1]]]);
});

test('an empty row a span covers in part is filled and one no span reaches is dropped', async () => {
  const compiled = await controls(`<table>
<table-row></table-row>
<table-row><table-cell rowSpan="2">a</table-cell><table-cell>b</table-cell></table-row>
<table-row></table-row>
<table-row><table-cell>c</table-cell><table-cell>d</table-cell></table-row>
<table-row></table-row>
</table>`);
  assert.deepEqual(compiled.diagnostics, []);
  assert.deepEqual(cells(table(compiled).rows), [[['a', 1, 2], ['b', 1, 1]], [['', 1, 1]], [['c', 1, 1], ['d', 1, 1]]]);
});

test('covered empty rows count in the header, sections and footer too', async () => {
  const head = '<table-row header><table-cell rowSpan="2">Time</table-cell><table-cell rowSpan="2">Room</table-cell></table-row>\n<table-row header></table-row>\n';
  const body = `<table-section label="Monday">
<table-row><table-cell colSpan="2" rowSpan="2">Off-site</table-cell></table-row>
<table-row></table-row>
</table-section>
<table-section footer>
<table-row><table-cell rowSpan="2" colSpan="2">See you</table-cell></table-row>
<table-row></table-row>
</table-section>
`;
  assert.deepEqual(codes(await controls(`<table>\n${head}${body}${row('x')}\n</table>`)), ['misplaced_tag']);
  const compiled = await controls(`<table>\n${head}${body}</table>`);
  assert.deepEqual(compiled.diagnostics, []);
  assert.equal(table(compiled).columns.length, 2);
  assert.deepEqual(cells(table(compiled).header), [[['Time', 1, 2], ['Room', 1, 2]], []]);
  assert.deepEqual(cells(table(compiled).rows), [[['Monday', 2, 1]], [['Off-site', 2, 2]], [], [['See you', 2, 2]], []]);
  assert.deepEqual(table(compiled).sectionRows, [0]);
  assert.equal(table(compiled).footerRows, 2);
});

test('a span still cannot run past its group through empty rows', async () => {
  const compiled = await controls(`<table>
<table-section label="A"><table-row><table-cell rowSpan="3">a</table-cell></table-row><table-row></table-row></table-section>
<table-section label="B">${row('b')}</table-section>
</table>`);
  assert.deepEqual(codes(compiled), ['invalid_table_span']);
});

test('header and footer spans written after a labelled section move to the edges', async () => {
  const compiled = await controls(`<table>
<table-section label="一月">
<table-row><table-cell>收入</table-cell><table-cell>¥12,000</table-cell></table-row>
</table-section>
<table-section label="二月">
<table-row><table-cell>收入</table-cell><table-cell>¥9,800</table-cell></table-row>
</table-section>
<table-row header><table-cell rowSpan="2" colSpan="2" align="center">家庭账本</table-cell></table-row>
<table-row header></table-row>
<table-row footer><table-cell rowSpan="2" colSpan="2">两个月合计 ¥21,800</table-cell></table-row>
<table-row footer></table-row>
</table>`);
  assert.deepEqual(compiled.diagnostics, []);
  assert.deepEqual(cells(table(compiled).header), [[['家庭账本', 2, 2]], []]);
  assert.deepEqual(cells(table(compiled).rows), [
    [['一月', 2, 1]], [['收入', 1, 1], ['¥12,000', 1, 1]], [['二月', 2, 1]], [['收入', 1, 1], ['¥9,800', 1, 1]], [['两个月合计 ¥21,800', 2, 2]], []]);
  assert.deepEqual(table(compiled).sectionRows, [0, 2]);
  assert.equal(table(compiled).footerRows, 2);
});

test('header and footer rows are free of the section rule wherever written', async () => {
  const edges = '<table-row header><table-cell rowSpan="2" colSpan="2">H</table-cell></table-row><table-row header></table-row>'
    + '<table-row footer><table-cell>T</table-cell><table-cell>1</table-cell></table-row>';
  const body = '<table-section label="S">' + row('a', 'b') + '</table-section>';
  for (const written of [edges + body, body + edges]) {
    const compiled = await controls(`<table>\n${written}\n</table>`);
    assert.deepEqual(compiled.diagnostics, []);
    assert.deepEqual(cells(table(compiled).header), [[['H', 2, 2]], []]);
    assert.deepEqual(cells(table(compiled).rows).at(-1), [['T', 1, 1], ['1', 1, 1]]);
    assert.equal(table(compiled).footerRows, 1);
  }
});

test('after a labelled section an empty body row is dropped and a written one is misplaced', async () => {
  const body = '<table-section label="S">' + row('a') + '</table-section>';
  assert.deepEqual((await controls(`<table>\n${body}<table-row></table-row>\n</table>`)).diagnostics, []);
  assert.deepEqual(codes(await controls(`<table>\n${body}${row('b')}\n</table>`)), ['misplaced_tag']);
});
