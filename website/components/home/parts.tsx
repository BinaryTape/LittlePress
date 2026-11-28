"use client";

import type { ReactNode } from "react";
import type { Metric, Tone } from "./copy";
import styles from "./home.module.css";
import { easeOut, settle } from "./motion";

/* Small pieces shared by the scenes. */

export const toneClass: Record<Tone, string> = {
  up: "text-[#21683d]",
  down: "text-[#a33232]",
  flat: "text-[var(--ink-muted)]",
};

/** A part that arrives: its height opens from nothing while it fades and rises into place. */
export function Grow({ t, children, className = "" }: { t: number; children: ReactNode; className?: string }) {
  const e = easeOut(t);
  return (
    <div style={{ display: "grid", gridTemplateRows: `${e}fr` }}>
      {/* Once it has fully arrived nothing is clipped, so a focus ring or a glow can spill over. */}
      <div className={t >= 1 ? "min-h-0" : "min-h-0 overflow-hidden"} style={settle(t, 8)}>
        {/* Spacing sits inside the clipped box, so a part that has not arrived takes no room. */}
        <div className={className}>{children}</div>
      </div>
    </div>
  );
}

/** Text written out as far as `shown` (0 to 1). The rest keeps its room, so nothing below moves. */
export function Typed({ text, shown, caret = false }: { text: string; shown: number; caret?: boolean }) {
  const cut = Math.round(text.length * shown);
  return (
    <>
      {text.slice(0, cut)}
      {caret && shown > 0 && shown < 1 ? <span className={styles.caret} aria-hidden="true" /> : null}
      <span className="invisible">{text.slice(cut)}</span>
    </>
  );
}

/** Splits `**bold**` markers into spans, keeping only the first `limit` visible characters. */
export function Marked({ text, limit }: { text: string; limit: number }) {
  const parts = text.split(/(\*\*[^*]+\*\*)/).filter(Boolean);
  let left = limit;
  return (
    <>
      {parts.map((part, i) => {
        const bold = part.startsWith("**");
        const body = bold ? part.slice(2, -2) : part;
        const visible = body.slice(0, Math.max(0, left));
        left -= body.length;
        if (!visible) return null;
        return bold ? <strong key={i} className="font-semibold text-[var(--ink)]">{visible}</strong> : <span key={i}>{visible}</span>;
      })}
    </>
  );
}

/** Visible length of text written with `**bold**` markers. */
export const plainLength = (text: string) => text.replace(/\*\*/g, "").length;

export function MetricCells({ metrics, size }: { metrics: Metric[]; size: "widget" | "report" }) {
  return (
    <div className={`grid gap-px overflow-hidden rounded-lg border border-[var(--rule)] bg-[var(--rule)] ${metrics.length === 4 ? "grid-cols-4 max-md:grid-cols-2" : "grid-cols-3"}`}>
      {metrics.map((metric) => (
        <div key={metric.label} className={size === "widget" ? "bg-white p-3 max-md:p-2.5" : "bg-white px-4 py-3 max-md:px-3 max-md:py-2.5"}>
          <p className="text-[12px] text-[var(--ink-muted)] max-md:text-[11px]">{metric.label}</p>
          <p className={`mt-1 font-semibold tracking-[-0.02em] tabular-nums ${size === "widget" ? "text-[18px] max-md:text-[14px]" : "text-[20px] max-md:text-[16px]"}`}>
            {metric.value}
          </p>
          <p className={`mt-0.5 text-[12px] tabular-nums max-md:text-[11px] ${toneClass[metric.tone]}`}>{metric.change}</p>
        </div>
      ))}
    </div>
  );
}
