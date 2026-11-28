// Ported from generation/tests/test_answer_guide.py. The tag reference is rendered from TAG_ATTRS; the
// exact text is pinned against the Python guide by the `authoring_guide` parity case.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { authoringGuide, authoringGuideSha256 } from '../dist/guide.js';
import { BLOCK_TAGS, KNOWN_TAGS, TAG_ATTRS, TONES, compileLpmdx } from '../dist/mdx.js';
import { defaultScriptChecker } from '../dist/scripts.js';
import { REPO, action, noMath, passingScripts } from './helpers.mjs';

const section = (title) => {
  const text = authoringGuide();
  const start = text.indexOf(`## ${title}\n`);
  return text.slice(start + title.length + 4, text.indexOf('\n## ', start + 1)).trim().split('\n');
};

/** What the rendered guide says each tag takes, read from its text alone. */
function guideTags() {
  const tags = {};
  let shared = [];
  let sharedTags = [];
  for (const line of section('Tags').slice(1)) {
    if (!line.startsWith('- ')) {
      shared = [];
      sharedTags = [];
      if (line.includes(' all take: ')) {
        const [head, listing] = line.split(' all take: ');
        sharedTags = head.slice(head.lastIndexOf('. ') + 2).split(',').map((name) => name.trim());
        shared = attributeNames(listing);
        for (const tag of sharedTags) tags[tag] = [...shared];
      }
      continue;
    }
    const body = line.slice(2).replace(/ \([^()]*\)$/, '');
    const split = body.indexOf(': ');
    const names = split < 0 ? body : body.slice(0, split);
    const own = split < 0 ? [] : attributeNames(body.slice(split + 2));
    for (const tag of names.split(',').map((name) => name.trim())) {
      assert.ok(!(tag in tags) || sharedTags.includes(tag), `${tag} is listed twice`);
      tags[tag] = sharedTags.includes(tag) ? [...shared, ...own] : own;
    }
  }
  return tags;
}

function attributeNames(listing) {
  const names = listing.replace(/'[^']*'|"[^"]*"/g, '').split(/\s+/).filter(Boolean).map((token) => token.split('=')[0]);
  for (const name of names) assert.match(name, /^[A-Za-z][A-Za-z-]*$/);
  assert.equal(new Set(names).size, names.length, 'an attribute is listed twice');
  return names;
}

test('every tag the compiler knows is in the guide once and no other', () => {
  assert.deepEqual(Object.keys(guideTags()).sort(), [...KNOWN_TAGS].sort());
});

test('every drawn attribute is in the guide and nothing else is', () => {
  const read = guideTags();
  for (const tag of [...KNOWN_TAGS].sort()) {
    const expected = Object.entries(TAG_ATTRS[tag]).filter(([name, rule]) => rule.drawn && !rule.alias && name !== 'visible').map(([name]) => name);
    assert.deepEqual([...read[tag]].sort(), expected.sort(), tag);
  }
});

test('attributes the renderers ignore are left out so a model is not taught them', () => {
  const read = guideTags();
  const ignored = Object.entries(TAG_ATTRS).flatMap(([tag, spec]) => Object.entries(spec).filter(([, rule]) => !rule.drawn).map(([name]) => `${tag}.${name}`));
  assert.deepEqual(ignored.sort(), ['Link.title', 'badge.pill', 'chart.height', 'label.htmlFor', 'pie-chart.height',
    'radio-group.direction', 'table-cell.header', 'table-section.rowDivider']);
  for (const key of ignored) {
    const [tag, name] = key.split('.');
    assert.ok(!read[tag].includes(name), key);
  }
});

test('visible is described once with the block tags that do not take it', () => {
  const without = [...BLOCK_TAGS].filter((tag) => !('visible' in TAG_ATTRS[tag])).sort();
  assert.deepEqual(without, ['follow-up', 'option', 'popover-content', 'popover-trigger', 'radio', 'segment', 'svg', 'table-cell',
    'table-row', 'table-section']);
  const rule = authoringGuide().split('\n').find((line) => line.startsWith('- `visible='));
  assert.ok(rule.endsWith(`except ${without.map((tag) => `\`${tag}\``).join(', ')}.`));
  assert.ok(Object.values(guideTags()).every((names) => !names.includes('visible')));
});

test('a tone list is written once as <tone>', () => {
  assert.ok(authoringGuide().includes(`<tone> is ${TONES.join('|')}.`));
});

test('every example is in the guide and compiles with no diagnostics', async () => {
  const actions = [action('choose_plan', 'low', 'component', { plan: { type: 'string' } }, ['plan']),
    action('book_table', 'low', 'component', { date: { type: 'string' }, guests: { type: 'integer' } }, ['date', 'guests'])];
  const data = { sales: [{ month: 'Jan', revenue: 120 }, { month: 'Feb', revenue: 150 }, { month: 'Mar', revenue: 170 }] };
  const examples = [...authoringGuide().matchAll(/```lp-mdx\n([\s\S]*?)\n```/g)].map((match) => match[1]);
  assert.equal(examples.length, 3);
  for (const text of examples) {
    const compiled = await compileLpmdx(text, { final: true, actions, data, scripts: passingScripts, typesetter: noMath });
    assert.deepEqual(compiled.diagnostics, [], text.split(/\s/)[0]);
    assert.ok(compiled.components.size > 0);
  }
});

test('the guide is the same text on every call, hashed over its UTF-8 bytes', () => {
  assert.equal(authoringGuide(), authoringGuide());
  assert.equal(authoringGuideSha256(), createHash('sha256').update(Buffer.from(authoringGuide(), 'utf8')).digest('hex'));
});

test('the guide stays lean', () => {
  assert.ok(authoringGuide().length < 12_000);
});

test('the guide sha is stable and equals the one the Python compiler recorded', () => {
  const dir = path.join(REPO, 'generation/answer/test/parity/authoring_guide');
  const [file] = fs.readdirSync(dir).filter((name) => name.endsWith('.json'));
  const { sha256, text } = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')).expected.ok;
  assert.equal(authoringGuide(), text);
  assert.equal(authoringGuideSha256(), sha256);
  assert.equal(authoringGuideSha256(), authoringGuideSha256());
});

test('the examples programs pass the real checker', async (t) => {
  const checker = defaultScriptChecker();
  if ((await checker.check('function App() { return <Text>x</Text>; }')).status === 'unavailable') return t.skip('the Aegis checker is unavailable');
  const examples = [...authoringGuide().matchAll(/```lp-mdx\n([\s\S]*?)\n```/g)].map((match) => match[1]).filter((text) => text.includes('<script-block'));
  assert.ok(examples.length > 0);
  for (const text of examples) {
    const compiled = await compileLpmdx(text, { final: true, data: {}, scripts: checker, typesetter: noMath });
    assert.deepEqual(compiled.diagnostics, []);
    assert.ok(compiled.scripts.size > 0);
  }
});

test('the components named for programs are ones the Aegis guide describes', () => {
  const aegis = fs.readFileSync(path.join(REPO, 'generation/aegis-check/src/aegis-ui/authoring-guide.md'), 'utf8');
  const table = aegis.split('### Ready-made components')[1].split('<!--')[0];
  const described = new Set([...table.matchAll(/^\| `([A-Z][A-Za-z]+)`(?:, `([A-Z][A-Za-z]+)`)?/gm)].flatMap((m) => [m[1], m[2]]).filter(Boolean));
  const line = authoringGuide().split('\n').find((text) => text.startsWith('- `<script-block'));
  const named = [...line.split('and the components ')[1].split(';')[0].matchAll(/`([A-Z][A-Za-z]+)`/g)].map((m) => m[1]);
  assert.ok(named.length >= 10);
  for (const name of named) assert.ok(described.has(name), name);
});
