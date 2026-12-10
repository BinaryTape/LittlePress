const REGIONS = ["North", "East", "South", "West", "Central", "Coast"];
const REGIONS_ZH = ["北区", "东区", "南区", "西区", "中区", "沿海"];
const MONTHS = 8, CELL = 5, TALL = 26;
const DATA = {
  2024: REGIONS.map((_, r) => Array.from({ length: MONTHS }, (_2, m) => 40 + 30 * Math.sin(r + m * 0.6) + r * 6)),
  2025: REGIONS.map((_, r) => Array.from({ length: MONTHS }, (_2, m) => 60 + 35 * Math.sin(r * 1.3 + m * 0.5) + m * 7)),
  2026: REGIONS.map((_, r) => Array.from({ length: MONTHS }, (_2, m) => 90 + 40 * Math.cos(r * 0.7 - m * 0.4) + m * 9 - r * 4))
};
const TOP = Math.max(...Object.values(DATA).flat(2));
function App() {
  const zh = lp.environment.locale.startsWith("zh");
  const [year, setYear] = useState("2025");
  const [picked, setPicked] = useState(null);
  const values = DATA[year], tallest = Math.max(...values.flat()), height = tallest / TOP * TALL;
  const total = Math.round(values.flat().reduce((a, b) => a + b, 0));
  return /* @__PURE__ */ React.createElement(Column, { gap: 10 }, /* @__PURE__ */ React.createElement(Row, { justify: "between" }, /* @__PURE__ */ React.createElement(Text, { variant: "heading" }, zh ? "区域销售之城" : "Sales city"), /* @__PURE__ */ React.createElement(Stat, { label: zh ? "全年合计" : "Year total", value: total.toLocaleString() })), /* @__PURE__ */ React.createElement(Tabs, { tabs: Object.keys(DATA).map((key) => ({ value: key, label: key })), value: year, onChange: (value) => {
    setYear(value);
    lp.report("year_selected", { year: value });
  } }), /* @__PURE__ */ React.createElement(
    Scene3D,
    {
      height: 380,
      sky: { top: "#020309", horizon: "#141030", stars: 0.8 },
      bloom: 1,
      mirror: true,
      pulse: year,
      camera: { position: [34, 30, 44], target: [0, 6, 0], fov: 50, transition: 2 },
      autoRotate: 0.05,
      label: zh ? "每根柱子是一个区域一个月的销售额" : "Each tower is one region in one month"
    },
    /* @__PURE__ */ React.createElement(Points3D, { layout: "bars", count: 6e4, values, extent: [MONTHS * CELL, height, REGIONS.length * CELL], colors: ["#ffb45c", "#b8cfff", "#3ce0cc"], transition: 2.2 }),
    values.flatMap((row, r) => row.map((value, m) => {
      const h = value / tallest * height;
      return /* @__PURE__ */ React.createElement(
        Box,
        {
          key: `${r}-${m}`,
          size: [CELL * 0.6, h, CELL * 0.6],
          color: picked === `${r}-${m}` ? "#4c6ef5" : "#2b3754",
          emissive: "#0b1020",
          roughness: 0.45,
          metalness: 0.4,
          transition: 1.6,
          position: [(m + 0.5) * CELL - MONTHS * CELL / 2, h / 2, (r + 0.5) * CELL - REGIONS.length * CELL / 2],
          onClick: () => setPicked(`${r}-${m}`)
        }
      );
    })),
    /* @__PURE__ */ React.createElement(Ocean3D, { wind: 1.2, opacity: 0.5 })
  ), /* @__PURE__ */ React.createElement(Text, { color: "muted" }, picked ? `${zh ? REGIONS_ZH[+picked.split("-")[0]] : REGIONS[+picked.split("-")[0]]} · ${zh ? "第" : "Month "}${+picked.split("-")[1] + 1}${zh ? "月" : ""}: ${Math.round(values[+picked.split("-")[0]][+picked.split("-")[1]])}` : zh ? "点一栋楼查看数值" : "Tap a tower to see its value"));
}

;globalThis.__lpMount(typeof App === "undefined" ? undefined : App);
