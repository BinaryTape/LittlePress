function scene({ values, onValues, send }) {
  const stage = createStage({ mood: "night", floor: "grid", lens: 45 });
  const steel = material("metal", { color: "#8d99a6" }), blue = material("paint", { color: "#1f5fa8" }), dark = material("metal", { color: "#3a434d" });
  const plant = new THREE.Group(), wheels = [];
  const pumps = [-2, 0, 2].map((x, i) => {
    const pump = new THREE.Group();
    pump.position.set(x, 0.3, 0.8);
    plant.add(pump);
    part(pump, shape.box(1.5, 0.16, 0.7, 0.03), dark, [0, 0.08, 0]);
    part(pump, shape.lathe([[0.08, -0.2], [0.34, -0.17], [0.38, 0], [0.34, 0.17], [0.08, 0.2]]), blue, [-0.4, 0.55, 0], [0, 0, Math.PI / 2]);
    part(pump, shape.cylinder(0.24, 0.8, { bevel: 0.03 }), blue, [0.35, 0.55, 0], [0, 0, Math.PI / 2]);
    for (let k = 0; k < 10; k++) part(pump, shape.box(0.74, 0.02, 0.54), steel, [0.35, 0.55, 0], [k * 0.314, 0, 0]);
    for (const [bx, bz] of [[-0.62, 0.28], [-0.62, -0.28], [0.62, 0.28], [0.62, -0.28]]) part(pump, shape.cylinder(0.03, 0.05), steel, [bx, 0.18, bz]);
    wheels.push(part(pump, shape.box(0.05, 0.3, 0.08), steel, [-0.1, 0.55, 0]));
    part(pump, shape.cylinder(0.08, 0.9), steel, [-0.4, 1.1, 0]);
    part(pump, shape.cylinder(0.14, 0.04), dark, [-0.4, 1.5, 0]);
    stage.onTap(pump, () => send("pick", i));
    return pump;
  });
  trim(part(plant, shape.box(6.4, 0.3, 3.8, 0.06), material("polished", { color: "#1a222d" }), [0, 0.15, 0]));
  part(plant, shape.cylinder(0.7, 2.4, { bevel: 0.12 }), steel, [0, 1.5, -1.1]);
  for (const y of [0.8, 1.5, 2.2]) part(plant, shape.cylinder(0.73, 0.05), dark, [0, y, -1.1]);
  for (let k = 0; k < 7; k++) part(plant, shape.box(0.34, 0.03, 0.03), steel, [0, 0.55 + k * 0.3, -0.34]);
  for (const x of [-0.17, 0.17]) part(plant, shape.box(0.03, 2.3, 0.03), steel, [x, 1.5, -0.34]);
  const cabinet = part(plant, shape.box(0.6, 1.3, 0.4, 0.03), dark, [2.6, 0.95, -1.2]);
  part(cabinet, shape.box(0.36, 0.22, 0.02), material("glow", { color: "#35c4ff" }), [0, 0.32, 0.21]);
  const flows = pumps.map(({ position: { x } }) => createFlow([[x - 0.4, 1.8, 0.8], [x - 0.4, 2.45, 0.8], [x - 0.4, 2.45, -1.1], [0, 2.45, -1.1]], { radius: 0.06, pipe: true }));
  const names = pumps.map((pump, i) => stage.label(pump, `P-10${i + 1}`, { value: "0 Hz" }));
  const lamp = createLight("#ffcf94", { reach: 5 });
  lamp.position.set(-2.6, 3, 1.6);
  stage.add(plant, lamp, ...flows);
  onValues(({ units, picked, open, fault }) => {
    units.forEach((unit, i) => {
      flows[i].speed = unit.hz / 25;
      flows[i].amount = unit.hz > 1 ? 1 : 0.12;
      names[i].value = unit.fault ? fault : `${unit.hz.toFixed(0)} Hz`;
      names[i].accent = unit.fault ? "#ff5c61" : unit.hz > 1 ? "#3ddc97" : "#93a6bb";
    });
    stage.select(picked == null ? null : pumps[picked]);
    stage.explode(pumps[0], open ? 1 : 0);
  });
  stage.tick((delta) => wheels.forEach((wheel, i) => {
    wheel.rotation.x += delta * values.units[i].hz * 0.6;
  }));
  stage.onTap(null, () => send("pick", null));
  stage.frame(plant, { from: [0.7, 0.45, 1] });
  stage.start();
}
const TAKES_OVER = 3;
function App() {
  const zh = lp.environment.locale.startsWith("zh"), t = (en, cn) => zh ? cn : en;
  const [hz, setHz] = useState(40), [picked, setPicked] = useState(null), [open, setOpen] = useState(false);
  const [trend, setTrend] = useState([]), [events, setEvents] = useState([]);
  const [plant, setPlant] = useState({ time: 0, tripped: null, units: [{ hz: 40 }, { hz: 40 }, { hz: 0 }] });
  const goal = useRef(40);
  goal.current = hz;
  useEffect(() => {
    const timer = setInterval(() => setPlant((now) => {
      const since2 = now.tripped == null ? -1 : now.time - now.tripped;
      const to = [since2 >= 0 ? 0 : goal.current, goal.current, since2 > TAKES_OVER ? goal.current : 0];
      const units = now.units.map((unit2, i) => ({ fault: i === 0 && since2 >= 0, hz: Math.max(0, unit2.hz + (to[i] - unit2.hz) * 0.15 + (to[i] ? (Math.random() - 0.5) * 0.6 : 0)) }));
      return { ...now, time: now.time + 0.25, units };
    }), 250);
    return () => clearInterval(timer);
  }, []);
  const total = plant.units.reduce((sum, unit2) => sum + unit2.hz * 6, 0);
  const since = plant.tripped == null ? -1 : plant.time - plant.tripped, down = since >= 0, backup = since > TAKES_OVER;
  useEffect(() => {
    setTrend((list) => [...list.slice(-80), total]);
  }, [plant.time]);
  useEffect(() => {
    if (!down) return;
    const text = backup ? t("P-103 took over", "P-103 已接替运行") : t("P-101 tripped, flow is falling", "P-101 跳闸，流量下降");
    setEvents((list) => [{ time: (/* @__PURE__ */ new Date()).toTimeString().slice(0, 8), text, tone: backup ? "positive" : "danger" }, ...list].slice(0, 6));
  }, [plant.tripped, backup]);
  const unit = picked == null ? null : plant.units[picked];
  return /* @__PURE__ */ React.createElement(
    SceneBoard,
    {
      title: t("Pump station", "取水泵站"),
      subtitle: t("River intake, line 1", "河道取水 1 号线"),
      clock: true,
      alert: down && !backup ? "danger" : backup ? "warning" : null,
      top: /* @__PURE__ */ React.createElement(Badge, { tone: !down ? "positive" : backup ? "warning" : "danger" }, !down ? t("Normal", "运行正常") : backup ? t("On standby pump", "备用泵运行") : t("P-101 tripped", "P-101 跳闸")),
      figures: [
        { label: t("Flow", "流量"), value: total.toFixed(0), unit: "m³/h" },
        { label: t("Pressure", "压力"), value: (total / 150).toFixed(2), unit: "bar", tone: total < 330 ? "danger" : "positive" },
        { label: t("Power", "功率"), value: (total * 0.19).toFixed(0), unit: "kW" },
        { label: t("Running", "运行台数"), value: `${plant.units.filter((one) => one.hz > 5).length} / 3` }
      ],
      scene: /* @__PURE__ */ React.createElement(ThreeScene, { draw: scene, label: t("Three pumps feeding a tank", "三台水泵向水箱供水"), values: { units: plant.units, picked, open, fault: t("TRIPPED", "跳闸") }, onEvent: (name, data) => {
        if (name === "pick") setPicked(data);
      } }),
      left: /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement(Card, { title: t("Flow", "流量") }, /* @__PURE__ */ React.createElement(Row, null, /* @__PURE__ */ React.createElement(Gauge, { value: total, max: 600, unit: "m³/h", tone: "positive" }), /* @__PURE__ */ React.createElement(Gauge, { value: hz, max: 50, unit: "Hz" })), /* @__PURE__ */ React.createElement(Sparkline, { data: trend })), /* @__PURE__ */ React.createElement(Card, { title: t("Events", "事件") }, /* @__PURE__ */ React.createElement(EventList, { items: events, empty: t("Nothing to report", "暂无事件") }))),
      right: unit && /* @__PURE__ */ React.createElement(Card, { title: `P-10${picked + 1}` }, /* @__PURE__ */ React.createElement(Stat, { label: t("Speed", "转速"), value: unit.hz.toFixed(1), unit: "Hz" }), /* @__PURE__ */ React.createElement(Stat, { label: t("Flow", "流量"), value: (unit.hz * 6).toFixed(0), unit: "m³/h" })),
      bottom: /* @__PURE__ */ React.createElement(Card, null, /* @__PURE__ */ React.createElement(Slider, { label: t("Speed", "转速"), min: 10, max: 50, value: hz, onChange: setHz, unit: " Hz" }), /* @__PURE__ */ React.createElement(Button, { onClick: () => setOpen(!open) }, open ? t("Put together", "合拢") : t("Take P-101 apart", "拆解 P-101")), /* @__PURE__ */ React.createElement(Button, { variant: "danger", onClick: () => setPlant((now) => ({ ...now, tripped: now.tripped == null ? now.time : null })) }, down ? t("Repair P-101", "修复 P-101") : t("Trip P-101", "模拟 P-101 跳闸")))
    }
  );
}

;globalThis.__lpMount(typeof App === "undefined" ? undefined : App);
