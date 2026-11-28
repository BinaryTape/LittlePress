import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanPastedKey } from '../src/shared/providerGuide.ts';

test('a pasted key arrives as what was meant: a whole .env line, quotes and line breaks removed', () => {
  assert.equal(cleanPastedKey('  AIzaSy1234567890  '), 'AIzaSy1234567890');
  assert.equal(cleanPastedKey('GEMINI_API_KEY=AIzaSy1234567890'), 'AIzaSy1234567890');
  assert.equal(cleanPastedKey('export OPENAI_API_KEY="sk-proj-1234567890"'), 'sk-proj-1234567890');
  assert.equal(cleanPastedKey("DEEPSEEK_API_KEY='sk-1234567890'"), 'sk-1234567890');
  assert.equal(cleanPastedKey('Bearer sk-1234567890'), 'sk-1234567890');
  assert.equal(cleanPastedKey('sk-1234\n567890'), 'sk-1234567890');
  assert.equal(cleanPastedKey('`AIzaSy1234567890`'), 'AIzaSy1234567890');
  assert.equal(cleanPastedKey(''), '');
});

