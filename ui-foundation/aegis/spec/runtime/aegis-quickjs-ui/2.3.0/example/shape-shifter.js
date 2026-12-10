const HELIX = Array.from({ length: 1600 }, (_, i) => {
  const t = i / 1600 * Math.PI * 8, strand = i % 2 ? Math.PI : 0;
  return [Math.cos(t + strand) * 4, (i / 1600 - 0.5) * 22, Math.sin(t + strand) * 4];
});
const HEART = Array.from({ length: 1800 }, (_, i) => {
  const t = i / 1800 * Math.PI * 2, layer = i % 9 / 9 - 0.5;
  return [16 * Math.sin(t) ** 3 * 0.45, (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) * 0.45, layer * 3];
});
const SHAPES = {
  sphere: { layout: "sphere", extent: 16, colors: ["#9cc2ff", "#ffffff", "#ffb36b"] },
  cube: { layout: "box", extent: 14, colors: ["#9cc2ff", "#ffd27a"] },
  galaxy: { layout: "spiral", extent: [40, 2, 40], motion: "spin", colors: ["#ffc27a", "#8db4ff", "#ff5c9a"] },
  sea: { layout: "plane", extent: [30, 0, 30], motion: "wave", colors: ["#1b6e8a", "#3aa6c9"] },
  helix: { layout: "scatter", positions: HELIX, motion: "glimmer", colors: ["#3ce0cc", "#ff6b8a"] },
  heart: { layout: "scatter", positions: HEART, motion: "glimmer", colors: ["#ff4d6d", "#ff8fa3", "#ffd6e0"] }
};
function App() {
  const zh = lp.environment.locale.startsWith("zh");
  const [shape, setShape] = useState("sphere");
  const [pulse, setPulse] = useState(0);
  const names = { sphere: zh ? "球" : "Sphere", cube: zh ? "立方" : "Cube", galaxy: zh ? "星系" : "Galaxy", sea: zh ? "海" : "Sea", helix: "DNA", heart: zh ? "心" : "Heart" };
  const s = SHAPES[shape];
  return /* @__PURE__ */ React.createElement(Column, { gap: 10 }, /* @__PURE__ */ React.createElement(Text, { variant: "heading" }, zh ? "变形雕塑" : "Shape shifter"), /* @__PURE__ */ React.createElement(Tabs, { tabs: Object.keys(SHAPES).map((key) => ({ value: key, label: names[key] })), value: shape, onChange: (value) => {
    setShape(value);
    setPulse((p) => p + 1);
    lp.report("shape", { shape: value });
  } }), /* @__PURE__ */ React.createElement(
    Scene3D,
    {
      height: 380,
      sky: { top: "#04050d", horizon: "#14102a", stars: 0.6 },
      bloom: 1,
      pulse,
      autoRotate: 0.15,
      camera: { position: [0, 6, 34], target: [0, 0, 0], fov: 50 },
      label: zh ? "由点组成的变形雕塑" : "A sculpture of points that changes shape"
    },
    /* @__PURE__ */ React.createElement(Points3D, { count: 8e4, interactive: true, transition: 2.4, wind: 10, speed: 0.4, motion: s.motion ?? "none", layout: s.layout, extent: s.extent, positions: s.positions, colors: s.colors })
  ));
}

;globalThis.__lpMount(typeof App === "undefined" ? undefined : App);
