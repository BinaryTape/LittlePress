import { useId, useRef, useState, type FormEvent } from "react";
import { KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "cn";
import { hasLiveModels, keyAccepted, useApiKeys } from "./apiKeys";
import { EndpointForm } from "./EndpointForm";
import { useAddKey } from "./useAddKey";
import { useUiText } from "./useInterfaceLanguage";

/** Set for the rest of the tab's session once the prompt is closed, so it does not come back on every page. */
export const API_KEY_PROMPT_DISMISSED = "lp-api-key-prompt-dismissed";

/** The keys worth asking for, in the order the prompt offers them: the endpoint first. */

function dismissedBefore(): boolean {
  try {
    return window.sessionStorage.getItem(API_KEY_PROMPT_DISMISSED) === "1";
  } catch {
    return false;
  }
}

function rememberDismissed() {
  try {
    window.sessionStorage.setItem(API_KEY_PROMPT_DISMISSED, "1");
  } catch {
    // Storage blocked: the prompt may show again on the next load, nothing worse.
  }
}

/**
 * Asks for a provider key when the studio has none at all — and takes it right here, with the
 * page that creates one a click away. Closing it (Not now, Escape, a click outside) leaves the
 * page fully browsable: presets, history and the built-in examples need no key; only live
 * generation does.
 */
export function ApiKeyPrompt({ suppressed, onAddKey }: { suppressed: boolean; onAddKey: () => void }) {
  const t = useUiText();
  const state = useApiKeys();
  const formId = useId();
  const add = useAddKey(t);
  const keyInput = useRef<HTMLInputElement>(null);
  const provider = "model";
  const [dismissed, setDismissed] = useState(dismissedBefore);
  // A key the provider refused is still a key, so the studio has one and this prompt would close
  // right after the refusal — before it could be read, and with the run it just failed still on
  // the page. It stays while a key it just took was refused.
  const [refused, setRefused] = useState(false);
  const open = !suppressed && !dismissed && state.kind === "ready" && (refused || !hasLiveModels(state));

  function close() {
    rememberDismissed();
    setRefused(false);
    setDismissed(true);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const health = await add.save(provider);
    if (health && keyAccepted(health)) close();
    else {
      setRefused(health !== null);
      keyInput.current?.focus();
    }
  }

  const keyField = (
    <Input
      ref={keyInput}
      type="password"
      autoComplete="off"
      spellCheck={false}
      aria-label={t("API key", "API key")}
      placeholder={t("API key (blank for a local endpoint)", "API key（本地 endpoint 可留空）")}
      value={add.value}
      onChange={(event) => add.setValue(event.target.value)}
      aria-invalid={add.error ? true : undefined}
      aria-describedby={add.error ? `${formId}-error` : undefined}
    />
  );

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) close(); }}>
      <DialogContent className="api-key-prompt gap-4 p-6 sm:max-w-md">
        <div className="grid size-10 place-items-center rounded-full bg-muted" aria-hidden="true">
          <KeyRound size={20} />
        </div>
        <div className="grid gap-2">
          <DialogTitle className="text-lg font-medium">{t("Connect a model", "连接模型")}</DialogTitle>
          <DialogDescription className="leading-relaxed">
            {t(
              "Live generation runs through one OpenAI-compatible chat endpoint: enter its base URL, model and key. Without one you can still browse presets, history and the built-in examples.",
              "实时生成通过一个 OpenAI 兼容的对话 endpoint 运行：填上它的 base URL、模型和 key。没有的话也可以继续浏览预设、历史记录和内置示例。",
            )}
          </DialogDescription>
        </div>
        <form onSubmit={submit} className="grid gap-2.5">
          <EndpointForm add={add} keyField={keyField} />
          {add.error ? <p id={`${formId}-error`} role="alert" className="text-sm text-destructive">{add.error}</p> : null}
          <DialogFooter className={cn("gap-2")}>
            <Button type="button" variant="ghost" className="narrow:h-11" onClick={close} disabled={add.saving}>
              {t("Not now", "暂不添加")}
            </Button>
            <Button type="submit" className="narrow:h-11" disabled={add.saving}>
              {add.saving ? t("Saving and testing…", "保存并测试中…") : t("Save and test", "保存并测试")}
            </Button>
          </DialogFooter>
          <Button type="button" variant="link" size="sm" className="h-auto w-fit p-0 text-xs text-muted-foreground" onClick={() => { close(); onAddKey(); }}>
            {t("Manage endpoints in Settings", "在设置里管理 endpoint")}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
