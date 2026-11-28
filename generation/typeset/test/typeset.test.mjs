import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { MAX_ITEMS, MAX_TEX_LENGTH, createTypesetter } from '../src/typeset.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const NUMBER = '-?\\d+(?:\\.\\d+)?';
const F_ELEMENT = new RegExp(`^f(?: (?:M|L) ${NUMBER} ${NUMBER}| C(?: ${NUMBER}){6}| Z)+$`);
const G_ELEMENT = new RegExp(`^g [A-Za-z0-9]+-[A-Za-z]+\\.[0-9a-f]+ ${NUMBER} ${NUMBER}(?: ${NUMBER})?$`);
const CJK_FONT = process.env.LITTLEPRESS_MATH_CJK_FONT;

const typesetter = await createTypesetter({ cjkFont: path.join(ROOT, 'missing-font.otf') });

test('a formula is filled paths and glyph references in em, with each glyph outline once', () => {
  const result = typesetter.typeset('x=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}', true);
  assert.equal(result.status, 'ok');
  assert.ok(result.width > 4 && result.height > 0.9 && result.depth > 0.6, JSON.stringify(result));
  const elements = result.paths.split('|');
  for (const element of elements) assert.ok(F_ELEMENT.test(element) || G_ELEMENT.test(element), element);
  // The fraction bar and the vinculum are inline rectangles; the radical sign is a path.
  assert.ok(elements.filter((element) => element.startsWith('f ')).length >= 2);
  const named = new Set(elements.filter((element) => element.startsWith('g ')).map((element) => element.split(' ')[1]));
  assert.deepEqual(new Set(Object.keys(result.glyphs)), named);
  for (const outline of Object.values(result.glyphs)) assert.match(outline, F_ELEMENT);
  // `b` appears twice but its outline is shipped once.
  assert.equal(elements.filter((element) => element.startsWith('g Math-Italic.62 ')).length, 2);
});

test('script glyphs carry their scale; numbers are rounded to 0.01 em', () => {
  const result = typesetter.typeset('x^2', false);
  assert.equal(result.paths, 'g Math-Italic.78 0 0.81|g Main-Regular.32 0.57 0.45 0.7');
  assert.deepEqual([result.width, result.height, result.depth], [0.972, 0.814, 0]);
});

test('limits apply before outlines are expanded', () => {
  assert.deepEqual(typesetter.typeset('x'.repeat(MAX_TEX_LENGTH + 1), true), { status: 'limit', code: 'TEX_LENGTH' });
  // 318 characters that lay out 1500 glyphs.
  const many = `\\def\\a{xxxxxxxxxx}${'\\a'.repeat(150)}`;
  assert.ok(many.length < MAX_TEX_LENGTH && 1500 > MAX_ITEMS);
  assert.deepEqual(typesetter.typeset(many, true), { status: 'limit', code: 'ITEMS' });
});

test('refused input says why with a code, never with the TeX', () => {
  const cases = [
    ['\\frac{a', 'PARSE_ERROR'],
    ['\\def\\x{\\x\\x}\\x', 'EXPANSION_LIMIT'],
    ['\\def\\a{aaaaaaaaaa}\\def\\b{\\a\\a\\a\\a\\a\\a\\a\\a\\a\\a}\\def\\c{\\b\\b\\b\\b\\b\\b\\b\\b\\b\\b}\\def\\d{\\c\\c\\c\\c\\c\\c\\c\\c\\c\\c}\\d\\d\\d\\d\\d\\d\\d\\d\\d\\d', 'EXPANSION_LIMIT'],
    [`${'\\frac{'.repeat(200)}a${'}{b}'.repeat(200)}`, 'TEX_LENGTH'],
    [`${'\\frac{'.repeat(50)}a${'}{b}'.repeat(50)}`, 'RECURSION_LIMIT'],
    ['   ', 'EMPTY'],
  ];
  for (const [tex, code] of cases) {
    const result = typesetter.typeset(tex, true);
    assert.equal(result.code, code, tex.slice(0, 40));
    assert.notEqual(result.status, 'ok');
    assert.deepEqual(Object.keys(result).sort(), ['code', 'status']);
  }
});

test('an indexed root is refused until RaTeX lays it out like KaTeX', () => {
  for (const tex of ['\\sqrt[3]{x+1}', 'a+\\sqrt [n]{b}']) {
    assert.deepEqual(typesetter.typeset(tex, false), { status: 'unsupported', code: 'INDEXED_ROOT' });
  }
  assert.equal(typesetter.typeset('\\sqrt{x}', false).status, 'ok');
});

test('CJK text needs the CJK font', () => {
  assert.equal(typesetter.cjkAvailable, false);
  assert.deepEqual(typesetter.typeset('\\text{面积}=\\pi r^2', false), { status: 'unavailable', code: 'NO_CJK_FONT' });
});

test('CJK text is drawn with the configured font', { skip: !CJK_FONT || !fs.existsSync(CJK_FONT) }, async () => {
  const withFont = await createTypesetter({ cjkFont: CJK_FONT });
  const result = withFont.typeset('\\text{面积}=\\pi r^2', false);
  assert.equal(result.status, 'ok');
  assert.match(result.paths, /^g CJK-Regular\.9762 0 0\.92\|g CJK-Regular\.79ef 1 0\.92\|/);
  assert.match(result.glyphs['CJK-Regular.9762'], F_ELEMENT);
});

function worker(env = {}) {
  const child = spawn(process.execPath, [path.join(ROOT, 'scripts/worker.mjs')], { env: { PATH: process.env.PATH, ...env }, stdio: ['pipe', 'pipe', 'ignore'] });
  let buffer = '';
  const lines = [];
  const waiters = [];
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      lines.push(JSON.parse(buffer.slice(0, index)));
      buffer = buffer.slice(index + 1);
      while (waiters.length && lines.length) waiters.shift()(lines.shift());
    }
  });
  return { child, next: () => (lines.length ? Promise.resolve(lines.shift()) : new Promise((resolve) => waiters.push(resolve))) };
}

test('the worker answers one JSON line per request, in order', async () => {
  const { child, next } = worker({ LITTLEPRESS_MATH_CJK_FONT: path.join(ROOT, 'missing-font.otf') });
  assert.deepEqual(await next(), { ready: true, engine: 'ratex-wasm 0.1.16', cjk: false });
  child.stdin.write('{"id":1,"tex":"x^2","display":false}\nnot json\n{"id":2,"tex":"\\\\frac{a","display":true}\n');
  const first = await next();
  assert.equal(first.id, 1);
  assert.equal(first.status, 'ok');
  assert.deepEqual(await next(), { id: null, status: 'invalid', code: 'BAD_REQUEST' });
  assert.deepEqual(await next(), { id: 2, status: 'invalid', code: 'PARSE_ERROR' });
  const closed = new Promise((resolve) => child.on('exit', resolve));
  child.stdin.end();
  assert.equal(await closed, 0);
});
