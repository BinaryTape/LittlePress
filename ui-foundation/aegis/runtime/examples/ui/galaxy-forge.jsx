// Forge a galaxy: a Big Bang from one point, a supernova shell, or a collapse back to a point.
// Hover pushes stars aside and a tap sends a ring through them, all inside the display.
function App() {
  const zh = lp.environment.locale.startsWith('zh');
  const [shape, setShape] = useState('spiral');
  const [seed, setSeed] = useState(1);
  const [speed, setSpeed] = useState(0.4);
  const [pulse, setPulse] = useState(0);
  const go = next => { setShape(next); setPulse(value => value + 1); lp.report('galaxy_shape', { shape: next }); };
  const label = { point: zh ? '奇点' : 'Singularity', spiral: zh ? '旋臂星系' : 'Spiral galaxy', sphere: zh ? '超新星壳层' : 'Supernova shell', box: zh ? '星团' : 'Star cluster' }[shape];
  return (
    <Column gap={10}>
      <Row justify="between"><Text variant="heading">{zh ? '星系锻造炉' : 'Galaxy forge'}</Text><Badge tone="accent">{label}</Badge></Row>
      <Scene3D height={400} sky={{ top: '#000002', horizon: '#03030c', stars: 1 }} bloom={1.1} pulse={pulse}
        camera={{ position: shape === 'point' ? [0, 2, 9] : [0, 34, 40], target: [0, 0, 0], fov: 50, transition: 2.4 }} autoRotate={0.04}
        label={zh ? '可以拖动、悬停、点击的星系' : 'A galaxy you can drag, hover and tap'}>
        <Points3D layout={shape} count={100000} seed={seed} interactive transition={3}
          extent={shape === 'spiral' ? [56, 2.5, 56] : shape === 'sphere' ? [30, 30, 30] : [20, 20, 20]}
          colors={shape === 'sphere' ? ['#ffd6a0', '#ff6b3d', '#ffffff'] : ['#ffc27a', '#8db4ff', '#ff5c9a']}
          motion={shape === 'spiral' ? 'spin' : shape === 'point' ? 'none' : 'glimmer'} speed={speed} />
      </Scene3D>
      <Row gap={8} wrap>
        {/* The button of the current shape is the highlighted one. */}
        <Button variant={shape === 'spiral' ? 'primary' : 'secondary'} onClick={() => go('spiral')}>{zh ? '大爆炸' : 'Big Bang'}</Button>
        <Button variant={shape === 'sphere' ? 'primary' : 'secondary'} onClick={() => go('sphere')}>{zh ? '超新星' : 'Supernova'}</Button>
        <Button variant={shape === 'box' ? 'primary' : 'secondary'} onClick={() => go('box')}>{zh ? '星团' : 'Cluster'}</Button>
        <Button variant={shape === 'point' ? 'primary' : 'secondary'} onClick={() => go('point')}>{zh ? '坍缩' : 'Collapse'}</Button>
      </Row>
      <Slider label={zh ? '旋转速度' : 'Spin'} min={0} max={2} step={0.05} value={speed} onChange={setSpeed} />
      <Slider label={zh ? '随机种子' : 'Seed'} min={1} max={20} step={1} value={seed} onChange={value => { setSeed(value); setPulse(p => p + 1); }} />
    </Column>
  );
}
