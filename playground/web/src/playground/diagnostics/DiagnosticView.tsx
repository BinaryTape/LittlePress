import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useUiText } from "../../shared/useInterfaceLanguage";
import {
  DiagnosticReadError,
  internalDiagnosticsEnabled,
  readInternalDiagnostics,
  type DiagnosticStage,
  type InternalDiagnosticRecord,
} from "./internalDiagnostics";

type Target = { runId: string | null; label: string };
const DiagnosticContext = createContext<{ enabled: boolean; open: (target: Target) => void }>({
  enabled: false, open: () => {},
});
const rawClass = "max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted p-3 font-mono text-xs";

function StageDetails({ stage }: { stage: DiagnosticStage }) {
  const t = useUiText();
  return <details className="rounded-lg border border-border p-3">
    <summary className="cursor-pointer text-sm">
      {stage.sequence}. {stage.stage}{stage.attempt !== null ? ` · ${t("Attempt", "尝试")} ${stage.attempt}` : ""}
      {` · ${stage.outcome}`}{stage.elapsed_ms !== null ? ` · ${Math.round(stage.elapsed_ms)} ms` : ""}
    </summary>
    <div className="mt-3 grid gap-3">
      {stage.check_error ? <p className="whitespace-pre-wrap text-sm">{stage.check_error}</p> : null}
      {stage.error_code ? <p className="text-sm">{t("Error code", "错误码")}: <code>{stage.error_code}</code></p> : null}
      {stage.raw_text !== null ? <section><h3 className="mb-2 font-medium">{t("Actual model text", "实际模型原文")}</h3><pre tabIndex={0} className={rawClass}>{stage.raw_text}</pre></section> : null}
      {stage.lpml !== null ? <section><h3 className="mb-2 font-medium">LPML</h3><pre tabIndex={0} className={rawClass}>{stage.lpml}</pre></section> : null}
      {([ [t("Validation", "校验"), stage.validation], ["QA", stage.qa], [t("Publish policy", "发布检查"), stage.publish_policy], [t("Timings", "耗时"), stage.timings_ms] ] as const)
        .filter(([, value]) => value !== null).map(([name, value]) => <section key={name}>
          <h3 className="mb-2 font-medium">{name}</h3><pre tabIndex={0} className={rawClass}>{JSON.stringify(value, null, 2)}</pre>
        </section>)}
      {stage.auxiliary_run_id ? <p className="text-xs text-muted-foreground">{t("Internal workflow ID", "内部 workflow ID")}: <code>{stage.auxiliary_run_id}</code></p> : null}
      {stage.raw_text === null && stage.lpml === null && stage.validation === null && stage.qa === null && !stage.check_error && !stage.error_code
        ? <p className="text-sm text-muted-foreground">{t("No text or check result was available at this checkpoint.", "这个记录点没有取得文本或校验结果。")}</p> : null}
    </div>
  </details>;
}

export function InternalDiagnosticsProvider({ children }: { children: ReactNode }) {
  const t = useUiText();
  const [enabled, setEnabled] = useState(false);
  const [target, setTarget] = useState<Target | null>(null);
  const [result, setResult] = useState<InternalDiagnosticRecord | null>(null);
  const [error, setError] = useState<DiagnosticReadError["kind"] | null>(null);
  const [loading, setLoading] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void internalDiagnosticsEnabled(window.fetch.bind(window), controller.signal)
      .then((value) => { if (!controller.signal.aborted) setEnabled(value); }).catch(() => {});
    return () => { controller.abort(); pending.current?.abort(); };
  }, []);
  const close = useCallback(() => {
    pending.current?.abort(); pending.current = null;
    setResult(null); setError(null); setLoading(false); setTarget(null);
  }, []);
  const open = useCallback((next: Target) => {
    pending.current?.abort(); pending.current = null;
    setResult(null); setError(null); setLoading(false); setTarget(next);
  }, []);
  async function load() {
    if (!target?.runId) return;
    pending.current?.abort();
    const controller = new AbortController(); pending.current = controller;
    setLoading(true); setResult(null); setError(null);
    try {
      const value = await readInternalDiagnostics(target.runId, window.fetch.bind(window), controller.signal);
      if (!controller.signal.aborted) setResult(value);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof DiagnosticReadError ? failure.kind : "unavailable");
    } finally {
      if (pending.current === controller) { pending.current = null; setLoading(false); }
    }
  }
  return <DiagnosticContext.Provider value={{ enabled, open }}>
    {children}
    <Dialog open={target !== null} onOpenChange={(shown) => { if (!shown) close(); }}>
      <DialogContent className="max-h-[calc(100dvh-32px)] w-[min(960px,calc(100vw-32px))] max-w-none overflow-auto p-6 sm:max-w-none">
        <DialogTitle>{t("Run diagnostics", "运行诊断")}{target ? ` · ${target.label}` : ""}</DialogTitle>
        <DialogDescription>{t("Read the material captured during this run. This does not generate again.", "查看这次运行已采集的资料，不会重新生成。")}</DialogDescription>
        {target?.runId ? <code className="break-all text-xs">{target.runId}</code> : <p role="status">{t("No run ID was received, so this request has no queryable diagnostic record.", "尚未取得 run ID，这个请求没有可查询的诊断记录。")}</p>}
        {target?.runId ? <div className="flex gap-2">
          <Button type="button" onClick={() => { void load(); }} disabled={loading}>{loading ? t("Reading…", "读取中……") : t("Read diagnostics", "读取诊断")}</Button>
        </div> : null}
        {error ? <p role="alert" className="rounded-lg border border-error-border p-3 text-sm text-error">{error === "not_found"
          ? t("The run does not exist, or its diagnostics are not kept.", "运行不存在，或没有保留它的诊断。")
          : t("Diagnostics could not be read. Check the internal service and try reading again.", "暂时无法读取诊断。请检查内部服务后重新读取。")}</p> : null}
        {result ? <section className="grid gap-3" aria-label={t("Diagnostic material", "诊断资料")}>
          <p className="text-sm">{t("Generation status", "生成状态")}: {result.run_status}</p>
          {result.availability !== "available" ? <p role="status">{result.availability === "expired"
            ? t("The diagnostic material has expired and cannot be read.", "诊断资料已过期，无法读取。")
            : t("Diagnostic material is unavailable. It may not have been collected or may have been cleaned up.", "诊断资料不可用，可能未采集或已清理。")}</p>
            : <>
              <p role="status">{result.collection_status === "collecting"
                ? t("Collection is unfinished or its status is unknown. Only saved checkpoints are shown.", "采集尚未完成或状态未知，只显示已保存的记录点。")
                : result.collection_status === "incomplete" ? t("Collection ended incompletely. Missing text is not reconstructed.", "采集未完整结束，缺失的文本不会补造。")
                  : t("The capture points finished. This does not imply generation succeeded or every provider fragment was saved.", "记录点已正常收尾；这不表示生成成功，也不保证供应商的所有片段都已保存。")}</p>
              {result.truncated ? <p role="status">{t("The record reached a size or stage limit and was truncated.", "记录达到体积或阶段上限，已有截断。")}</p> : null}
              {result.expires_at ? <p className="text-xs text-muted-foreground">{t("Expires", "到期时间")}: {result.expires_at}</p> : null}
              {result.stages.map((stage) => <StageDetails key={stage.sequence} stage={stage} />)}
            </>}
          <details><summary className="cursor-pointer text-sm">{t("Recorded usage", "已记录用量")}</summary>
            <pre tabIndex={0} className={rawClass}>{result.usage === null ? t("Usage is not available yet.", "用量暂不可用。") : JSON.stringify(result.usage, null, 2)}</pre>
          </details>
        </section> : null}
      </DialogContent>
    </Dialog>
  </DiagnosticContext.Provider>;
}

export function RunDiagnosticsButton({ runId, label }: Target) {
  const t = useUiText();
  const diagnostics = useContext(DiagnosticContext);
  if (!diagnostics.enabled) return null;
  return <button type="button" className="text-xs underline underline-offset-4 hover:text-foreground" onClick={() => diagnostics.open({ runId, label })}>{t("View diagnostics", "查看诊断")}</button>;
}
