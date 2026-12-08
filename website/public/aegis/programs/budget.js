const COLORS = ["#2f6fde", "#e8590c", "#2b8a3e", "#ae3ec9"];
function App() {
  const zh = lp.environment.locale.startsWith("zh");
  const inputs = useHostState();
  const total = Number(inputs.total) || 0;
  const names = zh ? ["房租", "餐饮", "交通", "储蓄"] : ["Rent", "Food", "Transport", "Savings"];
  const [shares, setShares] = useState(() => Array.isArray(inputs.allocation) && inputs.allocation.length === 4 ? inputs.allocation : [40, 25, 10, 25]);
  const [saved, setSaved] = useState("");
  const sum = shares.reduce((a, b) => a + b, 0) || 1;
  const amounts = shares.map((share) => Math.round(share / sum * total));
  const change = (index, value) => {
    setShares(shares.map((share, at) => at === index ? value : share));
    setSaved("");
  };
  const save = async () => {
    try {
      await lp.setOutput("allocation", shares);
      setSaved(zh ? "已保存" : "Saved");
      lp.report("allocation_saved", { shares });
    } catch (error) {
      setSaved(zh ? `保存失败：${error.code}` : `Not saved: ${error.code}`);
    }
  };
  const book = async () => {
    const outcome = await lp.invoke("budget.apply", { amounts });
    setSaved(outcome.status === "succeeded" ? zh ? "预算已生效" : "Budget applied" : zh ? "已取消" : "Cancelled");
  };
  return /* @__PURE__ */ React.createElement(Column, { gap: 12 }, /* @__PURE__ */ React.createElement(Row, { justify: "between" }, /* @__PURE__ */ React.createElement(Text, { variant: "title" }, zh ? "月预算" : "Monthly budget"), /* @__PURE__ */ React.createElement(Stat, { label: zh ? "总额" : "Total", value: total.toLocaleString() })), /* @__PURE__ */ React.createElement(Row, { align: "start", gap: 16, wrap: true }, /* @__PURE__ */ React.createElement(PieChart, { donut: true, width: 200, height: 200, data: names.map((label, index) => ({ label, value: shares[index], color: COLORS[index] })) }), /* @__PURE__ */ React.createElement(Column, { gap: 8, grow: true, style: { minWidth: 200 } }, names.map((label, index) => /* @__PURE__ */ React.createElement(Slider, { key: label, label, min: 0, max: 100, value: shares[index], onChange: (value) => change(index, value), format: () => amounts[index].toLocaleString() })))), /* @__PURE__ */ React.createElement(Row, null, /* @__PURE__ */ React.createElement(Button, { variant: "primary", onClick: save }, zh ? "保存分配" : "Save split"), /* @__PURE__ */ React.createElement(Button, { onClick: book }, zh ? "应用到账户" : "Apply to account"), /* @__PURE__ */ React.createElement(Text, { variant: "caption" }, saved)));
}

;globalThis.__lpMount(typeof App === "undefined" ? undefined : App);
