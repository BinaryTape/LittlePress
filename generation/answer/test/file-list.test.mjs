// `<file-list>` (ported from generation/tests/test_answer_file_list.py; the guide and wire-catalog tests are covered elsewhere).
import assert from 'node:assert/strict';
import test from 'node:test';

import { compileLpmdx, FILE_LIST_KIND_ICONS, LIST_ROW, MAX_FILE_LIST_ITEMS } from '../dist/mdx.js';
import { noMath, noScripts, readJson } from './helpers.mjs';

const compile = (text, options = {}) => compileLpmdx(text, { final: true, scripts: noScripts, typesetter: noMath, ...options });
const rows = (compiled) => [...compiled.components.values()].filter((c) => c.component === LIST_ROW);
const codes = (compiled) => compiled.diagnostics.map((d) => d.code);
const LIST = '<file-list data="/data/files"/>';

test('file-list compiles mixed url and openFile rows', async () => {
  const files = [
    { id: 'f-spec', name: 'spec.pdf', subtitle: 'PDF · 1.2 MB', kind: 'pdf', url: 'https://example.com/files/spec.pdf' },
    { id: 'f-code', name: 'src/main.py', subtitle: 'Python · 4 KB', kind: 'code' },
    { id: 'f-default', name: 'notes.txt' },
  ];
  const compiled = await compile(`Here are the files:\n\n${LIST}\n`, { data: { files, unused: 'ignored' } });
  assert.deepEqual(compiled.diagnostics, []);
  const found = rows(compiled);
  assert.equal(found.length, 3);
  assert.equal(found[0].leadingIcon, FILE_LIST_KIND_ICONS.pdf);
  assert.deepEqual(found[0].itemId, { path: '/data/files/0/id' });
  assert.deepEqual(found[0].title, { path: '/data/files/0/name' });
  assert.deepEqual(found[0].subtitle, { path: '/data/files/0/subtitle' });
  assert.deepEqual(found[0].tapAction, { functionCall: { call: 'openUrl', args: { url: { path: '/data/files/0/url' } } } });
  assert.equal(found[1].leadingIcon, FILE_LIST_KIND_ICONS.code);
  assert.deepEqual(found[1].tapAction, {
    event: {
      name: 'openFile',
      context: {
        id: { path: '/data/files/1/id' },
        _littlepress: { handler: 'host', risk: 'low', loadingBehavior: 'component', invokesModel: false },
      },
    },
  });
  assert.equal(found[2].leadingIcon, FILE_LIST_KIND_ICONS.file);
  assert.ok(!('subtitle' in found[2]));
  assert.equal(found[2].tapAction.event.name, 'openFile');
  assert.deepEqual(compiled.data, { data: { files } });
});

test('file-list enforces the exact and the over limit', async () => {
  const make = (n) => Array.from({ length: n }, (_, i) => ({ id: `f${i}`, name: `file-${i}.txt` }));
  const ok = await compile(LIST, { data: { files: make(MAX_FILE_LIST_ITEMS) } });
  assert.deepEqual(ok.diagnostics, []);
  assert.equal(rows(ok).length, MAX_FILE_LIST_ITEMS);
  const bad = await compile(LIST, { data: { files: make(MAX_FILE_LIST_ITEMS + 1) } });
  assert.equal(rows(bad).length, 0);
  assert.deepEqual(codes(bad), ['invalid_file_list_data']);
  assert.deepEqual(bad.data, {});
});

test('file-list degrades on an undeclared path', async () => {
  const compiled = await compile('<file-list data="/data/missing"/>', { data: {} });
  assert.equal(rows(compiled).length, 0);
  assert.deepEqual(codes(compiled), ['undeclared_path']);
});

test('file-list streaming waits for the closing tag', async () => {
  const files = [{ id: 'f1', name: 'README.md', kind: 'doc' }];
  const partial = await compile('Files:\n\n<file-list data="/data/fil', { final: false, data: { files } });
  assert.equal(rows(partial).length, 0);
  const done = await compile(`Files:\n\n${LIST}`, { data: { files } });
  assert.deepEqual(done.diagnostics, []);
  assert.equal(rows(done).length, 1);
});

test('file-list shared fixture validation cases', async () => {
  const fixture = readJson('ui-foundation/surface/contracts/fixtures/renderer/file-list.json');
  for (const item of fixture.validationCases) {
    const compiled = await compile(LIST, { data: { files: item.files } });
    if (item.compilerValid) {
      assert.deepEqual(compiled.diagnostics, [], item.name);
      assert.equal(rows(compiled).length, item.files.length, item.name);
    } else {
      assert.equal(rows(compiled).length, 0, item.name);
      assert.deepEqual(codes(compiled), ['invalid_file_list_data'], item.name);
    }
  }
});

test('file-list normalizes unicode-domain urls and rejects invisible names', async () => {
  const raw = [
    { id: 'f-intl', name: 'Acme​Spec.pdf', kind: 'pdf', url: 'https://münchen.de/文档/spec.pdf?v=1#p2' },
    { id: 'f-fw', name: 'Fullwidth.md', kind: 'doc', url: 'https://ｅxample.test/files/readme.md' },
  ];
  const compiled = await compile(LIST, { data: { files: raw } });
  assert.deepEqual(compiled.diagnostics, []);
  assert.equal(rows(compiled).length, 2);
  assert.equal(compiled.data.data.files[0].url, 'https://xn--mnchen-3ya.de/文档/spec.pdf?v=1#p2');
  assert.equal(compiled.data.data.files[1].url, 'https://example.test/files/readme.md');
  assert.equal(raw[0].url, 'https://münchen.de/文档/spec.pdf?v=1#p2');
  const invisible = await compile(LIST, { data: { files: [{ id: 'f1', name: '​‍﻿' }] } });
  assert.equal(rows(invisible).length, 0);
  assert.deepEqual(codes(invisible), ['invalid_file_list_data']);
});
