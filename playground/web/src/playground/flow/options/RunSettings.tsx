import { useId, type ReactNode } from "react";
import { cn } from "cn";
import { useUiText } from "../../../shared/useInterfaceLanguage";

/**
 * "Run settings", the first block of the Run tab on both pages: what the next run is sent with
 * besides the question and the model (on the Report page, whether the box takes a question or a
 * pasted request), and why the model list cannot be used when it cannot. The model is chosen in
 * the composer row; changing a setting here never starts a run. With nothing in it (a model list
 * that works, on the Widget page) it is not drawn.
 */
export function RunSettings({ children }: { children: ReactNode }) {
  const t = useUiText();
  const id = useId();
  return (
    <section className="run-settings grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3.5 border-b border-border pb-[18px] [&:not(:has(>:nth-child(2)))]:hidden" aria-labelledby={id}>
      <h3 id={id} className="text-xs font-semibold text-muted-foreground">{t("Run settings", "运行设置")}</h3>
      {children}
    </section>
  );
}

/** One setting: a small label over its control and any note about it. */
export function SettingField({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn("grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5", className)}>
      <span className="text-xs font-medium">{label}</span>
      {children}
    </div>
  );
}
