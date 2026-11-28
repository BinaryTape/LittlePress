/** Reveals existing top-level content groups without moving or replacing their DOM. */
export function createSurfaceMotion(root: HTMLElement) {
  const seen = new WeakSet<Element>();
  const active = new Set<HTMLElement>();
  const reduced = root.ownerDocument.defaultView!.matchMedia("(prefers-reduced-motion: reduce)");
  let first = true;
  function finish(node: HTMLElement) {
    node.classList.remove("lp-content-enter");
    node.style.removeProperty("--lp-enter-delay");
    active.delete(node);
  }
  const settle = () => { for (const node of active) finish(node); };
  const ended = (event: AnimationEvent) => {
    if (event.animationName === "lp-content-enter" && active.has(event.target as HTMLElement)) finish(event.target as HTMLElement);
  };
  root.addEventListener("animationend", ended);
  root.addEventListener("focusin", settle);
  reduced.addEventListener("change", settle);
  return {
    update(enabled: boolean) {
      const content = root.firstElementChild;
      // Reports already compile each H2 section to a child stack. Keep its heading,
      // paragraphs and charts together; do not animate descendants independently.
      const groups = content?.matches(".lp-stack:not([data-axis='horizontal']), .lp-grid")
        ? [...content.children] : content ? [content] : [];
      const added = groups.filter((node): node is HTMLElement => node instanceof HTMLElement && !seen.has(node));
      added.forEach((node, index) => {
        seen.add(node);
        if (!enabled || reduced.matches || root.dataset.reducedMotion === "true") return;
        node.style.setProperty("--lp-enter-delay", `${(first ? 160 : 0) + Math.min(index, 4) * 80}ms`);
        node.classList.add("lp-content-enter");
        active.add(node);
      });
      first = false;
    },
    dispose() {
      settle();
      root.removeEventListener("animationend", ended);
      root.removeEventListener("focusin", settle);
      reduced.removeEventListener("change", settle);
    },
  };
}
