import { visitorKeys, type Node } from "oxc-parser";

export type AnyNode = Node & { start: number; end: number; [key: string]: unknown };

/** The nodes directly inside `node`, in source order. */
export function childrenOf(node: AnyNode): AnyNode[] {
  const children: AnyNode[] = [];
  for (const key of (visitorKeys as Record<string, readonly string[]>)[node.type] ?? []) {
    const value = node[key];
    for (const item of Array.isArray(value) ? value : [value]) if (item && typeof item === "object" && typeof (item as AnyNode).type === "string") children.push(item as AnyNode);
  }
  return children;
}

/** Visits every node in source order. Iterative: a deeply nested program must not overflow the stack. */
export function walk(root: unknown, visit: (node: AnyNode, parent: AnyNode | null) => void): void {
  const pending: [unknown, AnyNode | null][] = [[root, null]];
  while (pending.length) {
    const [node, parent] = pending.pop()!;
    if (!node || typeof node !== "object") continue;
    if (Array.isArray(node)) { for (let index = node.length - 1; index >= 0; index--) pending.push([node[index], parent]); continue; }
    const current = node as AnyNode;
    if (typeof current.type !== "string") continue;
    visit(current, parent);
    const children = childrenOf(current);
    for (let index = children.length - 1; index >= 0; index--) pending.push([children[index], current]);
  }
}
