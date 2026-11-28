"use client";

import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { AnswerBlock, HomeCopy } from "./copy";
import styles from "./home.module.css";
import { segment, settle, useInView, useReducedMotion, useScrollProgress } from "./motion";
import { Grow, Marked, MetricCells, plainLength } from "./parts";

/*
 * Two identical chat windows asked the same question. On the left the answer arrives as text and
 * keeps going until the window has to scroll; on the right LittlePress sets the same answer as a
 * widget that is complete at a glance. The stage stays pinned while the reader scrolls, and the
 * scroll position drives both answers, so scrolling back up rewinds them. The widget's action
 * writes the full report further down the page.
 */

function ChatWindow({ app, placeholder, question, children }: { app: string; placeholder: string; question: string; children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [offset, setOffset] = useState(0);
  // Like a chat, the newest part of the answer stays in view once it outgrows the window.
  useLayoutEffect(() => {
    if (body.current && content.current) setOffset(Math.max(0, content.current.scrollHeight - body.current.clientHeight));
  });
  return (
    <div className={`${styles.window} flex min-w-0 flex-col`}>
      <div className="relative flex h-10 shrink-0 items-center justify-center border-b border-[var(--rule-soft)] max-md:h-8">
        <span className="absolute left-4 flex gap-1.5" aria-hidden="true">
          <i className="size-2.5 rounded-full bg-[var(--rule)] max-md:size-2" />
          <i className="size-2.5 rounded-full bg-[var(--rule)] max-md:size-2" />
          <i className="size-2.5 rounded-full bg-[var(--rule)] max-md:size-2" />
        </span>
        <span className="text-[12.5px] text-[var(--ink-muted)] max-md:text-[11.5px]">{app}</span>
      </div>
      <div
        ref={body}
        className="relative h-[clamp(280px,calc(100svh-360px),500px)] overflow-hidden max-md:h-[calc(50svh-108px)]"
        style={offset > 0 ? { maskImage: "linear-gradient(to bottom, transparent, #000 64px)" } : undefined}
      >
        <div ref={content} className="px-5 pt-5 pb-5 transition-transform duration-300 ease-out max-md:px-3.5 max-md:pt-3.5 max-md:pb-3" style={{ transform: `translateY(${-offset}px)` }}>
          <div className="flex justify-end">
            <p className={`${styles.questionBubble} max-w-[85%] px-4 py-2.5 text-[14.5px] leading-snug max-md:px-3 max-md:py-2 max-md:text-[13px]`}>{question}</p>
          </div>
          <div className="mt-4 max-md:mt-3">{children}</div>
        </div>
      </div>
      <div className="shrink-0 px-4 pb-4 max-md:hidden">
        <div className="flex h-11 items-center justify-between rounded-full border border-[var(--rule)] pr-1.5 pl-4 text-[13.5px] text-[var(--ink-faint)]">
          {placeholder}
          <span className="flex size-8 items-center justify-center rounded-full bg-[var(--rule)] text-white" aria-hidden="true">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M8 13V3.5M4 7.5l4-4 4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </span>
        </div>
      </div>
    </div>
  );
}

/** The chat answer as plain text, written out as far as `shown`, with a caret where it is writing. */
function PlainAnswer({ blocks, shown }: { blocks: AnswerBlock[]; shown: number }) {
  const lengths = blocks.map((block) => (block.kind === "p" ? plainLength(block.text) : block.items.reduce((sum, item) => sum + plainLength(item), 0)));
  const total = lengths.reduce((sum, length) => sum + length, 0);
  let left = Math.round(total * shown);
  const streaming = shown > 0 && shown < 1;
  const caret = <span className={styles.caret} aria-hidden="true" />;
  const text = "text-[14.5px] leading-[1.8] text-[var(--ink-soft)] max-md:text-[12.5px] max-md:leading-[1.7]";
  return (
    <div className="grid gap-3 max-md:gap-2">
      {blocks.map((block, i) => {
        if (left <= 0) return null;
        const budget = left;
        left -= lengths[i];
        const writing = streaming && left <= 0;
        if (block.kind === "p") {
          return (
            <p key={i} className={text}>
              <Marked text={block.text} limit={budget} />
              {writing ? caret : null}
            </p>
          );
        }
        let itemLeft = budget;
        return (
          <ul key={i} className={`${text} grid list-disc gap-1 pl-5`}>
            {block.items.map((item, j) => {
              if (itemLeft <= 0) return null;
              const itemBudget = itemLeft;
              itemLeft -= plainLength(item);
              return (
                <li key={j}>
                  <Marked text={item} limit={itemBudget} />
                  {writing && itemLeft <= 0 ? caret : null}
                </li>
              );
            })}
          </ul>
        );
      })}
    </div>
  );
}

function WidgetAnswer({ widget, p, onWrite }: { widget: HomeCopy["compare"]["widget"]; p: number; onWrite: () => void }) {
  const max = Math.max(...widget.bars.map((bar) => bar.amount));
  const ready = p >= 0.6;
  return (
    <div className="rounded-xl border border-[var(--rule)] bg-white px-5 pt-4 pb-3 max-md:px-3.5 max-md:pt-3 max-md:pb-2" style={settle(segment(p, 0.04, 0.1), 10)}>
      <Grow t={segment(p, 0.08, 0.14)} className="pb-3 max-md:pb-2">
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-[15px] font-semibold tracking-[-0.01em] max-md:text-[13.5px]">{widget.title}</p>
          <p className="shrink-0 text-[12px] text-[var(--ink-muted)] max-md:text-[11px]">{widget.period}</p>
        </div>
      </Grow>
      <Grow t={segment(p, 0.14, 0.26)} className="pb-4 max-md:pb-2.5">
        <MetricCells metrics={widget.metrics} size="widget" />
      </Grow>
      {widget.bars.map((bar, i) => {
        const t = segment(p, 0.27 + i * 0.05, 0.36 + i * 0.05);
        return (
          <Grow key={bar.label} t={t} className="pb-2.5 max-md:pb-1.5">
            <div className="grid grid-cols-[96px_1fr_auto] items-center gap-3 text-[13px] max-md:grid-cols-[72px_1fr_auto] max-md:gap-2 max-md:text-[11.5px]">
              <span className="truncate text-[var(--ink-soft)]">{bar.label}</span>
              <span className="h-2 overflow-hidden rounded-full bg-[var(--tint)] max-md:h-1.5">
                <span className="block h-full origin-left rounded-full bg-[var(--ink)]" style={{ width: `${(bar.amount / max) * 100}%`, transform: `scaleX(${t})` }} />
              </span>
              <span className="w-[72px] text-right tabular-nums text-[var(--ink-soft)] max-md:w-[60px]">{bar.value}</span>
            </div>
          </Grow>
        );
      })}
      <Grow t={segment(p, 0.44, 0.5)} className="pt-1.5 pb-1 max-md:pt-1">
        <p className="rounded-md border border-[#f1ddab] bg-[#fff9ef] px-3 py-2 text-[12.5px] leading-relaxed text-[var(--ink-soft)] max-md:px-2.5 max-md:py-1.5 max-md:text-[11.5px]">{widget.note}</p>
      </Grow>
      <Grow t={segment(p, 0.5, 0.56)} className="pt-3 pb-1 max-md:pt-2">
        <button
          type="button"
          onClick={onWrite}
          className={`${styles.action} ${ready ? styles.actionReady : ""} inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full bg-[var(--ink)] pr-3.5 pl-4 text-[13px] text-white max-md:h-8 max-md:text-[12px]`}
        >
          {widget.action}
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 3v9.5M4 8.5l4 4 4-4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
      </Grow>
    </div>
  );
}

export function CompareScene({ copy, onWrite }: { copy: HomeCopy["compare"]; onWrite: () => void }) {
  const ref = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const reduced = useReducedMotion();
  const scrolled = useScrollProgress(ref);
  const headingIn = useInView(heading, "0px 0px -12% 0px", true);
  const p = reduced ? 1 : scrolled;
  return (
    <section ref={ref} className="relative h-[300vh] max-md:h-[280vh]">
      <div className="sticky top-0 flex h-svh flex-col overflow-hidden px-6 pt-[clamp(88px,13vh,128px)] max-md:px-3 max-md:pt-[72px]">
        <div className="mx-auto w-full max-w-[1240px]">
          <h2
            ref={heading}
            className={`${styles.heading} ${styles.reveal} ${headingIn ? styles.revealIn : ""} text-[clamp(28px,3.4vw,46px)] leading-[1.14] font-medium tracking-[-0.03em] max-md:text-[24px]`}
          >
            {copy.heading}
          </h2>
          <div className="mt-[clamp(24px,5vh,56px)] grid grid-cols-2 gap-8 max-md:mt-5 max-md:grid-cols-1 max-md:gap-3">
            <ChatWindow app={copy.app} placeholder={copy.placeholder} question={copy.question}>
              <PlainAnswer blocks={copy.answer} shown={segment(p, 0.05, 0.8)} />
            </ChatWindow>
            <ChatWindow app={copy.app} placeholder={copy.placeholder} question={copy.question}>
              <WidgetAnswer widget={copy.widget} p={p} onWrite={onWrite} />
            </ChatWindow>
          </div>
        </div>
      </div>
    </section>
  );
}
