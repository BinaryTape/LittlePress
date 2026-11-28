/**
 * Moving the reader to one component, for example from a Host table of contents.
 *
 * Only a Foundation text heading (`role` `title` or `headline`, drawn as an H2) that is
 * drawn once gets a DOM id. The id starts with a prefix owned by one mounted surface, so
 * two surfaces that both contain `title_02` never share an id, and the lookup only
 * searches inside the surface's own element.
 */

export type A2uiLocateOptions = {
  /** Passed to `scrollIntoView`. Defaults to `auto` (an instant jump). */
  behavior?: ScrollBehavior;
};

/** The imperative handle a Host gets through the `ref` of `A2uiSurface`. */
export type A2uiSurfaceHandle = {
  /**
   * Scrolls the component to the top of its scroll container and moves keyboard focus
   * to it. Returns false, and changes nothing, when this surface draws no locatable
   * element for that id: the id is unknown, the component is not a heading, it sits in
   * a repeated row, or it is drawn more than once.
   */
  locateComponent(componentId: string, options?: A2uiLocateOptions): boolean;
};

/** Turns React's `useId()` value into a plain id prefix. */
export function surfaceAnchorPrefix(reactId: string): string {
  return `lp-a2ui-${reactId.replace(/[^A-Za-z0-9_-]/g, "")}`;
}

/**
 * DOM id of a locatable component. `encodeURIComponent` keeps the mapping one-to-one and
 * leaves no quote, backslash or space, so the id is safe inside an attribute selector.
 */
export function componentAnchorId(prefix: string, componentId: string): string {
  return `${prefix}-${encodeURIComponent(componentId)}`;
}

type LocatableElement = {
  tabIndex: number;
  hasAttribute(name: string): boolean;
  setAttribute(name: string, value: string): void;
  scrollIntoView(options: ScrollIntoViewOptions): void;
  focus(options: FocusOptions): void;
};

type LocateRoot = {
  querySelectorAll(selector: string): ArrayLike<LocatableElement>;
};

/** The work behind `A2uiSurfaceHandle.locateComponent`, searching only under `root`. */
export function locateComponentIn(
  root: LocateRoot | null,
  prefix: string,
  componentId: string,
  options: A2uiLocateOptions = {},
): boolean {
  if (!root || typeof componentId !== "string" || componentId.length === 0) return false;
  const matches = root.querySelectorAll(`[id="${componentAnchorId(prefix, componentId)}"]`);
  if (matches.length !== 1) return false;
  const element = matches[0];
  // A heading cannot take focus; tabindex -1 lets script focus it without adding a Tab stop.
  if (element.tabIndex < 0 && !element.hasAttribute("tabindex")) element.setAttribute("tabindex", "-1");
  element.scrollIntoView({ block: "start", behavior: options.behavior ?? "auto" });
  element.focus({ preventScroll: true });
  return true;
}
