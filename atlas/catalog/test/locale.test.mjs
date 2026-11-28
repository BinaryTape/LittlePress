import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { hasMessage, normalizePreviewLanguage, translate, translateApiError } from '../lab/locale.ts';

test('stored preview language is validated independently', () => {
  assert.equal(normalizePreviewLanguage('en'), 'en');
  assert.equal(normalizePreviewLanguage('zh'), 'zh');
  assert.equal(normalizePreviewLanguage('javascript:bad'), 'en');
  assert.equal(normalizePreviewLanguage(null), 'en');
});

test('translate fills placeholders and falls back to Chinese, then to the key', () => {
  assert.equal(translate('en', 'previewLanguage'), 'Preview language');
  assert.equal(translate('zh', 'propValueCount', { count: 3 }), '3 个可选值');
  assert.equal(translate('en', 'noSuchKey'), 'noSuchKey');
});

// The Playground's /atlas/ page checks the keys it uses itself (playground/web/tests); here only
// the keys these modules produce: data-shapes.ts names its row keys and browse-navigation.ts the
// keys for several filters, through objects and strings rather than t('…') literals.
test('every message key the Atlas modules produce exists in both interface languages', () => {
  const shapes = fs.readFileSync(new URL('../lab/data-shapes.ts', import.meta.url), 'utf8');
  const browse = fs.readFileSync(new URL('../lab/browse-navigation.ts', import.meta.url), 'utf8');
  const keys = new Set([
    ...[...shapes.matchAll(/'(data[A-Z]\w*)'/g)].map(match => match[1]),
    ...[...browse.matchAll(/'((?:list|availableIn)[A-Z]\w*)'/g)].map(match => match[1]),
  ]);
  for (const key of ['dataTypeListOf', 'dataCountRange', 'listSeparator', 'listAnd', 'availableInBoth', 'availableInAll']) {
    assert.ok(keys.has(key), `the key scan no longer finds ${key}`);
  }
  for (const key of keys) {
    // translate() hides a gap: a missing key renders as the key itself, a missing English entry as Chinese.
    assert.ok(hasMessage('zh', key), `zh is missing ${key}`);
    assert.ok(hasMessage('en', key), `en is missing ${key}`);
  }
});

test('translateApiError maps Lab API error codes in both Chinese and English', () => {
  assert.match(translateApiError('zh', 'source_unavailable'), /Atlas 数据暂时不可用/);
  assert.match(translateApiError('en', 'source_unavailable'), /Atlas data is temporarily unavailable/);
  assert.match(translateApiError('zh', 'network_error'), /无法连接 Atlas Lab 服务/);
  assert.match(translateApiError('en', 'network_error'), /Could not connect to the Atlas Lab service/);
  assert.match(translateApiError('zh', 'invalid_response'), /无法读取的数据/);
  assert.match(translateApiError('en', 'invalid_response'), /unreadable data/);
  assert.equal(translateApiError('zh', 'request_failed', 502), 'Atlas Lab 请求失败（502）。');
  assert.equal(translateApiError('en', 'request_failed', 502), 'Atlas Lab request failed (502).');
  assert.equal(translateApiError('zh', 'unknown_code'), translate('zh', 'startService'));
  assert.equal(translateApiError('en', null), translate('en', 'startService'));
  for (const key of [
    'apiErrorSourceUnavailable',
    'apiErrorNetwork',
    'apiErrorInvalidResponse',
    'apiErrorLocalOnly',
    'apiErrorSameOriginOnly',
    'apiErrorReadOnly',
    'apiErrorRequestFailed',
  ]) {
    assert.ok(hasMessage('zh', key), `zh is missing ${key}`);
    assert.ok(hasMessage('en', key), `en is missing ${key}`);
  }
});
