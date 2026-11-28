import { createElement, type ReactElement } from "react";
import { isRecord } from "../core/messages.ts";
import { readPointer } from "../core/pointer.ts";

/*
 * A formula the server typeset (`LPMath_Default.geometry`, a span's `math.geometry`): a box in em
 * with its baseline at `height`, and `paths`, `|`-separated elements:
 *   f M x y L x y C x1 y1 x2 y2 x y Z   a filled path, absolute em, origin top left, y down
 *   g <glyph id> x y [scale]            the glyph outline at `glyphs.path`/<id>, origin at (x, y)
 * Everything is parsed and re-checked here; anything malformed draws nothing and the caller shows
 * the TeX source instead. The SVG is filled with `currentColor`, sized in em, aligned on the
 * baseline, and never clipped to its box: ink may reach past `height` and `depth`.
 */

export type MathGeometry = { width: number; height: number; depth: number; paths: string; glyphs?: { path: string } };
type Drawn = { width: number; height: number; depth: number; elements: { d: string; transform?: string }[] };

const NUMBER = /^-?\d+(?:\.\d+)?$/;
const GLYPH_ID = /^[A-Za-z0-9]+-[A-Za-z]+\.[0-9a-f]{1,6}$/;
const ARITY: Record<string, number> = { M: 2, L: 2, C: 6, Z: 0 };
/** Room kept above and below an inline formula for ink past its box (CJK glyphs, overshoot). */
export const MATH_INK_ALLOWANCE_EM = 0.12;
/** Formulas are drawn this much larger than the text around them, as KaTeX does. */
export const MATH_SCALE = 1.21;

/** Parsed outlines by their source text; an answer names each glyph many times. */
const outlines = new Map<string, string | null>();
const MAX_CACHED_OUTLINES = 4096;

/** The path data of one `f` element, or null when it is not exactly M/L/C/Z with numbers. */
export function fillPath(element: string): string | null {
  const tokens = element.split(" ");
  if (tokens[0] !== "f" || tokens.length < 4) return null;
  let index = 1;
  while (index < tokens.length) {
    const arity = ARITY[tokens[index]];
    if (arity === undefined) return null;
    for (let k = 1; k <= arity; k++) if (!NUMBER.test(tokens[index + k] ?? "")) return null;
    index += arity + 1;
  }
  return tokens.slice(1).join(" ");
}

function outline(source: string): string | null {
  let parsed = outlines.get(source);
  if (parsed === undefined) {
    parsed = fillPath(source);
    if (outlines.size >= MAX_CACHED_OUTLINES) outlines.clear();
    outlines.set(source, parsed);
  }
  return parsed;
}

function finite(value: unknown, low: number, high: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= low && value <= high;
}

/** The formula ready to draw, or null when the geometry or a glyph it names is missing or malformed. */
export function parseMathGeometry(value: unknown, dataModel: unknown): Drawn | null {
  if (!isRecord(value) || typeof value.paths !== "string" || !value.paths) return null;
  const { width, height, depth } = value;
  if (!finite(width, 0, 200) || !finite(height, -50, 50) || !finite(depth, -50, 50) || height + depth <= 0) return null;
  const glyphPath = isRecord(value.glyphs) && typeof value.glyphs.path === "string" ? value.glyphs.path : null;
  const dictionary = glyphPath?.startsWith("/") ? readPointer(dataModel, glyphPath) : undefined;
  const elements: Drawn["elements"] = [];
  for (const element of value.paths.split("|")) {
    if (element.startsWith("f ")) {
      const d = fillPath(element);
      if (!d) return null;
      elements.push({ d });
      continue;
    }
    const [kind, id, x, y, scale = "1", ...rest] = element.split(" ");
    if (kind !== "g" || rest.length || !GLYPH_ID.test(id ?? "") || ![x, y, scale].every((part) => NUMBER.test(part ?? ""))) return null;
    const source = isRecord(dictionary) ? dictionary[id] : undefined;
    const d = typeof source === "string" ? outline(source) : null;
    if (!d) return null;
    elements.push({ d, transform: scale === "1" ? `translate(${x} ${y})` : `translate(${x} ${y}) scale(${scale})` });
  }
  return { width, height, depth, elements };
}

/** Room kept left and right for ink past the box (italic overhang), inside the scroll region. */
export const MATH_SIDE_ALLOWANCE_EM = 0.15;

/** Wider than its region: the formula scrolls, and a keyboard can reach it to scroll. */
export function syncScrollable(node: { scrollWidth: number; clientWidth: number; tabIndex: number; removeAttribute(name: string): void }): void {
  if (node.scrollWidth > node.clientWidth + 1) node.tabIndex = 0;
  else node.removeAttribute("tabindex");
}

let resizes: ResizeObserver | null = null;
function watchWidth(): (node: HTMLElement | null) => void {
  let current: HTMLElement | null = null;
  return (node) => {
    if (typeof ResizeObserver === "undefined") {
      if (node) syncScrollable(node);
      return;
    }
    resizes ??= new ResizeObserver((entries) => entries.forEach((entry) => syncScrollable(entry.target as HTMLElement)));
    if (current) resizes.unobserve(current);
    current = node;
    if (node) {
      syncScrollable(node);
      resizes.observe(node);
    }
  };
}

/**
 * A formula that is (part of) a link is underlined like the link's words, so the link does not rely
 * on colour alone: a bar as thick as a text underline (1/15 of the text size), below the formula's
 * depth or the text's descent, whichever is lower, with a small gap. All in the formula's em.
 */
export const MATH_LINK_UNDERLINE_DESCENT_EM = 0.2 / MATH_SCALE;
export const MATH_LINK_UNDERLINE_GAP_EM = 0.06;
export const MATH_LINK_UNDERLINE_THICKNESS_EM = 1 / 15 / MATH_SCALE;

/** Where a linked formula's underline starts below its baseline, in its em. */
export function mathLinkUnderline(depth: number): number {
  return Math.max(depth, MATH_LINK_UNDERLINE_DESCENT_EM) + MATH_LINK_UNDERLINE_GAP_EM;
}

/**
 * The formula as inline SVG with the TeX as its accessible name, or null to show the TeX instead.
 * The formula is its own box, never wider than the line it sits in: a wider one scrolls sideways
 * inside that box (focusable then, so a keyboard can scroll it) instead of widening the page.
 * The box keeps `MATH_INK_ALLOWANCE_EM` free above and below, so an inline formula never runs into
 * the next line, and `MATH_SIDE_ALLOWANCE_EM` at the sides inside negative margins, so the text
 * around it is spaced as before. Its bottom edge sits that far below the depth, which puts the
 * formula's baseline on the text's. `display` centres a block formula on its own line.
 */
export function mathElement(tex: string, geometry: unknown, dataModel: unknown, display: boolean, link = false): ReactElement | null {
  const drawn = parseMathGeometry(geometry, dataModel);
  if (!drawn) return null;
  const total = drawn.height + drawn.depth;
  const underline = link ? mathLinkUnderline(drawn.depth) : 0;
  // Room kept below the depth for the underline, past the ink allowance there already.
  const room = link ? Math.max(0, underline + MATH_LINK_UNDERLINE_THICKNESS_EM - drawn.depth - MATH_INK_ALLOWANCE_EM) : 0;
  const paths = drawn.elements.map((element, index) => createElement("path", { key: index, d: element.d, transform: element.transform }));
  if (link) {
    paths.push(createElement("rect", {
      key: "underline", className: "lp-math-underline", x: 0, y: drawn.height + underline,
      width: drawn.width, height: MATH_LINK_UNDERLINE_THICKNESS_EM,
    }));
  }
  const svg = createElement(
    "svg",
    {
      xmlns: "http://www.w3.org/2000/svg",
      width: `${drawn.width}em`,
      height: `${total}em`,
      viewBox: `0 0 ${drawn.width} ${total}`,
      fill: "currentColor",
      "aria-hidden": "true",
      focusable: "false",
      style: { display: "block", overflow: "visible" },
    },
    paths,
  );
  return createElement(
    "span",
    {
      className: display ? "lp-math-formula lp-math-display" : "lp-math-formula",
      role: "img",
      "aria-label": tex,
      "data-math-depth": drawn.depth,
      ref: watchWidth(),
      style: {
        fontSize: `${MATH_SCALE}em`,
        display: "inline-block",
        maxWidth: "100%",
        overflowX: "auto",
        overflowY: "hidden",
        padding: room
          ? `${MATH_INK_ALLOWANCE_EM}em ${MATH_SIDE_ALLOWANCE_EM}em ${MATH_INK_ALLOWANCE_EM + room}em`
          : `${MATH_INK_ALLOWANCE_EM}em ${MATH_SIDE_ALLOWANCE_EM}em`,
        margin: `0 ${-MATH_SIDE_ALLOWANCE_EM}em`,
        // A box that scrolls sits on the line by its bottom edge: move that down by the depth and
        // the room below it.
        verticalAlign: `${-(drawn.depth + MATH_INK_ALLOWANCE_EM + room)}em`,
      },
    },
    svg,
  );
}
