// Inputs that used to overflow the native compiler's stack and end the whole process (exit 139),
// or made `checkUiProgram` throw. Kept in their own file: a regression ends this file's process
// and is reported as this file failing, without taking the other checker tests with it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { checkUiProgram, compileUiProgram, UI_CHAIN_LIMIT, UI_NESTING_LIMIT } from '@littlepress/generation-aegis-check/ui';

const inExpression = body => `function App() { const value = ${body}; return <p>x</p>; }`;
const deep = {
  'parentheses, 6 KB': inExpression('('.repeat(3000) + '1' + ')'.repeat(3000)),
  'parentheses, 12 KB': inExpression('('.repeat(6000) + '1' + ')'.repeat(6000)),
  'array brackets, 6 KB': inExpression('['.repeat(3000) + '1' + ']'.repeat(3000)),
  'object literals': inExpression('{ a: '.repeat(3000) + '1' + ' }'.repeat(3000)),
  'JSX elements, 6000 levels': `function App() { return ${'<b>'.repeat(6000)}x${'</b>'.repeat(6000)}; }`,
  'JSX elements, 7000 levels': `function App() { return ${'<b>'.repeat(7000)}x${'</b>'.repeat(7000)}; }`,
  'type arguments': inExpression('null as ' + 'A<'.repeat(6000) + 'B' + '>'.repeat(6000)),
  'template literals': inExpression('`${'.repeat(3000) + '1' + '}`'.repeat(3000)),
  'closing brackets hidden in strings': inExpression('(")" + '.repeat(6000) + '1' + ')'.repeat(6000)),
  'conditional operators': inExpression('a ? b : '.repeat(20000) + 'c'),
  'assignments': inExpression('a = '.repeat(20000) + '1'),
  'arrow functions': inExpression('x => '.repeat(20000) + '1'),
  'exponents': inExpression('2 ** '.repeat(20000) + '2'),
  'new': inExpression('new '.repeat(20000) + 'A'),
  'calls on a call': inExpression('f' + '()'.repeat(60000)),
  'tagged templates on a template': inExpression('f' + '``'.repeat(60000)),
  'if without a block': `function App() { ${'if (a) '.repeat(20000)}; return <p>x</p>; }`,
  'labels': `function App() { ${'a: '.repeat(40000)}; return <p>x</p>; }`,
};

test('a source nested beyond the limit is refused before the compiler sees it', async () => {
  for (const [name, source] of Object.entries(deep)) {
    const result = await checkUiProgram({ source });
    assert.equal(result.status, 'invalid', name);
    assert.deepEqual(result.diagnostics.map(item => [item.phase, item.code]), [['source', 'SOURCE_BUDGET']], name);
    assert.equal(result.compiled, undefined, name);
    assert.equal(result.smoke, undefined, name);
  }
});

test('the refusal points at where the limit was passed', async () => {
  const source = 'function App() {\n  const value = ' + '('.repeat(1000) + '1' + ')'.repeat(1000) + ';\n  return <p>x</p>;\n}';
  const [diagnostic] = (await checkUiProgram({ source })).diagnostics;
  assert.equal(diagnostic.line, 2);
  assert.equal(diagnostic.column, '  const value = '.length + UI_NESTING_LIMIT + 1);
});

test('ordinary nesting well below the limit still compiles and runs', async () => {
  for (const source of [
    inExpression('('.repeat(300) + '1' + ')'.repeat(300)),
    inExpression('null as ' + 'A<'.repeat(200) + 'B' + '>'.repeat(200)),
    inExpression('[' + Array.from({ length: 2000 }, (_, index) => `{ id: ${index}, label: "(${index}]" }`).join(', ') + ']'),
    // Brackets in comments, strings, regular expressions and JSX text are not nesting.
    `// ${'('.repeat(2000)}\n/* ${'['.repeat(2000)} */\nfunction App() { const s = "${'{'.repeat(2000)}", r = /${'\\('.repeat(600)}/; return <p>Don't ${'('.repeat(600)} {s.length + String(r).length}</p>; }`,
    'const pick = <T,>(items: T[]): T => items[0];\nfunction App() { return <p>{pick([1, 2]) < 2 ? "a" : "b"}</p>; }',
  ]) {
    const result = await checkUiProgram({ source });
    assert.equal(result.status, 'ok', `${source.slice(0, 120)}\n${JSON.stringify(result.diagnostics)}`);
  }
});

test('a long member chain is walked without a recursive stack', () => {
  const result = compileUiProgram(inExpression('globalThis' + '.a'.repeat(60000)));
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
});

test('a program written without semicolons is not taken for a chain', async () => {
  const lines = (count, make) => Array.from({ length: count }, (_, index) => make(index)).join('\n');
  for (const [name, body] of Object.entries({
    '300 typed declarations': lines(300, index => `const v${index}: number = ${index}`),
    '600 declarations': lines(600, index => `const v${index} = ${index}`),
    '600 comparisons': lines(600, index => `const c${index} = ${index} < ${index + 1}`),
    'a switch with 600 cases': `function pick(key: number) {\n  switch (key) {\n${lines(600, index => `    case ${index}: return ${index}`)}\n  }\n}`,
  })) {
    const result = await checkUiProgram({ source: `${body}\nfunction App() { return <p>x</p> }` });
    assert.equal(result.status, 'ok', `${name}: ${JSON.stringify(result.diagnostics.filter(item => item.severity === 'error'))}`);
  }
});

test('a chain is counted against its own limit', () => {
  const assignments = count => inExpression('a = '.repeat(count) + '1');
  assert.equal(compileUiProgram(`let a;\n${assignments(UI_CHAIN_LIMIT - 8)}`).diagnostics.some(item => item.code === 'SOURCE_BUDGET'), false);
  const refused = compileUiProgram(`let a;\n${assignments(UI_CHAIN_LIMIT + 8)}`);
  assert.deepEqual(refused.diagnostics.map(item => item.code), ['SOURCE_BUDGET']);
  assert.match(refused.diagnostics[0].message, new RegExp(`More than ${UI_CHAIN_LIMIT} `));
});
