"use client";

import { useRef } from "react";
import styles from "./home.module.css";
import { useInView, useReducedMotion, useScrollMeasure } from "./motion";

/*
 * The page's edges. A section heading sits on the left of a wide grid with its explanation on the
 * right, so the width is used instead of one centred column. On wide screens a few loose proofs lie
 * in the margins, partly off the page, white on the white page; they drift a little slower than
 * the page as it scrolls. They are decoration only and are hidden from assistive technology.
 */

export function SectionHeader({ heading, lead }: { heading: string; lead?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = useInView(ref, "0px 0px -12% 0px", true);
  const reveal = `${styles.reveal} ${shown ? styles.revealIn : ""}`;
  return (
    <div ref={ref} className="mx-auto grid max-w-[1240px] grid-cols-12 items-end gap-x-6 gap-y-4 max-md:grid-cols-1">
      <h2 className={`${styles.heading} ${reveal} col-span-7 text-[clamp(28px,3.4vw,46px)] leading-[1.14] font-medium tracking-[-0.03em] max-md:col-span-1 max-md:text-[26px]`}>
        {heading}
      </h2>
      {lead ? (
        <p className={`${reveal} col-span-4 col-start-9 pb-1 text-[15.5px] leading-[1.8] text-[var(--ink-mid)] max-md:col-span-1 max-md:col-start-auto max-md:text-[14.5px]`} style={{ transitionDelay: "120ms" }}>
          {lead}
        </p>
      ) : null}
    </div>
  );
}

type Proof = {
  side: "left" | "right";
  /** Distance from the top of the section. */
  top: string;
  width: number;
  height: number;
  rotate: number;
  /** How much of the sheet is pushed past the edge of the page. */
  past: number;
  /** How much slower than the page it moves, as a fraction of the scroll. */
  drift: number;
  chart?: boolean;
};

/** Faint lines of type and, on some sheets, a small chart: a proof seen from a distance. */
function ProofMarks({ chart }: { chart?: boolean }) {
  const lines = [0.72, 0.94, 0.88, 0.9, 0.6];
  return (
    <div className="flex h-full flex-col gap-[9px] px-[14%] py-[16%]">
      <span className="mb-2 h-[7px] w-[58%] rounded-full bg-[var(--rule)]" />
      {lines.map((width, i) => <span key={i} className="h-[4px] rounded-full bg-[var(--rule-soft)]" style={{ width: `${width * 100}%` }} />)}
      {chart ? (
        <span className="mt-4 flex h-[22%] items-end gap-[7%] border-b border-[var(--rule-soft)]">
          {[0.9, 0.55, 0.38, 0.7].map((height, i) => <span key={i} className="block flex-1 rounded-t-[2px] bg-[var(--rule)]" style={{ height: `${height * 100}%` }} />)}
        </span>
      ) : (
        lines.slice(1).map((width, i) => <span key={`b${i}`} className="h-[4px] rounded-full bg-[var(--rule-soft)]" style={{ width: `${width * 92}%` }} />)
      )}
    </div>
  );
}

export function Proofs({ sheets }: { sheets: Proof[] }) {
  const holder = useRef<HTMLDivElement>(null);
  const items = useRef<(HTMLDivElement | null)[]>([]);
  const reduced = useReducedMotion();
  useScrollMeasure(() => {
    const box = holder.current?.getBoundingClientRect();
    if (!box || box.width === 0) return;
    // 0 when the section's middle is at the middle of the window; with reduced motion they stay put.
    const offset = reduced ? 0 : box.top + box.height / 2 - window.innerHeight / 2;
    sheets.forEach((sheet, i) => {
      const item = items.current[i];
      if (item) item.style.transform = `translateY(${(offset * sheet.drift).toFixed(1)}px) rotate(${sheet.rotate}deg)`;
    });
  });
  return (
    <div ref={holder} className="pointer-events-none absolute inset-0 hidden overflow-hidden xl:block" aria-hidden="true">
      {sheets.map((sheet, i) => (
        <div
          key={i}
          ref={(element) => {
            items.current[i] = element;
          }}
          className={styles.stray}
          style={{ top: sheet.top, [sheet.side]: -sheet.past, width: sheet.width, height: sheet.height, transform: `rotate(${sheet.rotate}deg)` }}
        >
          <ProofMarks chart={sheet.chart} />
        </div>
      ))}
    </div>
  );
}
