// Unit tests for the LP-MDX compiler (src/mdx.ts). Ported from generation/tests/test_answer_lpmdx.py where
// the Python test calls mdx helpers directly; whole-answer behaviour is covered by the parity corpus.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { wasmCore } from '../dist/_core.js';
import { CHART_DATA_SHAPES, compileLpmdx, dataWrites, iconNames } from '../dist/mdx.js';
import { imageReference, linkReference } from '../dist/host_values.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const noScripts = { check: async () => ({ status: 'unavailable', code: 'test' }) };
const noMath = { typeset: async () => ({ status: 'unavailable', code: 'test' }) };
test('openTail transforms only unfinished text', async () => {
  for (const [final, expected] of [[false, 'tail: growing'], [true, 'growing']]) {
    const compiled = await compileLpmdx('growing', { final, openTail: text => 'tail: ' + text });
    assert.deepEqual(compiled.components.get('b1').content, [{ text: expected }]);
  }
});

const compile = (text, options = {}) => compileLpmdx(text, { final: true, scripts: noScripts, typesetter: noMath, ...options });
// The scanner is reached through the core directly: nothing outside these tests reads tags.
const scanTags = (text) => JSON.parse(wasmCore().scanTags(text, true)).items.filter((item) => item.type !== 'text');
const parseTag = (text, start) => JSON.parse(wasmCore().parseTag(text, start));

test('scan reads attributes and parseTag tells partial from invalid tags', () => {
  const tags = scanTags('<card a="1" b c=\'2\'>');
  assert.deepEqual(tags.map((tag) => [tag.kind, { ...tag.attrs }]), [['open', { a: '1', b: true, c: '2' }]]);
  assert.equal(parseTag('<card pad', 0)[0], 'partial');
  assert.equal(parseTag('<a@b.com>', 0)[0], 'invalid');
});

test('scan skips code fences, inline code and escapes', () => {
  const tags = scanTags('`<card>` \\<card>\n\n~~~\n<card>\n~~~\n<row/>');
  assert.deepEqual(tags.map((tag) => [tag.kind, tag.name]), [['self', 'row']]);
});

test('a tag value is limited in code points, not UTF-16 units', () => {
  // 3000 astral characters are 6000 UTF-16 units but within the 4000-code-point tag limit.
  const [status, tag] = parseTag(`<card title="${'😀'.repeat(3000)}">`, 0);
  assert.equal(status, 'ok');
  assert.equal(tag.attrs.title.length, 6000);
  assert.equal(parseTag(`<card title="${'a'.repeat(4001)}">`, 0)[0], 'invalid');
});

test('image and link references accept Host-handled schemes and reject executable or malformed URLs', () => {
  assert.equal(imageReference('https://cdn.example.com/a.png'), 'https://cdn.example.com/a.png');
  assert.equal(imageReference('HTTPS://cdn.example.com/a.png'), 'https://cdn.example.com/a.png');
  assert.equal(imageReference('http://cdn.example.com/a.png'), 'http://cdn.example.com/a.png');
  assert.equal(imageReference('data:image/png;base64,iVBORw0KGgo='), 'data:image/png;base64,iVBORw0KGgo=');
  assert.equal(imageReference(' https://cdn.example.com/a.png'), null);
  assert.equal(imageReference('https://user@cdn.example.com/a.png'), null);
  assert.equal(imageReference('https://@cdn.example.com/a.png'), null);
  assert.equal(imageReference('https:///a.png'), null);
  assert.equal(imageReference('https://[::1/a.png'), null);
  assert.equal(imageReference('https://[::1]/a.png'), 'https://[::1]/a.png');
  assert.equal(linkReference('tel:+15551234'), 'tel:+15551234');
  assert.equal(linkReference('javascript:alert(1)'), null);
  assert.equal(linkReference('vbscript:msgbox(1)'), null);
});

test('declaredPaths declares control paths and flags conflicting binds', () => {
  const source = '<checkbox bind="/data/a/b"/>\n<input bind="/data/a"/>\n<input bind="/data/x"/>\n<checkbox bind="/data/x"/>';
  const [declared, conflicts] = JSON.parse(wasmCore().declaredPaths(source, JSON.stringify({ x: 'kept' })));
  assert.deepEqual(Object.entries(declared), [['/data/a/b', false]]);
  assert.equal(conflicts.length, 1);
});

test('dataWrites sends stored entries one by one and each data key whole', () => {
  assert.deepEqual(dataWrites({ answer: { images: { b1: 'https://x.y/a.png' } }, data: { 'a/b': 1 } }), [
    ['/answer/images/b1', 'https://x.y/a.png'], ['/data/a~1b', 1],
  ]);
});

test('icon names come from the packaged base catalog', () => {
  assert.ok(iconNames().size > 0);
});

test('chart data shapes match the Atlas catalog', () => {
  const catalog = JSON.parse(fs.readFileSync(
    path.join(REPO, 'ui-foundation/surface/contracts/catalog/generated/littlepress-atlas-catalog.json'), 'utf8'));
  for (const [component, shapes] of Object.entries(CHART_DATA_SHAPES)) {
    const actual = catalog.components[component].metadata.extensions.littlepress.dataShapes;
    assert.equal(actual.items.minItems, shapes.items.minItems, component);
    assert.equal(actual.items.maxItems, shapes.items.maxItems, component);
    assert.equal(actual.seriesFields.maxItems, shapes.seriesFields.maxItems, component);
  }
});

test('a payload names the first rule it breaks, in jsonschema order', async () => {
  const actions = [{
    name: 'confirm_order', risk: 'medium', loading_behavior: 'component', invokes_model: false,
    payload_schema: { type: 'object', additionalProperties: false, required: ['id'],
      properties: { id: { type: 'string' }, qty: { type: 'integer', minimum: 1 } } },
  }];
  const compiled = await compile('<button action="confirm_order" payload=\'{"qty": 0, "x": 1}\'>Go</button>', { actions });
  assert.deepEqual(compiled.diagnostics.map((entry) => entry.message), [
    'line 1, column 1: <button> has a payload its action\'s payload_schema refuses; its text is shown instead (payload: additionalProperties)',
  ]);
});

test('a block tag still open while streaming is held back', async () => {
  const compiled = await compile('Intro\n\n<card>\nHalf', { final: false });
  assert.deepEqual(compiled.top, ['b1']);
  assert.deepEqual(compiled.diagnostics, []);
});
