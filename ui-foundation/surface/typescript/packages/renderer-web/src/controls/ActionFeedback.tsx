import { useLayoutEffect, useRef } from "react";
import { isChineseLanguage, surfaceLanguage } from "./fieldMessages.ts";
import type { ActionExecution, ActionSession } from "./actionDispatch.ts";
import type { RenderContext } from "../core/context.ts";

const rowTapComponents = new Set(["lp.stack", "LPStack_Default", "lp.card", "LPCard_Default"]);

function ExecutionFeedback({ record, session, zh }: { record: ActionExecution; session: ActionSession; zh: boolean }) {
  const statusRef = useRef<HTMLParagraphElement | null>(null);
  const returnFocus = useRef(false);
  const outcome = record.outcome;
  useLayoutEffect(() => {
    // The query button disappears on confirmation. Keep keyboard users at the result,
    // unless they deliberately moved focus elsewhere while the query was running.
    if (returnFocus.current && outcome?.status !== "unknown" && !record.pending) {
      statusRef.current?.focus();
      returnFocus.current = false;
    }
  }, [outcome, record.pending]);
  const pending = record.pending || record.querying;
  const hidden = record.pending && record.action.metadata.loadingBehavior === "none";
  // A tappable composed row already dims and spins while it works (R7); its "Working…" is
  // announced but not drawn, so the rows below do not jump.
  const rowTap = rowTapComponents.has(record.action.component);
  const announceOnly = pending && rowTap;
  const text = record.querying ? (zh ? "正在查询原操作的结果…" : "Checking the original operation…")
    : record.pending ? (zh ? "正在处理…" : "Working…")
    : outcome?.status === "succeeded" ? outcome.message
    : outcome?.status === "cancelled" ? (zh ? "操作已取消。" : "The operation was cancelled.")
    : outcome?.status === "failed" ? (outcome.code === "action_unavailable"
      ? (zh ? "此 App 无法执行这个操作。" : "This action is unavailable in this app.")
      : outcome.message) + (outcome.retryable ? (zh ? "你可以重新执行。" : " You can try the action again.") : "")
    : zh ? "结果尚未确认，请先查询或到原业务系统确认，避免重复执行。" : "The result is unknown. Check it here or in the original app before acting again.";
  return <div className={hidden || announceOnly ? "lp-visually-hidden" : "lp-action-feedback"} data-action-status={pending ? "pending" : outcome?.status}>
    <p ref={statusRef} tabIndex={-1} role="status" aria-live="polite" aria-atomic="true">{hidden ? "" : text}</p>
    {outcome?.status === "unknown" && record.queryable ? <button
      type="button" className="lp-btn ghost" aria-disabled={record.querying}
      onBlur={() => { returnFocus.current = false; }}
      onClick={event => {
        returnFocus.current = event.currentTarget.matches(":focus");
        session.recover(record.key);
      }}
    >{zh ? "查询结果" : "Check result"}</button> : null}
  </div>;
}

export function ActionFeedback({ context, scope }: { context: RenderContext; scope: string }) {
  const session = context.actionSession;
  if (!session) return null;
  const zh = isChineseLanguage(surfaceLanguage(context.state.rendererHints));
  return <>{[...session.records.values()].filter(record => record.scope === scope)
    .map(record => <ExecutionFeedback key={record.key} record={record} session={session} zh={zh} />)}</>;
}
