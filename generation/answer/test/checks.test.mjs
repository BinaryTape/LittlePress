import assert from 'node:assert/strict';
import test from 'node:test';
import { AnswerCompileError, checkMessages, setCatalogMessageValidator } from '../dist/checks.js';

test('messages that pass the validator are returned as they came', () => {
  const messages = [{ version: 'v1.0' }];
  assert.equal(checkMessages(messages, () => []), messages);
});

test('a non-list or empty list has nothing to check', () => {
  assert.deepEqual(checkMessages([], () => assert.fail('not called')), []);
});

test('the first three failures are joined and each message is cut to 300 characters', () => {
  const issues = [1, 2, 3, 4].map((n) => ({ path: `/a2ui/messages/${n}`, message: 'x'.repeat(400) }));
  assert.throws(
    () => checkMessages([{}], () => issues),
    (error) => {
      assert.ok(error instanceof AnswerCompileError);
      const parts = error.message.split('; ');
      assert.equal(parts.length, 3);
      assert.equal(parts[0], `/a2ui/messages/1: ${'x'.repeat(300)}`);
      return true;
    },
  );
});

test('an installed validator replaces the default and undefined restores it', () => {
  const previous = setCatalogMessageValidator(() => [{ path: '/a2ui/messages/0', message: 'bad' }]);
  try {
    assert.throws(() => checkMessages([{}]), /\/a2ui\/messages\/0: bad/);
  } finally {
    setCatalogMessageValidator(previous);
  }
});

const CATALOG_ID = 'https://littlepress.ai/a2ui/v1_0/atlas-catalog.json';
const surface = (components) => [{
  version: 'v1.0',
  createSurface: { surfaceId: 'surface_demo', catalogId: CATALOG_ID, dataModel: { data: {}, runtimeState: {} } },
}, { version: 'v1.0', updateComponents: { surfaceId: 'surface_demo', components } }];
const stack = {
  id: 'root', component: 'LPStack_Default', axis: 'vertical', gap: 'md', align: 'stretch',
  justify: 'start', wrap: false, children: [],
};

test('the default check accepts catalog components with their properties', () => {
  const messages = surface([stack]);
  assert.equal(checkMessages(messages), messages);
});

test('the default check rejects unknown components, stray properties and a missing component', () => {
  for (const component of [
    { id: 'root', component: 'NotInCatalog', children: [] },
    { ...stack, bogusProp: 1 },
    { ...stack, axis: 'diagonal' },
    { id: 'root', children: [] },
  ]) {
    assert.throws(() => checkMessages(surface([component])), AnswerCompileError);
  }
});

test('the default check rejects a message that is not an A2UI message', () => {
  assert.throws(() => checkMessages([{ version: 'v1.0', nope: {} }]), AnswerCompileError);
});
