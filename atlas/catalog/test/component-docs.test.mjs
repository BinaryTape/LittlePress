import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  authoredLimits, ENUM_INLINE_LIMIT, formatJson, numericLimits, propRows, propsSchemaOf, schemaChips, usageSource,
} from '../lab/component-docs.ts';
import { loadBusinessSources } from '../tools/source-catalog.mjs';

const COMMON = 'https://a2ui.org/specification/v1_0/common_types.json#/$defs/';
const FOUNDATION = JSON.parse(fs.readFileSync(new URL('../../../ui-foundation/surface/contracts/catalog/base-catalog.json', import.meta.url)));

function component(id) {
  return Object.values(loadBusinessSources(undefined, null, { exampleMode: 'none' }).LP_DATA)
    .flat().find(item => item.id === id);
}
/** A foundation record as the detail endpoint returns it, with the Foundation schema attached. */
function foundation(id, wireName) {
  const schema = FOUNDATION.components.find(item => item.wire_name === wireName).props_schema;
  return { ...component(id), foundationSchema: schema };
}

test('the props schema comes from the Atlas contract or the attached Foundation schema', () => {
  const table = propsSchemaOf(component('S19'));
  assert.deepEqual(table.required, ['items', 'columns']);
  assert.ok(!('component' in table.properties));
  assert.deepEqual(propsSchemaOf(foundation('M7', 'LPChip_Default')).required, ['label', 'tone']);
  // Without the server's Foundation schema there is nothing to read types from.
  assert.equal(propsSchemaOf(component('M7')), null);
});

test('chips name what a property accepts, from the schema alone', () => {
  assert.deepEqual(schemaChips({ $ref: `${COMMON}DynamicString` }), { types: ['string', 'binding'], values: [] });
  assert.deepEqual(schemaChips({ $ref: `${COMMON}Action` }), { types: ['action'], values: [] });
  assert.deepEqual(schemaChips({ $littlepressAtlasRef: 'iconNameOrBinding' }), { types: ['icon name', 'binding'], values: [] });
  assert.deepEqual(schemaChips({ type: 'string', enum: ['a', 'b'] }), { types: [], values: ['a', 'b'] });
  assert.deepEqual(schemaChips({ type: 'array', items: { type: 'string' } }), { types: ['string[]'], values: [] });
  // The Foundation shorthand for "text or a binding".
  const label = FOUNDATION.components.find(item => item.wire_name === 'LPChip_Default').props_schema.properties.label;
  assert.deepEqual(schemaChips(label), { types: ['string', 'binding'], values: [] });
});

test('prop rows follow the authored order and keep required and default apart', () => {
  const rows = propRows(component('S19'));
  assert.deepEqual(rows.map(row => [row.name, row.required]), [
    ['columns', true], ['items', true], ['caption', false], ['label', false], ['kicker', false], ['tapAction', false],
  ]);
  assert.ok(rows.every(row => row.description.zh && row.description.en && !row.hasDefault));
  const chip = propRows(foundation('M7', 'LPChip_Default'));
  const tone = chip.find(row => row.name === 'tone');
  assert.deepEqual(tone.values, ['default', 'accent', 'info', 'positive', 'warning', 'danger']);
  assert.deepEqual(tone.types, ['binding']);
  const withDefault = { ...component('S19'), docs: { ...component('S19').docs, props: { caption: { zh: '说明', en: 'Text', default: false } } } };
  const caption = propRows(withDefault).find(row => row.name === 'caption');
  assert.equal(caption.hasDefault, true);
  assert.equal(caption.default, false);
});

/** Every catalog record carries docs now, so the undocumented case strips them off a real one. */
function withoutDocs(record) {
  const { docs, ...rest } = record;
  return rest;
}

test('a record without docs still gets schema rows, with no description', () => {
  const rows = propRows(withoutDocs(foundation('M5', 'LPIcon_Default')));
  const name = rows.find(row => row.name === 'name');
  assert.equal(name.description, null);
  // The icon enum is far past the inline limit, so the page collapses it behind a count.
  assert.ok(name.values.length > ENUM_INLINE_LIMIT * 100);
  assert.equal(usageSource(withoutDocs(component('S14'))), '');
  assert.equal(authoredLimits(withoutDocs(component('S14'))), null);
});

test('usage keeps short objects on one line and stays the same JSON', () => {
  const record = component('S19');
  const source = usageSource(record);
  assert.match(source, /"columns": \{ "path": "\/columns" \}/);
  assert.deepEqual(JSON.parse(source), { components: record.docs.usage.components, data: record.docs.usage.data });
  assert.equal(formatJson({}), '{}');
  assert.equal(formatJson([]), '[]');
  assert.equal(formatJson('a [ b'), '"a [ b"');
  const long = { list: Array.from({ length: 20 }, (_, index) => `value-${index}`) };
  assert.deepEqual(JSON.parse(formatJson(long)), long);
  assert.ok(formatJson(long).split('\n').every(line => line.length <= 72));
});

test('numeric limits come from dataShapes and schemas, by field path', () => {
  assert.deepEqual(numericLimits(component('S19')), [
    { path: 'items', limits: [{ key: 'dataCountRange', values: { min: 1, max: 50 } }] },
    { path: 'items[].cells', limits: [{ key: 'dataCountRange', values: { min: 1, max: 10 } }] },
    { path: 'columns', limits: [{ key: 'dataCountRange', values: { min: 1, max: 10 } }] },
  ]);
  assert.deepEqual(numericLimits(foundation('M7', 'LPChip_Default')), []);
  assert.equal(authoredLimits(component('S19')).length, 8);
});
