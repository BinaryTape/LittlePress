import { useMemo, useState } from "react";
import { RelationshipGraph, type RelationshipGraphData } from "@littlepress/renderer-web/internal/relationship-graph";
import { WorkspaceRail } from "../../../../shared/WorkspaceChrome";
import { useInterfaceLanguage, useUiText } from "../../../../shared/useInterfaceLanguage";
import { PlaygroundNavigation } from "../../../PlaygroundNavigation";
import { exampleGraphProgram } from "./program";

/** An ordinary Host owns the selection, details and draft outside the graph instance. */
export function RelationshipGraphExample() {
  const t = useUiText();
  const locale = useInterfaceLanguage();
  const program = useMemo(() => exampleGraphProgram(locale), [locale]);
  const [selected, setSelected] = useState("device-A");
  const [note, setNote] = useState("");
  const [instance, setInstance] = useState(0);
  const [enabled, setEnabled] = useState(true);
  const [network, setNetwork] = useState<"small" | "large">("small");
  const devices = useMemo(() => network === "large" ? Array.from({ length: 24 }, (_, index) => ({
    id: `device-${String.fromCharCode(65 + index)}`,
    label: index === 0 ? t("Gateway A", "网关 A") : t(`Sensor ${index + 1}`, `传感器 ${index + 1}`),
    description: index === 0
      ? t("Connects 23 sensors to the local network.", "连接 23 台传感器与本地网络。")
      : t("Connected to gateway A in this demonstration network.", "在这个演示网络中连接网关 A。"),
    location: index === 0 ? t("Equipment room", "设备间") : t(`Room ${index}`, `房间 ${index}`),
  })) : [
    { id: "device-A", label: t("Gateway A", "网关 A"), description: t("Connects the two sensors to the local network.", "连接两台传感器与本地网络。"), location: t("Equipment room", "设备间") },
    { id: "device-B", label: t("Temperature sensor B", "温度传感器 B"), description: t("Connected to gateway A. Tracks room temperature.", "连接网关 A，用于记录房间温度。"), location: t("Meeting room", "会议室") },
    { id: "device-C", label: t("Humidity sensor C", "湿度传感器 C"), description: t("Connected to gateway A. Tracks room humidity.", "连接网关 A，用于记录房间湿度。"), location: t("Storage room", "储藏室") },
  ], [t, network]);
  const data = useMemo<RelationshipGraphData>(() => ({ nodes: devices.map(({ id, label }) => ({ id, label })), edges: devices.slice(1).map(device => ({ from: "device-A", to: device.id })) }), [devices]);
  const device = devices.find(item => item.id === selected)!;
  return <div className="grid min-h-workspace min-w-0 grid-cols-[260px_minmax(0,1fr)] narrow:grid-cols-1">
    <WorkspaceRail label={t("Widget examples", "组件示例")} className="border-r border-border bg-rail wide:min-h-dvh">
      <PlaygroundNavigation current="widget" />
      <a href="/playground/flow/chat-widget" className="m-4 block rounded-lg px-2 py-3 text-sm underline underline-offset-4">{t("Back to Chat Widget", "返回对话组件")}</a>
    </WorkspaceRail>
    <main className="mx-auto w-full min-w-0 max-w-[1200px] px-8 py-10 phone:px-4 phone:py-6">
      <header className="mb-7 max-w-[700px]">
        <h1 className="text-3xl font-medium tracking-tight phone:text-2xl">{t("Explore device connections", "查看设备之间的连接")}</h1>
        <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{t("Select a device in the graph or the list to see its details. This example uses demonstration data and does not control real equipment.", "在图中或列表中选择设备，查看同一台设备的详情。本例使用演示数据，不控制真实设备。")}</p>
        <label className="mt-5 grid w-fit max-w-full gap-2 text-sm">{t("Example network", "示例网络")}
          <select className="min-h-11 max-w-full rounded-lg border border-input bg-background px-3 text-base" value={network} onChange={event => {
            const next = event.target.value === "large" ? "large" : "small";
            setNetwork(next);
            if (next === "small" && !["device-A", "device-B", "device-C"].includes(selected)) setSelected("device-A");
          }}>
            <option value="small">{t("3 devices", "3 台设备")}</option>
            <option value="large">{t("24 devices", "24 台设备")}</option>
          </select>
        </label>
      </header>
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_280px] items-start gap-6 @max-[900px]:grid-cols-1 max-[1150px]:grid-cols-1">
        <div className="min-w-0">
          <RelationshipGraph key={instance} data={data} selectedId={selected} onSelect={setSelected} program={program} locale={locale} enabled={enabled} />
          <button className="mt-4 min-h-11 rounded-lg border border-input px-4 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2" type="button" onClick={() => setInstance(value => value + 1)}>{t("Reload graph", "重新加载关系图")}</button>
        </div>
        <section className="min-w-0 rounded-2xl border border-border bg-background p-5" aria-label={t("Device details", "设备详情")}>
          <label className="grid gap-2 text-sm">{t("Selected device", "所选设备")}
            <select className="min-h-11 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-base" value={selected} onChange={event => setSelected(event.target.value)}>
              {devices.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>
          <div className="mt-6" aria-live="polite" aria-atomic="true">
            <h2 className="text-xl font-medium">{device.label}</h2>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{device.description}</p>
            <dl className="mt-4 text-sm"><dt className="text-muted-foreground">{t("Location", "位置")}</dt><dd className="mt-1">{device.location}</dd></dl>
          </div>
          <label className="mt-6 grid gap-2 text-sm">{t("Notes", "备注")}
            <textarea className="min-h-28 w-full resize-y rounded-lg border border-input bg-background p-3 text-base" value={note} onChange={event => setNote(event.target.value)} />
          </label>
          <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{t("Notes stay in this page until you leave or refresh.", "备注保留到离开或刷新此页面。")}</p>
          <label className="mt-5 flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" className="size-5" checked={enabled} onChange={event => setEnabled(event.target.checked)} />{t("Enable interactive graph", "启用交互关系图")}</label>
        </section>
      </div>
    </main>
  </div>;
}
