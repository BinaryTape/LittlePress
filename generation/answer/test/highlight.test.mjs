import assert from 'node:assert/strict';
import test from 'node:test';

import { MAX_TOKENS, codeTokens } from '../dist/highlight.js';

const KINDS = new Set(['comment', 'type', 'keyword', 'string', 'number', 'function', 'variable', 'operator', 'punctuation', 'plain']);

test('tokens spell the code exactly and use the ten kinds', () => {
  const code = 'def add(a, b):\n    # sum\n    return a + b * 2 + len("x")\n';
  const tokens = codeTokens(code, 'python');
  assert.ok(tokens && tokens.length > 1);
  assert.equal(tokens.map((token) => token.text).join(''), code);
  for (const token of tokens) assert.ok(KINDS.has(token.kind), token.kind);
  const kinds = new Map(tokens.map((token) => [token.text, token.kind]));
  assert.equal(kinds.get('# sum'), 'comment');
  assert.equal(kinds.get('2'), 'number');
  assert.ok(tokens.some((token) => token.kind === 'keyword' && token.text.includes('def')));
  assert.ok(tokens.some((token) => token.kind === 'string' && token.text.includes('"x"')));
});

test('adjacent tokens of one kind are merged', () => {
  const tokens = codeTokens('const a = 1;\nconst b = "s";\n', 'javascript');
  for (let index = 1; index < tokens.length; index += 1) assert.notEqual(tokens[index].kind, tokens[index - 1].kind);
});

test('html entities are restored and the language is case-insensitive', () => {
  const code = 'if (a < b && c > "d") {}\n';
  const tokens = codeTokens(code, 'JavaScript');
  assert.equal(tokens.map((token) => token.text).join(''), code);
});

test('the common set and the registered extras highlight; other highlight.js languages are drawn plain', () => {
  for (const [code, language] of [['FROM node:24\nRUN npm ci\n', 'dockerfile'], ['\\frac{a}{b}\n', 'tex'], ['fn main() {}\n', 'rs']]) {
    const tokens = codeTokens(code, language);
    assert.ok(tokens && tokens.length > 1, language);
    assert.equal(tokens.map((token) => token.text).join(''), code);
  }
  // Brainfuck ships with highlight.js but is not registered, so its block has no tokens.
  assert.equal(codeTokens('++[>+<-]\n', 'brainfuck'), null);
});

test('an unknown or missing language gives no tokens', () => {
  assert.equal(codeTokens('x', 'not-a-language'), null);
  assert.equal(codeTokens('x', null), null);
  assert.equal(codeTokens('x', ''), null);
});

test('more than MAX_TOKENS tokens gives none', () => {
  assert.equal(MAX_TOKENS, 8000);
  const code = Array.from({ length: MAX_TOKENS }, (_, index) => `${index} "s"`).join('\n');
  assert.equal(codeTokens(code, 'python'), null);
});

test('callers cannot corrupt the cache', () => {
  const first = codeTokens('let x = 1', 'javascript');
  first[0].text = 'changed';
  assert.equal(codeTokens('let x = 1', 'javascript').map((token) => token.text).join(''), 'let x = 1');
});
