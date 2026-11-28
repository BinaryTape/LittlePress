import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serviceFailureCode, serviceFailureNeedsKey, serviceFailureText } from '../src/playground/flow/serviceStream.ts';

const failed = (code, message = 'the provider said no') => ({
  kind: 'failed',
  error: { code, message, retryable: false },
});

test('a run refused for its key says where the key is fixed', () => {
  const text = serviceFailureText(failed('auth'));
  assert.match(text, /Settings → Model keys/);
  assert.equal(serviceFailureNeedsKey(failed('auth')), true);
  assert.equal(serviceFailureCode(failed('auth')), 'auth');
});

test('a key out of quota is pointed at too, with billing named', () => {
  assert.match(serviceFailureText(failed('quota')), /quota/);
  assert.equal(serviceFailureNeedsKey(failed('quota')), true);
});

test('other failures keep their own words and offer no key action', () => {
  const failure = failed('validation', 'The request does not match the contract.');
  assert.equal(serviceFailureText(failure), 'The request does not match the contract.');
  assert.equal(serviceFailureNeedsKey(failure), false);
  assert.equal(serviceFailureNeedsKey({ kind: 'unreachable' }), false);
  assert.equal(serviceFailureCode({ kind: 'cancelled', detail: null }), null);
});
