export type PrintPartPolicy = "clamp" | "crop" | "protected" | "content";

export type PrintPartFitStatus =
  | "fit"
  | "declared-clamp"
  | "declared-crop"
  | "clipped"
  | "protected-hidden";

export type PrintPartFitReport = {
  part: string;
  policy: PrintPartPolicy;
  status: PrintPartFitStatus;
  offsetTopPx: number;
  requiredBottomPx: number;
  clientWidth: number;
  clientHeight: number;
  scrollWidth: number;
  scrollHeight: number;
};

export type PrintRect = {
  xPt: number;
  yPt: number;
  widthPt: number;
  heightPt: number;
};

export type PrintChildFitStatus =
  | "fit"
  | "declared-clamp"
  | "declared-crop"
  | "clipped"
  | "protected-hidden";

export type PrintChildFitReport = {
  componentId: string;
  component: string | null;
  mode: string | null;
  allocatedHeightPt: number;
  allocatedRectPt: PrintRect;
  clientWidth: number;
  clientHeight: number;
  scrollWidth: number;
  scrollHeight: number;
  measuredDemandWidthPx: number;
  measuredDemandHeightPx: number;
  measuredDemandRatio: number;
  status: PrintChildFitStatus;
  parts: PrintPartFitReport[];
};

export type SlotGeometryIssue = {
  kind: "allocation-overflow" | "child-out-of-bounds" | "child-overlap" | "slot-out-of-page";
  detail: string;
  componentIds: string[];
};

export type SlotFitStatus =
  | "fit"
  | "declared-clamp"
  | "declared-crop"
  | "clipped"
  | "protected-hidden"
  | "geometry-failure";

export type SlotFitReport = {
  slotId: string;
  slotRectPt: PrintRect;
  widthPt: number;
  heightPt: number;
  allocatedHeightPt: number;
  gapPt: number;
  measuredDemandRatio: number;
  measuredDemandHeightPx: number;
  status: SlotFitStatus;
  blocking: boolean;
  geometryIssues: SlotGeometryIssue[];
  children: PrintChildFitReport[];
};

export type PrintPageFitReport = {
  status: "fit" | "declared-clipping" | "failed";
  blocking: boolean;
  slotCount: number;
  failedSlotCount: number;
  slots: SlotFitReport[];
  geometryIssues: SlotGeometryIssue[];
};

export type SlotAllocationInput = {
  slotWidthPt?: number;
  slotHeightPt: number;
  gapPt: number;
  children: {
    componentId: string;
    heightPt: number;
    mode?: string | null;
    rect?: PrintRect;
  }[];
};

const TOLERANCE_PX = 1;

function finite(value: string | undefined | null, fallback = 0): number {
  const parsed = typeof value === "string" ? Number.parseFloat(value) : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function overflows(node: HTMLElement): boolean {
  return (
    node.scrollHeight > node.clientHeight + TOLERANCE_PX ||
    node.scrollWidth > node.clientWidth + TOLERANCE_PX
  );
}

/** Pure allocation check; the engine and DOM tests can exercise the same rule. */
export function validateSlotAllocation(input: SlotAllocationInput): SlotGeometryIssue[] {
  const fillChildren = input.children.filter((child) => child.mode === "fill");
  if (fillChildren.length > 0 && input.children.length > 1) {
    return [
      {
        kind: "allocation-overflow",
        detail: "fill child must be the slot's only child",
        componentIds: input.children.map((child) => child.componentId),
      },
    ];
  }
  const rectChildren = input.children.filter((child) => child.rect !== undefined);
  if (rectChildren.length === input.children.length && rectChildren.length > 0) {
    const issues: SlotGeometryIssue[] = [];
    for (const child of rectChildren) {
      const rect = child.rect!;
      if (
        rect.xPt < -TOLERANCE_PX ||
        rect.yPt < -TOLERANCE_PX ||
        (input.slotWidthPt !== undefined && rect.xPt + rect.widthPt > input.slotWidthPt + TOLERANCE_PX) ||
        rect.yPt + rect.heightPt > input.slotHeightPt + TOLERANCE_PX
      ) {
        issues.push({
          kind: "child-out-of-bounds",
          detail: "child rectangle exceeds its owning slot",
          componentIds: [child.componentId],
        });
      }
    }
    rectChildren.forEach((first, index) => {
      for (const second of rectChildren.slice(index + 1)) {
        const a = first.rect!;
        const b = second.rect!;
        const overlapWidth = Math.min(a.xPt + a.widthPt, b.xPt + b.widthPt) - Math.max(a.xPt, b.xPt);
        const overlapHeight = Math.min(a.yPt + a.heightPt, b.yPt + b.heightPt) - Math.max(a.yPt, b.yPt);
        if (overlapWidth > TOLERANCE_PX && overlapHeight > TOLERANCE_PX) {
          issues.push({
            kind: "child-overlap",
            detail: "non-overlay child rectangles overlap",
            componentIds: [first.componentId, second.componentId],
          });
        }
      }
    });
    return issues;
  }
  const allocated = input.children.reduce((total, child) => total + child.heightPt, 0);
  const gaps = Math.max(input.children.length - 1, 0) * input.gapPt;
  if (allocated + gaps <= input.slotHeightPt + TOLERANCE_PX) return [];
  return [
    {
      kind: "allocation-overflow",
      detail: `${allocated.toFixed(2)}pt children + ${gaps.toFixed(2)}pt gaps exceeds ${input.slotHeightPt.toFixed(2)}pt slot`,
      componentIds: input.children.map((child) => child.componentId),
    },
  ];
}

function readPolicy(node: HTMLElement): PrintPartPolicy {
  const value = node.dataset.printPolicy;
  return value === "clamp" || value === "crop" || value === "protected" ? value : "content";
}

function outsideOwner(node: HTMLElement, owner: HTMLElement): boolean {
  const part = node.getBoundingClientRect();
  const boundary = owner.getBoundingClientRect();
  return (
    part.left < boundary.left - TOLERANCE_PX ||
    part.top < boundary.top - TOLERANCE_PX ||
    part.right > boundary.right + TOLERANCE_PX ||
    part.bottom > boundary.bottom + TOLERANCE_PX
  );
}

function measurePart(node: HTMLElement, owner: HTMLElement): PrintPartFitReport {
  const policy = readPolicy(node);
  const clipped = overflows(node) || outsideOwner(node, owner);
  const partRect = node.getBoundingClientRect();
  const ownerRect = owner.getBoundingClientRect();
  const scaleY = owner.clientHeight > 0 && ownerRect.height > 0
    ? ownerRect.height / owner.clientHeight
    : 1;
  const offsetTopPx = (partRect.top - ownerRect.top) / scaleY;
  let status: PrintPartFitStatus = "fit";
  if (policy === "crop") status = "declared-crop";
  else if (clipped && policy === "protected") status = "protected-hidden";
  else if (clipped && policy === "clamp") status = "declared-clamp";
  else if (clipped) status = "clipped";
  return {
    part: node.dataset.printPart || "content",
    policy,
    status,
    offsetTopPx,
    requiredBottomPx: Math.max(offsetTopPx, 0) + Math.max(node.clientHeight, node.scrollHeight),
    clientWidth: node.clientWidth,
    clientHeight: node.clientHeight,
    scrollWidth: node.scrollWidth,
    scrollHeight: node.scrollHeight,
  };
}

function childStatus(parts: PrintPartFitReport[], childClipped: boolean): PrintChildFitStatus {
  if (parts.some((part) => part.status === "protected-hidden")) return "protected-hidden";
  if (parts.some((part) => part.status === "clipped")) return "clipped";
  if (childClipped) return "clipped";
  if (parts.some((part) => part.status === "declared-clamp")) return "declared-clamp";
  if (parts.some((part) => part.status === "declared-crop")) return "declared-crop";
  return "fit";
}

function contentDemand(node: HTMLElement): { width: number; height: number } {
  const ownerRect = node.getBoundingClientRect();
  const scaleX = node.clientWidth > 0 && ownerRect.width > 0 ? ownerRect.width / node.clientWidth : 1;
  const scaleY = node.clientHeight > 0 && ownerRect.height > 0 ? ownerRect.height / node.clientHeight : 1;
  let width = 0;
  let height = 0;
  for (const child of Array.from(node.children)) {
    if (!(child instanceof HTMLElement)) continue;
    const rect = child.getBoundingClientRect();
    const left = (rect.left - ownerRect.left) / scaleX;
    const top = (rect.top - ownerRect.top) / scaleY;
    width = Math.max(width, Math.max(left, 0) + Math.max(child.clientWidth, child.scrollWidth));
    height = Math.max(height, Math.max(top, 0) + Math.max(child.clientHeight, child.scrollHeight));
  }
  return { width, height };
}

function measureChild(node: HTMLElement): PrintChildFitReport {
  const parts = Array.from(node.querySelectorAll<HTMLElement>("[data-print-part]")).map((part) =>
    measurePart(part, node),
  );
  const allocatedHeightPt = finite(node.dataset.declaredHeight, node.clientHeight);
  const clipped = overflows(node);
  const nestedHiddenHeight = parts.reduce(
    (total, part) => total + (
      part.policy === "content" || part.policy === "protected"
        ? Math.max(part.scrollHeight - part.clientHeight, 0)
        : 0
    ),
    0,
  );
  const nestedHiddenWidth = parts.reduce(
    (maximum, part) => Math.max(
      maximum,
      part.policy === "content" || part.policy === "protected"
        ? Math.max(part.scrollWidth - part.clientWidth, 0)
        : 0,
    ),
    0,
  );
  const content = contentDemand(node);
  const demandHeight = content.height + nestedHiddenHeight;
  const demandWidth = content.width + nestedHiddenWidth;
  return {
    componentId: node.dataset.childId || "unknown",
    component: node.dataset.childComponent || null,
    mode: node.dataset.printMode || null,
    allocatedHeightPt,
    allocatedRectPt: {
      xPt: node.offsetLeft,
      yPt: node.offsetTop,
      widthPt: node.offsetWidth,
      heightPt: node.offsetHeight,
    },
    clientWidth: node.clientWidth,
    clientHeight: node.clientHeight,
    scrollWidth: node.scrollWidth,
    scrollHeight: node.scrollHeight,
    measuredDemandWidthPx: demandWidth,
    measuredDemandHeightPx: demandHeight,
    measuredDemandRatio: allocatedHeightPt > 0 ? demandHeight / allocatedHeightPt : 0,
    status: childStatus(parts, clipped),
    parts,
  };
}

function rectIssue(first: HTMLElement, second: HTMLElement): SlotGeometryIssue | null {
  const a = first.getBoundingClientRect();
  const b = second.getBoundingClientRect();
  const overlapWidth = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const overlapHeight = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  if (overlapWidth <= TOLERANCE_PX || overlapHeight <= TOLERANCE_PX) return null;
  return {
    kind: "child-overlap",
    detail: "non-overlay child rectangles overlap",
    componentIds: [first.dataset.childId || "unknown", second.dataset.childId || "unknown"],
  };
}

export function measurePrintSlot(slot: HTMLElement): SlotFitReport {
  const childNodes = Array.from(slot.querySelectorAll<HTMLElement>(":scope > .a2ui-print-sized"));
  const children = childNodes.map(measureChild);
  const style = getComputedStyle(slot);
  const gapPt = finite(style.rowGap === "normal" ? style.gap : style.rowGap, 0);
  const rectLayout = slot.dataset.childLayout === "rects";
  const allocatedHeightPt = rectLayout
    ? Math.max(0, ...children.map((child) => child.allocatedRectPt.yPt + child.allocatedRectPt.heightPt))
    : children.reduce((total, child) => total + child.allocatedHeightPt, 0);
  const geometryIssues = [
    ...validateSlotAllocation({
      slotWidthPt: slot.clientWidth,
      slotHeightPt: slot.clientHeight,
      gapPt,
      children: children.map((child) => ({
        componentId: child.componentId,
        heightPt: child.allocatedHeightPt,
        mode: child.mode,
        rect: rectLayout ? child.allocatedRectPt : undefined,
      })),
    }),
  ];
  const protectedHidden = children.some((child) => child.status === "protected-hidden");
  const clipped = children.some((child) => child.status === "clipped");
  const declaredClamp = children.some((child) => child.status === "declared-clamp");
  const declaredCrop = children.some((child) => child.status === "declared-crop");
  let status: SlotFitStatus = "fit";
  if (geometryIssues.length > 0) status = "geometry-failure";
  else if (protectedHidden) status = "protected-hidden";
  else if (clipped) status = "clipped";
  else if (declaredClamp) status = "declared-clamp";
  else if (declaredCrop) status = "declared-crop";
  const demand = rectLayout
    ? Math.max(0, ...children.map((child) => child.allocatedRectPt.yPt + child.measuredDemandHeightPx))
    : children.reduce((total, child) => total + child.measuredDemandHeightPx, 0)
      + Math.max(children.length - 1, 0) * gapPt;
  const measuredDemandRatio = rectLayout
    ? children.reduce(
        (total, child) => total + child.allocatedRectPt.widthPt * child.measuredDemandHeightPx,
        0,
      ) / Math.max(slot.clientWidth * slot.clientHeight, 1)
    : slot.clientHeight > 0 ? demand / slot.clientHeight : 0;
  return {
    slotId: slot.dataset.slot || "unknown",
    slotRectPt: {
      xPt: finite(slot.dataset.xPt, slot.offsetLeft),
      yPt: finite(slot.dataset.yPt, slot.offsetTop),
      widthPt: slot.clientWidth,
      heightPt: slot.clientHeight,
    },
    widthPt: slot.clientWidth,
    heightPt: slot.clientHeight,
    allocatedHeightPt,
    gapPt,
    measuredDemandRatio,
    measuredDemandHeightPx: demand,
    status,
    blocking: status === "geometry-failure" || status === "protected-hidden" || status === "clipped",
    geometryIssues,
    children,
  };
}

function pageGeometryIssues(page: HTMLElement): SlotGeometryIssue[] {
  const pageRect = page.getBoundingClientRect();
  const slots = Array.from(page.querySelectorAll<HTMLElement>(".a2ui-print-slot"));
  const issues: SlotGeometryIssue[] = [];
  for (const slot of slots) {
    const rect = slot.getBoundingClientRect();
    if (
      rect.left < pageRect.left - TOLERANCE_PX ||
      rect.top < pageRect.top - TOLERANCE_PX ||
      rect.right > pageRect.right + TOLERANCE_PX ||
      rect.bottom > pageRect.bottom + TOLERANCE_PX
    ) {
      issues.push({
        kind: "slot-out-of-page",
        detail: `slot ${slot.dataset.slot || "unknown"} exceeds the page rectangle`,
        componentIds: [],
      });
    }
  }
  const ordinary = slots.filter((slot) => slot.dataset.overlay !== "true");
  ordinary.forEach((first, index) => {
    for (const second of ordinary.slice(index + 1)) {
      const issue = rectIssue(first, second);
      if (issue) {
        issues.push({
          ...issue,
          detail: `slots ${first.dataset.slot || "unknown"} and ${second.dataset.slot || "unknown"} overlap`,
          componentIds: [],
        });
      }
    }
  });
  return issues;
}

export function measurePrintPage(page: HTMLElement): PrintPageFitReport {
  const slots = Array.from(page.querySelectorAll<HTMLElement>(".a2ui-print-slot")).map(measurePrintSlot);
  const geometryIssues = pageGeometryIssues(page);
  const blocking = geometryIssues.length > 0 || slots.some((slot) => slot.blocking);
  const declared = slots.some((slot) => slot.status === "declared-clamp" || slot.status === "declared-crop");
  return {
    status: blocking ? "failed" : declared ? "declared-clipping" : "fit",
    blocking,
    slotCount: slots.length,
    failedSlotCount: slots.filter((slot) => slot.blocking).length,
    slots,
    geometryIssues,
  };
}

/** Observe the content that can change while its fixed wrapper stays the same size. */
export function observePrintSlot(slot: HTMLElement, onReport: (report: SlotFitReport) => void): () => void {
  let frame = 0;
  const measure = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => onReport(measurePrintSlot(slot)));
  };
  const resize = new ResizeObserver(measure);
  resize.observe(slot);
  const observed = new Set<Element>();
  const observeContents = () => {
    for (const node of slot.querySelectorAll<HTMLElement>(".a2ui-print-sized, [data-print-part]")) {
      if (observed.has(node)) continue;
      observed.add(node);
      resize.observe(node);
    }
  };
  observeContents();
  const mutation = new MutationObserver(() => {
    observeContents();
    measure();
  });
  mutation.observe(slot, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["class", "hidden", "src", "srcset", "style"],
  });
  slot.addEventListener("load", measure, true);
  void document.fonts?.ready.then(measure);
  measure();
  return () => {
    if (frame) cancelAnimationFrame(frame);
    resize.disconnect();
    mutation.disconnect();
    slot.removeEventListener("load", measure, true);
  };
}
