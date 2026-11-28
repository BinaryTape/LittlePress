// Ported from generation/tests/test_answer_scripts.py: script blocks and svg through the LP-MDX compiler.
// Not ported (Python subprocess plumbing, no equivalent in the in-process checker): the fake `ui-check`
// child process, its timeout/crash/missing-node cases, CHECK_DIR_VARIABLE and directory discovery, and
// "a checker receives only PATH from the environment". The checker-level timeout, caching and
// unavailable-is-asked-again behavior are covered in scripts.test.mjs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { compileAnswerArtifact } from '../dist/artifact.js';
import { compileAnswer } from '../dist/compiler.js';
import { AEGIS } from '../dist/mdx.js';
import { MAX_PROGRAM_BYTES, defaultScriptChecker } from '../dist/scripts.js';
import { AnswerStream, compilePartial } from '../dist/streaming.js';
import { svgProgram } from '../dist/svg.js';
import { CATALOG, REPO, action, noMath } from './helpers.mjs';

const PIN = 'a'.repeat(64);
const sha = (data) => createHash('sha256').update(data).digest('hex');
const enc = (text) => new TextEncoder().encode(text);

/** Passes every program; records each program checked. Like the real checker it keeps each verdict by
 * program, so one program is checked once however often the text is compiled. */
class Recording {
  constructor(verdict = 'ok') {
    this.verdict = verdict;
    this.checked = [];
    this.cache = new Map();
  }
  async check(program) {
    const known = this.cache.get(program);
    if (known) return known;
    this.checked.push(program);
    const result = this.verdictFor(program);
    if (result.status !== 'unavailable') this.cache.set(program, result);
    return result;
  }
  verdictFor(program) {
    if (this.verdict !== 'ok') return { status: this.verdict, code: this.verdict === 'invalid' ? 'PARSE_ERROR' : '' };
    return {
      status: 'ok', code: '', compiled: enc(`;compiled(${sha(program)});`),
      runtime: { id: 'aegis-quickjs-ui', version: '2.0.0', manifest_sha256: PIN },
    };
  }
}

/** Stands in for the child-process checker: INVALID in the program makes it refuse. */
class Fake extends Recording {
  verdictFor(program) {
    if (program.includes('INVALID')) return { status: 'invalid', code: 'PARSE_ERROR' };
    return {
      status: 'ok', code: '', compiled: enc(`;compiled(${JSON.stringify(program)});`),
      runtime: { id: 'aegis-quickjs-ui', version: '2.0.0', manifest_sha256: PIN },
    };
  }
}

const PROGRAM = `function App() {
  const [n, setN] = useState(0);
  return <Button onClick={() => setN(n + 1)}>{\`Tapped \${n}\`}</Button>;
}`;
const block = (program = PROGRAM, fallback = 'A button that counts taps.', extra = '') =>
  `<script-block fallback="${fallback}"${extra}>\n${program}\n</script-block>`;

const compile = (text, scripts, { final = true, actions } = {}) => compilePartial(text, { final, format: 'lp-mdx', scripts, typesetter: noMath, actions });
const blocks = (compiled) => compiled.ordered().filter((component) => component.component === AEGIS);
const codes = (compiled) => compiled.diagnostics.map((d) => d.code);
const words = (compiled) => compiled.ordered().flatMap((c) => (c.content ?? []).map((span) => String(span.text))).join(' ');
const flat = (compiled) => words(compiled).split(/\s+/).filter(Boolean).join(' ');
const squash = (text) => text.split(/\s+/).filter(Boolean).join(' ');

test('a script block that passes becomes an aegis block with its program alongside', async () => {
  const compiled = await compile(`Try it:\n\n${block(PROGRAM, 'A button that counts taps.', ' maxHeight="320"')}\n\nDone.`, new Fake());
  const [aegis] = blocks(compiled);
  assert.deepEqual(compiled.diagnostics, []);
  assert.deepEqual(aegis.fallback, { strategy: 'replace_with_text', text: 'A button that counts taps.' });
  assert.equal(aegis.maxHeight, 320);
  assert.ok(!('title' in aegis) && !('chrome' in aegis));
  const { artifact } = aegis;
  assert.deepEqual(artifact.runtime, { id: 'aegis-quickjs-ui', version: '2.0.0', manifest_sha256: PIN });
  assert.deepEqual([artifact.inputs, artifact.outputs, artifact.required_actions, artifact.client_effects], [{}, {}, [], []]);
  assert.equal(artifact.fallback.text, 'A button that counts taps.');
  // The program is taken verbatim, and its compiled bytes travel beside the surface, not in it.
  const program = compiled.scripts.get(artifact.source.asset_key);
  assert.deepEqual(Buffer.from(program), Buffer.from(`;compiled(${JSON.stringify(`\n${PROGRAM}\n`)});`));
  assert.deepEqual([artifact.source.size_bytes, artifact.source.sha256], [program.length, sha(program)]);
  assert.ok(!JSON.stringify(compiled.ordered()).includes('compiled('));
  assert.deepEqual(compiled.ordered().map((c) => c.component), ['LPRichText_Default', AEGIS, 'LPRichText_Default']);
});

test('script-block title and chrome describe only the Host frame', async () => {
  const checker = new Recording();
  const [plain] = blocks(await compile(block(), checker));
  const [titled] = blocks(await compile(block(PROGRAM, 'A button that counts taps.', ' title="Live counter" chrome="none"'), checker));
  assert.deepEqual(titled, { ...plain, title: 'Live counter', chrome: 'none' });

  const invalid = await compile(block(PROGRAM, 'A button that counts taps.', ` title="${'x'.repeat(121)}"`), checker);
  assert.deepEqual(codes(invalid), ['invalid_attribute']);
  assert.deepEqual(blocks(invalid), []);
  assert.ok(words(invalid).includes('A button that counts taps.'));
});

test('the compiled answer passes the catalog and the artifact carries the programs', async () => {
  const text = `${block()}\n\n${block()}\n\n${block(`${PROGRAM} // two`)}`;
  const bundle = await compileAnswer(text, { surfaceId: 'ans_1', catalogId: CATALOG, format: 'lp-mdx', scripts: new Fake(), typesetter: noMath });
  assert.equal(bundle.scripts.size, 2); // the same program twice is one asset
  const artifact = await compileAnswerArtifact({
    contract_version: '1.0', request_id: 'req_1', surface_id: 'ans_1', revision: 1, answer: text, done: true, locale: 'en', format: 'lp-mdx',
  }, { scripts: new Fake(), typesetter: noMath });
  const list = artifact.messages[0].createSurface.components;
  const sources = list.filter((c) => c.component === AEGIS).map((c) => c.artifact.source);
  assert.equal(sources.length, 3);
  const pick = (entry) => Object.fromEntries(['asset_key', 'media_type', 'size_bytes', 'sha256'].map((key) => [key, entry[key]]));
  assert.deepEqual(artifact.scripts.map(pick), [sources[0], sources[2]]);
  for (const entry of artifact.scripts) assert.equal(sha(Buffer.from(entry.content_base64, 'base64')), entry.sha256);
});

test('a markdown answer never reads a script block', async () => {
  const checker = new Recording();
  const bundle = await compileAnswer(block(), { surfaceId: 'ans_1', catalogId: CATALOG, scripts: checker, typesetter: noMath });
  assert.deepEqual(checker.checked, []);
  assert.equal('scripts' in bundle, false);
  assert.ok(!bundle.messages[0].createSurface.components.some((c) => c.component === AEGIS));
});

test('a refused program shows its fallback and never its source or the checkers words', async () => {
  const compiled = await compile(`Before.\n\n${block('INVALID secret_token_1234')}\n\nAfter.`, new Fake());
  assert.deepEqual(blocks(compiled), []);
  assert.equal(compiled.scripts.size, 0);
  assert.equal(words(compiled), 'Before. A button that counts taps. After.');
  assert.deepEqual(codes(compiled), ['script_invalid']);
  assert.ok(compiled.diagnostics[0].message.endsWith('(PARSE_ERROR)'));
  assert.ok(!(JSON.stringify(compiled.diagnostics) + JSON.stringify(compiled.ordered())).includes('secret_token_1234'));
});

test('a checker that is unavailable or times out falls back with a code, and the default runs no block when unchecked', async () => {
  for (const status of ['unavailable', 'timeout']) {
    const compiled = await compile(block(), new Recording(status));
    assert.deepEqual(codes(compiled), [`script_${status}`]);
    assert.equal(words(compiled), 'A button that counts taps.');
    assert.deepEqual(blocks(compiled), []);
  }
});

test('at most three blocks are drawn, counted as the renderers count them', async () => {
  const checker = new Recording();
  const compiled = await compile([0, 1, 2, 3, 4].map((n) => block(`${PROGRAM} // ${n}`, `Program ${n}.`)).join('\n\n'), checker);
  assert.equal(blocks(compiled).length, 3);
  assert.deepEqual(codes(compiled), ['script_limit', 'script_limit']);
  assert.equal(words(compiled), 'Program 3. Program 4.');
  assert.equal(checker.checked.length, 3); // a block over the limit is never checked

  // Blocks repeated in a list count once per item, as each item draws its own.
  const items = [0, 1, 2, 3].map((n) => `<list-item>${block(`${PROGRAM} // ${n}`, `Item ${n}.`)}</list-item>`).join('\n');
  const listed = await compile(`<list>\n${items}\n</list>`, new Recording());
  assert.equal(blocks(listed).length, 3);
  assert.deepEqual(codes(listed), ['script_limit']);
  assert.equal(words(listed), 'Item 3.');
});

test('a block that falls back does not count', async () => {
  class Picky extends Recording {
    verdictFor(program) {
      return program.includes('bad') ? { status: 'invalid', code: 'PARSE_ERROR' } : super.verdictFor(program);
    }
  }
  const text = ['one', 'bad', 'two', 'three', 'four'].map((name) => block(`${PROGRAM} // ${name}`, name)).join('\n\n');
  const compiled = await compile(text, new Picky());
  assert.deepEqual(blocks(compiled).map((entry) => entry.fallback.text), ['one', 'two', 'three']);
  assert.deepEqual(codes(compiled), ['script_invalid', 'script_limit']);
});

test('a block inside a tag that falls back gives its place back', async () => {
  // The form has no submit button, so it falls back after drawing its block: that block is
  // text, as the whole form is, and the three after it are drawn.
  const form = `<form action="book">\n${block(`${PROGRAM} // in form`, 'In the form.')}\n</form>`;
  const rest = [0, 1, 2].map((n) => block(`${PROGRAM} // ${n}`, `After ${n}.`)).join('\n\n');
  const book = { name: 'book', risk: 'low', loading_behavior: 'none', invokes_model: false,
    payload_schema: { type: 'object', additionalProperties: false, properties: {} } };
  const compiled = await compile(`${form}\n\n${rest}`, new Recording(), { actions: [book] });
  assert.deepEqual(blocks(compiled).map((entry) => entry.fallback.text), ['After 0.', 'After 1.', 'After 2.']);
  assert.ok(words(compiled).startsWith('In the form.'));
  assert.equal(compiled.scripts.size, 3);
});

test('a program over the size limit is never checked', async () => {
  const checker = new Recording();
  const compiled = await compile(block('x'.repeat(MAX_PROGRAM_BYTES + 1)), checker);
  assert.deepEqual(codes(compiled), ['script_limit']);
  assert.deepEqual(checker.checked, []);
});

test('a script block needs a fallback and a program', async () => {
  const checker = new Recording();
  assert.deepEqual(codes(await compile(`<script-block>\n${PROGRAM}\n</script-block>`, checker)), ['invalid_attribute']);
  assert.deepEqual(codes(await compile('<script-block fallback="Nothing here."/>', checker)), ['script_invalid']);
  assert.deepEqual(codes(await compile('<script-block fallback="Nothing here.">\n \n</script-block>', checker)), ['script_invalid']);
  assert.deepEqual(codes(await compile(block(PROGRAM, 'A button that counts taps.', ' maxHeight="40"'), checker)), ['invalid_attribute']);
  assert.deepEqual(codes(await compile(block(PROGRAM, 'A button that counts taps.', ' onClick={run}'), checker)), ['expression_attribute']);
  assert.deepEqual(checker.checked, []);
});

test('the program is raw text: tags, markdown and fences inside it are not read', async () => {
  const program = 'function App() {\n  return <card><text>**not bold**</text></card>;\n}\n```\n<button action="x">';
  const checker = new Recording();
  const compiled = await compile(`${block(program)}\n\nAfter **bold**.`, checker);
  assert.deepEqual(checker.checked, [`\n${program}\n`]);
  assert.equal(blocks(compiled).length, 1);
  assert.deepEqual(compiled.diagnostics, []);
  // In a code fence or inline code, a script block is code.
  const fenced = await compile(`\`\`\`\n${block()}\n\`\`\`\n\nand \`${block()}\``, checker);
  assert.deepEqual(blocks(fenced), []);
  assert.deepEqual(checker.checked, [`\n${program}\n`]);
});

test('a block inside a sentence shows its fallback words there', async () => {
  const compiled = await compile(`See ${block(PROGRAM, 'the counter')} here.`, new Recording());
  assert.deepEqual(blocks(compiled), []);
  assert.deepEqual(codes(compiled), ['misplaced_tag']);
  assert.equal(words(compiled), 'See the counter here.');
});

test('a block never closed shows its fallback once the answer is done', async () => {
  const checker = new Recording();
  const compiled = await compile('Intro.\n\n<script-block fallback="A chart.">\nfunction App() { return <p>', checker);
  assert.deepEqual(checker.checked, []);
  assert.deepEqual(blocks(compiled), []);
  assert.equal(words(compiled), 'Intro. A chart.');
  assert.deepEqual(codes(compiled), ['unclosed_tag']);
  assert.ok(compiled.diagnostics[0].message.includes('fallback text is shown'));
});

/** The words as plain Markdown text: on one line, every ASCII punctuation mark escaped. */
const escapeWords = (text) => [...squash(text)].map((char) => (char.charCodeAt(0) < 128 && !/[A-Za-z0-9\s]/.test(char) ? `\\${char}` : char)).join('');
const ALPHABET = [...'abcXYZ 019 *_~`#>-+!|[](){}<>&;:,./\\ 你好 é\t'];

/** A small seeded generator, so each case is the same on every run. */
function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('a block that falls back is exactly its fallback text', async () => {
  for (let seed = 0; seed < 40; seed += 1) {
    const random = mulberry32(seed);
    const pick = (list) => list[Math.floor(random() * list.length)];
    let fallback = Array.from({ length: 1 + Math.floor(random() * 40) }, () => pick(ALPHABET)).join('');
    if (!fallback.trim()) fallback = `x${fallback}`;
    const quote = random() < 0.5 ? "'" : '"';
    const attr = `fallback=${quote}${fallback}${quote}`;
    const before = 'Intro with **bold**.';
    const after = '- after\n- list';
    const shell = pick(['{}', '<card>\n{}\n</card>', '<list>\n<list-item>{}</list-item>\n</list>']);
    const fill = (inner) => shell.replace('{}', () => inner);
    const degraded = await compile(`${before}\n\n${fill(`<script-block ${attr}>INVALID</script-block>`)}\n\n${after}`, new Recording('invalid'));
    const plain = await compile(`${before}\n\n${fill(escapeWords(fallback))}\n\n${after}`, new Recording());
    assert.deepEqual(codes(degraded), ['script_invalid'], `seed ${seed}`);
    assert.deepEqual(plain.diagnostics, [], `seed ${seed}`);
    assert.deepEqual(degraded.ordered(), plain.ordered(), `seed ${seed}`);
    assert.ok(words(degraded).split(/\s+/).filter(Boolean).join(' ').includes(squash(fallback)), `seed ${seed}`);
  }
});

const SVG_DOT = '<svg viewBox="0 0 4 4"><title>Dot</title><circle r="1"/></svg>';
const cuts = (text) => Array.from({ length: text.length }, (_, i) => i + 1);

test('while streaming a block shows only once closed and is checked once', async () => {
  const text = `Intro paragraph.\n\n${block()}\n\n${SVG_DOT}\n\nThe end.`;
  const checker = new Recording();
  const closed = text.indexOf('</script-block>') + '</script-block>'.length;
  for (const cut of cuts(text)) {
    const compiled = await compile(text.slice(0, cut), checker, { final: false });
    const expected = cut < closed ? 0 : cut < text.indexOf('</svg>') + 6 ? 1 : 2;
    assert.equal(blocks(compiled).length, expected, String(cut));
    assert.deepEqual(compiled.diagnostics, [], String(cut));
  }
  // Only whole programs were ever checked, each once, however often the text was compiled.
  const svg = svgProgram(SVG_DOT)[0];
  assert.deepEqual(checker.checked, [`\n${PROGRAM}\n`, svg]);
  const stream = new AnswerStream('ans_1', CATALOG, { format: 'lp-mdx', scripts: checker, minInterval: 0, typesetter: noMath });
  for (const char of text) await stream.feed(char);
  await stream.finish();
  assert.deepEqual(checker.checked, [`\n${PROGRAM}\n`, svg]);
  assert.equal(stream.scripts.size, 2);
});

/** Components by id as a renderer holds them after the stream's updates. */
async function streamed(text, checker, step) {
  const stream = new AnswerStream('ans_1', CATALOG, { format: 'lp-mdx', scripts: checker, minInterval: 0, typesetter: noMath });
  const components = new Map();
  const take = (messages) => {
    for (const message of messages) for (const c of message.updateComponents?.components ?? []) components.set(c.id, c);
  };
  for (let start = 0; start < text.length; start += step) take(await stream.feed(text.slice(start, start + step)));
  take(await stream.finish());
  return { components, stream };
}
const finalOf = async (text, checker) => {
  const oneShot = await compileAnswer(text, { surfaceId: 'ans_1', catalogId: CATALOG, format: 'lp-mdx', scripts: checker, typesetter: noMath });
  return { oneShot, final: new Map(oneShot.messages[0].createSurface.components.map((c) => [c.id, c])) };
};

test('a streamed answer with blocks ends as one compile does', async () => {
  const text = `Intro.\n\n<card>\n${block()}\n</card>\n\n${block(`${PROGRAM} // 2`, 'Second.')}\n\nEnd.`;
  const checker = new Recording();
  const { components, stream } = await streamed(text, checker, 7);
  const { oneShot, final } = await finalOf(text, checker);
  for (const [id, component] of final) assert.deepEqual(components.get(id), component, id);
  assert.deepEqual(stream.scripts, oneShot.scripts);
});

test('an svg is drawn by a generated program with use and symbol expanded', async () => {
  const markup = '<svg viewBox="0 0 20 10" xmlns="http://www.w3.org/2000/svg" onload="steal()" class="x">'
    + '<title>Two dots &amp; a bar</title><defs><symbol id="dot" viewBox="0 0 2 2"><circle cx="1" cy="1" r="1"/>'
    + '</symbol></defs><use xlink:href="#dot" x="1" y="1" width="4" height="4"/><rect id="bar" width="2" height="1"/>'
    + '<use href="#bar" x="5" fill="red"/><text x="1" y="9">{x} &lt;b&gt;</text></svg>';
  const checker = new Recording();
  const compiled = await compile(`A picture:\n\n${markup}\n\nDone.`, checker);
  const [aegis] = blocks(compiled);
  assert.equal(aegis.fallback.text, 'Two dots & a bar');
  assert.equal('maxHeight' in aegis, false);
  const [program] = checker.checked;
  const tree = JSON.parse(program.split('const SVG = ')[1].split(';\n')[0]);
  const tags = (node) => (Array.isArray(node) ? [node[0], ...node[2].filter(Array.isArray).flatMap(tags)] : []);
  assert.ok(!tags(tree).includes('use') && !tags(tree).includes('symbol'));
  assert.equal(tree[1]['aria-label'], 'Two dots & a bar');
  assert.equal(tree[1].role, 'img');
  assert.ok(!('onload' in tree[1]) && !('class' in tree[1]));
  const has = (child) => tree[2].some((node) => JSON.stringify(node) === JSON.stringify(child));
  assert.ok(has(['svg', { x: '1', y: '1', width: '4', height: '4', viewBox: '0 0 2 2' }, [['circle', { cx: '1', cy: '1', r: '1' }, []]]]));
  assert.ok(has(['g', { fill: 'red', transform: 'translate(5 0)' }, [['rect', { width: '2', height: '1' }, []]]]));
  assert.ok(has(['text', { x: '1', y: '9' }, ['{x} <b>']]));
  // Markup only ever reaches the program as a JSON literal.
  assert.ok(!program.includes('steal'));
  assert.equal(program.split('React.createElement').length - 1, 1);
});

const UNDRAWABLE = [
  ['<svg viewBox="0 0 2 2"><rect></svg>', 'Image', 'script_invalid'],
  ['<svg aria-label="A red square"><!DOCTYPE x><rect/></svg>', 'A red square', 'script_invalid'],
  ['<svg><title>Loop</title><g id="a"><use href="#a"/></g></svg>', null, null],
  [`<svg>${'<g><rect/></g>'.repeat(2100)}</svg>`, 'Image', 'script_limit'],
  ['<svg viewBox={box}><rect/></svg>', 'Image', 'expression_attribute'],
];
for (const [markup, fallback, code] of UNDRAWABLE) {
  test(`an svg that cannot be drawn shows its label or title: ${code}`, async () => {
    const compiled = await compile(`Before.\n\n${markup}\n\nAfter.`, new Recording());
    if (code === null) {
      assert.equal(blocks(compiled).length, 1);
      assert.deepEqual(compiled.diagnostics, []);
      return;
    }
    assert.deepEqual(blocks(compiled), []);
    assert.deepEqual(codes(compiled), [code]);
    assert.equal(words(compiled), `Before. ${fallback} After.`);
  });
}

test('an svg never closed shows its fallback once the answer is done', async () => {
  const compiled = await compile('Look:\n\n<svg aria-label="A map"><rect/>', new Recording());
  assert.equal(words(compiled), 'Look: A map');
  assert.deepEqual(codes(compiled), ['unclosed_tag']);
});

test('the real checker passes a program and an svg and refuses a broken one through the compiler', async (t) => {
  const checker = defaultScriptChecker();
  if ((await checker.check(PROGRAM)).status === 'unavailable') return t.skip('the Aegis checker is unavailable');
  const text = `${block()}\n\n<svg viewBox="0 0 10 10"><title>Dot</title><circle cx="5" cy="5" r="4"/></svg>\n\n${block('function App() { return <div>{ }', 'Broken.')}`;
  const compiled = await compile(text, checker);
  const list = blocks(compiled);
  assert.deepEqual(list.map((entry) => entry.fallback.text), ['A button that counts taps.', 'Dot']);
  assert.deepEqual(codes(compiled), ['script_invalid']);
  assert.equal(words(compiled), 'Broken.');
  const registered = fs.readFileSync(path.join(REPO, 'ui-foundation/aegis/spec/runtime/aegis-quickjs-ui/2.0.0/manifest.json'));
  for (const entry of list) {
    assert.equal(entry.artifact.runtime.manifest_sha256, sha(registered));
    assert.ok(Buffer.from(compiled.scripts.get(entry.artifact.source.asset_key)).includes('__lpMount'));
  }
});

// The English `appblock-host-image` Answer sample (playground/web/src/playground/answer/answerSamples.ts).
const HOST_IMAGE_SAMPLE = `Compare the two authorized hotel photos directly inside this answer.

<script-block fallback="An interactive switcher comparing the inn entrance and hotel lobby photos." title="Hotel photos" chrome="none">
function App() {
  const photos = [
    { key: "hotel_entrance", label: "Entrance", alt: "Wooden inn entrance with warm lantern along a stone alley" },
    { key: "hotel_lobby", label: "Lobby", alt: "Sunlit glass hotel lobby with reception desk and indoor tree" },
    { key: "unshared_photo", label: "Restricted", alt: "Private photo unavailable in this answer" },
  ];
  const [index, setIndex] = useState(0);
  const current = photos[index];
  return <Column gap={12}>
    <HostImage imageKey={current.key} alt={current.alt} fit="cover" />
    <Row wrap>
      {photos.map((item, i) => (
        <Button key={item.key} variant={i === index ? "primary" : "default"} onClick={() => setIndex(i)}>
          {item.label}
        </Button>
      ))}
    </Row>
  </Column>;
}
</script-block>

Entrance and Lobby are authorized for this answer; Restricted uses an unshared key and falls back to its text label in the same fixed box.`;

const CANVAS_EXPORT_SAMPLE = `Draw and export a PNG through the host.

<script-block fallback="A canvas sketch with a PNG export button." title="Sketch" chrome="none">
function App() {
  return <Column gap={8}>
    <Canvas width={240} height={120} draw={(ctx) => { ctx.fillStyle = "#17468f"; ctx.fillRect(10, 10, 80, 40); }} />
    <CanvasExport filename="sketch.png" label="Export PNG" />
  </Column>;
}
</script-block>`;

test('the real checker pins host-image and canvas-export samples to runtime 2.1.0 and ordinary programs to 2.0.0', async (t) => {
  const checker = defaultScriptChecker();
  if ((await checker.check(PROGRAM)).status === 'unavailable') return t.skip('the Aegis checker is unavailable');
  const spec = (version) => sha(fs.readFileSync(path.join(REPO, `ui-foundation/aegis/spec/runtime/aegis-quickjs-ui/${version}/manifest.json`)));
  for (const [name, sample] of [['host-image', HOST_IMAGE_SAMPLE], ['canvas-export', CANVAS_EXPORT_SAMPLE]]) {
    const compiled = await compile(sample, checker);
    assert.deepEqual(codes(compiled), [], name);
    const list = blocks(compiled);
    assert.equal(list.length, 1, name);
    assert.deepEqual(list[0].artifact.runtime, { id: 'aegis-quickjs-ui', version: '2.1.0', manifest_sha256: spec('2.1.0') }, name);
    assert.ok(Buffer.from(compiled.scripts.get(list[0].artifact.source.asset_key)).includes('__lpMount'), name);
  }
  // Mentioning lp-image or HostImage as text does not need 2.1.0.
  const plain = await compile(`${block()}\n\n${block('function App() { return <p>Mentioning lp-image and HostImage as text.</p>; }', 'Text.')}`, checker);
  assert.deepEqual(codes(plain), []);
  const plainBlocks = blocks(plain);
  assert.equal(plainBlocks.length, 2);
  for (const entry of plainBlocks) {
    assert.deepEqual(entry.artifact.runtime, { id: 'aegis-quickjs-ui', version: '2.0.0', manifest_sha256: spec('2.0.0') });
  }
});

for (const opening of ['```jsx', '```tsx', '```', '  ```jsx  ', '````jsx']) {
  test(`a code fence around the whole program is taken off: ${JSON.stringify(opening)}`, async () => {
    const closing = '`'.repeat(Math.max(3, opening.trim().length - opening.trim().replace(/`/g, '').length));
    const checker = new Recording();
    const compiled = await compile(`${block(`${opening}\n${PROGRAM}\n${closing}`)}\n\nAfter.`, checker);
    assert.deepEqual(checker.checked, [`${PROGRAM}\n`]);
    assert.equal(blocks(compiled).length, 1);
    assert.deepEqual(compiled.diagnostics, []);
  });
}

test('an unwrapped program is checked once while streaming', async () => {
  const text = `Intro.\n\n${block(`\`\`\`jsx\n${PROGRAM}\n\`\`\``)}\n\nEnd.`;
  const checker = new Recording();
  for (let cut = 1; cut <= text.length; cut += 1) await compile(text.slice(0, cut), checker, { final: cut === text.length });
  assert.deepEqual(checker.checked, [`${PROGRAM}\n`]);
});

const TRICKY_SVG = '<svg viewBox="0 0 20 10"><title>Sales chart</title>'
  + '<!-- an old marker </svg> <card>not a tag</card> marker -->'
  + '<g aria-label="a &gt; b"><rect width="5" height="5"/></g>'
  + '<text x="1" y="9"><![CDATA[a < b </svg> & c]]></text></svg>';
const AFTER = 'The **next** paragraph.';

test('an svg ends at its own closing tag, not one in a comment or cdata', async () => {
  const checker = new Recording();
  const compiled = await compile(`Intro.\n\n${TRICKY_SVG}\n\n${AFTER}`, checker);
  const [aegis] = blocks(compiled);
  assert.deepEqual(compiled.diagnostics, []);
  assert.equal(aegis.fallback.text, 'Sales chart');
  assert.equal(flat(compiled), 'Intro. The next paragraph.');
  assert.deepEqual(compiled.components.get(compiled.top.at(-1)).content[1], { text: 'next', marks: ['bold'] });
  const shown = JSON.stringify(compiled.ordered());
  assert.ok(!shown.includes('marker') && !shown.includes('-->') && !shown.includes('not a tag'));
  const [program] = checker.checked;
  const tree = JSON.parse(program.split('const SVG = ')[1].split(';\n')[0]);
  assert.ok(tree[2].some((node) => JSON.stringify(node) === JSON.stringify(['text', { x: '1', y: '9' }, ['a < b </svg> & c']])));
  assert.ok(!program.includes('marker')); // comments are not drawn
});

test('a quoted attribute or cdata title is read as xml', async () => {
  const titled = '<svg viewBox="0 0 4 4"><title><![CDATA[Sales & <costs>]]></title><desc>Words</desc><rect/></svg>';
  const checker = new Recording();
  const compiled = await compile(`${titled}\n\n${AFTER}`, checker);
  assert.deepEqual(blocks(compiled).map((entry) => entry.fallback.text), ['Sales & <costs>']);
  assert.ok(!checker.checked[0].includes('desc'));
  // A `>` or `/>` inside a quoted value does not end a tag, so the drawing is read whole.
  const quoted = '<svg><title><![CDATA[Q & A]]></title><g aria-label="1 > 0 /> x"><rect/></g></svg>';
  const drawn = await compile(`${quoted}\n\n${AFTER}`, new Recording());
  assert.deepEqual(blocks(drawn).map((entry) => entry.fallback.text), ['Q & A']);
  assert.deepEqual(drawn.diagnostics, []);
  assert.equal(flat(drawn), 'The next paragraph.');
});

for (const declaration of ['<!DOCTYPE svg>', '<!ENTITY x "y">', '<?php echo 1 ?>']) {
  test(`an svg with a declaration is still refused: ${declaration}`, async () => {
    const compiled = await compile(`<svg aria-label="A box">${declaration}<rect/></svg>\n\n${AFTER}`, new Recording());
    assert.deepEqual(blocks(compiled), []);
    assert.deepEqual(codes(compiled), ['script_invalid']);
    assert.equal(flat(compiled), 'A box The next paragraph.');
  });
}

test('while streaming a cut inside a comment or cdata shows nothing of the svg', async () => {
  const text = `Intro.\n\n${TRICKY_SVG}\n\n${AFTER}`;
  const start = text.indexOf('<svg');
  const close = text.indexOf(TRICKY_SVG) + TRICKY_SVG.length;
  const checker = new Recording();
  for (let cut = start; cut <= text.length; cut += 1) {
    const compiled = await compile(text.slice(0, cut), checker, { final: false });
    const shown = JSON.stringify(compiled.ordered());
    assert.ok(!shown.includes('marker') && !shown.includes('not a tag') && !shown.includes('-->'), String(cut));
    assert.equal(blocks(compiled).length, cut >= close ? 1 : 0, String(cut));
    assert.deepEqual(compiled.diagnostics, [], String(cut));
    assert.ok(words(compiled).startsWith('Intro.'), String(cut));
  }
  assert.equal(checker.checked.length, 1);
});

const BROKEN_QUOTE = 'Before.\n\n<svg viewBox="0 0 10 10"><title>Dot</title><circle cx="5 cy="5"/></svg>\n\nAfter.';
const PAIRED_QUOTE = 'Before.\n\n<svg viewBox="0 0 10 10"><title>Dot</title><g data-x="</svg>"><rect/></g></svg>\n\nAfter.';
// A paired value that runs across a blank line and holds `</svg>`.
const PAIRED_MULTILINE = 'Before.\n\n<svg viewBox="0 0 10 10"><title>Dot</title><g data-x="x\n\n</svg>"><rect/></g></svg>\n\nAfter.';
// Markup from inside an svg that must never reach the reader: a quote or `/` before `>`, or a tag.
const ARTEFACT = /["'/]\s*>|<\/?[A-Za-z]/;
const assertNoMarkup = (compiled, where) => assert.ok(!ARTEFACT.test(words(compiled)), `${where}: ${words(compiled)}`);

test('an svg that falls back leaves the rest: broken quote, paired quote, multiline', async () => {
  assert.equal(blocks(await compile(BROKEN_QUOTE, new Recording())).length, 0);
  for (const text of [PAIRED_QUOTE, PAIRED_MULTILINE, BROKEN_QUOTE]) {
    const compiled = await compile(text, new Recording());
    assert.deepEqual(blocks(compiled), []);
    assert.deepEqual(codes(compiled), ['script_invalid']);
    assert.equal(flat(compiled), 'Before. Dot After.');
    assertNoMarkup(compiled);
  }
  const broken = await compile(BROKEN_QUOTE, new Recording());
  assert.deepEqual(broken.ordered().map((c) => c.component), ['LPRichText_Default', 'LPRichText_Default', 'LPRichText_Default']);
});

const STREAM_CASES = [
  BROKEN_QUOTE, PAIRED_QUOTE, PAIRED_MULTILINE, `${TRICKY_SVG}\n\nAfter.`, `${BROKEN_QUOTE} And "a quote" later.`,
  'Before.\n\n<svg><title>Dot</title><circle cx="5/></svg>\n\nAfter, with "quotes" and <bold>tags</bold>.',
];
test('while streaming an svg never leaks markup and ends as one compile does', async () => {
  for (const text of STREAM_CASES) {
    const checker = new Recording();
    for (let cut = 0; cut <= text.length; cut += 1) assertNoMarkup(await compile(text.slice(0, cut), checker, { final: false }), cut);
    const { final } = await finalOf(text, checker);
    assertNoMarkup(await compile(text, checker));
    for (const step of [1, 7]) {
      const { components } = await streamed(text, checker, step);
      for (const [id, component] of final) assert.deepEqual(components.get(id), component, `${step} ${id}`);
    }
  }
});
