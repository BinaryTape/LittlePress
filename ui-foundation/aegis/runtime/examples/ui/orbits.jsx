// Planets on tilted orbits. The program only describes the scene; dragging to look around
// is handled by the display without a round trip.
const PLANETS = [
  { name: 'Mercury', zh: '水星', radius: 0.12, orbit: 1.2, period: 2.4, color: '#b8a48c' },
  { name: 'Venus', zh: '金星', radius: 0.2, orbit: 1.8, period: 4.1, color: '#e3b866' },
  { name: 'Earth', zh: '地球', radius: 0.22, orbit: 2.5, period: 6, color: '#4c8df6' },
  { name: 'Mars', zh: '火星', radius: 0.16, orbit: 3.3, period: 9.5, color: '#d4603a' },
];
// Orbit rings never change, so their points are computed once, not on every frame.
const ring = radius => Array.from({ length: 73 }, (_, index) => [radius * Math.cos((index / 72) * Math.PI * 2), 0, radius * Math.sin((index / 72) * Math.PI * 2)]);
for (const planet of PLANETS) planet.ring = ring(planet.orbit);

function App() {
  const zh = lp.environment.locale.startsWith('zh');
  const [speed, setSpeed] = useState(1);
  const [tilt, setTilt] = useState(12);
  const [time, setTime] = useState(0);
  const [picked, setPicked] = useState(null);
  useFrame(delta => setTime(value => value + delta * speed), speed > 0);
  const lean = (tilt * Math.PI) / 180;
  return (
    <Column gap={10}>
      <Row justify="between">
        <Text variant="heading">{zh ? '行星运动' : 'Planet orbits'}</Text>
        <Badge tone={picked ? 'accent' : 'muted'}>{picked ? (zh ? picked.zh : picked.name) : (zh ? '点一颗行星' : 'Tap a planet')}</Badge>
      </Row>
      <Scene3D height={300} background="#070b14" camera={{ position: [0, 4.2, 6.2], target: [0, 0, 0], fov: 45 }} label={zh ? '太阳和四颗行星' : 'The Sun and four planets'}>
        <AmbientLight intensity={0.35} />
        <PointLight position={[0, 0, 0]} intensity={40} color="#fff2cc" />
        <Sphere radius={0.5} color="#ffcc33" emissive="#ff9900" material="basic" />
        {PLANETS.map((planet, index) => {
          const angle = (time / planet.period) * Math.PI * 2 + index;
          return (
            <Group3D key={planet.name} rotation={[lean * (index % 2 ? -1 : 1), 0, lean * 0.4 * index]}>
              <Line3D points={planet.ring} color="#3b4a66" closed />
              <Sphere
                radius={planet.radius} color={planet.color} roughness={0.8}
                position={[planet.orbit * Math.cos(angle), 0, planet.orbit * Math.sin(angle)]}
                scale={picked === planet ? 1.5 : 1}
                onClick={() => { setPicked(planet); lp.report('planet_selected', { name: planet.name }); }}
              />
            </Group3D>
          );
        })}
      </Scene3D>
      <Slider label={zh ? '速度' : 'Speed'} min={0} max={4} step={0.1} value={speed} onChange={setSpeed} format={value => `${value.toFixed(1)}×`} />
      <Slider label={zh ? '轨道倾角' : 'Orbit tilt'} min={0} max={45} value={tilt} onChange={setTilt} unit="°" />
    </Column>
  );
}
