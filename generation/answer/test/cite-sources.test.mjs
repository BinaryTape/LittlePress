// Ported from generation/tests/test_answer_cite_entity.py: where the sources panel goes, and code/file sources.
import assert from 'node:assert/strict';
import test from 'node:test';

import { compileAnswer } from '../dist/compiler.js';
import { CATALOG, noMath, noScripts } from './helpers.mjs';

const SOURCES = [{
  id: 's1', title: 'Q4 Earnings Report', url: 'https://investor.acme.example/q4', site: 'Acme IR',
  favicon_url: 'https://investor.acme.example/favicon.png', excerpt: 'Revenue grew 14% year over year.',
}];
const compile = (text, { done = true, sources = SOURCES } = {}) =>
  compileAnswer(text, { surfaceId: 'surface.cite-test', catalogId: CATALOG, done, format: 'lp-mdx', sources, entities: [], scripts: noScripts, typesetter: noMath });
const create = (bundle) => bundle.messages[0].createSurface;

test('the sources panel precedes follow-up suggestions', async () => {
  const source = 'Growth beat forecasts <cite source="s1"/>.\n\n'
    + '<follow-up query="What drove growth?">Growth drivers</follow-up>\n'
    + '<follow-up query="Compare with last quarter?">Compare quarters</follow-up>';
  for (const done of [false, true]) {
    const bundle = await compile(source, { done });
    assert.deepEqual(bundle.diagnostics, []);
    const components = new Map(create(bundle).components.map((component) => [component.id, component]));
    const children = components.get('root').children.map((id) => components.get(id));
    assert.deepEqual(children.map((child) => child.component), ['LPRichText_Default', 'SourcesPanel_Default', 'LPButton_Default', 'LPButton_Default']);
    assert.deepEqual(children.slice(2).map((child) => child.label), ['Growth drivers', 'Compare quarters']);
  }
});

test('code and file sources compile with an optional url and preview', async () => {
  const sources = [
    {
      id: 'c1', kind: 'code', title: 'JWT expiry guard', path: 'src/auth/jwt.ts', line_start: 42, line_end: 44,
      preview: 'export function verifyExp(exp: number) {\n  return Date.now() < exp * 1000;\n}\n', preview_start_line: 41,
      url: 'https://例え。jp/repo/jwt.ts#L42-L44',
    },
    { id: 'c2', kind: 'code', title: 'Local formatter', path: 'pkg/fmt.go', line_start: 12 },
    { id: 'f1', kind: 'file', title: 'Q4 Launch Plan', file_name: 'Q4-plan.pdf', path: 'docs/plans/Q4-plan.pdf', excerpt: 'Rollout begins in November.' },
  ];
  const bundle = await compile('Token checks live in <cite source="c1,c2"/> per <cite source="f1"/>.', { sources });
  assert.deepEqual(bundle.diagnostics, []);
  const stored = create(bundle).dataModel.answer.sources;
  assert.deepEqual(stored.map((s) => [s.id, s.kind, s.index]), [['c1', 'code', 1], ['c2', 'code', 2], ['f1', 'file', 3]]);
  assert.equal(stored[0].url, 'https://xn--r8jz45g.jp/repo/jwt.ts#L42-L44');
  assert.equal(stored[0].path, 'src/auth/jwt.ts');
  assert.deepEqual([stored[0].lineStart, stored[0].lineEnd, stored[0].previewStartLine], [42, 44, 41]);
  assert.ok(stored[0].preview.includes('verifyExp'));
  assert.ok(!('url' in stored[1]) && !('preview' in stored[1]));
  assert.equal(stored[2].fileName, 'Q4-plan.pdf');
  assert.equal(stored[2].path, 'docs/plans/Q4-plan.pdf');
  assert.ok(!('url' in stored[2]));
});

test('a web source defaults its kind to web', async () => {
  const stored = create(await compile('Claim <cite source="s1"/>.')).dataModel.answer.sources;
  assert.equal(stored[0].kind, 'web');
});
