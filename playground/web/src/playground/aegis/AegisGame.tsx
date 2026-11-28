import { useEffect, useRef, useState } from "react";
import { mountAegis, type AegisHandle } from "@littlepress/ui-foundation-aegis";
import { parseAegisState } from "@littlepress/ui-foundation-contracts/aegis-runtime";
import { useInterfaceLanguage, useUiText } from "../../shared/useInterfaceLanguage";
import { runtime, allowedRuntimeKeys, bootstrapUrl, readAsset } from "./aegisDelivery";
import { Button } from "@/components/ui/button";

export type GameId = "neon-breaker" | "snake";
export function AegisGame({ game }: { game: GameId }) {
  const t = useUiText(), language = useInterfaceLanguage();
  const host = useRef<HTMLDivElement>(null), handle = useRef<AegisHandle | null>(null);
  const [attempt, setAttempt] = useState(0), [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!host.current) return;
    const node = host.current, controller = new AbortController();
    let mounted: AegisHandle | null = null;
    setFailed(false);
    void (async () => {
      const decode = (bytes: Uint8Array) => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      const [rawArtifact, rawState] = await Promise.all([
        readAsset(`example/${game}-artifact.json`, controller.signal, 65_536),
        readAsset(`example/${game}-state.json`, controller.signal, 32_768),
      ]);
      if (controller.signal.aborted) return;
      const initial = parseAegisState(decode(rawState));
      const state = { ...initial, inputs: { ...initial.inputs, locale: language === "zh" ? "zh-CN" : "en" } };
      const bootstrap = bootstrapUrl();
      mounted = mountAegis(node, {
        artifact: decode(rawArtifact), bootstrapUrl: bootstrap,
        policy: { enabled: true, runtimes: [runtime], surfaceActions: [], registeredActions: [], clientEffects: [], fallbackText: t("The game is unavailable. Retry to start again.", "游戏暂不可用，请重试。") },
        readSource: (key, { signal, maxBytes }) => {
          if (key !== `${game}.js`) throw new Error("unknown_source");
          return readAsset(`example/${key}`, signal, maxBytes);
        },
        readRuntimeAsset: (pin, key, { signal, maxBytes }) => {
          if (pin.id !== runtime.id || pin.version !== runtime.version || pin.manifest_sha256 !== runtime.manifest_sha256 || !allowedRuntimeKeys.has(key)) throw new Error("unknown_runtime");
          return readAsset(key, signal, maxBytes);
        },
        stateBinding: { getSnapshot: () => state, subscribe: () => () => {}, commitOutput: () => { throw new Error("output_not_declared"); } },
        actions: {}, environment: { theme: "dark", locale: language === "zh" ? "zh-CN" : "en", reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches },
      });
      handle.current = mounted;
    })().catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => { controller.abort(); mounted?.dispose(); handle.current = null; };
  }, [game, language, attempt, t]);
  return <article className="overflow-hidden rounded-xl border border-border bg-background shadow-sm" aria-label={game === "snake" ? t("Snake Garden game", "贪吃蛇花园游戏") : t("Neon Breaker game", "星际砖阵游戏")}>
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border p-4">
      <h2 className="font-semibold">{game === "snake" ? t("Snake Garden", "贪吃蛇花园") : t("Neon Breaker", "星际砖阵")}</h2>
      <Button variant="outline" size="sm" onClick={() => { handle.current?.dispose(); setAttempt(value => value + 1); }}>{t("Restart game", "重新开局")}</Button>
    </div>
    {failed ? <p role="alert" className="p-4">{t("The game files could not be loaded. Restart to retry.", "暂时无法读取游戏文件，请重新开局以重试。")}</p> : null}
    <div ref={host} className="min-h-[440px]" />
  </article>;
}
