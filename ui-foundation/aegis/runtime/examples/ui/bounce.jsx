// Many moving objects on a canvas, written the way pages usually do it:
// a ref, getContext("2d") and requestAnimationFrame.
function App() {
  const zh = lp.environment.locale.startsWith('zh');
  const canvasRef = useRef(null);
  const balls = useRef([]);
  const [count, setCount] = useState(60);
  const [running, setRunning] = useState(true);
  const [hits, setHits] = useState(0);
  const width = 360, height = 240;

  useEffect(() => {
    const list = balls.current;
    while (list.length < count) {
      const index = list.length;
      list.push({ x: 30 + ((index * 53) % (width - 60)), y: 30 + ((index * 97) % (height - 60)), vx: 40 + (index % 7) * 18, vy: 30 + (index % 5) * 22, r: 5 + (index % 4) * 2, hue: (index * 37) % 360 });
    }
    list.length = count;
  }, [count]);

  useEffect(() => {
    const context = canvasRef.current.getContext('2d');
    let frame = 0, last = performance.now();
    const loop = now => {
      const delta = Math.min(0.05, (now - last) / 1000);
      last = now;
      const background = context.createLinearGradient(0, 0, 0, height);
      background.addColorStop(0, '#0b1f3a');
      background.addColorStop(1, '#16335f');
      context.fillStyle = background;
      context.fillRect(0, 0, width, height);
      for (const ball of balls.current) {
        if (running) {
          ball.x += ball.vx * delta;
          ball.y += ball.vy * delta;
          if (ball.x < ball.r || ball.x > width - ball.r) { ball.vx = -ball.vx; ball.x = Math.max(ball.r, Math.min(width - ball.r, ball.x)); }
          if (ball.y < ball.r || ball.y > height - ball.r) { ball.vy = -ball.vy; ball.y = Math.max(ball.r, Math.min(height - ball.r, ball.y)); }
        }
        context.shadowColor = `hsl(${ball.hue} 90% 60%)`;
        context.shadowBlur = 8;
        context.fillStyle = `hsl(${ball.hue} 85% 62%)`;
        context.beginPath();
        context.arc(ball.x, ball.y, ball.r, 0, Math.PI * 2);
        context.fill();
      }
      context.shadowBlur = 0;
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [running]);

  const pop = event => {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left, y = event.clientY - rect.top;
    const before = balls.current.length;
    balls.current = balls.current.filter(ball => Math.hypot(ball.x - x, ball.y - y) > ball.r + 10);
    const removed = before - balls.current.length;
    if (removed) { setHits(value => value + removed); setCount(balls.current.length); }
  };

  return (
    <Column gap={10}>
      <Row justify="between">
        <Text variant="heading">{zh ? '弹球' : 'Bouncing balls'}</Text>
        <Badge tone="accent">{zh ? `已点掉 ${hits}` : `${hits} popped`}</Badge>
      </Row>
      <canvas ref={canvasRef} width={width} height={height} onPointerDown={pop} aria-label={zh ? '点击小球' : 'Tap a ball'} />
      <Slider label={zh ? '数量' : 'Balls'} min={1} max={300} value={count} onChange={setCount} />
      <Row>
        <Button onClick={() => setRunning(value => !value)}>{running ? (zh ? '暂停' : 'Pause') : (zh ? '继续' : 'Resume')}</Button>
        <Button variant="ghost" onClick={() => { balls.current = []; setCount(60); setHits(0); }}>{zh ? '重置' : 'Reset'}</Button>
      </Row>
    </Column>
  );
}
