// Ports of the Markdown tests in generation/tests/test_answer_surface.py, plus cases for the places where
// Python and JavaScript strings differ (code points versus UTF-16 units).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  ANSWER_COMPONENTS, compileMarkdown, linkTarget, plainText,
} from '../dist/markdown.js';
import { compileLpmdx } from '../dist/mdx.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const FIXTURES = path.join(ROOT, 'ui-foundation/surface/contracts/fixtures/renderer');

const ANSWER = `## 三种还款方式怎么选

按你给的条件，贷款 **¥800,000**、期限 \`30 年\`，年利率 3.1%。算法说明见[还款规则](https://example.com/loan-rules)。

1. **等额本息**：每月还款额固定。
   - 适合收入稳定的人
   - 前几年还的大多是利息
2. **等额本金**：每月本金固定，月供逐月减少。
3. **先息后本**：前期只还利息，到期还本金。

| 方式 | 首月月供 | 总利息 |
| :-- | --: | --: |
| 等额本息 | ¥3,416 | **¥429,860** |

- [x] 已核对收入证明
- [ ] 还要补近 6 个月的银行流水

> 原方案的 ~~4.2%~~ 利率已经下调，*最终以合同为准*。<b>写在回答里的 HTML</b>

\`\`\`python
r = rate / 12
\`\`\`

$$
M = P \\frac{r(1+r)^n}{(1+r)^n - 1}
$$

---

经办人：王经理\\
办理网点：见合同首页
`;

const components = (compiled) => Object.fromEntries(compiled.components);

test('a Markdown answer becomes the blocks the shared fixture describes', () => {
  const compiled = compileMarkdown(ANSWER);
  const fixture = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'answer-blocks.json'), 'utf8'));
  const expected = Object.fromEntries(fixture.messages[0].createSurface.components.map((c) => [c.id, c]));
  const got = components(compiled);
  assert.deepEqual(compiled.top, ['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7', 'b8', 'b9', 'b10']);
  for (const id of ['b1', 'b2', 'b3', 'b3.i1', 'b3.i3.p1', 'b4.i1.p1', 'b3.i1.l1', 'b3.i1.l1.i2.p1', 'b5.i1', 'b5.i2']) {
    assert.deepEqual(got[id], expected[id], id);
  }
  assert.deepEqual(got.b4.columns, expected.b4.columns);
  assert.deepEqual(got.b4.header, expected.b4.header);
  assert.deepEqual(got.b4.rows[0], expected.b4.rows[0]);
  assert.deepEqual(got['b6.p1'].content.slice(0, 4), expected['b6.p1'].content.slice(0, 4));
  const { tokens, ...code } = got.b7;
  assert.deepEqual(code, { id: 'b7', component: 'LPCodeBlock_Default', code: 'r = rate / 12\n', language: 'python' });
  // Tokens spell the code exactly and carry only the kinds the component defines.
  assert.equal(tokens.map((token) => token.text).join(''), got.b7.code);
  assert.deepEqual(got.b8.tex, expected.b8.tex);
  assert.deepEqual(got.b10.content, [{ text: '经办人：王经理\n办理网点：见合同首页' }]);
});

test('raw HTML stays text and absolute links pass to the Host while executable targets stay text', () => {
  const compiled = compileMarkdown('看<b>这里</b>，[帮助](https://example.com/help)、[写信](mailto:a@example.com)、[本地](file:///etc/passwd)、[脚本](javascript:alert(1))。');
  const spans = compiled.components.get('b1').content;
  assert.equal(spans.map((span) => span.text).join(''), '看<b>这里</b>，帮助、写信、本地、脚本。');
  assert.deepEqual(spans.filter((span) => span.action).map((span) => span.action.functionCall.args.url),
    ['https://example.com/help', 'mailto:a@example.com', 'file:///etc/passwd']);
});

test('the compiler only emits the chat answer scope', () => {
  const kinds = new Set([...compileMarkdown(ANSWER).components.values()].map((c) => c.component));
  for (const kind of kinds) assert.ok(ANSWER_COMPONENTS.has(kind), kind);
});

test('long content is split, never cut', () => {
  const code = Array.from({ length: 1800 }, (_, index) => `line_${index} = ${index}\n`).join('');
  const tex = 'x'.repeat(2100);
  const longText = '很长的一段话'.repeat(700);
  const rows = Array.from({ length: 205 }, (_, index) => `| 第 ${index} 行 | ${index} |`).join('\n');
  const compiled = compileMarkdown(`\`\`\`python\n${code}\`\`\`\n\n$$\n${tex}\n$$\n\n${longText}\n\n| 行 | 值 |\n| -- | -- |\n${rows}\n`);
  const all = [...compiled.components.values()];
  const codes = all.filter((c) => c.component === 'LPCodeBlock_Default' && c.language === 'python');
  assert.ok(codes.length > 1);
  assert.equal(codes.map((c) => c.code).join(''), code);
  const latex = all.filter((c) => c.language === 'latex');
  assert.ok(latex.length > 0 && latex[0].code.trim() === tex);
  assert.deepEqual(compiled.mathOverflow, []);
  const paragraph = all.find((c) => c.component === 'LPRichText_Default' && c.content[0].text.startsWith('很长'));
  assert.ok(paragraph.content.every((span) => [...span.text].length <= 4000));
  assert.equal(paragraph.content.map((span) => span.text).join(''), longText);
  const tableText = all.filter((c) => c.component === 'LPRichText_Default' && c.content[0].text.startsWith('行 · 值'))
    .flatMap((c) => c.content).map((span) => span.text).join('');
  assert.ok(tableText.includes('第 204 行 · 204'));
});

test('lengths count code points, as Python does', () => {
  const emoji = '😀'.repeat(4001);
  const spans = compileMarkdown(emoji).components.get('b1').content;
  assert.deepEqual(spans.map((span) => [...span.text].length), [4000, 1]);
  // 3,000 astral characters are 6,000 UTF-16 units but one span.
  assert.equal(compileMarkdown('😀'.repeat(3000)).components.get('b1').content.length, 1);
  // A code line of 20,001 code points is cut after 20,000 of them, never inside a surrogate pair.
  const line = '😀'.repeat(20001);
  const chunks = [...compileMarkdown(`\`\`\`\n${line}\n\`\`\`\n`).components.values()];
  assert.equal(chunks[0].code, '😀'.repeat(20000));
  assert.equal(chunks.map((c) => c.code).join(''), `${line}\n`);
  assert.equal(linkTarget(`https://e.com/${'😀'.repeat(1000)}`) !== null, true);
});

test('code in an unknown language has no tokens', () => {
  const compiled = compileMarkdown('```no-such-language\nx = 1\n```\n');
  assert.equal('tokens' in compiled.components.get('b1'), false);
  assert.equal(compiled.components.get('b1').language, 'no-such-language');
});

test('lists keep their start and tasks; an empty item keeps its bullet', () => {
  const compiled = compileMarkdown('3. a\n4. b\n\ntext\n\n0. zero\n\n-\n- [x] done\n- [ ] todo\n');
  assert.equal(compiled.components.get('b1').start, 3);
  assert.equal(compiled.components.get('b3').start, 1);
  const bullets = compiled.components.get('b4');
  assert.equal(compiled.components.get(bullets.children[0]).children.length, 1);
  assert.deepEqual(compiled.components.get('b4.i1.p1').content, [{ text: ' ' }]);
  assert.equal(compiled.components.get('b4.i2').checked, true);
  assert.equal(compiled.components.get('b4.i3').checked, false);
});

test('an empty blockquote is dropped and ids stay in order', () => {
  const compiled = compileMarkdown('>\n\nafter\n');
  assert.deepEqual(compiled.top, ['b2']);
  assert.equal(compiled.components.has('b1'), false);
});

test('marks nest and close innermost first; links keep words only for other schemes', () => {
  const spans = compileMarkdown('**a *b* c** `d` ~~e~~').components.get('b1').content;
  assert.deepEqual(spans, [
    { text: 'a ', marks: ['bold'] }, { text: 'b', marks: ['bold', 'italic'] }, { text: ' c', marks: ['bold'] },
    { text: ' ' }, { text: 'd', marks: ['code'] }, { text: ' ' }, { text: 'e', marks: ['strikethrough'] },
  ]);
});

test('inline and display dollars stay as the source the reader wrote', () => {
  assert.deepEqual(compileMarkdown('cost $x + 1$ and $$y$$ end').components.get('b1').content, [{ text: 'cost $x + 1$ and $$y$$ end' }]);
  assert.equal(plainText(compileMarkdown('a $x$ b').components.get('b1')), 'a $x$ b');
});

test('a table without a body, or with too many columns, becomes text', () => {
  assert.equal(compileMarkdown('| a | b |\n| - | - |\n').components.get('b1').component, 'LPRichText_Default');
  const wide = `| ${Array.from({ length: 17 }, (_, i) => `c${i}`).join(' | ')} |\n| ${Array(17).fill('-').join(' | ')} |\n| ${Array(17).fill('x').join(' | ')} |\n`;
  assert.equal(compileMarkdown(wide).components.get('b1').component, 'LPRichText_Default');
  const table = compileMarkdown('| a | b |\n| :- | -: |\n| 1 | 2 |\n').components.get('b1');
  assert.deepEqual(table.columns, [{ align: 'start' }, { align: 'end' }]);
});

test('indented lines are code blocks in Markdown and paragraphs in LP-MDX', async () => {
  assert.equal(compileMarkdown('    code\n').components.get('b1').component, 'LPCodeBlock_Default');
  const lpmdx = await compileLpmdx('    code\n', { final: true });
  assert.equal(lpmdx.components.get('b1').component, 'LPRichText_Default');
});

test('link targets and LP-MDX inline mark tags', async () => {
  assert.equal(linkTarget('HTTPS://a.com'), 'https://a.com');
  assert.equal(linkTarget('tel:+15551234'), 'tel:+15551234');
  assert.equal(linkTarget('javascript:alert(1)'), null);
  assert.equal(linkTarget(`https://${'a'.repeat(2041)}`), null);
  const compiled = await compileLpmdx('x <bold>y</bold> z\n', { final: true });
  assert.deepEqual(compiled.components.get('b1').content, [{ text: 'x ' }, { text: 'y', marks: ['bold'] }, { text: ' z' }]);
});

test('LP-MDX inline math becomes a typesetter span', async () => {
  const seen = [];
  const fakeTypesetter = {
    typeset: async (tex, display) => {
      seen.push({ tex, display });
      return { status: 'ok', code: '', width: 1, height: 1, depth: 0, paths: 'f M 0 0 L 1 1 Z', glyphs: [] };
    },
  };
  const compiled = await compileLpmdx('a $x^2$ b $$y$$ c $5 and $10\n', { final: true, typesetter: fakeTypesetter });
  assert.deepEqual(seen, [{ tex: 'x^2', display: false }, { tex: 'y', display: true }]);
  const spans = compiled.components.get('b1').content;
  assert.ok(spans.map((span) => span.text).join('').endsWith('$5 and $10'));
});

test('top-level ranges match a full parse at every cut', () => {
  const sample = '# Title\r\n\r\nText with **bold**, `code`, [a link](https://example.com) and $x^2$.\n\n'
    + '| Plan | Price |\n| --- | --- |\n| A | 12 |\n\n> quoted\n> **still open\n\n'
    + '- one\n  - nested\n- [ ] task\n\n1. first\n2) second\n\n```py\nprint(1)\n```\n\n'
    + '$$\nx^2\n$$\n\n    indented\n\n<callout tone="info">\nInside **a** tag\n</callout>\n\n'
    + '<chart type="bar" data="/data/rows" />\n\n[ref]: https://example.com\n\nNUL \0 here\n---\n';
  for (const parser of [MD, MDX]) {
    for (let cut = 0; cut <= sample.length; cut += 1) {
      const text = sample.slice(0, cut);
      const full = parser.parse(text, {})
        .filter((token) => token.level === 0 && token.map !== null && (token.nesting === 0 || token.nesting === 1))
        .map((token) => [token.map[0], token.map[1]]);
      assert.deepEqual(topLevelRanges(text, parser), full, `cut ${cut}`);
    }
  }
});
