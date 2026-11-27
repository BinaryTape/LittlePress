const GLASS = ["#86b8ff", "#ff2a3f", "#2a5cff", "#1fd16b", "#ff9a1a", "#9b3dff"];
const mix = (a, b, t) => "#" + [0, 2, 4].map((i) => Math.round(parseInt(a.slice(1 + i, 3 + i), 16) * (1 - t) + parseInt(b.slice(1 + i, 3 + i), 16) * t).toString(16).padStart(2, "0")).join("");
function App() {
  const zh = lp.environment.locale.startsWith("zh");
  const [hour, setHour] = useState(12);
  const [step, setStep] = useState(0);
  const day = Math.max(0, Math.sin((hour - 6) / 12 * Math.PI));
  const z = 21 - step * 12;
  return /* @__PURE__ */ React.createElement(Column, { gap: 10 }, /* @__PURE__ */ React.createElement(Text, { variant: "heading" }, zh ? "光之长廊" : "Nave of light"), /* @__PURE__ */ React.createElement(
    Scene3D,
    {
      height: 420,
      sky: { top: mix("#05020c", "#14204a", day), horizon: mix("#1a0814", "#b8603a", day), sun: day * 0.25 },
      bloom: 0.55,
      mirror: true,
      camera: { position: [0, 2.4, z], target: [0, 5.6, z - 30], fov: 60, transition: 3 },
      label: zh ? "彩色玻璃长廊" : "A nave of stained glass"
    },
    /* @__PURE__ */ React.createElement(Points3D, { layout: "arcade", count: 7e4, colors: GLASS, motion: "glimmer" }),
    /* @__PURE__ */ React.createElement(Ocean3D, { wind: 0, opacity: 0.35 }),
    [-1, 1].flatMap((side) => [0, 1, 2, 3, 4].map((k) => /* @__PURE__ */ React.createElement(Shaft3D, { key: `${side}${k}`, from: [side * 3.9, 3.6, -20 + k * 9 + side], to: [-side * (1 + day), 0, -23 + k * 9 + side - day * 2], radius: 1.3, color: GLASS[1 + (k + (side > 0 ? 2 : 0)) % 5], intensity: 0.15 + day * 0.45 }))),
    /* @__PURE__ */ React.createElement(Shaft3D, { from: [0, 6.6, -25], to: [0, 0, -8], radius: [2.2, 4.5], color: "#ffd9a8", intensity: 0.2 + day * 0.4 })
  ), /* @__PURE__ */ React.createElement(Slider, { label: zh ? "时刻" : "Hour", min: 5, max: 21, step: 0.25, value: hour, onChange: setHour, format: (value) => `${Math.floor(value)}:${String(Math.round(value % 1 * 60)).padStart(2, "0")}` }), /* @__PURE__ */ React.createElement(Row, { gap: 8 }, /* @__PURE__ */ React.createElement(Button, { onClick: () => setStep((value) => Math.max(0, value - 1)), disabled: step === 0 }, zh ? "后退" : "Back"), /* @__PURE__ */ React.createElement(Button, { variant: "primary", onClick: () => setStep((value) => Math.min(3, value + 1)), disabled: step === 3 }, zh ? "向前走" : "Walk on")));
}

;globalThis.__lpMount(typeof App === "undefined" ? undefined : App);
