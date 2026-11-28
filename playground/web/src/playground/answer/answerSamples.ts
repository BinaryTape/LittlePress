/**
 * Answers as a chat model writes them, in LP-MDX or plain Markdown.
 *
 * LP-MDX samples pair Markdown and TeX formulas with LittlePress tags, Host-bound data/actions,
 * and explicit `<script-block>` programs (never JSX expressions).
 */
export type AnswerFormat = "markdown" | "lp-mdx";

export type AnswerAction = {
  name: string;
  risk: "low" | "medium" | "high";
  loading_behavior: "component" | "surface" | "none";
  invokes_model: boolean;
  payload_schema: Record<string, unknown>;
};

export type AnswerSample = {
  id: string;
  format: AnswerFormat;
  /** Older native recordings deliberately keep their Markdown presentation. */
  nativeFormat?: AnswerFormat;
  title: { en: string; zh: string };
  answer: { en: string; zh: string };
  data?: { en: Record<string, unknown>; zh: Record<string, unknown> };
  actions?: readonly AnswerAction[];
  /** Answer-scoped opaque image keys mapped to local sample image paths (for 2.1.0 `<HostImage>`). */
  images?: Readonly<Record<string, string>>;
};

const fence = "```";

function mortgageSchedule(
  principal: number,
  annualRate: number,
  years: number,
  milestones: readonly number[],
  unitScale: number,
  formatYear: (year: number) => string,
): Array<{ year: string; equalPayment: number; equalPrincipal: number }> {
  const monthlyRate = annualRate / 12;
  const totalMonths = years * 12;
  const monthlyPayment = (principal * monthlyRate) / (1 - Math.pow(1 + monthlyRate, -totalMonths));
  const annualEqualPayment = Math.round(((monthlyPayment * 12) / unitScale) * 10) / 10;
  const monthlyPrincipal = principal / totalMonths;
  return milestones.map((year) => {
    const startMonth = (year - 1) * 12;
    let annualEqualPrincipalTotal = 0;
    for (let offset = 0; offset < 12; offset++) {
      const remaining = principal - monthlyPrincipal * (startMonth + offset);
      annualEqualPrincipalTotal += monthlyPrincipal + remaining * monthlyRate;
    }
    return {
      year: formatYear(year),
      equalPayment: annualEqualPayment,
      equalPrincipal: Math.round((annualEqualPrincipalTotal / unitScale) * 10) / 10,
    };
  });
}

const confirmPlanAction: AnswerAction = {
  name: "playground.confirm",
  risk: "low",
  loading_behavior: "component",
  invokes_model: false,
  payload_schema: {
    type: "object",
    additionalProperties: false,
    required: ["plan"],
    properties: {
      plan: { type: "string", minLength: 1, maxLength: 80 },
    },
  },
};

const confirmBookingAction: AnswerAction = {
  name: "playground.confirm",
  risk: "low",
  loading_behavior: "component",
  invokes_model: false,
  payload_schema: {
    type: "object",
    additionalProperties: false,
    required: ["date", "guests", "seating"],
    properties: {
      date: { type: "string", minLength: 1, maxLength: 32 },
      guests: { type: "integer", minimum: 1, maximum: 8 },
      seating: { type: "string", enum: ["window", "booth", "patio"] },
    },
  },
};

function layeredSketchAnswer(language: "en" | "zh"): string {
  const title = language === "en" ? "Layered sketch" : "分层画板";
  const description = language === "en"
    ? "Drag to draw on either layer. Use Sketch for the base drawing, then switch to Notes to draw over it."
    : "在画布上拖动即可绘图。先在草图层勾勒轮廓，再切换到批注层，在草图上标记要修改的地方。";
  const hint = language === "en"
    ? "Brush width applies to your next stroke. Undo removes the most recent stroke from the selected layer. Export PNG saves the combined layers through the host."
    : "粗细调整会应用到下一笔。撤销只会移除当前图层的最后一笔，另一个图层的笔画会保留。导出 PNG 会将合并后的两层画布交由宿主保存。";
  const labels = language === "en"
    ? { layers: ["Sketch", "Notes"], undo: "Undo stroke", export: "Export PNG", width: "Brush width", full: "This layer is full. Undo a stroke or switch layers." }
    : { layers: ["草图", "批注"], undo: "撤销一笔", export: "导出 PNG", width: "画笔粗细", full: "当前图层已满。请撤销一笔或切换图层。" };
  return `${description}

<script-block fallback="${title}" title="${title}" chrome="none">
const labels = ${JSON.stringify(labels)};
const maxStrokes = 16;
const maxPoints = 48;
const width = 360;
const height = 220;

function point(event) {
  return [
    Math.round(Math.max(0, Math.min(width, event.offsetX))),
    Math.round(Math.max(0, Math.min(height, event.offsetY))),
  ];
}

function App() {
  const [layer, setLayer] = useState(0);
  const [brush, setBrush] = useState(4);
  const [layers, setLayers] = useState([[], []]);
  const [, redraw] = useState(0);
  const active = useRef(null);
  const colors = lp.environment.theme === "dark" ? ["#90bcff", "#ff9a70"] : ["#17468f", "#ab431d"];

  function start(event) {
    if (!event.isPrimary || event.button !== 0 || active.current || layers[layer].length >= maxStrokes) return;
    active.current = { pointer: event.pointerId, layer, brush, points: [point(event)] };
    redraw(value => value + 1);
  }

  function append(stroke, event) {
    const next = point(event);
    const last = stroke.points[stroke.points.length - 1];
    if (last[0] === next[0] && last[1] === next[1]) return;
    if (stroke.points.length >= maxPoints) {
      stroke.points = stroke.points.filter((_, index) => index % 2 === 0);
    }
    stroke.points.push(next);
  }

  function move(event) {
    const stroke = active.current;
    if (stroke?.pointer !== event.pointerId) return;
    append(stroke, event);
    redraw(value => value + 1);
  }

  function finish(event) {
    const stroke = active.current;
    if (stroke?.pointer !== event.pointerId) return;
    append(stroke, event);
    active.current = null;
    setLayers(previous => previous.map((strokes, index) => index === stroke.layer ? [...strokes, stroke] : strokes));
  }

  function cancel(event) {
    if (active.current?.pointer !== event.pointerId) return;
    active.current = null;
    redraw(value => value + 1);
  }

  function draw(ctx) {
    ctx.clearRect(0, 0, width, height);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (let index = 0; index < layers.length; index++) {
      ctx.strokeStyle = colors[index];
      ctx.fillStyle = colors[index];
      const draft = active.current;
      const strokes = draft?.layer === index ? [...layers[index], draft] : layers[index];
      for (const { brush, points } of strokes) {
        const [[x, y], ...rest] = points;
        ctx.beginPath();
        if (rest.length === 0) {
          ctx.arc(x, y, brush / 2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.lineWidth = brush;
          ctx.moveTo(x, y);
          for (const [x, y] of rest) ctx.lineTo(x, y);
          ctx.stroke();
        }
      }
    }
  }

  const totalStrokes = layers[0].length + layers[1].length;
  return <Column gap={10}>
    <Row wrap>
      {labels.layers.map((name, index) => (
        <Button key={name} variant={layer === index ? "primary" : "secondary"} aria-pressed={String(layer === index)} onClick={() => setLayer(index)}>{name}</Button>
      ))}
      <Button disabled={layers[layer].length === 0} onClick={() => setLayers(previous => previous.map((strokes, index) => index === layer ? strokes.slice(0, -1) : strokes))}>
        {labels.undo}
      </Button>
      <CanvasExport target="sketch" filename="layered-sketch.png" label={labels.export} disabled={totalStrokes === 0} />
    </Row>
    <Slider label={labels.width} min={1} max={12} step={1} value={brush} onChange={setBrush} />
    <Canvas id="sketch" width={width} height={height} draw={draw} role="img" aria-label=${JSON.stringify(title)}
      style={{ maxWidth: "100%", background: "var(--lp-surface)", outline: "1px solid var(--lp-border)", borderRadius: "var(--lp-radius-control)" }}
      onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={cancel} />
    {layers[layer].length >= maxStrokes && <Text variant="caption">{labels.full}</Text>}
  </Column>;
}
</script-block>

${hint}`;
}

function physicsCanvasAnswer(language: "en" | "zh"): string {
  const title = language === "en" ? "Bouncing ball physics lab" : "弹球物理实验";
  const fallback = language === "en"
    ? "Interactive bouncing ball physics canvas with gravity, elastic collisions, impact particles, and live ball count controls."
    : "可调节小球数量与重力的弹球物理画布，包含弹性碰撞检测与碰撞粒子特效。";
  const intro = language === "en"
    ? "This interactive physics sandbox runs inside an isolated Aegis UI program using a real `<canvas>` and a continuous `requestAnimationFrame` loop, rather than an open web container or native UI widgets."
    : "这个物理沙盒运行在隔离的 Aegis UI 程序中，使用真实的 `<canvas>` 与连续 `requestAnimationFrame` 帧循环驱动，并非开放式网页容器，也不是用原生表单控件拼接动画。";
  const outro = language === "en"
    ? "Tap anywhere inside the canvas to spawn a particle burst, or slide the ball count between 2 and 60 while the simulation runs. Every frame executes inside QuickJS and replays checked 2D canvas commands on the host display with no network access."
    : "点击画布任意位置即可触发粒子爆发，运行过程中也可随时把小球数量在 2 到 60 之间调整。每帧物理计算在 QuickJS 内完成，只向宿主发送经过校验的 2D 绘制命令，不访问任何外部网络。";
  const labels = language === "en"
    ? {
        live: "Live simulation",
        paused: "Paused",
        mode: "Gravity + collisions",
        arena: "Bouncing ball physics arena",
        balls: "Balls",
        particles: "Particles",
        impacts: "Impacts",
        ballCount: "Ball count",
        gravity: "Gravity",
        sparks: "Impact sparks",
        collide: "Ball collisions",
        pause: "Pause",
        resume: "Resume",
        reset: "Reset balls",
        burst: "Burst",
      }
    : {
        live: "实时模拟中",
        paused: "已暂停",
        mode: "重力 + 弹性碰撞",
        arena: "弹球物理画布",
        balls: "小球数",
        particles: "粒子数",
        impacts: "碰撞次数",
        ballCount: "小球数量",
        gravity: "重力强度",
        sparks: "碰撞火花",
        collide: "球间碰撞",
        pause: "暂停",
        resume: "继续",
        reset: "重置小球",
        burst: "爆发粒子",
      };
  return `${intro}

<script-block fallback="${fallback}" title="${title}" chrome="none">
const labels = ${JSON.stringify(labels)};
function App() {
  const W = 560, H = 300;
  const colors = ["#67e8f9", "#a78bfa", "#fb7185", "#fbbf24", "#4ade80", "#f472b6", "#60a5fa", "#fb923c"];
  const canvasRef = useRef(null);
  const simRef = useRef(null);
  const [count, setCount] = useState(18);
  const [gravity, setGravity] = useState(720);
  const [sparks, setSparks] = useState(true);
  const [collide, setCollide] = useState(true);
  const [running, setRunning] = useState(true);
  const [stats, setStats] = useState({ balls: 18, particles: 0, impacts: 0 });
  const cfgRef = useRef({ gravity: 720, sparks: true, collide: true, running: true });
  cfgRef.current = { gravity, sparks, collide, running };

  function makeBall(i, total) {
    const cols = Math.max(1, Math.floor(W / 46));
    const r = 8 + (i % 5) * 1.4;
    const x = Math.max(r + 4, Math.min(W - r - 4, ((i % cols) + 0.5) * (W / cols) + ((i * 19) % 11) - 5));
    const y = Math.max(r + 6, Math.min(H * 0.65, 28 + Math.floor(i / cols) * 30 + ((i * 13) % 9)));
    const vx = ((i % 2 === 0 ? 1 : -1) * (80 + ((i * 47) % 130)));
    const vy = -35 + ((i * 29) % 70);
    return { x, y, r, vx, vy, color: colors[i % colors.length], mass: r * r };
  }

  function addBurst(sim, x, y, color, power) {
    if (sim.particles.length > 220) sim.particles.splice(0, sim.particles.length - 160);
    const n = Math.round(10 * power);
    for (let i = 0; i < n; i++) {
      const a = (Math.PI * 2 * i) / n + ((sim.seed = (sim.seed * 1664525 + 1013904223) >>> 0) % 100) * 0.006;
      const s = (45 + (sim.seed % 165)) * power;
      const life = 0.28 + ((sim.seed >>> 8) % 38) * 0.01;
      sim.particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life, max: life, r: 1.5 + (i % 3) * 0.7, color });
    }
  }

  function resetSim(n) {
    const balls = [];
    for (let i = 0; i < n; i++) balls.push(makeBall(i, n));
    const sim = { balls, particles: [], impacts: 0, clock: 0, seed: 42 + n * 17 };
    addBurst(sim, W * 0.35, H * 0.42, "#67e8f9", 1.2);
    addBurst(sim, W * 0.68, H * 0.36, "#fb7185", 1.2);
    simRef.current = sim;
    setStats({ balls: balls.length, particles: sim.particles.length, impacts: 0 });
  }

  if (!simRef.current) {
    const balls = [];
    for (let i = 0; i < 18; i++) balls.push(makeBall(i, 18));
    const sim = { balls, particles: [], impacts: 0, clock: 0, seed: 42 };
    addBurst(sim, W * 0.35, H * 0.42, "#67e8f9", 1.2);
    addBurst(sim, W * 0.68, H * 0.36, "#fb7185", 1.2);
    simRef.current = sim;
  }

  function draw(ctx, sim) {
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = "#101727";
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = "rgba(255,255,255,0.06)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 28; x < W; x += 28) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
    for (let y = 28; y < H; y += 28) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
    ctx.stroke();
    const tint = ctx.createLinearGradient(0, 0, W, H);
    tint.addColorStop(0, "rgba(139,92,246,0.09)");
    tint.addColorStop(1, "rgba(6,182,212,0.08)");
    ctx.fillStyle = tint;
    ctx.fillRect(0, 0, W, H);

    for (const p of sim.particles) {
      ctx.globalAlpha = Math.max(0, p.life / p.max);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r * Math.max(0.3, p.life / p.max), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    for (const b of sim.balls) {
      ctx.globalAlpha = 0.22;
      ctx.fillStyle = b.color;
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.r * 1.28, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
      const grad = ctx.createRadialGradient(b.x - b.r * 0.35, b.y - b.r * 0.35, 1, b.x, b.y, b.r * 1.15);
      grad.addColorStop(0, "#ffffff");
      grad.addColorStop(0.24, b.color);
      grad.addColorStop(1, b.color + "99");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.45)";
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  useEffect(() => {
    const sim = simRef.current;
    while (sim.balls.length < count) {
      const i = sim.balls.length;
      sim.balls.push(makeBall(i, count));
    }
    sim.balls.length = count;
    setStats({ balls: sim.balls.length, particles: sim.particles.length, impacts: sim.impacts });
    const ctx = canvasRef.current?.getContext("2d");
    if (ctx) draw(ctx, sim);
  }, [count]);

  useFrame((dt) => {
    const sim = simRef.current;
    const cfg = cfgRef.current;
    const stepDt = Math.min(dt || 0.016, 0.033);
    if (cfg.running) {
      const g = cfg.gravity;
      const hit = (x, y, color, energy) => {
        sim.impacts += 1;
        if (cfg.sparks) addBurst(sim, x, y, color, Math.min(1.5, 0.5 + energy / 420));
      };
      for (const b of sim.balls) {
        b.vy += g * stepDt;
        b.vx *= 0.999;
        b.x += b.vx * stepDt;
        b.y += b.vy * stepDt;
        if (b.x - b.r < 0) { b.x = b.r; if (b.vx < 0) { const e = -b.vx; b.vx = e * 0.88; if (e > 55) hit(b.x, b.y, b.color, e); } }
        if (b.x + b.r > W) { b.x = W - b.r; if (b.vx > 0) { const e = b.vx; b.vx = -e * 0.88; if (e > 55) hit(b.x, b.y, b.color, e); } }
        if (b.y - b.r < 0) { b.y = b.r; if (b.vy < 0) { const e = -b.vy; b.vy = e * 0.84; if (e > 65) hit(b.x, b.y, b.color, e); } }
        if (b.y + b.r > H) {
          b.y = H - b.r;
          if (b.vy > 0) {
            const e = b.vy;
            b.vy = -e * 0.82;
            if (Math.abs(b.vy) < 22) b.vy = 0;
            if (e > 80) hit(b.x, b.y, b.color, e);
          }
          b.vx *= 0.996;
        }
      }
      if (cfg.collide) {
        for (let i = 0; i < sim.balls.length; i++) {
          for (let j = i + 1; j < sim.balls.length; j++) {
            const a = sim.balls[i], b = sim.balls[j];
            const dx = b.x - a.x, dy = b.y - a.y, min = a.r + b.r, d2 = dx * dx + dy * dy;
            if (d2 >= min * min) continue;
            const d = Math.sqrt(d2) || 0.001, nx = dx / d, ny = dy / d, overlap = min - d, total = a.mass + b.mass;
            a.x -= nx * overlap * (b.mass / total); b.x += nx * overlap * (a.mass / total);
            a.y -= ny * overlap * (b.mass / total); b.y += ny * overlap * (a.mass / total);
            const along = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
            if (along < 0) {
              const imp = -(1.91 * along) / (1 / a.mass + 1 / b.mass);
              a.vx -= (imp * nx) / a.mass; a.vy -= (imp * ny) / a.mass;
              b.vx += (imp * nx) / b.mass; b.vy += (imp * ny) / b.mass;
              if (-along > 60) hit((a.x + b.x) / 2, (a.y + b.y) / 2, a.color, -along);
            }
          }
        }
      }
      for (let i = sim.particles.length - 1; i >= 0; i--) {
        const p = sim.particles[i];
        p.life -= stepDt;
        if (p.life <= 0) { sim.particles.splice(i, 1); continue; }
        p.vy += g * 0.24 * stepDt;
        p.vx *= 0.985; p.vy *= 0.985;
        p.x += p.vx * stepDt; p.y += p.vy * stepDt;
      }
      sim.clock += stepDt;
      if (sim.clock >= 0.16) {
        sim.clock = 0;
        setStats({ balls: sim.balls.length, particles: sim.particles.length, impacts: sim.impacts });
      }
    }
    const ctx = canvasRef.current?.getContext("2d");
    if (ctx) draw(ctx, sim);
  }, true);

  useEffect(() => {
    const ctx = canvasRef.current?.getContext("2d");
    if (ctx) draw(ctx, simRef.current);
  }, []);

  function onArenaClick(event) {
    const sim = simRef.current;
    const x = Math.max(0, Math.min(W, Number.isFinite(event.offsetX) ? event.offsetX : W / 2));
    const y = Math.max(0, Math.min(H, Number.isFinite(event.offsetY) ? event.offsetY : H / 2));
    addBurst(sim, x, y, colors[sim.impacts % colors.length], 1.5);
    setStats({ balls: sim.balls.length, particles: sim.particles.length, impacts: sim.impacts });
  }

  function toggleRunning() {
    const sim = simRef.current;
    setRunning(v => !v);
    setStats({ balls: sim.balls.length, particles: sim.particles.length, impacts: sim.impacts });
  }

  function triggerBurst() {
    const sim = simRef.current;
    for (let i = 0; i < 4; i++) {
      addBurst(sim, W * (0.2 + i * 0.2), H * (0.3 + (i % 2) * 0.3), colors[i * 2], 1.35);
    }
    for (const b of sim.balls) { b.vy -= 180; }
    setStats({ balls: sim.balls.length, particles: sim.particles.length, impacts: sim.impacts });
  }

  return (
    <Column gap={12}>
      <Row justify="between" wrap>
        <Badge tone={running ? "positive" : "muted"}>{running ? labels.live : labels.paused}</Badge>
        <Badge tone="accent">{labels.mode}</Badge>
      </Row>
      <canvas
        ref={canvasRef}
        width={W}
        height={H}
        role="img"
        onClick={onArenaClick}
        aria-label={labels.arena}
        style={{ width: "100%", height: "auto", borderRadius: "12px", touchAction: "manipulation", cursor: "crosshair" }}
      />
      <Grid columns={3} gap={8}>
        <Card padding={10}><Stat label={labels.balls} value={stats.balls} /></Card>
        <Card padding={10}><Stat label={labels.particles} value={stats.particles} /></Card>
        <Card padding={10}><Stat label={labels.impacts} value={stats.impacts} /></Card>
      </Grid>
      <Card>
        <Slider label={labels.ballCount} min={2} max={60} step={1} value={count} onChange={setCount} />
        <Slider label={labels.gravity} min={0} max={1400} step={50} value={gravity} onChange={setGravity} />
        <Row wrap gap={16}>
          <Checkbox label={labels.sparks} checked={sparks} onChange={setSparks} />
          <Checkbox label={labels.collide} checked={collide} onChange={setCollide} />
        </Row>
        <Row wrap>
          <Button variant="primary" onClick={toggleRunning}>{running ? labels.pause : labels.resume}</Button>
          <Button onClick={() => resetSim(count)}>{labels.reset}</Button>
          <Button onClick={triggerBurst}>{labels.burst}</Button>
        </Row>
      </Card>
    </Column>
  );
}
</script-block>

${outro}`;
}

function scene3dGraphAnswer(language: "en" | "zh"): string {
  const title = language === "en" ? "3D cube and force-directed graph" : "3D 立方体与力导向图";
  const fallback = language === "en"
    ? "Interactive rotating 3D cube using built-in Scene3D and a draggable force-directed graph rendered in SVG without external CDN scripts."
    : "无需外部 CDN：使用内置 Scene3D 渲染可拖拽旋转的 3D 立方体，以及使用 SVG 渲染可拖拽节点的力导向图。";
  const intro = language === "en"
    ? "Drag the 3D cube to orbit it, and drag any node in the force-directed graph below to reshape the layout."
    : "拖动下方的 3D 立方体可以旋转视角，拖动下方力导向图里的任意节点可以重新布局。";
  const outro = language === "en"
    ? `**Note on external CDN libraries:** Aegis UI disables all network access, so external scripts like \`three.js\` or \`d3\` cannot be loaded from a CDN. Both visualizations run locally instead—the cube uses the built-in \`<Scene3D>\` module and the graph runs a pure-JS force simulation inside QuickJS rendered to \`<svg>\`.

| Requirement | Status in Aegis UI |
| --- | --- |
| External CDN imports (\`three.js\` / \`d3\`) | Blocked by policy (no network access) |
| Orbitable 3D cube | Built-in \`<Scene3D>\` rendered locally |
| Force-directed graph | Pure JS force simulation with interactive \`<svg>\` |`
    : `**关于外部 CDN 库的说明：** Aegis UI 禁用所有网络访问，无法从 CDN 导入 \`three.js\` 或 \`d3\` 等外部脚本；这两项交互改由本地能力实现——3D 立方体使用内置的 \`<Scene3D>\` 模块，力导向图由 QuickJS 内的纯 JS 物理模拟配合 \`<svg>\` 绘制。

| 能力项 | Aegis UI 实际状态 |
| --- | --- |
| 外部 CDN 导入（\`three.js\` / \`d3\`） | 策略禁止（无网络访问） |
| 可拖拽旋转的 3D 立方体 | 内置 \`<Scene3D>\` 本地渲染 |
| 力导向图 | QuickJS 纯 JS 模拟 + 交互式 \`<svg>\` |`;
  const labels = language === "en"
    ? {
        cubeHeading: "1. Built-in 3D cube",
        cubeBadge: "Local Scene3D",
        cubeAria: "Orbitable 3D cube",
        pauseRot: "Pause rotation",
        resumeRot: "Resume rotation",
        resetView: "Reset view",
        speed: "Rotation speed",
        speedUnit: "x",
        graphHeading: "2. Force-directed graph",
        graphBadge: "Pure JS + SVG",
        graphAria: "Interactive force-directed graph",
        groupA: "● Group A",
        groupB: "● Group B",
        dragHint: "Drag any node to reposition",
        restart: "Restart simulation",
        nodes: "Nodes",
      }
    : {
        cubeHeading: "1. 内置 3D 立方体",
        cubeBadge: "本地 Scene3D",
        cubeAria: "可拖拽旋转的 3D 立方体",
        pauseRot: "暂停旋转",
        resumeRot: "继续旋转",
        resetView: "重置视角",
        speed: "旋转速度",
        speedUnit: "×",
        graphHeading: "2. 力导向图",
        graphBadge: "纯 JS + SVG",
        graphAria: "可交互力导向图",
        groupA: "● A 组",
        groupB: "● B 组",
        dragHint: "拖动任意节点调整位置",
        restart: "重新模拟",
        nodes: "节点数",
      };
  return `${intro}

<script-block fallback="${fallback}" title="${title}" chrome="none">
const labels = ${JSON.stringify(labels)};
function App() {
  const GW = 560, GH = 280;
  const [rotating, setRotating] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [resetTick, setResetTick] = useState(0);
  const [rot, setRot] = useState({ x: 0.42, y: 0.68 });

  const [nodeCount, setNodeCount] = useState(16);
  const [graphVersion, setGraphVersion] = useState(0);
  const svgRef = useRef(null);
  const graphRef = useRef(null);
  const dragRef = useRef(null);

  function buildGraph(n, seedBase) {
    let seed = (seedBase * 2654435761 + n * 97) >>> 0;
    const next = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const nodes = [];
    for (let i = 0; i < n; i++) {
      const a = (Math.PI * 2 * i) / n;
      const r = 75 + (i % 3) * 18;
      nodes.push({ id: i, group: i % 2, x: GW / 2 + Math.cos(a) * r, y: GH / 2 + Math.sin(a) * r, vx: 0, vy: 0 });
    }
    const links = [];
    for (let i = 1; i < n; i++) {
      links.push({ s: i, t: i - 1 });
      if (i > 1 && next() > 0.35) {
        const target = Math.floor(next() * i);
        if (target !== i - 1) links.push({ s: i, t: target });
      }
    }
    const g = { nodes, links, alpha: 1 };
    for (let step = 0; step < 50; step++) stepGraph(g, null);
    g.alpha = 0.45;
    return g;
  }

  function stepGraph(g, pinned) {
    const { nodes, links } = g;
    const n = nodes.length;
    const alpha = g.alpha;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const a = nodes[i], b = nodes[j];
        let dx = b.x - a.x, dy = b.y - a.y;
        const d2 = dx * dx + dy * dy + 24;
        const d = Math.sqrt(d2);
        const repel = (1450 * alpha) / d2;
        const fx = (dx / d) * repel, fy = (dy / d) * repel;
        if (i !== pinned) { a.vx -= fx; a.vy -= fy; }
        if (j !== pinned) { b.vx += fx; b.vy += fy; }
        if (d < 30) {
          const push = (30 - d) * 0.25;
          const px = (dx / d) * push, py = (dy / d) * push;
          if (i !== pinned) { a.x -= px; a.y -= py; }
          if (j !== pinned) { b.x += px; b.y += py; }
        }
      }
    }
    for (const l of links) {
      const a = nodes[l.s], b = nodes[l.t];
      const dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const force = (d - 64) * 0.065 * alpha;
      const fx = (dx / d) * force, fy = (dy / d) * force;
      if (l.s !== pinned) { a.vx += fx; a.vy += fy; }
      if (l.t !== pinned) { b.vx -= fx; b.vy -= fy; }
    }
    for (let i = 0; i < n; i++) {
      const node = nodes[i];
      if (i === pinned) { node.vx = 0; node.vy = 0; continue; }
      node.vx = (node.vx + (GW / 2 - node.x) * 0.016 * alpha) * 0.82;
      node.vy = (node.vy + (GH / 2 - node.y) * 0.016 * alpha) * 0.82;
      node.x = Math.max(22, Math.min(GW - 22, node.x + node.vx));
      node.y = Math.max(22, Math.min(GH - 22, node.y + node.vy));
    }
    g.alpha = Math.max(0.005, g.alpha * 0.985);
  }

  if (!graphRef.current) graphRef.current = buildGraph(16, 1);

  useEffect(() => {
    graphRef.current = buildGraph(nodeCount, 1);
    dragRef.current = null;
    setGraphVersion(v => v + 1);
  }, [nodeCount]);

  useFrame((dt) => {
    const stepDt = Math.min(dt || 0.016, 0.05);
    if (rotating && speed > 0) {
      setRot(prev => ({ x: prev.x + stepDt * 0.42 * speed, y: prev.y + stepDt * 0.72 * speed }));
    }
    const g = graphRef.current;
    if (g && (g.alpha > 0.012 || dragRef.current !== null)) {
      stepGraph(g, dragRef.current);
      setGraphVersion(v => v + 1);
    }
  }, true);

  function svgPoint(event) {
    const rect = svgRef.current.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / Math.max(1, rect.width)) * GW;
    const y = ((event.clientY - rect.top) / Math.max(1, rect.height)) * GH;
    return { x: Math.max(20, Math.min(GW - 20, x)), y: Math.max(20, Math.min(GH - 20, y)) };
  }

  function onSvgDown(event) {
    const pt = svgPoint(event);
    const nodes = graphRef.current.nodes;
    let best = -1, bestDist = 24;
    for (let i = 0; i < nodes.length; i++) {
      const d = Math.hypot(nodes[i].x - pt.x, nodes[i].y - pt.y);
      if (d < bestDist) { bestDist = d; best = i; }
    }
    if (best >= 0) {
      dragRef.current = best;
      nodes[best].x = pt.x;
      nodes[best].y = pt.y;
      graphRef.current.alpha = Math.max(graphRef.current.alpha, 0.5);
      setGraphVersion(v => v + 1);
    }
  }

  function onSvgMove(event) {
    if (dragRef.current === null) return;
    const pt = svgPoint(event);
    const node = graphRef.current.nodes[dragRef.current];
    if (node) {
      node.x = pt.x;
      node.y = pt.y;
      graphRef.current.alpha = Math.max(graphRef.current.alpha, 0.35);
      setGraphVersion(v => v + 1);
    }
  }

  function onSvgUp() {
    if (dragRef.current !== null) {
      dragRef.current = null;
      graphRef.current.alpha = Math.max(graphRef.current.alpha, 0.25);
    }
  }

  const s = 0.805;
  const frontLoop = [[-s, -s, s], [s, -s, s], [s, s, s], [-s, s, s]];
  const backLoop = [[-s, -s, -s], [s, -s, -s], [s, s, -s], [-s, s, -s]];
  const pillars = [
    [[-s, -s, -s], [-s, -s, s]],
    [[s, -s, -s], [s, -s, s]],
    [[s, s, -s], [s, s, s]],
    [[-s, s, -s], [-s, s, s]],
  ];
  const g = graphRef.current;

  return (
    <Column gap={14}>
      <Card>
        <Row justify="between" wrap>
          <Text variant="heading">{labels.cubeHeading}</Text>
          <Badge tone="positive">{labels.cubeBadge}</Badge>
        </Row>
        <Scene3D
          height={250}
          background="#151b2b"
          orbit
          camera={{ position: [3.2, 2.3, 4.4 + (resetTick % 2) * 0.0001], target: [0, 0, 0], fov: 45 }}
          label={labels.cubeAria}
        >
          <HemisphereLight color="#ffffff" groundColor="#526080" intensity={1.8} />
          <DirectionalLight color="#ffffff" intensity={2.4} position={[4, 5, 6]} />
          <Group3D rotation={[rot.x, rot.y, 0]}>
            <Plane size={1.6} position={[0, 0, 0.8]} rotation={[0, 0, 0]} color="#5b8def" roughness={0.32} metalness={0.12} />
            <Plane size={1.6} position={[0, 0, -0.8]} rotation={[0, Math.PI, 0]} color="#42c9aa" roughness={0.32} metalness={0.12} />
            <Plane size={1.6} position={[0.8, 0, 0]} rotation={[0, Math.PI / 2, 0]} color="#f0b64c" roughness={0.32} metalness={0.12} />
            <Plane size={1.6} position={[-0.8, 0, 0]} rotation={[0, -Math.PI / 2, 0]} color="#e76f8a" roughness={0.32} metalness={0.12} />
            <Plane size={1.6} position={[0, 0.8, 0]} rotation={[-Math.PI / 2, 0, 0]} color="#9875e8" roughness={0.32} metalness={0.12} />
            <Plane size={1.6} position={[0, -0.8, 0]} rotation={[Math.PI / 2, 0, 0]} color="#48b5dc" roughness={0.32} metalness={0.12} />
            <Line3D points={frontLoop} color="#ffffff" opacity={0.7} closed />
            <Line3D points={backLoop} color="#ffffff" opacity={0.7} closed />
            {pillars.map((pts, idx) => (
              <Line3D key={idx} points={pts} color="#ffffff" opacity={0.7} />
            ))}
          </Group3D>
        </Scene3D>
        <Row wrap>
          <Button variant="primary" onClick={() => setRotating(v => !v)}>{rotating ? labels.pauseRot : labels.resumeRot}</Button>
          <Button onClick={() => { setRot({ x: 0.42, y: 0.68 }); setResetTick(t => t + 1); }}>{labels.resetView}</Button>
        </Row>
        <Slider label={labels.speed} min={0} max={3} step={0.1} value={speed} onChange={setSpeed} format={v => v.toFixed(1) + labels.speedUnit} />
      </Card>

      <Card>
        <Row justify="between" wrap>
          <Text variant="heading">{labels.graphHeading}</Text>
          <Badge tone="accent">{labels.graphBadge}</Badge>
        </Row>
        <svg
          ref={svgRef}
          viewBox={"0 0 " + GW + " " + GH}
          width="100%"
          role="img"
          aria-label={labels.graphAria}
          onPointerDown={onSvgDown}
          onPointerMove={onSvgMove}
          onPointerUp={onSvgUp}
          onPointerCancel={onSvgUp}
          style={{ display: "block", width: "100%", height: "auto", touchAction: "none", borderRadius: "10px", background: "var(--lp-bg)", border: "1px solid var(--lp-border)" }}
        >
          <g stroke="var(--lp-muted)" stroke-opacity={0.4} stroke-width={1.5}>
            {g.links.map((l, idx) => {
              const a = g.nodes[l.s], b = g.nodes[l.t];
              return <line key={idx} x1={a.x.toFixed(1)} y1={a.y.toFixed(1)} x2={b.x.toFixed(1)} y2={b.y.toFixed(1)} />;
            })}
          </g>
          <g>
            {g.nodes.map((node) => (
              <g key={node.id}>
                <circle
                  cx={node.x.toFixed(1)}
                  cy={node.y.toFixed(1)}
                  r={dragRef.current === node.id ? 11 : 9}
                  fill={node.group ? "#e69f00" : "#56a5eb"}
                  stroke="#ffffff"
                  stroke-width={1.5}
                  style={{ cursor: "grab" }}
                />
                <text x={(node.x + 12).toFixed(1)} y={(node.y + 4).toFixed(1)} font-size={10} fill="var(--lp-text)" pointer-events="none">
                  {node.id}
                </text>
              </g>
            ))}
          </g>
        </svg>
        <Row wrap gap={14}>
          <Text variant="caption" color="#56a5eb">{labels.groupA}</Text>
          <Text variant="caption" color="#e69f00">{labels.groupB}</Text>
          <Text variant="caption" color="muted">{labels.dragHint}</Text>
        </Row>
        <Row wrap>
          <Button onClick={() => { graphRef.current = buildGraph(nodeCount, graphVersion + 3); setGraphVersion(v => v + 1); }}>{labels.restart}</Button>
        </Row>
        <Slider label={labels.nodes} min={6} max={32} step={1} value={nodeCount} onChange={setNodeCount} />
      </Card>
    </Column>
  );
}
</script-block>

${outro}`;
}

export const answerSamples: readonly AnswerSample[] = [
  {
    id: "loan-interactive",
    format: "lp-mdx",
    title: { en: "Mortgage math & live calculator", zh: "房贷公式与实时试算" },
    actions: [confirmPlanAction],
    data: {
      en: {
        schedule: mortgageSchedule(300_000, 0.06, 30, [1, 10, 20, 30], 1_000, (year) => `Y${year}`),
      },
      zh: {
        schedule: mortgageSchedule(1_000_000, 0.031, 30, [1, 10, 20, 30], 1_000, (year) => `第 ${year} 年`),
      },
    },
    answer: {
      en: `## Equal payments vs. equal principal

For a fixed-rate mortgage, the monthly payment $M$ is determined by:

$$
M = P \\cdot \\frac{r(1 + r)^n}{(1 + r)^n - 1}
$$

Here $P$ is the principal, $r = \\frac{i}{12}$ is the monthly rate, $n = 12y$ is the number of months, and total interest is $I = nM - P$.

<chart type="bar" data="/data/schedule" xAxis="year" series="equalPayment,equalPrincipal" seriesLabels="Equal payments,Equal principal" title="Annual outflow by milestone" unit="k$"/>

<checkbox bind="/data/showPrepay">Show early-prepayment rule</checkbox>

<box visible="/data/showPrepay" padding="sm" background="muted" radius="md">
<text size="sm">Prepaying in the first five years shrinks the interest gap because the initial balance falls faster.</text>
</box>

<grid columns="2" gap="md">
<card padding="md">
<title size="sm">Equal payments</title>
<text color="muted">$1,799 / mo every month, steadier early cash flow.</text>
<button action="playground.confirm" payload='{"plan":"equal-payments"}'>Select equal payments</button>
</card>
<card padding="md" background="muted">
<title size="sm">Equal principal</title>
<text color="muted">Starts at $2,333 / mo and saves about $76,800 in interest.</text>
<button action="playground.confirm" payload='{"plan":"equal-principal"}' variant="outline">Select equal principal</button>
</card>
</grid>

<script-block fallback="Interactive loan calculator for principal and term at 6% annual rate.">
function App() {
  const [amount, setAmount] = useState(300000);
  const [years, setYears] = useState(30);
  const rate = 0.06 / 12;
  const months = years * 12;
  const monthly = (amount * rate) / (1 - Math.pow(1 + rate, -months));
  const totalInterest = monthly * months - amount;
  return (
    <Column>
      <Slider label="Principal ($)" min={100000} max={800000} step={25000} value={amount} onChange={setAmount} />
      <Slider label="Term (years)" min={5} max={30} step={5} value={years} onChange={setYears} />
      <Row>
        <Stat label="Monthly payment" value={"$" + Math.round(monthly)} />
        <Stat label="Total interest" value={"$" + Math.round(totalInterest)} />
      </Row>
    </Column>
  );
}
</script-block>`,
      zh: `## 等额本息与等额本金

在固定利率下，等额本息的每月还款额 $M$ 满足：

$$
M = P \\cdot \\frac{r(1 + r)^n}{(1 + r)^n - 1}
$$

其中 $P$ 为贷款本金，$r = \\frac{i}{12}$ 为月利率，$n = 12y$ 为总期数，总利息为 $I = nM - P$。

<chart type="bar" data="/data/schedule" xAxis="year" series="equalPayment,equalPrincipal" seriesLabels="等额本息,等额本金" title="关键年份年还款额对比" unit="千元"/>

<checkbox bind="/data/showPrepay">查看提前还款影响</checkbox>

<box visible="/data/showPrepay" padding="sm" background="muted" radius="md">
<text size="sm">在前五年内提前还本金，两种方式的总利息差距会明显收窄。</text>
</box>

<grid columns="2" gap="md">
<card padding="md">
<title size="sm">等额本息</title>
<text color="muted">每月固定 ¥4,270，前期月供压力更平稳。</text>
<button action="playground.confirm" payload='{"plan":"equal-payments"}'>选择等额本息</button>
</card>
<card padding="md" background="muted">
<title size="sm">等额本金</title>
<text color="muted">首月 ¥5,361 逐月递减，总利息少约 ¥71,000。</text>
<button action="playground.confirm" payload='{"plan":"equal-principal"}' variant="outline">选择等额本金</button>
</card>
</grid>

<script-block fallback="交互式房贷试算器：可按贷款金额和年限即时计算月供与总利息。">
function App() {
  const [amount, setAmount] = useState(1000000);
  const [years, setYears] = useState(30);
  const rate = 0.031 / 12;
  const months = years * 12;
  const monthly = (amount * rate) / (1 - Math.pow(1 + rate, -months));
  const totalInterest = monthly * months - amount;
  return (
    <Column>
      <Slider label="贷款本金（元）" min={300000} max={3000000} step={100000} value={amount} onChange={setAmount} />
      <Slider label="贷款年限（年）" min={5} max={30} step={5} value={years} onChange={setYears} />
      <Row>
        <Stat label="每月月供" value={"¥" + Math.round(monthly)} />
        <Stat label="总利息" value={"¥" + Math.round(totalInterest)} />
      </Row>
    </Column>
  );
}
</script-block>`,
    },
  },
  {
    id: "booking-form",
    format: "lp-mdx",
    title: { en: "Dinner reservation form", zh: "晚餐预订表单" },
    actions: [confirmBookingAction],
    data: {
      en: { date: "2026-12-05", guests: 4, seating: "window" },
      zh: { date: "2026-12-05", guests: 4, seating: "window" },
    },
    answer: {
      en: `## Reserve your table

Fill in the details below and submit directly to the Host.

<form action="playground.confirm" submitLabel="Confirm reservation">
<date-picker bind="/data/date" name="date" label="Date"/>
<slider bind="/data/guests" name="guests" label="Guests" min="1" max="8"/>
<select bind="/data/seating" name="seating" label="Seating">
<option value="window">Window</option>
<option value="booth">Quiet booth</option>
<option value="patio">Patio</option>
</select>
</form>

<checkbox bind="/data/showNotes">Show house policy</checkbox>

<box visible="/data/showNotes" padding="sm" background="muted" radius="md">
<text size="sm">Tables are held for 15 minutes past the reservation time.</text>
</box>`,
      zh: `## 确认订座信息

调整下方选项后，可以直接提交给宿主处理。

<form action="playground.confirm" submitLabel="确认订座">
<date-picker bind="/data/date" name="date" label="日期"/>
<slider bind="/data/guests" name="guests" label="人数" min="1" max="8"/>
<select bind="/data/seating" name="seating" label="座位区域">
<option value="window">靠窗</option>
<option value="booth">安静卡座</option>
<option value="patio">露台</option>
</select>
</form>

<checkbox bind="/data/showNotes">查看订座说明</checkbox>

<box visible="/data/showNotes" padding="sm" background="muted" radius="md">
<text size="sm">预订座位保留 15 分钟，如需更改人数可重新提交。</text>
</box>`,
    },
  },
  {
    id: "mortgage",
    format: "markdown",
    title: { en: "Compare two repayment plans", zh: "比较两种还款方式" },
    answer: {
      zh: `## 等额本息还是等额本金？

按你给的条件（贷款 **100 万**、30 年、年利率 3.1%），两种方式的差别主要在**前期月供**和**总利息**。

| 方式 | 首月月供 | 总利息 |
| --- | ---: | ---: |
| 等额本息 | ¥4,270 | ¥537,000 |
| 等额本金 | ¥5,361 | ¥466,000 |

- **等额本息**：每月一样，前期压力小。
- **等额本金**：每月递减，总利息少约 ¥71,000。

> 越早提前还款，两种方式的差距越小。

具体规则以银行的[贷款说明](https://example.com/loan-rules)为准。`,
      en: `## Equal payments or equal principal?

For your loan (**$300,000** over 30 years at 6%), the two plans differ mainly in the **first payments** and the **total interest**.

| Plan | First payment | Total interest |
| --- | ---: | ---: |
| Equal payments | $1,799 | $347,500 |
| Equal principal | $2,333 | $270,800 |

- **Equal payments**: the same every month, easier at the start.
- **Equal principal**: falls every month and saves about $76,800 in interest.

> The earlier you prepay, the smaller the difference between them.

Your lender's [loan terms](https://example.com/loan-rules) decide the details.`,
    },
  },
  {
    id: "dedupe",
    format: "markdown",
    title: { en: "Remove duplicates in Python", zh: "Python 列表去重" },
    answer: {
      zh: `在 Python 里给列表去重又**保留原来的顺序**，最简单的是 \`dict.fromkeys\`：

${fence}python
items = ["b", "a", "b", "c", "a"]
unique = list(dict.fromkeys(items))
print(unique)  # ['b', 'a', 'c']
${fence}

1. \`dict\` 从 Python 3.7 起保证按插入顺序排列。
2. 元素必须可哈希；列表里套列表时，先转成元组。
3. 不在乎顺序时，\`set(items)\` 更快。`,
      en: `To remove duplicates from a Python list and **keep the original order**, the simplest way is \`dict.fromkeys\`:

${fence}python
items = ["b", "a", "b", "c", "a"]
unique = list(dict.fromkeys(items))
print(unique)  # ['b', 'a', 'c']
${fence}

1. Since Python 3.7, a \`dict\` keeps insertion order.
2. Items must be hashable; turn nested lists into tuples first.
3. When order does not matter, \`set(items)\` is faster.`,
    },
  },
  {
    id: "compound",
    format: "markdown",
    title: { en: "How compound interest grows", zh: "复利怎么算" },
    answer: {
      zh: `## 复利怎么算

本金 $P$ 按年利率 $r$ 复利 $n$ 年后的金额是：

$$
A = P(1 + r)^n
$$

例如 1 万元、年利率 5%、存 10 年：

- 第 1 年末：10,500 元
- 第 5 年末：约 12,763 元
- 第 10 年末：约 **16,289** 元

~~单利~~ 每年只按本金算利息，10 年后是 15,000 元，比复利少 1,289 元。`,
      en: `## How compound interest grows

A principal $P$ compounded at an annual rate $r$ for $n$ years becomes:

$$
A = P(1 + r)^n
$$

For example, $10,000 at 5% for 10 years:

- After year 1: $10,500
- After year 5: about $12,763
- After year 10: about **$16,289**

~~Simple interest~~ pays on the principal only: $15,000 after 10 years, $1,289 less.`,
    },
  },
  {
    id: "appblock-counter",
    format: "lp-mdx",
    nativeFormat: "lp-mdx",
    title: { en: "Live counter", zh: "互动计数器" },
    answer: {
      en: `Change the count directly in this answer.

<script-block fallback="An interactive counter, starting at zero." title="Live counter" chrome="none">
function App() {
  const [count, setCount] = useState(0);
  return <Column gap={12}>
    <Text variant="heading">Count: {count}</Text>
    <Row wrap>
      <Button onClick={() => setCount(count - 1)}>Subtract one</Button>
      <Button onClick={() => setCount(0)}>Reset</Button>
      <Button onClick={() => setCount(count + 1)}>Add one</Button>
    </Row>
  </Column>;
}
</script-block>

The buttons add or subtract one. Reset returns the count to zero. Playing this answer again starts a fresh counter.`,
      zh: `可以直接在回答里改变计数。

<script-block fallback="一个从零开始的互动计数器。" title="互动计数器" chrome="none">
function App() {
  const [count, setCount] = useState(0);
  return <Column gap={12}>
    <Text variant="heading">计数：{count}</Text>
    <Row wrap>
      <Button onClick={() => setCount(count - 1)}>减一</Button>
      <Button onClick={() => setCount(0)}>归零</Button>
      <Button onClick={() => setCount(count + 1)}>加一</Button>
    </Row>
  </Column>;
}
</script-block>

按钮可以让计数加一或减一，点归零就回到零。重新播放这段回答时，会出现一个新的计数器。`,
    },
  },
  {
    id: "appblock-host-image",
    format: "lp-mdx",
    nativeFormat: "lp-mdx",
    title: { en: "Hotel photo switcher", zh: "酒店实图切换" },
    images: {
      hotel_entrance: "/samples/images/hotel-1.webp",
      hotel_lobby: "/samples/images/hotel-2.webp",
    },
    answer: {
      en: `Compare the two authorized hotel photos directly inside this answer.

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

Entrance and Lobby are authorized for this answer; Restricted uses an unshared key and falls back to its text label in the same fixed box.`,
      zh: `可以直接在回答里切换查看两张已授权的酒店实图。

<script-block fallback="用于对比旅馆入口与酒店大堂实图的互动切换卡片。" title="酒店实图" chrome="none">
function App() {
  const photos = [
    { key: "hotel_entrance", label: "旅馆入口", alt: "石板小巷旁的木质旅馆入口与暖色灯笼" },
    { key: "hotel_lobby", label: "酒店大堂", alt: "采光充足的玻璃幕墙酒店大堂与前台" },
    { key: "unshared_photo", label: "未授权图", alt: "该图片未在本次回答中授权" },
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

旅馆入口与酒店大堂图片仅对当前回答授权；切换到未授权键时，会在同一固定尺寸容器中静默回退为说明文字。`,
    },
  },
  {
    id: "appblock-layered-sketch",
    format: "lp-mdx",
    nativeFormat: "lp-mdx",
    title: { en: "Layered sketch", zh: "分层画板" },
    answer: { en: layeredSketchAnswer("en"), zh: layeredSketchAnswer("zh") },
  },
  {
    id: "appblock-physics-canvas",
    format: "lp-mdx",
    nativeFormat: "lp-mdx",
    title: { en: "Bouncing ball physics lab", zh: "弹球物理实验" },
    answer: { en: physicsCanvasAnswer("en"), zh: physicsCanvasAnswer("zh") },
  },
  {
    id: "appblock-scene3d-graph",
    format: "lp-mdx",
    nativeFormat: "lp-mdx",
    title: { en: "3D cube & force-directed graph", zh: "3D 立方体与力导向图" },
    answer: { en: scene3dGraphAnswer("en"), zh: scene3dGraphAnswer("zh") },
  },
];
