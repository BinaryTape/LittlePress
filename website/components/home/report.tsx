"use client";

import { type RefObject, useRef, useState } from "react";
import type { HomeCopy, Pair } from "./copy";
import { changeRate, toneOf } from "./figures";
import styles from "./home.module.css";
import { Proofs, SectionHeader } from "./margins";
import { clamp, easeOut, segment, settle, useReducedMotion, useScrollMeasure } from "./motion";
import { toneClass, Typed } from "./parts";

/*
 * The full weekly report, centred on the page and written out as it scrolls into view: each block
 * starts writing when it reaches the lower part of the window and is finished by the time it has
 * moved up past it, so the writing stays just ahead of the reader. Scrolling back up un-writes the
 * blocks below the line. The widget's action above glides the page down through it. Two more pages
 * lie under it, and on wide screens its sections are listed beside it, each marked once written.
 */

const BLOCKS = 13;

/** How far each block has been written, from where it sits in the window. */
function useWriting(reduced: boolean) {
  const blocks = useRef<(HTMLElement | null)[]>([]);
  const [written, setWritten] = useState<number[]>(() => Array(BLOCKS).fill(0));
  useScrollMeasure(() => {
    const line = window.innerHeight * 0.88;
    const next = blocks.current.map((element) => {
      if (!element) return 0;
      const box = element.getBoundingClientRect();
      return clamp((line - box.top) / Math.max(110, box.height * 1.15));
    });
    setWritten((previous) => (previous.every((value, i) => Math.abs(value - next[i]) < 0.002) ? previous : next));
  });
  const bind = (i: number) => (element: HTMLElement | null) => {
    blocks.current[i] = element;
  };
  return { written: reduced ? Array<number>(BLOCKS).fill(1) : written, bind, blocks };
}

function SectionHead({ title, text, t, caret }: { title: string; text: string; t: number; caret: boolean }) {
  return (
    <>
      <h4 className="text-[19px] font-semibold tracking-[-0.015em] max-md:text-[16px]">
        <Typed text={title} shown={segment(t, 0, 0.3)} caret={caret && t < 0.3} />
      </h4>
      <p className="mt-2.5 text-[15.5px] leading-[1.85] text-[var(--ink-soft)] max-md:text-[13.5px]">
        <Typed text={text} shown={segment(t, 0.3, 1)} caret={caret && t >= 0.3} />
      </p>
    </>
  );
}

function GroupedBars({ groups, legend, label, t }: { groups: Pair[]; legend: [string, string]; label: (n: number) => string; t: number }) {
  const max = Math.max(...groups.flatMap((group) => [group.current, group.previous]));
  return (
    <div>
      <div className="flex justify-end gap-4 text-[12px] text-[var(--ink-muted)]" style={settle(segment(t, 0, 0.2), 6)}>
        <span className="flex items-center gap-1.5"><i className="size-2 rounded-[2px] bg-[var(--ink)]" />{legend[0]}</span>
        <span className="flex items-center gap-1.5"><i className="size-2 rounded-[2px] bg-[var(--bar-muted)]" />{legend[1]}</span>
      </div>
      <div className="mt-3 grid h-[220px] grid-cols-3 items-end gap-6 border-b border-[var(--rule)] px-2 max-md:h-[170px] max-md:gap-3 max-md:px-0">
        {groups.map((group, i) => {
          const grow = easeOut(segment(t, 0.1 + i * 0.16, 0.5 + i * 0.16));
          return (
            <div key={group.label} className="flex h-full items-end justify-center gap-1.5">
              {[group.current, group.previous].map((amount, j) => (
                <div key={j} className="flex h-full w-[38%] max-w-[44px] flex-col items-center justify-end">
                  <span className={`mb-1.5 text-[11.5px] tabular-nums max-md:text-[10px] ${j === 0 ? "text-[var(--ink)]" : "text-[var(--ink-muted)]"}`} style={{ opacity: grow }}>
                    {label(amount)}
                  </span>
                  <span
                    className={`block w-full origin-bottom rounded-t-[3px] ${j === 0 ? "bg-[var(--ink)]" : "bg-[var(--bar-muted)]"}`}
                    style={{ height: `${(amount / max) * 78}%`, transform: `scaleY(${grow})` }}
                  />
                </div>
              ))}
            </div>
          );
        })}
      </div>
      <div className="mt-2 grid grid-cols-3 gap-6 px-2 text-center text-[12.5px] text-[var(--ink-mid)] max-md:gap-3 max-md:px-0 max-md:text-[11px]">
        {groups.map((group) => <span key={group.label}>{group.label}</span>)}
      </div>
    </div>
  );
}

function TransactionsTable({ table, count, t }: { table: HomeCopy["report"]["transactions"]; count: (n: number) => string; t: number }) {
  const rows = [...table.rows, table.total];
  return (
    <div className="text-[14px] tabular-nums max-md:text-[12px]">
      <div className="grid grid-cols-[1.5fr_1fr_1fr_1fr] border-b border-[var(--rule)] pb-2 text-[12.5px] text-[var(--ink-muted)] max-md:text-[11px]" style={settle(segment(t, 0, 0.2), 6)}>
        {table.head.map((head, i) => <span key={head} className={i === 0 ? "" : "text-right"}>{head}</span>)}
      </div>
      {rows.map((row, i) => {
        const total = i === rows.length - 1;
        return (
          <div
            key={row.label}
            className={`grid grid-cols-[1.5fr_1fr_1fr_1fr] py-2.5 ${total ? "font-semibold" : "border-b border-[var(--tint)]"}`}
            style={settle(segment(t, 0.12 + i * 0.16, 0.42 + i * 0.16), 8)}
          >
            <span>{row.label}</span>
            <span className="text-right">{count(row.current)}</span>
            <span className="text-right text-[var(--ink-muted)]">{count(row.previous)}</span>
            <span className={`text-right ${toneClass[toneOf(row.current, row.previous)]}`}>{changeRate(row.current, row.previous)}</span>
          </div>
        );
      })}
    </div>
  );
}

/** Last week and this week on one scale: the dot slides from where it was to where it is now. */
function Shift({ pairs, legend, money, t }: { pairs: Pair[]; legend: [string, string]; money: (n: number) => string; t: number }) {
  const max = Math.max(...pairs.flatMap((pair) => [pair.current, pair.previous])) * 1.08;
  return (
    <div className="grid gap-6">
      <div className="flex justify-end gap-4 text-[12px] text-[var(--ink-muted)]" style={settle(segment(t, 0, 0.2), 6)}>
        <span className="flex items-center gap-1.5"><i className="size-2.5 rounded-full border border-[var(--ink-muted)] bg-white" />{legend[0]}</span>
        <span className="flex items-center gap-1.5"><i className="size-2.5 rounded-full bg-[var(--ink)]" />{legend[1]}</span>
      </div>
      {pairs.map((pair, i) => {
        const move = easeOut(segment(t, 0.2 + i * 0.25, 0.65 + i * 0.25));
        const from = (pair.previous / max) * 100;
        const to = (pair.current / max) * 100;
        const at = from + (to - from) * move;
        return (
          <div key={pair.label} className="grid grid-cols-[88px_1fr_64px] items-center gap-4 max-md:grid-cols-[60px_1fr_52px] max-md:gap-2" style={settle(segment(t, 0.1 + i * 0.25, 0.3 + i * 0.25), 6)}>
            <span className="text-[13.5px] text-[var(--ink-soft)] max-md:text-[12px]">{pair.label}</span>
            <div className="relative h-10">
              <span className="absolute top-1/2 right-0 left-0 h-px bg-[var(--rule)]" />
              <span className="absolute top-1/2 h-[2px] -translate-y-1/2 bg-[var(--ink)]" style={{ left: `${Math.min(from, at)}%`, width: `${Math.abs(at - from)}%` }} />
              <span className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border border-[var(--ink-muted)] bg-white" style={{ left: `${from}%` }} />
              <span className="absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--ink)]" style={{ left: `${at}%`, opacity: move > 0 ? 1 : 0 }} />
              <span className="absolute -top-1 -translate-x-1/2 text-[11.5px] whitespace-nowrap text-[var(--ink-muted)] tabular-nums max-md:text-[10px]" style={{ left: `${from}%` }}>{money(pair.previous)}</span>
              <span className="absolute -bottom-1 -translate-x-1/2 text-[11.5px] font-medium whitespace-nowrap tabular-nums max-md:text-[10px]" style={{ left: `${to}%`, opacity: move }}>{money(pair.current)}</span>
            </div>
            <span className={`text-right text-[13.5px] tabular-nums max-md:text-[12px] ${toneClass[toneOf(pair.current, pair.previous)]}`} style={{ opacity: move }}>
              {changeRate(pair.current, pair.previous)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** The report's sections beside it; each is marked once it has been written. */
function Contents({ label, items, onPick }: { label: string; items: { title: string; written: number }[]; onPick: (index: number) => void }) {
  return (
    <nav aria-label={label} className="sticky top-28 grid gap-4">
      {items.map((item, i) => (
        <button key={item.title} type="button" onClick={() => onPick(i)} className="group grid cursor-pointer grid-cols-[18px_1fr] items-baseline gap-2 text-left text-[12.5px] leading-snug">
          <span className="relative top-[-3px] block h-px w-full bg-[var(--rule)]">
            <span className="absolute inset-y-0 left-0 bg-[var(--ink)] transition-[width] duration-300" style={{ width: `${item.written * 100}%` }} />
          </span>
          <span className={`transition-colors duration-500 group-hover:text-[var(--ink)] ${item.written >= 1 ? "text-[var(--ink-soft)]" : "text-[var(--ink-faint)]"}`}>{item.title}</span>
        </button>
      ))}
    </nav>
  );
}

export function ReportScene({ copy, money, count, sectionRef }: {
  copy: HomeCopy["report"];
  money: (n: number) => string;
  count: (n: number) => string;
  sectionRef: RefObject<HTMLElement | null>;
}) {
  const reduced = useReducedMotion();
  const { written: w, bind, blocks } = useWriting(reduced);
  // The caret sits in the first block that is still being written.
  const writing = w.findIndex((value) => value > 0 && value < 1);
  const reviewItems = copy.review.length;
  const contents = [
    { title: copy.sales.title, block: 5 },
    { title: copy.transactions.title, block: 7 },
    { title: copy.profit.title, block: 9 },
    { title: copy.next.title, block: 11 },
  ];
  return (
    <section ref={sectionRef} className="relative px-6 pt-[clamp(72px,12vh,128px)] pb-[clamp(96px,16vh,160px)] max-md:px-3">
      <Proofs sheets={[{ side: "left", top: "34%", width: 230, height: 300, rotate: -7, past: 96, drift: 0.12, chart: true }, { side: "left", top: "68%", width: 200, height: 260, rotate: 4, past: 120, drift: 0.2 }]} />
      <SectionHeader heading={copy.heading} />
      <div className="relative mx-auto mt-[clamp(32px,6vh,64px)] grid max-w-[1240px] grid-cols-12 gap-6">
        <div className="relative col-span-8 col-start-3 max-xl:col-span-10 max-xl:col-start-2 max-md:col-span-12 max-md:col-start-1">
          <div className={`${styles.paper} absolute inset-0 translate-x-[-20px] translate-y-[16px] -rotate-[1.2deg] max-md:hidden`} aria-hidden="true" />
          <div className={`${styles.paper} absolute inset-0 translate-x-[14px] translate-y-[28px] rotate-[0.8deg] max-md:hidden`} aria-hidden="true" />
      <article className={`${styles.paper} relative w-full px-16 pt-16 pb-12 max-md:px-5 max-md:pt-8 max-md:pb-7`}>
        <h3 ref={bind(0)} className="text-[32px] leading-[1.2] font-semibold tracking-[-0.025em] max-md:text-[21px]">
          <Typed text={copy.title} shown={w[0]} caret={writing === 0} />
        </h3>
        <p ref={bind(1)} className="mt-3 text-[13.5px] text-[var(--ink-muted)] max-md:text-[12px]">
          <Typed text={copy.period} shown={w[1]} caret={writing === 1} />
        </p>

        <div ref={bind(2)} className="mt-8 rounded-lg border border-[#f1ddab] bg-[#fff9ef] px-5 py-4 max-md:mt-6 max-md:px-4 max-md:py-3" style={settle(segment(w[2], 0, 0.15), 8)}>
          <p className="text-[13.5px] font-semibold max-md:text-[12.5px]">{copy.reviewTitle}</p>
          <ul className="mt-1.5 grid list-disc gap-1 pl-5 text-[14px] leading-relaxed text-[var(--ink-soft)] max-md:text-[12.5px]">
            {copy.review.map((item, i) => {
              const t = segment(w[2], 0.15 + (i * 0.85) / reviewItems, 0.15 + ((i + 1) * 0.85) / reviewItems);
              return <li key={item} style={{ opacity: t > 0 ? 1 : 0 }}><Typed text={item} shown={t} caret={writing === 2 && t > 0 && t < 1} /></li>;
            })}
          </ul>
        </div>

        <p ref={bind(3)} className="mt-7 text-[16.5px] leading-[1.9] text-[var(--ink-soft)] max-md:mt-5 max-md:text-[14px]">
          <Typed text={copy.summary} shown={w[3]} caret={writing === 3} />
        </p>

        <div ref={bind(4)} className="mt-9 grid grid-cols-4 gap-px overflow-hidden rounded-lg border border-[var(--rule)] bg-[var(--rule)] max-md:mt-6 max-md:grid-cols-2">
          {copy.metrics.map((metric, i) => (
            <div key={metric.label} className="bg-white px-4 py-3.5 max-md:px-3 max-md:py-2.5">
              <div style={settle(segment(w[4], i * 0.18, i * 0.18 + 0.4), 8)}>
                <p className="text-[12.5px] text-[var(--ink-muted)] max-md:text-[11px]">{metric.label}</p>
                <p className="mt-1 text-[22px] font-semibold tracking-[-0.02em] tabular-nums max-md:text-[17px]">{metric.value}</p>
                <p className={`mt-0.5 text-[12.5px] tabular-nums max-md:text-[11px] ${toneClass[metric.tone]}`}>{metric.change}</p>
              </div>
            </div>
          ))}
        </div>

        <div ref={bind(5)} className="mt-14 max-md:mt-10">
          <SectionHead title={copy.sales.title} text={copy.sales.text} t={w[5]} caret={writing === 5} />
        </div>
        <div ref={bind(6)} className="mt-7 max-md:mt-5">
          <GroupedBars groups={copy.sales.groups} legend={copy.sales.legend} label={money} t={w[6]} />
        </div>

        <div ref={bind(7)} className="mt-14 max-md:mt-10">
          <SectionHead title={copy.transactions.title} text={copy.transactions.text} t={w[7]} caret={writing === 7} />
        </div>
        <div ref={bind(8)} className="mt-6 max-md:mt-4">
          <TransactionsTable table={copy.transactions} count={count} t={w[8]} />
        </div>

        <div ref={bind(9)} className="mt-14 max-md:mt-10">
          <SectionHead title={copy.profit.title} text={copy.profit.text} t={w[9]} caret={writing === 9} />
        </div>
        <div ref={bind(10)} className="mt-6 max-md:mt-4">
          <Shift pairs={copy.profit.pairs} legend={copy.profit.legend} money={money} t={w[10]} />
        </div>

        <div ref={bind(11)} className="mt-14 max-md:mt-10">
          <h4 className="text-[19px] font-semibold tracking-[-0.015em] max-md:text-[16px]">
            <Typed text={copy.next.title} shown={segment(w[11], 0, 0.2)} caret={writing === 11 && w[11] < 0.2} />
          </h4>
          <ol className="mt-3 grid gap-2 text-[15.5px] leading-[1.75] text-[var(--ink-soft)] max-md:text-[13.5px]">
            {copy.next.items.map((item, i) => {
              const t = segment(w[11], 0.2 + (i * 0.8) / copy.next.items.length, 0.2 + ((i + 1) * 0.8) / copy.next.items.length);
              return (
                <li key={item} className="grid grid-cols-[24px_1fr]" style={{ opacity: t > 0 ? 1 : 0 }}>
                  <span className="tabular-nums text-[var(--ink-muted)]">{i + 1}.</span>
                  <span><Typed text={item} shown={t} caret={writing === 11 && t > 0 && t < 1} /></span>
                </li>
              );
            })}
          </ol>
        </div>

        <p ref={bind(12)} className="mt-12 border-t border-[var(--rule-soft)] pt-4 text-[12.5px] text-[var(--ink-muted)] max-md:mt-8 max-md:text-[11px]">
          <Typed text={copy.footnote} shown={w[12]} caret={writing === 12} />
        </p>
      </article>
        </div>
        <aside className="col-span-2 pt-16 max-xl:hidden">
          <Contents
            label={copy.contents}
            items={contents.map((item) => ({ title: item.title, written: Math.max(w[item.block], 0) }))}
            onPick={(index) => blocks.current[contents[index].block]?.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "center" })}
          />
        </aside>
      </div>
    </section>
  );
}
