const SIZE = 30, HALF = SIZE / 2, N = 41, REACH = HALF - 3, SPEED = 4.2, START = [0, 3];
const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const ground = (x, z) => (1.9 + 0.55 * Math.sin(x * 0.23 + 0.6) * Math.cos(z * 0.19) + 0.33 * Math.sin((x + z) * 0.31) + 0.18 * Math.cos(x * 0.55 - z * 0.42)) * smooth(HALF, HALF - 7, Math.max(Math.abs(x), Math.abs(z))) - 0.35;
const HEIGHTS = Array.from({ length: N }, (_, r) => Array.from({ length: N }, (_2, c) => ground(-HALF + SIZE * c / (N - 1), -HALF + SIZE * r / (N - 1))));
const SURF = HEIGHTS.map((row) => row.map((height) => height < 0.14 ? height + 0.07 : height - 0.4));
const blend = (a, b, t) => "#" + [1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t).toString(16).padStart(2, "0")).join("");
const rand = (k) => {
  const x = Math.sin(k * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};
const on = (x, z, lift = 0) => [x, ground(x, z) + lift, z];
const inland = (value) => Math.max(-11.4, Math.min(11.4, value));
const scatter = (count, salt, floor) => Array.from({ length: count * 2 }, (_, k) => [(rand(k + salt) - 0.5) * 22, (rand(k + salt + 50) - 0.5) * 22, k]).filter(([x, z]) => ground(x, z) > floor).slice(0, count);
const FLAT = [-Math.PI / 2, 0, 0], NONE = [1e-3, 1e-3, 1e-3], FULL = [1, 1, 1];
const SEEDS = [[-8, -6], [-2, -10], [6, -8], [10, -2], [8, 6], [1, 10], [-7, 7], [-10.5, 0.5]];
const GROWTH = [1.1, 0.95, 1.25, 1, 1.15, 0.92, 1.2, 1.05].map((size) => [size, size, size]);
const CANOPY = [["#4fae4a", "#86d05f", "#2f8a48"], ["#f5aec4", "#ffd3df", "#e58aa8"], ["#63b84e", "#9bd86a", "#3b9450"]];
const CLUMPS = [[0, 2.05, 0, 0.95, 0], [0.72, 1.62, 0.3, 0.7, 2], [-0.66, 1.68, -0.2, 0.66, 2], [0.12, 1.55, 0.62, 0.6, 0], [-0.22, 2.62, -0.1, 0.6, 1], [0.48, 2.4, -0.3, 0.5, 1]];
const PETALS = ["#ff9eb5", "#ffd166", "#ffffff", "#c9a0ff", "#ff8a7a"];
const FLOWERS = SEEDS.flatMap(([x, z], s) => [0, 1, 2, 3, 4].map((i) => {
  const angle = i * 1.257 + s, radius = 1.6 + 0.4 * ((i * 7 + s * 3) % 3);
  return { seed: s, at: on(inland(x + Math.cos(angle) * radius), inland(z + Math.sin(angle) * radius), 0.13), color: PETALS[(i + s) % 5], wait: 0.5 + i * 0.12 };
}));
const TUFTS = scatter(32, 0, 0.75).map(([x, z, k]) => ({
  at: on(x, z),
  gust: 0.2 + rand(k + 7) * 0.16,
  pace: 1.1 + rand(k + 21) * 0.5,
  blades: [0, 1, 2, 3].map((i) => {
    const height = 0.42 + rand(k * 4 + i + 90) * 0.4;
    return { at: [(i - 1.5) * 0.09, height / 2 - 0.03, (rand(k + i) - 0.5) * 0.16], height, lean: [(rand(k + i * 7) - 0.5) * 0.4, 0, (1.5 - i) * 0.16], tone: (k + i) % 3 };
  })
}));
const DAISIES = scatter(34, 200, 0.8).map(([x, z, k]) => ({ at: on(x, z, 0.09), color: k % 3 ? "#ffffff" : "#ffe066", size: 0.07 + rand(k + 400) * 0.03 }));
const BUSHES = [[-5.5, 5.5, 0.36], [5.8, -2.6, 0.33], [-2.5, -6, 0.4], [7.5, 9.5, 0.33], [-9.5, -9, 0.38]];
const ROCKS = [[-4.5, -2.5, 0.5], [4.5, 2.2, 0.38], [-9.5, 4, 0.6], [3.5, -5.5, 0.34], [12.6, 4.5, 0.7], [-12.4, -5, 0.55]];
const ridge = (x) => Math.max(0.55 * Math.sqrt(Math.max(0, 196 - x * x)), 0.5 * Math.sqrt(Math.max(0, 81 - (x + 11) ** 2)), 0.42 * Math.sqrt(Math.max(0, 100 - (x - 10) ** 2)));
const ISLES = [[-30, -52, 1, "#5aa862", "#3f8c52", true], [36, -62, 1.25, "#62b06c", "#48955c", true], [72, -40, 0.8, "#5eab66", "#46925a", true], [-78, -112, 2.2, "#8dbfae", "", false], [22, -134, 2.6, "#9ccabb", "", false]];
const SKY = { top: "#0f55d0", horizon: "#a8d6ff", sun: 0.55, sunDirection: [0.035, 0.23, -1], clouds: 0.9 };
const LINE = ["#1f5f38", "#b0527a", "#2a6a3a"];
const VIEW = 2, CAMERA = { position: [START[0], ground(...START) + VIEW + 2, START[1] + 10.5], target: [START[0], ground(...START) + VIEW, START[1]], fov: 50, follow: "view" };
const WIDE = { position: [0, 11, 27], target: [0, 1.6, 0], fov: 50, transition: 3.5 };
const KEYS = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0], w: [0, -1], s: [0, 1], a: [-1, 0], d: [1, 0] };
const INK = "#2f4a2c", PAPER = "rgba(255, 253, 244, 0.88)", SHADE = "0 6px 20px rgba(30, 60, 80, 0.24)";
const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
const Tree = ({ at, grown, kind, size, gust }) => /* @__PURE__ */ React.createElement(Group3D, { position: on(at[0], at[1]), scale: grown ? size : NONE, visible: grown, transition: 1.3, easing: "spring" }, /* @__PURE__ */ React.createElement(Cylinder, { radiusTop: 0.12, radiusBottom: 0.22, height: 1.5, segments: 8, position: [0, 0.75, 0], color: "#8b5e3c", material: "toon", outline: 0.035, outlineColor: "#4a2f1e" }), /* @__PURE__ */ React.createElement(Group3D, { rotation: [0, 0, gust ? -0.055 : -0.012], transition: 1.6, easing: "ease" }, CLUMPS.map(([x, y, z, radius, tone], k) => /* @__PURE__ */ React.createElement(Sphere, { key: k, radius, segments: 14, position: [x, y, z], color: CANOPY[kind][tone], material: "toon", outline: 0.045, outlineColor: LINE[kind], brush: 0.7, brushSize: 0.55 }))));
const Isle = ({ at, size, land, wood, trees }) => /* @__PURE__ */ React.createElement(Group3D, { position: [at[0], -0.4, at[1]], scale: [size, size, size] }, /* @__PURE__ */ React.createElement(Sphere, { radius: 14, segments: 24, scale: [1, 0.55, 0.7], color: land, material: "toon", brush: 0.8, brushSize: 5 }), /* @__PURE__ */ React.createElement(Sphere, { radius: 9, segments: 20, position: [-11, 0, 2], scale: [1, 0.5, 0.7], color: land, material: "toon", brush: 0.8, brushSize: 5 }), /* @__PURE__ */ React.createElement(Sphere, { radius: 10, segments: 20, position: [10, 0, -2], scale: [1, 0.42, 0.7], color: land, material: "toon", brush: 0.8, brushSize: 5 }), trees ? [-18, -13.5, -9, -4.5, 0, 4.5, 9, 13.5, 18].map((x, k) => /* @__PURE__ */ React.createElement(Sphere, { key: k, radius: 2.1 + rand(k + at[0]) * 1.3, segments: 10, position: [x, ridge(x) * 0.9, 1.5], color: wood, material: "toon", brush: 0.7, brushSize: 1.6 })) : null);
const Sprout = ({ at, breath }) => /* @__PURE__ */ React.createElement(Group3D, { position: on(at.x, at.z, at.hop), rotation: [0, at.face, 0] }, /* @__PURE__ */ React.createElement(Group3D, { scale: breath ? [1.02, 0.97, 1.02] : [0.98, 1.03, 0.98], transition: 1.6, easing: "ease" }, /* @__PURE__ */ React.createElement(Sphere, { radius: 0.42, segments: 18, position: [0, 0.46, 0], scale: [1, 1.12, 1], color: "#fff3da", material: "toon", outline: 0.028, outlineColor: "#6b4a35" }), [-1, 1].map((side) => /* @__PURE__ */ React.createElement(Sphere, { key: `e${side}`, radius: 0.062, segments: 10, position: [side * 0.15, 0.56, 0.375], scale: [1, 1.4, 0.6], color: "#2e2220", material: "basic" })), [-1, 1].map((side) => /* @__PURE__ */ React.createElement(Sphere, { key: `g${side}`, radius: 0.022, segments: 6, position: [side * 0.15 + 0.022, 0.6, 0.415], color: "#ffffff", material: "basic" })), [-1, 1].map((side) => /* @__PURE__ */ React.createElement(Sphere, { key: `c${side}`, radius: 0.07, segments: 8, position: [side * 0.27, 0.43, 0.31], scale: [1, 0.6, 0.5], color: "#f6a5a0", material: "basic" })), /* @__PURE__ */ React.createElement(Cylinder, { radius: 0.03, height: 0.28, segments: 6, position: [0, 1.05, 0], color: "#5aa65a", material: "toon" }), [-1, 1].map((side) => /* @__PURE__ */ React.createElement(Sphere, { key: `l${side}`, radius: 0.2, segments: 10, position: [side * 0.17, 1.22, 0], rotation: [0, 0, side * 0.55], scale: [1, 0.22, 0.55], color: "#6cc067", material: "toon", outline: 0.02, outlineColor: "#2f6b3a" }))));
const Slot = ({ tree }) => /* @__PURE__ */ React.createElement("div", { style: { display: "flex", transform: tree === void 0 ? "scale(0.86)" : "scale(1)", transition: "transform 0.55s cubic-bezier(0.3, 1.7, 0.5, 1)" } }, /* @__PURE__ */ React.createElement("svg", { width: "22", height: "22", viewBox: "0 0 24 24", "aria-hidden": "true" }, tree === void 0 ? /* @__PURE__ */ React.createElement("ellipse", { cx: "12", cy: "12.5", rx: "4.8", ry: "6.4", fill: "rgba(255, 214, 102, 0.75)", stroke: "rgba(140, 108, 24, 0.65)", "stroke-width": "1.3" }) : [
  /* @__PURE__ */ React.createElement("rect", { key: "trunk", x: "10.8", y: "13", width: "2.4", height: "8.5", rx: "1.2", fill: "#8b5e3c" }),
  /* @__PURE__ */ React.createElement("circle", { key: "crown", cx: "12", cy: "10", r: "7.2", fill: CANOPY[tree % 3][0] }),
  /* @__PURE__ */ React.createElement("circle", { key: "light", cx: "9.8", cy: "7.8", r: "3.3", fill: CANOPY[tree % 3][1] })
]));
const Counter = ({ grown, label }) => /* @__PURE__ */ React.createElement("div", { role: "img", "aria-label": label, style: { position: "absolute", top: 12, left: 12, display: "flex", alignItems: "center", gap: 2, padding: "5px 10px", borderRadius: 999, background: PAPER, boxShadow: SHADE, pointerEvents: "none" } }, SEEDS.map((_, slot) => /* @__PURE__ */ React.createElement(Slot, { key: slot, tree: grown[slot] })));
const Hint = ({ show, text }) => /* @__PURE__ */ React.createElement("div", { "aria-hidden": show ? "false" : "true", style: { position: "absolute", left: 0, right: 0, bottom: 14, display: "flex", justifyContent: "center", pointerEvents: "none", opacity: show ? 1 : 0, transform: show ? "translateY(0)" : "translateY(8px)", transition: "opacity 0.6s ease, transform 0.6s ease" } }, /* @__PURE__ */ React.createElement("div", { style: { display: "flex", alignItems: "center", gap: 8, padding: "8px 15px 8px 11px", borderRadius: 999, background: "rgba(24, 48, 60, 0.62)", color: "#fffdf4", fontSize: 14, fontWeight: 600 } }, /* @__PURE__ */ React.createElement("svg", { width: "18", height: "18", viewBox: "0 0 24 24", "aria-hidden": "true" }, /* @__PURE__ */ React.createElement("circle", { cx: "12", cy: "12", r: "4", fill: "#fffdf4" }), /* @__PURE__ */ React.createElement("circle", { cx: "12", cy: "12", r: "9", fill: "none", stroke: "rgba(255, 253, 244, 0.6)", "stroke-width": "2" })), text));
const EndCard = ({ reveal, title, detail, again, onAgain }) => /* @__PURE__ */ React.createElement("div", { style: { position: "absolute", inset: 0, display: "flex", alignItems: "flex-end", justifyContent: "center", padding: 16, opacity: reveal ? 1 : 0, transition: "opacity 0.9s ease" } }, /* @__PURE__ */ React.createElement("div", { style: { display: "flex", flexDirection: "column", alignItems: "center", gap: 6, padding: "16px 26px 18px", borderRadius: 22, background: PAPER, boxShadow: SHADE, transform: reveal ? "translateY(0)" : "translateY(16px)", transition: "transform 0.9s cubic-bezier(0.2, 0.9, 0.3, 1)" } }, /* @__PURE__ */ React.createElement("div", { style: { fontSize: 21, fontWeight: 800, color: INK } }, title), /* @__PURE__ */ React.createElement("div", { style: { fontSize: 13, color: "rgba(47, 74, 44, 0.72)", marginBottom: 8 } }, detail), /* @__PURE__ */ React.createElement(Button, { variant: "primary", onClick: onAgain }, again)));
function App() {
  const zh = lp.environment.locale.startsWith("zh");
  const [at, setAt] = useState({ x: START[0], z: START[1], face: 0, hop: 0 });
  const [goal, setGoal] = useState(null);
  const [grown, setGrown] = useState([]);
  const [tick, setTick] = useState(0);
  const [moved, setMoved] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [reveal, setReveal] = useState(false);
  const won = grown.length === SEEDS.length, stage = grown.length / SEEDS.length, gust = tick % 2 === 1;
  const live = useRef({}), started = useRef(null);
  live.current = { at, won };
  const walkTo = useMemo(() => (point) => {
    if (!point || live.current.won) return;
    started.current ?? (started.current = performance.now());
    setMoved(true);
    setGoal([Math.max(-REACH, Math.min(REACH, point[0])), Math.max(-REACH, Math.min(REACH, point[2]))]);
  }, []);
  useEffect(() => {
    const timer = setInterval(() => setTick((value) => value + 1), 1600);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    const onKey = (event) => {
      const step = KEYS[event.key];
      if (step) walkTo([live.current.at.x + step[0] * 2.5, 0, live.current.at.z + step[1] * 2.5]);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    if (!won) {
      setReveal(false);
      return void 0;
    }
    const timer = setTimeout(() => setReveal(true), 1600);
    return () => clearTimeout(timer);
  }, [won]);
  useFrame((delta, elapsed) => {
    if (!goal) return;
    const dx = goal[0] - at.x, dz = goal[1] - at.z, left = Math.hypot(dx, dz);
    if (left < 0.05) {
      setGoal(null);
      setAt({ ...at, hop: 0 });
      return;
    }
    const step = Math.min(left, SPEED * delta), x = at.x + dx / left * step, z = at.z + dz / left * step;
    let turn = Math.atan2(dx, dz) - at.face;
    turn -= Math.round(turn / (Math.PI * 2)) * Math.PI * 2;
    setAt({ x, z, face: at.face + turn * Math.min(1, delta * 10), hop: Math.abs(Math.sin(elapsed * 9)) * 0.16 });
    const found = SEEDS.findIndex((seed, i) => !grown.includes(i) && Math.hypot(seed[0] - x, seed[1] - z) < 1.2);
    if (found < 0) return;
    setGrown([...grown, found]);
    if (grown.length + 1 < SEEDS.length) {
      lp.report("seed_grown", { count: grown.length + 1 });
      return;
    }
    const taken = Math.round((performance.now() - (started.current ?? performance.now())) / 1e3);
    setSeconds(taken);
    lp.report("won", { seconds: taken });
  }, goal !== null && !won);
  const reset = () => {
    started.current = null;
    setGrown([]);
    setGoal(null);
    setAt({ x: START[0], z: START[1], face: 0, hop: 0 });
  };
  const land = useMemo(() => [
    // Pale grass at the waterline, deep grass towards the top; both deepen as the trees grow.
    /* @__PURE__ */ React.createElement(
      Surface3D,
      {
        key: "hill",
        values: HEIGHTS,
        xRange: [-HALF, HALF],
        zRange: [-HALF, HALF],
        colors: [blend("#e8e39c", "#d2e184", stage), blend("#78c24c", "#38a332", stage)],
        material: "toon",
        brush: 0.85,
        brushSize: 3.2,
        onClick: (event) => walkTo(event.point),
        onPointerMove: (event) => {
          if (event.buttons) walkTo(event.point);
        }
      }
    ),
    ...BUSHES.flatMap(([x, z, radius], k) => [
      /* @__PURE__ */ React.createElement(Sphere, { key: `b${k}`, radius, segments: 12, position: on(x, z, radius * 0.55), scale: [1.15, 0.85, 1], color: blend("#58b04e", "#3f9a48", stage), material: "toon", outline: 0.03, outlineColor: "#1f5f38" }),
      /* @__PURE__ */ React.createElement(Sphere, { key: `s${k}`, radius: radius * 0.68, segments: 10, position: on(x + radius * 0.8, z + 0.2, radius * 0.4), color: blend("#7cc65c", "#5db552", stage), material: "toon", outline: 0.03, outlineColor: "#1f5f38" })
    ])
  ], [stage]);
  const blades = [blend("#8fc558", "#3fa043", stage), blend("#74b84c", "#2f8f45", stage), blend("#a9d468", "#62bb4c", stage)];
  const meadow = useMemo(() => TUFTS.map((tuft, k) => /* @__PURE__ */ React.createElement(Group3D, { key: k, position: tuft.at, rotation: [0, 0, gust ? -tuft.gust : -0.04], transition: tuft.pace, easing: "ease" }, tuft.blades.map((blade, i) => /* @__PURE__ */ React.createElement(Cone, { key: i, radius: 0.055, height: blade.height, segments: 4, position: blade.at, rotation: blade.lean, color: blades[blade.tone], material: "toon" })))), [stage, gust]);
  const scenery = useMemo(() => [
    // Warm sun, cool shade: the sky fills shadows with blue the way painted backgrounds do.
    /* @__PURE__ */ React.createElement(HemisphereLight, { key: "sky", color: "#fff7e8", groundColor: "#7f98e0", intensity: 1.5 }),
    /* @__PURE__ */ React.createElement(DirectionalLight, { key: "sun", color: "#ffe9c2", intensity: 2.2, position: [-6, 10, 6] }),
    /* @__PURE__ */ React.createElement(Ocean3D, { key: "sea", drawn: true, wind: 4, color: "#1479c9", opacity: 0.84 }),
    /* @__PURE__ */ React.createElement(Surface3D, { key: "surf", values: SURF, xRange: [-HALF, HALF], zRange: [-HALF, HALF], colors: ["#ffffff", "#ffffff"], material: "basic" }),
    // Past the reach of the waves the sea goes on as a still sheet of the horizon's colour.
    /* @__PURE__ */ React.createElement(Plane, { key: "deep", size: [3e3, 3e3], rotation: FLAT, position: [0, -0.5, 0], color: SKY.horizon, material: "basic" }),
    ...ISLES.map(([x, z, size, land2, wood, trees], k) => /* @__PURE__ */ React.createElement(Isle, { key: `h${k}`, at: [x, z], size, land: land2, wood, trees })),
    ...ROCKS.map(([x, z, radius], k) => /* @__PURE__ */ React.createElement(Mesh, { key: `r${k}`, geometry: "icosahedron", args: [radius, 0], position: on(x, z, radius * 0.3), scale: [1, 0.7, 1.2], color: "#c2bcae", material: "toon" })),
    ...DAISIES.map((daisy, k) => /* @__PURE__ */ React.createElement(Sphere, { key: `y${k}`, radius: daisy.size, segments: 6, position: daisy.at, color: daisy.color, material: "basic" })),
    /* @__PURE__ */ React.createElement(Flock3D, { key: "birds", count: 9, state: "fly", center: [2, 10.5, -22], spread: [8, 2, 5], colors: ["#5b6b86", "#73829c"], birdSize: 1.4 })
  ], []);
  const seeds = useMemo(() => /* @__PURE__ */ React.createElement(Group3D, { position: [0, gust ? 0.24 : 0, 0], transition: 1.6, easing: "ease" }, SEEDS.map(([x, z], k) => /* @__PURE__ */ React.createElement(Group3D, { key: k, position: on(x, z, 0.75), scale: grown.includes(k) ? NONE : FULL, transition: 0.35, easing: "ease-in" }, /* @__PURE__ */ React.createElement(Mesh, { geometry: "icosahedron", args: [0.2, 1], color: "#ffe58a", emissive: "#ffb703", material: "toon" }), /* @__PURE__ */ React.createElement(Sphere, { radius: 0.42, segments: 12, color: "#fff1b8", opacity: 0.28, material: "basic" })))), [gust, grown]);
  const garden = useMemo(() => [
    ...SEEDS.map((place, k) => /* @__PURE__ */ React.createElement(Tree, { key: `tree${k}`, at: place, grown: grown.includes(k), kind: k % 3, size: GROWTH[k], gust })),
    ...FLOWERS.map((flower, k) => /* @__PURE__ */ React.createElement(Sphere, { key: `f${k}`, radius: 0.15, segments: 8, position: flower.at, scale: grown.includes(flower.seed) ? FULL : NONE, visible: grown.includes(flower.seed), transition: flower.wait + 0.6, easing: "spring", color: flower.color, material: "toon" }))
  ], [grown, gust]);
  return /* @__PURE__ */ React.createElement("div", { style: { position: "relative" } }, /* @__PURE__ */ React.createElement(
    Scene3D,
    {
      height: 440,
      orbit: false,
      autoRotate: won ? 0.12 : 0,
      camera: won ? WIDE : CAMERA,
      bloom: 0.1,
      tone: "neutral",
      sky: SKY,
      fog: { near: 30, far: 300 },
      shadows: true,
      dof: 0.55,
      ink: 0.45,
      inkColor: "#22304a",
      label: zh ? "小芽走过海岛草坡，把种子变成树" : "A sprout walks an island hill and turns seeds into trees"
    },
    scenery,
    land,
    meadow,
    seeds,
    garden,
    /* @__PURE__ */ React.createElement(Sprout, { at, breath: gust }),
    /* @__PURE__ */ React.createElement(Group3D, { name: "view", position: on(at.x, at.z, VIEW) }),
    /* @__PURE__ */ React.createElement(Mesh, { geometry: "ring", args: [0.28, 0.4, 24], rotation: FLAT, position: goal ? on(goal[0], goal[1], 0.1) : [0, -5, 0], visible: !!goal && !won, color: "#ffffff", opacity: 0.8, material: "basic" })
  ), /* @__PURE__ */ React.createElement(Counter, { grown, label: zh ? `已长出 ${grown.length} / ${SEEDS.length} 棵树` : `${grown.length} of ${SEEDS.length} trees grown` }), /* @__PURE__ */ React.createElement(Hint, { show: !moved, text: zh ? "点草地，小芽就走过去" : "Tap the grass to walk" }), won && /* @__PURE__ */ React.createElement(EndCard, { reveal, title: zh ? "山坡开满了花" : "The hill is in bloom", detail: zh ? `用时 ${clock(seconds)}` : `Grown in ${clock(seconds)}`, again: zh ? "再玩一次" : "Play again", onAgain: reset }));
}

;globalThis.__lpMount(typeof App === "undefined" ? undefined : App);
