"use client";

import { useEffect, useRef, useState } from "react";
import type { HomeCopy } from "./copy";
import { changeRate } from "./figures";
import styles from "./home.module.css";
import { SectionHeader } from "./margins";
import { easeInOut, useFrameLoop, useInView, usePageVisible, useReducedMotion } from "./motion";
import { toneClass } from "./parts";

/*
 * Proofreading two copies of the same sheet. On the left are numbers a model typed itself, taken
 * unchanged from our 2026-09-19 gateway experiment, where a model wrote every number of a weekly
 * report from mock e-commerce data: the summary figures and table come from run 7a2ea276, the
 * chart from run 625750bf on the same data. On the right are that data's own numbers, with the
 * change worked out by the program. A printer's loupe goes back and forth between the two: on the
 * left it circles a number that does not match the data and says what the data has; on the right,
 * at the same place, it ticks the number and shows where in the data it came from.
 *
 * Both copies are drawn twice: once on the page and once magnified inside the loupe. The loupe and
 * the magnified copy are moved directly on each frame; marks are kept in state.
 */

const ZOOM = 2.1;

type Side = "model" | "press";

// Contribution profit (sales − refunds − cost of goods − variable fees − ad spend), in SGD, from
// the experiment's mock data.
const channels = [
  { name: "Instagram", previous: 7600, current: 6140 },
  { name: "TikTok", previous: 5280, current: 4060 },
  { name: "Google Search", previous: 9920, current: 9080 },
];
const previousTotal = channels.reduce((sum, channel) => sum + channel.previous, 0);
const currentTotal = channels.reduce((sum, channel) => sum + channel.current, 0);

type Mistake = { spot: string; typed: string; truth: (count: (n: number) => string) => string; path: string };

/** What the model wrote, where it differs from the data, in the order the loupe finds it. */
const mistakes: Mistake[] = [
  { spot: "total-previous", typed: "12,800", truth: (count) => count(previousTotal), path: "/totals/previous/contribution" },
  { spot: "total-change", typed: "+50.6%", truth: () => changeRate(currentTotal, previousTotal), path: "/totals/change/contribution" },
  { spot: "current-0", typed: "5,140", truth: (count) => count(channels[0].current), path: "/channels/0/current/contribution" },
  { spot: "current-1", typed: "3,360", truth: (count) => count(channels[1].current), path: "/channels/1/current/contribution" },
  { spot: "previous-2", typed: "6,320", truth: (count) => count(channels[2].previous), path: "/channels/2/previous/contribution" },
  { spot: "current-2", typed: "10,780", truth: (count) => count(channels[2].current), path: "/channels/2/current/contribution" },
  { spot: "bar-0", typed: "8,140", truth: (count) => count(channels[0].current), path: "/channels/0/current/contribution" },
];

// The model's chart drew Instagram's week at 8,140 and the rest from the data.
const modelBars = [8140, channels[1].current, channels[2].current];

const shown = (side: Side, spot: string, fallback: string) => (side === "model" ? mistakes.find((m) => m.spot === spot)?.typed ?? fallback : fallback);

type Rect = { x: number; y: number; w: number; h: number };

function Sheet({ side, copy, count }: { side: Side; copy: HomeCopy["figures"]; count: (n: number) => string }) {
  const id = (spot: string) => `${side}:${spot}`;
  const change = shown(side, "total-change", changeRate(currentTotal, previousTotal));
  const bars = side === "model" ? modelBars : channels.map((channel) => channel.current);
  const max = Math.max(...channels.map((channel) => channel.previous), ...bars);
  return (
    <div className={`${styles.sheet} px-7 pt-6 pb-7 max-md:px-4 max-md:pt-4 max-md:pb-5`}>
      <div className="flex items-baseline justify-between gap-4">
        <p className="text-[14px] font-semibold tracking-[-0.01em] max-md:text-[12.5px]">{copy.title}</p>
        <p className="shrink-0 text-[11.5px] text-[var(--ink-muted)] max-md:hidden">{copy.period}</p>
      </div>
      <div className="mt-4 grid grid-cols-3 divide-x divide-[var(--rule)] rounded-md border border-[var(--rule)] tabular-nums">
        <div className="px-3.5 py-2.5 max-md:px-2.5">
          <p className="text-[11.5px] text-[var(--ink-muted)]">{copy.kpi[0]}</p>
          <p className="mt-0.5 text-[18px] font-semibold tracking-[-0.02em] max-md:text-[14px]">{count(currentTotal)}</p>
        </div>
        <div className="px-3.5 py-2.5 max-md:px-2.5">
          <p className="text-[11.5px] text-[var(--ink-muted)]">{copy.kpi[1]}</p>
          <p className="mt-0.5 text-[18px] font-semibold tracking-[-0.02em] max-md:text-[14px]"><span data-spot={id("total-previous")}>{shown(side, "total-previous", count(previousTotal))}</span></p>
        </div>
        <div className="px-3.5 py-2.5 max-md:px-2.5">
          <p className="text-[11.5px] text-[var(--ink-muted)]">{copy.kpi[2]}</p>
          <p className={`mt-0.5 text-[18px] font-semibold tracking-[-0.02em] max-md:text-[14px] ${change.startsWith("+") ? toneClass.up : toneClass.down}`}>
            <span data-spot={id("total-change")}>{change}</span>
          </p>
        </div>
      </div>
      <table className="mt-5 w-full border-collapse text-[12.5px] tabular-nums max-md:text-[11px]">
        <thead>
          <tr className="border-b border-[var(--rule)] text-[var(--ink-muted)]">
            {copy.head.map((head, i) => <th key={head} className={`pb-2 font-normal ${i === 0 ? "text-left" : "text-right"}`}>{head}</th>)}
          </tr>
        </thead>
        <tbody>
          {channels.map((channel, i) => (
            <tr key={channel.name} className="border-b border-[var(--rule-soft)]">
              <td className="py-[7px] text-left text-[var(--ink-soft)]">{channel.name}</td>
              <td className="text-right"><span data-spot={id(`previous-${i}`)}>{shown(side, `previous-${i}`, count(channel.previous))}</span></td>
              <td className="text-right"><span data-spot={id(`current-${i}`)}>{shown(side, `current-${i}`, count(channel.current))}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-6 flex justify-end gap-3 text-[11px] text-[var(--ink-muted)] max-md:mt-4">
        <span className="flex items-center gap-1.5"><i className="size-2 rounded-[2px] bg-[var(--bar-muted)]" />{copy.legend[0]}</span>
        <span className="flex items-center gap-1.5"><i className="size-2 rounded-[2px] bg-[var(--ink)]" />{copy.legend[1]}</span>
      </div>
      <div className="mt-2 grid h-[118px] grid-cols-3 items-end gap-6 border-b border-[var(--rule)] max-md:h-[92px] max-md:gap-3">
        {channels.map((channel, i) => (
          <div key={channel.name} className="flex h-full items-end justify-center gap-1.5">
            <span className="block w-[34%] max-w-[30px] rounded-t-[2px] bg-[var(--bar-muted)]" style={{ height: `${(channel.previous / max) * 76}%` }} />
            <div className="relative flex h-full w-[34%] max-w-[30px] flex-col justify-end">
              <span
                data-spot={id(`bar-${i}`)}
                className="absolute left-1/2 -translate-x-1/2 text-[10px] whitespace-nowrap tabular-nums text-[var(--ink-soft)]"
                style={{ bottom: `calc(${(bars[i] / max) * 76}% + 3px)` }}
              >
                {count(bars[i])}
              </span>
              <span className="block rounded-t-[2px] bg-[var(--ink)]" style={{ height: `${(bars[i] / max) * 76}%` }} />
            </div>
          </div>
        ))}
      </div>
      <div className="mt-2 grid grid-cols-3 gap-6 text-center text-[11px] text-[var(--ink-muted)] max-md:gap-3 max-md:text-[10px]">
        {channels.map((channel) => <span key={channel.name}>{channel.name}</span>)}
      </div>
    </div>
  );
}

/** Red rings on the model's mistakes and ticks beside the data's numbers, once the loupe has found them. */
function Marks({ found, rects }: { found: string[]; rects: Record<string, Rect> }) {
  return (
    <div className="pointer-events-none absolute inset-0" aria-hidden="true">
      {found.map((key) => {
        const rect = rects[key];
        if (!rect) return null;
        if (key.startsWith("model:")) {
          return (
            <span
              key={key}
              className={`${styles.proofCircle} absolute rounded-[50%] border-[1.5px] border-[#c4320a]`}
              style={{ left: rect.x - 9, top: rect.y - 6, width: rect.w + 18, height: rect.h + 12 }}
            />
          );
        }
        return (
          <svg key={key} className={`${styles.proofTick} absolute`} width="12" height="12" viewBox="0 0 12 12" style={{ left: rect.x + rect.w + 4, top: rect.y + rect.h / 2 - 6 }}>
            <path d="M2 6.5l2.6 2.5L10 3.5" fill="none" stroke="#21683d" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        );
      })}
    </div>
  );
}

function Content({ copy, count, found, rects }: { copy: HomeCopy["figures"]; count: (n: number) => string; found: string[]; rects: Record<string, Rect> }) {
  return (
    <div className="relative grid grid-cols-2 gap-8 max-md:grid-cols-1 max-md:gap-6">
      {(["model", "press"] as const).map((side, i) => (
        <div key={side}>
          <Sheet side={side} copy={copy} count={count} />
          <p className="mt-4 text-[13px] leading-relaxed text-[var(--ink-mid)] max-md:mt-3 max-md:text-[12px]">{copy.captions[i]}</p>
        </div>
      ))}
      <Marks found={found} rects={rects} />
    </div>
  );
}

export function ProofScene({ copy, count }: { copy: HomeCopy["figures"]; count: (n: number) => string }) {
  const stage = useRef<HTMLDivElement>(null);
  const base = useRef<HTMLDivElement>(null);
  const lens = useRef<HTMLDivElement>(null);
  const zoomed = useRef<HTMLDivElement>(null);
  const tag = useRef<HTMLDivElement>(null);
  const inView = useInView(stage, "80px");
  const visible = usePageVisible();
  const reduced = useReducedMotion();
  const [width, setWidth] = useState(0);
  const [rects, setRects] = useState<Record<string, Rect>>({});
  const [found, setFound] = useState<string[]>([]);
  const [showing, setShowing] = useState<{ side: Side; mistake: Mistake } | null>(null);
  const motion = useRef({ x: 0, y: 0, fromX: 0, fromY: 0, step: -1, moving: false, since: 0, pointer: null as { x: number; y: number } | null });
  const radius = width && width < 640 ? 52 : 80;
  // Each mistake is visited twice: on the model's sheet, then on the data's.
  const steps = mistakes.flatMap((mistake) => [{ side: "model" as const, mistake }, { side: "press" as const, mistake }]);

  // Where every checked number sits, measured again whenever the stage changes size.
  useEffect(() => {
    const root = base.current;
    if (!root) return;
    const measure = () => {
      const box = root.getBoundingClientRect();
      const next: Record<string, Rect> = {};
      root.querySelectorAll<HTMLElement>("[data-spot]").forEach((element) => {
        const r = element.getBoundingClientRect();
        next[element.dataset.spot!] = { x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height };
      });
      setRects(next);
      setWidth(box.width);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, []);

  const centre = (key: string) => {
    const rect = rects[key];
    return rect ? { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 } : null;
  };

  const place = (x: number, y: number) => {
    const m = motion.current;
    m.x = x;
    m.y = y;
    if (lens.current) lens.current.style.transform = `translate(${x - radius}px, ${y - radius}px)`;
    if (zoomed.current) zoomed.current.style.transform = `translate(${radius - x * ZOOM}px, ${radius - y * ZOOM}px) scale(${ZOOM})`;
    if (tag.current) {
      const flip = x + radius + 240 > width;
      tag.current.style.transform = flip
        ? `translate(calc(${x - radius * 0.72}px - 100%), ${y + radius * 0.72}px)`
        : `translate(${x + radius * 0.72}px, ${y + radius * 0.72}px)`;
    }
  };

  // With reduced motion every mark is shown at once and the loupe rests on the first mistake.
  useEffect(() => {
    const first = centre(`model:${mistakes[0].spot}`);
    if (!first) return;
    place(first.x, first.y);
    if (reduced) {
      setFound(steps.map((step) => `${step.side}:${step.mistake.spot}`));
      setShowing({ side: "model", mistake: mistakes[0] });
    }
  }, [rects, reduced]);

  useFrameLoop((now) => {
    const m = motion.current;
    if (m.pointer) {
      place(m.x + (m.pointer.x - m.x) * 0.22, m.y + (m.pointer.y - m.y) * 0.22);
      let nearest: { side: Side; mistake: Mistake } | null = null;
      let best = 30;
      for (const step of steps) {
        const at = centre(`${step.side}:${step.mistake.spot}`);
        if (!at) continue;
        const distance = Math.hypot(at.x - m.x, at.y - m.y);
        if (distance < best) {
          best = distance;
          nearest = step;
        }
      }
      setShowing((current) => (current?.side === nearest?.side && current?.mistake === nearest?.mistake ? current : nearest));
      return;
    }
    if (!m.since) m.since = now;
    const dwell = m.step === steps.length - 1 ? 3200 : 1500;
    if (!m.moving && now - m.since > dwell) {
      m.step += 1;
      if (m.step >= steps.length) {
        // Start over on a clean proof.
        m.step = 0;
        setFound([]);
      }
      m.fromX = m.x;
      m.fromY = m.y;
      m.moving = true;
      m.since = now;
      setShowing(null);
    }
    if (m.moving) {
      const step = steps[m.step];
      const target = centre(`${step.side}:${step.mistake.spot}`);
      if (!target) return;
      const t = Math.min(1, (now - m.since) / 900);
      const e = easeInOut(t);
      place(m.fromX + (target.x - m.fromX) * e, m.fromY + (target.y - m.fromY) * e);
      if (t >= 1) {
        m.moving = false;
        m.since = now;
        setShowing(step);
        setFound((list) => [...list, `${step.side}:${step.mistake.spot}`]);
      }
    }
  }, inView && visible && !reduced && width > 0);

  return (
    <section className="relative px-6 py-[clamp(96px,16vh,160px)] max-md:px-3">
      <SectionHeader heading={copy.heading} lead={copy.lead} />
      <div
        ref={stage}
        className="relative mx-auto mt-[clamp(40px,7vh,72px)] max-w-[1240px] touch-pan-y"
        onPointerMove={(event) => {
          if (event.pointerType !== "mouse") return;
          const box = event.currentTarget.getBoundingClientRect();
          motion.current.pointer = { x: event.clientX - box.left, y: event.clientY - box.top };
        }}
        onPointerLeave={() => {
          motion.current.pointer = null;
          motion.current.since = 0;
        }}
      >
        <div ref={base}>
          <Content copy={copy} count={count} found={found} rects={rects} />
        </div>
        <div
          ref={lens}
          className={`${styles.lens} pointer-events-none absolute top-0 left-0 overflow-hidden rounded-full`}
          style={{ width: radius * 2, height: radius * 2, opacity: width ? 1 : 0 }}
          aria-hidden="true"
        >
          <div ref={zoomed} className="absolute top-0 left-0 origin-top-left bg-[var(--page)]" style={{ width }}>
            <Content copy={copy} count={count} found={found} rects={rects} />
          </div>
          <span className={styles.reticle} />
        </div>
        <div ref={tag} className="pointer-events-none absolute top-0 left-0 z-10 transition-opacity duration-300" style={{ opacity: showing ? 1 : 0 }} aria-hidden="true">
          {showing ? (
            showing.side === "model" ? (
              <div className="rounded-md bg-[#a33232] px-3 py-2 text-[12px] leading-[1.5] whitespace-nowrap text-white shadow-[0_8px_24px_-8px_rgb(0_0_0/0.4)] max-md:px-2 max-md:py-1.5 max-md:text-[10.5px]">
                {copy.dataSays} <span className="font-semibold tabular-nums">{showing.mistake.truth(count)}</span>
              </div>
            ) : (
              <div className="rounded-md bg-[var(--ink)] px-3 py-2 font-mono text-[11.5px] leading-[1.55] whitespace-nowrap text-white shadow-[0_8px_24px_-8px_rgb(0_0_0/0.4)] max-md:px-2 max-md:py-1.5 max-md:text-[9.5px]">
                <p className="text-[var(--ink-faint)]">{showing.mistake.path}</p>
                <p>= {showing.mistake.truth(count)}</p>
              </div>
            )
          ) : null}
        </div>
      </div>
    </section>
  );
}
