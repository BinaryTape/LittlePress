// Type a line and the world obeys: one field of points turns into a sea, a glass nave, a flock,
// a city, a sky full of falling towers, a galaxy and a single point. The program only parses
// the line and sets attributes; every morph and motion runs in the display.
const LINES = { sea: 'sea.wind = 12', nave: 'water = glass', flock: 'shards.fly()', city: 'city.floors = 80', rise: 'gravity = -9.8', galaxy: 'time.scale = 1e9', collapse: 'collapse()' };
const NEXT = { start: 'sea', sea: 'nave', nave: 'flock', flock: 'city', city: 'rise', rise: 'galaxy', galaxy: 'collapse', collapse: 'sea' };
const SKY = {
  start: { top: '#000000', horizon: '#000000' }, sea: { top: '#0c1430', horizon: '#b3471a', sun: 1 }, nave: { top: '#0a0414', horizon: '#38122a', sun: 0.15 },
  flock: { top: '#08091e', horizon: '#99331f', sun: 0.6, stars: 0.3 }, city: { top: '#020309', horizon: '#120d24', stars: 0.8 }, rise: { top: '#05000f', horizon: '#2a0a2e', stars: 1 },
  galaxy: { top: '#000001', horizon: '#020208', stars: 1 }, collapse: { top: '#000000', horizon: '#000000' },
};
const CAMERA = {
  start: [[0, 0.5, 7], [0, 0.5, 0]], sea: [[0, 4.2, 15], [0, 0.2, -8]], nave: [[0, 2.4, 21], [0, 5.6, -12]], flock: [[30, 8, -52], [0, 12, -70]],
  city: [[31, 25, 37], [0, 5, 0]], rise: [[0, 12, 54], [0, 22, 0]], galaxy: [[0, 74, 46], [0, 40, 0]], collapse: [[0, 40.4, 7], [0, 40.4, 0]],
};
const GLASS = ['#86b8ff', '#ff2a3f', '#2a5cff', '#1fd16b', '#ff9a1a', '#9b3dff'];
const ROWS = 14, COLS = 14, CELL = 4;
// Seeded heights, so the solid towers and the lit windows describe the same city.
const rand = k => { const x = Math.sin(k * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
const HEIGHTS = Array.from({ length: ROWS }, (_, r) => Array.from({ length: COLS }, (_, c) => {
  const d = Math.hypot(c - COLS / 2 + 0.5, r - ROWS / 2 + 0.5);
  return 0.08 + rand(r * COLS + c) ** 2 * Math.exp(-(d * d) / 30) + 0.25 * Math.exp(-(d * d) / 30);
}));
const TALLEST = Math.max(...HEIGHTS.flat());

function parse(line) {
  const t = line.replace(/\s+/g, '');
  let m;
  if ((m = t.match(/^sea\.wind=(-?[\d.]+)$/))) return { world: 'sea', wind: Math.min(60, Math.max(0, Number(m[1]))) };
  if (t === 'water=glass') return { world: 'nave' };
  if (t === 'shards.fly()') return { world: 'flock' };
  if ((m = t.match(/^city\.floors=(\d+)$/))) return { world: 'city', floors: Math.min(240, Math.max(4, Number(m[1]))) };
  if ((m = t.match(/^gravity=(-?[\d.]+)$/))) return { world: 'rise', gravity: Number(m[1]) };
  if ((m = t.match(/^time\.scale=([\d.]+(e\d+)?)$/i))) return { world: 'galaxy', spin: Math.min(2.5, Math.log10(Math.max(1, Number(m[1]))) / 9) * 0.3 };
  if (t === 'collapse()') return { world: 'collapse' };
  return null;
}

function App() {
  const zh = lp.environment.locale.startsWith('zh');
  // Open on the sea, so the first frame already shows a world; the next line is ready to run.
  const [world, setWorld] = useState('sea');
  const [code, setCode] = useState(LINES.nave);
  const [params, setParams] = useState({ wind: 12, floors: 80, gravity: -9.8, spin: 0.3 });
  const [pulse, setPulse] = useState(0);
  const [flock, setFlock] = useState('shards');
  const [error, setError] = useState(false);
  const run = () => {
    const change = parse(code);
    if (!change) { setError(true); return; }
    setError(false);
    setParams(value => ({ ...value, ...change }));
    setPulse(value => value + 1);
    if (world === 'flock' && change.world !== 'flock') setFlock('dive');
    if (change.world === 'flock') { setFlock('shards'); setTimeout(() => setFlock('fly'), 1200); }
    setWorld(change.world);
    setCode(LINES[NEXT[change.world]]);
    lp.report('line_run', { world: change.world });
  };
  const sky = SKY[world], camera = CAMERA[world], height = (params.floors / 80) * 22;
  const towers = world === 'city' || world === 'rise';
  const layout = { start: 'point', sea: 'plane', nave: 'arcade', flock: 'plane', city: 'bars', rise: 'bars', galaxy: 'spiral', collapse: 'point' }[world];
  const at = { flock: [0, 0, -65], galaxy: [0, 40, 0], collapse: [0, 40, 0] }[world] ?? [0, 0, -10 * (world === 'sea')];
  return (
    <Column gap={10}>
      <Scene3D height={420} sky={sky} bloom={0.9} mirror={world === 'nave' || towers} pulse={pulse}
        camera={{ position: camera[0], target: camera[1], fov: 55, transition: 2.6, follow: world === 'flock' ? 'flock' : undefined }}
        label={zh ? '随输入的代码变化的世界' : 'A world that becomes what the typed line says'}>
        <Points3D count={65536} layout={layout} position={at} transition={world === 'rise' ? 0.6 : 2.8} interactive
          extent={layout === 'bars' ? [ROWS * CELL, height, COLS * CELL] : layout === 'plane' ? [46, 0, 50] : undefined}
          values={layout === 'bars' ? HEIGHTS : undefined} colors={layout === 'arcade' ? GLASS : undefined}
          motion={{ sea: 'wave', flock: 'wave', nave: 'glimmer', rise: 'rise', galaxy: 'spin' }[world] ?? 'none'}
          wind={world === 'flock' ? 6 : params.wind} gravity={-params.gravity} speed={params.spin} />
        {world !== 'galaxy' && world !== 'collapse' && world !== 'start' && <Ocean3D wind={world === 'nave' ? 0 : towers ? 1.2 : world === 'flock' ? 6 : params.wind} opacity={world === 'nave' ? 0.35 : towers ? 0.5 : 1} />}
        {world === 'nave' && [-1, 1].flatMap(side => [0, 1, 2, 3].map(k => <Shaft3D key={`${side}${k}`} from={[side * 3.9, 3.6, -18 + k * 9 + side]} to={[-side * 1.4, 0, -21.5 + k * 9 + side]} radius={1.3} color={GLASS[1 + ((k * 2 + side + 2) % 5)]} />))}
        {(world === 'flock' || (world === 'city' && flock === 'dive')) && <Flock3D name="flock" count={4096} state={flock} from={[0, 6.6, -25]} center={[0, 12, -70]} diveTo={[0, -2.5, 0]} glow={0.4} />}
        {towers && HEIGHTS.flatMap((row, r) => row.map((value, c) => {
          const h = (value / TALLEST) * height, k = r * COLS + c;
          return <Box key={k} size={[CELL * 0.6, h, CELL * 0.6]} color="#1a2133" roughness={0.5} metalness={0.35}
            position={[(c + 0.5) * CELL - (COLS * CELL) / 2, world === 'rise' && params.gravity < 0 ? 160 : h / 2, (r + 0.5) * CELL - (ROWS * CELL) / 2]}
            transition={world === 'rise' ? 2.5 + rand(k + 9) * 2 : 1.5} easing={world === 'rise' ? 'ease-in' : 'ease-out'} />;
        }))}
      </Scene3D>
      <Row gap={8}>
        <TextInput grow value={code} onChange={value => { setCode(value); setError(false); }} onKeyDown={event => { if (event.key === 'Enter') run(); }} label={zh ? '代码' : 'Code'} aria-invalid={error ? 'true' : undefined} />
        <Button variant="primary" onClick={run}>{zh ? '运行' : 'Run'}</Button>
      </Row>
      {error && <Text color="danger">{zh ? '这行看不懂。试试改数字，比如 sea.wind = 30。' : 'That line is not understood. Try changing a number, like sea.wind = 30.'}</Text>}
    </Column>
  );
}
