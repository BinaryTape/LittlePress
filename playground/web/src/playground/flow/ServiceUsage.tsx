import { useEffect, useState } from "react";
import { useUiText } from "../../shared/useInterfaceLanguage";
import { Button } from "@/components/ui/button";
import type { HistoryUsage } from "./history/historyUsage";
import { loadRunUsage } from "./runUsage.ts";

/** Private view of the canonical UsageSummary validated by the Python SDK relay. */
type Usage = HistoryUsage;

export function ServiceUsage({
  product,
  runId,
  autoLoad = true,
  resultAvailable = true,
  usage: saved,
}: {
  product: "widget" | "report";
  runId: string | null;
  autoLoad?: boolean;
  resultAvailable?: boolean;
  /** Usage that came with a history record; shown as is, without asking the service. */
  usage?: Usage;
}) {
  const t = useUiText();
  const [result, setResult] = useState<{ key: string; usage: Usage | null } | null>(null);
  const [retry, setRetry] = useState<{ key: string; count: number } | null>(null);
  const key = `${product}/${runId ?? ""}`;
  const attempt = retry?.key === key ? retry.count : 0;
  const shouldLoad = !saved && (autoLoad || attempt > 0);
  useEffect(() => {
    if (!runId || !shouldLoad) return;
    let current = true;
    loadRunUsage(product, runId, { terminalSeen: autoLoad }).then(
      (usage) => { if (current) setResult({ key, usage }); },
      () => { if (current) setResult({ key, usage: null }); },
    );
    return () => { current = false; };
  }, [product, runId, key, attempt, shouldLoad, autoLoad]);
  if (!runId) return null;
  if (!saved && !shouldLoad) return <div className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
    <span>{t("The server terminal state is unknown.", "服务器的最终状态未知。")}</span>
    <Button variant="ghost" className="h-8 px-2 text-xs" onClick={() => setRetry({ key, count: attempt + 1 })}>{t("Retry", "重试")}</Button>
  </div>;
  const usage = saved ?? (result?.key === key ? result.usage : undefined);
  if (!usage) return <div className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
    <span>{usage === null
      ? resultAvailable
        ? t("Usage unavailable; the generated result is still available.", "暂时无法读取用量，生成结果仍可使用。")
        : t("Usage unavailable. Retry after the run may have finished.", "暂时无法读取用量。运行可能结束后可重试。")
      : t("Reading usage…", "正在读取用量…")}</span>
    {usage === null ? <Button variant="ghost" className="h-8 px-2 text-xs" onClick={() => { setResult(null); setRetry({ key, count: attempt + 1 }); }}>{t("Retry", "重试")}</Button> : null}
  </div>;
  const rows = [
    [t("Model", "模型"), usage.model ?? t("No model call", "未调用模型")],
    [t("Input tokens", "输入 token"), usage.input_tokens],
    [t("Output tokens", "输出 token"), usage.output_tokens],
    ...(usage.reasoning_tokens === null ? [] : [[t("Reasoning (in output)", "其中思考"), usage.reasoning_tokens]]),
    [t("Model calls", "模型调用次数"), usage.model_calls ?? "—"],
    [t("Estimated cost (USD)", "估算费用（美元）"), usage.estimated_cost_usd.toFixed(6)],
  ];
  return <section className="service-usage grid gap-2 text-xs" aria-label={t("Generation usage", "生成用量")}>
    <dl className="grid gap-1">{rows.map(([label, value]) => <div key={String(label)} className="flex justify-between gap-3"><dt className="text-muted-foreground">{label}</dt><dd>{value}</dd></div>)}</dl>
    <p className="text-muted-foreground">{t("Provider-reported tokens and estimated cost; offline runs cost zero.", "token 来自模型供应商，费用为估算；离线运行费用为零。")}</p>
  </section>;
}
