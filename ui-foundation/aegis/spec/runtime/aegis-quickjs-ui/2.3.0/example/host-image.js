function App() {
  const [selected, setSelected] = useState("coffee");
  const items = [
    { key: "coffee", label: "Coffee", alt: "Morning coffee cup on a wooden table" },
    { key: "garden", label: "Garden", alt: "Moss garden path in Kyoto" }
  ];
  const current = items.find((item) => item.key === selected) ?? items[0];
  return /* @__PURE__ */ React.createElement(Card, { title: "Host-authorized images" }, /* @__PURE__ */ React.createElement(Row, null, items.map((item) => /* @__PURE__ */ React.createElement(
    Button,
    {
      key: item.key,
      variant: selected === item.key ? "primary" : "secondary",
      onClick: () => setSelected(item.key)
    },
    item.label
  ))), /* @__PURE__ */ React.createElement(
    HostImage,
    {
      imageKey: current.key,
      alt: current.alt,
      fit: "cover",
      style: { width: "100%", height: 180 }
    }
  ), /* @__PURE__ */ React.createElement(Text, { variant: "caption" }, current.alt));
}

;globalThis.__lpMount(typeof App === "undefined" ? undefined : App);
