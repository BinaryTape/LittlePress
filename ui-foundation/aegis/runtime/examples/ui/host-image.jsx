function App() {
  const [selected, setSelected] = useState("coffee");
  const items = [
    { key: "coffee", label: "Coffee", alt: "Morning coffee cup on a wooden table" },
    { key: "garden", label: "Garden", alt: "Moss garden path in Kyoto" },
  ];
  const current = items.find((item) => item.key === selected) ?? items[0];
  return (
    <Card title="Host-authorized images">
      <Row>
        {items.map((item) => (
          <Button
            key={item.key}
            variant={selected === item.key ? "primary" : "secondary"}
            onClick={() => setSelected(item.key)}
          >
            {item.label}
          </Button>
        ))}
      </Row>
      <HostImage
        imageKey={current.key}
        alt={current.alt}
        fit="cover"
        style={{ width: "100%", height: 180 }}
      />
      <Text variant="caption">{current.alt}</Text>
    </Card>
  );
}
