"use client";

import { type CSSProperties, type RefObject, useEffect, useRef, useState } from "react";

/*
 * Motion helpers for the home page. Scroll-linked scenes turn "how far the reader has scrolled"
 * into a progress from 0 to 1 and draw every part from that number, so scrolling back up rewinds
 * them. Ambient loops (the dot field, the loupe, the style switching) run on animation frames and
 * stop while they are off screen or the tab is hidden.
 */

export const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));

/** Where `progress` is inside [start, end], as 0 to 1. */
export const segment = (progress: number, start: number, end: number) => clamp((progress - start) / (end - start));

export const easeOut = (t: number) => 1 - (1 - t) ** 3;
export const easeInOut = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);

/** The style of a part that settles in: it fades, rises a few pixels and comes into focus. */
export function settle(t: number, distance = 10): CSSProperties {
  const e = easeOut(t);
  return {
    opacity: e,
    transform: e < 1 ? `translateY(${((1 - e) * distance).toFixed(2)}px)` : undefined,
    filter: e < 1 ? `blur(${((1 - e) * 3).toFixed(2)}px)` : undefined,
  };
}

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return reduced;
}

/** Calls `measure` on the next animation frame after every scroll or resize. */
export function useScrollMeasure(measure: () => void) {
  const latest = useRef(measure);
  latest.current = measure;
  useEffect(() => {
    let frame = 0;
    const run = () => {
      frame = 0;
      latest.current();
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(run);
    };
    run();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);
}

/** How far the window has scrolled through `ref`'s element: 0 at its top, 1 at its bottom. */
export function useScrollProgress(ref: RefObject<HTMLElement | null>): number {
  const [progress, setProgress] = useState(0);
  useScrollMeasure(() => {
    const element = ref.current;
    if (!element) return;
    const box = element.getBoundingClientRect();
    const travel = box.height - window.innerHeight;
    setProgress(travel > 0 ? clamp(-box.top / travel) : 0);
  });
  return progress;
}

/** Whether `ref`'s element is on screen (with `margin` of slack), for starting and stopping loops. */
export function useInView(ref: RefObject<Element | null>, margin = "0px", once = false): boolean {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new IntersectionObserver(([entry]) => {
      setInView(entry.isIntersecting);
      if (entry.isIntersecting && once) observer.disconnect();
    }, { rootMargin: margin });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, margin, once]);
  return inView;
}

/** Whether the tab is visible; loops stop while it is hidden. */
export function usePageVisible(): boolean {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const update = () => setVisible(document.visibilityState === "visible");
    update();
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  return visible;
}

/** Runs `tick(time)` on every animation frame while `active` is true. */
export function useFrameLoop(tick: (time: number) => void, active: boolean) {
  const latest = useRef(tick);
  latest.current = tick;
  useEffect(() => {
    if (!active) return;
    let frame = window.requestAnimationFrame(function loop(time) {
      latest.current(time);
      frame = window.requestAnimationFrame(loop);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [active]);
}

/**
 * Scrolls the window through a list of stops, each reached over its own duration. The reader takes
 * over at any time: a wheel, touch, key or click stops it where it is.
 */
export function glide(stops: { to: () => number; duration: number }[]): () => void {
  let frame = 0;
  let stopped = false;
  const stop = () => {
    stopped = true;
    if (frame) window.cancelAnimationFrame(frame);
    for (const type of ["wheel", "touchstart", "keydown", "pointerdown"] as const) window.removeEventListener(type, stop);
  };
  for (const type of ["wheel", "touchstart", "keydown", "pointerdown"] as const) window.addEventListener(type, stop, { passive: true });
  const run = (index: number) => {
    if (stopped || index >= stops.length) return stop();
    const { to, duration } = stops[index];
    const from = window.scrollY;
    const target = to();
    const start = performance.now();
    const step = (now: number) => {
      if (stopped) return;
      const t = clamp((now - start) / duration);
      window.scrollTo(0, from + (target - from) * easeInOut(t));
      if (t < 1) frame = window.requestAnimationFrame(step);
      else run(index + 1);
    };
    frame = window.requestAnimationFrame(step);
  };
  // A click fires after its pointerdown, so the click that starts the glide does not stop it.
  run(0);
  return stop;
}
