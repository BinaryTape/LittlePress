import { useEffect, useState } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";

type Translate = (english: string, chinese: string) => string;

/**
 * The short answer a Host would put in its chat bubble, with a copy button. It is the
 * report's first section in its own words, so the reader sees
 * exactly what the chat would say. While the report is still being written the answer is
 * provisional: the checked report's answer replaces it.
 */
export function ReportChatAnswer({ answer, lang, provisional, t }: {
  answer: string;
  /** The report's language; the answer is in it, the labels follow the interface. */
  lang: string | undefined;
  provisional: boolean;
  t: Translate;
}) {
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  // A new answer clears the note about the previous copy.
  useEffect(() => setCopy("idle"), [answer]);
  const copyAnswer = () => {
    void (async () => {
      try {
        await navigator.clipboard.writeText(answer);
        setCopy("copied");
      } catch {
        setCopy("failed");
      }
    })();
  };
  return (
    <div className="report-chat-answer mt-1.5 grid min-w-0 gap-1.5" data-provisional={provisional ? "true" : undefined}>
      <h4 className="text-xs font-semibold text-muted-foreground">{t("Answer for chat", "给聊天用的回答")}</h4>
      <p className={cn("report-chat-answer-text rounded-[10px] border border-border bg-background px-2.5 py-2 text-sm leading-relaxed select-text [overflow-wrap:anywhere]", provisional && "border-dashed text-ink-soft")} lang={lang}>{answer}</p>
      <p className="text-xs text-muted-foreground">
        {provisional
          ? t(
            "Taken from the first section written so far. It may still change: the checked report's answer replaces it.",
            "取自已经写好的第一节，还可能变：报告检查完成后，以最终报告的回答为准。",
          )
          : t(
            "The report's first section in its own words, ready for a Host's chat bubble. No extra model call.",
            "就是报告第一节的原话，可以直接放进 Host 的聊天气泡。没有另外调用模型。",
          )}
      </p>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <Button variant="outline" className="h-auto min-h-10 narrow:min-h-11" onClick={copyAnswer}>
          {t("Copy answer", "复制回答")}
        </Button>
        <span className="text-xs text-muted-foreground" role="status" aria-live="polite">
          {copy === "copied"
            ? t("Copied.", "已复制。")
            : copy === "failed"
              ? t("Could not copy. Select the text and copy it yourself.", "复制失败。请选中上面的文字自己复制。")
              : ""}
        </span>
      </div>
    </div>
  );
}
