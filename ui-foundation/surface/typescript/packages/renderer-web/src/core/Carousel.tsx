/**
 * `lp.pager` as a carousel: its items in one row that scrolls sideways and snaps to an item,
 * with the next item peeking at the edge, the left and right arrow keys, and below the row an
 * "i / n" count between previous and next buttons. Compose and SwiftUI draw the same layout
 * from the same numbers (`ui-foundation/surface/contracts/fixtures/renderer/carousel.json` `expect`).
 *
 * Every item stays in the DOM and in reading order: a screen reader or a Tab into an item that
 * is off screen scrolls it into view, so nothing is trapped behind a swipe. While the answer
 * streams, the buttons and keys do nothing; the row still scrolls.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { LucideIcon } from "./LucideIcon.tsx";

/** The words every renderer uses for a carousel (English, as the other built-in prompts). */
export const carouselCopy = {
  roleDescription: "carousel",
  label: "Carousel",
  previous: "Previous item",
  next: "Next item",
  item: (index: number, count: number) => `Item ${index} of ${count}`,
} as const;

/** `gap` tokens in CSS pixels, as `lp.stack` spaces its children. */
export const carouselGaps = { xs: 6, sm: 10, md: 16, lg: 24 } as const;
export type CarouselGap = keyof typeof carouselGaps;
/** No item is narrower than this; a narrow carousel shows fewer items side by side. */
export const carouselMinItemWidth = 160;
/** The share of the width the next item peeks into when more items follow. */
export const carouselPeek = 0.1;

export function carouselGap(value: unknown): CarouselGap {
  return typeof value === "string" && value in carouselGaps ? value as CarouselGap : "sm";
}

export function carouselVisibleItems(value: unknown): 1 | 2 | 3 {
  return value === 2 || value === 3 ? value : 1;
}

/**
 * How many items fit side by side in `width`, and how wide each is. With more items than fit,
 * the row leaves `carouselPeek` of the width for the next one; with all of them in view, they
 * share the width. An item first takes `carouselMinItemWidth` (or the whole width, when the
 * carousel is narrower): the next item peeks only into the room beyond that.
 */
export function carouselLayout(width: number, gap: number, visibleItems: number, count: number) {
  const wanted = Math.max(1, Math.min(visibleItems, count));
  const fits = (perView: number) => {
    const peeking = count > perView;
    const room = peeking ? width * (1 - carouselPeek) - gap * perView : width - gap * (perView - 1);
    return Math.max(0, room / perView);
  };
  let perView = wanted;
  while (perView > 1 && fits(perView) < carouselMinItemWidth) perView -= 1;
  const itemWidth = perView === 1 ? Math.max(fits(1), Math.min(carouselMinItemWidth, width)) : fits(perView);
  return { perView, itemWidth, peeking: count > perView };
}

/** The first item in view at `scrollLeft`, given one item and its gap take `step`. */
export function carouselIndex(scrollLeft: number, maxScroll: number, step: number, count: number, perView: number): number {
  if (count <= 0 || step <= 0) return 0;
  // At the end of the row the last items are in view, even where they cannot snap to the start.
  if (maxScroll > 0 && scrollLeft >= maxScroll - 1) return Math.max(0, Math.min(count - 1, Math.max(Math.round(scrollLeft / step), count - perView)));
  return Math.max(0, Math.min(count - 1, Math.round(scrollLeft / step)));
}

/** Which item a key moves to from `index`, or null when the key is not one the carousel takes. */
export function carouselKeyTarget(key: string, index: number, count: number): number | null {
  if (key === "ArrowRight") return Math.min(count - 1, index + 1);
  if (key === "ArrowLeft") return Math.max(0, index - 1);
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

/** Keys inside these stay theirs: a text field or a slider moves its own caret or value. */
function ownsArrowKeys(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  const role = target.getAttribute("role");
  return role === "slider" || role === "tab" || role === "radio" || role === "listbox" || role === "combobox";
}

function reducedMotion(element: HTMLElement): boolean {
  if (element.closest('[data-reduced-motion="true"]')) return true;
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export type CarouselProps = {
  items: { key: string; node: ReactNode }[];
  label?: string;
  gap?: unknown;
  visibleItems?: unknown;
  showArrows?: unknown;
  /** While the answer streams, the buttons and keys do nothing. */
  locked: boolean;
};

export function Carousel({ items, label, gap, visibleItems, showArrows, locked }: CarouselProps) {
  const trackId = useId();
  const trackRef = useRef<HTMLDivElement | null>(null);
  const count = items.length;
  const gapToken = carouselGap(gap);
  const gapPx = carouselGaps[gapToken];
  const wanted = carouselVisibleItems(visibleItems);
  const [width, setWidth] = useState(0);
  const [index, setIndex] = useState(0);
  const [atEnd, setAtEnd] = useState(count <= 1);
  const [announcement, setAnnouncement] = useState("");
  // A move the buttons or keys asked for is announced once the row stops, from where it stopped.
  const announcing = useRef(false);
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const layout = carouselLayout(width, gapPx, wanted, count);
  // With every item in view nothing scrolls: no count, no arrows, nothing to announce.
  const scrolls = layout.peeking;
  const arrows = showArrows !== false && scrolls;

  const measure = useCallback(() => {
    const track = trackRef.current;
    if (!track) return;
    setWidth(track.clientWidth);
    const step = layout.itemWidth + gapPx;
    const maxScroll = track.scrollWidth - track.clientWidth;
    const current = carouselIndex(track.scrollLeft, maxScroll, step, count, layout.perView);
    setIndex(current);
    setAtEnd(maxScroll <= 1 || track.scrollLeft >= maxScroll - 1);
    if (announcing.current) {
      if (settle.current) clearTimeout(settle.current);
      settle.current = setTimeout(() => {
        announcing.current = false;
        setAnnouncement(carouselCopy.item(current + 1, count));
      }, 150);
    }
  }, [count, gapPx, layout.itemWidth, layout.perView]);

  useEffect(() => () => {
    if (settle.current) clearTimeout(settle.current);
  }, []);

  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(track);
    return () => observer.disconnect();
  }, [measure]);

  useEffect(() => {
    if (!announcement) return;
    const timer = setTimeout(() => setAnnouncement(""), 1500);
    return () => clearTimeout(timer);
  }, [announcement]);

  const go = (target: number) => {
    const track = trackRef.current;
    if (!track || locked || count === 0) return;
    const next = Math.max(0, Math.min(count - 1, target));
    const item = track.children[next] as HTMLElement | undefined;
    // The track is the items' offset parent (`position: relative`), so this is the item's place in the row.
    const maxScroll = Math.max(0, track.scrollWidth - track.clientWidth);
    const left = Math.min(maxScroll, item ? item.offsetLeft : next * (layout.itemWidth + gapPx));
    // Already there (the end of a row that shows its last items, or a row that does not scroll):
    // nothing moves, so nothing is announced.
    if (Math.abs(left - track.scrollLeft) < 1) return;
    announcing.current = true;
    setAnnouncement("");
    track.scrollTo({ left, behavior: reducedMotion(track) ? "auto" : "smooth" });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!scrolls || event.altKey || event.ctrlKey || event.metaKey || ownsArrowKeys(event.target)) return;
    const target = carouselKeyTarget(event.key, index, count);
    if (target === null) return;
    // The row would otherwise scroll by the browser's own step, between two items.
    event.preventDefault();
    go(target);
  };

  const itemStyle = width > 0 ? { width: `${layout.itemWidth}px` } : undefined;
  return (
    <section
      className="lp-carousel"
      aria-roledescription={carouselCopy.roleDescription}
      aria-label={label || carouselCopy.label}
      data-visible-items={wanted}
      data-gap={gapToken}
      data-peeking={layout.peeking ? "true" : undefined}
      data-locked={locked ? "true" : undefined}
    >
      <div className="lp-carousel-viewport">
        <div
          id={trackId}
          ref={trackRef}
          className="lp-carousel-track"
          // A scrolling row is reachable by keyboard even when no item holds a control.
          tabIndex={scrolls ? 0 : undefined}
          onScroll={measure}
          onKeyDown={onKeyDown}
          style={{ gap: `${gapPx}px`, ["--lp-carousel-per-view" as string]: String(layout.perView) }}
        >
          {items.map((item, position) => (
            <div
              key={item.key}
              className="lp-carousel-item"
              role="group"
              aria-label={carouselCopy.item(position + 1, count)}
              style={itemStyle}
            >
              {item.node}
            </div>
          ))}
        </div>
      </div>
      {scrolls ? (
        // Below the row, never over it, so the buttons cover no item at any width (as Compose and
        // SwiftUI draw them).
        <div className="lp-carousel-controls">
          {arrows ? (
            <button
              type="button"
              className="lp-carousel-arrow"
              data-direction="previous"
              aria-label={carouselCopy.previous}
              aria-controls={trackId}
              disabled={locked || index === 0}
              onClick={() => go(index - 1)}
            >
              <span className="lp-carousel-arrow-disc"><LucideIcon name="chevron-left" size="sm" /></span>
            </button>
          ) : null}
          <p className="lp-carousel-count lp-caption" aria-hidden="true">{index + 1} / {count}</p>
          {arrows ? (
            <button
              type="button"
              className="lp-carousel-arrow"
              data-direction="next"
              aria-label={carouselCopy.next}
              aria-controls={trackId}
              disabled={locked || atEnd}
              onClick={() => go(index + 1)}
            >
              <span className="lp-carousel-arrow-disc"><LucideIcon name="chevron-right" size="sm" /></span>
            </button>
          ) : null}
        </div>
      ) : null}
      <span className="lp-visually-hidden" aria-live="polite" aria-atomic="true">{announcement}</span>
    </section>
  );
}
