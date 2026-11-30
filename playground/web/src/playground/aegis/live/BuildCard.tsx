import { Check, LoaderCircle, X } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "cn";

/** One interface being written or changed, as the conversation shows it. */
export interface Build {
  title: string;
  version: number;
  revising: boolean;
  /** Steps in the order the service reported them, with when each began (ms into the job). */
  steps: { step: string; ms: number }[];
  /** When the page heard the job start, on the page's clock, for the running time. */
  startedAt: number;
  status: "working" | "ready" | "failed";
  ms?: number;
  tokens?: number;
  changes?: string[];
  reason?: string;
}

type Text = (en: string, zh: string) => string;

const seconds = (ms: number) => `${Math.max(0, Math.round(ms / 1000))}s`;
const tokens = (count: number) => (count >= 1000 ? `${(count / 1000).toFixed(1)}k` : String(count));

function stepName(step: string, t: Text): string {
  switch (step) {
    case "write": return t("Writing the program", "编写程序");
    case "revise": return t("Changing the program", "修改程序");
    case "rewrite": return t("Adding adjustable values", "补上可调的值");
    case "rewrite_whole": return t("Rewriting the whole program", "整段重写程序");
    case "check": return t("Checking it in the sandbox", "沙箱检查");
    case "fix": return t("Fixing what the check found", "修复检查发现的问题");
    case "polish": return t("Tidying it to the screen rules", "按界面规则调整");
    default: return step;
  }
}

/**
 * The steps of one build: what is being done now and for how long, then how long it all took,
 * the tokens written and, for a new version, what changed.
 */
export function BuildCard({ build, t }: { build: Build; t: Text }) {
  const working = build.status === "working";
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => setNow(performance.now()), 1000);
    return () => clearInterval(timer);
  }, [working]);

  const heading = build.revising
    ? t(`Changing “${build.title}” to v${build.version}`, `修改「${build.title}」→ v${build.version}`)
    : t(`New interface: ${build.title}`, `新界面：${build.title}`);
  const total = build.ms ?? now - build.startedAt;
  const end = build.ms ?? total;

  return (
    <div className="mb-3 rounded-xl border border-border bg-background px-3.5 py-3 text-sm" role="group" aria-label={heading}>
      <div className="flex items-baseline gap-2">
        <b className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">{heading}</b>
        {/* Ticks every second: hidden from screen readers, which would read it out each time. */}
        <span className="flex-none text-muted-foreground tabular-nums" aria-hidden="true">
          {working ? t(`Running · ${seconds(total)}`, `进行中 · ${seconds(total)}`) : null}
        </span>
      </div>
      {build.steps.length > 0 ? (
        <ol className="mt-2 grid gap-1">
          {build.steps.map((item, index) => {
            const last = index === build.steps.length - 1;
            const live = last && working;
            const failed = last && build.status === "failed";
            const until = last ? end : build.steps[index + 1].ms;
            return (
              <li key={`${item.step}-${index}`} className="flex items-center gap-2 text-muted-foreground">
                {live ? <LoaderCircle className="size-3.5 flex-none motion-safe:animate-spin" aria-hidden="true" />
                  : failed ? <X className="size-3.5 flex-none text-error" aria-hidden="true" />
                  : <Check className="size-3.5 flex-none" aria-hidden="true" />}
                <span className={cn("min-w-0 flex-1", live && "text-foreground")}>{stepName(item.step, t)}</span>
                {!live ? <span className="flex-none tabular-nums">{seconds(until - item.ms)}</span> : null}
              </li>
            );
          })}
        </ol>
      ) : null}
      {build.changes && build.changes.length > 0 ? (
        <div className="mt-2.5 border-t border-border pt-2.5">
          <p className="font-medium">{t(`Updated to v${build.version}:`, `已更新到 v${build.version}：`)}</p>
          <ol className="mt-1 list-decimal pl-5 leading-relaxed">
            {build.changes.map((change, index) => <li key={index} className="[overflow-wrap:anywhere]">{change}</li>)}
          </ol>
        </div>
      ) : null}
      {/* The conversation is a log, which already announces what is added to it. */}
      {working ? null : (
        <p className={cn("mt-2 text-muted-foreground tabular-nums", build.status === "failed" && "text-error [overflow-wrap:anywhere]")}>
          {build.status === "ready"
            ? t(`Done in ${seconds(end)}`, `用时 ${seconds(end)}`) + (build.tokens ? ` · ${tokens(build.tokens)} tokens` : "")
            : build.reason ? t(`Not built: ${build.reason}`, `没做出来：${build.reason}`) : t("Not built.", "没做出来。")}
        </p>
      )}
    </div>
  );
}
