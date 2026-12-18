// Ported from generation/tests/test_answer_artifact.py and the golden check of test_answer_lpmdx.py.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { validateContract } from '@littlepress/contracts';

import { ANSWER_AUTHORING, ANSWER_SOURCE, AnswerRequestRejected, LPMDX_AUTHORING, compileAnswerArtifact } from '../dist/artifact.js';
import * as api from '../dist/index.js';
import { ACTIONS, DATA, MIXED, REPO, readJson } from './helpers.mjs';

const request = (changes = {}) => ({
  contract_version: '1.0', request_id: 'req_7', surface_id: 'ans_7', revision: 3, answer: '按你给的条件，贷款 **¥800',
  done: false, locale: 'zh-Hans', ...changes,
});
const create = (artifact) => artifact.messages[0].createSurface;

// Highlighting is the one intended difference from Python (pygments vs highlight.js).
const withoutTokens = (value) => JSON.parse(JSON.stringify(value, (key, item) => (key === 'tokens' ? undefined : item)));

test('a partial answer is a streaming snapshot with correlation ids only', async () => {
  const artifact = await compileAnswerArtifact(request());
  assert.deepEqual(validateContract('SurfaceArtifact', artifact), []);
  assert.equal(artifact.surface_id, 'ans_7');
  assert.equal(artifact.revision, 3);
  assert.match(artifact.run_id, /^compile\.[0-9a-f]{32}$/);
  assert.match(artifact.artifact_id, /^answer\.[0-9a-f]{32}$/);
  assert.deepEqual(artifact.source, ANSWER_SOURCE);
  assert.deepEqual(artifact.authoring, ANSWER_AUTHORING);
  assert.equal(create(artifact).dataModel.runtimeState.answerState, 'streaming');
  const block = create(artifact).components.find((c) => c.id === 'b1');
  assert.equal(block.streaming, true);
  assert.deepEqual(block.content, [{ text: '按你给的条件，贷款 ¥800' }]);
  assert.equal('diagnostics' in artifact || 'scripts' in artifact, false);
});

function wireWidget() {
  const widget = readJson('ui-foundation/surface/contracts/fixtures/renderer/action-payload.json').bundle;
  const wire = Object.fromEntries(readJson('ui-foundation/surface/contracts/catalog/base-catalog.json').components.map((c) => [c.name, c.wire_name]));
  for (const c of widget.messages[0].createSurface.components) c.component = wire[c.component] ?? c.component;
  return widget;
}

test('a finished answer takes the widget and says done', async () => {
  const widget = wireWidget();
  const streaming = await compileAnswerArtifact(request({ answer: '先看这三家。', widget }));
  assert.equal(create(streaming).components.some((c) => c.id.startsWith('w.')), false);
  const done = await compileAnswerArtifact(request({ answer: '先看这三家。', done: true, revision: 4, widget }));
  assert.equal(create(done).dataModel.runtimeState.answerState, 'done');
  assert.ok(create(done).components.some((c) => c.id.startsWith('w.')));
});

test('a widget that fails the catalog is the callers error', async () => {
  const widget = wireWidget();
  const components = widget.messages[0].createSurface.components;
  delete components.find((c) => c.component === 'LPButton_Default').label;
  await assert.rejects(compileAnswerArtifact(request({ answer: '先看这三家。', done: true, revision: 4, widget })), (error) => {
    assert.ok(error instanceof AnswerRequestRejected);
    assert.equal(error.code, 'invalid_widget');
    assert.ok(error.path.startsWith('/widget/messages/0/createSurface/components/'));
    assert.match(error.message, /missing required 'label'/);
    return true;
  });
  // While the answer streams the Widget is not used, so it is not checked either.
  assert.ok(await compileAnswerArtifact(request({ answer: '先看这三家。', widget })));
});

test('a widget whose data would replace the answers is a widget_conflict', async () => {
  const widget = wireWidget();
  const key = Object.keys(widget.messages[0].createSurface.dataModel.data)[0];
  await assert.rejects(compileAnswerArtifact(request({
    answer: `<checkbox bind="/data/${key}" label="X"/>`, done: true, revision: 4, widget, format: 'lp-mdx', actions: [], data: {},
  })), (error) => error instanceof AnswerRequestRejected && error.code === 'widget_conflict' && error.path === '');
});

test('a request that breaks its contract is refused before compiling', async () => {
  await assert.rejects(compileAnswerArtifact(request({ revision: -1 })), (error) => error instanceof AnswerRequestRejected && error.code === 'invalid_request');
  await assert.rejects(compileAnswerArtifact({ ...request(), extra: 1 }), AnswerRequestRejected);
});

test('an lp-mdx artifact names its format, carries diagnostics and passes the contract', async () => {
  const artifact = await compileAnswerArtifact(request({ answer: MIXED, done: true, format: 'lp-mdx', actions: ACTIONS, data: DATA }));
  assert.deepEqual(validateContract('SurfaceArtifact', artifact), []);
  assert.deepEqual(artifact.authoring, LPMDX_AUTHORING);
  assert.deepEqual(artifact.diagnostics.map((d) => d.code), ['unknown_tag']);
  assert.deepEqual(create(artifact).dataModel.answer, { images: { b8: 'https://example.com/chart.png' } });
  const clean = await compileAnswerArtifact(request({ answer: '<text>Fine.</text>', done: true, format: 'lp-mdx', actions: [], data: {} }));
  assert.equal('diagnostics' in clean, false);
});

test('markdown answers compile exactly as the recorded goldens', async () => {
  const goldens = JSON.parse(fs.readFileSync(path.join(REPO, 'generation/tests/fixtures/answer/markdown-goldens.json'), 'utf8'));
  for (const item of goldens.cases) {
    const body = {
      contract_version: '1.0', request_id: `req_${item.answer}_${item.cut}`, surface_id: `ans_${item.answer}`, revision: item.cut,
      answer: [...goldens.answers[item.answer]].slice(0, item.cut).join(''), done: item.done, locale: 'en-US',
    };
    // Python slices by code point; the corpus texts are BMP-only where this matters.
    assert.deepEqual(withoutTokens(await compileAnswerArtifact(body)), withoutTokens(item.artifact));
    assert.deepEqual(withoutTokens(await compileAnswerArtifact({ ...body, format: 'markdown', actions: [], data: { a: 1 } })), withoutTokens(item.artifact));
  }
});

test('the package exports its public API and nothing internal', () => {
  assert.deepEqual(Object.keys(api).sort(), [
    'ANSWER_AUTHORING', 'ANSWER_SOURCE', 'ANSWER_STATE_PATH', 'AegisScriptChecker', 'AnswerCompileError', 'AnswerRequestRejected',
    'AnswerStream', 'Compiled', 'LITTLEPRESS_CATALOG_ID', 'LITTLEPRESS_CATALOG_VERSION', 'LPMDX_AUTHORING', 'MathTypesetter',
    'aegisRunner', 'authoringGuide', 'authoringGuideSha256', 'compileAnswerArtifact', 'compilePartial', 'defaultScriptChecker', 'defaultTypesetter', 'mayHaveScript',
  ]);
});

test('a widget carrying a Host component node is refused, as in Python', async () => {
  const widget = wireWidget();
  const create = widget.messages[0].createSurface;
  const root = create.components.find((c) => Array.isArray(c.children));
  create.components.push({
    id: 'offer',
    component: 'host:acme.sku-group-buy',
    props: { title: 'Tea set' },
    fallback: { strategy: 'replace_with_text', text: 'Open the app to join this group-buy offer.' },
  });
  root.children = [...root.children, 'offer'];
  await assert.rejects(compileAnswerArtifact(request({ answer: '先看这三家。', done: true, revision: 4, widget })), (error) => {
    assert.ok(error instanceof AnswerRequestRejected);
    assert.equal(error.code, 'invalid_widget');
    assert.equal(error.path, `/widget/messages/0/createSurface/components/${create.components.length - 1}`);
    return true;
  });
});
