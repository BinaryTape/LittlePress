// A sunset sea and a murmuration of glass birds. Release them from their shards, let them circle
// with the camera following, then send them diving into the water.
function App() {
  const zh = lp.environment.locale.startsWith('zh');
  const [state, setState] = useState('shards');
  // The shards hang for a moment, then the birds take off by themselves.
  useEffect(() => { const timer = setTimeout(() => setState(value => (value === 'shards' ? 'fly' : value)), 1200); return () => clearTimeout(timer); }, []);
  const [wind, setWind] = useState(8);
  const [pulse, setPulse] = useState(0);
  const act = next => { setState(next); setPulse(value => value + 1); lp.report('flock_state', { state: next }); };
  return (
    <Column gap={10}>
      <Text variant="heading">{zh ? '日落与鸟群' : 'Sunset murmuration'}</Text>
      <Scene3D height={400} sky={{ top: '#0b1030', horizon: '#c2542a', sun: 0.9, stars: 0.2 }} bloom={0.8} pulse={pulse}
        camera={{ position: [26, 4, -12], target: [0, 6, -42], fov: 60, transition: 2, follow: state === 'fly' ? 'birds' : undefined }}
        label={zh ? '海面上空盘旋的玻璃鸟群' : 'Glass birds circling over the sea'}>
        <Ocean3D wind={wind} />
        <Points3D layout="plane" count={30000} extent={[46, 0, 50]} position={[0, 0, -30]} motion="wave" wind={wind} colors={['#0d3b4c', '#1b5c6e']} />
        <Flock3D name="birds" count={3000} state={state} from={[0, 8, -20]} center={[0, 12, -45]} spread={18} diveTo={[0, -2, -35]} glow={state === 'fly' ? 0.3 : 0} />
      </Scene3D>
      <Row gap={8} wrap>
        <Button variant="primary" onClick={() => act('fly')} disabled={state === 'fly'}>{zh ? '放飞' : 'Release'}</Button>
        <Button onClick={() => act('dive')} disabled={state !== 'fly'}>{zh ? '俯冲入海' : 'Dive'}</Button>
        <Button onClick={() => act('shards')}>{zh ? '重来' : 'Reset'}</Button>
      </Row>
      <Slider label={zh ? '风力' : 'Wind'} min={0} max={30} value={wind} onChange={setWind} />
    </Column>
  );
}
