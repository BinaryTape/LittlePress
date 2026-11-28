// Ported from generation/tests/test_answer_video.py.
import assert from 'node:assert/strict';
import test from 'node:test';

import { compileAnswerArtifact } from '../dist/artifact.js';
import { LPMDX_COMPONENTS } from '../dist/mdx.js';
import { compilePartial } from '../dist/streaming.js';
import { noMath, noScripts, readJson } from './helpers.mjs';

const compile = (text, data) => compilePartial(text, { final: true, format: 'lp-mdx', data, scripts: noScripts, typesetter: noMath });
const VIDEO = '<video data="/data/clip"/>';

test('the shared video fixture is what the compiler sends for its answer', async () => {
  const fixture = readJson('ui-foundation/surface/contracts/fixtures/renderer/answer-video.json');
  const artifact = await compileAnswerArtifact(fixture.request, { scripts: noScripts, typesetter: noMath });
  assert.deepEqual(artifact, fixture.surface);
});

test('a video uses Host values and normalizes https urls without mutating Host data', async () => {
  const clip = { id: 'clip.1', title: 'Train ride', poster: 'https://bücher.example/poster.png', url: 'https://bücher.example/video' };
  const data = { clip, unused: 'not referenced' };
  const result = await compile(VIDEO, data);
  const frame = result.components.get(result.top[0]);
  assert.equal(frame.component, 'LPMediaFrame_Default');
  assert.ok(LPMDX_COMPONENTS.has(frame.component));
  assert.deepEqual(frame.tapAction.event.context.id, { path: '/data/clip/id' });
  assert.deepEqual(result.data.data, { clip: { ...clip, poster: 'https://xn--bcher-kva.example/poster.png', url: 'https://xn--bcher-kva.example/video' } });
  assert.equal(data.clip, clip);
  assert.equal(clip.poster, 'https://bücher.example/poster.png');
  assert.equal(clip.url, 'https://bücher.example/video');
});

test('invalid required video metadata does not drop the surrounding text', async () => {
  const source = `Before.\n\n${VIDEO}\n\nAfter.`;
  for (const clip of [{ id: '', title: 'Train ride' }, { id: 'clip.1', title: '​' }]) {
    const result = await compile(source, { clip });
    assert.deepEqual([...result.components.values()].map((node) => node.component), ['LPRichText_Default', 'LPRichText_Default']);
    assert.equal(result.diagnostics[0].code, 'invalid_video_data');
  }
});

test('a video keeps its title and play event when no optional url is valid', async () => {
  const clip = { id: 'clip.1', title: 'Train ride', poster: 'javascript:alert(1)', url: 'javascript:alert(2)' };
  const result = await compile(VIDEO, { clip });
  const frame = result.components.get(result.top[0]);
  assert.deepEqual(frame.title, { path: '/data/clip/title' });
  assert.equal(frame.tapAction.event.name, 'playVideo');
  assert.deepEqual(result.diagnostics.map((note) => note.code), ['invalid_video_data', 'invalid_video_data']);
  assert.equal('poster' in result.data.data.clip, false);
  assert.equal('url' in result.data.data.clip, false);
});

for (const optional of [{}, { poster: null, url: null }]) {
  test(`a video allows absent optional urls ${JSON.stringify(optional)}`, async () => {
    const result = await compile(VIDEO, { clip: { id: 'clip.1', title: 'Train ride', ...optional } });
    const frame = result.components.get(result.top[0]);
    assert.equal(frame.component, 'LPMediaFrame_Default');
    assert.equal(frame.tapAction.event.name, 'playVideo');
    assert.deepEqual(result.diagnostics, []);
  });
}
