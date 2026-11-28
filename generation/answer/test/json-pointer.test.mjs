import assert from 'node:assert/strict';
import test from 'node:test';
import { MISSING, pointerExists, resolvePointer } from '../dist/json-pointer.js';
import { normalizeInputBound } from '../dist/catalog-controls.js';

const document = { a: { 'b/c': [10, { 'x~y': 'deep' }], '': 'empty' }, list: [1, 2, 3], n: null };

test('a pointer resolves through objects, arrays and escapes', () => {
  assert.equal(resolvePointer(document, ''), document);
  assert.equal(resolvePointer(document, '/list/1'), 2);
  assert.equal(resolvePointer(document, '/a/b~1c/1/x~0y'), 'deep');
  assert.equal(resolvePointer(document, '/a/'), 'empty');
  assert.equal(resolvePointer(document, '/n'), null);
});

test('a dangling pointer is MISSING', () => {
  for (const pointer of ['a', '/nope', '/list/3', '/list/-1', '/list/x', '/list/1/deeper', '/a/b~1c/9']) {
    assert.equal(resolvePointer(document, pointer), MISSING, pointer);
    assert.equal(pointerExists(document, pointer), false, pointer);
  }
  assert.equal(pointerExists(document, '/list/0'), true);
  assert.equal(pointerExists(document, '/n'), true);
});

test('only own keys resolve and leading slashes collapse as in the Python reader', () => {
  assert.equal(resolvePointer(document, '/toString'), MISSING);
  assert.equal(resolvePointer(document, '//list/0'), 1);
});

test('input bounds normalize to fixed-width values or null', () => {
  assert.equal(normalizeInputBound('09:05', 'time'), '09:05:00.000');
  assert.equal(normalizeInputBound('23:59:58.5', 'time'), '23:59:58.500');
  assert.equal(normalizeInputBound('24:00', 'time'), null);
  assert.equal(normalizeInputBound('2024-02-29', 'date'), '2024-02-29');
  assert.equal(normalizeInputBound('2023-02-29', 'date'), null);
  assert.equal(normalizeInputBound('1900-02-29', 'date'), null);
  assert.equal(normalizeInputBound('2000-02-29', 'date'), '2000-02-29');
  assert.equal(normalizeInputBound('0000-01-01', 'date'), null);
  assert.equal(normalizeInputBound('2024-13-01', 'date'), null);
  assert.equal(normalizeInputBound('2024-04-31', 'date'), null);
  assert.equal(normalizeInputBound('2024-03-01T07:30', 'datetime-local'), '2024-03-01T07:30:00.000');
  assert.equal(normalizeInputBound('2024-03-01', 'datetime-local'), null);
  assert.equal(normalizeInputBound('2024-03-01T25:00', 'datetime-local'), null);
  assert.equal(normalizeInputBound('2024-03-01', 'text'), null);
});
