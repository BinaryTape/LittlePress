import { cn } from "cn";
import { ChevronDown } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { useUiText } from "../../shared/useInterfaceLanguage";

/** One cell of the strip: a small label, the value and a quieter note under it. */
export type RunFact = {
  label: string;
  value: string;
  note: string;
  /** The note is the run's state ("In progress", "Complete"); a failed run draws it in red. */
  status?: boolean;
};

/**
 * The strip above a result on the Widget and Report pages (decided 2026-10-24): where the input
 * came from, how long the run took and which model wrote the result, each with a note. Both pages
 * use it so the two look the same; each page says what goes in the cells. Three cells side by
 * side; one per line when the result column is less than 420 px wide. When its available width
 * is at most 680 px, the strip starts folded; all facts remain available on tap.
 */
export function RunFacts({ facts, failed = false, className }: { facts: readonly RunFact[]; failed?: boolean; className?: string }) {
  const t = useUiText();
  const containerRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    // Measure the result column, which can shrink when Options opens without a window resize.
    setCompact(container.getBoundingClientRect().width <= 680);
    const observer = new ResizeObserver(([entry]) => setCompact(entry.contentRect.width <= 680));
    observer.observe(container);
    return () => observer.disconnect();
  }, []);
  const stateFact = facts.find((fact) => fact.status);
  const summary = [
    failed ? stateFact?.note : null,
    facts[0]?.value,
    facts[facts.length - 1]?.value,
    facts[1]?.value === "—" ? null : facts[1]?.value,
  ].filter((value): value is string => Boolean(value)).map(shortModelId).join(" · ");
  return (
    <Collapsible ref={containerRef} open={!compact || expanded} onOpenChange={setExpanded} className={cn("@container/run-summary mx-auto mb-6 w-[min(840px,100%)] phone:mb-4", className)}>
      {compact ? (
        <CollapsibleTrigger render={<Button variant="ghost" />} className="run-facts-trigger flex h-auto min-h-11 w-full min-w-0 justify-start gap-2 px-2.5 py-2" aria-label={t("Run summary", "运行概况")}>
          <span className="flex-none text-xs text-muted-foreground">{t("Run summary", "运行概况")}</span>
          <span className={cn("min-w-0 flex-1 truncate text-left text-xs", failed && "text-error")} role={!expanded && stateFact ? "status" : undefined}>{summary}</span>
          <ChevronDown className={cn("size-4 text-muted-foreground", expanded && "rotate-180")} aria-hidden="true" />
        </CollapsibleTrigger>
      ) : null}
      <CollapsibleContent>
        <dl className="run-facts grid w-full grid-cols-3 overflow-hidden border-y border-border phone:grid-cols-1 @max-[420px]/run-summary:grid-cols-1 @max-[260px]/run-summary:[&_dd]:col-span-full @max-[260px]/run-summary:[&_dd]:text-left! @max-[260px]/run-summary:[&_dd]:whitespace-normal @max-[260px]/run-summary:[&_dd]:[overflow-wrap:anywhere] @max-[260px]/run-summary:[&_small]:whitespace-normal" aria-label={t("Run summary", "运行概况")}>
          {facts.map(({ label, value, note, status }) => (
            <div key={label} className="grid min-w-0 gap-0.5 px-3 py-2.5 not-first:border-l not-first:border-border phone:grid-cols-[auto_minmax(0,1fr)] phone:gap-x-3 phone:px-2.5 phone:py-2 phone:not-first:border-t phone:not-first:border-l-0 @max-[420px]/run-summary:grid-cols-[auto_minmax(0,1fr)] @max-[420px]/run-summary:gap-x-3 @max-[420px]/run-summary:px-2.5 @max-[420px]/run-summary:py-2 @max-[420px]/run-summary:not-first:border-t @max-[420px]/run-summary:not-first:border-l-0">
              <dt className="truncate text-xs font-medium text-ink-muted uppercase">{label}</dt>
              <dd className="min-w-0 truncate font-mono text-sm font-semibold tabular-nums phone:text-right @max-[420px]/run-summary:text-right" title={value}>{shortModelId(value)}</dd>
              <small className={cn("truncate text-xs phone:col-span-full @max-[420px]/run-summary:col-span-full", status && failed ? "text-error" : "text-ink-muted")} role={status ? "status" : undefined}>{note}</small>
            </div>
          ))}
        </dl>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * A model named by its full deployment ID (`gemini/gemini-3.8-pro-preview`) shows only its own short
 * ID, as the composer's model chip does; the full ID stays in the tooltip. Other values are kept.
 */
function shortModelId(value: string): string {
  return /^[\w.:-]+(\/[\w.:-]+)+$/.test(value) ? value.slice(value.lastIndexOf("/") + 1) : value;
}
