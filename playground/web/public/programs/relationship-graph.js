// Hand-authored acceptance program. Device facts come only from the Host snapshot.
lp.onState(state => {
  const count = state.graph.nodes.length;
  const columns = Math.ceil(Math.sqrt(count));
  const positions = state.graph.nodes.map((node, index) => ({
    id: node.id,
    x: count === 3 ? (index === 0 ? 240 : index === 1 ? 120 : 360) : (index % columns) * 240 + 120,
    y: count === 3 ? (index === 0 ? 100 : 300) : Math.floor(index / columns) * 200 + 100,
  }));
  lp.graph.render(positions, state.state_revision);
});
lp.onSelect(event => lp.setOutput('selectedDeviceId', event.id, event.state_revision));
