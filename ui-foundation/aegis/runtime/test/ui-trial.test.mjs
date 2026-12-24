import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { trialRun, UI_CATALOG } from '@littlepress/aegis/trial';
import { compileExample } from '../scripts/build-ui.mjs';

const run = async (jsx, options) => trialRun(await compileExample(jsx), options);
const example = name => fs.readFileSync(new URL(`../assets/aegis-quickjs-ui/example/${name}`, import.meta.url), 'utf8');

test('every packaged example renders, animates and survives one click', async () => {
  for (const id of ['projectile', 'bounce', 'budget', 'orbits', 'surface']) {
    const state = JSON.parse(example(`${id}-state.json`));
    const result = await trialRun(example(`${id}.js`), { state });
    assert.equal(result.status, 'ok', `${id}: ${JSON.stringify(result.failure)}`);
    assert.deepEqual(result.unsupported, [], id);
    assert.ok(result.stats.elements > 5, id);
    assert.equal(result.interacted, 'click', id);
  }
});

test('standard page habits work: imports of hooks as globals, createRoot, timers and canvas', async () => {
  const result = await run(`
    function Clock() {
      const [ticks, setTicks] = React.useState(0);
      const ref = useRef(null);
      useEffect(() => { const id = setInterval(() => setTicks(value => value + 1), 100); return () => clearInterval(id); }, []);
      useEffect(() => { const ctx = ref.current.getContext('2d'); ctx.fillStyle = 'red'; ctx.fillRect(0, 0, ticks, 10); ctx.fillText(String(ctx.measureText('abc').width > 0), 0, 20); }, [ticks]);
      return <div style={{ display: 'flex', gap: 8 }}><span>{ticks}</span><canvas ref={ref} width={100} height={30} /></div>;
    }
    ReactDOM.createRoot(document.getElementById('root')).render(<Clock />);
  `, { frames: 10, interact: false });
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  assert.ok(result.frames >= 5 && result.stats.canvasCommands > 5);
});

test('a runtime error reports its message and line, and stops the program', async () => {
  const result = await run(`function App() {\n  const value = undefined;\n  return <p>{value.length}</p>;\n}`);
  assert.equal(result.status, 'invalid');
  assert.equal(result.failure.code, 'program_error');
  assert.match(result.failure.message, /length|undefined/);
  assert.equal(result.failure.line, 3);
});

test('a program without a component, or with an endless loop, fails with a stable code', async () => {
  const none = await run('const x = 1;');
  assert.equal(none.status, 'invalid');
  assert.match(none.failure.message, /component named App/);
  const loop = await run('function App() { while (true) {} }');
  assert.equal(loop.status, 'invalid');
  assert.equal(loop.failure.code, 'cpu_limit');
});

test('the network, pictures and sound are absent, with an explanation for the author', async () => {
  for (const [source, pattern] of [['fetch("/x")', /network/], ['new Image()', /pictures/], ['new Audio("a.mp3")', /sound/], ['new WebSocket("wss://x")', /network/]]) {
    const result = await run(`function App() { ${source}; return <p>x</p>; }`);
    assert.equal(result.status, 'invalid', source);
    assert.match(result.failure.message, pattern, source);
  }
  const globals = await run('function App() { return <p>{[typeof XMLHttpRequest, typeof importScripts, typeof postMessage, typeof indexedDB, typeof __lpEmit, typeof __lpHost].join(",")}</p>; }');
  assert.equal(globals.status, 'ok');
});

test('unsupported tags are replaced and counted without failing the program', async () => {
  const result = await run('function App() { return <div className="p-4 flex"><img src="https://example.com/a.png" /><a href="https://example.com">x</a><p>ok</p></div>; }');
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.unsupported.map(entry => entry.what).sort(), ['attribute:className', 'attribute:href', 'attribute:src', 'tag:a', 'tag:img']);
});

test('a program may name its own variable h; the JSX factory is not a bare global', async () => {
  const result = await run('function App() { const h = 40, Fragment = 1; return <><svg viewBox="0 0 10 50"><rect width={10} height={h + Fragment} /></svg></>; }');
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
});

test('number and date formatting from habit works without Intl in the engine', async () => {
  const result = await run(`function App() {
    const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(1234.5);
    const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 }).format(0.1234);
    const plain = (1234567.891).toLocaleString();
    const fixed = (8000).toLocaleString('zh-CN', { minimumFractionDigits: 2 });
    const date = new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(new Date(2026, 10, 18));
    lp.report('formatted', [money, percent, plain, fixed, date, (-0.0004).toLocaleString()]);
    return <p>{money}</p>;
  }`);
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  assert.deepEqual(result.reports[0].data, ['$1,234.50', '12.3%', '1,234,567.891', '8,000.00', '2026-11-18', '0']);
});

test('SVG glow filters, arrow markers and patterns are kept; vendor-prefixed styles are dropped quietly', async () => {
  const result = await run(`function App() { return <svg viewBox="0 0 100 100">
    <defs>
      <filter id="glow"><feGaussianBlur stdDeviation="2" result="b" /><feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge></filter>
      <marker id="arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0 0L6 3L0 6z" /></marker>
      <pattern id="dots" width="4" height="4" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1" /></pattern>
    </defs>
    <circle cx="50" cy="50" r="20" filter="url(#glow)" fill="url(#dots)" style={{ WebkitTapHighlightColor: 'transparent', paintOrder: 'stroke' }} />
    <line x1="0" y1="0" x2="40" y2="40" stroke="black" markerEnd="url(#arrow)" />
    <feImage href="https://example.com/a.png" />
  </svg>; }`);
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  assert.deepEqual(result.unsupported.map(entry => entry.what).sort(), ['attribute:href', 'tag:feImage']);
});

test('the drawn look of a 3D scene passes the operation checks', async () => {
  const result = await run(`function App() {
    const [at, setAt] = useState([0, 0.8, 0]);
    return <Scene3D tone="neutral" shadows dof={0.5} ink={0.6} inkColor="#22304a" fog={{ color: '#a8d6ff', near: 10, far: 60 }}
      sky={{ top: '#0f55d0', horizon: '#a8d6ff', sun: 0.5, clouds: 0.9 }} camera={{ position: [4, 3, 7], target: [0, 0.5, 0], follow: 'ball' }}>
      <DirectionalLight color="#ffe9c2" intensity={2.2} position={[-6, 10, 6]} />
      <Plane size={[30, 30]} rotation={[-Math.PI / 2, 0, 0]} material="toon" brush={0.8} brushSize={3} onClick={event => { lp.report('ground', { point: event.point ?? null }); setAt([1, 0.8, 1]); }} />
      <Sphere name="ball" radius={0.8} position={at} material="toon" outline={0.04} outlineColor="#3a1410" />
      <Ocean3D drawn wind={4} />
    </Scene3D>;
  }`);
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  assert.deepEqual(result.unsupported, []);
  assert.equal(result.stats.tags['lp-scene3d'], 1);
  assert.equal(result.stats.tags['lp-ocean3d'], 1);
  // A trial click has no place in the scene: programs read `event.point` only when it is there.
  assert.equal(result.interacted, 'click');
  assert.deepEqual(result.reports, [{ name: 'ground', data: { point: null } }]);
});

test('a 3D scene is described with checked nodes and needs no WebGL to be tried', async () => {
  const result = await run(`function App() {
    const [spin, setSpin] = useState(0);
    useFrame(delta => setSpin(value => value + delta));
    return <Scene3D height={240} camera={{ position: [3, 2, 4] }}>
      <DirectionalLight position={[2, 4, 3]} intensity={1.2} />
      <Box size={[1, 1, 1]} rotation={[0, spin, 0]} color="#2f6fde" onClick={() => lp.report('box', { spin: spin > 0 })} />
      <Sphere radius={0.4} position={[1.5, 0, 0]} />
      <Line3D points={[[0, 0, 0], [1, 1, 1]]} dashed />
      <Arrow3D from={[0, 0, 0]} to={[0, 2, 0]} />
      <Label3D position={[0, 2.2, 0]}>up</Label3D>
      <Surface3D values={[[0, 1], [1, 0]]} xRange={[-1, 1]} zRange={[-1, 1]} />
      <Axes3D size={2} />
      <Mesh geometry="teapot" href="https://example.com/model.glb" />
    </Scene3D>;
  }`);
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  assert.equal(result.stats.tags['lp-scene3d'], 1);
  assert.ok(result.stats.tags['lp-mesh'] >= 2 && result.stats.tags['lp-line3d'] >= 5 && result.stats.tags['lp-label3d'] >= 4);
  assert.equal(result.interacted, 'click');
  assert.deepEqual(result.reports, [{ name: 'box', data: { spin: true } }]);
  // A component passes on only the props it knows, so `href` never reaches the display.
  assert.deepEqual(result.unsupported.map(entry => entry.what), ['attribute:lp-mesh geometry value']);
});

test('the largest promised surface and line reach the display, and a stray NaN does not empty them', async () => {
  const result = await run(`function App() {
    const values = useMemo(() => Array.from({ length: 128 }, (_, row) => Array.from({ length: 128 }, (_, col) => {
      const r = Math.hypot(col - 64, row - 64) / 6;
      return -Math.sin(r) / r * 3.14159265;   // NaN at the centre
    })), []);
    const points = useMemo(() => Array.from({ length: 4096 }, (_, i) => [Math.cos(i / 50) * -12.3456789, i / 1000, Math.sin(i / 50) * 9.87654321]), []);
    return <Scene3D><Surface3D values={values} xRange={[-3, 3]} zRange={[-3, 3]} /><Line3D points={points} /><Sphere position={[NaN, 1, Infinity]} radius={0.3} /></Scene3D>;
  }`, { interact: false });
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  assert.deepEqual(result.unsupported, []);
});

test('reports are rate limited instead of failing the program', async () => {
  const result = await run('function App() { for (let i = 0; i < 200; i++) lp.report("tick", { i }); lp.report("bad name!", 1); lp.report("big", "x".repeat(5000)); return <p>x</p>; }');
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  assert.equal(result.reports.length, 20);
});

test('a Host action called during the trial resolves as cancelled', async () => {
  const result = await run(`function App() {
    const [status, setStatus] = useState('idle');
    return <Button onClick={async () => { const outcome = await lp.invoke('booking.create', { seats: 2 }); setStatus(outcome.status); lp.report('done', { status: outcome.status }); }}>{status}</Button>;
  }`);
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  assert.deepEqual(result.requests, [{ kind: 'invoke', name: 'booking.create' }]);
  assert.deepEqual(result.reports, [{ name: 'done', data: { status: 'cancelled' } }]);
});

test('memory beyond the heap limit fails the program, not the Host', async () => {
  const result = await run('function App() { const keep = []; for (let i = 0; i < 4000; i++) keep.push(new Array(100000).fill(i)); return <p>{keep.length}</p>; }');
  assert.equal(result.status, 'invalid');
  assert.ok(['program_error', 'cpu_limit', 'engine_error'].includes(result.failure.code), result.failure.code);
});

test('a removed node can be put back, with what it had and what changed while it was away', async () => {
  const result = await run(`
    function App() {
      const ref = useRef(null);
      const [clicks, setClicks] = useState(0);
      useEffect(() => {
        const host = ref.current;
        const box = document.createElement('div');
        box.setAttribute('data-kind', 'box');
        box.style.color = 'red';
        const label = document.createElement('span');
        label.textContent = 'first';
        box.appendChild(label);
        const button = document.createElement('button');
        button.textContent = 'press';
        button.addEventListener('click', () => setClicks(value => value + 1));
        box.appendChild(button);
        host.appendChild(box);
        box.remove();
        // Changes while it is away, including a new child and a child taken out.
        label.textContent = 'second';
        box.setAttribute('title', 'later');
        box.style.color = 'blue';
        const extra = document.createElement('em');
        box.appendChild(extra);
        extra.remove();
        host.appendChild(box);
        host.removeChild(box);
        host.insertBefore(box, host.firstChild);
        lp.report('restored', { connected: button.isConnected, text: host.textContent });
      }, []);
      return <div ref={ref}><p>{clicks}</p></div>;
    }
  `);
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  assert.deepEqual(result.reports[0].data, { connected: true, text: 'secondpress0' });
  // The restored button still answers a click: the paragraph re-rendered with the new count.
  assert.equal(result.interacted, 'click');
  assert.deepEqual(result.unsupported, []);
});

test('a program that is slow on every frame ends the trial instead of holding the caller', async () => {
  const slow = `
    function App() {
      const [tick, setTick] = useState(0);
      useEffect(() => { const id = requestAnimationFrame(() => setTick(value => value + 1)); return () => cancelAnimationFrame(id); }, [tick]);
      let sum = 0;
      for (let index = 0; index < 150000; index++) sum += Math.sqrt(index);
      return <p>{tick} {Math.round(sum)}</p>;
    }
  `;
  // Each frame stays under the limit for one step, so only the total can stop it.
  const stopped = await run(slow, { budgetMs: 40, interact: false });
  assert.equal(stopped.status, 'invalid');
  assert.equal(stopped.failure.code, 'trial_time');
  assert.ok(stopped.frames < 30);
  const finished = await run(slow, { interact: false });
  assert.equal(finished.status, 'ok', JSON.stringify(finished.failure));
  assert.equal(finished.frames, 30);
  // A caller cannot ask for an unbounded number of frames.
  const many = await run(`function App() { const [n, setN] = useState(0); useEffect(() => { requestAnimationFrame(() => setN(n + 1)); }, [n]); return <p>{n}</p>; }`, { frames: 100000, interact: false });
  assert.equal(many.frames, 240);
});

test('a program that answers every Host reply with a new request cannot hold the trial', async () => {
  const result = await run(`
    function App() {
      useEffect(() => { const again = () => lp.invoke('more', {}).then(again); again(); }, []);
      return <p>asking</p>;
    }
  `, { budgetMs: 150, interact: false });
  assert.equal(result.status, 'invalid');
  assert.equal(result.failure.code, 'trial_time');
  assert.ok(result.requests.length > 10);
});

test('CSS written in a style element is not shown as text', async () => {
  const result = await run(`
    function App() {
      return <div><style>{'@keyframes pulse { 0% {opacity:1} 50% {opacity:0.45} 100% {opacity:1} }'}</style><h1>Unmute</h1><p style={{ animation: 'pulse 1s infinite' }}>Step 1</p></div>;
    }
  `);
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  assert.deepEqual(result.unsupported.map(entry => entry.what).sort(), ['style:animation', 'tag:style']);
});

test('a trial counts the 2.3.0 scene attributes a program sets', async () => {
  const result = await run(`function App() {
    const look = { reflections: 'studio', edges: 0.5 };
    return <Scene3D {...look}>
      <Box emissive="#0ea5e9" emissiveIntensity={2} />
      <InstancedMesh3D instances={[[0, 0, 0]]} {...{ emissiveIntensity: 1.5 }} />
      <Sphere emissive="#0ea5e9" />
    </Scene3D>;
  }`);
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  assert.deepEqual(result.stats.sceneAttributes, { 'lp-scene3d reflections': 1, 'lp-scene3d edges': 1, 'lp-mesh emissive-intensity': 1, 'lp-instanced-mesh emissive-intensity': 1 });
  const plain = await run(`function App() { return <Scene3D mirror><Box emissive="#0ea5e9" /></Scene3D>; }`);
  assert.equal(plain.status, 'ok', JSON.stringify(plain.failure));
  assert.deepEqual(plain.stats.sceneAttributes, {});
});

test('a program moves around still boxes with planRoute and routeAt', async () => {
  const result = await run(`function App() {
    const shelves = [{ position: [0, 1, 0], size: [2, 2, 6] }];
    const route = useMemo(() => planRoute([-4, 0.2, 0], [4, 0.2, 0], { around: shelves, clearance: 0.4 }), []);
    const [walked, setWalked] = useState(0);
    useFrame(delta => setWalked(value => value + delta * 30));
    const at = routeAt(route, walked);
    return <Scene3D>
      {shelves.map((shelf, index) => <Box key={index} position={shelf.position} size={shelf.size} />)}
      <Box position={at.position} rotation={[0, at.heading, 0]} size={[0.3, 0.4, 0.3]} color="#f97316" />
    </Scene3D>;
  }`, { sceneTrace: true, frames: 40, interact: false });
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  const mover = result.scene.first[0].nodes.filter(node => node.tag === 'lp-mesh')[1];
  const spots = result.scene.changes.filter(change => change.id === mover.id && change.name === 'position').map(change => change.value.split(' ').map(Number));
  assert.ok(spots.length > 10, `${spots.length}`);
  assert.deepEqual(spots.at(-1), [4, 0.2, 0]);
  for (const [x, , z] of spots) assert.ok(Math.abs(x) > 1 + 0.3 || Math.abs(z) > 3 + 0.3, `${x} ${z} is in or by the shelf`);
});

test('text: what the page says after the frames and before the click, moved and removed pieces included', async () => {
  const source = `function App() {
    const [late, setLate] = useState(false), [order, setOrder] = useState(['b', 'a']), [clicked, setClicked] = useState(false);
    useEffect(() => { const id = setTimeout(() => { setLate(true); setOrder(['a', 'c', 'b']); }, 50); return () => clearTimeout(id); }, []);
    return <div><h2>Tank</h2><p>{45}%</p><svg viewBox="0 0 9 9" role="img" aria-label="x"><text>{'4,500'} %</text></svg>
      {!late && <p>early</p>}{late && <p>late</p>}<ul>{order.map(name => <li key={name}>{name}</li>)}</ul>
      <button onClick={() => setClicked(true)}>{clicked ? 'clicked' : 'press'}</button></div>;
  }`;
  const result = await run(source, { text: true });
  assert.equal(result.interacted, 'click');
  assert.equal(result.text, 'Tank 45% 4,500 % late a c b press');
  assert.equal((await run(source)).text, undefined);
  assert.equal((await run("function App() { return <p>{'x'.repeat(3000)}{'y'.repeat(3000)}{Array.from({ length: 20 }, () => 'z'.repeat(1000))}</p>; }", { text: true })).text.length, 20000);
});

test('planRoute plans across a floor of 300 boxes well inside the trial time', async () => {
  const result = await run(`function App() {
    const boxes = [];
    for (let row = 0; row < 20; row++) for (let bay = 0; bay < 15; bay++) boxes.push({ position: [bay * 2.4 - 18, 1, row * 3 - 30], size: [2, 2, 1.2] });
    const routes = [[-20, -32, 15, 1.5], [20, 30, -15, -1.5], [-20, 30, 0, -25.5], [20, -32, 7, 16.5]]
      .map(([x, z, gx, gz]) => planRoute([x, 0, z], [gx, 0, gz], { around: boxes, clearance: 0.45 }));
    return <Scene3D>{routes.map((route, index) => route.reached && <Box key={index} position={route.points.at(-1)} />)}</Scene3D>;
  }`, { frames: 1, interact: false });
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  assert.equal(result.stats.tags['lp-mesh'], 4);
});

/** The positions (and other values) the display was sent for one node, in order, starting from the first snapshot. */
function sent(scene, id, name = 'position') {
  const first = scene.first[0].nodes.find(node => node.id === id)?.attributes[name];
  return [first, ...scene.changes.filter(change => change.id === id && change.name === name).map(change => change.value)].filter(value => value !== undefined);
}
const xyz = value => String(value).split(' ').map(Number);
/** The last position each node was sent in every frame. */
function framesOf(scene, ids) {
  const now = Object.fromEntries(ids.map(id => [id, xyz(scene.first[0].nodes.find(node => node.id === id).attributes.position)]));
  const out = [];
  let frame = null;
  for (const change of scene.changes) {
    if (frame !== null && change.frame !== frame) out.push({ ...now });
    frame = change.frame;
    if (ids.includes(change.id) && change.name === 'position') now[change.id] = xyz(change.value);
  }
  out.push({ ...now });
  return out;
}
/** Where one node was shown in every frame, as `[x, z, turn]`, its turn about y from `rotation`. */
function footprints(scene, id) {
  const node = scene.first[0].nodes.find(item => item.id === id), out = [];
  let [x, , z] = xyz(node.attributes.position), turn = node.attributes.rotation ? xyz(node.attributes.rotation)[1] : 0, frame = null;
  for (const change of scene.changes) {
    if (change.id !== id || (change.name !== 'position' && change.name !== 'rotation')) continue;
    if (frame !== null && change.frame !== frame) out.push([x, z, turn]);
    frame = change.frame;
    if (change.name === 'position') [x, , z] = xyz(change.value); else turn = change.value == null ? 0 : xyz(change.value)[1];
  }
  out.push([x, z, turn]);
  return out;
}
/** Whether two rectangles on the ground, each `[x, z, width, depth, turn]` (turned as three.js turns about y), overlap. */
function overlaps(a, b) {
  const corners = ([x, z, w, d, turn]) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, k]) => {
    const u = i * w / 2, v = k * d / 2;
    return [x + Math.cos(turn) * u + Math.sin(turn) * v, z - Math.sin(turn) * u + Math.cos(turn) * v];
  });
  const ca = corners(a), cb = corners(b);
  for (const turn of [a[4], b[4]]) {
    for (const [ux, uz] of [[Math.cos(turn), -Math.sin(turn)], [Math.sin(turn), Math.cos(turn)]]) {
      const pa = ca.map(([x, z]) => x * ux + z * uz), pb = cb.map(([x, z]) => x * ux + z * uz);
      if (Math.max(...pa) <= Math.min(...pb) + 1e-6 || Math.max(...pb) <= Math.min(...pa) + 1e-6) return false;
    }
  }
  return true;
}
const inShelf = ([x, , z], margin) => Math.abs(x) < 0.5 + margin && Math.abs(z) < 2 + margin;
const shelfProgram = (scene, move) => `function App() {
  const [x, setX] = useState(-4);
  ${move ?? 'useFrame(delta => setX(value => Math.min(4, value + delta * 2)));'}
  return ${scene}
    <Box position={[0, 1, 0]} size={[1, 2, 4]} />
    <Box position={[x, 0.2, 0]} size={[0.6, 0.4, 0.6]} color="#f97316" />
    <Label3D text="R1" position={[x, 0.8, 0]} />
  </Scene3D>;
}`;
const meshes = (result, tag = 'lp-mesh') => result.scene.first[0].nodes.filter(node => node.tag === tag);

test('a shape moved straight through a still one is shown going around it, its label with it', async () => {
  const result = await run(shelfProgram('<Scene3D>'), { sceneTrace: true, frames: 160, frameMs: 50, interact: false });
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  const [, mover] = meshes(result), label = meshes(result, 'lp-label3d')[0];
  const spots = sent(result.scene, mover.id).map(xyz);
  // Its middle keeps more than half its width (0.3) from the shelf, so its sides do not touch it.
  for (const spot of spots) assert.ok(!inShelf(spot, 0.3), `${spot} touches the shelf`);
  // Turned the way it goes, no corner of it touches the shelf either.
  for (const [x, z, turn] of footprints(result.scene, mover.id)) assert.ok(!overlaps([x, z, 0.6, 0.6, turn], [0, 0, 1, 4, 0]), `at ${x} ${z} turned ${turn} it touches the shelf`);
  assert.ok(spots.some(([, , z]) => Math.abs(z) > 2), 'it went around the shelf');
  assert.deepEqual(spots.at(-1), [4, 0.2, 0]);
  for (const frame of framesOf(result.scene, [mover.id, label.id])) {
    const [mx, , mz] = frame[mover.id], [lx, , lz] = frame[label.id];
    assert.ok(Math.abs(mx - lx) < 1e-3 && Math.abs(mz - lz) < 1e-3, `label at ${lx} ${lz}, mover at ${mx} ${mz}`);
  }
});

test('collide={false} lets a moving shape pass through still ones', async () => {
  const result = await run(shelfProgram('<Scene3D collide={false}>'), { sceneTrace: true, frames: 100, frameMs: 50, interact: false });
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  assert.ok(sent(result.scene, meshes(result)[1].id).map(xyz).some(spot => inShelf(spot, 0)));
  assert.deepEqual(result.stats.sceneAttributes, { 'lp-scene3d collide': 1 });
});

test('a wireframe or faint still shape is seen through, not gone around', async () => {
  for (const look of ['wireframe', 'opacity={0.2}']) {
    const result = await run(shelfProgram('<Scene3D>').replace('size={[1, 2, 4]} />', `size={[1, 2, 4]} ${look} />`), { sceneTrace: true, frames: 100, frameMs: 50, interact: false });
    assert.equal(result.status, 'ok', JSON.stringify(result.failure));
    assert.ok(sent(result.scene, meshes(result)[1].id).map(xyz).some(spot => inShelf(spot, 0)), look);
  }
});

test('a move made with a transition is shown going around a still shape and ends with the transition back', async () => {
  const result = await run(shelfProgram('<Scene3D>', 'useEffect(() => { setTimeout(() => setX(4), 100); }, []);').replace('color="#f97316"', 'transition={2} color="#f97316"'),
    { sceneTrace: true, frames: 120, frameMs: 50, interact: false });
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  const mover = meshes(result)[1], spots = sent(result.scene, mover.id).map(xyz);
  assert.ok(spots.length > 10, `${spots.length}`);
  for (const spot of spots) assert.ok(!inShelf(spot, 0.2), `${spot} is in or by the shelf`);
  assert.deepEqual(spots.at(-1), [4, 0.2, 0]);
  assert.equal(Number(sent(result.scene, mover.id, 'transition').at(-1)), 2);
});

test('a door that slides about its own length into its wall is not steered, and one that goes on past it is', async () => {
  // The panel overlaps the wall beside its opening a little, as generated doors do.
  const door = to => `function App() {
    const [x, setX] = useState(0);
    useEffect(() => { setTimeout(() => setX(${to}), 100); setTimeout(() => setX(0), 3000); }, []);
    return <Scene3D>
      <Box position={[1.7, 1.5, 0]} size={[2, 3, 0.12]} />
      <Box position={[x, 1.05, -0.09]} size={[1.4, 2.1, 0.07]} color="#f97316" transition={1} />
      <Box position={[x - 0.5, 1.05, -0.14]} size={[0.06, 0.5, 0.06]} transition={1} />
    </Scene3D>;
  }`;
  const play = async to => {
    const result = await run(door(to), { sceneTrace: true, frames: 120, frameMs: 50, interact: false });
    assert.equal(result.status, 'ok', JSON.stringify(result.failure));
    const panel = result.scene.first[0].nodes.find(node => node.attributes.color === '#f97316');
    return sent(result.scene, panel.id, 'position').map(value => Number(value.split(' ')[0]));
  };
  assert.deepEqual(await play(1.4), [0, 1.4, 0]);
  assert.notDeepEqual(await play(2), [0, 2, 0]);
});

test('a mover that starts beside a still shape and moves a little each frame is steered, with a short transition too', async () => {
  const move = 'useFrame(delta => setX(value => Math.min(4, value + delta * 2)));';
  const result = await run(shelfProgram('<Scene3D>', move).replace('useState(-4)', 'useState(-1)').replace('color="#f97316"', 'transition={0.12} color="#f97316"'),
    { sceneTrace: true, frames: 160, frameMs: 50, interact: false });
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  for (const spot of sent(result.scene, meshes(result)[1].id).map(xyz)) assert.ok(!inShelf(spot, 0.2), `${spot} is in or by the shelf`);
});

test('a place inside a still shape is waited for beside it', async () => {
  const result = await run(shelfProgram('<Scene3D>', 'useFrame(delta => setX(value => Math.min(0.1, value + delta * 2)));'), { sceneTrace: true, frames: 100, frameMs: 50, interact: false });
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  const spots = sent(result.scene, meshes(result)[1].id).map(xyz);
  for (const spot of spots) assert.ok(!inShelf(spot, 0.2), `${spot} is in or by the shelf`);
  const [x, , z] = spots.at(-1);
  assert.ok(Math.hypot(x - 0.1, z) < 1.5, `waits at ${x} ${z}`);
});

test('a flat ring around a moving group does not make it big enough to drive through a parked twin, nor do its corners touch it', async () => {
  // The ring (radius 0.75, laid flat) makes the group's box about 1.6 by 1.6; the parked box is the
  // body's size, so it must not be taken for a load the group may drive over. Going around it, the
  // group turns the way it goes, and no corner of its body may touch the parked box.
  const result = await run(`function App() {
    const [x, setX] = useState(-4);
    useFrame(delta => setX(value => Math.min(4, value + delta * 2)));
    return <Scene3D>
      <Box position={[0, 0.17, 0]} size={[0.85, 0.34, 1.15]} />
      <Group3D position={[x, 0, 0]}>
        <Box position={[0, 0.17, 0]} size={[0.85, 0.34, 1.15]} color="#f97316" />
        <Torus radius={0.75} tube={0.04} position={[0, 0.05, 0]} rotation={[Math.PI / 2, 0, 0]} color="#22d3ee" />
      </Group3D>
    </Scene3D>;
  }`, { sceneTrace: true, frames: 160, frameMs: 50, interact: false });
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  const spots = sent(result.scene, meshes(result, 'lp-group3d')[0].id).map(xyz);
  assert.ok(spots.length > 20, `${spots.length}`);
  const group = meshes(result, 'lp-group3d')[0].id;
  for (const [x, z, turn] of footprints(result.scene, group)) assert.ok(!overlaps([x, z, 0.85, 1.15, turn], [0, 0, 0.85, 1.15, 0]), `the group at ${x} ${z} turned ${turn} touches the parked box`);
  assert.ok(spots.some(([, , z]) => Math.abs(z) > 1), 'it went around the parked box');
  assert.deepEqual(spots.at(-1), [4, 0, 0]);
});

const steering = { sceneTrace: true, frames: 240, frameMs: 50, interact: false };

test('a long mover that passes close to still shapes without touching them is left alone', async () => {
  // A train 0.05 from a platform and a car backed into a bay with 0.5 on each side: their own moves
  // touch nothing, however near, so the display is sent exactly the program's places.
  const train = await run(`function App() {
    const [t, setT] = useState(0);
    useFrame(delta => setT(v => v + delta));
    return <Scene3D>
      <Box position={[1.05, 0.5, 0]} size={[1, 1, 20]} />
      <Cylinder position={[-0.7, 1.5, 3]} radius={0.1} height={3} />
      <Box position={[0, 0.7, -24 + t * 4]} size={[1, 1.2, 5]} color="#2563eb" />
    </Scene3D>;
  }`, steering);
  assert.equal(train.status, 'ok', JSON.stringify(train.failure));
  const car = meshes(train)[2].id;
  for (const [x] of sent(train.scene, car).map(xyz)) assert.equal(x, 0);
  assert.equal(sent(train.scene, car, 'rotation').length, 0);
  const bay = await run(`function App() {
    const [t, setT] = useState(0);
    useFrame(delta => setT(v => v + delta));
    const x = t < 4 ? -8 + t * 2 : 0, z = t < 4 ? 5 : Math.max(0, 5 - (t - 4) * 1.5);
    return <Scene3D>
      <Box position={[-2.3, 0.5, 0]} size={[1.8, 1, 4.2]} />
      <Box position={[2.3, 0.5, 0]} size={[1.8, 1, 4.2]} />
      <Box position={[x, 0.5, z]} size={[1.8, 1, 4.2]} color="#dc2626" />
    </Scene3D>;
  }`, steering);
  assert.equal(bay.status, 'ok', JSON.stringify(bay.failure));
  const parked = meshes(bay)[2].id, spots = sent(bay.scene, parked).map(xyz);
  for (const [x, , z] of spots) assert.ok(z === 5 || x === 0, `${x} ${z} is off the program's way`);
  assert.deepEqual(spots.at(-1), [0, 0.5, 0]);
  assert.equal(sent(bay.scene, parked, 'rotation').length, 0);
});

test('a long box driven into a wall goes around it without a corner touching it, and back to its place', async () => {
  const result = await run(`function App() {
    const [t, setT] = useState(0);
    useFrame(delta => setT(v => v + delta));
    return <Scene3D>
      <Box position={[0, 1, 0]} size={[0.4, 2, 3]} />
      <Box position={[-5 + Math.min(10, t * 2), 0.3, 0.4]} size={[1.4, 0.6, 0.6]} color="#f43f5e" />
    </Scene3D>;
  }`, steering);
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  const mover = meshes(result)[1].id;
  for (const [x, z, turn] of footprints(result.scene, mover)) assert.ok(!overlaps([x, z, 1.4, 0.6, turn], [0, 0, 0.4, 3, 0]), `at ${x} ${z} turned ${turn} it touches the wall`);
  assert.ok(sent(result.scene, mover).map(xyz).some(([, , z]) => Math.abs(z) > 1.5), 'it went around the wall');
  assert.deepEqual(sent(result.scene, mover).map(xyz).at(-1), [5, 0.3, 0.4]);
});

/** A node's shown position in every frame it changed, from the trace. */
function places(scene, id) {
  const node = scene.first[0].nodes.find(item => item.id === id), out = [];
  let at = xyz(node.attributes.position), frame = null;
  for (const change of scene.changes) {
    if (change.id !== id || change.name !== 'position') continue;
    if (frame !== null && change.frame !== frame) out.push(at);
    frame = change.frame;
    at = xyz(change.value);
  }
  out.push(at);
  return out;
}

test('a mover the program lowers through the top of a tower it is above stops on top and comes down once past it', async () => {
  // A drone leaves a pad on a tower (top 8, pad top 8.5) on a straight slanting line down to the ground beside it.
  const program = off => `function App() {
    const [t, setT] = useState(0);
    useFrame(delta => setT(v => v + delta));
    const k = Math.min(1, t / 4);
    return <Scene3D${off ? ' collide={false}' : ''}>
      <Box position={[0, 4, 0]} size={[4, 8, 4]} />
      <Box position={[0, 8.25, 0]} size={[1.4, 0.5, 1.4]} />
      <Box position={[8 * k, 9 - 8.5 * k, 0]} size={[1, 1, 1]} color="#f43f5e" />
    </Scene3D>;
  }`;
  const lowest = (result, id) => Math.min(...places(result.scene, id).filter(([x]) => x - 0.5 < 2).map(([, y]) => y - 0.5));
  const off = await run(program(true), steering);
  assert.ok(lowest(off, meshes(off)[2].id) < 7, 'the program itself takes it into the tower');
  const result = await run(program(false), steering);
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  const drone = meshes(result)[2].id, shown = places(result.scene, drone);
  for (const [x, y] of shown) {
    if (x - 0.5 < 0.7) assert.ok(y - 0.5 >= 8.5 - 1e-3, `over the pad at x ${x} its bottom is at ${y - 0.5}`);
    else if (x - 0.5 < 2) assert.ok(y - 0.5 >= 8 - 1e-3, `over the tower at x ${x} its bottom is at ${y - 0.5}`);
  }
  assert.deepEqual(shown.at(-1), [8, 0.5, 0]);
});

test('a mover sent down off a tower with a transition is shown going there over time, on top until past the tower', async () => {
  const result = await run(`function App() {
    const [down, setDown] = useState(false);
    useEffect(() => { const id = setTimeout(() => setDown(true), 500); return () => clearTimeout(id); }, []);
    return <Scene3D>
      <Box position={[0, 4, 0]} size={[4, 8, 4]} />
      <Box position={down ? [8, 0.5, 0] : [0, 8.5, 0]} size={[1, 1, 1]} transition={3} color="#f43f5e" />
    </Scene3D>;
  }`, steering);
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  const drone = meshes(result)[1].id, shown = places(result.scene, drone);
  for (const [x, y] of shown) if (x - 0.5 < 2) assert.ok(y - 0.5 >= 8 - 1e-3, `over the tower at x ${x} its bottom is at ${y - 0.5}`);
  const steps = shown.slice(1).map(([x], i) => x - shown[i][0]);
  assert.ok(steps.length > 10 && Math.max(...steps) < 1, `it moves a little each frame, not at once: ${steps.slice(0, 5)}`);
  assert.deepEqual(shown.at(-1), [8, 0.5, 0]);
  assert.equal(Number(sent(result.scene, drone, 'transition').at(-1)), 3);
});

test('a mover lowered while it stands sunk deeper than a floor in a slab, or beside a shape, keeps the program\'s height', async () => {
  const result = await run(`function App() {
    const [t, setT] = useState(0);
    useFrame(delta => setT(v => v + delta));
    const k = Math.min(1, t / 4);
    return <Scene3D>
      <Box position={[0, -0.5, 0]} size={[20, 1, 20]} />
      <Box position={[0, 1, 2]} size={[2, 2, 2]} />
      <Box position={[-4 + 8 * k, 0.2 - 0.2 * k, 0]} size={[1, 1, 1]} color="#f43f5e" />
    </Scene3D>;
  }`, steering);
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  const mover = meshes(result)[2].id;
  assert.ok(sent(result.scene, mover).map(xyz).every(([x, y]) => Math.abs(y - (0.2 - 0.2 * Math.min(1, (x + 4) / 8))) < 1e-3), 'shown at the program\'s height');
  assert.deepEqual(places(result.scene, mover).at(-1), [4, 0, 0]);
});

test('thin parts that stick out, such as arms, count: a figure does not put them through a doorway too narrow for them', async () => {
  // The doorway is 0.8 wide; the body fits, the arms (1.1 across, 0.12 high) do not.
  const result = await run(`function App() {
    const [t, setT] = useState(0);
    useFrame(delta => setT(v => v + delta));
    return <Scene3D>
      <Box position={[-2.9, 1.25, 0]} size={[5, 2.5, 0.2]} />
      <Box position={[2.9, 1.25, 0]} size={[5, 2.5, 0.2]} />
      <Group3D position={[0, 0, -5 + t * 1.2]}>
        <Cylinder position={[0, 0.8, 0]} radius={0.25} height={1.6} color="#3b82f6" />
        <Box position={[0, 1.2, 0]} size={[1.1, 0.12, 0.15]} color="#3b82f6" />
      </Group3D>
    </Scene3D>;
  }`, steering);
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  const figure = meshes(result, 'lp-group3d')[0].id;
  for (const [x, z, turn] of footprints(result.scene, figure))
    for (const wall of [[-2.9, 0, 5, 0.2, 0], [2.9, 0, 5, 0.2, 0]]) assert.ok(!overlaps([x, z, 1.1, 0.15, turn], wall), `arms at ${x} ${z} turned ${turn} touch a wall`);
});

test('a small low box is let through only by the place the program drives to; on a way around it is in the way', async () => {
  // The wall reaches far to one side, so the way around passes a small low box; it must not touch it. Then it drives
  // onto a box like it at its own place, as if to pick it up, and gets there.
  const result = await run(`function App() {
    const [t, setT] = useState(0);
    useFrame(delta => setT(v => v + delta));
    return <Scene3D>
      <Box position={[0, 1, -1]} size={[0.4, 2, 5]} />
      <Box position={[0, 0.15, 2.05]} size={[0.3, 0.3, 0.3]} />
      <Box position={[3, 0.15, 0]} size={[0.3, 0.3, 0.3]} />
      <Box position={[-5 + Math.min(8, t * 2), 0.3, 0]} size={[0.8, 0.6, 0.8]} color="#f97316" />
    </Scene3D>;
  }`, steering);
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  const mover = meshes(result)[3].id;
  for (const [x, z, turn] of footprints(result.scene, mover)) {
    assert.ok(!overlaps([x, z, 0.8, 0.8, turn], [0, -1, 0.4, 5, 0]), `at ${x} ${z} it touches the wall`);
    assert.ok(!overlaps([x, z, 0.8, 0.8, turn], [0, 2.05, 0.3, 0.3, 0]), `at ${x} ${z} turned ${turn} it touches the box on its way around`);
  }
  assert.deepEqual(sent(result.scene, mover).map(xyz).at(-1), [3, 0.3, 0]);
});

test('six movers driven straight through rows of 300 still boxes take the checker trace inside the trial time', async () => {
  // Each row is a wall to the movers (the gaps are narrower than they are), so each one goes round it.
  const result = await run(`function App() {
    const [t, setT] = useState(0);
    useFrame(delta => setT(value => value + delta));
    const floor = useMemo(() => {
      const boxes = [];
      for (let row = 0; row < 20; row++) for (let bay = 0; bay < 15; bay++) boxes.push([bay * 2.4 - 18, 1, row * 3 - 30]);
      return boxes.map((position, index) => <Box key={index} position={position} size={[2, 2, 1.2]} />);
    }, []);
    return <Scene3D>
      {floor}
      {[0, 1, 2, 3, 4, 5].map(index => <Box key={'m' + index} position={[index * 4 - 10, 0.2, -32 + t * 3]} size={[0.6, 0.4, 0.6]} />)}
    </Scene3D>;
  }`, { sceneTrace: true, frames: 240, frameMs: 50, interact: false });
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  const movers = meshes(result).slice(300);
  assert.equal(movers.length, 6);
  for (const mover of movers) assert.ok(sent(result.scene, mover.id).length > 20);
});

test('a shape waiting outside a closed place goes in once the way opens', async () => {
  // Four walls around the place it is sent to; the east one goes after four seconds.
  const result = await run(`function App() {
    const [x, setX] = useState(-2), [open, setOpen] = useState(false);
    useFrame(delta => setX(value => Math.min(3, value + delta * 2)));
    useEffect(() => { setTimeout(() => setOpen(true), 4000); }, []);
    return <Scene3D>
      <Box position={[x, 0.2, 0]} size={[0.4, 0.4, 0.4]} />
      <Box position={[2, 0.5, 0]} size={[0.2, 1, 2.2]} />
      <Box position={[3, 0.5, -1]} size={[2, 1, 0.2]} />
      <Box position={[3, 0.5, 1]} size={[2, 1, 0.2]} />
      {!open && <Box position={[4, 0.5, 0]} size={[0.2, 1, 2.2]} />}
    </Scene3D>;
  }`, { sceneTrace: true, frames: 240, frameMs: 50, interact: false });
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  const [mover] = meshes(result), inside = ([x, , z]) => x > 2 && x < 4 && Math.abs(z) < 1;
  const steps = result.scene.changes.filter(change => change.id === mover.id && change.name === 'position').map(change => ({ frame: change.frame, spot: xyz(change.value) }));
  assert.ok(steps.filter(step => step.frame < 80).every(step => !inside(step.spot)), 'it waits outside while the walls are closed');
  assert.deepEqual(steps.at(-1).spot, [3, 0.2, 0]);
});

test('a crowd of instances is not steered, and thousands of still ones do not slow a mover', async () => {
  const grid = (count, x) => `Array.from({ length: ${count} }, (_, i) => ({ position: [${x} + (i % 40), 0.5, Math.floor(i / 40) * 1.5 - 30], scale: 0.4 }))`;
  const scene = (body, collide) => `const still = ${grid(2000, 4)}, crowd = ${grid(300, -45)};
    function App() {
      const [x, setX] = useState(0);
      useFrame(delta => setX(value => value + delta * 2));
      return <Scene3D${collide ? '' : ' collide={false}'}><InstancedMesh3D instances={still} />${body}</Scene3D>;
    }`;
  const options = { sceneTrace: true, frames: 100, frameMs: 50, interact: false };
  const crowd = await run(scene('<Group3D position={[x, 0, 0]}><InstancedMesh3D instances={crowd} /></Group3D>', true), options);
  assert.equal(crowd.status, 'ok', JSON.stringify(crowd.failure));
  const free = await run(scene('<Group3D position={[x, 0, 0]}><InstancedMesh3D instances={crowd} /></Group3D>', false), options);
  const places = result => sent(result.scene, meshes(result, 'lp-group3d')[0].id);
  assert.ok(places(crowd).length > 90);
  assert.deepEqual(places(crowd), places(free));
  const one = await run(scene('<Box position={[x - 3, 0.2, -31.5]} size={[0.4, 0.4, 0.4]} />', true), options);
  assert.equal(one.status, 'ok', JSON.stringify(one.failure));
});

const sceneProgram = `
  function App() {
    const [x, setX] = useState(0);
    const [t, setT] = useState(0);
    useFrame((delta, time) => { setX(value => value + 1); setT(time ?? 0); });
    return <Scene3D>
      <Box position={[x, 0, 0]} />
      {x > 3 && x < 7 && <Label3D text="B2" position={[0, 1, 0]} />}
      <Label3D text="A1" position={[0, 2, 0]} />
    </Scene3D>;
  }
`;

test('sceneTrace records scenes, attribute changes, additions and removals', async () => {
  const result = await run(sceneProgram, { sceneTrace: true, frames: 10, interact: false });
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  const { first, last, changes, truncated, frameMs } = result.scene;
  assert.equal(frameMs, 16);
  assert.equal(truncated, false);
  assert.equal(first.length, 1);
  const scene = first[0];
  const mesh = scene.nodes.find(node => node.tag === 'lp-mesh');
  const label = scene.nodes.find(node => node.tag === 'lp-label3d');
  assert.ok(mesh && label);
  assert.ok(scene.nodes.every(node => node.parent === scene.id || scene.nodes.some(other => other.id === node.parent)));
  assert.equal(mesh.attributes.position, '0 0 0');
  const moves = changes.filter(change => change.id === mesh.id && change.name === 'position');
  assert.ok(moves.length >= 5);
  assert.deepEqual(moves.map(change => change.frame), [...moves.map(change => change.frame)].sort((a, b) => a - b));
  assert.ok(moves[1].frame > moves[0].frame);
  assert.ok(changes.some(change => change.added?.tag === 'lp-label3d'));
  assert.ok(changes.some(change => change.removed === true));
  assert.equal(first[0].nodes.find(node => node.id === mesh.id).attributes.position, '0 0 0');
  assert.equal(last[0].nodes.find(node => node.id === mesh.id).attributes.position, moves.at(-1).value);
  assert.equal(last[0].nodes.length, 2);
});

test('frameMs sets the clock step and the trace is off by default', async () => {
  const program = `function App() { const [t, setT] = useState(0); useFrame((d, time) => setT(Math.round(time * 1000))); return <p>{t}</p>; }`;
  const texts = async frameMs => {
    const result = await run(program, { frames: 3, interact: false, frameMs });
    assert.equal(Object.hasOwn(result, 'scene'), false);
    return result.stats.textLength;
  };
  assert.ok(await texts(100) >= await texts(1));
  const traced = await run(sceneProgram, { sceneTrace: true, frames: 2, interact: false, frameMs: 500 });
  assert.equal(traced.scene.frameMs, 100);
});

test('the catalog names everything a scene script finds ready', async () => {
  const kit = await import('../src/ui/three-kit/index.js');
  assert.deepEqual([...UI_CATALOG.sceneScriptNames].sort(), ['THREE', 'values', 'onValues', 'send', ...Object.keys(kit)].sort());
});

test('ThreeScene hands over the text of its function and its values without running it', async () => {
  const result = await run(`
    function scene({ values }) { throw new Error('a trial has no canvas, so this never runs'); }
    function App() {
      const [picked, setPicked] = useState(null);
      return <Card title="Plant"><ThreeScene draw={scene} values={{ picked, speed: NaN }} label="Plant" onEvent={(name, data) => setPicked(data)} /><Button onClick={() => setPicked(1)}>Next</Button></Card>;
    }`);
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  assert.deepEqual(result.unsupported, []);
  assert.equal(result.stats.tags['lp-three-scene'], 1);
});

test('a SceneBoard shows its scene, readings and panels', async () => {
  const result = await run(`
    function scene({ values }) {  }
    function App() {
      const [picked, setPicked] = useState(null);
      return <SceneBoard title="Plant" clock alert="danger" theme="light" figures={[{ label: 'Flow', value: 40, unit: 'm³/h', tone: 'positive' }, null]} right={<EventList items={[{ time: '08:00', text: 'Started', tone: 'positive' }]} />} scene={<ThreeScene draw={scene} values={{ picked, speed: NaN }} label="Plant" onEvent={(name, data) => setPicked(data)} />}
        left={<Card title="Flow"><Gauge value={40} max={90} unit="m³/h" label="Flow" /><Sparkline data={[1, 2, 3]} /></Card>} bottom={<Button onClick={() => setPicked(1)}>Next</Button>} />;
    }`);
  assert.equal(result.status, 'ok', JSON.stringify(result.failure));
  assert.deepEqual(result.unsupported, []);
  assert.equal(result.stats.tags['lp-three-scene'], 1);
});
