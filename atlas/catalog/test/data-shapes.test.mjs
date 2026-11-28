import test from 'node:test';
import assert from 'node:assert/strict';
import { dataShapeRows } from '../lab/data-shapes.ts';
import { loadBusinessSources } from '../tools/source-catalog.mjs';

function component(id) {
  return Object.values(loadBusinessSources(undefined, null, { exampleMode: 'none' }).LP_DATA)
    .flat().find(item => item.id === id);
}

test('a component without a data contract gets no rows', () => {
  assert.deepEqual(dataShapeRows(undefined), []);
  assert.deepEqual(dataShapeRows({ properties: {}, required: ['component'] }), []);
  assert.deepEqual(dataShapeRows({ dataShapes: {} }), []);
});

test('a list of records becomes one row per field, with required read from the contract', () => {
  const rows = dataShapeRows(component('S14').contract);
  assert.deepEqual(rows.map(row => [row.level, row.name, row.required]), [
    [0, 'items', true], [1, 'id', false], [1, 'label', true],
    [1, 'value', true], [1, 'emphasis', false], [1, 'icon', false],
  ]);
  const items = rows[0];
  assert.deepEqual(items.type, { key: 'dataTypeListOf', values: { item: { key: 'dataTypeRecord' } } });
  // The Lab panel reads the contract, so the report-standard rise (2026-09-21) shows up
  // here with no Lab change at all.
  assert.deepEqual(items.limits, [
    { key: 'dataCountRange', values: { min: 1, max: 12 } }, { key: 'dataMoreFields' },
  ]);
  assert.deepEqual(rows[3].type, { key: 'dataTypeOneOf', values: { types: [{ key: 'dataTypeText' }, { key: 'dataTypeNumber' }] } });
  assert.deepEqual(rows[4].limits, [{ key: 'dataOneOfValues', values: { values: ['primary', 'normal'] } }]);
  assert.deepEqual(rows[5].type, { key: 'dataTypeIcon' });
  assert.deepEqual(rows[5].limits, [{ key: 'dataIconBinding' }]);
});

test('a list nested inside a record keeps going one level deeper', () => {
  const rows = dataShapeRows(component('S19').contract);
  assert.deepEqual(rows.map(row => [row.level, row.name]), [
    [0, 'items'], [1, 'label'], [1, 'cells'], [2, 'value'], [2, 'previous'], [2, 'highlight'], [2, 'tone'],
    [0, 'columns'], [1, 'label'], [1, 'unit'],
  ]);
  // A status cell's tone (2026-09-25) lists the chip tones straight from the contract.
  assert.deepEqual(rows[6].limits, [
    { key: 'dataOneOfValues', values: { values: ['default', 'accent', 'info', 'positive', 'warning', 'danger'] } },
  ]);
  // Six columns since 2026-09-23; the Lab reads the contract, so no Lab change was needed.
  assert.deepEqual(rows[2].limits, [
    { key: 'dataCountRange', values: { min: 1, max: 10 } }, { key: 'dataMoreFields' },
  ]);
  assert.equal(rows[4].required, false);
  assert.deepEqual(rows[4].type, rows[3].type);
  assert.deepEqual(rows[5].type, { key: 'dataTypeFlag' });
  assert.deepEqual(rows[7].limits, [
    { key: 'dataCountRange', values: { min: 1, max: 10 } }, { key: 'dataMoreFields' },
  ]);
  // A column unit (2026-09-25) is optional text; its 16-character cap is not a Lab row,
  // so the component's own limits state it.
  assert.equal(rows[9].required, false);
  assert.deepEqual(rows[9].type, { key: 'dataTypeText' });
});

test('numeric ranges, closed records and unnamed item fields are all stated', () => {
  // Check numeric bounds, minimum-only bounds, and closed-record wording on a synthetic contract.
  const rating = dataShapeRows({
    required: ['component'],
    dataShapes: {
      rating: {
        type: 'object',
        properties: {
          score: { type: 'number', minimum: 0, maximum: 5 },
          count: { type: 'number', minimum: 0 },
        },
      },
    },
  });
  assert.deepEqual(rating.find(row => row.name === 'score').limits, [{ key: 'dataRange', values: { min: 0, max: 5 } }]);
  assert.deepEqual(rating.find(row => row.name === 'count').limits, [{ key: 'dataRangeMin', values: { min: 0 } }]);
  // No catalog contract closes a record since S16's `compare` left it (2026-09-24), so the
  // closed-record and ranged-list wording is checked on a contract written for this test.
  const closed = dataShapeRows({
    required: ['component'],
    dataShapes: {
      compare: {
        type: 'object',
        required: ['values'],
        properties: { values: { type: 'array', minItems: 5, maxItems: 6, items: { type: 'number', minimum: 0, maximum: 1 } } },
        additionalProperties: false,
      },
    },
  });
  assert.deepEqual(closed[0].type, { key: 'dataTypeRecord' });
  assert.deepEqual(closed[0].limits, [{ key: 'dataNoMoreFields' }]);
  assert.deepEqual(closed[1].limits, [
    { key: 'dataCountRange', values: { min: 5, max: 6 } }, { key: 'dataRange', values: { min: 0, max: 1 } },
  ]);

  const rows = dataShapeRows(component('S16').contract);
  // A chart row is an object whose field names come from the author, so the contract names none.
  const items = rows.find(row => row.name === 'items');
  assert.deepEqual(items.limits, [
    { key: 'dataCountRange', values: { min: 5, max: 6 } }, { key: 'dataFieldsNotNamed' },
  ]);
  const seriesFields = rows.find(row => row.name === 'seriesFields');
  assert.deepEqual(seriesFields.type, { key: 'dataTypeListOf', values: { item: { key: 'dataTypeText' } } });
  assert.deepEqual(seriesFields.limits, [
    { key: 'dataCountRange', values: { min: 1, max: 2 } }, { key: 'dataNotEmpty' },
  ]);
});
