import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspacePreferences, parseWorkspacePreferences, resolvesDark, WORKSPACE_PREFERENCES_KEY } from '../src/shared/workspacePreferences.ts';

test('interface preference persists without touching preview language and updates subscribers', () => {
  const records = new Map([['lp-lang', 'en']]);
  const store = createWorkspacePreferences({ initialLanguage: 'en', storage: {
    getItem: key => records.get(key) ?? null, setItem: (key, value) => records.set(key, value),
  } });
  let updates = 0;
  const unsubscribe = store.subscribe(() => updates++);
  store.setInterfaceLanguage('zh');
  assert.equal(updates, 1);
  assert.equal(records.get('lp-lang'), 'en');
  assert.deepEqual(JSON.parse(records.get(WORKSPACE_PREFERENCES_KEY)), { version: 1, interfaceLanguage: 'zh', appearance: 'system' });
  const reloaded = createWorkspacePreferences({ initialLanguage: 'en', storage: { getItem: key => records.get(key), setItem() {} } });
  assert.equal(reloaded.getSnapshot().interfaceLanguage, 'zh');
  store.setInterfaceLanguage('zh');
  assert.equal(updates, 1);
  unsubscribe();
  store.setInterfaceLanguage('en');
  assert.equal(updates, 1);
});

test('invalid data is ignored and storage failure does not block settings', () => {
  for (const data of [null, {}, { version: 2, interfaceLanguage: 'en' }, { version: 1, interfaceLanguage: 'script' }]) assert.equal(parseWorkspacePreferences(data), undefined);
  const store = createWorkspacePreferences({ initialLanguage: 'en', storage: {
    getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); },
  } });
  store.setInterfaceLanguage('zh');
  assert.equal(store.getSnapshot().interfaceLanguage, 'zh');
  store.setInterfaceLanguage('xx');
  assert.equal(store.getSnapshot().interfaceLanguage, 'zh');
  store.receiveStorage('{bad json');
  assert.equal(store.getSnapshot().interfaceLanguage, 'zh');
});

test('other tabs can update or clear the shared preference', () => {
  const store = createWorkspacePreferences({ initialLanguage: 'en' });
  store.receiveStorage(JSON.stringify({ version: 1, interfaceLanguage: 'zh' }));
  assert.equal(store.getSnapshot().interfaceLanguage, 'zh');
  store.receiveStorage(null);
  assert.equal(store.getSnapshot().interfaceLanguage, 'en');
});

test('appearance is saved with the language, follows the system by default and ignores unknown values', () => {
  const records = new Map();
  const store = createWorkspacePreferences({ initialLanguage: 'en', storage: {
    getItem: key => records.get(key) ?? null, setItem: (key, value) => records.set(key, value),
  } });
  assert.equal(store.getSnapshot().appearance, 'system');
  let updates = 0;
  store.subscribe(() => updates++);
  store.setAppearance('dark');
  assert.equal(updates, 1);
  assert.deepEqual(JSON.parse(records.get(WORKSPACE_PREFERENCES_KEY)), { version: 1, interfaceLanguage: 'en', appearance: 'dark' });
  store.setInterfaceLanguage('zh');
  assert.equal(store.getSnapshot().appearance, 'dark');
  store.setAppearance('sepia');
  assert.equal(store.getSnapshot().appearance, 'dark');
  // A record saved before Appearance existed keeps its language and follows the system.
  assert.deepEqual(parseWorkspacePreferences({ version: 1, interfaceLanguage: 'zh' }), { version: 1, interfaceLanguage: 'zh', appearance: 'system' });
  assert.equal(parseWorkspacePreferences({ version: 1, interfaceLanguage: 'en', appearance: 'sepia' }).appearance, 'system');
});

test('the page is dark for Dark, and for System only while the system is dark', () => {
  assert.equal(resolvesDark('dark', false), true);
  assert.equal(resolvesDark('light', true), false);
  assert.equal(resolvesDark('system', true), true);
  assert.equal(resolvesDark('system', false), false);
});
