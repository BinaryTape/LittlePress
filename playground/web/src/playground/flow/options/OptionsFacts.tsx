import type { ReactNode } from "react";

/**
 * Labels and values in the Options panel, one per line, such as a run's request and run
 * IDs. Both pages' Run tabs use it, so the IDs a reader copies into a support request look
 * the same on both. A missing value shows as "—".
 */
export function OptionsFacts({ rows, label }: { rows: readonly (readonly [ReactNode, ReactNode | null])[]; label?: string }) {
  return (
    <dl className="options-facts chat-contract-summary grid" aria-label={label}>
      {rows.map(([name, value], index) => (
        <div key={index} className="flex min-h-[35px] justify-between gap-3 border-b border-border py-2 text-xs">
          <dt className="text-muted-foreground">{name}</dt>
          <dd className="max-w-[65%] text-right [overflow-wrap:anywhere]">{value ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}
