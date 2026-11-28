import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { isRecord, type A2uiComponent } from "../core/messages.ts";
import {
  layoutGridStyle,
  layoutPageStyle,
  layoutSlotStyle,
  printPageSize,
  printSlotStyle,
  printTextAreaStyle,
  printTypeVariables,
} from "./layoutGeometry.ts";
import { measurePrintPage, observePrintSlot, type PrintPageFitReport, type SlotFitReport } from "./printFit.ts";
import { childContext, type RenderContext } from "../core/context.ts";
import { renderChildren } from "../core/baseComponents.tsx";
import { RenderComponent } from "../core/registry.tsx";

function PrintLayoutPage({ component, context }: { component: A2uiComponent; context: RenderContext }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [fitReport, setFitReport] = useState<PrintPageFitReport | null>(null);
  const size = printPageSize(component);
  const pageWidth = size?.width ?? null;

  useEffect(() => {
    const parent = ref.current?.parentElement;
    if (!parent || pageWidth === null) return;
    const measure = () => {
      if (parent.clientWidth > 0) setZoom(parent.clientWidth / pageWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    return () => observer.disconnect();
  }, [pageWidth]);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    let frame = 0;
    const measure = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setFitReport(measurePrintPage(node)));
    };
    node.addEventListener("littlepress:slot-fit", measure);
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
      node.removeEventListener("littlepress:slot-fit", measure);
    };
  }, []);

  if (!size) {
    return <main className="a2ui-layout-page" style={layoutPageStyle(component)}>{renderChildren(component, context)}</main>;
  }

  const excluded = new Set(
    Array.isArray(component.excludedComponentIds)
      ? component.excludedComponentIds.filter((id): id is string => typeof id === "string")
      : [],
  );
  const childIds = Array.isArray(component.children)
    ? component.children.filter((id): id is string => typeof id === "string")
    : [];
  const indexedChildren = childIds.map((id, index) => ({ id, index }));
  const gridChildren = indexedChildren.filter(({ id }) => context.state.components[id]?.component === "LayoutGrid_Default");
  const unplaced = indexedChildren.filter(({ id }) => context.state.components[id]?.component !== "LayoutGrid_Default" && !excluded.has(id));
  return (
    <main
      ref={ref}
      className="a2ui-layout-page a2ui-print-page"
      style={{ width: `${size.width}px`, height: `${size.height}px`, zoom, ...printTypeVariables(component) } as CSSProperties}
      data-template={typeof component.templateCode === "string" ? component.templateCode : undefined}
      data-fit-status={fitReport?.status}
    >
      <div className="a2ui-print-textarea" style={printTextAreaStyle(component) as CSSProperties}>
        {gridChildren.map(({ id, index }) => (
          <RenderComponent key={id} componentId={id} context={childContext(context, component.id, undefined, index)} />
        ))}
      </div>
      {unplaced.length > 0 ? (
        <div className="a2ui-print-unplaced" role="status">
          <p className="lp-meta">Did not fit this page</p>
          {unplaced.map(({ id, index }) => (
            <RenderComponent key={id} componentId={id} context={childContext(context, component.id, undefined, index)} />
          ))}
        </div>
      ) : null}
      {fitReport?.blocking ? <p className="a2ui-print-fit-summary" aria-hidden="true">Layout failed</p> : null}
    </main>
  );
}

function renderSizedSlotChildren(component: A2uiComponent, context: RenderContext): ReactNode {
  const rects = isRecord(component.childRects) ? component.childRects as Record<string, unknown> : null;
  const heights = isRecord(component.childHeightsPt) ? component.childHeightsPt as Record<string, unknown> : null;
  const childIds = Array.isArray(component.children)
    ? component.children.filter((entry): entry is string => typeof entry === "string")
    : [];
  const printMode = (childId: string) => {
    const child = context.state.components[childId];
    return child ? context.componentMetadata?.[child.component]?.printMode : undefined;
  };

  if (rects && Object.keys(rects).length > 0) {
    return childIds.map((childId, index) => {
      const child = context.state.components[childId];
      const raw = rects[childId];
      if (!isRecord(raw)) return null;
      const xPt = typeof raw.xPt === "number" ? raw.xPt : null;
      const yPt = typeof raw.yPt === "number" ? raw.yPt : null;
      const widthPt = typeof raw.widthPt === "number" && raw.widthPt > 0 ? raw.widthPt : null;
      const heightPt = typeof raw.heightPt === "number" && raw.heightPt > 0 ? raw.heightPt : null;
      if (xPt === null || yPt === null || widthPt === null || heightPt === null) return null;
      return (
        <div
          key={childId}
          className="a2ui-print-sized a2ui-print-rect"
          style={{ position: "absolute", left: `${xPt}px`, top: `${yPt}px`, width: `${widthPt}px`, height: `${heightPt}px` }}
          data-child-id={childId}
          data-child-component={child?.component}
          data-print-mode={printMode(childId)}
          data-declared-width={String(widthPt)}
          data-declared-height={String(heightPt)}
        >
          <RenderComponent componentId={childId} context={childContext(context, component.id, undefined, index)} />
        </div>
      );
    });
  }
  if (!heights) return renderChildren(component, context);
  return childIds.map((childId, index) => {
    const child = context.state.components[childId];
    const declared = heights[childId];
    const height = typeof declared === "number" && declared > 0 ? declared : null;
    return (
      <div
        key={childId}
        className={`a2ui-print-sized ${height === null ? "a2ui-print-elastic" : ""}`.trim()}
        style={height === null ? undefined : { height: `${height}px` }}
        data-child-id={childId}
        data-child-component={child?.component}
        data-print-mode={printMode(childId)}
        data-declared-height={height === null ? undefined : String(height)}
      >
        <RenderComponent componentId={childId} context={childContext(context, component.id, undefined, index)} />
      </div>
    );
  });
}

function PrintLayoutSlot({ component, context }: { component: A2uiComponent; context: RenderContext }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [fitReport, setFitReport] = useState<SlotFitReport | null>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    return observePrintSlot(node, (report) => {
      setFitReport(report);
      node.dispatchEvent(new CustomEvent<SlotFitReport>("littlepress:slot-fit", { bubbles: true, detail: report }));
    });
  }, []);
  return (
    <section
      ref={ref}
      className="a2ui-layout-slot a2ui-print-slot"
      style={printSlotStyle(component) as CSSProperties}
      data-slot={typeof component.slotId === "string" ? component.slotId : undefined}
      data-overlay={component.overlay === true ? "true" : undefined}
      data-child-layout={isRecord(component.childRects) && Object.keys(component.childRects).length > 0 ? "rects" : "stack"}
      data-fit-status={fitReport?.status}
      data-overset={fitReport?.blocking ? "true" : undefined}
      title={fitReport?.blocking ? `Layout failure: ${fitReport.status}` : undefined}
    >
      {renderSizedSlotChildren(component, context)}
    </section>
  );
}

export function renderLayoutPage(component: A2uiComponent, context: RenderContext): ReactNode {
  return context.layout === "print"
    ? <PrintLayoutPage component={component} context={context} />
    : <main className="a2ui-layout-page a2ui-flow-page">{renderChildren(component, context)}</main>;
}

export function renderLayoutGrid(component: A2uiComponent, context: RenderContext): ReactNode {
  return (
    <div className={context.layout === "print" ? "a2ui-layout-grid a2ui-print-grid" : "a2ui-layout-grid a2ui-flow-grid"} style={context.layout === "print" ? undefined : layoutGridStyle(component)}>
      {renderChildren(component, context)}
    </div>
  );
}

export function renderLayoutSlot(component: A2uiComponent, context: RenderContext): ReactNode {
  return context.layout === "print"
    ? <PrintLayoutSlot component={component} context={context} />
    : <section className="a2ui-layout-slot a2ui-flow-slot" style={layoutSlotStyle(component)}>{renderChildren(component, context)}</section>;
}

