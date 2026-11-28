import { Button } from "@/components/ui/button";
import { cn } from "cn";
import { useWorkspaceChrome } from "../../shared/WorkspaceChrome";
import { useUiText } from "../../shared/useInterfaceLanguage";
import { serviceFailureNeedsKey, type ServiceStreamFailure } from "./serviceStream";

/**
 * A run the provider refused for its key: the way to that key is one click, not a search through
 * dialogs. Renders nothing for any other failure, so a page can put it beside every failure it
 * shows.
 */
export function KeyTroubleAction({ failure, className }: { failure: ServiceStreamFailure; className?: string }) {
  const t = useUiText();
  const chrome = useWorkspaceChrome();
  if (!serviceFailureNeedsKey(failure)) return null;
  return (
    <Button variant="outline" size="sm" className={cn("w-fit", className)} onClick={() => chrome.openSettings("keys")}>
      {t("Open Model keys", "打开模型 key 设置")}
    </Button>
  );
}
