// The `<download>` tag (ported from generation/tests/test_answer_download.py; filename and shape helpers
// are covered by download.test.mjs, the guide by the guide group).
import assert from 'node:assert/strict';
import test from 'node:test';

import { compileLpmdx, DOWNLOAD } from '../dist/mdx.js';
import { noMath, noScripts } from './helpers.mjs';

const NFC_E = '\u00e9';
const NFD_E = 'e\u0301';
const DATA = {
  points: [{ x: 1, y: -2.5, label: 'A' }, { x: 2, y: 0, label: 'B' }],
  table: [['city', 'temp'], ['Kyoto', 12.5], ['Oslo', null]],
  nested: [{ x: { deep: 1 } }],
  cells: [['a'], [[1, 2]]],
  mixed: [{ x: 1 }, [1]],
  scalar: 3,
  report: { rows: [['a'], ['b']], secret: [['s']] },
  empty: [],
};
const EXPORTS = ['/data/points', '/data/table', '/data/nested', '/data/cells', '/data/mixed', '/data/scalar', '/data/report/rows', '/data/empty'];
const compile = (text, { data = DATA, exports = EXPORTS, final = true } = {}) =>
  compileLpmdx(text, { final, scripts: noScripts, typesetter: noMath, data, exports });
const downloads = (compiled) => [...compiled.components.values()].filter((c) => c.component === DOWNLOAD);
const codes = (compiled) => compiled.diagnostics.map((d) => [d.code, d.message.split(' ').at(-1)]);

test('a download of an exported list of objects becomes its component', async () => {
  const compiled = await compile('Here are the points.\n\n<download data="/data/points" format="csv" filename="scatter.csv" label="Download CSV" columns="x, y,label"/>');
  assert.deepEqual(compiled.diagnostics, []);
  assert.deepEqual(downloads(compiled), [{
    id: 'b2', component: DOWNLOAD, data: { path: '/data/points' }, format: 'csv', filename: 'scatter.csv', label: 'Download CSV', columns: ['x', 'y', 'label'],
  }]);
  assert.deepEqual(compiled.data.data, { points: DATA.points });
});

test('a 2-D JSON download takes its label from its words and forces the extension', async () => {
  const compiled = await compile('<download data="/data/table" format="json" filename="../temps.csv">Save the table</download>');
  assert.deepEqual(compiled.diagnostics, []);
  const [download] = downloads(compiled);
  assert.deepEqual([download.format, download.filename, download.label], ['json', 'temps.json', 'Save the table']);
  assert.equal('columns' in download, false);
});

test('defaults are csv, a safe name and a plain label', async () => {
  const [download] = downloads(await compile('<download data="/data/report/rows"/>'));
  assert.deepEqual([download.format, download.filename, download.label], ['csv', 'download.csv', 'Download CSV']);
  const [empty] = downloads(await compile('<download data="/data/empty" format="json"/>'));
  assert.equal(empty.label, 'Download JSON');
});

for (const [text, code, attr] of [
  ['<download data="/data/report/secret" label="Save"/>', 'export_not_allowed', 'data'],
  ['<download data="/data/report" label="Save"/>', 'export_not_allowed', 'data'],
  ['<download data="/data/pointsX" label="Save"/>', 'export_not_allowed', 'data'],
  ['<download data="/report/rows" label="Save"/>', 'invalid_path', 'data'],
  ['<download label="Save"/>', 'invalid_attribute', 'data'],
  ['<download data="/data/points" label="Save"/>', 'invalid_download_data', 'columns'],
  ['<download data="/data/nested" columns="x" label="Save"/>', 'invalid_download_data', 'data'],
  ['<download data="/data/cells" label="Save"/>', 'invalid_download_data', 'data'],
  ['<download data="/data/mixed" columns="x" label="Save"/>', 'invalid_download_data', 'data'],
  ['<download data="/data/scalar" label="Save"/>', 'invalid_download_data', 'data'],
  ['<download data="/data/table" columns="city" label="Save"/>', 'invalid_attribute', 'columns'],
  ['<download data="/data/points" columns="x,,y" label="Save"/>', 'invalid_attribute', 'columns'],
  ['<download data="/data/points" columns="x,x" label="Save"/>', 'invalid_attribute', 'columns'],
  ['<download data="/data/points" format="xlsx" columns="x" label="Save"/>', 'invalid_attribute', 'format'],
  [`<download data="/data/points" columns="x" label="${'L'.repeat(81)}"/>`, 'too_large', 'label'],
]) {
  test(`a download that cannot be saved falls back to its text: ${code} ${attr} ${text.slice(0, 40)}`, async () => {
    const compiled = await compile(`Before.\n\n${text}\n\nAfter.`);
    assert.ok(codes(compiled).some(([c, a]) => c === code && a === `(${attr})`), JSON.stringify(codes(compiled)));
    assert.deepEqual(downloads(compiled), []);
    for (const value of ['Kyoto', 'secret', 'deep', '-2.5']) assert.equal(JSON.stringify(compiled.diagnostics).includes(value), false);
  });
}

test('without exports every download is text', async () => {
  const compiled = await compile('<download data="/data/points" columns="x" label="Get the points"/>', { exports: [] });
  assert.deepEqual(codes(compiled), [['export_not_allowed', '(data)']]);
  assert.equal('data' in compiled.data, false);
});

test('a download is sent while streaming once its tag is complete', async () => {
  const text = 'Intro.\n\n<download data="/data/points" columns="x,y" label="CSV"/>\n\nMore';
  assert.deepEqual(downloads(await compile(text.slice(0, 30), { final: false })), []);
  assert.equal(downloads(await compile(text, { final: false })).length, 1);
});

for (const [rows, columns, code, attr] of [
  [[{ count: 2, [NFC_E]: 'a', [NFD_E]: 'b' }], 'count', 'invalid_download_data', 'unicode-keys'],
  [[{ count: 2 }, { [NFD_E]: 1, [NFC_E]: 2 }], 'count', 'invalid_download_data', 'unicode-keys'],
  [[{ [NFD_E]: 1 }], NFC_E, 'invalid_download_data', 'unicode-column'],
  [[{ [NFC_E]: 1 }], `${NFC_E},${NFD_E}`, 'invalid_attribute', 'columns'],
]) {
  test(`names in two Unicode forms are refused: ${attr}`, async () => {
    const compiled = await compile(`<download data="/data/rows" format="json" columns="${columns}" label="Save"/>`, { data: { rows }, exports: ['/data/rows'] });
    assert.deepEqual(downloads(compiled), []);
    assert.deepEqual(codes(compiled), [[code, `(${attr})`]]);
    assert.equal('data' in compiled.data, false);
  });
}

test('names in one Unicode form are saved as written', async () => {
  const data = { rows: [{ [NFD_E]: 'ok', n: 1, 'caf\u00e8': 'other' }] };
  const compiled = await compile(`<download data="/data/rows" columns="${NFD_E},n" label="Save"/>`, { data, exports: ['/data/rows'] });
  assert.deepEqual(compiled.diagnostics, []);
  assert.deepEqual(downloads(compiled)[0].columns, [NFD_E, 'n']);
});

for (const [rows, columns] of [
  [[['a'], ['\ufeffx']], null], [[['\ufeffa'], ['x']], null], [[{ a: '\ufeffx' }], 'a'], [[{ a: 1, '\ufeffb': 2 }], 'a'], [[{ '\ufeffa': 1 }], '\ufeffa'],
]) {
  test(`text that starts with a byte order mark is refused: ${JSON.stringify(rows)}`, async () => {
    const attribute = columns ? ` columns="${columns}"` : '';
    const compiled = await compile(`<download data="/data/rows"${attribute} label="Save"/>`, { data: { rows }, exports: ['/data/rows'] });
    assert.deepEqual(downloads(compiled), []);
    assert.deepEqual(codes(compiled), [['invalid_download_data', '(leading-bom)']]);
    assert.equal(JSON.stringify(compiled.diagnostics).includes('\ufeff'), false);
  });
}

test('a byte order mark inside text is saved', async () => {
  const rows = [{ 'a\ufeffb': 'x\ufeffy' }];
  const compiled = await compile('<download data="/data/rows" columns="a\ufeffb" label="Save"/>', { data: { rows }, exports: ['/data/rows'] });
  assert.deepEqual(compiled.diagnostics, []);
  assert.equal(downloads(compiled).length, 1);
});

for (const [columns, code, attr] of [[`${NFC_E},${NFD_E}`, 'invalid_attribute', 'columns'], ['\ufeffa', 'invalid_download_data', 'leading-bom']]) {
  test(`an empty list has its columns checked too: ${attr}`, async () => {
    const compiled = await compile(`<download data="/data/rows" columns="${columns}" label="Save"/>`, { data: { rows: [] }, exports: ['/data/rows'] });
    assert.deepEqual(codes(compiled), [[code, `(${attr})`]]);
  });
}
