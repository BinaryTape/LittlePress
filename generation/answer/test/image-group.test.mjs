// Ported from generation/tests/test_answer_image_group.py.
import assert from 'node:assert/strict';
import test from 'node:test';

import { compileAnswerArtifact } from '../dist/artifact.js';
import { compilePartial } from '../dist/streaming.js';
import { noMath, noScripts, readJson } from './helpers.mjs';

const PHOTOS = { photos: ['https://media.example.test/first.jpg', 'https://media.example.test/second.jpg'] };
const compile = (text) => compilePartial(text, { final: true, format: 'lp-mdx', data: PHOTOS, scripts: noScripts, typesetter: noMath });

test('the shared image-group fixture is what the compiler sends for its answer', async () => {
  const fixture = readJson('ui-foundation/surface/contracts/fixtures/renderer/answer-image-group.json');
  const artifact = await compileAnswerArtifact(fixture.request, { scripts: noScripts, typesetter: noMath });
  assert.deepEqual(artifact, fixture.surface);
});

for (const [layout, group, preview] of [['grid', 'LPGrid_Default', false], ['carousel', 'LPPager_Default', true]]) {
  test(`a ${layout} image group uses existing image components and applies the ratio`, async () => {
    const result = await compile(`<image-group layout="${layout}" ratio="square">`
      + '<image src="/photos/0" alt="First"/><image src="/photos/1" alt="Second" ratio="portrait"/></image-group>');
    assert.deepEqual(result.diagnostics, []);
    const wrapper = result.components.get(result.top[0]);
    assert.equal(wrapper.component, group);
    assert.equal(wrapper.children.length, 2);
    const images = wrapper.children.map((child) => result.components.get(child));
    assert.deepEqual(images.map((image) => [image.component, image.ratio, image.preview ?? false]), [
      ['LPImage_Default', 'square', preview], ['LPImage_Default', 'portrait', preview],
    ]);
  });
}

test('an unresolved pointer falls back in place and keeps the other images', async () => {
  const result = await compile('<image-group layout="carousel"><image src="/photos/9" alt="Unavailable"/>'
    + '<image src="/photos/0" alt="Available" preview="false"/></image-group>');
  assert.deepEqual(result.diagnostics.map((note) => note.code), ['image_source_not_allowed']);
  const group = result.components.get(result.top[0]);
  const [missing, valid] = group.children.map((child) => result.components.get(child));
  assert.deepEqual(missing.content, [{ text: 'Unavailable' }]);
  assert.equal(valid.component, 'LPImage_Default');
  assert.ok(!('preview' in valid));
  assert.deepEqual(Object.values(result.data.answer.images), PHOTOS.photos.slice(0, 1));
});

for (const [children, code] of [['<text>Other block</text>', 'misplaced_tag'], ['<image src="/photos/0" alt="Picture"/>'.repeat(13), 'too_large']]) {
  test(`a malformed image group (${code}) preserves the surrounding markdown`, async () => {
    const result = await compile(`Before.\n\n<image-group>${children}</image-group>\n\nAfter.`);
    assert.deepEqual(result.diagnostics.map((note) => note.code), [code]);
    const blocks = result.top.map((id) => result.components.get(id).content[0].text);
    assert.equal(blocks[0], 'Before.');
    assert.equal(blocks.at(-1), 'After.');
    assert.ok(!('answer' in result.data));
  });
}
