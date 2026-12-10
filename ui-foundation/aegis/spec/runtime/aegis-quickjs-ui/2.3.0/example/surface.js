function heights(frequency, size) {
  return Array.from({ length: size }, (_, row) => Array.from({ length: size }, (_2, col) => {
    const x = -3 + 6 * col / (size - 1), y = -3 + 6 * row / (size - 1);
    return Math.sin(frequency * x) * Math.cos(frequency * y);
  }));
}
const HYDROGEN = [[0.76, -0.47, 0], [-0.76, -0.47, 0]];
function App() {
  const zh = lp.environment.locale.startsWith("zh");
  const [view, setView] = useState("surface");
  const [frequency, setFrequency] = useState(1);
  const values = useMemo(() => heights(frequency, 41), [frequency]);
  return /* @__PURE__ */ React.createElement(Column, { gap: 10 }, /* @__PURE__ */ React.createElement(Tabs, { tabs: [{ value: "surface", label: zh ? "函数曲面" : "Surface" }, { value: "water", label: zh ? "水分子" : "Water molecule" }], value: view, onChange: setView }), view === "surface" ? /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement(Scene3D, { height: 300, camera: { position: [5.5, 4.5, 6.5], target: [0, 0, 0] }, label: "z = sin(ax)·cos(ay)" }, /* @__PURE__ */ React.createElement(Surface3D, { values, xRange: [-3, 3], zRange: [-3, 3], colors: ["#2f6fde", "#ffb020"] }), /* @__PURE__ */ React.createElement(Grid3D, { size: 6, divisions: 6, position: [0, -1.2, 0] }), /* @__PURE__ */ React.createElement(Axes3D, { size: 3.6, labels: ["x", "z", "y"] })), /* @__PURE__ */ React.createElement(Slider, { label: zh ? "频率 a" : "Frequency a", min: 0.3, max: 3, step: 0.1, value: frequency, onChange: setFrequency, format: (value) => value.toFixed(1) }), /* @__PURE__ */ React.createElement(Text, { variant: "mono", align: "center" }, "z = sin(", frequency.toFixed(1), "x) · cos(", frequency.toFixed(1), "y)")) : /* @__PURE__ */ React.createElement(Scene3D, { height: 300, camera: { position: [0, 0.4, 4], target: [0, -0.15, 0], fov: 40 }, autoRotate: 0.4, label: zh ? "水分子的球棍模型" : "Ball-and-stick model of water" }, /* @__PURE__ */ React.createElement(Sphere, { radius: 0.42, color: "#e03131", roughness: 0.35 }), /* @__PURE__ */ React.createElement(Label3D, { position: [0, 0.62, 0], text: "O", color: "#e03131" }), HYDROGEN.map((position, index) => /* @__PURE__ */ React.createElement(Group3D, { key: index }, /* @__PURE__ */ React.createElement(Line3D, { points: [[0, 0, 0], position], color: "#8892a0" }), /* @__PURE__ */ React.createElement(Sphere, { radius: 0.27, position, color: "#f1f3f5", roughness: 0.35 }), /* @__PURE__ */ React.createElement(Label3D, { position: [position[0] * 1.45, position[1] * 1.45, 0], text: "H" }))), /* @__PURE__ */ React.createElement(Line3D, { points: [HYDROGEN[0].map((v) => v * 0.45), [0, -0.38, 0], HYDROGEN[1].map((v) => v * 0.45)], color: "#f08c00", dashed: true }), /* @__PURE__ */ React.createElement(Label3D, { position: [0, -0.72, 0], text: "104.5°", color: "#f08c00", size: 12 })));
}

;globalThis.__lpMount(typeof App === "undefined" ? undefined : App);
