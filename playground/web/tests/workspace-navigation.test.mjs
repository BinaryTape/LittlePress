import { test } from 'node:test';
import assert from 'node:assert/strict';
import { navigateWorkspace } from '../src/shared/navigation.ts';

test('workspace navigation skips duplicate addresses and preserves external navigation', () => {
  const events = [];
  const originalWindow = globalThis.window;
  const originalPopStateEvent = globalThis.PopStateEvent;
  globalThis.PopStateEvent = class { constructor(type) { this.type = type; } };
  globalThis.window = {
    location: { href: 'http://localhost:5175/atlas/#/widget', origin: 'http://localhost:5175', assign: url => events.push(['assign', url.href]) },
    history: { pushState: (_state, _title, url) => events.push(['push', url.href]) },
    dispatchEvent: event => events.push(['event', event.type]),
  };
  try {
    navigateWorkspace('/atlas/#/widget');
    assert.deepEqual(events, []);
    navigateWorkspace('/playground');
    assert.deepEqual(events, [['push', 'http://localhost:5175/playground'], ['event', 'popstate']]);
    events.length = 0;
    navigateWorkspace('http://localhost:8123/');
    assert.deepEqual(events, [['assign', 'http://localhost:8123/']]);
  } finally {
    globalThis.window = originalWindow;
    globalThis.PopStateEvent = originalPopStateEvent;
  }
});

test('playground routes resolve the four pages and fall back unknown paths to Widget', async () => {
  const { resolvePlaygroundRoute, canonicalPlaygroundUrl, playgroundRoutes } = await import('../src/playground/playgroundRoutes.ts');
  assert.deepEqual(playgroundRoutes.map(route => route.id), ['widget', 'answer', 'report', 'aegis']);
  assert.equal(resolvePlaygroundRoute('/playground/flow/chat-widget').id, 'widget');
  assert.equal(resolvePlaygroundRoute('/playground/flow/chat-answer').id, 'answer');
  assert.equal(resolvePlaygroundRoute('/playground/flow/report').id, 'report');
  assert.equal(resolvePlaygroundRoute('/playground/aegis').id, 'aegis');
  const fallback = resolvePlaygroundRoute('/playground/not-a-page');
  assert.equal(fallback.id, 'widget');
  assert.equal(canonicalPlaygroundUrl(fallback, 'http://localhost:5175/playground/not-a-page'), '/playground/flow/chat-widget');
  assert.equal(
    canonicalPlaygroundUrl(resolvePlaygroundRoute('/playground/aegis'), 'http://localhost:5175/playground/aegis?example=city-walk&lang=en#route'),
    '/playground/aegis?example=city-walk&lang=en#route',
  );
});
