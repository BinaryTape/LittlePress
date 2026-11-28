import type { RelationshipGraphData } from '../model.ts';
/** Trusted semantic graph view. Program output supplies positions, never labels or markup. */
export function mountGraph(graph: RelationshipGraphData, selected: string | null, locale: 'en' | 'zh', onSelect: (id: string) => void) {
  let zoom = 1;
  let panX = 0;
  let panY = 0;
  let width = 720;
  let height = 460;
  let layout = () => {};
  let reveal = (_id: string | null) => {};
  const viewport = document.getElementById("viewport")!;
  const stage = document.getElementById("stage")!;
  const toolbar = document.getElementById("toolbar")!;
  const scale = document.getElementById("scale")!;
  const hint = document.getElementById("hint")!;
  const nodeButtons = new Map<string, HTMLButtonElement>();
  let positions = new Map<string, { x: number; y: number }>();
  let basePositions = new Map<string, { x: number; y: number }>();
  const updateView = () => {
    stage.style.setProperty("--inverse-zoom", String(1 / Math.min(1, zoom)));
    layout();
    stage.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
    scale.textContent = `${Math.round(zoom * 100)}%`;
  };
  const reset = () => {
    zoom = Math.min(1, Math.max(0.5, (viewport.clientWidth - 24) / width));
    panX = (viewport.clientWidth - width * zoom) / 2;
    updateView();
    panY = Math.max(12, (viewport.clientHeight - height * zoom) / 2);
    updateView();
    reveal(selected);
  };
  const changeZoom = (factor: number) => {
    const next = Math.max(0.5, Math.min(2, zoom * factor));
    const ratio = next / zoom;
    panX = viewport.clientWidth / 2 - (viewport.clientWidth / 2 - panX) * ratio;
    panY = viewport.clientHeight / 2 - (viewport.clientHeight / 2 - panY) * ratio;
    zoom = next;
    updateView();
  };
  function render(locale: string) {
    if (!graph) return;
    const zh = locale === "zh";
    document.documentElement.lang = zh ? "zh-CN" : "en";
    toolbar.setAttribute("aria-label", zh ? "关系图操作" : "Graph controls");
    viewport.setAttribute("aria-label", zh ? "关系图视口，方向键平移" : "Graph viewport; arrow keys pan");
    hint.textContent = zh ? "拖动空白处平移，也可用方向键移动视图。" : "Drag the background or use arrow keys to pan.";
    toolbar.replaceChildren();
    for (const [label, action] of [
      [zh ? "放大" : "Zoom in", () => changeZoom(1.25)],
      [zh ? "缩小" : "Zoom out", () => changeZoom(0.8)],
      [zh ? "重置视图" : "Reset view", reset],
    ] as const) {
      const button = document.createElement("button");
      button.textContent = label;
      button.type = "button";
      button.onclick = action;
      toolbar.append(button);
    }
    stage.replaceChildren();
    nodeButtons.clear();
    const columns = Math.ceil(Math.sqrt(graph.nodes.length));
    width = Math.max(480, columns * 240);
    height = Math.max(400, Math.ceil(graph.nodes.length / columns) * 200);
    stage.style.width = `${width}px`;
    stage.style.height = `${height}px`;
    positions = new Map(graph.nodes.map((node, index) => [node.id,
      graph!.nodes.length === 3
        ? { x: index === 0 ? 240 : index === 1 ? 120 : 360, y: index === 0 ? 90 : 290 }
        : { x: (index % columns) * 240 + 120, y: Math.floor(index / columns) * 200 + 100 },
    ]));
    basePositions = new Map([...positions].map(([id, point]) => [id, { ...point }]));
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", String(width));
    svg.setAttribute("height", String(height));
    svg.setAttribute("aria-hidden", "true");
    const lines: { edge: RelationshipGraphData["edges"][number]; line: Element }[] = [];
    for (const edge of graph.edges) {
      const from = positions.get(edge.from)!;
      const to = positions.get(edge.to)!;
      const line = document.createElementNS(svg.namespaceURI, "line");
      line.setAttribute("x1", String(from.x));
      line.setAttribute("y1", String(from.y));
      line.setAttribute("x2", String(to.x));
      line.setAttribute("y2", String(to.y));
      svg.append(line);
      lines.push({ edge, line });
    }
    stage.append(svg);
    for (const node of graph.nodes) {
      const position = positions.get(node.id)!;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "node";
      button.textContent = node.label;
      button.style.left = `${position.x}px`;
      button.style.top = `${position.y}px`;
      button.setAttribute("aria-pressed", String(node.id === selected));
      button.onclick = () => onSelect(node.id);
      button.onfocus = () => reveal(node.id);
      nodeButtons.set(node.id, button);
      stage.append(button);
    }
    layout = () => {
      // Keep full labels apart after text zoom; a larger graph remains pannable.
      const rowHeight = Math.max(200, ...[...nodeButtons.values()].map(button => button.offsetHeight + 64));
      const rows = [...new Set([...basePositions.values()].map(point => point.y))].sort((a, b) => a - b);
      const gap = Math.min(200, ...rows.slice(1).map((y, index) => y - rows[index]));
      const rowScale = Math.max(1, rowHeight / Math.max(1, gap));
      height = Math.max(400, ...[...basePositions.values()].map(point => point.y * rowScale + rowHeight / 2));
      width = Math.max(480, ...[...basePositions.values()].map(point => point.x + 120));
      stage.style.width = String(width) + 'px';
      stage.style.height = String(height) + 'px';
      svg.setAttribute('width', String(width));
      svg.setAttribute('height', String(height));
      for (const [id, point] of basePositions) {
        const position = { x: point.x, y: point.y * rowScale };
        positions.set(id, position);
        const button = nodeButtons.get(id)!;
        button.style.left = String(position.x) + 'px';
        button.style.top = String(position.y) + 'px';
      }
      for (const { edge, line } of lines) {
        line.setAttribute('x1', String(positions.get(edge.from)!.x));
        line.setAttribute('y1', String(positions.get(edge.from)!.y));
        line.setAttribute('x2', String(positions.get(edge.to)!.x));
        line.setAttribute('y2', String(positions.get(edge.to)!.y));
      }
    };
    reveal = id => {
      const button = id === null ? undefined : nodeButtons.get(id);
      if (!button) return;
      const left = (button.offsetLeft - button.offsetWidth / 2) * zoom + panX;
      const top = (button.offsetTop - button.offsetHeight / 2) * zoom + panY;
      const nodeWidth = button.offsetWidth * zoom;
      const nodeHeight = button.offsetHeight * zoom;
      const rightEdge = viewport.clientWidth - 12;
      const bottomEdge = viewport.clientHeight - 12;
      if (nodeWidth > viewport.clientWidth - 24) panX += viewport.clientWidth / 2 - left - nodeWidth / 2;
      else if (left < 12) panX += 12 - left;
      else if (left + nodeWidth > rightEdge) panX -= left + nodeWidth - rightEdge;
      if (nodeHeight > viewport.clientHeight - 24 || top < 12) panY += 12 - top;
      else if (top + nodeHeight > bottomEdge) panY -= top + nodeHeight - bottomEdge;
      updateView();
    };
    reset();
  }
  let drag: { id: number; x: number; y: number; panX: number; panY: number } | null = null;
  viewport.addEventListener("pointerdown", event => {
    if (event.button !== 0 || (event.target as Element).closest("button")) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, panX, panY };
    viewport.setPointerCapture(event.pointerId);
  });
  viewport.addEventListener("pointermove", event => {
    if (!drag || event.pointerId !== drag.id) return;
    panX = Math.max(-width * zoom, Math.min(viewport.clientWidth, drag.panX + event.clientX - drag.x));
    panY = Math.max(-height * zoom, Math.min(viewport.clientHeight, drag.panY + event.clientY - drag.y));
    updateView();
  });
  const endDrag = () => { drag = null; };
  viewport.addEventListener("pointerup", endDrag);
  viewport.addEventListener("pointercancel", endDrag);
  viewport.addEventListener("lostpointercapture", endDrag);
  viewport.addEventListener("keydown", event => {
    if (event.target !== viewport || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    if (event.key === "ArrowLeft") panX += 32;
    if (event.key === "ArrowRight") panX -= 32;
    if (event.key === "ArrowUp") panY += 32;
    if (event.key === "ArrowDown") panY -= 32;
    updateView();
  });
  render(locale);
  const observer = new ResizeObserver(reset);
  observer.observe(viewport);
  let hasScene = false;
  return {
    scene(points: readonly { id: string; x: number; y: number }[]) {
      basePositions = new Map(points.map(point => [point.id, { x: point.x, y: point.y }]));
      if (!hasScene) { hasScene = true; reset(); } else updateView();
    },
    select(id: string | null) {
      const changed = selected !== id;
      selected = id;
      for (const [key, button] of nodeButtons) button.setAttribute('aria-pressed', String(key === id));
      if (changed) reveal(id);
    },
    dispose() { observer.disconnect(); },
  };
}
