// Scatter charts (ported from the scatter tests of generation/tests/test_answer_lpmdx.py).
// JSON integers too large for a float parse to Infinity in JavaScript, which is not a number either.
import assert from 'node:assert/strict';
import test from 'node:test';

import { compileLpmdx, SCATTER_CHART } from '../dist/mdx.js';
import { noMath, noScripts } from './helpers.mjs';

const compile = (text, data) => compileLpmdx(text, { final: true, scripts: noScripts, typesetter: noMath, data });
const range = (n) => Array.from({ length: n }, (_, index) => ({ km: index, bike: index }));
const DATA = {
  rides: [{ km: 1.2, bike: 14 }, { km: 2.5, bike: 19, car: 12 }, { km: 6.8, car: 24, bike: null }],
  named: [{ km: 'near', bike: 14 }, { km: 'far', bike: 19 }],
  texts: [{ km: 1, bike: 14 }, { km: 2, bike: '19' }],
  empty: [{ km: 1, bike: 14, car: null }, { km: 2, bike: 19 }],
  wide: [{ km: 1, a: 1, b: 2, c: 3, d: 4, e: 5 }, { km: 2, a: 1, b: 2, c: 3, d: 4, e: 5 }],
  many: range(51),
  most: range(50),
  farX: [{ km: -1e308, bike: 1 }, { km: 1e308, bike: 2 }],
  farY: [{ km: 1, bike: -1e308 }, { km: 2, bike: 1e308 }],
  edge: [{ km: -9.9e299, bike: -9.9e299 }, { km: 9.9e299, bike: 9.9e299 }],
  hugeX: JSON.parse('[{"km": 1' + '0'.repeat(400) + ', "bike": 1}, {"km": 2, "bike": 2}]'),
  hugeNegX: JSON.parse('[{"km": -1' + '0'.repeat(400) + ', "bike": 1}, {"km": 2, "bike": 2}]'),
  hugeY: JSON.parse('[{"km": 1, "bike": 1' + '0'.repeat(400) + '}, {"km": 2, "bike": 2}]'),
  hugeNegY: JSON.parse('[{"km": 1, "bike": -1' + '0'.repeat(400) + '}, {"km": 2, "bike": 2}]'),
  prices: [{ month: 'Jan', v: 1 }, { month: 'Feb', v: 2 }, { month: 'Mar', v: 3 }],
};

test('a scatter chart reads a number for x and a point per series a row has', async () => {
  const compiled = await compile('<chart type="scatter" data="/data/rides" xAxis="km" series="bike,car" seriesLabels="Bike,Car" xAxisLabel="Distance (km)" unit="min" title="Rides"/>', DATA);
  assert.deepEqual(compiled.diagnostics, []);
  assert.deepEqual(compiled.components.get('b1'), {
    id: 'b1', component: SCATTER_CHART, items: { path: '/data/rides' }, labelField: 'km', seriesFields: ['bike', 'car'],
    seriesLabels: ['Bike', 'Car'], title: 'Rides', unit: 'min', xAxisLabel: 'Distance (km)',
  });
  const implicit = await compile('<chart type="scatter" data="/data/rides" xAxis="km"/>', DATA);
  assert.deepEqual(implicit.diagnostics, []);
  assert.deepEqual(implicit.components.get('b1').seriesFields, ['bike', 'car']);
  assert.deepEqual((await compile('<chart type="scatter" data="/data/most" xAxis="km"/>', DATA)).diagnostics, []);
  assert.deepEqual((await compile('<chart type="scatter" data="/data/edge" xAxis="km"/>', DATA)).diagnostics, []);
});

for (const [text, code, attr] of [
  ['<chart type="scatter" data="/data/named" xAxis="km" title="Rides"/>', 'invalid_chart_data', 'xAxis'],
  ['<chart type="scatter" data="/data/texts" xAxis="km" series="bike" title="Rides"/>', 'invalid_chart_data', 'series'],
  ['<chart type="scatter" data="/data/empty" xAxis="km" series="bike,car" title="Rides"/>', 'invalid_chart_data', 'series'],
  ['<chart type="scatter" data="/data/wide" xAxis="km" title="Rides"/>', 'invalid_chart_data', 'series'],
  ['<chart type="scatter" data="/data/many" xAxis="km" title="Rides"/>', 'invalid_chart_data', 'data'],
  ['<chart type="scatter" data="/data/farX" xAxis="km" title="Rides"/>', 'invalid_chart_data', 'xAxis'],
  ['<chart type="scatter" data="/data/farY" xAxis="km" title="Rides"/>', 'invalid_chart_data', 'series'],
  ['<chart type="scatter" data="/data/hugeX" xAxis="km" title="Rides"/>', 'invalid_chart_data', 'xAxis'],
  ['<chart type="scatter" data="/data/hugeNegX" xAxis="km" title="Rides"/>', 'invalid_chart_data', 'xAxis'],
  ['<chart type="scatter" data="/data/hugeY" xAxis="km" series="bike" title="Rides"/>', 'invalid_chart_data', 'series'],
  ['<chart type="scatter" data="/data/hugeNegY" xAxis="km" series="bike" title="Rides"/>', 'invalid_chart_data', 'series'],
  ['<chart type="line" data="/data/hugeY" xAxis="km" series="bike" title="Rides"/>', 'invalid_chart_data', 'series'],
  ['<chart data="/data/hugeNegY" xAxis="km" series="bike" title="Rides"/>', 'invalid_chart_data', 'series'],
  ['<pie-chart data="/data/hugeY" xAxis="km" series="bike" title="Rides"/>', 'invalid_chart_data', 'series'],
  ['<chart type="scatter" data="/data/rides" xAxis="km" stacked title="Rides"/>', 'invalid_attribute', 'stacked'],
  ['<chart type="scatter" data="/data/rides" xAxis="km" layout="vertical" title="Rides"/>', 'invalid_attribute', 'layout'],
  ['<chart type="line" data="/data/prices" xAxis="month" xAxisLabel="Month" title="Rides"/>', 'invalid_attribute', 'xAxisLabel'],
]) {
  test(`a scatter chart it cannot draw falls back alone: ${text.slice(0, 60)}`, async () => {
    const compiled = await compile(`Before.\n\n${text}\n\nAfter.`, DATA);
    assert.deepEqual(compiled.diagnostics.map((d) => d.code), [code]);
    const message = compiled.diagnostics[0].message;
    assert.ok(message.endsWith(`(${attr})`), message);
    for (const value of ['near', 'far', '19', '51', 'e+308', '1e308']) assert.equal(message.includes(value), false, value);
    assert.equal('data' in compiled.data, false);
  });
}
