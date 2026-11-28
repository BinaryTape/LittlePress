"use client";

import { useEffect, useRef } from "react";
import { quarter } from "./figures";
import { useReducedMotion } from "./motion";

/*
 * The hero's moving picture: a dot matrix that keeps typesetting itself. Every layout is drawn on
 * one square lattice, so each mark is a clean row, block or outline of evenly spaced dots, in one
 * of three tones. Every few seconds a pass sweeps from left to right and the dots move to the next
 * layout: a widget, a report spread, a chart, a ring of shares. Between passes they stand still.
 * The pointer pushes nearby dots aside.
 *
 * Everything is drawn on one canvas. It stops while it is off screen or the tab is hidden, runs no
 * frames while the picture stands still (a timer wakes it for the next pass, the pointer wakes it
 * at once), and with reduced motion it draws the widget once and stays still.
 */

type Target = { x: number; y: number; tone: number };
type Dot = { x: number; y: number; vx: number; vy: number; tx: number; ty: number; alpha: number; ta: number; delay: number };

const INK = "27,26,23";
/** Faint, middle and full ink. */
const TONES = [0.3, 0.56, 0.94];
const HOLD_MS = 4800;

/** A seeded random number generator, so a layout looks the same every time it is built. */
function random(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Drawing on the lattice. Every mark lands on lattice points `g` pixels apart; where two marks
 * share a point, the darker tone is kept, so no point is ever drawn twice. */
class Sheet {
  private readonly cells = new Map<string, Target>();
  constructor(readonly g: number, private readonly ox: number, private readonly oy: number, readonly rand: () => number) {}

  get points() {
    return [...this.cells.values()];
  }

  dot(x: number, y: number, tone: number) {
    const i = Math.round((x - this.ox) / this.g);
    const j = Math.round((y - this.oy) / this.g);
    const key = `${i},${j}`;
    const existing = this.cells.get(key);
    if (!existing || existing.tone < tone) this.cells.set(key, { x: this.ox + i * this.g, y: this.oy + j * this.g, tone });
  }

  row(x: number, y: number, width: number, tone: number) {
    for (let at = x; at <= x + width + 0.01; at += this.g) this.dot(at, y, tone);
  }

  /** A line of text: runs of dots broken into words by one empty point. */
  text(x: number, y: number, width: number, tone: number) {
    let at = x;
    while (at <= x + width) {
      const word = 2 + Math.floor(this.rand() * 5);
      for (let i = 0; i < word && at <= x + width; i++, at += this.g) this.dot(at, y, tone);
      at += this.g;
    }
  }

  /** Heavier type or a figure: two or three full rows. */
  bold(x: number, y: number, width: number, rows = 2, tone = 2) {
    for (let r = 0; r < rows; r++) this.row(x, y + r * this.g, width, tone);
  }

  fill(x: number, y: number, width: number, height: number, tone: number) {
    for (let at = y; at <= y + height + 0.01; at += this.g) this.row(x, at, width, tone);
  }

  /** An outline with its four corner points left out, which reads as a softly rounded box. */
  frame(x: number, y: number, width: number, height: number, tone: number) {
    this.row(x + this.g, y, width - this.g * 2, tone);
    this.row(x + this.g, y + height, width - this.g * 2, tone);
    for (let at = y + this.g; at <= y + height - this.g + 0.01; at += this.g) {
      this.dot(x, at, tone);
      this.dot(x + width, at, tone);
    }
  }

  /** A light rule: every other point. */
  rule(x: number, y: number, width: number, tone: number) {
    for (let at = x; at <= x + width + 0.01; at += this.g * 2) this.dot(at, y, tone);
  }
}

type Box = { x: number; y: number; w: number; h: number };

/** The widget a chat answer becomes: a title, three figures, three bars, a note and an action. */
function widget(sheet: Sheet, box: Box) {
  const g = sheet.g;
  const w = Math.min(box.w * 0.84, g * 96);
  const h = Math.min(box.h * 0.9, g * 50);
  const x = box.x + (box.w - w) / 2;
  const y = box.y + (box.h - h) / 2;
  const p = g * 4;
  sheet.frame(x, y, w, h, 1);
  sheet.bold(x + p, y + p, w * 0.4);
  sheet.text(x + p, y + p + g * 3, w * 0.18, 0);
  const tileW = (w - p * 2 - g * 4) / 3;
  const tileY = y + p + g * 6;
  for (let i = 0; i < 3; i++) {
    const tx = x + p + i * (tileW + g * 2);
    sheet.frame(tx, tileY, tileW, g * 10, 0);
    sheet.text(tx + g * 2, tileY + g * 2, tileW * 0.34, 1);
    sheet.bold(tx + g * 2, tileY + g * 4, tileW * (0.46 + i * 0.07), 3);
    sheet.text(tx + g * 2, tileY + g * 8, tileW * 0.2, 1);
  }
  const lengths = [1, 0.53, 0.36];
  const barsY = tileY + g * 14;
  const barX = x + p + w * 0.22;
  const barW = w - p * 2 - w * 0.22 - w * 0.16;
  lengths.forEach((length, i) => {
    const rowY = barsY + i * g * 4;
    sheet.text(x + p, rowY, w * 0.14, 1);
    sheet.bold(barX, rowY, barW * length, 2);
    sheet.text(x + w - p - w * 0.11, rowY, w * 0.11, 1);
  });
  const noteY = barsY + g * 12;
  sheet.frame(x + p, noteY, w - p * 2, g * 4, 0);
  sheet.text(x + p + g * 2, noteY + g * 2, w * 0.56, 1);
  sheet.fill(x + p, noteY + g * 7, w * 0.22, g * 2, 2);
}

/** A report open across two pages: findings and figures on the left, a chart and a table on the right. */
function spread(sheet: Sheet, box: Box) {
  const g = sheet.g;
  const gap = g * 5;
  const pageW = Math.min((box.w - gap) / 2 * 0.94, g * 64);
  const h = Math.min(box.h * 0.94, g * 56);
  const y = box.y + (box.h - h) / 2;
  const left = box.x + (box.w - pageW * 2 - gap) / 2;
  const right = left + pageW + gap;
  const p = g * 4;
  sheet.frame(left, y, pageW, h, 1);
  sheet.frame(right, y, pageW, h, 1);

  sheet.bold(left + p, y + p, pageW * 0.72);
  sheet.bold(left + p, y + p + g * 3, pageW * 0.46);
  sheet.text(left + p, y + p + g * 6, pageW * 0.4, 0);
  const reviewY = y + p + g * 9;
  sheet.frame(left + p, reviewY, pageW - p * 2, g * 6, 0);
  sheet.text(left + p + g * 2, reviewY + g * 2, pageW * 0.58, 1);
  sheet.text(left + p + g * 2, reviewY + g * 4, pageW * 0.46, 1);
  let lineY = reviewY + g * 9;
  for (let line = 0; line < 4; line++, lineY += g * 2) sheet.text(left + p, lineY, line === 3 ? pageW * 0.4 : pageW - p * 2, 1);
  const tileW = (pageW - p * 2 - g * 3) / 4;
  const tilesY = lineY + g;
  for (let i = 0; i < 4; i++) {
    const tx = left + p + i * (tileW + g);
    sheet.frame(tx, tilesY, tileW, g * 7, 0);
    sheet.text(tx + g * 1.5, tilesY + g * 2, tileW * 0.4, 1);
    sheet.bold(tx + g * 1.5, tilesY + g * 4, tileW * 0.6, 2);
  }

  sheet.bold(right + p, y + p, pageW * 0.42);
  sheet.text(right + p, y + p + g * 3, pageW * 0.7, 1);
  const chartTop = y + p + g * 6;
  const chartBottom = chartTop + g * 18;
  sheet.row(right + p, chartBottom, pageW - p * 2, 1);
  const pairs = [[9860, 8120], [5240, 5060], [3540, 3320]];
  const groupW = (pageW - p * 2) / 3;
  pairs.forEach(([current, previous], i) => {
    const gx = right + p + i * groupW + groupW * 0.2;
    const barW = groupW * 0.24;
    const heightOf = (amount: number) => (amount / 9860) * (chartBottom - chartTop - g * 2);
    sheet.fill(gx, chartBottom - g - heightOf(current), barW, heightOf(current), 2);
    sheet.fill(gx + barW + g, chartBottom - g - heightOf(previous), barW, heightOf(previous), 0);
    sheet.text(gx, chartBottom + g * 2, groupW * 0.5, 1);
  });
  const tableY = chartBottom + g * 6;
  for (let row = 0; row < 5; row++) {
    const ry = tableY + row * g * 3;
    const tone = row === 4 ? 2 : 1;
    sheet.text(right + p, ry, pageW * 0.22, tone);
    for (let col = 0; col < 3; col++) sheet.text(right + p + pageW * (0.4 + col * 0.18), ry, pageW * 0.1, tone);
    if (row < 4) sheet.rule(right + p, ry + g * 1.5, pageW - p * 2, 0);
  }
}

/** A quarter of weekly sales: the line, a halftone area under it, and the latest week marked. */
function chart(sheet: Sheet, box: Box) {
  const g = sheet.g;
  const w = Math.min(box.w * 0.9, g * 140);
  const h = Math.min(box.h * 0.82, g * 58);
  const x = box.x + (box.w - w) / 2;
  const y = box.y + (box.h - h) / 2;
  sheet.bold(x, y, w * 0.16, 3);
  sheet.text(x, y + g * 4, w * 0.07, 1);
  const top = y + g * 9;
  const bottom = y + h;
  for (let i = 0; i < 3; i++) sheet.rule(x, top + ((bottom - top) * i) / 3, w, 0);
  sheet.row(x, bottom, w, 1);
  const values = quarter.map((week) => week.sales);
  const min = Math.min(...values) * 0.94;
  const max = Math.max(...values) * 1.02;
  const valueY = (px: number) => {
    const position = Math.min(values.length - 1, Math.max(0, ((px - x) / w) * (values.length - 1)));
    const i = Math.min(values.length - 2, Math.floor(position));
    const value = values[i] + (values[i + 1] - values[i]) * (position - i);
    return bottom - g * 2 - ((value - min) / (max - min)) * (bottom - top - g * 4);
  };
  // The line: one point per lattice column, with the steps between columns filled in.
  let previous: number | null = null;
  for (let px = x; px <= x + w + 0.01; px += g) {
    const ly = Math.round(valueY(px) / g) * g;
    if (previous !== null && Math.abs(ly - previous) > g) {
      const stepY = ly > previous ? g : -g;
      for (let fill = previous + stepY; Math.abs(fill - ly) > 0.5; fill += stepY) sheet.dot(px - g, fill, 2);
    }
    sheet.dot(px, ly, 2);
    sheet.dot(px, ly + g, 2);
    // A halftone area under the line: every other point, lighter further down.
    let depth = 0;
    for (let py = ly + g * 3; py < bottom - g * 0.5; py += g, depth++) {
      const column = Math.round((px - x) / g);
      const rowIndex = Math.round((py - y) / g);
      if ((column + rowIndex) % 2 === 0) sheet.dot(px, py, depth < 4 ? 1 : 0);
    }
    previous = ly;
  }
  // The latest week: a solid marker at the end of the line.
  const lastY = Math.round(valueY(x + w) / g) * g;
  sheet.fill(x + w - g, lastY - g, g * 2, g * 2, 2);
}

/** Each section's share of the week's sales as a ring, with the total in the middle and a legend. */
function donut(sheet: Sheet, box: Box) {
  const g = sheet.g;
  const sales = [9860, 5240, 3540];
  const total = sales.reduce((sum, value) => sum + value, 0);
  const tones = [2, 1, 0];
  const outer = Math.round(Math.min(box.h * 0.4, box.w * 0.22) / g) * g;
  const inner = outer * 0.6;
  const legendW = Math.min(box.w * 0.34, g * 60);
  const w = outer * 2 + g * 10 + legendW;
  const cx = box.x + (box.w - w) / 2 + outer;
  const cy = box.y + box.h / 2;
  const starts: number[] = [];
  let from = -Math.PI / 2;
  for (const value of sales) {
    starts.push(from);
    from += (value / total) * Math.PI * 2;
  }
  for (let px = cx - outer; px <= cx + outer; px += g) {
    for (let py = cy - outer; py <= cy + outer; py += g) {
      const distance = Math.hypot(px - cx, py - cy);
      if (distance < inner || distance > outer) continue;
      let angle = Math.atan2(py - cy, px - cx);
      if (angle < -Math.PI / 2) angle += Math.PI * 2;
      const index = starts.findLastIndex((start) => angle >= start);
      const edge = Math.min(Math.abs(angle - starts[index]), index + 1 < starts.length ? Math.abs(starts[index + 1] - angle) : Infinity);
      // A small gap where one share meets the next.
      if (edge * distance < g * 0.9) continue;
      sheet.dot(px, py, tones[index]);
    }
  }
  sheet.bold(cx - inner * 0.48, cy - g, inner * 0.96, 3);
  sheet.text(cx - inner * 0.3, cy + g * 3, inner * 0.6, 1);
  const lx = cx + outer + g * 10;
  sheet.bold(lx, cy - g * 12, legendW * 0.5, 2);
  sales.forEach((_, i) => {
    const ry = cy - g * 4 + i * g * 5;
    sheet.fill(lx, ry - g, g * 2, g * 2, tones[i]);
    sheet.text(lx + g * 4, ry, legendW * 0.36, 1);
    sheet.bold(lx + legendW - g * 12, ry - g * 0.5, g * 12, 2);
  });
  sheet.rule(lx, cy + g * 12, legendW, 0);
  sheet.text(lx, cy + g * 15, legendW * 0.62, 1);
}

type Layout = (sheet: Sheet, box: Box) => void;
const layouts: Layout[] = [widget, spread, chart, donut];

/** The lattice spacing for a field of this size. */
const latticeOf = (width: number, height: number) => Math.round(Math.max(5, Math.min(8, Math.min(width / 122, height / 68))));

function build(layout: Layout, width: number, height: number, seed: number): Target[] {
  const g = latticeOf(width, height);
  const margin = Math.round(Math.min(48, width * 0.04));
  const sheet = new Sheet(g, margin, margin, random(seed));
  layout(sheet, { x: margin, y: margin, w: width - margin * 2, h: height - margin * 2 });
  return sheet.points;
}

export function DotField({ className = "" }: { className?: string }) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const reduced = useReducedMotion();

  useEffect(() => {
    const element = canvas.current;
    const holder = wrap.current;
    const context = element?.getContext("2d");
    if (!element || !holder || !context) return;
    let width = 0;
    let height = 0;
    let dots: Dot[] = [];
    let current = 0;
    let changedAt = 0;
    let frame = 0;
    let wake = 0;
    let running = false;
    let last = 0;
    let dirty = true;
    const pointer = { x: -9999, y: -9999 };

    /** Points the dots at layout `index`. Dots the layout does not need are hidden in place. */
    const aim = (index: number, now: number) => {
      const targets = build(layouts[index], width, height, 11 + index).sort((a, b) => a.x - b.x || a.y - b.y);
      // Dots and targets are both taken left to right, so each dot moves a short way.
      const order = [...dots].sort((a, b) => a.x - b.x || a.y - b.y);
      const used = new Set<number>();
      targets.forEach((target, k) => {
        const i = Math.floor((k * order.length) / targets.length);
        used.add(i);
        const dot = order[i];
        dot.tx = target.x;
        dot.ty = target.y;
        dot.ta = TONES[target.tone];
      });
      order.forEach((dot, i) => {
        if (!used.has(i)) {
          // Not needed for this layout: it fades out where it is.
          dot.tx = dot.x;
          dot.ty = dot.y;
          dot.ta = 0;
        }
        // The pass sweeps from left to right, so each dot waits by how far right its target is.
        dot.delay = now + (dot.tx / Math.max(1, width)) * 800;
      });
      current = index;
      changedAt = now;
      dirty = true;
    };

    const resize = () => {
      const box = holder.getBoundingClientRect();
      // The observer also reports the size it starts with; only a real change redraws the picture.
      if (box.width === width && box.height === height) return;
      width = box.width;
      height = box.height;
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      element.width = Math.round(width * ratio);
      element.height = Math.round(height * ratio);
      element.style.width = `${width}px`;
      element.style.height = `${height}px`;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      const count = Math.max(...layouts.map((layout, i) => build(layout, width, height, 11 + i).length));
      if (dots.length !== count) {
        const first = build(layouts[current], width, height, 11 + current);
        dots = Array.from({ length: count }, (_, i) => {
          // Start where the first layout puts them, so the page opens on a finished picture.
          const target = first[i % first.length];
          return { x: target.x, y: target.y, vx: 0, vy: 0, tx: target.x, ty: target.y, alpha: 0, ta: 0, delay: 0 };
        });
      }
      aim(current, performance.now());
    };

    const draw = () => {
      context.clearRect(0, 0, width, height);
      const radius = Math.max(1.05, Math.min(1.45, width / 760));
      // One path per tone step, so a frame is a handful of fills.
      const buckets = new Map<number, Path2D>();
      for (const dot of dots) {
        const level = Math.round(Math.min(1, dot.alpha) * 20);
        if (level <= 0) continue;
        let path = buckets.get(level);
        if (!path) buckets.set(level, (path = new Path2D()));
        path.moveTo(dot.x + radius, dot.y);
        path.arc(dot.x, dot.y, radius, 0, Math.PI * 2);
      }
      for (const [level, path] of buckets) {
        context.fillStyle = `rgba(${INK},${(level / 20).toFixed(3)})`;
        context.fill(path);
      }
    };

    const step = (now: number) => {
      const dt = Math.min(2.5, last ? (now - last) / 16.67 : 1);
      last = now;
      if (now - changedAt > HOLD_MS) aim((current + 1) % layouts.length, now);
      let moving = false;
      for (const dot of dots) {
        let ax = 0;
        let ay = 0;
        const arrived = now >= dot.delay;
        if (arrived) {
          ax = (dot.tx - dot.x) * 0.07;
          ay = (dot.ty - dot.y) * 0.07;
        }
        const dx = dot.x - pointer.x;
        const dy = dot.y - pointer.y;
        const distance = Math.hypot(dx, dy);
        if (distance < 70 && distance > 0.01) {
          const push = (1 - distance / 70) ** 2 * 1.6;
          ax += (dx / distance) * push;
          ay += (dy / distance) * push;
        }
        const damping = 0.8 ** dt;
        dot.vx = (dot.vx + ax * dt) * damping;
        dot.vy = (dot.vy + ay * dt) * damping;
        dot.x += dot.vx * dt;
        dot.y += dot.vy * dt;
        // In flight a dot is lighter; it takes its full tone once it is nearly in place.
        const away = Math.hypot(dot.tx - dot.x, dot.ty - dot.y);
        const goal = arrived ? dot.ta * (away > 6 ? 0.55 : 1) : dot.alpha;
        dot.alpha += (goal - dot.alpha) * 0.12 * dt;
        if (Math.abs(dot.vx) + Math.abs(dot.vy) > 0.02 || Math.abs(goal - dot.alpha) > 0.004 || away > 0.3) moving = true;
        else {
          // Settled exactly on its lattice point, so the picture is crisp at rest.
          dot.x = dot.tx;
          dot.y = dot.ty;
        }
      }
      if (moving || dirty) {
        draw();
        dirty = moving;
      }
      if (!running) return;
      if (!moving) {
        // Nothing to draw until the next pass: no frames until then.
        running = false;
        frame = 0;
        wake = window.setTimeout(start, Math.max(0, changedAt + HOLD_MS - performance.now()));
        return;
      }
      frame = window.requestAnimationFrame(step);
    };

    function start() {
      window.clearTimeout(wake);
      if (running || reduced) return;
      running = true;
      last = 0;
      frame = window.requestAnimationFrame(step);
    }
    const stop = () => {
      running = false;
      window.clearTimeout(wake);
      if (frame) window.cancelAnimationFrame(frame);
    };

    resize();
    if (reduced) {
      for (const dot of dots) {
        dot.x = dot.tx;
        dot.y = dot.ty;
        dot.alpha = dot.ta;
      }
      draw();
    }

    const resizer = new ResizeObserver(() => {
      resize();
      if (reduced) {
        for (const dot of dots) {
          dot.x = dot.tx;
          dot.y = dot.ty;
          dot.alpha = dot.ta;
        }
        draw();
      }
    });
    resizer.observe(holder);
    let visible = false;
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible && document.visibilityState === "visible") start();
      else stop();
    });
    observer.observe(holder);
    const onVisibility = () => (visible && document.visibilityState === "visible" ? start() : stop());
    document.addEventListener("visibilitychange", onVisibility);
    const onMove = (event: PointerEvent) => {
      const box = holder.getBoundingClientRect();
      pointer.x = event.clientX - box.left;
      pointer.y = event.clientY - box.top;
      if (visible && document.visibilityState === "visible") start();
    };
    const onLeave = () => {
      pointer.x = -9999;
      pointer.y = -9999;
      // Pushed dots spring back.
      if (visible && document.visibilityState === "visible") start();
    };
    holder.addEventListener("pointermove", onMove);
    holder.addEventListener("pointerleave", onLeave);
    return () => {
      stop();
      resizer.disconnect();
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      holder.removeEventListener("pointermove", onMove);
      holder.removeEventListener("pointerleave", onLeave);
    };
  }, [reduced]);

  return (
    <div ref={wrap} className={className} aria-hidden="true">
      <canvas ref={canvas} className="block" />
    </div>
  );
}
