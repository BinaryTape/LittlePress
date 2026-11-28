import { useId, useRef, useState } from "react";
import { CircleHelp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useUiText } from "../../../shared/useInterfaceLanguage";

/** Keeps the storage explanation available without taking space from saved results. */
export function HistoryHelp() {
  const t = useUiText();
  const [open, setOpen] = useState(false);
  const pinned = useRef(false);
  const infoId = useId();
  const triggerId = `${infoId}-trigger`;
  return <Tooltip open={open} triggerId={triggerId} onOpenChange={(next, details) => {
    // A tap keeps the explanation open after the synthetic hover ends.
    if (!next && pinned.current && (details.reason === "trigger-hover" || details.reason === "trigger-focus")) {
      details.cancel();
      return;
    }
    if (!next) pinned.current = false;
    setOpen(next);
  }}>
    <TooltipTrigger
      id={triggerId}
      closeOnClick={false}
      onClick={() => { pinned.current = true; setOpen(true); }}
      aria-describedby={open ? infoId : undefined}
      render={<Button variant="ghost" size="icon" className="size-8 flex-none text-muted-foreground narrow:size-11" aria-label={t("History info", "历史说明")} />}
    >
      <CircleHelp size={16} aria-hidden="true" />
    </TooltipTrigger>
    <TooltipContent id={infoId} role="tooltip" side="bottom" align="start" sideOffset={8} className="history-info block max-w-72 leading-relaxed">
      <p>{t("Saved only in this browser.", "只保存在这个浏览器里。")}</p>
      <p className="mt-1">{t("The latest 50 runs on this page are kept. Clearing this site's data in the browser removes them.", "本页保留最近 50 条。在浏览器里清除本站数据会删掉它们。")}</p>
    </TooltipContent>
  </Tooltip>;
}
