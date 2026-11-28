import { mountAegis, type AegisHandle } from "@littlepress/ui-foundation-aegis";
import { CityWalkState, type Place, type Period } from "./cityWalkState";
import { Check, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useInterfaceLanguage, useUiText } from "../../shared/useInterfaceLanguage";
import { CityWalkConfirmation } from "./cityWalkConfirmation";

import { assetBase, runtime, allowedRuntimeKeys, bootstrapUrl, readAsset } from "./aegisDelivery";

export function CityWalkWidget() {
  const t = useUiText();
  const language = useInterfaceLanguage();
  const [store] = useState(() => new CityWalkState());
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const places = store.getPlaces();
  const selected = places.find(place => place.id === state.inputs.selectedPlaceId);
  const [draft, setDraft] = useState("");
  const [period, setPeriod] = useState<Period>("morning");
  const [pending, setPending] = useState<Place | null>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (pending) detailRef.current?.focus({ preventScroll: false });
  }, [pending]);
  const [confirmation] = useState(() => new CityWalkConfirmation({
    currentRevision: () => store.getSnapshot().revision,
    currentSelection: () => store.getSnapshot().inputs.selectedPlaceId,
    show: place => { setPeriod(store.getItinerary().find(stop => stop.placeId === place?.id)?.period ?? "morning"); setPending(place); },
    opened: (place, period) => store.plan(place.id, period),
  }));
  useEffect(() => {
    let selection = store.getSnapshot().inputs.selectedPlaceId;
    return store.subscribe(next => {
      if (next.inputs.selectedPlaceId !== selection) { selection = next.inputs.selectedPlaceId; confirmation.cancel(); }
    });
  }, [store, confirmation]);
  const mountRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<AegisHandle | null>(null);
  const [setupFailure, setSetupFailure] = useState(false);
  const [setupAttempt, setSetupAttempt] = useState(0);

  useEffect(() => {
    const host = mountRef.current;
    if (!host) return;
    const controller = new AbortController();
    setSetupFailure(false);
    let handle: AegisHandle | null = null;
    void (async () => {
      try {
        const stateBytes = await readAsset("example/city-walk-state.json", controller.signal, 65_536);
        if (controller.signal.aborted) return;
        store.installInitial(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(stateBytes)));
        const artifactBytes = await readAsset("example/city-walk-artifact.json", controller.signal, 65_536);
        if (controller.signal.aborted) return;
        const artifact = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(artifactBytes));
        const url = bootstrapUrl();
        handle = mountAegis(host, {
          artifact,
          policy: {
            enabled: true, runtimes: [runtime], surfaceActions: ["place.plan"],
            registeredActions: ["place.plan"], clientEffects: [],
            fallbackText: language === "zh" ? "路线暂不可用，行程仍然保留。" : "The route is unavailable. Your itinerary is still here.",
          },
          bootstrapUrl: url,
          readSource: (key, { signal, maxBytes }) => {
            if (key !== "city-walk.js") throw new Error("unknown_source");
            return readAsset(`example/${key}`, signal, maxBytes);
          },
          readRuntimeAsset: (pin, key, { signal, maxBytes }) => {
            if (pin.id !== runtime.id || pin.version !== runtime.version ||
              pin.manifest_sha256 !== runtime.manifest_sha256 || !allowedRuntimeKeys.has(key))
              throw new Error("unknown_runtime_asset");
            return readAsset(key, signal, maxBytes);
          },
          stateBinding: store,
          actions: {
            "place.plan": {
              consequence: "none",
              decode(args: unknown) {
                if (!args || typeof args !== "object" || Array.isArray(args) ||
                  Object.keys(args).length !== 1 || typeof (args as { placeId?: unknown }).placeId !== "string")
                  throw new Error("invalid_args");
                return { placeId: (args as { placeId: string }).placeId };
              },
              authorize: ({ placeId }) => store.getPlaces().some(place => place.id === placeId) &&
                store.getSnapshot().inputs.selectedPlaceId === placeId,
              async handle({ placeId }, { signal }) {
                const place = store.getPlaces().find(item => item.id === placeId);
                if (!place || store.getSnapshot().inputs.selectedPlaceId !== placeId)
                  return { status: "rejected", code: "selection_changed" } as const;
                return confirmation.request(place, signal);
              },
              timeoutMs: 60_000,
            },
          },
          environment: { theme: "light", locale: language === "zh" ? "zh-CN" : "en", reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches },
        });
        handleRef.current = handle;
      } catch {
        if (!controller.signal.aborted) setSetupFailure(true);
      }
    })();
    return () => {
      controller.abort();
      handle?.dispose();
      handleRef.current = null;
      confirmation.cancel();
    };
  }, [language, store, confirmation, setupAttempt]);

  const title = (place: Place) => language === "zh" ? place.labelZh : place.label;
  const itinerary = store.getItinerary();
  const periodName = (value: Period) => value === "morning" ? t("Morning", "上午") : t("Afternoon", "下午");
  return <article className="overflow-hidden rounded-lg border border-border bg-background text-foreground shadow-sm" aria-label={t("Kyoto city walk widget", "京都城市漫游组件")}>
    <header className="flex flex-wrap items-start justify-between gap-3 px-5 pt-5 phone:px-4">
      <div><h2 className="text-xl font-semibold">{t("A day in Kyoto", "京都一日漫游")}</h2><p className="mt-1 text-sm text-muted-foreground">{t("Coffee, gardens and art. Make the day yours.", "咖啡、庭园和艺术，慢慢安排今天。")}</p></div>
      <span className="rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground">{t("Demo itinerary", "演示行程")}</span>
    </header>
    <section className="grid grid-cols-3 gap-3 px-5 pt-5 phone:grid-cols-1 phone:px-4" aria-label={t("Places to explore", "值得去的地方")}>
      {places.map(place => {
        const planned = itinerary.some(stop => stop.placeId === place.id);
        return <button key={place.id} onClick={() => store.select(place.id)} aria-pressed={selected?.id === place.id} className="min-w-0 overflow-hidden rounded-md border border-border bg-background p-1.5 text-left transition-colors hover:bg-muted aria-pressed:border-foreground phone:flex phone:items-center phone:gap-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
          <img src={`${assetBase}example/media/${place.id}.png`} alt="" className="aspect-[1.65] w-full rounded-sm object-cover phone:aspect-square phone:w-24 phone:shrink-0" />
          <div className="min-w-0 px-1 py-2 phone:flex-1"><h3 className="text-sm font-semibold">{title(place)}</h3><div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-xs text-muted-foreground"><span>{language === "zh" ? place.durationZh : place.duration}</span>{planned ? <span className="inline-flex items-center gap-1 text-ok"><Check size={13} aria-hidden="true" />{t("Added", "已加入")}</span> : <span>{t("Select place", "选择地点")}<span aria-hidden="true"> ›</span></span>}</div></div>
        </button>;
      })}
    </section>
    <section className="px-5 py-4 phone:px-4" aria-label={t("Your walking route", "你的漫游路线")}>
      <div ref={mountRef} className={setupFailure ? "hidden" : "min-h-[165px] [&_.littlepress-program]:!min-h-0 [&_iframe]:!h-[165px] [&_iframe]:!min-h-0 phone:[&_iframe]:!h-[260px]"} />
      {setupFailure ? <div role="alert" className="grid justify-items-start gap-3 rounded-md bg-muted p-4 text-sm"><p>{t("The route could not load. Your itinerary and note are still here.", "路线暂时无法加载，行程和备注仍然保留。")}</p><Button variant="outline" onClick={() => setSetupAttempt(attempt => attempt + 1)}>{t("Retry route", "重试路线")}</Button></div> : null}
      <div className="mt-2 flex items-center justify-between gap-3 text-xs text-muted-foreground"><span>{t("Schematic route · illustrative images", "路线示意 · 图片为 AI 生成插图")}</span><Button size="sm" variant="ghost" className="h-8 text-xs" onClick={() => { confirmation.cancel(); void handleRef.current?.retry(); }} aria-label={t("Reload route", "重新加载路线")}><RotateCcw size={12} aria-hidden="true" />{t("Reload", "重新加载")}</Button></div>
    </section>
    <section className="border-t border-border px-5 py-4 phone:px-4" aria-label={t("Selected place", "已选地点")}>
      {pending ? <div role="group" aria-label={t("Plan this stop", "安排这一站")} className="space-y-4" ref={detailRef} tabIndex={-1}>
        <div><h3 className="font-semibold">{title(pending)}</h3><p className="mt-1 text-sm leading-6 text-muted-foreground">{language === "zh" ? pending.descriptionZh : pending.description}</p></div>
        <div className="flex flex-wrap items-end justify-between gap-4"><p className="text-xs text-muted-foreground">{language === "zh" ? pending.durationZh : pending.duration} · {t("Demo hours", "演示开放时间")} {pending.hours}</p><fieldset><legend className="mb-2 text-xs text-muted-foreground">{t("When would you like to go?", "想什么时候去？")}</legend><div className="flex gap-2">{(["morning", "afternoon"] as const).map(value => <label key={value} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-border px-3 text-sm has-checked:bg-foreground has-checked:text-background"><input type="radio" name="visit-period" value={value} checked={period === value} onChange={() => setPeriod(value)} className="accent-current" />{periodName(value)}</label>)}</div></fieldset></div>
        <div className="flex flex-wrap justify-end gap-2"><Button variant="ghost" onClick={() => confirmation.finish(false)}>{t("Keep exploring", "再看看")}</Button><Button onClick={() => confirmation.finish(true, period)}>{itinerary.some(stop => stop.placeId === pending.id) ? t("Update itinerary", "更新行程") : t("Add to my day", "加入行程")}</Button></div>
      </div> : selected ? <div><h3 className="font-semibold">{title(selected)}</h3><p className="mt-1 text-sm leading-6 text-muted-foreground">{language === "zh" ? selected.descriptionZh : selected.description}</p><p className="mt-2 text-xs text-muted-foreground">{t("Choose “Explore & plan this stop” in the route to arrange this visit.", "点击路线中的“查看地点与安排行程”，安排这一站。")}</p></div> : null}
    </section>
    <footer className="space-y-3 border-t border-border px-5 py-4 phone:px-4">
      <p role="status" className="text-xs text-muted-foreground">{t(`${itinerary.length} of 3 stops planned · No bookings`, `已安排 ${itinerary.length} 个地点，共 3 个 · 不提供预订`)}</p>
      {itinerary.length > 0 ? <ol aria-label={t("Your itinerary", "你的行程")} className="flex flex-wrap gap-x-5 gap-y-2 text-xs">{itinerary.map(stop => <li key={stop.placeId}>{periodName(stop.period)} · {title(places.find(place => place.id === stop.placeId)!)}</li>)}</ol> : null}
      <details><summary className="cursor-pointer text-xs text-muted-foreground">{t("A note for the day", "写给今天的备注")}{draft ? t(" · Saved in this visit", " · 本次访问已保留") : ""}</summary><label className="mt-3 grid gap-2 text-xs text-muted-foreground"><span className="sr-only">{t("A note for the day", "写给今天的备注")}</span><Textarea value={draft} onChange={event => setDraft(event.target.value)} rows={2} className="min-h-16 text-sm" placeholder={t("Bring a book. Leave a little room for discovery.", "带一本书，给偶遇留一点余地。")}/></label></details>
      <p className="text-xs text-muted-foreground">{t("Route reloads keep your itinerary and note. Leaving or refreshing the page resets this demo.", "重新加载路线会保留行程与备注；离开或刷新页面后，示例会重新开始。")}</p>
    </footer>
  </article>;
}
