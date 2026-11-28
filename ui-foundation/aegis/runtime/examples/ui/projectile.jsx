// A projectile: two sliders, a drawn trajectory and the landing point.
const G = 9.8;
function flight(angle, speed) {
  const radians = (angle * Math.PI) / 180;
  const time = (2 * speed * Math.sin(radians)) / G;
  const points = [];
  for (let step = 0; step <= 48; step++) {
    const t = (time * step) / 48;
    points.push({ x: speed * Math.cos(radians) * t, y: speed * Math.sin(radians) * t - 0.5 * G * t * t });
  }
  return { time, range: points[points.length - 1].x, peak: (speed * Math.sin(radians)) ** 2 / (2 * G), points };
}

function App() {
  const zh = lp.environment.locale.startsWith('zh');
  const [angle, setAngle] = useState(45);
  const [speed, setSpeed] = useState(22);
  const [progress, setProgress] = useState(1);
  const path = flight(angle, speed);
  const scale = Math.min(360 / Math.max(path.range, 1), 170 / Math.max(path.peak, 1));
  const px = point => 20 + point.x * scale, py = point => 200 - point.y * scale;
  const shown = path.points.slice(0, Math.max(2, Math.round(progress * path.points.length)));
  const ball = shown[shown.length - 1];
  useFrame(delta => setProgress(value => Math.min(1, value + delta / 1.2)), progress < 1);
  const launch = () => { setProgress(0); lp.report('launched', { angle, speed, range: Number(path.range.toFixed(1)) }); };
  return (
    <Column gap={12}>
      <Text variant="title">{zh ? '抛物线' : 'Projectile'}</Text>
      <Slider label={zh ? '角度' : 'Angle'} min={5} max={85} value={angle} onChange={setAngle} unit="°" />
      <Slider label={zh ? '初速度' : 'Speed'} min={5} max={40} value={speed} onChange={setSpeed} unit=" m/s" />
      <svg viewBox="0 0 400 220" role="img" aria-label={zh ? '轨迹' : 'Trajectory'} style={{ background: 'var(--lp-surface)', borderRadius: 12 }}>
        <defs>
          <linearGradient id="trail" x1="0" x2="1">
            <stop offset="0" stopColor="#2f6fde" /><stop offset="1" stopColor="#e8590c" />
          </linearGradient>
        </defs>
        <line x1="12" y1="200" x2="388" y2="200" stroke="var(--lp-border)" strokeWidth="2" />
        <path d={shown.map((point, index) => `${index ? 'L' : 'M'}${px(point).toFixed(1)} ${py(point).toFixed(1)}`).join(' ')} fill="none" stroke="url(#trail)" strokeWidth="3" strokeLinecap="round" />
        <circle cx={px(ball)} cy={py(ball)} r="7" fill="#e8590c" />
        <circle cx={px(path.points[path.points.length - 1])} cy="200" r="4" fill="none" stroke="var(--lp-muted)" strokeWidth="2" />
      </svg>
      <Row gap={20} wrap>
        <Stat label={zh ? '落点' : 'Range'} value={path.range.toFixed(1)} unit="m" />
        <Stat label={zh ? '最高点' : 'Peak'} value={path.peak.toFixed(1)} unit="m" />
        <Stat label={zh ? '飞行时间' : 'Time'} value={path.time.toFixed(2)} unit="s" />
        <Spacer />
        <Button variant="primary" onClick={launch}>{zh ? '发射' : 'Launch'}</Button>
      </Row>
    </Column>
  );
}
