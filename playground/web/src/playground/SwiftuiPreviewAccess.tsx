import { useEffect, useState } from "react";
import { Smartphone } from "lucide-react";
import { cn } from "cn";
import { useUiText } from "../shared/useInterfaceLanguage";
import { swiftuiPreviewAccess, swiftuiPreviewAvailable, type SwiftuiPreviewAccess } from "./nativePreviewApi";

/**
 * What the SwiftUI tab shows here (`swiftuiPreviewAccess`): only a studio running on a Mac with
 * local native previews turned on can draw SwiftUI. Elsewhere the tab shows `SwiftuiUnavailable`
 * instead of a preview that cannot be drawn.
 */
export function useSwiftuiPreviewAccess(): SwiftuiPreviewAccess {
  return swiftuiPreviewAccess(useSwiftuiPreviewAvailable());
}

/** Where the SwiftUI preview would be, on a studio that cannot draw it. */
export function SwiftuiUnavailable({ className }: { className?: string }) {
  const t = useUiText();
  return (
    <div className={cn("grid justify-items-center gap-3 rounded-lg border border-border px-6 py-10 text-center", className)} role="status" data-swiftui-unavailable="">
      <span className="grid size-9 place-items-center text-muted-foreground" aria-hidden="true"><Smartphone size={20} /></span>
      <p className="max-w-[440px] text-sm leading-normal">{t(
        "SwiftUI previews are drawn only when Playground runs on a Mac with local native previews turned on.",
        "只有 Playground 在 Mac 上运行并打开本地原生预览时，才能显示 SwiftUI 预览。",
      )}</p>
    </div>
  );
}

/**
 * Whether this deployment draws SwiftUI previews: `null` until the service has answered, then
 * `true` only where a Mac preview host is configured.
 */
function useSwiftuiPreviewAvailable(): boolean | null {
  const [available, setAvailable] = useState<boolean | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let settled = false;
    const settle = (value: boolean) => { if (!settled) { settled = true; setAvailable(value); } };
    // A service that does not answer in time has no SwiftUI previews to offer either.
    const timer = window.setTimeout(() => settle(false), probeTimeoutMs);
    void swiftuiPreviewAvailable(controller.signal).then((value) => {
      if (!controller.signal.aborted) settle(value);
    }).catch(() => {
      // An unreachable or older service has no SwiftUI previews either.
      if (!controller.signal.aborted) settle(false);
    });
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, []);
  return available;
}

const probeTimeoutMs = 5000;
