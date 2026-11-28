// Shared compiler cases for the media and links a Host can handle.
// Ported from generation/tests/test_answer_host_display_policy.py.
import assert from 'node:assert/strict';
import test from 'node:test';

import { compileAnswerArtifact } from '../dist/artifact.js';
import { resolvePointer } from '../dist/json-pointer.js';
import { noMath, noScripts, readJson } from './helpers.mjs';

const FIXTURE = readJson('generation/tests/fixtures/answer/host-display-policy.json');

function linkSpans(value) {
  if (Array.isArray(value)) return value.flatMap(linkSpans);
  if (value && typeof value === 'object') {
    if (typeof value.text === 'string') return [value];
    return Object.values(value).flatMap(linkSpans);
  }
  return [];
}

async function compileArtifact(answer, format, data = {}) {
  return compileAnswerArtifact({
    contract_version: '1.0',
    request_id: 'req_host_display',
    surface_id: 'host_display',
    revision: 1,
    answer,
    data,
    done: true,
    locale: 'en-US',
    format,
  }, { scripts: noScripts, typesetter: noMath });
}

for (const item of FIXTURE.cases) {
  for (const format of item.formats) {
    test(`host display policy (${format}): ${item.name}`, async () => {
      const artifact = await compileArtifact(item.answer, format, item.data ?? {});
      const surface = artifact.messages[0].createSurface;
      const components = surface.components;
      const images = {};
      for (const component of components) {
        if (component.component === 'LPImage_Default') {
          const source = component.source;
          images[component.alt] = source && typeof source === 'object'
            ? resolvePointer(surface.dataModel, source.path)
            : source;
        }
      }
      assert.deepEqual(images, item.images);
      const spans = linkSpans(components);
      const links = Object.fromEntries(
        spans.filter((span) => 'action' in span).map((span) => [span.text, span.action.functionCall.args.url]),
      );
      assert.deepEqual(links, item.links);
      const plainText = spans.filter((span) => !('action' in span)).map((span) => span.text).join('');
      for (const text of item.plainText) assert.ok(plainText.includes(text), text);
      assert.deepEqual((artifact.diagnostics ?? []).map((entry) => entry.code), item.diagnostics);
    });
  }
}

for (const format of ['markdown', 'lp-mdx']) {
  for (const markup of ['See ![Raster image]({url}) here.', '| Maps |\n| --- |\n| ![Raster image]({url}) |']) {
    test(`large inline raster image preserves its link (${format}): ${markup.slice(0, 20)}`, async () => {
      const sourcesFixture = readJson('ui-foundation/surface/contracts/fixtures/answer-sources-entities.json');
      const item = sourcesFixture.cases.find((entry) => entry.name === 'accepts a raster image data URL over 2048 characters');
      const url = item.patch.entities[0].image_url;
      assert.ok(url.length > 2048);
      const artifact = await compileArtifact(markup.replace('{url}', url), format);
      const components = artifact.messages[0].createSurface.components;
      const label = linkSpans(components).find((span) => span.text === 'Raster image');
      assert.deepEqual(label.action.functionCall.args, { url });
    });
  }
}
