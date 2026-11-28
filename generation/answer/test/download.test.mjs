// Ported from generation/tests/test_answer_download.py (the module-level helpers) and the shared
// renderer fixture the Python compiler and every renderer clean filenames against.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { exported, leadingBom, safeFilename, tableShape, unicodeClash } from '../dist/download.js';

const fixture = JSON.parse(fs.readFileSync(
  new URL('../../../ui-foundation/surface/contracts/fixtures/renderer/download-export.json', import.meta.url), 'utf8'));

test('filenames are cleaned as the shared fixture says', () => {
  for (const { input, format, expected } of fixture.filenames) {
    assert.equal(safeFilename(input, format), expected, input);
  }
});

test('a table is a list of flat objects or of flat lists', () => {
  assert.equal(tableShape([]), 'rows');
  assert.equal(tableShape([[1, 'a', null, true]]), 'rows');
  assert.equal(tableShape([{ a: 1 }, { b: null }]), 'objects');
  assert.equal(tableShape([{ a: 1 }, [1]]), null);
  assert.equal(tableShape([{ a: { b: 1 } }]), null);
  assert.equal(tableShape({ a: 1 }), null);
});

test('names equal only once NFC-normalised are a clash', () => {
  const composed = '\u00e9';
  const decomposed = 'e\u0301';
  assert.equal(unicodeClash([], [composed, decomposed]), 'columns');
  assert.equal(unicodeClash([{ [composed]: 1, [decomposed]: 2 }], []), 'keys');
  assert.equal(unicodeClash([{ [decomposed]: 1 }], [composed]), 'column');
  assert.equal(unicodeClash([{ [composed]: 1 }], [composed]), null);
});

test('a leading byte order mark anywhere is found; one inside a string is not', () => {
  assert.equal(leadingBom([{ a: '\ufeffx' }], []), true);
  assert.equal(leadingBom([['\ufeffx']], []), true);
  assert.equal(leadingBom([], ['\ufeffcol']), true);
  assert.equal(leadingBom([{ a: 'x\ufeff' }], ['c']), false);
});

test('a path is exported when listed or below a listed one', () => {
  assert.equal(exported('/data/a', ['/data/a']), true);
  assert.equal(exported('/data/a/0', ['/data/a']), true);
  assert.equal(exported('/data/ab', ['/data/a']), false);
});
