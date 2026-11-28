import { useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useUiText } from "./useInterfaceLanguage";
import { studioTokenRequired, subscribeStudioToken, unlockStudio, type UnlockResult } from "./studioToken";

/** The workspace, with the token prompt over it while the service asks for the token. */
export function StudioTokenGate({ children }: { children: ReactNode }) {
  const shown = useSyncExternalStore(subscribeStudioToken, studioTokenRequired, studioTokenRequired);
  return <>{children}{shown ? <StudioTokenPrompt /> : null}</>;
}

function StudioTokenPrompt() {
  const t = useUiText();
  const [token, setToken] = useState("");
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<UnlockResult | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!token.trim() || sending) return;
    setSending(true);
    const answer = await unlockStudio((input, init) => window.fetch(input, init), token);
    setSending(false);
    setResult(answer);
    // Every request refused so far is asked again with the cookie the service just set.
    if (answer === "unlocked") window.location.reload();
  };
  return (
    <Dialog open>
      <DialogContent showCloseButton={false} className="w-[min(420px,calc(100vw-32px))] gap-4 p-6">
        <DialogTitle>{t("Enter the Playground token", "输入 Playground 口令")}</DialogTitle>
        <DialogDescription>LITTLEPRESS_TOKEN</DialogDescription>
        <form className="grid gap-3" onSubmit={(event) => { void submit(event); }}>
          <Input type="password" autoComplete="current-password" spellCheck={false} autoFocus aria-label={t("Playground token", "Playground 口令")}
            value={token} onChange={(event) => { setToken(event.target.value); setResult(null); }} />
          {result && result !== "unlocked" ? <p role="alert" className="text-sm text-error">{
            result === "wrong" ? t("This is not the Playground token.", "口令不对。")
              : result === "not_configured" ? t("Set LITTLEPRESS_TOKEN where Playground runs to use it from another device.", "要从别的设备使用，请在运行 Playground 的电脑上设置 LITTLEPRESS_TOKEN。")
                : t("Playground could not be reached. Try again.", "连不上 Playground，请再试一次。")
          }</p> : null}
          <Button type="submit" disabled={!token.trim() || sending}>{t("Unlock", "解锁")}</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
