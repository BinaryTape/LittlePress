// `<map>` (ported from generation/tests/test_answer_map.py; the guide test is covered elsewhere).
import assert from 'node:assert/strict';
import test from 'node:test';

import { compileLpmdx, MAP, MAX_MAP_PLACES } from '../dist/mdx.js';
import { noMath, noScripts, readJson } from './helpers.mjs';

const compile = (text, options = {}) => compileLpmdx(text, { final: true, scripts: noScripts, typesetter: noMath, ...options });
const place = (id = 'p1', name = 'Kyoto Station', lat = 34.9858, lng = 135.7588, extra = {}) => ({ id, name, lat, lng, ...extra });
const maps = (compiled) => [...compiled.components.values()].filter((c) => c.component === MAP);
const codes = (compiled) => compiled.diagnostics.map((d) => d.code);
const MAP_TAG = '<map data="/data/places" title="T"/>';
const degrades = async (places) => {
  const compiled = await compile(MAP_TAG, { data: { places } });
  assert.equal(maps(compiled).length, 0);
  assert.deepEqual(codes(compiled), ['invalid_map_data']);
  return compiled;
};

test('map compiles valid places with day, order and https url', async () => {
  const places = [
    place('p1', 'Kyoto Station', 34.9858, 135.7588, { address: 'Shimogyo Ward, Kyoto', day: 1, order: 1, url: 'https://example.com/kyoto-station' }),
    place('p2', 'Fushimi Inari', 34.9671, 135.7727, { day: 1, order: 2 }),
    place('p3', 'Arashiyama', 35.0168, 135.6713, { day: 'Day 2' }),
  ];
  const compiled = await compile('Here is your itinerary.\n\n<map data="/data/places" title="Kyoto stops" caption="Two-day walk"/>\n', {
    data: { places, unused: [1, 2, 3] },
  });
  assert.deepEqual(compiled.diagnostics, []);
  const [comp] = maps(compiled);
  assert.equal(maps(compiled).length, 1);
  assert.deepEqual(comp.places, { path: '/data/places' });
  assert.equal(comp.title, 'Kyoto stops');
  assert.equal(comp.caption, 'Two-day walk');
  assert.equal(comp.connectRoute, true);
  assert.deepEqual(compiled.data, { data: { places } });
});

test('map without order omits connectRoute', async () => {
  const compiled = await compile('<map data="/data/places"/>', { data: { places: [place('p1', 'Cafe', 35.0, 135.7)] } });
  assert.deepEqual(compiled.diagnostics, []);
  assert.equal(maps(compiled).length, 1);
  assert.ok(!('connectRoute' in maps(compiled)[0]));
});

test('map degrades on an empty list, over the limit and duplicate ids', async () => {
  assert.deepEqual((await degrades([])).data, {});
  const many = (n) => Array.from({ length: n }, (_, i) => place(`p${i}`, `Stop ${i}`, 35.0, 135.0));
  assert.deepEqual((await degrades(many(MAX_MAP_PLACES + 1))).data, {});
  const ok = await compile('<map data="/data/places"/>', { data: { places: many(MAX_MAP_PLACES) } });
  assert.deepEqual(ok.diagnostics, []);
  assert.equal(maps(ok).length, 1);
  await degrades([place('same-id', 'First', 35.0, 135.7), place('same-id', 'Second', 35.1, 135.8)]);
});

test('map degrades on invalid coordinates', async () => {
  const cases = [
    [-90.0001, 0.0], [90.0001, 0.0], [0.0, -180.0001], [0.0, 180.0001], [NaN, 135.0], [Infinity, 135.0], [-Infinity, 135.0],
    [35.0, NaN], [true, 135.0], [35.0, false], ['35.0', 135.0],
    // Python's huge JSON integers (10**401) are not finite numbers here either.
    [Infinity, 135.0], [35.0, -Infinity],
  ];
  for (const [lat, lng] of cases) await degrades([place('p1', 'Spot', lat, lng)]);
});

test('map keeps rows visible and drops invalid optional urls while accepting absolute links', async () => {
  const invalidUrls = [
    'javascript:alert(1)', 'https://user:pass@example.com/place',
    'https://example.com:abc/place', 'https://example.com:65536/place', 'https:///missing-host', 'https://example.com/has space', '',
  ];
  for (const url of invalidUrls) {
    const compiled = await compile('<map data="/data/places" title="Case"/>', { data: { places: [place('p1', 'Spot', 35.0, 135.7, { url })] } });
    assert.equal(maps(compiled).length, 1, url);
    assert.equal('url' in compiled.data.data.places[0], false, url);
    assert.deepEqual(compiled.diagnostics, [], url);
  }
  for (const url of ['http://example.com/place', 'maps://?q=kyoto', 'HTTPS://example.com/place']) {
    const compiled = await compile('<map data="/data/places" title="Case"/>', { data: { places: [place('p1', 'Spot', 35.0, 135.7, { url })] } });
    assert.equal(maps(compiled).length, 1, url);
    assert.equal(compiled.data.data.places[0].url, url.startsWith('HTTPS://') ? 'https://example.com/place' : url, url);
    assert.deepEqual(compiled.diagnostics, [], url);
  }
});

test('map degrades on an undeclared path or an unknown place field', async () => {
  const undeclared = await compile('<map data="/data/missing"/>', { data: {} });
  assert.equal(maps(undeclared).length, 0);
  assert.deepEqual(codes(undeclared), ['undeclared_path']);
  await degrades([place('p1', 'Spot', 35.0, 135.7, { extra: 'nope' })]);
});

test('map streaming waits for the closing tag', async () => {
  const places = [place()];
  const partial = await compile('Intro text.\n\n<map data="/data/places" title="Kyoto', { final: false, data: { places } });
  assert.equal(maps(partial).length, 0);
  const done = await compile('Intro text.\n\n<map data="/data/places" title="Kyoto"/>', { data: { places } });
  assert.equal(maps(done).length, 1);
  assert.deepEqual(done.diagnostics, []);
});

test('map shared fixture validation cases', async () => {
  const fixture = readJson('ui-foundation/surface/contracts/fixtures/renderer/map-widget.json');
  for (const item of fixture.validationCases) {
    const compiled = await compile('<map data="/data/places" title="Case"/>', { data: { places: item.places } });
    if (item.compilerValid) {
      assert.deepEqual(compiled.diagnostics, [], item.name);
      assert.equal(maps(compiled).length, 1, item.name);
    } else {
      assert.equal(maps(compiled).length, 0, item.name);
      assert.deepEqual(codes(compiled), ['invalid_map_data'], item.name);
    }
  }
});

test('map normalizes unicode-domain urls and rejects invisible names', async () => {
  const raw = [
    place('p1', 'Acme​Cafe', 48.1351, 11.582, { url: 'https://münchen.de/路径?q=café#节' }),
    place('p2', 'Fullwidth Stop', 35.6762, 139.6503, { url: 'https://ｅxample.test/stop' }),
  ];
  const compiled = await compile('<map data="/data/places" title="Intl"/>', { data: { places: raw } });
  assert.deepEqual(compiled.diagnostics, []);
  assert.equal(maps(compiled).length, 1);
  assert.equal(compiled.data.data.places[0].url, 'https://xn--mnchen-3ya.de/路径?q=café#节');
  assert.equal(compiled.data.data.places[1].url, 'https://example.test/stop');
  assert.equal(raw[0].url, 'https://münchen.de/路径?q=café#节');
  await degrades([place('p1', '​‍﻿', 35.0, 135.0)]);
});
