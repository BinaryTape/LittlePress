import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkUiProgram, compileUiProgram, UI_SOURCE_BYTES } from '@littlepress/generation-aegis-check/ui';

const root = new URL('..', import.meta.url);
const codes = result => result.diagnostics.map(item => `${item.severity}:${item.code}`);

test('a program with React imports, type annotations and a default export compiles and runs', async () => {
  const result = await checkUiProgram({ source: `
import React, { useState, useEffect as useFx, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import './App.css';
type Props = { start?: number };
export default function Counter({ start = 3 }: Props) {
  const [count, setCount] = useState<number>(start);
  const ref = useRef<HTMLCanvasElement>(null);
  useFx(() => { const ctx = ref.current!.getContext('2d')!; ctx.fillRect(0, 0, count * 10, 20); }, [count]);
  return <div><h2>Count: {count}</h2><button onClick={() => setCount(c => c + 1)}>Add</button><canvas ref={ref} width={200} height={20} /></div>;
}
export const unused = 1;
` });
  assert.equal(result.status, 'ok', JSON.stringify(result.diagnostics));
  assert.deepEqual(codes(result), ['warning:STYLE_IMPORT_IGNORED']);
  assert.ok(result.smoke.interacted && result.smoke.nodes > 4);
  assert.ok(!/\bimport\b|\bexport\b/.test(result.compiled));
});

test('the entry is the default export, or a component named App', async () => {
  for (const source of [
    'function App() { return <p>a</p>; }',
    'const App = () => <p>a</p>;',
    'export default () => <p>a</p>;',
    'function Main() { return <p>a</p>; }\nexport default Main;',
    'function Main() { return <p>a</p>; }\nexport { Main as default };',
    'export default class Panel extends React.Component { render() { return <p>a</p>; } }',
    'function Main() { return <p>a</p>; }\nReactDOM.createRoot(document.getElementById("root")).render(<Main />);',
  ]) {
    const result = await checkUiProgram({ source });
    assert.equal(result.status, 'ok', `${source}\n${JSON.stringify(result.diagnostics)}`);
  }
  const none = await checkUiProgram({ source: 'function Main() { return <p>a</p>; }' });
  assert.equal(none.status, 'invalid');
  assert.match(none.diagnostics[0].message, /component named App/);
});

test('packages, the network and HTML strings are refused before the program runs, with positions', async () => {
  const result = await checkUiProgram({ source: [
    "import * as THREE from 'three';",
    "import { motion } from 'framer-motion';",
    'function App() {',
    '  const scene = new THREE.Scene();',
    "  useEffect(() => { fetch('/api').then(r => r.json()); }, []);",
    '  return <motion.div dangerouslySetInnerHTML={{ __html: "<b>x</b>" }} />;',
    '}',
  ].join('\n') });
  assert.equal(result.status, 'invalid');
  assert.equal(result.compiled, undefined);
  assert.equal(result.smoke, undefined);
  assert.deepEqual(result.diagnostics.map(item => [item.code, item.line]).sort(), [
    ['API_UNAVAILABLE', 5], ['API_UNAVAILABLE', 6], ['MODULE_UNAVAILABLE', 1], ['MODULE_UNAVAILABLE', 2],
  ]);
  assert.match(result.diagnostics.find(item => item.line === 1).hint, /Scene3D/);
});

test('a package named like a built-in property is an unknown package', async () => {
  const result = await checkUiProgram({ source: [
    "import a from 'toString';",
    "import { b } from 'constructor';",
    "import * as c from '__proto__';",
    'function App() { return <p>{String(a)}{String(b)}{String(c)}</p>; }',
  ].join('\n') });
  assert.equal(result.status, 'invalid');
  assert.equal(result.compiled, undefined);
  assert.deepEqual(result.diagnostics.map(item => [item.code, item.line]), [
    ['MODULE_UNAVAILABLE', 1], ['MODULE_UNAVAILABLE', 2], ['MODULE_UNAVAILABLE', 3],
  ]);
});

test('a program may call its own variables h, Fragment or React', async () => {
  const result = await checkUiProgram({ source: `
function Bars({ values }) {
  return <svg viewBox="0 0 100 60">{values.map((value, index) => { const h = value * 5; return <g key={index}><rect x={index * 12} y={60 - h} width={10} height={h} /></g>; })}</svg>;
}
function App() {
  const [h, setH] = useState(4);
  const Fragment = 'not the fragment', React = { createElement: null };
  return <><Bars values={[1, 2, h]} /><Button onClick={() => setH(h + 1)}>{Fragment.length + (React.createElement === null ? 1 : 0)}</Button></>;
}` });
  assert.equal(result.status, 'ok', JSON.stringify(result.diagnostics));
  assert.ok(result.smoke.interacted);
});

test('a scene with more objects than it draws is a warning that says how many are left out', async () => {
  const result = await checkUiProgram({ source: `
function App() {
  const boxes = Array.from({ length: 520 }, (_, index) => <Box key={index} size={0.2} position={[index % 26 * 0.3, Math.floor(index / 26) * 0.3, 0]} />);
  return <Scene3D><Group3D>{boxes}</Group3D></Scene3D>;
}` });
  assert.equal(result.status, 'ok', JSON.stringify(result.diagnostics));
  const warning = result.diagnostics.find(entry => entry.code === 'UNSUPPORTED');
  // 520 boxes plus the group: 521 objects, 21 of them beyond the first 500.
  assert.match(warning.message, /objects beyond the first 500 are not drawn \(21 left out\)/);
  assert.match(warning.hint, /first 500 objects/);
});

test('a name the program declares itself is not reported as an unavailable global', async () => {
  const result = await checkUiProgram({ source: 'function Image({ label }) { return <span>{label}</span>; }\nfunction App() { const fetch = () => 1; return <Image label={String(fetch())} />; }' });
  assert.equal(result.status, 'ok', JSON.stringify(result.diagnostics));
  assert.equal(result.target.runtimeVersion, '2.0.0');
  assert.equal(result.imageKeys, undefined);
});

test('HostImage targets 2.1.0 with manifest limits while ordinary programs stay on 2.0.0', async () => {
  const ordinary = await checkUiProgram({ source: 'function App() { return <Card title="Plain"><p>Hello</p></Card>; }' });
  assert.equal(ordinary.status, 'ok', JSON.stringify(ordinary.diagnostics));
  assert.equal(ordinary.target.runtimeVersion, '2.0.0');
  assert.equal(ordinary.imageKeys, undefined);

  const withImage = await checkUiProgram({ source: `
function App() {
  return <Card title="Photo"><HostImage imageKey="coffee" alt="Coffee cup" fit="cover" style={{ width: '100%', height: 180 }} /></Card>;
}` });
  assert.equal(withImage.status, 'ok', JSON.stringify(withImage.diagnostics));
  assert.equal(withImage.target.runtimeVersion, '2.1.0');
  assert.deepEqual(withImage.imageKeys, ['coffee']);

  const manifest210 = fs.readFileSync(new URL(import.meta.resolve('@littlepress/aegis/assets/aegis-quickjs-ui/2.1.0/manifest.json')));
  const pin210 = { id: 'aegis-quickjs-ui', version: '2.1.0', manifest_sha256: createHash('sha256').update(manifest210).digest('hex') };
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-host-image-check-'));
  try {
    const jsxFile = path.join(tmpDir, 'photo.jsx');
    fs.writeFileSync(jsxFile, 'function App() { return <HostImage imageKey="coffee" alt="Coffee" />; }\n');
    const cli = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/ui-check.mjs', import.meta.url)), jsxFile], { encoding: 'utf8' });
    assert.equal(cli.status, 0, cli.stderr);
    const printed = JSON.parse(cli.stdout);
    assert.deepEqual(printed.runtime, pin210);
    assert.deepEqual(printed.imageKeys, ['coffee']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const tooManyNodes = await checkUiProgram({ source: `
function App() {
  return <div>{Array.from({ length: 30 }, (_, i) => <HostImage key={i} imageKey="coffee" alt="x" />)}</div>;
}` });
  assert.equal(tooManyNodes.status, 'invalid');
  assert.equal(tooManyNodes.diagnostics[0].code, 'NODE_LIMIT');
});

test('the drawn 3D look is accepted and targets 2.2.0, whichever of its props a program uses', async () => {
  const drawn = await checkUiProgram({ source: `function App() {
  return <Scene3D tone="neutral" fog={{ near: 10, far: 100 }} sky={{ top: '#0f55d0', horizon: '#a8d6ff', clouds: 0.9 }} camera={{ follow: 'hero' }}>
    <Ocean3D drawn />
    <Surface3D values={[[0, 0], [0, 0]]} material="toon" brush={0.8} brushSize={3} />
    <Group3D name="hero"><Sphere material="toon" outline={0.03} outlineColor="#6b4a35" brush={0.5} onClick={event => lp.report('at', { point: event.point })} /></Group3D>
  </Scene3D>;
}` });
  assert.equal(drawn.status, 'ok', JSON.stringify(drawn.diagnostics));
  assert.equal(drawn.unsupported.length, 0, JSON.stringify(drawn.unsupported));
  assert.equal(drawn.target.runtimeVersion, '2.2.0');
  const alone = ['<Scene3D><Sphere material="toon" /></Scene3D>', '<Scene3D><Sphere outline={0.03} /></Scene3D>', '<Scene3D><Sphere brush={0.5} /></Scene3D>',
    '<Scene3D fog={{ near: 1, far: 9 }}><Box /></Scene3D>', '<Scene3D tone="neutral"><Box /></Scene3D>', "<Scene3D camera={{ follow: 'hero' }}><Box name=\"hero\" /></Scene3D>",
    '<Scene3D><Box onClick={event => lp.report("at", { point: event.point })} /></Scene3D>',
    // Written the ways programs write them: after a `>` inside the tag, on a later line, chosen by a condition, destructured.
    '<Scene3D height={2 > 1 ? 300 : 200} shadows><Box /></Scene3D>', '<Scene3D height={2 > 1 ? 300 : 200}\n  tone="neutral"><Box /></Scene3D>',
    '<Scene3D><Sphere material={2 > 1 ? "toon" : "standard"} /></Scene3D>', '<Scene3D><Box onClick={({ point }) => point && lp.report("at", { at: point })} /></Scene3D>'];
  for (const body of alone) {
    const one = await checkUiProgram({ source: `function App() { return ${body}; }` });
    assert.equal(one.status, 'ok', `${body}: ${JSON.stringify(one.diagnostics)}`);
    assert.equal(one.target.runtimeVersion, '2.2.0', body);
  }
  // The same names outside a scene mean something else and leave the program on 2.0.0.
  for (const body of ['<Badge tone="accent">new</Badge>', '<Text>{[{ point: 3 }].map(item => item.point).join()}</Text>', '<Scene3D><Box /><Label3D text="a" /></Scene3D>']) {
    const one = await checkUiProgram({ source: `function App() { return <Column>${body}</Column>; }` });
    assert.equal(one.status, 'ok', `${body}: ${JSON.stringify(one.diagnostics)}`);
    assert.equal(one.target.runtimeVersion, '2.0.0', body);
  }
});

test('the cinematic scene targets 2.2.0, its budgets hold, and over-budget counts are noted', async () => {
  const scene = body => `function App() { return <Scene3D sky={{ top: '#000010', horizon: '#201040' }} bloom={1}>${body}</Scene3D>; }`;
  const points = await checkUiProgram({ source: scene('<Points3D layout="spiral" count={50000} motion="spin" interactive />') });
  assert.equal(points.status, 'ok', JSON.stringify(points.diagnostics));
  assert.equal(points.target.runtimeVersion, '2.2.0');
  const transitionOnly = await checkUiProgram({ source: 'function App() { return <Scene3D><Box position={[0, 1, 0]} transition={1.5} /></Scene3D>; }' });
  assert.equal(transitionOnly.target.runtimeVersion, '2.2.0');
  const plain = await checkUiProgram({ source: 'function App() { return <Scene3D><Box /></Scene3D>; }' });
  assert.equal(plain.target.runtimeVersion, '2.0.0');
  const flock = await checkUiProgram({ source: scene('<Ocean3D wind={8} /><Flock3D name="birds" count={9000} state="fly" /><Shaft3D from={[0, 4, 0]} to={[0, 0, 0]} radius={1} />') });
  assert.equal(flock.status, 'ok', JSON.stringify(flock.diagnostics));
  assert.ok(flock.diagnostics.some(item => /count above the limit/.test(item.message)), JSON.stringify(flock.diagnostics));
  const tooMany = await checkUiProgram({ source: scene('<Points3D count={100000} /><Points3D count={100000} />') });
  assert.equal(tooMany.status, 'invalid', JSON.stringify(tooMany.diagnostics));
  const badPalette = await checkUiProgram({ source: scene('<Points3D colors={["red", "#12345"]} />') });
  assert.ok(badPalette.diagnostics.some(item => /colors/.test(item.message)), JSON.stringify(badPalette.diagnostics));
});

test('a syntax error and a run-time error point at the authored line', async () => {
  const syntax = await checkUiProgram({ source: 'function App() {\n  const value = ;\n  return <p>{value}</p>;\n}' });
  assert.equal(syntax.status, 'invalid');
  assert.deepEqual([syntax.diagnostics[0].phase, syntax.diagnostics[0].code, syntax.diagnostics[0].line], ['parse', 'PARSE_ERROR', 2]);
  const runtime = await checkUiProgram({ source: [
    "import { useState } from 'react';",
    'type Item = { name: string };',
    '',
    'export default function App() {',
    '  const items: Item[] | undefined = undefined;',
    '  return (',
    '    <ul>',
    '      {items.map(item => <li>{item.name}</li>)}',
    '    </ul>',
    '  );',
    '}',
  ].join('\n') });
  assert.equal(runtime.status, 'invalid');
  const error = runtime.diagnostics.find(item => item.severity === 'error');
  assert.deepEqual([error.phase, error.code, error.line], ['run', 'RUNTIME_ERROR', 8]);
  assert.match(error.message, /map|undefined/);
});

test('an endless loop and an oversized render are reported with advice', async () => {
  const loop = await checkUiProgram({ source: 'function App() { while (true) {} }' });
  assert.deepEqual(codes(loop), ['error:CPU_LIMIT']);
  const large = await checkUiProgram({ source: 'function App() { return <div>{Array.from({ length: 5000 }, (_, i) => <span key={i}>{i}</span>)}</div>; }' });
  assert.equal(large.status, 'invalid');
  assert.ok(['NODE_LIMIT', 'OUTPUT_LIMIT'].includes(large.diagnostics.at(-1).code));
});

test('what the display would leave out is a warning, not a failure', async () => {
  const result = await checkUiProgram({ source: 'function App() { return <div className="flex p-4"><img src="a.png" alt="" /><p style={{ position: "fixed" }}>x</p></div>; }' });
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.unsupported.map(entry => entry.what).sort(), ['attribute:alt', 'attribute:className', 'attribute:src', 'style:position: fixed', 'tag:img']);
  assert.ok(result.diagnostics.every(item => item.severity === 'warning' && item.code === 'UNSUPPORTED'));
});

test('empty and oversized sources are refused', async () => {
  assert.deepEqual(codes(await checkUiProgram({ source: '  ' })), ['error:SOURCE_EMPTY']);
  assert.deepEqual(codes(await checkUiProgram({ source: `function App() { return <p>x</p>; }\n//${'x'.repeat(UI_SOURCE_BYTES)}` })), ['error:SOURCE_BUDGET']);
  assert.equal(compileUiProgram('function App() { return <p>x</p>; }').ok, true);
});

test('Host inputs reach the trial, and a Host action resolves as cancelled', async () => {
  const result = await checkUiProgram({
    source: `function App() {
      const { total } = useHostState();
      const [status, setStatus] = useState('idle');
      return <Column><Stat label="Total" value={total} /><Button onClick={async () => { const outcome = await lp.invoke('booking.create', { seats: 2 }); setStatus(outcome.status); lp.report('booking', { status: outcome.status }); }}>{status}</Button></Column>;
    }`,
    state: { revision: 1, inputs: { total: 8000 } },
  });
  assert.equal(result.status, 'ok', JSON.stringify(result.diagnostics));
  assert.deepEqual(result.smoke.requests, [{ kind: 'invoke', name: 'booking.create' }]);
  assert.deepEqual(result.smoke.reports, [{ name: 'booking', data: { status: 'cancelled' } }]);
});

test('the authoring guide is generated from the runtime catalog and its examples pass the check', async () => {
  execFileSync(process.execPath, ['scripts/ui-guide.mjs', '--check'], { cwd: root });
  const guide = fs.readFileSync(new URL('src/aegis-ui/authoring-guide.md', root), 'utf8');
  const blocks = [...guide.matchAll(/```jsx\n([\s\S]*?)```/g)].map(match => match[1]);
  assert.equal(blocks.length, 7);
  for (const block of blocks) {
    const source = /function App\b/.test(block) ? block
      : /function Game\b/.test(block) ? `${block}\nfunction App() { return <Game />; }`
        : `${block}\nfunction App() { return <p>helper only</p>; }`;
    const result = await checkUiProgram({ source });
    assert.equal(result.status, 'ok', `${block}\n${JSON.stringify(result.diagnostics)}`);
    assert.deepEqual(result.unsupported, []);
  }
});

const sceneGuideExample = () => /```jsx\n([\s\S]*?)```/.exec(fs.readFileSync(new URL('src/aegis-ui/three-scene-guide.md', root), 'utf8'))[1];

test('a scene script is refused unless the Host runs them, and the guide\'s example passes when it does', async () => {
  const refused = await checkUiProgram({ source: sceneGuideExample() });
  assert.equal(refused.status, 'invalid');
  assert.deepEqual([...new Set(refused.diagnostics.map(item => item.code))], ['API_UNAVAILABLE']);
  assert.match(refused.diagnostics.find(item => /ThreeScene/.test(item.message)).hint, /Scene3D/);
  const accepted = await checkUiProgram({ source: sceneGuideExample(), sceneScripts: true });
  assert.equal(accepted.status, 'ok', JSON.stringify(accepted.diagnostics));
  assert.deepEqual([accepted.diagnostics, accepted.unsupported], [[], []]);
  assert.equal(accepted.sceneScripts, true);
  assert.equal(accepted.target.runtimeVersion, '2.3.0');
  // A program without a scene is told nothing about them.
  assert.equal((await checkUiProgram({ source: 'function App() { return <p>x</p>; }', sceneScripts: true })).sceneScripts, undefined);
});

const withScene = (body, before = '', draw = 'scene') => `${before}
function scene({ values }) { ${body} }
function App() { const [picked, setPicked] = useState(null); return <ThreeScene draw={${draw}} values={{ picked }} />; }`;
const sceneErrors = source => compileUiProgram(source, { sceneScripts: true }).diagnostics.filter(item => item.severity === 'error').map(({ code, line, message }) => ({ code, line, message }));

test('names a scene cannot see are reported together, helpers with what they use themselves', () => {
  const [outside, ...rest] = sceneErrors(withScene('const stage = createStage({});\nstage.add(pump(1)); stage.start();',
    'const COLORS = { shell: "#fff" }, SIZE = 2;\nconst unused = 1;\nfunction pump(x) { return new THREE.Mesh(shape.box(SIZE, 1, x), material("metal", { color: COLORS.shell })); }'));
  assert.equal(outside.code, 'SCENE_SCRIPT_NAMES');
  assert.equal(outside.line, 5);
  assert.match(outside.message, /`scene` uses names declared outside it.*: pump, SIZE, COLORS\.$/);
  assert.deepEqual(rest, []);
  const page = sceneErrors(withScene('const [a] = useState(0); lp.report("x", a); setPicked(1); stage.label(<Card />, building());'));
  assert.deepEqual(page.map(item => item.message.replace(/^.*: /, '')), ['useState, lp, Card.', 'setPicked, stage, building.', 'JSX does not work inside `scene`.']);
  assert.match(sceneErrors(withScene('fetch("/x");'))[0].message, /network/);
});

test('a scene may use everything that exists where it runs', () => {
  const fine = [
    'const { a, b: [c = 1], ...d } = values; for (const e of [a, c, d]) { late(e); } function late(x) { return x; }',
    'outer: for (let i = 0; i < 2; i++) { if (i) continue outer; } const o = { missing: 1, other() {} }; o.missing2 = 2; class Pump extends THREE.Group { size = 1; grow() { return this.size; } } new Pump();',
    'if (values.on) { function inBlock() {} } inBlock(); total = 1; total += 2; if (typeof extra === "function") extra(); var x = y2(); function y2() { return arguments.length; }',
    'try { send("a", Math.max(1, clamp(2))); } catch (error) { console.log(error, performance.now(), new Float32Array(2)); } onValues(() => {}); lerp(0, 1, 0.5);',
  ];
  for (const body of fine) assert.deepEqual(sceneErrors(withScene(body, 'const lerp = (a, b, t) => a + (b - a) * t;')), [], body);
  // What another function of the program calls `i`, `send` or `values` is not visible to the scene in the first place.
  assert.deepEqual(sceneErrors(withScene('for (i = 0; i < 3; i++) send("a", values.on);', 'function Row({ values, send }) { return values.map((v, i) => <p key={i} onClick={send}>{v}</p>); }')), []);
  // The program's own `random` is not the kit's.
  assert.match(sceneErrors(withScene('random(1, 2);', 'function random(a, b) { return a + Math.random() * (b - a); }'))[0].message, /random\.$/);
});

test('the function of a scene is found where programs write it', () => {
  const lost = 'const stage = createStage({}); stage.add(new THREE.Mesh(shape.box(1, 1, COLORS.size)));', before = 'const COLORS = { size: 1 };';
  for (const draw of [`({ values }) => { ${lost} }`, `useCallback(() => { ${lost} }, [])`, `picked ? scene : null`]) assert.deepEqual(sceneErrors(withScene(lost, before, draw)).map(item => item.code), ['SCENE_SCRIPT_NAMES'], draw);
  // It cannot be told which function a wrapper is handed: nothing is claimed, the trial run decides.
  assert.deepEqual(sceneErrors(`function Board({ draw }) { return <ThreeScene draw={draw} />; }\nfunction scene() { createStage({}).add(new THREE.Group()); }\nfunction App() { return <Board draw={scene} />; }`), []);
});

test('three.js without a ThreeScene is refused before the trial run', async () => {
  const result = await checkUiProgram({ source: 'function App() { return <p>{new THREE.Vector3(1, 2, 3).x}</p>; }', sceneScripts: true });
  assert.equal(result.status, 'invalid');
  assert.deepEqual(result.diagnostics.map(item => [item.code, /THREE/.test(item.message)]), [['API_UNAVAILABLE', true]]);
});

test('three is never imported: a habit import is dropped, named imports are explained', () => {
  const body = 'const stage = createStage({}); stage.add(new THREE.Group()); stage.start();';
  const habit = compileUiProgram(withScene(body, 'import * as THREE from "three";'), { sceneScripts: true });
  assert.equal(habit.ok, true, JSON.stringify(habit.diagnostics));
  assert.deepEqual(habit.diagnostics.map(item => [item.severity, item.code]), [['warning', 'IMPORT_IGNORED']]);
  const named = compileUiProgram(withScene(`${body} new Vector3();`, 'import { Vector3 } from "three";'), { sceneScripts: true });
  assert.match(named.diagnostics.find(item => item.code === 'MODULE_UNAVAILABLE').hint, /THREE\.Name/);
});

test('the board components pin 2.3.0, a program\'s own Gauge does not', async () => {
  const check = async source => (await checkUiProgram({ source })).target.runtimeVersion;
  assert.equal(await check('function App() { return <Gauge value={3} max={5} />; }'), '2.3.0');
  assert.equal(await check('import { Gauge as Dial } from "littlepress";\nfunction App() { return <Dial value={3} max={5} />; }'), '2.3.0');
  assert.equal(await check('function Gauge({ value }) { return <p>{value}</p>; }\nfunction App() { return <Gauge value={3} />; }'), '2.0.0');
});

test('the command line prints the result, writes the compiled program and sets the exit code', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-ui-check-'));
  try {
    fs.writeFileSync(path.join(directory, 'good.jsx'), 'export default function App() { return <Button>ok</Button>; }');
    fs.writeFileSync(path.join(directory, 'bad.jsx'), 'function App() { return fetch("/x"); }');
    const good = spawnSync(process.execPath, ['scripts/ui-check.mjs', path.join(directory, 'good.jsx'), '--out', path.join(directory, 'good.js')], { cwd: root, encoding: 'utf8' });
    assert.equal(good.status, 0, good.stderr);
    const printed = JSON.parse(good.stdout);
    assert.equal(printed.status, 'ok');
    assert.equal(printed.compiled, undefined);
    assert.match(fs.readFileSync(path.join(directory, 'good.js'), 'utf8'), /__lpMount\(App\)/);
    fs.writeFileSync(path.join(directory, 'scene.jsx'), sceneGuideExample());
    const scene = flags => spawnSync(process.execPath, ['scripts/ui-check.mjs', path.join(directory, 'scene.jsx'), ...flags], { cwd: root, encoding: 'utf8' });
    assert.equal(scene([]).status, 1);
    const allowed = scene(['--scene-scripts']);
    assert.equal(allowed.status, 0, allowed.stdout);
    assert.deepEqual([JSON.parse(allowed.stdout).sceneScripts, JSON.parse(allowed.stdout).runtime.version], [true, '2.3.0']);
    // The runtime it was checked against, pinned as an AegisArtifact names it.
    const manifest = fs.readFileSync(new URL(import.meta.resolve('@littlepress/aegis/assets/aegis-quickjs-ui/manifest.json')));
    assert.deepEqual(printed.runtime, {
      id: 'aegis-quickjs-ui', version: '2.0.0',
      manifest_sha256: createHash('sha256').update(manifest).digest('hex'),
    });
    const bad = spawnSync(process.execPath, ['scripts/ui-check.mjs', path.join(directory, 'bad.jsx')], { cwd: root, encoding: 'utf8' });
    assert.equal(bad.status, 1);
    assert.equal(JSON.parse(bad.stdout).diagnostics[0].code, 'API_UNAVAILABLE');
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('cookie and HTML-string names are refused only where they would fail', async () => {
  for (const source of [
    'function App() { const jar = { cookie: 3 }; return <p>{jar.cookie}</p>; }',
    'function App() { const [s, set] = useState({ cookie: 1 }); return <Button onClick={() => set({ cookie: s.cookie + 1 })}>{s.cookie}</Button>; }',
    'function App() { const parts = { innerHTML: "a", outerHTML: "b" }; const ref = useRef(null); return <p ref={ref}>{parts.innerHTML}{String(ref.current?.innerHTML ?? "")}</p>; }',
  ]) {
    const result = await checkUiProgram({ source });
    assert.equal(result.status, 'ok', `${source}\n${JSON.stringify(result.diagnostics)}`);
  }
  const refused = await checkUiProgram({ source: [
    'function App() {',
    '  const ref = useRef(null);',
    '  useEffect(() => { document.cookie = "a=1"; ref.current.innerHTML = "<b>x</b>"; }, []);',
    '  useEffect(() => { ref.current.insertAdjacentHTML("beforeend", "<i>y</i>"); globalThis.document.cookie; }, []);',
    '  return <p ref={ref} dangerouslySetInnerHTML={{ __html: "<b>x</b>" }} />;',
    '}',
  ].join('\n') });
  assert.equal(refused.status, 'invalid');
  assert.deepEqual(refused.diagnostics.map(item => [item.code, item.line, item.message.split(' ')[0]]), [
    ['API_UNAVAILABLE', 3, 'Programs'], ['API_UNAVAILABLE', 3, 'innerHTML'],
    ['API_UNAVAILABLE', 4, 'insertAdjacentHTML'], ['API_UNAVAILABLE', 4, 'Programs'],
    ['API_UNAVAILABLE', 5, 'dangerouslySetInnerHTML'],
  ]);
});

test('only a program that passed the trial carries the compiled script', async () => {
  const failed = await checkUiProgram({ source: 'function App() { return <p>{undefined.x}</p>; }' });
  assert.equal(failed.status, 'invalid');
  assert.equal(failed.compiled, undefined);
  assert.ok(failed.compiledBytes > 0);
  assert.deepEqual(codes(failed), ['error:RUNTIME_ERROR']);
  const passed = await checkUiProgram({ source: 'function App() { return <p>x</p>; }' });
  assert.equal(passed.status, 'ok');
  assert.equal(Buffer.byteLength(passed.compiled), passed.compiledBytes);
});

test('a program is tried with large text too, and one that only works with or without an appearance is refused', async () => {
  const guarded = await checkUiProgram({ source: `function App() {
    const size = lp.environment.appearance?.text.body ?? 15;
    return <p style={{ fontSize: size, color: 'var(--lp-text)' }}>Hello</p>;
  }` });
  assert.equal(guarded.status, 'ok', JSON.stringify(guarded.diagnostics));
  // Reads the appearance without checking it is there: fails in the first run, without one.
  const unguarded = await checkUiProgram({ source: 'function App() { return <p style={{ fontSize: lp.environment.appearance.text.body }}>Hi</p>; }' });
  assert.deepEqual(codes(unguarded), ['error:RUNTIME_ERROR']);
  assert.ok(!unguarded.diagnostics[0].message.startsWith('With large text'));
  // Breaks only when an appearance is present: caught by the large-text run, and said so.
  const largeOnly = await checkUiProgram({ source: `function App() {
    if (lp.environment.appearance && lp.environment.appearance.text.body > 20) throw new Error('too big');
    return <p>Hi</p>;
  }` });
  assert.equal(largeOnly.status, 'invalid');
  assert.equal(largeOnly.compiled, undefined);
  assert.deepEqual(codes(largeOnly), ['error:RUNTIME_ERROR']);
  assert.match(largeOnly.diagnostics[0].message, /^With large text from the app: Error: too big/);
  assert.match(largeOnly.diagnostics[0].hint, /lp\.environment\.appearance/);
  assert.equal(largeOnly.diagnostics[0].line, 2);
});

test('a trial that cannot run is incomplete and carries nothing to deliver', async () => {
  // Host inputs that cannot be serialized stop the trial before the program runs.
  const result = await checkUiProgram({ source: 'function App() { return <p>x</p>; }', state: { revision: 0, inputs: { total: 1n } } });
  assert.equal(result.status, 'incomplete');
  assert.deepEqual(codes(result), ['error:TRIAL_UNAVAILABLE']);
  assert.equal(result.compiled, undefined);
  assert.equal(result.smoke, undefined);
});

test('the command line writes no compiled file for a failing program, and exits 2 when there is no conclusion', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-ui-check-'));
  const run = (args, preload) => spawnSync(process.execPath, [...(preload ? ['--import', preload] : []), 'scripts/ui-check.mjs', ...args], { cwd: root, encoding: 'utf8' });
  // Replaces one module for the child process, so a broken trial engine or compiler can be simulated.
  const stub = (specifier, body) => {
    const file = path.join(directory, `stub-${specifier.replace(/\W/g, '-')}.mjs`);
    fs.writeFileSync(file, `import { registerHooks } from 'node:module';
registerHooks({ resolve(specifier, context, next) {
  if (specifier === ${JSON.stringify(specifier)}) return { url: ${JSON.stringify(`data:text/javascript,${encodeURIComponent(body)}`)}, shortCircuit: true };
  return next(specifier, context);
} });`);
    return file;
  };
  try {
    fs.writeFileSync(path.join(directory, 'crash.jsx'), 'function App() { return <p>{undefined.x}</p>; }');
    fs.writeFileSync(path.join(directory, 'good.jsx'), 'function App() { return <p>x</p>; }');
    const crash = run([path.join(directory, 'crash.jsx'), '--out', path.join(directory, 'crash.js')]);
    assert.equal(crash.status, 1, crash.stderr);
    assert.equal(JSON.parse(crash.stdout).status, 'invalid');
    assert.equal(fs.existsSync(path.join(directory, 'crash.js')), false);

    const noTrial = run([path.join(directory, 'good.jsx'), '--out', path.join(directory, 'no-trial.js')],
      stub('@littlepress/aegis/trial', 'export async function trialRun() { throw new Error("engine missing"); } export const largeTextEnvironment = environment => environment; export const UI_CATALOG = { components: [], sceneComponents: [], sceneScriptNames: [] };'));
    assert.equal(noTrial.status, 2, noTrial.stderr);
    const trialResult = JSON.parse(noTrial.stdout);
    assert.equal(trialResult.status, 'incomplete');
    assert.equal(trialResult.diagnostics[0].code, 'TRIAL_UNAVAILABLE');
    assert.match(trialResult.diagnostics[0].message, /engine missing/);
    assert.equal(fs.existsSync(path.join(directory, 'no-trial.js')), false);

    const noCompiler = run([path.join(directory, 'good.jsx'), '--out', path.join(directory, 'no-compiler.js')],
      stub('oxc-transform', 'export function transformSync() { throw new Error("compiler missing"); }'));
    assert.equal(noCompiler.status, 2, noCompiler.stderr);
    const compileResult = JSON.parse(noCompiler.stdout);
    assert.equal(compileResult.status, 'incomplete');
    assert.deepEqual(compileResult.diagnostics.map(item => item.code), ['COMPILE_FAILED']);
    assert.match(compileResult.diagnostics[0].message, /compiler missing/);
    assert.equal(fs.existsSync(path.join(directory, 'no-compiler.js')), false);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('plain text mentioning lp-image or HostImage stays on 2.0.0; real HostImage or lp-image nodes select 2.1.0', async () => {
  for (const plainSource of [
    'function App() { return <p>lp-image</p>; }',
    'function App() { const label = "lp-image"; return <p>{label} and HostImage</p>; }',
    'function App() { const HostImage = ({ text }) => <p>{text}</p>; return <HostImage text="custom" />; }',
  ]) {
    const result = await checkUiProgram({ source: plainSource });
    assert.equal(result.status, 'ok', `${plainSource}\n${JSON.stringify(result.diagnostics)}`);
    assert.deepEqual(result.target, { runtimeId: 'aegis-quickjs-ui', runtimeVersion: '2.0.0' }, plainSource);
    assert.equal(result.imageKeys, undefined);
  }

  for (const imageSource of [
    'function App() { return <HostImage imageKey="hero" alt="Hero photo" />; }',
    'import { HostImage } from "littlepress";\nfunction App() { const [show, setShow] = useState(false); return <div><Button onClick={() => setShow(true)}>Show</Button>{show ? <HostImage imageKey="hero" alt="Hero" /> : <p>Hidden</p>}</div>; }',
    'function App() { return React.createElement("lp-image", { "image-key": "hero", alt: "Hero" }); }',
  ]) {
    const result = await checkUiProgram({ source: imageSource });
    assert.equal(result.status, 'ok', `${imageSource}\n${JSON.stringify(result.diagnostics)}`);
    assert.deepEqual(result.target, { runtimeId: 'aegis-quickjs-ui', runtimeVersion: '2.1.0' }, imageSource);
  }
});

test('plain text mentioning CanvasExport stays on 2.0.0; real CanvasExport or lp-canvas-export selects 2.1.0', async () => {
  for (const plainSource of [
    'function App() { return <p>lp-canvas-export</p>; }',
    'function App() { const CanvasExport = ({ label }) => <p>{label}</p>; return <CanvasExport label="local" />; }',
  ]) {
    const result = await checkUiProgram({ source: plainSource });
    assert.equal(result.status, 'ok', `${plainSource}\n${JSON.stringify(result.diagnostics)}`);
    assert.deepEqual(result.target, { runtimeId: 'aegis-quickjs-ui', runtimeVersion: '2.0.0' }, plainSource);
  }

  for (const exportSource of [
    'function App() { return <Column><Canvas id="sketch" width={200} height={120} draw={() => {}} /><CanvasExport target="sketch" filename="sketch.png" label="Export PNG" /></Column>; }',
    'import { CanvasExport } from "littlepress";\nfunction App() { return <Column><Canvas id="sketch" width={200} height={120} draw={() => {}} /><CanvasExport target="sketch">Save</CanvasExport></Column>; }',
    'function App() { return React.createElement("lp-canvas-export", { target: "sketch", filename: "sketch.png", label: "Export PNG" }); }',
  ]) {
    const result = await checkUiProgram({ source: exportSource });
    assert.equal(result.status, 'ok', `${exportSource}\n${JSON.stringify(result.diagnostics)}`);
    assert.deepEqual(result.target, { runtimeId: 'aegis-quickjs-ui', runtimeVersion: '2.1.0' }, exportSource);
  }
});

test('an InstancedMesh3D is charged its shape once per instance against the vertex budget', async () => {
  const dense = await checkUiProgram({
    source: `function App() {
      const spheres = Array.from({ length: 2048 }, (_, i) => [i % 64, Math.floor(i / 64), 0, 0.4, 0.4, 0.4, 1, 1, 1]);
      return <Scene3D height={260}><InstancedMesh3D geometry="sphere" args={[0.5, 64, 48]} instances={spheres} /></Scene3D>;
    }`,
  });
  assert.equal(dense.status, 'invalid', JSON.stringify(dense.diagnostics));
  assert.equal(dense.diagnostics[0].code, 'NODE_LIMIT');
  assert.match(dense.diagnostics[0].message, /once per instance/);

  const boxes = await checkUiProgram({
    source: `function App() {
      const bars = Array.from({ length: 2048 }, (_, i) => [i % 64, 0.5, Math.floor(i / 64), 0.4, 1, 0.4, 0.2, 0.6, 1]);
      return <Scene3D height={260}><InstancedMesh3D geometry="box" instances={bars} /></Scene3D>;
    }`,
  });
  assert.equal(boxes.status, 'ok', JSON.stringify(boxes.diagnostics));
});

test('InstancedMesh3D, procedural scene reflections, edges, emissiveIntensity, planRoute and moving shapes pin to 2.3.0', async () => {
  const instanced = await checkUiProgram({
    source: `function App() {
      const bars = [[0, 0.5, 0, 0.5, 1, 0.5, 0.1, 0.8, 1], [1, 1, 0, 0.5, 2, 0.5, 1.4, 0.6, 0.2]];
      return <Scene3D height={260} reflections="cyber" bloom={0.6}><InstancedMesh3D geometry="box" args={[1, 1, 1]} instances={bars} metalness={0.7} roughness={0.25} /></Scene3D>;
    }`,
  });
  assert.equal(instanced.status, 'ok', JSON.stringify(instanced.diagnostics));
  assert.deepEqual(instanced.target, { runtimeId: 'aegis-quickjs-ui', runtimeVersion: '2.3.0' });

  const envOnly = await checkUiProgram({
    source: `function App() {
      return <Scene3D height={240} reflections="studio"><Box color="#38bdf8" metalness={0.8} roughness={0.2} emissive="#0ea5e9" emissiveIntensity={1.6} /></Scene3D>;
    }`,
  });
  assert.equal(envOnly.status, 'ok', JSON.stringify(envOnly.diagnostics));
  assert.deepEqual(envOnly.target, { runtimeId: 'aegis-quickjs-ui', runtimeVersion: '2.3.0' });

  const edges = await checkUiProgram({
    source: `function App() {
      return <Scene3D height={240} edges={0.5}><Box color="#94a3b8" /></Scene3D>;
    }`,
  });
  assert.equal(edges.status, 'ok', JSON.stringify(edges.diagnostics));
  assert.deepEqual(edges.target, { runtimeId: 'aegis-quickjs-ui', runtimeVersion: '2.3.0' });

  const routes = await checkUiProgram({
    source: `function App() {
      const route = planRoute([-3, 0, 0], [3, 0, 0], { around: [{ position: [0, 1, 0], size: [1, 2, 4] }] });
      const at = routeAt(route, 2);
      return <Scene3D height={240}><Box position={[0, 1, 0]} size={[1, 2, 4]} /><Box position={at.position} size={[0.3, 0.3, 0.3]} /></Scene3D>;
    }`,
  });
  assert.equal(routes.status, 'ok', JSON.stringify(routes.diagnostics));
  assert.deepEqual(routes.target, { runtimeId: 'aegis-quickjs-ui', runtimeVersion: '2.3.0' });

  // A shape moved straight through a still one: 2.3.0 steers it round, with no warning left to give.
  const moving = await checkUiProgram({
    source: `function App() {
      const [x, setX] = useState(-4);
      useFrame(delta => setX(value => Math.min(4, value + delta * 2)));
      return <Scene3D height={240}><Box position={[0, 1, 0]} size={[1, 2, 4]} /><Box position={[x, 0.2, 0]} size={[0.6, 0.4, 0.6]} /></Scene3D>;
    }`,
  });
  assert.equal(moving.status, 'ok', JSON.stringify(moving.diagnostics));
  assert.deepEqual(moving.target, { runtimeId: 'aegis-quickjs-ui', runtimeVersion: '2.3.0' });
  assert.ok(!moving.diagnostics.some(item => item.code === 'SCENE_PASS_THROUGH'), JSON.stringify(moving.diagnostics));

  const through = await checkUiProgram({
    source: `function App() {
      const [x, setX] = useState(-4);
      useFrame(delta => setX(value => Math.min(4, value + delta * 2)));
      return <Scene3D height={240} collide={false}><Box position={[0, 1, 0]} size={[1, 2, 4]} /><Box position={[x, 0.2, 0]} size={[0.6, 0.4, 0.6]} /></Scene3D>;
    }`,
  });
  assert.deepEqual(through.target, { runtimeId: 'aegis-quickjs-ui', runtimeVersion: '2.3.0' });
  assert.match(through.diagnostics.find(item => item.code === 'SCENE_PASS_THROUGH')?.message ?? '', /Leave `collide` on/);

  // A wireframe or a faint shape is seen through: the runtime lets movers pass it, and so does the report.
  for (const look of ['wireframe', 'opacity={0.2}']) {
    const ghost = await checkUiProgram({
      source: `function App() {
        const [x, setX] = useState(-4);
        useFrame(delta => setX(value => Math.min(4, value + delta * 2)));
        return <Scene3D height={240} collide={false}><Box position={[0, 1, 0]} size={[1, 2, 4]} ${look} /><Box position={[x, 0.2, 0]} size={[0.6, 0.4, 0.6]} /></Scene3D>;
      }`,
    });
    assert.ok(!ghost.diagnostics.some(item => item.code === 'SCENE_PASS_THROUGH'), `${look}: ${JSON.stringify(ghost.diagnostics)}`);
  }
});

test('a scene whose shapes stay still keeps the 2.2.0 target', async () => {
  const still = await checkUiProgram({ source: 'function App() { return <Scene3D height={240} shadows><Box position={[0, 1, 0]} /></Scene3D>; }' });
  assert.equal(still.status, 'ok', JSON.stringify(still.diagnostics));
  assert.deepEqual(still.target, { runtimeId: 'aegis-quickjs-ui', runtimeVersion: '2.2.0' });
});

test('an environment prop outside Scene3D does not pin a program to 2.3.0', async () => {
  const card = await checkUiProgram({
    source: `function Total({ environment }) { return <p>{environment.locale}</p>; }
    function App() { const environment = useEnvironment(); return <Total environment={environment} />; }`,
  });
  assert.equal(card.status, 'ok', JSON.stringify(card.diagnostics));
  assert.notEqual(card.target.runtimeVersion, '2.3.0');
});

test('mirror and reflections pin the scene runtime when an earlier prop holds an arrow function', async () => {
  const reflections = await checkUiProgram({
    source: `function App() {
      return <Scene3D height={240} onClick={() => 1} label="a > b" reflections="studio"><Box color="#38bdf8" metalness={0.8} /></Scene3D>;
    }`,
  });
  assert.equal(reflections.status, 'ok', JSON.stringify(reflections.diagnostics));
  assert.equal(reflections.target.runtimeVersion, '2.3.0');
  const mirror = await checkUiProgram({
    source: `function App() {
      return <Scene3D height={240} onClick={() => 1} mirror><Box color="#38bdf8" /></Scene3D>;
    }`,
  });
  assert.equal(mirror.status, 'ok', JSON.stringify(mirror.diagnostics));
  assert.equal(mirror.target.runtimeVersion, '2.2.0');
  const inner = await checkUiProgram({
    source: `function App() {
      const look = { reflections: 'studio' };
      return <Scene3D height={240} camera={{ position: [0, 2, 5] }}><Box color="#38bdf8" /></Scene3D>;
    }`,
  });
  assert.notEqual(inner.target.runtimeVersion, '2.3.0');
});

test('2.3.0 scene props pin the scene runtime however the source spells them', async () => {
  const scene = (open, body = '<Box color="#38bdf8" metalness={0.8} />') => `function App() {
      const go = () => {};
      return ${open}${body}</Scene3D>;
    }`;
  const cases = {
    'block comment with a quote': scene(`<Scene3D height={240} onPick={() => { /* don't */ go(); }} reflections="studio">`),
    'line comment with a quote': scene(`<Scene3D height={240} onPick={() => { // it's\n go(); }} reflections="studio">`),
    'JSX text with a quote': scene(`<Scene3D height={240} label={<Text>Don't</Text>} reflections="studio">`),
    'regex with a quote': scene(`<Scene3D height={240} onPick={s => /"/.test(s)} reflections="studio">`),
    'spread object literal': scene(`<Scene3D height={240} {...{ reflections: "studio" }}>`),
    'spread variable (trial only)': `function App() {
      const look = { reflections: 'studio' };
      return <Scene3D height={240} {...look}><Box color="#38bdf8" /></Scene3D>;
    }`,
    'element factory call': `function App() { return h(Scene3D, { height: 240, reflections: 'studio' }, h(Box, { color: '#38bdf8' })); }`,
    'quoted emissiveIntensity': scene('<Scene3D height={240}>', '<Box color="#38bdf8" emissive="#0ea5e9" emissiveIntensity="2" />'),
    'spaced emissiveIntensity': scene('<Scene3D height={240}>', '<Box color="#38bdf8" emissive="#0ea5e9" emissiveIntensity = {2} />'),
    'spread emissiveIntensity': scene('<Scene3D height={240}>', '<Box color="#38bdf8" emissive="#0ea5e9" {...{ emissiveIntensity: 2 }} />'),
  };
  for (const [name, source] of Object.entries(cases)) {
    const result = await checkUiProgram({ source });
    assert.equal(result.status, 'ok', `${name}: ${JSON.stringify(result.diagnostics)}`);
    assert.equal(result.target?.runtimeVersion, '2.3.0', name);
  }
  const later = await checkUiProgram({
    source: `function App() {
      const [look, setLook] = useState({});
      return <div><button onClick={() => setLook({ reflections: 'studio' })}>Shine</button><Scene3D height={240} {...look}><Box color="#38bdf8" /></Scene3D></div>;
    }`,
  });
  assert.equal(later.status, 'ok', JSON.stringify(later.diagnostics));
  assert.equal(later.target.runtimeVersion, '2.3.0');
  const card = await checkUiProgram({
    source: `function Total({ environment }) { return <p>{environment.locale}</p>; }
    function App() { const environment = useEnvironment(); const note = "it's /* not */ reflections"; return <Total environment={environment} label={note} />; }`,
  });
  assert.equal(card.status, 'ok', JSON.stringify(card.diagnostics));
  assert.notEqual(card.target.runtimeVersion, '2.3.0');
});
