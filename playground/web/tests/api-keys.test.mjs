import { test } from 'node:test';
import assert from 'node:assert/strict';
import { API_KEYS_POLL_MS, createApiKeysStore, endpointBody, hasAnyKey, keyAccepted, readApiKeys, selectedKeyHealth } from '../src/shared/apiKeys.ts';

const listing = (keys = []) => ({
  available: true,
  revision: 3,
  providers: [{ provider: 'gemini', keys }, { provider: 'deepseek', keys: [] }],
  endpoint: {
    model_count: keys.length ? 1 : 0,
    source: keys.length ? 'selected' : 'environment',
    models: keys.length ? ['gateway-model'] : [],
  },
  error: null,
});
const envKey = { id: 'env-gemini', origin: 'env_file', location: '~/repo/.env', label: null, hint: '1234', created_at: null, selected: true };

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function fakeTimers() {
  const timers = { callback: null, cleared: 0 };
  return {
    timers,
    api: {
      setInterval(callback, ms) { assert.equal(ms, API_KEYS_POLL_MS); timers.callback = callback; return 1; },
      clearInterval() { timers.cleared += 1; timers.callback = null; },
    },
  };
}

test('a listing is read into page state and knows whether any key exists', () => {
  const ready = readApiKeys(listing([envKey]));
  assert.equal(ready.kind, 'ready');
  assert.equal(ready.providers[0].keys[0].hint, '1234');
  assert.equal(ready.providers[0].keys[0].createdAt, null);
  assert.equal(hasAnyKey(ready), true);
  assert.equal(hasAnyKey(readApiKeys(listing())), false);
  assert.deepEqual(readApiKeys({ available: false }), { kind: 'unavailable' });
  assert.throws(() => readApiKeys({ revision: 1, providers: [{ provider: 'x', keys: [{ id: 'a', origin: 'elsewhere', selected: true }] }], catalog: {} }));
});

test('watching polls until the last watcher stops, and a 404 means no key settings', async () => {
  const responses = [json(200, listing()), json(200, listing([envKey]))];
  const requested = [];
  const { timers, api } = fakeTimers();
  const store = createApiKeysStore({ fetcher: async (path) => { requested.push(path); return responses.shift() ?? json(404, {}); }, timers: api });
  let updates = 0;
  store.subscribe(() => updates++);

  const stopA = store.watch();
  const stopB = store.watch();
  await store.refresh();
  assert.equal(store.getSnapshot().kind, 'ready');
  assert.equal(hasAnyKey(store.getSnapshot()), false);

  timers.callback();
  await store.refresh();
  assert.equal(hasAnyKey(store.getSnapshot()), true);

  timers.callback();
  await store.refresh();
  assert.equal(store.getSnapshot().kind, 'unavailable');
  assert.equal(updates, 3);
  assert.deepEqual(new Set(requested), new Set(['/api/settings/keys']));

  stopA();
  assert.equal(timers.cleared, 0);
  stopB();
  stopB();
  assert.equal(timers.cleared, 1);
});

test('adding, selecting and removing keys send their requests and take the new listing', async () => {
  const sent = [];
  const store = createApiKeysStore({
    fetcher: async (path, init) => {
      sent.push([init?.method ?? 'GET', path, init?.body ?? null]);
      if (init?.method === 'PUT') return json(404, { detail: 'No such key for this provider.' });
      return json(init?.method === 'POST' ? 201 : 200, listing([envKey]));
    },
    timers: fakeTimers().api,
  });

  assert.deepEqual(await store.add('gemini', 'abcdefgh1234', '  '), { ok: true });
  assert.equal(hasAnyKey(store.getSnapshot()), true);
  assert.deepEqual(await store.select('gemini', 'key-gone'), { ok: false, message: 'No such key for this provider.' });
  assert.deepEqual(await store.remove('key-1'), { ok: true });

  assert.deepEqual(sent, [
    ['POST', '/api/settings/keys', JSON.stringify({ provider: 'gemini', value: 'abcdefgh1234' })],
    ['PUT', '/api/settings/keys/gemini/selected', JSON.stringify({ id: 'key-gone' })],
    ['DELETE', '/api/settings/keys/key-1', null],
  ]);
});

test('an unreachable service is an error the page can retry', async () => {
  const store = createApiKeysStore({ fetcher: async () => { throw new TypeError('Failed to fetch'); }, timers: fakeTimers().api });
  await store.refresh();
  assert.equal(store.getSnapshot().kind, 'error');
  assert.deepEqual(await store.add('gemini', 'abcdefgh1234', ''), { ok: false, message: null });
});

test('the store remembers when the keys were last read', async () => {
  let clock = 1000;
  const store = createApiKeysStore({ fetcher: async () => json(200, listing()), timers: fakeTimers().api, now: () => clock });
  assert.equal(store.syncedAt(), null);
  await store.refresh();
  assert.equal(store.syncedAt(), 1000);
  clock = 5000;
  await store.add('gemini', 'abcdefgh1234', '');
  assert.equal(store.syncedAt(), 5000);
});

test('a listing carries what the provider said about each key, and none before it was asked', () => {
  const ready = readApiKeys(listing([
    { ...envKey, health: { status: 'ok', model_count: 42, message: null, checked_at: '2026-10-08T00:00:00+00:00' } },
    { id: 'key-1', origin: 'saved', location: null, label: 'work', hint: '9999', created_at: null, selected: false, health: null },
  ]));
  const [asked, never] = ready.providers[0].keys;

  assert.equal(asked.provider, 'gemini');
  assert.deepEqual(asked.health, { status: 'ok', modelCount: 42, message: null, checkedAt: '2026-10-08T00:00:00+00:00' });
  assert.equal(never.health, null);
  // A status this page does not know is "not tested", never a green badge.
  assert.equal(readApiKeys(listing([{ ...envKey, health: { status: 'fine', model_count: 1 } }])).providers[0].keys[0].health, null);
});

test('testing a key asks the service and takes the listing that comes back', async () => {
  const sent = [];
  const tested = {
    ...listing([{ ...envKey, health: { status: 'rejected', model_count: null, message: 'Incorrect API key', checked_at: '2026-10-08T00:00:00+00:00' } }]),
  };
  const store = createApiKeysStore({
    timers: fakeTimers().api,
    fetcher: async (path, init) => {
      sent.push([path, init.method, JSON.parse(init.body)]);
      return json(200, {
        available: true,
        probe: { status: 'rejected', model_count: null, message: 'Incorrect API key', checked_at: '2026-10-08T00:00:00+00:00' },
        listing: tested,
      });
    },
  });

  const result = await store.test('gemini', { value: 'AIza-bad-key-0001' });

  assert.equal(result.ok, true);
  assert.equal(result.health.status, 'rejected');
  assert.deepEqual(sent, [['/api/settings/keys/test', 'POST', { provider: 'gemini', value: 'AIza-bad-key-0001' }]]);
  assert.equal(store.getSnapshot().providers[0].keys[0].health.status, 'rejected');
});

test('a refused test keeps its message for the page', async () => {
  const store = createApiKeysStore({
    timers: fakeTimers().api,
    fetcher: async () => json(422, { detail: 'A key is 8 to 512 printable characters with no spaces.' }),
  });
  assert.deepEqual(await store.test('gemini', { value: 'x' }), { ok: false, message: 'A key is 8 to 512 printable characters with no spaces.' });
});

test('selected keys are counted as tested, refused or untested', () => {
  const ready = readApiKeys({
    available: true,
    revision: 1,
    providers: [
      { provider: 'gemini', keys: [{ ...envKey, health: { status: 'ok', model_count: 3, message: null, checked_at: null } }] },
      { provider: 'deepseek', keys: [
        { id: 'env-deepseek', provider: 'deepseek', origin: 'env_file', location: '~/.env', label: null, hint: '4321', created_at: null, selected: true, health: { status: 'quota', model_count: null, message: 'Insufficient Balance', checked_at: null } },
      ] },
      { provider: 'openai', keys: [{ id: 'env-openai', provider: 'openai', origin: 'env_file', location: '~/.env', label: null, hint: '8888', created_at: null, selected: true, health: null }] },
      { provider: 'model', keys: [{ id: 'env-model', provider: 'model', origin: 'env_file', location: '~/.env', label: null, hint: '0000', created_at: null, selected: true, health: { status: 'ok', model_count: 1, message: null, checked_at: null } }] },
    ],
    endpoint: { model_count: 2, source: 'selected', models: ['gateway-model', 'gateway-report'] },
    error: null,
  });

  assert.deepEqual(selectedKeyHealth(ready), { ok: 2, refused: 1, unchecked: 1, message: 'Insufficient Balance' });
});

test('the store times changes, not the reads that follow them', async () => {
  let clock = 1000;
  let body = listing();
  const store = createApiKeysStore({
    timers: fakeTimers().api,
    now: () => clock,
    fetcher: async () => json(200, body),
  });

  await store.refresh();
  // The first read is not a change: there was nothing to change from.
  assert.equal(store.syncedAt(), 1000);
  assert.equal(store.changedAt(), null);

  clock = 4000;  // the page's next poll, three seconds later, with the same keys
  await store.refresh();
  assert.equal(store.syncedAt(), 4000);
  assert.equal(store.changedAt(), null);

  clock = 7000;  // an edited .env arrives: the revision moves
  body = { ...listing([envKey]), revision: 4 };
  await store.refresh();
  assert.equal(store.changedAt(), 7000);
  assert.equal(store.syncedAt(), 7000);
});

test('a key with no endpoint to ask is accepted, a refused or unlisted one is not', () => {
  assert.equal(keyAccepted({ status: 'ok' }), true);
  assert.equal(keyAccepted({ status: 'no_endpoint' }), true);
  assert.equal(keyAccepted({ status: 'rejected' }), false);
  assert.equal(keyAccepted({ status: 'no_listing' }), false);
});

test('a chat endpoint entry carries where it is, and is sent without blank optional fields', () => {
  const state = readApiKeys({
    revision: 3,
    providers: [{ provider: 'model', keys: [{
      id: 'key-1', origin: 'saved', selected: true, hint: null,
      endpoint: { base_url: 'http://localhost:1234/v1', model: 'local', report_model: null, reasoning_effort: 'low' },
    }] }],
    endpoint: { model_count: 1, source: 'selected', models: ['local'] },
    error: null,
  });
  assert.deepEqual(state.providers[0].keys[0].endpoint, {
    baseUrl: 'http://localhost:1234/v1', model: 'local', reportModel: null, reasoningEffort: 'low',
  });
  assert.deepEqual(
    endpointBody({ baseUrl: ' https://api.example/v1 ', model: 'm', reportModel: '  ', reasoningEffort: null }),
    { base_url: 'https://api.example/v1', model: 'm' },
  );
});
