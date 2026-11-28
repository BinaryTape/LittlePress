// Carousels and tappable images (ported from generation/tests/test_answer_lpmdx.py).
import assert from 'node:assert/strict';
import test from 'node:test';

import { compileAnswer } from '../dist/compiler.js';
import { compilePartial } from '../dist/streaming.js';
import { action, ACTIONS, CATALOG, DATA, noMath, noScripts, readJson, words } from './helpers.mjs';

const PHOTOS = { photos: Array.from({ length: 14 }, (_, n) => ({ url: `https://example.com/${n}.jpg`, alt: `Photo ${n}` })) };
const PHOTO_ACTIONS = [action('open_photo', 'low', 'component', { photo: { type: 'string' } }, ['photo'])];
const compile = (text, { final = true, actions = ACTIONS, data = DATA } = {}) =>
  compilePartial(text, { final, format: 'lp-mdx', actions, data, scripts: noScripts, typesetter: noMath });
const media = (count) =>
  Array.from({ length: count }, (_, n) => `<carousel-media-item src="/photos/${n}/url" alt="Photo ${n}"/>`).join('\n');
const obj = (map) => Object.fromEntries(map);
const codes = (compiled) => compiled.diagnostics.map((d) => [d.code, d.message.split(' ').at(-1)]);
const subtree = (components, id) => {
  const found = {};
  const pending = [id];
  while (pending.length) {
    const component = components.get(pending.pop());
    found[component.id] = component;
    if (Array.isArray(component.children)) pending.push(...component.children);
  }
  return found;
};
const kinds = (compiled) => [...compiled.components.values()].map((c) => c.component);

test('the shared carousel fixture is what the compiler sends for its answer', async () => {
  const fixture = readJson('ui-foundation/surface/contracts/fixtures/renderer/carousel.json');
  const bundle = await compileAnswer(fixture.answer, {
    surfaceId: 'surface.carousel', catalogId: CATALOG, format: 'lp-mdx', actions: fixture.actions, data: fixture.data,
    scripts: noScripts, typesetter: noMath,
  });
  assert.deepEqual(bundle.diagnostics, []);
  assert.deepEqual(bundle.messages, fixture.messages);
});

test('a carousel is a pager with one child per item', async () => {
  const text = `<carousel label="Photos of  the hotel" gap="md" visibleItems="3" showArrows="false">
<carousel-item>
<card><title size="sm">Room</title><text>Quiet.</text></card>
</carousel-item>
<carousel-item><title size="sm">Lobby</title><text>Open all night.</text></carousel-item>
${media(2)}
</carousel>`;
  const compiled = await compile(text, { data: PHOTOS });
  assert.deepEqual(compiled.diagnostics, []);
  assert.deepEqual(compiled.top, ['b1']);
  assert.deepEqual(compiled.components.get('b1'), {
    id: 'b1', component: 'LPPager_Default', children: ['b1.s1', 'b1.s2', 'b1.v1', 'b1.v2'],
    label: 'Photos of the hotel', gap: 'md', visibleItems: 3, showArrows: false,
  });
  const column = compiled.components.get('b1.s2');
  assert.equal(column.component, 'LPStack_Default');
  assert.equal(column.axis, 'vertical');
  assert.deepEqual(column.children, ['b1.s2.h1', 'b1.s2.p1']);
  assert.deepEqual(compiled.components.get('b1.s1').children, ['b1.s1.k1']);
  assert.deepEqual(compiled.components.get('b1.v2'), {
    id: 'b1.v2', component: 'LPImage_Default', source: { path: '/answer/images/b1.v2' },
    alt: 'Photo 1', ratio: 'feature', preview: true,
  });
  assert.equal(compiled.data.answer.images['b1.v1'], 'https://example.com/0.jpg');
  const plain = await compile(`<carousel>\n${media(1)}\n</carousel>`, { data: PHOTOS });
  assert.deepEqual(plain.components.get('b1'), { id: 'b1', component: 'LPPager_Default', children: ['b1.v1'] });
});

test('a carousel item may be hidden and an empty carousel draws nothing', async () => {
  const hidden = await compile('<carousel>\n<carousel-item visible="false"><text>A</text></carousel-item>\n'
    + '<carousel-media-item src="/photos/0/url" alt="A" visible="/data/show"/>\n</carousel>', { data: { ...PHOTOS, show: true } });
  assert.equal(hidden.components.get('b1.s1').visible, false);
  assert.deepEqual(hidden.components.get('b1.v1').visible, { path: '/data/show' });
  const empty = await compile('Before.\n\n<carousel>\n<carousel-item>   </carousel-item>\n</carousel>\n\nAfter.');
  assert.deepEqual(empty.top.map((id) => words(empty, id)), ['Before.', 'After.']);
  assert.deepEqual(empty.diagnostics, []);
});

const WRONG = [
  [`<carousel>\n${media(13)}\n</carousel>`, 'too_large', Array.from({ length: 13 }, (_, n) => `Photo ${n}`).join(' ')],
  ['<carousel visibleItems="4">\n<carousel-item>A</carousel-item>\n</carousel>', 'invalid_attribute', 'A'],
  ['<carousel gap="xl">\n<carousel-item>A</carousel-item>\n</carousel>', 'invalid_attribute', 'A'],
  [`<carousel label="${'x'.repeat(201)}">\n<carousel-item>A</carousel-item>\n</carousel>`, 'invalid_attribute', 'A'],
  ['<carousel>\nloose words\n<carousel-item>A</carousel-item>\n</carousel>', 'misplaced_tag', 'loose words A'],
  ['<carousel>\n<card><text>A</text></card>\n</carousel>', 'misplaced_tag', 'A'],
  ['<carousel-item>alone</carousel-item>', 'misplaced_tag', 'alone'],
  ['<carousel-media-item src="/photos/0/url" alt="Alone"/>', 'misplaced_tag', 'Alone'],
  ['<card>\n<carousel-media-item src="/photos/0/url" alt="In a card"/>\n</card>', 'misplaced_tag', 'In a card'],
];
for (const [text, code, shown] of WRONG) {
  test(`a carousel written wrong shows its words: ${code} ${shown.slice(0, 20)}`, async () => {
    const compiled = await compile(text, { data: PHOTOS });
    assert.ok(compiled.diagnostics.map((d) => d.code).includes(code));
    assert.ok(!kinds(compiled).includes('LPPager_Default'));
    const spoken = [...compiled.components.values()].filter((c) => c.component === 'LPRichText_Default')
      .map((c) => words(compiled, c.id)).join(' ');
    assert.equal(spoken.split(/\s+/u).filter(Boolean).join(' '), shown);
  });
}

test('twelve items fit and a carousel never goes inside another', async () => {
  const twelve = await compile(`<carousel>\n${media(12)}\n</carousel>`, { data: PHOTOS });
  assert.equal(twelve.components.get('b1').children.length, 12);
  const nested = await compile('<carousel>\n<carousel-item>\n<carousel>\n<carousel-item>Inner</carousel-item>\n</carousel>\n'
    + '</carousel-item>\n</carousel>');
  assert.deepEqual(kinds(nested), ['LPPager_Default', 'LPStack_Default', 'LPRichText_Default']);
  assert.equal(words(nested, 'b1.s1.p1'), 'Inner');
  assert.deepEqual(codes(nested), [['misplaced_tag', '(carousel)']]);
});

test('an unresolved image pointer or invalid image address shows its alt text in its place', async () => {
  const compiled = await compile('<carousel>\n<carousel-media-item src="/photos/0/url" alt="Kept"/>\n'
    + '<carousel-media-item src="/photos/99/url" alt="Missing pointer"/>\n'
    + '<carousel-media-item src="javascript:alert(1)" alt="Not an image"/>\n</carousel>',
  { data: PHOTOS });
  assert.deepEqual(compiled.components.get('b1').children, ['b1.v1', 'b1.p1', 'b1.p2']);
  assert.deepEqual([words(compiled, 'b1.p1'), words(compiled, 'b1.p2')], ['Missing pointer', 'Not an image']);
  assert.deepEqual(compiled.diagnostics.map((d) => d.code), ['image_source_not_allowed', 'unsafe_image']);
  assert.deepEqual(Object.keys(compiled.data.answer.images), ['b1.v1']);
  assert.ok(!JSON.stringify(compiled.diagnostics).includes('alert'));
});

test('an image opens the preview or sends a declared host event', async () => {
  const preview = await compile('<image src="/plans/0/chart" alt="Chart" preview/>');
  assert.equal(preview.components.get('b1').preview, true);
  assert.ok(!('tapAction' in preview.components.get('b1')));
  const off = await compile('<image src="/plans/0/chart" alt="Chart" preview="false"/>');
  assert.ok(!('preview' in off.components.get('b1')));
  const data = { ...DATA, ...PHOTOS };
  const options = { actions: PHOTO_ACTIONS, data };
  const event = await compile('<image src="/photos/2/url" alt="Lobby" action="open_photo" payload=\'{"photo": "lobby"}\'/>', options);
  assert.deepEqual(event.diagnostics, []);
  assert.deepEqual(event.components.get('b1').tapAction, {
    event: {
      name: 'open_photo',
      context: { _littlepress: { handler: 'host', risk: 'low', loadingBehavior: 'component', invokesModel: false }, photo: 'lobby' },
    },
  });
  assert.ok(!('preview' in event.components.get('b1')));
  // A tappable image is a button, so it needs a name: its alt text, or else its caption.
  const captioned = await compile('<image src="/photos/2/url" alt="" caption="The lobby" action="open_photo" '
    + 'payload=\'{"photo": "lobby"}\'/>', options);
  assert.deepEqual(captioned.diagnostics, []);
  assert.equal(captioned.components.get('b1').tapAction.event.name, 'open_photo');
  for (const unnamed of ['<image src="/photos/2/url" alt="" action="open_photo" payload=\'{"photo": "lobby"}\'/>',
    '<image src="/photos/2/url" alt=" " caption=" " action="open_photo"/>', '<image src="/photos/2/url" action="open_photo"/>']) {
    const refused = await compile(unnamed, options);
    assert.ok(!kinds(refused).includes('LPImage_Default'), unnamed);
    assert.deepEqual(codes(refused), [['invalid_attribute', '(alt)']], unnamed);
    assert.deepEqual(refused.data, {});
  }
  for (const [text, code] of [
    ['<image src="/photos/2/url" alt="Lobby" action="delete_photo"/>', 'undeclared_action'],
    ['<image src="/photos/2/url" alt="Lobby" action="open_photo" payload=\'{"photo": 1}\'/>', 'invalid_payload'],
    ['<image src="/photos/2/url" alt="Lobby" action="open_photo" payload=\'{"photo": "a"}\' preview/>', 'invalid_attribute'],
    ['<image src="/photos/2/url" alt="Lobby" payload=\'{"photo": "a"}\'/>', 'invalid_attribute'],
  ]) {
    const fallback = await compile(text, options);
    assert.deepEqual(kinds(fallback), ['LPRichText_Default'], text);
    assert.equal(words(fallback, 'b1'), 'Lobby');
    assert.deepEqual(fallback.data, {});
    assert.deepEqual(fallback.diagnostics.map((d) => d.code), [code], text);
  }
});

test('a carousel streams whole and its taps wait for the answer', async () => {
  const text = `Look.\n\n<carousel label="Photos">\n${media(3)}\n</carousel>\n\n<image src="/photos/0/url" alt="Big" preview/>\n\nDone.`;
  const final = await compile(text, { data: PHOTOS });
  for (let cut = 0; cut <= text.length; cut++) {
    const partial = await compile(text.slice(0, cut), { final: false, data: PHOTOS });
    if (partial.components.has('b2')) {
      // Only once its closing tag has arrived, and then exactly as the finished answer has it.
      assert.equal(text.slice(0, cut).split('</carousel>').length - 1, 1);
      assert.deepEqual(subtree(partial.components, 'b2'), subtree(final.components, 'b2'));
    }
  }
  assert.ok(obj(final.components)['b2.v1'].preview);
});
