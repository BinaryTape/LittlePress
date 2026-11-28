import { useLayoutEffect, useRef, type HTMLAttributes, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { PREVIEW_BOUNDARY_CLASS } from "./previewStyles";

type IsolatedPreviewProps = Omit<HTMLAttributes<HTMLDivElement>, "children"> & {
  /** From `previewSheets()`: the boundary first, then the preview's own styles. */
  sheets: readonly CSSStyleSheet[];
  children: ReactNode;
};

/**
 * Draws `children` inside an open shadow root on a `div.lp-preview-host`, so the tool's
 * styles and theme cannot change how the preview looks (see previewStyles.ts).
 *
 * The children render in their own React root inside the shadow root. A portal would keep
 * one root, but React then listens for events both on the page root, which sees an event
 * from inside the shadow root re-targeted to the host, and on the portal container, so a
 * handler around the preview could run twice. With a separate root, events inside the
 * preview reach React once with their real target; outside the shadow root they look like
 * events on the host element. Refs and callbacks in `children` work as usual; React context
 * from the page does not reach them.
 */
export function IsolatedPreview({ sheets, children, className, ...hostProps }: IsolatedPreviewProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<Root | null>(null);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    // attachShadow works once per element; Strict Mode runs this effect twice.
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    const boundary = document.createElement("div");
    boundary.className = PREVIEW_BOUNDARY_CLASS;
    shadow.replaceChildren(boundary);
    const root = createRoot(boundary);
    rootRef.current = root;
    return () => {
      rootRef.current = null;
      // Unmounting a root while React is committing another one is not allowed.
      window.setTimeout(() => root.unmount(), 0);
    };
  }, []);

  useLayoutEffect(() => {
    const shadow = hostRef.current?.shadowRoot;
    if (shadow) shadow.adoptedStyleSheets = [...sheets];
  }, [sheets]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    // The preview must be on the page by the time the page paints or runs its next animation
    // frame (the Widget transcript scrolls to new content in one). A layout effect cannot
    // flush another root, and a root created in this commit would otherwise render later, so
    // the render is flushed in a microtask, which runs before either. A newer render cancels
    // an older one that has not run yet.
    let current = true;
    queueMicrotask(() => {
      if (current && rootRef.current === root) flushSync(() => root.render(children));
    });
    return () => { current = false; };
  });

  return <div ref={hostRef} className={className ? `lp-preview-host ${className}` : "lp-preview-host"} {...hostProps} />;
}
