/** Data for the fixed, repository-owned graph program; never executable content. */
export type RelationshipGraphData = {
  nodes: readonly { id: string; label: string }[];
  edges: readonly { from: string; to: string }[];
};

export type GraphValidation = { graph: RelationshipGraphData; error?: never } | { graph?: never; error: string };

/** Check before creating a frame, and copy only fields used by the graph. */
export function validateGraph(value: unknown): GraphValidation {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { error: "graph" };
  const input = value as Record<string, unknown>;
  if (!Array.isArray(input.nodes) || input.nodes.length < 1 || input.nodes.length > 24) return { error: "nodes" };
  if (!Array.isArray(input.edges) || input.edges.length > 64) return { error: "edges" };
  const ids = new Set<string>();
  const nodes: { id: string; label: string }[] = [];
  for (const item of input.nodes) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return { error: "nodes" };
    if (typeof item.id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(item.id) || ids.has(item.id)) return { error: "node.id" };
    if (typeof item.label !== "string" || !item.label.trim() || item.label.length > 160) return { error: "node.label" };
    ids.add(item.id);
    nodes.push({ id: item.id, label: item.label });
  }
  const pairs = new Set<string>();
  const edges: { from: string; to: string }[] = [];
  for (const item of input.edges) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return { error: "edges" };
    if (typeof item.from !== "string" || typeof item.to !== "string" || !ids.has(item.from) || !ids.has(item.to) || item.from === item.to) return { error: "edge.reference" };
    const pair = JSON.stringify([item.from, item.to]);
    if (pairs.has(pair)) return { error: "edge.duplicate" };
    pairs.add(pair);
    edges.push({ from: item.from, to: item.to });
  }
  return { graph: { nodes, edges } };
}
