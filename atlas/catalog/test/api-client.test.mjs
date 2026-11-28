import assert from 'node:assert/strict';
import test from 'node:test';

import { LabApiClient, LabApiError, LatestRequestCoordinator } from '../lab/api-client.ts';

test('LabApiClient preserves the backend status, code, and message', async () => {
  const api = new LabApiClient(async () => new Response(JSON.stringify({
    error: { code: 'not_found', message: 'Entry not found.' },
  }), { status: 404, headers: { 'content-type': 'application/json' } }));

  await assert.rejects(api.component('missing'), error => {
    assert.ok(error instanceof LabApiError);
    assert.equal(error.status, 404);
    assert.equal(error.code, 'not_found');
    assert.equal(error.message, 'Entry not found.');
    return true;
  });
});

test('LabApiClient reports a successful non-JSON response as invalid', async () => {
  const api = new LabApiClient(async () => new Response('not json', { status: 200 }));
  await assert.rejects(api.bootstrap(), error => {
    assert.equal(error.code, 'invalid_response');
    return true;
  });
});

test('LatestRequestCoordinator aborts and makes an earlier navigation stale', () => {
  const coordinator = new LatestRequestCoordinator();
  const first = coordinator.begin();
  const second = coordinator.begin();

  assert.equal(first.signal.aborted, true);
  assert.equal(first.isCurrent(), false);
  assert.equal(second.signal.aborted, false);
  assert.equal(second.isCurrent(), true);
});

test('LabApiClient calls browser fetch with the global receiver', async () => {
  const client = new LabApiClient(function () {
    assert.equal(this, globalThis);
    return Promise.resolve(new Response(JSON.stringify({service:'atlas-lab'})));
  });
  assert.equal((await client.get('/api/lab/health')).service, 'atlas-lab');
});

test('LabApiClient keeps all queries under its page mount', async () => {
  const urls = [];
  const client = new LabApiClient(async url => { urls.push(url); return new Response('{}'); }, '/atlas-lab/');
  await client.bootstrap(); await client.components(); await client.component('S1');
  assert.deepEqual(urls, ['/atlas-lab/api/lab/bootstrap', '/atlas-lab/api/lab/components', '/atlas-lab/api/lab/components/S1']);
});
